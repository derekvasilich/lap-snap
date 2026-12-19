import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isYouthRace } from '../youth';
import { parseRaw } from './sources';
import {
  MAX_TABLE_ROWS,
  parseDelimited,
  parseResultsTable,
  parseTableTime,
  type TableUpload,
} from './table';

const webscorerCsv = readFileSync(
  new URL('../../fixtures/webscorer-xc-marathon.csv', import.meta.url),
  'utf8',
);

const upload = (rows: string[][]): TableUpload => ({
  fileName: 'results.csv',
  externalEventId: 'file-test',
  event: { name: 'XC Marathon', date: '2026-06-14', locationName: null, discipline: 'xc_mtb' },
  rows,
});

const csv = (text: string) => upload(parseDelimited(text));

describe('Webscorer download', () => {
  const results = parseResultsTable(upload(parseDelimited(webscorerCsv)));
  const everyone = results.races.flatMap((r) => r.participants);
  const rider = (bib: string) => everyone.find((p) => p.bib === bib)!;

  it('is recognized as Webscorer, with the event details the photographer gave', () => {
    expect(results.platform).toBe('webscorer');
    expect(results.externalEventId).toBe('file-test');
    expect(results.sourceUrl).toBeNull();
    expect(results.event).toMatchObject({ name: 'XC Marathon', date: '2026-06-14' });
  });

  it('keeps each rider once, although the file lists them in several blocks', () => {
    expect(new Set(everyone.map((p) => p.bib)).size).toBe(everyone.length);
    expect(everyone.filter((p) => p.status === 'finished')).toHaveLength(80);
  });

  it('drops the registered no-shows Webscorer files under "Default"', () => {
    expect(rider('300')).toBeUndefined();
    expect(results.races.every((r) => r.wave === 'XCMarathon MTB Sunday (~60k)')).toBe(true);
  });

  it('splits categories by gender, as Webscorer ranks them', () => {
    expect(results.races.map((r) => r.name).sort()).toEqual([
      '20-35 Open Men',
      '35-49 Open Men',
      '35-49 Open Women',
      '50-59 Open Men',
      '50-59 Open Women',
      '60+ Open Men',
      'Single Speed Men',
      'U 20 Open Men',
      'U 20 Open Women',
    ]);
    expect(isYouthRace('U 20 Open Men')).toBe(true);
  });

  it('turns lap times into time since the start', () => {
    const winner = rider('75');
    expect(winner).toMatchObject({ status: 'finished', finalPlace: 1, totalTimeMs: 5_254_900 });
    expect(winner.laps).toEqual([
      { lapNumber: 1, elapsedMs: 2_640_000, passingAtMs: null },
      { lapNumber: 2, elapsedMs: 5_254_900, passingAtMs: null },
    ]);
    const race = results.races.find((r) => r.name === '20-35 Open Men')!;
    expect(race).toMatchObject({ expectedLaps: 2, startAtMs: null, startSource: 'unknown' });
  });

  it('keeps the laps a DNF finished', () => {
    expect(rider('7')).toMatchObject({ status: 'dnf', finalPlace: null, totalTimeMs: null });
    expect(rider('7').laps).toHaveLength(1);
  });

  it('re-parses from the stored payload', () => {
    const stored = upload(parseDelimited(webscorerCsv));
    const raw = {
      platform: 'webscorer' as const,
      sourceUrl: 'file:results.xlsx',
      contentType: 'application/json' as const,
      body: JSON.stringify(stored),
    };
    expect(parseRaw(raw)).toEqual(parseResultsTable(stored));
    expect(parseRaw({ ...raw, platform: 'csv' }).platform).toBe('webscorer');
  });
});

