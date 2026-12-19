/**
 * Photographer payouts in the dashboard: Stripe account status, balances, payout settings,
 * history and recent sales. Money only moves in the daily payout run (@lapsnap/payments).
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  DEFAULT_PAYOUT_MINIMUM_CENTS,
  expectedPayoutDay,
  holdCutoff,
  MIN_PAYOUT_CENTS,
  PAYOUT_HOLD_DAYS,
  PAYOUT_SCHEDULES,
  type PayoutSchedule,
} from '@lapsnap/core';
import {
  events,
  galleries,
  orderItemPhotos,
  orderItems,
  payouts,
  photographerBalanceLedger,
  photographerPayoutSettings,
  photographerProfiles,
  type AnyDatabase,
} from '@lapsnap/db';
import { enumEq, enumIn } from './db-enums';
import { getBalances } from '@lapsnap/payments';
import { parseDollars } from './schemas';

export type ConnectStatus = 'none' | 'incomplete' | 'ready';

/** The parts of a Stripe account we act on. */
export interface ConnectAccountState {
  id: string;
  capabilities?: { transfers?: string | null } | null;
}

/** A connected account can be paid once Stripe has turned on transfers for it. */
export function canReceiveTransfers(account: ConnectAccountState): boolean {
  return account.capabilities?.transfers === 'active';
}

export async function getConnectAccount(db: AnyDatabase, userId: string) {
  const [row] = await db
    .select({
      accountId: photographerProfiles.stripeAccountId,
      onboarded: photographerProfiles.stripeOnboarded,
    })
    .from(photographerProfiles)
    .where(eq(photographerProfiles.userId, userId));
  return row ?? null;
}

/** Remembers a photographer's new Stripe account (once: an existing account is kept). */
export async function saveConnectAccount(
  db: AnyDatabase,
  userId: string,
  accountId: string,
): Promise<string> {
  await db
    .update(photographerProfiles)
    .set({ stripeAccountId: accountId })
    .where(
      and(
        eq(photographerProfiles.userId, userId),
        sql`${photographerProfiles.stripeAccountId} is null`,
      ),
    );
  const account = await getConnectAccount(db, userId);
  return account!.accountId!;
}

/** Records whether a Stripe account can be paid (from account.updated, or after onboarding). */
export async function syncConnectAccount(
  db: AnyDatabase,
  account: ConnectAccountState,
): Promise<void> {
  await db
    .update(photographerProfiles)
    .set({ stripeOnboarded: canReceiveTransfers(account) })
    .where(eq(photographerProfiles.stripeAccountId, account.id));
}

export interface PayoutSettings {
  schedule: PayoutSchedule;
  minimumCents: number;
}

export async function getPayoutSettings(db: AnyDatabase, userId: string): Promise<PayoutSettings> {
  const [row] = await db
    .select({
      schedule: photographerPayoutSettings.schedule,
      minimumCents: photographerPayoutSettings.minimumCents,
    })
    .from(photographerPayoutSettings)
    .where(eq(photographerPayoutSettings.photographerId, userId));
  return row ?? { schedule: 'weekly', minimumCents: DEFAULT_PAYOUT_MINIMUM_CENTS };
}

/** Validates and saves payout settings. Returns an error message, or null. */
export async function savePayoutSettings(
  db: AnyDatabase,
  userId: string,
  input: { schedule: string; minimum: string },
): Promise<string | null> {
  const schedule = PAYOUT_SCHEDULES.find((s) => s === input.schedule);
  if (!schedule) return 'Choose when to get paid';
  let minimumCents: number | null;
  try {
    minimumCents = parseDollars(input.minimum);
  } catch {
    return 'Enter an amount like 25';
  }
  if (minimumCents == null || minimumCents < MIN_PAYOUT_CENTS) {
    return `The minimum payout is at least $${MIN_PAYOUT_CENTS / 100}`;
  }
  if (minimumCents > 100_000) return 'The minimum payout can be at most $1,000';
  await db
    .insert(photographerPayoutSettings)
    .values({ photographerId: userId, schedule, minimumCents })
    .onConflictDoUpdate({
      target: photographerPayoutSettings.photographerId,
      set: { schedule, minimumCents, updatedAt: new Date() },
    });
  return null;
}

