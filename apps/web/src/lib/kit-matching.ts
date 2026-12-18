/**
 * Kit matching (look-alike suggestions from appearance fingerprints) for a gallery: on when
 * the photographer's setting allows it, no youth riders are in the gallery's waves, and it was
 * published under KIT_RETENTION_DAYS ago (or not yet). The tagger applies the same rule
 * (services/tagging pipeline.py kit_matching_on) and deletes fingerprints wherever it's off.
 */
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { detectedRiders, galleries, photos, races, type AnyDatabase } from '@lapsnap/db';

/** Kit fingerprints are only for tagging: deleted this long after first publishing (the
 *  tagger's KIT_RETENTION_DAYS; the Privacy Policy says so). */
export const KIT_RETENTION_DAYS = 30;

export interface KitMatchingStatus {
  /** The photographer's setting. */
  setting: boolean;
  /** Youth races in the gallery's waves (or started with them): kit matching can't run. */
  youthRaces: string[];
  /** Published more than KIT_RETENTION_DAYS ago: fingerprints deleted. */
  expired: boolean;
  on: boolean;
}

/** A youth race the gallery's riders could be in: its waves' (all, when it has none), or one
 *  that started with them. */
const inGalleryWaves = sql`(
  not exists (select 1 from gallery_races gr where gr.gallery_id = ${galleries.id})
  or exists (
    select 1 from gallery_races gr join races r on r.id = gr.race_id
    where gr.gallery_id = ${galleries.id} and (
      r.id = ${races.id}
      or (r.wave is not null and r.wave = ${races.wave})
      or (r.actual_start_at is not null and r.actual_start_at = ${races.actualStartAt}))))`;

export async function kitMatchingStatus(
  db: AnyDatabase,
  galleryId: string,
  now: Date = new Date(),
): Promise<KitMatchingStatus> {
  const rows = await db
    .select({
      setting: galleries.kitMatching,
      publishedAt: galleries.publishedAt,
      youth: races.name,
    })
    .from(galleries)
    .leftJoin(
      races,
      and(eq(races.eventId, galleries.eventId), eq(races.youth, true), inGalleryWaves),
    )
    .where(eq(galleries.id, galleryId))
    .orderBy(asc(races.name));
  const setting = rows[0]?.setting ?? false;
  const published = rows[0]?.publishedAt;
  const expired =
    !!published && now.getTime() - published.getTime() > KIT_RETENTION_DAYS * 86_400_000;
  const youthRaces = rows.flatMap((r) => (r.youth ? [r.youth] : []));
  return { setting, youthRaces, expired, on: setting && !expired && youthRaces.length === 0 };
}

/** Photos with riders found but not fingerprinted (kit matching was off when they were read).
 *  Plate-only boxes (the box is the plate read) never get one. */
export async function unprintedPhotoIds(db: AnyDatabase, galleryId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ id: photos.id })
    .from(photos)
    .innerJoin(detectedRiders, eq(detectedRiders.photoId, photos.id))
    .where(
      and(
        eq(photos.galleryId, galleryId),
        inArray(photos.status, ['ready', 'hidden']),
        isNull(detectedRiders.embedding),
        sql`${detectedRiders.bbox} is distinct from ${detectedRiders.numberRegions} -> 0`,
      ),
    );
  return rows.map((r) => r.id);
}
