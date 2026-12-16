import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  events,
  feeSchedules,
  galleries,
  orderItems,
  orders,
  passings,
  photos,
  photoTags,
  raceParticipants,
  races,
  type AnyDatabase,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { DEMO, seedDemo } from '../test/seed';
import {
  deletePhoto,
  listGalleryPhotos,
  photoStatusCounts,
  removeTag,
  setGalleryPublished,
  tagPhotoByBib,
} from './gallery-photos';
import { upsertUser } from './photographer';

let testDb: TestDatabase;
let db: AnyDatabase;
let owner: string;
let stranger: string;
let galleryId: string;
let rider: { bib: string; fullName: string; raceId: string };
let lapLines: { lapNumber: number; passingAt: Date; position: number | null; gap: number | null }[];
let seq = 0;

async function addPhoto(capturedAt: Date | null, status: 'uploaded' | 'ready' = 'ready') {
  seq++;
  const [row] = await db
    .insert(photos)
    .values({
      galleryId,
      originalKey: `originals/${galleryId}/${seq}.jpg`,
      previewKey: status === 'ready' ? `previews/${galleryId}/${seq}.jpg` : null,
      thumbKey: status === 'ready' ? `thumbs/${galleryId}/${seq}.jpg` : null,
      sha256: String(seq).padStart(64, '0'),
      originalFilename: `IMG_${seq}.JPG`,
      capturedAtCorrected: capturedAt,
      status,
    })
    .returning({ id: photos.id });
  return row!.id;
}

const midway = (a: Date, b: Date) => new Date((a.getTime() + b.getTime()) / 2);

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
  await seedDemo(db);
  owner = await upsertUser(db, { sub: 'gp-owner', email: 'gp@example.com', name: null });
  stranger = await upsertUser(db, { sub: 'gp-stranger', email: 'gp2@example.com', name: null });
  const [event] = await db.select().from(events).where(eq(events.slug, DEMO.zone4EventSlug));
  const [g] = await db
    .insert(galleries)
    .values({ photographerId: owner, eventId: event!.id, singlePriceCents: 1500 })
    .returning({ id: galleries.id });
  galleryId = g!.id;

  // The race winner: finished every lap with absolute passing times.
  const [winner] = await db
    .select({
      id: raceParticipants.id,
      bib: raceParticipants.bib,
      fullName: raceParticipants.fullName,
      raceId: races.id,
    })
    .from(raceParticipants)
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(
      and(
        eq(races.eventId, event!.id),
        eq(races.name, DEMO.zone4RaceName),
        eq(raceParticipants.finalPlace, 1),
      ),
    );
  rider = winner!;
  lapLines = (
    await db
      .select({
        lapNumber: passings.lapNumber,
        passingAt: passings.passingAt,
        position: passings.positionAtPassing,
        gap: passings.gapToLeaderMs,
      })
      .from(passings)
      .where(and(eq(passings.participantId, winner!.id), isNotNull(passings.passingAt)))
      .orderBy(asc(passings.lapNumber))
  ).map((p) => ({ ...p, passingAt: p.passingAt! }));
});

afterAll(async () => {
  await testDb?.stop();
});

describe('manual plate tagging', () => {
  it('places the photo on the lap the rider was riding, with position and gap', async () => {
    expect(lapLines.length).toBeGreaterThanOrEqual(3);
    const [l1, l2] = lapLines;
    const photoId = await addPhoto(midway(l1!.passingAt, l2!.passingAt));
    const result = await tagPhotoByBib(db, owner, photoId, ` ${rider.bib} `);
    expect(result).toEqual({ ok: true, value: { fullName: rider.fullName, lapNumber: 2 } });

    const [tag] = await db.select().from(photoTags).where(eq(photoTags.photoId, photoId));
    expect(tag).toMatchObject({
      source: 'manual',
      state: 'confirmed',
      confidence: 1,
      raceId: rider.raceId,
      lapNumber: 2,
      positionAtCapture: l1!.position,
      gapToLeaderMs: l1!.gap,
      createdBy: owner,
    });

    // Tagging again updates the same tag rather than duplicating it.
    await tagPhotoByBib(db, owner, photoId, rider.bib);
    expect(await db.$count(photoTags, eq(photoTags.photoId, photoId))).toBe(1);
  });

  it('tags without a lap when the photo has no capture time or is after the finish', async () => {
    const noTime = await addPhoto(null);
    expect(await tagPhotoByBib(db, owner, noTime, rider.bib)).toMatchObject({
      ok: true,
      value: { lapNumber: null },
    });
    const podium = await addPhoto(new Date(lapLines.at(-1)!.passingAt.getTime() + 600_000));
    expect(await tagPhotoByBib(db, owner, podium, rider.bib)).toMatchObject({
      ok: true,
      value: { lapNumber: null },
    });
    const [tag] = await db.select().from(photoTags).where(eq(photoTags.photoId, podium));
    expect(tag).toMatchObject({ raceId: rider.raceId, lapNumber: null, positionAtCapture: null });
  });

  it('explains unknown plates and refuses other photographers', async () => {
    const photoId = await addPhoto(null);
    expect(await tagPhotoByBib(db, owner, photoId, '99999')).toEqual({
      ok: false,
      message: "No rider with plate 99999 in this event's results",
    });
    expect(await tagPhotoByBib(db, owner, photoId, '  ')).toEqual({
      ok: false,
      message: 'Enter a plate number',
    });
    expect(await tagPhotoByBib(db, stranger, photoId, rider.bib)).toEqual({
      ok: false,
      message: 'Photo not found',
    });
    expect(await tagPhotoByBib(db, owner, 'not-a-uuid', rider.bib)).toMatchObject({ ok: false });
  });

  it('removes tags only for the owner', async () => {
    const photoId = await addPhoto(null);
    await tagPhotoByBib(db, owner, photoId, rider.bib);
    const [tag] = await db.select().from(photoTags).where(eq(photoTags.photoId, photoId));
    expect(await removeTag(db, stranger, tag!.id)).toBe(false);
    expect(await removeTag(db, owner, 'nope')).toBe(false);
    expect(await removeTag(db, owner, tag!.id)).toBe(true);
    expect(await db.$count(photoTags, eq(photoTags.photoId, photoId))).toBe(0);
  });
});

