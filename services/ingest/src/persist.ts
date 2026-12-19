/**
 * Persist normalized results: event → races → participants → passings (with derived race
 * context) → race moments, all in one transaction.
 *
 * Re-imports are idempotent. The same payload (by content hash) is skipped unless `force` is
 * set. Rows are matched on external IDs, so re-importing provisional results as final updates
 * them in place. Participants are never deleted: photo tags, orders and privacy requests point
 * at them. Passings and moments are derived data, so they are replaced on every import.
 */
import { and, eq, like, or, sql } from 'drizzle-orm';
import {
  deriveRaceContext,
  findRegion,
  regionFromLocation,
  detectRaceMoments,
  ImporterError,
  isYouthEvent,
  isYouthRace,
  RaceDataError,
  slugify,
  uniqueSlug,
  type DerivedPassing,
  type Discipline,
  type NormalizedParticipant,
  type NormalizedRace,
  type NormalizedResults,
  type PassingInput,
  type Region,
} from '@lapsnap/core';
import {
  events,
  passings,
  raceMoments,
  raceParticipants,
  races,
  resultsRevisions,
  timingPoints,
  type AnyDatabase,
} from '@lapsnap/db';

type Tx = Parameters<Parameters<AnyDatabase['transaction']>[0]>[0];
type StartSource = (typeof races.$inferSelect)['startSource'];

/** Rows per INSERT: keeps statements well under the Data API's request size limit. */
const CHUNK = 200;
const LAP_LINE = 'Lap line';

export interface PersistOverrides {
  /** YYYY-MM-DD, required when the source doesn't publish a date. */
  eventDate?: string;
  discipline?: Discipline;
  /** Known race (wave) starts, epoch ms, by external race id. Stored as 'manual'. */
  raceStarts?: Record<string, number>;
  /** Results are official: mark races final and the revision final. */
  final?: boolean;
  /** Where the race is (chosen by the photographer); wins over what the source says. */
  region?: Pick<Region, 'country' | 'code'>;
}

export interface PersistInput {
  results: NormalizedResults;
  /** S3 key of the archived raw payload. */
  rawPayloadKey: string;
  /** sha256 of the raw payload body. */
  contentHash: string;
  overrides?: PersistOverrides;
  /** Re-process even if this exact payload was already imported (e.g. after a parser fix). */
  force?: boolean;
}

export interface PersistSummary {
  eventId: string;
  eventSlug: string;
  status: 'imported' | 'unchanged';
  races: number;
  participants: number;
  passings: number;
  moments: number;
  /** Races imported without passings because their timing data was inconsistent. */
  warnings: string[];
}

export async function persistResults(
  db: AnyDatabase,
  input: PersistInput,
): Promise<PersistSummary> {
  const { results, overrides = {} } = input;
  const date = overrides.eventDate ?? results.event.date;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new ImporterError(
      `${results.event.name}: the source has no event date; supply one (YYYY-MM-DD)`,
    );
  }

  return db.transaction(async (tx) => {
    const event = await upsertEvent(tx, results, date, overrides);
    const summary: PersistSummary = {
      eventId: event.id,
      eventSlug: event.slug,
      status: 'imported',
      races: 0,
      participants: 0,
      passings: 0,
      moments: 0,
      warnings: [],
    };

    const [revision] = await tx
      .insert(resultsRevisions)
      .values({
        eventId: event.id,
        sourcePlatform: results.platform,
        sourceUrl: results.sourceUrl,
        rawPayloadKey: input.rawPayloadKey,
        contentHash: input.contentHash,
        isFinal: overrides.final ?? false,
      })
      .onConflictDoNothing()
      .returning({ id: resultsRevisions.id });
    if (!revision && !input.force) return { ...summary, status: 'unchanged' as const };

    const existingRaces = await tx.select().from(races).where(eq(races.eventId, event.id));
    // A school meet's races are all minors, even "Senior Men".
    const youthEvent = isYouthEvent(results.event.name);
    const byExternalId = new Map(existingRaces.map((r) => [r.externalRaceId, r]));
    const takenSlugs = new Set(existingRaces.map((r) => r.slug));

    for (const [sortOrder, race] of results.races.entries()) {
      const existing = byExternalId.get(race.externalRaceId);
      const start = resolveStart(race, overrides.raceStarts?.[race.externalRaceId], existing);
      const values = {
        name: race.name,
        wave: race.wave,
        youth: youthEvent || isYouthRace(race.name),
        expectedLaps: race.expectedLaps,
        actualStartAt: start.atMs === null ? null : new Date(start.atMs),
        startSource: start.source,
        status:
          overrides.final || existing?.status === 'final'
            ? ('final' as const)
            : ('provisional' as const),
        sortOrder,
      };
      let raceId: string;
      if (existing) {
        await tx.update(races).set(values).where(eq(races.id, existing.id));
        raceId = existing.id;
      } else {
        const slug = uniqueSlug(slugify(race.name), takenSlugs);
        takenSlugs.add(slug);
        const [row] = await tx
          .insert(races)
          .values({ ...values, eventId: event.id, slug, externalRaceId: race.externalRaceId })
          .returning({ id: races.id });
        raceId = row!.id;
      }

      const counts = await persistRace(tx, raceId, race, start.atMs, summary.warnings);
      summary.races += 1;
      summary.participants += counts.participants;
      summary.passings += counts.passings;
      summary.moments += counts.moments;
    }
    return summary;
  });
}

