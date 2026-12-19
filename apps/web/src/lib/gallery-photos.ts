/**
 * The photographer's own view of a gallery: every photo (any status), tags with race context,
 * manual plate tagging, deletion and publishing. Every function checks gallery ownership.
 */
import { and, asc, desc, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { riderStateAt, type DerivedPassing } from '@lapsnap/core';
import {
  cameraClockOffsets,
  detectedRiders,
  galleries,
  galleryRaces,
  orderItemPhotos,
  orderItems,
  passings,
  photos,
  photoTags,
  raceParticipants,
  races,
  trainingLabels,
  type AnyDatabase,
} from '@lapsnap/db';
import { enumEq, enumIn, enumNe } from './db-enums';

export type ActionResult<T = void> = { ok: true; value: T } | { ok: false; message: string };

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });
const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

// ── Listing ────────────────────────────────────────────────────────────────────────────────

export interface GalleryPhotoTag {
  id: string;
  participantId: string;
  bib: string;
  fullName: string;
  raceName: string;
  source: string;
  state: string;
  lapNumber: number | null;
  positionAtCapture: number | null;
  gapToLeaderMs: number | null;
  /** The rider's box in the photo, when the tag is tied to one. */
  detectedRiderId: string | null;
  /** That box has a plate the tagger read (a close-up to check it against). */
  plate: boolean;
}

export interface GalleryPhoto {
  id: string;
  status: string;
  thumbKey: string | null;
  originalFilename: string | null;
  capturedAtCorrected: Date | null;
  cameraModel: string | null;
  tags: GalleryPhotoTag[];
  /** Riders the tagger found in the photo, leaving out small ones in the background. */
  riders: number;
}

/** Riders in a photo, not counting background ones (under 40% of the biggest one's area). */
export function prominentRiders(boxes: { w: number; h: number }[]): number {
  const areas = boxes.map((b) => b.w * b.h);
  const biggest = Math.max(0, ...areas);
  return areas.filter((a) => a > 0 && a >= 0.4 * biggest).length;
}

export const GALLERY_PAGE_SIZE = 200;

/** Newest uploads last-captured first; photos without a capture time at the end. */
export async function listGalleryPhotos(
  db: AnyDatabase,
  userId: string,
  galleryId: string,
  limit = GALLERY_PAGE_SIZE,
): Promise<GalleryPhoto[]> {
  if (!isUuid(galleryId)) return [];
  const rows = await db
    .select({
      id: photos.id,
      status: photos.status,
      thumbKey: photos.thumbKey,
      originalFilename: photos.originalFilename,
      capturedAtCorrected: photos.capturedAtCorrected,
      cameraModel: photos.cameraModel,
    })
    .from(photos)
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(
      and(
        eq(photos.galleryId, galleryId),
        eq(galleries.photographerId, userId),
        sql`${photos.status} <> 'deleted'`,
      ),
    )
    .orderBy(
      sql`${photos.capturedAtCorrected} asc nulls last`,
      asc(photos.createdAt),
      asc(photos.id),
    )
    .limit(limit);
  if (rows.length === 0) return [];

  const tags = await db
    .select({
      photoId: photoTags.photoId,
      id: photoTags.id,
      participantId: photoTags.participantId,
      bib: raceParticipants.bib,
      fullName: raceParticipants.fullName,
      raceName: races.name,
      source: photoTags.source,
      state: photoTags.state,
      lapNumber: photoTags.lapNumber,
      positionAtCapture: photoTags.positionAtCapture,
      gapToLeaderMs: photoTags.gapToLeaderMs,
      detectedRiderId: photoTags.detectedRiderId,
      plate: sql<boolean>`coalesce(jsonb_array_length(${detectedRiders.numberRegions}) > 0, false)`,
    })
    .from(photoTags)
    .innerJoin(raceParticipants, eq(raceParticipants.id, photoTags.participantId))
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .leftJoin(detectedRiders, eq(detectedRiders.id, photoTags.detectedRiderId))
    .where(
      and(
        inArray(
          photoTags.photoId,
          rows.map((r) => r.id),
        ),
        sql`${photoTags.state} <> 'rejected'`,
      ),
    )
    .orderBy(asc(photoTags.createdAt));

  const byPhoto = new Map<string, GalleryPhotoTag[]>();
  for (const { photoId, ...tag } of tags) {
    byPhoto.set(photoId, [...(byPhoto.get(photoId) ?? []), tag]);
  }
  // Riders found by kit matching (the ones with a fingerprint; bare plate reads aren't).
  const found = await db
    .select({ photoId: detectedRiders.photoId, bbox: detectedRiders.bbox })
    .from(detectedRiders)
    .where(
      and(
        inArray(
          detectedRiders.photoId,
          rows.map((r) => r.id),
        ),
        isNotNull(detectedRiders.embedding),
        eq(detectedRiders.skipped, false),
      ),
    );
  const boxes = new Map<string, { w: number; h: number }[]>();
  for (const { photoId, bbox } of found) boxes.set(photoId, [...(boxes.get(photoId) ?? []), bbox]);
  return rows.map((row) => ({
    ...row,
    tags: byPhoto.get(row.id) ?? [],
    riders: prominentRiders(boxes.get(row.id) ?? []),
  }));
}

