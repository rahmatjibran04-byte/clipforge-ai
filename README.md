# ClipForge AI

**Long video in, Short out.** Upload a long video and ClipForge AI finds the
best moment, cuts it into a vertical Short with karaoke subtitles, and renders
a thumbnail — no account, no YouTube connection, no paid API.

Built for **SLAY HACKS 2026** (Devpost) — submitted 7 Dec 2026.

<p align="center">
  <img src="demo/out/thumbnail.png" width="300" alt="Thumbnail: 50% → 100X">
  <img src="demo/out/qa/fix-subs-after/t51.00.png" width="300" alt="Short frame: karaoke subtitles, active word '100x.' in yellow">
</p>

> **Demo video (2–4 min):** https://youtu.be/dN7tzESW8Y8 — the walkthrough video for SLAY HACKS 2026; the Short below is already verified end-to-end.

## Results — verified on a real video

Input: 5 min 10 s of a Bevan Pramudito podcast (Leon Hartono episode,
1280×720). The moment the scorer had to find was already known from earlier
manual editing: "50% of the portfolio into the Trump coin → 100×".

| What | Result | Proof |
| --- | --- | --- |
| Correct moment found | 155.44–210.46 s (55.02 s), score 0.752, headline "50% → 100X" | [moment.json](demo/out/moment.json) |
| Overlap with the known moment | 49.5 s of 51 s = **97%** | [summary.json](demo/out/summary.json) |
| Short produced | 1080×1920, 30 fps, 55.02 s, 9.7 MB | [short.mp4](demo/out/short.mp4) |
| Karaoke subtitles | word-by-word, active word yellow, no black box; sync verified by independent ASR | [QA report](demo/out/qa/QA-REPORT-subtitle-fix.md) |
| Server test | upload → job DONE → download, all HTTP 200 | [job.json](demo/out/job.json) |
| Bugs found & fixed | 4 — karaoke `\k` timing, headline losing its unit, thumbnail with a subtitle fragment, jumping (overlapping) subtitle events | [summary.json](demo/out/summary.json) |

Watch the Short: [demo/out/short.mp4](demo/out/short.mp4). Full run log:
[demo/README.md](demo/README.md).

## What it does

```
video file (MP4 / WebM / MOV)
        │
        ▼
  1. Transcribe — faster-whisper, local, word-level timestamps
        │
        ▼
  2. Score — slide a 40–60 s window over the transcript, score each
     window on numbers, hook words, questions, vocal energy, speech
     density and repetition; snap the winner to word boundaries
        │
        ▼
  3. Forge — FFmpeg cuts the moment, reframes to 1080×1920 vertical,
     burns in karaoke subtitles (active word yellow #FFD60A, no black
     box), renders a thumbnail with an English headline (face sticker
     when libEGL is available — see Known limits)
        │
        ▼
  short.mp4 + thumbnail.png — ready to post
```

## Quick start

Requirements: **Node.js 18+**, **Python 3.10+**, **FFmpeg 6+**,
`faster-whisper` + `numpy` + `Pillow` (+ `mediapipe` for the face-sticker
thumbnail — optional, the thumbnail still builds without it), and the
Montserrat font (falls back to a default font if missing).

```bash
# 1. Install the Python pieces (once)
pip install faster-whisper numpy pillow mediapipe

# 2. Start the web app
node server.mjs            # http://localhost:3000  (or --port 4000)

# ...or run the pipeline directly on a file:
node pipeline/run.mjs <input-video> <outdir> [--model small]
```

Open http://localhost:3000, drop in a video, watch the six stages run, and
download the Short + thumbnail when it finishes. Recent jobs are listed on
the same page.

## How the moment is picked

No LLM, no paid API — a transparent heuristic over the same signals a human
editor looks for (weights in `pipeline/score.mjs`):

