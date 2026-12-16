import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './identity';
import { photos } from './galleries';
import { events, raceParticipants, races } from './results';
import { citext, createdAt, optoutScope, takedownStatus } from './types';

/** "Hide me": racers who don't want to be tagged or shown. */
export const riderOptouts = pgTable(
  'rider_optouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    participantId: uuid('participant_id').references(() => raceParticipants.id, {
      onDelete: 'set null',
    }),
    licenseId: text('license_id'),
    fullName: text('full_name').notNull(),
    email: citext('email').notNull(),
    scope: optoutScope('scope').notNull().default('hide_photos'),
    createdAt: createdAt(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
  },
  (t) => [index('rider_optouts_license_idx').on(t.licenseId)],
);

export const takedownRequests = pgTable('takedown_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  photoId: uuid('photo_id')
    .notNull()
    .references(() => photos.id, { onDelete: 'cascade' }),
  requesterEmail: citext('requester_email').notNull(),
  reason: text('reason').notNull(),
  status: takedownStatus('status').notNull().default('open'),
  createdAt: createdAt(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedBy: uuid('resolved_by').references(() => users.id, { onDelete: 'set null' }),
});

/** "Notify me when my photos are ready." */
export const photoNotificationSubscriptions = pgTable(
  'photo_notification_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    raceId: uuid('race_id').references(() => races.id, { onDelete: 'cascade' }),
    bib: text('bib'),
    riderName: text('rider_name'),
    email: citext('email').notNull(),
    createdAt: createdAt(),
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
  },
  (t) => [index('photo_notification_subscriptions_event_idx').on(t.eventId)],
);
