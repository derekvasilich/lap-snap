from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from lapsnap_tagging.benchmark import (
    Benchmark,
    LabelledPhoto,
    Prediction,
    ReadCache,
    export_benchmark,
    format_report,
    load_timing,
    passes,
    predict_ocr,
    read_photos,
    score,
    summary,
)
from lapsnap_tagging.db import Params, Row
from lapsnap_tagging.pipeline import EventTiming, TextRead

BOX = (0.1, 0.1, 0.05, 0.05)


def photo(sha: str, riders: tuple[str, ...] = (), rejected: tuple[str, ...] = ()) -> LabelledPhoto:
    return LabelledPhoto(f"{sha}.jpg", sha, f"originals/{sha}.jpg", None, riders, rejected)


BENCH = Benchmark(
    name="test",
    event="christie",
    races=("wave-3",),
    photos=(
        photo("a", ("wave-3/253",)),
        photo("b", ("wave-3/266", "wave-3/468")),
        photo("c", (), ("wave-4/517",)),
        photo("d"),
    ),
)


def test_round_trips_through_json() -> None:
    assert Benchmark.from_json(BENCH.to_json()) == BENCH
    with pytest.raises(ValueError, match="Unsupported"):
        Benchmark.from_json('{"version": 99}')


def test_score_counts_right_wrong_missed_and_publishable() -> None:
    report = score(
        BENCH,
        [
            Prediction("a", "wave-3/253", 0.97, "ocr", "253"),
            Prediction("a", "wave-3/253", 0.5, "kit"),  # duplicate: the best one counts
            Prediction("b", "wave-3/266", 0.55, "ocr", "26"),
            Prediction("c", "wave-4/517", 0.95, "ocr", "517"),
            Prediction("d", "wave-3/9", 0.6, "ocr", "9"),
        ],
    )
    assert (report.riders, report.found, report.predicted, report.correct) == (3, 2, 4, 2)
    assert report.precision == 0.5
    assert report.recall == pytest.approx(2 / 3)
    assert (report.publishable, report.publishable_correct) == (2, 1)
    assert report.missed == [("b.jpg", "wave-3/468")]
    assert [(o.rider, o.known_rejected) for o in report.wrong] == [
        ("wave-4/517", True),
        ("wave-3/9", False),
    ]
    assert report.by_source == {"ocr": (4, 2)}
    assert not passes(report, 0.98)
    assert summary(report)["publishable_precision"] == 0.5

    text = format_report(report, gate=0.98, limit=1)
    assert "Found (recall)       2 of 3  66.7%" in text
    assert "(gate 98%)" in text
    assert 'wave-4/517  0.95 ocr read "517" (you rejected this)' in text
    assert "wave-3/9" not in text  # over the limit
    assert "… and" not in text  # one missed rider: within the limit


def test_score_only_counts_photos_that_were_read() -> None:
    report = score(BENCH, [], scored={"a"})
    assert (report.scored_photos, report.riders, report.precision) == (1, 1, None)
    assert passes(report, 0.98)  # nothing would publish
    text = format_report(score(BENCH, []), limit=1)
    assert "Right (precision)    0 of 0  —" in text
    assert "… and 2 more" in text


def timing() -> EventTiming:
    roster = [
        {"participant_id": "p253", "race_id": "r3", "race_slug": "wave-3", "bib": "253"},
        {"participant_id": "p266", "race_id": "r3", "race_slug": "wave-3", "bib": "266"},
        {"participant_id": "p517", "race_id": "r4", "race_slug": "wave-4", "bib": "517"},
    ]
    rows = [{**r, "start_ms": None, "laps_completed": None, "team": None} for r in roster]
    return EventTiming(rows, {}, frozenset({"r3"}))


def test_predict_ocr_runs_the_tagger_matching() -> None:
    reads = {
        "a": [TextRead("253", 0.99, BOX)],
        "b": [TextRead("26", 0.9, BOX)],  # partial: one edit from 266 and 253? no, only 266
        "c": [TextRead("517", 0.95, BOX)],  # another wave's plate: nobody
    }
    predictions = predict_ocr(BENCH, timing(), reads)
    assert [(p.sha256, p.rider, p.source, p.evidence) for p in predictions] == [
        ("a", "wave-3/253", "ocr", "253"),
        ("b", "wave-3/266", "ocr", "26"),
    ]
    assert predictions[1].confidence < 0.9


