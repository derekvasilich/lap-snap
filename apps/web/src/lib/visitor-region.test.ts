import { describe, expect, it } from 'vitest';
import { pickVisitorRegion } from './visitor-region';

const headers =
  (values: Record<string, string>) =>
  (name: string): string | undefined =>
    values[name];

describe('pickVisitorRegion', () => {
  it('uses the visitor’s own choice first', () => {
    const cdn = headers({
      'cloudfront-viewer-country': 'CA',
      'cloudfront-viewer-country-region': 'BC',
    });
    expect(pickVisitorRegion('CA-QC', cdn)).toMatchObject({ key: 'CA-QC', source: 'chosen' });
    expect(pickVisitorRegion('all', cdn)).toEqual({ region: null, key: 'all', source: 'chosen' });
  });

  it('detects the province or state from the CDN', () => {
    const bc = headers({
      'cloudfront-viewer-country': 'CA',
      'cloudfront-viewer-country-region': 'BC',
    });
    expect(pickVisitorRegion(undefined, bc)).toMatchObject({
      key: 'CA-BC',
      source: 'detected',
    });
    const ohio = headers({ 'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': 'OH' });
    expect(pickVisitorRegion(null, ohio).region?.name).toBe('Ohio');
  });

  it('falls back to Ontario for unknown places and bad cookies', () => {
    const uk = headers({
      'cloudfront-viewer-country': 'GB',
      'cloudfront-viewer-country-region': 'ENG',
    });
    expect(pickVisitorRegion(undefined, uk)).toMatchObject({ key: 'CA-ON', source: 'default' });
    expect(pickVisitorRegion('CA-XX', headers({}))).toMatchObject({
      key: 'CA-ON',
      source: 'default',
    });
  });
});
