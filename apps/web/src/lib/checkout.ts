/**
 * Cart pricing, orders, and fulfilment.
 *
 * The cart is only a list of photo ids: every price is read from the database and worked out
 * again here, so nothing the browser sends is trusted. Each gallery is priced on its own (its
 * single price and package deals, see core/pricing.ts); the service fee and tax go on top of
 * the whole order (core/checkout.ts). Photographers are credited their list prices in full.
 */
import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import {
  allocatePhotos,
  computeOrderTotals,
  priceGalleryPhotos,
  type FeeSchedule,
  type OrderTotals,
  type PriceBreakdown,
  type PricedItem,
  type TaxRate,
} from '@lapsnap/core';
import {
  events,
  feeSchedules,
  galleries,
  orderItemPhotos,
  orderItems,
  orders,
  photographerBalanceLedger,
  photographerProfiles,
  photos,
  taxRates,
  type AnyDatabase,
  type GalleryPackage,
} from '@lapsnap/db';
import { enumEq, enumIn } from './db-enums';

/** Provinces and territories, for the tax on an order. */
export const PROVINCES = [
  ['AB', 'Alberta'],
  ['BC', 'British Columbia'],
  ['MB', 'Manitoba'],
  ['NB', 'New Brunswick'],
  ['NL', 'Newfoundland and Labrador'],
  ['NS', 'Nova Scotia'],
  ['NT', 'Northwest Territories'],
  ['NU', 'Nunavut'],
  ['ON', 'Ontario'],
  ['PE', 'Prince Edward Island'],
  ['QC', 'Quebec'],
  ['SK', 'Saskatchewan'],
  ['YT', 'Yukon'],
] as const;
export type Province = (typeof PROVINCES)[number][0];
export const DEFAULT_PROVINCE: Province = 'ON';

export function isProvince(value: unknown): value is Province {
  return PROVINCES.some(([code]) => code === value);
}

export interface CartPhoto {
  id: string;
  thumbKey: string | null;
}

/** One gallery's photos in the cart, priced together. */
export interface CartGroup {
  galleryId: string;
  photographerId: string;
  photographerName: string;
  photographerSlug: string;
  eventName: string;
  eventSlug: string;
  currency: string;
  singlePriceCents: number;
  packages: GalleryPackage[];
  photos: CartPhoto[];
  price: PriceBreakdown;
  items: PricedItem[];
}

export interface CartQuote {
  groups: CartGroup[];
  totals: OrderTotals;
  currency: string;
  province: Province;
  feeScheduleId: string;
  /** Photos in the cart that can't be bought any more (gallery unpublished, photo removed). */
  unavailable: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The fee schedule and tax rates in force on `day` (YYYY-MM-DD). */
async function loadRates(db: AnyDatabase, day: string) {
  const [schedule] = await db
    .select()
    .from(feeSchedules)
    .where(
      and(
        eq(feeSchedules.region, 'default'),
        lte(feeSchedules.effectiveFrom, day),
        or(isNull(feeSchedules.effectiveTo), gt(feeSchedules.effectiveTo, day)),
      ),
    )
    .orderBy(desc(feeSchedules.effectiveFrom), desc(feeSchedules.version))
    .limit(1);
  if (!schedule) throw new Error('No fee schedule in force: run the database migrations');
  const rates = await db
    .select()
    .from(taxRates)
    .where(
      and(
        lte(taxRates.effectiveFrom, day),
        or(isNull(taxRates.effectiveTo), gt(taxRates.effectiveTo, day)),
      ),
    );
  const fees: FeeSchedule = {
    pctBps: schedule.pctBps,
    fixedCents: schedule.fixedCents,
    minFeeCents: schedule.minFeeCents,
  };
  return { scheduleId: schedule.id, fees, rates: rates as TaxRate[] };
}

/** Price the cart. Null when nothing in it can be bought. */
export async function quoteCart(
  db: AnyDatabase,
  photoIds: readonly string[],
  province: Province,
  now = new Date(),
): Promise<CartQuote | null> {
  const ids = [...new Set(photoIds.filter((id) => UUID.test(id)))];
  if (ids.length === 0) return null;
  const rows = await db
    .select({
      id: photos.id,
      thumbKey: photos.thumbKey,
      galleryId: galleries.id,
      photographerId: galleries.photographerId,
      singlePriceCents: galleries.singlePriceCents,
      packages: galleries.packages,
      currency: galleries.currency,
      photographerName: photographerProfiles.displayName,
      photographerSlug: photographerProfiles.slug,
      eventName: events.name,
      eventSlug: events.slug,
    })
    .from(photos)
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(photographerProfiles, eq(photographerProfiles.userId, galleries.photographerId))
    .innerJoin(events, eq(events.id, galleries.eventId))
    .where(
      and(
        inArray(photos.id, ids),
        enumEq(photos.status, 'ready', 'photo_status'),
        enumEq(galleries.state, 'published', 'gallery_state'),
        isNotNull(galleries.publishedAt),
      ),
    );
  if (rows.length === 0) return null;

  // Keep the order the buyer added things in.
  const byId = new Map(rows.map((r) => [r.id, r]));
  const groups = new Map<string, Omit<CartGroup, 'price' | 'items'>>();
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    let group = groups.get(row.galleryId);
    if (!group) {
      group = {
        galleryId: row.galleryId,
        photographerId: row.photographerId,
        photographerName: row.photographerName,
        photographerSlug: row.photographerSlug,
        eventName: row.eventName,
        eventSlug: row.eventSlug,
        currency: row.currency,
        singlePriceCents: row.singlePriceCents,
        packages: row.packages,
        photos: [],
      };
      groups.set(row.galleryId, group);
    }
    group.photos.push({ id: row.id, thumbKey: row.thumbKey });
  }

