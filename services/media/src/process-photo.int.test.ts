import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  events,
  galleries,
  photographerProfiles,
  photos,
  users,
  type AnyDatabase,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { inlinePhotoQueue } from './photo-queue';
import { previewKey, processPhoto, thumbKey } from './process-photo';
import type { PhotoStorage } from './storage';
import { testJpeg } from './test-images';

let testDb: TestDatabase;
let db: AnyDatabase;
let galleryId: string;
const objects = new Map<string, Uint8Array>();
const storage: PhotoStorage = {
  async getOriginal(key) {
    const body = objects.get(key);
    if (!body) throw new Error(`NoSuchKey: ${key}`);
    return body;
  },
  async putDerivative(key, body) {
    objects.set(key, body);
  },
};

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
  const [user] = await db
    .insert(users)
    .values({ cognitoSub: 'p1', email: 'p1@example.com' })
    .returning();
  await db
    .insert(photographerProfiles)
    .values({ userId: user!.id, slug: 'sam', displayName: 'Sam Shutter' });
  const [event] = await db
    .insert(events)
    .values({
      slug: 'hardwood-2025',
      name: 'Hardwood',
      startsOn: '2025-10-05',
      discipline: 'cx',
      sourcePlatform: 'custom',
    })
    .returning();
  const [gallery] = await db
    .insert(galleries)
    .values({ photographerId: user!.id, eventId: event!.id, slug: 'g', singlePriceCents: 1200 })
    .returning();
  galleryId = gallery!.id;
});

afterAll(async () => {
  await testDb?.stop();
});

async function upload(name: string, image: Uint8Array) {
  const key = `originals/${galleryId}/${name}.jpg`;
  objects.set(key, image);
  const [photo] = await db
    .insert(photos)
    .values({ galleryId, originalKey: key, sha256: name, originalFilename: `${name}.JPG` })
    .returning({ id: photos.id });
  return photo!.id;
}

describe('processPhoto', () => {
  it('records camera metadata and stores watermarked derivatives', async () => {
    const id = await upload(
      'a',
      await testJpeg({
        exif: {
          IFD0: { Make: 'NIKON CORPORATION', Model: 'NIKON Z 6_2' },
          IFD2: { DateTimeOriginal: '2025:10:05 10:12:33', SubSecTimeOriginal: '45' },
        },
      }),
    );
    const result = await processPhoto({ db, storage }, id);
    // No offset in the EXIF: interpreted in the default zone (Toronto, EDT in October).
    expect(result).toEqual({
      status: 'processed',
      photoId: id,
      capturedAtMs: Date.UTC(2025, 9, 5, 14, 12, 33, 450),
    });
    const [photo] = await db.select().from(photos).where(eq(photos.id, id));
    expect(photo).toMatchObject({
      status: 'ready',
      width: 3000,
      height: 2000,
      cameraModel: 'NIKON Z 6_2',
      previewKey: previewKey(galleryId, id),
      thumbKey: thumbKey(galleryId, id),
    });
    expect(photo!.capturedAtCorrected?.getTime()).toBe(Date.UTC(2025, 9, 5, 14, 12, 33, 450));
    // Wall-clock time exactly as the camera wrote it.
    expect(photo!.capturedAtRaw?.toISOString()).toBe('2025-10-05T10:12:33.450Z');
    const preview = await sharp(objects.get(previewKey(galleryId, id))!).metadata();
    expect(preview.width).toBe(1600);
  });

  it('is safe to re-run, and keeps hidden photos hidden', async () => {
    const id = await upload('b', await testJpeg());
    await db.update(photos).set({ status: 'hidden' }).where(eq(photos.id, id));
    await processPhoto({ db, storage }, id);
    await processPhoto({ db, storage }, id);
    const [photo] = await db.select().from(photos).where(eq(photos.id, id));
    expect(photo).toMatchObject({
      status: 'hidden',
      capturedAtRaw: null,
      capturedAtCorrected: null,
    });
  });

  it('puts the photo back to "uploaded" when processing fails', async () => {
    const id = await upload('c', new TextEncoder().encode('not an image'));
    await expect(processPhoto({ db, storage }, id)).rejects.toThrow();
    const [photo] = await db.select().from(photos).where(eq(photos.id, id));
    expect(photo!.status).toBe('uploaded');
  });

  it('skips missing and deleted photos', async () => {
    await expect(
      processPhoto({ db, storage }, '00000000-0000-0000-0000-000000000000'),
    ).resolves.toMatchObject({ status: 'skipped', reason: 'photo not found' });
    const id = await upload('d', await testJpeg());
    await db.update(photos).set({ status: 'deleted' }).where(eq(photos.id, id));
    await expect(processPhoto({ db, storage }, id)).resolves.toMatchObject({
      status: 'skipped',
      reason: 'photo deleted',
    });
  });

  it('processes inline through the local queue, then hands the photo to tagging', async () => {
    const id = await upload('e', await testJpeg());
    const tagged: string[] = [];
    const tagging = { photoProcessed: async (photoId: string) => void tagged.push(photoId) };
    await inlinePhotoQueue({ db, storage }, tagging).enqueue([
      id,
      '00000000-0000-0000-0000-000000000000', // skipped: not tagged
    ]);
    const [photo] = await db.select().from(photos).where(eq(photos.id, id));
    expect(photo!.status).toBe('ready');
    expect(tagged).toEqual([id]);
    await inlinePhotoQueue({ db, storage }).enqueue([id]); // tagging is optional
  });
});
