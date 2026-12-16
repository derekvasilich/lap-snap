import { describe, expect, it } from 'vitest';
import { applyPpm, CANADA_TAX_RATES, computeTax } from './tax';

describe('computeTax', () => {
  it('charges 13% HST in Ontario', () => {
    expect(computeTax(1179, 'CA', 'ON', CANADA_TAX_RATES)).toEqual({
      lines: [{ type: 'hst', ratePpm: 130_000, amountCents: 153 }],
      totalCents: 153,
    });
  });

  it('charges 14% HST in Nova Scotia', () => {
    expect(computeTax(10_000, 'CA', 'NS', CANADA_TAX_RATES).totalCents).toBe(1400);
  });

  it('never charges unverified provincial taxes', () => {
    const qc = computeTax(10_000, 'CA', 'QC', CANADA_TAX_RATES);
    expect(qc.lines.map((l) => l.type)).toEqual(['gst']);
    expect(qc.totalCents).toBe(500);
  });

  it('charges each verified tax separately once confirmed', () => {
    const rates = CANADA_TAX_RATES.map((r) => (r.region === 'QC' ? { ...r, verified: true } : r));
    const qc = computeTax(10_000, 'CA', 'QC', rates);
    expect(qc.lines).toEqual([
      { type: 'gst', ratePpm: 50_000, amountCents: 500 },
      { type: 'qst', ratePpm: 99_750, amountCents: 998 },
    ]);
    expect(qc.totalCents).toBe(1498);
  });

  it('returns no tax for regions without configured rates', () => {
    expect(computeTax(10_000, 'US', 'CO', CANADA_TAX_RATES)).toEqual({ lines: [], totalCents: 0 });
  });

  it('rounds half up', () => {
    expect(applyPpm(1, 500_000)).toBe(1);
    expect(applyPpm(1, 499_999)).toBe(0);
  });

  it.each([-1, 1.5])('rejects invalid taxable amount %s', (amount) => {
    expect(() => computeTax(amount, 'CA', 'ON', CANADA_TAX_RATES)).toThrow(RangeError);
  });
});
