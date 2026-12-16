/**
 * Sales tax calculation for digital photo orders.
 *
 * Rates are data (stored in the `tax_rates` table and seeded from CANADA_TAX_RATES); this module
 * only does the maths. Rates are parts-per-million so fractional rates like Québec's QST
 * (9.975% = 99_750 ppm) stay exact.
 */

export type TaxType = 'gst' | 'hst' | 'pst' | 'qst' | 'rst' | 'sales';

export interface TaxRate {
  country: string;
  /** Province / state code, e.g. 'ON'. */
  region: string;
  type: TaxType;
  ratePpm: number;
  /**
   * Whether an accountant has confirmed this tax applies to LapSnap's digital photo sales.
   * Unverified rates are never charged.
   */
  verified: boolean;
}

export interface TaxLine {
  type: TaxType;
  ratePpm: number;
  amountCents: number;
}

export interface TaxResult {
  lines: TaxLine[];
  totalCents: number;
}

/** Multiply cents by parts-per-million, rounding half up to the nearest cent. */
export function applyPpm(cents: number, ppm: number): number {
  return Math.floor((cents * ppm + 500_000) / 1_000_000);
}

/**
 * Compute tax lines for a taxable amount in a given region. Each tax is rounded separately,
 * as they are reported separately.
 */
export function computeTax(
  taxableCents: number,
  country: string,
  region: string,
  rates: readonly TaxRate[],
): TaxResult {
  if (!Number.isInteger(taxableCents) || taxableCents < 0) {
    throw new RangeError(`taxableCents must be a non-negative integer, got ${taxableCents}`);
  }
  const lines = rates
    .filter((r) => r.verified && r.country === country && r.region === region)
    .map((r) => ({
      type: r.type,
      ratePpm: r.ratePpm,
      amountCents: applyPpm(taxableCents, r.ratePpm),
    }));
  return { lines, totalCents: lines.reduce((sum, l) => sum + l.amountCents, 0) };
}

const gstOnly = (region: string): TaxRate => ({
  country: 'CA',
  region,
  type: 'gst',
  ratePpm: 50_000,
  verified: true,
});

const hst = (region: string, ratePpm: number): TaxRate => ({
  country: 'CA',
  region,
  type: 'hst',
  ratePpm,
  verified: true,
});

/**
 * Seed data for Canadian tax on digital goods, by buyer province.
 *
 * ⚠️ CONFIRM WITH AN ACCOUNTANT BEFORE GOING LIVE. Provincial sales taxes (BC PST, SK PST,
 * MB RST, QC QST) are included but marked unverified, so they are NOT charged until confirmed.
 * Rates change (e.g. Nova Scotia's HST dropped to 14% on 2025-04-01).
 */
export const CANADA_TAX_RATES: readonly TaxRate[] = [
  hst('ON', 130_000),
  hst('NB', 150_000),
  hst('NL', 150_000),
  hst('NS', 140_000),
  hst('PE', 150_000),
  gstOnly('AB'),
  gstOnly('NT'),
  gstOnly('NU'),
  gstOnly('YT'),
  gstOnly('BC'),
  { country: 'CA', region: 'BC', type: 'pst', ratePpm: 70_000, verified: false },
  gstOnly('SK'),
  { country: 'CA', region: 'SK', type: 'pst', ratePpm: 60_000, verified: false },
  gstOnly('MB'),
  { country: 'CA', region: 'MB', type: 'rst', ratePpm: 70_000, verified: false },
  gstOnly('QC'),
  { country: 'CA', region: 'QC', type: 'qst', ratePpm: 99_750, verified: false },
];
