import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CANADA_TAX_RATES } from '@lapsnap/core';
import {
  galleries,
  orderItemPhotos,
  orderItems,
  orders,
  photographerBalanceLedger,
  photos,
  taxRates,
  type AnyDatabase,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { seedDemo } from '../test/seed';
import {
  attachPayment,
  checkoutLines,
  createOrder,
  downloadTokenForPayment,
  fulfilCheckout,
  getOrderDownloads,
  purchasedOriginal,
  purchasedOriginals,
  quoteCart,
} from './checkout';
import type { EmailMessage, Mailer } from './email/mailer';
import { LINKS_RESEND_INTERVAL_MS, resendOrderLinks, sendOrderConfirmation } from './order-emails';

let testDb: TestDatabase;
let db: AnyDatabase;
let galleryId: string;
let photoIds: string[];
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
  await seedDemo(db);
  const [gallery] = await db.select({ id: galleries.id }).from(galleries).limit(1);
  galleryId = gallery!.id;
  // $12 each, or 5 for $45.
  await db
    .update(galleries)
    .set({ singlePriceCents: 1200, packages: [{ photoCount: 5, priceCents: 4500 }] })
    .where(eq(galleries.id, galleryId));
  const rows = await db
    .select({ id: photos.id })
    .from(photos)
    .where(eq(photos.galleryId, galleryId))
    .orderBy(asc(photos.id))
    .limit(8);
  photoIds = rows.map((r) => r.id);
}, 120_000);

afterAll(async () => {
  await testDb?.stop();
});

describe('checkout', () => {
  it('seeds tax rates that match the core tax table', async () => {
    const rows = await db.select().from(taxRates);
    const key = (r: { region: string; type: string; ratePpm: number; verified: boolean }) =>
      `${r.region}:${r.type}:${r.ratePpm}:${r.verified}`;
    expect(rows.map(key).sort()).toEqual(CANADA_TAX_RATES.map(key).sort());
  });

  it('prices 4 photos at the package price, with the fee and Ontario HST on top', async () => {
    const quote = (await quoteCart(db, photoIds.slice(0, 4), 'ON'))!;
    expect(quote.groups).toHaveLength(1);
    expect(quote.groups[0]!.price).toMatchObject({ totalCents: 4500, freeToAdd: 1 });
    // $45 + (8% of $45 = $3.60 + $0.99) = $49.59, HST 13% = $6.45, total $56.04.
    expect(quote.totals).toMatchObject({
      subtotalCents: 4500,
      serviceFeeCents: 459,
      taxCents: 645,
      totalCents: 5604,
    });
    const lines = checkoutLines(quote, dollars);
    expect(lines.reduce((sum, l) => sum + l.amountCents, 0)).toBe(quote.totals.totalCents);
    expect(lines[0]).toMatchObject({ name: '4 photos by Demo Photographer', amountCents: 4500 });
    expect(lines[0]!.description).toContain('5 for $45.00');
  });

  it('charges only GST in Alberta, and skips junk or unknown ids', async () => {
    const quote = (await quoteCart(
      db,
      [photoIds[0]!, 'not-an-id', '00000000-0000-4000-8000-000000000000', photoIds[0]!],
      'AB',
    ))!;
    expect(quote.groups[0]!.photos).toHaveLength(1);
    expect(quote.unavailable).toEqual(['00000000-0000-4000-8000-000000000000']);
    expect(quote.totals.taxLines).toEqual([{ type: 'gst', ratePpm: 50_000, amountCents: 70 }]);
    expect(await quoteCart(db, [], 'ON')).toBeNull();
    expect(await quoteCart(db, ['nope'], 'ON')).toBeNull();
  });

  it('leaves out photos from unpublished galleries', async () => {
    await db.update(galleries).set({ state: 'draft' }).where(eq(galleries.id, galleryId));
    expect(await quoteCart(db, photoIds.slice(0, 2), 'ON')).toBeNull();
    await db.update(galleries).set({ state: 'published' }).where(eq(galleries.id, galleryId));
  });

  it('records the order, credits the photographer once, and opens the downloads', async () => {
    const quote = (await quoteCart(db, photoIds.slice(0, 7), 'ON'))!;
    const order = await createOrder(db, quote, 'racer@example.com');
    const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    expect(items.map((i) => [i.kind, i.listPriceCents]).sort()).toEqual([
      ['package', 4500],
      ['photo', 1200],
      ['photo', 1200],
    ]);
    const covered = await db
      .select({ photoId: orderItemPhotos.photoId })
      .from(orderItemPhotos)
      .innerJoin(orderItems, eq(orderItems.id, orderItemPhotos.orderItemId))
      .where(eq(orderItems.orderId, order.id));
    expect(covered.map((c) => c.photoId).sort()).toEqual(photoIds.slice(0, 7).sort());

    // Not paid yet: no downloads.
    expect(await purchasedOriginals(db, order.downloadToken)).toBeNull();
    await attachPayment(db, order.id, 'cs_test_order1');
    expect(await downloadTokenForPayment(db, 'cs_test_order1')).toBe(order.downloadToken);
    expect(await fulfilCheckout(db, { id: 'cs_test_order1', paid: false })).toBeNull();
    expect((await getOrderDownloads(db, order.downloadToken))!.paid).toBe(false);
    expect(await purchasedOriginal(db, order.downloadToken, photoIds[0]!)).toBeNull();

    // Paid: the success page and the webhook both fulfil; credits land once.
    const [a, b] = await Promise.all([
      fulfilCheckout(db, { id: 'cs_test_order1', paid: true }),
      fulfilCheckout(db, { id: 'cs_test_order1', paid: true }),
    ]);
    const fulfilled = { orderId: order.id, token: order.downloadToken };
    expect(a).toEqual(fulfilled);
    expect(b).toEqual(fulfilled);
    expect(await fulfilCheckout(db, { id: 'cs_test_order1', paid: true })).toEqual(fulfilled);
    const credits = await db
      .select()
      .from(photographerBalanceLedger)
      .where(eq(photographerBalanceLedger.orderId, order.id));
    expect(credits.reduce((sum, c) => sum + c.amountCents, 0)).toBe(4500 + 2 * 1200);
    expect(credits).toHaveLength(3);
    const [paid] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(paid).toMatchObject({ status: 'paid', totalCents: quote.totals.totalCents });

    const downloads = (await getOrderDownloads(db, order.downloadToken))!;
    expect(downloads.paid).toBe(true);
    expect(downloads.photos).toHaveLength(7);
    const original = await purchasedOriginal(db, order.downloadToken, photoIds[0]!);
    expect(original!.fileName).toMatch(/^lapsnap-2025-hardwood-cross-o-cup-p-b-trek-\w{8}\.\w+$/);
    expect(downloads.photos.map((p) => p.fileName)).toContain(original!.fileName);

    // "Download all": every bought original, oldest first, named like single downloads.
    const all = (await purchasedOriginals(db, order.downloadToken))!;
    expect(all).toHaveLength(7);
    expect(all.map((f) => f.fileName).sort()).toEqual(
      downloads.photos.map((p) => p.fileName).sort(),
    );
    const taken = all.map((f) => f.capturedAt?.getTime() ?? 0);
    expect(taken).toEqual([...taken].sort((x, y) => x - y));
  });

  it('never opens a download without the right token and a bought photo', async () => {
    expect(await getOrderDownloads(db, 'short')).toBeNull();
    expect(await getOrderDownloads(db, 'x'.repeat(32))).toBeNull();
    const [order] = await db.select().from(orders).where(eq(orders.status, 'paid'));
    expect(await purchasedOriginal(db, order!.downloadToken, photoIds[7]!)).toBeNull();
    expect(await purchasedOriginal(db, 'x'.repeat(32), photoIds[0]!)).toBeNull();
    expect(await purchasedOriginal(db, order!.downloadToken, 'not-a-uuid')).toBeNull();
    expect(await fulfilCheckout(db, { id: 'cs_unknown', paid: true })).toBeNull();
    expect(await purchasedOriginals(db, 'x'.repeat(32))).toBeNull();
    expect(await purchasedOriginals(db, 'bad')).toBeNull();
  });
});

