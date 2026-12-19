from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from lapsnap_tagging import kit_models
from lapsnap_tagging.kit_models import (
    BICYCLE,
    PERSON,
    REID_DIMS,
    ReidFingerprinter,
    YoloxDetector,
    decode_yolox,
    detections_from,
    ensure_model,
    l2,
    letterbox,
    nms,
    reid_crop,
)


def test_ensure_model_downloads_once_and_checks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    body = b"onnx bytes"
    downloads: list[str] = []

    def fetch(url: str, path: Path) -> None:
        downloads.append(url)
        Path(path).write_bytes(body)

    monkeypatch.setattr(kit_models.urllib.request, "urlretrieve", fetch)
    monkeypatch.setitem(
        kit_models.MODELS, "m", ("https://x/m.onnx", hashlib.sha256(body).hexdigest())
    )
    path = ensure_model("m", tmp_path / "models")
    assert path.read_bytes() == body
    assert ensure_model("m", tmp_path / "models") == path
    assert downloads == ["https://x/m.onnx"]

    monkeypatch.setitem(kit_models.MODELS, "m", ("https://x/m.onnx", "0" * 64))
    with pytest.raises(RuntimeError, match="checksum mismatch"):
        ensure_model("m", tmp_path / "models")
    assert not path.exists()  # a bad file is removed, so the next run downloads again


def test_letterbox_scales_and_pads() -> None:
    pixels = np.zeros((100, 200, 3), dtype=np.uint8)
    tensor, ratio = letterbox(pixels, size=64)
    assert ratio == pytest.approx(0.32)
    assert tensor.shape == (1, 3, 64, 64)
    assert tensor[0, :, 0, 0].tolist() == [0, 0, 0]
    assert tensor[0, :, 63, 0].tolist() == [114, 114, 114]  # padded below


def test_decode_yolox_maps_grid_offsets_to_pixels() -> None:
    size = 64  # grids: 8x8 (stride 8), 4x4 (16), 2x2 (32)
    raw = np.zeros((1, 64 + 16 + 4, 85), dtype=np.float32)
    raw[0, 9, :4] = [0.5, 0.5, 0.0, np.log(2)]  # cell (1, 1) at stride 8
    out = decode_yolox(raw, size)
    assert out[9, :4].tolist() == pytest.approx([12, 12, 8, 16])
    assert out[64, 2] == pytest.approx(16)  # first cell at stride 16


def test_nms_drops_overlapping_lower_scores() -> None:
    boxes = np.array([[0, 0, 10, 10], [1, 1, 10, 10], [20, 20, 30, 30]], dtype=np.float32)
    assert nms(boxes, np.array([0.9, 0.8, 0.7])) == [0, 2]


def test_detections_from_people_and_bikes() -> None:
    decoded = np.zeros((4, 85), dtype=np.float32)
    decoded[0, :6] = [50, 50, 20, 40, 0.9, 0.9]  # person
    decoded[1, :5] = [50, 80, 40, 20, 0.9]  # bicycle
    decoded[1, 5 + BICYCLE] = 0.8
    decoded[2, :6] = [150, 50, 20, 40, 0.2, 0.9]  # too unsure
    decoded[3, :6] = [-30, 50, 10, 10, 0.9, 0.9]  # entirely off the image
    found = detections_from(decoded, ratio=0.5, width=200, height=200)
    assert [(d.label, round(d.score, 2)) for d in found] == [(PERSON, 0.81), (BICYCLE, 0.72)]
    assert found[0].box == pytest.approx((0.4, 0.3, 0.2, 0.4))
    assert detections_from(np.zeros((1, 85), dtype=np.float32), 1, 10, 10) == []


def test_reid_crop_and_l2() -> None:
    pixels = np.zeros((100, 100, 3), dtype=np.uint8)
    pixels[:, :, 2] = 255  # red, in BGR
    crop = reid_crop(pixels, (0.1, 0.1, 0.5, 0.5))
    assert crop.shape == (3, 256, 128)
    assert crop[0].mean() > 2 and crop[1].mean() < 0  # red channel first
    assert reid_crop(pixels, (0.5, 0.5, 0, 0)).shape == (3, 256, 128)  # degenerate box
    assert np.linalg.norm(l2(np.array([[3.0, 4.0]])), axis=1) == pytest.approx(1)


class FakeSession:
    def __init__(self, output: Any) -> None:
        self.output = output
        self.inputs: list[dict[str, Any]] = []

    def run(self, _names: Any, inputs: dict[str, Any]) -> list[Any]:
        self.inputs.append(inputs)
        return [self.output(inputs)]


def test_detector_and_fingerprinter_run_the_models(monkeypatch: pytest.MonkeyPatch) -> None:
    def yolox(_inputs: dict[str, Any]) -> Any:
        out = np.zeros((1, 8400, 85), dtype=np.float32)
        out[0, 0, :6] = [0.5, 0.5, 2, 2, 0.9, 0.9]
        return out

    def reid(inputs: dict[str, Any]) -> Any:
        return np.ones((len(inputs["input"]), REID_DIMS, 1, 1), np.float32)

    sessions = iter([FakeSession(yolox), FakeSession(reid)])

    def session(_path: Path) -> FakeSession:
        return next(sessions)

    monkeypatch.setattr(kit_models, "_session", session)
    pixels = np.zeros((320, 640, 3), dtype=np.uint8)
    [person] = YoloxDetector(Path("y.onnx")).detect(pixels)
    assert person.label == PERSON

    fingerprinter = ReidFingerprinter(Path("r.onnx"))
    prints = fingerprinter.fingerprints(pixels, [(0, 0, 0.5, 0.5), (0.5, 0.5, 0.5, 0.5)])
    assert prints.shape == (2, REID_DIMS)
    assert np.linalg.norm(prints, axis=1) == pytest.approx(1)
    assert fingerprinter.fingerprints(pixels, []).shape == (0, REID_DIMS)
