/**
 * Import pipeline: URL → fetch + parse → archive raw payload → persist.
 * A SeriesMgr standings URL imports every race page it links to.
 */
import { createHash } from 'node:crypto';
import {
  fetchResults,
  findRegion,
  listRacePages,
  type FetchLike,
  type RawPayload,
} from '@lapsnap/core';
import type { AnyDatabase } from '@lapsnap/db';
import { persistResults, type PersistOverrides, type PersistSummary } from './persist';

export interface ImportRequest {
  url: string;
  /** IANA zone for sources that publish local times without one (CrossMgr). */
  timeZone?: string;
  overrides?: PersistOverrides;
  force?: boolean;
}

export interface ImportDeps {
  db: AnyDatabase;
  storeRawPayload(key: string, raw: RawPayload): Promise<void>;
  fetchImpl?: FetchLike;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Content-addressed: identical payloads share one object. */
export function rawPayloadKey(raw: RawPayload, hash: string): string {
  const ext = raw.contentType === 'application/json' ? 'json' : 'html';
  return `raw/${raw.platform}/${hash}.${ext}`;
}

export async function importResults(
  deps: ImportDeps,
  request: ImportRequest,
): Promise<PersistSummary[]> {
  const pages = await listRacePages(request.url, { fetchImpl: deps.fetchImpl });
  // Local times without a zone (CrossMgr) are read in the race's own zone.
  const place = request.overrides?.region;
  const timeZone =
    request.timeZone ?? (place ? findRegion(place.country, place.code)?.timeZone : undefined);
  const summaries: PersistSummary[] = [];
  for (const page of pages) {
    const { results, raw } = await fetchResults(page, {
      fetchImpl: deps.fetchImpl,
      timeZone,
    });
    const contentHash = sha256(raw.body);
    const key = rawPayloadKey(raw, contentHash);
    await deps.storeRawPayload(key, raw);
    summaries.push(
      await persistResults(deps.db, {
        results,
        rawPayloadKey: key,
        contentHash,
        overrides: request.overrides,
        force: request.force,
      }),
    );
  }
  return summaries;
}