  const priced: CartGroup[] = [...groups.values()].map((group) => {
    const price = priceGalleryPhotos(group.photos.length, group);
    const items = allocatePhotos(
      group.photos.map((p) => p.id),
      price,
      group.singlePriceCents,
    );
    return { ...group, price, items };
  });
  const currencies = new Set(priced.map((g) => g.currency));
  if (currencies.size > 1) throw new Error('Carts in more than one currency are not supported');

  const { scheduleId, fees, rates } = await loadRates(db, now.toISOString().slice(0, 10));
  const totals = computeOrderTotals(
    priced.map((g) => ({ photographerId: g.photographerId, listPriceCents: g.price.totalCents })),
    { country: 'CA', region: province },
    rates,
    fees,
  );
  return {
    groups: priced,
    totals,
    currency: priced[0]!.currency,
    province,
    feeScheduleId: scheduleId,
    unavailable: ids.filter((id) => !byId.has(id)),
  };
}

export interface CheckoutLine {
  name: string;
  description?: string;
  amountCents: number;
}

/** What the buyer sees on the payment page; adds up to the order total. */
export function checkoutLines(quote: CartQuote, formatCents: (cents: number) => string) {
  const lines: CheckoutLine[] = quote.groups.map((g) => {
    const n = g.photos.length;
    const deals = g.price.packages.map(
      (p) =>
        `${p.times > 1 ? `${p.times} × ` : ''}${p.photoCount} for ${formatCents(p.priceCents)}`,
    );
    return {
      name: `${n} photo${n === 1 ? '' : 's'} by ${g.photographerName}`,
      description: [g.eventName, ...deals].join(' · '),
      amountCents: g.price.totalCents,
    };
  });
  lines.push({ name: 'LapSnap service fee', amountCents: quote.totals.serviceFeeCents });
  for (const tax of quote.totals.taxLines) {
    lines.push({
      name: `${tax.type.toUpperCase()} (${(tax.ratePpm / 10_000).toString()}%)`,
      amountCents: tax.amountCents,
    });
  }
  return lines;
}

