import { fileURLToPath } from 'node:url';
import { migrate as migrateDataApi } from 'drizzle-orm/aws-data-api/pg/migrator';
import { migrate as migrateNodePg } from 'drizzle-orm/node-postgres/migrator';
import { createDataApiDb, createDb, type DataApiConfig } from './client';

/** The migrations folder next to this package's source (local dev and tests). */
export function defaultMigrationsFolder(): string {
  return fileURLToPath(new URL('../drizzle', import.meta.url));
}

/** Apply pending migrations over a Postgres connection (local dev, tests). */
export async function runMigrations(
  connectionString: string,
  migrationsFolder = defaultMigrationsFolder(),
): Promise<void> {
  const db = createDb(connectionString, { maxConnections: 1 });
  try {
    await migrateNodePg(db, { migrationsFolder });
  } finally {
    await db.$client.end();
  }
}

/** Apply pending migrations over the Aurora Data API (deploy-time migration Lambda). */
export async function runDataApiMigrations(
  config: DataApiConfig,
  migrationsFolder = defaultMigrationsFolder(),
): Promise<void> {
  await migrateDataApi(createDataApiDb(config), { migrationsFolder });
}
