/**
 * Data for tagging: the riders in a gallery's waves (the typeahead), and the "Could be" strip:
 * who each unnamed rider in a photo could be, from what the tagger stored on them (see
 * tag-hints.ts for the matching).
 */
import { and, asc, eq, gte, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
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
import { enumNe } from './db-enums';
import {
  compareBibs,
  flagTeammates,
  learnWords,
  linkByPlate,
  loneRider,
  MIN_LOOK,
  pickRefs,
  rankHints,
  STRIP_CANDIDATES,
  SUGGESTION_REASONS,
  type Box,
  type FigureEvidence,
  type RosterRider,
  type StripCandidate,
  type StripFigure,
} from './tag-hints';

const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);
/** Identified riders compared per figure, nearest first. */
const CLOSEST_KNOWN = 20;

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

/** Tags that tell us who a detected rider is: the photographer's, confirmed ones, and
 * confident plate reads. A rider's own claim counts only once the photographer confirms it. */
const trusted = sql`${photoTags.state} <> 'rejected' and (${photoTags.source} = 'manual'
  or ${photoTags.state} = 'confirmed' or (${photoTags.source} = 'ocr' and ${photoTags.confidence} >= 0.9))`;

const texts = (candidates: OcrCandidate[] | null, region?: OcrCandidate['region']) =>
  (candidates ?? []).filter((c) => !region || c.region === region).map((c) => c.text);

/**
 * The "Could be" strip for one photo or a whole gallery: each prominent rider nobody has named
 * yet (or only the tagger has, unsure), with up to three riders they could be (maybe none) and
 * crops of those riders from elsewhere in the gallery to compare. Skipped riders (not racing
 * here) are left out. By photo id; photos with nobody to ask about are left out. Owner only.
 */
