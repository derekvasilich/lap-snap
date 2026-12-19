import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.int.test.ts'],
    coverage: {
      provider: 'v8',
      include: [
        'src/handlers/**/*.ts',
        'src/raw-store.ts',
        'src/resume.ts',
        'src/results-file.ts',
        'src/safe-fetch.ts',
      ],
      thresholds: { branches: 90, functions: 100, lines: 100, statements: 100 },
    },
  },
});
