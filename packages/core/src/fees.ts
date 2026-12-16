/**
 * LapSnap buyer service fee.
 *
 * Photographers keep 100% of their list price; the buyer pays a service fee on top:
 *   service_fee = max(minFee, pct × subtotal) + fixed
 *
 * All money values are integer cents. Percentages are basis points (1% = 100 bps).
 */

export interface FeeSchedule {
  /** Percentage of the photo subtotal, in basis points (8% = 800). */
  pctBps: number;
  /** Fixed amount added per order, in cents. */
  fixedCents: number;
  /** Floor applied to the percentage component, in cents. */
  minFeeCents: number;
}

/** Launch default: 8% + $0.99 per order, no minimum. */
export const DEFAULT_FEE_SCHEDULE: FeeSchedule = {
  pctBps: 800,
  fixedCents: 99,
  minFeeCents: 0,
};

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${value}`);
  }
}

/** Multiply cents by basis points, rounding half up to the nearest cent. */
export function applyBps(cents: number, bps: number): number {
  return Math.floor((cents * bps + 5_000) / 10_000);
}

export function computeServiceFee(
  subtotalCents: number,
  schedule: FeeSchedule = DEFAULT_FEE_SCHEDULE,
): number {
  assertNonNegativeInteger(subtotalCents, 'subtotalCents');
  assertNonNegativeInteger(schedule.pctBps, 'pctBps');
  assertNonNegativeInteger(schedule.fixedCents, 'fixedCents');
  assertNonNegativeInteger(schedule.minFeeCents, 'minFeeCents');

  if (subtotalCents === 0) return 0;
  const pctComponent = applyBps(subtotalCents, schedule.pctBps);
  return Math.max(schedule.minFeeCents, pctComponent) + schedule.fixedCents;
}
