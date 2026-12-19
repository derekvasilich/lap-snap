/**
 * A photographer's public gallery for one event (/p/[slug]/[event]): every photo, by wave, with
 * a plate/name search and a cover photo. Shows only this photographer's photos (Photographer
 * Protections), whether or not the gallery also appears on results and Race Stories.
 */
import { and, asc, desc, eq, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import {
  events,
  galleries,
  galleryRaces,
  passings,
  photographerProfiles,
  photos,
  photoTags,
  raceParticipants,
  races,
  riderOptouts,
  type AnyDatabase,
} from '@lapsnap/db';
import { sectionPhotos, type Section, type WaveWindow } from './gallery-sections';
import { listEventWaves } from './waves';
import { enumEq, enumIn } from './db-enums';

/** Tags the public sees: not rejected or unconfirmed guesses, not riders who opted out. */
const shownTag = and(
  enumIn(photoTags.state, ['auto', 'confirmed'], 'tag_state'),
  sql`not exists (select 1 from ${riderOptouts} o where o.participant_id = ${photoTags.participantId} and o.verified_at is not null)`,
)!;

/** SQL: the photo (outer "photos" row) shows a rider who opted out, so it's never public. */
const showsOptedOutRider = sql`exists (
  select 1 from ${photoTags} t join ${riderOptouts} o on o.participant_id = t.participant_id
  where t.photo_id = "photos"."id" and t.state <> 'rejected' and o.verified_at is not null)`;

/** Photos anyone can see in a gallery. */
const publicPhoto = (galleryId: SQL | string) =>
  and(
    typeof galleryId === 'string'
      ? eq(photos.galleryId, galleryId)
      : sql`${photos.galleryId} = ${galleryId}`,
    enumEq(photos.status, 'ready', 'photo_status'),
    sql`not ${showsOptedOutRider}`,
  )!;

export interface GalleryCover {
  photoId: string;
  thumbKey: string | null;
  previewKey: string | null;
}

/**
 * Each gallery's cover: the photographer's pick, else the photo with the most riders tagged
 * (usually a good action shot), else the earliest photo.
 */
export async function galleryCovers(
  db: AnyDatabase,
  galleryIds: string[],
): Promise<Map<string, GalleryCover>> {
  if (galleryIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([photos.galleryId], {
      galleryId: photos.galleryId,
      photoId: photos.id,
      thumbKey: photos.thumbKey,
      previewKey: photos.previewKey,
    })
    .from(photos)
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(
      and(
        inArray(photos.galleryId, galleryIds),
        enumEq(photos.status, 'ready', 'photo_status'),
        sql`not ${showsOptedOutRider}`,
      ),
    )
    .orderBy(
      photos.galleryId,
      sql`(${photos.id} = ${galleries.coverPhotoId}) desc nulls last`,
      sql`(select count(distinct t.participant_id) from ${photoTags} t
            where t.photo_id = ${photos.id} and t.state in ('auto', 'confirmed')) desc`,
      sql`${photos.capturedAtCorrected} asc nulls last`,
      asc(photos.id),
    );
  return new Map(rows.map(({ galleryId, ...cover }) => [galleryId, cover]));
}

/**
 * When each race started: the recorded start, else the first lap's passing minus its time.
 * ("races"."id" is written out: Drizzle leaves columns unqualified in single-table selects.)
 */
async function waveWindows(
  db: AnyDatabase,
  eventId: string,
  scope: string[],
): Promise<WaveWindow[]> {
  const starts = await db
    .select({
      raceId: races.id,
      startAt: sql<Date | null>`coalesce(${races.actualStartAt}, ${races.scheduledStartAt}, (
        select min(p.passing_at - make_interval(secs => p.lap_time_ms / 1000.0))
        from ${passings} p join ${raceParticipants} rp on rp.id = p.participant_id
        where rp.race_id = "races"."id" and p.lap_number = 1 and p.lap_time_ms is not null))`.mapWith(
        (v: string | Date | null) => (v == null ? null : new Date(v)),
      ),
    })
    .from(races)
    .where(eq(races.eventId, eventId));
  const startOf = new Map(starts.map((r) => [r.raceId, r.startAt]));
  const inScope = (raceIds: string[]) =>
    scope.length === 0 || raceIds.some((id) => scope.includes(id));

  const windows = (await listEventWaves(db, eventId))
    .filter((wave) => inScope(wave.raceIds))
    .flatMap((wave) => {
      const times = wave.raceIds
        .map((id) => startOf.get(id)?.getTime())
        .filter((t): t is number => t != null && !Number.isNaN(t));
      return times.length ? [{ ...wave, startAt: new Date(Math.min(...times)) }] : [];
    })
    .sort((a, b) => a.startAt.getTime() - b.startAt.getTime());

  // Categories that start together are one section ("Cat A Men & Cat A Women").
  const merged: WaveWindow[] = [];
  for (const wave of windows) {
    const last = merged.at(-1);
    if (last && wave.startAt.getTime() - last.startAt.getTime() <= 2 * 60_000) {
      last.label = `${last.label} & ${wave.label}`;
      last.detail = [last.detail, wave.detail].filter(Boolean).join(', ') || null;
    } else {
      merged.push({ label: wave.label, detail: wave.detail, startAt: wave.startAt });
    }
  }
  return merged;
}

export interface GalleryPhoto {
  id: string;
  thumbKey: string | null;
  previewKey: string | null;
  capturedAt: Date | null;
  width: number | null;
  height: number | null;
  riders: { bib: string; fullName: string; raceSlug: string }[];
}

/** The gallery page: header details, cover, photos by wave, and (with `q`) a rider search. */
export async function getPhotographerGallery(
  db: AnyDatabase,
  photographerSlug: string,
  gallerySlug: string,
  q = '',
) {
  const [gallery] = await db
    .select({
      id: galleries.id,
      slug: galleries.slug,
      title: galleries.title,
      singlePriceCents: galleries.singlePriceCents,
      packages: galleries.packages,
      currency: galleries.currency,
      photographerId: galleries.photographerId,
      photographerSlug: photographerProfiles.slug,
      photographerName: photographerProfiles.displayName,
      eventId: events.id,
      eventSlug: events.slug,
      eventName: events.name,
      startsOn: events.startsOn,
      locationName: events.locationName,
    })
    .from(galleries)
    .innerJoin(photographerProfiles, eq(photographerProfiles.userId, galleries.photographerId))
    .innerJoin(events, eq(events.id, galleries.eventId))
    .where(
      and(
        eq(photographerProfiles.slug, photographerSlug),
        eq(galleries.slug, gallerySlug),
        enumEq(galleries.state, 'published', 'gallery_state'),
        isNotNull(galleries.publishedAt),
      ),
    );
  if (!gallery) return null;

  const rows = await db
    .select({
      id: photos.id,
      thumbKey: photos.thumbKey,
      previewKey: photos.previewKey,
      capturedAt: photos.capturedAtCorrected,
      width: photos.width,
      height: photos.height,
    })
    .from(photos)
    .where(publicPhoto(gallery.id))
    .orderBy(asc(photos.capturedAtCorrected), asc(photos.id));
  const tags = await db
    .selectDistinct({
      photoId: photoTags.photoId,
      bib: raceParticipants.bib,
      fullName: raceParticipants.fullName,
      raceSlug: races.slug,
    })
    .from(photoTags)
    .innerJoin(photos, eq(photos.id, photoTags.photoId))
    .innerJoin(raceParticipants, eq(raceParticipants.id, photoTags.participantId))
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(and(eq(photos.galleryId, gallery.id), shownTag))
    .orderBy(asc(raceParticipants.bib));
  const ridersOf = new Map<string, GalleryPhoto['riders']>();
  for (const { photoId, ...rider } of tags) {
    ridersOf.set(photoId, [...(ridersOf.get(photoId) ?? []), rider]);
  }
  const all: GalleryPhoto[] = rows.map((r) => ({ ...r, riders: ridersOf.get(r.id) ?? [] }));

  const scope = (
    await db
      .select({ raceId: galleryRaces.raceId })
      .from(galleryRaces)
      .where(eq(galleryRaces.galleryId, gallery.id))
  ).map((r) => r.raceId);
  const sections: Section<GalleryPhoto>[] = sectionPhotos(
    all,
    await waveWindows(db, gallery.eventId, scope),
  );

  // "Find yourself": riders in this gallery matching a plate number or name.
  const query = q.trim().toLowerCase();
  const isPlate = /^[a-z]?\d{1,5}[a-z]?$/.test(query);
  const matches = query
    ? all.filter((p) =>
        p.riders.some((r) =>
          isPlate ? r.bib.toLowerCase() === query : r.fullName.toLowerCase().includes(query),
        ),
      )
    : [];
  const matchedRiders = [
    ...new Map(
      matches
        .flatMap((p) => p.riders)
        .filter((r) =>
          isPlate ? r.bib.toLowerCase() === query : r.fullName.toLowerCase().includes(query),
        )
        .map((r) => [`${r.raceSlug}/${r.bib}`, r]),
    ).values(),
  ];

  const cover = (await galleryCovers(db, [gallery.id])).get(gallery.id) ?? null;
  return {
    gallery,
    cover,
    photoCount: all.length,
    sections,
    search: query ? { query: q.trim(), photos: matches, riders: matchedRiders } : null,
  };
}

/** A photographer's published galleries, newest event first, with their covers. */
export async function listPhotographerGalleries(db: AnyDatabase, photographerId: string) {
  const rows = await db
    .select({
      id: galleries.id,
      slug: galleries.slug,
      title: galleries.title,
      eventSlug: events.slug,
      eventName: events.name,
      startsOn: events.startsOn,
      locationName: events.locationName,
      discipline: events.discipline,
      photoCount:
        sql<number>`(select count(*) from ${photos} where ${publicPhoto(sql`"galleries"."id"`)})`.mapWith(
          Number,
        ),
    })
    .from(galleries)
    .innerJoin(events, eq(events.id, galleries.eventId))
    .where(
      and(
        eq(galleries.photographerId, photographerId),
        enumEq(galleries.state, 'published', 'gallery_state'),
        isNotNull(galleries.publishedAt),
      ),
    )
    .orderBy(desc(events.startsOn));
  const covers = await galleryCovers(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({ ...r, cover: covers.get(r.id) ?? null }));
}

/** An event's published galleries (for its page), with photographer and cover. */
export async function listEventGalleries(db: AnyDatabase, eventId: string) {
  const rows = await db
    .select({
      id: galleries.id,
      slug: galleries.slug,
      title: galleries.title,
      photographerSlug: photographerProfiles.slug,
      photographerName: photographerProfiles.displayName,
      photoCount:
        sql<number>`(select count(*) from ${photos} where ${publicPhoto(sql`"galleries"."id"`)})`.mapWith(
          Number,
        ),
    })
    .from(galleries)
    .innerJoin(photographerProfiles, eq(photographerProfiles.userId, galleries.photographerId))
    .where(
      and(
        eq(galleries.eventId, eventId),
        enumEq(galleries.state, 'published', 'gallery_state'),
        isNotNull(galleries.publishedAt),
        eq(galleries.hubVisibility, true),
      ),
    )
    .orderBy(asc(photographerProfiles.displayName), asc(galleries.createdAt));
  const covers = await galleryCovers(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({ ...r, cover: covers.get(r.id) ?? null }));
}
