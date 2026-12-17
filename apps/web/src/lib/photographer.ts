/**
 * Photographer-side data: accounts, profiles, galleries, manually created events.
 * Every gallery function takes the acting user's id and only touches that user's galleries.
 */
import { and, asc, desc, eq, like, or, sql } from 'drizzle-orm';
import { slugify, uniqueSlug } from '@lapsnap/core';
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
  const values = {
    slug: input.slug,
    displayName: input.displayName,
    bio: input.bio,
    homeRegion: input.homeRegion,
    disciplines: input.disciplines,
    instagramUrl: input.instagramUrl,
    websiteUrl: input.websiteUrl,
    defaultSinglePriceCents: input.defaultSinglePrice,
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
  const published = await db
    .select({
      eventSlug: events.slug,
      eventName: events.name,
      startsOn: events.startsOn,
      locationName: events.locationName,
      discipline: events.discipline,
      title: galleries.title,
      photoCount: photoCount(),
    })
    .from(galleries)
    .innerJoin(events, eq(events.id, galleries.eventId))
    .where(and(eq(galleries.photographerId, profile.userId), eq(galleries.state, 'published')))
    .orderBy(desc(events.startsOn));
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
    .where(eq(galleries.photographerId, userId))
    .orderBy(desc(events.startsOn), asc(events.name));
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

/** One choice: a start wave with its categories, or a single race when results have no waves. */
export interface WaveOption {
  label: string;
  /** The categories in the wave, when it has more than one. */
  detail: string | null;
  raceIds: string[];
}

export async function listEventWaves(db: AnyDatabase, eventId: string): Promise<WaveOption[]> {
  const rows = await db
    .select({ id: races.id, name: races.name, wave: races.wave })
    .from(races)
    .where(eq(races.eventId, eventId))
    .orderBy(asc(races.sortOrder), asc(races.name));
  const waves = new Map<string, { names: string[]; raceIds: string[] }>();
  const single: WaveOption[] = [];
  for (const r of rows) {
    const wave = r.wave?.trim();
    if (!wave) {
      single.push({ label: r.name, detail: null, raceIds: [r.id] });
      continue;
    }
    const entry = waves.get(wave) ?? { names: [], raceIds: [] };
    entry.names.push(r.name);
    entry.raceIds.push(r.id);
    waves.set(wave, entry);
  }
  const byWave = [...waves.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([label, { names, raceIds }]) => ({
      label,
      detail: [...names].sort((a, b) => a.localeCompare(b)).join(', '),
      raceIds,
    }));
  return [...byWave, ...single];
}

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
  };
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
    .values({ photographerId: userId, eventId: event.id, ...galleryValues(input) })
    .onConflictDoNothing()
    .returning({ id: galleries.id });
  if (row) {
    await saveGalleryRaces(db, row.id, event.id, input.waves);
    return { ok: true, value: row.id };
  }
  const [existing] = await db
    .select({ id: galleries.id })
    .from(galleries)
    .where(and(eq(galleries.photographerId, userId), eq(galleries.eventId, event.id)));
  return { ok: true, value: existing!.id };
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
    .where(and(eq(galleries.id, galleryId), eq(galleries.photographerId, userId)));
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
  await db
    .update(galleries)
    .set(galleryValues(input))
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
      region: input.region,
      discipline: input.discipline,
      sourcePlatform: 'custom',
      createdBy: userId,
    })
    .returning({ slug: events.slug });
  return row!.slug;
}
