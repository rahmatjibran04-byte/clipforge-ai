#!/usr/bin/env node
/**
 * ClipForge AI — pipeline orchestrator.
 *
 * One flow, five stages, no human in the loop:
 *   probe -> asr -> score -> captions -> render -> thumbnail -> done
 *
 * Usage:
 *   node pipeline/run.mjs <input-video> <outdir> [--model small]
 *
 * The orchestrator writes job.json into <outdir> at every stage boundary
 * (the web server polls this file for progress), a per-stage timing log,
 * and summary.json on success. Any stage failure marks the job "error"
 * with the stage and message, and exits non-zero.
 */
import { spawnSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const PY = "python3";
const PYENV = {
  ...process.env,
  PYTHONPATH: `${process.env.HOME}/.local/lib/python3.12/site-packages${process.env.PYTHONPATH ? ":" + process.env.PYTHONPATH : ""}`,
};

const STAGES = [
  ["probe", "Checking the video"],
  ["asr", "Transcribing audio (local ASR)"],
  ["score", "Finding the best moment"],
  ["captions", "Writing karaoke subtitles"],
  ["render", "Cutting and rendering the Short"],
  ["thumbnail", "Making the thumbnail"],
];

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    encoding: "utf-8",
    stdio: "inherit",
    env: opts.env || process.env,
    timeout: opts.timeout,
  });
  if (r.error) throw new Error(`${cmd} ${args[0]}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} failed (exit ${r.status})`);
}

function ffprobe(input) {
  const r = spawnSync("ffprobe", [
    "-v", "error", "-show_entries",
    "format=duration:stream=codec_type,width,height,codec_name",
    "-of", "json", input,
  ], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`ffprobe failed: ${r.stderr}`);
  const j = JSON.parse(r.stdout);
  const video = (j.streams || []).find((s) => s.codec_type === "video");
  const audio = (j.streams || []).find((s) => s.codec_type === "audio");
  if (!video) throw new Error("input has no video stream — upload a video file");
  if (!audio) throw new Error("input has no audio stream — the agent needs speech to work with");
  return {
    duration: parseFloat(j.format.duration),
    width: video.width, height: video.height, fps: video.r_frame_rate,
    videoCodec: video.codec_name, audioCodec: audio.codec_name,
  };
}

function peakEnergySecond(energy, start, end) {
  let best = { t: start + 2, rms: -1 };
  for (const e of energy) {
    if (e.t >= start && e.t <= end && e.rms > best.rms) best = e;
  }
  return Math.max(0.5, best.t - start);
}

// The thumbnail frame comes from the rendered Short, which has burned-in
// captions — a frame taken mid-sentence would carry a stray subtitle line
// into the thumbnail (seen in the first demo run: "Lu kalau misalnya di
// super" under the headline). So pick the highest-energy second that has
// NO caption on screen (with a small margin around each word, since
// caption events start just before their word). If the moment is
// wall-to-wall talk, fall back to the plain peak-energy second.
function thumbSecond(words, energy, start, end) {
  const hasCaption = (t) => words.some((w) => w.start - 0.1 <= t && t <= w.end + 0.15);
  let best = null;
  for (const e of energy) {
    if (e.t < start || e.t > end) continue;
    if (hasCaption(e.t)) continue;
    if (!best || e.rms > best.rms) best = e;
  }
  if (best) return Math.max(0.5, Math.min(end - start - 0.5, best.t - start));
  return peakEnergySecond(energy, start, end);
}