/** Record the order, unpaid, before sending the buyer to pay. */
export async function createOrder(
  db: AnyDatabase,
  quote: CartQuote,
  buyerEmail: string,
): Promise<{ id: string; downloadToken: string }> {
  const downloadToken = randomBytes(24).toString('base64url');
  return db.transaction(async (tx) => {
    const [order] = await tx
      .insert(orders)
      .values({
        buyerEmail,
        paymentProvider: 'stripe',
        currency: quote.currency,
        subtotalCents: quote.totals.subtotalCents,
        serviceFeeCents: quote.totals.serviceFeeCents,
        taxCents: quote.totals.taxCents,
        totalCents: quote.totals.totalCents,
        taxBreakdown: quote.totals.taxLines,
        buyerCountry: 'CA',
        buyerRegion: quote.province,
        feeScheduleId: quote.feeScheduleId,
        downloadToken,
      })
      .returning({ id: orders.id });
    for (const group of quote.groups) {
      for (const item of group.items) {
        const [row] = await tx
          .insert(orderItems)
          .values({
            orderId: order!.id,
            kind: item.kind,
            photographerId: group.photographerId,
            galleryId: group.galleryId,
            photoId: item.kind === 'photo' ? item.photoIds[0] : null,
            listPriceCents: item.listPriceCents,
            photographerCreditCents: item.listPriceCents,
          })
          .returning({ id: orderItems.id });
        if (item.photoIds.length > 0) {
          await tx
            .insert(orderItemPhotos)
            .values(item.photoIds.map((photoId) => ({ orderItemId: row!.id, photoId })));
        }
      }
    }
    return { id: order!.id, downloadToken };
  });
}

export async function attachPayment(db: AnyDatabase, orderId: string, providerPaymentId: string) {
  await db.update(orders).set({ providerPaymentId }).where(eq(orders.id, orderId));
}

/** A checkout as the payment provider reports it. */
export interface PaidCheckout {
  id: string;
  paid: boolean;
}

/**
 * Mark the order paid and credit each photographer, once. Safe to call again for the same
 * checkout (webhook retries, the success page and the webhook racing): only the call that moves
 * the order from pending to paid writes the credits, and the ledger's unique (item, entry type)
 * stops any double credit regardless. Returns the order and its download token, or null if
 * unpaid or unknown.
 */
export async function fulfilCheckout(
  db: AnyDatabase,
  checkout: PaidCheckout,
): Promise<{ orderId: string; token: string } | null> {
  if (!checkout.paid) return null;
  return db.transaction(async (tx) => {
    const [paid] = await tx
      .update(orders)
      .set({ status: 'paid', paidAt: new Date() })
      .where(
        and(
          eq(orders.providerPaymentId, checkout.id),
          enumEq(orders.status, 'pending', 'order_status'),
        ),
      )
      .returning({ id: orders.id, currency: orders.currency });
    if (paid) {
      const items = await tx
        .select({
          id: orderItems.id,
          photographerId: orderItems.photographerId,
          creditCents: orderItems.photographerCreditCents,
        })
        .from(orderItems)
        .where(eq(orderItems.orderId, paid.id));
      if (items.length > 0) {
        await tx
          .insert(photographerBalanceLedger)
          .values(
            items.map((item) => ({
              photographerId: item.photographerId,
              entryType: 'sale_credit' as const,
              amountCents: item.creditCents,
              currency: paid.currency,
              orderId: paid.id,
              orderItemId: item.id,
              memo: 'Photo sale',
            })),
          )
          .onConflictDoNothing();
      }
    }
    const [order] = await tx
      .select({ id: orders.id, token: orders.downloadToken, status: orders.status })
      .from(orders)
      .where(eq(orders.providerPaymentId, checkout.id));
    return order && order.status !== 'pending' ? { orderId: order.id, token: order.token } : null;
  });
}

const PAID = ['paid', 'partially_refunded'] as const;

/** "lapsnap-hardwood-cx-2025-1a2b3c4d.jpg": the name a bought original is saved under. */
export function downloadFileName(eventSlug: string, photoId: string, originalKey: string) {
  const ext = /\.(\w{2,5})$/.exec(originalKey)?.[1]?.toLowerCase() ?? 'jpg';
  return `lapsnap-${eventSlug}-${photoId.slice(0, 8)}.${ext}`;
}

