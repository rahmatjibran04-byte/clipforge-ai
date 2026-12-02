#!/usr/bin/env python3
"""ClipForge AI — Stage 5: thumbnail.

Builds a 1080x1920 Shorts thumbnail from a frame of the rendered Short:
English headline in Montserrat Bold (white, black outline) over a bottom
gradient, plus — when a face is found — the speaker's face as a rounded
sticker cutout with a white border (the Clip Factory thumbnail pattern:
English text, face sticker, no red arrow).

Face detection uses MediaPipe BlazeFace (local .tflite, no network at
runtime). If no face is found, or the model file is missing, the thumbnail
is still produced from frame + headline alone (graceful fallback).

Usage:
    python3 thumbnail.py <frame.png> <headline> <out.png> [--no-sticker]
"""
import argparse
import os
import sys

from PIL import Image, ImageDraw, ImageFont, ImageFilter

FONT_BOLD = "/home/hatch/.fonts/Montserrat-Bold.ttf"
MODEL = os.path.join(os.path.dirname(__file__), "models",
                     "blaze_face_short_range.tflite")


def load_font(size):
    try:
        return ImageFont.truetype(FONT_BOLD, size)
    except OSError:
        return ImageFont.load_default()


def fit_text(draw, text, max_w, start_size=170, min_size=70):
    """Shrink the font until the text fits max_w. Returns (font, lines)."""
    # Split on the arrow first (two-line "50% -> 100X" style), else word-wrap.
    if "→" in text:
        raw_lines = [p.strip() for p in text.split("→")]
        lines = [raw_lines[0] + " →", raw_lines[1]] if len(raw_lines) == 2 else raw_lines
    else:
        lines = [text]
    size = start_size
    while size > min_size:
        font = load_font(size)
        if all(draw.textlength(ln, font=font) <= max_w for ln in lines):
            return font, lines
        size -= 10
    font = load_font(min_size)
    # Last resort: word-wrap the longest line.
    out = []
    for ln in lines:
        words, cur = ln.split(), ""
        for w in words:
            test = (cur + " " + w).strip()
            if draw.textlength(test, font=font) <= max_w or not cur:
                cur = test
            else:
                out.append(cur)
                cur = w
        if cur:
            out.append(cur)
    return font, out


def rounded_mask(size, radius):
    from PIL import Image as _I
    mask = _I.new("L", size, 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle([0, 0, size[0] - 1, size[1] - 1], radius=radius, fill=255)
    return mask


def face_sticker(img, max_w=400):
    """Detect the largest face, return a rounded sticker image or None."""
    if not os.path.exists(MODEL):
        return None
    try:
        import mediapipe as mp
        from mediapipe.tasks import python
        from mediapipe.tasks.python import vision
    except ImportError:
        return None
    try:
        tmp = "/tmp/clipforge_face_tmp.png"
        img.convert("RGB").save(tmp)
        base = python.BaseOptions(model_asset_path=MODEL)
        opts = vision.FaceDetectorOptions(base_options=base,
                                          min_detection_confidence=0.5)
        detector = vision.FaceDetector.create_from_options(opts)
        result = detector.detect(mp.Image.create_from_file(tmp))
        if not result.detections:
            return None
        det = max(result.detections,
                  key=lambda d: d.bounding_box.width * d.bounding_box.height)
        b = det.bounding_box
        # Expand the box 1.6x around its centre, clamp to the image.
        cx, cy = b.origin_x + b.width / 2, b.origin_y + b.height / 2
        w = h = int(max(b.width, b.height) * 1.6)
        x0 = max(0, int(cx - w / 2)); y0 = max(0, int(cy - h / 2))
        x1 = min(img.width, x0 + w); y1 = min(img.height, y0 + h)
        crop = img.crop((x0, y0, x1, y1)).convert("RGB")
        crop = crop.resize((max_w, max_w), Image.LANCZOS)
        # White border + rounded corners.
        border = 12
        canvas = Image.new("RGB", (max_w + border * 2, max_w + border * 2), "white")
        canvas.paste(crop, (border, border))
        mask = rounded_mask(canvas.size, 70)
        sticker = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        sticker.paste(canvas, (0, 0), mask)
        return sticker
    except Exception as e:
        print(f"face sticker skipped: {e}", file=sys.stderr)
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("frame")
    ap.add_argument("headline")
    ap.add_argument("out")
    ap.add_argument("--no-sticker", action="store_true")
    args = ap.parse_args()

    img = Image.open(args.frame).convert("RGB")
    if img.size != (1080, 1920):
        img = img.resize((1080, 1920), Image.LANCZOS)
    img = img.filter(ImageFilter.GaussianBlur(0))  # no-op, keeps the chain explicit

    # Bottom gradient for text readability (thumbnail gradient, not a
    # subtitle box — subtitles never get a background).
    grad = Image.new("L", (1, 1920))
    grad.putdata([int(255 * max(0, (y - 1050) / 870) ** 1.4 * 0.72)
                  for y in range(1920)])
    grad = grad.resize((1080, 1920))
    black = Image.new("RGB", (1080, 1920), (0, 0, 0))
    img = Image.composite(black, img, grad)

    draw = ImageDraw.Draw(img)

    # Face sticker, top-left.
    if not args.no_sticker:
        sticker = face_sticker(img)
        if sticker is not None:
            img.paste(sticker, (60, 90), sticker)
            draw = ImageDraw.Draw(img)
            print("face sticker: yes", flush=True)
        else:
            print("face sticker: no face found / model missing", flush=True)

    # Headline, lower third, centred.
    headline = (args.headline or "").strip()
    if headline:
        font, lines = fit_text(draw, headline, 920)
        line_h = int(font.size * 1.15)
        total_h = line_h * len(lines)
        y = 1920 - 320 - total_h
        for ln in lines:
            w = draw.textlength(ln, font=font)
            x = (1080 - w) / 2
            draw.text((x, y), ln, font=font, fill="white",
                      stroke_width=max(4, font.size // 14), stroke_fill="black")
            y += line_h

    img.save(args.out, "PNG")
    print(f"thumbnail: {args.out} ({img.size[0]}x{img.size[1]})", flush=True)


if __name__ == "__main__":
    main()
