import {
  bigint,
  boolean,
  char,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uuid,
  vector,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { users, type WatermarkConfig } from './identity';
import { events, raceMoments, raceParticipants, races } from './results';
import { createdAt, galleryState, photoStatus, tagSource, tagState, updatedAt } from './types';

/** Kit fingerprint size: Youtu ReID (services/tagging kit_models.py) outputs 768 numbers. */
export const REID_EMBEDDING_DIMENSIONS = 768;

/** One photographer's gallery for one event. */
export const galleries = pgTable(
  'galleries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    photographerId: uuid('photographer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'restrict' }),
    title: text('title'),
    /** The gallery's URL under the photographer (/p/<photographer>/<slug>): from its title, or
     *  the event's slug when untitled. Follows the title until first published, then fixed. */
    slug: text('slug').notNull(),
    state: galleryState('state').notNull().default('draft'),
    singlePriceCents: integer('single_price_cents').notNull(),
    wholeRaceBundlePriceCents: integer('whole_race_bundle_price_cents'),
    onePerLapBundlePriceCents: integer('one_per_lap_bundle_price_cents'),
    currency: char('currency', { length: 3 }).notNull().default('CAD'),
    /** Up to 3 "5 for $35" deals; any photos in the gallery count. See core/pricing.ts. */
    packages: jsonb('packages').$type<GalleryPackage[]>().notNull().default([]),
    watermark: jsonb('watermark').$type<WatermarkConfig>(),
    /** Chosen cover photo; when unset (or the photo is gone) the most-tagged photo is used. */
    coverPhotoId: uuid('cover_photo_id').references((): AnyPgColumn => photos.id, {
      onDelete: 'set null',
    }),
    /** Photographer Protections: appear in the shared event hub / results / Race Stories. */
    hubVisibility: boolean('hub_visibility').notNull().default(true),
    /** Photographer Protections: include photos in bundles spanning several photographers. */
    crossPhotographerBundles: boolean('cross_photographer_bundles').notNull().default(false),
    accreditationConfirmed: boolean('accreditation_confirmed').notNull().default(false),
    /** Look-alike suggestions (kit matching). Only takes effect without youth riders in the
     *  gallery's waves; see lib/kit-matching.ts. */
    kitMatching: boolean('kit_matching').notNull().default(true),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  // A photographer can have several galleries at one event (e.g. youth waves on their own).
  (t) => [
    unique('galleries_photographer_slug_uq').on(t.photographerId, t.slug),
    index('galleries_photographer_event_idx').on(t.photographerId, t.eventId),
  ],
);

/**
 * The races (waves) a gallery covers, when the photographer shot only some of the day. No rows
 * means the whole event. Plate reading only matches riders in these races.
 */
export const galleryRaces = pgTable(
  'gallery_races',
  {
    galleryId: uuid('gallery_id')
      .notNull()
      .references(() => galleries.id, { onDelete: 'cascade' }),
    raceId: uuid('race_id')
      .notNull()
      .references(() => races.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.galleryId, t.raceId] })],
);

/** Where on course a photographer stood, for a period of time. */
export const photoSpots = pgTable('photo_spots', {
  id: uuid('id').primaryKey().defaultRandom(),
  galleryId: uuid('gallery_id')
    .notNull()
    .references(() => galleries.id, { onDelete: 'cascade' }),
  name: text('name'),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  coursePosition: real('course_position'),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  /** Fraction of a lap between the timing line and this spot, solved by the timing solver. */
  spotLagFraction: real('spot_lag_fraction'),
  autoDetected: boolean('auto_detected').notNull().default(false),
  createdAt: createdAt(),
});

/** Solved camera clock offset per camera body and time segment. */
export const cameraClockOffsets = pgTable(
  'camera_clock_offsets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    galleryId: uuid('gallery_id')
      .notNull()
      .references(() => galleries.id, { onDelete: 'cascade' }),
    cameraSerial: text('camera_serial').notNull(),
    validFrom: timestamp('valid_from', { withTimezone: true }),
    validTo: timestamp('valid_to', { withTimezone: true }),
    offsetMs: bigint('offset_ms', { mode: 'number' }).notNull(),
    residualMs: integer('residual_ms'),
    nMatches: integer('n_matches').notNull().default(0),
    manualOverride: boolean('manual_override').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('camera_clock_offsets_gallery_camera_idx').on(t.galleryId, t.cameraSerial)],
);

