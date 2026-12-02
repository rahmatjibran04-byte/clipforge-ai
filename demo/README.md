# ClipForge AI — end-to-end demo test

This folder holds the prototype's own verification run: one real long video
in, one Short + thumbnail out, using only the pipeline in `../pipeline/`.

## Test input

- `test-input.mp4` — 310.0 s, 1280×720 H.264 30 fps + AAC, 52.8 MB.
- Source: the Leon Hartono × Bevan Pramudito podcast episode
  "Persiapan Financial Freedom Di Next Bull Market" (YouTube `3HJPIe6GmNo`),
  minutes 17:00–22:00 — the segment that contains the known-good moment
  19:31–20:22 ("50% Porto, Naik 100X", 50.68 s).
- How it was built (the honest part):
  - Video: `yt-dlp --download-sections "*1020-1320"` (720p). The section
    download starts on a keyframe boundary, so the file actually covers
    310 s, not 300 s.
  - Audio: the muxed download's own Opus track was verified intact (RMS
    ~2000–2800 in every 10 s window, no silence), but the input was still
    rebuilt with the known-good full-episode audio
    (`~/workspace/clip-factory/3HJPIe6GmNo/full_audio.webm`).
  - Alignment: cross-correlating the download's audio against the full
    audio (two independent 60 s chunks agree) puts the file's t=0 at
    original 1010.021 s, so the known moment sits at file time 161–212 s.
  - The clean MP4 was then muxed with FFmpeg (`-ss 1010.021` on the full
    audio, H.264 CRF 18, AAC 128k).
- `test-input-raw.webm` (18.25 MB, AV1 + Opus) is the untouched download,
  kept for reference. `raw-audio.wav` / `ref-audio.wav` are the 16 kHz mono
  extracts used for the alignment check.

## Expected result

The scorer should pick a window overlapping **file time 161–212 s**
(original 1171–1222 s, "50% Porto, Naik 100X"). If it picks a different
window, that is a finding, not a failure — the scorer is heuristic and the
right check is whether the picked moment is coherent and punchy on its own
merits.

## Outputs (`out/`)

- `short.mp4` — the rendered Short (1080×1920, H.264 CRF 18, AAC).
- `thumbnail.png` — 1080×1920 thumbnail (English headline + face sticker).
- `moment.json` — the winning window, score breakdown, top-5 candidates.
- `captions.ass` — the karaoke subtitles burned into the Short.
- `summary.json` — per-stage timings + total.
- `job.json` — stage/progress record.
- `asr/words.json`, `asr/transcript.txt`, `asr/energy.json` — the ASR stage.

## How to re-run it

```bash
cd ~/workspace/earn-money/slay-hacks-2026/clipforge
node pipeline/run.mjs demo/test-input.mp4 demo/out --model small
```

## Verified run (2 Dec 2026, ~15:42–16:05 WIB + fixes to ~16:26 WIB)

- Date / box: 2 Dec 2026, this box (4 vCPUs visible, 1.5 shared CPUs,
  6 GB RAM, shared with three Remotion renders).
- Pipeline run 3 (the verified one): **DONE, exit 0, total 1,411 s
  (23.5 min)** — probe 2 s, **ASR 1,060 s (17.7 min)**, score 2 s,
  captions 1 s, render 321 s, thumbnail 24 s. Model: faster-whisper
  `small`, int8 CPU.
- ASR: **799 words, 91 segments**, language detected `id` (prob 1.00).
  Transcript is good enough to score on (key numbers survive; "Trump"
  comes out as "tram", "warm dragon" is garbled somewhere).
- Moment picked: **155.44–210.46 s (55.02 s), score 0.752, headline
  "50% → 100X"** (after the headline fix; first run said "50 → 100").
  Breakdown: numbers 1.0, hook 1.0, question 0.14, energy 0.71,
  density 0.9, repetition 0.5, boundary 0.64, silence 0.41.
- Overlap with the known-good 161–212 s window: **49.5 s of the 51 s
  moment (97%)** — the scorer found the right moment. Winner beat the
  runner-up (130.02–189.8 s, 0.743) by only 0.009.
- Short: **1080×1920, 30 fps, H.264 CRF 18 + AAC, 55.02 s, 9.8 MB**,
  audio present. Karaoke verified frame-by-frame after the fix:
  at short t=50.0 "naik" is yellow, at t=50.9 "100x." is yellow, at
  t=4.85 "biasanya" is yellow — the active word tracks the audio.
  No black subtitle box. Audio sync verified by independent tiny-model
  ASR of the short: moment start, "biasanya" ~4.8 s, "100x" ~50.7–51.5 s
  and "51x" at the end all line up (tiny's word accuracy is poor on this
  code-switched speech — similarity 0.283 — but the anchor words and
  timings match).
- Thumbnail: **1080×1920 PNG**, headline "50% → 100X", frame from the
  caption-free peak-energy second (file t=190). **No face sticker**:
  MediaPipe needs libEGL.so.1, which is missing on this box
  (`apt-get update` hangs on the network here); the thumbnail builds
  fine without it. Fix on a machine with working apt:
  `apt-get install libegl1`.
- Server test (same day, port 4000, 60 s clip upload): **job
  f73bebd3, DONE, total 1,192 s (19.9 min)** — ASR 903 s, render 259 s.
  Upload → polling → download of short.mp4 (1080×1920, 59.68 s) and
  thumbnail.png (1080×1920) all returned HTTP 200. Same headline
  "50% → 100X" on the 60 s input. Note: the 60 s clip's transcript is
  noisier than the 310 s run's on the same audio (Whisper output varies
  with input windowing; "Trump" came out as "tarung" plus one hallucinated
  Korean token) — the scorer still picked the right numbers.
- QA frame evidence: `out/qa/` (12 frames: first-pass checks, karaoke
  sweep mapping, fixed-version checks).

## Notes

- Runs 1 and 2 never finished: run 1 was killed by a VM/runtime restart
  during ASR (~15 min in); run 2 was OOM-killed at ~14 min — my own
  parallel benchmark loaded a second model instance next to the running
  one and the 6 GB box ran out. Lesson: **never run two transcriptions
  at once on this box** (small holds ~1.2 GB RSS).
- ASR dominates the runtime on this CPU-only box and is very sensitive to
  other jobs sharing the machine. Even the tiny model took 234 s for
  55 s of audio. A live demo wants a quiet machine, a GPU, or a
  faster/lighter ASR path.
- Three bugs found by verification and fixed in the code (see
  `summary.json` notes): karaoke `\k` timing, headline units,
  thumbnail subtitle fragment.
- **Fix 4 (3 Dec ~01:10 WIB): subtitle jumping ("loncat").** The old
  `captions.ass` had 23 overlapping per-word events (chunk-boundary
  tail/lead-in collision); libass stacked them as two lines from t=0.91 s
  onward. `pipeline/captions.mjs` now normalises the event timeline
  (no overlap, no mid-phrase gap, real pauses kept). New `captions.ass`
  (0 overlaps, 136 events) + re-rendered `short.mp4` (55.02 s, same
  audio) verified in `out/qa/QA-REPORT-subtitle-fix.md` — 9 after-frames,
  single stable line, active word yellow. Before-frames in
  `out/qa/fix-subs-before/`, after-frames in `out/qa/fix-subs-after/`.
