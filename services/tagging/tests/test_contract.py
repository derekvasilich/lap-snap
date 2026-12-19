"""Contract test: the tagging pipeline against a database migrated by Drizzle (the TypeScript
schema is the source of truth) and seeded with real imported results (2025 Hardwood O-Cup).

A simulated photographer stands 35% of the way round the lap with a camera clock that is an
hour and 20 seconds slow, photographing the Category A Men on every lap. Plate reads come from
a fake reader; everything else (roster constraint, clock solve, race placement, bursts, tag
rules) runs for real.
"""

from __future__ import annotations

import os
import subprocess
from collections.abc import Iterator, Sequence
from datetime import UTC, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from lapsnap_tagging.db import PsycopgDatabase
from lapsnap_tagging.pipeline import (
    TextRead,
    fingerprint_photo,
    kit_matching_on,
    purge_expired_kit,
    solve_gallery,
    tag_photo,
)

pytestmark = pytest.mark.integration

REPO = Path(__file__).resolve().parents[3]
EVENT = "2025-hardwood-cross-o-cup-p-b-trek"
RACE = "Category A Men (17+)"
CAMERA_SLOW_MS = 3_600_000 + 20_000
SPOT_LAG = 0.35
TORONTO = ZoneInfo("America/Toronto")


@pytest.fixture(scope="module")
def db() -> Iterator[PsycopgDatabase]:
    from testcontainers.postgres import PostgresContainer

    with PostgresContainer("pgvector/pgvector:pg17", driver=None) as pg:
        url = pg.get_connection_url()
        env = {**os.environ, "DATABASE_URL": url}
        for script in ("db:migrate", "db:seed"):
            subprocess.run(
                ["npm", "run", script], cwd=REPO, env=env, check=True, capture_output=True
            )
        database = PsycopgDatabase(url)
        yield database
        database.close()


class FakeStore:
    def get_original(self, key: str) -> bytes:
        return key.encode()


class FakeReader:
    def __init__(self, reads: dict[str, list[TextRead]]) -> None:
        self.reads = reads

    def read(self, image: bytes) -> list[TextRead]:
        return self.reads.get(image.decode(), [])


def wall_clock(ms: float) -> str:
    """Camera wall-clock string (no zone) for a true instant, with the camera's slow clock."""
    local = datetime.fromtimestamp((ms - CAMERA_SLOW_MS) / 1000, UTC).astimezone(TORONTO)
    return local.replace(tzinfo=None).isoformat(timespec="milliseconds")


