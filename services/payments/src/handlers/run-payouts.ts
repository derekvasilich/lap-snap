/**
 * Lambda: the daily payout run (EventBridge schedule). The Stripe secret key comes from
 * Secrets Manager (STRIPE_SECRET_ARN), or STRIPE_SECRET_KEY when run locally. Until a real key
 * is stored, the run does nothing.
 */
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import Stripe from 'stripe';
import { createDbFromEnv, type AnyDatabase } from '@lapsnap/db';
import { runPayouts, type LocalRunOptions, type RunSummary, type Transfers } from '../run-payouts';
import { stripeTransfers } from '../stripe-transfers';

export interface HandlerDeps {
  stripeKey: () => Promise<string | null>;
  db: () => AnyDatabase;
  transfers: (key: string) => Transfers;
  log: Pick<Console, 'info' | 'error'>;
  /** Local test runs only. */
  local?: LocalRunOptions;
}

export async function stripeKeyFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  secrets: Pick<SecretsManagerClient, 'send'> = new SecretsManagerClient({}),
): Promise<string | null> {
  if (env.STRIPE_SECRET_KEY) return env.STRIPE_SECRET_KEY;
  if (!env.STRIPE_SECRET_ARN) return null;
  const secret = await secrets.send(new GetSecretValueCommand({ SecretId: env.STRIPE_SECRET_ARN }));
  const key = secret.SecretString?.trim() ?? '';
  // Secret keys (sk_) or restricted keys (rk_) with write access to transfers.
  return /^(sk|rk)_/.test(key) ? key : null;
}

export function createPayoutsHandler(deps: HandlerDeps) {
  return async function handler(): Promise<RunSummary | { skipped: string }> {
    const key = await deps.stripeKey();
    if (!key) {
      deps.log.info(JSON.stringify({ msg: 'payouts skipped: no Stripe key stored' }));
      return { skipped: 'no Stripe key' };
    }
    const summary = await runPayouts(
      deps.db(),
      deps.transfers(key),
      new Date(),
      deps.log,
      deps.local,
    );
    deps.log.info(
      JSON.stringify({
        msg: 'payout run',
        paid: summary.paid.length,
        failed: summary.failed.length,
        retrying: summary.retrying.length,
      }),
    );
    return summary;
  };
}

/* v8 ignore start: wiring for the deployed Lambda */
export const handler = createPayoutsHandler({
  stripeKey: () => stripeKeyFromEnv(),
  db: () => createDbFromEnv(),
  transfers: (key) => stripeTransfers(new Stripe(key)),
  log: console,
});
/* v8 ignore stop */
