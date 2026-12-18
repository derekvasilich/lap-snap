/**
 * Runs the payout run once against the local database and Stripe test mode:
 * `npm run payouts` (reads the repo-root .env). In AWS it's the daily RunPayouts Lambda.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const { handler } = await import('./handlers/run-payouts');
console.log(JSON.stringify(await handler(), null, 2));
process.exit(0);
