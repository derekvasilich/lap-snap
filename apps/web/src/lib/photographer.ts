/**
 * Photographer-side data: accounts, profiles, galleries, manually created events.
 * Every gallery function takes the acting user's id and only touches that user's galleries.
 */
import { and, asc, desc, eq, like, or, sql } from 'drizzle-orm';
import { findRegion, slugify, uniqueSlug } from '@lapsnap/core';
import { listPhotographerGalleries } from './public-gallery';
import { enumNe } from './db-enums';
import {
  events,
  galleries,
  galleryRaces,
  photographerProfiles,
  photos,
  races,
  userRoles,
  users,
  type AnyDatabase,
} from '@lapsnap/db';
import { PHOTOGRAPHER_TERMS_VERSION } from './policies';
import type { CustomEventInput, GalleryInput, ProfileInput } from './schemas';

// ── Users ──────────────────────────────────────────────────────────────────────────────────

export interface Identity {
  sub: string;
  email: string;
  name: string | null;
}

/** Create or refresh the user for a verified sign-in. */
export async function upsertUser(db: AnyDatabase, identity: Identity): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ cognitoSub: identity.sub, email: identity.email, displayName: identity.name })
    .onConflictDoUpdate({ target: users.cognitoSub, set: { email: identity.email } })
    .returning({ id: users.id });
  return row!.id;
}

// ── Profiles ───────────────────────────────────────────────────────────────────────────────

export async function getProfile(db: AnyDatabase, userId: string) {
  const [profile] = await db
    .select()
    .from(photographerProfiles)
    .where(eq(photographerProfiles.userId, userId));
  return profile ?? null;
}

/** Whether the photographer has agreed to the terms in force now. */
export const termsCurrent = (profile: { termsVersion: string | null } | null) =>
  profile?.termsVersion === PHOTOGRAPHER_TERMS_VERSION;

export type SaveResult<T = void> =
  { ok: true; value: T } | { ok: false; field: string; message: string };

export async function saveProfile(
  db: AnyDatabase,
  userId: string,
  input: ProfileInput,
): Promise<SaveResult> {
  const [taken] = await db
    .select({ userId: photographerProfiles.userId })
    .from(photographerProfiles)
    .where(eq(photographerProfiles.slug, input.slug));
  if (taken && taken.userId !== userId) {
    return { ok: false, field: 'slug', message: 'That address is taken' };
  }
  const agreed = termsCurrent(await getProfile(db, userId));
  if (!agreed && !input.acceptTerms) {
    return {
      ok: false,
      field: 'acceptTerms',
      message: 'Agree to the photographer terms to continue',
    };
  }
  const values = {
    slug: input.slug,
    displayName: input.displayName,
    bio: input.bio,
    homeRegion: input.homeRegion,
    disciplines: input.disciplines,
    instagramUrl: input.instagramUrl,
    websiteUrl: input.websiteUrl,
    defaultSinglePriceCents: input.defaultSinglePrice,
    ...(!agreed && { termsVersion: PHOTOGRAPHER_TERMS_VERSION, termsAcceptedAt: new Date() }),
  };
  await db.transaction(async (tx) => {
    await tx
      .insert(photographerProfiles)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: photographerProfiles.userId, set: values });
    await tx.insert(userRoles).values({ userId, role: 'photographer' }).onConflictDoNothing();
  });
  return { ok: true, value: undefined };
}

export async function getPublicProfile(db: AnyDatabase, slug: string) {
  const [profile] = await db
    .select()
    .from(photographerProfiles)
    .where(eq(photographerProfiles.slug, slug));
  if (!profile) return null;
  const published = await listPhotographerGalleries(db, profile.userId);
  return { profile, galleries: published };
}

// ── Galleries ──────────────────────────────────────────────────────────────────────────────

/** Ready photos in the gallery row of the current query. */
const photoCount = () =>
  sql<number>`(select count(*) from ${photos} p where p.gallery_id = "galleries"."id" and p.status = 'ready')`.mapWith(
    Number,
  );

