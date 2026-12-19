/**
 * Read-side queries for the public pages: events, results, Rider Race Stories, search, photos.
 *
 * Visibility rule (one place, used everywhere): a photo is public when its gallery is published
 * and visible in the shared hub, the photo is ready, and the tag is auto-published or confirmed.
 * Riders with a verified opt-out never appear in photos.
 */
import { and, asc, desc, eq, inArray, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import {
  detectedRiders,
  discipline as discipline_,
  events,
  galleries,
  passings,
  photographerProfiles,
  photos,
  photoTags,
  raceMoments,
  raceParticipants,
  races,
  riderOptouts,
  type AnyDatabase,
  type BoundingBox,
} from '@lapsnap/db';
import { listEventGalleries } from './public-gallery';
import { enumEq, enumIn } from './db-enums';
import type { Region } from '@lapsnap/core';
import { teamOptions, teamSlug } from './teams';

/** SQL condition: this photo tag is publicly visible. Requires photo_tags, photos, galleries joined. */
const visibleTag = and(
  enumEq(galleries.state, 'published', 'gallery_state'),
  eq(galleries.hubVisibility, true),
  enumEq(photos.status, 'ready', 'photo_status'),
  enumIn(photoTags.state, ['auto', 'confirmed'], 'tag_state'),
  sql`not exists (select 1 from ${riderOptouts} o where o.participant_id = ${photoTags.participantId} and o.verified_at is not null)`,
)!;

/**
 * Count of distinct visible photos of riders matching `where` (correlated subquery).
 * Outer columns must be written fully qualified ("races"."id"): Drizzle renders `${races.id}`
 * unqualified in single-table selects, which Postgres would bind to the inner tables.
 */
function visiblePhotoCount(where: SQL) {
  return sql<number>`(
    select count(distinct pt.photo_id) from ${photoTags} pt
    join ${photos} p on p.id = pt.photo_id and p.status = 'ready'
    join ${galleries} g on g.id = p.gallery_id and g.state = 'published' and g.hub_visibility
    join ${raceParticipants} rp on rp.id = pt.participant_id
    where pt.state in ('auto', 'confirmed') and ${where}
      and not exists (select 1 from ${riderOptouts} o where o.participant_id = pt.participant_id and o.verified_at is not null)
  )`.mapWith(Number);
}

// ── Events ─────────────────────────────────────────────────────────────────────────────────

export interface EventSummary {
  slug: string;
  name: string;
  startsOn: string;
  locationName: string | null;
  country: string;
  region: string | null;
  discipline: string;
  photoCount: number;
}

export interface EventFilters {
  query?: string;
  limit?: number;
  /** Only events in this province or state. */
  region?: Pick<Region, 'country' | 'code'> | null;
  /** Leave out this province or state ("elsewhere"). */
  notRegion?: Pick<Region, 'country' | 'code'> | null;
  /** Only events with photos on the shared event pages. */
  withPhotos?: boolean;
  discipline?: string;
  year?: number;
}

const inRegion = (r: Pick<Region, 'country' | 'code'>) =>
  and(eq(events.country, r.country), eq(events.region, r.code))!;

export async function listEvents(
  db: AnyDatabase,
  { query, limit = 24, region, notRegion, withPhotos, discipline, year }: EventFilters = {},
): Promise<EventSummary[]> {
  const q = query?.trim();
  const photoCount = sql<number>`(
    select count(*) from ${photos} p
    join ${galleries} g on g.id = p.gallery_id
    where g.event_id = "events"."id" and g.state = 'published' and g.hub_visibility and p.status = 'ready'
  )`.mapWith(Number);
  const like = q ? `%${escapeLike(q)}%` : '';
  const where = and(
    q
      ? or(
          sql`word_similarity(${q}, ${events.name}) > 0.3`,
          sql`${events.name} ilike ${like}`,
          sql`${events.locationName} ilike ${like}`,
          sql`${events.series} ilike ${like}`,
        )
      : undefined,
    region ? inRegion(region) : undefined,
    notRegion ? sql`(not (${inRegion(notRegion)}) or ${events.region} is null)` : undefined,
    withPhotos ? sql`${photoCount} > 0` : undefined,
    discipline && (discipline_.enumValues as readonly string[]).includes(discipline)
      ? enumEq(events.discipline, discipline, 'discipline')
      : undefined,
    year ? sql`extract(year from ${events.startsOn}) = ${year}` : undefined,
  );
  return db
    .select({
      slug: events.slug,
      name: events.name,
      startsOn: events.startsOn,
      locationName: events.locationName,
      country: events.country,
      region: events.region,
      discipline: events.discipline,
      photoCount,
    })
    .from(events)
    .where(where)
    .orderBy(
      ...(q ? [desc(sql`word_similarity(${q}, ${events.name})`)] : []),
      desc(events.startsOn),
      asc(events.name),
    )
    .limit(limit);
}

/** Years that have events, newest first (for the events page's year filter). */
export async function eventYears(db: AnyDatabase): Promise<number[]> {
  const rows = await db
    .selectDistinct({
      year: sql<number>`extract(year from ${events.startsOn})::int`.mapWith(Number),
    })
    .from(events);
  return rows.map((r) => r.year).sort((a, b) => b - a);
}

export interface RaceSummary {
  slug: string;
  name: string;
  wave: string | null;
  expectedLaps: number | null;
  status: string;
  riderCount: number;
  photoCount: number;
}

export async function getEvent(db: AnyDatabase, slug: string) {
  const [event] = await db.select().from(events).where(eq(events.slug, slug));
  if (!event) return null;
  const raceList: RaceSummary[] = await db
    .select({
      slug: races.slug,
      name: races.name,
      wave: races.wave,
      expectedLaps: races.expectedLaps,
      status: races.status,
      riderCount:
        sql<number>`(select count(*) from ${raceParticipants} rp where rp.race_id = "races"."id" and rp.status <> 'dns')`.mapWith(
          Number,
        ),
      photoCount: visiblePhotoCount(sql`rp.race_id = "races"."id"`),
    })
    .from(races)
    .where(eq(races.eventId, event.id))
    .orderBy(asc(races.sortOrder), asc(races.name));
  // Galleries on the shared event page (Photographer Protections: hub visibility on).
  const photographers = await listEventGalleries(db, event.id);
  return { event, races: raceList, photographers };
}

// ── Race results ───────────────────────────────────────────────────────────────────────────

const STATUS_ORDER = sql`case ${raceParticipants.status}
  when 'finished' then 0 when 'pulled' then 1 when 'lapped' then 1 when 'unknown' then 2
  when 'dnf' then 3 when 'dsq' then 4 when 'dns' then 5 else 6 end`;

export async function getRaceResults(db: AnyDatabase, eventSlug: string, raceSlug: string) {
  const race = await findRace(db, eventSlug, raceSlug);
  if (!race) return null;
  const riders = await db
    .select({
      bib: raceParticipants.bib,
      fullName: raceParticipants.fullName,
      team: raceParticipants.team,
      status: raceParticipants.status,
      finalPlace: raceParticipants.finalPlace,
      totalTimeMs: raceParticipants.totalTimeMs,
      lapsCompleted: raceParticipants.lapsCompleted,
      gapToWinnerMs: raceParticipants.gapToWinnerMs,
      photoCount: visiblePhotoCount(sql`rp.id = "race_participants"."id"`),
    })
    .from(raceParticipants)
    .where(eq(raceParticipants.raceId, race.race.id))
    .orderBy(
      sql`${raceParticipants.finalPlace} asc nulls last`,
      STATUS_ORDER,
      desc(raceParticipants.lapsCompleted),
      asc(raceParticipants.bib),
    );
  const leaderLaps = riders.find((r) => r.finalPlace === 1)?.lapsCompleted ?? null;
  return { ...race, riders, leaderLaps };
}

// ── Team results ───────────────────────────────────────────────────────────────────────────

/**
 * One team's riders across every race (wave) of an event, race by race in event order.
 * Spellings of the team name count as one team when their {@link teamSlug} matches.
 */
export async function getEventTeam(db: AnyDatabase, eventSlug: string, slug: string) {
  const [event] = await db.select().from(events).where(eq(events.slug, eventSlug));
  if (!event) return null;
  // Team names are matched in code (accents, punctuation), so find the riders first, cheaply.
  const named = await db
    .select({ id: raceParticipants.id, team: raceParticipants.team })
    .from(raceParticipants)
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(and(eq(races.eventId, event.id), isNotNull(raceParticipants.team)));
  const members = named.filter((r) => teamSlug(r.team) === slug);
  if (!members.length) return null;
  const riders = await db
    .select({
      raceSlug: races.slug,
      raceName: races.name,
      raceWave: races.wave,
      raceStatus: races.status,
      expectedLaps: races.expectedLaps,
      bib: raceParticipants.bib,
      fullName: raceParticipants.fullName,
      team: raceParticipants.team,
      status: raceParticipants.status,
      finalPlace: raceParticipants.finalPlace,
      totalTimeMs: raceParticipants.totalTimeMs,
      lapsCompleted: raceParticipants.lapsCompleted,
      gapToWinnerMs: raceParticipants.gapToWinnerMs,
      photoCount: visiblePhotoCount(sql`rp.id = "race_participants"."id"`),
      leaderLaps: sql<number | null>`(select l.laps_completed from ${raceParticipants} l
        where l.race_id = "race_participants"."race_id" and l.final_place = 1 limit 1)`,
    })
    .from(raceParticipants)
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(
      inArray(
        raceParticipants.id,
        members.map((m) => m.id),
      ),
    )
    .orderBy(
      asc(races.sortOrder),
      asc(races.name),
      sql`${raceParticipants.finalPlace} asc nulls last`,
      STATUS_ORDER,
      desc(raceParticipants.lapsCompleted),
      asc(raceParticipants.bib),
    );
  const raceList: {
    slug: string;
    name: string;
    wave: string | null;
    status: string;
    expectedLaps: number | null;
    leaderLaps: number | null;
    riders: typeof riders;
  }[] = [];
  for (const r of riders) {
    let race = raceList.at(-1);
    if (race?.slug !== r.raceSlug) {
      race = {
        slug: r.raceSlug,
        name: r.raceName,
        wave: r.raceWave,
        status: r.raceStatus,
        expectedLaps: r.expectedLaps,
        leaderLaps: r.leaderLaps,
        riders: [],
      };
      raceList.push(race);
    }
    race.riders.push(r);
  }
  const team = teamOptions(riders)[0]!;
  return { event, team, races: raceList };
}

async function findRace(db: AnyDatabase, eventSlug: string, raceSlug: string) {
  const [row] = await db
    .select({ race: races, event: events })
    .from(races)
    .innerJoin(events, eq(events.id, races.eventId))
    .where(and(eq(events.slug, eventSlug), eq(races.slug, raceSlug)));
  return row ?? null;
}

// ── Rider Race Story ───────────────────────────────────────────────────────────────────────

export interface StoryPhoto {
  id: string;
  lapNumber: number | null;
  positionAtCapture: number | null;
  gapToLeaderMs: number | null;
  previewKey: string | null;
  thumbKey: string | null;
  capturedAt: Date | null;
  photographerSlug: string;
  photographerName: string;
  priceCents: number;
  currency: string;
}

export interface StoryLap {
  lapNumber: number;
  passingAt: Date | null;
  elapsedMs: number | null;
  lapTimeMs: number | null;
  position: number | null;
  gapToLeaderMs: number | null;
  gapToAheadMs: number | null;
  groupNumber: number | null;
  photos: StoryPhoto[];
}

/** After the rider's last lap, a shot right on the finish line still belongs to that lap. */
export const FINISH_LEEWAY_MS = 30_000;

export interface OffLapPhotos<P> {
  /** Taken before the race started: the start grid, warm-ups. */
  beforeStart: P[];
  /** Taken after the rider's own last lap: cool-down, podium. */
  afterFinish: P[];
  /** No usable time (no capture time, or a race without clock times): somewhere in the race. */
  fromTheRace: P[];
}

const byTime = <P extends Pick<StoryPhoto, 'capturedAt' | 'id'>>(a: P, b: P) =>
  (a.capturedAt?.getTime() ?? Infinity) - (b.capturedAt?.getTime() ?? Infinity) ||
  a.id.localeCompare(b.id);

/**
 * Sort a rider's photos that aren't on a lap. `finishAt` is the rider's own last timing line,
 * so lapped, pulled and DNF riders finish when they stopped, not when the winner did.
 */
export function sortOffLapPhotos<P extends Pick<StoryPhoto, 'capturedAt' | 'id'>>(
  offLap: readonly P[],
  startAt: Date | null,
  finishAt: Date | null,
): OffLapPhotos<P> {
  const out: OffLapPhotos<P> = { beforeStart: [], afterFinish: [], fromTheRace: [] };
  for (const photo of offLap) {
    const at = photo.capturedAt?.getTime();
    if (at !== undefined && startAt && at < startAt.getTime()) out.beforeStart.push(photo);
    else if (at !== undefined && finishAt && at > finishAt.getTime() + FINISH_LEEWAY_MS)
      out.afterFinish.push(photo);
    else out.fromTheRace.push(photo);
  }
  out.beforeStart.sort(byTime);
  out.afterFinish.sort(byTime);
  out.fromTheRace.sort(byTime);
  return out;
}

export async function getRiderStory(
  db: AnyDatabase,
  eventSlug: string,
  raceSlug: string,
  bib: string,
) {
  const race = await findRace(db, eventSlug, raceSlug);
  if (!race) return null;
  const [rider] = await db
    .select()
    .from(raceParticipants)
    .where(and(eq(raceParticipants.raceId, race.race.id), eq(raceParticipants.bib, bib)));
  if (!rider) return null;

  const lapRows = await db
    .select({
      lapNumber: passings.lapNumber,
      passingAt: passings.passingAt,
      elapsedMs: passings.elapsedMs,
      lapTimeMs: passings.lapTimeMs,
      position: passings.positionAtPassing,
      gapToLeaderMs: passings.gapToLeaderMs,
      gapToAheadMs: passings.gapToAheadMs,
      groupNumber: passings.groupNumber,
    })
    .from(passings)
    .where(eq(passings.participantId, rider.id))
    .orderBy(asc(passings.lapNumber));

  const photoRows: StoryPhoto[] = await db
    .select({
      id: photos.id,
      lapNumber: photoTags.lapNumber,
      positionAtCapture: photoTags.positionAtCapture,
      gapToLeaderMs: photoTags.gapToLeaderMs,
      previewKey: photos.previewKey,
      thumbKey: photos.thumbKey,
      capturedAt: photos.capturedAtCorrected,
      photographerSlug: photographerProfiles.slug,
      photographerName: photographerProfiles.displayName,
      priceCents: galleries.singlePriceCents,
      currency: galleries.currency,
    })
    .from(photoTags)
    .innerJoin(photos, eq(photos.id, photoTags.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(photographerProfiles, eq(photographerProfiles.userId, galleries.photographerId))
    .where(and(eq(photoTags.participantId, rider.id), visibleTag))
    .orderBy(asc(photoTags.lapNumber), asc(photos.capturedAtCorrected), asc(photos.id));

  const laps: StoryLap[] = lapRows.map((lap) => ({
    ...lap,
    photos: photoRows.filter((p) => p.lapNumber === lap.lapNumber),
  }));
  const lapNumbers = new Set(lapRows.map((l) => l.lapNumber));
  const startAt = race.race.actualStartAt ?? race.race.scheduledStartAt;
  const finishAt = lapRows.at(-1)?.passingAt ?? null;
  const offLap = sortOffLapPhotos(
    photoRows.filter((p) => p.lapNumber === null || !lapNumbers.has(p.lapNumber)),
    startAt,
    finishAt,
  );

  const moments = await db
    .select({ type: raceMoments.type, lapNumber: raceMoments.lapNumber })
    .from(raceMoments)
    .where(and(eq(raceMoments.raceId, race.race.id), eq(raceMoments.participantId, rider.id)))
    .orderBy(asc(raceMoments.lapNumber));

  const [field] = await db
    .select({
      starters: sql<number>`count(*) filter (where ${raceParticipants.status} <> 'dns')`.mapWith(
        Number,
      ),
      leaderLaps: sql<
        number | null
      >`max(${raceParticipants.lapsCompleted}) filter (where ${raceParticipants.finalPlace} = 1)`,
    })
    .from(raceParticipants)
    .where(eq(raceParticipants.raceId, race.race.id));

  return {
    ...race,
    rider,
    laps,
    ...offLap,
    startAt,
    photoCount: photoRows.length,
    moments,
    starters: field?.starters ?? 0,
    leaderLaps: field?.leaderLaps == null ? null : Number(field.leaderLaps),
  };
}

// ── Search ─────────────────────────────────────────────────────────────────────────────────

export interface RiderHit {
  bib: string;
  fullName: string;
  team: string | null;
  status: string;
  finalPlace: number | null;
  lapsCompleted: number | null;
  eventSlug: string;
  eventName: string;
  startsOn: string;
  raceSlug: string;
  raceName: string;
  photoCount: number;
}

/** Find riders by plate number (exact) or name (typo-tolerant). */
export async function searchRiders(
  db: AnyDatabase,
  query: string,
  {
    limit = 50,
    eventSlug,
    region,
    since,
  }: {
    limit?: number;
    eventSlug?: string;
    /** Riders from races in this province or state come first. */
    region?: Pick<Region, 'country' | 'code'> | null;
    /** Only races on or after this date (YYYY-MM-DD). */
    since?: string;
  } = {},
): Promise<RiderHit[]> {
  const q = query.trim();
  if (!q) return [];
  const isBib = /^[A-Za-z]?\d{1,5}[A-Za-z]?$/.test(q);
  const match = isBib
    ? eq(raceParticipants.bib, q)
    : or(
        sql`word_similarity(${q}, ${raceParticipants.fullName}) > 0.45`,
        sql`${raceParticipants.fullName} ilike ${`%${escapeLike(q)}%`}`,
      )!;
  return db
    .select({
      bib: raceParticipants.bib,
      fullName: raceParticipants.fullName,
      team: raceParticipants.team,
      status: raceParticipants.status,
      finalPlace: raceParticipants.finalPlace,
      lapsCompleted: raceParticipants.lapsCompleted,
      eventSlug: events.slug,
      eventName: events.name,
      startsOn: events.startsOn,
      raceSlug: races.slug,
      raceName: races.name,
      photoCount: visiblePhotoCount(sql`rp.id = "race_participants"."id"`),
    })
    .from(raceParticipants)
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .innerJoin(events, eq(events.id, races.eventId))
    .where(
      and(
        match,
        eventSlug ? eq(events.slug, eventSlug) : undefined,
        since ? sql`${events.startsOn} >= ${since}` : undefined,
      ),
    )
    .orderBy(
      // Riders with photos first, then the visitor's region, then the newest races.
      desc(sql`${visiblePhotoCount(sql`rp.id = "race_participants"."id"`)} > 0`),
      ...(region ? [desc(sql`${inRegion(region)}`)] : []),
      desc(events.startsOn),
      isBib ? asc(races.sortOrder) : desc(sql`word_similarity(${q}, ${raceParticipants.fullName})`),
      asc(raceParticipants.fullName),
    )
    .limit(limit);
}

// ── Photo ──────────────────────────────────────────────────────────────────────────────────

export async function getPhoto(db: AnyDatabase, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [photo] = await db
    .select({
      id: photos.id,
      previewKey: photos.previewKey,
      width: photos.width,
      height: photos.height,
      capturedAt: photos.capturedAtCorrected,
      galleryTitle: galleries.title,
      gallerySlug: galleries.slug,
      priceCents: galleries.singlePriceCents,
      packages: galleries.packages,
      currency: galleries.currency,
      photographerSlug: photographerProfiles.slug,
      photographerName: photographerProfiles.displayName,
      eventSlug: events.slug,
      eventName: events.name,
      startsOn: events.startsOn,
    })
    .from(photos)
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(photographerProfiles, eq(photographerProfiles.userId, galleries.photographerId))
    .innerJoin(events, eq(events.id, galleries.eventId))
    .where(
      and(
        eq(photos.id, id),
        enumEq(photos.status, 'ready', 'photo_status'),
        enumEq(galleries.state, 'published', 'gallery_state'),
        isNotNull(galleries.publishedAt),
      ),
    );
  if (!photo) return null;
  const riders = await db
    .select({
      bib: raceParticipants.bib,
      fullName: raceParticipants.fullName,
      raceSlug: races.slug,
      raceName: races.name,
      lapNumber: photoTags.lapNumber,
      positionAtCapture: photoTags.positionAtCapture,
      gapToLeaderMs: photoTags.gapToLeaderMs,
      expectedLaps: races.expectedLaps,
    })
    .from(photoTags)
    .innerJoin(photos, eq(photos.id, photoTags.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(raceParticipants, eq(raceParticipants.id, photoTags.participantId))
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(and(eq(photoTags.photoId, id), visibleTag))
    .orderBy(asc(raceParticipants.bib));
  return { ...photo, riders };
}

// ── Share cards ────────────────────────────────────────────────────────────────────────────

/**
 * What a share card needs: one tagged rider in one public photo, with their result and where
 * they are in the frame. Null when the photo or the tag isn't public.
 */
export async function getShareCard(
  db: AnyDatabase,
  photoId: string,
  raceSlug: string,
  bib: string,
) {
  if (!/^[0-9a-f-]{36}$/i.test(photoId)) return null;
  const [row] = await db
    .select({
      photoId: photos.id,
      previewKey: photos.previewKey,
      originalKey: photos.originalKey,
      width: photos.width,
      height: photos.height,
      // The tagged figure; else the figure whose plate reads as this number; else the biggest.
      bbox: sql<BoundingBox | null>`coalesce(${detectedRiders.bbox}, (
        select d.bbox from ${detectedRiders} d where d.photo_id = ${photos.id}
        order by (exists (select 1 from jsonb_array_elements(d.ocr_candidates) c
          where c->>'text' = ${raceParticipants.bib})) desc,
          (d.bbox->>'w')::float * (d.bbox->>'h')::float desc
        limit 1))`,
      fullName: raceParticipants.fullName,
      bib: raceParticipants.bib,
      status: raceParticipants.status,
      finalPlace: raceParticipants.finalPlace,
      raceSlug: races.slug,
      raceName: races.name,
      expectedLaps: races.expectedLaps,
      eventSlug: events.slug,
      eventName: events.name,
      startsOn: events.startsOn,
      photographerName: photographerProfiles.displayName,
      lapNumber: photoTags.lapNumber,
      positionAtCapture: photoTags.positionAtCapture,
    })
    .from(photoTags)
    .innerJoin(photos, eq(photos.id, photoTags.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(photographerProfiles, eq(photographerProfiles.userId, galleries.photographerId))
    .innerJoin(raceParticipants, eq(raceParticipants.id, photoTags.participantId))
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .innerJoin(events, eq(events.id, races.eventId))
    .leftJoin(detectedRiders, eq(detectedRiders.id, photoTags.detectedRiderId))
    .where(
      and(
        eq(photoTags.photoId, photoId),
        eq(races.slug, raceSlug),
        eq(raceParticipants.bib, bib),
        isNotNull(galleries.publishedAt),
        visibleTag,
      ),
    )
    .limit(1);
  return row ?? null;
}

/** A recent public photo of a tagged rider, for the sample share card on the home page. */
export async function featuredShareCard(db: AnyDatabase) {
  const [row] = await db
    .select({ photoId: photos.id, race: races.slug, bib: raceParticipants.bib })
    .from(photoTags)
    .innerJoin(photos, eq(photos.id, photoTags.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(raceParticipants, eq(raceParticipants.id, photoTags.participantId))
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(and(visibleTag, isNotNull(photos.previewKey), isNotNull(galleries.publishedAt)))
    .orderBy(
      sql`(${photoTags.lapNumber} is not null and ${photoTags.positionAtCapture} is not null) desc`,
      desc(galleries.publishedAt),
      // A finisher near the front makes a better example.
      sql`${raceParticipants.finalPlace} asc nulls last`,
    )
    .limit(1);
  return row ?? null;
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}
