#!/usr/bin/env node
/**
 * ClipForge AI — Stage 2: moment scoring.
 *
 * Picks the single best 40–60 s moment from a word-timestamped transcript.
 * No LLM, no paid API: a transparent heuristic over measurable signals —
 * the same signals a human editor looks for (numbers, hook words, questions,
 * vocal energy, speech density, repetition), all documented in
 * ARCHITECTURE.md. The winning window is snapped to word boundaries so the
 * Short starts and ends on a spoken word, never mid-word.
 *
 * Usage:
 *   node score.mjs <words.json> <energy.json> <out-moment.json>
 *
 * Output moment.json:
 *   { start, end, duration, score, breakdown, text, headline,
 *     topWords, candidates: [top 5 windows with scores] }
 */
import { readFileSync, writeFileSync } from "node:fs";

const TARGET = 50;      // target moment length (s)
const MIN_LEN = 40;     // shortest acceptable moment (s)
const MAX_LEN = 60;     // longest acceptable moment (s)
const STEP = 5;         // sliding-window step (s)

// Indonesian hook lexicon: words that signal curiosity, surprise, stakes.
const HOOK_WORDS = new Set([
  "bayangkan", "ternyata", "rahasia", "jangan", "kenapa", "gimana",
  "bagaimana", "gila", "luar", "biasa", "pertama", "terbesar", "terbaik",
  "rugi", "untung", "naik", "turun", "liquidated", "likuidasi", "miliar",
  "juta", "cuan", "boncos", "salah", "benar", "fakta", "bukti", "menarik",
  "percaya", "takut", "berani", "life", "changing", "high", "conviction",
  "tapi", "padahal", "bukan", "akhirnya", "langsung", "tiba-tiba", "sampai",
  "semua", "satu", "dua", "tiga", "ratusan", "ribuan", "jutaan", "miliaran",
  "gratis", "cepat", "mudah", "sulit", "penting", "ingat", "dengar",
]);

const NUMBER_WORDS = new Set([
  "persen", "%", "kali", "x", "juta", "miliar", "ribu", "triliun", "milyar",
]);

const clamp01 = (v) => Math.max(0, Math.min(1, v));

