import 'server-only';
import { cookies, headers } from 'next/headers';
import { pickVisitorRegion, REGION_COOKIE, type VisitorRegion } from './visitor-region';

/** The visitor's region for this request: chosen, detected by the CDN, or Ontario. */
export async function visitorRegion(): Promise<VisitorRegion> {
  const [jar, h] = await Promise.all([cookies(), headers()]);
  return pickVisitorRegion(jar.get(REGION_COOKIE)?.value, (name) => h.get(name));
}
