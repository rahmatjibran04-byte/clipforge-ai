#!/usr/bin/env node
/**
 * ClipForge AI — Stage 3: karaoke subtitles (ASS).
 *
 * Turns word timings inside the chosen moment into a karaoke .ass file:
 * the word being spoken is yellow (#FFD60A) while the other words stay
 * white — the locked Clip Factory subtitle design (Montserrat Bold 64pt,
 * black outline 5px + shadow, NO black background box/band/scrim).
 *
 * How the highlight is done — one Dialogue event PER WORD, with an
 * explicit {\c} colour override on the active word. This is deliberate:
 * the classic \k karaoke sweep does NOT render with correct word timing
 * in this box's FFmpeg/libass build (verified with a controlled test on
 * 2 Dec 2026: {\k100}HELLO {\k100}WORLD showed the LAST word yellow at
 * t=0.5s and nothing yellow at t=1.5/2.5s; \kf fared no better). Per-word
 * events are anchored to the real word timestamps, so the highlight can
 * never drift, in any ASS renderer.
 *
 * Usage:
 *   node captions.mjs <words.json> <moment.json> <out.ass>
 *
 * Layout: talking-head, MarginV 280 (subtitle sits low, clear of faces).
 * Words are grouped into chunks of at most 5 words, broken at sentence
 * ends and at silences > 1 s, so each event is one speakable chunk; the
 * chunk text stays the same while the yellow moves word to word.
 */
import { readFileSync, writeFileSync } from "node:fs";

const MAX_WORDS_PER_EVENT = 5;
const MAX_EVENT_SEC = 3.0;
const SILENCE_BREAK = 1.0;
const FONT_SIZE = 64;
const MARGIN_V = 280;
const YELLOW = "&H000AD6FF"; // #FFD60A in ASS BGR order
const WHITE = "&H00FFFFFF";

function assTime(t) {
  t = Math.max(0, t);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  const cs = Math.floor((t - Math.floor(t)) * 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function esc(s) {
  return s.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}");
}

function main() {
  const [wordsPath, momentPath, outPath] = process.argv.slice(2);
  if (!wordsPath || !momentPath || !outPath) {
    console.error("usage: node captions.mjs <words.json> <moment.json> <out.ass>");
    process.exit(2);
  }
  const words = JSON.parse(readFileSync(wordsPath, "utf-8"));
  const moment = JSON.parse(readFileSync(momentPath, "utf-8"));

  // Words inside the moment, re-based so t=0 is the moment start.
  const ws = words
    .filter((w) => w.end > moment.start && w.start < moment.end)
    .map((w) => ({ word: w.word, start: w.start - moment.start, end: w.end - moment.start }))
    .filter((w) => w.end > 0);
  if (!ws.length) throw new Error("no words inside the chosen moment");

  // Group into chunks (same rules as before).
  const chunks = [];
  let cur = [ws[0]];
  for (let i = 1; i < ws.length; i++) {
    const w = ws[i];
    const prev = ws[i - 1];
    const gap = w.start - prev.end;
    const span = w.end - cur[0].start;
    const sentenceEnd = /[.!?]$/.test(prev.word);
    if (cur.length >= MAX_WORDS_PER_EVENT || span > MAX_EVENT_SEC || gap > SILENCE_BREAK || sentenceEnd) {
      chunks.push(cur);
      cur = [w];
    } else {
      cur.push(w);
    }
  }
  chunks.push(cur);

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Karaoke,Montserrat,${FONT_SIZE},&H00FFFFFF,&H000AD6FF,&H00000000,&HFF000000,-1,0,0,0,100,100,0,0,1,5,2,2,80,80,${MARGIN_V},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const lines = [header];
  // Build one event per word, then normalise the timeline globally.
  // Whisper word timings overlap across chunk boundaries (a word's end can
  // pass the next word's start), and the old code's +0.10 s tail on a
  // chunk's last word vs the -0.05 s lead-in on the next chunk's first word
  // made neighbouring events overlap. Two simultaneous events make libass
  // stack them as two lines, so the subtitle block jumped up and down
  // ("loncat", found by ukup on 3 Dec 2026 — 23 overlaps in the old file).
  // Normalisation guarantees:
  //   * no two events ever overlap: end[i] <= start[i+1];
  //   * no gap inside one phrase: if the next word follows within 0.5 s
  //     (same chunk, or a MAX_WORDS break mid-phrase), end[i] = start[i+1],
  //     so one subtitle line stays on screen continuously;
  //   * real pauses (>= 0.5 s between words: sentence ends, silences) keep
  //     their gap — the subtitle correctly disappears while nobody speaks.
  const events = [];
  const momentDur = moment.end - moment.start;
  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c];
    for (let j = 0; j < chunk.length; j++) {
      const w = chunk[j];
      const start = Math.max(0, j === 0 ? w.start - 0.05 : w.start - 0.02);
      let end;
      if (j + 1 < chunk.length) {
        end = Math.max(start + 0.05, chunk[j + 1].start - 0.02);
      } else {
        end = Math.min(w.end + 0.1, momentDur);
      }
      // Same chunk text every time; only the active word is yellow.
      let text = "";
      for (let i = 0; i < chunk.length; i++) {
        if (i === j) text += `{\\c${YELLOW}}${esc(chunk[i].word)}{\\c${WHITE}}`;
        else text += esc(chunk[i].word);
        if (i < chunk.length - 1) text += " ";
      }
      events.push({ start, end, chunk: c, text, wordStart: w.start, wordEnd: w.end });
    }
  }
  for (let i = 0; i + 1 < events.length; i++) {
    const cur = events[i];
    const nxt = events[i + 1];
    const wordGap = nxt.wordStart - cur.wordEnd;
    if (cur.chunk === nxt.chunk || wordGap < 0.5) {
      cur.end = nxt.start; // seamless inside one phrase
    } else {
      cur.end = Math.min(cur.end, nxt.start); // clamp overlap, keep the pause
    }
    if (cur.end <= cur.start) {
      // Pathological timing (not seen in real Whisper output): keep a
      // minimal event and push the next event's start to match.
      cur.end = cur.start + 0.05;
      nxt.start = cur.end;
    }
  }
  for (const ev of events) {
    lines.push(`Dialogue: 0,${assTime(ev.start)},${assTime(ev.end)},Karaoke,,0,0,0,,${ev.text}`);
  }
  writeFileSync(outPath, lines.join("\n") + "\n");
  console.log(JSON.stringify({ events: events.length, chunks: chunks.length, words: ws.length, out: outPath }));
}

main();