/**
 * Where the race is: the photographer's choice, else what the source says (Zone4 gives the
 * province), else a guess from the location text ("Akron, OH, USA").
 */
function eventPlace(results: NormalizedResults, overrides: PersistOverrides): Region | null {
  if (overrides.region) return findRegion(overrides.region.country, overrides.region.code);
  const country = results.event.country?.toUpperCase() ?? 'CA';
  return (
    findRegion(country, results.event.region) ?? regionFromLocation(results.event.locationName)
  );
}

async function upsertEvent(
  tx: Tx,
  results: NormalizedResults,
  date: string,
  overrides: PersistOverrides,
): Promise<{ id: string; slug: string }> {
  const match = and(
    eq(events.sourcePlatform, results.platform),
    eq(events.externalEventId, results.externalEventId),
  );
  const [existing] = await tx
    .select({ id: events.id, slug: events.slug })
    .from(events)
    .where(match);
  const place = eventPlace(results, overrides);
  if (existing) {
    // Name, date and discipline may have been corrected by hand; only refresh the source link,
    // and fill in where the race is if it was never known.
    const changes = {
      ...(results.sourceUrl && { sourceUrl: results.sourceUrl }),
      ...(place && {
        country: sql`case when ${events.region} is null then ${place.country} else ${events.country} end`,
        region: sql`coalesce(${events.region}, ${place.code})`,
        timeZone: sql`coalesce(${events.timeZone}, ${place.timeZone})`,
      }),
    };
    if (Object.keys(changes).length > 0) {
      await tx.update(events).set(changes).where(eq(events.id, existing.id));
    }
    return existing;
  }

  const year = date.slice(0, 4);
  const base = slugify(
    results.event.name.includes(year) ? results.event.name : `${results.event.name} ${year}`,
  );
  const taken = await tx
    .select({ slug: events.slug })
    .from(events)
    .where(or(eq(events.slug, base), like(events.slug, `${base}-%`)));
  const country = results.event.country?.toUpperCase();
  const [row] = await tx
    .insert(events)
    .values({
      slug: uniqueSlug(base, new Set(taken.map((t) => t.slug))),
      name: results.event.name,
      startsOn: date,
      locationName: results.event.locationName,
      region: place?.code ?? results.event.region,
      country: place?.country ?? (country && /^[A-Z]{2}$/.test(country) ? country : 'CA'),
      timeZone: place?.timeZone ?? null,
      discipline: overrides.discipline ?? results.event.discipline ?? 'other',
      sourcePlatform: results.platform,
      externalEventId: results.externalEventId,
      sourceUrl: results.sourceUrl,
    })
    .returning({ id: events.id, slug: events.slug });
  return row!;
}

/** How much we trust each way of knowing a start time. A manual override always wins. */
const START_RANK: Record<StartSource, number> = {
  recorded: 4,
  manual: 3,
  solved: 2,
  scheduled: 1,
  unknown: 0,
};

export function resolveStart(
  race: Pick<NormalizedRace, 'startAtMs' | 'startSource'>,
  overrideMs: number | undefined,
  existing: { actualStartAt: Date | null; startSource: StartSource } | undefined,
): { atMs: number | null; source: StartSource } {
  if (overrideMs !== undefined) return { atMs: overrideMs, source: 'manual' };
  const imported =
    race.startAtMs === null
      ? { atMs: null, source: 'unknown' as const }
      : { atMs: race.startAtMs, source: race.startSource };
  const kept =
    existing?.actualStartAt == null
      ? { atMs: null, source: 'unknown' as const }
      : { atMs: existing.actualStartAt.getTime(), source: existing.startSource };
  return START_RANK[kept.source] > START_RANK[imported.source] ? kept : imported;
}

/**
 * Build race-context input. With a known start (or absolute crossing times everywhere) the
 * passings are tied to the clock. Otherwise they're relative to a start of 0: positions, gaps
 * and lap times are right, but `passing_at` stays null until a start time is known.
 */
