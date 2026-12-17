"""Plate reading with RapidOCR (PaddleOCR PP-OCR detection + recognition models, ONNX on CPU).

v1 reads all text in the frame and leaves it to the roster constraint to keep plate numbers.
A dedicated plate/number detector (trained on reviewed photos) replaces the whole-frame text
detection once there is labelled data; the ``PlateReader`` interface stays the same.
"""

from __future__ import annotations

import io
from typing import Any

import numpy as np
from PIL import Image, ImageOps

from .pipeline import TextRead

# Plates are big on a camera original; this keeps OCR fast without losing them.
OCR_LONG_EDGE = 2400


def prepare(image: bytes, long_edge: int = OCR_LONG_EDGE) -> np.ndarray[Any, np.dtype[np.uint8]]:
    """Decode, apply EXIF rotation, downscale, RGB → BGR array (OpenCV order)."""
    with Image.open(io.BytesIO(image)) as img:
        upright = ImageOps.exif_transpose(img).convert("RGB")
    upright.thumbnail((long_edge, long_edge))
    return np.asarray(upright)[:, :, ::-1].copy()


class RapidOcrReader:
    def __init__(self, engine: Any | None = None) -> None:
        if engine is None:
            from rapidocr_onnxruntime import RapidOCR  # pyright: ignore[reportMissingTypeStubs]

            engine = RapidOCR()
        self._engine = engine

    def read(self, image: bytes) -> list[TextRead]:
        pixels = prepare(image)
        h, w = pixels.shape[:2]
        result, _ = self._engine(pixels)
        reads: list[TextRead] = []
        for box, text, score in result or []:
            xs = [float(p[0]) for p in box]
            ys = [float(p[1]) for p in box]
            reads.append(
                TextRead(
                    text=str(text),
                    score=float(score),
                    box=(
                        min(xs) / w,
                        min(ys) / h,
                        (max(xs) - min(xs)) / w,
                        (max(ys) - min(ys)) / h,
                    ),
                )
            )
        return reads
