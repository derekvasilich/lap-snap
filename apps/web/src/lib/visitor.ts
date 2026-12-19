import 'server-only';
import { createHmac } from 'node:crypto';
import { headers } from 'next/headers';
import { sessionSecret } from './auth/session';

/**
 * Who's asking, for rate limits: a keyed hash of the visitor's IP address (the first address
 * in X-Forwarded-For, which the CDN in front of the app sets), so the address itself is
 * never stored.
 */
export async function visitorKey(): Promise<string> {
  const h = await headers();
  const ip = h.get('x-forwarded-for')?.split(',')[0]?.trim() || h.get('x-real-ip') || 'unknown';
  return createHmac('sha256', sessionSecret()).update(`visitor:${ip}`).digest('base64url');
}
