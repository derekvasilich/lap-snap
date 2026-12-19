import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  payouts,
  photographerBalanceLedger,
  photographerProfiles,
  type AnyDatabase,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import {
  canReceiveTransfers,
  getConnectAccount,
  getPayoutSettings,
  getPayoutsDashboard,
  saveConnectAccount,
  savePayoutSettings,
  syncConnectAccount,
} from './payouts';
import { upsertUser } from './photographer';

let testDb: TestDatabase;
let db: AnyDatabase;
let me: string;

const now = new Date('2026-12-16T14:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
  me = await upsertUser(db, { sub: 'payouts-me', email: 'me@example.com', name: null });
  await db
    .insert(photographerProfiles)
    .values({ userId: me, slug: 'payouts-me', displayName: 'Me' });
});

afterAll(async () => {
  await testDb?.stop();
});

describe('Stripe account', () => {
  it('keeps the first account, and is ready once transfers are active', async () => {
    expect(await getConnectAccount(db, me)).toEqual({ accountId: null, onboarded: false });
    expect(await saveConnectAccount(db, me, 'acct_first')).toBe('acct_first');
    // A second account (e.g. a double click) never replaces it.
    expect(await saveConnectAccount(db, me, 'acct_second')).toBe('acct_first');

    await syncConnectAccount(db, { id: 'acct_first', capabilities: { transfers: 'pending' } });
    expect((await getConnectAccount(db, me))!.onboarded).toBe(false);
    await syncConnectAccount(db, { id: 'acct_first', capabilities: { transfers: 'active' } });
    expect((await getConnectAccount(db, me))!.onboarded).toBe(true);
    // Someone else's account changes nothing here.
    await syncConnectAccount(db, { id: 'acct_other', capabilities: {} });
    expect((await getConnectAccount(db, me))!.onboarded).toBe(true);

    expect(canReceiveTransfers({ id: 'a', capabilities: null })).toBe(false);
  });
});

describe('payout settings', () => {
  it('defaults to weekly with a $25 minimum, and validates changes', async () => {
    expect(await getPayoutSettings(db, me)).toEqual({ schedule: 'weekly', minimumCents: 2500 });
    expect(await savePayoutSettings(db, me, { schedule: 'daily', minimum: '25' })).toBe(
      'Choose when to get paid',
    );
    expect(await savePayoutSettings(db, me, { schedule: 'weekly', minimum: 'lots' })).toBe(
      'Enter an amount like 25',
    );
    expect(await savePayoutSettings(db, me, { schedule: 'weekly', minimum: '5' })).toMatch(
      /at least \$10/,
    );
    expect(await savePayoutSettings(db, me, { schedule: 'weekly', minimum: '' })).toMatch(
      /at least/,
    );
    expect(await savePayoutSettings(db, me, { schedule: 'weekly', minimum: '5000' })).toMatch(
      /at most/,
    );
    expect(await savePayoutSettings(db, me, { schedule: 'monthly', minimum: '$40' })).toBeNull();
    expect(await getPayoutSettings(db, me)).toEqual({ schedule: 'monthly', minimumCents: 4000 });
    expect(await savePayoutSettings(db, me, { schedule: 'threshold', minimum: '10' })).toBeNull();
    expect(await getPayoutSettings(db, me)).toEqual({ schedule: 'threshold', minimumCents: 1000 });
  });
});

describe('payouts dashboard', () => {
  it('shows what is ready, on hold, sent, and recent sales', async () => {
    const sale = (amountCents: number, createdAt: Date) => ({
      photographerId: me,
      entryType: 'sale_credit' as const,
      amountCents,
      currency: 'CAD',
      memo: 'Photo sale',
      createdAt,
    });
    await db
      .insert(photographerBalanceLedger)
      .values([sale(1500, daysAgo(20)), sale(900, daysAgo(2))]);
    const [paid] = await db
      .insert(payouts)
      .values({
        photographerId: me,
        amountCents: 1000,
        currency: 'CAD',
        status: 'paid',
        paidAt: daysAgo(10),
      })
      .returning({ id: payouts.id });
    await db.insert(photographerBalanceLedger).values({
      photographerId: me,
      entryType: 'payout_debit',
      amountCents: -1000,
      currency: 'CAD',
      payoutId: paid!.id,
      createdAt: daysAgo(10),
    });

    const data = await getPayoutsDashboard(db, me, now);
    expect(data).toMatchObject({
      status: 'ready',
      availableCents: 500,
      onHoldCents: 900,
      paidOutCents: 1000,
      inFlightCents: 0,
      holdDays: 7,
    });
    expect(data.history).toHaveLength(1);
    // Payout debits aren't sales.
    expect(data.sales.map((s) => s.amountCents)).toEqual([900, 1500]);
    expect(data.sales[0]!.availableAt!.toISOString()).toBe(
      new Date(daysAgo(2).getTime() + 7 * 86_400_000).toISOString(),
    );
    expect(data.sales[1]!.availableAt).toBeNull();
  });

  it('starts empty for a photographer with no Stripe account', async () => {
    const other = await upsertUser(db, {
      sub: 'payouts-new',
      email: 'new@example.com',
      name: null,
    });
    const data = await getPayoutsDashboard(db, other, now);
    expect(data).toMatchObject({
      status: 'none',
      currency: 'CAD',
      availableCents: 0,
      onHoldCents: 0,
      history: [],
      sales: [],
    });
    expect(data.nextPayoutDay.toISOString()).toBe('2026-12-16T00:00:00.000Z');
  });
});
