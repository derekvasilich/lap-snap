import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  events,
  feeSchedules,
  galleries,
  orderItems,
  orders,
  cameraClockOffsets,
  passings,
  photos,
  photoTags,
  raceParticipants,
  races,
  trainingLabels,
  type AnyDatabase,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { DEMO, seedDemo } from '../test/seed';
import {
  confirmTag,
  deleteGallery,
  deletePhoto,
  listCameraClocks,
  setClockOverride,
  listGalleryPhotos,
  ownedOriginalKey,
  photoStatusCounts,
  taggingProgress,
  removeTag,
  setGalleryPublished,
  tagPhotoByBib,
} from './gallery-photos';
import { getMyGallery, listMyGalleries, upsertUser } from './photographer';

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
    .values({ photographerId: owner, eventId: event!.id, slug: 'g', singlePriceCents: 1500 })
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
    expect(result).toEqual({
      ok: true,
      value: { fullName: rider.fullName, lapNumber: 2, galleryId },
    });
    expect(await db.$count(trainingLabels, eq(trainingLabels.photoId, photoId))).toBe(1);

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
    expect(await removeTag(db, stranger, tag!.id)).toBeNull();
    expect(await removeTag(db, owner, 'nope')).toBeNull();
    expect(await removeTag(db, owner, tag!.id)).toBe(galleryId);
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

  it('counts photos read by the tagger and photos with no capture time', async () => {
    const list = await listGalleryPhotos(db, owner, galleryId);
    const untimed = list.filter((p) => !p.capturedAtCorrected).length;
    expect(untimed).toBeGreaterThan(0);
    await db.update(photos).set({ platesReadAt: new Date() }).where(eq(photos.id, list[0]!.id));
    try {
      expect(await taggingProgress(db, owner, galleryId)).toEqual({
        photos: seq,
        read: 1,
        untimed,
      });
      const none = { photos: 0, read: 0, untimed: 0 };
      expect(await taggingProgress(db, stranger, galleryId)).toEqual(none);
      expect(await taggingProgress(db, owner, 'bad')).toEqual(none);
    } finally {
      await db.update(photos).set({ platesReadAt: null }).where(eq(photos.id, list[0]!.id));
    }
  });
});

