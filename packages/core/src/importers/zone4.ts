/**
 * Zone4 results importer.
 *
 * Zone4 results pages (https://zone4.ca/race/<date>/<id>/results) embed the whole race as JSON
 * in `window.z4data`. Every field is stored as a `[value, lastEditedAt]` pair. Lap crossings are
 * absolute timestamps in microseconds (`time_<n>_list: [[epochMicros, deviceId], editedAt]`),
 * and start groups record the actual start time, so Zone4 gives us exact clock times.
 */
import { z } from 'zod';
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

/** A Zone4 `[value, lastEditedAt]` pair. */
const field = <T extends z.ZodType>(value: T) => z.tuple([value, z.number().nullable()]);
const numeric = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]);

const startGroupSchema = z.object({
  uuid: field(z.string()),
  name: field(z.string()),
  recorded_start_time: field(numeric.nullable()).optional(),
  scheduled_start_time: field(numeric.nullable()).optional(),
});

const courseSchema = z.object({
  uuid: field(z.string()),
  name: field(z.string()),
  lap_count: field(numeric.nullable()).optional(),
});

const crossingSchema = field(z.tuple([z.number(), z.string().nullable()]).nullable());

const timedEntitySchema = z.looseObject({
  course: field(z.string().nullable()).optional(),
  startgroup: field(z.string().nullable()).optional(),
  dnf_time: field(z.number().nullable()).optional(),
  is_dns: field(z.boolean().nullable()).optional(),
});

const racerSchema = z.object({
  bib: field(z.string()),
  first_name: field(z.string().nullable()).optional(),
  last_name: field(z.string().nullable()).optional(),
  team: field(z.string().nullable()).optional(),
  _child_timedentitys: z.array(timedEntitySchema).default([]),
});

const treeSchema = z.object({
  uuid: field(z.string()),
  name: field(z.string()),
  date: field(z.string()).optional(),
  city_name: field(z.string().nullable()).optional(),
  province: field(z.string().nullable()).optional(),
  country: field(z.string().nullable()).optional(),
  _child_startgroups: z.array(startGroupSchema).default([]),
  _child_courses: z.array(courseSchema).default([]),
  _child_racers: z.array(racerSchema).default([]),
});

const z4dataSchema = z.object({ tree: treeSchema });

export type Zone4Data = z.infer<typeof z4dataSchema>;

const MARKER = 'window.z4data';

/** Return the end index (exclusive) of the JSON value starting at `start`. */
function scanJsonValue(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  throw new ImporterError('Zone4 page: unterminated z4data JSON');
}

/** Locate the `window.z4data = {...}` JSON in a Zone4 results page. Returns [start, end). */
export function locateZone4Json(html: string): [number, number] {
  const marker = html.indexOf(MARKER);
  if (marker === -1) throw new ImporterError('Zone4 page: no window.z4data found');
  const start = html.indexOf('{', marker);
  if (start === -1) throw new ImporterError('Zone4 page: z4data has no JSON object');
  return [start, scanJsonValue(html, start)];
}

export function extractZone4Data(html: string): Zone4Data {
  const [start, end] = locateZone4Json(html);
  let raw: unknown;
  try {
    raw = JSON.parse(html.slice(start, end));
  } catch (err) {
    throw new ImporterError(`Zone4 page: invalid z4data JSON (${(err as Error).message})`);
  }
  const parsed = z4dataSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ImporterError(`Zone4 page: unexpected data shape (${parsed.error.message})`);
  }
  return parsed.data;
}

const microsToMs = (us: number) => Math.round(us / 1000);
const clean = (s: string | null | undefined) => {
  const trimmed = s?.replace(/\s+/g, ' ').trim(); // \s also matches non-breaking spaces
  return trimmed ? trimmed : null;
};

function crossings(entity: Record<string, unknown>): number[] {
  const laps: { lap: number; ms: number }[] = [];
  for (const [key, value] of Object.entries(entity)) {
    const match = /^time_(\d+)_list$/.exec(key);
    if (!match) continue;
    const parsed = crossingSchema.safeParse(value);
    const crossing = parsed.success ? parsed.data[0] : null;
    if (crossing) laps.push({ lap: Number(match[1]), ms: microsToMs(crossing[0]) });
  }
  // Keep consecutive laps from 1; a gap means missing data after that point.
  laps.sort((a, b) => a.lap - b.lap);
  const result: number[] = [];
  for (const { lap, ms } of laps) {
    if (lap !== result.length + 1) break;
    result.push(ms);
  }
  return result;
}