describe('buyer emails', () => {
  const urls = { appUrl: 'https://lapsnap.example' };
  const sent: EmailMessage[] = [];
  const mailer: Mailer = { send: async (m) => void sent.push(m) };

  async function paidOrder(email: string, photoCount: number, payment: string) {
    const quote = (await quoteCart(db, photoIds.slice(0, photoCount), 'ON'))!;
    const order = await createOrder(db, quote, email);
    await attachPayment(db, order.id, payment);
    await fulfilCheckout(db, { id: payment, paid: true });
    return order;
  }

  it('sends the confirmation once, with the download link', async () => {
    sent.length = 0;
    const order = await paidOrder('emails@example.com', 3, 'cs_test_email1');
    expect(await sendOrderConfirmation(db, mailer, order.id, urls)).toBe(true);
    expect(await sendOrderConfirmation(db, mailer, order.id, urls)).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'emails@example.com' });
    expect(sent[0]!.text).toContain(`https://lapsnap.example/downloads/${order.downloadToken}`);
    expect(sent[0]!.text).toContain('3 photos by Demo Photographer');
  });

  it('tries again later when sending fails, and never emails unpaid orders', async () => {
    const order = await paidOrder('flaky@example.com', 1, 'cs_test_email2');
    const broken: Mailer = { send: async () => Promise.reject(new Error('SES down')) };
    await expect(sendOrderConfirmation(db, broken, order.id, urls)).rejects.toThrow('SES down');
    expect(await sendOrderConfirmation(db, mailer, order.id, urls)).toBe(true);

    const quote = (await quoteCart(db, photoIds.slice(0, 1), 'ON'))!;
    const unpaid = await createOrder(db, quote, 'unpaid@example.com');
    expect(await sendOrderConfirmation(db, mailer, unpaid.id, urls)).toBe(false);
  });

  it('re-sends every paid link for an address, at most once per interval', async () => {
    sent.length = 0;
    const first = await paidOrder('again@example.com', 2, 'cs_test_email3');
    const second = await paidOrder('again@example.com', 1, 'cs_test_email4');
    const now = new Date();
    // Email addresses match whatever the capitalization.
    expect(await resendOrderLinks(db, mailer, 'Again@Example.com', urls, now)).toBe('sent');
    expect(sent).toHaveLength(1);
    for (const token of [first.downloadToken, second.downloadToken]) {
      expect(sent[0]!.text).toContain(`https://lapsnap.example/downloads/${token}`);
    }
    expect(await resendOrderLinks(db, mailer, 'again@example.com', urls, now)).toBe('too-soon');
    const later = new Date(now.getTime() + LINKS_RESEND_INTERVAL_MS + 1000);
    expect(await resendOrderLinks(db, mailer, 'again@example.com', urls, later)).toBe('sent');
    expect(sent).toHaveLength(2);
    expect(await resendOrderLinks(db, mailer, 'nobody@example.com', urls, later)).toBe('none');
    expect(sent).toHaveLength(2);
  });
});
