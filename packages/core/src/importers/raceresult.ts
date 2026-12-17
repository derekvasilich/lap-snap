/**
 * RaceResult importer (used by racetiming.ca and many other timers).
 *
 * racetiming.ca event pages embed RaceResult's "RRPublish" widget with a RaceResult event id.
 * The widget loads two JSON documents:
 *   GET https://my.raceresult.com/<eventId>/results/config        → key, contests, list names
 *   GET https://<server>/<eventId>/results/list?key=…&listname=…  → rows, grouped by wave/contest
 *
 * Public lists give lap *durations* (to the second), not clock times, and no wave start time,
 * so races come back with startSource 'unknown'. Start times are supplied by the photographer /
 * event schedule or solved later from photos.
 *
 * RaceResult publishes no event date either. For racetiming.ca pages it comes from the
 * racetiming.ca homepage, which lists every event with its date and results link.
 */
import { z } from 'zod';
import { parseDurationMs } from './duration';
import {
  assignPlaces,
  ImporterError,
  inferDiscipline,
  type NormalizedLap,
  type NormalizedParticipant,
  type NormalizedRace,
  type NormalizedResults,
  type ParticipantStatus,
} from './types';
import { fetchText, type FetchedResults, type FetchLike } from './http';

const listEntrySchema = z.object({
  Name: z.string(),
  ShowAs: z.string().optional(),
  Contest: z.string().optional(),
});

const configSchema = z.object({
  key: z.string(),
  eventname: z.string().default(''),
  server: z.string().nullable().optional(),
  contests: z.record(z.string(), z.string()).default({}),
  TabConfig: z.object({ Lists: z.array(listEntrySchema).default([]) }).optional(),
});

export type RaceResultConfig = z.infer<typeof configSchema>;

type Rows = string[][];
interface GroupTree {
  [label: string]: GroupTree | Rows;
}
const groupTreeSchema: z.ZodType<GroupTree | Rows> = z.lazy(() =>
  z.union([z.array(z.array(z.string())), z.record(z.string(), groupTreeSchema)]),
);

const listSchema = z.object({
  DataFields: z.array(z.string()),
  data: groupTreeSchema,
});

export type RaceResultList = z.infer<typeof listSchema>;

export function parseRaceResultConfig(raw: unknown): RaceResultConfig {
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) throw new ImporterError(`RaceResult config: ${parsed.error.message}`);
  return parsed.data;
}

export function parseRaceResultListJson(raw: unknown): RaceResultList {
  const parsed = listSchema.safeParse(raw);
  if (!parsed.success) throw new ImporterError(`RaceResult list: ${parsed.error.message}`);
  return parsed.data;
}

interface Columns {
  bib: number;
  name: number;
  club: number;
  rank: number;
  time: number;
  laps: { lapNumber: number; index: number }[];
}