export function toPassingInputs(
  race: NormalizedRace,
  startAtMs: number | null,
): { inputs: PassingInput[]; absolute: boolean } {
  const laps = race.participants.flatMap((p) => p.laps.map((lap) => ({ bib: p.bib, lap })));
  const allAbsolute = laps.every(({ lap }) => lap.passingAtMs !== null || lap.elapsedMs === null);
  const absolute = startAtMs !== null || allAbsolute;
  const base = startAtMs ?? 0;
  const inputs = laps.flatMap(({ bib, lap }) => {
    const at =
      (absolute ? lap.passingAtMs : null) ?? (lap.elapsedMs === null ? null : base + lap.elapsedMs);
    return at === null ? [] : [{ participantId: bib, lapNumber: lap.lapNumber, passingAtMs: at }];
  });
  return { inputs, absolute };
}

function gapToWinner(p: NormalizedParticipant, winner: NormalizedParticipant | undefined) {
  if (!winner || p.totalTimeMs === null || winner.totalTimeMs === null) return null;
  if (p.laps.length !== winner.laps.length) return null;
  return p.totalTimeMs - winner.totalTimeMs;
}

async function persistRace(
  tx: Tx,
  raceId: string,
  race: NormalizedRace,
  startAtMs: number | null,
  warnings: string[],
): Promise<{ participants: number; passings: number; moments: number }> {
  const winner = race.participants.find((p) => p.finalPlace === 1);
  const idByBib = new Map<string, string>();
  for (const chunk of chunks(race.participants)) {
    const rows = await tx
      .insert(raceParticipants)
      .values(
        chunk.map((p) => ({
          raceId,
          bib: p.bib,
          firstName: p.firstName,
          lastName: p.lastName,
          fullName: p.fullName,
          team: p.team,
          category: race.name,
          status: p.status,
          finalPlace: p.finalPlace,
          totalTimeMs: p.totalTimeMs,
          lapsCompleted: p.laps.length,
          gapToWinnerMs: gapToWinner(p, winner),
        })),
      )
      .onConflictDoUpdate({
        target: [raceParticipants.raceId, raceParticipants.bib],
        set: excluded([
          'first_name',
          'last_name',
          'full_name',
          'team',
          'category',
          'status',
          'final_place',
          'total_time_ms',
          'laps_completed',
          'gap_to_winner_ms',
        ]),
      })
      .returning({ id: raceParticipants.id, bib: raceParticipants.bib });
    for (const row of rows) idByBib.set(row.bib, row.id);
  }

  await tx
    .insert(timingPoints)
    .values({ raceId, name: LAP_LINE, type: 'lap_line' })
    .onConflictDoNothing();
  const [point] = await tx
    .select({ id: timingPoints.id })
    .from(timingPoints)
    .where(and(eq(timingPoints.raceId, raceId), eq(timingPoints.name, LAP_LINE)));
  const timingPointId = point!.id;

  await tx.delete(passings).where(eq(passings.timingPointId, timingPointId));
  await tx.delete(raceMoments).where(eq(raceMoments.raceId, raceId));

  const { inputs, absolute } = toPassingInputs(race, startAtMs);
  let derived: DerivedPassing[];
  try {
    derived = deriveRaceContext(inputs, { startAtMs: absolute ? startAtMs : 0 });
  } catch (err) {
    if (!(err instanceof RaceDataError)) throw err;
    warnings.push(`${race.name}: ${err.message}; imported without lap data`);
    return { participants: idByBib.size, passings: 0, moments: 0 };
  }
  const at = (ms: number) => (absolute ? new Date(ms) : null);

  for (const chunk of chunks(derived)) {
    await tx.insert(passings).values(
      chunk.map((p) => ({
        participantId: idByBib.get(p.participantId)!,
        timingPointId,
        lapNumber: p.lapNumber,
        passingAt: at(p.passingAtMs),
        elapsedMs: p.elapsedMs,
        lapTimeMs: p.lapTimeMs,
        positionAtPassing: p.position,
        gapToLeaderMs: p.gapToLeaderMs,
        gapToAheadMs: p.gapToAheadMs,
        groupNumber: p.groupNumber,
      })),
    );
  }

  const moments = detectRaceMoments(derived);
  if (moments.length > 0) {
    await tx.insert(raceMoments).values(
      moments.map((m) => ({
        raceId,
        type: m.type,
        lapNumber: m.lapNumber,
        participantId: idByBib.get(m.participantId)!,
        startsAt: at(m.startsAtMs),
        endsAt: at(m.endsAtMs),
      })),
    );
  }
  return { participants: idByBib.size, passings: derived.length, moments: moments.length };
}

/** `SET col = excluded.col` for an upsert. Keys are the camelCase names Drizzle expects. */
function excluded(columns: string[]) {
  return Object.fromEntries(
    columns.map((col) => [
      col.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
      sql.raw(`excluded.${col}`),
    ]),
  );
}

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}