/** Everything the Payouts page shows. */
export async function getPayoutsDashboard(db: AnyDatabase, userId: string, now = new Date()) {
  const account = await getConnectAccount(db, userId);
  const status: ConnectStatus = !account?.accountId
    ? 'none'
    : account.onboarded
      ? 'ready'
      : 'incomplete';
  const settings = await getPayoutSettings(db, userId);
  const [balance] = await getBalances(db, now, [userId]);
  const currency = balance?.currency ?? 'CAD';

  const history = await db
    .select({
      id: payouts.id,
      amountCents: payouts.amountCents,
      currency: payouts.currency,
      status: payouts.status,
      failureReason: payouts.failureReason,
      createdAt: payouts.createdAt,
      paidAt: payouts.paidAt,
    })
    .from(payouts)
    .where(eq(payouts.photographerId, userId))
    .orderBy(desc(payouts.createdAt))
    .limit(20);
  const lastPaidAt = history.find((p) => p.status === 'paid')?.paidAt ?? null;
  const [totals] = await db
    .select({
      paidOutCents: sql<number>`coalesce(sum(${payouts.amountCents}), 0)`.mapWith(Number),
    })
    .from(payouts)
    .where(
      and(eq(payouts.photographerId, userId), enumEq(payouts.status, 'paid', 'payout_status')),
    );

  // Recent sales and refunds, one row per order, with the event(s) they came from.
  const ledger = photographerBalanceLedger;
  const entries = await db
    .select({
      id: sql<string>`coalesce(${ledger.orderId}::text, ${ledger.id}::text)`,
      entryType: ledger.entryType,
      currency: ledger.currency,
      amountCents: sql<number>`sum(${ledger.amountCents})`.mapWith(Number),
      createdAt: sql<Date>`min(${ledger.createdAt})`.mapWith((v: string | Date) => new Date(v)),
      memo: sql<string | null>`max(${ledger.memo})`,
      eventName: sql<string | null>`string_agg(distinct ${events.name}, ', ')`,
      photoCount: sql<number>`coalesce(sum((select count(*) from ${orderItemPhotos} oip
        where oip.order_item_id = ${ledger.orderItemId})), 0)`.mapWith(Number),
    })
    .from(ledger)
    .leftJoin(orderItems, eq(orderItems.id, ledger.orderItemId))
    .leftJoin(galleries, eq(galleries.id, orderItems.galleryId))
    .leftJoin(events, eq(events.id, galleries.eventId))
    .where(
      and(
        eq(ledger.photographerId, userId),
        enumIn(
          ledger.entryType,
          ['sale_credit', 'refund_debit', 'adjustment'],
          'ledger_entry_type',
        ),
      ),
    )
    .groupBy(sql`1`, ledger.entryType, ledger.currency)
    .orderBy(sql`min(${ledger.createdAt}) desc`)
    .limit(25);
  const cutoff = holdCutoff(now);
  const holdMs = now.getTime() - cutoff.getTime();
  const sales = entries.map((e) => ({
    ...e,
    /** When a sale's credit can be paid out (null when it already can). */
    availableAt:
      e.entryType === 'sale_credit' && e.createdAt > cutoff
        ? new Date(e.createdAt.getTime() + holdMs)
        : null,
  }));

  return {
    status,
    accountId: account?.accountId ?? null,
    settings,
    currency,
    availableCents: balance?.availableCents ?? 0,
    onHoldCents: balance?.pendingCents ?? 0,
    inFlightCents: balance?.inFlightCents ?? 0,
    paidOutCents: totals?.paidOutCents ?? 0,
    nextPayoutDay: expectedPayoutDay(settings.schedule, lastPaidAt, now),
    holdDays: PAYOUT_HOLD_DAYS,
    history,
    sales,
  };
}

export type PayoutsDashboard = Awaited<ReturnType<typeof getPayoutsDashboard>>;
