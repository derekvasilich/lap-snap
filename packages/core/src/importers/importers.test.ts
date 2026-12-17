import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deriveRaceContext, detectRaceMoments } from '../race-context';
import { parseDurationMs } from './duration';
import {
  chooseResultsList,
  extractRaceResultEventId,
  fetchRaceResultResults,
  fetchRaceTimingResults,
  lookupRaceTimingDate,
  parseDirectoryDate,
  parseRaceResult,
  parseRaceResultBundle,
  parseRaceResultConfig,
  parseRaceResultListJson,
  parseRaceTimingDirectory,
  RACETIMING_HOME,
  raceTimingEventId,
  splitDisplayName,
} from './raceresult';
import {
  assignPlaces,
  ImporterError,
  inferDiscipline,
  raceToPassings,
  type NormalizedParticipant,
  type NormalizedRace,
} from './types';
import { extractZone4Data, fetchZone4Results, isZone4ResultsUrl, parseZone4 } from './zone4';
import type { FetchLike } from './http';

const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), 'utf8');

const zone4Html = fixture('zone4-hardwood-cx-2025.html');
const rrConfigJson = fixture('raceresult-christie-cross-config.json');
const rrListJson = fixture('raceresult-christie-cross-laps.json');
const racetimingHtml = fixture('racetiming-christie-cross.html');
const racetimingHomeHtml = fixture('racetiming-home.html');

/** A fetch stub serving fixed responses by URL prefix. */
function stubFetch(routes: Record<string, { status?: number; body: string }>): FetchLike {
  return vi.fn(async (url: string) => {
    const match = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
    if (!match) return { ok: false, status: 404, text: async () => 'not found' };
    const status = match[1].status ?? 200;
    return { ok: status < 400, status, text: async () => match[1].body };
  });
}

