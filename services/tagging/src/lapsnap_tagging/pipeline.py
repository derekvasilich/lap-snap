"""Tagging pipeline.

``tag_photo``: read plate numbers in one photo, constrain them to the event's roster and record
them as detected riders + OCR tags.

``solve_gallery``: per camera body, solve the clock offset and spot lag from all plate reads
(OCR and the photographer's manual tags), correct every photo's capture time, share confident
reads across bursts, and re-place every tag in the race (lap, position, gap, group).

A plate read becomes a public ('auto') tag only when it is an exact roster match, confident, and
agrees with the solved timing (or the photo has no capture time to check it against, e.g. a
download from social media: then the photographer is told, and spot-checks them); everything
else is 'possible' and waits for the photographer.
Manual, racer-confirmed and rejected tags are never overwritten. Both steps are idempotent.
"""

from __future__ import annotations

import json
import re
import uuid
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone, tzinfo
from typing import Any, Protocol, runtime_checkable
from zoneinfo import ZoneInfo

import numpy as np

from .burst import Frame, group_bursts, share_reads
from .context import NO_CONTEXT, Passing, TagContext, choose_race, context_at
from .db import Database, Row, as_json
from .kit import (
    MIN_MARGIN,
    MIN_SIMILARITY,
    Figure,
    KitIndex,
    KitMatch,
    feature_mean,
    figure_for,
    kit_space,
    lone_rider,
    match_photo,
    partial_number,
    team_map,
)
from .roster import match_bib
from .solver import Observation, RiderTiming, Solution, solve_camera

DEFAULT_TIME_ZONE = "America/Toronto"
AUTO_MIN_CONFIDENCE = 0.9
# Chest reads below this OCR score are dropped (mostly noise).
CHEST_MIN_SCORE = 0.5
# OCR reads below this don't count as evidence for the clock solver.
SOLVER_MIN_CONFIDENCE = 0.5
UNKNOWN_CAMERA = "unknown camera"


@dataclass(frozen=True)
class TextRead:
    text: str
    score: float
    # Normalized 0..1 box: x, y, w, h.
    box: tuple[float, float, float, float]


class PlateReader(Protocol):
    def read(self, image: bytes) -> list[TextRead]: ...


@runtime_checkable
class ChestReader(Protocol):
    """A plate reader that can also read text on riders' upper bodies (see ocr.read_chests)."""

    def read_chests(
        self, image: bytes, riders: Sequence[tuple[float, float, float, float]]
    ) -> list[list[TextRead]]: ...


class OriginalStore(Protocol):
    def get_original(self, key: str) -> bytes: ...


class RiderFinder(Protocol):
    """Riders in a photo (normalized boxes) with their kit fingerprints. ``plates``: where
    number-like text was read, so a rider without a visible bike still counts. Without
    ``fingerprint`` (kit matching off for the gallery), only the boxes: fingerprints None."""

    def find(
        self,
        image: bytes,
        plates: Sequence[tuple[float, float, float, float]],
        fingerprint: bool = True,
    ) -> list[tuple[tuple[float, float, float, float], list[float] | None]]: ...

    def fingerprints(
        self, image: bytes, boxes: Sequence[tuple[float, float, float, float]]
    ) -> list[list[float]]: ...


# Youth races a gallery's riders could be in: its waves' (every wave when it has none), and any
# that started with them (a youth race sharing an adult wave's start). Kit matching (appearance
# fingerprints) never runs on minors, so any row here turns it off for the gallery.
_GALLERY_YOUTH_SQL = """
select distinct y.name from galleries g
join races y on y.event_id = g.event_id and y.youth
where g.id = CAST(:g AS uuid) and (
  not exists (select 1 from gallery_races gr where gr.gallery_id = g.id)
  or exists (
    select 1 from gallery_races gr join races r on r.id = gr.race_id
    where gr.gallery_id = g.id and (
      r.id = y.id
      or (r.wave is not null and r.wave = y.wave)
      or (r.actual_start_at is not null and r.actual_start_at = y.actual_start_at))))
order by 1
"""


# Kit fingerprints are only for tagging: deleted this long after the gallery is first published
# (the Privacy Policy says so).
KIT_RETENTION_DAYS = 30

_KIT_SETTING_SQL = f"""
select g.kit_matching and (
         g.published_at is null
         or g.published_at > now() - interval '{KIT_RETENTION_DAYS} days') as allowed
from galleries g where g.id = CAST(:g AS uuid)
"""


def kit_matching_on(db: Database, gallery_id: str) -> bool:
    """The photographer's setting, no youth riders in the gallery's waves, and within
    KIT_RETENTION_DAYS of publishing."""
    [g] = db.fetch(_KIT_SETTING_SQL, {"g": gallery_id}) or [{"allowed": False}]
    return bool(g["allowed"]) and not db.fetch(_GALLERY_YOUTH_SQL, {"g": gallery_id})