describe('publishing', () => {
  it('needs a ready photo, keeps the first publish date, and unpublishes to draft', async () => {
    const [ev] = await db.select().from(events).where(eq(events.slug, DEMO.zone4EventSlug));
    const [empty] = await db
      .insert(galleries)
      .values({ photographerId: stranger, eventId: ev!.id, slug: 'empty', singlePriceCents: 1000 })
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

describe('viewing originals', () => {
  it("gives the owner the original's key, and nobody else", async () => {
    const photoId = await addPhoto(null);
    expect(await ownedOriginalKey(db, owner, photoId)).toBe(`originals/${galleryId}/${seq}.jpg`);
    expect(await ownedOriginalKey(db, stranger, photoId)).toBeNull();
    expect(await ownedOriginalKey(db, owner, 'not-a-uuid')).toBeNull();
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
        downloadToken: 'sold-photo-test-token',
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

describe('reviewing machine tags', () => {
  async function machineTag(state: 'auto' | 'possible') {
    const photoId = await addPhoto(null);
    const [participant] = await db
      .select({ id: raceParticipants.id })
      .from(raceParticipants)
      .where(eq(raceParticipants.bib, rider.bib));
    const [tag] = await db
      .insert(photoTags)
      .values({ photoId, participantId: participant!.id, source: 'ocr', confidence: 0.7, state })
      .returning({ id: photoTags.id });
    return { photoId, tagId: tag!.id };
  }

  it('confirms a plate read and records it as a training example', async () => {
    const { photoId, tagId } = await machineTag('possible');
    expect(await confirmTag(db, stranger, tagId)).toBeNull();
    expect(await confirmTag(db, owner, 'nope')).toBeNull();
    expect(await confirmTag(db, owner, tagId)).toBe(galleryId);
    const [tag] = await db.select().from(photoTags).where(eq(photoTags.id, tagId));
    expect(tag).toMatchObject({ state: 'confirmed', source: 'ocr', createdBy: owner });
    const [label] = await db
      .select()
      .from(trainingLabels)
      .where(eq(trainingLabels.photoId, photoId));
    expect(label).toMatchObject({ bib: rider.bib, labelSource: 'manual' });
  });

  it('rejects (not deletes) a machine tag so tagging never brings it back', async () => {
    const { photoId, tagId } = await machineTag('auto');
    expect(await removeTag(db, owner, tagId)).toBe(galleryId);
    const [tag] = await db.select().from(photoTags).where(eq(photoTags.id, tagId));
    expect(tag!.state).toBe('rejected');
    const listed = await listGalleryPhotos(db, owner, galleryId);
    expect(listed.find((p) => p.id === photoId)!.tags).toEqual([]);
  });
});

describe('camera clocks', () => {
  it('lists cameras with solved offsets and takes manual overrides', async () => {
    const shooter = await upsertUser(db, {
      sub: 'gp-clock',
      email: 'clock@example.com',
      name: null,
    });
    const [ev] = await db.select().from(events).where(eq(events.slug, DEMO.zone4EventSlug));
    const [g] = await db
      .insert(galleries)
      .values({ photographerId: shooter, eventId: ev!.id, slug: 'g', singlePriceCents: 1000 })
      .returning({ id: galleries.id });
    const gid = g!.id;
    const at = new Date('2025-10-05T13:40:00');
    await db.insert(photos).values([
      {
        galleryId: gid,
        originalKey: 'k1',
        sha256: 'c1'.repeat(32),
        capturedAtRaw: at,
        cameraSerial: 'SN1',
        cameraModel: 'Canon EOS R6',
      },
      {
        galleryId: gid,
        originalKey: 'k2',
        sha256: 'c2'.repeat(32),
        capturedAtRaw: at,
        cameraSerial: 'SN1',
      },
      {
        galleryId: gid,
        originalKey: 'k3',
        sha256: 'c3'.repeat(32),
        capturedAtRaw: at,
        cameraModel: 'NIKON Z 6_2',
      },
      {
        galleryId: gid,
        originalKey: 'k4',
        sha256: 'c4'.repeat(32),
        capturedAtRaw: null,
        cameraModel: 'Phone',
      },
    ]);
    await db.insert(cameraClockOffsets).values({
      galleryId: gid,
      cameraSerial: 'SN1',
      offsetMs: 3_620_000,
      residualMs: 300,
      nMatches: 42,
    });

    expect(await listCameraClocks(db, owner, gid)).toEqual([]);
    expect(await listCameraClocks(db, shooter, 'bad')).toEqual([]);
    expect(await listCameraClocks(db, shooter, gid)).toEqual([
      {
        camera: 'SN1',
        photos: 2,
        offsetMs: 3_620_000,
        residualMs: 300,
        matches: 42,
        manual: false,
      },
      {
        camera: 'NIKON Z 6_2',
        photos: 1,
        offsetMs: null,
        residualMs: null,
        matches: 0,
        manual: false,
      },
    ]);

    expect(await setClockOverride(db, owner, gid, 'SN1', 0)).toBe(false);
    expect(await setClockOverride(db, shooter, gid, 'Nope', 0)).toBe(false);
    expect(await setClockOverride(db, shooter, gid, 'NIKON Z 6_2', -3_600_000)).toBe(true);
    expect(await setClockOverride(db, shooter, gid, 'SN1', 60_000)).toBe(true);
    const clocks = await listCameraClocks(db, shooter, gid);
    expect(clocks.map((c) => [c.camera, c.offsetMs, c.manual])).toEqual([
      ['SN1', 60_000, true],
      ['NIKON Z 6_2', -3_600_000, true],
    ]);
    // Back to automatic: the solver's offset shows again.
    expect(await setClockOverride(db, shooter, gid, 'SN1', null)).toBe(true);
    expect((await listCameraClocks(db, shooter, gid))[0]).toMatchObject({
      offsetMs: 3_620_000,
      manual: false,
    });
  });
});

describe('deleting a gallery', () => {
  async function galleryWith(slug: string, n: number) {
    const [ev] = await db.select().from(events).where(eq(events.slug, DEMO.zone4EventSlug));
    const [g] = await db
      .insert(galleries)
      .values({ photographerId: owner, eventId: ev!.id, slug, singlePriceCents: 1000 })
      .returning({ id: galleries.id });
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const [p] = await db
        .insert(photos)
        .values({
          galleryId: g!.id,
          originalKey: `originals/${slug}/${i}.jpg`,
          previewKey: `previews/${slug}/${i}.jpg`,
          thumbKey: null,
          sha256: `${slug}-${i}`.padEnd(64, '0'),
          status: 'ready',
        })
        .returning({ id: photos.id });
      ids.push(p!.id);
    }
    return { id: g!.id, photos: ids };
  }

  it('removes an unsold gallery and everything in it, for its owner only', async () => {
    const g = await galleryWith('to-delete', 2);
    expect(await deleteGallery(db, stranger, g.id)).toBeNull();
    expect(await deleteGallery(db, owner, g.id)).toEqual({
      originals: ['originals/to-delete/0.jpg', 'originals/to-delete/1.jpg'],
      derivatives: ['previews/to-delete/0.jpg', 'previews/to-delete/1.jpg'],
    });
    expect(await db.$count(galleries, eq(galleries.id, g.id))).toBe(0);
    expect(await db.$count(photos, inArray(photos.id, g.photos))).toBe(0);
    expect(await deleteGallery(db, owner, g.id)).toBeNull();
    expect(await deleteGallery(db, owner, 'not-a-uuid')).toBeNull();
  });

  it('keeps sold photos for their buyers and archives the gallery', async () => {
    const g = await galleryWith('sold-some', 2);
    const [sold, unsold] = g.photos as [string, string];
    const [fees] = await db
      .insert(feeSchedules)
      .values({ version: 98, pctBps: 1000, fixedCents: 0, effectiveFrom: '2025-01-01' })
      .returning({ id: feeSchedules.id });
    const [order] = await db
      .insert(orders)
      .values({
        buyerEmail: 'buyer@example.com',
        downloadToken: 'sold-gallery-test-token',
        paymentProvider: 'stripe',
        currency: 'CAD',
        subtotalCents: 1000,
        serviceFeeCents: 0,
        taxCents: 0,
        totalCents: 1000,
        feeScheduleId: fees!.id,
      })
      .returning({ id: orders.id });
    await db.insert(orderItems).values({
      orderId: order!.id,
      kind: 'photo',
      photographerId: owner,
      galleryId: g.id,
      photoId: sold,
      listPriceCents: 1000,
      photographerCreditCents: 900,
    });

    expect(await deleteGallery(db, owner, g.id)).toEqual({
      originals: ['originals/sold-some/1.jpg'], // the buyer still downloads the sold one
      derivatives: ['previews/sold-some/0.jpg', 'previews/sold-some/1.jpg'],
    });
    expect(await db.$count(photos, eq(photos.id, unsold))).toBe(0);
    const [kept] = await db.select().from(photos).where(eq(photos.id, sold));
    expect(kept).toMatchObject({ status: 'deleted', previewKey: null });
    const [archived] = await db.select().from(galleries).where(eq(galleries.id, g.id));
    expect(archived).toMatchObject({ state: 'archived', hubVisibility: false });
    expect(archived!.slug).not.toBe('sold-some'); // the address is free again
    // Gone from the photographer's pages, and can't be deleted twice.
    expect(await getMyGallery(db, owner, g.id)).toBeNull();
    expect((await listMyGalleries(db, owner)).some((x) => x.id === g.id)).toBe(false);
    expect(await deleteGallery(db, owner, g.id)).toBeNull();
  });
});
