/**
 * When photographers get paid. Sales credit a photographer's balance straight away; each credit
 * becomes available to pay out after a hold (refunds and disputes come out of it, and Stripe
 * needs a few days to settle the buyer's payment). A daily job then pays out each photographer
 * whose payout day has come and whose available balance has reached their minimum.
 */

export type PayoutSchedule = 'weekly' | 'monthly' | 'threshold';

export const PAYOUT_SCHEDULES: readonly PayoutSchedule[] = ['weekly', 'monthly', 'threshold'];

/** Days after a sale before its credit can be paid out. */
export const PAYOUT_HOLD_DAYS = 7;

/** Each payout costs LapSnap a Stripe fee, so tiny ones aren't worth sending. */
export const MIN_PAYOUT_CENTS = 1000;
export const DEFAULT_PAYOUT_MINIMUM_CENTS = 2500;

const DAY_MS = 86_400_000;

/** Sales credited before this moment are available to pay out at `now`. */
export function holdCutoff(now: Date, holdDays = PAYOUT_HOLD_DAYS): Date {
  return new Date(now.getTime() - holdDays * DAY_MS);
}

/** Midnight UTC at the start of `date`'s day. */
function startOfDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/**
 * The first scheduled payout day after `date`'s day (UTC): the next Monday for weekly, the
 * next 1st of the month for monthly, the next day for threshold (paid whenever it's reached).
 */
export function nextPayoutDay(schedule: PayoutSchedule, date: Date): Date {
  const day = startOfDay(date);
  if (schedule === 'monthly') {
    return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 1));
  }
  if (schedule === 'weekly') {
    const untilMonday = ((8 - day.getUTCDay()) % 7 || 7) * DAY_MS; // Monday is day 1
    return new Date(day.getTime() + untilMonday);
  }
  return new Date(day.getTime() + DAY_MS);
}

/**
 * Whether a photographer is due a payout at `now`. A first payout is due straight away; after
 * that, on the next payout day after the last one. A missed run (an outage) is caught up the
 * next day rather than waiting a week or a month.
 */
export function isPayoutDue(
  schedule: PayoutSchedule,
  lastPayoutAt: Date | null,
  now: Date,
): boolean {
  if (!lastPayoutAt) return true;
  return now.getTime() >= nextPayoutDay(schedule, lastPayoutAt).getTime();
}

/** How much to pay out now: the whole available balance, once it reaches the minimum. */
export function payoutAmount(availableCents: number, minimumCents: number): number {
  const minimum = Math.max(minimumCents, MIN_PAYOUT_CENTS);
  return availableCents >= minimum ? availableCents : 0;
}

/**
 * The day a photographer can next expect a payout, for the dashboard: today if one is due,
 * else their next payout day. (Whether it's sent still depends on the balance and minimum.)
 */
export function expectedPayoutDay(
  schedule: PayoutSchedule,
  lastPayoutAt: Date | null,
  now: Date,
): Date {
  if (isPayoutDue(schedule, lastPayoutAt, now)) return startOfDay(now);
  return nextPayoutDay(schedule, lastPayoutAt!);
}
