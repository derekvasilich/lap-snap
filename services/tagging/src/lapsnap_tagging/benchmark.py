"""Tagging accuracy benchmark.

A benchmark is a reviewed gallery frozen into a labels file: for each photo, the riders the
photographer confirmed or added (the answer key) and the tags they rejected. Running it re-reads
every photo with the current tagger, without touching the database, and reports:

- **precision**: of the riders the tagger named, how many were right;
- **recall**: of the riders in the photos, how many the tagger found;
- **publishable precision**: precision of the reads confident enough to publish on their own
  (AUTO_MIN_CONFIDENCE). This is the launch gate: it must stay at or above 98%.

Riders are keyed "race-slug/plate", not database ids, so a labels file survives results being
re-imported. It assumes the gallery was fully reviewed: a confirmed or hand-added tag for every
identifiable rider, so any other rider the tagger names is a wrong tag.
"""

from __future__ import annotations

import json
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from .db import Database, Row
from .pipeline import (
    AUTO_MIN_CONFIDENCE,
    EventTiming,
    KitRider,
    TextRead,
    match_reads,
    suggest_kit,
)

FORMAT_VERSION = 1


@dataclass(frozen=True)
class LabelledPhoto:
    file: str
    sha256: str
    original_key: str
    captured_ms: float | None
    # "race-slug/plate" keys.
    riders: tuple[str, ...]
    rejected: tuple[str, ...] = ()


@dataclass(frozen=True)
class Benchmark:
    name: str
    event: str
    # Race slugs the gallery covered ("Which waves did you shoot?"); empty = whole event.
    races: tuple[str, ...]
    photos: tuple[LabelledPhoto, ...]

    def to_json(self) -> str:
        data = {"version": FORMAT_VERSION, **asdict(self)}
        return json.dumps(data, indent=1, sort_keys=False) + "\n"

    @classmethod
    def from_json(cls, text: str) -> Benchmark:
        data = json.loads(text)
        if data.get("version") != FORMAT_VERSION:
            raise ValueError(f"Unsupported benchmark format: {data.get('version')}")
        return cls(
            name=data["name"],
            event=data["event"],
            races=tuple(data["races"]),
            photos=tuple(
                LabelledPhoto(
                    file=p["file"],
                    sha256=p["sha256"],
                    original_key=p["original_key"],
                    captured_ms=p["captured_ms"],
                    riders=tuple(p["riders"]),
                    rejected=tuple(p["rejected"]),
                )
                for p in data["photos"]
            ),
        )


# ── Export ──────────────────────────────────────────────────────────────────────────────────

_EXPORT_GALLERY_SQL = """
select e.slug as event, g.event_id::text as event_id
from galleries g join events e on e.id = g.event_id where g.id = CAST(:g AS uuid)
"""

_EXPORT_SCOPE_SQL = """
select r.slug from gallery_races gr join races r on r.id = gr.race_id
where gr.gallery_id = CAST(:g AS uuid) order by r.slug
"""

_EXPORT_PHOTOS_SQL = """
select p.id::text as id, coalesce(p.original_filename, p.id::text) as file, p.sha256,
       p.original_key,
       CAST(extract(epoch from p.captured_at_corrected) * 1000 AS float8) as captured_ms
from photos p where p.gallery_id = CAST(:g AS uuid) and p.status in ('ready', 'hidden')
order by p.original_filename, p.id
"""

_EXPORT_TAGS_SQL = """
select t.photo_id::text as photo_id, r.slug || '/' || rp.bib as rider,
       (t.state = 'rejected') as rejected
from photo_tags t
join photos p on p.id = t.photo_id
join race_participants rp on rp.id = t.participant_id
join races r on r.id = rp.race_id
where p.gallery_id = CAST(:g AS uuid)
  and (t.state in ('confirmed', 'rejected')
       or (t.source in ('manual', 'racer_confirmed') and t.state <> 'rejected'))
"""


