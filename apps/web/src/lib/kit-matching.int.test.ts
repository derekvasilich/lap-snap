import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  detectedRiders,
  events,
  galleries,
  galleryRaces,
  photos,
  races,
  type AnyDatabase,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { DEMO, seedDemo } from '../test/seed';
import { kitMatchingStatus, unprintedPhotoIds } from './kit-matching';
import { upsertUser } from './photographer';
import { listEventWaves } from './waves';

let testDb: TestDatabase;
let db: AnyDatabase;
let galleryId: string;
let eventId: string;

const race = async (name: string) =>
  (
    await db
      .select()
      .from(races)
      .where(and(eq(races.eventId, eventId), eq(races.name, name)))
  )[0]!;

async function scope(...names: string[]) {
  await db.delete(galleryRaces).where(eq(galleryRaces.galleryId, galleryId));
  for (const name of names) {
    await db.insert(galleryRaces).values({ galleryId, raceId: (await race(name)).id });
  }
}

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
  await seedDemo(db);
  const owner = await upsertUser(db, { sub: 'kit-owner', email: 'kit@example.com', name: null });
  const [ev] = await db.select().from(events).where(eq(events.slug, DEMO.zone4EventSlug));
  eventId = ev!.id;
  const [g] = await db
    .insert(galleries)
    .values({ photographerId: owner, eventId, slug: 'kit', singlePriceCents: 1000 })
    .returning({ id: galleries.id });
  galleryId = g!.id;
});

afterAll(async () => {
  await testDb?.stop();
});

describe('kit matching status', () => {
  it('is off for a whole-day gallery when minors raced that day', async () => {
    const status = await kitMatchingStatus(db, galleryId);
    expect(status.setting).toBe(true);
    expect(status.on).toBe(false);
    expect(status.youthRaces).toContain('U17 Boys (15-16 yrs)');
  });

  it('is on for adult waves, off when a youth wave is added', async () => {
    await scope(DEMO.zone4RaceName);
    expect(await kitMatchingStatus(db, galleryId)).toEqual({
      setting: true,
      youthRaces: [],
      expired: false,
      on: true,
    });
    // U15 Boys started with U15 Girls, so ticking one brings in both.
    await scope(DEMO.zone4RaceName, 'U15 Girls (13-14 yrs)');
    expect(await kitMatchingStatus(db, galleryId)).toEqual({
      setting: true,
      youthRaces: ['U15 Boys (13-14 yrs)', 'U15 Girls (13-14 yrs)'],
      expired: false,
      on: false,
    });
  });

  it('is off for an adult race that started with a youth race (a mixed start)', async () => {
    const adult = await race(DEMO.zone4RaceName);
    const youth = await race('U17 Girls (15-16 yrs)');
    await db
      .update(races)
      .set({ actualStartAt: adult.actualStartAt })
      .where(eq(races.id, youth.id));
    try {
      await scope(DEMO.zone4RaceName);
      expect((await kitMatchingStatus(db, galleryId)).youthRaces).toEqual([
        'U17 Girls (15-16 yrs)',
      ]);
      const waves = await listEventWaves(db, eventId);
      const option = (name: string) => waves.find((w) => w.label === name)!;
      expect(option(DEMO.zone4RaceName).youth).toBe(true); // shown as youth in the picker
      expect(option('U17 Girls (15-16 yrs)').youth).toBe(true);
    } finally {
      await db
        .update(races)
        .set({ actualStartAt: youth.actualStartAt })
        .where(eq(races.id, youth.id));
    }
    const waves = await listEventWaves(db, eventId);
    expect(waves.find((w) => w.label === DEMO.zone4RaceName)!.youth).toBe(false);
  });

  it("follows the photographer's setting", async () => {
    await scope(DEMO.zone4RaceName);
    await db.update(galleries).set({ kitMatching: false }).where(eq(galleries.id, galleryId));
    expect(await kitMatchingStatus(db, galleryId)).toMatchObject({ setting: false, on: false });
    await db.update(galleries).set({ kitMatching: true }).where(eq(galleries.id, galleryId));
    expect((await kitMatchingStatus(db, galleryId)).on).toBe(true);
  });

  it('ends 30 days after the gallery is first published', async () => {
    const published = new Date('2026-10-01T12:00:00Z');
    await db.update(galleries).set({ publishedAt: published }).where(eq(galleries.id, galleryId));
    try {
      const at = (iso: string) => kitMatchingStatus(db, galleryId, new Date(iso));
      expect(await at('2026-10-30T12:00:00Z')).toMatchObject({ expired: false, on: true });
      expect(await at('2026-11-01T12:00:00Z')).toMatchObject({ expired: true, on: false });
    } finally {
      await db.update(galleries).set({ publishedAt: null }).where(eq(galleries.id, galleryId));
    }
  });
});

describe('photos to fingerprint', () => {
  it('lists photos with riders found but not fingerprinted, not plate-only boxes', async () => {
    const box = { x: 0.1, y: 0.1, w: 0.3, h: 0.6 };
    const plate = { x: 0.2, y: 0.3, w: 0.05, h: 0.04 };
    const [rider, plateOnly, printed] = await db
      .insert(photos)
      .values(
        ['a', 'b', 'c'].map((k) => ({
          galleryId,
          originalKey: `originals/kit/${k}.jpg`,
          sha256: k.padEnd(64, '0'),
          status: 'ready' as const,
        })),
      )
      .returning({ id: photos.id });
    await db.insert(detectedRiders).values([
      { photoId: rider!.id, bbox: box, numberRegions: [plate] },
      { photoId: plateOnly!.id, bbox: plate, numberRegions: [plate] },
      { photoId: printed!.id, bbox: box, numberRegions: [], embedding: Array(768).fill(0.1) },
    ]);
    expect(await unprintedPhotoIds(db, galleryId)).toEqual([rider!.id]);
  });
});
