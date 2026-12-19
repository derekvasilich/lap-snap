/**
 * "Is this you?": riders nobody has named yet in the published galleries of a race, for a
 * rider whose Race Story is missing photos, and their claim ("that's me"), which goes to the
 * photographer as a suggestion and isn't public until they confirm it.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  detectedRiders,
  events,
  galleries,
  photos,
  photoTags,
  raceParticipants,
  races,
  type AnyDatabase,
} from '@lapsnap/db';
import { linkByPlate, teamWordOn, words, type Box } from './tag-hints';
import { enumEq } from './db-enums';

const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

/** A stable pseudo-random number for a string (FNV-1a). */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Claims one rider can have waiting for review in one event (a brake on mischief). */
export const MAX_OPEN_CLAIMS = 30;

export interface UnnamedRider {
  /** The detected rider (cropped from the watermarked preview). */
  riderId: string;
  photoId: string;
  /** A word from the rider's team seen on this jersey ("MIDWEEK"), if any. */
  teamWord: string | null;
}

const published = and(
  enumEq(galleries.state, 'published', 'gallery_state'),
  sql`${galleries.publishedAt} is not null`,
  enumEq(photos.status, 'ready', 'photo_status'),
);

/** Published galleries that cover a race: chosen for it, or covering the whole event. */
const coversRace = (raceId: string) => sql`(
  exists (select 1 from gallery_races gr where gr.gallery_id = ${galleries.id} and gr.race_id = ${raceId})
  or not exists (select 1 from gallery_races gr where gr.gallery_id = ${galleries.id}))`;

/**
 * Unnamed riders in the race's published galleries: riders in the participant's team kit
 * first, then the rest shuffled afresh each time (``random`` for tests). Photos they're
 * already tagged in (or ruled out of) and riders the photographer skipped are left out.
 */
