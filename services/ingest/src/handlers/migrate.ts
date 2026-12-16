/**
 * Lambda: apply database migrations over the Aurora Data API. Invoked by a CDK Trigger on
 * every deploy, before the import Lambda is updated. The bundle ships the migration files.
 */
import { fileURLToPath } from 'node:url';
import type { DataApiConfig } from '@lapsnap/db';
import { runDataApiMigrations } from '@lapsnap/db/migrate';
import { retryWhileResuming, type ResumeRetryOptions } from '../resume';

export function migrationConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): DataApiConfig {
  const { DB_CLUSTER_ARN, DB_SECRET_ARN, DB_NAME } = env;
  if (!DB_CLUSTER_ARN || !DB_SECRET_ARN)
    throw new Error('DB_CLUSTER_ARN and DB_SECRET_ARN are required');
  return { resourceArn: DB_CLUSTER_ARN, secretArn: DB_SECRET_ARN, database: DB_NAME ?? 'lapsnap' };
}

export function createMigrateHandler(
  migrate: typeof runDataApiMigrations = runDataApiMigrations,
  env: Record<string, string | undefined> = process.env,
  retry: ResumeRetryOptions = {},
) {
  return async (): Promise<{ migrated: true }> => {
    const folder = env.MIGRATIONS_FOLDER ?? fileURLToPath(new URL('./drizzle', import.meta.url));
    const config = migrationConfigFromEnv(env);
    await retryWhileResuming(() => migrate(config, folder), retry);
    return { migrated: true };
  };
}

export const handler = createMigrateHandler();
