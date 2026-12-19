import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

// Local development keeps one .env at the repo root (shared with the db scripts).
// Not loadEnvConfig from @next/env: Next has already called it for apps/web by the time
// this file runs, and it caches that first result, so a second call with the root is a no-op.
// loadEnvFile never overrides variables already set in the shell or by the host.
const rootEnv = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const config: NextConfig = {
  // Internal packages ship TypeScript source.
  transpilePackages: [
    '@lapsnap/core',
    '@lapsnap/db',
    '@lapsnap/ingest',
    '@lapsnap/media',
    '@lapsnap/payments',
  ],
  // Native image library used when photos are processed in-process (local development).
  serverExternalPackages: ['pg', 'sharp'],
  experimental: {
    // Results files (Webscorer downloads, CSV) are uploaded through a server action: up to 5 MB.
    serverActions: { bodySizeLimit: '6mb' },
  },
  // Share cards read their fonts from disk at request time.
  outputFileTracingIncludes: {
    '/api/share/\\[photoId\\]': ['./assets/fonts/**/*'],
  },
};

export default config;
