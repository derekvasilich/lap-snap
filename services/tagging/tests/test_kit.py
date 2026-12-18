from __future__ import annotations

from typing import Any

import numpy as np
import pytest

from lapsnap_tagging.kit import (
    MAX_CONFIDENCE,
    Figure,
    KitIndex,
    anchor_labels,
    feature_mean,
    figure_for,
    fits,
    kit_space,
    match_photo,
    partial_number,
    rider_boxes,
    team_map,
)
from lapsnap_tagging.kit_models import BICYCLE, PERSON, Detection


def det(label: int, box: tuple[float, float, float, float], score: float = 0.9) -> Detection:
    return Detection(label, score, box)


def test_rider_boxes_join_people_with_the_bike_under_them() -> None:
    detections = [
        det(PERSON, (0.10, 0.10, 0.20, 0.50)),  # riding the first bike
        det(BICYCLE, (0.10, 0.40, 0.25, 0.40)),
        det(PERSON, (0.60, 0.50, 0.10, 0.20)),  # standing *below* a bike: not its rider
        det(BICYCLE, (0.60, 0.20, 0.10, 0.20)),
        det(PERSON, (0.80, 0.10, 0.10, 0.50)),  # spectator, holding a plate read
        det(PERSON, (0.40, 0.10, 0.10, 0.50)),  # spectator
        det(PERSON, (0.90, 0.10, 0.02, 0.05)),  # tiny, holding a read: background
    ]
    plates = [(0.82, 0.30, 0.02, 0.02), (0.905, 0.12, 0.005, 0.01)]
    assert rider_boxes(detections, plates) == [
        pytest.approx((0.10, 0.10, 0.25, 0.70)),
        (0.80, 0.10, 0.10, 0.50),
    ]


def test_rider_boxes_keep_a_rider_whose_bike_is_hidden_behind_anothers() -> None:
    # Christie Cross: 441 rides behind 229; the detector merges both bikes into one box, which
    # goes to 229. 441 is still a rider; the spectator by the tape (short, at the edge) isn't.
    detections = [
        det(PERSON, (0.010, 0.014, 0.786, 0.806), 0.76),  # 229
        det(PERSON, (0.507, 0.158, 0.410, 0.443), 0.59),  # 441, no bike of their own
        det(PERSON, (0.918, 0.353, 0.082, 0.168), 0.36),  # spectator
        det(BICYCLE, (0.008, 0.370, 0.961, 0.617), 0.89),  # both bikes
    ]
    assert rider_boxes(detections) == [
        pytest.approx((0.008, 0.014, 0.961, 0.973)),
        (0.507, 0.158, 0.410, 0.443),
    ]


def test_kit_space_centres_and_normalizes() -> None:
    raw = np.array([[2.0, 0.0], [0.0, 2.0]])
    mean = feature_mean(raw)
    assert mean is not None
    space = kit_space(raw, mean)
    assert np.allclose(np.linalg.norm(space, axis=1), 1)
    assert space[0] @ space[1] == pytest.approx(-1)
    assert np.allclose(kit_space(raw), [[1, 0], [0, 1]])
    assert feature_mean(np.zeros((0, 2))) is None


FRONT = Figure("p", 0, (0.3, 0.3, 0.2, 0.4))
BEHIND = Figure("p", 1, (0.2, 0.2, 0.5, 0.7))
SMALL = Figure("p", 2, (0.8, 0.1, 0.05, 0.1))


def test_figure_for_picks_the_rider_in_front() -> None:
    figures = [FRONT, BEHIND]
    assert figure_for((0.38, 0.4, 0.04, 0.02), figures) == FRONT
    assert figure_for((0.22, 0.8, 0.04, 0.02), figures) == BEHIND
    assert figure_for((0.95, 0.95, 0.01, 0.01), figures) is None


