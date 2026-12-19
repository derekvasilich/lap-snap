import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.int.test.ts'],
    coverage: {
      provider: 'v8',
      include: [
        'src/lib/format.ts',
        'src/lib/auth/oidc.ts',
        'src/lib/auth/session-token.ts',
        'src/lib/schemas.ts',
        'src/lib/tag-hints.ts',
        'src/lib/teams.ts',
        'src/lib/public-url.ts',
        'src/lib/share-card.ts',
        'src/lib/visitor-region.ts',
        'src/lib/upload-client.ts',
        'src/lib/upload-store.ts',
      ],
      thresholds: { branches: 100, functions: 100, lines: 100, statements: 100 },
    },
  },
});