def export_benchmark(db: Database, gallery_id: str, name: str) -> Benchmark:
    [gallery] = db.fetch(_EXPORT_GALLERY_SQL, {"g": gallery_id}) or [None]
    if gallery is None:
        raise ValueError(f"No gallery {gallery_id}")
    riders: dict[str, set[str]] = {}
    rejected: dict[str, set[str]] = {}
    for t in db.fetch(_EXPORT_TAGS_SQL, {"g": gallery_id}):
        (rejected if t["rejected"] else riders).setdefault(t["photo_id"], set()).add(t["rider"])
    photos = tuple(
        LabelledPhoto(
            file=p["file"],
            sha256=p["sha256"],
            original_key=p["original_key"],
            captured_ms=p["captured_ms"],
            riders=tuple(sorted(riders.get(p["id"], ()))),
            rejected=tuple(sorted(rejected.get(p["id"], set()) - riders.get(p["id"], set()))),
        )
        for p in db.fetch(_EXPORT_PHOTOS_SQL, {"g": gallery_id})
    )
    races = tuple(r["slug"] for r in db.fetch(_EXPORT_SCOPE_SQL, {"g": gallery_id}))
    return Benchmark(name=name, event=gallery["event"], races=races, photos=photos)


# ── Predicting ──────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Prediction:
    sha256: str
    rider: str
    confidence: float
    source: str
    # What the tagger saw, for the report (e.g. the OCR text).
    evidence: str = ""


def load_timing(db: Database, benchmark: Benchmark) -> EventTiming:
    [event] = db.fetch(
        "select id::text as id from events where slug = :slug", {"slug": benchmark.event}
    ) or [None]
    if event is None:
        raise ValueError(f"Event {benchmark.event} isn't in this database: import its results")
    timing = EventTiming.load(db, event["id"])
    scope = frozenset(r["race_id"] for r in timing.roster if r["race_slug"] in benchmark.races)
    timing.scope = scope
    return timing


def rider_key(row: Row) -> str:
    return f"{row['race_slug']}/{row['bib']}"


def predict_ocr(
    benchmark: Benchmark, timing: EventTiming, reads: Mapping[str, list[TextRead]]
) -> list[Prediction]:
    """Plate-read predictions, from each photo's OCR output (keyed by sha256)."""
    out: list[Prediction] = []
    for photo in benchmark.photos:
        if photo.sha256 not in reads:
            continue
        for pid, (read, conf) in match_reads(
            reads[photo.sha256], timing, photo.captured_ms
        ).items():
            rider = timing.participant(pid)
            assert rider is not None
            out.append(Prediction(photo.sha256, rider_key(rider), conf, "ocr", read.text))
    return out


# ── Reads cache ─────────────────────────────────────────────────────────────────────────────


class ReadCache:
    """OCR output per photo on disk, so re-scoring after a matching change takes seconds.
    ``version`` names the reader settings; changing them re-reads every photo."""

    def __init__(self, directory: Path, version: str) -> None:
        self._dir = directory / version
        self._dir.mkdir(parents=True, exist_ok=True)

    def get(self, sha256: str) -> list[TextRead] | None:
        path = self._dir / f"{sha256}.json"
        if not path.exists():
            return None
        return [
            TextRead(r["text"], r["score"], tuple(r["box"]))  # pyright: ignore[reportArgumentType]
            for r in json.loads(path.read_text())
        ]

    def put(self, sha256: str, reads: Sequence[TextRead]) -> None:
        data = [{"text": r.text, "score": r.score, "box": list(r.box)} for r in reads]
        (self._dir / f"{sha256}.json").write_text(json.dumps(data))


