import { describe, expect, it } from 'vitest';
import {
  resultsLinkLabel,
  describeClockOffset,
  formatCaptureTime,
  formatStartTime,
  disciplineLabel,
  formatDuration,
  formatEventDate,
  formatGap,
  formatMegabytes,
  formatPrice,
  ordinal,
  resultLabel,
} from './format';

describe('formatDuration', () => {
  it.each([
    [3_203_495, '53:23.4'],
    [3_723_000, '1:02:03.0'],
    [59_999, '0:59.9'],
    [-1_500, '-0:01.5'],
    [null, '—'],
    [undefined, '—'],
  ])('%s → %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});

describe('formatGap', () => {
  it.each([
    [0, 'Leader'],
    [12_345, '+12.3'],
    [64_000, '+1:04.0'],
    [null, '—'],
  ])('%s → %s', (ms, text) => {
    expect(formatGap(ms)).toBe(text);
  });
});

describe('ordinal', () => {
  it.each([
    [1, '1st'],
    [2, '2nd'],
    [3, '3rd'],
    [4, '4th'],
    [11, '11th'],
    [12, '12th'],
    [13, '13th'],
    [21, '21st'],
    [22, '22nd'],
    [112, '112th'],
    [null, '—'],
  ])('%s → %s', (n, text) => {
    expect(ordinal(n)).toBe(text);
  });
});

describe('resultLabel', () => {
  it('shows place for finishers and status for everyone else', () => {
    expect(resultLabel({ status: 'finished', finalPlace: 3, lapsCompleted: 6 })).toBe('3rd');
    expect(resultLabel({ status: 'dnf', finalPlace: null, lapsCompleted: 2 })).toBe('DNF');
    expect(resultLabel({ status: 'dns', finalPlace: null, lapsCompleted: 0 })).toBe('DNS');
    expect(resultLabel({ status: 'unknown', finalPlace: null, lapsCompleted: 0 })).toBe('—');
    expect(resultLabel({ status: 'finished', finalPlace: null, lapsCompleted: 0 })).toBe('—');
    expect(resultLabel({ status: 'mystery', finalPlace: null, lapsCompleted: 0 })).toBe('MYSTERY');
  });

  it('shows laps down for pulled riders', () => {
    expect(resultLabel({ status: 'pulled', finalPlace: 14, lapsCompleted: 4, leaderLaps: 6 })).toBe(
      '14th · Pulled (−2 laps)',
    );
    expect(
      resultLabel({ status: 'pulled', finalPlace: null, lapsCompleted: 5, leaderLaps: 6 }),
    ).toBe('Pulled (−1 lap)');
    expect(resultLabel({ status: 'pulled', finalPlace: null, lapsCompleted: null })).toBe('Pulled');
  });
});

describe('dates, prices, disciplines', () => {
  it('formats calendar dates without shifting the day', () => {
    expect(formatEventDate('2025-10-05')).toBe('Sun, Oct 5, 2025');
  });
  it('formats prices', () => {
    expect(formatPrice(1099)).toBe('$10.99');
    expect(formatMegabytes(187_400_000)).toBe('187 MB');
    expect(formatMegabytes(950_000)).toBe('0.9 MB');
  });
  it('labels disciplines', () => {
    expect(disciplineLabel('cx')).toBe('Cyclocross');
    expect(disciplineLabel(null)).toBe('Cycling');
    expect(disciplineLabel('unicycle')).toBe('Cycling');
  });
});

describe('formatCaptureTime', () => {
  it('shows the time of day in the event time zone', () => {
    const at = new Date(Date.UTC(2025, 9, 5, 14, 12, 33, 450));
    expect(formatCaptureTime(at)).toBe('10:12:33');
    expect(formatCaptureTime(at, 'America/Vancouver')).toBe('07:12:33');
    expect(formatCaptureTime(null)).toBe('No capture time');
  });
});

describe('describeClockOffset', () => {
  it('says how far off and which way the camera clock was', () => {
    expect(describeClockOffset(3_620_000)).toBe('1:00:20 slow');
    expect(describeClockOffset(-45_000)).toBe('0:45 fast');
    expect(describeClockOffset(-754_000)).toBe('12:34 fast');
    expect(describeClockOffset(200)).toBe('Correct');
    expect(describeClockOffset(null)).toBe('Not solved yet');
  });
});

describe('formatStartTime', () => {
  it('shows the clock time of the start in the event time zone', () => {
    const start = new Date(Date.UTC(2026, 9, 25, 14, 30));
    expect(formatStartTime(start)).toBe('10:30 a.m.');
    expect(formatStartTime(start, 'America/Vancouver')).toBe('7:30 a.m.');
  });
});

describe('resultsLinkLabel', () => {
  it.each([
    ['https://zone4.ca/race/2025-10-05/31a1c7c6/results', 'Official results by Zone4'],
    ['https://racetiming.ca/rr4eventpage.php?EventId=2640', 'Official results by racetiming.ca'],
    ['https://my.raceresult.com/431200/', 'Official results by RaceResult'],
    ['http://www.timeral.info/Archive/H1-2026.html', 'Official results by Timer Al'],
    ['https://www.TimerAl.ca/Archive/B1-2026.html', 'Official results by Timer Al'],
    ['https://www.results.crossmgr.com/2026/race.html', 'Official results'],
    ['https://notzone4.ca/results', 'Official results'],
    ['not a url', 'Official results'],
  ])('%s → %s', (url, label) => expect(resultsLinkLabel(url)).toBe(label));
});
