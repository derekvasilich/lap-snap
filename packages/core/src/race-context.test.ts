import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  deriveRaceContext,
  detectRaceMoments,
  expectedSpotPassingMs,
  RaceDataError,
  riderStateAt,
  type DerivedPassing,
  type PassingInput,
} from './race-context';

const START = Date.UTC(2027, 4, 16, 15, 0, 0); // 11:00 EDT
const s = (seconds: number) => START + seconds * 1000;

/** Small XCO race: A leads lap 1, B takes over on lap 2 and wins; C is lapped. */
const passings: PassingInput[] = [
  { participantId: 'A', lapNumber: 1, passingAtMs: s(600) },
  { participantId: 'B', lapNumber: 1, passingAtMs: s(600.5) },
  { participantId: 'C', lapNumber: 1, passingAtMs: s(900) },
  { participantId: 'B', lapNumber: 2, passingAtMs: s(1190) },
  { participantId: 'A', lapNumber: 2, passingAtMs: s(1215) },
  { participantId: 'B', lapNumber: 3, passingAtMs: s(1780) },
  { participantId: 'C', lapNumber: 2, passingAtMs: s(1800) },
  { participantId: 'A', lapNumber: 3, passingAtMs: s(1830) },
];

const find = (d: DerivedPassing[], id: string, lap: number) =>
  d.find((p) => p.participantId === id && p.lapNumber === lap)!;

describe('deriveRaceContext', () => {
  const derived = deriveRaceContext(passings, { startAtMs: START });

  it('computes positions, gaps and lap times per lap line', () => {
    expect(find(derived, 'A', 1)).toMatchObject({
      position: 1,
      gapToLeaderMs: 0,
      gapToAheadMs: null,
      lapTimeMs: 600_000,
      elapsedMs: 600_000,
    });
    expect(find(derived, 'B', 1)).toMatchObject({
      position: 2,
      gapToLeaderMs: 500,
      gapToAheadMs: 500,
    });
    expect(find(derived, 'B', 2)).toMatchObject({ position: 1, lapTimeMs: 589_500 });
    expect(find(derived, 'A', 2)).toMatchObject({ position: 2, gapToLeaderMs: 25_000 });
  });

  it('groups riders within the gap threshold', () => {
    expect(find(derived, 'A', 1).groupNumber).toBe(1);
    expect(find(derived, 'B', 1).groupNumber).toBe(1); // 0.5s back: same group
    expect(find(derived, 'C', 1).groupNumber).toBe(2);
  });

  it('keys lapped riders on their own lap count', () => {
    // C completes their lap 2 after B has finished lap 3, but is ranked against lap-2 crossings.
    expect(find(derived, 'C', 2)).toMatchObject({ position: 3, gapToLeaderMs: 610_000 });
  });

  it('shares a position on identical crossing times', () => {
    const tie = deriveRaceContext(
      [
        { participantId: 'X', lapNumber: 1, passingAtMs: s(100) },
        { participantId: 'Y', lapNumber: 1, passingAtMs: s(100) },
        { participantId: 'Z', lapNumber: 1, passingAtMs: s(101) },
      ],
      { startAtMs: START },
    );
    expect(tie.map((p) => p.position)).toEqual([1, 1, 3]);
  });

  it('leaves elapsed and lap-1 lap time unknown without a start time', () => {
    const d = deriveRaceContext(passings, { startAtMs: null });
    expect(find(d, 'A', 1)).toMatchObject({ elapsedMs: null, lapTimeMs: null });
    expect(find(d, 'A', 2).lapTimeMs).toBe(615_000);
  });

  it('leaves lap time unknown when the previous lap is missing', () => {
    const d = deriveRaceContext([{ participantId: 'A', lapNumber: 3, passingAtMs: s(1800) }], {
      startAtMs: START,
    });
    expect(d[0]!.lapTimeMs).toBeNull();
  });

  it.each([
    [[{ participantId: 'A', lapNumber: 0, passingAtMs: s(1) }], /invalid lap number/],
    [
      [
        { participantId: 'A', lapNumber: 1, passingAtMs: s(1) },
        { participantId: 'A', lapNumber: 1, passingAtMs: s(2) },
      ],
      /duplicate/,
    ],
    [
      [
        { participantId: 'A', lapNumber: 1, passingAtMs: s(10) },
        { participantId: 'A', lapNumber: 2, passingAtMs: s(5) },
      ],
      /not after/,
    ],
  ])('rejects inconsistent timing data', (bad, message) => {
    expect(() => deriveRaceContext(bad, { startAtMs: START })).toThrow(RaceDataError);
    expect(() => deriveRaceContext(bad, { startAtMs: START })).toThrow(message);
  });
});