export async function listMyGalleries(db: AnyDatabase, userId: string) {
  return db
    .select({
      id: galleries.id,
      title: galleries.title,
      state: galleries.state,
      eventSlug: events.slug,
      eventName: events.name,
      startsOn: events.startsOn,
      photoCount: photoCount(),
    })
    .from(galleries)
    .innerJoin(events, eq(events.id, galleries.eventId))
    .where(
      and(
        eq(galleries.photographerId, userId),
        enumNe(galleries.state, 'archived', 'gallery_state'),
      ),
    )
    .orderBy(desc(events.startsOn), asc(events.name), asc(galleries.createdAt));
}

export async function getEventForGallery(db: AnyDatabase, slug: string) {
  const [event] = await db
    .select({
      id: events.id,
      slug: events.slug,
      name: events.name,
      startsOn: events.startsOn,
      locationName: events.locationName,
      discipline: events.discipline,
      mediaAccreditationRequired: events.mediaAccreditationRequired,
      mediaAccreditationUrl: events.mediaAccreditationUrl,
    })
    .from(events)
    .where(eq(events.slug, slug));
  return event ?? null;
}

// ── "Which waves did you shoot?" ───────────────────────────────────────────────────────────

export { listEventWaves, type WaveOption } from './waves';

/** The races a gallery is limited to; empty means the whole event. */
export async function getGalleryRaceIds(db: AnyDatabase, galleryId: string): Promise<string[]> {
  const rows = await db
    .select({ raceId: galleryRaces.raceId })
    .from(galleryRaces)
    .where(eq(galleryRaces.galleryId, galleryId));
  return rows.map((r) => r.raceId);
}

/** Store the gallery's races. Every race (or none) is stored as no rows: the whole event, which
 * keeps including races added by a later re-import. */
async function saveGalleryRaces(
  db: AnyDatabase,
  galleryId: string,
  eventId: string,
  raceIds: string[],
): Promise<void> {
  const eventRaces = raceIds.length
    ? await db.select({ id: races.id }).from(races).where(eq(races.eventId, eventId))
    : [];
  const valid = new Set(eventRaces.map((r) => r.id));
  const chosen = raceIds.filter((id) => valid.has(id));
  const scope = chosen.length === valid.size ? [] : chosen;
  await db.transaction(async (tx) => {
    await tx.delete(galleryRaces).where(eq(galleryRaces.galleryId, galleryId));
    if (scope.length) {
      await tx.insert(galleryRaces).values(scope.map((raceId) => ({ galleryId, raceId })));
    }
  });
}

function galleryValues(input: GalleryInput) {
  return {
    title: input.title,
    singlePriceCents: input.singlePrice!,
    wholeRaceBundlePriceCents: input.wholeRaceBundlePrice,
    packages: input.packages,
    hubVisibility: input.hubVisibility,
    crossPhotographerBundles: input.crossPhotographerBundles,
    accreditationConfirmed: input.accreditationConfirmed,
    kitMatching: input.kitMatching,
  };
}

/** The gallery's URL slug: its title's, or the event's when untitled; "-2", "-3"… when the
 *  photographer already has a gallery there (other than `exceptId`, the one being renamed). */
export async function gallerySlug(
  db: AnyDatabase,
  userId: string,
  title: string | null | undefined,
  eventSlug: string,
  exceptId?: string,
): Promise<string> {
  const base = title?.trim() ? slugify(title) : eventSlug;
  const taken = await db
    .select({ slug: galleries.slug })
    .from(galleries)
    .where(
      and(
        eq(galleries.photographerId, userId),
        or(eq(galleries.slug, base), like(galleries.slug, `${base}-%`)),
        exceptId ? sql`${galleries.id} <> ${exceptId}` : undefined,
      ),
    );
  return uniqueSlug(base, new Set(taken.map((t) => t.slug)));
}

