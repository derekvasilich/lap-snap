import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isYouthEvent, isYouthRace } from '../youth';
import type { FetchLike } from './http';
import { detectSource, fetchResults, parseRaw } from './sources';
import { fetchTimerAlResults, isTimerAlUrl, parseTimerAl, timerAlEventId } from './timeral';

const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), 'utf8');

const SCHOOLS = fixture('timeral-earl-of-march-2026.html');
const HILL_CLIMB = fixture('timeral-crank-the-shield-2026-1.html');
const TWILIGHT = fixture('timeral-twilight-2026-1.html');
const SOLSTICE = fixture('timeral-summer-solstice-2026.html');
const SCHOOLS_URL = 'http://www.timeral.info/Archive/H1-2026.html';
const TZ = 'America/Toronto';

const rider = (results: ReturnType<typeof parseTimerAl>, bib: string) =>
  results.races.flatMap((r) => r.participants).find((p) => p.bib === bib)!;
const race = (results: ReturnType<typeof parseTimerAl>, name: string) =>
  results.races.find((r) => r.name === name)!;
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

describe('Timer Al: lap races with recorded starts', () => {
  const results = parseTimerAl(SCHOOLS, { timeZone: TZ, sourceUrl: SCHOOLS_URL });

  it('reads the event from the page title and metadata', () => {
    expect(results).toMatchObject({
      platform: 'timeral',
      externalEventId: '/archive/h1-2026.html',
      sourceUrl: SCHOOLS_URL,
      event: {
        name: 'Test Cycling Club 14 High School Invitational',
        date: '2026-10-06',
        locationName: 'Wesley Clover Parks, Ottawa, ON',
        discipline: 'xc_mtb',
      },
    });
  });

  it('keeps every category and skips the school standings', () => {
    expect(results.races.map((r) => r.name)).toEqual([
      'Senior Men',
      'Senior Women',
      'Junior Boys',
      'Junior Girls',
      'Novice Boys',
      'Novice Girls',
      'Grade 8 Boys',
      'Grade 8 Girls',
      'Grade 7 Boys',
      'Grade 7 Girls',
    ]);
    // A school meet: "Senior Men" are minors too, which the event name tells us.
    expect(isYouthRace('Senior Men')).toBe(false);
    expect(isYouthEvent(results.event.name)).toBe(true);
  });

  it('uses the recorded start, with AM or PM taken from the schedule', () => {
    expect(race(results, 'Senior Men')).toMatchObject({
      wave: 'Start 12:53:53',
      startSource: 'recorded',
      expectedLaps: 3,
    });
    expect(iso(race(results, 'Senior Men').startAtMs)).toBe('2026-10-06T16:53:53.200Z');
    expect(iso(race(results, 'Grade 8 Boys').startAtMs)).toBe('2026-10-06T13:04:37.700Z');
  });

  it('reads each lap from its running total, past penalties and notes', () => {
    expect(rider(results, '285')).toMatchObject({
      fullName: 'Rowan Saddler',
      firstName: 'Rowan',
      lastName: 'Saddler',
      team: 'Test Cycling Club 7',
      status: 'finished',
      finalPlace: 1,
      totalTimeMs: 2_314_760,
    });
    expect(rider(results, '285').laps.map((l) => l.elapsedMs)).toEqual([
      734_130, 1_517_590, 2_314_760,
    ]);
    // "cramps" spans two columns; the lap after it is still lap 1.
    expect(rider(results, '306')).toMatchObject({ status: 'dnf', totalTimeMs: null });
    expect(rider(results, '306').laps.map((l) => l.elapsedMs)).toEqual([892_450]);
  });

  it('uses the finish as the crossing in one-lap races', () => {
    expect(race(results, 'Novice Boys').expectedLaps).toBe(1);
    expect(rider(results, '250')).toMatchObject({ status: 'dnf', laps: [] });
    expect(rider(results, '234')).toMatchObject({ status: 'dns', laps: [] });
  });
});

describe('Timer Al: riders with their own start clocks', () => {
  const results = parseTimerAl(HILL_CLIMB, { timeZone: TZ });

  it('skips team tables and the "Everyone" summary', () => {
    expect(results.races).toHaveLength(8);
    expect(results.races.map((r) => r.name)).not.toContain('Everyone');
    expect(results.externalEventId).toBe('Crank the Shield - Stage 1');
  });

  it('starts each race when most of its riders set off', () => {
    const under30 = race(results, 'Solo Under 30 years Men');
    expect(iso(under30.startAtMs)).toBe('2026-08-21T15:00:00.000Z');
    expect(under30.wave).toBe('Start 11:00:00');
    expect(rider(results, '90')).toMatchObject({ team: null, totalTimeMs: 4_323_810 });
  });

  it('times riders who started on their own from their own clock', () => {
    const women = race(results, 'Solo 50+ years Women');
    expect(iso(women.startAtMs)).toBe('2026-08-21T14:31:00.000Z');
    expect(iso(rider(results, '61').laps[0]!.passingAtMs)).toBe('2026-08-21T16:25:45.970Z');
    expect(rider(results, '12').laps[0]!.passingAtMs).toBeNull();
  });
});

