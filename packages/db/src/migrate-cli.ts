/** `npm run db:migrate`: apply migrations to DATABASE_URL. */
import { runMigrations } from './migrate';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
await runMigrations(url);
console.log('Migrations applied');