/** The order behind a download link, with its photos. Null for an unknown token. */
export async function getOrderDownloads(db: AnyDatabase, token: string) {
  if (!/^[\w-]{20,64}$/.test(token)) return null;
  const [order] = await db
    .select({
      id: orders.id,
      status: orders.status,
      providerPaymentId: orders.providerPaymentId,
      buyerEmail: orders.buyerEmail,
      totalCents: orders.totalCents,
      currency: orders.currency,
      paidAt: orders.paidAt,
    })
    .from(orders)
    .where(eq(orders.downloadToken, token));
  if (!order) return null;
  const items = await db
    .selectDistinct({
      id: photos.id,
      thumbKey: photos.thumbKey,
      originalKey: photos.originalKey,
      bytes: photos.bytes,
      capturedAt: photos.capturedAtCorrected,
      photographerName: photographerProfiles.displayName,
      eventName: events.name,
      eventSlug: events.slug,
    })
    .from(orderItemPhotos)
    .innerJoin(orderItems, eq(orderItems.id, orderItemPhotos.orderItemId))
    .innerJoin(photos, eq(photos.id, orderItemPhotos.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(photographerProfiles, eq(photographerProfiles.userId, galleries.photographerId))
    .innerJoin(events, eq(events.id, galleries.eventId))
    .where(eq(orderItems.orderId, order.id))
    .orderBy(asc(photos.capturedAtCorrected), asc(photos.id));
  return {
    ...order,
    paid: (PAID as readonly string[]).includes(order.status),
    photos: items.map((photo) => ({
      id: photo.id,
      thumbKey: photo.thumbKey,
      photographerName: photo.photographerName,
      eventName: photo.eventName,
      bytes: photo.bytes,
      fileName: downloadFileName(photo.eventSlug, photo.id, photo.originalKey),
    })),
  };
}

/** The original to download, if this paid order includes the photo. */
export async function purchasedOriginal(db: AnyDatabase, token: string, photoId: string) {
  if (!UUID.test(photoId) || !/^[\w-]{20,64}$/.test(token)) return null;
  const [row] = await db
    .select({ key: photos.originalKey, eventSlug: events.slug })
    .from(orderItemPhotos)
    .innerJoin(orderItems, eq(orderItems.id, orderItemPhotos.orderItemId))
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .innerJoin(photos, eq(photos.id, orderItemPhotos.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(events, eq(events.id, galleries.eventId))
    .where(
      and(
        eq(orders.downloadToken, token),
        enumIn(orders.status, [...PAID], 'order_status'),
        eq(orderItemPhotos.photoId, photoId),
      ),
    )
    .limit(1);
  if (!row) return null;
  return { key: row.key, fileName: downloadFileName(row.eventSlug, photoId, row.key) };
}

/** The download token for a checkout, paid or not (the buyer lands on it after paying). */
export async function downloadTokenForPayment(db: AnyDatabase, providerPaymentId: string) {
  const [order] = await db
    .select({ token: orders.downloadToken })
    .from(orders)
    .where(eq(orders.providerPaymentId, providerPaymentId));
  return order?.token ?? null;
}

/**
 * Every original in a paid order, for "Download all" (the buyer's browser fetches and zips
 * them). Null for an unknown token or an unpaid order.
 */
export async function purchasedOriginals(db: AnyDatabase, token: string) {
  if (!/^[\w-]{20,64}$/.test(token)) return null;
  const rows = await db
    .selectDistinct({
      photoId: photos.id,
      key: photos.originalKey,
      eventSlug: events.slug,
      capturedAt: photos.capturedAtCorrected,
    })
    .from(orderItemPhotos)
    .innerJoin(orderItems, eq(orderItems.id, orderItemPhotos.orderItemId))
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .innerJoin(photos, eq(photos.id, orderItemPhotos.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(events, eq(events.id, galleries.eventId))
    .where(and(eq(orders.downloadToken, token), enumIn(orders.status, [...PAID], 'order_status')))
    .orderBy(asc(photos.capturedAtCorrected), asc(photos.id));
  if (rows.length === 0) return null;
  return rows.map((row) => ({
    key: row.key,
    fileName: downloadFileName(row.eventSlug, row.photoId, row.key),
    capturedAt: row.capturedAt,
  }));
}
