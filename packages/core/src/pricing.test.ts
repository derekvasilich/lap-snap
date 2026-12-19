import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  allocatePhotos,
  checkPackages,
  describePrices,
  priceGalleryPhotos,
  type GalleryPrices,
} from './pricing';

// The photographer's real prices: $9 each or 5 for $35.
const NINE_OR_FIVE_FOR_35: GalleryPrices = {
  singlePriceCents: 900,
  packages: [{ photoCount: 5, priceCents: 3500 }],
};

describe('priceGalleryPhotos', () => {
  it('charges singles below the package size', () => {
    expect(priceGalleryPhotos(1, NINE_OR_FIVE_FOR_35)).toMatchObject({
      totalCents: 900,
      packages: [],
      singles: 1,
      freeToAdd: 0,
      savedCents: 0,
    });
  });

  it('charges the package for 4 photos when it is cheaper, with 1 more free to add', () => {
    expect(priceGalleryPhotos(4, NINE_OR_FIVE_FOR_35)).toEqual({
      photoCount: 4,
      totalCents: 3500,
      packages: [{ photoCount: 5, priceCents: 3500, times: 1 }],
      singles: 0,
      freeToAdd: 1,
      savedCents: 100,
      nextOffer: { photos: 5, extraCents: 3500 },
    });
  });

  it('nudges 3 photos toward the package: add 2 more for $8', () => {
    expect(priceGalleryPhotos(3, NINE_OR_FIVE_FOR_35)).toMatchObject({
      totalCents: 2700,
      freeToAdd: 0,
      nextOffer: { photos: 2, extraCents: 800 },
    });
  });

  it('charges a package plus singles for 7 photos: $53', () => {
    expect(priceGalleryPhotos(7, NINE_OR_FIVE_FOR_35)).toMatchObject({
      totalCents: 5300,
      packages: [{ photoCount: 5, times: 1 }],
      singles: 2,
      freeToAdd: 0,
      savedCents: 1000,
    });
  });

  it('uses the package twice for 9 photos: $70 for 10', () => {
    expect(priceGalleryPhotos(9, NINE_OR_FIVE_FOR_35)).toMatchObject({
      totalCents: 7000,
      packages: [{ photoCount: 5, times: 2 }],
      singles: 0,
      freeToAdd: 1,
    });
  });

  it('mixes packages for the cheapest total', () => {
    const prices: GalleryPrices = {
      singlePriceCents: 1000,
      packages: [
        { photoCount: 3, priceCents: 2500 },
        { photoCount: 10, priceCents: 6000 },
      ],
    };
    expect(priceGalleryPhotos(13, prices)).toMatchObject({
      totalCents: 8500,
      packages: [
        { photoCount: 10, times: 1 },
        { photoCount: 3, times: 1 },
      ],
      singles: 0,
    });
    // 8 photos: the 10-pack ($60) beats 3+3+2 singles ($70).
    expect(priceGalleryPhotos(8, prices)).toMatchObject({ totalCents: 6000, freeToAdd: 2 });
  });

  it('charges nothing for an empty cart and offers nothing', () => {
    expect(priceGalleryPhotos(0, NINE_OR_FIVE_FOR_35)).toMatchObject({
      totalCents: 0,
      singles: 0,
      nextOffer: null,
    });
  });

  it('works with no packages', () => {
    expect(priceGalleryPhotos(4, { singlePriceCents: 900, packages: [] })).toMatchObject({
      totalCents: 3600,
      singles: 4,
      nextOffer: null,
    });
  });

  it('rejects fractional or negative counts', () => {
    expect(() => priceGalleryPhotos(-1, NINE_OR_FIVE_FOR_35)).toThrow(RangeError);
    expect(() => priceGalleryPhotos(1.5, NINE_OR_FIVE_FOR_35)).toThrow(RangeError);
  });

  it('never costs more than singles, never decreases as photos are added', () => {
    const pkg = fc.record({
      photoCount: fc.integer({ min: 2, max: 20 }),
      priceCents: fc.integer({ min: 1, max: 20_000 }),
    });
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2000 }),
        fc.array(pkg, { maxLength: 3 }),
        fc.integer({ min: 0, max: 60 }),
        (single, packages, n) => {
          const prices = { singlePriceCents: single, packages };
          const now = priceGalleryPhotos(n, prices);
          const more = priceGalleryPhotos(n + 1, prices);
          expect(now.totalCents).toBeLessThanOrEqual(n * single);
          expect(more.totalCents).toBeGreaterThanOrEqual(now.totalCents);
          const covered =
            now.singles + now.packages.reduce((s, p) => s + p.photoCount * p.times, 0);
          const charged =
            now.singles * single + now.packages.reduce((s, p) => s + p.priceCents * p.times, 0);
          expect(covered).toBe(n + now.freeToAdd);
          expect(charged).toBe(now.totalCents);
          // Adding the free photos costs nothing.
          expect(priceGalleryPhotos(n + now.freeToAdd, prices).totalCents).toBe(now.totalCents);
        },
      ),
    );
  });
});

