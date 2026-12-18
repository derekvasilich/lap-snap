/**
 * Data for the tagging box: the riders in a gallery's waves, and "Could be" suggestions for one
 * photo from what the tagger stored on its riders (see tag-hints.ts for the matching).
 */
import { and, asc, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  detectedRiders,
  galleries,
  galleryRaces,
  photos,
  photoTags,
  raceParticipants,
  races,
  type AnyDatabase,
  type OcrCandidate,
} from '@lapsnap/db';
import {
  compareBibs,
  learnWords,
  MIN_LOOK,
  rankHints,
  type FigureEvidence,
  type RosterRider,
  type TagHint,
} from './tag-hints';

const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

/** The riders a gallery's photos can show: its waves, or the whole event. By plate. */
export async function galleryRoster(
  db: AnyDatabase,
  galleryId: string,
  eventId: string,
): Promise<RosterRider[]> {
  const scope = (
    await db
      .select({ raceId: galleryRaces.raceId })
      .from(galleryRaces)
      .where(eq(galleryRaces.galleryId, galleryId))
  ).map((r) => r.raceId);
  const rows = await db
    .select({
      participantId: raceParticipants.id,
      bib: raceParticipants.bib,
      fullName: raceParticipants.fullName,
      team: raceParticipants.team,
      raceName: races.name,
    })
    .from(raceParticipants)
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(and(eq(races.eventId, eventId), scope.length ? inArray(races.id, scope) : undefined))
    .orderBy(asc(races.sortOrder), asc(races.name));
  return rows
    .filter((r) => r.bib)
    .map((r) => ({ ...r, bib: r.bib!, team: r.team?.trim() || null }))
    .sort((a, b) => compareBibs(a.bib, b.bib));
}

/** Tags that tell us who a detected rider is: the photographer's, the racer's, confirmed
 * ones, and confident plate reads. */
const trusted = sql`${photoTags.state} <> 'rejected' and (${photoTags.source} in ('manual', 'racer_confirmed')
  or ${photoTags.state} = 'confirmed' or (${photoTags.source} = 'ocr' and ${photoTags.confidence} >= 0.9))`;

const texts = (candidates: OcrCandidate[] | null, region?: OcrCandidate['region']) =>
  (candidates ?? []).filter((c) => !region || c.region === region).map((c) => c.text);

/** "Could be" suggestions for one of the photographer's photos. */
export async function photoTagHints(
  db: AnyDatabase,
  userId: string,
  photoId: string,
): Promise<TagHint[]> {
  if (!isUuid(photoId)) return [];
  const [photo] = await db
    .select({ id: photos.id, galleryId: photos.galleryId, eventId: galleries.eventId })
    .from(photos)
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(and(eq(photos.id, photoId), eq(galleries.photographerId, userId)));
  if (!photo) return [];

  const tagged = await db
    .select({
      participantId: photoTags.participantId,
      detectedRiderId: photoTags.detectedRiderId,
      state: photoTags.state,
    })
    .from(photoTags)
    .where(eq(photoTags.photoId, photo.id));
  // Riders already identified (or rejected) here; and the detected riders they're on.
  const taken = new Set(tagged.map((t) => t.participantId));
  const named = new Set(
    tagged.filter((t) => t.state !== 'rejected' && t.detectedRiderId).map((t) => t.detectedRiderId),
  );
  const unnamed = (
    await db
      .select({ id: detectedRiders.id, ocr: detectedRiders.ocrCandidates })
      .from(detectedRiders)
      .where(eq(detectedRiders.photoId, photo.id))
  ).filter((d) => !named.has(d.id));
  if (unnamed.length === 0) return [];

  // Kit: each unnamed rider against riders identified elsewhere in the gallery, centred on
  // the gallery's average fingerprint (every crop is "a cyclist at this race").
  const mine = alias(detectedRiders, 'mine');
  const known = alias(detectedRiders, 'known');
  const inGallery = sql`(select p.id from photos p where p.gallery_id = ${photo.galleryId})`;
  const mean = sql`(select avg(d.embedding) from detected_riders d where d.photo_id in ${inGallery})`;
  const alone = sql`(select count(*) from detected_riders x
    where x.photo_id = ${known.photoId} and x.embedding is not null) = 1`;
  const looks = await db
    .select({
      figure: mine.id,
      participantId: photoTags.participantId,
      similarity:
        sql<number>`max(1 - ((${mine.embedding} - ${mean}) <=> (${known.embedding} - ${mean})))`.mapWith(
          Number,
        ),
    })
    .from(mine)
    .innerJoin(known, and(ne(known.photoId, photo.id), isNotNull(known.embedding)))
    .innerJoin(
      photoTags,
      or(
        eq(photoTags.detectedRiderId, known.id),
        // A tag added by hand on a photo with one rider in it: that's them.
        and(sql`${photoTags.detectedRiderId} is null`, eq(photoTags.photoId, known.photoId), alone),
      ),
    )
    .where(
      and(
        inArray(
          mine.id,
          unnamed.map((d) => d.id),
        ),
        isNotNull(mine.embedding),
        sql`${known.photoId} in ${inGallery}`,
        trusted,
      ),
    )
    .groupBy(mine.id, photoTags.participantId);

  // Jersey words each rider has been seen wearing on their identified photos.
  const seen = await db
    .select({ participantId: photoTags.participantId, ocr: detectedRiders.ocrCandidates })
    .from(photoTags)
    .innerJoin(detectedRiders, eq(detectedRiders.id, photoTags.detectedRiderId))
    .innerJoin(photos, eq(photos.id, detectedRiders.photoId))
    .where(and(eq(photos.galleryId, photo.galleryId), ne(photos.id, photo.id), trusted));
  const learned = learnWords(
    seen.map((s) => ({ participantId: s.participantId, texts: texts(s.ocr, 'chest') })),
  );

  const figures: FigureEvidence[] = unnamed.map((d) => ({
    texts: texts(d.ocr),
    looks: looks
      .filter((l) => l.figure === d.id && l.similarity >= MIN_LOOK)
      .map((l) => ({ participantId: l.participantId, similarity: l.similarity })),
  }));
  const roster = await galleryRoster(db, photo.galleryId, photo.eventId);
  return rankHints(roster, figures, learned, taken);
}
