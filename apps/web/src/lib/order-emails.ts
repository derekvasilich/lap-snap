/**
 * When buyer emails go out. The confirmation is sent once per order, whichever of the webhook,
 * the return from Stripe or the downloads page notices the payment first. "Lost your link?"
 * re-sends every paid order's link to the buyer's address, at most once every 10 minutes.
 */
import { and, desc, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import {
  events,
  galleries,
  orderItemPhotos,
  orderItems,
  orders,
  photographerProfiles,
  photos,
  type AnyDatabase,
} from '@lapsnap/db';
import type { Mailer } from './email/mailer';
import { orderConfirmationEmail, orderLinksEmail } from './email/templates';
import { mediaUrl } from './media';
import { enumIn } from './db-enums';

export const LINKS_RESEND_INTERVAL_MS = 10 * 60_000;
const PAID = ['paid', 'partially_refunded'] as const;

export interface EmailUrls {
  /** e.g. https://lapsnap.ca (no trailing slash). */
  appUrl: string;
}

const downloadUrl = (urls: EmailUrls, token: string) => `${urls.appUrl}/downloads/${token}`;
const lostLinkUrl = (urls: EmailUrls) => `${urls.appUrl}/downloads`;
const refundPolicyUrl = (urls: EmailUrls) => `${urls.appUrl}/refunds`;

/** Each photo bought in an order, with who took it and where. */
async function orderPhotos(db: AnyDatabase, orderIds: string[]) {
  return db
    .selectDistinct({
      orderId: orderItems.orderId,
      photoId: photos.id,
      thumbKey: photos.thumbKey,
      photographerName: photographerProfiles.displayName,
      eventName: events.name,
    })
    .from(orderItemPhotos)
    .innerJoin(orderItems, eq(orderItems.id, orderItemPhotos.orderItemId))
    .innerJoin(photos, eq(photos.id, orderItemPhotos.photoId))
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(photographerProfiles, eq(photographerProfiles.userId, galleries.photographerId))
    .innerJoin(events, eq(events.id, galleries.eventId))
    .where(inArray(orderItems.orderId, orderIds));
}

/**
 * Send the order confirmation if it hasn't gone out yet. Returns true if this call sent it.
 * If sending fails the claim is released and the error rethrown, so a retry sends it.
 */
export async function sendOrderConfirmation(
  db: AnyDatabase,
  mailer: Mailer,
  orderId: string,
  urls: EmailUrls,
): Promise<boolean> {
  const [order] = await db
    .update(orders)
    .set({ confirmationSentAt: new Date() })
    .where(
      and(
        eq(orders.id, orderId),
        enumIn(orders.status, [...PAID], 'order_status'),
        isNull(orders.confirmationSentAt),
      ),
    )
    .returning();
  if (!order) return false;
  try {
    const bought = await orderPhotos(db, [order.id]);
    const groups = new Map<
      string,
      { photographerName: string; eventName: string; photoCount: number }
    >();
    for (const photo of bought) {
      const key = `${photo.photographerName}\u0000${photo.eventName}`;
      const group = groups.get(key) ?? { ...photo, photoCount: 0 };
      group.photoCount++;
      groups.set(key, group);
    }
    await mailer.send(
      orderConfirmationEmail({
        to: order.buyerEmail,
        downloadUrl: downloadUrl(urls, order.downloadToken),
        lostLinkUrl: lostLinkUrl(urls),
        refundPolicyUrl: refundPolicyUrl(urls),
        currency: order.currency,
        subtotalCents: order.subtotalCents,
        serviceFeeCents: order.serviceFeeCents,
        taxLines: order.taxBreakdown.map((t) => ({
          type: t.type as never,
          ratePpm: t.ratePpm,
          amountCents: t.amountCents,
        })),
        totalCents: order.totalCents,
        groups: [...groups.values()].map(({ photographerName, eventName, photoCount }) => ({
          photographerName,
          eventName,
          photoCount,
        })),
        thumbnails: bought.map((p) => mediaUrl(p.thumbKey)).filter((u): u is string => !!u),
      }),
    );
    return true;
  } catch (err) {
    await db.update(orders).set({ confirmationSentAt: null }).where(eq(orders.id, order.id));
    throw err;
  }
}

/**
 * "Lost your link?": email the download links of every paid order for this address. Says
 * nothing about whether there were any (the caller shows the same message either way).
 * Returns what happened, for tests and logs only.
 */
export async function resendOrderLinks(
  db: AnyDatabase,
  mailer: Mailer,
  email: string,
  urls: EmailUrls,
  now = new Date(),
): Promise<'sent' | 'none' | 'too-soon'> {
  const paid = await db
    .select({
      id: orders.id,
      token: orders.downloadToken,
      paidAt: orders.paidAt,
      linksResentAt: orders.linksResentAt,
    })
    .from(orders)
    .where(and(eq(orders.buyerEmail, email), enumIn(orders.status, [...PAID], 'order_status')))
    .orderBy(desc(orders.paidAt));
  if (paid.length === 0) return 'none';
  const recent = new Date(now.getTime() - LINKS_RESEND_INTERVAL_MS);
  if (paid.some((o) => o.linksResentAt && o.linksResentAt > recent)) return 'too-soon';
  // Claim the send for this address. Every order is stamped together, so a second request
  // racing this one waits on the row locks, then finds them all stamped and gets nothing.
  const claimed = await db
    .update(orders)
    .set({ linksResentAt: now })
    .where(
      and(
        eq(orders.buyerEmail, email),
        enumIn(orders.status, [...PAID], 'order_status'),
        or(isNull(orders.linksResentAt), lte(orders.linksResentAt, recent)),
      ),
    )
    .returning({ id: orders.id });
  if (claimed.length === 0) return 'too-soon';

  const bought = await orderPhotos(
    db,
    paid.map((o) => o.id),
  );
  await mailer.send(
    orderLinksEmail(
      email,
      paid.map((order) => {
        const mine = bought.filter((p) => p.orderId === order.id);
        return {
          paidAt: order.paidAt ?? now,
          eventNames: [...new Set(mine.map((p) => p.eventName))],
          photoCount: mine.length,
          downloadUrl: downloadUrl(urls, order.token),
        };
      }),
    ),
  );
  return 'sent';
}