describe('Timer Al: series night with a prologue loop', () => {
  const results = parseTimerAl(TWILIGHT, { timeZone: TZ });

  it('keeps riders in their own category, not the combined ones after it', () => {
    expect(results.races).toHaveLength(21);
    expect(results.races.map((r) => r.name)).not.toContain('Advanced Men');
  });

  it('reads 24-hour starts and leaves the prologue out of the laps', () => {
    expect(iso(race(results, 'Youth - Boys 7-8 years').startAtMs)).toBe('2026-05-13T22:02:54.600Z');
    expect(rider(results, '82').laps.map((l) => l.elapsedMs)).toEqual([774_740, 1_546_520]);
  });

  it('marks pulled riders, still ranked', () => {
    expect(rider(results, '72')).toMatchObject({
      status: 'pulled',
      finalPlace: 1,
      totalTimeMs: 1_527_170,
    });
  });
});

describe('Timer Al: 24-hour event', () => {
  const results = parseTimerAl(SOLSTICE, { timeZone: TZ, eventDate: '2026-06-20' });

  it('imports relay teams and solo riders', () => {
    expect(results.races.map((r) => [r.name, r.participants.length])).toEqual([
      ['Six to Ten Person Team', 114],
      ['Five Person Age Group Under 100 (Avg. U20)', 3],
      ['Solo Men Under 40', 14],
      ['Solo Men 40 - 49', 16],
    ]);
    expect(results.event).toMatchObject({
      name: '24 Hours of Summer Solstice 2026',
      date: '2026-06-20',
      discipline: null,
    });
  });

  it('works out the noon start from the first laps', () => {
    for (const race of results.races) {
      expect(race).toMatchObject({ startSource: 'scheduled', wave: 'Start 12:00:00' });
      expect(iso(race.startAtMs)).toBe('2026-06-20T16:00:00.000Z');
    }
  });

  it('names a team after itself and a solo rider after them', () => {
    expect(rider(results, '315')).toMatchObject({
      fullName: 'Test Cycling Club 109',
      firstName: null,
      lastName: null,
      team: null,
      finalPlace: 1,
      totalTimeMs: 88_953_000,
    });
    expect(rider(results, '315').laps).toHaveLength(31);
    expect(rider(results, '35')).toMatchObject({
      fullName: 'Morgan Gearwood',
      firstName: 'Morgan',
      team: 'Test Cycling Club 66',
      totalTimeMs: 82_323_000,
    });
  });

  it('counts a mechanical lap at its real length, and a team that never went out', () => {
    expect(rider(results, '289')).toMatchObject({ finalPlace: 27, totalTimeMs: 85_282_000 });
    expect(rider(results, '289').laps).toHaveLength(23);
    expect(rider(results, '217')).toMatchObject({ status: 'dns', laps: [], totalTimeMs: null });
  });

  it('copes with odd tables: no team column, no riders, no clock times', () => {
    const table = (caption: string, header: string, rows: string) =>
      `<table class="rr"><caption>${caption}</caption><tr>${header}</tr>${rows}</table>`;
    const heading = '<th>Rank</th><th>Plate</th><th>Team</th><th>Elapsed</th>';
    const html = [
      table('Odd', '<th>Rank</th><th>Plate</th><th>Elapsed</th>', ''),
      table('Empty', heading, '<tr><td colspan="4">No teams / results</td></tr>'),
      table(
        'Solo Open',
        heading,
        '<tr><td>1</td><td>5</td><td><b>Al One</b></td><td>1:00:00</td>' +
          '<td title="finish: later">10:00</td><td title="finish: 1:00 PM">oops</td></tr>',
      ),
    ].join('');
    const results = parseTimerAl(html, { eventDate: '2026-06-20' });
    expect(results.races.map((r) => r.name)).toEqual(['Solo Open']);
    expect(results.races[0]).toMatchObject({ startAtMs: null, startSource: 'unknown', wave: null });
    expect(results.races[0]!.participants[0]!.laps).toHaveLength(1);
  });

  it('needs the date from the photographer before it has a start', () => {
    const undated = parseTimerAl(SOLSTICE, { timeZone: TZ });
    expect(undated.event.date).toBeNull();
    expect(undated.races[0]).toMatchObject({ startAtMs: null, startSource: 'unknown' });
  });
});

