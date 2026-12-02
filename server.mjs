#!/usr/bin/env node
/**
 * ClipForge AI — web server (prototype).
 *
 * Pure Node.js, zero dependencies. Serves the upload UI, accepts a video
 * file (multipart, streamed to disk — never buffered in memory), runs the
 * pipeline as a child process, and serves the finished Short + thumbnail.
 *
 * Routes:
 *   GET  /                    upload page
 *   GET  /app.js  /style.css  static UI assets
 *   POST /api/upload          multipart {video: file} -> {jobId}
 *   GET  /api/job/<id>        job.json (stage/progress/result)
 *   GET  /api/jobs            recent jobs (id, stage, filename)
 *   GET  /jobs/<id>/<file>    result files (short.mp4, thumbnail.png, ...)
 *
 *   node server.mjs [--port 3000]
 */
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import {
  createReadStream, createWriteStream, existsSync, mkdirSync,
  readFileSync, readdirSync, statSync, writeFileSync,
  openSync, writeSync, closeSync,
} from "node:fs";
import { join, dirname, extname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = HERE;
const JOBS = join(ROOT, "jobs");
const PUBLIC = join(ROOT, "public");
mkdirSync(JOBS, { recursive: true });

const PORT = parseInt(process.argv[process.argv.indexOf("--port") + 1] || process.env.PORT || "3000", 10);
const MAX_BYTES = 1024 * 1024 * 1024; // 1 GB upload cap
const ALLOWED_RESULTS = new Set([
  "short.mp4", "thumbnail.png", "thumb-frame.png", "moment.json",
  "captions.ass", "summary.json", "job.json", "pipeline.log",
  "probe.json", "render.json",
]);

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".mp4": "video/mp4", ".png": "image/png",
  ".ass": "text/plain", ".log": "text/plain",
};

function send(res, code, body, type = "text/plain") {
  res.writeHead(code, { "Content-Type": `${type}; charset=utf-8` });
  res.end(body);
}
function sendJson(res, code, obj) {
  send(res, code, JSON.stringify(obj), "application/json");
}

/** Minimal streaming multipart parser: one file field ("video") + text fields. */
function handleUpload(req, res) {
  const ctype = req.headers["content-type"] || "";
  const m = ctype.match(/multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^;]+))/);
  if (!m) return sendJson(res, 400, { error: "expected multipart/form-data" });
  const boundary = Buffer.from(`--${(m[1] || m[2]).trim()}`);
  const delimiter = Buffer.concat([Buffer.from("\r\n"), boundary]);

  const jobId = randomBytes(4).toString("hex");
  const jobDir = join(JOBS, jobId);
  mkdirSync(jobDir, { recursive: true });

  let state = "headers"; // headers | filedata | fields | done
  let buf = Buffer.alloc(0);
  let fileStream = null;
  let fileName = "";
  let totalBytes = 0;
  let finished = false;

  const fail = (code, msg) => {
    if (finished) return;
    finished = true;
    try { if (fileStream) fileStream.destroy(); } catch { /* ignore */ }
    sendJson(res, code, { error: msg });
  };

  const startPipeline = () => {
    const logFd = openSync(join(jobDir, "pipeline.log"), "a");
    const child = spawn(
      "node", [join(ROOT, "pipeline", "run.mjs"), join(jobDir, `input${extname(fileName) || ".mp4"}`), jobDir, "--model", "small"],
      { cwd: ROOT, stdio: ["ignore", logFd, logFd] },
    );
    child.on("error", (e) => {
      writeFileSync(join(jobDir, "job.json"), JSON.stringify({
        stage: "error", progress: -1, error: `failed to start pipeline: ${e.message}`,
      }));
    });
    child.on("close", () => { try { closeSync(logFd); } catch { /* ignore */ } });
  };

  req.on("data", (chunk) => {
    if (finished) return;
    totalBytes += chunk.length;
    if (totalBytes > MAX_BYTES) {
      req.destroy();
      return fail(413, "file too large (max 1 GB)");
    }
    buf = Buffer.concat([buf, chunk]);
    // Process as much as possible; keep a tail so a split delimiter is not lost.
    for (;;) {
      if (state === "headers") {
        const idx = buf.indexOf("\r\n\r\n");
        if (idx < 0) break;
        const head = buf.subarray(0, idx).toString("utf-8");
        buf = buf.subarray(idx + 4);
        const disp = head.match(/Content-Disposition:\s*form-data;\s*name="([^"]+)"(?:;\s*filename="([^"]*)")?/);
        if (disp && disp[2] !== undefined) {
          fileName = disp[2] || "upload.mp4";
          fileStream = createWriteStream(join(jobDir, `input${extname(fileName) || ".mp4"}`));
          state = "filedata";
        } else if (disp) {
          state = "fields";
        } else {
          state = "headers"; // preamble / boundary line, skip
        }
      } else if (state === "filedata" || state === "fields") {
        const idx = buf.indexOf(delimiter);
        if (idx < 0) {
          // Keep delimiter.length + 4 bytes in the buffer (delimiter may straddle chunks).
          const keep = delimiter.length + 4;
          if (buf.length > keep) {
            const writeUpTo = buf.length - keep;
            if (state === "filedata") fileStream.write(buf.subarray(0, writeUpTo));
            buf = buf.subarray(writeUpTo);
          }
          break;
        }
        if (state === "filedata") fileStream.write(buf.subarray(0, idx));
        buf = buf.subarray(idx + delimiter.length);
        state = "headers";
        // After the delimiter comes either "--" (end) or "\r\n" + next headers.
        if (buf.subarray(0, 2).toString() === "--") {
          state = "done";
          break;
        }
        if (buf.subarray(0, 2).toString() === "\r\n") buf = buf.subarray(2);
      } else {
        break;
      }
    }
  });

  req.on("end", () => {
    if (finished) return;
    if (!fileStream) return fail(400, "no file field named 'video' in the upload");
    fileStream.end(() => {
      finished = true;
      writeFileSync(join(jobDir, "meta.json"), JSON.stringify({
        jobId, filename: basename(fileName), size: totalBytes, createdAt: new Date().toISOString(),
      }));
      writeFileSync(join(jobDir, "job.json"), JSON.stringify({
        stage: "queued", progress: 0, startedAt: new Date().toISOString(),
      }));
      startPipeline();
      sendJson(res, 200, { jobId });
    });
  });
  req.on("error", (e) => fail(500, `upload failed: ${e.message}`));
}

