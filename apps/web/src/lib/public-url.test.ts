import { describe, expect, it } from 'vitest';
import { isPublicUrl } from './public-url';

describe('isPublicUrl', () => {
  it('accepts https addresses on real domains', () => {
    expect(isPublicUrl('https://lapsnap.ca/p/derek')).toBe(true);
    expect(isPublicUrl('https://staging.lapsnap.ca/p/derek')).toBe(true);
  });

  it('rejects addresses Stripe can’t reach', () => {
    for (const url of [
      'http://localhost:3000/p/derek',
      'https://localhost/p/derek',
      'http://lapsnap.ca/p/derek',
      'https://127.0.0.1/p/derek',
      'https://my-mac.local/p/derek',
      'https://lapsnap.test/p/derek',
      'not a url',
    ]) {
      expect(isPublicUrl(url), url).toBe(false);
    }
  });
});
