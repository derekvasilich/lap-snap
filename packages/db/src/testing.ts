/**
 * Test helper: a throwaway Postgres 17 + pgvector container with all migrations applied.
 * Requires Docker. Import from '@lapsnap/db/testing' in integration tests only.
 */
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb, type Database } from './client';
import { runMigrations } from './migrate';

export interface TestDatabase {
  db: Database;
  url: string;
  container: StartedPostgreSqlContainer;
  stop(): Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer('pgvector/pgvector:pg17').start();
  const url = container.getConnectionUri();
  await runMigrations(url);
  const db = createDb(url);
  return {
    db,
    url,
    container,
    async stop() {
      await db.$client.end();
      await container.stop();
    },
  };
}
