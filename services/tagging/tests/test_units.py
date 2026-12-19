from __future__ import annotations

import io
import json
from typing import Any

import pytest
from PIL import Image

from lapsnap_tagging import handler as handler_mod
from lapsnap_tagging.burst import Frame, group_bursts, share_reads
from lapsnap_tagging.context import NO_CONTEXT, Passing, TagContext, choose_race, context_at
from lapsnap_tagging.db import DataApiDatabase, as_json, data_api_parameter, to_psycopg
from lapsnap_tagging.ocr import RapidOcrReader, prepare
from lapsnap_tagging.pipeline import (
    EventTiming,
    GallerySolve,
    TextRead,
    base_ms,
    pick_reads,
    same_spot,
    tag_state,
)
from lapsnap_tagging.roster import NEAR_MATCH_FACTOR, BibMatch, match_bib, normalize

ROSTER = frozenset({"7", "33", "133", "214", "1001"})


# ── Roster ──────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("33", "33"),
        (" 3 3 ", "33"),
        ("#133", "133"),
        ("2I4", "214"),
        ("IOO1", "1001"),
        ("007", "7"),
        ("0", None),
        ("TREK", None),
        ("12345", None),
        ("", None),
        ("S5", "55"),
        ("20g", "209"),
        # Letters alone are never a plate (watermarks, logos, jersey text).
        ("S", None),
        ("SI", None),
        ("SII", None),
        ("I", None),
        ("G", None),
        ("T", None),
        ("OO", None),
    ],
)
def test_normalize(text: str, expected: str | None) -> None:
    assert normalize(text) == expected


def test_match_bib_exact_and_near() -> None:
    assert match_bib("33", 0.95, ROSTER) == BibMatch("33", 0.95, exact=True)
    # One dropped digit, unique neighbour: accepted at reduced confidence.
    assert match_bib("21", 0.9, ROSTER) == BibMatch("214", 0.9 * NEAR_MATCH_FACTOR, exact=False)
    # Ambiguous neighbours (33 → 3? / 133), single digits and non-numbers: rejected.
    assert match_bib("13", 0.9, ROSTER) is None
    assert match_bib("8", 0.99, ROSTER) is None
    assert match_bib("TREK", 0.99, ROSTER) is None
    assert match_bib("9999", 0.99, ROSTER) is None
    # Same-length substitution.
    assert match_bib("1002", 0.8, frozenset({"1001"})) == BibMatch("1001", 0.8 * 0.6, False)


def test_near_match_never_reaches_auto_confidence() -> None:
    assert NEAR_MATCH_FACTOR * 1.0 < 0.9
    assert tag_state(0.95, timing_agrees=True) == "auto"
    assert tag_state(0.95, timing_agrees=False) == "possible"
    assert tag_state(0.6, timing_agrees=True) == "possible"
    # No capture time: nothing to check against, so a confident exact read goes public alone.
    assert tag_state(0.95, timing_agrees=False, untimed=True) == "auto"
    assert tag_state(0.6, timing_agrees=False, untimed=True) == "possible"


# ── Bursts ──────────────────────────────────────────────────────────────────────────────────


def test_group_bursts_per_camera() -> None:
    frames = [
        Frame("a1", "A", 1000),
        Frame("a2", "A", 1400),
        Frame("a3", "A", 9000),
        Frame("b1", "B", 1100),
        Frame("x", "A", None),
    ]
    assert sorted(map(sorted, group_bursts(frames))) == [["a1", "a2"], ["a3"], ["b1"], ["x"]]


def test_share_reads_across_a_burst() -> None:
    bursts = [["p1", "p2", "p3", "p4"], ["q1"], ["s1", "s2"]]
    reads = {
        "p1": {"r33": 0.95},
        "p2": {"r7": 0.5},
        "p3": {"r33": 0.85},
        "q1": {"r9": 0.99},
        "s1": {"r5": 0.4},
    }
    shared = share_reads(bursts, reads)
    # Only the unread frame gets the confident read; weak reads aren't shared.
    assert shared == {"p4": {"r33": pytest.approx(0.95 * 0.75)}}


# ── Context ─────────────────────────────────────────────────────────────────────────────────

LAPS = [
    Passing(1, 8_000, 5, 12_000, 4),
    Passing(2, 16_000, 3, 9_500, 2),
    Passing(3, 24_000, 2, 4_000, 1),
]