function findColumns(fields: string[]): Columns {
  const find = (test: (f: string) => boolean) => fields.findIndex(test);
  const bib = find((f) => f === 'BIB' || f === '[BIB]');
  const name = find((f) => /DisplayName|\bName\b/i.test(f));
  if (bib === -1 || name === -1) {
    throw new ImporterError('RaceResult list: missing BIB or name column');
  }
  const laps = fields.flatMap((f, index) => {
    const match = /\[Lap(\d+)\.(?:TEXT|TIMESET)\]/i.exec(f);
    return match ? [{ lapNumber: Number(match[1]), index }] : [];
  });
  return {
    bib,
    name,
    club: find((f) => /club/i.test(f) && !/^if\(len/i.test(f)),
    rank: find((f) => /rank/i.test(f) && !/lap\d/i.test(f)),
    time: find((f) => /^\[?(TIME|FINISH|Finish\.TEXT)\]?$/i.test(f)),
    laps: laps.sort((a, b) => a.lapNumber - b.lapNumber),
  };
}

const groupLabel = (key: string) => key.replace(/^#\d+_/, '').trim();

function collectRows(
  tree: GroupTree | Rows,
  path: string[],
  out: { path: string[]; rows: Rows }[],
) {
  if (Array.isArray(tree)) {
    out.push({ path, rows: tree });
    return;
  }
  for (const [key, child] of Object.entries(tree))
    collectRows(child, [...path, groupLabel(key)], out);
}

/** "ORANGE, Robert" → { first: "Robert", last: "Orange" }. Leaves mixed-case names alone. */
export function splitDisplayName(display: string): { first: string | null; last: string | null } {
  const titleCase = (s: string) =>
    s === s.toUpperCase()
      ? s.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase())
      : s;
  const [lastPart, firstPart] = display.split(',').map((s) => s.trim());
  if (firstPart === undefined) {
    const words = display.trim().split(/\s+/);
    if (words.length < 2) return { first: null, last: display.trim() || null };
    return { first: words.slice(0, -1).join(' '), last: words.at(-1)! };
  }
  return { first: firstPart || null, last: lastPart ? titleCase(lastPart) : null };
}

function parseStatus(rankText: string | undefined): {
  status: ParticipantStatus;
  place: number | null;
} {
  const text = (rankText ?? '').trim().toUpperCase();
  const place = /^(\d+)\.?$/.exec(text);
  if (place) return { status: 'finished', place: Number(place[1]) };
  if (text.startsWith('DNF')) return { status: 'dnf', place: null };
  if (text.startsWith('DNS')) return { status: 'dns', place: null };
  if (text.startsWith('DSQ') || text.startsWith('DQ')) return { status: 'dsq', place: null };
  return { status: 'unknown', place: null };
}

export function parseRaceResult(
  config: RaceResultConfig,
  list: RaceResultList,
  eventId: string,
  sourceUrl: string | null = null,
  date: string | null = null,
): NormalizedResults {
  const cols = findColumns(list.DataFields);
  const contestIds = new Map(Object.entries(config.contests).map(([id, name]) => [name, id]));
  const groups: { path: string[]; rows: Rows }[] = [];
  collectRows(list.data, [], groups);

  const races = new Map<string, NormalizedRace>();
  for (const { path, rows } of groups) {
    const name = path.at(-1) ?? 'Results';
    const wave = path.length > 1 ? path.at(-2)! : null;
    const id = contestIds.get(name) ?? name;
    let race = races.get(id);
    if (!race) {
      race = {
        externalRaceId: id,
        name,
        wave,
        expectedLaps: null,
        startAtMs: null,
        startSource: 'unknown',
        participants: [],
      };
      races.set(id, race);
    }

    for (const row of rows) {
      const display = row[cols.name]?.trim() ?? '';
      const { first, last } = splitDisplayName(display);
      const { status, place } = parseStatus(cols.rank === -1 ? undefined : row[cols.rank]);
      const laps: NormalizedLap[] = [];
      let elapsed = 0;
      for (const { lapNumber, index } of cols.laps) {
        const lapMs = parseDurationMs(row[index]);
        if (lapMs === null || lapNumber !== laps.length + 1) break;
        elapsed += lapMs;
        laps.push({ lapNumber, elapsedMs: elapsed, passingAtMs: null });
      }
      const club = cols.club === -1 ? '' : (row[cols.club]?.trim() ?? '');
      const participant: NormalizedParticipant = {
        bib: row[cols.bib]!.trim(),
        firstName: first,
        lastName: last,
        fullName: [first, last].filter(Boolean).join(' ') || `Bib ${row[cols.bib]}`,
        team: club || null,
        status,
        finalPlace: place,
        totalTimeMs: cols.time === -1 ? null : parseDurationMs(row[cols.time]),
        laps,
      };
      race.participants.push(participant);
    }
  }

  for (const race of races.values()) {
    if (race.participants.every((p) => p.finalPlace === null)) assignPlaces(race.participants);
    race.expectedLaps = Math.max(0, ...race.participants.map((p) => p.laps.length)) || null;
  }

  const name = config.eventname.trim() || `RaceResult event ${eventId}`;
  return {
    platform: 'raceresult',
    externalEventId: eventId,
    sourceUrl,
    event: {
      name,
      date,
      locationName: null,
      region: null,
      country: null,
      discipline: inferDiscipline(name),
    },
    races: [...races.values()],
  };
}

/** Find the RaceResult event id embedded in a racetiming.ca (or any RRPublish) page. */
export function extractRaceResultEventId(html: string): string {
  const match = /new\s+RRPublish\(\s*[^,]+,\s*(\d+)/.exec(html);
  if (!match) throw new ImporterError('No RaceResult (RRPublish) event id found on page');
  return match[1]!;
}

/** Prefer a results list that includes laps; fall back to the first results list. */
export function chooseResultsList(config: RaceResultConfig): string {
  const lists = config.TabConfig?.Lists ?? [];
  const withLaps = lists.find((l) => /lap/i.test(l.Name) && /result/i.test(l.Name));
  const anyResults = lists.find((l) => /result/i.test(l.Name));
  const chosen = withLaps ?? anyResults;
  if (!chosen) throw new ImporterError('RaceResult config: no results list published');
  return chosen.Name;
}

async function getJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  const text = await fetchText(url, fetchImpl, 'RaceResult');
  try {
    return JSON.parse(text);
  } catch {
    throw new ImporterError(`RaceResult returned non-JSON for ${url}`);
  }
}

/** Stored raw payload for RaceResult: both source documents together. */
interface RaceResultBundle {
  eventId: string;
  config: unknown;
  list: unknown;
  /** YYYY-MM-DD from the racetiming.ca event directory, when known. */
  date?: string | null;
}

/** Re-parse a stored RaceResult raw payload. */
export function parseRaceResultBundle(
  body: string,
  sourceUrl: string | null = null,
): NormalizedResults {
  const bundle = JSON.parse(body) as RaceResultBundle;
  return parseRaceResult(
    parseRaceResultConfig(bundle.config),
    parseRaceResultListJson(bundle.list),
    bundle.eventId,
    sourceUrl,
    bundle.date ?? null,
  );
}

/** Fetch and parse a RaceResult event's results (with laps when published). */
export async function fetchRaceResultResults(
  eventId: string,
  fetchImpl: FetchLike = fetch,
  sourceUrl: string | null = null,
  date: string | null = null,
): Promise<FetchedResults> {
  if (!/^\d+$/.test(eventId)) throw new ImporterError(`Invalid RaceResult event id: ${eventId}`);
  const configUrl = `https://my.raceresult.com/${eventId}/results/config?lang=en`;
  const rawConfig = await getJson(fetchImpl, configUrl);
  const config = parseRaceResultConfig(rawConfig);
  const server = config.server ? `https://${config.server}` : 'https://my.raceresult.com';
  const params = new URLSearchParams({
    key: config.key,
    listname: chooseResultsList(config),
    page: 'results',
    contest: '0',
    r: 'all',
    l: '0',
  });
  const rawList = await getJson(fetchImpl, `${server}/${eventId}/results/list?${params}`);
  const results = parseRaceResult(
    config,
    parseRaceResultListJson(rawList),
    eventId,
    sourceUrl,
    date,
  );
  const bundle: RaceResultBundle = { eventId, config: rawConfig, list: rawList, date };
  return {
    results,
    raw: {
      platform: 'raceresult',
      sourceUrl: sourceUrl ?? configUrl,
      contentType: 'application/json',
      body: JSON.stringify(bundle),
    },
  };
}

export const RACETIMING_HOME = 'https://racetiming.ca/';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "Oct 25, 2026" → "2026-10-25" */
export function parseDirectoryDate(text: string): string | null {
  const match = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/i.exec(text.trim());
  if (!match) return null;
  const month = MONTHS.indexOf(match[1]!.toLowerCase()) + 1;
  const day = Number(match[2]);
  const year = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (month === 0 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The racetiming.ca event id of an event page, e.g. 2640 for …/rr4eventpage.php?EventId=2640. */
export function raceTimingEventId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url, RACETIMING_HOME);
  } catch {
    return null;
  }
  if (!/(^|\.)racetiming\.ca$/i.test(parsed.hostname)) return null;
  for (const [key, value] of parsed.searchParams) {
    if (key.toLowerCase() === 'eventid' && /^\d+$/.test(value)) return value;
  }
  return null;
}

