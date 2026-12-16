/**
 * CrossMgr results importer.
 *
 * CrossMgr (free timing software used by many clubs) publishes HTML results containing
 *   /* !!! payload begin !!! *\/ var payload = {...}; /* !!! payload end !!! *\/
 * The payload has the race date, the actual start as seconds after local midnight
 * (`raceStartTime`), and per rider `raceTimes`: seconds from the race start, where
 * raceTimes[0] is that rider's category start offset and each later entry is a lap crossing.
 * CrossMgr doesn't record a time zone, so the caller supplies one (default America/Toronto).
 */
import { z } from 'zod';
import { fetchText, type FetchedResults, type FetchLike } from './http';
import { localTimeToEpochMs } from './timezone';
import {
  assignPlaces,
  ImporterError,
  inferDiscipline,
  type NormalizedParticipant,
  type NormalizedRace,
  type NormalizedResults,
  type ParticipantStatus,
} from './types';

const riderSchema = z.looseObject({
  FirstName: z.string().nullish(),
  LastName: z.string().nullish(),
  Team: z.string().nullish(),
  raceCat: z.string().nullish(),
  raceTimes: z.array(z.number()).default([]),
  status: z.string().nullish(),
});

const payloadSchema = z.looseObject({
  raceName: z.string().nullish(),
  raceNameText: z.string().nullish(),
  raceDate: z.string().nullish(),
  raceScheduledStart: z.string().nullish(),
  raceStartTime: z.number().nullish(),
  raceAddress: z.string().nullish(),
  catDetails: z
    .array(
      z.looseObject({
        name: z.string(),
        laps: z.number().nullish(),
        catType: z.string().nullish(),
      }),
    )
    .default([]),
  data: z.record(z.string(), riderSchema),
});

export type CrossMgrPayload = z.infer<typeof payloadSchema>;

export function extractCrossMgrPayload(html: string): CrossMgrPayload {
  const begin = html.indexOf('var payload');
  if (begin === -1) throw new ImporterError('CrossMgr page: no payload found');
  const start = html.indexOf('{', begin);
  const endMarker = html.indexOf('/* !!! payload end !!! */', begin);
  const end = endMarker === -1 ? html.indexOf('</script>', begin) : endMarker;
  if (start === -1 || end === -1 || end < start) {
    throw new ImporterError('CrossMgr page: malformed payload');
  }
  const body = html.slice(start, end).trim().replace(/;$/, '');
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch (err) {
    throw new ImporterError(`CrossMgr page: invalid payload JSON (${(err as Error).message})`);
  }
  const parsed = payloadSchema.safeParse(raw);
  if (!parsed.success) throw new ImporterError(`CrossMgr page: ${parsed.error.message}`);
  return parsed.data;
}

const STATUS: Record<string, ParticipantStatus> = {
  finisher: 'finished',
  pulled: 'pulled',
  dnf: 'dnf',
  dns: 'dns',
  dq: 'dsq',
  dsq: 'dsq',
};

const clean = (s: string | null | undefined) => s?.replace(/\s+/g, ' ').trim() || null;
const titleCaseIfUpper = (s: string | null) =>
  s && s === s.toUpperCase()
    ? s.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase())
    : s;

export interface CrossMgrOptions {
  /** IANA time zone of the event; CrossMgr doesn't record one. */
  timeZone?: string;
  sourceUrl?: string | null;
}

