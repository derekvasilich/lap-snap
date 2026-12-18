"""Local development: tag a gallery against the docker-compose database and storage.

    uv run lapsnap-tag <gallery-id>            read plates and kit in every ready photo, then solve
    uv run lapsnap-tag <gallery-id> --solve    only re-solve clocks and race placement
    uv run lapsnap-tag <gallery-id> --debug    first list each photo's capture time, camera, size
    uv run lapsnap-tag --unread                read every photo not read yet (any gallery), and
                                               fingerprint riders where kit matching was turned
                                               back on, then solve the galleries they're in (the
                                               web app runs this after uploads and settings)

Reads DATABASE_URL, S3_ENDPOINT, ORIGINALS_BUCKET and AWS_* like the web app (.env at the
repo root is loaded if present).
"""

from __future__ import annotations

import argparse
import os
from collections.abc import Sequence
from pathlib import Path

from .db import Database, PsycopgDatabase, Row
from .handler import S3OriginalStore
from .pipeline import (
    DEFAULT_TIME_ZONE,
    fingerprint_photo,
    purge_expired_kit,
    solve_gallery,
    tag_photo,
)


def load_env_file(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip())


PHOTO_METADATA_SQL = """
    select coalesce(original_filename, id::text) as file,
           to_char(captured_at_raw, 'YYYY-MM-DD HH24:MI:SS.MS') as captured_at_raw,
           captured_at_offset, camera_model, camera_serial, width, height
    from photos where gallery_id = CAST(:g AS uuid) and status in ('ready', 'hidden')
    order by captured_at_raw nulls last, original_filename"""


def photo_metadata_table(rows: Sequence[Row]) -> str:
    """The EXIF the tagger works from, one photo per line, then a summary of what's missing."""
    header = ("File", "Capture time", "Camera / serial", "Size")
    lines: list[tuple[str, str, str, str]] = []
    no_time = no_camera = 0
    for r in rows:
        captured = r["captured_at_raw"]
        if captured and r["captured_at_offset"]:
            captured = f"{captured} {r['captured_at_offset']}"
        no_time += not captured
        model, serial = r["camera_model"], r["camera_serial"]
        no_camera += not (model or serial)
        camera = f"{model or '—'} / {serial or '—'}" if model or serial else "—"
        size = f"{r['width']}x{r['height']}" if r["width"] and r["height"] else "—"
        lines.append((str(r["file"]), captured or "—", camera, size))
    widths = [max(len(row[i]) for row in [header, *lines]) for i in range(len(header))]
    out = [
        "  ".join(cell.ljust(w) for cell, w in zip(row, widths, strict=True)).rstrip()
        for row in [header, *lines]
    ]
    out.append(f"{len(rows)} photo(s)")
    if no_time:
        out.append(f"{no_time} without a capture time: they can't be placed on the race timeline")
    if no_camera:
        out.append(f"{no_camera} without a camera model or serial: grouped as one unknown camera")
    return "\n".join(out)


def print_photo_metadata(db: Database, gallery_id: str) -> None:
    print(photo_metadata_table(db.fetch(PHOTO_METADATA_SQL, {"g": gallery_id})))
    print()


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="lapsnap-tag", description=__doc__)
    parser.add_argument("gallery_id", nargs="?")
    parser.add_argument("--solve", action="store_true", help="skip plate reading")
    parser.add_argument(
        "--unread", action="store_true", help="read new photos in every gallery, then solve them"
    )
    parser.add_argument(
        "--debug", action="store_true", help="list each photo's capture time, camera and size"
    )
    args = parser.parse_args(argv)
    if bool(args.gallery_id) == args.unread:
        parser.error("give a gallery id, or --unread")
    load_env_file(Path(__file__).resolve().parents[4] / ".env")

    import boto3

    db = PsycopgDatabase(os.environ["DATABASE_URL"])
    if args.debug:
        print_photo_metadata(db, args.gallery_id)
    galleries = [args.gallery_id] if args.gallery_id else []
    if not args.solve:
        from .kit import KitFinder
        from .ocr import RapidOcrReader

        s3 = boto3.client(
            "s3",
            endpoint_url=os.environ.get("S3_ENDPOINT") or None,
            region_name=os.environ.get("AWS_REGION", "us-east-1"),
        )
        store = S3OriginalStore(s3, os.environ.get("ORIGINALS_BUCKET", "lapsnap-originals"))
        reader = RapidOcrReader()
        finder = KitFinder(Path(__file__).resolve().parents[2] / ".cache" / "models")
        photos = db.fetch(UNREAD_SQL if args.unread else GALLERY_SQL, {"g": args.gallery_id})
        for i, p in enumerate(photos, 1):
            n = tag_photo(db, store, reader, p["id"], finder)
            print(f"[{i}/{len(photos)}] {p['id']}: {n} rider(s)")
            if p["gallery_id"] not in galleries:
                galleries.append(p["gallery_id"])
        if args.unread:
            printed = 0
            for p in db.fetch(UNPRINTED_SQL):  # skipped cheaply where kit matching is off
                if fingerprint_photo(db, store, finder, p["id"]):
                    printed += 1
                    if p["gallery_id"] not in galleries:
                        galleries.append(p["gallery_id"])
            if printed:
                print(f"fingerprinted riders in {printed} photo(s)")
            # Locally there's no daily schedule: clean up expired fingerprints here.
            if purged := purge_expired_kit(db):
                print(f"deleted kit fingerprints in {len(purged)} gallery(ies) past retention")
    for gallery_id in galleries:
        solve(db, gallery_id)
    db.close()


GALLERY_SQL = """
    select id::text as id, gallery_id::text as gallery_id from photos
    where gallery_id = CAST(:g AS uuid) and status in ('ready', 'hidden')
    order by captured_at_raw nulls last"""

# Photos with riders that have no kit fingerprint (kit_matching_on decides, per gallery,
# whether they get one).
UNPRINTED_SQL = """
    select distinct p.id::text as id, p.gallery_id::text as gallery_id from photos p
    join detected_riders d on d.photo_id = p.id join galleries g on g.id = p.gallery_id
    where g.kit_matching and p.status in ('ready', 'hidden') and d.embedding is null
      and d.bbox is distinct from d.number_regions -> 0"""

UNREAD_SQL = """
    select id::text as id, gallery_id::text as gallery_id from photos
    where plates_read_at is null and status in ('ready', 'hidden')
    order by created_at"""


def solve(db: Database, gallery_id: str) -> None:
    result = solve_gallery(db, gallery_id, os.environ.get("DEFAULT_TIME_ZONE", DEFAULT_TIME_ZONE))
    for camera, solution in result.cameras.items():
        if solution:
            print(
                f"{camera}: clock offset {solution.offset_ms / 1000:+.1f}s from "
                f"{solution.n_matches} reads (±{solution.residual_ms / 1000:.1f}s), "
                f"spot lag {solution.spot_lag}"
            )
        else:
            print(f"{camera}: not enough agreeing reads to solve the clock")
    print(
        f"{result.photos_corrected} capture times corrected, {result.burst_tags} burst tags, "
        f"{result.kit_tags} kit suggestions"
    )


if __name__ == "__main__":
    main()
