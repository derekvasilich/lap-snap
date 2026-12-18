/**
 * Which region a visitor sees first: their own choice (a cookie), else where the hosting
 * provider says they are, else Ontario (where LapSnap launches).
 */
import { findRegion, regionByKey, regionKey, type Region } from '@lapsnap/core';

export const REGION_COOKIE = 'lapsnap_region';
/** The cookie value for "show every region". */
export const ALL_REGIONS = 'all';
export const DEFAULT_REGION = findRegion('CA', 'ON')!;

/**
 * Headers CDNs set from the visitor's IP: CloudFront (AWS, in front of Amplify Hosting) and,
 * harmlessly, Vercel. Country is ISO 3166-1 ("CA"), region the ISO 3166-2 subdivision ("ON").
 */
const COUNTRY_HEADERS = ['cloudfront-viewer-country', 'x-vercel-ip-country'];
const REGION_HEADERS = ['cloudfront-viewer-country-region', 'x-vercel-ip-country-region'];

export interface VisitorRegion {
  /** Null: every region. */
  region: Region | null;
  /** The cookie value for this choice: "CA-ON" or "all". */
  key: string;
  source: 'chosen' | 'detected' | 'default';
}

export function pickVisitorRegion(
  cookie: string | null | undefined,
  header: (name: string) => string | null | undefined,
): VisitorRegion {
  if (cookie === ALL_REGIONS) return { region: null, key: ALL_REGIONS, source: 'chosen' };
  const chosen = regionByKey(cookie);
  if (chosen) return { region: chosen, key: regionKey(chosen), source: 'chosen' };
  const first = (names: string[]) => names.map(header).find(Boolean);
  const detected = findRegion(first(COUNTRY_HEADERS), first(REGION_HEADERS));
  if (detected) return { region: detected, key: regionKey(detected), source: 'detected' };
  return { region: DEFAULT_REGION, key: regionKey(DEFAULT_REGION), source: 'default' };
}
