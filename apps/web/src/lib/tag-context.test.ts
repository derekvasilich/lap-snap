import { describe, expect, it } from 'vitest';
import type { DerivedPassing } from '@lapsnap/core';
import { chooseRace, preferGalleryRaces, tagContextAt } from './gallery-photos';

const T0 = Date.UTC(2025, 9, 5, 15, 0, 0);
const passing = (lap: number, atMin: number, position: number, gap: number): DerivedPassing => ({
  participantId: 'r',
  lapNumber: lap,
  passingAtMs: T0 + atMin * 60_000,
  elapsedMs: atMin * 60_000,
  lapTimeMs: 8 * 60_000,
  position,
  gapToLeaderMs: gap,
  gapToAheadMs: null,
  groupNumber: position,
});
const laps = [passing(1, 8, 5, 12_000), passing(2, 16, 3, 9_500), passing(3, 24, 2, 4_000)];
const at = (min: number) => new Date(T0 + min * 60_000);
const start = new Date(T0);

describe('tagContextAt', () => {
  it('places a photo on the lap in progress with the last line position and gap', () => {
    expect(tagContextAt(laps, at(20), start, 3)).toEqual({
      lapNumber: 3,
      positionAtCapture: 3,
      gapToLeaderMs: 9_500,
      groupNumber: 3,
    });
  });

  it('knows the lap but not the position before the first line', () => {
    expect(tagContextAt(laps, at(4), start, 3)).toMatchObject({
      lapNumber: 1,
      positionAtCapture: null,
    });
  });

  it('has no lap before the start, after the finish, or without times', () => {
    const none = {
      lapNumber: null,
      positionAtCapture: null,
      gapToLeaderMs: null,
      groupNumber: null,
    };
    expect(tagContextAt(laps, at(-2), start, 3)).toEqual(none);
    expect(tagContextAt(laps, at(30), start, 3)).toEqual(none);
    expect(tagContextAt(laps, null, start, 3)).toEqual(none);
    expect(tagContextAt([], at(20), start, 3)).toEqual(none);
  });

  it('works without a known start or final lap', () => {
    expect(tagContextAt(laps, at(30), null, null)).toMatchObject({ lapNumber: 4 });
  });
});

describe('chooseRace', () => {
  const a = { name: 'A', startAt: new Date(T0) };
  const b = { name: 'B', startAt: new Date(T0 + 60 * 60_000) };
  const unknown = { name: 'U', startAt: null };

  it('picks the race that had most recently started', () => {
    expect(chooseRace([a, b], at(30)).name).toBe('A');
    expect(chooseRace([a, b], at(90)).name).toBe('B');
    expect(chooseRace([unknown, b, a], at(90)).name).toBe('B');
  });

  it('falls back to the first race', () => {
    expect(chooseRace([a, b], null).name).toBe('A');
    expect(chooseRace([a, b], at(-5)).name).toBe('A');
    expect(chooseRace([b], at(-5)).name).toBe('B');
  });
});

describe('preferGalleryRaces', () => {
  const wave3 = { raceId: 'cat-b' };
  const wave4 = { raceId: 'master-women' };
  it("keeps the gallery's races when a plate is reused, otherwise every candidate", () => {
    expect(preferGalleryRaces([wave4, wave3], new Set(['cat-b']))).toEqual([wave3]);
    expect(preferGalleryRaces([wave4, wave3], new Set())).toEqual([wave4, wave3]);
    // A rider from a wave the gallery doesn't list can still be tagged by hand.
    expect(preferGalleryRaces([wave4], new Set(['cat-b']))).toEqual([wave4]);
  });
});
