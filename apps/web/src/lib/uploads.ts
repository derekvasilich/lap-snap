/**
 * Direct-to-S3 photo uploads. The browser never streams originals through the web server:
 *
 *   1. start    – we check ownership and duplicates, open a multipart upload and hand back
 *                 presigned URLs, one per 8 MB part;
 *   2. browser  – PUTs the parts straight to S3 (resumable per part, with progress);
 *   3. complete – we finish the multipart upload, check the stored size, record the photo
 *                 and queue it for processing (EXIF, previews, thumbnails).
 *
 * S3 access is behind `UploadStore` so this logic is testable without a bucket.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { galleries, photos, type AnyDatabase } from '@lapsnap/db';

export const MAX_UPLOAD_BYTES = 150 * 1024 * 1024;
export const PART_SIZE = 8 * 1024 * 1024;

export interface UploadStore {
  createMultipart(key: string, contentType: string): Promise<string>;
  presignPart(key: string, uploadId: string, partNumber: number): Promise<string>;
  complete(key: string, uploadId: string, parts: CompletedPart[]): Promise<void>;
  abort(key: string, uploadId: string): Promise<void>;
  /** Stored object size in bytes, or null if missing. */
  size(key: string): Promise<number | null>;
  remove(keys: string[]): Promise<void>;
  /**
   * Short-lived GET URL for a private object (the photographer viewing an original, or a buyer
   * downloading one). With `downloadName`, the browser saves it under that file name.
   * `expiresIn` (seconds) defaults to GET_URL_TTL_S.
   */
  presignGet(key: string, downloadName?: string, expiresIn?: number): Promise<string>;
}

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

const uuid = z.uuid();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'Expected a hex SHA-256');
const filename = z.string().trim().min(1).max(255);

export const startUploadSchema = z.object({
  galleryId: uuid,
  filename,
  size: z.number().int().positive().max(MAX_UPLOAD_BYTES, 'Photos must be 150 MB or smaller'),
  sha256,
  contentType: z.literal('image/jpeg', { error: 'Only JPEG photos can be uploaded' }),
});

export const completeUploadSchema = z.object({
  galleryId: uuid,
  key: z.string().max(200),
  uploadId: z.string().min(1).max(1024),
  filename,
  size: z.number().int().positive().max(MAX_UPLOAD_BYTES),
  sha256,
  parts: z
    .array(z.object({ partNumber: z.number().int().min(1).max(10_000), etag: z.string().max(200) }))
    .min(1)
    .max(10_000),
});

export const abortUploadSchema = z.object({
  galleryId: uuid,
  key: z.string().max(200),
  uploadId: z.string().min(1).max(1024),
});

export type StartUploadInput = z.infer<typeof startUploadSchema>;
export type CompleteUploadInput = z.infer<typeof completeUploadSchema>;
export type AbortUploadInput = z.infer<typeof abortUploadSchema>;

export type StartUploadResult =
  | { kind: 'duplicate'; photoId: string }
  | { kind: 'upload'; key: string; uploadId: string; partSize: number; urls: string[] };

export type CompleteUploadResult = { photoId: string; duplicate: boolean };

export class UploadError extends Error {
  override name = 'UploadError';
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

export function partCount(size: number): number {
  return Math.max(1, Math.ceil(size / PART_SIZE));
}

export function originalKeyPrefix(galleryId: string): string {
  return `originals/${galleryId}/`;
}

const KEY_PATTERN = /^originals\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg$/;

async function requireGallery(db: AnyDatabase, userId: string, galleryId: string) {
  const [gallery] = await db
    .select({ id: galleries.id })
    .from(galleries)
    .where(and(eq(galleries.id, galleryId), eq(galleries.photographerId, userId)));
  if (!gallery) throw new UploadError('Gallery not found', 404);
}

function requireOwnKey(galleryId: string, key: string) {
  if (!key.startsWith(originalKeyPrefix(galleryId)) || !KEY_PATTERN.test(key)) {
    throw new UploadError('Upload does not belong to this gallery', 403);
  }
}

async function existingPhoto(db: AnyDatabase, galleryId: string, hash: string) {
  const [row] = await db
    .select({ id: photos.id })
    .from(photos)
    .where(and(eq(photos.galleryId, galleryId), eq(photos.sha256, hash)));
  return row?.id ?? null;
}

export async function startUpload(
  db: AnyDatabase,
  store: UploadStore,
  userId: string,
  input: StartUploadInput,
): Promise<StartUploadResult> {
  await requireGallery(db, userId, input.galleryId);
  const duplicate = await existingPhoto(db, input.galleryId, input.sha256);
  if (duplicate) return { kind: 'duplicate', photoId: duplicate };

  const key = `${originalKeyPrefix(input.galleryId)}${randomUUID()}.jpg`;
  const uploadId = await store.createMultipart(key, input.contentType);
  const urls = await Promise.all(
    Array.from({ length: partCount(input.size) }, (_, i) =>
      store.presignPart(key, uploadId, i + 1),
    ),
  );
  return { kind: 'upload', key, uploadId, partSize: PART_SIZE, urls };
}

/**
 * Finish the upload and record the photo. Returns the photo id and whether it turned out to be
 * a duplicate (the same file finished uploading twice at once); the extra copy is removed.
 * Queueing for processing is the caller's job.
 */
export async function completeUpload(
  db: AnyDatabase,
  store: UploadStore,
  userId: string,
  input: CompleteUploadInput,
): Promise<CompleteUploadResult> {
  await requireGallery(db, userId, input.galleryId);
  requireOwnKey(input.galleryId, input.key);

  const parts = [...input.parts].sort((a, b) => a.partNumber - b.partNumber);
  await store.complete(input.key, input.uploadId, parts);
  const size = await store.size(input.key);
  if (size !== input.size) {
    await store.remove([input.key]);
    throw new UploadError('The uploaded file is incomplete. Please try again.');
  }

  const [row] = await db
    .insert(photos)
    .values({
      galleryId: input.galleryId,
      originalKey: input.key,
      originalFilename: input.filename,
      sha256: input.sha256,
      bytes: size,
    })
    .onConflictDoNothing({ target: [photos.galleryId, photos.sha256] })
    .returning({ id: photos.id });
  if (row) return { photoId: row.id, duplicate: false };

  await store.remove([input.key]);
  return { photoId: (await existingPhoto(db, input.galleryId, input.sha256))!, duplicate: true };
}

export async function abortUpload(
  db: AnyDatabase,
  store: UploadStore,
  userId: string,
  input: AbortUploadInput,
): Promise<void> {
  await requireGallery(db, userId, input.galleryId);
  requireOwnKey(input.galleryId, input.key);
  await store.abort(input.key, input.uploadId);
}