function checkAccreditation(
  event: { mediaAccreditationRequired: boolean },
  input: GalleryInput,
): SaveResult<never> | null {
  return event.mediaAccreditationRequired && !input.accreditationConfirmed
    ? {
        ok: false,
        field: 'accreditationConfirmed',
        message: 'This event requires media accreditation to sell photos',
      }
    : null;
}

/** One gallery per photographer per event: returns the existing one if already created. */
export async function createGallery(
  db: AnyDatabase,
  userId: string,
  eventSlug: string,
  input: GalleryInput,
): Promise<SaveResult<string>> {
  const event = await getEventForGallery(db, eventSlug);
  if (!event) return { ok: false, field: 'form', message: 'Event not found' };
  const rejected = checkAccreditation(event, input);
  if (rejected) return rejected;
  const [row] = await db
    .insert(galleries)
    .values({
      photographerId: userId,
      eventId: event.id,
      slug: await gallerySlug(db, userId, input.title, event.slug),
      ...galleryValues(input),
    })
    .returning({ id: galleries.id });
  await saveGalleryRaces(db, row!.id, event.id, input.waves);
  return { ok: true, value: row!.id };
}

export async function getMyGallery(db: AnyDatabase, userId: string, galleryId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(galleryId)) return null;
  const [row] = await db
    .select({
      gallery: galleries,
      event: {
        slug: events.slug,
        name: events.name,
        startsOn: events.startsOn,
        locationName: events.locationName,
        mediaAccreditationRequired: events.mediaAccreditationRequired,
        mediaAccreditationUrl: events.mediaAccreditationUrl,
      },
      photoCount: photoCount(),
    })
    .from(galleries)
    .innerJoin(events, eq(events.id, galleries.eventId))
    .where(
      and(
        eq(galleries.id, galleryId),
        eq(galleries.photographerId, userId),
        enumNe(galleries.state, 'archived', 'gallery_state'), // deleted, kept only for its sales
      ),
    );
  return row ?? null;
}

export async function updateGallery(
  db: AnyDatabase,
  userId: string,
  galleryId: string,
  input: GalleryInput,
): Promise<SaveResult> {
  const current = await getMyGallery(db, userId, galleryId);
  if (!current) return { ok: false, field: 'form', message: 'Gallery not found' };
  const rejected = checkAccreditation(current.event, input);
  if (rejected) return rejected;
  // The URL follows the title until the gallery is first published; then links are out there.
  const slug =
    current.gallery.publishedAt === null && (input.title ?? null) !== current.gallery.title
      ? await gallerySlug(db, userId, input.title, current.event.slug, galleryId)
      : current.gallery.slug;
  await db
    .update(galleries)
    .set({ ...galleryValues(input), slug })
    .where(and(eq(galleries.id, galleryId), eq(galleries.photographerId, userId)));
  if (input.wavesShown) {
    await saveGalleryRaces(db, galleryId, current.gallery.eventId, input.waves);
  }
  return { ok: true, value: undefined };
}

// ── Events created by hand (races without supported online results) ───────────────────────

export async function createCustomEvent(
  db: AnyDatabase,
  userId: string,
  input: CustomEventInput,
): Promise<string> {
  const year = input.startsOn.slice(0, 4);
  const base = slugify(input.name.includes(year) ? input.name : `${input.name} ${year}`);
  const taken = await db
    .select({ slug: events.slug })
    .from(events)
    .where(or(eq(events.slug, base), like(events.slug, `${base}-%`)));
  const [row] = await db
    .insert(events)
    .values({
      slug: uniqueSlug(base, new Set(taken.map((t) => t.slug))),
      name: input.name,
      startsOn: input.startsOn,
      locationName: input.locationName,
      country: input.region.country,
      region: input.region.code,
      timeZone: findRegion(input.region.country, input.region.code)?.timeZone ?? null,
      discipline: input.discipline,
      sourcePlatform: 'custom',
      createdBy: userId,
    })
    .returning({ slug: events.slug });
  return row!.slug;
}