function isNumberToken(w) {
  const t = w.toLowerCase().replace(/[.,!?;:()"“”]/g, "");
  return /\d/.test(t) || NUMBER_WORDS.has(t);
}

function isHookWord(w) {
  const t = w.toLowerCase().replace(/[.,!?;:()"“”]/g, "");
  return HOOK_WORDS.has(t);
}

function meanEnergy(energy, a, b) {
  let s = 0, n = 0;
  for (const e of energy) {
    if (e.t >= a && e.t < b) { s += e.rms; n++; }
  }
  return n ? s / n : 0;
}

function globalP90(energy) {
  const vals = energy.map((e) => e.rms).sort((x, y) => x - y);
  return vals.length ? vals[Math.floor(vals.length * 0.9)] || 1 : 1;
}

/** Extract the most striking number expression(s) for the thumbnail headline. */
function makeHeadline(words) {
  // Collect number phrases: "50%", "100 kali lipat" -> "100X", "51x" -> "51X".
  const phrases = [];
  for (let i = 0; i < words.length; i++) {
    const raw = words[i].word;
    const clean = raw.replace(/[.,!?;:()"“”]/g, "");
    const m = clean.match(/^(\d+(?:[.,]\d+)?)(%|x|X)?$/);
    if (!m) continue;
    let val = parseFloat(m[1].replace(",", "."));
    let unit = m[2] || "";
    if (!unit && words[i + 1]) {
      // Whisper often tokenises "50 %" / "100 x" as two words — the unit
      // is a standalone token. (Verified 2 Dec 2026: without this the
      // headline came out "50 → 100" instead of "50% → 100X".)
      const nxt = words[i + 1].word.toLowerCase().replace(/[.,!?]/g, "");
      if (nxt === "kali" || nxt === "x") { unit = "X"; }
      else if (nxt === "persen" || nxt === "%") { unit = "%"; }
      else if (nxt === "juta") { unit = " JUTA"; }
      else if (nxt === "miliar" || nxt === "milyar") { unit = " M"; }
    }
    const label = unit === "X" ? `${Math.round(val)}X`
      : unit === "%" ? `${Math.round(val)}%`
      : unit === " JUTA" ? `${Math.round(val)} JUTA`
      : unit === " M" ? `${Math.round(val)} M`
      : `${Math.round(val)}`;
    phrases.push({ val, label, idx: i });
  }
  if (phrases.length >= 2) {
    const first = phrases[0];
    // Biggest number; on a tie prefer the "X" (multiplier) phrasing —
    // "100X" is the punchline, "100%" usually is not.
    const biggest = phrases.reduce((a, b) => {
      if (b.val > a.val) return b;
      if (b.val === a.val && a.label.slice(-1) !== "X" && b.label.slice(-1) === "X") return b;
      return a;
    }, phrases[0]);
    if (biggest.label !== first.label) return `${first.label} → ${biggest.label}`;
    return biggest.label;
  }
  if (phrases.length === 1) return phrases[0].label;
  return "";
}

function scoreWindow(ws, energy, p90, startIdx, endIdx) {
  const w0 = ws[startIdx];
  const w1 = ws[endIdx - 1];
  const start = w0.start;
  const end = w1.end;
  const dur = end - start;
  const text = ws.slice(startIdx, endIdx).map((w) => w.word).join(" ");
  const n = endIdx - startIdx;

  let numCount = 0, hookCount = 0, qCount = 0;
  const bigrams = new Map();
  let prev = "";
  for (let i = startIdx; i < endIdx; i++) {
    const w = ws[i].word;
    if (isNumberToken(w)) numCount++;
    if (isHookWord(w)) hookCount++;
    if (w.includes("?")) qCount++;
    const key = `${prev} ${w.toLowerCase()}`.trim();
    if (prev) bigrams.set(key, (bigrams.get(key) || 0) + 1);
    prev = w;
  }
  const sentences = Math.max(1, (text.match(/[.!?]+/g) || []).length);

  // Longest internal silence (gap between consecutive words).
  let maxGap = 0;
  for (let i = startIdx + 1; i < endIdx; i++) {
    maxGap = Math.max(maxGap, ws[i].start - ws[i - 1].end);
  }
  // Boundary cleanliness: pause before the first word / after the last.
  const gapBefore = startIdx > 0 ? w0.start - ws[startIdx - 1].end : 1;
  const gapAfter = endIdx < ws.length ? ws[endIdx].start - w1.end : 1;

  const fNumbers = clamp01(numCount / 6);
  const fHook = clamp01(hookCount / 8);
  const fQuestion = clamp01(qCount / Math.max(1, sentences));
  const fEnergy = clamp01(meanEnergy(energy, start, end) / p90);
  const wps = n / dur;
  const fDensity = clamp01(1 - Math.abs(wps - 2.75) / 2.75);
  const maxRep = Math.max(0, ...bigrams.values());
  const fRepetition = clamp01((maxRep - 1) * 0.25);
  const fBoundary = clamp01((Math.min(1, gapBefore) + Math.min(1, gapAfter)) / 2);
  const fSilence = clamp01(maxGap / 3);

  let score =
    0.30 * fNumbers +
    0.20 * fHook +
    0.10 * fQuestion +
    0.15 * fEnergy +
    0.10 * fDensity +
    0.10 * fRepetition +
    0.05 * fBoundary -
    0.10 * fSilence;
  if (start < 60) score *= 0.85; // skip intro / teaser

  return {
    start: Math.round(start * 100) / 100,
    end: Math.round(end * 100) / 100,
    duration: Math.round(dur * 100) / 100,
    score: Math.round(score * 1000) / 1000,
    breakdown: {
      numbers: +fNumbers.toFixed(2), hook: +fHook.toFixed(2),
      question: +fQuestion.toFixed(2), energy: +fEnergy.toFixed(2),
      density: +fDensity.toFixed(2), repetition: +fRepetition.toFixed(2),
      boundary: +fBoundary.toFixed(2), silence: +fSilence.toFixed(2),
    },
    text,
    startIdx, endIdx,
  };
}

function main() {
  const [wordsPath, energyPath, outPath] = process.argv.slice(2);
  if (!wordsPath || !energyPath || !outPath) {
    console.error("usage: node score.mjs <words.json> <energy.json> <out-moment.json>");
    process.exit(2);
  }
  const words = JSON.parse(readFileSync(wordsPath, "utf-8"));
  const energy = JSON.parse(readFileSync(energyPath, "utf-8"));
  if (!words.length) throw new Error("no words in transcript — cannot score a moment");

  const p90 = globalP90(energy);
  const totalEnd = words[words.length - 1].end;

  // Whole input shorter than the minimum moment: take it all.
  if (totalEnd - words[0].start < MIN_LEN) {
    const win = scoreWindow(words, energy, p90, 0, words.length);
    const moment = { ...win, headline: makeHeadline(words), topWords: [], candidates: [win] };
    delete moment.startIdx; delete moment.endIdx;
    writeFileSync(outPath, JSON.stringify(moment, null, 2));
    console.log(JSON.stringify({ start: moment.start, end: moment.end, score: moment.score }));
    return;
  }

  const candidates = [];
  for (let t = 0; t + MIN_LEN <= totalEnd; t += STEP) {
    // Words fully inside [t, t + MAX_LEN], snapped to word boundaries.
    let s = words.findIndex((w) => w.start >= t);
    if (s < 0) break;
    let e = s;
    while (e < words.length && words[e].start < t + MAX_LEN) e++;
    if (e - s < 5) continue;
    // Trim to the last sentence end within MAX_LEN if the span is too long.
    let span = words[e - 1].end - words[s].start;
    if (span > MAX_LEN) {
      let cut = e - 1;
      while (cut > s && !/[.!?]$/.test(words[cut].word) && words[cut].end - words[s].start > MAX_LEN) cut--;
      if (words[cut].end - words[s].start <= MAX_LEN && cut > s) e = cut + 1;
      span = words[e - 1].end - words[s].start;
    }
    // Extend forward to the next sentence end if the span is too short.
    if (span < MIN_LEN) {
      let ext = e;
      while (ext < words.length && words[ext - 1].end - words[s].start < MIN_LEN) {
        ext++;
        if (/[.!?]$/.test(words[ext - 1].word)) break;
      }
      if (ext > e && words[ext - 1].end - words[s].start <= MAX_LEN) e = ext;
      span = words[e - 1].end - words[s].start;
    }
    if (span < MIN_LEN || span > MAX_LEN) continue;
    candidates.push(scoreWindow(words, energy, p90, s, e));
  }
  if (!candidates.length) throw new Error("no valid moment window found");

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  const winWords = words.slice(best.startIdx, best.endIdx);
  const freq = new Map();
  for (const w of winWords) {
    const t = w.word.toLowerCase().replace(/[.,!?;:()"“”]/g, "");
    if (t.length > 3) freq.set(t, (freq.get(t) || 0) + 1);
  }
  const topWords = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w]) => w);

  const moment = {
    start: best.start, end: best.end, duration: best.duration,
    score: best.score, breakdown: best.breakdown, text: best.text,
    headline: makeHeadline(winWords), topWords,
    candidates: candidates.slice(0, 5).map((c) => ({
      start: c.start, end: c.end, score: c.score, breakdown: c.breakdown,
    })),
  };
  writeFileSync(outPath, JSON.stringify(moment, null, 2));
  console.log(JSON.stringify({
    start: moment.start, end: moment.end, duration: moment.duration,
    score: moment.score, headline: moment.headline,
  }));
}

main();
