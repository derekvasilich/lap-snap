"""Local development: tag a gallery against the docker-compose database and storage.

    uv run lapsnap-tag <gallery-id>            read plates in every ready photo, then solve
    uv run lapsnap-tag <gallery-id> --solve    only re-solve clocks and race placement

Reads DATABASE_URL, S3_ENDPOINT, ORIGINALS_BUCKET and AWS_* like the web app (.env at the
repo root is loaded if present).
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path

from .db import PsycopgDatabase
from .handler import S3OriginalStore
from .pipeline import DEFAULT_TIME_ZONE, solve_gallery, tag_photo


def load_env_file(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip())


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="lapsnap-tag", description=__doc__)
    parser.add_argument("gallery_id")
    parser.add_argument("--solve", action="store_true", help="skip plate reading")
    args = parser.parse_args(argv)
    load_env_file(Path(__file__).resolve().parents[4] / ".env")

    import boto3

    db = PsycopgDatabase(os.environ["DATABASE_URL"])
    if not args.solve:
        from .ocr import RapidOcrReader

        s3 = boto3.client(
            "s3",
            endpoint_url=os.environ.get("S3_ENDPOINT") or None,
            region_name=os.environ.get("AWS_REGION", "us-east-1"),
        )
        store = S3OriginalStore(s3, os.environ.get("ORIGINALS_BUCKET", "lapsnap-originals"))
        reader = RapidOcrReader()
        photos = db.fetch(
            """select id::text as id from photos where gallery_id = CAST(:g AS uuid)
               and status in ('ready', 'hidden') order by captured_at_raw nulls last""",
            {"g": args.gallery_id},
        )
        for i, p in enumerate(photos, 1):
            n = tag_photo(db, store, reader, p["id"])
            print(f"[{i}/{len(photos)}] {p['id']}: {n} rider(s)")
    result = solve_gallery(
        db, args.gallery_id, os.environ.get("DEFAULT_TIME_ZONE", DEFAULT_TIME_ZONE)
    )
    for camera, solution in result.cameras.items():
        if solution:
            print(
                f"{camera}: clock offset {solution.offset_ms / 1000:+.1f}s from "
                f"{solution.n_matches} reads (±{solution.residual_ms / 1000:.1f}s), "
                f"spot lag {solution.spot_lag}"
            )
        else:
            print(f"{camera}: not enough agreeing reads to solve the clock")
    print(f"{result.photos_corrected} capture times corrected, {result.burst_tags} burst tags")
    db.close()


if __name__ == "__main__":
    main()
