import { describe, expect, it } from 'vitest';
import {
  CANADA,
  REGIONS,
  findRegion,
  regionByKey,
  regionFromLocation,
  regionKey,
  UNITED_STATES,
} from './regions';

describe('regions', () => {
  it('lists every province, territory, state and DC once, each with a real time zone', () => {
    expect(CANADA).toHaveLength(13);
    expect(UNITED_STATES).toHaveLength(51);
    expect(new Set(REGIONS.map(regionKey)).size).toBe(REGIONS.length);
    for (const r of REGIONS) {
      expect(() => new Intl.DateTimeFormat('en', { timeZone: r.timeZone })).not.toThrow();
    }
  });

  it('never reuses a code between Canada and the US', () => {
    const us = new Set(UNITED_STATES.map((r) => r.code));
    expect(CANADA.filter((r) => us.has(r.code))).toEqual([]);
  });

  it('finds a region by country and code, or by key', () => {
    expect(findRegion('ca', ' on ')).toMatchObject({
      name: 'Ontario',
      timeZone: 'America/Toronto',
    });
    expect(findRegion('US', 'OH')?.name).toBe('Ohio');
    expect(findRegion('CA', 'OH')).toBeNull();
    expect(findRegion(null, 'ON')).toBeNull();
    expect(regionByKey('CA-BC')?.timeZone).toBe('America/Vancouver');
    expect(regionByKey('all')).toBeNull();
    expect(regionByKey(undefined)).toBeNull();
    expect(regionKey({ country: 'US', code: 'VT' })).toBe('US-VT');
  });
});

describe('regionFromLocation', () => {
  it.each([
    ['Barrie, CA-ON', 'CA-ON'],
    ['Akron, OH, USA', 'US-OH'],
    ['Kamloops, BC', 'CA-BC'],
    ['Moab, Utah', 'US-UT'],
    ['Fayetteville, Arkansas', 'US-AR'],
    ['Mont-Sainte-Anne, Quebec, Canada', 'CA-QC'],
    ['Sacramento, CA', null],
    ['Hardwood Ski and Bike', null],
    ['', null],
    [null, null],
  ])('%s → %s', (location, key) => {
    const found = regionFromLocation(location);
    expect(found ? regionKey(found) : null).toBe(key);
  });
});