def test_read_cache_and_read_photos(tmp_path: Path) -> None:
    cache = ReadCache(tmp_path, "v1")
    cache.put("a", [TextRead("253", 0.99, BOX)])
    calls: list[str] = []
    progress: list[int] = []

    def read(p: LabelledPhoto) -> list[TextRead] | None:
        calls.append(p.sha256)
        return None if p.sha256 == "d" else [TextRead("x", 0.5, BOX)]

    out = read_photos(BENCH, cache, read, lambda i, n, p: progress.append(i))
    assert calls == ["b", "c", "d"]  # "a" came from the cache
    assert progress == [2, 3, 4]
    assert set(out) == {"a", "b", "c"}  # "d"'s original is missing
    assert out["a"] == [TextRead("253", 0.99, BOX)]
    assert ReadCache(tmp_path, "v1").get("b") == [TextRead("x", 0.5, BOX)]
    assert ReadCache(tmp_path, "v2").get("a") is None  # other reader settings


class CannedDb:
    """Answers each query by a phrase it contains."""

    def __init__(self, answers: dict[str, list[Row]]) -> None:
        self.answers = answers

    def fetch(self, sql: str, params: Params | None = None) -> list[Row]:
        return next((rows for key, rows in self.answers.items() if key in sql), [])

    def execute(self, sql: str, params: Params | None = None) -> None:
        raise AssertionError("the benchmark never writes")


def test_export_freezes_confirmed_manual_and_rejected_tags() -> None:
    db = CannedDb(
        {
            "e.slug as event": [{"event": "christie", "event_id": "e1"}],
            "from gallery_races": [{"slug": "wave-3"}],
            "p.original_key,": [
                {
                    "id": "1",
                    "file": "a.jpg",
                    "sha256": "a",
                    "original_key": "k/a",
                    "captured_ms": None,
                },
                {
                    "id": "2",
                    "file": "b.jpg",
                    "sha256": "b",
                    "original_key": "k/b",
                    "captured_ms": 5.0,
                },
            ],
            "from photo_tags t": [
                {"photo_id": "1", "rider": "wave-3/253", "rejected": False},
                {"photo_id": "1", "rider": "wave-4/517", "rejected": True},
                {"photo_id": "2", "rider": "wave-3/266", "rejected": False},
                # Rejected, then added back by hand: it's a rider.
                {"photo_id": "2", "rider": "wave-3/266", "rejected": True},
            ],
        }
    )
    bench = export_benchmark(db, "g1", "christie-test")
    assert bench.event == "christie" and bench.races == ("wave-3",)
    assert bench.photos == (
        LabelledPhoto("a.jpg", "a", "k/a", None, ("wave-3/253",), ("wave-4/517",)),
        LabelledPhoto("b.jpg", "b", "k/b", 5.0, ("wave-3/266",), ()),
    )
    with pytest.raises(ValueError, match="No gallery"):
        export_benchmark(CannedDb({}), "g2", "x")


def test_load_timing_scopes_to_the_benchmark_races(monkeypatch: pytest.MonkeyPatch) -> None:
    loaded = timing()
    loaded.scope = frozenset()

    def fake_load(cls: type[EventTiming], db: Any, event_id: str) -> EventTiming:
        return loaded

    monkeypatch.setattr(EventTiming, "load", classmethod(fake_load))
    db: Any = CannedDb({"from events": [{"id": "e1"}]})
    assert load_timing(db, BENCH).scope == frozenset({"r3"})
    with pytest.raises(ValueError, match="import its results"):
        load_timing(CannedDb({}), BENCH)