def read_photos(
    benchmark: Benchmark,
    cache: ReadCache,
    read: Callable[[LabelledPhoto], list[TextRead] | None],
    progress: Callable[[int, int, LabelledPhoto], None] | None = None,
) -> dict[str, list[TextRead]]:
    """Every photo's OCR output, from the cache or ``read`` (None: the original is missing)."""
    out: dict[str, list[TextRead]] = {}
    for i, photo in enumerate(benchmark.photos, 1):
        reads = cache.get(photo.sha256)
        if reads is None:
            if progress:
                progress(i, len(benchmark.photos), photo)
            reads = read(photo)
            if reads is None:
                continue
            cache.put(photo.sha256, reads)
        out[photo.sha256] = reads
    return out


# ── Scoring ─────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Outcome:
    file: str
    rider: str
    confidence: float
    source: str
    evidence: str
    # Wrong tags only: the photographer had rejected this exact tag.
    known_rejected: bool = False


def _ratio(n: int, d: int) -> float | None:
    return n / d if d else None


@dataclass
class Report:
    photos: int
    scored_photos: int
    riders: int
    found: int
    predicted: int
    correct: int
    publishable: int
    publishable_correct: int
    wrong: list[Outcome] = field(default_factory=list[Outcome])
    missed: list[tuple[str, str]] = field(default_factory=list[tuple[str, str]])
    by_source: dict[str, tuple[int, int]] = field(default_factory=dict[str, tuple[int, int]])

    @property
    def precision(self) -> float | None:
        return _ratio(self.correct, self.predicted)

    @property
    def recall(self) -> float | None:
        return _ratio(self.found, self.riders)

    @property
    def publishable_precision(self) -> float | None:
        return _ratio(self.publishable_correct, self.publishable)


def score(
    benchmark: Benchmark,
    predictions: Sequence[Prediction],
    scored: set[str] | None = None,
    auto_min: float = AUTO_MIN_CONFIDENCE,
) -> Report:
    """Compare predictions with the labels. Only photos in ``scored`` (sha256s; default all)
    count, so a missing original doesn't show up as missed riders. One prediction per photo
    and rider counts: the most confident."""
    photos = [p for p in benchmark.photos if scored is None or p.sha256 in scored]
    best: dict[tuple[str, str], Prediction] = {}
    for p in predictions:
        key = (p.sha256, p.rider)
        if key not in best or p.confidence > best[key].confidence:
            best[key] = p

    report = Report(
        photos=len(benchmark.photos),
        scored_photos=len(photos),
        riders=0,
        found=0,
        predicted=0,
        correct=0,
        publishable=0,
        publishable_correct=0,
    )
    by_source: dict[str, list[int]] = {}
    for photo in photos:
        truth = set(photo.riders)
        report.riders += len(truth)
        named = {r: p for (sha, r), p in best.items() if sha == photo.sha256}
        for rider, p in sorted(named.items()):
            right = rider in truth
            report.predicted += 1
            report.correct += right
            counts = by_source.setdefault(p.source, [0, 0])
            counts[0] += 1
            counts[1] += right
            if p.confidence >= auto_min:
                report.publishable += 1
                report.publishable_correct += right
            if not right:
                report.wrong.append(
                    Outcome(
                        photo.file,
                        rider,
                        p.confidence,
                        p.source,
                        p.evidence,
                        rider in photo.rejected,
                    )
                )
        report.found += len(truth & named.keys())
        report.missed += [(photo.file, r) for r in sorted(truth - named.keys())]
    report.by_source = {s: (n, ok) for s, (n, ok) in sorted(by_source.items())}
    return report


def _pct(value: float | None) -> str:
    return "—" if value is None else f"{value * 100:.1f}%"


