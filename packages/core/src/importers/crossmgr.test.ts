import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deriveRaceContext, detectRaceMoments } from '../race-context';
import {
  extractCrossMgrPayload,
  extractSeriesRaceUrls,
  fetchCrossMgrResults,
  isCrossMgrRacePage,
  parseCrossMgr,
} from './crossmgr';
import type { FetchLike } from './http';
import { detectSource, fetchResults, listRacePages, parseRaw } from './sources';
import { localTimeToEpochMs, zoneOffsetMs } from './timezone';
import { ImporterError, raceToPassings } from './types';

const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), 'utf8');

const crossMgrHtml = fixture('crossmgr-thrill-on-the-hill-2026-r3.html');
const zone4Html = fixture('zone4-hardwood-cx-2025.html');
const racetimingHtml = fixture('racetiming-christie-cross.html');
const rrConfigJson = fixture('raceresult-christie-cross-config.json');
const rrListJson = fixture('raceresult-christie-cross-laps.json');

const RACE_URL =
  'https://www.results.crossmgr.com/2026/10-04/2026-10-04-Thrill%20on%20the%20Hill-r3.html';
const SERIES_URL = 'https://www.results.crossmgr.com/2026/NEOcx/2026%20NEOcx.html';

function stubFetch(routes: Record<string, { status?: number; body: string }>): FetchLike {
  return vi.fn(async (url: string) => {
    const match = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
    if (!match) return { ok: false, status: 404, text: async () => 'not found' };
    const status = match[1].status ?? 200;
    return { ok: status < 400, status, text: async () => match[1].body };
  });
}

/** Wrap a payload object the way CrossMgr does. */
const page = (payload: unknown, endMarker = true) =>
  `<script>/* !!! payload begin !!! */ var payload = ${JSON.stringify(payload)};\n${
    endMarker ? '/* !!! payload end !!! */' : ''
  }</script>`;

describe('localTimeToEpochMs', () => {
  it('handles daylight and standard time in Toronto', () => {
    expect(localTimeToEpochMs('2026-10-04', 42_420, 'America/New_York')).toBe(
      Date.UTC(2026, 9, 4, 15, 47),
    );
    expect(localTimeToEpochMs('2026-01-15', 9 * 3600, 'America/Toronto')).toBe(
      Date.UTC(2026, 0, 15, 14),
    );
    // Spring-forward day: 03:30 is already daylight time.
    expect(localTimeToEpochMs('2026-03-08', 3.5 * 3600, 'America/Toronto')).toBe(
      Date.UTC(2026, 2, 8, 7, 30),
    );
    expect(localTimeToEpochMs('2026-06-01', 12 * 3600, 'UTC')).toBe(Date.UTC(2026, 5, 1, 12));
  });

  it('keeps milliseconds and reports zone offsets', () => {
    expect(localTimeToEpochMs('2026-06-01', 0.25, 'UTC')).toBe(Date.UTC(2026, 5, 1) + 250);
    expect(zoneOffsetMs(Date.UTC(2026, 6, 1), 'America/Toronto')).toBe(-4 * 3600_000);
  });

  it('rejects malformed dates', () => {
    expect(() => localTimeToEpochMs('Oct 4 2026', 0, 'UTC')).toThrow(RangeError);
  });
});