| Signal | Weight | What it measures |
| --- | --- | --- |
| Numbers | 0.30 | digits / % / × / juta / miliar — concrete claims hook viewers |
| Hook words | 0.20 | "ternyata", "rahasia", "kenapa", "naik", "rugi", "cuan", … (ID + EN) |
| Questions | 0.10 | question marks per sentence |
| Vocal energy | 0.15 | RMS audio energy vs. the video's 90th percentile |
| Speech density | 0.10 | words/second close to ~2.75 (not rushed, not dead air) |
| Repetition | 0.10 | a repeated phrase = a punchline being driven home |
| Boundaries | 0.05 | clean pauses before/after the window |
| Silence penalty | −0.10 | long internal gaps |
| Intro penalty | ×0.85 | windows starting before 60 s (skip the teaser) |

The winning window is snapped to word boundaries, so the Short starts and
ends on a spoken word, never mid-word. The thumbnail headline is extracted
from the moment's numbers ("50% → 100X").

## Project layout

```
clipforge/
├── server.mjs            zero-dependency Node server (upload UI + jobs API)
├── public/               upload page (index.html, app.js, style.css)
├── pipeline/
│   ├── run.mjs           orchestrator: probe → asr → score → captions → render → thumbnail
│   ├── asr.py            faster-whisper (int8 CPU) + word timestamps + energy track
│   ├── score.mjs         sliding-window moment scorer (see table above)
│   ├── captions.mjs      karaoke .ass: Montserrat Bold 64pt, yellow active word
│   ├── render.mjs        FFmpeg: blurred-fill 1080×1920, burned captions, AAC
│   ├── thumbnail.py      PIL thumbnail: English headline (+ BlazeFace face sticker when libEGL is available)
│   └── models/           blaze_face_short_range.tflite (MediaPipe, local)
├── jobs/                 per-upload job folders (created at runtime)
└── demo/                 end-to-end test input + outputs (see demo/README.md)
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for stage-by-stage detail and the
design decisions behind the prototype.

## Known limits (prototype, honest list)

- **Language:** ASR is forced to Indonesian (`--language id` in `asr.py`).
  English videos will transcribe poorly. Auto-detect is the obvious next step.
- **One moment only:** the pipeline returns a single best Short per upload.
  Multi-clip / ranked top-3 is not built yet.
- **Talking-head framing:** the vertical reframe is a blurred fill + full-width
  foreground; there is no face tracking or smart crop.
- **CPU speed:** ASR dominates the runtime, and it is very sensitive to
  what else the machine is doing. **Measured 2 Dec 2026 on this box
  (shared 1.5-CPU cell, 6 GB RAM, alongside three Remotion renders): a
  310 s input took 23.5 min end-to-end (ASR 17.7 min, render 5.3 min);
  a 60 s input through the web server took 19.9 min (ASR 15.1 min).**
  Even the tiny model took ~4 min for 55 s of audio. For a snappy live
  demo, use a quiet machine, a GPU, or a faster/lighter ASR path.
  A 90-minute podcast on this box would take hours — chunked/parallel
  ASR is a planned improvement.
- **No upload auth / no rate limiting:** a local demo server, not a hosted
  service. Do not expose it to the internet as-is.
- **Thumbnail face sticker needs libEGL.** MediaPipe's native library
  fails to load without `libEGL.so.1` (`apt-get install libegl1`); on
  this box `apt-get update` hangs on the network, so the sticker is
  currently skipped and the thumbnail builds from frame + headline
  alone (graceful fallback, verified).
- **Thumbnail font path** is `/home/hatch/.fonts/Montserrat-Bold.ttf` — set
  `FONT_BOLD` in `pipeline/thumbnail.py` on another machine (it degrades to
  the PIL default font if the file is missing).
- **The scorer is heuristic, not semantic:** it finds punchy, number-rich,
  high-energy speech. It cannot tell a great story from a loud ramble.

## License

MIT. ClipForge AI is a new project built for SLAY HACKS 2026; it reuses
patterns proven in the author's Clip Factory work (faster-whisper ASR,
karaoke subtitle design, FFmpeg vertical rendering) as its foundation.
