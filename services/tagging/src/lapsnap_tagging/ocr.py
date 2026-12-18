"""Plate reading with RapidOCR (PaddleOCR PP-OCR detection + recognition models, ONNX on CPU).

v1 reads all text in the frame and leaves it to the roster constraint to keep plate numbers.
A dedicated plate/number detector (trained on reviewed photos) replaces the whole-frame text
detection once there is labelled data; the ``PlateReader`` interface stays the same.

Small numbers (a CX number pinned on a sleeve is ~40 px tall on a 2048 px photo) often come back
partial from the whole-frame pass: "26" for 266. So every read containing a digit gets a second,
zoomed look: crop around it with a margin, enlarge, read again. Both reads are returned and the
roster constraint keeps the best match.

Every rider kit matching finds gets a third look (``read_chests``): their upper body, at full
resolution and enlarged. That finds plates the whole frame missed (8 more riders on the
Christie Cross benchmark) and reads jersey text ("MIDWEEK", "GCC Guelph Cycling Club") for the
reviewer. Each shoulder/sleeve also gets its own crop: plates pinned there sit at the edge of
the rider's box, which the chest crop trims (3 more riders on the benchmark).
"""

from __future__ import annotations

import io
from collections.abc import Sequence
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

# Chest reads: the part of a rider box read (fractions of its width/height), the resolution
# the crop comes from, and the largest enlarged crop.
CHEST_SIDE = 0.1
CHEST_TOP = 0.08
CHEST_BOTTOM = 0.55
CHEST_LONG_EDGE = 6000
CHEST_MAX_EDGE = 1000
# Plates pinned on a shoulder or sleeve sit at the edge of the rider's box, outside the chest
# crop: each side also gets a narrow crop (this fraction of the box's width), which is small
# enough to be enlarged the full amount (a wider chest crop loses other plates to less zoom).
SLEEVE_WIDTH = 0.3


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


def chest_region(box: Box, width: int, height: int) -> tuple[int, int, int, int]:
    """Pixel crop (left, top, right, bottom) of a rider's upper body."""
    x, y, w, h = box
    left, right = int((x + CHEST_SIDE * w) * width), int((x + (1 - CHEST_SIDE) * w) * width)
    top, bottom = int((y + CHEST_TOP * h) * height), int((y + CHEST_BOTTOM * h) * height)
    return max(0, left), max(0, top), min(width, right), min(height, bottom)


def sleeve_regions(box: Box, width: int, height: int) -> list[tuple[int, int, int, int]]:
    """Pixel crops of a rider's left and right shoulder/sleeve, at chest height."""
    x, y, w, h = box
    top, bottom = int((y + CHEST_TOP * h) * height), int((y + CHEST_BOTTOM * h) * height)
    edges = [(x, x + SLEEVE_WIDTH * w), (x + (1 - SLEEVE_WIDTH) * w, x + w)]
    return [
        (max(0, int(a * width)), max(0, top), min(width, int(b * width)), min(height, bottom))
        for a, b in edges
    ]


def _to_read(
    points: list[tuple[float, float]],
    text: str,
    score: float,
    size: tuple[int, int],
    offset: tuple[float, float] = (0, 0),
    scale: float = 1,
) -> TextRead:
    """An OCR box in crop pixels → a read with a box normalized to the whole photo."""
    w, h = size
    xs = [offset[0] + px / scale for px, _ in points]
    ys = [offset[1] + py / scale for _, py in points]
    return TextRead(
        text=text,
        score=score,
        box=(min(xs) / w, min(ys) / h, (max(xs) - min(xs)) / w, (max(ys) - min(ys)) / h),
    )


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

    def _read_crop(
        self, pixels: Pixels, region: tuple[int, int, int, int], max_scale: float, max_edge: int
    ) -> list[TextRead]:
        left, top, right, bottom = region
        h, w = pixels.shape[:2]
        if right - left < 2 or bottom - top < 2:
            return []
        scale = min(max_scale, max_edge / max(right - left, bottom - top))
        crop = Image.fromarray(pixels[top:bottom, left:right])
        size = (round((right - left) * scale), round((bottom - top) * scale))
        enlarged = np.asarray(crop.resize(size, Image.Resampling.LANCZOS)).copy()
        return [_to_read(*r, (w, h), offset=(left, top), scale=scale) for r in self._run(enlarged)]

    def read(self, image: bytes) -> list[TextRead]:
        pixels = prepare(image)
        h, w = pixels.shape[:2]
        reads = [_to_read(*r, (w, h)) for r in self._run(pixels)]
        zoomed: list[TextRead] = []
        for read in [r for r in reads if _wants_zoom(r)][:ZOOM_MAX_READS]:
            region = zoom_region(read.box, w, h)
            zoomed += self._read_crop(pixels, region, ZOOM_SCALE, ZOOM_MAX_EDGE)
        return reads + zoomed

    def read_chests(self, image: bytes, riders: Sequence[Box]) -> list[list[TextRead]]:
        """Text on each rider's upper body (rider boxes normalized to the photo), per rider."""
        if not riders:
            return []
        pixels = prepare(image, CHEST_LONG_EDGE)
        h, w = pixels.shape[:2]
        return [
            self._read_crop(pixels, chest_region(box, w, h), 3, CHEST_MAX_EDGE)
            + [
                read
                for region in sleeve_regions(box, w, h)
                for read in self._read_crop(pixels, region, 3, CHEST_MAX_EDGE)
                if read.text.isdigit()  # only numbers: the chest crop has the jersey text
            ]
            for box in riders
        ]