def purge_expired_kit(db: Database) -> list[str]:
    """Delete kit fingerprints (and open look-alike suggestions) in galleries published more
    than KIT_RETENTION_DAYS ago. Runs daily; returns the galleries cleaned."""
    expired = db.fetch(
        f"""select distinct p.gallery_id::text as id
            from detected_riders d join photos p on p.id = d.photo_id
            join galleries g on g.id = p.gallery_id
            where d.embedding is not null
              and g.published_at <= now() - interval '{KIT_RETENTION_DAYS} days'"""
    )
    for g in expired:
        forget_kit(db, g["id"])
    return [g["id"] for g in expired]


# ── Time ────────────────────────────────────────────────────────────────────────────────────

_OFFSET = re.compile(r"^([+-])(\d{2}):?(\d{2})$")


def base_ms(raw: str | None, exif_offset: str | None, time_zone: str) -> float | None:
    """Camera time as epoch ms: the EXIF offset if recorded, else the event's time zone."""
    if not raw:
        return None
    local = datetime.fromisoformat(raw)
    if exif_offset and (m := _OFFSET.match(exif_offset)):
        delta = timedelta(hours=int(m.group(2)), minutes=int(m.group(3)))
        tz: tzinfo = timezone(delta if m.group(1) == "+" else -delta)
    else:
        tz = ZoneInfo(time_zone)
    return local.replace(tzinfo=tz).timestamp() * 1000


# ── Reading ─────────────────────────────────────────────────────────────────────────────────

_PHOTO_SQL = """
select p.id::text as id, p.gallery_id::text as gallery_id, g.event_id::text as event_id,
       p.original_key, p.status::text as status,
       to_char(p.captured_at_raw, 'YYYY-MM-DD"T"HH24:MI:SS.MS') as captured_raw,
       p.captured_at_offset as captured_offset,
       CAST(extract(epoch from p.captured_at_corrected) * 1000 AS float8) as corrected_ms
from photos p join galleries g on g.id = p.gallery_id
where p.id = CAST(:id AS uuid)
"""

_ROSTER_SQL = """
select rp.id::text as participant_id, r.id::text as race_id, r.slug as race_slug, rp.bib,
       rp.team, rp.laps_completed,
       CAST(extract(epoch from coalesce(r.actual_start_at, r.scheduled_start_at)) * 1000
            AS float8) as start_ms
from race_participants rp join races r on r.id = rp.race_id
where r.event_id = CAST(:event_id AS uuid)
order by r.sort_order, r.name
"""

_SCOPE_SQL = """
select race_id::text as race_id from gallery_races where gallery_id = CAST(:gallery_id AS uuid)
"""

_PASSINGS_SQL = """
select x.participant_id::text as participant_id, x.lap_number,
       CAST(extract(epoch from x.passing_at) * 1000 AS float8) as at_ms,
       x.position_at_passing as position, x.gap_to_leader_ms, x.group_number
from passings x
join race_participants rp on rp.id = x.participant_id
join races r on r.id = rp.race_id
where r.event_id = CAST(:event_id AS uuid) and x.passing_at is not null
order by x.participant_id, x.lap_number
"""


@dataclass
class EventTiming:
    roster: list[Row]
    passings: dict[str, list[Passing]]
    # Races the gallery covers ("Which waves did you shoot?"); empty means the whole event.
    # Plate reads only match riders in these races; timing and manual tags use the full roster.
    scope: frozenset[str] = frozenset()

    @classmethod
    def load(cls, db: Database, event_id: str, gallery_id: str | None = None) -> EventTiming:
        passings: dict[str, list[Passing]] = defaultdict(list)
        for p in db.fetch(_PASSINGS_SQL, {"event_id": event_id}):
            passings[p["participant_id"]].append(
                Passing(
                    p["lap_number"],
                    p["at_ms"],
                    p["position"],
                    p["gap_to_leader_ms"],
                    p["group_number"],
                )
            )
        scope = (
            frozenset(r["race_id"] for r in db.fetch(_SCOPE_SQL, {"gallery_id": gallery_id}))
            if gallery_id
            else frozenset[str]()
        )
        return cls(db.fetch(_ROSTER_SQL, {"event_id": event_id}), dict(passings), scope)

    def readable(self) -> list[Row]:
        """The riders a plate read may name: the gallery's races, or the whole event."""
        return [r for r in self.roster if not self.scope or r["race_id"] in self.scope]

    def bibs(self) -> frozenset[str]:
        return frozenset(r["bib"].lower() for r in self.readable())

    def bibs_elsewhere(self) -> frozenset[str]:
        """Plates at the event outside the gallery's races."""
        return frozenset(r["bib"].lower() for r in self.roster) - self.bibs()

    def participant_for(self, bib: str, at_ms: float | None) -> Row:
        candidates = [r for r in self.readable() if r["bib"].lower() == bib]
        race = choose_race([(r["race_id"], r["start_ms"]) for r in candidates], at_ms)
        return next(r for r in candidates if r["race_id"] == race)

    def participant(self, participant_id: str) -> Row | None:
        return next((r for r in self.roster if r["participant_id"] == participant_id), None)

    def context(self, participant_id: str, at_ms: float | None) -> TagContext:
        rider = self.participant(participant_id)
        if rider is None:
            return NO_CONTEXT
        return context_at(
            self.passings.get(participant_id, []), at_ms, rider["start_ms"], rider["laps_completed"]
        )

    def timings(self) -> dict[str, RiderTiming]:
        out: dict[str, RiderTiming] = {}
        for r in self.roster:
            lines = self.passings.get(r["participant_id"])
            if lines:
                out[r["participant_id"]] = RiderTiming(
                    r["participant_id"],
                    r["race_id"],
                    r["start_ms"],
                    tuple(p.at_ms for p in sorted(lines, key=lambda p: p.lap_number)),
                )
        return out


