import { describe, expect, it, vi } from 'vitest';
import type { AnyDatabase } from '@lapsnap/db';
import { createPayoutsHandler, stripeKeyFromEnv } from './run-payouts';

vi.mock('../run-payouts', () => ({
  runPayouts: vi.fn(async () => ({
    paid: [{ photographerId: 'u1', amountCents: 3000, currency: 'CAD' }],
    failed: [],
    retrying: [],
  })),
}));

const log = { info: vi.fn(), error: vi.fn() };

describe('stripeKeyFromEnv', () => {
  const secrets = (value: string | undefined) => ({
    send: vi.fn(async () => ({ SecretString: value })),
  });

  it('prefers a key in the environment', async () => {
    expect(await stripeKeyFromEnv({ STRIPE_SECRET_KEY: 'sk_test_1' }, secrets('x'))).toBe(
      'sk_test_1',
    );
    expect(await stripeKeyFromEnv({}, secrets('x'))).toBeNull();
  });

  it('reads the secret, ignoring a placeholder', async () => {
    const env = { STRIPE_SECRET_ARN: 'arn:secret' };
    expect(await stripeKeyFromEnv(env, secrets(' rk_live_2 \n'))).toBe('rk_live_2');
    expect(await stripeKeyFromEnv(env, secrets('set me'))).toBeNull();
    expect(await stripeKeyFromEnv(env, secrets(undefined))).toBeNull();
  });
});

describe('payouts handler', () => {
  it('does nothing until a Stripe key is stored', async () => {
    const transfers = vi.fn();
    const handler = createPayoutsHandler({
      stripeKey: async () => null,
      db: () => ({}) as AnyDatabase,
      transfers,
      log,
    });
    expect(await handler()).toEqual({ skipped: 'no Stripe key' });
    expect(transfers).not.toHaveBeenCalled();
  });

  it('runs the payouts and logs a summary', async () => {
    const transfers = vi.fn(() => ({ find: vi.fn(), create: vi.fn() }));
    const handler = createPayoutsHandler({
      stripeKey: async () => 'sk_test_1',
      db: () => ({}) as AnyDatabase,
      transfers,
      log,
    });
    expect(await handler()).toMatchObject({ paid: [expect.anything()] });
    expect(transfers).toHaveBeenCalledWith('sk_test_1');
    expect(log.info).toHaveBeenLastCalledWith(
      JSON.stringify({ msg: 'payout run', paid: 1, failed: 0, retrying: 0 }),
    );
  });
});
