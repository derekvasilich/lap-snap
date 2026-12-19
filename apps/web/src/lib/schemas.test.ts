import { describe, expect, it } from 'vitest';
import {
  centsToDollars,
  customEventSchema,
  fieldErrors,
  formToObject,
  gallerySchema,
  importSchema,
  parseClockOffset,
  parseDollars,
  profileSchema,
  rejected,
} from './schemas';

describe('parseDollars', () => {
  it.each([
    ['12', 1200],
    ['12.5', 1250],
    ['$12.50', 1250],
    [' 0.99 ', 99],
    ['', null],
    [null, null],
  ])('%s → %s', (input, cents) => {
    expect(parseDollars(input)).toBe(cents);
  });

  it.each(['12.505', 'abc', '-5', '12,50', '99999'])('rejects %s', (input) => {
    expect(() => parseDollars(input)).toThrow(/price/);
  });

  it('formats cents for inputs', () => {
    expect(centsToDollars(1250)).toBe('12.50');
    expect(centsToDollars(null)).toBe('');
  });
});

describe('profileSchema', () => {
  const valid = {
    displayName: ' Sam Shutter ',
    slug: 'Sam-Shutter',
    bio: '',
    disciplines: ['cx', 'xc_mtb'],
    instagramUrl: 'https://instagram.com/samshutter',
    websiteUrl: '',
    defaultSinglePrice: '12',
  };

  it('normalises a valid profile', () => {
    expect(profileSchema.parse(valid)).toEqual({
      displayName: 'Sam Shutter',
      slug: 'sam-shutter',
      bio: null,
      homeRegion: null,
      disciplines: ['cx', 'xc_mtb'],
      instagramUrl: 'https://instagram.com/samshutter',
      websiteUrl: null,
      defaultSinglePrice: 1200,
      acceptTerms: false,
    });
    expect(profileSchema.parse({ ...valid, acceptTerms: 'on' }).acceptTerms).toBe(true);
  });

  it.each([
    [{ slug: 'ab' }, 'slug'],
    [{ slug: 'bad--slug' }, 'slug'],
    [{ slug: 'dashboard' }, 'slug'],
    [{ displayName: 'S' }, 'displayName'],
    [{ websiteUrl: 'http://insecure.example' }, 'websiteUrl'],
    [{ websiteUrl: 'javascript:alert(1)' }, 'websiteUrl'],
    [{ disciplines: ['unicycle'] }, 'disciplines'],
    [{ defaultSinglePrice: '0.50' }, 'defaultSinglePrice'],
    [{ defaultSinglePrice: 'free' }, 'defaultSinglePrice'],
  ])('rejects %j', (override, field) => {
    const result = profileSchema.safeParse({ ...valid, ...override });
    expect(result.success).toBe(false);
    expect(Object.keys(fieldErrors(result.error!).fieldErrors!)).toContain(field);
  });
});

describe('gallerySchema', () => {
  it('requires a price and reads checkboxes', () => {
    expect(
      gallerySchema.parse({
        singlePrice: '15',
        hubVisibility: 'on',
        accreditationConfirmed: 'true',
        kitMatching: 'on',
      }),
    ).toEqual({
      title: null,
      singlePrice: 1500,
      wholeRaceBundlePrice: null,
      hubVisibility: true,
      crossPhotographerBundles: false,
      accreditationConfirmed: true,
      kitMatching: true,
      waves: [],
      wavesShown: false,
      packages: [],
    });
    expect(gallerySchema.safeParse({ singlePrice: '' }).success).toBe(false);
  });

  it('reads the ticked waves as race ids', () => {
    const a = '11111111-1111-4111-8111-111111111111';
    const b = '22222222-2222-4222-8222-222222222222';
    const c = '33333333-3333-4333-8333-333333333333';
    expect(
      gallerySchema.parse({
        singlePrice: '15',
        waves: [`${a},${b}`, c, a, 'junk'],
        wavesShown: '1',
      }).waves,
    ).toEqual([a, b, c]);
    const none = gallerySchema.safeParse({ singlePrice: '15', waves: [], wavesShown: '1' });
    expect(none.success).toBe(false);
    expect(none.error!.issues[0]).toMatchObject({
      path: ['waves'],
      message: 'Tick at least one wave',
    });
  });
});

