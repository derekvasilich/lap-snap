"""Models for kit matching, ONNX on CPU (both Apache-2.0):

- **YOLOX-S** (Megvii, COCO): finds people and bicycles. A rider is a person box joined with
  the bicycle under them, so the fingerprint covers kit, helmet *and* bike.
- **Youtu ReID** (Tencent Youtu Lab, via the OpenCV model zoo): a person re-identification
  model that turns a whole-rider crop into an appearance fingerprint. It's trained to tell
  people apart by their clothes and build at low resolution (256x128); nothing about a face is
  stored or compared.

On the Christie Cross benchmark, Youtu ReID picked the right rider as the closest match 79% of
the time, against 68% for DINOv2 features plus colour histograms (tried first).

Models are downloaded once (checksums pinned) into a cache directory; the Lambda image bakes
them in at build time.
"""

from __future__ import annotations

import hashlib
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

Pixels = np.ndarray[Any, np.dtype[np.uint8]]
Floats = np.ndarray[Any, Any]

MODELS = {
    "yolox_s": (
        "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.onnx",
        "c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063",
    ),
    "youtu_reid": (
        "https://huggingface.co/opencv/person_reid_youtureid/resolve/main/person_reid_youtu_2021nov.onnx",
        "0579683334d4b9440221606dcb461656dd0dc64143b18f48faedaced9b4f580d",
    ),
}


def ensure_model(name: str, directory: Path) -> Path:
    """The model file, downloaded and checksum-verified on first use."""
    url, sha256 = MODELS[name]
    path = directory / f"{name}.onnx"
    if not path.exists():
        directory.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".part")
        urllib.request.urlretrieve(url, tmp)
        tmp.rename(path)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != sha256:
        path.unlink()
        raise RuntimeError(f"{name}: checksum mismatch (got {digest})")
    return path


def _session(path: Path) -> Any:
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.log_severity_level = 3
    return ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])


# ── Detection ──────────────────────────────────────────────────────────────────────────────

PERSON, BICYCLE = 0, 1
YOLOX_SIZE = 640
YOLOX_STRIDES = (8, 16, 32)


@dataclass(frozen=True)
class Detection:
    label: int
    score: float
    # Normalized 0..1: x, y, w, h.
    box: tuple[float, float, float, float]


def letterbox(pixels: Pixels, size: int = YOLOX_SIZE) -> tuple[Floats, float]:
    """YOLOX input: scaled to fit, padded (114) at the bottom/right, CHW float, BGR."""
    h, w = pixels.shape[:2]
    ratio = min(size / h, size / w)
    resized = Image.fromarray(pixels[:, :, ::-1]).resize(
        (round(w * ratio), round(h * ratio)), Image.Resampling.BILINEAR
    )
    canvas = np.full((size, size, 3), 114, dtype=np.uint8)
    arr = np.asarray(resized)[:, :, ::-1]
    canvas[: arr.shape[0], : arr.shape[1]] = arr
    return canvas.transpose(2, 0, 1)[None].astype(np.float32), ratio


def decode_yolox(output: Floats, size: int = YOLOX_SIZE) -> Floats:
    """Raw YOLOX head output (1, N, 85) → (N, 85) with boxes as cx, cy, w, h in input pixels."""
    grids: list[Floats] = []
    strides: list[Floats] = []
    for stride in YOLOX_STRIDES:
        n = size // stride
        ys, xs = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
        grids.append(np.stack((xs, ys), -1).reshape(-1, 2).astype(np.float32))
        strides.append(np.full((n * n, 1), stride, dtype=np.float32))
    grid, stride_col = np.concatenate(grids), np.concatenate(strides)
    out = output[0].copy()
    out[:, :2] = (out[:, :2] + grid) * stride_col
    out[:, 2:4] = np.exp(out[:, 2:4]) * stride_col
    return out


def nms(boxes: Floats, scores: Floats, threshold: float = 0.45) -> list[int]:
    """Indices kept by non-maximum suppression; boxes as x1, y1, x2, y2."""
    order = list(np.argsort(-scores))
    areas = (boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])
    keep: list[int] = []
    while order:
        i = order.pop(0)
        keep.append(int(i))
        rest: list[int] = []
        for j in order:
            xx1, yy1 = max(boxes[i, 0], boxes[j, 0]), max(boxes[i, 1], boxes[j, 1])
            xx2, yy2 = min(boxes[i, 2], boxes[j, 2]), min(boxes[i, 3], boxes[j, 3])
            inter = max(0.0, xx2 - xx1) * max(0.0, yy2 - yy1)
            if inter / (areas[i] + areas[j] - inter + 1e-9) <= threshold:
                rest.append(int(j))
        order = rest
    return keep


def detections_from(
    decoded: Floats, ratio: float, width: int, height: int, min_score: float = 0.35
) -> list[Detection]:
    """People and bicycles from decoded YOLOX output, normalized to the original image."""
    found: list[Detection] = []
    for label in (PERSON, BICYCLE):
        scores = decoded[:, 4] * decoded[:, 5 + label]
        mask = scores >= min_score
        if not mask.any():
            continue
        cx, cy, w, h = (decoded[mask, k] / ratio for k in range(4))
        boxes = np.stack((cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2), 1)
        for i in nms(boxes, scores[mask]):
            x1, y1 = max(0.0, float(boxes[i, 0])), max(0.0, float(boxes[i, 1]))
            x2, y2 = min(float(width), float(boxes[i, 2])), min(float(height), float(boxes[i, 3]))
            if x2 > x1 and y2 > y1:
                box = (x1 / width, y1 / height, (x2 - x1) / width, (y2 - y1) / height)
                found.append(Detection(label, float(scores[mask][i]), box))
    return found


class YoloxDetector:
    def __init__(self, model: Path) -> None:
        self._session = _session(model)

    def detect(self, pixels: Pixels) -> list[Detection]:
        h, w = pixels.shape[:2]
        tensor, ratio = letterbox(pixels)
        [output] = self._session.run(None, {"images": tensor})
        return detections_from(decode_yolox(output), ratio, w, h)


# ── Fingerprints ───────────────────────────────────────────────────────────────────────────

REID_SIZE = (128, 256)  # width, height
REID_DIMS = 768
_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


def reid_crop(pixels: Pixels, box: tuple[float, float, float, float]) -> Floats:
    """A rider crop (BGR pixels, normalized box) → the model's input: 256x128, normalized RGB."""
    h, w = pixels.shape[:2]
    x1, y1 = int(box[0] * w), int(box[1] * h)
    x2, y2 = max(x1 + 1, int((box[0] + box[2]) * w)), max(y1 + 1, int((box[1] + box[3]) * h))
    crop = Image.fromarray(np.ascontiguousarray(pixels[y1:y2, x1:x2, ::-1]))
    arr = np.asarray(crop.resize(REID_SIZE, Image.Resampling.BILINEAR)).astype(np.float32)
    return ((arr / 255 - _MEAN) / _STD).transpose(2, 0, 1)


def l2(v: Floats) -> Floats:
    return v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-9)


class ReidFingerprinter:
    """Rider boxes → fingerprints (REID_DIMS, unit length)."""

    def __init__(self, model: Path) -> None:
        self._session = _session(model)

    def fingerprints(
        self, pixels: Pixels, boxes: list[tuple[float, float, float, float]]
    ) -> Floats:
        if not boxes:
            return np.zeros((0, REID_DIMS), dtype=np.float32)
        batch = np.stack([reid_crop(pixels, b) for b in boxes])
        [out] = self._session.run(None, {"input": batch})
        return l2(out.reshape(len(boxes), -1)).astype(np.float32)
