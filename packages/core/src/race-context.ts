/**
 * Race context: derive per-passing metrics from raw timing data.
 *
 * Works for any lap-based race (CX, XC, XCC, crit, track) and for any sport with repeated
 * passings of a timing line. Lap numbers are per rider: a lapped rider's "lap 5" happens later
 * than the leader's lap 5, and every computation keys on the rider's own passing history.
 *
 * Position definition: when a rider completes lap L at time t, their position is
 *   1 + (number of riders who completed lap L strictly before t).
 * Anyone on more laps at that moment must have completed lap L earlier, so this matches the
 * real race order, including lapped riders. Riders crossing at the identical millisecond share
 * a position (competition ranking: 1, 2, 2, 4).
 */

export interface PassingInput {
  participantId: string;
  /** 1-based lap number completed at this passing. */
  lapNumber: number;
  /** Epoch milliseconds (UTC). */
  passingAtMs: number;
}

export interface RaceContextOptions {
  /** Race (wave) start, epoch ms. When null, elapsed time and lap-1 lap time are unknown. */
  startAtMs: number | null;
  /** Riders within this gap of the rider ahead at the line are in the same group. Default 1000. */
  groupGapMs?: number;
}

export interface DerivedPassing extends PassingInput {
  elapsedMs: number | null;
  lapTimeMs: number | null;
  position: number;
  gapToLeaderMs: number;
  gapToAheadMs: number | null;
  /** 1-based group index at this lap line (1 = front group). */
  groupNumber: number;
}

export const DEFAULT_GROUP_GAP_MS = 1_000;

export class RaceDataError extends Error {
  override name = 'RaceDataError';
}

function byTimeThenId(a: PassingInput, b: PassingInput): number {
  return a.passingAtMs - b.passingAtMs || a.participantId.localeCompare(b.participantId);
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
}

function validate(passings: readonly PassingInput[]): void {
  for (const [participantId, list] of groupBy(passings, (p) => p.participantId)) {
    const sorted = [...list].sort((a, b) => a.lapNumber - b.lapNumber);
    for (let i = 0; i < sorted.length; i++) {
      const cur = sorted[i]!;
      if (!Number.isInteger(cur.lapNumber) || cur.lapNumber < 1) {
        throw new RaceDataError(
          `Participant ${participantId}: invalid lap number ${cur.lapNumber}`,
        );
      }
      const prev = sorted[i - 1];
      if (prev && prev.lapNumber === cur.lapNumber) {
        throw new RaceDataError(
          `Participant ${participantId}: duplicate passing for lap ${cur.lapNumber}`,
        );
      }
      if (prev && cur.passingAtMs <= prev.passingAtMs) {
        throw new RaceDataError(
          `Participant ${participantId}: lap ${cur.lapNumber} is not after lap ${prev.lapNumber}`,
        );
      }
    }
  }
}

export function deriveRaceContext(
  passings: readonly PassingInput[],
  options: RaceContextOptions,
): DerivedPassing[] {
  validate(passings);
  const groupGapMs = options.groupGapMs ?? DEFAULT_GROUP_GAP_MS;
  const { startAtMs } = options;

  // Per-rider metrics: elapsed and lap time.
  const lapTimes = new Map<PassingInput, { elapsedMs: number | null; lapTimeMs: number | null }>();
  for (const list of groupBy(passings, (p) => p.participantId).values()) {
    const byLap = new Map(list.map((p) => [p.lapNumber, p]));
    for (const p of list) {
      const prevPassing = byLap.get(p.lapNumber - 1);
      let lapTimeMs: number | null = null;
      if (prevPassing) lapTimeMs = p.passingAtMs - prevPassing.passingAtMs;
      else if (p.lapNumber === 1 && startAtMs !== null) lapTimeMs = p.passingAtMs - startAtMs;
      lapTimes.set(p, {
        elapsedMs: startAtMs === null ? null : p.passingAtMs - startAtMs,
        lapTimeMs,
      });
    }
  }

  // Per-lap-line metrics: position, gaps, groups.
  const result: DerivedPassing[] = [];
  for (const list of groupBy(passings, (p) => p.lapNumber).values()) {
    const sorted = [...list].sort(byTimeThenId);
    const leaderAt = sorted[0]!.passingAtMs;
    let position = 1;
    let groupNumber = 1;
    sorted.forEach((p, i) => {
      const prev = sorted[i - 1];
      if (prev) {
        if (p.passingAtMs !== prev.passingAtMs) position = i + 1;
        if (p.passingAtMs - prev.passingAtMs > groupGapMs) groupNumber += 1;
      }
      result.push({
        ...p,
        ...lapTimes.get(p)!,
        position,
        gapToLeaderMs: p.passingAtMs - leaderAt,
        gapToAheadMs: prev ? p.passingAtMs - prev.passingAtMs : null,
        groupNumber,
      });
    });
  }

  return result.sort((a, b) => a.lapNumber - b.lapNumber || byTimeThenId(a, b));
}