def tag_state(confidence: float, timing_agrees: bool, untimed: bool = False) -> str:
    """Public only when confident and confirmed by timing, or confident on a photo with no
    capture time (nothing to check it against: on Christie Cross, 57 of 57 such reads were
    right). Near-miss roster matches are scaled below the threshold (NEAR_MATCH_FACTOR), so
    only exact plate reads can qualify."""
    return (
        "auto" if (timing_agrees or untimed) and confidence >= AUTO_MIN_CONFIDENCE else "possible"
    )


_UPSERT_TAGS_SQL = """
insert into photo_tags (photo_id, detected_rider_id, participant_id, source, confidence, state,
                        race_id, lap_number, position_at_capture, gap_to_leader_ms, group_number)
select CAST(t.photo_id AS uuid), CAST(t.detected_rider_id AS uuid), CAST(t.participant_id AS uuid),
       CAST(t.source AS tag_source), t.confidence, CAST(t.state AS tag_state),
       CAST(t.race_id AS uuid), t.lap_number, t.position, t.gap, t.grp
from jsonb_to_recordset(CAST(:rows AS jsonb)) as t(
  photo_id text, detected_rider_id text, participant_id text, source text, confidence real,
  state text, race_id text, lap_number int, position int, gap int, grp int)
on conflict (photo_id, participant_id) do update set
  detected_rider_id = coalesce(excluded.detected_rider_id, photo_tags.detected_rider_id),
  source = excluded.source, confidence = excluded.confidence, state = excluded.state,
  race_id = excluded.race_id, lap_number = excluded.lap_number,
  position_at_capture = excluded.position_at_capture,
  gap_to_leader_ms = excluded.gap_to_leader_ms, group_number = excluded.group_number,
  updated_at = now()
where photo_tags.source not in ('manual', 'racer_confirmed')
  and photo_tags.state not in ('rejected', 'confirmed')
"""


def _tag_row(
    photo_id: str,
    participant_id: str,
    source: str,
    confidence: float,
    state: str,
    race_id: str,
    ctx: TagContext,
    detected_rider_id: str | None = None,
) -> Row:
    return {
        "photo_id": photo_id,
        "detected_rider_id": detected_rider_id,
        "participant_id": participant_id,
        "source": source,
        "confidence": round(confidence, 4),
        "state": state,
        "race_id": race_id,
        "lap_number": ctx.lap_number,
        "position": ctx.position_at_capture,
        "gap": ctx.gap_to_leader_ms,
        "grp": ctx.group_number,
    }