describe('Timer Al: unusual pages', () => {
  const page = (info: string, rows: string, head = '') => `
    <html><head>${head}<title>Club Race Official Results</title></head><body>
    <table class="rr"><caption>Open</caption><thead>
    <tr><td colspan="4" class="rrInfo">${info}</td></tr>
    <tr><th>Place</th><th>Plate</th><th>Name</th><th>Time</th></tr></thead>
    <tbody>${rows}</tbody></table></body></html>`;
  const finisher = '<tr><td>1</td><td>7</td><td>Al One</td><td>30:00</td></tr>';

  it('has no start or date to offer without metadata', () => {
    const results = parseTimerAl(page('Start, Actual: 9:00:00.0', finisher));
    expect(results.event).toMatchObject({ name: 'Club Race', date: null, discipline: null });
    expect(results.races[0]).toMatchObject({ startAtMs: null, startSource: 'unknown' });
    expect(results.races[0]!.participants[0]).toMatchObject({ firstName: 'Al', lastName: 'One' });
  });

  it('guesses AM/PM without a schedule and trusts the schedule alone less', () => {
    const head =
      '<meta name = "subject-datetime" content="2026-07-01" /><meta name = "description" content="Mountain bike race" />';
    const evening = parseTimerAl(page('Start, Actual: 6:30:00.0', finisher, head));
    expect(iso(evening.races[0]!.startAtMs)).toBe('2026-07-01T22:30:00.000Z');
    expect(evening.event.discipline).toBe('xc_mtb');
    const midnight = parseTimerAl(page('Start, Actual: 0:15:00.0', finisher, head));
    expect(iso(midnight.races[0]!.startAtMs)).toBe('2026-07-01T04:15:00.000Z');
    const scheduled = parseTimerAl(
      page('Start, Scheduled: 9:00 AM Actual: 9:00:00.0', finisher, head),
    );
    expect(scheduled.races[0]).toMatchObject({ startSource: 'scheduled', wave: 'Start 09:00:00' });
  });

  it('reads other statuses and skips rows that are not riders', () => {
    const rows = [
      '<tr><td>DSQ</td><td>8</td><td><b>Bo Two</b></td><td>31:00</td></tr>',
      '<tr><td>?</td><td>9</td><td><b>Cy Three</b></td><td></td></tr>',
      '<tr><td>2</td><td>!</td><td>x</td><td>1:00</td></tr>',
      '<tr><td>3</td><td>10</td><td></td><td>1:00</td></tr>',
    ].join('');
    const results = parseTimerAl(page('', finisher + rows));
    expect(results.races[0]!.participants.map((p) => [p.bib, p.status])).toEqual([
      ['7', 'finished'],
      ['8', 'dsq'],
      ['9', 'unknown'],
    ]);
  });

  it('explains pages with nothing to import', () => {
    expect(() => parseTimerAl('<html><title>Relay</title></html>')).toThrow(/No results/);
    expect(() =>
      parseTimerAl(page('', '<tr><td>DNS</td><td>7</td><td>Al One</td><td></td></tr>')),
    ).toThrow(/No results/);
  });
});

describe('Timer Al links', () => {
  it('recognizes Timer Al links', () => {
    expect(isTimerAlUrl(SCHOOLS_URL)).toBe(true);
    expect(isTimerAlUrl('https://timeral.ca/Archive/B1-2026.html')).toBe(true);
    expect(isTimerAlUrl('https://example.com/results.html')).toBe(false);
    expect(isTimerAlUrl('not a url')).toBe(false);
    expect(detectSource(SCHOOLS_URL)).toBe('timeral');
    expect(timerAlEventId('https://www.TimerAl.info/Archive/H1-2026.html')).toBe(
      '/archive/h1-2026.html',
    );
  });

  it("passes the photographer's date through fetching and re-parsing", async () => {
    const url = 'http://www.timeral.info/Archive/SummerSolstice2026.html';
    const fetchImpl: FetchLike = async () => ({
      ok: true,
      status: 200,
      text: async () => SOLSTICE,
    });
    const options = { fetchImpl, timeZone: TZ, eventDate: '2026-06-20' };
    const { results, raw } = await fetchResults(url, options);
    expect(iso(results.races[0]!.startAtMs)).toBe('2026-06-20T16:00:00.000Z');
    expect(parseRaw(raw, { timeZone: TZ, eventDate: '2026-06-20' })).toEqual(results);
  });

  it('fetches, and re-parses the stored page', async () => {
    const fetchImpl: FetchLike = async () => ({ ok: true, status: 200, text: async () => SCHOOLS });
    const { results, raw } = await fetchResults(SCHOOLS_URL, { fetchImpl, timeZone: TZ });
    expect(raw).toMatchObject({ platform: 'timeral', contentType: 'text/html' });
    expect(parseRaw(raw, { timeZone: TZ })).toEqual(results);
    const failing: FetchLike = async () => ({ ok: false, status: 404, text: async () => '' });
    await expect(fetchTimerAlResults(SCHOOLS_URL, failing)).rejects.toThrow(/HTTP 404/);
  });
});