describe('gallerySchema packages', () => {
  const packagesError = (input: Record<string, unknown>) => {
    const result = gallerySchema.safeParse({ singlePrice: '9', ...input });
    return result.success
      ? null
      : result.error.issues.find((i) => i.path[0] === 'packages')?.message;
  };

  it('reads package rows, skips blank ones, and sorts them by size', () => {
    expect(
      gallerySchema.parse({
        singlePrice: '9',
        packageCount: ['10', '', '5'],
        packagePrice: ['60', '', '$35'],
      }).packages,
    ).toEqual([
      { photoCount: 5, priceCents: 3500 },
      { photoCount: 10, priceCents: 6000 },
    ]);
  });

  it('rejects half-filled, duplicate, too many and no-deal packages', () => {
    expect(packagesError({ packageCount: ['5'], packagePrice: [''] })).toBe(
      'Give each package a price',
    );
    expect(packagesError({ packageCount: [''], packagePrice: ['35'] })).toBe(
      'Give each package a number of photos',
    );
    expect(packagesError({ packageCount: ['5'], packagePrice: ['thirty'] })).toMatch(/price like/);
    expect(packagesError({ packageCount: ['5', '5'], packagePrice: ['35', '30'] })).toMatch(
      /same number/,
    );
    expect(
      packagesError({ packageCount: ['2', '3', '4', '5'], packagePrice: ['1', '1', '1', '1'] }),
    ).toBe('Up to 3 packages');
    expect(packagesError({ packageCount: ['5'], packagePrice: ['45'] })).toMatch(/less than/);
    expect(packagesError({ packageCount: ['5'], packagePrice: ['35'] })).toBeNull();
  });

  it('handles uneven rows', () => {
    expect(packagesError({ packageCount: ['5', '10'], packagePrice: ['35'] })).toBe(
      'Give each package a price',
    );
    expect(packagesError({ packageCount: ['5'], packagePrice: ['35', '60'] })).toBe(
      'Give each package a number of photos',
    );
  });
});

describe('customEventSchema and importSchema', () => {
  it('validates manual events, with the province or state', () => {
    expect(
      customEventSchema.parse({
        name: 'Tuesday Night Crit',
        startsOn: '2027-06-01',
        discipline: 'crit',
        region: 'CA-BC',
      }),
    ).toMatchObject({
      name: 'Tuesday Night Crit',
      locationName: null,
      region: { country: 'CA', code: 'BC' },
    });
    expect(
      customEventSchema.safeParse({ name: 'X', startsOn: 'June', discipline: 'x' }).success,
    ).toBe(false);
    const noRegion = customEventSchema.safeParse({
      name: 'Tuesday Night Crit',
      startsOn: '2027-06-01',
      discipline: 'crit',
      region: 'CA-XX',
    });
    expect(noRegion.success).toBe(false);
  });

  it('validates imports', () => {
    expect(
      importSchema.parse({ url: 'https://zone4.ca/race/x', region: 'US-OH', eventDate: '' }),
    ).toEqual({
      url: 'https://zone4.ca/race/x',
      region: { country: 'US', code: 'OH' },
      eventDate: undefined,
    });
    expect(importSchema.safeParse({ url: 'zone4', region: 'CA-ON', eventDate: '' }).success).toBe(
      false,
    );
    expect(
      importSchema.safeParse({ url: 'https://a.example', region: 'CA-ON', eventDate: 'May 5' })
        .success,
    ).toBe(false);
    expect(importSchema.safeParse({ url: 'https://zone4.ca/race/x' }).success).toBe(false);
  });
});

describe('formToObject', () => {
  it('collects fields, arrays and skips React internals and files', () => {
    const form = new FormData();
    form.append('displayName', 'Sam');
    form.append('disciplines', 'cx');
    form.append('disciplines', 'road');
    form.append('$ACTION_ID_123', '');
    form.append('file', new Blob(['Bib,Name']), 'results.csv');
    expect(formToObject(form, ['disciplines', 'other'])).toEqual({
      displayName: 'Sam',
      disciplines: ['cx', 'road'],
      other: [],
    });
  });

  it('reports issues without a path under "form"', () => {
    const result = importSchema.safeParse(null);
    expect(fieldErrors(result.error!).fieldErrors).toHaveProperty('form');
  });
});

describe('rejected', () => {
  it('returns field errors with the submitted values', () => {
    const form = new FormData();
    form.append('displayName', 'Sam');
    form.append('slug', 'dashboard');
    form.append('disciplines', 'cx');
    const result = profileSchema.safeParse(formToObject(form, ['disciplines']));
    expect(rejected(form, result.error!, ['disciplines'])).toEqual({
      fieldErrors: { slug: 'That address is reserved' },
      values: { displayName: 'Sam', slug: 'dashboard', disciplines: ['cx'] },
    });
    expect(rejected(form, { slug: 'That address is taken' }).fieldErrors).toEqual({
      slug: 'That address is taken',
    });
  });
});

describe('parseClockOffset', () => {
  it('reads how far off a camera clock was', () => {
    expect(parseClockOffset('slow', '1:00:00')).toBe(3_600_000);
    expect(parseClockOffset('fast', '1:00:20')).toBe(-3_620_000);
    expect(parseClockOffset('slow', ' 2:30 ')).toBe(150_000);
    expect(parseClockOffset('fast', '45')).toBe(-45_000);
    expect(parseClockOffset('slow', '0')).toBe(0);
  });

  it('rejects nonsense', () => {
    expect(parseClockOffset('sideways', '1:00')).toBeNull();
    expect(parseClockOffset('slow', '')).toBeNull();
    expect(parseClockOffset('slow', '1:75')).toBeNull();
    expect(parseClockOffset('slow', '1:2:3:4')).toBeNull();
    expect(parseClockOffset('slow', 'abc')).toBeNull();
    expect(parseClockOffset('slow', '15:00:00')).toBeNull();
  });
});
