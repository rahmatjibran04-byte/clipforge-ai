# ClipForge AI — Architecture

A one-flow prototype: **upload → transcribe → score → caption → render →
thumbnail**. Every stage is a small, replaceable program; the orchestrator
(`pipeline/run.mjs`) only wires them together and records `job.json` /
`summary.json` at each boundary so the web UI can poll progress.

## Stages

### 0. Probe (`run.mjs` → ffprobe)

Reads duration, resolution, codecs. Rejects files with no video or no audio
(the agent needs speech to work with). No re-encode here — the input is used
as-is downstream.

### 1. ASR (`pipeline/asr.py`)

- Decodes audio to 16 kHz mono float32 via FFmpeg, then runs
  **faster-whisper** (`small`, int8, CPU, `word_timestamps=True`,
  `vad_filter=True`, language forced to `id`).
- Outputs `words.json` (`[{word, start, end}]`), `segments.json`,
  `transcript.txt`, and `energy.json` — RMS energy every 0.5 s, normalised
  to the 95th percentile (0..1).
- Why `small`: on a CPU-only box it is the best speed/accuracy trade-off
  for Indonesian speech; `medium` is one flag away (`--model medium`) when
  RAM allows. This exact pattern (faster-whisper, int8, VAD) is proven in
  the author's Clip Factory pipeline.
- **Gotcha — always pass audio as a numpy array, never as a file path.**
  On this box the installed PyAV is too old for the faster-whisper version
  (`av.open()` rejects the `metadata_errors` kwarg), so
  `model.transcribe("file.wav")` raises `TypeError`. `asr.py` decodes with
  FFmpeg itself and passes the array, which works. If you upgrade PyAV,
  the file-path form may work again — but the array form is also faster
  (no second decode) so it stays.
- **Gotcha — memory.** The `small` model holds ~1.2 GB RSS while
  transcribing. On a 6 GB box shared with other jobs that is enough to
  trigger the OOM killer (it happened during our own testing when a second
  model instance was started in parallel). Never run two transcriptions at
  once on this box.

### 2. Score (`pipeline/score.mjs`)

Slides a window over the word list in 5 s steps. Each candidate is 40–60 s
of speech, snapped to word boundaries; windows that are too long are trimmed
back to the last sentence end, windows that are too short are extended to
the next sentence end. Scoring (see README for the table):

```
score = 0.30·numbers + 0.20·hook + 0.10·question + 0.15·energy
      + 0.10·density + 0.10·repetition + 0.05·boundary − 0.10·silence
      (× 0.85 if the window starts before 60 s — skip the intro/teaser)
```

The winner's headline is extracted from its numbers: `50% → 100X`,
`51X`, `3 JUTA`, … `moment.json` also keeps the top-5 candidates with
breakdowns, so the choice is inspectable and debuggable — no black box.

### 3. Captions (`pipeline/captions.mjs`)

Groups the moment's words into chunks (≤ 5 words, ≤ 3 s, broken at
sentence ends and at silences > 1 s) and writes an ASS file — **one
Dialogue event per word**, each showing its chunk's text with the active
word coloured yellow via an explicit `{\c}` override and the rest white.

Why per-word events instead of the classic `\k` karaoke sweep: **`\k`
does not render with correct word timing in this box's FFmpeg/libass
build.** Verified with a controlled test on 2 Dec 2026
(`{\k100}HELLO {\k100}WORLD`, 0–3 s): at t=0.5 s the LAST word was
yellow, at t=1.5/2.5 s nothing was yellow; `\kf` fared no better.
Per-word events are anchored to the real word timestamps, so the
highlight can never drift, in any ASS renderer. (The sweep's timing in
the test was also consistent with libass filling the *sung* portion
with the primary colour and the *unsung* portion with secondary — the
opposite of the usual assumption — but per-word events make the
question moot.)

- Montserrat Bold 64 pt, white, black outline 5 px + shadow 2 px,
  **no black background box** (the locked Clip Factory subtitle look).
