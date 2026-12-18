import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  events,
  galleries,
  photographerProfiles,
  photos,
  photoTags,
  raceParticipants,
  races,
  riderOptouts,
  type AnyDatabase,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { seedDemo } from '../test/seed';
import { clearGalleryCover, setGalleryCover } from './gallery-photos';
import { upsertUser } from './photographer';
import {
  galleryCovers,
  getPhotographerGallery,
  listEventGalleries,
  listPhotographerGalleries,
} from './public-gallery';

const EVENT = 'christie-cross-2026';
const SLUG = 'pat-pictures';

let testDb: TestDatabase;
let db: AnyDatabase;
let owner: string;
let stranger: string;
let eventId: string;
let galleryId: string;
let riders: { id: string; bib: string; fullName: string; raceId: string }[];
const shot: Record<'one' | 'two' | 'hidden' | 'none', string> = {
  one: '',
  two: '',
  hidden: '',
  none: '',
};
let seq = 0;

async function addPhoto(tagged: typeof riders, capturedAt: Date | null = null) {
  seq++;
  const [row] = await db
    .insert(photos)
    .values({
      galleryId,
      originalKey: `originals/${galleryId}/${seq}.jpg`,
      previewKey: `previews/${galleryId}/${seq}.jpg`,
      thumbKey: `thumbs/${galleryId}/${seq}.jpg`,
      sha256: `pg${seq}`.padStart(64, '0'),
      originalFilename: `IMG_${seq}.JPG`,
      capturedAtCorrected: capturedAt,
      status: 'ready',
    })
    .returning({ id: photos.id });
  for (const rider of tagged) {
    await db.insert(photoTags).values({
      photoId: row!.id,
      participantId: rider.id,
      raceId: rider.raceId,
      source: 'ocr',
      confidence: 0.95,
      state: 'auto',
    });
  }
  return row!.id;
}

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
  await seedDemo(db);
  owner = await upsertUser(db, { sub: 'pg-owner', email: 'pg@example.com', name: null });
  stranger = await upsertUser(db, { sub: 'pg-stranger', email: 'pg2@example.com', name: null });
  await db.insert(photographerProfiles).values({ userId: owner, slug: SLUG, displayName: 'Pat' });
  const [event] = await db.select().from(events).where(eq(events.slug, EVENT));
  eventId = event!.id;
  const [g] = await db
    .insert(galleries)
    .values({
      photographerId: owner,
      eventId,
      slug: EVENT,
      singlePriceCents: 900,
      state: 'published',
      publishedAt: new Date(),
    })
    .returning({ id: galleries.id });
  galleryId = g!.id;

  riders = await db
    .select({
      id: raceParticipants.id,
      bib: raceParticipants.bib,
      fullName: raceParticipants.fullName,
      raceId: raceParticipants.raceId,
    })
    .from(raceParticipants)
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(eq(races.eventId, eventId))
    .orderBy(asc(raceParticipants.bib))
    .limit(3);
  const [a, b, c] = riders as [(typeof riders)[0], (typeof riders)[0], (typeof riders)[0]];
  shot.one = await addPhoto([a]);
  shot.two = await addPhoto([a, b]);
  shot.hidden = await addPhoto([c]);
  shot.none = await addPhoto([]);
  // Rider c opted out (verified), so their photo is never shown.
  await db.insert(riderOptouts).values({
    participantId: c.id,
    fullName: c.fullName,
    email: 'c@example.com',
    verifiedAt: new Date(),
  });
});

afterAll(async () => {
  await testDb?.stop();
});

const coverOf = async () => (await galleryCovers(db, [galleryId])).get(galleryId)?.photoId;