export async function unnamedRidersInRace(
  db: AnyDatabase,
  participantId: string,
  limit = 24,
  random: () => number = Math.random,
): Promise<{ riders: UnnamedRider[]; total: number }> {
  const none = { riders: [], total: 0 };
  if (!isUuid(participantId)) return none;
  const [me] = await db
    .select({ raceId: races.id, eventId: races.eventId, team: raceParticipants.team })
    .from(raceParticipants)
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(eq(raceParticipants.id, participantId));
  if (!me) return none;

  const found = await db
    .select({
      id: detectedRiders.id,
      photoId: detectedRiders.photoId,
      bbox: detectedRiders.bbox,
      ocr: detectedRiders.ocrCandidates,
    })
    .from(detectedRiders)
    .innerJoin(photos, eq(photos.id, detectedRiders.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(
      and(
        eq(galleries.eventId, me.eventId),
        published,
        coversRace(me.raceId),
        eq(detectedRiders.skipped, false),
      ),
    );
  if (found.length === 0) return none;
  const photoIds = [...new Set(found.map((f) => f.photoId))];
  const tags = await db
    .select({
      photoId: photoTags.photoId,
      participantId: photoTags.participantId,
      detectedRiderId: photoTags.detectedRiderId,
      state: photoTags.state,
      bib: raceParticipants.bib,
    })
    .from(photoTags)
    .innerJoin(raceParticipants, eq(raceParticipants.id, photoTags.participantId))
    .where(inArray(photoTags.photoId, photoIds));

  const byPhoto = new Map<string, typeof found>();
  for (const f of found) byPhoto.set(f.photoId, [...(byPhoto.get(f.photoId) ?? []), f]);
  const tagsByPhoto = new Map<string, typeof tags>();
  for (const t of tags) tagsByPhoto.set(t.photoId, [...(tagsByPhoto.get(t.photoId) ?? []), t]);

  const out: (UnnamedRider & { area: number })[] = [];
  for (const [photoId, inPhoto] of byPhoto) {
    const here = tagsByPhoto.get(photoId) ?? [];
    if (here.some((t) => t.participantId === participantId)) continue;
    const live = here.filter((t) => t.state !== 'rejected');
    const biggest = Math.max(0, ...inPhoto.map((r) => r.bbox.w * r.bbox.h));
    const prominent = inPhoto.filter((r) => r.bbox.w * r.bbox.h >= 0.4 * biggest);
    if (live.length >= prominent.length) continue; // everyone accounted for
    const named = new Set([
      ...live.map((t) => t.detectedRiderId),
      ...linkByPlate(inPhoto, live).keys(),
    ]);
    for (const r of prominent) {
      if (named.has(r.id)) continue;
      const chest = (r.ocr ?? []).filter((c) => c.region === 'chest').flatMap((c) => words(c.text));
      out.push({
        riderId: r.id,
        photoId,
        teamWord: teamWordOn(chest, me.team),
        area: r.bbox.w * r.bbox.h,
      });
    }
  }
  // Their team's kit first; the rest shuffled afresh on every visit (no better guess than
  // chance without capture times, and each refresh shows a different set).
  const salt = random();
  const shuffle = (riderId: string) => hash(`${salt}:${riderId}`);
  out.sort(
    (a, b) =>
      Number(!!b.teamWord) - Number(!!a.teamWord) ||
      (a.teamWord ? b.area - a.area : shuffle(a.riderId) - shuffle(b.riderId)),
  );
  return {
    riders: out
      .slice(0, limit)
      .map(({ riderId, photoId, teamWord }) => ({ riderId, photoId, teamWord })),
    total: out.length,
  };
}

/** A detected rider in a published photo: its watermarked preview and box, for a crop. */
export async function publicRiderCrop(
  db: AnyDatabase,
  riderId: string,
): Promise<{ previewKey: string; bbox: Box } | null> {
  if (!isUuid(riderId)) return null;
  const [row] = await db
    .select({ previewKey: photos.previewKey, bbox: detectedRiders.bbox })
    .from(detectedRiders)
    .innerJoin(photos, eq(photos.id, detectedRiders.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(and(eq(detectedRiders.id, riderId), published));
  return row?.previewKey ? { previewKey: row.previewKey, bbox: row.bbox } : null;
}

export type ClaimResult = { ok: true } | { ok: false; message: string };
/** The claim's rider, for the confirmation email. */
export interface ClaimedRider {
  fullName: string;
  eventName: string;
}
type ClaimCheck =
  | { ok: true; photoId: string; raceId: string; rider: ClaimedRider }
  | { ok: false; message: string };

/** Emails compare without case or surrounding spaces. */
export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/**
 * Whether a rider can claim this box: a rider in a published photo from their own event, with
 * no one on it, and not too many of theirs (by email) still waiting. Checked before the
 * confirmation email goes out, and again when it's confirmed.
 */
export async function checkClaim(
  db: AnyDatabase,
  email: string,
  riderId: string,
  participantId: string,
): Promise<ClaimCheck> {
  if (!isUuid(riderId) || !isUuid(participantId)) return { ok: false, message: 'Not found' };
  const [me] = await db
    .select({
      raceId: races.id,
      eventId: races.eventId,
      fullName: raceParticipants.fullName,
      eventName: events.name,
    })
    .from(raceParticipants)
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .innerJoin(events, eq(events.id, races.eventId))
    .where(eq(raceParticipants.id, participantId));
  const [figure] = await db
    .select({ photoId: detectedRiders.photoId, eventId: galleries.eventId })
    .from(detectedRiders)
    .innerJoin(photos, eq(photos.id, detectedRiders.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(and(eq(detectedRiders.id, riderId), published));
  if (!me || !figure || figure.eventId !== me.eventId) return { ok: false, message: 'Not found' };

  const [open] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(photoTags)
    .innerJoin(raceParticipants, eq(raceParticipants.id, photoTags.participantId))
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(
      and(
        eq(photoTags.claimantEmail, normalizeEmail(email)),
        enumEq(photoTags.source, 'racer_confirmed', 'tag_source'),
        enumEq(photoTags.state, 'possible', 'tag_state'),
        eq(races.eventId, me.eventId),
      ),
    );
  if ((open?.n ?? 0) >= MAX_OPEN_CLAIMS) {
    return { ok: false, message: 'You have a lot waiting for the photographers to check already.' };
  }
  const [taken] = await db
    .select({ id: photoTags.id })
    .from(photoTags)
    .where(
      and(
        eq(photoTags.photoId, figure.photoId),
        sql`((${photoTags.detectedRiderId} = ${riderId} and ${photoTags.state} <> 'rejected')
          or ${photoTags.participantId} = ${participantId})`,
      ),
    );
  if (taken) return { ok: false, message: 'Someone is already tagged there.' };
  const { raceId, fullName, eventName } = me;
  return { ok: true, photoId: figure.photoId, raceId, rider: { fullName, eventName } };
}

/**
 * "That's me", confirmed from the rider's email: saved as a suggestion on that box for the
 * photographer to confirm. It isn't public (or trusted by the tagger) until then.
 */
export async function claimRider(
  db: AnyDatabase,
  email: string,
  riderId: string,
  participantId: string,
): Promise<ClaimResult> {
  const [already] = isUuid(riderId)
    ? await db
        .select({ id: photoTags.id })
        .from(photoTags)
        .where(
          and(
            eq(photoTags.detectedRiderId, riderId),
            eq(photoTags.participantId, participantId),
            eq(photoTags.claimantEmail, normalizeEmail(email)),
          ),
        )
    : [];
  if (already) return { ok: true }; // the confirmation link, opened again
  const check = await checkClaim(db, email, riderId, participantId);
  if (!check.ok) return check;
  await db
    .insert(photoTags)
    .values({
      photoId: check.photoId,
      participantId,
      detectedRiderId: riderId,
      source: 'racer_confirmed',
      confidence: 0.5,
      state: 'possible',
      raceId: check.raceId,
      claimantEmail: normalizeEmail(email),
    })
    .onConflictDoNothing();
  return { ok: true };
}