@pytest.fixture(scope="module")
def scenario(db: PsycopgDatabase) -> dict[str, object]:
    [user] = db.fetch(
        """insert into users (cognito_sub, email) values ('tag-test', 'tag@example.com')
           returning id::text as id"""
    )
    [gallery] = db.fetch(
        """insert into galleries (photographer_id, event_id, slug, single_price_cents)
           select CAST(:u AS uuid), id, slug, 1500 from events where slug = :slug
           returning id::text as id""",
        {"u": user["id"], "slug": EVENT},
    )
    riders = db.fetch(
        """select rp.id::text as id, rp.bib, rp.final_place,
                  CAST(extract(epoch from r.actual_start_at) * 1000 AS float8) as start_ms,
                  array_agg(CAST(extract(epoch from x.passing_at) * 1000 AS float8)
                            order by x.lap_number) as lines
           from race_participants rp join races r on r.id = rp.race_id
           join events e on e.id = r.event_id
           join passings x on x.participant_id = rp.id
           where e.slug = :slug and r.name = :race and x.passing_at is not null
           group by rp.id, rp.bib, rp.final_place, r.actual_start_at
           order by rp.final_place nulls last limit 12""",
        {"slug": EVENT, "race": RACE},
    )
    photos: list[dict[str, object]] = []
    reads: dict[str, list[TextRead]] = {}
    n = 0
    for rider in riders:
        bounds = [rider["start_ms"], *rider["lines"]]
        for lap in range(1, len(bounds)):
            true_ms = bounds[lap - 1] + SPOT_LAG * (bounds[lap] - bounds[lap - 1])
            for frame in range(2 if lap == 2 else 1):  # a two-frame burst on lap 2
                n += 1
                key = f"originals/{gallery['id']}/{n}.jpg"
                photos.append(
                    {
                        "key": key,
                        "raw": wall_clock(true_ms + frame * 300),
                        "rider": rider["id"],
                        "bib": rider["bib"],
                        "lap": lap,
                        "true_ms": true_ms + frame * 300,
                        "frame": frame,
                    }
                )
                if frame == 0:
                    reads[key] = [
                        TextRead(rider["bib"], 0.97, (0.4, 0.4, 0.06, 0.05)),
                        TextRead("TREK", 0.99, (0.1, 0.9, 0.1, 0.05)),
                        TextRead("2025", 0.95, (0.8, 0.1, 0.1, 0.05)),
                    ]
    inserted = db.fetch(
        """insert into photos (gallery_id, original_key, sha256, captured_at_raw,
                               captured_at_corrected, camera_model, status)
           select CAST(:g AS uuid), p.key, md5(p.key) || md5(p.key), CAST(p.raw AS timestamp),
                  CAST(p.raw AS timestamp) at time zone 'America/Toronto', 'Canon EOS R6', 'ready'
           from jsonb_to_recordset(CAST(:rows AS jsonb)) as p(key text, raw text)
           returning id::text as id, original_key""",
        {
            "g": gallery["id"],
            "rows": __import__("json").dumps([{"key": p["key"], "raw": p["raw"]} for p in photos]),
        },
    )
    ids = {r["original_key"]: r["id"] for r in inserted}
    for p in photos:
        p["id"] = ids[p["key"]]
    return {"gallery": gallery["id"], "user": user["id"], "photos": photos, "reads": reads}


def test_reads_plates_solves_the_clock_and_places_photos_on_laps(
    db: PsycopgDatabase, scenario: dict[str, object]
) -> None:
    gallery = str(scenario["gallery"])
    photos: list[dict[str, object]] = scenario["photos"]  # type: ignore[assignment]
    reader = FakeReader(scenario["reads"])  # type: ignore[arg-type]
    read_photos = [p for p in photos if p["frame"] == 0]
    for p in photos:
        tag_photo(db, FakeStore(), reader, str(p["id"]))

    # Before solving: plate reads are only 'possible' (timing hasn't confirmed them).
    states = db.fetch(
        """select t.state::text as s, count(*) as n from photo_tags t
           join photos p on p.id = t.photo_id where p.gallery_id = CAST(:g AS uuid) group by 1""",
        {"g": gallery},
    )
    assert states == [{"s": "possible", "n": len(read_photos)}]
    assert db.fetch(
        """select count(*) as n from detected_riders d join photos p on p.id = d.photo_id
           where p.gallery_id = CAST(:g AS uuid)""",
        {"g": gallery},
    )[0]["n"] == len(read_photos)

    result = solve_gallery(db, gallery)
    [solution] = result.cameras.values()
    assert solution is not None
    assert solution.offset_ms == pytest.approx(CAMERA_SLOW_MS, abs=10_000)
    assert solution.n_matches >= 0.9 * len(read_photos)

    [offset] = db.fetch("select camera_serial, offset_ms, n_matches from camera_clock_offsets")
    assert offset["camera_serial"] == "Canon EOS R6"
    assert offset["offset_ms"] == pytest.approx(CAMERA_SLOW_MS, abs=10_000)
    [spot] = db.fetch("select spot_lag_fraction as f from photo_spots where auto_detected")
    assert spot["f"] == pytest.approx(SPOT_LAG, abs=0.05)

    corrected = {
        r["id"]: r["ms"]
        for r in db.fetch(
            """select id::text as id,
                      CAST(extract(epoch from captured_at_corrected) * 1000 AS float8) as ms
               from photos where gallery_id = CAST(:g AS uuid)""",
            {"g": gallery},
        )
    }
    assert all(abs(corrected[p["id"]] - p["true_ms"]) < 10_000 for p in photos)  # type: ignore[operator]

    tags = {
        (r["photo_id"], r["participant_id"]): r
        for r in db.fetch(
            """select photo_id::text as photo_id, participant_id::text as participant_id,
                      source::text as source, state::text as state, lap_number,
                      position_at_capture from photo_tags t
               join photos p on p.id = t.photo_id where p.gallery_id = CAST(:g AS uuid)""",
            {"g": gallery},
        )
    }
    for p in read_photos:
        tag = tags[(p["id"], p["rider"])]
        assert tag["source"] == "ocr"
        assert tag["state"] == "auto"
        assert tag["lap_number"] == p["lap"]
        assert (tag["position_at_capture"] is None) == (p["lap"] == 1)
    # The unread second frame of each lap-2 burst gets the rider as a 'possible' burst tag.
    for p in photos:
        if p["frame"] == 1:
            tag = tags[(p["id"], p["rider"])]
            assert (tag["source"], tag["state"], tag["lap_number"]) == ("burst", "possible", 2)
    # Banner text never becomes a tag; every plate read names the photographed rider.
    riders = {p["rider"] for p in photos}
    assert all(t["participant_id"] in riders for t in tags.values())
    by_id = {p["id"]: p for p in photos}
    assert all(
        t["participant_id"] == by_id[t["photo_id"]]["rider"]
        for t in tags.values()
        if t["source"] == "ocr"
    )