def format_report(report: Report, gate: float | None = None, limit: int = 40) -> str:
    lines = [
        f"Photos scored        {report.scored_photos} of {report.photos}",
        f"Riders in photos     {report.riders}",
        f"Found (recall)       {report.found} of {report.riders}  {_pct(report.recall)}",
        f"Right (precision)    {report.correct} of {report.predicted}  {_pct(report.precision)}",
        (
            f"Publishable (≥{AUTO_MIN_CONFIDENCE:.2f})  {report.publishable_correct} of "
            f"{report.publishable}  {_pct(report.publishable_precision)}"
            + (f"  (gate {gate * 100:.0f}%)" if gate is not None else "")
        ),
    ]
    for source, (n, ok) in report.by_source.items():
        lines.append(f"  {source:<18} {ok} of {n} right  {_pct(_ratio(ok, n))}")
    if report.wrong:
        lines += ["", f"Wrong tags ({len(report.wrong)}):"]
        for o in sorted(report.wrong, key=lambda o: -o.confidence)[:limit]:
            note = " (you rejected this)" if o.known_rejected else ""
            seen = (
                f' read "{o.evidence}"'
                if o.source == "ocr" and o.evidence
                else (f" ({o.evidence})" if o.evidence else "")
            )
            lines.append(f"  {o.file}  {o.rider}  {o.confidence:.2f} {o.source}{seen}{note}")
    if report.missed:
        lines += ["", f"Missed riders ({len(report.missed)}):"]
        lines += [f"  {file}  {rider}" for file, rider in report.missed[:limit]]
        if len(report.missed) > limit:
            lines.append(f"  … and {len(report.missed) - limit} more")
    return "\n".join(lines)


def passes(report: Report, gate: float) -> bool:
    """The launch gate: publishable precision at or above ``gate`` (no publishable reads
    passes: nothing wrong would publish)."""
    value = report.publishable_precision
    return value is None or value >= gate


def summary(report: Report) -> dict[str, Any]:
    """Machine-readable numbers, for comparing runs."""
    return {
        "photos": report.scored_photos,
        "riders": report.riders,
        "found": report.found,
        "predicted": report.predicted,
        "correct": report.correct,
        "precision": report.precision,
        "recall": report.recall,
        "publishable": report.publishable,
        "publishable_precision": report.publishable_precision,
    }


# ── Kit matching ────────────────────────────────────────────────────────────────────────────


@dataclass
class PhotoFigures:
    """Riders found in one photo: boxes and appearance fingerprints."""

    boxes: list[tuple[float, float, float, float]]
    vectors: Any  # (n, d) float32


class FigureCache:
    def __init__(self, directory: Path, version: str) -> None:
        self._dir = directory / version
        self._dir.mkdir(parents=True, exist_ok=True)

    def get(self, sha256: str) -> PhotoFigures | None:
        import numpy as np

        path = self._dir / f"{sha256}.npz"
        if not path.exists():
            return None
        data = np.load(path)
        boxes = [(float(a), float(b), float(c), float(d)) for a, b, c, d in data["boxes"]]
        return PhotoFigures(boxes, data["vectors"])

    def put(self, sha256: str, figures: PhotoFigures) -> None:
        import numpy as np

        np.savez(
            self._dir / f"{sha256}.npz",
            boxes=np.array(figures.boxes, dtype=np.float32).reshape(-1, 4),
            vectors=figures.vectors,
        )


def figure_photos(
    benchmark: Benchmark,
    cache: FigureCache,
    compute: Callable[[LabelledPhoto], PhotoFigures | None],
    progress: Callable[[int, int, LabelledPhoto], None] | None = None,
) -> dict[str, PhotoFigures]:
    out: dict[str, PhotoFigures] = {}
    for i, photo in enumerate(benchmark.photos, 1):
        figures = cache.get(photo.sha256)
        if figures is None:
            if progress:
                progress(i, len(benchmark.photos), photo)
            figures = compute(photo)
            if figures is None:
                continue
            cache.put(photo.sha256, figures)
        out[photo.sha256] = figures
    return out


