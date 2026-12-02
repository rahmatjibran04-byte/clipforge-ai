#!/usr/bin/env node
/**
 * ClipForge AI — Stage 4: render the Short.
 *
 * FFmpeg only (no Remotion — the prototype must render in ~1–2 minutes on a
 * CPU box, and Remotion's per-frame Chromium render is 10x slower here).
 * The output keeps the Clip Factory look: 1080x1920 vertical, landscape
 * source shown full-width over a blurred fill of itself, karaoke subtitles
 * burned in, original audio kept.
 *
 * Usage:
 *   node render.mjs <input> <moment.json> <captions.ass> <outdir> [--thumb-at 2]
 *
 * Outputs in <outdir>:
 *   short.mp4       1080x1920, H.264 CRF 18, AAC, faststart
 *   thumb-frame.png frame from the rendered Short (for the thumbnail stage)
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

function ff(args, label) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf-8" });
  if (r.status !== 0) {
    throw new Error(`ffmpeg (${label}) failed: ${r.stderr || r.status}`);
  }
  return r;
}

function escFilterPath(p) {
  return p.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "'\\''");
}

function main() {
  const argv = process.argv.slice(2);
  const [input, momentPath, assPath, outdir] = argv;
  let thumbAt = 2;
  const ti = argv.indexOf("--thumb-at");
  if (ti >= 0) thumbAt = parseFloat(argv[ti + 1] || "2");
  if (!input || !momentPath || !assPath || !outdir) {
    console.error("usage: node render.mjs <input> <moment.json> <captions.ass> <outdir> [--thumb-at 2]");
    process.exit(2);
  }
  const moment = JSON.parse(readFileSync(momentPath, "utf-8"));
  const { start, end } = moment;
  const dur = end - start;
  if (!(dur > 0)) throw new Error("moment has no duration");

  const outMp4 = join(outdir, "short.mp4");
  const thumbPng = join(outdir, "thumb-frame.png");

  // Vertical 1080x1920: blurred fill background + foreground video full-width,
  // karaoke subtitles burned in. Accurate trim (trim filter, not -ss) so the
  // burned captions line up with the audio sample-accurately.
  const vf =
    `[0:v]trim=start=${start}:end=${end},setpts=PTS-STARTPTS,fps=30,split=2[bg][fg];` +
    `[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=40[bg2];` +
    `[fg]scale=1080:-2[fg2];` +
    `[bg2][fg2]overlay=(W-w)/2:(H-h)/2,ass='${escFilterPath(assPath)}'[v]`;
  ff([
    "-i", input,
    "-filter_complex", vf,
    "-map", "[v]",
    "-map", "0:a",
    "-af", `atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS`,
    "-c:v", "libx264", "-crf", "18", "-preset", "veryfast",
    "-pix_fmt", "yuv420p", "-r", "30",
    "-c:a", "aac", "-b:a", "128k",
    "-movflags", "+faststart",
    "-t", String(dur),
    outMp4,
  ], "render short");

  // Thumbnail source frame: from the rendered Short, at the peak-energy second.
  const t = Math.max(0.5, Math.min(dur - 0.5, thumbAt));
  ff(["-ss", String(t), "-i", outMp4, "-frames:v", "1", thumbPng], "thumbnail frame");

  const info = { out: outMp4, thumbFrame: thumbPng, duration: dur, start, end };
  writeFileSync(join(outdir, "render.json"), JSON.stringify(info, null, 2));
  console.log(JSON.stringify(info));
}

main();
