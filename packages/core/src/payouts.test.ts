import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  expectedPayoutDay,
  holdCutoff,
  isPayoutDue,
  MIN_PAYOUT_CENTS,
  nextPayoutDay,
  payoutAmount,
  PAYOUT_SCHEDULES,
} from './payouts';

const at = (iso: string) => new Date(iso);
const day = (d: Date) => d.toISOString().slice(0, 10);

describe('holdCutoff', () => {
  it('is the hold period before now', () => {
    expect(holdCutoff(at('2026-12-17T14:00:00Z')).toISOString()).toBe('2026-12-10T14:00:00.000Z');
    expect(holdCutoff(at('2026-12-17T14:00:00Z'), 2).toISOString()).toBe(
      '2026-12-15T14:00:00.000Z',
    );
  });
});

describe('nextPayoutDay', () => {
  it('weekly: the next Monday, never the same day', () => {
    // 2026-12-14 is a Monday.
    expect(day(nextPayoutDay('weekly', at('2026-12-14T09:00:00Z')))).toBe('2026-12-21');
    expect(day(nextPayoutDay('weekly', at('2026-12-17T23:59:00Z')))).toBe('2026-12-21');
    expect(day(nextPayoutDay('weekly', at('2026-12-20T10:00:00Z')))).toBe('2026-12-21');
  });

  it('monthly: the 1st of the next month, across the year end', () => {
    expect(day(nextPayoutDay('monthly', at('2026-12-01T14:00:00Z')))).toBe('2027-01-01');
    expect(day(nextPayoutDay('monthly', at('2026-11-30T14:00:00Z')))).toBe('2026-12-01');
  });

  it('threshold: the next day', () => {
    expect(day(nextPayoutDay('threshold', at('2026-12-17T14:00:00Z')))).toBe('2026-12-18');
  });

  it('is always after the given day', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PAYOUT_SCHEDULES),
        fc.date({ min: at('2000-01-01'), max: at('2100-01-01'), noInvalidDate: true }),
        (schedule, date) => {
          const next = nextPayoutDay(schedule, date);
          expect(next.getTime()).toBeGreaterThan(date.getTime());
          expect(next.getTime() - date.getTime()).toBeLessThanOrEqual(32 * 86_400_000);
          expect(next.getUTCHours()).toBe(0);
        },
      ),
    );
  });
});

describe('isPayoutDue', () => {
  const lastMonday = at('2026-12-14T14:00:00Z');

  it('pays a first payout straight away', () => {
    expect(isPayoutDue('monthly', null, at('2026-12-17T14:00:00Z'))).toBe(true);
  });

  it('waits for the next payout day, and catches up after a missed run', () => {
    expect(isPayoutDue('weekly', lastMonday, at('2026-12-20T14:00:00Z'))).toBe(false);
    expect(isPayoutDue('weekly', lastMonday, at('2026-12-21T14:00:00Z'))).toBe(true);
    expect(isPayoutDue('weekly', lastMonday, at('2026-12-22T14:00:00Z'))).toBe(true);
    expect(isPayoutDue('monthly', lastMonday, at('2026-12-31T14:00:00Z'))).toBe(false);
    expect(isPayoutDue('monthly', lastMonday, at('2027-01-01T14:00:00Z'))).toBe(true);
    expect(isPayoutDue('threshold', lastMonday, at('2026-12-14T20:00:00Z'))).toBe(false);
    expect(isPayoutDue('threshold', lastMonday, at('2026-12-15T14:00:00Z'))).toBe(true);
  });
});

describe('payoutAmount', () => {
  it('pays the whole available balance once it reaches the minimum', () => {
    expect(payoutAmount(2499, 2500)).toBe(0);
    expect(payoutAmount(2500, 2500)).toBe(2500);
    expect(payoutAmount(9100, 2500)).toBe(9100);
  });

  it('never pays out less than the platform minimum, or a negative balance', () => {
    expect(payoutAmount(MIN_PAYOUT_CENTS - 1, 0)).toBe(0);
    expect(payoutAmount(MIN_PAYOUT_CENTS, 0)).toBe(MIN_PAYOUT_CENTS);
    expect(payoutAmount(-500, 0)).toBe(0);
  });
});

describe('expectedPayoutDay', () => {
  it('is today when due, else the next payout day', () => {
    const now = at('2026-12-17T09:00:00Z');
    expect(day(expectedPayoutDay('weekly', null, now))).toBe('2026-12-17');
    expect(day(expectedPayoutDay('weekly', at('2026-12-14T14:00:00Z'), now))).toBe('2026-12-21');
    expect(day(expectedPayoutDay('weekly', at('2026-12-07T14:00:00Z'), now))).toBe('2026-12-17');
  });
});
