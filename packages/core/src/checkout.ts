/**
 * Order totals for a cart that may span several photographers.
 *
 * - Each photographer is credited exactly their list prices (100%).
 * - The buyer pays: subtotal + service fee + tax on (subtotal + service fee).
 */
import { computeServiceFee, type FeeSchedule, DEFAULT_FEE_SCHEDULE } from './fees';
import { computeTax, type TaxRate, type TaxLine } from './tax';

export interface CartLine {
  photographerId: string;
  listPriceCents: number;
}

export interface PhotographerCredit {
  photographerId: string;
  creditCents: number;
}

export interface OrderTotals {
  subtotalCents: number;
  serviceFeeCents: number;
  taxLines: TaxLine[];
  taxCents: number;
  totalCents: number;
  photographerCredits: PhotographerCredit[];
}

export interface BuyerLocation {
  country: string;
  region: string;
}

export function computeOrderTotals(
  lines: readonly CartLine[],
  buyer: BuyerLocation,
  taxRates: readonly TaxRate[],
  schedule: FeeSchedule = DEFAULT_FEE_SCHEDULE,
): OrderTotals {
  const credits = new Map<string, number>();
  let subtotalCents = 0;
  for (const line of lines) {
    if (!Number.isInteger(line.listPriceCents) || line.listPriceCents < 0) {
      throw new RangeError(
        `listPriceCents must be a non-negative integer, got ${line.listPriceCents}`,
      );
    }
    subtotalCents += line.listPriceCents;
    credits.set(line.photographerId, (credits.get(line.photographerId) ?? 0) + line.listPriceCents);
  }

  const serviceFeeCents = computeServiceFee(subtotalCents, schedule);
  const tax = computeTax(subtotalCents + serviceFeeCents, buyer.country, buyer.region, taxRates);

  return {
    subtotalCents,
    serviceFeeCents,
    taxLines: tax.lines,
    taxCents: tax.totalCents,
    totalCents: subtotalCents + serviceFeeCents + tax.totalCents,
    photographerCredits: [...credits].map(([photographerId, creditCents]) => ({
      photographerId,
      creditCents,
    })),
  };
}

export interface BundleShare {
  photographerId: string;
  /** Sum of this photographer's individual list prices for the photos in the bundle. */
  listValueCents: number;
}

/**
 * Split a cross-photographer bundle price proportionally to each photographer's list value,
 * using largest-remainder rounding so the shares always sum to exactly `bundlePriceCents`.
 * Ties on remainder are broken by photographerId for determinism.
 */
export function splitBundleRevenue(
  bundlePriceCents: number,
  shares: readonly BundleShare[],
): PhotographerCredit[] {
  if (!Number.isInteger(bundlePriceCents) || bundlePriceCents < 0) {
    throw new RangeError(
      `bundlePriceCents must be a non-negative integer, got ${bundlePriceCents}`,
    );
  }
  if (shares.length === 0) {
    if (bundlePriceCents === 0) return [];
    throw new RangeError('Cannot split a non-zero bundle price across zero photographers');
  }
  const totalValue = shares.reduce((sum, s) => sum + s.listValueCents, 0);
  if (shares.some((s) => !Number.isInteger(s.listValueCents) || s.listValueCents < 0)) {
    throw new RangeError('listValueCents must be non-negative integers');
  }
  if (totalValue === 0) {
    throw new RangeError('Total list value must be positive');
  }

  const provisional = shares.map((s) => {
    const exact = bundlePriceCents * s.listValueCents;
    return {
      photographerId: s.photographerId,
      creditCents: Math.floor(exact / totalValue),
      remainder: exact % totalValue,
    };
  });
  let leftover = bundlePriceCents - provisional.reduce((sum, p) => sum + p.creditCents, 0);
  const byRemainder = [...provisional].sort(
    (a, b) => b.remainder - a.remainder || a.photographerId.localeCompare(b.photographerId),
  );
  for (const p of byRemainder) {
    if (leftover === 0) break;
    p.creditCents += 1;
    leftover -= 1;
  }
  return provisional.map(({ photographerId, creditCents }) => ({ photographerId, creditCents }));
}
