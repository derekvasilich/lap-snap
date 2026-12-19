/**
 * One entry point for importing results from a URL: works out the platform, fetches, parses,
 * and returns the raw payload for storage. `parseRaw` re-parses a stored payload.
 */
import {
  fetchCrossMgrResults,
  isCrossMgrRacePage,
  extractSeriesRaceUrls,
  parseCrossMgr,
} from './crossmgr';
import { fetchText, type FetchedResults, type FetchLike, type RawPayload } from './http';
import {
  fetchRaceResultResults,
  fetchRaceTimingResults,
  parseRaceResultBundle,
} from './raceresult';
import { parseResultsTable, type TableUpload } from './table';
import { ImporterError, type NormalizedResults } from './types';
import { fetchZone4Results, isZone4ResultsUrl, parseZone4 } from './zone4';

export type SourceKind = 'zone4' | 'racetiming' | 'raceresult' | 'crossmgr';

export function detectSource(url: string): SourceKind {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ImporterError(`Not a valid URL: ${url}`);
  }
  if (isZone4ResultsUrl(url)) return 'zone4';
  if (/(^|\.)racetiming\.ca$/.test(parsed.hostname)) return 'racetiming';
  if (/(^|\.)raceresult\.com$/.test(parsed.hostname) && /^\/\d+/.test(parsed.pathname))
    return 'raceresult';
  if (/\.html?$/i.test(parsed.pathname)) return 'crossmgr';
  throw new ImporterError(
    `Unsupported results URL: ${url}. Supported: Zone4, racetiming.ca, RaceResult, CrossMgr — or upload the results file.`,
  );
}

export interface ImportOptions {
  fetchImpl?: FetchLike;
  /** IANA time zone, for sources that publish local times without a zone (CrossMgr). */
  timeZone?: string;
}

export async function fetchResults(
  url: string,
  options: ImportOptions = {},
): Promise<FetchedResults> {
  const fetchImpl = options.fetchImpl ?? fetch;
  switch (detectSource(url)) {
    case 'zone4':
      return fetchZone4Results(url, fetchImpl);
    case 'racetiming':
      return fetchRaceTimingResults(url, fetchImpl);
    case 'raceresult':
      return fetchRaceResultResults(/^\/(\d+)/.exec(new URL(url).pathname)![1]!, fetchImpl, url);
    case 'crossmgr':
      return fetchCrossMgrResults(url, fetchImpl, { timeZone: options.timeZone });
  }
}

/** For a SeriesMgr standings page, list its race pages; for a race page, return [url]. */
export async function listRacePages(url: string, options: ImportOptions = {}): Promise<string[]> {
  if (detectSource(url) !== 'crossmgr') return [url];
  const html = await fetchText(url, options.fetchImpl ?? fetch, 'CrossMgr');
  return isCrossMgrRacePage(html) ? [url] : extractSeriesRaceUrls(html, url);
}

/** Re-parse a stored raw payload (e.g. after a parser fix). */
export function parseRaw(
  raw: RawPayload,
  options: Pick<ImportOptions, 'timeZone'> = {},
): NormalizedResults {
  switch (raw.platform) {
    case 'zone4':
      return parseZone4(raw.body, raw.sourceUrl);
    case 'raceresult':
      return parseRaceResultBundle(raw.body, raw.sourceUrl);
    case 'crossmgr':
      return parseCrossMgr(raw.body, { timeZone: options.timeZone, sourceUrl: raw.sourceUrl });
    case 'webscorer':
    case 'csv':
      return parseResultsTable(JSON.parse(raw.body) as TableUpload);
  }
}
