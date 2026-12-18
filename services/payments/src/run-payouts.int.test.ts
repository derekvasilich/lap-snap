import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  payouts,
  photographerBalanceLedger,
  photographerPayoutSettings,
  photographerProfiles,
  users,
  type AnyDatabase,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { getBalances } from './balance';
import { PayoutRefused, runPayouts, type TransferRequest, type Transfers } from './run-payouts';

let testDb: TestDatabase;
let db: AnyDatabase;

const DAY = 86_400_000;
// A Wednesday.
const now = new Date('2026-12-16T14:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * DAY);
const quiet = { info: () => {}, error: () => {} };

type Behaviour = 'ok' | 'refuse' | 'flaky';
let transferSeq = 0;

/** Stripe stand-in: remembers transfers by payout, like a transfer group lookup. */
class FakeTransfers implements Transfers {
  made = new Map<string, string>();
  created: TransferRequest[] = [];
  behaviour = new Map<string, Behaviour>();

  async find(payoutId: string) {
    return this.made.get(payoutId) ?? null;
  }

  async create(request: TransferRequest) {
    const behaviour = this.behaviour.get(request.photographerId) ?? 'ok';
    if (behaviour === 'refuse') throw new PayoutRefused('Account cannot receive transfers');
    if (behaviour === 'flaky') throw new Error('ECONNRESET');
    // Idempotent per payout, like Stripe with a transfer group + idempotency key.
    const existing = this.made.get(request.payoutId);
    if (existing) return existing;
    this.created.push(request);
    const id = `tr_${++transferSeq}`;
    this.made.set(request.payoutId, id);
    return id;
  }
}

let n = 0;
async function photographer(opts: {
  connected?: boolean;
  onboarded?: boolean;
  schedule?: 'weekly' | 'monthly' | 'threshold';
  minimumCents?: number;
}) {
  n++;
  const [user] = await db
    .insert(users)
    .values({ email: `p${n}@example.com`, cognitoSub: `payout-${n}` })
    .returning({ id: users.id });
  await db.insert(photographerProfiles).values({
    userId: user!.id,
    slug: `payout-photographer-${n}`,
    displayName: `Photographer ${n}`,
    stripeAccountId: opts.connected === false ? null : `acct_${n}`,
    stripeOnboarded: opts.onboarded ?? opts.connected !== false,
  });
  if (opts.schedule || opts.minimumCents) {
    await db.insert(photographerPayoutSettings).values({
      photographerId: user!.id,
      schedule: opts.schedule ?? 'weekly',
      minimumCents: opts.minimumCents ?? 2500,
    });
  }
  return user!.id;
}

async function credit(photographerId: string, amountCents: number, createdAt: Date) {
  await db.insert(photographerBalanceLedger).values({
    photographerId,
    entryType: 'sale_credit',
    amountCents,
    currency: 'CAD',
    memo: 'Photo sale',
    createdAt,
  });
}

const balanceOf = async (id: string, at = now) => (await getBalances(db, at, [id]))[0]!;
const payoutsOf = (id: string) =>
  db.select().from(payouts).where(eq(payouts.photographerId, id)).orderBy(payouts.createdAt);

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
});

afterAll(async () => {
  await testDb?.stop();
});

describe('balances', () => {
  it('holds sales for a week, and counts refunds straight away', async () => {
    const id = await photographer({ connected: false });
    await credit(id, 3000, daysAgo(10));
    await credit(id, 1200, daysAgo(2));
    await db.insert(photographerBalanceLedger).values({
      photographerId: id,
      entryType: 'refund_debit',
      amountCents: -1200,
      currency: 'CAD',
      createdAt: daysAgo(1),
    });
    expect(await balanceOf(id)).toMatchObject({
      availableCents: 1800,
      pendingCents: 1200,
      inFlightCents: 0,
    });
    // Five days later the second sale is out of its hold.
    expect(await balanceOf(id, new Date(now.getTime() + 5 * DAY))).toMatchObject({
      availableCents: 3000,
      pendingCents: 0,
    });
    expect(await getBalances(db, now, [])).toEqual([]);
  });
});

