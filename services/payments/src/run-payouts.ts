/**
 * The daily payout run: pay each photographer with a connected Stripe account whose payout day
 * has come and whose available balance has reached their minimum, as one Stripe transfer.
 *
 * Safe to retry and to run twice at once:
 * - A payout row is created ('pending') before the transfer, inside a per-photographer lock
 *   that re-reads the balance, and only one payout per photographer can be pending.
 * - The transfer is looked up by its transfer group before it's created, and created with an
 *   idempotency key, so a crash between Stripe and the database never pays twice.
 * - The ledger debit is written only once Stripe has made the transfer.
 */
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import {
  DEFAULT_PAYOUT_MINIMUM_CENTS,
  PAYOUT_HOLD_DAYS,
  isPayoutDue,
  payoutAmount,
  type PayoutSchedule,
} from '@lapsnap/core';
import {
  payouts,
  photographerBalanceLedger,
  photographerPayoutSettings,
  photographerProfiles,
  type AnyDatabase,
} from '@lapsnap/db';
import { getBalances } from './balance';

export interface TransferRequest {
  payoutId: string;
  photographerId: string;
  /** The photographer's Stripe connected account. */
  accountId: string;
  amountCents: number;
  currency: string;
  /** Idempotency key for this attempt. */
  attemptKey: string;
}

export interface Transfers {
  /** The transfer already made for this payout, if any. */
  find(payoutId: string): Promise<string | null>;
  /**
   * Makes the transfer and returns its id. Throws PayoutRefused when Stripe won't make it
   * (the payout fails); any other error means "try again on the next run".
   */
  create(request: TransferRequest): Promise<string>;
}

export class PayoutRefused extends Error {
  override name = 'PayoutRefused';
}

export interface RunSummary {
  paid: { photographerId: string; amountCents: number; currency: string }[];
  failed: { photographerId: string; reason: string }[];
  /** Left pending for the next run (e.g. Stripe unreachable, funds not settled yet). */
  retrying: string[];
}

type Log = Pick<Console, 'info' | 'error'>;

interface PendingPayout {
  id: string;
  photographerId: string;
  amountCents: number;
  currency: string;
}

/**
 * Stripe replays a key's first result (even a failure) for 24 hours, so a key per payout per
 * day lets the daily run retry while two runs on one day can never send a payout twice. Local
 * test runs use a key per run instead, so a retry after topping up the balance isn't refused.
 */
const attemptKey = (payoutId: string, now: Date, perRun = false) =>
  `payout-${payoutId}-${perRun ? now.toISOString() : now.toISOString().slice(0, 10)}`;

/** Changes for local test runs only; the scheduled run uses the defaults. */
export interface LocalRunOptions {
  /** Days a sale is held before it can be paid. */
  holdDays?: number;
  /** A fresh Stripe idempotency key on every run, not every day. */
  keyPerRun?: boolean;
}

/** Sends one pending payout to Stripe and records the outcome. */
async function settle(
  db: AnyDatabase,
  transfers: Transfers,
  payout: PendingPayout,
  accountId: string | null,
  now: Date,
  summary: RunSummary,
  log: Log,
  keyPerRun: boolean,
): Promise<void> {
  const fail = async (reason: string) => {
    await db
      .update(payouts)
      .set({ status: 'failed', failureReason: reason })
      .where(and(eq(payouts.id, payout.id), eq(payouts.status, 'pending')));
    summary.failed.push({ photographerId: payout.photographerId, reason });
    log.error(JSON.stringify({ msg: 'payout failed', payoutId: payout.id, reason }));
  };

  let transferId = await transfers.find(payout.id).catch(() => undefined);
  if (transferId === undefined) {
    summary.retrying.push(payout.id);
    return;
  }
  if (!transferId) {
    if (!accountId) return fail('No Stripe account connected');
    try {
      transferId = await transfers.create({
        payoutId: payout.id,
        photographerId: payout.photographerId,
        accountId,
        amountCents: payout.amountCents,
        currency: payout.currency,
        attemptKey: attemptKey(payout.id, now, keyPerRun),
      });
    } catch (err) {
      if (err instanceof PayoutRefused) return fail(err.message);
      log.error(
        JSON.stringify({ msg: 'payout will retry', payoutId: payout.id, error: String(err) }),
      );
      summary.retrying.push(payout.id);
      return;
    }
  }

  const recorded = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(payouts)
      .set({ status: 'paid', stripeTransferId: transferId, paidAt: now, failureReason: null })
      .where(and(eq(payouts.id, payout.id), eq(payouts.status, 'pending')))
      .returning({ id: payouts.id });
    if (!row) return false;
    await tx
      .insert(photographerBalanceLedger)
      .values({
        photographerId: payout.photographerId,
        entryType: 'payout_debit',
        amountCents: -payout.amountCents,
        currency: payout.currency,
        payoutId: payout.id,
        memo: `Payout to Stripe (${transferId})`,
      })
      .onConflictDoNothing();
    return true;
  });
  if (recorded) {
    summary.paid.push({
      photographerId: payout.photographerId,
      amountCents: payout.amountCents,
      currency: payout.currency,
    });
    log.info(JSON.stringify({ msg: 'payout sent', payoutId: payout.id, transferId }));
  }
}

