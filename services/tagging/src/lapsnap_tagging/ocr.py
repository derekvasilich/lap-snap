"""Plate reading with RapidOCR (PaddleOCR PP-OCR detection + recognition models, ONNX on CPU).

v1 reads all text in the frame and leaves it to the roster constraint to keep plate numbers.
A dedicated plate/number detector (trained on reviewed photos) replaces the whole-frame text
detection once there is labelled data; the ``PlateReader`` interface stays the same.

Small numbers (a CX number pinned on a sleeve is ~40 px tall on a 2048 px photo) often come back
partial from the whole-frame pass: "26" for 266. So every read containing a digit gets a second,
zoomed look: crop around it with a margin, enlarge, read again. Both reads are returned and the
roster constraint keeps the best match.
"""

from __future__ import annotations

import io
from typing import Any

import numpy as np
from PIL import Image, ImageOps

from .pipeline import TextRead

Pixels = np.ndarray[Any, np.dtype[np.uint8]]
Box = tuple[float, float, float, float]

# Plates are big on a camera original; this keeps OCR fast without losing them.
OCR_LONG_EDGE = 2400

# Zoomed second read: margin around the read (in multiples of its size, each side), how much
# to enlarge the crop, the largest enlarged crop, and how many zooms per photo at most.
ZOOM_MARGIN = 1.0
ZOOM_SCALE = 3
ZOOM_MAX_EDGE = 1200
ZOOM_MAX_READS = 12


def prepare(image: bytes, long_edge: int = OCR_LONG_EDGE) -> Pixels:
    """Decode, apply EXIF rotation, downscale, RGB → BGR array (OpenCV order)."""
    with Image.open(io.BytesIO(image)) as img:
        upright = ImageOps.exif_transpose(img).convert("RGB")
    upright.thumbnail((long_edge, long_edge))
    return np.asarray(upright)[:, :, ::-1].copy()


def zoom_region(box: Box, width: int, height: int) -> tuple[int, int, int, int]:
    """Pixel crop (left, top, right, bottom) around a normalized box: a square ZOOM_MARGIN
    times the box's longer side on each side, clamped to the image."""
    x, y, w, h = box[0] * width, box[1] * height, box[2] * width, box[3] * height
    half = max(w, h) * (0.5 + ZOOM_MARGIN)
    cx, cy = x + w / 2, y + h / 2
    left, top = max(0, int(cx - half)), max(0, int(cy - half))
    right, bottom = min(width, int(cx + half)), min(height, int(cy + half))
    return left, top, right, bottom


def _wants_zoom(read: TextRead) -> bool:
    return any(c.isdigit() for c in read.text)


class RapidOcrReader:
    def __init__(self, engine: Any | None = None) -> None:
        if engine is None:
            from rapidocr_onnxruntime import RapidOCR  # pyright: ignore[reportMissingTypeStubs]

            engine = RapidOCR()
        self._engine = engine

    def _run(self, pixels: Pixels) -> list[tuple[list[tuple[float, float]], str, float]]:
        result, _ = self._engine(pixels)
        return [
            ([(float(p[0]), float(p[1])) for p in box], str(text), float(score))
            for box, text, score in result or []
        ]

    def read(self, image: bytes) -> list[TextRead]:
        pixels = prepare(image)
        h, w = pixels.shape[:2]

        def to_read(
            points: list[tuple[float, float]],
            text: str,
            score: float,
            offset: tuple[float, float] = (0, 0),
            scale: float = 1,
        ) -> TextRead:
            xs = [offset[0] + px / scale for px, _ in points]
            ys = [offset[1] + py / scale for _, py in points]
            return TextRead(
                text=text,
                score=score,
                box=(min(xs) / w, min(ys) / h, (max(xs) - min(xs)) / w, (max(ys) - min(ys)) / h),
            )

        reads = [to_read(*r) for r in self._run(pixels)]
        zoomed: list[TextRead] = []
        for read in [r for r in reads if _wants_zoom(r)][:ZOOM_MAX_READS]:
            left, top, right, bottom = zoom_region(read.box, w, h)
            if right - left < 2 or bottom - top < 2:
                continue
            scale = min(ZOOM_SCALE, ZOOM_MAX_EDGE / max(right - left, bottom - top))
            crop = Image.fromarray(pixels[top:bottom, left:right])
            size = (round((right - left) * scale), round((bottom - top) * scale))
            enlarged = np.asarray(crop.resize(size, Image.Resampling.LANCZOS)).copy()
            zoomed += [to_read(*r, offset=(left, top), scale=scale) for r in self._run(enlarged)]
        return reads + zoomed