describe('runPayouts', () => {
  it('pays connected photographers their available balance, once', async () => {
    const alice = await photographer({});
    const notConnected = await photographer({ connected: false });
    const notOnboarded = await photographer({ onboarded: false });
    const small = await photographer({ schedule: 'threshold', minimumCents: 500 });
    await credit(alice, 3000, daysAgo(10));
    await credit(alice, 2600, daysAgo(3));
    await credit(notConnected, 5000, daysAgo(10));
    await credit(notOnboarded, 5000, daysAgo(10));
    await credit(small, 900, daysAgo(10)); // under the $10 platform minimum

    const stripe = new FakeTransfers();
    const summary = await runPayouts(db, stripe, now, quiet);
    expect(summary.paid).toEqual([{ photographerId: alice, amountCents: 3000, currency: 'CAD' }]);
    expect(stripe.created).toEqual([
      expect.objectContaining({
        photographerId: alice,
        accountId: expect.stringMatching(/^acct_/),
        amountCents: 3000,
        currency: 'CAD',
        attemptKey: expect.stringMatching(/-2026-12-16$/),
      }),
    ]);
    const [payout] = await payoutsOf(alice);
    expect(payout).toMatchObject({
      status: 'paid',
      stripeTransferId: stripe.made.get(payout!.id),
      amountCents: 3000,
    });
    expect(await balanceOf(alice)).toMatchObject({ availableCents: 0, pendingCents: 2600 });
    const debits = await db
      .select()
      .from(photographerBalanceLedger)
      .where(eq(photographerBalanceLedger.payoutId, payout!.id));
    expect(debits).toEqual([
      expect.objectContaining({ entryType: 'payout_debit', amountCents: -3000 }),
    ]);

    // Running again the same day (or twice at once) pays nobody twice.
    await Promise.all([runPayouts(db, stripe, now, quiet), runPayouts(db, stripe, now, quiet)]);
    expect(stripe.created).toHaveLength(1);

    // Weekly: next Monday, once the second sale has cleared its hold.
    const sunday = new Date('2026-12-20T14:00:00Z');
    expect((await runPayouts(db, stripe, sunday, quiet)).paid).toEqual([]);
    const monday = new Date('2026-12-21T14:00:00Z');
    const next = await runPayouts(db, stripe, monday, quiet);
    expect(next.paid).toEqual([{ photographerId: alice, amountCents: 2600, currency: 'CAD' }]);
    expect(await balanceOf(alice, monday)).toMatchObject({ availableCents: 0, pendingCents: 0 });
  });

  it('lets a local test run skip the hold and retry the same day', async () => {
    const id = await photographer({ schedule: 'threshold' });
    await credit(id, 3000, now);
    const stripe = new FakeTransfers();
    const mine = (s: Awaited<ReturnType<typeof runPayouts>>) =>
      s.paid.filter((p) => p.photographerId === id);

    expect(mine(await runPayouts(db, stripe, now, quiet))).toEqual([]);
    const local = { holdDays: 0, keyPerRun: true };
    expect(mine(await runPayouts(db, stripe, now, quiet, local))).toEqual([
      { photographerId: id, amountCents: 3000, currency: 'CAD' },
    ]);
    // A key per run, so a retry the same day isn't answered with Stripe's saved refusal.
    expect(stripe.created.find((t) => t.photographerId === id)!.attemptKey).toMatch(
      /-2026-12-16T14:00:00\.000Z$/,
    );
  });

  it('marks a refused payout failed without touching the balance, and tries again', async () => {
    const id = await photographer({ schedule: 'threshold' });
    await credit(id, 4000, daysAgo(8));
    const stripe = new FakeTransfers();
    stripe.behaviour.set(id, 'refuse');

    const summary = await runPayouts(db, stripe, now, quiet);
    expect(summary.failed).toEqual([
      { photographerId: id, reason: 'Account cannot receive transfers' },
    ]);
    expect(await payoutsOf(id)).toEqual([
      expect.objectContaining({
        status: 'failed',
        failureReason: 'Account cannot receive transfers',
      }),
    ]);
    expect(await balanceOf(id)).toMatchObject({ availableCents: 4000, inFlightCents: 0 });

    stripe.behaviour.set(id, 'ok');
    const tomorrow = new Date(now.getTime() + DAY);
    expect((await runPayouts(db, stripe, tomorrow, quiet)).paid).toEqual([
      { photographerId: id, amountCents: 4000, currency: 'CAD' },
    ]);
  });

  it('keeps a payout pending through outages, and never pays it twice after a crash', async () => {
    const id = await photographer({ schedule: 'threshold' });
    await credit(id, 2600, daysAgo(9));
    const stripe = new FakeTransfers();
    stripe.behaviour.set(id, 'flaky');

    const first = await runPayouts(db, stripe, now, quiet);
    const [pending] = await payoutsOf(id);
    expect(first.retrying).toEqual([pending!.id]);
    expect(pending).toMatchObject({ status: 'pending', amountCents: 2600 });
    // In flight: not available to pay again.
    expect(await balanceOf(id)).toMatchObject({ availableCents: 0, inFlightCents: 2600 });

    // Stripe made the transfer but the run died before recording it: the next run finds it.
    stripe.made.set(pending!.id, 'tr_from_crash');
    const later = await runPayouts(db, stripe, new Date(now.getTime() + DAY), quiet);
    expect(later.paid).toEqual([{ photographerId: id, amountCents: 2600, currency: 'CAD' }]);
    expect(stripe.created.filter((t) => t.photographerId === id)).toEqual([]);
    expect(await payoutsOf(id)).toEqual([
      expect.objectContaining({ status: 'paid', stripeTransferId: 'tr_from_crash' }),
    ]);
  });

  it('retries when Stripe is unreachable, and fails a payout whose account was removed', async () => {
    const id = await photographer({ schedule: 'threshold' });
    await credit(id, 3100, daysAgo(9));
    const stripe = new FakeTransfers();
    stripe.find = async () => {
      throw new Error('Stripe is down');
    };
    const down = await runPayouts(db, stripe, now, quiet);
    const [stuck] = await payoutsOf(id);
    expect(down.retrying).toContain(stuck!.id);

    await db
      .update(photographerProfiles)
      .set({ stripeAccountId: null, stripeOnboarded: false })
      .where(eq(photographerProfiles.userId, id));
    const back = new FakeTransfers();
    const result = await runPayouts(db, back, new Date(now.getTime() + DAY), quiet);
    expect(result.failed).toEqual([{ photographerId: id, reason: 'No Stripe account connected' }]);
    expect(await balanceOf(id, new Date(now.getTime() + DAY))).toMatchObject({
      availableCents: 3100,
    });
  });
});
