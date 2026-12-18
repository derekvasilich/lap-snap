import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import { PayoutRefused } from './run-payouts';
import { stripeTransfers } from './stripe-transfers';

const request = {
  payoutId: 'p1',
  photographerId: 'u1',
  accountId: 'acct_1',
  amountCents: 3000,
  currency: 'CAD',
  attemptKey: 'payout-p1-2026-12-16',
};

function fakeStripe(create: () => Promise<unknown>, found: { id: string }[] = []) {
  const transfers = {
    list: vi.fn(async () => ({ data: found })),
    create: vi.fn(create),
  };
  return { stripe: { transfers } as unknown as Stripe, transfers };
}

describe('stripeTransfers', () => {
  it('finds an earlier transfer by its group', async () => {
    const { stripe, transfers } = fakeStripe(async () => ({}), [{ id: 'tr_9' }]);
    expect(await stripeTransfers(stripe).find('p1')).toBe('tr_9');
    expect(transfers.list).toHaveBeenCalledWith({ transfer_group: 'payout-p1', limit: 1 });
    expect(await stripeTransfers(fakeStripe(async () => ({})).stripe).find('p1')).toBeNull();
  });

  it('creates the transfer with the attempt idempotency key', async () => {
    const { stripe, transfers } = fakeStripe(async () => ({ id: 'tr_1' }));
    expect(await stripeTransfers(stripe).create(request)).toBe('tr_1');
    expect(transfers.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 3000,
        currency: 'cad',
        destination: 'acct_1',
        transfer_group: 'payout-p1',
        metadata: { payoutId: 'p1', photographerId: 'u1' },
      }),
      { idempotencyKey: 'payout-p1-2026-12-16' },
    );
  });

  it('fails the payout only when Stripe refuses this transfer', async () => {
    const refusing = [
      new Stripe.errors.StripeInvalidRequestError({ message: 'No such destination' }),
      new Stripe.errors.StripePermissionError({ message: 'Not allowed' }),
    ];
    for (const err of refusing) {
      const { stripe } = fakeStripe(async () => Promise.reject(err));
      await expect(stripeTransfers(stripe).create(request)).rejects.toBeInstanceOf(PayoutRefused);
    }

    const temporary = [
      new Stripe.errors.StripeInvalidRequestError({
        message: 'Insufficient funds',
        code: 'balance_insufficient',
      }),
      new Stripe.errors.StripeConnectionError({ message: 'Network' }),
      new Stripe.errors.StripeAuthenticationError({ message: 'Bad key' }),
      new Error('socket hang up'),
    ];
    for (const err of temporary) {
      const { stripe } = fakeStripe(async () => Promise.reject(err));
      const result = stripeTransfers(stripe).create(request);
      await expect(result).rejects.toBe(err);
    }
  });
});
