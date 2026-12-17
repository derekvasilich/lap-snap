"""Bursts: consecutive frames of the same moment, from one camera, fired in quick succession.

A plate is often readable in one frame of a burst and hidden in the next (arm, mud, another
rider). Reads are shared across the burst: a rider read confidently in any frame is proposed
for the other frames at reduced confidence.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass

# Frames closer than this belong to the same burst (most bodies shoot 8-20 fps).
BURST_GAP_MS = 1_000
# Only reads at least this confident are shared with the rest of the burst.
SHARE_MIN_CONFIDENCE = 0.8
SHARE_FACTOR = 0.75


@dataclass(frozen=True)
class Frame:
    photo_id: str
    camera: str
    at_ms: float | None


def group_bursts(frames: list[Frame], gap_ms: float = BURST_GAP_MS) -> list[list[str]]:
    """Group photo ids into bursts per camera, in time order. Frames without a time stand alone."""
    by_camera: dict[str, list[Frame]] = defaultdict(list)
    bursts: list[list[str]] = []
    for f in frames:
        if f.at_ms is None:
            bursts.append([f.photo_id])
        else:
            by_camera[f.camera].append(f)
    for camera_frames in by_camera.values():
        camera_frames.sort(key=lambda f: (f.at_ms, f.photo_id))
        current: list[str] = []
        last: float | None = None
        for f in camera_frames:
            assert f.at_ms is not None
            if last is not None and f.at_ms - last > gap_ms:
                bursts.append(current)
                current = []
            current.append(f.photo_id)
            last = f.at_ms
        bursts.append(current)
    return bursts


def share_reads(
    bursts: list[list[str]], reads: dict[str, dict[str, float]]
) -> dict[str, dict[str, float]]:
    """Burst-propagated reads: photo -> {participant: confidence}, for frames with no reads.

    ``reads`` holds each photo's own reads (photo -> participant -> confidence). Frames that
    already have reads are left alone: a burst can span a group of riders, and a frame that
    shows a readable plate isn't the one hiding it. A participant read in several frames gets
    the best confidence among them.
    """
    shared: dict[str, dict[str, float]] = {}
    for burst in bursts:
        if len(burst) < 2:
            continue
        best: dict[str, float] = {}
        for photo in burst:
            for participant, conf in reads.get(photo, {}).items():
                if conf >= SHARE_MIN_CONFIDENCE:
                    best[participant] = max(best.get(participant, 0.0), conf)
        if not best:
            continue
        for photo in burst:
            if not reads.get(photo):
                shared[photo] = {p: c * SHARE_FACTOR for p, c in best.items()}
    return shared