def test_anchor_labels_by_plate_then_the_one_prominent_rider() -> None:
    plate = (0.38, 0.4, 0.04, 0.02)
    # 253's plate is on FRONT; 266 is the only other tagged rider and BEHIND the only big one.
    assert anchor_labels([FRONT, BEHIND, SMALL], ["253", "266"], {"253": plate}) == {
        FRONT: "253",
        BEHIND: "266",
    }
    # Two prominent riders left: can't tell which is 266.
    other = Figure("p", 3, (0.6, 0.2, 0.3, 0.6))
    assert anchor_labels([FRONT, BEHIND, other], ["253", "266"], {"253": plate}) == {FRONT: "253"}
    # Two riders left to place: no guessing.
    assert anchor_labels([BEHIND], ["253", "266"], {}) == {}
    # Two reads landing on the same rider: the first wins.
    assert anchor_labels([FRONT], ["253", "266"], {"253": plate, "266": plate}) == {FRONT: "253"}


def test_fits_and_partial_number() -> None:
    assert fits("26", "266")
    assert fits("26", "226")
    assert not fits("26", "253")
    assert not fits("", "253")
    assert partial_number("2G") == "26"
    assert partial_number("GO") is None


def bib_of(row: dict[str, Any]) -> str:
    return row["bib"]


def test_team_map() -> None:
    roster: list[dict[str, Any]] = [
        {"bib": "1", "team": "Bateman's"},
        {"bib": "2", "team": " bateman's "},
        {"bib": "3", "team": ""},
        {"bib": "4", "team": None},
        {"bib": "5", "team": "Solo"},
    ]
    assert team_map(roster, bib_of) == {
        "1": frozenset({"2"}),
        "2": frozenset({"1"}),
        "5": frozenset(),
    }


def unit(*v: float) -> Any:
    a = np.array(v, dtype=np.float32)
    return a / np.linalg.norm(a)


# Kit directions: riders A and B look nothing alike; T1/T2 are teammates in the same kit.
A, B, C = unit(1, 0, 0), unit(0, 1, 0), unit(0, 0, 1)


def test_kit_index_best_similarity_per_rider() -> None:
    index = KitIndex.build([("a", "p1", A), ("a", "p2", unit(1, 1, 0)), ("b", "p1", B)])
    sims = index.similarities(A)
    assert sims["a"] == pytest.approx(1)
    assert sims["b"] == pytest.approx(0)
    # Anchors from the photo being matched don't count.
    assert index.similarities(A, exclude_photo="p1")["a"] == pytest.approx(0.7071, abs=1e-3)
    assert "b" not in index.similarities(A, exclude_photo="p1")
    assert KitIndex.build([]).similarities(A) == {}


PLATES = {"a": "253", "b": "266", "t1": "410", "t2": "420", "t3": "430"}


def run(
    vectors: list[Any],
    anchors: list[tuple[str, str, Any]],
    known_here: set[str] | None = None,
    teammates: dict[str, frozenset[str]] | None = None,
    partials: dict[int, list[str]] | None = None,
) -> list[tuple[int, str, str]]:
    figures = [Figure("q", i, (0.1 * i, 0.1, 0.1, 0.5)) for i in range(len(vectors))]
    reads = {figures[i]: r for i, r in (partials or {}).items()}
    matches = match_photo(
        "q",
        figures,
        np.stack(vectors),
        KitIndex.build(anchors),
        known_here or set(),
        teammates or {},
        reads,
        PLATES,
    )
    for m in matches:
        assert m.confidence <= MAX_CONFIDENCE
    return [(m.figure.index, m.rider, m.note) for m in matches]


def test_match_photo_needs_similarity_and_margin() -> None:
    anchors = [("a", "p1", A), ("b", "p2", B)]
    assert run([A, B], anchors) == [(0, "a", ""), (1, "b", "")]
    assert run([C], anchors) == []  # looks like nobody
    assert run([unit(1, 1, 0)], anchors) == []  # like both: no margin
    assert run([A], [("a", "p1", A)]) == [(0, "a", "")]  # one known rider
    assert run([A], []) == []
    assert run([A], anchors, known_here={"a"}) == []  # already tagged here


def test_match_photo_one_figure_per_rider() -> None:
    # Two figures look like "a": the closer one gets them.
    near, far = unit(1, 0.1, 0), unit(1, 0.4, 0)
    assert run([far, near], [("a", "p1", A), ("b", "p2", B)]) == [(1, "a", "")]