describe('CrossMgr importer (Thrill on the Hill 2026, race 3)', () => {
  const results = parseCrossMgr(crossMgrHtml, {
    timeZone: 'America/New_York',
    sourceUrl: RACE_URL,
  });
  const open = results.races.find((r) => r.name === 'Men 1/2/3/4 (Men)')!;
  const start = Date.UTC(2026, 9, 4, 15, 47);

  it('reads the event', () => {
    expect(results).toMatchObject({
      platform: 'crossmgr',
      externalEventId: '2026-10-04-Thrill on the Hill-r3',
      sourceUrl: RACE_URL,
      event: { name: 'Thrill on the Hill', date: '2026-10-04', locationName: 'Akron, OH, USA' },
    });
  });

  it('creates a race per category with the recorded start and lap count', () => {
    expect(results.races.map((r) => r.name).sort()).toEqual([
      'Men 1/2/3/4 (Men)',
      'Men 35+ All-stars (Men)',
    ]);
    expect(open).toMatchObject({ startAtMs: start, startSource: 'recorded', expectedLaps: 8 });
    expect(open.participants).toHaveLength(10);
  });

  it('turns race times into exact lap crossings', () => {
    const winner = open.participants.find((p) => p.finalPlace === 1)!;
    expect(winner.bib).toBe('5');
    expect(winner.laps).toHaveLength(8);
    expect(winner.laps[0]).toEqual({
      lapNumber: 1,
      elapsedMs: 439_081,
      passingAtMs: start + 439_081,
    });
    expect(winner.totalTimeMs).toBe(3_549_232);
  });

  it('reads DNS riders', () => {
    const dns = results.races.flatMap((r) => r.participants).filter((p) => p.status === 'dns');
    expect(dns.map((p) => p.bib).sort()).toEqual(['12', '38']);
    expect(dns.every((p) => p.laps.length === 0 && p.finalPlace === null)).toBe(true);
  });

  it('produces timing data the race-context maths accepts', () => {
    for (const race of results.races) {
      const derived = deriveRaceContext(raceToPassings(race), { startAtMs: race.startAtMs });
      const finish = detectRaceMoments(derived).find((m) => m.type === 'finish')!;
      expect(finish.participantId).toBe(race.participants.find((p) => p.finalPlace === 1)!.bib);
    }
  });

  it('defaults to Toronto time', () => {
    expect(parseCrossMgr(crossMgrHtml).races[0]!.startAtMs).toBe(start); // same zone as Akron
  });

  it('handles offsets, scheduled starts, statuses and missing fields', () => {
    const result = parseCrossMgr(
      page({
        raceName: 'tiny-r1',
        raceDate: '2026-05-16',
        raceScheduledStart: '2026-05-16 10:00',
        catDetails: [{ name: 'U15', laps: 0 }],
        data: {
          '1': {
            FirstName: 'Alex',
            LastName: 'RIDER',
            raceCat: 'U15',
            raceTimes: [60, 360, 660],
            status: 'Pulled',
          },
          '2': { LastName: 'Mixed Case', raceCat: 'U15', raceTimes: [60, 300], status: 'DQ' },
          '3': { raceTimes: [], status: 'Mystery' },
          '4': { raceCat: 'U15' },
        },
      }),
      { timeZone: 'America/Toronto' },
    );
    const tenAm = Date.UTC(2026, 4, 16, 14);
    expect(result.event).toMatchObject({ name: 'tiny-r1', locationName: null, discipline: null });
    const u15 = result.races.find((r) => r.name === 'U15')!;
    expect(u15).toMatchObject({
      startSource: 'scheduled',
      startAtMs: tenAm + 60_000,
      expectedLaps: null,
    });
    expect(
      u15.participants.map((p) => [p.bib, p.fullName, p.status, p.finalPlace, p.laps.length]),
    ).toEqual([
      ['1', 'Alex Rider', 'pulled', 1, 2],
      ['2', 'Mixed Case', 'dsq', null, 1],
      ['4', 'Bib 4', 'unknown', null, 0],
    ]);
    expect(u15.participants[0]!.laps[1]).toEqual({
      lapNumber: 2,
      elapsedMs: 600_000,
      passingAtMs: tenAm + 660_000,
    });
    expect(result.races.find((r) => r.name === 'All')!.participants[0]!.status).toBe('unknown');
  });

  it('leaves clock times unknown without a date', () => {
    const result = parseCrossMgr(
      page({
        raceNameText: 'Night Race',
        raceDate: 'unknown',
        data: { '9': { raceTimes: [0, 100], status: 'Finisher' } },
      }),
    );
    expect(result.event.date).toBeNull();
    expect(result.races[0]).toMatchObject({ startAtMs: null, startSource: 'unknown' });
    expect(result.races[0]!.participants[0]!.laps[0]).toEqual({
      lapNumber: 1,
      elapsedMs: 100_000,
      passingAtMs: null,
    });
  });

  it('ignores an unparseable scheduled start', () => {
    const result = parseCrossMgr(
      page({
        raceDate: '2026-05-16',
        raceScheduledStart: 'TBD',
        data: { '9': { raceTimes: [0, 100] } },
      }),
    );
    expect(result.races[0]!.startSource).toBe('unknown');
    expect(result.event.name).toBe('CrossMgr race');
  });

  it('finds the payload without an end marker', () => {
    expect(extractCrossMgrPayload(page({ data: {} }, false)).data).toEqual({});
  });

  it('rejects pages without a usable payload', () => {
    expect(() => extractCrossMgrPayload('<html></html>')).toThrow(/no payload/);
    expect(() => extractCrossMgrPayload('var payload = {"data": {}')).toThrow(/malformed/);
    expect(() => extractCrossMgrPayload('var payload = {data}; </script>')).toThrow(
      /invalid payload JSON/,
    );
    expect(() => extractCrossMgrPayload(page({ raceName: 'x' }))).toThrow(ImporterError);
  });
});