def predict_kit(
    benchmark: Benchmark,
    timing: EventTiming,
    reads: Mapping[str, list[TextRead]],
    figures: Mapping[str, PhotoFigures],
    anchors_from: str = "reads",
    min_similarity: float | None = None,
    min_margin: float | None = None,
) -> list[Prediction]:
    """Kit-match predictions, through the solve's own ``suggest_kit``. ``anchors_from``:

    - "reads": only the tagger's plate reads (what happens before any review);
    - "labels": the photographer has reviewed every *other* photo (their tags confirmed or
      added by hand, wrong reads rejected), and the photo being scored has only its plate
      reads (what happens to new or unreviewed photos once they've tagged riders elsewhere).
    """
    from .kit import MIN_MARGIN, MIN_SIMILARITY, Figure, figure_for, partial_number

    riders: list[KitRider] = []
    unreviewed: dict[str, list[Row]] = {}  # photo → its OCR tags
    reviewed: dict[str, list[Row]] = {}  # photo → its tags after review
    for photo in benchmark.photos:
        sha = photo.sha256
        if sha not in figures or sha not in reads:
            continue
        found = figures[sha]
        figs = [Figure(sha, i, b) for i, b in enumerate(found.boxes)]
        numbers: list[list[str]] = [[] for _ in figs]
        for read in reads[sha]:
            n = partial_number(read.text)
            if n is not None and (f := figure_for(read.box, figs)) is not None:
                numbers[f.index].append(n)
        riders += [
            KitRider(
                f"{sha}#{f.index}", sha, f.box, tuple(numbers[f.index]), found.vectors[f.index]
            )
            for f in figs
        ]
        ocr: list[Row] = []
        labelled = set(photo.riders)
        after: list[Row] = []
        confirmed: set[str] = set()
        for pid, (read, conf) in match_reads(reads[sha], timing, photo.captured_ms).items():
            f = figure_for(read.box, figs)
            tag = {
                "photo_id": sha,
                "participant_id": pid,
                "detected_rider_id": f"{sha}#{f.index}" if f else None,
                "source": "ocr",
                "state": "auto" if conf >= AUTO_MIN_CONFIDENCE else "possible",
                "confidence": conf,
            }
            ocr.append(tag)
            rider = timing.participant(pid)
            right = rider is not None and rider_key(rider) in labelled
            after.append({**tag, "state": "confirmed" if right else "rejected"})
        confirmed = {
            rider_key(r)
            for t in after
            if t["state"] == "confirmed"
            if (r := timing.participant(t["participant_id"]))
        }
        by_key = {rider_key(r): r["participant_id"] for r in timing.roster}
        after += [
            {
                "photo_id": sha,
                "participant_id": by_key[key],
                "detected_rider_id": None,
                "source": "manual",
                "state": "confirmed",
                "confidence": 1.0,
            }
            for key in photo.riders
            if key not in confirmed and key in by_key
        ]
        unreviewed[sha], reviewed[sha] = ocr, after

    def run(tags: list[Row], photos: set[str] | None) -> list[Prediction]:
        taken: dict[str, set[str]] = defaultdict(set)
        for t in tags:
            taken[t["photo_id"]].add(t["participant_id"])
        out: list[Prediction] = []
        for _, m in suggest_kit(
            riders,
            tags,
            timing,
            taken,
            min_similarity if min_similarity is not None else MIN_SIMILARITY,
            min_margin if min_margin is not None else MIN_MARGIN,
        ):
            if photos is not None and m.figure.photo not in photos:
                continue
            rider = timing.participant(m.rider)
            assert rider is not None
            note = f", {m.note}" if m.note else ""
            evidence = f"look {m.similarity:.2f}, +{m.margin:.2f} over next{note}"
            out.append(Prediction(m.figure.photo, rider_key(rider), m.confidence, "kit", evidence))
        return out

    if anchors_from != "labels":
        return run([t for tags in unreviewed.values() for t in tags], None)
    out: list[Prediction] = []
    for sha in unreviewed:
        tags = [t for other, ts in reviewed.items() if other != sha for t in ts]
        out += run(tags + unreviewed[sha], {sha})
    return out