// ── Manual plate tagging ───────────────────────────────────────────────────────────────────

async function ownedPhoto(db: AnyDatabase, userId: string, photoId: string) {
  if (!isUuid(photoId)) return null;
  const [row] = await db
    .select({
      id: photos.id,
      galleryId: photos.galleryId,
      eventId: galleries.eventId,
      capturedAt: photos.capturedAtCorrected,
      originalKey: photos.originalKey,
      previewKey: photos.previewKey,
      thumbKey: photos.thumbKey,
    })
    .from(photos)
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(
      and(
        eq(photos.id, photoId),
        eq(galleries.photographerId, userId),
        sql`${photos.status} <> 'deleted'`,
      ),
    );
  return row ?? null;
}

/** The stored original of one of the photographer's photos, or null if it isn't theirs. */
export async function ownedOriginalKey(
  db: AnyDatabase,
  userId: string,
  photoId: string,
): Promise<string | null> {
  return (await ownedPhoto(db, userId, photoId))?.originalKey ?? null;
}

interface Candidate {
  participantId: string;
  raceId: string;
  startAt: Date | null;
  lapsCompleted: number | null;
}

/**
 * Several races at one event can reuse a plate number (e.g. separate waves). Pick the race that
 * had most recently started when the photo was taken; without a capture time, the first race.
 */
export function chooseRace<T extends Pick<Candidate, 'startAt'>>(
  candidates: readonly T[],
  capturedAt: Date | null,
): T {
  if (capturedAt && candidates.length > 1) {
    const started = candidates
      .filter((c) => c.startAt && c.startAt <= capturedAt)
      .sort((a, b) => b.startAt!.getTime() - a.startAt!.getTime());
    if (started[0]) return started[0];
  }
  return candidates[0]!;
}

/** Candidates in the gallery's races ("Which waves did you shoot?"), if any; otherwise all. */
export function preferGalleryRaces<T extends Pick<Candidate, 'raceId'>>(
  candidates: readonly T[],
  galleryRaceIds: ReadonlySet<string>,
): readonly T[] {
  const inScope = candidates.filter((c) => galleryRaceIds.has(c.raceId));
  return inScope.length ? inScope : candidates;
}

export interface TagContext {
  lapNumber: number | null;
  positionAtCapture: number | null;
  gapToLeaderMs: number | null;
  groupNumber: number | null;
}

const NO_CONTEXT: TagContext = {
  lapNumber: null,
  positionAtCapture: null,
  gapToLeaderMs: null,
  groupNumber: null,
};

/**
 * Where the rider was in the race when the photo was taken: the lap in progress plus position,
 * gap and group at the last timing line. Unknown before the start, after the finish, or when
 * the photo or the timing data has no absolute time.
 */
