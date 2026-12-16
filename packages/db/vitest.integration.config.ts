import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.int.test.ts'],
    // Starting a Postgres container can take a while on first run (image pull).
    hookTimeout: 180_000,
    testTimeout: 30_000,
  },
});