function serveJobFile(res, jobId, file) {
  if (!/^[a-f0-9]{8}$/.test(jobId) || !ALLOWED_RESULTS.has(file)) {
    return send(res, 404, "not found");
  }
  const path = join(JOBS, jobId, file);
  if (!existsSync(path)) return send(res, 404, "not found");
  const stream = createReadStream(path);
  res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
  stream.pipe(res);
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const path = url.pathname;

  if (req.method === "POST" && path === "/api/upload") return handleUpload(req, res);

  if (req.method === "GET" && path === "/api/jobs") {
    const jobs = readdirSync(JOBS).filter((d) => /^[a-f0-9]{8}$/.test(d)).map((id) => {
      let stage = "unknown", filename = "";
      try { stage = JSON.parse(readFileSync(join(JOBS, id, "job.json"), "utf-8")).stage; } catch { /* ignore */ }
      try { filename = JSON.parse(readFileSync(join(JOBS, id, "meta.json"), "utf-8")).filename; } catch { /* ignore */ }
      return { id, stage, filename };
    }).reverse().slice(0, 10);
    return sendJson(res, 200, { jobs });
  }

  const jobMatch = path.match(/^\/api\/job\/([a-f0-9]{8})$/);
  if (req.method === "GET" && jobMatch) {
    const p = join(JOBS, jobMatch[1], "job.json");
    if (!existsSync(p)) return sendJson(res, 404, { error: "job not found" });
    return send(res, 200, readFileSync(p, "utf-8"), "application/json");
  }

  const fileMatch = path.match(/^\/jobs\/([a-f0-9]{8})\/([^/]+)$/);
  if (req.method === "GET" && fileMatch) return serveJobFile(res, fileMatch[1], fileMatch[2]);

  if (req.method === "GET" && (path === "/" || path === "/index.html")) {
    return send(res, 200, readFileSync(join(PUBLIC, "index.html"), "utf-8"), "text/html");
  }
  if (req.method === "GET" && (path === "/app.js" || path === "/style.css")) {
    const f = join(PUBLIC, path.slice(1));
    if (!existsSync(f)) return send(res, 404, "not found");
    return send(res, 200, readFileSync(f, "utf-8"), MIME[extname(f)]);
  }
  send(res, 404, "not found");
});

server.listen(PORT, () => {
  console.log(`ClipForge AI listening on http://localhost:${PORT}`);
});