describe('other results files', () => {
  it('reads running-total lap columns, full names and a status column', () => {
    const results = parseResultsTable(
      csv(
        [
          'Plate,Rider,Club,Cat,Lap 1,Lap 2,Lap 3,Total Time,Status',
          '12,"SMITH, Jane",Speedy CC,Cat A Women,10:00,20:30,31:00,31:00,',
          '14,Ann Lee,,Cat A Women,10:30,21:30,33:00,33:00,',
          '15,Bo Ray,,Cat A Women,11:00,23:00,,,DNF',
        ].join('\n'),
      ),
    );
    expect(results.platform).toBe('csv');
    const [race] = results.races;
    expect(race!.name).toBe('Cat A Women');
    expect(race!.wave).toBeNull();
    expect(race!.expectedLaps).toBe(3);
    const [jane, ann, bo] = race!.participants;
    expect(jane).toMatchObject({
      bib: '12',
      firstName: 'Jane',
      lastName: 'Smith',
      fullName: 'SMITH, Jane',
      team: 'Speedy CC',
      finalPlace: 1,
    });
    expect(jane!.laps.map((l) => l.elapsedMs)).toEqual([600_000, 1_230_000, 1_860_000]);
    expect(ann!.team).toBeNull();
    expect(bo).toMatchObject({ status: 'dnf', finalPlace: null });
    expect(bo!.laps.map((l) => l.elapsedMs)).toEqual([660_000, 1_380_000]);
  });

  it('uses the finish as the only crossing when there are no lap columns', () => {
    const results = parseResultsTable(
      csv(
        [
          'Bib\tFirst Name\tLast Name\tTime\tGender',
          '1\tAl\tOne\t1:02:03\tM',
          '2\tBea\tTwo\t0.05\tF',
          '3\tCy\tThree\tDNS\tM',
          '4\tDee\tFour\t\tX',
        ].join('\n'),
      ),
    );
    expect(results.races.map((r) => r.name)).toEqual(['Men', 'Women']);
    const [men, women] = results.races;
    expect(men!.expectedLaps).toBeNull();
    expect(men!.participants[0]!.laps).toEqual([
      { lapNumber: 1, elapsedMs: 3_723_000, passingAtMs: null },
    ]);
    expect(men!.participants[1]).toMatchObject({ bib: '3', status: 'dns', laps: [] });
    // A spreadsheet time cell is a fraction of a day.
    expect(women!.participants[0]!.totalTimeMs).toBe(4_320_000);
  });

  it('leaves gendered category names alone and tells same-named races apart', () => {
    const results = parseResultsTable(
      csv(
        [
          'Bib,Name,Category,Gender,Race,Time',
          '1,Al One,Cat B Men,M,30k,1:00:00',
          '2,Bo Two,Masters,M,30k,1:00:00',
          '3,Cy Three,Masters,M,60k,2:00:00',
          '4,Single,,F,,0:50:00',
        ].join('\n'),
      ),
    );
    expect(results.races.map((r) => r.name)).toEqual([
      'Cat B Men',
      'Masters Men (30k)',
      'Masters Men (60k)',
      'Women',
    ]);
    expect(results.races[3]!.participants[0]).toMatchObject({
      firstName: null,
      lastName: 'Single',
    });
  });

  it('names a file with no categories after its event', () => {
    const results = parseResultsTable(csv('Bib;Name;Time\n1;Al One;10:00\nnot-a-bib!;x;1\n2;;5\n'));
    expect(results.races).toHaveLength(1);
    expect(results.races[0]!.name).toBe('Results');
    expect(results.races[0]!.participants).toHaveLength(1);
  });

  it('explains files it cannot use', () => {
    expect(() => parseResultsTable(csv('Place,Time\n1,10:00'))).toThrow(/column headings/);
    expect(() => parseResultsTable(csv('Bib,Name,Time\n1,Al One,DNS'))).toThrow(/No finish/);
    const huge = upload(Array.from({ length: MAX_TABLE_ROWS + 1 }, () => ['']));
    expect(() => parseResultsTable(huge)).toThrow(/more than/);
  });
});

describe('parseTableTime', () => {
  it.each([
    ['1:43:03.7', 6_183_700],
    ['49:57', 2_997_000],
    ['0.5', 43_200_000],
    ['.25', 21_600_000],
    ['-', null],
    ['', null],
    [undefined, null],
  ])('%s → %s', (text, ms) => expect(parseTableTime(text)).toBe(ms));
});

describe('parseDelimited', () => {
  it('handles quotes, escaped quotes, line breaks in cells and CRLF', () => {
    expect(
      parseDelimited(String.fromCharCode(0xfeff) + 'a,"b,c","say ""hi""","two\nlines"\r\n1,2,3,4'),
    ).toEqual([
      ['a', 'b,c', 'say "hi"', 'two\nlines'],
      ['1', '2', '3', '4'],
    ]);
  });

  it('picks the separator the first line uses', () => {
    expect(parseDelimited('a\tb\n1\t2\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(parseDelimited('a;b')).toEqual([['a', 'b']]);
    expect(parseDelimited('')).toEqual([]);
  });
});
