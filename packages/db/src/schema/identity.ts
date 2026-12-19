import {
  boolean,
  char,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { citext, createdAt, discipline, payoutSchedule, updatedAt, userRole } from './types';

/** Application users. Cognito handles sign-in; everything else lives here, keyed by Cognito `sub`. */
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  cognitoSub: text('cognito_sub').notNull().unique(),
  email: citext('email').notNull().unique(),
  displayName: text('display_name'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const userRoles = pgTable(
  'user_roles',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: userRole('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.role] })],
);

export interface WatermarkConfig {
  text?: string;
  logoKey?: string;
  opacity: number;
  placement: 'tiled' | 'center' | 'bottom_right';
}

export const photographerProfiles = pgTable('photographer_profiles', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  slug: citext('slug').notNull().unique(),
  displayName: text('display_name').notNull(),
  bio: text('bio'),
  avatarKey: text('avatar_key'),
  coverKey: text('cover_key'),
  homeRegion: text('home_region'),
  disciplines: discipline('disciplines').array().notNull().default([]),
  instagramUrl: text('instagram_url'),
  websiteUrl: text('website_url'),
  defaultSinglePriceCents: integer('default_single_price_cents'),
  defaultBundlePriceCents: integer('default_bundle_price_cents'),
  currency: char('currency', { length: 3 }).notNull().default('CAD'),
  defaultWatermark: jsonb('default_watermark').$type<WatermarkConfig>(),
  stripeAccountId: text('stripe_account_id').unique(),
  stripeOnboarded: boolean('stripe_onboarded').notNull().default(false),
  /** The photographer terms they agreed to (PHOTOGRAPHER_TERMS_VERSION, a date), and when. */
  termsVersion: text('terms_version'),
  termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const photographerPayoutSettings = pgTable('photographer_payout_settings', {
  photographerId: uuid('photographer_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  schedule: payoutSchedule('schedule').notNull().default('weekly'),
  minimumCents: integer('minimum_cents').notNull().default(2500),
  updatedAt: updatedAt(),
});