export function tagContextAt(
  riderPassings: readonly DerivedPassing[],
  capturedAt: Date | null,
  startAt: Date | null,
  finalLap: number | null,
): TagContext {
  if (!capturedAt || riderPassings.length === 0) return NO_CONTEXT;
  const atMs = capturedAt.getTime();
  if (startAt && atMs < startAt.getTime()) return NO_CONTEXT;
  const state = riderStateAt(riderPassings, atMs, finalLap ?? undefined);
  if (state.finished) return NO_CONTEXT;
  return {
    lapNumber: state.lapNumber,
    positionAtCapture: state.position,
    gapToLeaderMs: state.gapToLeaderMs,
    groupNumber: state.groupNumber,
  };
}

async function riderPassings(db: AnyDatabase, participantId: string): Promise<DerivedPassing[]> {
  const rows = await db
    .select()
    .from(passings)
    .where(and(eq(passings.participantId, participantId), isNotNull(passings.passingAt)))
    .orderBy(asc(passings.lapNumber));
  return rows.map((p) => ({
    participantId,
    lapNumber: p.lapNumber,
    passingAtMs: p.passingAt!.getTime(),
    elapsedMs: p.elapsedMs,
    lapTimeMs: p.lapTimeMs,
    position: p.positionAtPassing ?? 0,
    gapToLeaderMs: p.gapToLeaderMs ?? 0,
    gapToAheadMs: p.gapToAheadMs,
    groupNumber: p.groupNumber ?? 0,
  }));
}

/** A detected rider in this photo, or null. */
async function riderInPhoto(db: AnyDatabase, photoId: string, riderId: string | undefined) {
  if (!riderId || !isUuid(riderId)) return null;
  const [row] = await db
    .select({ id: detectedRiders.id })
    .from(detectedRiders)
    .where(and(eq(detectedRiders.id, riderId), eq(detectedRiders.photoId, photoId)));
  return row?.id ?? null;
}

/**
 * Tag a rider in a photo by plate number, placing the photo on the lap they were riding.
 * ``participantId``: the rider picked from the list, when a plate is used in several waves.
 * ``detectedRiderId``: which rider in the photo it is (picked in the "Could be" strip): the tag
 * is tied to that box, and the tagger's unconfirmed guesses for that box are rejected.
 */
export async function tagPhotoByBib(
  db: AnyDatabase,
  userId: string,
  photoId: string,
  rawBib: string,
  participantId?: string,
  detectedRiderId?: string,
): Promise<ActionResult<{ fullName: string; lapNumber: number | null; galleryId: string }>> {
  const bib = rawBib.trim();
  if (!/^[A-Za-z0-9-]{1,10}$/.test(bib)) return fail('Enter a plate number');
  const photo = await ownedPhoto(db, userId, photoId);
  if (!photo) return fail('Photo not found');
  const figure = await riderInPhoto(db, photo.id, detectedRiderId);

  const candidates = await db
    .select({
      participantId: raceParticipants.id,
      fullName: raceParticipants.fullName,
      bib: raceParticipants.bib,
      raceId: races.id,
      startAt:
        sql<Date | null>`coalesce(${races.actualStartAt}, ${races.scheduledStartAt})`.mapWith(
          (v: string | Date | null) => (v === null ? null : new Date(v)),
        ),
      lapsCompleted: raceParticipants.lapsCompleted,
    })
    .from(raceParticipants)
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(
      and(
        eq(races.eventId, photo.eventId),
        sql`lower(${raceParticipants.bib}) = lower(${bib})`,
        participantId && isUuid(participantId) ? eq(raceParticipants.id, participantId) : undefined,
      ),
    )
    .orderBy(asc(races.sortOrder), asc(races.name));
  if (candidates.length === 0) return fail(`No rider with plate ${bib} in this event's results`);

  // A plate reused across races: prefer the races this gallery covers.
  const scope = new Set(
    (
      await db
        .select({ raceId: galleryRaces.raceId })
        .from(galleryRaces)
        .where(eq(galleryRaces.galleryId, photo.galleryId))
    ).map((r) => r.raceId),
  );
  const rider = chooseRace(preferGalleryRaces(candidates, scope), photo.capturedAt);
  const context = tagContextAt(
    await riderPassings(db, rider.participantId),
    photo.capturedAt,
    rider.startAt,
    rider.lapsCompleted,
  );
  const values = {
    source: 'manual' as const,
    state: 'confirmed' as const,
    confidence: 1,
    raceId: rider.raceId,
    ...context,
    createdBy: userId,
    ...(figure ? { detectedRiderId: figure } : {}),
  };
  await db
    .insert(photoTags)
    .values({ photoId: photo.id, participantId: rider.participantId, ...values })
    .onConflictDoUpdate({
      target: [photoTags.photoId, photoTags.participantId],
      set: { ...values, updatedAt: new Date() },
    });
  if (figure) {
    // That box is this rider: the tagger's other guesses for it were wrong.
    await db
      .update(photoTags)
      .set({ state: 'rejected', createdBy: userId, updatedAt: new Date() })
      .where(
        and(
          eq(photoTags.detectedRiderId, figure),
          ne(photoTags.participantId, rider.participantId),
          enumIn(photoTags.state, ['possible', 'auto'], 'tag_state'),
        ),
      );
  }
  await db.insert(trainingLabels).values({
    photoId: photo.id,
    detectedRiderId: figure,
    bib: rider.bib,
    labelSource: 'manual',
    createdBy: userId,
  });
  return {
    ok: true,
    value: { fullName: rider.fullName, lapNumber: context.lapNumber, galleryId: photo.galleryId },
  };
}