describe('riderStateAt', () => {
  const derived = deriveRaceContext(passings, { startAtMs: START });
  const riderA = derived.filter((p) => p.participantId === 'A');

  it('is on lap 1 with no position before the first passing', () => {
    expect(riderStateAt(riderA, s(300), 3)).toEqual({
      lapNumber: 1,
      lastCompletedLap: 0,
      position: null,
      gapToLeaderMs: null,
      groupNumber: null,
      finished: false,
    });
  });

  it('reports the current lap and the position at the last line', () => {
    expect(riderStateAt(riderA, s(1000), 3)).toMatchObject({
      lapNumber: 2,
      position: 1,
      finished: false,
    });
    expect(riderStateAt(riderA, s(1500), 3)).toMatchObject({
      lapNumber: 3,
      position: 2,
      gapToLeaderMs: 25_000,
    });
  });

  it('marks the rider finished after the final lap', () => {
    expect(riderStateAt(riderA, s(2000), 3).finished).toBe(true);
    expect(riderStateAt(riderA, s(2000)).finished).toBe(false);
  });
});

describe('expectedSpotPassingMs', () => {
  const derived = deriveRaceContext(passings, { startAtMs: START });
  const riderB = derived.filter((p) => p.participantId === 'B');

  it('places a spot a fraction of the way around the lap', () => {
    // Lap 2 for B: from 600.5s to 1190s (589.5s lap). Spot 40% around → 600.5 + 235.8
    expect(expectedSpotPassingMs(riderB, 2, 0.4, START)).toBe(s(600.5) + 235_800);
    expect(expectedSpotPassingMs(riderB, 1, 0.5, START)).toBe(s(300.25));
  });

  it("estimates an unfinished lap from the rider's previous lap time", () => {
    const riderC = derived.filter((p) => p.participantId === 'C');
    expect(expectedSpotPassingMs(riderC, 3, 0.5, START)).toBe(s(1800) + 450_000);
  });

  it('returns null without enough data', () => {
    const noStart = deriveRaceContext([{ participantId: 'A', lapNumber: 1, passingAtMs: s(600) }], {
      startAtMs: null,
    });
    expect(expectedSpotPassingMs(noStart, 2, 0.5, null)).toBeNull(); // lap start known, no lap time
    expect(expectedSpotPassingMs(riderB, 1, 0.5, null)).toBeNull();
    expect(expectedSpotPassingMs(riderB, 6, 0.5, START)).toBeNull();
    expect(expectedSpotPassingMs([], 2, 0.5, START)).toBeNull();
  });

  it('rejects fractions outside 0..1', () => {
    expect(() => expectedSpotPassingMs(riderB, 2, 1.5, START)).toThrow(RangeError);
    expect(() => expectedSpotPassingMs(riderB, 2, -0.1, START)).toThrow(RangeError);
  });
});

describe('detectRaceMoments', () => {
  it('labels holeshot, lead change, winning move, bell lap and finish', () => {
    const moments = detectRaceMoments(deriveRaceContext(passings, { startAtMs: START }));
    expect(moments.map((m) => [m.type, m.lapNumber, m.participantId])).toEqual([
      ['holeshot', 1, 'A'],
      ['lead_change', 2, 'B'],
      ['winning_move', 2, 'B'],
      ['bell_lap', 3, 'B'],
      ['finish', 3, 'B'],
    ]);
    expect(moments.find((m) => m.type === 'bell_lap')).toMatchObject({
      startsAtMs: s(1190),
      endsAtMs: s(1780),
    });
  });

  it('puts the winning move on lap 1 for a wire-to-wire win, and skips the bell for one-lap races', () => {
    const oneLap = detectRaceMoments(
      deriveRaceContext([{ participantId: 'A', lapNumber: 1, passingAtMs: s(60) }], {
        startAtMs: START,
      }),
    );
    expect(oneLap.map((m) => m.type)).toEqual(['holeshot', 'winning_move', 'finish']);
  });

  it('skips the holeshot when timing data has no lap 1', () => {
    const lateData = detectRaceMoments(
      deriveRaceContext(
        [
          { participantId: 'A', lapNumber: 2, passingAtMs: s(1200) },
          { participantId: 'A', lapNumber: 3, passingAtMs: s(1800) },
        ],
        { startAtMs: START },
      ),
    );
    expect(lateData.map((m) => m.type)).toEqual(['winning_move', 'bell_lap', 'finish']);
  });

  it('returns nothing for an empty race', () => {
    expect(detectRaceMoments([])).toEqual([]);
  });
});

