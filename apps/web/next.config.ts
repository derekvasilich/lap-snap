import { fileURLToPath } from 'node:url';
import { loadEnvConfig } from '@next/env';
import type { NextConfig } from 'next';

// Local development keeps one .env at the repo root (shared with the db scripts).
loadEnvConfig(fileURLToPath(new URL('../..', import.meta.url)));

const config: NextConfig = {
  // Internal packages ship TypeScript source.
  transpilePackages: ['@lapsnap/core', '@lapsnap/db', '@lapsnap/ingest', '@lapsnap/media'],
  // Native image library used when photos are processed in-process (local development).
  serverExternalPackages: ['pg', 'sharp'],
};

export default config;