export function parseCrossMgr(html: string, options: CrossMgrOptions = {}): NormalizedResults {
  const payload = extractCrossMgrPayload(html);
  const timeZone = options.timeZone ?? 'America/Toronto';
  const date =
    payload.raceDate && /^\d{4}-\d{2}-\d{2}$/.test(payload.raceDate) ? payload.raceDate : null;

  let raceStartMs: number | null = null;
  let startSource: NormalizedRace['startSource'] = 'unknown';
  if (date && payload.raceStartTime != null) {
    raceStartMs = localTimeToEpochMs(date, payload.raceStartTime, timeZone);
    startSource = 'recorded';
  } else if (date && payload.raceScheduledStart) {
    const hm = /(\d{1,2}):(\d{2})\s*$/.exec(payload.raceScheduledStart);
    if (hm) {
      raceStartMs = localTimeToEpochMs(date, Number(hm[1]) * 3600 + Number(hm[2]) * 60, timeZone);
      startSource = 'scheduled';
    }
  }

  const expectedLaps = new Map(payload.catDetails.map((c) => [c.name, c.laps ? c.laps : null]));
  const races = new Map<string, NormalizedRace>();

  for (const [bib, rider] of Object.entries(payload.data)) {
    const category = clean(rider.raceCat) ?? 'All';
    let race = races.get(category);
    if (!race) {
      race = {
        externalRaceId: category,
        name: category,
        wave: null,
        expectedLaps: expectedLaps.get(category) ?? null,
        startAtMs: null,
        startSource,
        participants: [],
      };
      races.set(category, race);
    }

    const [offsetSec = 0, ...crossings] = rider.raceTimes;
    const catStartMs = raceStartMs === null ? null : raceStartMs + Math.round(offsetSec * 1000);
    if (race.startAtMs === null && catStartMs !== null) race.startAtMs = catStartMs;

    const laps = crossings.map((t, i) => {
      const elapsedMs = Math.round((t - offsetSec) * 1000);
      return {
        lapNumber: i + 1,
        elapsedMs,
        passingAtMs: catStartMs === null ? null : catStartMs + elapsedMs,
      };
    });

    const statusKey = (rider.status ?? '').trim().toLowerCase();
    const status = STATUS[statusKey] ?? 'unknown';
    const firstName = clean(rider.FirstName);
    const lastName = titleCaseIfUpper(clean(rider.LastName));
    const participant: NormalizedParticipant = {
      bib,
      firstName,
      lastName,
      fullName: [firstName, lastName].filter(Boolean).join(' ') || `Bib ${bib}`,
      team: clean(rider.Team),
      status,
      finalPlace: null,
      totalTimeMs: status === 'finished' ? (laps.at(-1)?.elapsedMs ?? null) : null,
      laps,
    };
    race.participants.push(participant);
  }

  for (const race of races.values()) assignPlaces(race.participants);

  const name = clean(payload.raceNameText) ?? clean(payload.raceName) ?? 'CrossMgr race';
  return {
    platform: 'crossmgr',
    externalEventId: clean(payload.raceName) ?? name,
    sourceUrl: options.sourceUrl ?? null,
    event: {
      name,
      date,
      locationName: clean(payload.raceAddress),
      region: null,
      country: null,
      discipline: inferDiscipline(name),
    },
    races: [...races.values()],
  };
}

/** Is this page a CrossMgr race (has a payload) rather than a SeriesMgr standings page? */
export function isCrossMgrRacePage(html: string): boolean {
  return html.includes('var payload');
}

/**
 * List the individual race pages linked from a SeriesMgr series standings page
 * (e.g. https://www.results.crossmgr.com/2026/NEOcx/2026%20NEOcx.html). Links point at CrossMgr
 * race pages with a `?raceCat=` filter; the filter is dropped and duplicates removed.
 */
export function extractSeriesRaceUrls(html: string, pageUrl: string): string[] {
  const urls = new Set<string>();
  for (const match of html.matchAll(/href="([^"]+\.html)(?:\?[^"]*)?"/gi)) {
    const href = match[1]!.replace(/&amp;/g, '&');
    const url = new URL(href, pageUrl);
    url.protocol = 'https:';
    url.search = '';
    if (url.href !== new URL(pageUrl).href) urls.add(url.href);
  }
  return [...urls];
}

/** Fetch and parse a single CrossMgr race page. */
export async function fetchCrossMgrResults(
  url: string,
  fetchImpl: FetchLike = fetch,
  options: Omit<CrossMgrOptions, 'sourceUrl'> = {},
): Promise<FetchedResults> {
  const body = await fetchText(url, fetchImpl, 'CrossMgr');
  if (!isCrossMgrRacePage(body)) {
    throw new ImporterError(
      'This looks like a series standings page, not a race page. Import the individual races it links to.',
    );
  }
  return {
    results: parseCrossMgr(body, { ...options, sourceUrl: url }),
    raw: { platform: 'crossmgr', sourceUrl: url, contentType: 'text/html', body },
  };
}
