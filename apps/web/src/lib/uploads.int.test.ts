import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { events, galleries, photos, type AnyDatabase } from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { DEMO, seedDemo } from '../test/seed';
import { upsertUser } from './photographer';
import {
  abortUpload,
  completeUpload,
  PART_SIZE,
  startUpload,
  UploadError,
  type UploadStore,
} from './uploads';

let testDb: TestDatabase;
let db: AnyDatabase;
let owner: string;
let stranger: string;
let galleryId: string;

/** In-memory S3 stand-in: objects appear once their multipart upload completes. */
function memoryStore() {
  const uploads = new Map<string, { key: string; size: number }>();
  const objects = new Map<string, number>();
  let next = 0;
  const store: UploadStore & { objects: Map<string, number>; uploads: typeof uploads } = {
    objects,
    uploads,
    async createMultipart(key) {
      const id = `upload-${++next}`;
      uploads.set(id, { key, size: 0 });
      return id;
    },
    async presignPart(key, uploadId, partNumber) {
      return `https://s3.test/${key}?uploadId=${uploadId}&partNumber=${partNumber}`;
    },
    async complete(key, uploadId) {
      const upload = uploads.get(uploadId);
      if (!upload || upload.key !== key) throw new Error('NoSuchUpload');
      objects.set(key, upload.size);
      uploads.delete(uploadId);
    },
    async abort(_key, uploadId) {
      uploads.delete(uploadId);
    },
    async size(key) {
      return objects.get(key) ?? null;
    },
    async remove(keys) {
      keys.forEach((k) => objects.delete(k));
    },
    async presignGet(key) {
      return `https://s3.test/${key}?signed`;
    },
  };
  return store;
}

const hash = (c: string) => c.repeat(64);
const input = (sha: string, size = 1000) => ({
  galleryId,
  filename: 'IMG_0001.JPG',
  size,
  sha256: sha,
  contentType: 'image/jpeg' as const,
});

async function upload(store: ReturnType<typeof memoryStore>, sha: string, size = 1000) {
  const started = await startUpload(db, store, owner, input(sha, size));
  if (started.kind !== 'upload') throw new Error('expected an upload');
  store.uploads.get(started.uploadId)!.size = size;
  return started;
}

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
  await seedDemo(db);
  owner = await upsertUser(db, { sub: 'up-owner', email: 'owner@example.com', name: null });
  stranger = await upsertUser(db, { sub: 'up-stranger', email: 'other@example.com', name: null });
  const [event] = await db.select().from(events).where(eq(events.slug, DEMO.zone4EventSlug));
  const [row] = await db
    .insert(galleries)
    .values({ photographerId: owner, eventId: event!.id, slug: 'g', singlePriceCents: 1500 })
    .returning({ id: galleries.id });
  galleryId = row!.id;
});

afterAll(async () => {
  await testDb?.stop();
});

describe('uploads', () => {
  it('starts a multipart upload with one presigned URL per part', async () => {
    const store = memoryStore();
    const started = await startUpload(db, store, owner, input(hash('1'), PART_SIZE * 2 + 1));
    expect(started).toMatchObject({ kind: 'upload', partSize: PART_SIZE });
    if (started.kind !== 'upload') return;
    expect(started.key).toMatch(new RegExp(`^originals/${galleryId}/[0-9a-f-]{36}\\.jpg$`));
    expect(started.urls).toHaveLength(3);
    expect(started.urls[2]).toContain('partNumber=3');
  });

  it("refuses someone else's gallery", async () => {
    const store = memoryStore();
    await expect(startUpload(db, store, stranger, input(hash('2')))).rejects.toMatchObject({
      status: 404,
    });
    expect(store.uploads.size).toBe(0);
  });

  it('records the photo on completion and reports later copies as duplicates', async () => {
    const store = memoryStore();
    const started = await upload(store, hash('3'));
    const done = await completeUpload(db, store, owner, {
      ...input(hash('3')),
      key: started.key,
      uploadId: started.uploadId,
      parts: [{ partNumber: 1, etag: '"e1"' }],
    });
    expect(done.duplicate).toBe(false);
    const [photo] = await db.select().from(photos).where(eq(photos.id, done.photoId));
    expect(photo).toMatchObject({
      galleryId,
      originalKey: started.key,
      originalFilename: 'IMG_0001.JPG',
      bytes: 1000,
      status: 'uploaded',
    });

    expect(await startUpload(db, store, owner, input(hash('3')))).toEqual({
      kind: 'duplicate',
      photoId: done.photoId,
    });
  });

  it('keeps one copy when the same file finishes twice at once', async () => {
    const store = memoryStore();
    const first = await upload(store, hash('4'));
    const second = await upload(store, hash('4'));
    const finish = (s: typeof first) =>
      completeUpload(db, store, owner, {
        ...input(hash('4')),
        key: s.key,
        uploadId: s.uploadId,
        parts: [{ partNumber: 1, etag: '"e"' }],
      });
    const a = await finish(first);
    const b = await finish(second);
    expect(b).toEqual({ photoId: a.photoId, duplicate: true });
    expect([...store.objects.keys()]).toEqual([first.key]);
  });

  it('rejects an incomplete file and removes it', async () => {
    const store = memoryStore();
    const started = await upload(store, hash('5'), 999);
    await expect(
      completeUpload(db, store, owner, {
        ...input(hash('5'), 1000),
        key: started.key,
        uploadId: started.uploadId,
        parts: [{ partNumber: 1, etag: '"e"' }],
      }),
    ).rejects.toThrow(UploadError);
    expect(store.objects.size).toBe(0);
    expect(await db.$count(photos, eq(photos.sha256, hash('5')))).toBe(0);
  });

  it("refuses keys outside the gallery's originals", async () => {
    const store = memoryStore();
    const base = { ...input(hash('6')), uploadId: 'u', parts: [{ partNumber: 1, etag: '"e"' }] };
    for (const key of [
      `originals/${galleryId}/../other.jpg`,
      `previews/${galleryId}/0b7c1c84-31a7-4d4c-9b7e-6c0f9d5f0a11.jpg`,
      'originals/0b7c1c84-31a7-4d4c-9b7e-6c0f9d5f0a11/0b7c1c84-31a7-4d4c-9b7e-6c0f9d5f0a11.jpg',
    ]) {
      await expect(completeUpload(db, store, owner, { ...base, key })).rejects.toMatchObject({
        status: 403,
      });
    }
    await expect(
      abortUpload(db, store, owner, { galleryId, key: 'originals/x.jpg', uploadId: 'u' }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('aborts an unfinished upload', async () => {
    const store = memoryStore();
    const started = await upload(store, hash('7'));
    await abortUpload(db, store, owner, {
      galleryId,
      key: started.key,
      uploadId: started.uploadId,
    });
    expect(store.uploads.size).toBe(0);
    await expect(
      abortUpload(db, store, stranger, { galleryId, key: started.key, uploadId: started.uploadId }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