- Active word yellow `#FFD60A`; following words white.
- `MarginV 280` — talking-head layout, subtitles sit low and clear of
  faces. All timestamps are re-based so t=0 is the moment start, matching
  the trimmed render exactly.

### 4. Render (`pipeline/render.mjs`)

Pure FFmpeg, no browser render (a Remotion/Chromium render is ~10× slower
on this box, and the prototype must finish in minutes):

```
[0:v] trim + fps=30 → split → blurred fill 1080×1920 (gblur sigma 40)
                                + foreground scaled to 1080 wide
                                → overlay centred → ass=captions.ass
[0:a] atrim to the same window
→ libx264 CRF 18, yuv420p, 30 fps, AAC 128 kbps, +faststart
```

Trim uses the `trim`/`atrim` filters (not `-ss`) so burned captions stay
sample-accurate with the audio. A thumbnail source frame is grabbed from
the rendered Short at a caption-free peak-energy second (see
`thumbSecond` in `run.mjs`): the frame must come from a speech gap,
otherwise a burned-in subtitle line leaks into the thumbnail.

### 5. Thumbnail (`pipeline/thumbnail.py`)

PIL composition from the rendered frame (1080×1920):

1. Bottom gradient (dark, up to 72%) for text readability — a thumbnail
   gradient, never a subtitle box.
2. Face sticker: MediaPipe **BlazeFace** (local `.tflite`, no network)
   finds the largest face; it is cropped 1.6×, resized, given a white
   border + rounded corners, and pasted top-left. If no face is found (or
   the model is missing) the thumbnail still builds from frame + headline.
   **Known gap:** on this box the sticker never runs — MediaPipe's native
   library needs `libEGL.so.1`, which is not installed and cannot be
   fetched here (`apt-get update` hangs on the network). Install
   `libegl1` on a machine with working apt to enable it.
3. English headline in Montserrat Bold, centred in the lower third, white
   with a black stroke, auto-shrunk to fit (170 → 70 pt). Arrow headlines
   (`50% → 100X`) split across two lines.

## Web server (`server.mjs`)

Pure Node.js, **zero dependencies** (the hackathon box has no npm install
budget to waste, and the server must run anywhere Node runs):

- `GET /` — the upload page (drag & drop, progress bar, six-stage tracker,
  result player + downloads, recent jobs).
- `POST /api/upload` — streaming multipart parser; the file is written
  straight to `jobs/<id>/input.*`, never buffered in memory. 1 GB cap.
- `GET /api/job/<id>` — the pipeline's `job.json` (stage / progress /
  result or error). `GET /api/jobs` — the 10 most recent jobs.
- `GET /jobs/<id>/<file>` — result files, allow-listed
  (`short.mp4`, `thumbnail.png`, `moment.json`, …).
- Each upload spawns `node pipeline/run.mjs` as a child process with its
  stdout/stderr going to `jobs/<id>/pipeline.log`.

## Design decisions

- **File upload, not YouTube URLs.** yt-dlp downloads are flaky (audio
  tracks that cut out after ~8 s, section downloads that start ~10 s early
  on keyframe boundaries — both hit during our own testing) and a URL
  fetcher is a ToS grey area for a demo. A file upload is honest, robust,
  and what a creator actually has: the source file.
- **Heuristic scoring, not an LLM.** Zero API keys, zero cost, fully
  deterministic, and every point of the score is explainable. The trade-off
  is real: it cannot judge story or meaning, only measurable punch.
- **FFmpeg render, not Remotion.** Remotion gives prettier motion graphics
  but renders ~0.3–0.45 s/frame through Chromium on this box; a 50 s Short
  would take 8–15 minutes. FFmpeg does it in ~1 minute with the same
  karaoke look.
- **Local-first.** faster-whisper, BlazeFace, FFmpeg — everything runs on
  the machine. No data leaves it, which is also the honest privacy story
  for the demo.

## What is deliberately out of scope

Multi-clip output, face-tracked smart crop, auto language detection,
semantic (LLM) moment selection, user accounts, hosted deployment, and any
YouTube integration. Each is a real next step; none of them is needed to
prove the core loop works.
