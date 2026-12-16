/**
 * Process one uploaded photo: read camera metadata, make the watermarked preview and thumbnail,
 * and record everything on the photo row. Idempotent: safe to re-run (SQS is at-least-once).
 */
import { eq } from 'drizzle-orm';
import { galleries, photographerProfiles, photos, type AnyDatabase } from '@lapsnap/db';
import { makeDerivatives } from './derivatives';
import { estimateCaptureMs, readPhotoMetadata } from './exif';
import type { PhotoStorage } from './storage';

export const DEFAULT_TIME_ZONE = 'America/Toronto';

export interface ProcessDeps {
  db: AnyDatabase;
  storage: PhotoStorage;
  /** Event time zone used when the camera didn't record its UTC offset. */
  timeZone?: string;
}

export type ProcessResult =
  | { status: 'processed'; photoId: string; capturedAtMs: number | null }
  | { status: 'skipped'; photoId: string; reason: string };

export const previewKey = (galleryId: string, photoId: string) =>
  `previews/${galleryId}/${photoId}.jpg`;
export const thumbKey = (galleryId: string, photoId: string) =>
  `thumbs/${galleryId}/${photoId}.jpg`;

export async function processPhoto(deps: ProcessDeps, photoId: string): Promise<ProcessResult> {
  const [row] = await deps.db
    .select({
      photo: photos,
      watermark: photographerProfiles.displayName,
    })
    .from(photos)
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .leftJoin(photographerProfiles, eq(photographerProfiles.userId, galleries.photographerId))
    .where(eq(photos.id, photoId));
  if (!row) return { status: 'skipped', photoId, reason: 'photo not found' };
  const { photo } = row;
  if (photo.status === 'deleted') return { status: 'skipped', photoId, reason: 'photo deleted' };

  await deps.db.update(photos).set({ status: 'processing' }).where(eq(photos.id, photoId));
  try {
    const original = await deps.storage.getOriginal(photo.originalKey);
    const [meta, derived] = await Promise.all([
      readPhotoMetadata(original),
      makeDerivatives(original, `${row.watermark ?? 'LapSnap'} · LapSnap`),
    ]);
    const preview = previewKey(photo.galleryId, photo.id);
    const thumb = thumbKey(photo.galleryId, photo.id);
    await Promise.all([
      deps.storage.putDerivative(preview, derived.preview, 'image/jpeg'),
      deps.storage.putDerivative(thumb, derived.thumb, 'image/jpeg'),
    ]);
    const capturedAtMs = estimateCaptureMs(meta, deps.timeZone ?? DEFAULT_TIME_ZONE);
    await deps.db
      .update(photos)
      .set({
        previewKey: preview,
        thumbKey: thumb,
        width: derived.width,
        height: derived.height,
        capturedAtRaw: meta.capturedAtRaw ? new Date(`${meta.capturedAtRaw}Z`) : null,
        capturedAtOffset: meta.capturedAtOffset,
        capturedAtCorrected: capturedAtMs === null ? null : new Date(capturedAtMs),
        cameraModel: meta.cameraModel,
        cameraSerial: meta.cameraSerial,
        status: photo.status === 'hidden' ? 'hidden' : 'ready',
      })
      .where(eq(photos.id, photoId));
    return { status: 'processed', photoId, capturedAtMs };
  } catch (err) {
    // Put it back so a retry (or the photographer) can try again.
    await deps.db.update(photos).set({ status: 'uploaded' }).where(eq(photos.id, photoId));
    throw err;
  }
}