export async function figureHints(
  db: AnyDatabase,
  userId: string,
  scope: { galleryId: string } | { photoId: string },
): Promise<Map<string, StripFigure[]>> {
  const out = new Map<string, StripFigure[]>();
  const id = 'galleryId' in scope ? scope.galleryId : scope.photoId;
  if (!isUuid(id)) return out;
  const [gallery] = await db
    .select({ id: galleries.id, eventId: galleries.eventId })
    .from(galleries)
    .where(
      and(
        eq(galleries.photographerId, userId),
        'galleryId' in scope
          ? eq(galleries.id, scope.galleryId)
          : sql`${galleries.id} = (select gallery_id from photos where id = ${scope.photoId})`,
      ),
    );
  if (!gallery) return out;
  const only = 'photoId' in scope ? scope.photoId : null;

  // Everyone the tagger found in the gallery, and every tag on those photos.
  const riders = await db
    .select({
      id: detectedRiders.id,
      photoId: detectedRiders.photoId,
      bbox: detectedRiders.bbox,
      ocr: detectedRiders.ocrCandidates,
      // Skipped riders (spectators) are never asked about, but still count as someone in the
      // photo: a typed tag on a photo with a spectator left isn't that spectator.
      skipped: detectedRiders.skipped,
    })
    .from(detectedRiders)
    .innerJoin(photos, eq(photos.id, detectedRiders.photoId))
    .where(and(eq(photos.galleryId, gallery.id), enumNe(photos.status, 'deleted', 'photo_status')));
  const tags = await db
    .select({
      id: photoTags.id,
      photoId: photoTags.photoId,
      participantId: photoTags.participantId,
      detectedRiderId: photoTags.detectedRiderId,
      source: photoTags.source,
      state: photoTags.state,
      trusted: sql<boolean>`${trusted}`,
      bib: raceParticipants.bib,
      fullName: raceParticipants.fullName,
      team: raceParticipants.team,
      raceName: races.name,
    })
    .from(photoTags)
    .innerJoin(photos, eq(photos.id, photoTags.photoId))
    .innerJoin(raceParticipants, eq(raceParticipants.id, photoTags.participantId))
    .innerJoin(races, eq(races.id, raceParticipants.raceId))
    .where(eq(photos.galleryId, gallery.id));

  const ridersByPhoto = new Map<string, typeof riders>();
  for (const r of riders)
    ridersByPhoto.set(r.photoId, [...(ridersByPhoto.get(r.photoId) ?? []), r]);
  const tagsByPhoto = new Map<string, typeof tags>();
  for (const t of tags) tagsByPhoto.set(t.photoId, [...(tagsByPhoto.get(t.photoId) ?? []), t]);

  // Tags not tied to a box, matched to the box whose plate reads their number.
  const plateLinks = new Map<string, (typeof tags)[number]>();
  for (const [photoId, inPhoto] of ridersByPhoto) {
    const live = (tagsByPhoto.get(photoId) ?? []).filter((t) => t.state !== 'rejected');
    for (const [riderId, tag] of linkByPlate(inPhoto, live)) plateLinks.set(riderId, tag);
  }
  const boxOf = new Map([...plateLinks].map(([riderId, tag]) => [tag.id, riderId]));

  // Who each detected rider is, where we know: a trusted tag on it (or on its plate), or a
  // plate typed by hand when it's the only one left to place and the photo has one prominent
  // rider nobody's named (as the tagger's solve decides it).
  const known: { participantId: string; riderId: string; photoId: string; area: number }[] = [];
  const byId = new Map(riders.map((r) => [r.id, r]));
  const loneUnnamed = new Map<string, (typeof riders)[number]>();
  for (const [photoId, inPhoto] of ridersByPhoto) {
    const live = (tagsByPhoto.get(photoId) ?? []).filter((t) => t.state !== 'rejected');
    const placed = live.filter((t) => t.detectedRiderId ?? boxOf.get(t.id));
    const named = new Set(placed.map((t) => t.detectedRiderId ?? boxOf.get(t.id)));
    const namedRiders = new Set(placed.map((t) => t.participantId));
    const unplaced = live.filter(
      (t) =>
        t.trusted && !(t.detectedRiderId ?? boxOf.get(t.id)) && !namedRiders.has(t.participantId),
    );
    const lone = loneRider(inPhoto.filter((r) => !named.has(r.id)));
    if (unplaced.length === 1 && lone && !lone.skipped) loneUnnamed.set(unplaced[0]!.id, lone);
  }
  for (const t of tags) {
    if (!t.trusted) continue;
    const linked = t.detectedRiderId ?? boxOf.get(t.id);
    const r = linked ? byId.get(linked) : loneUnnamed.get(t.id);
    if (r)
      known.push({
        participantId: t.participantId,
        riderId: r.id,
        photoId: r.photoId,
        area: r.bbox.w * r.bbox.h,
      });
  }

  const identified = new Set(known.map((k) => k.riderId));
  // The figures to ask about: prominent, and not named by a tag that isn't in doubt.
  const figures: ((typeof riders)[number] & { suggestion?: (typeof tags)[number] })[] = [];
  for (const [photoId, inPhoto] of ridersByPhoto) {
    if (only && photoId !== only) continue;
    const racing = inPhoto.filter((r) => !r.skipped);
    const biggest = Math.max(0, ...racing.map((r) => r.bbox.w * r.bbox.h));
    const prominent = racing.filter((r) => r.bbox.w * r.bbox.h >= 0.4 * biggest);
    const photoTagsHere = tagsByPhoto.get(photoId) ?? [];
    const live = photoTagsHere.filter((t) => t.state !== 'rejected');
    // Everyone accounted for (plates typed without picking a box): nothing to ask.
    if (live.length >= prominent.length && !live.some((t) => t.state === 'possible')) continue;
    for (const r of prominent) {
      if (identified.has(r.id)) continue;
      const onIt = live.filter((t) => t.detectedRiderId === r.id || plateLinks.get(r.id) === t);
      if (onIt.some((t) => t.state !== 'possible')) continue;
      figures.push({ ...r, suggestion: onIt[0] });
    }
  }
  if (figures.length === 0) return out;

  // Kit: each figure against the identified riders elsewhere in the gallery, centred on the
  // gallery's average fingerprint (every crop is "a cyclist at this race").
  const mine = alias(detectedRiders, 'mine');
  const other = alias(detectedRiders, 'other');
  const inGallery = sql`(select p.id from photos p where p.gallery_id = ${gallery.id})`;
  const mean = sql`(select avg(d.embedding) from detected_riders d where d.photo_id in ${inGallery})`;
  const knownIds = [...new Set(known.map((k) => k.riderId))];
  // The closest identified riders to each figure (all pairs would be figures × known rows).
  const distance = sql`((${mine.embedding} - ${mean}) <=> (${other.embedding} - ${mean}))`;
  const pairs = db
    .select({
      figure: sql<string>`${mine.id}`.as('figure'),
      other: sql<string>`${other.id}`.as('other'),
      similarity: sql<number>`1 - ${distance}`.as('similarity'),
      rank: sql<number>`row_number() over (partition by ${mine.id} order by ${distance})`.as(
        'rank',
      ),
    })
    .from(mine)
    .innerJoin(other, and(ne(other.photoId, mine.photoId), isNotNull(other.embedding)))
    .where(
      and(
        inArray(
          mine.id,
          figures.map((f) => f.id),
        ),
        isNotNull(mine.embedding),
        inArray(other.id, knownIds),
      ),
    )
    .as('pairs');
  const looks = knownIds.length
    ? (
        await db
          .select({ figure: pairs.figure, other: pairs.other, similarity: pairs.similarity })
          .from(pairs)
          .where(and(lte(pairs.rank, CLOSEST_KNOWN), gte(pairs.similarity, MIN_LOOK)))
      ).map((l) => ({ ...l, similarity: Number(l.similarity) }))
    : [];
  const whoIs = new Map<string, string[]>();
  for (const k of known) whoIs.set(k.riderId, [...(whoIs.get(k.riderId) ?? []), k.participantId]);

  // Jersey words each rider has been seen wearing on their identified photos.
  const learned = learnWords(
    known.map((k) => ({
      participantId: k.participantId,
      texts: texts(byId.get(k.riderId)!.ocr, 'chest'),
    })),
  );

  const roster = await galleryRoster(db, gallery.id, gallery.eventId);
  for (const f of figures) {
    const taken = new Set((tagsByPhoto.get(f.photoId) ?? []).map((t) => t.participantId));
    const best = new Map<string, number>();
    for (const l of looks) {
      if (l.figure !== f.id) continue;
      for (const participantId of whoIs.get(l.other) ?? []) {
        best.set(participantId, Math.max(best.get(participantId) ?? 0, l.similarity));
      }
    }
    const evidence: FigureEvidence = {
      texts: texts(f.ocr),
      looks: [...best]
        .filter(([, similarity]) => similarity >= MIN_LOOK)
        .map(([participantId, similarity]) => ({ participantId, similarity })),
    };
    const refs = pickRefs(known, f.photoId);
    const candidates: StripCandidate[] = [];
    const s = f.suggestion;
    if (s) {
      candidates.push({
        rider: {
          participantId: s.participantId,
          bib: s.bib ?? '',
          fullName: s.fullName,
          team: s.team?.trim() || null,
          raceName: s.raceName,
        },
        reasons: [SUGGESTION_REASONS[s.source] ?? 'suggested'],
        tagId: s.id,
        sameTeamAs: null,
        refs: refs.get(s.participantId) ?? [],
      });
    }
    for (const hint of rankHints(roster, [evidence], learned, taken, STRIP_CANDIDATES)) {
      if (candidates.length >= STRIP_CANDIDATES) break;
      candidates.push({
        rider: hint.rider,
        reasons: hint.reasons,
        tagId: null,
        sameTeamAs: null,
        refs: refs.get(hint.rider.participantId) ?? [],
      });
    }
    // Kept with no candidates too: the strip still shows who the photo is waiting on.
    out.set(f.photoId, [
      ...(out.get(f.photoId) ?? []),
      { riderId: f.id, bbox: f.bbox, candidates: flagTeammates(candidates) },
    ]);
  }
  // Left to right, as in the photo.
  for (const list of out.values()) list.sort((a, b) => a.bbox.x - b.bbox.x);
  return out;
}

/** The detected rider's box and its photo's original, for a crop. Owner only. */
export async function ownedRiderCrop(
  db: AnyDatabase,
  userId: string,
  riderId: string,
): Promise<{ originalKey: string; bbox: Box; plates: Box[] } | null> {
  if (!isUuid(riderId)) return null;
  const [row] = await db
    .select({
      originalKey: photos.originalKey,
      bbox: detectedRiders.bbox,
      plates: detectedRiders.numberRegions,
    })
    .from(detectedRiders)
    .innerJoin(photos, eq(photos.id, detectedRiders.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .where(and(eq(detectedRiders.id, riderId), eq(galleries.photographerId, userId)));
  return row ?? null;
}
