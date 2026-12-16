import { ImporterError, type NormalizedResults, type ResultsPlatform } from './types';

export interface FetchLike {
  (
    url: string,
    init?: { headers?: Record<string, string> },
  ): Promise<{
    ok: boolean;
    status: number;
    text(): Promise<string>;
  }>;
}

export const IMPORTER_USER_AGENT = 'LapSnap results importer/0.1';

/** The exact source document(s), stored in S3 so results can be re-parsed when parsers improve. */
export interface RawPayload {
  platform: ResultsPlatform;
  sourceUrl: string;
  contentType: 'text/html' | 'application/json';
  body: string;
}

export interface FetchedResults {
  results: NormalizedResults;
  raw: RawPayload;
}

export async function fetchText(url: string, fetchImpl: FetchLike, label: string): Promise<string> {
  const res = await fetchImpl(url, { headers: { 'user-agent': IMPORTER_USER_AGENT } });
  if (!res.ok) throw new ImporterError(`${label} returned HTTP ${res.status} for ${url}`);
  return res.text();
}