export function parseZone4(html: string, sourceUrl: string | null = null): NormalizedResults {
  const { tree } = extractZone4Data(html);

  const startGroups = new Map(
    tree._child_startgroups.map((g) => {
      const recorded = g.recorded_start_time?.[0] ?? null;
      const scheduled = g.scheduled_start_time?.[0] ?? null;
      return [
        g.uuid[0],
        recorded !== null
          ? { startAtMs: microsToMs(recorded), startSource: 'recorded' as const }
          : scheduled !== null
            ? { startAtMs: microsToMs(scheduled), startSource: 'scheduled' as const }
            : { startAtMs: null, startSource: 'unknown' as const },
      ];
    }),
  );

  const races = new Map<string, NormalizedRace>(
    tree._child_courses.map((c) => [
      c.uuid[0],
      {
        externalRaceId: c.uuid[0],
        name: clean(c.name[0]) ?? c.uuid[0],
        wave: null,
        expectedLaps: c.lap_count?.[0] ?? null,
        startAtMs: null,
        startSource: 'unknown',
        participants: [],
      },
    ]),
  );

  for (const racer of tree._child_racers) {
    const entity = racer._child_timedentitys[0];
    const courseId = entity?.course?.[0];
    const race = courseId ? races.get(courseId) : undefined;
    if (!entity || !race) continue;

    const start = startGroups.get(entity.startgroup?.[0] ?? '');
    if (start && race.startAtMs === null) {
      race.startAtMs = start.startAtMs;
      race.startSource = start.startSource;
    }

    const times = crossings(entity);
    const laps: NormalizedLap[] = times.map((ms, i) => ({
      lapNumber: i + 1,
      passingAtMs: ms,
      elapsedMs: start?.startAtMs != null ? ms - start.startAtMs : null,
    }));

    let status: ParticipantStatus = 'unknown';
    if (entity.is_dns?.[0]) status = 'dns';
    else if (entity.dnf_time?.[0] != null) status = 'dnf';
    else if (laps.length > 0) status = 'finished';

    const firstName = clean(racer.first_name?.[0]);
    const lastName = clean(racer.last_name?.[0]);
    const participant: NormalizedParticipant = {
      bib: racer.bib[0].trim(),
      firstName,
      lastName,
      fullName: [firstName, lastName].filter(Boolean).join(' ') || `Bib ${racer.bib[0]}`,
      team: clean(racer.team?.[0]),
      status,
      finalPlace: null,
      totalTimeMs: status === 'finished' ? (laps.at(-1)?.elapsedMs ?? null) : null,
      laps,
    };
    race.participants.push(participant);
  }

  for (const race of races.values()) assignPlaces(race.participants);

  const name = clean(tree.name[0]) ?? 'Untitled Zone4 event';
  return {
    platform: 'zone4',
    externalEventId: tree.uuid[0],
    sourceUrl,
    event: {
      name,
      date: tree.date?.[0] ?? null,
      locationName: clean(tree.city_name?.[0]),
      region: clean(tree.province?.[0]),
      country: clean(tree.country?.[0]),
      discipline: inferDiscipline(name),
    },
    races: [...races.values()].filter((r) => r.participants.length > 0),
  };
}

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

export function isZone4ResultsUrl(url: string): boolean {
  return /^https:\/\/(www\.)?zone4\.ca\/race\/[\w-]+\/[\w-]+\/results\b/.test(url);
}

/** Fetch and parse a Zone4 results page. */
export async function fetchZone4Results(
  url: string,
  fetchImpl: FetchLike = fetch,
): Promise<NormalizedResults> {
  if (!isZone4ResultsUrl(url)) throw new ImporterError(`Not a Zone4 results URL: ${url}`);
  const res = await fetchImpl(url, { headers: { 'user-agent': IMPORTER_USER_AGENT } });
  if (!res.ok) throw new ImporterError(`Zone4 returned HTTP ${res.status} for ${url}`);
  return parseZone4(await res.text(), url);
}