describe('SeriesMgr series pages', () => {
  const series = `
    <a href="http://results.crossmgr.com/2026-09-27-Hiram CX-r1.html?raceCat=Men%20XC%20%28Men%29">a</a>
    <a href="http://results.crossmgr.com/2026-09-27-Hiram CX-r1.html?raceCat=Women%20XC">b</a>
    <a href="2026/10-04/2026-10-04-Thrill on the Hill-r3.html?raceCat=A&amp;x=1">c</a>
    <a href="2026%20NEOcx.html">self</a>
    <a href="https://example.com/notes.pdf">pdf</a>`;

  it('lists unique race pages, dropping category filters', () => {
    expect(extractSeriesRaceUrls(series, SERIES_URL)).toEqual([
      'https://results.crossmgr.com/2026-09-27-Hiram%20CX-r1.html',
      'https://www.results.crossmgr.com/2026/NEOcx/2026/10-04/2026-10-04-Thrill%20on%20the%20Hill-r3.html',
    ]);
    expect(isCrossMgrRacePage(series)).toBe(false);
    expect(isCrossMgrRacePage(crossMgrHtml)).toBe(true);
  });

  it('refuses to import a series page as a race', async () => {
    await expect(
      fetchCrossMgrResults(SERIES_URL, stubFetch({ [SERIES_URL]: { body: series } })),
    ).rejects.toThrow(/series standings page/);
  });

  it('listRacePages expands series pages and passes race pages through', async () => {
    const fetchImpl = stubFetch({
      [SERIES_URL]: { body: series },
      [RACE_URL]: { body: crossMgrHtml },
    });
    expect(await listRacePages(SERIES_URL, { fetchImpl })).toHaveLength(2);
    expect(await listRacePages(RACE_URL, { fetchImpl })).toEqual([RACE_URL]);
    const zone4 = 'https://zone4.ca/race/2025-10-05/31a1c7c6/results';
    expect(await listRacePages(zone4, { fetchImpl })).toEqual([zone4]);
  });
});

describe('detectSource / fetchResults / parseRaw', () => {
  const zone4Url = 'https://zone4.ca/race/2025-10-05/31a1c7c6/results';
  const racetimingUrl = 'https://racetiming.ca/rr4eventpage.php?EventId=2640';
  const raceresultUrl = 'https://my.raceresult.com/431200/results';
  const fetchImpl = stubFetch({
    [zone4Url]: { body: zone4Html },
    [racetimingUrl]: { body: racetimingHtml },
    'https://my.raceresult.com/431200/results/config': { body: rrConfigJson },
    'https://my-us-1.raceresult.com/431200/results/list': { body: rrListJson },
    [RACE_URL]: { body: crossMgrHtml },
  });

  it.each([
    [zone4Url, 'zone4'],
    [racetimingUrl, 'racetiming'],
    [raceresultUrl, 'raceresult'],
    [RACE_URL, 'crossmgr'],
  ])('%s → %s', (url, kind) => {
    expect(detectSource(url)).toBe(kind);
  });

  it('rejects invalid and unsupported URLs', () => {
    expect(() => detectSource('not a url')).toThrow(/Not a valid URL/);
    expect(() => detectSource('https://example.com/results')).toThrow(/Unsupported results URL/);
  });

  it('fetches every supported platform and round-trips the raw payload', async () => {
    for (const url of [zone4Url, racetimingUrl, raceresultUrl, RACE_URL]) {
      const { results, raw } = await fetchResults(url, { fetchImpl, timeZone: 'America/New_York' });
      expect(results.races.length).toBeGreaterThan(0);
      expect(parseRaw(raw, { timeZone: 'America/New_York' })).toEqual(results);
    }
  });

  it('cannot re-parse platforms without a stored format', () => {
    expect(() =>
      parseRaw({ platform: 'csv', sourceUrl: 'x', contentType: 'text/html', body: '' }),
    ).toThrow(/Cannot re-parse/);
  });

  it('uses the global fetch by default', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(crossMgrHtml));
    try {
      expect((await fetchResults(RACE_URL)).results.platform).toBe('crossmgr');
      expect(await listRacePages(RACE_URL)).toEqual([RACE_URL]);
    } finally {
      spy.mockRestore();
    }
  });
});
