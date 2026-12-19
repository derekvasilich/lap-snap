/**
 * Photographer balances from the append-only ledger. A sale credit is "pending" for the hold
 * period, then "available"; refunds, adjustments and payouts count straight away. A payout
 * that's on its way to Stripe (status 'pending') is taken off the available balance.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { holdCutoff, PAYOUT_HOLD_DAYS } from '@lapsnap/core';
import { payouts, photographerBalanceLedger, type AnyDatabase } from '@lapsnap/db';

export interface Balance {
  photographerId: string;
  currency: string;
  /** Can be paid out now (may be negative after a refund). */
  availableCents: number;
  /** Sales still in their hold period. */
  pendingCents: number;
  /** Payouts sent to Stripe but not yet confirmed. */
  inFlightCents: number;
}

export async function getBalances(
  db: AnyDatabase,
  now: Date,
  photographerIds?: string[],
  holdDays = PAYOUT_HOLD_DAYS,
): Promise<Balance[]> {
  if (photographerIds?.length === 0) return [];
  const cutoff = holdCutoff(now, holdDays);
  const ledger = photographerBalanceLedger;
  const held = sql`${ledger.entryType} = 'sale_credit' and ${ledger.createdAt} > ${cutoff}`;
  const rows = await db
    .select({
      photographerId: ledger.photographerId,
      currency: ledger.currency,
      availableCents:
        sql<number>`coalesce(sum(${ledger.amountCents}) filter (where not (${held})), 0)`.mapWith(
          Number,
        ),
      pendingCents:
        sql<number>`coalesce(sum(${ledger.amountCents}) filter (where ${held}), 0)`.mapWith(Number),
    })
    .from(ledger)
    .where(photographerIds ? inArray(ledger.photographerId, photographerIds) : undefined)
    .groupBy(ledger.photographerId, ledger.currency);

  const inFlight = await db
    .select({
      photographerId: payouts.photographerId,
      currency: payouts.currency,
      cents: sql<number>`sum(${payouts.amountCents})`.mapWith(Number),
    })
    .from(payouts)
    .where(
      and(
        eq(payouts.status, 'pending'),
        photographerIds ? inArray(payouts.photographerId, photographerIds) : undefined,
      ),
    )
    .groupBy(payouts.photographerId, payouts.currency);
  const sending = new Map(inFlight.map((r) => [`${r.photographerId}/${r.currency}`, r.cents]));

  return rows.map((row) => {
    const inFlightCents = sending.get(`${row.photographerId}/${row.currency}`) ?? 0;
    return { ...row, availableCents: row.availableCents - inFlightCents, inFlightCents };
  });
}