def test_context_at() -> None:
    assert context_at(LAPS, 20_000, 0, 3) == TagContext(3, 3, 9_500, 2)
    assert context_at(LAPS, 4_000, 0, 3) == TagContext(1, None, None, None)
    assert context_at(LAPS, -1, 0, 3) == NO_CONTEXT
    assert context_at(LAPS, 30_000, 0, 3) == NO_CONTEXT
    assert context_at(LAPS, None, 0, 3) == NO_CONTEXT
    assert context_at([], 5, 0, 3) == NO_CONTEXT
    assert context_at(LAPS, 30_000, None, None).lap_number == 4


def test_choose_race() -> None:
    cands: list[tuple[str, float | None]] = [("A", 0.0), ("B", 3_600_000.0), ("U", None)]
    assert choose_race(cands, 1_000) == "A"
    assert choose_race(cands, 4_000_000) == "B"
    assert choose_race(cands, None) == "A"
    assert choose_race([("B", 10.0), ("A", 20.0)], 5) == "B"


# ── Time ────────────────────────────────────────────────────────────────────────────────────


def test_base_ms_uses_exif_offset_then_event_time_zone() -> None:
    utc = 1_759_673_553_450.0  # 2025-10-05T14:12:33.450Z
    assert base_ms("2025-10-05T10:12:33.450", "-04:00", "Europe/Paris") == utc
    assert base_ms("2025-10-05T14:12:33.450", "+00:00", "America/Toronto") == utc
    assert base_ms("2025-10-05T10:12:33.450", None, "America/Toronto") == utc
    assert base_ms("2025-10-05T10:12:33.450", "garbage", "America/Toronto") == utc
    assert base_ms(None, None, "America/Toronto") is None


# ── Database adapters ───────────────────────────────────────────────────────────────────────


def test_to_psycopg_keeps_casts_and_literals() -> None:
    sql = "select CAST(:id AS uuid), x::text, '50%' from t where a = :a_b and b = :id"
    assert to_psycopg(sql) == (
        "select CAST(%(id)s AS uuid), x::text, '50%%' from t where a = %(a_b)s and b = %(id)s"
    )


def test_data_api_parameters_and_rows() -> None:
    assert data_api_parameter("a", None) == {"name": "a", "value": {"isNull": True}}
    assert data_api_parameter("a", True) == {"name": "a", "value": {"booleanValue": True}}
    assert data_api_parameter("a", 3) == {"name": "a", "value": {"longValue": 3}}
    assert data_api_parameter("a", 1.5) == {"name": "a", "value": {"doubleValue": 1.5}}
    assert data_api_parameter("a", "x") == {"name": "a", "value": {"stringValue": "x"}}
    with pytest.raises(TypeError):
        data_api_parameter("a", [1])

    calls: list[dict[str, Any]] = []

    class Client:
        def execute_statement(self, **kw: Any) -> dict[str, Any]:
            calls.append(kw)
            return {"formattedRecords": json.dumps([{"id": "1"}])} if "select" in kw["sql"] else {}

    db = DataApiDatabase(Client(), "arn:cluster", "arn:secret", "lapsnap")
    assert db.fetch("select :x", {"x": 1}) == [{"id": "1"}]
    db.execute("delete from t")
    assert calls[0]["resourceArn"] == "arn:cluster"
    assert calls[0]["parameters"] == [{"name": "x", "value": {"longValue": 1}}]
    assert calls[1]["parameters"] == []
    assert as_json([{"a": 1}]) == '[{"a":1}]'


# ── Gallery waves ───────────────────────────────────────────────────────────────────────────


def test_gallery_waves_narrow_plate_matching_but_not_the_roster() -> None:
    roster = [
        {"participant_id": "a", "race_id": "wave3", "bib": "476", "start_ms": None},
        {"participant_id": "b", "race_id": "wave4", "bib": "517", "start_ms": None},
        {"participant_id": "c", "race_id": "wave4", "bib": "5", "start_ms": None},
        {"participant_id": "d", "race_id": "wave3", "bib": "5", "start_ms": None},
    ]
    whole = EventTiming(roster, {})
    assert whole.bibs() == {"476", "517", "5"}
    assert whole.participant_for("5", None)["participant_id"] == "c"  # first race listed

    wave3 = EventTiming(roster, {}, frozenset({"wave3"}))
    assert wave3.bibs() == {"476", "5"}
    assert wave3.bibs_elsewhere() == {"517"}
    assert whole.bibs_elsewhere() == frozenset()
    assert wave3.participant_for("5", None)["participant_id"] == "d"  # the gallery's wave
    assert wave3.participant("b") is not None  # manual tags outside the waves still resolve


