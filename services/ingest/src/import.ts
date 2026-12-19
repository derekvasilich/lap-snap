/**
 * Import pipeline: URL → fetch + parse → archive raw payload → persist.
 * A SeriesMgr standings URL imports every race page it links to. Uploaded files (Webscorer
 * downloads, CSV) take the same path from the parse step on.
 */
import { createHash } from 'node:crypto';
import {
  fetchResults,
  findRegion,
  listRacePages,
  parseResultsTable,
  type FetchLike,
  type RawPayload,
  type TableUpload,
} from '@lapsnap/core';
import type { AnyDatabase } from '@lapsnap/db';
import { persistResults, type PersistOverrides, type PersistSummary } from './persist';
import { readResultsFile } from './results-file';

export interface ImportRequest {
  url: string;
  /** IANA zone for sources that publish local times without one (CrossMgr, Timer Al). */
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
  // Local times without a zone (CrossMgr, Timer Al) are read in the race's own zone.
  const place = request.overrides?.region;
  const timeZone =
    request.timeZone ?? (place ? findRegion(place.country, place.code)?.timeZone : undefined);
  const summaries: PersistSummary[] = [];
  for (const page of pages) {
    const { results, raw } = await fetchResults(page, {
      fetchImpl: deps.fetchImpl,
      timeZone,
      eventDate: request.overrides?.eventDate,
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

export interface FileImportRequest {
  fileName: string;
  bytes: Uint8Array;
  /** The file has no event details, so the photographer supplies them. */
  event: TableUpload['event'];
  overrides?: Omit<PersistOverrides, 'eventDate'>;
}

/**
 * Import an uploaded results file. The rows are archived (not the original bytes), so a stored
 * upload re-parses like any other payload. The same rows always map to the same event, so
 * uploading a file twice finds the event already there.
 */
export async function importResultsFile(
  deps: Omit<ImportDeps, 'fetchImpl'>,
  request: FileImportRequest,
): Promise<PersistSummary> {
  const rows = readResultsFile(request.bytes);
  const upload: TableUpload = {
    fileName: request.fileName,
    externalEventId: `file-${sha256(JSON.stringify(rows)).slice(0, 24)}`,
    event: request.event,
    rows,
  };
  const results = parseResultsTable(upload);
  const raw: RawPayload = {
    platform: results.platform,
    sourceUrl: `file:${request.fileName}`,
    contentType: 'application/json',
    body: JSON.stringify(upload),
  };
  const contentHash = sha256(raw.body);
  const key = rawPayloadKey(raw, contentHash);
  await deps.storeRawPayload(key, raw);
  return persistResults(deps.db, {
    results,
    rawPayloadKey: key,
    contentHash,
    overrides: request.overrides,
  });
}