export interface RiderState {
  /** The lap the rider is currently riding (1-based). Equals lastCompletedLap + 1. */
  lapNumber: number;
  lastCompletedLap: number;
  /** Position / gap at the most recent lap line, or null before the first passing. */
  position: number | null;
  gapToLeaderMs: number | null;
  groupNumber: number | null;
  finished: boolean;
}

/**
 * Where was a rider in the race at time t? Used to place a photo in the race:
 * "Lap 3 of 6 · 4th place · +12s to leader".
 *
 * `riderPassings` are one rider's derived passings (any order). `finalLap` is the number of
 * laps this rider was required to complete, if known.
 */
export function riderStateAt(
  riderPassings: readonly DerivedPassing[],
  atMs: number,
  finalLap?: number,
): RiderState {
  const completed = riderPassings
    .filter((p) => p.passingAtMs <= atMs)
    .sort((a, b) => a.lapNumber - b.lapNumber);
  const last = completed.at(-1);
  const lastCompletedLap = last?.lapNumber ?? 0;
  return {
    lapNumber: lastCompletedLap + 1,
    lastCompletedLap,
    position: last?.position ?? null,
    gapToLeaderMs: last?.gapToLeaderMs ?? null,
    groupNumber: last?.groupNumber ?? null,
    finished: finalLap !== undefined && lastCompletedLap >= finalLap,
  };
}

/**
 * When should a rider pass a photo spot on a given lap? The spot sits `spotLagFraction`
 * (0..1) of the way around the lap from the timing line. Uses the rider's actual lap time for
 * that lap when known, otherwise their previous lap time as an estimate.
 * Returns null when there isn't enough data.
 */
export function expectedSpotPassingMs(
  riderPassings: readonly DerivedPassing[],
  lapNumber: number,
  spotLagFraction: number,
  startAtMs: number | null,
): number | null {
  if (spotLagFraction < 0 || spotLagFraction > 1) {
    throw new RangeError(`spotLagFraction must be between 0 and 1, got ${spotLagFraction}`);
  }
  const byLap = new Map(riderPassings.map((p) => [p.lapNumber, p]));
  const lapStartMs = lapNumber === 1 ? startAtMs : (byLap.get(lapNumber - 1)?.passingAtMs ?? null);
  if (lapStartMs === null) return null;
  const lapTimeMs = byLap.get(lapNumber)?.lapTimeMs ?? byLap.get(lapNumber - 1)?.lapTimeMs ?? null;
  if (lapTimeMs === null) return null;
  return lapStartMs + Math.round(spotLagFraction * lapTimeMs);
}

export type RaceMomentType = 'holeshot' | 'lead_change' | 'winning_move' | 'bell_lap' | 'finish';

export interface RaceMoment {
  type: RaceMomentType;
  lapNumber: number;
  participantId: string;
  startsAtMs: number;
  endsAtMs: number;
}

/**
 * Label key race moments from derived passings.
 *
 * - holeshot: leader at the end of lap 1 (an approximation: the true holeshot is the first
 *   corner, which timing can't see).
 * - lead_change: the leader at lap L differs from the leader at lap L-1.
 * - winning_move: the lap from which the eventual winner led at every line to the finish.
 * - bell_lap: the winner's final lap, from crossing the line to start it until the finish.
 * - finish: the winner crossing the line on the final lap.
 */
export function detectRaceMoments(derived: readonly DerivedPassing[]): RaceMoment[] {
  if (derived.length === 0) return [];
  const leaders = new Map<number, DerivedPassing>();
  for (const p of derived) {
    const cur = leaders.get(p.lapNumber);
    if (!cur || byTimeThenId(p, cur) < 0) leaders.set(p.lapNumber, p);
  }
  const laps = [...leaders.keys()].sort((a, b) => a - b);
  const finalLap = laps.at(-1)!;
  const winner = leaders.get(finalLap)!;
  const instant = (type: RaceMomentType, p: DerivedPassing): RaceMoment => ({
    type,
    lapNumber: p.lapNumber,
    participantId: p.participantId,
    startsAtMs: p.passingAtMs,
    endsAtMs: p.passingAtMs,
  });

  const moments: RaceMoment[] = [];
  const lap1 = leaders.get(1);
  if (lap1) moments.push(instant('holeshot', lap1));

  for (const lap of laps) {
    const prev = leaders.get(lap - 1);
    const cur = leaders.get(lap)!;
    if (prev && prev.participantId !== cur.participantId) moments.push(instant('lead_change', cur));
  }

  let moveLap = finalLap;
  while (leaders.get(moveLap - 1)?.participantId === winner.participantId) moveLap -= 1;
  moments.push(instant('winning_move', leaders.get(moveLap)!));

  const beforeFinal = derived.find(
    (p) => p.participantId === winner.participantId && p.lapNumber === finalLap - 1,
  );
  if (beforeFinal) {
    moments.push({
      type: 'bell_lap',
      lapNumber: finalLap,
      participantId: winner.participantId,
      startsAtMs: beforeFinal.passingAtMs,
      endsAtMs: winner.passingAtMs,
    });
  }
  moments.push(instant('finish', winner));
  return moments;
}
