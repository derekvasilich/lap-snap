import type { NextConfig } from 'next';

const config: NextConfig = {
  // Internal packages ship TypeScript source.
  transpilePackages: ['@lapsnap/core', '@lapsnap/db', '@lapsnap/ingest'],
  serverExternalPackages: ['pg'],
};

export default config;
