import { readFileSync } from 'node:fs';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ImporterError,
  parseRaceResultBundle,
  parseRaw,
  type FetchLike,
  type NormalizedResults,
  type RawPayload,
} from '@lapsnap/core';
import {
  events,
  passings,
  raceMoments,
  raceParticipants,
  races,
  resultsRevisions,
  type AnyDatabase,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { importResults, importResultsFile, rawPayloadKey, sha256 } from './import';
import { persistResults } from './persist';

const fixture = (name: string) =>
  readFileSync(new URL(`../../../packages/core/fixtures/${name}`, import.meta.url), 'utf8');

const ZONE4_URL = 'https://zone4.ca/race/2025-10-05/31a1c7c6/results';
const RACETIMING_URL = 'https://racetiming.ca/rr4eventpage.php?EventId=2640';
const CROSSMGR_URL = 'https://www.results.crossmgr.com/2026/NEOcx/Thrill-on-the-Hill-r3.html';
const TIMERAL_URL = 'http://www.timeral.info/Archive/H1-2026.html';
const SOLSTICE_URL = 'http://www.timeral.info/Archive/SummerSolstice2026.html';

const routes: Record<string, string> = {
  [ZONE4_URL]: fixture('zone4-hardwood-cx-2025.html'),
  [RACETIMING_URL]: fixture('racetiming-christie-cross.html'),
  'https://my.raceresult.com/431200/results/config': fixture(
    'raceresult-christie-cross-config.json',
  ),
  'https://my-us-1.raceresult.com/431200/results/list': fixture(
    'raceresult-christie-cross-laps.json',
  ),
  [CROSSMGR_URL]: fixture('crossmgr-thrill-on-the-hill-2026-r3.html'),
  [TIMERAL_URL]: fixture('timeral-earl-of-march-2026.html'),
  [SOLSTICE_URL]: fixture('timeral-summer-solstice-2026.html'),
};

const fetchImpl: FetchLike = async (url) => {
  const match = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
  return match
    ? { ok: true, status: 200, text: async () => match[1] }
    : { ok: false, status: 404, text: async () => 'not found' };
};

let testDb: TestDatabase;
let db: AnyDatabase;
const stored = new Map<string, RawPayload>();
const deps = () => ({
  db,
  fetchImpl,
  storeRawPayload: async (key: string, raw: RawPayload) => {
    stored.set(key, raw);
  },
});

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
});

afterAll(async () => {
  await testDb?.stop();
});

async function raceByName(eventId: string, name: string) {
  const [race] = await db
    .select()
    .from(races)
    .where(and(eq(races.eventId, eventId), eq(races.name, name)));
  return race!;
}

async function riderPassings(raceId: string, bib: string) {
  return db
    .select({
      lapNumber: passings.lapNumber,
      passingAt: passings.passingAt,
      elapsedMs: passings.elapsedMs,
      lapTimeMs: passings.lapTimeMs,
      position: passings.positionAtPassing,
    })
    .from(passings)
    .innerJoin(raceParticipants, eq(passings.participantId, raceParticipants.id))
    .where(and(eq(raceParticipants.raceId, raceId), eq(raceParticipants.bib, bib)))
    .orderBy(asc(passings.lapNumber));
}

async function countRows(eventId: string) {
  const rows = await db
    .select({ id: passings.id })
    .from(passings)
    .innerJoin(raceParticipants, eq(passings.participantId, raceParticipants.id))
    .innerJoin(races, eq(raceParticipants.raceId, races.id))
    .where(eq(races.eventId, eventId));
  return rows.length;
}

