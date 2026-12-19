import { describe, expect, it } from 'vitest';
import { FINISH_LEEWAY_MS, sortOffLapPhotos } from './data';

const START = new Date(Date.UTC(2026, 9, 25, 14, 30)); // 10:30 a.m. in Toronto
const FINISH = new Date(START.getTime() + 45 * 60_000); // the rider's own last lap
const at = (minutes: number | null, id = `p${minutes}`) => ({
  id,
  capturedAt: minutes === null ? null : new Date(START.getTime() + minutes * 60_000),
});
const ids = (photos: { id: string }[]) => photos.map((p) => p.id);

describe('sortOffLapPhotos', () => {
  it('splits photos off the laps into before the start, after the finish, and the rest', () => {
    const sorted = sortOffLapPhotos(
      [at(50), at(-2), at(null, 'no-time'), at(-20), at(20), at(90)],
      START,
      FINISH,
    );
    expect(ids(sorted.beforeStart)).toEqual(['p-20', 'p-2']); // warm-up, then the start grid
    expect(ids(sorted.afterFinish)).toEqual(['p50', 'p90']);
    // Mid-race without a lap (the tagger couldn't place it) and no capture time at all.
    expect(ids(sorted.fromTheRace)).toEqual(['p20', 'no-time']);
  });

  it('keeps a shot right on the finish line out of "after the finish"', () => {
    const onTheLine = { id: 'line', capturedAt: new Date(FINISH.getTime() + FINISH_LEEWAY_MS) };
    const justAfter = {
      id: 'after',
      capturedAt: new Date(FINISH.getTime() + FINISH_LEEWAY_MS + 1),
    };
    const sorted = sortOffLapPhotos([onTheLine, justAfter], START, FINISH);
    expect(ids(sorted.fromTheRace)).toEqual(['line']);
    expect(ids(sorted.afterFinish)).toEqual(['after']);
  });

  it('puts everything in "Photos from the race" when the race has no clock times', () => {
    const sorted = sortOffLapPhotos([at(-20), at(90), at(null, 'no-time')], null, null);
    expect(sorted.beforeStart).toEqual([]);
    expect(sorted.afterFinish).toEqual([]);
    expect(ids(sorted.fromTheRace)).toEqual(['p-20', 'p90', 'no-time']);
  });

  it("uses the rider's own finish, so a pulled rider's later photos are after their finish", () => {
    const pulledAt = new Date(START.getTime() + 25 * 60_000);
    const sorted = sortOffLapPhotos([at(30), at(10)], START, pulledAt);
    expect(ids(sorted.afterFinish)).toEqual(['p30']);
    expect(ids(sorted.fromTheRace)).toEqual(['p10']);
  });

  it('knows the start without a finish (a rider with no timing lines)', () => {
    const sorted = sortOffLapPhotos([at(-5), at(60)], START, null);
    expect(ids(sorted.beforeStart)).toEqual(['p-5']);
    expect(ids(sorted.fromTheRace)).toEqual(['p60']);
  });
});