def test_respects_photographer_decisions_and_is_idempotent(
    db: PsycopgDatabase, scenario: dict[str, object]
) -> None:
    gallery = str(scenario["gallery"])
    photos: list[dict[str, object]] = scenario["photos"]  # type: ignore[assignment]
    reader = FakeReader(scenario["reads"])  # type: ignore[arg-type]
    first, second = photos[0], photos[3]

    # The photographer rejects one read and confirms another by hand.
    db.execute(
        """update photo_tags set state = 'rejected' where photo_id = CAST(:p AS uuid)""",
        {"p": first["id"]},
    )
    db.execute(
        """update photo_tags set source = 'manual', state = 'confirmed', lap_number = null
           where photo_id = CAST(:p AS uuid)""",
        {"p": second["id"]},
    )
    tag_photo(db, FakeStore(), reader, str(first["id"]))
    tag_photo(db, FakeStore(), reader, str(second["id"]))
    solve_gallery(db, gallery)
    burst_sql = """select t.id::text as id, t.photo_id::text as photo_id from photo_tags t
                   join photos p on p.id = t.photo_id
                   where p.gallery_id = CAST(:g AS uuid) and t.source = 'burst'
                   order by t.photo_id, t.id"""
    bursts = db.fetch(burst_sql, {"g": gallery})
    assert bursts
    # Nothing changed since: a second solve writes nothing new.
    again = solve_gallery(db, gallery)
    assert again.photos_corrected == 0
    # Suggestions keep their ids: the photographer's page still holds them, and confirming or
    # removing one by id must work after the solve their previous click started.
    assert db.fetch(burst_sql, {"g": gallery}) == bursts
    # A suggestion the solve no longer makes still goes: its burst partner's read is rejected.
    partner = next(p for p in photos if p["frame"] == 0 and p["lap"] == 2)
    dropped = next(p for p in photos if p["frame"] == 1 and p["rider"] == partner["rider"])
    db.execute(
        "update photo_tags set state = 'rejected' where photo_id = CAST(:p AS uuid)",
        {"p": partner["id"]},
    )
    solve_gallery(db, gallery)
    left = db.fetch(burst_sql, {"g": gallery})
    assert [b for b in bursts if b["photo_id"] != dropped["id"]] == left
    db.execute(
        "update photo_tags set state = 'auto' where photo_id = CAST(:p AS uuid)",
        {"p": partner["id"]},
    )
    solve_gallery(db, gallery)

    [rejected] = db.fetch(
        "select state::text as s from photo_tags where photo_id = CAST(:p AS uuid)",
        {"p": first["id"]},
    )
    assert rejected["s"] == "rejected"
    [manual] = db.fetch(
        """select source::text as source, state::text as state, lap_number from photo_tags
           where photo_id = CAST(:p AS uuid)""",
        {"p": second["id"]},
    )
    # Kept as the photographer's tag, but re-placed in the race with the corrected time.
    assert manual == {"source": "manual", "state": "confirmed", "lap_number": second["lap"]}

    # A manual clock override wins over the solver.
    db.execute(
        """insert into camera_clock_offsets (gallery_id, camera_serial, offset_ms, manual_override)
           values (CAST(:g AS uuid), 'Canon EOS R6', 0, true)""",
        {"g": gallery},
    )
    overridden = solve_gallery(db, gallery)
    assert overridden.cameras == {"Canon EOS R6": None}
    assert overridden.photos_corrected == len(photos)
    rows = db.fetch("select manual_override from camera_clock_offsets")
    assert rows == [{"manual_override": True}]


