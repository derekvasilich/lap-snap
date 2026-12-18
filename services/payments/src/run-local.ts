/**
 * Runs the payout run once against the local database and Stripe test mode:
 * `npm run payouts` (reads the repo-root .env). In AWS it's the daily RunPayouts Lambda.
 *
 * `npm run payouts -- --no-hold` pays sales made today too, skipping the hold, so Connect
 * transfers can be tested without waiting a week. It also retries a refused transfer straight
 * away (after topping up the test balance), not the next day.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const [{ default: Stripe }, { createDbFromEnv }, handlers, { stripeTransfers }] = await Promise.all(
  [
    import('stripe'),
    import('@lapsnap/db'),
    import('./handlers/run-payouts'),
    import('./stripe-transfers'),
  ],
);

const noHold = process.argv.includes('--no-hold');
const handler = noHold
  ? handlers.createPayoutsHandler({
      stripeKey: () => handlers.stripeKeyFromEnv(),
      db: () => createDbFromEnv(),
      transfers: (key) => stripeTransfers(new Stripe(key)),
      log: console,
      local: { holdDays: 0, keyPerRun: true },
    })
  : handlers.handler;
console.log(JSON.stringify(await handler(), null, 2));
process.exit(0);
