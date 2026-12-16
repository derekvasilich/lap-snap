import 'server-only';
import { createDbFromEnv, type AnyDatabase } from '@lapsnap/db';

let db: AnyDatabase | undefined;

/** One database handle per server instance (Data API in AWS, DATABASE_URL locally). */
export function getDb(): AnyDatabase {
  return (db ??= createDbFromEnv());
}