def test_gallery_waves_limit_which_riders_a_plate_read_can_name(
    db: PsycopgDatabase, scenario: dict[str, object]
) -> None:
    gallery = str(scenario["gallery"])
    photos: list[dict[str, object]] = scenario["photos"]  # type: ignore[assignment]
    reads: dict[str, list[TextRead]] = scenario["reads"]  # type: ignore[assignment]
    reader = FakeReader(reads)
    # A photo with a plate read that the previous test didn't review (rejections stick).
    photo = next(p for p in photos[4:] if p["key"] in reads)
    [race] = db.fetch(
        """select r.id::text as id from races r join events e on e.id = r.event_id
           where e.slug = :slug and r.name = :race""",
        {"slug": EVENT, "race": RACE},
    )
    [other] = db.fetch(
        """select r.id::text as id from races r join events e on e.id = r.event_id
           where e.slug = :slug and r.name <> :race and not exists (
             select 1 from race_participants rp where rp.race_id = r.id and rp.bib = :bib)
           limit 1""",
        {"slug": EVENT, "race": RACE, "bib": photo["bib"]},
    )

    def tags_of(photo_id: object) -> list[dict[str, object]]:
        return db.fetch(
            """select participant_id::text as participant_id, race_id::text as race_id
               from photo_tags where photo_id = CAST(:p AS uuid)
               and source = 'ocr' and state <> 'rejected'""",
            {"p": photo_id},
        )

    def scope(race_id: str | None) -> None:
        db.execute("delete from gallery_races where gallery_id = CAST(:g AS uuid)", {"g": gallery})
        if race_id:
            db.execute(
                "insert into gallery_races values (CAST(:g AS uuid), CAST(:r AS uuid))",
                {"g": gallery, "r": race_id},
            )

    try:
        # The photographer shot a different wave: the plate is that rider's, so it names nobody
        # (not even a similar plate in the gallery's wave).
        scope(other["id"])
        tag_photo(db, FakeStore(), reader, str(photo["id"]))
        assert tags_of(photo["id"]) == []
        scope(race["id"])  # the rider's own race
        tag_photo(db, FakeStore(), reader, str(photo["id"]))
        assert [t["participant_id"] for t in tags_of(photo["id"])] == [photo["rider"]]
    finally:
        scope(None)
        tag_photo(db, FakeStore(), reader, str(photo["id"]))


class FakeFinder:
    """Riders per photo key: (box, kit) with kits as basis directions (768 numbers)."""

    def __init__(self, riders: dict[str, list[tuple[tuple[float, float, float, float], int]]]):
        self.riders = riders

    @staticmethod
    def _vector(kit: int) -> list[float]:
        vector = [0.02] * 768
        vector[kit] = 1.0
        return vector

    def find(
        self, image: bytes, plates: object, fingerprint: bool = True
    ) -> list[tuple[tuple[float, float, float, float], list[float] | None]]:
        return [
            (box, self._vector(kit) if fingerprint else None)
            for box, kit in self.riders.get(image.decode(), [])
        ]

    def fingerprints(
        self, image: bytes, boxes: Sequence[tuple[float, float, float, float]]
    ) -> list[list[float]]:
        kits = dict(self.riders.get(image.decode(), []))
        return [
            self._vector(next(k for b, k in kits.items() if b == pytest.approx(box)))
            for box in boxes
        ]


