import {
  boolean,
  char,
  date,
  doublePrecision,
  index,
  integer,
  pgTable,
  real,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './identity';
import {
  citext,
  createdAt,
  discipline,
  participantStatus,
  raceFormat,
  raceMomentType,
  raceStartSource,
  raceStatus,
  sourcePlatform,
  timingPointType,
  updatedAt,
} from './types';

/** Canonical events: one row per real-world race event, shared by every photographer. */
export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: citext('slug').notNull().unique(),
    name: text('name').notNull(),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on'),
    locationName: text('location_name'),
    region: text('region'),
    country: char('country', { length: 2 }).notNull().default('CA'),
    /** IANA zone the race is in, for results that publish local times without one. */
    timeZone: text('time_zone'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    discipline: discipline('discipline').notNull(),
    series: text('series'),
    sourcePlatform: sourcePlatform('source_platform').notNull(),
    externalEventId: text('external_event_id'),
    sourceUrl: text('source_url'),
    mediaAccreditationRequired: boolean('media_accreditation_required').notNull().default(false),
    mediaAccreditationUrl: text('media_accreditation_url'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('events_source_external_uq').on(t.sourcePlatform, t.externalEventId),
    index('events_name_trgm_idx').using('gin', t.name.op('gin_trgm_ops')),
    index('events_location_trgm_idx').using('gin', t.locationName.op('gin_trgm_ops')),
    index('events_starts_on_idx').on(t.startsOn),
    index('events_country_region_idx').on(t.country, t.region),
  ],
);

/** A race within an event: one category / wave with its own start. */
export const races = pgTable(
  'races',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    slug: citext('slug').notNull(),
    name: text('name').notNull(),
    discipline: discipline('discipline'),
    format: raceFormat('format').notNull().default('laps'),
    scheduledStartAt: timestamp('scheduled_start_at', { withTimezone: true }),
    actualStartAt: timestamp('actual_start_at', { withTimezone: true, precision: 3 }),
    startSource: raceStartSource('start_source').notNull().default('unknown'),
    /** Start wave, when categories share a start. */
    wave: text('wave'),
    /** Riders are minors (from the race or event name at import; see core isYouthRace and
     *  isYouthEvent). Galleries
     *  with youth riders get no kit matching. */
    youth: boolean('youth').notNull().default(false),
    expectedLaps: integer('expected_laps'),
    status: raceStatus('status').notNull().default('upcoming'),
    externalRaceId: text('external_race_id'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique('races_event_slug_uq').on(t.eventId, t.slug)],
);

export const raceParticipants = pgTable(
  'race_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    raceId: uuid('race_id')
      .notNull()
      .references(() => races.id, { onDelete: 'cascade' }),
    /** Text: plates can be alphanumeric. */
    bib: text('bib').notNull(),
    firstName: text('first_name'),
    lastName: text('last_name'),
    fullName: text('full_name').notNull(),
    team: text('team'),
    category: text('category'),
    licenseId: text('license_id'),
    status: participantStatus('status').notNull().default('unknown'),
    finalPlace: integer('final_place'),
    totalTimeMs: integer('total_time_ms'),
    lapsCompleted: integer('laps_completed'),
    gapToWinnerMs: integer('gap_to_winner_ms'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('race_participants_race_bib_uq').on(t.raceId, t.bib),
    index('race_participants_name_trgm_idx').using('gin', t.fullName.op('gin_trgm_ops')),
    index('race_participants_bib_idx').on(t.bib),
    index('race_participants_license_idx').on(t.licenseId),
  ],
);

export const timingPoints = pgTable(
  'timing_points',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    raceId: uuid('race_id')
      .notNull()
      .references(() => races.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    type: timingPointType('type').notNull().default('lap_line'),
    sequence: integer('sequence').notNull().default(0),
    /** Fraction of the lap / course from the start line, 0..1. */
    coursePosition: real('course_position'),
  },
  (t) => [unique('timing_points_race_name_uq').on(t.raceId, t.name)],
);

/** One row per rider per timing-point crossing, with derived race-context metrics. */
export const passings = pgTable(
  'passings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    participantId: uuid('participant_id')
      .notNull()
      .references(() => raceParticipants.id, { onDelete: 'cascade' }),
    timingPointId: uuid('timing_point_id')
      .notNull()
      .references(() => timingPoints.id, { onDelete: 'cascade' }),
    lapNumber: integer('lap_number').notNull(),
    /** Null when the platform only publishes lap durations and the start time isn't known yet. */
    passingAt: timestamp('passing_at', { withTimezone: true, precision: 3 }),
    elapsedMs: integer('elapsed_ms'),
    lapTimeMs: integer('lap_time_ms'),
    positionAtPassing: integer('position_at_passing'),
    gapToLeaderMs: integer('gap_to_leader_ms'),
    gapToAheadMs: integer('gap_to_ahead_ms'),
    groupNumber: integer('group_number'),
  },
  (t) => [
    unique('passings_participant_point_lap_uq').on(t.participantId, t.timingPointId, t.lapNumber),
    index('passings_point_lap_time_idx').on(t.timingPointId, t.lapNumber, t.passingAt),
  ],
);

export const raceMoments = pgTable(
  'race_moments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    raceId: uuid('race_id')
      .notNull()
      .references(() => races.id, { onDelete: 'cascade' }),
    type: raceMomentType('type').notNull(),
    lapNumber: integer('lap_number'),
    participantId: uuid('participant_id').references(() => raceParticipants.id, {
      onDelete: 'cascade',
    }),
    /** Null until the race is tied to the clock (see passings.passing_at). */
    startsAt: timestamp('starts_at', { withTimezone: true, precision: 3 }),
    endsAt: timestamp('ends_at', { withTimezone: true, precision: 3 }),
  },
  (t) => [index('race_moments_race_idx').on(t.raceId)],
);

/** Every fetch of results data. Raw payloads live in S3 so parsers can be re-run. */
export const resultsRevisions = pgTable(
  'results_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    sourcePlatform: sourcePlatform('source_platform').notNull(),
    sourceUrl: text('source_url'),
    rawPayloadKey: text('raw_payload_key').notNull(),
    contentHash: text('content_hash').notNull(),
    isFinal: boolean('is_final').notNull().default(false),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('results_revisions_event_hash_uq').on(t.eventId, t.contentHash)],
);
