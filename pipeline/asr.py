#!/usr/bin/env python3
"""ClipForge AI — Stage 1: ASR.

Transcribes the input video's audio with faster-whisper (local, no API key)
and writes word-level timestamps plus a per-second audio-energy track that
the moment scorer uses as an "excitement" signal.

Usage:
    python3 asr.py <input-video> <outdir> [--model small] [--language id]

Outputs in <outdir>:
    words.json      [{word, start, end}] — start/end in seconds, source time
    transcript.txt  full transcript (segments joined)
    segments.json   [{text, start, end}] — whisper segments
    energy.json     [{t, rms}] — RMS audio energy every 0.5 s (0..1, normalised)

Model default is "small": on a CPU-only box it is the best speed/accuracy
trade-off for Indonesian speech; use --model medium when RAM allows.
Proven pattern from the Clip Factory / Opus-clip work (faster-whisper,
int8, cpu, word_timestamps=True, vad_filter=True).
"""
import argparse
import json
import math
import os
import subprocess
import sys

import numpy as np


def decode_audio(path):
    """Decode to 16 kHz mono float32 via ffmpeg (proven reliable)."""
    cmd = ["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", "16000",
           "-f", "f32le", "-"]
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


def energy_track(audio, sr=16000, step=0.5):
    """RMS energy per step seconds, normalised to the 95th percentile."""
    n = int(sr * step)
    out = []
    if len(audio) == 0:
        return out
    rms = []
    for i in range(0, len(audio), n):
        chunk = audio[i:i + n]
        rms.append(float(np.sqrt(np.mean(chunk * chunk))) if len(chunk) else 0.0)
    p95 = sorted(rms)[int(len(rms) * 0.95)] if rms else 0.0
    if p95 <= 0:
        p95 = 1.0
    for i, r in enumerate(rms):
        out.append({"t": round(i * step, 2), "rms": round(min(1.0, r / p95), 3)})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("outdir")
    ap.add_argument("--model", default="small")
    ap.add_argument("--language", default="id")
    args = ap.parse_args()

    os.makedirs(args.outdir, exist_ok=True)

    audio = decode_audio(args.input)
    duration = len(audio) / 16000
    print(f"audio: {duration:.1f}s, model: {args.model}", flush=True)

    from faster_whisper import WhisperModel
    model = WhisperModel(args.model, device="cpu", compute_type="int8")
    segments, info = model.transcribe(
        audio, language=args.language, word_timestamps=True, vad_filter=True)
    print(f"detected language: {info.language} "
          f"(prob {info.language_probability:.2f})", flush=True)

    words, seg_list, full_text = [], [], []
    for seg in segments:
        seg_list.append({"text": seg.text.strip(),
                         "start": round(float(seg.start), 2),
                         "end": round(float(seg.end), 2)})
        full_text.append(seg.text.strip())
        for w in seg.words:
            words.append({"word": w.word.strip(),
                          "start": round(float(w.start), 2),
                          "end": round(float(w.end), 2)})

    with open(os.path.join(args.outdir, "words.json"), "w", encoding="utf-8") as f:
        json.dump(words, f, ensure_ascii=False, indent=1)
    with open(os.path.join(args.outdir, "transcript.txt"), "w", encoding="utf-8") as f:
        f.write(" ".join(full_text).strip() + "\n")
    with open(os.path.join(args.outdir, "segments.json"), "w", encoding="utf-8") as f:
        json.dump(seg_list, f, ensure_ascii=False, indent=1)
    with open(os.path.join(args.outdir, "energy.json"), "w", encoding="utf-8") as f:
        json.dump(energy_track(audio), f)

    print(f"words: {len(words)}, segments: {len(seg_list)}", flush=True)
    if words:
        print(f"first: {words[0]}", flush=True)
        print(f"last: {words[-1]}", flush=True)


if __name__ == "__main__":
    main()