class ChestFakeReader(FakeReader):
    """Also reads riders' chests: photo key → text read on each rider found there."""

    def __init__(self, reads: dict[str, list[TextRead]], chests: dict[str, list[str]]) -> None:
        super().__init__(reads)
        self.chests = chests

    def read_chests(
        self, image: bytes, riders: list[tuple[float, float, float, float]]
    ) -> list[list[TextRead]]:
        texts = self.chests.get(image.decode(), [])
        return [
            [TextRead(t, 0.95, (b[0] + 0.1 * b[2], b[1] + 0.2 * b[3], 0.05, 0.03))] if t else []
            for b, t in zip(riders, texts + [""] * len(riders), strict=False)
        ]


def test_kit_matching_suggests_riders_seen_elsewhere_in_the_gallery(
    db: PsycopgDatabase,
) -> None:
    [user] = db.fetch(
        """insert into users (cognito_sub, email) values ('kit-test', 'kit@example.com')
           returning id::text as id"""
    )
    [gallery] = db.fetch(
        """insert into galleries (photographer_id, event_id, slug, single_price_cents, title)
           select CAST(:u AS uuid), id, 'kit-test', 1500, 'Kit test' from events where slug = :slug
           returning id::text as id""",
        {"u": user["id"], "slug": EVENT},
    )
    g = gallery["id"]
    # An adult wave: kit matching never runs on youth races (tested at the end).
    db.execute(
        """insert into gallery_races (gallery_id, race_id)
           select CAST(:g AS uuid), r.id from races r join events e on e.id = r.event_id
           where e.slug = :slug and r.name = :race""",
        {"g": g, "slug": EVENT, "race": RACE},
    )
    [x, y] = db.fetch(
        """select rp.id::text as id, rp.bib from race_participants rp
           join races r on r.id = rp.race_id join events e on e.id = r.event_id
           where e.slug = :slug and r.name = :race order by rp.bib limit 2""",
        {"slug": EVENT, "race": RACE},
    )
    left, right = (0.1, 0.2, 0.3, 0.7), (0.6, 0.2, 0.3, 0.7)
    plate = (0.2, 0.5, 0.05, 0.04)  # on `left`
    keys = [f"kit/{g}/{n}.jpg" for n in range(1, 6)]
    finder = FakeFinder(
        {
            keys[0]: [(left, 0), (right, 1)],  # x (plate read) and y
            keys[1]: [(left, 0)],  # x again, plate hidden
            keys[2]: [(left, 2)],  # somebody nobody has tagged
            keys[3]: [(left, 1)],  # y, tagged by hand
            keys[4]: [(left, 3), (right, 4)],  # x's plate on his chest; a jersey
        }
    )
    reader = ChestFakeReader(
        {keys[0]: [TextRead(x["bib"], 0.97, plate), TextRead("TREK", 0.9, plate)]},
        {keys[4]: [x["bib"], "MIDWEEK"]},
    )
    ids = {
        r["original_key"]: r["id"]
        for r in db.fetch(
            """insert into photos (gallery_id, original_key, sha256, status)
               select CAST(:g AS uuid), k, md5(k), 'ready' from unnest(CAST(:keys AS text[])) k
               returning id::text as id, original_key""",
            {"g": g, "keys": keys},
        )
    }
    photo = [ids[k] for k in keys]
    for p in photo:
        tag_photo(db, FakeStore(), reader, p, finder)

    def kit_tags() -> list[tuple[str, str, str, bool]]:
        rows = db.fetch(
            """select t.photo_id::text as photo, t.participant_id::text as rider,
                      t.state::text as state, t.detected_rider_id is not null as linked
               from photo_tags t join photos p on p.id = t.photo_id
               where p.gallery_id = CAST(:g AS uuid) and t.source = 'reid'
               order by 1, 2""",
            {"g": g},
        )
        return [(r["photo"], r["rider"], r["state"], r["linked"]) for r in rows]

    # Every rider's box and fingerprint is kept; the plate read is on x's.
    riders = db.fetch(
        """select d.photo_id::text as photo, jsonb_array_length(d.ocr_candidates) as reads,
                  d.embedding is not null as fingerprinted
           from detected_riders d where d.photo_id = CAST(:p AS uuid) order by d.bbox->>'x'""",
        {"p": photo[0]},
    )
    assert [(r["reads"], r["fingerprinted"]) for r in riders] == [(1, True), (0, True)]

    # Chest reads: x's plate, read only on his chest, tags him on that rider; jersey text is
    # kept with the rider it was read on.
    chest = db.fetch(
        """select d.ocr_candidates as ocr, t.participant_id::text as rider,
                  t.source::text as source
           from detected_riders d left join photo_tags t on t.detected_rider_id = d.id
           where d.photo_id = CAST(:p AS uuid) order by d.bbox->>'x'""",
        {"p": photo[4]},
    )
    assert [(c["rider"], c["source"]) for c in chest] == [(x["id"], "ocr"), (None, None)]
    assert [o["region"] for o in chest[0]["ocr"]] == ["chest"]
    assert chest[1]["ocr"][0]["text"] == "MIDWEEK"

    result = solve_gallery(db, g)
    assert result.kit_tags == 1
    assert kit_tags() == [(photo[1], x["id"], "possible", True)]

    # The photographer tags y by hand on the 4th photo: y is now known, so y's figure in the
    # 1st photo is suggested too.
    db.execute(
        """insert into photo_tags (photo_id, participant_id, source, confidence, state)
           values (CAST(:p AS uuid), CAST(:r AS uuid), 'manual', 1, 'confirmed')""",
        {"p": photo[3], "r": y["id"]},
    )
    assert solve_gallery(db, g).kit_tags == 2
    assert kit_tags() == sorted(
        [(photo[1], x["id"], "possible", True), (photo[0], y["id"], "possible", True)]
    )

    # A rejected suggestion stays rejected and isn't suggested again.
    db.execute(
        """update photo_tags set state = 'rejected'
           where photo_id = CAST(:p AS uuid) and source = 'reid'""",
        {"p": photo[1]},
    )
    assert solve_gallery(db, g).kit_tags == 1  # only y's suggestion is left
    assert (photo[1], x["id"], "rejected", True) in kit_tags()
    assert (photo[1], x["id"], "possible", True) not in kit_tags()

    # A confirmed suggestion is kept, and counts as knowing that rider's kit.
    db.execute(
        """update photo_tags set state = 'confirmed'
           where photo_id = CAST(:p AS uuid) and source = 'reid'""",
        {"p": photo[0]},
    )
    assert solve_gallery(db, g).kit_tags == 0
    assert (photo[0], y["id"], "confirmed", True) in kit_tags()

    def fingerprinted() -> int:
        return db.fetch(
            """select count(*) as n from detected_riders d join photos p on p.id = d.photo_id
               where p.gallery_id = CAST(:g AS uuid) and d.embedding is not null""",
            {"g": g},
        )[0]["n"]

    printed = fingerprinted()
    assert printed > 0
    db.execute(
        """update photo_tags set state = 'possible'
           where photo_id = CAST(:p AS uuid) and source = 'reid'""",
        {"p": photo[1]},
    )  # an open suggestion again

    # The photographer adds a youth wave: no fingerprints of minors, so every fingerprint
    # and open suggestion goes; their own decisions (the confirmed one) stay.
    db.execute(
        """insert into gallery_races (gallery_id, race_id)
           select CAST(:g AS uuid), r.id from races r join events e on e.id = r.event_id
           where e.slug = :slug and r.youth limit 1""",
        {"g": g, "slug": EVENT},
    )
    assert kit_matching_on(db, g) is False
    assert solve_gallery(db, g).kit_tags == 0
    assert fingerprinted() == 0
    assert kit_tags() == [(photo[0], y["id"], "confirmed", True)]
    tag_photo(db, FakeStore(), reader, photo[2], finder)  # new reads aren't fingerprinted
    assert fingerprinted() == 0
    assert fingerprint_photo(db, FakeStore(), finder, photo[0]) == 0

    # Youth wave removed: fingerprints are filled in for the riders already found (boxes and
    # tags kept, no re-read), and suggestions come back.
    db.execute(
        """delete from gallery_races gr using races r
           where gr.race_id = r.id and gr.gallery_id = CAST(:g AS uuid) and r.youth""",
        {"g": g},
    )
    assert kit_matching_on(db, g) is True
    for pid in photo:
        fingerprint_photo(db, FakeStore(), finder, pid)
    assert fingerprinted() == printed
    assert solve_gallery(db, g).kit_tags == 1

    # Switched off in the gallery's settings: same as youth.
    db.execute("update galleries set kit_matching = false where id = CAST(:g AS uuid)", {"g": g})
    assert solve_gallery(db, g).kit_tags == 0
    assert fingerprinted() == 0

    # 30 days after publishing, fingerprints are deleted (daily) and never made again.
    def published_ago(interval: str) -> None:
        db.execute(
            """update galleries set published_at = now() - CAST(:i AS interval)
               where id = CAST(:g AS uuid)""",
            {"g": g, "i": interval},
        )

    db.execute("update galleries set kit_matching = true where id = CAST(:g AS uuid)", {"g": g})
    for pid in photo:
        fingerprint_photo(db, FakeStore(), finder, pid)
    published_ago("29 days")
    assert purge_expired_kit(db) == []
    assert fingerprinted() == printed
    published_ago("31 days")
    assert purge_expired_kit(db) == [g]
    assert fingerprinted() == 0
    assert kit_matching_on(db, g) is False
    assert fingerprint_photo(db, FakeStore(), finder, photo[0]) == 0


