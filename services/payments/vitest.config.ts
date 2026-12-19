import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.int.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/stripe-transfers.ts', 'src/handlers/**/*.ts'],
      thresholds: { branches: 90, functions: 100, lines: 100, statements: 100 },
    },
  },
});