describe('gallery listing', () => {
  it("lists the owner's photos in capture order with their tags", async () => {
    const list = await listGalleryPhotos(db, owner, galleryId);
    expect(list.length).toBe(seq);
    const timed = list.filter((p) => p.capturedAtCorrected);
    expect(timed.map((p) => p.capturedAtCorrected!.getTime())).toEqual(
      timed.map((p) => p.capturedAtCorrected!.getTime()).sort((a, b) => a - b),
    );
    expect(list.at(-1)!.capturedAtCorrected).toBeNull();
    expect(list[0]!.tags[0]).toMatchObject({
      bib: rider.bib,
      fullName: rider.fullName,
      raceName: DEMO.zone4RaceName,
      lapNumber: 2,
    });
    expect(await listGalleryPhotos(db, stranger, galleryId)).toEqual([]);
    expect(await listGalleryPhotos(db, owner, 'bad')).toEqual([]);
    expect(await photoStatusCounts(db, owner, galleryId)).toEqual({ ready: seq });
    expect(await photoStatusCounts(db, owner, 'bad')).toEqual({});
  });
});

describe('publishing', () => {
  it('needs a ready photo, keeps the first publish date, and unpublishes to draft', async () => {
    const [ev] = await db.select().from(events).where(eq(events.slug, DEMO.zone4EventSlug));
    const [empty] = await db
      .insert(galleries)
      .values({ photographerId: stranger, eventId: ev!.id, singlePriceCents: 1000 })
      .returning({ id: galleries.id });
    expect(await setGalleryPublished(db, stranger, empty!.id, true)).toEqual({
      ok: false,
      message: 'Upload at least one photo before publishing',
    });
    expect(await setGalleryPublished(db, stranger, galleryId, true)).toMatchObject({ ok: false });
    expect(await setGalleryPublished(db, owner, 'bad', true)).toMatchObject({ ok: false });

    expect(await setGalleryPublished(db, owner, galleryId, true)).toEqual({
      ok: true,
      value: undefined,
    });
    const [published] = await db.select().from(galleries).where(eq(galleries.id, galleryId));
    expect(published).toMatchObject({ state: 'published' });
    expect(published!.publishedAt).toBeInstanceOf(Date);

    await setGalleryPublished(db, owner, galleryId, false);
    await setGalleryPublished(db, owner, galleryId, true);
    const [again] = await db.select().from(galleries).where(eq(galleries.id, galleryId));
    expect(again!.publishedAt).toEqual(published!.publishedAt);
    await setGalleryPublished(db, owner, galleryId, false);
    const [draft] = await db.select().from(galleries).where(eq(galleries.id, galleryId));
    expect(draft!.state).toBe('draft');
  });
});

describe('deleting photos', () => {
  it('deletes an unsold photo and returns every stored file', async () => {
    const photoId = await addPhoto(null);
    await tagPhotoByBib(db, owner, photoId, rider.bib);
    expect(await deletePhoto(db, stranger, photoId)).toBeNull();
    expect(await deletePhoto(db, owner, photoId)).toEqual({
      original: `originals/${galleryId}/${seq}.jpg`,
      derivatives: [`previews/${galleryId}/${seq}.jpg`, `thumbs/${galleryId}/${seq}.jpg`],
    });
    expect(await db.$count(photos, eq(photos.id, photoId))).toBe(0);
    expect(await deletePhoto(db, owner, photoId)).toBeNull();
  });

  it("keeps a sold photo's original for the buyer and hides it", async () => {
    const photoId = await addPhoto(null);
    await tagPhotoByBib(db, owner, photoId, rider.bib);
    const [fees] = await db
      .insert(feeSchedules)
      .values({ version: 99, pctBps: 1000, fixedCents: 0, effectiveFrom: '2025-01-01' })
      .returning({ id: feeSchedules.id });
    const [order] = await db
      .insert(orders)
      .values({
        buyerEmail: 'buyer@example.com',
        paymentProvider: 'stripe',
        currency: 'CAD',
        subtotalCents: 1500,
        serviceFeeCents: 0,
        taxCents: 0,
        totalCents: 1500,
        feeScheduleId: fees!.id,
      })
      .returning({ id: orders.id });
    await db.insert(orderItems).values({
      orderId: order!.id,
      kind: 'photo',
      photographerId: owner,
      galleryId,
      photoId,
      listPriceCents: 1500,
      photographerCreditCents: 1350,
    });

    const removed = await deletePhoto(db, owner, photoId);
    expect(removed).toEqual({
      original: null,
      derivatives: [`previews/${galleryId}/${seq}.jpg`, `thumbs/${galleryId}/${seq}.jpg`],
    });
    const [kept] = await db.select().from(photos).where(eq(photos.id, photoId));
    expect(kept).toMatchObject({ status: 'deleted', previewKey: null, thumbKey: null });
    expect(await db.$count(photoTags, eq(photoTags.photoId, photoId))).toBe(0);
    expect((await listGalleryPhotos(db, owner, galleryId)).some((p) => p.id === photoId)).toBe(
      false,
    );
    expect(await deletePhoto(db, owner, photoId)).toBeNull();
  });
});