describe('Zone4 import (absolute crossing times)', () => {
  let eventId: string;

  it('imports the event, races, riders, passings and moments', async () => {
    const [summary] = await importResults(deps(), { url: ZONE4_URL });
    expect(summary).toMatchObject({
      eventSlug: '2025-hardwood-cross-o-cup-p-b-trek',
      status: 'imported',
      races: 15,
      participants: 121,
      warnings: [],
    });
    eventId = summary!.eventId;
    // Zone4 publishes the province, so the race's time zone follows.
    const [placed] = await db.select().from(events).where(eq(events.id, eventId));
    expect(placed).toMatchObject({ country: 'CA', region: 'ON', timeZone: 'America/Toronto' });

    const raw = [...stored.values()].find((r) => r.platform === 'zone4')!;
    expect(stored.has(rawPayloadKey(raw, sha256(raw.body)))).toBe(true);
    const [revision] = await db
      .select()
      .from(resultsRevisions)
      .where(eq(resultsRevisions.eventId, eventId));
    expect(revision).toMatchObject({
      sourcePlatform: 'zone4',
      contentHash: sha256(raw.body),
      rawPayloadKey: `raw/zone4/${sha256(raw.body)}.html`,
    });

    const [event] = await db.select().from(events).where(eq(events.id, eventId));
    expect(event).toMatchObject({ startsOn: '2025-10-05', discipline: 'cx', country: 'CA' });

    const all = await db.select().from(races).where(eq(races.eventId, eventId));
    // Minors' races are marked youth (kit matching stays off for them); 15 races, 6 youth.
    expect(
      all
        .filter((r) => r.youth)
        .map((r) => r.name)
        .sort(),
    ).toEqual([
      'U13 Boys (8-12 yrs)',
      'U13 Girls (8-12 yrs)',
      'U15 Boys (13-14 yrs)',
      'U15 Girls (13-14 yrs)',
      'U17 Boys (15-16 yrs)',
      'U17 Girls (15-16 yrs)',
    ]);

    const catA = await raceByName(eventId, 'Category A Men (17+)');
    expect(catA).toMatchObject({ startSource: 'recorded', status: 'provisional' });
    expect(catA.actualStartAt?.getTime()).toBe(1_759_685_274_317);

    const [winner] = await db
      .select()
      .from(raceParticipants)
      .where(and(eq(raceParticipants.raceId, catA.id), eq(raceParticipants.finalPlace, 1)));
    expect(winner).toMatchObject({ bib: '33', lapsCompleted: 6, gapToWinnerMs: 0 });

    const laps = await riderPassings(catA.id, '33');
    expect(laps).toHaveLength(6);
    expect(laps.at(-1)).toMatchObject({ lapNumber: 6, elapsedMs: 3_203_495, position: 1 });
    expect(laps.at(-1)!.passingAt?.getTime()).toBe(1_759_688_477_812);

    const moments = await db.select().from(raceMoments).where(eq(raceMoments.raceId, catA.id));
    const finish = moments.find((m) => m.type === 'finish')!;
    expect(finish.startsAt?.getTime()).toBe(1_759_688_477_812);
    expect(finish.participantId).toBe(winner!.id);
  });

  it('skips an identical payload', async () => {
    const before = await countRows(eventId);
    const [summary] = await importResults(deps(), { url: ZONE4_URL });
    expect(summary).toMatchObject({ eventId, status: 'unchanged', races: 0 });
    expect(await countRows(eventId)).toBe(before);
  });

  it('re-processes on force without duplicating rows, keeping hand-edited event fields', async () => {
    await db.update(events).set({ name: 'Hardwood CX (renamed)' }).where(eq(events.id, eventId));
    const before = await countRows(eventId);
    const [summary] = await importResults(deps(), {
      url: ZONE4_URL,
      force: true,
      overrides: { final: true },
    });
    expect(summary).toMatchObject({ eventId, status: 'imported', races: 15 });
    expect(await countRows(eventId)).toBe(before);
    const [event] = await db.select().from(events).where(eq(events.id, eventId));
    expect(event!.name).toBe('Hardwood CX (renamed)');
    expect((await raceByName(eventId, 'Category A Men (17+)')).status).toBe('final');
    const revisions = await db
      .select()
      .from(resultsRevisions)
      .where(eq(resultsRevisions.eventId, eventId));
    expect(revisions).toHaveLength(1);
  });
});