def test_figure_cache_and_figure_photos(tmp_path: Path) -> None:
    import numpy as np

    from lapsnap_tagging.benchmark import FigureCache, PhotoFigures, figure_photos

    cache = FigureCache(tmp_path, "v1")
    cache.put("a", PhotoFigures([(0.1, 0.2, 0.3, 0.4)], np.ones((1, 3), np.float32)))
    computed: list[str] = []

    def compute(p: LabelledPhoto) -> PhotoFigures | None:
        computed.append(p.sha256)
        return None if p.sha256 == "d" else PhotoFigures([], np.zeros((0, 3), np.float32))

    out = figure_photos(BENCH, cache, compute, lambda i, n, p: None)
    assert computed == ["b", "c", "d"]
    assert set(out) == {"a", "b", "c"}
    assert out["a"].boxes == [pytest.approx((0.1, 0.2, 0.3, 0.4))]
    assert FigureCache(tmp_path, "v1").get("b") is not None
    assert FigureCache(tmp_path, "v2").get("a") is None


def test_predict_kit_from_reads_and_from_labels() -> None:
    import numpy as np

    from lapsnap_tagging.benchmark import PhotoFigures, predict_kit

    rider, other = (0.1, 0.1, 0.2, 0.6), (0.6, 0.1, 0.2, 0.6)
    plate = (0.15, 0.4, 0.05, 0.03)  # on `rider`
    bench = Benchmark(
        name="kit",
        event="christie",
        races=("wave-3",),
        photos=(
            photo("x", ("wave-3/253",)),
            photo("y", ("wave-3/253",)),
            photo("z", ("wave-3/266",)),
        ),
    )
    a, b, c = np.eye(3, dtype=np.float32)
    figures = {
        "x": PhotoFigures([rider, other], np.stack([a, b])),
        "y": PhotoFigures([rider], np.stack([a])),
        "z": PhotoFigures([rider], np.stack([c])),
    }
    reads = {
        "x": [TextRead("253", 0.99, plate)],
        "y": [TextRead("Shimano", 0.9, plate)],
        "z": [TextRead("26", 0.9, plate), TextRead("9", 0.8, plate)],
    }
    found = predict_kit(bench, timing(), reads, figures)
    assert [(p.sha256, p.rider, p.source) for p in found] == [("y", "wave-3/253", "kit")]
    assert "look 1.00" in found[0].evidence

    # From the photographer's tags: z's rider is anchored too, so x's other rider is compared
    # against both and matches neither.
    labelled = predict_kit(bench, timing(), reads, figures, "labels", 0.5, 0.1)
    assert [(p.sha256, p.rider) for p in labelled] == [("y", "wave-3/253")]


def test_suggest_kit_never_names_a_skipped_spectator() -> None:
    """A typed tag on a photo whose racer the detector missed: the spectator left over isn't
    the racer, even when the photographer skipped the other one."""
    import numpy as np

    from lapsnap_tagging.pipeline import KitRider, suggest_kit

    a, b, c, d = np.eye(4, dtype=np.float32).tolist()
    box = (0.3, 0.2, 0.2, 0.6)
    crowd = [KitRider(f"x{i}", f"crowd{i}", box, (), v) for i, v in enumerate((a, c, d))]
    lookalike = KitRider("l", "other", box, (), b)  # someone else in the spectator's kit
    typed = {
        "photo_id": "cover",
        "participant_id": "p253",
        "detected_rider_id": None,
        "source": "manual",
        "state": "confirmed",
        "confidence": 1.0,
    }

    def matched(cover: list[KitRider]) -> list[tuple[str, str]]:
        found = suggest_kit([*cover, lookalike, *crowd], [typed], timing(), {"cover": {"p253"}})
        return [(rider_id, m.rider) for rider_id, m in found]

    # The only rider on the photo: the typed tag is them, and their kit finds the lookalike.
    assert matched([KitRider("s2", "cover", box, (), b)]) == [("l", "p253")]
    # Two spectators, one skipped: the other isn't assumed to be 253, so nothing is matched.
    spectators = [
        KitRider("s1", "cover", (0.0, 0.2, 0.2, 0.6), (), a, skipped=True),
        KitRider("s2", "cover", box, (), b),
    ]
    assert matched(spectators) == []
