/**
 * Provinces, territories and states: where a race is, and which events a visitor sees first.
 * A region is a country plus its ISO 3166-2 subdivision code ("CA-ON", "US-OH"), with the
 * time zone most of it uses (for results that publish local times without a zone).
 */

export interface Region {
  country: 'CA' | 'US';
  /** Subdivision code: "ON", "OH". */
  code: string;
  name: string;
  /** IANA time zone most of the region uses. */
  timeZone: string;
}

const ca = (code: string, name: string, timeZone: string): Region => ({
  country: 'CA',
  code,
  name,
  timeZone,
});
const us = (code: string, name: string, timeZone: string): Region => ({
  country: 'US',
  code,
  name,
  timeZone,
});

const E = 'America/New_York';
const C = 'America/Chicago';
const M = 'America/Denver';
const P = 'America/Los_Angeles';

export const CANADA: readonly Region[] = [
  ca('AB', 'Alberta', 'America/Edmonton'),
  ca('BC', 'British Columbia', 'America/Vancouver'),
  ca('MB', 'Manitoba', 'America/Winnipeg'),
  ca('NB', 'New Brunswick', 'America/Moncton'),
  ca('NL', 'Newfoundland and Labrador', 'America/St_Johns'),
  ca('NS', 'Nova Scotia', 'America/Halifax'),
  ca('NT', 'Northwest Territories', 'America/Yellowknife'),
  ca('NU', 'Nunavut', 'America/Iqaluit'),
  ca('ON', 'Ontario', 'America/Toronto'),
  ca('PE', 'Prince Edward Island', 'America/Halifax'),
  ca('QC', 'Quebec', 'America/Toronto'),
  ca('SK', 'Saskatchewan', 'America/Regina'),
  ca('YT', 'Yukon', 'America/Whitehorse'),
];

export const UNITED_STATES: readonly Region[] = [
  us('AL', 'Alabama', C),
  us('AK', 'Alaska', 'America/Anchorage'),
  us('AZ', 'Arizona', 'America/Phoenix'),
  us('AR', 'Arkansas', C),
  us('CA', 'California', P),
  us('CO', 'Colorado', M),
  us('CT', 'Connecticut', E),
  us('DE', 'Delaware', E),
  us('DC', 'District of Columbia', E),
  us('FL', 'Florida', E),
  us('GA', 'Georgia', E),
  us('HI', 'Hawaii', 'Pacific/Honolulu'),
  us('ID', 'Idaho', 'America/Boise'),
  us('IL', 'Illinois', C),
  us('IN', 'Indiana', 'America/Indiana/Indianapolis'),
  us('IA', 'Iowa', C),
  us('KS', 'Kansas', C),
  us('KY', 'Kentucky', E),
  us('LA', 'Louisiana', C),
  us('ME', 'Maine', E),
  us('MD', 'Maryland', E),
  us('MA', 'Massachusetts', E),
  us('MI', 'Michigan', 'America/Detroit'),
  us('MN', 'Minnesota', C),
  us('MS', 'Mississippi', C),
  us('MO', 'Missouri', C),
  us('MT', 'Montana', M),
  us('NE', 'Nebraska', C),
  us('NV', 'Nevada', P),
  us('NH', 'New Hampshire', E),
  us('NJ', 'New Jersey', E),
  us('NM', 'New Mexico', M),
  us('NY', 'New York', E),
  us('NC', 'North Carolina', E),
  us('ND', 'North Dakota', C),
  us('OH', 'Ohio', E),
  us('OK', 'Oklahoma', C),
  us('OR', 'Oregon', P),
  us('PA', 'Pennsylvania', E),
  us('RI', 'Rhode Island', E),
  us('SC', 'South Carolina', E),
  us('SD', 'South Dakota', C),
  us('TN', 'Tennessee', C),
  us('TX', 'Texas', C),
  us('UT', 'Utah', M),
  us('VT', 'Vermont', E),
  us('VA', 'Virginia', E),
  us('WA', 'Washington', P),
  us('WV', 'West Virginia', E),
  us('WI', 'Wisconsin', C),
  us('WY', 'Wyoming', M),
];

export const REGIONS: readonly Region[] = [...CANADA, ...UNITED_STATES];

/** "CA-ON" */
export function regionKey(region: Pick<Region, 'country' | 'code'>): string {
  return `${region.country}-${region.code}`;
}

export function findRegion(
  country: string | null | undefined,
  code: string | null | undefined,
): Region | null {
  const c = country?.trim().toUpperCase();
  const r = code?.trim().toUpperCase();
  return REGIONS.find((x) => x.country === c && x.code === r) ?? null;
}

/** "CA-ON" → Ontario. Null for anything else, including "all". */
export function regionByKey(key: string | null | undefined): Region | null {
  const m = /^([A-Z]{2})-([A-Z]{2})$/i.exec(key?.trim() ?? '');
  return m ? findRegion(m[1], m[2]) : null;
}

/** Longest names first, so "Arkansas" isn't read as "Kansas". */
const BY_NAME = [...REGIONS].sort((a, b) => b.name.length - a.name.length);

/**
 * A region from a free-text location: "Barrie, CA-ON", "Akron, OH, USA", "Kamloops, BC",
 * "Moab, Utah". Province and state codes never overlap, so a two-letter code after a comma is
 * enough ("CA" is skipped: after a comma it usually means Canada, not California).
 * Null when unsure.
 */
export function regionFromLocation(location: string | null | undefined): Region | null {
  const text = location?.trim();
  if (!text) return null;
  const prefixed = /\b(CA|US)-([A-Z]{2})\b/i.exec(text);
  if (prefixed) return findRegion(prefixed[1], prefixed[2]);
  for (const part of text.split(',').slice(1)) {
    const code = part.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code) || code === 'CA') continue;
    const found = findRegion('CA', code) ?? findRegion('US', code);
    if (found) return found;
  }
  return BY_NAME.find((r) => new RegExp(`\\b${r.name}\\b`, 'i').test(text)) ?? null;
}