describe('gallery cover', () => {
  it("picks the photo with the most riders tagged, or the photographer's choice", async () => {
    expect(await coverOf()).toBe(shot.two);

    expect(await setGalleryCover(db, stranger, shot.none)).toBe(false);
    expect(await coverOf()).toBe(shot.two);

    expect(await setGalleryCover(db, owner, shot.none)).toBe(true);
    expect(await coverOf()).toBe(shot.none);

    await clearGalleryCover(db, stranger, galleryId);
    expect(await coverOf()).toBe(shot.none);
    await clearGalleryCover(db, owner, galleryId);
    expect(await coverOf()).toBe(shot.two);
  });

  it('never shows a photo of a rider who opted out, even when chosen', async () => {
    expect(await setGalleryCover(db, owner, shot.hidden)).toBe(true);
    expect(await coverOf()).toBe(shot.two);
    await clearGalleryCover(db, owner, galleryId);
  });
});

describe('the gallery page', () => {
  it('shows every photo except ones of opted-out riders, with a rider search', async () => {
    const page = await getPhotographerGallery(db, SLUG, EVENT);
    expect(page!.photoCount).toBe(3);
    const shown = page!.sections.flatMap((s) => s.photos.map((p) => p.id));
    expect(shown.sort()).toEqual([shot.one, shot.two, shot.none].sort());
    expect(page!.search).toBeNull();
    expect(page!.gallery).toMatchObject({ photographerName: 'Pat', singlePriceCents: 900 });

    const [a, b] = riders as [(typeof riders)[0], (typeof riders)[0]];
    const byPlate = await getPhotographerGallery(db, SLUG, EVENT, ` ${a.bib} `);
    expect(byPlate!.search!.photos.map((p) => p.id).sort()).toEqual([shot.one, shot.two].sort());
    expect(byPlate!.search!.riders).toEqual([expect.objectContaining({ bib: a.bib })]);

    const byName = await getPhotographerGallery(db, SLUG, EVENT, b.fullName.toUpperCase());
    expect(byName!.search!.photos.map((p) => p.id)).toEqual([shot.two]);

    const hidden = riders[2]!;
    const optedOut = await getPhotographerGallery(db, SLUG, EVENT, hidden.bib);
    expect(optedOut!.search!.photos).toEqual([]);
  });

  it("finds each of a photographer's galleries at an event by its own address", async () => {
    const [youth] = await db
      .insert(galleries)
      .values({
        photographerId: owner,
        eventId,
        slug: 'youth-waves',
        title: 'Youth waves',
        singlePriceCents: 900,
        state: 'published',
        publishedAt: new Date(),
      })
      .returning({ id: galleries.id });
    try {
      expect((await getPhotographerGallery(db, SLUG, 'youth-waves'))!.gallery).toMatchObject({
        id: youth!.id,
        slug: 'youth-waves',
        title: 'Youth waves',
        eventSlug: EVENT,
      });
      expect((await getPhotographerGallery(db, SLUG, EVENT))!.gallery.id).toBe(galleryId);
      expect((await listEventGalleries(db, eventId)).map((g) => [g.slug, g.title])).toEqual([
        [EVENT, null],
        ['youth-waves', 'Youth waves'],
      ]);
      expect(await listPhotographerGalleries(db, owner)).toHaveLength(2);
    } finally {
      await db.delete(galleries).where(eq(galleries.id, youth!.id));
    }
  });

  it('lists the gallery on the profile and the event, unless it is unlisted or a draft', async () => {
    expect((await listPhotographerGalleries(db, owner)).map((g) => g.id)).toEqual([galleryId]);
    const onEvent = await listEventGalleries(db, eventId);
    expect(onEvent).toEqual([
      expect.objectContaining({ id: galleryId, photographerSlug: SLUG, photoCount: 3 }),
    ]);

    // Off the event hub, but still reachable from the photographer's own pages.
    await db.update(galleries).set({ hubVisibility: false }).where(eq(galleries.id, galleryId));
    expect(await listEventGalleries(db, eventId)).toEqual([]);
    expect(await getPhotographerGallery(db, SLUG, EVENT)).not.toBeNull();

    await db.update(galleries).set({ state: 'draft' }).where(eq(galleries.id, galleryId));
    expect(await getPhotographerGallery(db, SLUG, EVENT)).toBeNull();
    expect(await listPhotographerGalleries(db, owner)).toEqual([]);
    expect(await getPhotographerGallery(db, 'nobody', EVENT)).toBeNull();
  });
});
