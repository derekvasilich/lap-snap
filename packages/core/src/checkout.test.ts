import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { computeOrderTotals, splitBundleRevenue } from './checkout';
import { CANADA_TAX_RATES } from './tax';

const ON = { country: 'CA', region: 'ON' };

describe('computeOrderTotals', () => {
  it('matches the $10 photo example in the plan: $13.32 total, photographer gets $10', () => {
    const totals = computeOrderTotals(
      [{ photographerId: 'jane', listPriceCents: 1000 }],
      ON,
      CANADA_TAX_RATES,
    );
    expect(totals).toMatchObject({
      subtotalCents: 1000,
      serviceFeeCents: 179,
      taxCents: 153,
      totalCents: 1332,
      photographerCredits: [{ photographerId: 'jane', creditCents: 1000 }],
    });
  });

  it('credits each photographer exactly their list prices in a mixed cart', () => {
    const totals = computeOrderTotals(
      [
        { photographerId: 'jane', listPriceCents: 1000 },
        { photographerId: 'sam', listPriceCents: 800 },
        { photographerId: 'jane', listPriceCents: 1000 },
      ],
      ON,
      CANADA_TAX_RATES,
    );
    expect(totals.subtotalCents).toBe(2800);
    expect(totals.photographerCredits).toEqual([
      { photographerId: 'jane', creditCents: 2000 },
      { photographerId: 'sam', creditCents: 800 },
    ]);
    expect(totals.totalCents).toBe(totals.subtotalCents + totals.serviceFeeCents + totals.taxCents);
  });

  it('is zero for an empty cart', () => {
    expect(computeOrderTotals([], ON, CANADA_TAX_RATES).totalCents).toBe(0);
  });

  it('rejects invalid prices', () => {
    expect(() =>
      computeOrderTotals([{ photographerId: 'x', listPriceCents: -100 }], ON, CANADA_TAX_RATES),
    ).toThrow(RangeError);
  });
});

describe('splitBundleRevenue', () => {
  it('splits proportionally to list value', () => {
    expect(
      splitBundleRevenue(3000, [
        { photographerId: 'a', listValueCents: 2000 },
        { photographerId: 'b', listValueCents: 1000 },
      ]),
    ).toEqual([
      { photographerId: 'a', creditCents: 2000 },
      { photographerId: 'b', creditCents: 1000 },
    ]);
  });

  it('gives leftover cents to the largest remainders, deterministically', () => {
    expect(
      splitBundleRevenue(100, [
        { photographerId: 'b', listValueCents: 1 },
        { photographerId: 'a', listValueCents: 1 },
        { photographerId: 'c', listValueCents: 1 },
      ]),
    ).toEqual([
      { photographerId: 'b', creditCents: 33 },
      { photographerId: 'a', creditCents: 34 },
      { photographerId: 'c', creditCents: 33 },
    ]);
  });

  it('handles empty input', () => {
    expect(splitBundleRevenue(0, [])).toEqual([]);
    expect(() => splitBundleRevenue(100, [])).toThrow(RangeError);
  });

  it.each([
    [-1, [{ photographerId: 'a', listValueCents: 1 }]],
    [100, [{ photographerId: 'a', listValueCents: -1 }]],
    [100, [{ photographerId: 'a', listValueCents: 0 }]],
  ])('rejects invalid input (%s)', (price, shares) => {
    expect(() => splitBundleRevenue(price, shares)).toThrow(RangeError);
  });

  it('always sums to the bundle price, each share within 1¢ of its exact proportion', () => {
    fc.assert(
      fc.property(
        fc.nat(100_000),
        fc.array(fc.integer({ min: 1, max: 10_000 }), { minLength: 1, maxLength: 8 }),
        (price, values) => {
          const shares = values.map((v, i) => ({ photographerId: `p${i}`, listValueCents: v }));
          const total = values.reduce((a, b) => a + b, 0);
          const result = splitBundleRevenue(price, shares);
          expect(result.reduce((s, r) => s + r.creditCents, 0)).toBe(price);
          result.forEach((r, i) => {
            expect(Math.abs(r.creditCents - (price * values[i]!) / total)).toBeLessThan(1);
          });
        },
      ),
    );
  });
});