/** Random races: riders with random lap times; some drop out early (DNF / pulled). */
const raceArb = fc
  .record({
    riders: fc.integer({ min: 1, max: 12 }),
    laps: fc.integer({ min: 1, max: 8 }),
  })
  .chain(({ riders, laps }) =>
    fc.array(
      fc.record({
        lapTimesMs: fc.array(fc.integer({ min: 30_000, max: 900_000 }), {
          minLength: laps,
          maxLength: laps,
        }),
        lapsCompleted: fc.integer({ min: 1, max: laps }),
      }),
      { minLength: riders, maxLength: riders },
    ),
  )
  .map((riders) =>
    riders.flatMap((r, i) => {
      let t = START;
      return r.lapTimesMs.slice(0, r.lapsCompleted).map((lapMs, lap) => {
        t += lapMs;
        return { participantId: `r${i}`, lapNumber: lap + 1, passingAtMs: t };
      });
    }),
  );

describe('race-context properties', () => {
  it('position = 1 + riders strictly ahead at that lap line; leader gap is 0; gaps never negative', () => {
    fc.assert(
      fc.property(raceArb, (input) => {
        const derived = deriveRaceContext(input, { startAtMs: START });
        expect(derived).toHaveLength(input.length);
        for (const p of derived) {
          const ahead = derived.filter(
            (q) => q.lapNumber === p.lapNumber && q.passingAtMs < p.passingAtMs,
          ).length;
          expect(p.position).toBe(ahead + 1);
          expect(p.gapToLeaderMs).toBeGreaterThanOrEqual(0);
          if (p.position === 1) expect(p.gapToLeaderMs).toBe(0);
          if (p.gapToAheadMs !== null) expect(p.gapToAheadMs).toBeGreaterThanOrEqual(0);
        }
      }),
    );
  });

  it("lap times sum to each rider's elapsed time", () => {
    fc.assert(
      fc.property(raceArb, (input) => {
        const derived = deriveRaceContext(input, { startAtMs: START });
        const riders = new Set(derived.map((p) => p.participantId));
        for (const id of riders) {
          const mine = derived
            .filter((p) => p.participantId === id)
            .sort((a, b) => a.lapNumber - b.lapNumber);
          const sum = mine.reduce((acc, p) => acc + p.lapTimeMs!, 0);
          expect(sum).toBe(mine.at(-1)!.elapsedMs);
        }
      }),
    );
  });

  it('groups start at 1 and never decrease along a lap line', () => {
    fc.assert(
      fc.property(raceArb, (input) => {
        const derived = deriveRaceContext(input, { startAtMs: START });
        const lapNumbers = new Set(derived.map((p) => p.lapNumber));
        for (const lap of lapNumbers) {
          const line = derived.filter((p) => p.lapNumber === lap);
          expect(line[0]!.groupNumber).toBe(1);
          line.forEach((p, i) => {
            if (i > 0) expect(p.groupNumber).toBeGreaterThanOrEqual(line[i - 1]!.groupNumber);
          });
        }
      }),
    );
  });

  it('the finish moment is always the first rider across the highest lap line', () => {
    fc.assert(
      fc.property(raceArb, (input) => {
        const derived = deriveRaceContext(input, { startAtMs: START });
        const finish = detectRaceMoments(derived).find((m) => m.type === 'finish')!;
        const maxLap = Math.max(...derived.map((p) => p.lapNumber));
        expect(finish.lapNumber).toBe(maxLap);
        const winner = derived.find(
          (p) => p.participantId === finish.participantId && p.lapNumber === maxLap,
        )!;
        expect(winner.position).toBe(1);
      }),
    );
  });
});