def test_a_plate_from_another_wave_never_near_matches() -> None:
    wave3 = frozenset({"217", "211", "476"})
    # "517" is a Wave 4 rider's plate: that rider or nobody, not 217 one digit away.
    assert match_bib("517", 0.98, wave3, elsewhere=frozenset({"517"})) is None
    assert match_bib("517", 0.98, wave3) == BibMatch("217", 0.98 * NEAR_MATCH_FACTOR, exact=False)
    # Reads that are nobody's plate still near-match.
    assert match_bib("2l7", 0.9, wave3, elsewhere=frozenset({"517"})) == BibMatch("217", 0.9, True)


def test_a_t_on_a_plate_could_be_a_1_or_a_7() -> None:
    from lapsnap_tagging.roster import readings

    assert readings("44T") == ["447", "441"]
    assert readings("TREK") == []
    # Christie Cross: 441's plate read "44T" while 447 also raced; naming either is a guess.
    both = frozenset({"441", "447"})
    assert match_bib("44T", 0.93, both) is None
    assert match_bib("44T", 0.93, frozenset({"441"}), elsewhere=frozenset({"447"})) is None
    # Only one of them racing: that's who it is.
    assert match_bib("44T", 0.93, frozenset({"441", "450"})) == BibMatch("441", 0.93, True)
    assert match_bib("44T", 0.93, frozenset({"447"})) == BibMatch("447", 0.93, True)


# ── One rider per spot ──────────────────────────────────────────────────────────────────────


def test_same_spot() -> None:
    plate = (0.368, 0.310, 0.043, 0.018)
    assert same_spot(plate, (0.381, 0.314, 0.016, 0.009))  # "2" inside "122"
    assert same_spot(plate, plate)
    assert not same_spot(plate, (0.40, 0.32, 0.04, 0.02))  # overlaps under half
    assert not same_spot(plate, (0.86, 0.37, 0.02, 0.01))  # elsewhere
    assert not same_spot(plate, (0.40, 0.31, 0.0, 0.0))  # degenerate


def test_pick_reads_keeps_the_most_confident_rider_per_spot() -> None:
    def read(text: str, box: tuple[float, float, float, float]) -> TextRead:
        return TextRead(text, 0.9, box)

    plate = (0.694, 0.320, 0.026, 0.017)
    r209 = read("20g", (0.700, 0.324, 0.015, 0.009))  # whole-photo read, inside the plate
    r204 = read("204", plate)  # zoomed read of the same plate
    r517 = read("517", (0.862, 0.376, 0.021, 0.008))  # another rider
    r517b = read("517", (0.863, 0.377, 0.020, 0.008))
    picked = pick_reads(
        [("p209", r209, 0.89), ("p204", r204, 0.997), ("p517", r517, 0.9), ("p517", r517b, 0.98)]
    )
    assert picked == {"p204": (r204, 0.997), "p517": (r517b, 0.98)}


# ── OCR wrapper ─────────────────────────────────────────────────────────────────────────────


def jpeg(w: int, h: int, orientation: int | None = None) -> bytes:
    img = Image.new("RGB", (w, h), (255, 0, 0))
    buf = io.BytesIO()
    exif = Image.Exif()
    if orientation:
        exif[0x0112] = orientation
    img.save(buf, "JPEG", exif=exif.tobytes())
    return buf.getvalue()


def test_prepare_rotates_downscales_and_converts_to_bgr() -> None:
    pixels = prepare(jpeg(4000, 3000, orientation=6), long_edge=800)
    assert pixels.shape == (800, 600, 3)  # rotated upright, long edge 800
    assert tuple(pixels[0, 0]) == pytest.approx((0, 0, 254), abs=2)


