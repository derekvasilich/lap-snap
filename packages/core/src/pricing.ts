/**
 * What a buyer pays one photographer's gallery for the photos in their cart.
 *
 * Photographers set a price per photo and up to MAX_PACKAGES packages ("5 for $35"). Any photos
 * from the gallery count toward a package. The cart always charges the cheapest way to cover
 * the chosen photos, which can be a package bigger than the selection: 4 photos at $9 each cost
 * $35 as the 5-for-$35 package, with one more photo free to add.
 *
 * All money values are integer cents.
 */

export const MAX_PACKAGES = 3;

export interface PhotoPackage {
  photoCount: number;
  priceCents: number;
}

export interface GalleryPrices {
  singlePriceCents: number;
  packages: readonly PhotoPackage[];
}

export interface UsedPackage extends PhotoPackage {
  times: number;
}

export interface PriceBreakdown {
  /** Photos the buyer chose. */
  photoCount: number;
  totalCents: number;
  /** Packages used, biggest first. */
  packages: UsedPackage[];
  /** Photos charged at the single price. */
  singles: number;
  /** Photos the buyer can still add at no extra cost (a package bigger than the selection). */
  freeToAdd: number;
  /** Saving against buying the chosen photos one by one. */
  savedCents: number;
  /** The best step up, when it beats the single price: add `photos` more for `extraCents`. */
  nextOffer: { photos: number; extraCents: number } | null;
}

function assertCents(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${value}`);
  }
}

/** Reasons a set of packages can't be saved, or null if it's fine. */
export function checkPackages(
  singlePriceCents: number,
  packages: readonly PhotoPackage[],
): string | null {
  if (packages.length > MAX_PACKAGES) return `Up to ${MAX_PACKAGES} packages`;
  const counts = new Set<number>();
  for (const p of packages) {
    if (!Number.isInteger(p.photoCount) || p.photoCount < 2 || p.photoCount > 100) {
      return 'A package is 2 to 100 photos';
    }
    if (!Number.isInteger(p.priceCents) || p.priceCents <= 0) return 'Give each package a price';
    if (counts.has(p.photoCount)) return 'Two packages have the same number of photos';
    counts.add(p.photoCount);
    if (p.priceCents >= p.photoCount * singlePriceCents) {
      return `${p.photoCount} photos must cost less than ${p.photoCount} single photos`;
    }
  }
  return null;
}

interface Plan {
  cost: number;
  /** Photos the plan pays for (at least the number asked for). */
  covered: number;
  /** -1: a single photo; otherwise the package index. */
  choice: number;
  /** Photos still to cover after this choice. */
  rest: number;
}

/**
 * plans[k]: the cheapest way to pay for at least k photos. Ties go to the plan covering more
 * photos (more free photos for the buyer), then to the bigger package.
 */
function cheapestPlans(prices: GalleryPrices, upTo: number): Plan[] {
  const plans: Plan[] = [{ cost: 0, covered: 0, choice: -1, rest: 0 }];
  for (let k = 1; k <= upTo; k++) {
    const prev = plans[k - 1]!;
    let best: Plan = {
      cost: prev.cost + prices.singlePriceCents,
      covered: prev.covered + 1,
      choice: -1,
      rest: k - 1,
    };
    prices.packages.forEach((pkg, i) => {
      const rest = Math.max(0, k - pkg.photoCount);
      const before = plans[rest]!;
      const option = {
        cost: before.cost + pkg.priceCents,
        covered: before.covered + pkg.photoCount,
        choice: i,
        rest,
      };
      if (
        option.cost < best.cost ||
        (option.cost === best.cost && option.covered >= best.covered)
      ) {
        best = option;
      }
    });
    plans.push(best);
  }
  return plans;
}

/** The cheapest price for `photoCount` photos from one gallery, with what it's made of. */
export function priceGalleryPhotos(photoCount: number, prices: GalleryPrices): PriceBreakdown {
  assertCents(photoCount, 'photoCount');
  assertCents(prices.singlePriceCents, 'singlePriceCents');
  for (const p of prices.packages) {
    assertCents(p.photoCount, 'package photoCount');
    assertCents(p.priceCents, 'package priceCents');
  }
  const packages = prices.packages.filter((p) => p.photoCount > 0);
  const valid = { ...prices, packages };
  const biggest = Math.max(1, ...packages.map((p) => p.photoCount));
  const plans = cheapestPlans(valid, photoCount + 2 * biggest);
  const plan = plans[photoCount]!;

  const used = new Map<number, number>();
  let singles = 0;
  for (let k = photoCount; k > 0; k = plans[k]!.rest) {
    const choice = plans[k]!.choice;
    if (choice < 0) singles++;
    else used.set(choice, (used.get(choice) ?? 0) + 1);
  }

  let nextOffer: PriceBreakdown['nextOffer'] = null;
  if (photoCount > 0) {
    for (let m = plan.covered + 1; m <= plan.covered + biggest; m++) {
      const step = plans[m]!;
      const photos = step.covered - plan.covered;
      const extraCents = step.cost - plan.cost;
      if (extraCents <= 0 || extraCents >= photos * prices.singlePriceCents) continue;
      const better = !nextOffer || extraCents * nextOffer.photos < nextOffer.extraCents * photos;
      if (better) nextOffer = { photos, extraCents };
    }
  }

  return {
    photoCount,
    totalCents: plan.cost,
    packages: [...used]
      .map(([i, times]) => ({ ...packages[i]!, times }))
      .sort((a, b) => b.photoCount - a.photoCount),
    singles,
    freeToAdd: plan.covered - photoCount,
    savedCents: photoCount * prices.singlePriceCents - plan.cost,
    nextOffer,
  };
}

/** "$9 each · 5 for $35 · 10 for $60", for showing a gallery's prices. */
export function describePrices(
  prices: GalleryPrices,
  formatCents: (cents: number) => string,
): string {
  return [
    `${formatCents(prices.singlePriceCents)} each`,
    ...[...prices.packages]
      .sort((a, b) => a.photoCount - b.photoCount)
      .map((p) => `${p.photoCount} for ${formatCents(p.priceCents)}`),
  ].join(' · ');
}

export interface PricedItem {
  kind: 'package' | 'photo';
  listPriceCents: number;
  /** The photos this item pays for. A package can hold fewer than its size (free photos left). */
  photoIds: string[];
  /** For packages: the package size. */
  packageSize?: number;
}

/**
 * Turn a price into order items: one per package used and one per single photo, with the
 * photos each one pays for. The items' prices always add up to `breakdown.totalCents`.
 */
export function allocatePhotos(
  photoIds: readonly string[],
  breakdown: PriceBreakdown,
  singlePriceCents: number,
): PricedItem[] {
  if (photoIds.length !== breakdown.photoCount) {
    throw new RangeError(`priced ${breakdown.photoCount} photos, got ${photoIds.length}`);
  }
  const items: PricedItem[] = photoIds.slice(0, breakdown.singles).map((id) => ({
    kind: 'photo',
    listPriceCents: singlePriceCents,
    photoIds: [id],
  }));
  let next = breakdown.singles;
  for (const pkg of breakdown.packages) {
    for (let t = 0; t < pkg.times; t++) {
      items.push({
        kind: 'package',
        listPriceCents: pkg.priceCents,
        photoIds: photoIds.slice(next, next + pkg.photoCount),
        packageSize: pkg.photoCount,
      });
      next += pkg.photoCount;
    }
  }
  return items;
}