async function main() {
  const argv = process.argv.slice(2);
  const [input, outdir] = argv;
  let model = "small";
  const mi = argv.indexOf("--model");
  if (mi >= 0) model = argv[mi + 1] || "small";
  if (!input || !outdir) {
    console.error("usage: node pipeline/run.mjs <input-video> <outdir> [--model small]");
    process.exit(2);
  }
  if (!existsSync(input)) throw new Error(`input not found: ${input}`);
  mkdirSync(outdir, { recursive: true });

  const jobPath = join(outdir, "job.json");
  const startedAt = new Date().toISOString();
  const timings = {};
  const setJob = (stage, extra = {}) => {
    const idx = STAGES.findIndex(([s]) => s === stage);
    const progress = stage === "done" ? 100 : stage === "error" ? -1
      : Math.round((idx / STAGES.length) * 100);
    writeFileSync(jobPath, JSON.stringify({
      stage, progress, startedAt, updatedAt: new Date().toISOString(), ...extra,
    }, null, 2));
  };

  try {
    // Stage 0 — probe.
    let t0 = Date.now();
    setJob("probe");
    const probe = ffprobe(input);
    console.log(`probe: ${probe.width}x${probe.height} ${probe.videoCodec}+${probe.audioCodec}, ${probe.duration.toFixed(1)}s`);
    timings.probe = (Date.now() - t0) / 1000;
    writeFileSync(join(outdir, "probe.json"), JSON.stringify(probe, null, 2));

    // Stage 1 — ASR.
    t0 = Date.now();
    setJob("asr");
    const asrDir = join(outdir, "asr");
    mkdirSync(asrDir, { recursive: true });
    run(PY, [join(HERE, "asr.py"), input, asrDir, "--model", model], { env: PYENV });
    timings.asr = (Date.now() - t0) / 1000;

    // Stage 2 — score the best moment.
    t0 = Date.now();
    setJob("score");
    const wordsPath = join(asrDir, "words.json");
    const energyPath = join(asrDir, "energy.json");
    const momentPath = join(outdir, "moment.json");
    run("node", [join(HERE, "score.mjs"), wordsPath, energyPath, momentPath]);
    const moment = JSON.parse(readFileSync(momentPath, "utf-8"));
    console.log(`moment: ${moment.start}s – ${moment.end}s (score ${moment.score}, headline "${moment.headline}")`);
    timings.score = (Date.now() - t0) / 1000;

    // Stage 3 — karaoke subtitles.
    t0 = Date.now();
    setJob("captions");
    const assPath = join(outdir, "captions.ass");
    run("node", [join(HERE, "captions.mjs"), wordsPath, momentPath, assPath]);
    timings.captions = (Date.now() - t0) / 1000;

    // Stage 4 — render the Short.
    t0 = Date.now();
    setJob("render");
    const energy = JSON.parse(readFileSync(energyPath, "utf-8"));
    const words = JSON.parse(readFileSync(wordsPath, "utf-8"));
    const thumbAt = thumbSecond(words, energy, moment.start, moment.end);
    run("node", [join(HERE, "render.mjs"), input, momentPath, assPath, outdir, "--thumb-at", String(thumbAt)]);
    timings.render = (Date.now() - t0) / 1000;

    // Stage 5 — thumbnail.
    t0 = Date.now();
    setJob("thumbnail");
    const headline = moment.headline
      || (moment.topWords || []).slice(0, 2).join(" ").toUpperCase();
    run(PY, [join(HERE, "thumbnail.py"), join(outdir, "thumb-frame.png"), headline, join(outdir, "thumbnail.png")], { env: PYENV });
    timings.thumbnail = (Date.now() - t0) / 1000;

    const summary = {
      input, model, probe, moment,
      outputs: { short: join(outdir, "short.mp4"), thumbnail: join(outdir, "thumbnail.png") },
      timings, totalSec: Math.round((Date.now() - Date.parse(startedAt)) / 1000),
    };
    writeFileSync(join(outdir, "summary.json"), JSON.stringify(summary, null, 2));
    setJob("done", { result: summary });
    console.log(`DONE in ${summary.totalSec}s — short: ${summary.outputs.short}`);
  } catch (err) {
    setJob("error", { error: String(err && err.message || err) });
    console.error("PIPELINE ERROR:", err && err.message || err);
    process.exit(1);
  }
}

main();