def test_match_photo_partial_plate_reads() -> None:
    anchors = [("a", "p1", A), ("b", "p2", B)]
    assert run([A], anchors, partials={0: ["25"]}) == [(0, "a", "partial plate read fits")]
    assert run([A], anchors, partials={0: ["66"]}) == []  # the number on them isn't 253's


def test_match_photo_teammates() -> None:
    team = {
        "t1": frozenset({"t2", "t3"}),
        "t2": frozenset({"t1", "t3"}),
        "t3": frozenset({"t1", "t2"}),
    }
    # Both teammates known and alike: matched to neither.
    assert run([A], [("t1", "p1", A), ("t2", "p2", A)], teammates=team) == []
    # All teammates known, kit differs enough: matched, noting the comparison.
    known = [("t1", "p1", A), ("t2", "p2", B), ("t3", "p3", C)]
    assert run([A], known, teammates=team) == [(0, "t1", "teammates compared")]
    # Teammates nobody has tagged: suggested but flagged, with lower confidence.
    flagged = run([A], [("t1", "p1", A), ("b", "p2", B)], teammates=team)
    assert flagged == [(0, "t1", "same team as 2 untagged, check the plate")]
    # A partial read that fits a teammate's number instead: vetoed.
    assert run([A], [("t1", "p1", A), ("b", "p2", B)], teammates=team, partials={0: ["2"]}) == []
    # A big team with many untagged riders: dropped unless the plate fits.
    big = {"t1": frozenset({f"m{i}" for i in range(5)})}
    anchors = [("t1", "p1", A), ("b", "p2", B)]
    assert run([A], anchors, teammates=big) == []
    assert run([A], anchors, teammates=big, partials={0: ["41"]}) == [
        (0, "t1", "partial plate read fits")
    ]


def test_match_photo_ranks_flagged_teammates_lower() -> None:
    team = {"t1": frozenset({"t2"})}
    figures = [Figure("q", 0, (0.1, 0.1, 0.1, 0.5))]
    index = KitIndex.build([("t1", "p1", A), ("a", "p2", B)])
    [flagged] = match_photo("q", figures, np.stack([A]), index, set(), team, {}, PLATES)
    [plain] = match_photo("q", figures, np.stack([A]), index, set(), {}, {}, PLATES)
    assert flagged.confidence < plain.confidence


def test_kit_finder_loads_models_once_and_fingerprints_riders(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Any
) -> None:
    import io

    from PIL import Image

    from lapsnap_tagging import kit_models
    from lapsnap_tagging.kit import KitFinder

    loaded: list[str] = []

    class Detector:
        def __init__(self, path: Any) -> None:
            loaded.append(str(path))

        def detect(self, pixels: Any) -> list[Detection]:
            return [det(PERSON, (0.1, 0.1, 0.3, 0.5)), det(BICYCLE, (0.1, 0.4, 0.3, 0.4))]

    class Fingerprinter:
        def __init__(self, path: Any) -> None:
            loaded.append(str(path))

        def fingerprints(self, pixels: Any, boxes: list[Any]) -> Any:
            return np.ones((len(boxes), 3), np.float32)

    def ensure(name: str, directory: Any) -> str:
        return f"{directory}/{name}"

    monkeypatch.setattr(kit_models, "YoloxDetector", Detector)
    monkeypatch.setattr(kit_models, "ReidFingerprinter", Fingerprinter)
    monkeypatch.setattr(kit_models, "ensure_model", ensure)
    jpeg = io.BytesIO()
    Image.new("RGB", (64, 48)).save(jpeg, "JPEG")

    finder = KitFinder(tmp_path)
    [(box, vector)] = finder.find(jpeg.getvalue(), [])
    assert box == pytest.approx((0.1, 0.1, 0.3, 0.7))
    assert vector == [1.0, 1.0, 1.0]
    finder.find(jpeg.getvalue(), [])
    assert loaded == [f"{tmp_path}/yolox_s", f"{tmp_path}/youtu_reid"]
