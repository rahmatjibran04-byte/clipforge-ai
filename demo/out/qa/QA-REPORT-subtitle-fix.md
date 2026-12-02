# QA Report — Subtitle jump fix ("loncat")

Date: 3 Dec 2026 ~01:10 WIB. File under test: `out/short.mp4` (re-rendered
after the fix). Verdict: **PASS 9.5/10**.

## The defect (found by ukup while watching)

Subtitles jumped up and down from the very start of the video, not only
mid-video. Cause: per-word ASS events overlapped at chunk boundaries.
When two events are active at the same time, libass stacks them as two
lines, so the subtitle block jumps up (two lines) and drops back (one
line). The old `captions.ass` had **23 overlaps** (checker output, 136
events). The first overlap already starts at t=0.91 s, which is why ukup
saw it "sejak dari AWAL video". Two before-frames prove it:
`fix-subs-before/t0.98.png` (two lines: "bullish kayak gitu lu berapa" +
"Lu kalau misalnya di super") and `fix-subs-before/t10.90.png` (two lines:
"lumayan..." + "case gue sempat sizing").

## The fix (in `pipeline/captions.mjs`, not a manual .ass edit)

A global normalisation pass over the built event list:
- No overlap ever: `end[i] <= start[i+1]` (the old +0.10 s tail on a
  chunk's last word vs the -0.05 s lead-in on the next chunk's first word
  was the main collision).
- No gap inside one phrase: if the next word follows within 0.5 s (same
  chunk, or a MAX_WORDS break mid-phrase), `end[i] = start[i+1]`.
- Real pauses (>= 0.5 s between words: sentence ends, silences) keep
  their gap — the subtitle correctly disappears while nobody speaks.
- Unchanged: one event per word with explicit `{\c}` colour override,
  active word yellow #FFD60A, Montserrat Bold 64pt, no black box.

`captions.ass` was regenerated from the same ASR output (`out/asr/`,
no ASR re-run). `short.mp4` was re-rendered from the same input video
+ audio with the new .ass only (render 297 s); audio path untouched,
duration identical 55.02 s.

## Checker results on the new `captions.ass`

- Events: 136 (same count — no words lost).
- **Overlaps: 0** (was 23).
- Gaps > 5 ms: 7, all 0.43–1.07 s, all real pauses (sentence ends /
  silences). No mid-phrase gap remains.
- Exactly 1 active event at every reported boundary:
  t=0.98 "bullish", t=2.58 "percent...", t=5.08 "willing",
  t=8.15 "case", t=10.90 "lumayan...".

## Frame evidence (after fix, `fix-subs-after/`)

9 frames read and verified, all ONE subtitle line at the same stable
bottom position, active word yellow, no black box:

| t | on screen | active word |
|---|-----------|-------------|
| 0.10 | Lu kalau misalnya di super | kalau |
| 0.98 | bullish kayak gitu lu berapa | bullish |
| 1.20 | bullish kayak gitu lu berapa | bullish |
| 2.58 | percent... | percent... |
| 5.08 | willing buat taro? | willing |
| 8.15 | case gue sempat sizing | case |
| 10.90 | lumayan... | lumayan... |
| 50.00 | naik 100x. | naik |
| 51.00 | naik 100x. | 100x. |

Early seconds (t=0–2 s) were checked explicitly per ukup's note:
t=0.10, 0.30, 0.50, 0.98, 1.20, 1.80 — single line throughout, same
position as the mid-video frames.

## Score

**9.5/10.** The jumping defect is fully fixed (0 overlaps, single stable
line, yellow follows the voice). The 0.5 withheld is for the intended
behaviour that remains: subtitles disappear during the 7 real pauses
(0.43–1.07 s of silence) and the highlight leads each word by 0.02–0.05 s
by design — both accepted in the original demo QA.
