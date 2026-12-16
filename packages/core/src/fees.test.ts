import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { applyBps, computeServiceFee, DEFAULT_FEE_SCHEDULE } from './fees';

describe('computeServiceFee (8% + $0.99 default)', () => {
  it.each([
    [500, 139],
    [1000, 179],
    [2500, 299],
    [5000, 499],
  ])('subtotal %i¢ → fee %i¢', (subtotal, fee) => {
    expect(computeServiceFee(subtotal)).toBe(fee);
  });

  it('charges nothing on an empty order', () => {
    expect(computeServiceFee(0)).toBe(0);
  });

  it('applies the minimum to the percentage component', () => {
    const schedule = { pctBps: 1200, fixedCents: 0, minFeeCents: 125 };
    expect(computeServiceFee(500, schedule)).toBe(125); // 12% of $5 = 60¢ < $1.25 floor
    expect(computeServiceFee(2500, schedule)).toBe(300);
  });

  it('rounds half up', () => {
    expect(applyBps(1, 5000)).toBe(1); // 0.5¢ → 1¢
    expect(applyBps(1, 4999)).toBe(0);
  });

  it.each([
    [-1, DEFAULT_FEE_SCHEDULE],
    [10.5, DEFAULT_FEE_SCHEDULE],
    [100, { ...DEFAULT_FEE_SCHEDULE, pctBps: -1 }],
    [100, { ...DEFAULT_FEE_SCHEDULE, fixedCents: 1.5 }],
    [100, { ...DEFAULT_FEE_SCHEDULE, minFeeCents: -5 }],
  ])('rejects invalid input (%s)', (subtotal, schedule) => {
    expect(() => computeServiceFee(subtotal, schedule)).toThrow(RangeError);
  });

  it('is monotonic and always at least the fixed fee', () => {
    fc.assert(
      fc.property(fc.nat(1_000_000), fc.nat(1_000_000), (a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        expect(computeServiceFee(lo)).toBeLessThanOrEqual(computeServiceFee(hi));
        if (lo > 0)
          expect(computeServiceFee(lo)).toBeGreaterThanOrEqual(DEFAULT_FEE_SCHEDULE.fixedCents);
      }),
    );
  });
});
