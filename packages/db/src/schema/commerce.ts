import {
  boolean,
  char,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './identity';
import { galleries, photos } from './galleries';
import { raceParticipants } from './results';
import {
  citext,
  createdAt,
  ledgerEntryType,
  orderItemKind,
  orderStatus,
  paymentProvider,
  payoutStatus,
  taxType,
} from './types';

/** Versioned buyer service fee schedules. Every order records the schedule it used. */
export const feeSchedules = pgTable(
  'fee_schedules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    version: integer('version').notNull(),
    region: text('region').notNull().default('default'),
    pctBps: integer('pct_bps').notNull(),
    fixedCents: integer('fixed_cents').notNull(),
    minFeeCents: integer('min_fee_cents').notNull().default(0),
    currency: char('currency', { length: 3 }).notNull().default('CAD'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    createdAt: createdAt(),
  },
  (t) => [unique('fee_schedules_region_version_uq').on(t.region, t.version)],
);

export const taxRates = pgTable(
  'tax_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    country: char('country', { length: 2 }).notNull(),
    region: text('region').notNull(),
    type: taxType('type').notNull(),
    /** Parts per million: 13% = 130000, 9.975% = 99750. */
    ratePpm: integer('rate_ppm').notNull(),
    /** Confirmed by an accountant to apply to digital photo sales. Unverified rates aren't charged. */
    verified: boolean('verified').notNull().default(false),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
  },
  (t) => [unique('tax_rates_region_type_from_uq').on(t.country, t.region, t.type, t.effectiveFrom)],
);

export interface TaxBreakdownLine {
  type: string;
  ratePpm: number;
  amountCents: number;
}

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    buyerEmail: citext('buyer_email').notNull(),
    buyerUserId: uuid('buyer_user_id').references(() => users.id, { onDelete: 'set null' }),
    status: orderStatus('status').notNull().default('pending'),
    paymentProvider: paymentProvider('payment_provider').notNull(),
    /** Stripe Checkout Session id (or PayPal order id). Unique: makes webhooks idempotent. */
    providerPaymentId: text('provider_payment_id').unique(),
    currency: char('currency', { length: 3 }).notNull(),
    subtotalCents: integer('subtotal_cents').notNull(),
    serviceFeeCents: integer('service_fee_cents').notNull(),
    taxCents: integer('tax_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    taxBreakdown: jsonb('tax_breakdown').$type<TaxBreakdownLine[]>().notNull().default([]),
    buyerCountry: char('buyer_country', { length: 2 }),
    buyerRegion: text('buyer_region'),
    feeScheduleId: uuid('fee_schedule_id')
      .notNull()
      .references(() => feeSchedules.id),
    /** Photographer Protections: the photographer whose link brought the buyer, if any. */
    sourcePhotographerId: uuid('source_photographer_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** Photographers the buyer agreed to share their email with. */
    sharedEmailWith: uuid('shared_email_with').array().notNull().default([]),
    /** Secret in the buyer's download link (they don't need an account). */
    downloadToken: text('download_token').notNull().unique(),
    /** When the order confirmation email (with the download link) went out. Sent once. */
    confirmationSentAt: timestamp('confirmation_sent_at', { withTimezone: true }),
    /** Last "Lost your link?" email for this buyer: limits how often it can be re-sent. */
    linksResentAt: timestamp('links_resent_at', { withTimezone: true }),
    createdAt: createdAt(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
  },
  (t) => [index('orders_buyer_email_idx').on(t.buyerEmail)],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    kind: orderItemKind('kind').notNull(),
    photographerId: uuid('photographer_id')
      .notNull()
      .references(() => users.id),
    galleryId: uuid('gallery_id')
      .notNull()
      .references(() => galleries.id),
    /** For single photos. */
    photoId: uuid('photo_id').references(() => photos.id),
    /** For bundles: the rider the bundle is for. */
    participantId: uuid('participant_id').references(() => raceParticipants.id),
    listPriceCents: integer('list_price_cents').notNull(),
    /** What the photographer is credited (equals list price, or their share of a cross-photographer bundle). */
    photographerCreditCents: integer('photographer_credit_cents').notNull(),
  },
  (t) => [index('order_items_order_idx').on(t.orderId)],
);

/** Download entitlements: which photos each order item grants. */
export const orderItemPhotos = pgTable(
  'order_item_photos',
  {
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'cascade' }),
    photoId: uuid('photo_id')
      .notNull()
      .references(() => photos.id),
  },
  (t) => [primaryKey({ columns: [t.orderItemId, t.photoId] })],
);

/**
 * Batched transfers to photographers' Stripe accounts. 'pending' until Stripe confirms the
 * transfer ('paid', with a payout_debit in the ledger) or refuses it ('failed', no debit).
 */
export const payouts = pgTable(
  'payouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    photographerId: uuid('photographer_id')
      .notNull()
      .references(() => users.id),
    amountCents: integer('amount_cents').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    status: payoutStatus('status').notNull().default('pending'),
    stripeTransferId: text('stripe_transfer_id').unique(),
    /** Why Stripe refused the transfer. */
    failureReason: text('failure_reason'),
    createdAt: createdAt(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
  },
  (t) => [
    index('payouts_photographer_idx').on(t.photographerId, t.createdAt),
    // One payout in flight per photographer and currency, so overlapping runs can't pay twice.
    uniqueIndex('payouts_one_pending_uq')
      .on(t.photographerId, t.currency)
      .where(sql`${t.status} = 'pending'`),
  ],
);

/**
 * Append-only ledger of photographer balances. Balance = SUM(amount_cents).
 * Never update or delete rows; correct mistakes with an 'adjustment' entry.
 */
export const photographerBalanceLedger = pgTable(
  'photographer_balance_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    photographerId: uuid('photographer_id')
      .notNull()
      .references(() => users.id),
    entryType: ledgerEntryType('entry_type').notNull(),
    /** Signed: credits positive, debits negative. */
    amountCents: integer('amount_cents').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    orderId: uuid('order_id').references(() => orders.id),
    orderItemId: uuid('order_item_id').references(() => orderItems.id),
    payoutId: uuid('payout_id').references(() => payouts.id),
    memo: text('memo'),
    createdAt: createdAt(),
  },
  (t) => [
    index('ledger_photographer_idx').on(t.photographerId, t.createdAt),
    // One sale credit per order item, so webhook retries can't double-credit.
    unique('ledger_order_item_entry_uq').on(t.orderItemId, t.entryType),
    // One debit per payout.
    unique('ledger_payout_entry_uq').on(t.payoutId, t.entryType),
  ],
);
