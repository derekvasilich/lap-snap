import { customType, pgEnum, timestamp } from 'drizzle-orm/pg-core';

/** Case-insensitive text (requires the `citext` extension). */
export const citext = customType<{ data: string }>({
  dataType: () => 'citext',
});

export const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
export const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const userRole = pgEnum('user_role', ['photographer', 'racer', 'organizer', 'admin']);

export const discipline = pgEnum('discipline', [
  'cx',
  'xc_mtb',
  'xcc_mtb',
  'enduro',
  'dh',
  'crit',
  'road',
  'gravel',
  'track',
  'other',
]);

export const sourcePlatform = pgEnum('source_platform', [
  'zone4',
  'raceresult',
  'racetiming',
  'crossmgr',
  'timeral',
  'webscorer',
  'race_roster',
  'ccn',
  'csv',
  'custom',
]);

export const raceFormat = pgEnum('race_format', ['laps', 'stages', 'runs', 'point_to_point']);

/** How a race's start time is known: from timing, schedule, entered by hand, or solved from photos. */
export const raceStartSource = pgEnum('race_start_source', [
  'recorded',
  'scheduled',
  'manual',
  'solved',
  'unknown',
]);

export const raceStatus = pgEnum('race_status', ['upcoming', 'live', 'provisional', 'final']);

export const participantStatus = pgEnum('participant_status', [
  'finished',
  'dnf',
  'dns',
  'dsq',
  'pulled',
  'lapped',
  'unknown',
]);

export const timingPointType = pgEnum('timing_point_type', [
  'lap_line',
  'stage_start',
  'stage_finish',
  'checkpoint',
  'finish',
]);

export const raceMomentType = pgEnum('race_moment_type', [
  'holeshot',
  'lead_change',
  'winning_move',
  'bell_lap',
  'finish',
  'prime',
  'podium',
]);

export const galleryState = pgEnum('gallery_state', [
  'draft',
  'uploading',
  'processing',
  'review',
  'published',
  'archived',
]);

export const photoStatus = pgEnum('photo_status', [
  'uploaded',
  'processing',
  'ready',
  'hidden',
  'deleted',
]);

export const tagSource = pgEnum('tag_source', [
  'ocr',
  'reid',
  'burst',
  'timing',
  'manual',
  'racer_confirmed',
]);

export const tagState = pgEnum('tag_state', ['auto', 'possible', 'confirmed', 'rejected']);

export const paymentProvider = pgEnum('payment_provider', ['stripe', 'paypal']);

export const orderStatus = pgEnum('order_status', [
  'pending',
  'paid',
  'partially_refunded',
  'refunded',
  'failed',
]);

export const orderItemKind = pgEnum('order_item_kind', [
  'photo',
  'whole_race_bundle',
  'one_per_lap_bundle',
  /** A gallery package deal ("5 for $35"); its photos are in order_item_photos. */
  'package',
]);

export const ledgerEntryType = pgEnum('ledger_entry_type', [
  'sale_credit',
  'refund_debit',
  'payout_debit',
  'adjustment',
]);

export const payoutStatus = pgEnum('payout_status', ['pending', 'in_transit', 'paid', 'failed']);

export const payoutSchedule = pgEnum('payout_schedule', ['weekly', 'monthly', 'threshold']);

export const taxType = pgEnum('tax_type', ['gst', 'hst', 'pst', 'qst', 'rst', 'sales']);

export const optoutScope = pgEnum('optout_scope', ['hide_photos', 'block_tagging']);

export const takedownStatus = pgEnum('takedown_status', ['open', 'actioned', 'rejected']);
