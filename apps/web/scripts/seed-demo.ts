/** `npm run db:seed`: load demo results and photos into the local database (DATABASE_URL). */
import { createDbFromEnv } from '@lapsnap/db';
import { seedDemo } from '../src/test/seed';

const db = createDbFromEnv();
const { photoCount } = await seedDemo(db);
console.log(`Seeded demo events and ${photoCount} placeholder photos`);
process.exit(0);