describe('checkPackages', () => {
  it('accepts sensible packages', () => {
    expect(checkPackages(900, NINE_OR_FIVE_FOR_35.packages)).toBeNull();
    expect(checkPackages(900, [])).toBeNull();
  });

  it('rejects packages that are no deal, duplicated, too many, or too small', () => {
    expect(checkPackages(900, [{ photoCount: 5, priceCents: 4500 }])).toMatch(/less than/);
    expect(
      checkPackages(900, [
        { photoCount: 5, priceCents: 3500 },
        { photoCount: 5, priceCents: 3000 },
      ]),
    ).toMatch(/same number/);
    expect(
      checkPackages(
        900,
        [2, 3, 4, 5].map((photoCount) => ({ photoCount, priceCents: 100 })),
      ),
    ).toMatch(/Up to 3/);
    expect(checkPackages(900, [{ photoCount: 1, priceCents: 500 }])).toMatch(/2 to 100/);
    expect(checkPackages(900, [{ photoCount: 5, priceCents: 0 }])).toMatch(/price/);
  });
});

describe('describePrices', () => {
  it('lists the single price then packages smallest first', () => {
    const dollars = (c: number) => `$${c / 100}`;
    expect(
      describePrices(
        {
          singlePriceCents: 900,
          packages: [
            { photoCount: 10, priceCents: 6000 },
            { photoCount: 5, priceCents: 3500 },
          ],
        },
        dollars,
      ),
    ).toBe('$9 each · 5 for $35 · 10 for $60');
  });
});

describe('allocatePhotos', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`);

  it('puts 7 photos into a 5-pack and 2 singles', () => {
    const items = allocatePhotos(ids(7), priceGalleryPhotos(7, NINE_OR_FIVE_FOR_35), 900);
    expect(items).toEqual([
      { kind: 'photo', listPriceCents: 900, photoIds: ['p0'] },
      { kind: 'photo', listPriceCents: 900, photoIds: ['p1'] },
      {
        kind: 'package',
        listPriceCents: 3500,
        photoIds: ['p2', 'p3', 'p4', 'p5', 'p6'],
        packageSize: 5,
      },
    ]);
  });

  it('leaves the free spot empty in a package for 4 photos', () => {
    expect(allocatePhotos(ids(4), priceGalleryPhotos(4, NINE_OR_FIVE_FOR_35), 900)).toEqual([
      { kind: 'package', listPriceCents: 3500, photoIds: ids(4), packageSize: 5 },
    ]);
  });

  it('refuses a price for a different number of photos', () => {
    expect(() => allocatePhotos(ids(3), priceGalleryPhotos(4, NINE_OR_FIVE_FOR_35), 900)).toThrow(
      RangeError,
    );
  });

  it('pays for every photo exactly once and adds up to the price', () => {
    const pkg = fc.record({
      photoCount: fc.integer({ min: 2, max: 12 }),
      priceCents: fc.integer({ min: 1, max: 10_000 }),
    });
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2000 }),
        fc.array(pkg, { maxLength: 3 }),
        fc.integer({ min: 0, max: 40 }),
        (single, packages, n) => {
          const breakdown = priceGalleryPhotos(n, { singlePriceCents: single, packages });
          const items = allocatePhotos(ids(n), breakdown, single);
          expect(items.reduce((s, i) => s + i.listPriceCents, 0)).toBe(breakdown.totalCents);
          expect(items.flatMap((i) => i.photoIds)).toEqual(ids(n));
          for (const item of items) {
            expect(item.photoIds.length).toBeLessThanOrEqual(item.packageSize ?? 1);
          }
        },
      ),
    );
  });
});