/**
 * racetiming.ca homepage → event id → date. Each event is a table row:
 * date | name | website link | results link (…eventpage.php?EventId=N). Results links to
 * tracktiming.live use a different id scheme and are skipped.
 */
export function parseRaceTimingDirectory(html: string): Map<string, string> {
  const dates = new Map<string, string>();
  for (const row of html.split(/<tr\b/i).slice(1)) {
    const firstCell = /<td[^>]*>([\s\S]*?)<\/td>/i.exec(row)?.[1] ?? '';
    const date = parseDirectoryDate(firstCell.replace(/<[^>]*>/g, ''));
    if (!date) continue;
    for (const [, href] of row.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
      const id = raceTimingEventId(href!.replace(/&amp;/g, '&'));
      if (id && !dates.has(id)) dates.set(id, date);
    }
  }
  return dates;
}

/**
 * The event date for a racetiming.ca event page, from the homepage directory. Best effort:
 * returns null (the importer then asks for the date) if the page can't be fetched or the
 * event isn't listed.
 */
export async function lookupRaceTimingDate(
  pageUrl: string,
  fetchImpl: FetchLike = fetch,
): Promise<string | null> {
  const id = raceTimingEventId(pageUrl);
  if (!id) return null;
  try {
    const html = await fetchText(RACETIMING_HOME, fetchImpl, 'racetiming.ca');
    return parseRaceTimingDirectory(html).get(id) ?? null;
  } catch {
    return null;
  }
}

/** Fetch results for a racetiming.ca event page URL. */
export async function fetchRaceTimingResults(
  pageUrl: string,
  fetchImpl: FetchLike = fetch,
): Promise<FetchedResults> {
  if (!/^https:\/\/(www\.)?racetiming\.ca\//.test(pageUrl)) {
    throw new ImporterError(`Not a racetiming.ca URL: ${pageUrl}`);
  }
  const [page, date] = await Promise.all([
    fetchText(pageUrl, fetchImpl, 'racetiming.ca'),
    lookupRaceTimingDate(pageUrl, fetchImpl),
  ]);
  return fetchRaceResultResults(extractRaceResultEventId(page), fetchImpl, pageUrl, date);
}