def same_spot(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> bool:
    """True if two read boxes cover mostly the same place: the overlap is over half of the
    smaller box (e.g. a partial "2" inside "122", or the whole-photo and zoomed reads of one
    number)."""
    w = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    h = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    if w <= 0 or h <= 0:
        return False
    smaller = min(a[2] * a[3], b[2] * b[3])
    return smaller > 0 and w * h > 0.5 * smaller


def pick_reads(candidates: list[tuple[str, TextRead, float]]) -> dict[str, tuple[TextRead, float]]:
    """(participant id, read, confidence) candidates → the best read per rider, where one spot
    on the photo names at most one rider: the most confident match there wins."""
    best: dict[str, tuple[TextRead, float]] = {}
    for pid, read, conf in sorted(candidates, key=lambda c: -c[2]):
        if pid in best or any(same_spot(read.box, r.box) for r, _ in best.values()):
            continue
        best[pid] = (read, conf)
    return best


def match_reads(
    reads: list[TextRead], timing: EventTiming, at_ms: float | None
) -> dict[str, tuple[TextRead, float]]:
    """One photo's text reads → the riders they name: participant id → (read, confidence).
    No database writes, so the accuracy benchmark runs exactly what tagging runs."""
    roster, elsewhere = timing.bibs(), timing.bibs_elsewhere()
    candidates: list[tuple[str, TextRead, float]] = []
    for read in reads:
        match = match_bib(read.text, read.score, roster, elsewhere)
        if match is None:
            continue
        rider = timing.participant_for(match.bib, at_ms)
        candidates.append((rider["participant_id"], read, match.confidence))
    return pick_reads(candidates)


def tag_photo(
    db: Database,
    store: OriginalStore,
    reader: PlateReader,
    photo_id: str,
    finder: RiderFinder | None = None,
) -> int:
    """Read plates in one photo and, with a ``finder``, record every rider's box and kit
    fingerprint for kit matching (which runs in the gallery solve). Returns the number of riders
    tagged; re-running replaces the previous reads."""
    [photo] = db.fetch(_PHOTO_SQL, {"id": photo_id}) or [None]
    if photo is None or photo["status"] not in ("ready", "hidden"):
        return 0
    timing = EventTiming.load(db, photo["event_id"], photo["gallery_id"])
    at_ms = photo["corrected_ms"]
    image = store.get_original(photo["original_key"])
    reads = reader.read(image)
    numbers = [r for r in reads if partial_number(r.text) is not None]
    fingerprint = finder is not None and kit_matching_on(db, photo["gallery_id"])
    riders = finder.find(image, [r.box for r in numbers], fingerprint) if finder else []
    chests = [
        [r for r in chest if r.score >= CHEST_MIN_SCORE]
        for chest in (
            reader.read_chests(image, [box for box, _ in riders])
            if riders and isinstance(reader, ChestReader)
            else [[] for _ in riders]
        )
    ]
    best = match_reads(reads + [r for chest in chests for r in chest], timing, at_ms)

    db.execute(
        """delete from photo_tags where photo_id = CAST(:id AS uuid) and source = 'ocr'
           and state in ('auto', 'possible')""",
        {"id": photo_id},
    )
    db.execute("delete from detected_riders where photo_id = CAST(:id AS uuid)", {"id": photo_id})
    db.execute(
        "update photos set plates_read_at = now() where id = CAST(:id AS uuid)", {"id": photo_id}
    )

    # One detected rider per figure, holding the number-like reads on them; plate reads on
    # nobody we found get a detected rider of their own (the read's box).
    figures = [Figure(photo_id, i, box) for i, (box, _) in enumerate(riders)]
    detections: list[dict[str, Any]] = [
        {
            "id": str(uuid.uuid4()),
            "bbox": _box(box),
            "regions": [],
            "ocr": [],
            "embedding": _vector(vector),
        }
        for box, vector in riders
    ]
    for read in numbers:
        if (f := figure_for(read.box, figures)) is not None:
            detections[f.index]["regions"].append(_box(read.box))
            detections[f.index]["ocr"].append(_candidate(read))
    for detection, chest in zip(detections, chests, strict=False):
        for read in chest:
            detection["ocr"].append(_candidate(read, "chest"))
            if partial_number(read.text) is not None:
                detection["regions"].append(_box(read.box))
    on_rider = {id(r): i for i, chest in enumerate(chests) for r in chest}
    tagged: list[tuple[str, float, str]] = []  # participant, confidence, detected rider
    for pid, (read, conf) in best.items():
        if id(read) in on_rider:
            tagged.append((pid, conf, detections[on_rider[id(read)]]["id"]))
            continue
        if (f := figure_for(read.box, figures)) is not None:
            tagged.append((pid, conf, detections[f.index]["id"]))
            continue
        alone: dict[str, Any] = {
            "id": str(uuid.uuid4()),
            "bbox": _box(read.box),
            "regions": [_box(read.box)],
            "ocr": [_candidate(read)],
            "embedding": None,
        }
        detections.append(alone)
        tagged.append((pid, conf, alone["id"]))
    if detections:
        db.execute(
            """
            insert into detected_riders (id, photo_id, bbox, number_regions, ocr_candidates,
                                         embedding)
            select CAST(d.id AS uuid), CAST(:photo_id AS uuid), d.bbox, d.regions, d.ocr,
                   CAST(d.embedding AS vector)
            from jsonb_to_recordset(CAST(:rows AS jsonb))
              as d(id text, bbox jsonb, regions jsonb, ocr jsonb, embedding text)
            """,
            {"photo_id": photo_id, "rows": as_json(detections)},
        )
    if not tagged:
        return 0
    rows: list[Row] = []
    for pid, conf, detected_rider_id in tagged:
        rider = timing.participant(pid)
        assert rider is not None
        rows.append(
            _tag_row(
                photo_id,
                pid,
                "ocr",
                conf,
                tag_state(conf, timing_agrees=False, untimed=photo["captured_raw"] is None),
                rider["race_id"],
                timing.context(pid, at_ms),
                detected_rider_id=detected_rider_id,
            )
        )
    db.execute(_UPSERT_TAGS_SQL, {"rows": as_json(rows)})
    return len(rows)


def _candidate(read: TextRead, region: str = "plate") -> dict[str, Any]:
    return {"text": read.text, "confidence": round(read.score, 4), "region": region}


def _box(box: tuple[float, float, float, float]) -> dict[str, float]:
    x, y, w, h = (round(min(max(v, 0.0), 1.0), 4) for v in box)
    return {"x": x, "y": y, "w": w, "h": h}


# ── Solving ─────────────────────────────────────────────────────────────────────────────────

_GALLERY_PHOTOS_SQL = """
select p.id::text as id, g.event_id::text as event_id,
       coalesce(p.camera_serial, p.camera_model, :unknown) as camera,
       to_char(p.captured_at_raw, 'YYYY-MM-DD"T"HH24:MI:SS.MS') as captured_raw,
       p.captured_at_offset as captured_offset,
       CAST(extract(epoch from p.captured_at_corrected) * 1000 AS float8) as corrected_ms
from photos p join galleries g on g.id = p.gallery_id
where p.gallery_id = CAST(:gallery_id AS uuid) and p.status in ('ready', 'hidden')
"""

_GALLERY_TAGS_SQL = """
select t.id::text as id, t.photo_id::text as photo_id, t.participant_id::text as participant_id,
       t.detected_rider_id::text as detected_rider_id,
       t.source::text as source, t.state::text as state, t.confidence,
       t.race_id::text as race_id, t.lap_number, t.position_at_capture as position,
       t.gap_to_leader_ms as gap, t.group_number as grp
from photo_tags t join photos p on p.id = t.photo_id
where p.gallery_id = CAST(:gallery_id AS uuid)
"""


@dataclass
class GallerySolve:
    cameras: dict[str, Solution | None]
    photos_corrected: int
    burst_tags: int
    kit_tags: int = 0


def solve_gallery(
    db: Database, gallery_id: str, time_zone: str = DEFAULT_TIME_ZONE
) -> GallerySolve:
    photos = db.fetch(_GALLERY_PHOTOS_SQL, {"gallery_id": gallery_id, "unknown": UNKNOWN_CAMERA})
    if not photos:
        return GallerySolve({}, 0, 0, 0)
    timing = EventTiming.load(db, photos[0]["event_id"], gallery_id)
    riders = timing.timings()
    bases = {p["id"]: base_ms(p["captured_raw"], p["captured_offset"], time_zone) for p in photos}
    camera_of = {p["id"]: p["camera"] for p in photos}

    # Burst and kit proposals are recomputed from scratch, but ones that come back keep their
    # row (and id): the photographer's page holds those ids, and a solve runs after every click.
    # The rest of the proposals go once the new ones are written.
    fetched = db.fetch(_GALLERY_TAGS_SQL, {"gallery_id": gallery_id})
    proposals = [t for t in fetched if _proposal(t)]
    # What's left of burst and kit proposals is what the photographer confirmed or rejected:
    # those count like any other reviewed tag.
    all_tags = [t for t in fetched if not _proposal(t)]
    tags = [t for t in all_tags if t["state"] != "rejected"]

    # Clock offsets: manual overrides win; otherwise solve from reads.
    overrides = {
        r["camera_serial"]: r["offset_ms"]
        for r in db.fetch(
            """select camera_serial, offset_ms from camera_clock_offsets
               where gallery_id = CAST(:g AS uuid) and manual_override""",
            {"g": gallery_id},
        )
    }
    obs_by_camera: dict[str, list[Observation]] = defaultdict(list)
    for t in tags:
        base = bases.get(t["photo_id"])
        trusted = _trusted(t)
        if base is None or not (trusted or t["confidence"] >= SOLVER_MIN_CONFIDENCE):
            continue
        obs_by_camera[camera_of[t["photo_id"]]].append(
            Observation(
                t["photo_id"], base, t["participant_id"], 1.0 if trusted else t["confidence"]
            )
        )
    cameras: dict[str, Solution | None] = {}
    offsets: dict[str, float] = {}
    for camera in {p["camera"] for p in photos}:
        if camera in overrides:
            offsets[camera] = float(overrides[camera])
            cameras[camera] = None
            continue
        solution = solve_camera(obs_by_camera.get(camera, []), riders)
        cameras[camera] = solution
        offsets[camera] = solution.offset_ms if solution else 0.0

    corrected: dict[str, float | None] = {
        pid: (b + offsets[camera_of[pid]] if b is not None else None) for pid, b in bases.items()
    }
    changes = [
        {"id": p["id"], "ms": corrected[p["id"]]}
        for p in photos
        if corrected[p["id"]] is not None
        and (p["corrected_ms"] is None or abs(corrected[p["id"]] - p["corrected_ms"]) >= 1)  # pyright: ignore[reportOperatorIssue]
    ]
    if changes:
        db.execute(
            """update photos p set captured_at_corrected = to_timestamp(c.ms / 1000.0),
                      updated_at = now()
               from jsonb_to_recordset(CAST(:rows AS jsonb)) as c(id text, ms float8)
               where p.id = CAST(c.id AS uuid)""",
            {"rows": as_json(changes)},
        )

    # Which reads agree with the solved timing.
    agrees: set[tuple[str, str]] = set()
    for solution in cameras.values():
        if solution:
            agrees |= {(o.photo_id, o.participant_id) for o, _ in solution.inliers}

    # Re-place every machine tag with corrected times; promote reads that timing confirms.
    rows: list[Row] = []
    for t in tags:
        if _trusted(t) or t["source"] == "racer_confirmed":  # a rider's claim waits for review
            continue
        rider = timing.participant(t["participant_id"])
        if rider is None:
            continue
        key = (t["photo_id"], t["participant_id"])
        row = _tag_row(
            t["photo_id"],
            t["participant_id"],
            t["source"],
            t["confidence"],
            tag_state(
                t["confidence"],
                key in agrees,
                untimed=t["source"] == "ocr" and bases.get(t["photo_id"]) is None,
            ),
            rider["race_id"],
            timing.context(t["participant_id"], corrected[t["photo_id"]]),
        )
        if _changed(t, row):
            rows.append(row)
    # Manual / confirmed tags keep their state but get re-placed too.
    _replace_context(db, tags, timing, corrected)

    # Bursts: share confident reads with neighbouring frames.
    frames = [Frame(pid, camera_of[pid], corrected[pid]) for pid in bases]
    reads: dict[str, dict[str, float]] = defaultdict(dict)
    for t in all_tags:
        if t["state"] == "rejected":  # the frame had a readable plate; never shared from
            reads[t["photo_id"]].setdefault(t["participant_id"], 0.0)
            continue
        trusted = _trusted(t)
        reads[t["photo_id"]][t["participant_id"]] = 1.0 if trusted else t["confidence"]
    shared = share_reads(group_bursts(frames), reads)
    for photo_id, extra in shared.items():
        for participant_id, conf in extra.items():
            rider = timing.participant(participant_id)
            if rider is None:
                continue
            rows.append(
                _tag_row(
                    photo_id,
                    participant_id,
                    "burst",
                    conf,
                    "possible",
                    rider["race_id"],
                    timing.context(participant_id, corrected[photo_id]),
                )
            )

    # Kit matching: riders identified somewhere in the gallery, suggested where they appear
    # unidentified. Never over a rider already tagged (or rejected) in that photo. When it's
    # off (the photographer's setting, or youth riders in the gallery), its suggestions and
    # every fingerprint go.
    taken: dict[str, set[str]] = defaultdict(set)
    for t in all_tags:
        taken[t["photo_id"]].add(t["participant_id"])
    for photo_id, extra in shared.items():
        taken[photo_id] |= set(extra)
    kit: list[tuple[str, KitMatch]] = []
    if kit_matching_on(db, gallery_id):
        kit = kit_matches(db, gallery_id, timing, all_tags, taken)
    else:
        forget_kit(db, gallery_id)
        rows = [r for r in rows if r["source"] != "reid"]
    for detected_rider_id, m in kit:
        photo_id = m.figure.photo
        rider = timing.participant(m.rider)
        assert rider is not None
        rows.append(
            _tag_row(
                photo_id,
                m.rider,
                "reid",
                m.confidence,
                "possible",
                rider["race_id"],
                timing.context(m.rider, corrected[photo_id]),
                detected_rider_id=detected_rider_id,
            )
        )
    written = {(r["photo_id"], r["participant_id"]) for r in rows}
    stale = [t["id"] for t in proposals if (t["photo_id"], t["participant_id"]) not in written]
    if stale:
        db.execute(
            """delete from photo_tags where id = any(CAST(:ids AS uuid[]))
               and source in ('burst', 'reid') and state in ('auto', 'possible')""",
            {"ids": "{" + ",".join(stale) + "}"},
        )
    if rows:
        db.execute(_UPSERT_TAGS_SQL, {"rows": as_json(rows)})

    _save_offsets(db, gallery_id, cameras, overrides)
    return GallerySolve(cameras, len(changes), sum(len(v) for v in shared.values()), len(kit))


def forget_kit(db: Database, gallery_id: str) -> None:
    """Delete a gallery's kit fingerprints and the machine suggestions made from them."""
    db.execute(
        """delete from photo_tags t using photos p
           where p.id = t.photo_id and p.gallery_id = CAST(:g AS uuid)
             and t.source = 'reid' and t.state in ('auto', 'possible')""",
        {"g": gallery_id},
    )
    db.execute(
        """update detected_riders d set embedding = null from photos p
           where p.id = d.photo_id and p.gallery_id = CAST(:g AS uuid)
             and d.embedding is not null""",
        {"g": gallery_id},
    )


# Riders found by the person detector (not a plate-only box, whose bbox is the plate read)
# that have no fingerprint: kit matching was off when they were read.
_UNPRINTED_SQL = """
select d.id::text as id, d.bbox from detected_riders d
where d.photo_id = CAST(:p AS uuid) and d.embedding is null
  and d.bbox is distinct from d.number_regions -> 0
order by d.created_at, d.id
"""


def fingerprint_photo(
    db: Database, store: OriginalStore, finder: RiderFinder, photo_id: str
) -> int:
    """Kit matching turned (back) on: fingerprint the riders already found in a photo, keeping
    their boxes, tags and skips. Returns how many were fingerprinted."""
    [photo] = db.fetch(_PHOTO_SQL, {"id": photo_id}) or [None]
    if photo is None or not kit_matching_on(db, photo["gallery_id"]):
        return 0
    riders = db.fetch(_UNPRINTED_SQL, {"p": photo_id})
    if not riders:
        return 0
    boxes = [(b["x"], b["y"], b["w"], b["h"]) for b in (_json(r["bbox"]) for r in riders)]
    vectors = finder.fingerprints(store.get_original(photo["original_key"]), boxes)
    db.execute(
        """update detected_riders d set embedding = CAST(v.embedding AS vector)
           from jsonb_to_recordset(CAST(:rows AS jsonb)) as v(id text, embedding text)
           where d.id = CAST(v.id AS uuid)""",
        {
            "rows": as_json(
                [
                    {"id": r["id"], "embedding": _vector(v)}
                    for r, v in zip(riders, vectors, strict=True)
                ]
            )
        },
    )
    return len(riders)


def _vector(values: Sequence[float] | None) -> str | None:
    return None if values is None else "[" + ",".join(f"{x:.5f}" for x in values) + "]"


_GALLERY_RIDERS_SQL = """
select d.id::text as id, d.photo_id::text as photo_id, d.bbox, d.ocr_candidates,
       d.embedding::text as embedding, d.skipped
from detected_riders d join photos p on p.id = d.photo_id
where p.gallery_id = CAST(:gallery_id AS uuid) and p.status in ('ready', 'hidden')
  and d.embedding is not null
order by d.photo_id, d.created_at, d.id
"""


def _proposal(tag: Row) -> bool:
    """A burst or kit suggestion nobody has decided on yet: the solve recomputes these."""
    return tag["source"] in ("burst", "reid") and tag["state"] in ("auto", "possible")


def _trusted(tag: Row) -> bool:
    """The photographer's own tags and anything confirmed. A rider's claim ("that's me",
    source racer_confirmed) only counts once the photographer confirms it."""
    return tag["source"] == "manual" or tag["state"] == "confirmed"


@dataclass(frozen=True)
class KitRider:
    """A detected rider with a kit fingerprint."""

    id: str
    photo_id: str
    box: tuple[float, float, float, float]
    # Number-like text read on them (normalized), e.g. a partial plate.
    numbers: tuple[str, ...]
    vector: Sequence[float]
    # The photographer said they're not racing here (a spectator): never named or matched,
    # but still in the photo, so the racer isn't mistaken for its only rider.
    skipped: bool = False


def kit_matches(
    db: Database,
    gallery_id: str,
    timing: EventTiming,
    tags: Sequence[Row],
    taken: Mapping[str, set[str]],
) -> list[tuple[str, KitMatch]]:
    """Kit suggestions for a gallery, from its detected riders: see ``suggest_kit``."""
    riders: list[KitRider] = []
    for d in db.fetch(_GALLERY_RIDERS_SQL, {"gallery_id": gallery_id}):
        b = _json(d["bbox"])
        numbers = (partial_number(c["text"]) for c in _json(d["ocr_candidates"]))
        riders.append(
            KitRider(
                d["id"],
                d["photo_id"],
                (b["x"], b["y"], b["w"], b["h"]),
                tuple(n for n in numbers if n is not None),
                json.loads(d["embedding"]),
                bool(d["skipped"]),
            )
        )
    return suggest_kit(riders, tags, timing, taken)


def suggest_kit(
    riders: Sequence[KitRider],
    tags: Sequence[Row],
    timing: EventTiming,
    taken: Mapping[str, set[str]],
    min_similarity: float = MIN_SIMILARITY,
    min_margin: float = MIN_MARGIN,
) -> list[tuple[str, KitMatch]]:
    """Kit suggestions: (detected rider id, match). No database access,
    so the accuracy benchmark runs exactly what the solve runs.

    Known riders (anchors): the photographer's and racers' tags, confirmed tags, and confident
    plate reads, on the detected rider they name; or, for a tag with no detected rider (added
    by hand), the photo's one prominent unnamed rider when that tag is the only one left.
    Riders already named by any tag aren't matched again. ``tags``: the gallery's tags except
    burst and kit proposals. ``taken``: riders already tagged or rejected per photo."""
    if not riders:
        return []
    figures: dict[str, list[Figure]] = defaultdict(list)
    ids: dict[Figure, str] = {}
    reads: dict[Figure, list[str]] = {}
    raw: list[list[float]] = []
    skipped: set[Figure] = set()
    for r in riders:
        f = Figure(r.photo_id, len(raw), r.box)
        if r.skipped:
            skipped.add(f)
        figures[r.photo_id].append(f)
        ids[f] = r.id
        reads[f] = list(r.numbers)
        raw.append(list(r.vector))
    vectors = np.array(raw, dtype=np.float32)
    space = kit_space(vectors, feature_mean(vectors))
    by_id = {i: f for f, i in ids.items()}

    # Which figures are named, and by whom.
    named: dict[Figure, str] = {}
    anchors: list[tuple[str, str, Any]] = []
    by_photo: dict[str, list[Row]] = defaultdict(list)
    for t in tags:
        if t["state"] != "rejected":
            by_photo[t["photo_id"]].append(t)
    for photo_id, photo_tags in by_photo.items():
        known = [
            t
            for t in photo_tags
            if _trusted(t) or (t["source"] == "ocr" and t["confidence"] >= AUTO_MIN_CONFIDENCE)
        ]
        identified: dict[Figure, str] = {}
        for t in photo_tags:
            if (f := by_id.get(t.get("detected_rider_id") or "")) is not None:
                named[f] = t["participant_id"]
                if t in known:
                    identified[f] = t["participant_id"]
        left = [t["participant_id"] for t in known if t["participant_id"] not in named.values()]
        unnamed = [f for f in figures.get(photo_id, []) if f not in named]
        if len(left) == 1 and (f := lone_rider(unnamed)) is not None and f not in skipped:
            named[f] = identified[f] = left[0]
        anchors += [(pid, photo_id, space[f.index]) for f, pid in identified.items()]
    if not anchors:
        return []

    index = KitIndex.build(anchors)
    teammates = team_map(timing.readable(), lambda r: r["participant_id"])
    plate_of = {r["participant_id"]: r["bib"].lower() for r in timing.roster}
    out: list[tuple[str, KitMatch]] = []
    for photo_id, figs in figures.items():
        open_figs = [f for f in figs if f not in named and f not in skipped]
        if not open_figs:
            continue
        for m in match_photo(
            photo_id,
            open_figs,
            space[[f.index for f in open_figs]],
            index,
            taken.get(photo_id, set()),
            teammates,
            reads,
            plate_of,
            min_similarity,
            min_margin,
        ):
            out.append((ids[m.figure], m))
    return out


def _json(value: Any) -> Any:
    """jsonb arrives parsed (psycopg) or as text (Data API)."""
    return json.loads(value) if isinstance(value, str) else value


def _changed(current: Row, row: Row) -> bool:
    return any(
        current[k] != row[k] for k in ("state", "race_id", "lap_number", "position", "gap", "grp")
    )


def _replace_context(
    db: Database, tags: list[Row], timing: EventTiming, corrected: dict[str, float | None]
) -> None:
    rows: list[Row] = []
    for t in tags:
        if not _trusted(t):
            continue
        ctx = timing.context(t["participant_id"], corrected.get(t["photo_id"]))
        row: Row = {
            "id": t["id"],
            "lap_number": ctx.lap_number,
            "position": ctx.position_at_capture,
            "gap": ctx.gap_to_leader_ms,
            "grp": ctx.group_number,
        }
        if any(t[k] != row[k] for k in ("lap_number", "position", "gap", "grp")):
            rows.append(row)
    if rows:
        db.execute(
            """update photo_tags t set lap_number = c.lap_number, position_at_capture = c.position,
                      gap_to_leader_ms = c.gap, group_number = c.grp, updated_at = now()
               from jsonb_to_recordset(CAST(:rows AS jsonb))
                    as c(id text, lap_number int, position int, gap int, grp int)
               where t.id = CAST(c.id AS uuid)""",
            {"rows": as_json(rows)},
        )


def _save_offsets(
    db: Database, gallery_id: str, cameras: dict[str, Solution | None], overrides: dict[str, int]
) -> None:
    db.execute(
        """delete from camera_clock_offsets where gallery_id = CAST(:g AS uuid)
           and not manual_override""",
        {"g": gallery_id},
    )
    db.execute(
        "delete from photo_spots where gallery_id = CAST(:g AS uuid) and auto_detected",
        {"g": gallery_id},
    )
    solved = [
        {
            "camera": c,
            "offset_ms": int(s.offset_ms),
            "residual": int(s.residual_ms),
            "n": s.n_matches,
        }
        for c, s in cameras.items()
        if s is not None and c not in overrides
    ]
    if solved:
        db.execute(
            """insert into camera_clock_offsets (gallery_id, camera_serial, offset_ms,
                                                 residual_ms, n_matches)
               select CAST(:g AS uuid), s.camera, s.offset_ms, s.residual, s.n
               from jsonb_to_recordset(CAST(:rows AS jsonb))
                    as s(camera text, offset_ms bigint, residual int, n int)""",
            {"g": gallery_id, "rows": as_json(solved)},
        )
    spots = [
        {"race_id": race_id, "lag": round(lag, 3), "camera": c}
        for c, s in cameras.items()
        if s is not None
        for race_id, lag in s.spot_lag.items()
    ]
    if spots:
        db.execute(
            """insert into photo_spots (gallery_id, name, spot_lag_fraction, auto_detected)
               select CAST(:g AS uuid), 'Auto: ' || r.name || ' (' || s.camera || ')', s.lag, true
               from jsonb_to_recordset(CAST(:rows AS jsonb))
                    as s(race_id text, lag real, camera text)
               join races r on r.id = CAST(s.race_id AS uuid)""",
            {"g": gallery_id, "rows": as_json(spots)},
        )
