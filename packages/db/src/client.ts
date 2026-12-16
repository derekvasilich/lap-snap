import { RDSDataClient } from '@aws-sdk/client-rds-data';
import { drizzle as drizzleDataApi } from 'drizzle-orm/aws-data-api/pg';
import { drizzle as drizzleNodePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema';

export type Schema = typeof schema;

/** Any LapSnap database handle (node-postgres locally / in tests, Aurora Data API in AWS). */
export type AnyDatabase = PgDatabase<PgQueryResultHKT, Schema>;

/** node-postgres handle: local development and tests. */
export type Database = NodePgDatabase<Schema> & { $client: pg.Pool };

export interface CreateDbOptions {
  maxConnections?: number;
}

export function createDb(connectionString: string, options: CreateDbOptions = {}): Database {
  const pool = new pg.Pool({ connectionString, max: options.maxConnections ?? 5 });
  return drizzleNodePg(pool, { schema });
}

export interface DataApiConfig {
  /** Aurora cluster ARN. */
  resourceArn: string;
  /** Secrets Manager ARN holding the database credentials. */
  secretArn: string;
  database: string;
  client?: RDSDataClient;
}

/**
 * Aurora Serverless v2 via the RDS Data API (HTTPS). No VPC networking, NAT, or connection
 * pooling needed, so Lambdas and Amplify-hosted pages can all reach the database.
 */
export function createDataApiDb(config: DataApiConfig) {
  return drizzleDataApi(config.client ?? new RDSDataClient({}), {
    resourceArn: config.resourceArn,
    secretArn: config.secretArn,
    database: config.database,
    schema,
  });
}

/** Build a database handle from environment variables (DB_CLUSTER_ARN / DB_SECRET_ARN / DB_NAME, or DATABASE_URL). */
export function createDbFromEnv(
  env: Record<string, string | undefined> = process.env,
): AnyDatabase {
  if (env.DB_CLUSTER_ARN && env.DB_SECRET_ARN) {
    return createDataApiDb({
      resourceArn: env.DB_CLUSTER_ARN,
      secretArn: env.DB_SECRET_ARN,
      database: env.DB_NAME ?? 'lapsnap',
    }) as unknown as AnyDatabase;
  }
  if (env.DATABASE_URL)
    return createDb(env.DATABASE_URL, { maxConnections: 2 }) as unknown as AnyDatabase;
  throw new Error(
    'Set DB_CLUSTER_ARN + DB_SECRET_ARN (Aurora Data API) or DATABASE_URL (Postgres)',
  );
}
