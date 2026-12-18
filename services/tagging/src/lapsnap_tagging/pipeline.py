"""Tagging pipeline.

``tag_photo``: read plate numbers in one photo, constrain them to the event's roster and record
them as detected riders + OCR tags.

``solve_gallery``: per camera body, solve the clock offset and spot lag from all plate reads
(OCR and the photographer's manual tags), correct every photo's capture time, share confident
reads across bursts, and re-place every tag in the race (lap, position, gap, group).

A plate read becomes a public ('auto') tag only when it is an exact roster match, confident, and
agrees with the solved timing; everything else is 'possible' and waits for the photographer.
Manual, racer-confirmed and rejected tags are never overwritten. Both steps are idempotent.
"""

from __future__ import annotations

import re
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone, tzinfo
from typing import Any, Protocol
from zoneinfo import ZoneInfo

from .burst import Frame, group_bursts, share_reads
from .context import NO_CONTEXT, Passing, TagContext, choose_race, context_at
from .db import Database, Row, as_json
from .roster import match_bib
from .solver import Observation, RiderTiming, Solution, solve_camera

DEFAULT_TIME_ZONE = "America/Toronto"
AUTO_MIN_CONFIDENCE = 0.9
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


class OriginalStore(Protocol):
    def get_original(self, key: str) -> bytes: ...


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


def tag_state(confidence: float, timing_agrees: bool) -> str:
    """Public only when confident and confirmed by timing. Near-miss roster matches are scaled
    below the threshold (NEAR_MATCH_FACTOR), so only exact plate reads can qualify."""
    return "auto" if timing_agrees and confidence >= AUTO_MIN_CONFIDENCE else "possible"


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


def tag_photo(db: Database, store: OriginalStore, reader: PlateReader, photo_id: str) -> int:
    """Read plates in one photo. Returns the number of riders tagged; re-running replaces the
    previous reads."""
    [photo] = db.fetch(_PHOTO_SQL, {"id": photo_id}) or [None]
    if photo is None or photo["status"] not in ("ready", "hidden"):
        return 0
    timing = EventTiming.load(db, photo["event_id"], photo["gallery_id"])
    at_ms = photo["corrected_ms"]
    best = match_reads(reader.read(store.get_original(photo["original_key"])), timing, at_ms)

    db.execute(
        """delete from photo_tags where photo_id = CAST(:id AS uuid) and source = 'ocr'
           and state in ('auto', 'possible')""",
        {"id": photo_id},
    )
    db.execute("delete from detected_riders where photo_id = CAST(:id AS uuid)", {"id": photo_id})
    if not best:
        return 0
    detections: list[dict[str, Any]] = [
        {
            "id": str(uuid.uuid4()),
            "participant_id": pid,
            "bbox": _box(read.box),
            "ocr": [{"text": read.text, "confidence": round(read.score, 4), "region": "plate"}],
            "confidence": conf,
        }
        for pid, (read, conf) in best.items()
    ]
    db.execute(
        """
        insert into detected_riders (id, photo_id, bbox, number_regions, ocr_candidates)
        select CAST(d.id AS uuid), CAST(:photo_id AS uuid), d.bbox, jsonb_build_array(d.bbox), d.ocr
        from jsonb_to_recordset(CAST(:rows AS jsonb)) as d(id text, bbox jsonb, ocr jsonb)
        """,
        {"photo_id": photo_id, "rows": as_json(detections)},
    )
    rows: list[Row] = []
    for d in detections:
        rider = timing.participant(d["participant_id"])
        assert rider is not None
        rows.append(
            _tag_row(
                photo_id,
                d["participant_id"],
                "ocr",
                d["confidence"],
                tag_state(d["confidence"], timing_agrees=False),
                rider["race_id"],
                timing.context(d["participant_id"], at_ms),
                detected_rider_id=d["id"],
            )
        )
    db.execute(_UPSERT_TAGS_SQL, {"rows": as_json(rows)})
    return len(rows)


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


def solve_gallery(
    db: Database, gallery_id: str, time_zone: str = DEFAULT_TIME_ZONE
) -> GallerySolve:
    photos = db.fetch(_GALLERY_PHOTOS_SQL, {"gallery_id": gallery_id, "unknown": UNKNOWN_CAMERA})
    if not photos:
        return GallerySolve({}, 0, 0)
    timing = EventTiming.load(db, photos[0]["event_id"])
    riders = timing.timings()
    bases = {p["id"]: base_ms(p["captured_raw"], p["captured_offset"], time_zone) for p in photos}
    camera_of = {p["id"]: p["camera"] for p in photos}

    # Stale burst proposals are recomputed from scratch.
    db.execute(
        """delete from photo_tags t using photos p where p.id = t.photo_id
           and p.gallery_id = CAST(:g AS uuid) and t.source = 'burst'
           and t.state in ('auto', 'possible')""",
        {"g": gallery_id},
    )
    all_tags = [
        t for t in db.fetch(_GALLERY_TAGS_SQL, {"gallery_id": gallery_id}) if t["source"] != "burst"
    ]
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
        trusted = t["source"] in ("manual", "racer_confirmed") or t["state"] == "confirmed"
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
        if t["source"] in ("manual", "racer_confirmed") or t["state"] == "confirmed":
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
            tag_state(t["confidence"], key in agrees),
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
        trusted = t["source"] in ("manual", "racer_confirmed") or t["state"] == "confirmed"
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
    if rows:
        db.execute(_UPSERT_TAGS_SQL, {"rows": as_json(rows)})

    _save_offsets(db, gallery_id, cameras, overrides)
    return GallerySolve(cameras, len(changes), sum(len(v) for v in shared.values()))


def _changed(current: Row, row: Row) -> bool:
    return any(
        current[k] != row[k] for k in ("state", "race_id", "lap_number", "position", "gap", "grp")
    )


def _replace_context(
    db: Database, tags: list[Row], timing: EventTiming, corrected: dict[str, float | None]
) -> None:
    rows: list[Row] = []
    for t in tags:
        if not (t["source"] in ("manual", "racer_confirmed") or t["state"] == "confirmed"):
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
