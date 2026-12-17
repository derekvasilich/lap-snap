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
from lapsnap_tagging.pipeline import base_ms, tag_state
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
            return [[[[100, 50], [300, 50], [300, 150], [100, 150]], "33", 0.97]], 0.1

    [read] = RapidOcrReader(Engine()).read(jpeg(1000, 500))
    assert read.text == "33"
    assert read.score == 0.97
    assert read.box == pytest.approx((0.1, 0.1, 0.2, 0.2))

    class Empty:
        def __call__(self, _pixels: Any) -> tuple[None, float]:
            return None, 0.0

    assert RapidOcrReader(Empty()).read(jpeg(10, 10)) == []


# ── Lambda handler ──────────────────────────────────────────────────────────────────────────


def test_tagging_handler_reads_plates_then_requests_one_solve_per_gallery(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tagged: list[str] = []
    requested: list[str] = []

    def fake_tag(_db: Any, _store: Any, _reader: Any, photo_id: str) -> int:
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


def test_solve_handler_merges_requests_per_gallery(monkeypatch: pytest.MonkeyPatch) -> None:
    solved: list[str] = []

    def fake_solve(_db: Any, gallery: str, _tz: str) -> Any:
        if gallery == "g-broken":
            raise RuntimeError("db down")
        solved.append(gallery)
        return type("R", (), {"cameras": {"cam": None}, "photos_corrected": 0, "burst_tags": 0})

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
