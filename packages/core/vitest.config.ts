import { defineConfig } from 'vitest/config';

const full = { branches: 100, functions: 100, lines: 100, statements: 100 };

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/index.ts'],
      thresholds: {
        // Importers: high bar, but some defensive branches only fire on malformed source data.
        branches: 95,
        functions: 100,
        lines: 100,
        statements: 100,
        // Money and race-context maths must be fully covered.
        'src/fees.ts': full,
        'src/tax.ts': full,
        'src/checkout.ts': full,
        'src/payouts.ts': full,
        'src/race-context.ts': full,
      },
    },
  },
});