describe('racetiming.ca import (lap durations only, no start time)', () => {
  it('needs an event date, which the source does not publish', async () => {
    await expect(importResults(deps(), { url: RACETIMING_URL })).rejects.toThrow(ImporterError);
  });

  it('stores relative race context until a start time is supplied', async () => {
    const [summary] = await importResults(deps(), {
      url: RACETIMING_URL,
      overrides: { eventDate: '2025-09-14' },
    });
    expect(summary!.status).toBe('imported');
    // racetiming.ca doesn't say where the race is.
    const [unplaced] = await db.select().from(events).where(eq(events.id, summary!.eventId));
    expect(unplaced).toMatchObject({ region: null, timeZone: null });
    const race = await raceByName(summary!.eventId, 'Master Men 55+');
    expect(race).toMatchObject({ startSource: 'unknown', actualStartAt: null, wave: 'Wave 1' });

    const laps = await riderPassings(race.id, '364');
    expect(laps.map((l) => l.elapsedMs)).toEqual([
      500_000, 986_000, 1_469_000, 1_964_000, 2_438_000,
    ]);
    expect(laps.every((l) => l.passingAt === null)).toBe(true);
    expect(laps[0]!.lapTimeMs).toBe(500_000);

    // A start time entered by hand ties every passing to the clock…
    const start = Date.UTC(2025, 8, 14, 14, 0);
    await importResults(deps(), {
      url: RACETIMING_URL,
      force: true,
      overrides: { eventDate: '2025-09-14', raceStarts: { [race.externalRaceId!]: start } },
    });
    const timed = await riderPassings(race.id, '364');
    expect(timed[0]!.passingAt?.getTime()).toBe(start + 500_000);
    expect((await raceByName(summary!.eventId, 'Master Men 55+')).startSource).toBe('manual');

    // …and survives later re-imports that don't know the start.
    await importResults(deps(), {
      url: RACETIMING_URL,
      force: true,
      overrides: { eventDate: '2025-09-14' },
    });
    const kept = await raceByName(summary!.eventId, 'Master Men 55+');
    expect(kept).toMatchObject({ startSource: 'manual' });
    expect((await riderPassings(race.id, '364'))[4]!.passingAt?.getTime()).toBe(start + 2_438_000);
  });
});

describe('CrossMgr import', () => {
  it('imports a race page with recorded starts', async () => {
    const [summary] = await importResults(deps(), {
      url: CROSSMGR_URL,
      overrides: { discipline: 'cx' },
    });
    expect(summary).toMatchObject({ status: 'imported', races: 2, warnings: [] });
    const [event] = await db.select().from(events).where(eq(events.id, summary!.eventId));
    expect(event).toMatchObject({ slug: 'thrill-on-the-hill-2026', discipline: 'cx' });
    // Placed from its location, "Akron, OH, USA".
    expect(event).toMatchObject({ country: 'US', region: 'OH', timeZone: 'America/New_York' });
    const race = await raceByName(summary!.eventId, 'Men 1/2/3/4 (Men)');
    expect(race.actualStartAt?.getTime()).toBe(Date.UTC(2026, 9, 4, 15, 47));
    const laps = await riderPassings(race.id, '5');
    expect(laps).toHaveLength(8);
    // The eventual winner came through lap 1 in second.
    expect(laps[0]).toMatchObject({ elapsedMs: 439_081, position: 2 });
    expect(laps.at(-1)!.position).toBe(1);
  });
});

describe('Timer Al import', () => {
  it('imports recorded starts and clock-timed laps, every race youth at a school meet', async () => {
    const [summary] = await importResults(deps(), {
      url: TIMERAL_URL,
      overrides: { region: { country: 'CA', code: 'ON' } as const },
    });
    expect(summary).toMatchObject({ status: 'imported', races: 10, warnings: [] });
    const [event] = await db.select().from(events).where(eq(events.id, summary!.eventId));
    expect(event).toMatchObject({ sourcePlatform: 'timeral', startsOn: '2026-10-06' });
    const eventRaces = await db.select().from(races).where(eq(races.eventId, summary!.eventId));
    expect(eventRaces.every((r) => r.youth)).toBe(true);
    const seniors = await raceByName(summary!.eventId, 'Senior Men');
    expect(seniors).toMatchObject({ startSource: 'recorded', wave: 'Start 12:53:53' });
    const laps = await riderPassings(seniors.id, '285');
    expect(laps.map((l) => [l.passingAt?.toISOString(), l.position])).toEqual([
      ['2026-10-06T17:06:07.330Z', 1],
      ['2026-10-06T17:19:10.790Z', 1],
      ['2026-10-06T17:32:27.960Z', 1],
    ]);
  });
});

