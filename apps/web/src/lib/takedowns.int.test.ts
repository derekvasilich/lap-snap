import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { galleries, photos, takedownRequests, type AnyDatabase } from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { seedDemo } from '../test/seed';
import { requestRemoval } from './takedowns';

let testDb: TestDatabase;
let db: AnyDatabase;
let galleryId: string;
let photoId: string;

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
  galleryId = (await seedDemo(db)).galleryId;
  const [photo] = await db
    .select({ id: photos.id })
    .from(photos)
    .where(eq(photos.galleryId, galleryId))
    .limit(1);
  photoId = photo!.id;
});

afterAll(async () => {
  await testDb?.stop();
});

describe('removal requests', () => {
  it('saves a request on a public photo, with what support needs', async () => {
    const saved = await requestRemoval(db, {
      photoId,
      email: ' Jo@Example.com',
      reason: 'me',
      details: 'Not my best moment',
    });
    expect(saved).toMatchObject({
      reason: 'It’s me and I’d like it taken down',
      eventName: expect.any(String),
      photographerName: 'Demo Photographer',
    });
    const [row] = await db
      .select()
      .from(takedownRequests)
      .where(eq(takedownRequests.id, saved!.id));
    expect(row).toMatchObject({
      photoId,
      requesterEmail: 'jo@example.com',
      reason: 'It’s me and I’d like it taken down: Not my best moment',
      status: 'open',
    });
    const plain = await requestRemoval(db, {
      photoId,
      email: 'a@b.co',
      reason: 'other',
      details: null,
    });
    const [other] = await db
      .select()
      .from(takedownRequests)
      .where(eq(takedownRequests.id, plain!.id));
    expect(other!.reason).toBe('Something else');
  });

  it('refuses photos that are not public, and nonsense ids', async () => {
    const request = { photoId, email: 'a@b.co', reason: 'other' as const, details: null };
    expect(await requestRemoval(db, { ...request, photoId: 'nope' })).toBeNull();
    await db.update(galleries).set({ state: 'draft' }).where(eq(galleries.id, galleryId));
    expect(await requestRemoval(db, request)).toBeNull();
  });
});
