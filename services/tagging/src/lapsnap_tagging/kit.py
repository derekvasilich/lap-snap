"""Kit matching: tag a rider's other photos from how they look (jersey, helmet, bike), once
their plate has been read or the photographer has tagged them somewhere in the gallery.

1. **Riders in a photo**: a person paired with the bicycle under them (so spectators drop out),
   or a person holding a plate read. Each gets an appearance fingerprint.
2. **Anchors**: riders whose identity is known: a plate read inside their box, or the only
   prominent rider in a photo the photographer tagged with one remaining rider.
3. **Matching**: every other rider is compared with each known rider's anchors. A match needs
   a high similarity *and* a clear margin over the next most similar rider.

**Teammates wear the same kit.** So:
- The margin is measured against every other known rider, teammates included: when two
  teammates are both known, a rider who looks like both is matched to neither.
- A teammate nobody has tagged yet can't be compared. When the best match has untagged
  teammates in the gallery's races (from the results' team names), the suggestion is flagged
  ("same team as 2 untagged, check the plate") and ranked lower, unless a partial plate read
  fits their number. With more than MAX_UNTAGGED_TEAMMATES untagged teammates (a big club in
  matching kit), it's dropped unless a partial plate read fits. (Results don't always list
  teams, so lookalikes slip through either way: that's why every kit match is reviewed.)
- A partial read that fits a teammate's number instead vetoes the match.
- Kit matches are never published on their own: they're suggestions for review.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from .kit_models import BICYCLE, PERSON, Detection
from .roster import normalize

Box = tuple[float, float, float, float]
Floats = np.ndarray[Any, Any]

# Matching thresholds (tuned on the benchmark; see `lapsnap-benchmark run --kit --sweep`).
MIN_SIMILARITY = 0.50
MIN_MARGIN = 0.15
# Confidence multiplier when the rider has teammates nobody has tagged yet.
TEAMMATE_PENALTY = 0.8
# More untagged teammates than this and a kit match is dropped (without a fitting plate read).
MAX_UNTAGGED_TEAMMATES = 3
# Kit matches stay below AUTO_MIN_CONFIDENCE: always reviewed.
MAX_CONFIDENCE = 0.85
# Riders smaller than this (box height, fraction of the photo) are background.
MIN_RIDER_HEIGHT = 0.12
# A rider whose bike is hidden behind another's (the detector merges the two bikes into one box,
# which goes to the front rider): a person over a bike box (this much of them overlapping it),
# at least this tall relative to the tallest rider found (leaves out spectators by the tape).
HIDDEN_BIKE_OVERLAP = 0.3
HIDDEN_BIKE_MIN_HEIGHT = 0.5


@dataclass(frozen=True)
class Figure:
    """One rider in one photo."""

    photo: str
    index: int
    box: Box


def _area(b: Box) -> float:
    return b[2] * b[3]


def _intersection(a: Box, b: Box) -> float:
    w = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    h = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    return max(0.0, w) * max(0.0, h)


def _union(a: Box, b: Box) -> Box:
    x1, y1 = min(a[0], b[0]), min(a[1], b[1])
    x2, y2 = max(a[0] + a[2], b[0] + b[2]), max(a[1] + a[3], b[1] + b[3])
    return (x1, y1, x2 - x1, y2 - y1)


def contains_point(box: Box, x: float, y: float) -> bool:
    return box[0] <= x <= box[0] + box[2] and box[1] <= y <= box[1] + box[3]


def rider_boxes(detections: Sequence[Detection], plates: Sequence[Box] = ()) -> list[Box]:
    """Riders in a photo: each bicycle joined with the person over it, plus any other person
    holding a plate read or riding a bike hidden behind another's. Tiny (background) riders
    are left out."""
    people = sorted((d for d in detections if d.label == PERSON), key=lambda d: -d.score)
    bikes = sorted((d for d in detections if d.label == BICYCLE), key=lambda d: -d.score)
    used: set[int] = set()
    riders: list[Box] = []
    for bike in bikes:
        best, best_overlap = None, 0.0
        for i, person in enumerate(people):
            if i in used:
                continue
            overlap = _intersection(person.box, bike.box) / (_area(bike.box) + 1e-9)
            person_mid = person.box[1] + person.box[3] / 2
            bike_mid = bike.box[1] + bike.box[3] / 2
            if overlap >= 0.15 and person_mid < bike_mid and overlap > best_overlap:
                best, best_overlap = i, overlap
        if best is not None:
            used.add(best)
            riders.append(_union(people[best].box, bike.box))
    tallest = max((people[i].box[3] for i in used), default=0.0)
    for i, person in enumerate(people):
        if i in used:
            continue
        holds_plate = any(
            contains_point(person.box, p[0] + p[2] / 2, p[1] + p[3] / 2) for p in plates
        )
        on_hidden_bike = person.box[3] >= HIDDEN_BIKE_MIN_HEIGHT * tallest and any(
            _intersection(person.box, bike.box) >= HIDDEN_BIKE_OVERLAP * _area(person.box)
            and person.box[1] + person.box[3] / 2 < bike.box[1] + bike.box[3] / 2
            for bike in bikes
        )
        if holds_plate or on_hidden_bike:
            used.add(i)
            riders.append(person.box)
    return [r for r in riders if r[3] >= MIN_RIDER_HEIGHT]


def _unit(x: Floats) -> Floats:
    return x / (np.linalg.norm(x, axis=-1, keepdims=True) + 1e-9)


def kit_space(raw: Floats, mean: Floats | None = None) -> Floats:
    """Fingerprints → vectors whose dot product is their similarity, centred on ``mean`` (the
    gallery's average fingerprint): every crop is "a cyclist at this race", and only what
    differs from that tells riders apart."""
    return _unit(raw - mean if mean is not None else raw).astype(np.float32)


def feature_mean(raw: Floats) -> Floats | None:
    """The gallery's average fingerprint (None for an empty gallery)."""
    return raw.mean(axis=0) if len(raw) else None


def figure_for(box: Box, figures: Sequence[Figure]) -> Figure | None:
    """The rider a plate read belongs to: the smallest rider box holding its centre (the one
    in front)."""
    x, y = box[0] + box[2] / 2, box[1] + box[3] / 2
    holding = [f for f in figures if contains_point(f.box, x, y)]
    return min(holding, key=lambda f: _area(f.box)) if holding else None


def anchor_labels(
    figures: Sequence[Figure],
    riders: Sequence[str],
    plate_reads: Mapping[str, Box],
) -> dict[Figure, str]:
    """Which rider in a photo is which, for a photo tagged with ``riders``: by plate reads
    (rider → read box) first; then, if one tagged rider is left and the photo has one
    prominent rider left, that's them."""
    out: dict[Figure, str] = {}
    for rider in riders:
        if rider in plate_reads and (f := figure_for(plate_reads[rider], figures)) and f not in out:
            out[f] = rider
    left = [r for r in riders if r not in out.values()]
    if len(left) == 1 and (f := lone_rider([f for f in figures if f not in out])):
        out[f] = left[0]
    return out


def lone_rider(figures: Sequence[Figure]) -> Figure | None:
    """The one prominent rider among ``figures`` (others under 40% of its size), if there is
    exactly one."""
    if not figures:
        return None
    biggest = max(_area(f.box) for f in figures)
    prominent = [f for f in figures if _area(f.box) >= 0.4 * biggest]
    return prominent[0] if len(prominent) == 1 else None


def fits(read: str, plate: str) -> bool:
    """A partial read is consistent with a plate: its digits appear in order within it
    ("26" fits 266 and 226, not 253)."""
    it = iter(plate)
    return bool(read) and all(c in it for c in read)


@dataclass(frozen=True)
class KitMatch:
    figure: Figure
    rider: str
    confidence: float
    similarity: float
    margin: float
    note: str = ""


@dataclass
class KitIndex:
    """Known riders' fingerprints (anchors)."""

    vectors: Floats
    riders: list[str]
    photos: list[str]
    by_rider: dict[str, list[int]] = field(default_factory=dict[str, list[int]])

    @classmethod
    def build(cls, anchors: Sequence[tuple[str, str, Floats]]) -> KitIndex:
        """(rider, photo, fingerprint) anchors."""
        vectors = (
            np.stack([a[2] for a in anchors]).astype(np.float32)
            if anchors
            else np.zeros((0, 1), dtype=np.float32)
        )
        index = cls(vectors, [a[0] for a in anchors], [a[1] for a in anchors])
        for i, rider in enumerate(index.riders):
            index.by_rider.setdefault(rider, []).append(i)
        return index

    def similarities(self, vector: Floats, exclude_photo: str | None = None) -> dict[str, float]:
        """Best similarity to each known rider, ignoring anchors from ``exclude_photo``."""
        if not self.riders:
            return {}
        sims = self.vectors @ vector
        out: dict[str, float] = {}
        for rider, rows in self.by_rider.items():
            usable = [sims[i] for i in rows if self.photos[i] != exclude_photo]
            if usable:
                out[rider] = float(max(usable))
        return out


def match_photo(
    photo: str,
    figures: Sequence[Figure],
    vectors: Floats,
    index: KitIndex,
    known_here: set[str],
    teammates: Mapping[str, frozenset[str]],
    partial_reads: Mapping[Figure, Sequence[str]],
    plate_of: Mapping[str, str],
    min_similarity: float = MIN_SIMILARITY,
    min_margin: float = MIN_MARGIN,
) -> list[KitMatch]:
    """Kit matches for one photo's unidentified riders. ``known_here``: riders already tagged
    in this photo (never matched twice). ``teammates``: rider → riders on the same team in the
    gallery's races. ``partial_reads``: number-like reads on each rider that matched no plate.
    ``plate_of``: rider → plate number."""
    known = set(index.by_rider)
    proposals: list[KitMatch] = []
    for figure, vector in zip(figures, vectors, strict=True):
        sims = index.similarities(vector, exclude_photo=photo)
        if not sims:
            continue
        ranked = sorted(sims.items(), key=lambda kv: -kv[1])
        rider, best = ranked[0]
        second = ranked[1][1] if len(ranked) > 1 else 0.0
        margin = best - second
        if best < min_similarity or margin < min_margin or rider in known_here:
            continue
        reads = [r for r in partial_reads.get(figure, ()) if r]
        mates = teammates.get(rider, frozenset())
        fits_rider = any(fits(r, plate_of[rider]) for r in reads)
        fits_mate = any(fits(r, plate_of[m]) for r in reads for m in mates if m in plate_of)
        if reads and not fits_rider:
            continue  # the number on them isn't this rider's
        if fits_mate and not fits_rider:
            continue
        untagged_mates = mates - known
        penalty = 1.0 if fits_rider else 0.95
        if fits_rider:
            note = "partial plate read fits"
        elif len(untagged_mates) > MAX_UNTAGGED_TEAMMATES:
            continue  # a big team in matching kit: too many riders it could be
        elif untagged_mates:
            # Could be a teammate nobody has tagged yet: still suggested, flagged for review.
            note = f"same team as {len(untagged_mates)} untagged, check the plate"
            penalty *= TEAMMATE_PENALTY
        elif mates:
            note = "teammates compared"
        else:
            note = ""
        confidence = min(MAX_CONFIDENCE, best) * penalty
        proposals.append(KitMatch(figure, rider, confidence, best, margin, note))

    # One rider per photo, one rider per figure: most confident first.
    chosen: list[KitMatch] = []
    taken_riders: set[str] = set()
    taken_figures: set[Figure] = set()
    for m in sorted(proposals, key=lambda m: (-m.confidence, -m.similarity)):
        if m.rider in taken_riders or m.figure in taken_figures:
            continue
        chosen.append(m)
        taken_riders.add(m.rider)
        taken_figures.add(m.figure)
    return chosen


def team_map(
    roster: Sequence[dict[str, Any]], key: Callable[[dict[str, Any]], str]
) -> dict[str, frozenset[str]]:
    """rider key → the other riders with the same (non-empty) team name."""
    by_team: dict[str, set[str]] = defaultdict(set)
    for row in roster:
        team = (row.get("team") or "").strip().lower()
        if team:
            by_team[team].add(key(row))
    out: dict[str, frozenset[str]] = {}
    for members in by_team.values():
        for m in members:
            out[m] = frozenset(members - {m})
    return out


def partial_number(text: str) -> str | None:
    """A number-like read that may be part of a plate."""
    return normalize(text)


class KitFinder:
    """Riders in a photo and their kit fingerprints, from the original's bytes. Models load on
    first use from ``models`` (downloaded there if missing)."""

    def __init__(self, models: Path) -> None:
        self._dir = models
        self._models: tuple[Any, Any] | None = None

    def _load(self) -> tuple[Any, Any]:
        from .kit_models import ReidFingerprinter, YoloxDetector, ensure_model

        if self._models is None:
            self._models = (
                YoloxDetector(ensure_model("yolox_s", self._dir)),
                ReidFingerprinter(ensure_model("youtu_reid", self._dir)),
            )
        return self._models

    def find(
        self, image: bytes, plates: Sequence[Box], fingerprint: bool = True
    ) -> list[tuple[Box, list[float] | None]]:
        """Riders' boxes, with kit fingerprints unless ``fingerprint`` is off (youth)."""
        from .ocr import prepare

        detector, _ = self._load()
        pixels = prepare(image)
        boxes = rider_boxes(detector.detect(pixels), plates)
        if not fingerprint:
            return [(b, None) for b in boxes]
        return list(zip(boxes, self._fingerprint(pixels, boxes), strict=True))

    def fingerprints(self, image: bytes, boxes: Sequence[Box]) -> list[list[float]]:
        """Fingerprints for riders already found (kit matching turned back on)."""
        from .ocr import prepare

        return self._fingerprint(prepare(image), boxes)

    def _fingerprint(self, pixels: Any, boxes: Sequence[Box]) -> list[list[float]]:
        _, fingerprinter = self._load()
        return [[float(x) for x in v] for v in fingerprinter.fingerprints(pixels, list(boxes))]