describe('racetiming.ca event directory', () => {
  it('maps each racetiming.ca event id to its date', () => {
    expect(Object.fromEntries(parseRaceTimingDirectory(racetimingHomeHtml))).toEqual({
      '2640': '2026-10-25', // Christie Cross 2026 (rr4eventpage.php)
      '2639': '2026-10-18',
      '2612': '2026-04-26', // rreventpage.php
      '2531': '2025-10-26', // Christie Cross 2025 (rr3eventpage.php)
      // tracktiming.live ids (26042) are a different scheme: skipped.
    });
  });

  it.each([
    ['Oct 25, 2026', '2026-10-25'],
    ['Dec 5, 2026', '2026-12-05'],
    ['Sept 7, 2025', '2025-09-07'],
    [' Feb 29, 2028 ', '2028-02-29'],
    ['Feb 30, 2026', null],
    ['Foo 1, 2026', null],
    ['2026-10-25', null],
    ['', null],
  ])('parseDirectoryDate(%j) → %j', (text, expected) => {
    expect(parseDirectoryDate(text)).toBe(expected);
  });

  it.each([
    ['https://racetiming.ca/rr4eventpage.php?EventId=2640', '2640'],
    ['rr3eventpage.php?EventId=2531', '2531'],
    ['https://www.racetiming.ca/rr4eventpage.php?eventid=12', '12'],
    ['https://tracktiming.live/eventpage.php?EventId=26042', null],
    ['https://racetiming.ca/', null],
    ['https://racetiming.ca/x?EventId=abc', null],
    ['http://[bad', null],
  ])('raceTimingEventId(%j) → %j', (url, expected) => {
    expect(raceTimingEventId(url)).toBe(expected);
  });

  it('looks up nothing for pages without an event id', async () => {
    const fetchImpl = stubFetch({});
    expect(await lookupRaceTimingDate('https://racetiming.ca/x', fetchImpl)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('parseDurationMs', () => {
  it.each([
    ['8:20', 500_000],
    ['8:20(3)', 500_000],
    ['8:20 (3)', 500_000],
    ['59.4', 59_400],
    ['1:02:03', 3_723_000],
    ['1:02:03.25', 3_723_250],
    ['40:40', 2_440_000],
  ])('%s → %i ms', (text, ms) => {
    expect(parseDurationMs(text)).toBe(ms);
  });

  it.each(['', null, undefined, 'DNF', '+45.9', '-'])('returns null for %s', (text) => {
    expect(parseDurationMs(text)).toBeNull();
  });
});

describe('inferDiscipline', () => {
  it.each([
    ["2025 Hardwood 'Cross O-Cup p/b Trek", 'cx'],
    ['Christie Cross', 'cx'],
    ['Kingston Cyclocross', 'cx'],
    ['MTB O-Cup #1 XCC Short Track', 'xcc_mtb'],
    ['MTB O-Cup #1 Highlands', 'xc_mtb'],
    ['Sir Sam’s Enduro', 'enduro'],
    ['Blue Mountain Downhill', 'dh'],
    ['Midweek Crit Series', 'crit'],
    ['Paris to Ancaster Gravel', 'gravel'],
    ['Tour de Bloom Road Race', 'road'],
    ['Club Championships', null],
  ])('%s → %s', (name, discipline) => {
    expect(inferDiscipline(name)).toBe(discipline);
  });
});

describe('Zone4 importer (2025 Hardwood Cross O-Cup)', () => {
  const results = parseZone4(zone4Html, 'https://zone4.ca/race/2025-10-05/31a1c7c6/results');
  const catA = results.races.find((r) => r.name === 'Category A Men (17+)')!;

  it('reads the event', () => {
    expect(results).toMatchObject({
      platform: 'zone4',
      externalEventId: 'd58b11d2-a0af-11f0-a352-0a58a9feac02',
      event: {
        name: "2025 Hardwood 'Cross O-Cup p/b Trek",
        date: '2025-10-05',
        locationName: 'Barrie, CA-ON',
        region: 'ON',
        country: 'CA',
        discipline: 'cx',
      },
    });
  });

  it('creates one race per category with recorded start times and lap counts', () => {
    expect(results.races).toHaveLength(15);
    expect(results.races.every((r) => r.startSource === 'recorded')).toBe(true);
    expect(catA).toMatchObject({ expectedLaps: 6, startAtMs: 1_759_685_274_317 });
    expect(catA.participants).toHaveLength(17);
  });

  it('normalizes names with non-breaking spaces', () => {
    expect(results.races.map((r) => r.name)).toContain('Category A Women (17+)');
  });

  it('reads exact lap crossing times and ranks finishers', () => {
    const winner = catA.participants.find((p) => p.finalPlace === 1)!;
    expect(winner.bib).toBe('33');
    expect(winner.laps).toHaveLength(6);
    expect(winner.laps.at(-1)).toEqual({
      lapNumber: 6,
      passingAtMs: 1_759_688_477_812,
      elapsedMs: 3_203_495,
    });
    expect(winner.totalTimeMs).toBe(3_203_495);
    expect(catA.participants.filter((p) => p.finalPlace !== null).map((p) => p.finalPlace)).toEqual(
      expect.arrayContaining([1, 2, 3]),
    );
  });

  it('reads DNS and DNF statuses', () => {
    const all = results.races.flatMap((r) => r.participants);
    expect(all).toHaveLength(121);
    expect(all.filter((p) => p.status === 'dns')).toHaveLength(6);
    expect(all.filter((p) => p.status === 'dnf')).toHaveLength(12);
    expect(all.filter((p) => p.status !== 'finished').every((p) => p.finalPlace === null)).toBe(
      true,
    );
  });

  it('produces timing data the race-context maths accepts for every race', () => {
    for (const race of results.races) {
      const derived = deriveRaceContext(raceToPassings(race), { startAtMs: race.startAtMs });
      const finish = detectRaceMoments(derived).find((m) => m.type === 'finish');
      if (finish) {
        const winner = race.participants.find((p) => p.finalPlace === 1)!;
        expect(finish.participantId).toBe(winner.bib);
      }
    }
  });

  it('rejects pages without data', () => {
    expect(() => extractZone4Data('<html></html>')).toThrow(/no window.z4data/);
    expect(() => extractZone4Data('<script>window.z4data = ;</script>')).toThrow(/no JSON object/);
    expect(() => extractZone4Data('<script>window.z4data = {"tree": {</script>')).toThrow(
      /unterminated/,
    );
    expect(() => extractZone4Data('window.z4data = {"tree": {"a": tru}}')).toThrow(
      /invalid z4data JSON/,
    );
    expect(() => extractZone4Data('window.z4data = {"tree": {}}')).toThrow(/unexpected data shape/);
  });

  it('handles strings containing braces and escaped quotes in the JSON', () => {
    const html = `<script>window.z4data = ${JSON.stringify({
      tree: { uuid: ['e1', 1], name: ['Brace } "Test" {', 1] },
    })};</script>`;
    expect(parseZone4(html).event.name).toBe('Brace } "Test" {');
  });

  it('falls back to scheduled starts and tolerates incomplete racers', () => {
    const data = {
      tree: {
        uuid: ['e2', 1],
        name: ['Tiny Crit', 1],
        _child_startgroups: [
          { uuid: ['sg1', 1], name: ['Wave 1', 1], scheduled_start_time: ['1000000000', 1] },
          { uuid: ['sg2', 1], name: ['Wave 2', 1] },
        ],
        _child_courses: [
          { uuid: ['c1', 1], name: ['Open', 1] },
          { uuid: ['c2', 1], name: ['Juniors', 1] },
          { uuid: ['c3', 1], name: ['Empty', 1] },
        ],
        _child_racers: [
          {
            bib: ['1', 1],
            first_name: ['Alex', 1],
            team: ['Test Cycling Club', 1],
            _child_timedentitys: [
              {
                course: ['c1', 1],
                startgroup: ['sg1', 1],
                time_1_list: [[1_060_000_000, 'dev'], 1],
                time_3_list: [[1_180_000_000, 'dev'], 1], // gap: lap 2 missing
                time_x_list: 'ignored',
                time_2_bad: [[0, 'dev'], 1],
              },
            ],
          },
          { bib: ['2', 1], _child_timedentitys: [{ course: ['c2', 1], startgroup: ['sg2', 1] }] },
          { bib: ['3', 1], _child_timedentitys: [{ course: ['nope', 1] }] },
          { bib: ['4', 1], _child_timedentitys: [] },
          {
            bib: ['5', 1],
            _child_timedentitys: [{ course: ['c1', 1], time_1_list: [null, 1] }],
          },
        ],
      },
    };
    const results = parseZone4(`window.z4data = ${JSON.stringify(data)}`);
    expect(results.event).toMatchObject({ date: null, locationName: null, discipline: 'crit' });
    expect(results.races.map((r) => r.name)).toEqual(['Open', 'Juniors']);
    const [open, juniors] = results.races as [NormalizedRace, NormalizedRace];
    expect(open).toMatchObject({
      startAtMs: 1_000_000,
      startSource: 'scheduled',
      expectedLaps: null,
    });
    expect(open.participants[0]).toMatchObject({
      bib: '1',
      fullName: 'Alex',
      team: 'Test Cycling Club',
      status: 'finished',
      finalPlace: 1,
      laps: [{ lapNumber: 1, passingAtMs: 1_060_000, elapsedMs: 60_000 }],
    });
    expect(open.participants[1]).toMatchObject({ bib: '5', status: 'unknown', laps: [] });
    expect(juniors).toMatchObject({ startAtMs: null, startSource: 'unknown' });
    expect(juniors.participants[0]).toMatchObject({ fullName: 'Bib 2', status: 'unknown' });
  });

  it('keeps elapsed time unknown when a racer has no start group', () => {
    const data = {
      tree: {
        uuid: ['e3', 1],
        name: ['No Start', 1],
        _child_courses: [{ uuid: ['c1', 1], name: ['Open', 1] }],
        _child_racers: [
          {
            bib: ['9', 1],
            _child_timedentitys: [{ course: ['c1', 1], time_1_list: [[5_000_000, null], 1] }],
          },
        ],
      },
    };
    const [race] = parseZone4(`window.z4data = ${JSON.stringify(data)}`).races;
    expect(race!.participants[0]!.laps[0]).toEqual({
      lapNumber: 1,
      passingAtMs: 5_000,
      elapsedMs: null,
    });
    expect(race!.participants[0]!.totalTimeMs).toBeNull();
  });

  it('fetches only Zone4 results URLs', async () => {
    const url = 'https://zone4.ca/race/2025-10-05/31a1c7c6/results';
    expect(isZone4ResultsUrl(url)).toBe(true);
    expect(isZone4ResultsUrl('https://example.com/race/x/y/results')).toBe(false);

    const ok = await fetchZone4Results(url, stubFetch({ [url]: { body: zone4Html } }));
    expect(ok.results.races).toHaveLength(15);
    expect(ok.raw).toEqual({
      platform: 'zone4',
      sourceUrl: url,
      contentType: 'text/html',
      body: zone4Html,
    });
    await expect(
      fetchZone4Results(url, stubFetch({ [url]: { status: 503, body: '' } })),
    ).rejects.toThrow(/HTTP 503/);
    await expect(fetchZone4Results('https://example.com/x')).rejects.toThrow(ImporterError);
  });
});

describe('RaceResult importer (Christie Cross via racetiming.ca)', () => {
  const config = parseRaceResultConfig(JSON.parse(rrConfigJson));
  const list = parseRaceResultListJson(JSON.parse(rrListJson));
  const results = parseRaceResult(config, list, '431200');
  const masters55 = results.races.find((r) => r.name === 'Master Men 55+')!;

  it('finds the RaceResult event id on the racetiming.ca page', () => {
    expect(extractRaceResultEventId(racetimingHtml)).toBe('431200');
    expect(() => extractRaceResultEventId('<html></html>')).toThrow(ImporterError);
  });

  it('chooses the results list that includes laps', () => {
    expect(chooseResultsList(config)).toBe('Result Lists|Overall Results - With Laps');
    expect(
      chooseResultsList({ ...config, TabConfig: { Lists: [{ Name: 'Result Lists|Overall' }] } }),
    ).toBe('Result Lists|Overall');
    expect(() => chooseResultsList({ ...config, TabConfig: undefined })).toThrow(/no results list/);
  });

  it('reads the event and one race per contest with its wave', () => {
    expect(results.event).toMatchObject({ name: 'Christie Cross', discipline: 'cx', date: null });
    expect(results.races.length).toBeGreaterThanOrEqual(15);
    expect(masters55).toMatchObject({
      externalRaceId: '12',
      wave: 'Wave 1',
      startSource: 'unknown',
      expectedLaps: 5,
    });
  });

  it('reads places, lap durations and cumulative elapsed times', () => {
    const winner = masters55.participants.find((p) => p.finalPlace === 1)!;
    expect(winner).toMatchObject({ bib: '364', status: 'finished', totalTimeMs: 2_440_000 });
    expect(winner.laps.map((l) => l.elapsedMs)).toEqual([
      500_000, 986_000, 1_469_000, 1_964_000, 2_438_000,
    ]);
    expect(winner.laps.every((l) => l.passingAtMs === null)).toBe(true);
    expect(winner.team).toMatch(/^TEST CYCLING CLUB/);
  });

  it('produces timing data the race-context maths accepts for every race', () => {
    for (const race of results.races) {
      expect(() => deriveRaceContext(raceToPassings(race), { startAtMs: 0 })).not.toThrow();
    }
  });

  it('places passings on the clock once a start time is supplied', () => {
    const start = Date.UTC(2025, 9, 26, 14, 0, 0);
    const passings = raceToPassings({ ...masters55, startAtMs: start });
    expect(passings.find((p) => p.participantId === '364' && p.lapNumber === 1)!.passingAtMs).toBe(
      start + 500_000,
    );
  });

  it('handles statuses, missing columns and single-level groups', () => {
    const custom = parseRaceResult(
      { ...config, contests: {}, eventname: '' },
      {
        DataFields: [
          'BIB',
          'DisplayName',
          'WithStatus([Rank])',
          '[Lap1.TEXT]',
          '[Lap2.TEXT]',
          '[Lap3.TEXT]',
        ],
        data: {
          '#1_Open': [
            ['1', 'Rider One', 'DNF', '5:00', '', '5:00'],
            ['2', 'SMITH, Jo', 'DNS', '', '', ''],
            ['3', 'Solo', 'DSQ', '4:00', '4:00', '4:00'],
            ['4', 'McDONALD, Al', '?', '', '', ''],
          ],
        },
      },
      '99',
      'https://racetiming.ca/x',
    );
    expect(custom.event.name).toBe('RaceResult event 99');
    expect(custom.sourceUrl).toBe('https://racetiming.ca/x');
    const [race] = custom.races;
    expect(race).toMatchObject({
      name: 'Open',
      wave: null,
      externalRaceId: 'Open',
      expectedLaps: 3,
    });
    expect(race!.participants.map((p) => [p.status, p.laps.length, p.team, p.totalTimeMs])).toEqual(
      [
        ['dnf', 1, null, null],
        ['dns', 0, null, null],
        ['dsq', 3, null, null],
        ['unknown', 0, null, null],
      ],
    );
    expect(race!.participants.map((p) => p.fullName)).toEqual([
      'Rider One',
      'Jo Smith',
      'Solo',
      'Al McDONALD',
    ]);
  });

  it('treats riders as unknown status when the list has no rank column', () => {
    const custom = parseRaceResult(
      config,
      {
        DataFields: ['BIB', 'DisplayName', '[Lap1.TEXT]'],
        data: {
          Open: [
            ['1', 'A B', '6:00'],
            ['2', 'C D', '5:00'],
            ['3', '', ''],
          ],
        },
      },
      '1',
    );
    expect(
      custom.races[0]!.participants.map((p) => [p.bib, p.status, p.finalPlace, p.fullName]),
    ).toEqual([
      ['1', 'unknown', null, 'A B'],
      ['2', 'unknown', null, 'C D'],
      ['3', 'unknown', null, 'Bib 3'],
    ]);
    expect(custom.races[0]!.expectedLaps).toBe(1);
  });

  it('rejects malformed config and lists', () => {
    expect(() => parseRaceResultConfig({})).toThrow(ImporterError);
    expect(() => parseRaceResultListJson({ DataFields: 'x' })).toThrow(ImporterError);
    expect(() => parseRaceResult(config, { DataFields: ['X'], data: [] }, '1')).toThrow(
      /missing BIB/,
    );
  });

  it('fetches a racetiming.ca page through the RaceResult API', async () => {
    const page = 'https://racetiming.ca/rr4eventpage.php?EventId=2640';
    const fetchImpl = stubFetch({
      [page]: { body: racetimingHtml },
      'https://my.raceresult.com/431200/results/config': { body: rrConfigJson },
      'https://my-us-1.raceresult.com/431200/results/list': { body: rrListJson },
    });
    const fetched = await fetchRaceTimingResults(page, fetchImpl);
    expect(fetched.results.sourceUrl).toBe(page);
    expect(fetched.raw).toMatchObject({
      platform: 'raceresult',
      sourceUrl: page,
      contentType: 'application/json',
    });
    expect(parseRaceResultBundle(fetched.raw.body, page)).toEqual(fetched.results);
    expect(
      fetched.results.races.find((r) => r.name === 'Master Men 55+')!.participants[0]!.bib,
    ).toBe('364');
    const listCall = vi.mocked(fetchImpl).mock.calls.find(([u]) => u.includes('/results/list'))![0];
    expect(new URL(listCall).searchParams.get('listname')).toBe(
      'Result Lists|Overall Results - With Laps',
    );
  });

  it('dates a racetiming.ca import from the homepage event directory', async () => {
    const page = 'https://racetiming.ca/rr4eventpage.php?EventId=2640';
    const fetchImpl = stubFetch({
      [page]: { body: racetimingHtml },
      [RACETIMING_HOME]: { body: racetimingHomeHtml },
      'https://my.raceresult.com/431200/results/config': { body: rrConfigJson },
      'https://my-us-1.raceresult.com/431200/results/list': { body: rrListJson },
    });
    const fetched = await fetchRaceTimingResults(page, fetchImpl);
    expect(fetched.results.event.date).toBe('2026-10-25');
    // The date is archived with the payload, so re-parsing keeps it.
    expect(parseRaceResultBundle(fetched.raw.body, page).event.date).toBe('2026-10-25');
  });

  it('imports without a date when the directory is down or does not list the event', async () => {
    const routes = {
      'https://my.raceresult.com/431200/results/config': { body: rrConfigJson },
      'https://my-us-1.raceresult.com/431200/results/list': { body: rrListJson },
    };
    const unlisted = 'https://racetiming.ca/rr4eventpage.php?EventId=9999';
    const down = 'https://racetiming.ca/rr4eventpage.php?EventId=2640';
    for (const [page, home] of [
      [unlisted, { body: racetimingHomeHtml }],
      [down, { status: 503, body: '' }],
    ] as const) {
      const fetched = await fetchRaceTimingResults(
        page,
        stubFetch({ [page]: { body: racetimingHtml }, [RACETIMING_HOME]: home, ...routes }),
      );
      expect(fetched.results.event.date).toBeNull();
      expect(fetched.results.races.length).toBeGreaterThan(0);
    }
    // Older stored payloads have no date field.
    const legacy = JSON.stringify({
      eventId: '431200',
      config: JSON.parse(rrConfigJson),
      list: JSON.parse(rrListJson),
    });
    expect(parseRaceResultBundle(legacy).event.date).toBeNull();
  });

  it('uses my.raceresult.com when the config names no server', async () => {
    const noServer = JSON.stringify({ ...JSON.parse(rrConfigJson), server: null });
    const fetched = await fetchRaceResultResults(
      '431200',
      stubFetch({
        'https://my.raceresult.com/431200/results/config': { body: noServer },
        'https://my.raceresult.com/431200/results/list': { body: rrListJson },
      }),
    );
    expect(fetched.results.sourceUrl).toBeNull();
    expect(fetched.raw.sourceUrl).toBe('https://my.raceresult.com/431200/results/config?lang=en');
    expect(fetched.results.races.length).toBeGreaterThan(0);
  });

  it('reports fetch failures clearly', async () => {
    await expect(fetchRaceResultResults('abc')).rejects.toThrow(/Invalid RaceResult event id/);
    await expect(fetchRaceTimingResults('https://example.com/x')).rejects.toThrow(
      /Not a racetiming.ca URL/,
    );
    await expect(
      fetchRaceTimingResults(
        'https://racetiming.ca/x',
        stubFetch({ 'https://racetiming.ca/': { status: 500, body: '' } }),
      ),
    ).rejects.toThrow(/HTTP 500/);
    await expect(
      fetchRaceResultResults(
        '1',
        stubFetch({ 'https://my.raceresult.com/1/results/config': { status: 404, body: '' } }),
      ),
    ).rejects.toThrow(/HTTP 404/);
    await expect(
      fetchRaceResultResults(
        '1',
        stubFetch({ 'https://my.raceresult.com/1/results/config': { body: '<html>' } }),
      ),
    ).rejects.toThrow(/non-JSON/);
  });
});

describe('helpers', () => {
  it('splits display names', () => {
    expect(splitDisplayName('ORANGE, Robert')).toEqual({ first: 'Robert', last: 'Orange' });
    expect(splitDisplayName("O'BRIEN-SMITH, Pat")).toEqual({ first: 'Pat', last: "O'Brien-Smith" });
    expect(splitDisplayName('Jane Q Public')).toEqual({ first: 'Jane Q', last: 'Public' });
    expect(splitDisplayName('Cher')).toEqual({ first: null, last: 'Cher' });
    expect(splitDisplayName('')).toEqual({ first: null, last: null });
    expect(splitDisplayName(', Solo')).toEqual({ first: 'Solo', last: null });
    expect(splitDisplayName('DOE,')).toEqual({ first: null, last: 'Doe' });
  });

  it('assignPlaces ranks by laps then time, using absolute times when elapsed is unknown', () => {
    const p = (
      bib: string,
      laps: [number | null, number | null][],
      status: NormalizedParticipant['status'] = 'finished',
    ) => ({
      bib,
      firstName: null,
      lastName: null,
      fullName: bib,
      team: null,
      status,
      finalPlace: null,
      totalTimeMs: null,
      laps: laps.map(([elapsedMs, passingAtMs], i) => ({
        lapNumber: i + 1,
        elapsedMs,
        passingAtMs,
      })),
    });
    const riders: NormalizedParticipant[] = [
      p('slow', [
        [null, 100],
        [null, 300],
      ]),
      p('fast', [
        [null, 90],
        [null, 250],
      ]),
      p('lapped', [[null, 95]]),
      p('noTime', [
        [null, null],
        [null, null],
      ]),
      p('dnf', [[10, null]], 'dnf'),
    ];
    assignPlaces(riders);
    expect(Object.fromEntries(riders.map((r) => [r.bib, r.finalPlace]))).toEqual({
      fast: 1,
      slow: 2,
      noTime: 3,
      lapped: 4,
      dnf: null,
    });
  });

  it('raceToPassings skips laps with no usable time', () => {
    const race: NormalizedRace = {
      externalRaceId: 'r',
      name: 'r',
      wave: null,
      expectedLaps: null,
      startAtMs: null,
      startSource: 'unknown',
      participants: [
        {
          bib: '1',
          firstName: null,
          lastName: null,
          fullName: '1',
          team: null,
          status: 'finished',
          finalPlace: null,
          totalTimeMs: null,
          laps: [
            { lapNumber: 1, elapsedMs: 1000, passingAtMs: null },
            { lapNumber: 2, elapsedMs: null, passingAtMs: null },
          ],
        },
      ],
    };
    expect(raceToPassings(race, 5)).toEqual([
      { participantId: '1', lapNumber: 1, passingAtMs: 1005 },
    ]);
  });
});