async function ownedTag(db: AnyDatabase, userId: string, tagId: string) {
  if (!isUuid(tagId)) return null;
  const [tag] = await db
    .select({
      id: photoTags.id,
      photoId: photoTags.photoId,
      galleryId: photos.galleryId,
      source: photoTags.source,
      detectedRiderId: photoTags.detectedRiderId,
      bib: raceParticipants.bib,
    })
    .from(photoTags)
    .innerJoin(photos, eq(photos.id, photoTags.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(raceParticipants, eq(raceParticipants.id, photoTags.participantId))
    .where(and(eq(photoTags.id, tagId), eq(galleries.photographerId, userId)));
  return tag ?? null;
}

/**
 * Remove a tag. The photographer's own tags are deleted; machine tags (plate reads, bursts) are
 * marked rejected so re-running tagging never brings them back. Returns the gallery id.
 */
export async function removeTag(
  db: AnyDatabase,
  userId: string,
  tagId: string,
): Promise<string | null> {
  const tag = await ownedTag(db, userId, tagId);
  if (!tag) return null;
  if (tag.source === 'manual') {
    await db.delete(photoTags).where(eq(photoTags.id, tag.id));
  } else {
    await db
      .update(photoTags)
      .set({ state: 'rejected', createdBy: userId, updatedAt: new Date() })
      .where(eq(photoTags.id, tag.id));
  }
  return tag.galleryId;
}

/**
 * "Not racing here": a rider in the photo who isn't one to tag (a spectator, someone behind the
 * tape). Skipped riders don't count towards "needs a tag" and aren't suggested or offered to
 * riders; the tagger's unsure guesses on them are rejected. ``skipped: false`` undoes it.
 * Returns the gallery id.
 */
export async function setRiderSkipped(
  db: AnyDatabase,
  userId: string,
  riderId: string,
  skipped: boolean,
): Promise<string | null> {
  if (!isUuid(riderId)) return null;
  const [rider] = await db
    .select({ id: detectedRiders.id, galleryId: photos.galleryId })
    .from(detectedRiders)
    .innerJoin(photos, eq(photos.id, detectedRiders.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(and(eq(detectedRiders.id, riderId), eq(galleries.photographerId, userId)));
  if (!rider) return null;
  await db.update(detectedRiders).set({ skipped }).where(eq(detectedRiders.id, rider.id));
  if (skipped) {
    await db
      .update(photoTags)
      .set({ state: 'rejected', createdBy: userId, updatedAt: new Date() })
      .where(
        and(
          eq(photoTags.detectedRiderId, rider.id),
          enumEq(photoTags.state, 'possible', 'tag_state'),
        ),
      );
  }
  return rider.galleryId;
}

/**
 * "Not them": a "Could be" suggestion the photographer ruled out for this photo. Stored as a
 * rejected tag, so it isn't suggested here again (and re-running tagging won't add it).
 */
export async function rejectSuggestion(
  db: AnyDatabase,
  userId: string,
  photoId: string,
  participantId: string,
): Promise<string | null> {
  if (!isUuid(participantId)) return null;
  const photo = await ownedPhoto(db, userId, photoId);
  if (!photo) return null;
  const [rider] = await db
    .select({ id: raceParticipants.id })
    .from(raceParticipants)
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(and(eq(raceParticipants.id, participantId), eq(races.eventId, photo.eventId)));
  if (!rider) return null;
  await db
    .insert(photoTags)
    .values({
      photoId: photo.id,
      participantId: rider.id,
      source: 'manual',
      confidence: 0,
      state: 'rejected',
      createdBy: userId,
    })
    .onConflictDoNothing();
  return photo.galleryId;
}

/** Confirm a machine tag: it becomes public and a training example. Returns the gallery id. */
export async function confirmTag(
  db: AnyDatabase,
  userId: string,
  tagId: string,
): Promise<string | null> {
  const tag = await ownedTag(db, userId, tagId);
  if (!tag) return null;
  await db
    .update(photoTags)
    .set({ state: 'confirmed', createdBy: userId, updatedAt: new Date() })
    .where(eq(photoTags.id, tag.id));
  await db.insert(trainingLabels).values({
    photoId: tag.photoId,
    detectedRiderId: tag.detectedRiderId,
    bib: tag.bib,
    labelSource: 'manual',
    createdBy: userId,
  });
  return tag.galleryId;
}

/**
 * Confirm many machine tags at once ("All look right" when spot-checking). Only the
 * photographer's own, and only tags still waiting (auto or possible). Returns the galleries.
 */
export async function confirmTags(
  db: AnyDatabase,
  userId: string,
  tagIds: readonly string[],
): Promise<string[]> {
  const ids = tagIds.filter(isUuid).slice(0, 1000);
  if (ids.length === 0) return [];
  const confirmed = await db
    .update(photoTags)
    .set({ state: 'confirmed', createdBy: userId, updatedAt: new Date() })
    .where(
      and(
        inArray(photoTags.id, ids),
        enumIn(photoTags.state, ['auto', 'possible'], 'tag_state'),
        sql`${photoTags.photoId} in (select p.id from photos p join galleries g on g.id = p.gallery_id
          where g.photographer_id = ${userId})`,
      ),
    )
    .returning({
      photoId: photoTags.photoId,
      participantId: photoTags.participantId,
      detectedRiderId: photoTags.detectedRiderId,
    });
  if (confirmed.length === 0) return [];
  const riders = await db
    .select({ id: raceParticipants.id, bib: raceParticipants.bib })
    .from(raceParticipants)
    .where(
      inArray(
        raceParticipants.id,
        confirmed.map((c) => c.participantId),
      ),
    );
  const bibs = new Map(riders.map((r) => [r.id, r.bib]));
  const labels = confirmed.flatMap((c) => {
    const bib = bibs.get(c.participantId);
    return bib
      ? [
          {
            photoId: c.photoId,
            detectedRiderId: c.detectedRiderId,
            bib,
            labelSource: 'manual' as const,
            createdBy: userId,
          },
        ]
      : [];
  });
  if (labels.length) await db.insert(trainingLabels).values(labels);
  const galleries_ = await db
    .selectDistinct({ id: photos.galleryId })
    .from(photos)
    .where(
      inArray(
        photos.id,
        confirmed.map((c) => c.photoId),
      ),
    );
  return galleries_.map((g) => g.id);
}

/** A rider in the gallery's waves with no photos in it yet. */
export interface MissingRider {
  participantId: string;
  bib: string;
  fullName: string;
  raceName: string;
}

/**
 * "Who's missing": riders in the gallery's waves (who started) with no photo tagged in this
 * gallery. Either the photographer didn't catch them, or they're in an untagged photo.
 */
export async function missingRiders(
  db: AnyDatabase,
  userId: string,
  galleryId: string,
): Promise<MissingRider[]> {
  if (!isUuid(galleryId)) return [];
  const [gallery] = await db
    .select({ id: galleries.id, eventId: galleries.eventId })
    .from(galleries)
    .where(and(eq(galleries.id, galleryId), eq(galleries.photographerId, userId)));
  if (!gallery) return [];
  const scope = (
    await db
      .select({ raceId: galleryRaces.raceId })
      .from(galleryRaces)
      .where(eq(galleryRaces.galleryId, gallery.id))
  ).map((r) => r.raceId);
  const rows = await db
    .select({
      participantId: raceParticipants.id,
      bib: raceParticipants.bib,
      fullName: raceParticipants.fullName,
      raceName: races.name,
    })
    .from(raceParticipants)
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(
      and(
        eq(races.eventId, gallery.eventId),
        scope.length ? inArray(races.id, scope) : undefined,
        enumNe(raceParticipants.status, 'dns', 'participant_status'),
        sql`not exists (select 1 from photo_tags t join photos p on p.id = t.photo_id
          where t.participant_id = ${raceParticipants.id} and p.gallery_id = ${gallery.id}
            and p.status <> 'deleted' and t.state <> 'rejected')`,
      ),
    )
    .orderBy(asc(races.sortOrder), asc(races.name));
  return rows
    .filter((r) => r.bib)
    .map((r) => ({ ...r, bib: r.bib! }))
    .sort((a, b) => a.raceName.localeCompare(b.raceName) || compareBibNumbers(a.bib, b.bib));
}

const compareBibNumbers = (a: string, b: string) =>
  (Number.parseInt(a, 10) || 0) - (Number.parseInt(b, 10) || 0) || a.localeCompare(b);

// ── Camera clocks ──────────────────────────────────────────────────────────────────────────

/** Same camera key as the tagging service: serial number, else model. */
const cameraKey = sql<string>`coalesce(${photos.cameraSerial}, ${photos.cameraModel}, 'unknown camera')`;

export interface CameraClock {
  camera: string;
  photos: number;
  offsetMs: number | null;
  residualMs: number | null;
  matches: number;
  manual: boolean;
}

/** Each camera in the gallery with its solved (or overridden) clock offset. */
export async function listCameraClocks(
  db: AnyDatabase,
  userId: string,
  galleryId: string,
): Promise<CameraClock[]> {
  if (!isUuid(galleryId)) return [];
  const cameras = await db
    .select({ camera: cameraKey, photos: sql<number>`count(*)`.mapWith(Number) })
    .from(photos)
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(
      and(
        eq(photos.galleryId, galleryId),
        eq(galleries.photographerId, userId),
        sql`${photos.capturedAtRaw} is not null`,
        sql`${photos.status} <> 'deleted'`,
      ),
    )
    .groupBy(cameraKey)
    .orderBy(desc(sql`count(*)`));
  if (cameras.length === 0) return [];
  const offsets = await db
    .select()
    .from(cameraClockOffsets)
    .where(eq(cameraClockOffsets.galleryId, galleryId));
  return cameras.map(({ camera, photos: count }) => {
    const row =
      offsets.find((o) => o.cameraSerial === camera && o.manualOverride) ??
      offsets.find((o) => o.cameraSerial === camera);
    return {
      camera,
      photos: count,
      offsetMs: row?.offsetMs ?? null,
      residualMs: row?.residualMs ?? null,
      matches: row?.nMatches ?? 0,
      manual: row?.manualOverride ?? false,
    };
  });
}

/** Set (or with null, clear) a manual clock offset for one camera. */
export async function setClockOverride(
  db: AnyDatabase,
  userId: string,
  galleryId: string,
  camera: string,
  offsetMs: number | null,
): Promise<boolean> {
  const cameras = await listCameraClocks(db, userId, galleryId);
  if (!cameras.some((c) => c.camera === camera)) return false;
  await db
    .delete(cameraClockOffsets)
    .where(
      and(
        eq(cameraClockOffsets.galleryId, galleryId),
        eq(cameraClockOffsets.cameraSerial, camera),
        eq(cameraClockOffsets.manualOverride, true),
      ),
    );
  if (offsetMs !== null) {
    await db
      .insert(cameraClockOffsets)
      .values({ galleryId, cameraSerial: camera, offsetMs, manualOverride: true });
  }
  return true;
}

// ── Deleting ───────────────────────────────────────────────────────────────────────────────

/**
 * Remove a photo and its tags. Returns the storage keys to delete (original: private bucket;
 * derivatives: public bucket), or null if not found.
 * A photo someone has bought is hidden instead: the record and original stay so the buyer can
 * still download it, and only the public previews are removed.
 */
export async function deletePhoto(
  db: AnyDatabase,
  userId: string,
  photoId: string,
): Promise<{ original: string | null; derivatives: string[] } | null> {
  const photo = await ownedPhoto(db, userId, photoId);
  if (!photo) return null;
  const derivatives = [photo.previewKey, photo.thumbKey].filter((k): k is string => !!k);
  const sold = await db.$count(
    orderItems,
    sql`${orderItems.photoId} = ${photo.id} or exists (select 1 from ${orderItemPhotos} oip where oip.order_item_id = ${orderItems.id} and oip.photo_id = ${photo.id})`,
  );
  if (sold > 0) {
    await db.transaction(async (tx) => {
      await tx
        .update(photos)
        .set({ status: 'deleted', previewKey: null, thumbKey: null })
        .where(eq(photos.id, photo.id));
      await tx.delete(photoTags).where(eq(photoTags.photoId, photo.id));
    });
    return { original: null, derivatives };
  }
  await db.delete(photos).where(eq(photos.id, photo.id));
  return { original: photo.originalKey, derivatives };
}

/**
 * Delete a whole gallery. Returns the storage keys to remove, or null if it isn't mine.
 * Without sales, everything goes. With sales, buyers keep their downloads: unsold photos are
 * removed, sold ones lose their public previews but keep their originals (like deletePhoto),
 * and the gallery is archived (gone from the dashboard and public pages; its address freed).
 */
export async function deleteGallery(
  db: AnyDatabase,
  userId: string,
  galleryId: string,
): Promise<{ originals: string[]; derivatives: string[] } | null> {
  if (!isUuid(galleryId)) return null;
  const [gallery] = await db
    .select({ id: galleries.id, slug: galleries.slug })
    .from(galleries)
    .where(
      and(
        eq(galleries.id, galleryId),
        eq(galleries.photographerId, userId),
        enumNe(galleries.state, 'archived', 'gallery_state'),
      ),
    );
  if (!gallery) return null;
  const all = await db
    .select({
      id: photos.id,
      originalKey: photos.originalKey,
      previewKey: photos.previewKey,
      thumbKey: photos.thumbKey,
    })
    .from(photos)
    .where(eq(photos.galleryId, galleryId));
  const derivatives = all.flatMap((p) => [p.previewKey, p.thumbKey]).filter((k) => k !== null);
  const sales = await db.$count(orderItems, eq(orderItems.galleryId, galleryId));
  if (sales === 0) {
    await db.delete(galleries).where(eq(galleries.id, galleryId)); // photos, tags… cascade
    return { originals: all.map((p) => p.originalKey), derivatives };
  }
  const bought = await db
    .select({ id: photos.id })
    .from(photos)
    .where(
      and(
        eq(photos.galleryId, galleryId),
        or(
          inArray(photos.id, db.select({ id: orderItems.photoId }).from(orderItems)),
          inArray(photos.id, db.select({ id: orderItemPhotos.photoId }).from(orderItemPhotos)),
        ),
      ),
    );
  const sold = bought.map((p) => p.id);
  const unsold = all.filter((p) => !sold.includes(p.id));
  await db.transaction(async (tx) => {
    if (unsold.length)
      await tx.delete(photos).where(
        inArray(
          photos.id,
          unsold.map((p) => p.id),
        ),
      );
    if (sold.length) {
      await tx
        .update(photos)
        .set({ status: 'deleted', previewKey: null, thumbKey: null })
        .where(inArray(photos.id, sold));
      await tx.delete(photoTags).where(inArray(photoTags.photoId, sold));
      await tx.delete(detectedRiders).where(inArray(detectedRiders.photoId, sold));
    }
    await tx
      .update(galleries)
      .set({
        state: 'archived',
        hubVisibility: false,
        coverPhotoId: null,
        slug: `${gallery.slug}-deleted-${gallery.id.slice(0, 8)}`,
      })
      .where(eq(galleries.id, galleryId));
  });
  return { originals: unsold.map((p) => p.originalKey), derivatives };
}

// ── Cover photo ────────────────────────────────────────────────────────────────────────────

/** Make one of my processed photos the gallery's cover. False if it isn't mine or isn't ready. */
export async function setGalleryCover(
  db: AnyDatabase,
  userId: string,
  photoId: string,
): Promise<boolean> {
  const photo = await ownedPhoto(db, userId, photoId);
  if (!photo) return false;
  const updated = await db
    .update(galleries)
    .set({ coverPhotoId: photo.id })
    .where(
      and(
        eq(galleries.id, photo.galleryId),
        sql`exists (select 1 from ${photos} p where p.id = ${photo.id} and p.status = 'ready')`,
      ),
    )
    .returning({ id: galleries.id });
  return updated.length > 0;
}

/** Go back to the automatic cover (the photo with the most riders tagged). */
export async function clearGalleryCover(
  db: AnyDatabase,
  userId: string,
  galleryId: string,
): Promise<void> {
  if (!isUuid(galleryId)) return;
  await db
    .update(galleries)
    .set({ coverPhotoId: null })
    .where(and(eq(galleries.id, galleryId), eq(galleries.photographerId, userId)));
}

// ── Publishing ─────────────────────────────────────────────────────────────────────────────

export async function setGalleryPublished(
  db: AnyDatabase,
  userId: string,
  galleryId: string,
  publish: boolean,
): Promise<ActionResult> {
  if (!isUuid(galleryId)) return fail('Gallery not found');
  const [gallery] = await db
    .select({ id: galleries.id, publishedAt: galleries.publishedAt })
    .from(galleries)
    .where(and(eq(galleries.id, galleryId), eq(galleries.photographerId, userId)));
  if (!gallery) return fail('Gallery not found');

  if (publish) {
    const [ready] = await db
      .select({ id: photos.id })
      .from(photos)
      .where(and(eq(photos.galleryId, galleryId), enumEq(photos.status, 'ready', 'photo_status')))
      .limit(1);
    if (!ready) return fail('Upload at least one photo before publishing');
  }
  await db
    .update(galleries)
    .set(
      publish
        ? { state: 'published', publishedAt: gallery.publishedAt ?? new Date() }
        : { state: 'draft' },
    )
    .where(eq(galleries.id, galleryId));
  return { ok: true, value: undefined };
}

/** Status counts for the gallery sidebar. */
export interface TaggingProgress {
  /** Processed photos (ready or hidden). */
  photos: number;
  /** Of those, how many the tagger has read so far. */
  read: number;
  /** Of those, how many have no capture time (can't be placed on a lap). */
  untimed: number;
}

/** How far plate reading has got, and how many photos it can't check against timing. */
export async function taggingProgress(
  db: AnyDatabase,
  userId: string,
  galleryId: string,
): Promise<TaggingProgress> {
  if (!isUuid(galleryId)) return { photos: 0, read: 0, untimed: 0 };
  const [row] = await db
    .select({
      photos: sql<number>`count(*)`.mapWith(Number),
      read: sql<number>`count(${photos.platesReadAt})`.mapWith(Number),
      untimed: sql<number>`count(*) filter (where ${photos.capturedAtCorrected} is null)`.mapWith(
        Number,
      ),
    })
    .from(photos)
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(
      and(
        eq(photos.galleryId, galleryId),
        eq(galleries.photographerId, userId),
        sql`${photos.status} in ('ready', 'hidden')`,
      ),
    );
  return row!;
}

export async function photoStatusCounts(db: AnyDatabase, userId: string, galleryId: string) {
  if (!isUuid(galleryId)) return {};
  const rows = await db
    .select({ status: photos.status, count: sql<number>`count(*)`.mapWith(Number) })
    .from(photos)
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(and(eq(photos.galleryId, galleryId), eq(galleries.photographerId, userId)))
    .groupBy(photos.status)
    .orderBy(desc(sql`count(*)`));
  return Object.fromEntries(rows.map((r) => [r.status, r.count])) as Record<string, number>;
}