def test_reader_normalizes_boxes() -> None:
    class Engine:
        def __call__(self, _pixels: Any) -> tuple[list[Any], float]:
            return [[[[100, 50], [300, 50], [300, 150], [100, 150]], "TREK", 0.97]], 0.1

    [read] = RapidOcrReader(Engine()).read(jpeg(1000, 500))  # no digit: no zoomed read
    assert read.text == "TREK"
    assert read.score == 0.97
    assert read.box == pytest.approx((0.1, 0.1, 0.2, 0.2))

    class Empty:
        def __call__(self, _pixels: Any) -> tuple[None, float]:
            return None, 0.0

    assert RapidOcrReader(Empty()).read(jpeg(10, 10)) == []


def test_reader_zooms_in_on_number_like_reads() -> None:
    """A small number read partially ("26") is re-read from an enlarged crop ("266")."""
    calls: list[tuple[int, int]] = []

    class Engine:
        def __call__(self, pixels: Any) -> tuple[list[Any], float]:
            h, w = pixels.shape[:2]
            calls.append((w, h))
            if (w, h) == (1000, 2000):  # the whole photo
                return [
                    [[[400, 700], [440, 700], [440, 730], [400, 730]], "26", 0.8],
                    [[[100, 100], [300, 100], [300, 140], [100, 140]], "SHIMANO", 0.9],
                ], 0.1
            # The crop: 40 px read + 40 px margin each side = 120 px square, enlarged 3x.
            return [[[[120, 135], [240, 135], [240, 225], [120, 225]], "266", 0.99]], 0.1

    reads = RapidOcrReader(Engine()).read(jpeg(1000, 2000))
    assert calls == [(1000, 2000), (360, 360)]  # only the read with a digit is zoomed
    assert [r.text for r in reads] == ["26", "SHIMANO", "266"]
    # Crop starts at (360, 655); crop pixel (120, 135) / 3 → photo (400, 700).
    assert reads[2].box == pytest.approx((0.4, 0.35, 0.04, 0.015))


def test_zoom_region_is_clamped_and_capped() -> None:
    from lapsnap_tagging.ocr import ZOOM_MAX_READS, zoom_region

    assert zoom_region((0.4, 0.35, 0.04, 0.015), 1000, 2000) == (360, 655, 480, 775)
    assert zoom_region((0.0, 0.0, 0.1, 0.1), 100, 100) == (0, 0, 20, 20)
    assert zoom_region((0.95, 0.95, 0.05, 0.05), 100, 100) == (90, 90, 100, 100)

    calls: list[int] = []

    class Busy:
        def __call__(self, pixels: Any) -> tuple[list[Any] | None, float]:
            calls.append(pixels.shape[1])
            if len(calls) > 1:
                return None, 0.0
            return [
                [[[10 * i, 10], [10 * i + 8, 10], [10 * i + 8, 18], [10 * i, 18]], "1", 0.9]
                for i in range(1, 40)
            ], 0.1

    reads = RapidOcrReader(Busy()).read(jpeg(500, 100))
    assert len(reads) == 39
    assert len(calls) == 1 + ZOOM_MAX_READS


def test_reader_reads_riders_chests() -> None:
    """Each rider's upper body is read from an enlarged crop; boxes map back to the photo."""
    from lapsnap_tagging.ocr import chest_region

    # Rider box 0.2..0.6 wide, 0.1..0.9 high on a 1000x1000 photo.
    assert chest_region((0.2, 0.1, 0.4, 0.8), 1000, 1000) == (240, 164, 560, 540)
    assert chest_region((-0.1, -0.1, 0.5, 0.5), 100, 100) == (0, 0, 35, 17)

    calls: list[tuple[int, int]] = []

    class Engine:
        def __call__(self, pixels: Any) -> tuple[list[Any], float]:
            h, w = pixels.shape[:2]
            calls.append((w, h))
            # 320x376 crop enlarged 2.66x (to 1000 px tall): read at crop (266, 266).
            return [[[[266, 266], [532, 266], [532, 532], [266, 532]], "MIDWEEK", 0.9]], 0.1

    reader = RapidOcrReader(Engine())
    [[read], []] = reader.read_chests(
        jpeg(1000, 1000), [(0.2, 0.1, 0.4, 0.8), (0.0, 0.0, 0.001, 0.001)]
    )
    # The chest, then each sleeve (MIDWEEK isn't a number, so not kept from a sleeve); the tiny
    # rider is skipped.
    assert calls == [(851, 1000), (319, 1000), (319, 1000)]
    assert read.text == "MIDWEEK"
    assert read.box[:2] == pytest.approx((0.34, 0.264), abs=0.002)
    assert reader.read_chests(jpeg(10, 10), []) == []