describe('Timer Al 24-hour import', () => {
  const region = { country: 'CA', code: 'ON' } as const;

  it('asks for the date, then starts every category at the worked-out start', async () => {
    await expect(
      importResults(deps(), { url: SOLSTICE_URL, overrides: { region } }),
    ).rejects.toThrow(/no event date/);
    const [summary] = await importResults(deps(), {
      url: SOLSTICE_URL,
      overrides: { region, eventDate: '2026-06-20' },
    });
    expect(summary).toMatchObject({ status: 'imported', races: 4, participants: 147 });
    const team = await raceByName(summary!.eventId, 'Six to Ten Person Team');
    expect(team).toMatchObject({ startSource: 'scheduled', youth: false });
    expect(team.actualStartAt?.toISOString()).toBe('2026-06-20T16:00:00.000Z');
    const young = await raceByName(summary!.eventId, 'Five Person Age Group Under 100 (Avg. U20)');
    expect(young.youth).toBe(true);
    const laps = await riderPassings(team.id, '315');
    expect(laps).toHaveLength(31);
    expect(laps.at(-1)!.passingAt?.toISOString()).toBe('2026-06-21T16:42:33.000Z');
  });
});

describe('results file upload (Webscorer download)', () => {
  const request = () => ({
    fileName: 'XC Marathon 1.csv',
    bytes: Buffer.from(fixture('webscorer-xc-marathon.csv')),
    event: {
      name: 'Substance XC Marathon',
      date: '2026-06-14',
      locationName: 'Mansfield, ON',
      discipline: 'xc_mtb' as const,
    },
    overrides: { region: { country: 'CA', code: 'ON' } as const },
  });

  it('imports riders and laps, with the start left for the photos to solve', async () => {
    const summary = await importResultsFile(deps(), request());
    expect(summary).toMatchObject({ status: 'imported', races: 9, participants: 87, warnings: [] });
    const [event] = await db.select().from(events).where(eq(events.id, summary.eventId));
    expect(event).toMatchObject({
      slug: 'substance-xc-marathon-2026',
      sourcePlatform: 'webscorer',
      sourceUrl: null,
      discipline: 'xc_mtb',
      region: 'ON',
      timeZone: 'America/Toronto',
    });
    const race = await raceByName(summary.eventId, '20-35 Open Men');
    expect(race).toMatchObject({ startSource: 'unknown', actualStartAt: null, youth: false });
    expect((await raceByName(summary.eventId, 'U 20 Open Men')).youth).toBe(true);
    const laps = await riderPassings(race.id, '75');
    expect(laps.map((l) => [l.elapsedMs, l.passingAt, l.position])).toEqual([
      [2_640_000, null, 1],
      [5_254_900, null, 1],
    ]);
  });

  it('finds the same event when the file is uploaded again', async () => {
    const again = await importResultsFile(deps(), request());
    expect(again.status).toBe('unchanged');
    const renamed = await importResultsFile(deps(), {
      ...request(),
      event: { ...request().event, name: 'Another name' },
    });
    expect(renamed).toMatchObject({ status: 'imported', eventSlug: again.eventSlug });
  });

  it('archives the rows so the upload re-parses', async () => {
    const raw = [...stored.values()].find((r) => r.sourceUrl === 'file:XC Marathon 1.csv')!;
    expect(raw).toMatchObject({ platform: 'webscorer', contentType: 'application/json' });
    expect(parseRaw(raw).races).toHaveLength(9);
  });
});

