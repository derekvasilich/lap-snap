"""Lambda entry points.

``tagging_handler`` (standard queue, runs in parallel) — messages ``{"photoId": ...}``: read
plates in newly processed photos and fingerprint every rider's kit (models from
``KIT_MODELS_DIR``; unset skips it), then ask for each touched gallery to be re-solved.
``{"photoId": ..., "fingerprint": true}``: kit matching was turned back on for the photo's
gallery; fingerprint the riders already found, without re-reading the photo.

``solve_handler`` (FIFO queue, message group = gallery) — messages ``{"galleryId": ...}``: solve
clocks, bursts, kit matches and race placement. FIFO groups mean one gallery is never solved
twice at once, and a solve requested after the last plate read always runs after it. Requests
for the same gallery within one batch are merged.

Both report failed records individually so only they are retried (then dead-lettered).

``purge_handler`` (daily schedule): delete kit fingerprints in galleries published more than
30 days ago.
"""

from __future__ import annotations

import json
import logging
import os
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .db import Database, database_from_env
from .pipeline import (
    DEFAULT_TIME_ZONE,
    OriginalStore,
    PlateReader,
    RiderFinder,
    fingerprint_photo,
    purge_expired_kit,
    solve_gallery,
    tag_photo,
)

log = logging.getLogger("lapsnap.tagging")
log.setLevel(logging.INFO)

Failures = dict[str, list[dict[str, str]]]


@dataclass
class Deps:
    db: Database
    store: OriginalStore
    reader: PlateReader
    request_solve: Callable[[str], None]
    time_zone: str = DEFAULT_TIME_ZONE
    finder: RiderFinder | None = None


class S3OriginalStore:
    def __init__(self, client: Any, bucket: str) -> None:
        self._client, self._bucket = client, bucket

    def get_original(self, key: str) -> bytes:
        return self._client.get_object(Bucket=self._bucket, Key=key)["Body"].read()


def sqs_solve_requester(client: Any, queue_url: str) -> Callable[[str], None]:
    def request(gallery_id: str) -> None:
        client.send_message(
            QueueUrl=queue_url,
            MessageBody=json.dumps({"galleryId": gallery_id}),
            MessageGroupId=gallery_id,
            MessageDeduplicationId=str(uuid.uuid4()),
        )

    return request


def gallery_of(db: Database, photo_id: str) -> str | None:
    rows = db.fetch(
        "select gallery_id::text as g from photos where id = CAST(:id AS uuid)", {"id": photo_id}
    )
    return rows[0]["g"] if rows else None


def _fail(failures: list[dict[str, str]], message_id: str, what: str, err: Exception) -> None:
    log.error(json.dumps({"msg": f"{what} failed", "messageId": message_id, "error": repr(err)}))
    if {"itemIdentifier": message_id} not in failures:
        failures.append({"itemIdentifier": message_id})


def handle_tagging(event: Mapping[str, Any], deps: Deps) -> Failures:
    failures: list[dict[str, str]] = []
    galleries: dict[str, list[str]] = {}
    for record in event.get("Records", []):
        message_id = record["messageId"]
        try:
            body = json.loads(record["body"])
            photo_id = body.get("photoId")
            if not isinstance(photo_id, str):
                raise ValueError("Message has no photoId")
            if body.get("fingerprint"):
                if deps.finder is not None:
                    fingerprint_photo(deps.db, deps.store, deps.finder, photo_id)
            else:
                tag_photo(deps.db, deps.store, deps.reader, photo_id, deps.finder)
            if gallery := gallery_of(deps.db, photo_id):
                galleries.setdefault(gallery, []).append(message_id)
        except Exception as err:  # noqa: BLE001 - retry this record only
            _fail(failures, message_id, "tagging", err)
    for gallery, message_ids in galleries.items():
        try:
            deps.request_solve(gallery)
        except Exception as err:  # noqa: BLE001
            for m in message_ids:
                _fail(failures, m, "solve request", err)
    return {"batchItemFailures": failures}


def handle_solve(event: Mapping[str, Any], deps: Deps) -> Failures:
    failures: list[dict[str, str]] = []
    galleries: dict[str, list[str]] = {}
    for record in event.get("Records", []):
        message_id = record["messageId"]
        try:
            gallery = json.loads(record["body"]).get("galleryId")
            if not isinstance(gallery, str):
                raise ValueError("Message has no galleryId")
            galleries.setdefault(gallery, []).append(message_id)
        except Exception as err:  # noqa: BLE001
            _fail(failures, message_id, "solve", err)
    for gallery, message_ids in galleries.items():
        try:
            result = solve_gallery(deps.db, gallery, deps.time_zone)
            cameras = {c: (s.offset_ms if s else None) for c, s in result.cameras.items()}
            log.info(
                json.dumps(
                    {
                        "msg": "gallery solved",
                        "galleryId": gallery,
                        "cameraOffsetsMs": cameras,
                        "photosCorrected": result.photos_corrected,
                        "burstTags": result.burst_tags,
                        "kitTags": result.kit_tags,
                    }
                )
            )
        except Exception as err:  # noqa: BLE001
            for m in message_ids:
                _fail(failures, m, "solve", err)
    return {"batchItemFailures": failures}


def deps_from_env(env: Mapping[str, str] = os.environ, read_plates: bool = True) -> Deps:
    import boto3

    reader: PlateReader
    finder: RiderFinder | None = None
    if read_plates:
        from .kit import KitFinder
        from .ocr import RapidOcrReader

        reader = RapidOcrReader()
        if models := env.get("KIT_MODELS_DIR"):
            finder = KitFinder(Path(models))
    else:
        reader = _NoReader()
    solve_url = env.get("SOLVE_QUEUE_URL")
    return Deps(
        db=database_from_env(env),
        store=S3OriginalStore(boto3.client("s3"), env.get("ORIGINALS_BUCKET", "")),
        reader=reader,
        request_solve=sqs_solve_requester(boto3.client("sqs"), solve_url)
        if solve_url
        else lambda _g: None,
        time_zone=env.get("DEFAULT_TIME_ZONE", DEFAULT_TIME_ZONE),
        finder=finder,
    )


class _NoReader:
    def read(self, image: bytes) -> list[Any]:
        raise RuntimeError("This function only solves; plate reading runs elsewhere")


_deps: dict[str, Deps] = {}


def tagging_handler(event: Mapping[str, Any], _context: object) -> Failures:
    deps = _deps.get("tagging") or _deps.setdefault("tagging", deps_from_env())
    return handle_tagging(event, deps)


def solve_handler(event: Mapping[str, Any], _context: object) -> Failures:
    deps = _deps.get("solve") or _deps.setdefault("solve", deps_from_env(read_plates=False))
    return handle_solve(event, deps)


def purge_handler(_event: Mapping[str, Any], _context: object) -> dict[str, int]:
    deps = _deps.get("solve") or _deps.setdefault("solve", deps_from_env(read_plates=False))
    cleaned = purge_expired_kit(deps.db)
    log.info(json.dumps({"msg": "kit fingerprints purged", "galleries": len(cleaned)}))
    return {"galleries": len(cleaned)}
