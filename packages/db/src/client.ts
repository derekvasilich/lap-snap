import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';

export type Database = NodePgDatabase<typeof schema> & { $client: pg.Pool };

export interface CreateDbOptions {
  /** Keep this small in Lambdas (1–2); there is no RDS Proxy in Season 1. */
  maxConnections?: number;
}

export function createDb(connectionString: string, options: CreateDbOptions = {}): Database {
  const pool = new pg.Pool({ connectionString, max: options.maxConnections ?? 5 });
  return drizzle(pool, { schema });
}