describe('persistResults edge cases', () => {
  const base = (): NormalizedResults => ({
    platform: 'csv',
    externalEventId: 'edge-1',
    sourceUrl: null,
    event: {
      name: 'Edge Case Crit',
      date: '2026-07-01',
      locationName: null,
      region: null,
      country: 'usa',
      discipline: null,
    },
    races: [
      {
        externalRaceId: 'r1',
        name: 'Elite',
        wave: null,
        expectedLaps: 2,
        startAtMs: null,
        startSource: 'unknown',
        participants: [
          rider('1', 1, [60_000, 120_000]),
          rider('2', 2, [61_000, 125_000]),
          rider('3', null, [62_000]),
        ],
      },
    ],
  });

  function rider(bib: string, place: number | null, elapsed: number[]) {
    return {
      bib,
      firstName: null,
      lastName: null,
      fullName: `Rider ${bib}`,
      team: null,
      status: place ? ('finished' as const) : ('dnf' as const),
      finalPlace: place,
      totalTimeMs: elapsed.at(-1) ?? null,
      laps: elapsed.map((ms, i) => ({ lapNumber: i + 1, elapsedMs: ms, passingAtMs: null })),
    };
  }

  const persist = (results: NormalizedResults, hash: string) =>
    persistResults(db, { results, rawPayloadKey: `raw/csv/${hash}`, contentHash: hash });

  it('takes where the race is from the photographer, filling it in only once', async () => {
    const place = async (code: string) => {
      const [summary] = await importResults(deps(), {
        url: RACETIMING_URL,
        force: true,
        overrides: { eventDate: '2025-09-14', region: { country: 'CA', code } },
      });
      const [event] = await db.select().from(events).where(eq(events.id, summary!.eventId));
      return event!;
    };
    expect(await place('ON')).toMatchObject({
      country: 'CA',
      region: 'ON',
      timeZone: 'America/Toronto',
    });
    // Already known: a later import doesn't move it.
    expect(await place('BC')).toMatchObject({ region: 'ON', timeZone: 'America/Toronto' });
  });

  it('keeps riders who drop out of a later revision (photos may be tagged to them)', async () => {
    const first = await persist(base(), 'h1');
    expect(first).toMatchObject({ eventSlug: 'edge-case-crit-2026', participants: 3, moments: 4 });
    const [event] = await db.select().from(events).where(eq(events.id, first.eventId));
    expect(event).toMatchObject({ country: 'CA', discipline: 'other' });

    const revised = base();
    revised.races[0]!.participants.pop();
    revised.races[0]!.participants[1]!.totalTimeMs = 130_000;
    await persist(revised, 'h2');
    const race = await raceByName(first.eventId, 'Elite');
    const riders = await db
      .select()
      .from(raceParticipants)
      .where(eq(raceParticipants.raceId, race.id))
      .orderBy(asc(raceParticipants.bib));
    expect(riders.map((r) => r.bib)).toEqual(['1', '2', '3']);
    expect(riders[1]).toMatchObject({ totalTimeMs: 130_000, gapToWinnerMs: 10_000 });
    expect(riders[2]!.gapToWinnerMs).toBeNull();
  });

  it('imports a race without lap data when its timing is inconsistent', async () => {
    const broken = base();
    broken.externalEventId = 'edge-2';
    broken.races[0]!.participants[0]!.laps[1]!.elapsedMs = 30_000;
    const summary = await persist(broken, 'h3');
    expect(summary).toMatchObject({ eventSlug: 'edge-case-crit-2026-2', passings: 0, moments: 0 });
    expect(summary.warnings[0]).toMatch(/^Elite: Participant 1: lap 2 is not after lap 1/);
  });

  it('rejects malformed dates', async () => {
    const results = base();
    results.event.date = '01/07/2026';
    await expect(persist(results, 'h4')).rejects.toThrow(/no event date/);
  });

  it('can re-parse the stored raw payload', () => {
    const raw = [...stored.values()].find((r) => r.platform === 'raceresult')!;
    expect(parseRaceResultBundle(raw.body, raw.sourceUrl).races.length).toBeGreaterThan(0);
  });
});