export const photos = pgTable(
  'photos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    galleryId: uuid('gallery_id')
      .notNull()
      .references(() => galleries.id, { onDelete: 'cascade' }),
    originalKey: text('original_key').notNull(),
    previewKey: text('preview_key'),
    thumbKey: text('thumb_key'),
    originalFilename: text('original_filename'),
    sha256: text('sha256').notNull(),
    width: integer('width'),
    height: integer('height'),
    bytes: bigint('bytes', { mode: 'number' }),
    /** EXIF DateTimeOriginal as written by the camera: local time, no zone. */
    capturedAtRaw: timestamp('captured_at_raw', { withTimezone: false, precision: 3 }),
    /** EXIF OffsetTimeOriginal, e.g. "-04:00", when the camera records it. */
    capturedAtOffset: text('captured_at_offset'),
    /** True capture time after clock-offset correction. */
    capturedAtCorrected: timestamp('captured_at_corrected', { withTimezone: true, precision: 3 }),
    cameraSerial: text('camera_serial'),
    cameraModel: text('camera_model'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    photoSpotId: uuid('photo_spot_id').references(() => photoSpots.id, { onDelete: 'set null' }),
    burstId: uuid('burst_id'),
    /** When the tagger last read this photo's plates and riders (null: not read yet). */
    platesReadAt: timestamp('plates_read_at', { withTimezone: true }),
    status: photoStatus('status').notNull().default('uploaded'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('photos_gallery_sha_uq').on(t.galleryId, t.sha256),
    index('photos_gallery_captured_idx').on(t.galleryId, t.capturedAtCorrected),
  ],
);

export interface GalleryPackage {
  photoCount: number;
  priceCents: number;
}

export interface BoundingBox {
  /** Normalized 0..1 coordinates relative to the image. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OcrCandidate {
  text: string;
  confidence: number;
  /** chest: text read on the rider's upper body (jersey words, sometimes the plate). */
  region: 'plate' | 'bib' | 'hip_number' | 'frame_number' | 'chest';
}

/** A rider (person + bike) detected in a photo. */
export const detectedRiders = pgTable(
  'detected_riders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    photoId: uuid('photo_id')
      .notNull()
      .references(() => photos.id, { onDelete: 'cascade' }),
    bbox: jsonb('bbox').$type<BoundingBox>().notNull(),
    numberRegions: jsonb('number_regions').$type<BoundingBox[]>().notNull().default([]),
    ocrCandidates: jsonb('ocr_candidates').$type<OcrCandidate[]>().notNull().default([]),
    embedding: vector('embedding', { dimensions: REID_EMBEDDING_DIMENSIONS }),
    clusterId: text('cluster_id'),
    /** The photographer said this isn't a racer to tag here (a spectator, someone behind the
     * tape): it doesn't count towards "needs a tag", and isn't suggested or offered. */
    skipped: boolean('skipped').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index('detected_riders_photo_idx').on(t.photoId),
    index('detected_riders_embedding_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
  ],
);

/** "This rider is in this photo", with where they were in the race at that moment. */
export const photoTags = pgTable(
  'photo_tags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    photoId: uuid('photo_id')
      .notNull()
      .references(() => photos.id, { onDelete: 'cascade' }),
    detectedRiderId: uuid('detected_rider_id').references(() => detectedRiders.id, {
      onDelete: 'set null',
    }),
    participantId: uuid('participant_id')
      .notNull()
      .references(() => raceParticipants.id, { onDelete: 'cascade' }),
    source: tagSource('source').notNull(),
    confidence: real('confidence').notNull(),
    state: tagState('state').notNull(),
    raceId: uuid('race_id').references(() => races.id, { onDelete: 'cascade' }),
    lapNumber: integer('lap_number'),
    positionAtCapture: integer('position_at_capture'),
    gapToLeaderMs: integer('gap_to_leader_ms'),
    groupNumber: integer('group_number'),
    raceMomentId: uuid('race_moment_id').references(() => raceMoments.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** A rider's "That's me" claim: the email they confirmed it from (riders have no account). */
    claimantEmail: text('claimant_email'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('photo_tags_photo_participant_uq').on(t.photoId, t.participantId),
    index('photo_tags_participant_state_idx').on(t.participantId, t.state),
    index('photo_tags_race_lap_idx').on(t.raceId, t.lapNumber),
  ],
);

/** Labelled examples from manual fixes and racer confirmations, for retraining. */
export const trainingLabels = pgTable('training_labels', {
  id: uuid('id').primaryKey().defaultRandom(),
  photoId: uuid('photo_id')
    .notNull()
    .references(() => photos.id, { onDelete: 'cascade' }),
  detectedRiderId: uuid('detected_rider_id').references(() => detectedRiders.id, {
    onDelete: 'set null',
  }),
  bib: text('bib').notNull(),
  labelSource: tagSource('label_source').notNull(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
});