/**
 * Starts a payout for one photographer if one is due: under a per-photographer lock, re-reads
 * the balance and inserts a pending payout. Returns null when nothing is due.
 */
async function startPayout(
  db: AnyDatabase,
  photographerId: string,
  schedule: PayoutSchedule,
  minimumCents: number,
  now: Date,
  holdDays: number,
): Promise<PendingPayout[]> {
  return db.transaction(async (tx) => {
    const lock = sql`select pg_advisory_xact_lock(hashtext(${`payout:${photographerId}`}))`;
    await (tx as unknown as AnyDatabase).execute(lock);
    const [last] = await tx
      .select({ paidAt: payouts.paidAt })
      .from(payouts)
      .where(and(eq(payouts.photographerId, photographerId), eq(payouts.status, 'paid')))
      .orderBy(desc(payouts.paidAt))
      .limit(1);
    if (!isPayoutDue(schedule, last?.paidAt ?? null, now)) return [];

    const started: PendingPayout[] = [];
    for (const balance of await getBalances(
      tx as unknown as AnyDatabase,
      now,
      [photographerId],
      holdDays,
    )) {
      const amountCents = payoutAmount(balance.availableCents, minimumCents);
      if (amountCents === 0) continue;
      const [row] = await tx
        .insert(payouts)
        .values({ photographerId, amountCents, currency: balance.currency, createdAt: now })
        .onConflictDoNothing()
        .returning({ id: payouts.id });
      if (row)
        started.push({ id: row.id, photographerId, amountCents, currency: balance.currency });
    }
    return started;
  });
}

export async function runPayouts(
  db: AnyDatabase,
  transfers: Transfers,
  now = new Date(),
  log: Log = console,
  { holdDays = PAYOUT_HOLD_DAYS, keyPerRun = false }: LocalRunOptions = {},
): Promise<RunSummary> {
  const summary: RunSummary = { paid: [], failed: [], retrying: [] };
  const accounts = new Map(
    (
      await db
        .select({
          photographerId: photographerProfiles.userId,
          accountId: photographerProfiles.stripeAccountId,
          onboarded: photographerProfiles.stripeOnboarded,
        })
        .from(photographerProfiles)
        .where(isNotNull(photographerProfiles.stripeAccountId))
    ).map((a) => [a.photographerId, a]),
  );

  // 1. Finish payouts an earlier run left pending.
  const leftover = await db
    .select({
      id: payouts.id,
      photographerId: payouts.photographerId,
      amountCents: payouts.amountCents,
      currency: payouts.currency,
    })
    .from(payouts)
    .where(eq(payouts.status, 'pending'));
  for (const payout of leftover) {
    const accountId = accounts.get(payout.photographerId)?.accountId ?? null;
    await settle(db, transfers, payout, accountId, now, summary, log, keyPerRun);
  }

  // 2. Start new payouts for connected photographers who are due one.
  const settings = new Map(
    (await db.select().from(photographerPayoutSettings)).map((s) => [s.photographerId, s]),
  );
  for (const account of accounts.values()) {
    if (!account.onboarded || !account.accountId) continue;
    const mine = settings.get(account.photographerId);
    const started = await startPayout(
      db,
      account.photographerId,
      mine?.schedule ?? 'weekly',
      mine?.minimumCents ?? DEFAULT_PAYOUT_MINIMUM_CENTS,
      now,
      holdDays,
    );
    for (const payout of started) {
      await settle(db, transfers, payout, account.accountId, now, summary, log, keyPerRun);
    }
  }
  return summary;
}
