import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './drizzle',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://lapsnap:lapsnap@localhost:5432/lapsnap',
  },
  strict: true,
  verbose: true,
});