def test_sleeve_regions_cover_both_edges_of_the_rider_at_chest_height() -> None:
    from lapsnap_tagging.ocr import sleeve_regions

    # Plates pinned on a shoulder sit at the box's edge, which the chest crop trims off.
    assert sleeve_regions((0.2, 0.1, 0.4, 0.8), 1000, 1000) == [
        (200, 164, 320, 540),
        (480, 164, 600, 540),
    ]
    assert sleeve_regions((-0.1, -0.1, 0.5, 0.5), 100, 100)[0][:2] == (0, 0)


# ── Lambda handler ──────────────────────────────────────────────────────────────────────────


def test_tagging_handler_reads_plates_then_requests_one_solve_per_gallery(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tagged: list[str] = []
    requested: list[str] = []

    def fake_tag(_db: Any, _store: Any, _reader: Any, photo_id: str, _finder: Any) -> int:
        if photo_id == "boom":
            raise RuntimeError("bad image")
        tagged.append(photo_id)
        return 1

    def fake_gallery_of(_db: Any, photo_id: str) -> str | None:
        return {"p9": "g-broken", "gone": None}.get(photo_id, "g1")

    def request(gallery: str) -> None:
        if gallery == "g-broken":
            raise RuntimeError("sqs down")
        requested.append(gallery)

    monkeypatch.setattr(handler_mod, "tag_photo", fake_tag)
    monkeypatch.setattr(handler_mod, "gallery_of", fake_gallery_of)
    deps = handler_mod.Deps(db=None, store=None, reader=None, request_solve=request)  # type: ignore[arg-type]
    records = [
        {"messageId": "m1", "body": json.dumps({"photoId": "p1"})},
        {"messageId": "m2", "body": json.dumps({"photoId": "p2"})},
        {"messageId": "m3", "body": json.dumps({"photoId": "gone"})},
        {"messageId": "m4", "body": json.dumps({"photoId": "boom"})},
        {"messageId": "m5", "body": "{}"},
        {"messageId": "m6", "body": json.dumps({"photoId": "p9"})},
    ]
    result = handler_mod.handle_tagging({"Records": records}, deps)
    assert tagged == ["p1", "p2", "gone", "p9"]
    assert requested == ["g1"]
    assert result == {
        "batchItemFailures": [
            {"itemIdentifier": "m4"},
            {"itemIdentifier": "m5"},
            {"itemIdentifier": "m6"},
        ]
    }


def test_tagging_handler_fingerprints_without_re_reading(monkeypatch: pytest.MonkeyPatch) -> None:
    printed: list[str] = []

    def no_re_read(*_: object) -> None:
        pytest.fail("re-read")

    def fingerprint(_db: object, _store: object, _finder: object, photo_id: str) -> None:
        printed.append(photo_id)

    def gallery_of(_db: object, _photo_id: str) -> str:
        return "g1"

    monkeypatch.setattr(handler_mod, "tag_photo", no_re_read)
    monkeypatch.setattr(handler_mod, "fingerprint_photo", fingerprint)
    monkeypatch.setattr(handler_mod, "gallery_of", gallery_of)
    requested: list[str] = []
    message = {"messageId": "m1", "body": json.dumps({"photoId": "p1", "fingerprint": True})}
    no_finder = handler_mod.Deps(db=None, store=None, reader=None, request_solve=requested.append)  # type: ignore[arg-type]
    handler_mod.handle_tagging({"Records": [message]}, no_finder)
    assert printed == []  # no kit models: nothing to do
    deps = handler_mod.Deps(
        db=None,  # type: ignore[arg-type]
        store=None,  # type: ignore[arg-type]
        reader=None,  # type: ignore[arg-type]
        request_solve=requested.append,
        finder=object(),  # type: ignore[arg-type]
    )
    assert handler_mod.handle_tagging({"Records": [message]}, deps) == {"batchItemFailures": []}
    assert printed == ["p1"]
    assert requested == ["g1", "g1"]  # then the gallery is re-solved for suggestions


def test_solve_handler_merges_requests_per_gallery(monkeypatch: pytest.MonkeyPatch) -> None:
    solved: list[str] = []

    def fake_solve(_db: Any, gallery: str, _tz: str) -> Any:
        if gallery == "g-broken":
            raise RuntimeError("db down")
        solved.append(gallery)
        return GallerySolve({"cam": None}, 0, 0, 0)

    monkeypatch.setattr(handler_mod, "solve_gallery", fake_solve)
    deps = handler_mod.Deps(db=None, store=None, reader=None, request_solve=print)  # type: ignore[arg-type]
    records = [
        {"messageId": "m1", "body": json.dumps({"galleryId": "g1"})},
        {"messageId": "m2", "body": json.dumps({"galleryId": "g1"})},
        {"messageId": "m3", "body": json.dumps({"galleryId": "g-broken"})},
        {"messageId": "m4", "body": "not json"},
    ]
    result = handler_mod.handle_solve({"Records": records}, deps)
    assert solved == ["g1"]
    assert result == {"batchItemFailures": [{"itemIdentifier": "m4"}, {"itemIdentifier": "m3"}]}


def test_sqs_solve_requests_use_the_gallery_as_fifo_group() -> None:
    sent: list[dict[str, Any]] = []

    class Sqs:
        def send_message(self, **kw: Any) -> None:
            sent.append(kw)

    handler_mod.sqs_solve_requester(Sqs(), "https://sqs/solve.fifo")("g1")
    [msg] = sent
    assert msg["QueueUrl"] == "https://sqs/solve.fifo"
    assert json.loads(msg["MessageBody"]) == {"galleryId": "g1"}
    assert msg["MessageGroupId"] == "g1"
    assert len(msg["MessageDeduplicationId"]) == 36


def test_s3_store_reads_the_original() -> None:
    class Body:
        def read(self) -> bytes:
            return b"jpeg"

    class S3:
        def get_object(self, **kw: Any) -> dict[str, Any]:
            assert kw == {"Bucket": "originals", "Key": "k"}
            return {"Body": Body()}

    assert handler_mod.S3OriginalStore(S3(), "originals").get_original("k") == b"jpeg"


# ── CLI debug table ─────────────────────────────────────────────────────────────────────────


def test_photo_metadata_table_shows_exif_and_flags_gaps() -> None:
    from lapsnap_tagging.cli import photo_metadata_table

    rows = [
        {
            "file": "DSC_0001.JPG",
            "captured_at_raw": "2025-10-05 10:12:33.450",
            "captured_at_offset": "-04:00",
            "camera_model": "Nikon Z 8",
            "camera_serial": "3012345",
            "width": 8256,
            "height": 5504,
        },
        {
            "file": "IMG_2041.HEIC",
            "captured_at_raw": "2025-10-05 10:15:02.000",
            "captured_at_offset": None,
            "camera_model": "iPhone 16 Pro",
            "camera_serial": None,
            "width": 4032,
            "height": 3024,
        },
        {
            "file": "image000000.jpg",
            "captured_at_raw": None,
            "captured_at_offset": None,
            "camera_model": None,
            "camera_serial": None,
            "width": 423,
            "height": 564,
        },
    ]
    lines = photo_metadata_table(rows).splitlines()
    assert lines[0].split() == ["File", "Capture", "time", "Camera", "/", "serial", "Size"]
    assert "2025-10-05 10:12:33.450 -04:00" in lines[1]
    assert "Nikon Z 8 / 3012345" in lines[1]
    assert "8256x5504" in lines[1]
    assert "iPhone 16 Pro / —" in lines[2]
    assert lines[3].split() == ["image000000.jpg", "—", "—", "423x564"]
    assert lines[4:] == [
        "3 photo(s)",
        "1 without a capture time: they can't be placed on the race timeline",
        "1 without a camera model or serial: grouped as one unknown camera",
    ]
    # Columns line up.
    assert lines[0].index("Camera") == lines[1].index("Nikon") == lines[2].index("iPhone")
    assert lines[0].index("Size") == lines[1].index("8256") == lines[3].index("423")


def test_photo_metadata_table_empty_gallery() -> None:
    from lapsnap_tagging.cli import photo_metadata_table

    assert photo_metadata_table([]).splitlines()[-1] == "0 photo(s)"
