"""Database access for the tagging service: psycopg locally and in tests, the RDS Data API in AWS.

Queries are written once with ``:name`` parameters and explicit ``CAST(... AS ...)`` (never
``::``), return only portable values (text, numbers, booleans, null — timestamps as epoch ms,
uuids as text), and pass lists as JSON text. That keeps both backends returning the same rows.

The database contract: this service reads galleries, gallery_races, photos, races,
race_participants and passings, and writes only detected_riders, photo_tags,
camera_clock_offsets, photo_spots and the tagging columns on photos.
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Mapping, Sequence
from typing import Any, Protocol

Row = dict[str, Any]
Params = Mapping[str, Any]

_PARAM = re.compile(r"(?<![:\w]):([a-z_][a-z0-9_]*)")


class Database(Protocol):
    def fetch(self, sql: str, params: Params | None = None) -> list[Row]: ...

    def execute(self, sql: str, params: Params | None = None) -> None: ...


def to_psycopg(sql: str) -> str:
    """``:name`` → ``%(name)s`` (literal % doubled)."""
    return _PARAM.sub(r"%(\1)s", sql.replace("%", "%%"))


class PsycopgDatabase:
    def __init__(self, url: str) -> None:
        import psycopg

        self._conn = psycopg.connect(url, autocommit=True)

    def fetch(self, sql: str, params: Params | None = None) -> list[Row]:
        from psycopg.rows import dict_row

        with self._conn.cursor(row_factory=dict_row) as cur:
            cur.execute(to_psycopg(sql), dict(params or {}))  # pyright: ignore[reportArgumentType]
            return list(cur.fetchall()) if cur.description else []

    def execute(self, sql: str, params: Params | None = None) -> None:
        self.fetch(sql, params)

    def close(self) -> None:
        self._conn.close()


def data_api_parameter(name: str, value: Any) -> dict[str, Any]:
    if value is None:
        field: dict[str, Any] = {"isNull": True}
    elif isinstance(value, bool):
        field = {"booleanValue": value}
    elif isinstance(value, int):
        field = {"longValue": value}
    elif isinstance(value, float):
        field = {"doubleValue": value}
    elif isinstance(value, str):
        field = {"stringValue": value}
    else:
        raise TypeError(f"Unsupported parameter type for {name}: {type(value).__name__}")
    return {"name": name, "value": field}


class DataApiDatabase:
    """Aurora via the RDS Data API (HTTPS, no VPC)."""

    def __init__(self, client: Any, cluster_arn: str, secret_arn: str, database: str) -> None:
        self._client = client
        self._target = {"resourceArn": cluster_arn, "secretArn": secret_arn, "database": database}

    def fetch(self, sql: str, params: Params | None = None) -> list[Row]:
        res = self._client.execute_statement(
            **self._target,
            sql=sql,
            parameters=[data_api_parameter(k, v) for k, v in (params or {}).items()],
            formatRecordsAs="JSON",
        )
        records = res.get("formattedRecords")
        return json.loads(records) if records else []

    def execute(self, sql: str, params: Params | None = None) -> None:
        self.fetch(sql, params)


def database_from_env(env: Mapping[str, str] = os.environ) -> Database:
    if url := env.get("DATABASE_URL"):
        return PsycopgDatabase(url)
    cluster, secret = env.get("DB_CLUSTER_ARN"), env.get("DB_SECRET_ARN")
    if not cluster or not secret:
        raise RuntimeError("Set DATABASE_URL, or DB_CLUSTER_ARN and DB_SECRET_ARN")
    import boto3

    return DataApiDatabase(boto3.client("rds-data"), cluster, secret, env.get("DB_NAME", "lapsnap"))


def as_json(rows: Sequence[Mapping[str, Any]]) -> str:
    """A list parameter, for ``jsonb_to_recordset(CAST(:rows AS jsonb))``."""
    return json.dumps(list(rows), separators=(",", ":"))