def test_untimed_photos_publish_confident_exact_reads(
    db: PsycopgDatabase, scenario: dict[str, object]
) -> None:
    """Photos with no capture time (e.g. saved from social media) have nothing to check a read
    against, so a confident exact plate read goes public on its own; a weak one still waits."""
    photos: list[dict[str, object]] = scenario["photos"]  # type: ignore[assignment]
    [user] = db.fetch(
        """insert into users (cognito_sub, email) values ('tag-untimed', 'untimed@example.com')
           returning id::text as id"""
    )
    [gallery] = db.fetch(
        """insert into galleries (photographer_id, event_id, slug, single_price_cents)
           select CAST(:u AS uuid), event_id, 'untimed', 1500 from galleries
           where id = CAST(:g AS uuid)
           returning id::text as id""",
        {"u": user["id"], "g": scenario["gallery"]},
    )
    sure, unsure = photos[0], photos[-1]
    reads: dict[str, list[TextRead]] = {}
    ids: dict[str, str] = {}
    for name, rider, conf in (("sure", sure, 0.97), ("unsure", unsure, 0.6)):
        key = f"originals/{gallery['id']}/{name}.jpg"
        reads[key] = [TextRead(str(rider["bib"]), conf, (0.4, 0.4, 0.06, 0.05))]
        [row] = db.fetch(
            """insert into photos (gallery_id, original_key, sha256, status)
               values (CAST(:g AS uuid), :k, md5(:k) || md5(:k), 'ready')
               returning id::text as id""",
            {"g": gallery["id"], "k": key},
        )
        ids[name] = row["id"]
    reader = FakeReader(reads)

    def state(name: str) -> object:
        return db.fetch(
            "select state::text as s from photo_tags where photo_id = CAST(:p AS uuid)",
            {"p": ids[name]},
        )[0]["s"]

    unread = """select count(*) as n from photos
                where gallery_id = CAST(:g AS uuid) and plates_read_at is null"""
    assert db.fetch(unread, {"g": gallery["id"]})[0]["n"] == 2
    for photo_id in ids.values():
        tag_photo(db, FakeStore(), reader, photo_id)
    assert db.fetch(unread, {"g": gallery["id"]})[0]["n"] == 0  # the page's progress line
    assert (state("sure"), state("unsure")) == ("auto", "possible")
    solve_gallery(db, gallery["id"])  # the solve keeps them that way
    assert (state("sure"), state("unsure")) == ("auto", "possible")
