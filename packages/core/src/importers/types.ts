/**
 * Normalized results format. Every importer (Zone4, RaceResult/racetiming.ca, CrossMgr, Timer Al,
 * uploaded files)
 * produces this shape; everything downstream (database writes, race context) consumes it.
 */
import type { PassingInput } from '../race-context';

export type Discipline =
  'cx' | 'xc_mtb' | 'xcc_mtb' | 'enduro' | 'dh' | 'crit' | 'road' | 'gravel' | 'track' | 'other';

export type ResultsPlatform = 'zone4' | 'raceresult' | 'crossmgr' | 'timeral' | 'webscorer' | 'csv';

/** 'pulled': taken out under the 80% rule (CX); still ranked by laps completed. */
export type ParticipantStatus = 'finished' | 'pulled' | 'dnf' | 'dns' | 'dsq' | 'unknown';

/** How we know when a race (wave) started. */
export type StartSource = 'recorded' | 'scheduled' | 'unknown';

export interface NormalizedLap {
  lapNumber: number;
  /** Time since the race start, when known. */
  elapsedMs: number | null;
  /** Absolute crossing time (epoch ms), when the platform publishes it. */
  passingAtMs: number | null;
}

export interface NormalizedParticipant {
  bib: string;
  firstName: string | null;
  lastName: string | null;
  fullName: string;
  team: string | null;
  status: ParticipantStatus;
  finalPlace: number | null;
  totalTimeMs: number | null;
  laps: NormalizedLap[];
}

export interface NormalizedRace {
  externalRaceId: string;
  /** Category name, e.g. "Category A Men (17+)". */
  name: string;
  /** Start wave, when the platform groups categories into waves. */
  wave: string | null;
  expectedLaps: number | null;
  startAtMs: number | null;
  startSource: StartSource;
  participants: NormalizedParticipant[];
}

export interface NormalizedResults {
  platform: ResultsPlatform;
  externalEventId: string;
  sourceUrl: string | null;
  event: {
    name: string;
    /** YYYY-MM-DD, when the source includes it. */
    date: string | null;
    locationName: string | null;
    region: string | null;
    country: string | null;
    discipline: Discipline | null;
  };
  races: NormalizedRace[];
}

export class ImporterError extends Error {
  override name = 'ImporterError';
}

/** Best-effort discipline guess from an event name. The photographer can always correct it. */
export function inferDiscipline(eventName: string): Discipline | null {
  const name = eventName.toLowerCase();
  if (/\b(cyclo-?cross|'?cross|cx)\b/.test(name)) return 'cx';
  if (/\b(xcc|short track)\b/.test(name)) return 'xcc_mtb';
  if (/\b(xco|xc|mtb|mountain bike)\b/.test(name)) return 'xc_mtb';
  if (/\benduro\b/.test(name)) return 'enduro';
  if (/\b(dh|downhill)\b/.test(name)) return 'dh';
  if (/\b(crit|criterium)\b/.test(name)) return 'crit';
  if (/\bgravel\b/.test(name)) return 'gravel';
  if (/\b(road race|road|gran fondo)\b/.test(name)) return 'road';
  return null;
}

/**
 * Convert a normalized race into race-context passings, keyed by bib.
 *
 * Uses absolute crossing times when the platform publishes them; otherwise start + elapsed.
 * When the start is unknown, `fallbackStartAtMs` (default 0) is used: positions, gaps and lap
 * times are still correct relative to each other, but not tied to the clock until a start time
 * is supplied or solved.
 */
export function raceToPassings(race: NormalizedRace, fallbackStartAtMs = 0): PassingInput[] {
  const startAtMs = race.startAtMs ?? fallbackStartAtMs;
  return race.participants.flatMap((p) =>
    p.laps.flatMap((lap) => {
      const passingAtMs =
        lap.passingAtMs ?? (lap.elapsedMs === null ? null : startAtMs + lap.elapsedMs);
      return passingAtMs === null
        ? []
        : [{ participantId: p.bib, lapNumber: lap.lapNumber, passingAtMs }];
    }),
  );
}

/** Rank finishers: more laps first, then earlier final crossing. Non-finishers get null. */
export function assignPlaces(participants: NormalizedParticipant[]): void {
  const lastTime = (p: NormalizedParticipant) => {
    const last = p.laps.at(-1);
    return last?.elapsedMs ?? last?.passingAtMs ?? Number.POSITIVE_INFINITY;
  };
  const finishers = participants
    .filter((p) => (p.status === 'finished' || p.status === 'pulled') && p.laps.length > 0)
    .sort((a, b) => b.laps.length - a.laps.length || lastTime(a) - lastTime(b));
  finishers.forEach((p, i) => {
    p.finalPlace = i + 1;
  });
}
