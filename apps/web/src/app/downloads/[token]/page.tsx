import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { fulfilCheckout, getOrderDownloads } from '@/lib/checkout';
import { getDb } from '@/lib/db';
import { confirmPaidOrderQuietly } from '@/lib/mail';
import { formatMegabytes, formatPrice } from '@/lib/format';
import { mediaUrl } from '@/lib/media';
import { routes } from '@/lib/routes';
import { getStripe, toPaidCheckout } from '@/lib/stripe';
import { DownloadAllButton, SavePhotoButton } from './download-buttons';

// The link is the buyer's key to their photos: keep it out of search engines and Referer headers.
export const metadata: Metadata = {
  title: 'Your photos',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

type Props = { params: Promise<{ token: string }> };
type Order = NonNullable<Awaited<ReturnType<typeof getOrderDownloads>>>;

async function loadOrder(token: string) {
  const db = getDb();
  let order = await getOrderDownloads(db, token);
  if (order && !order.paid && order.providerPaymentId) {
    // Paid on Stripe but the webhook hasn't landed yet: ask Stripe directly.
    const stripe = getStripe();
    const session = stripe && (await stripe.checkout.sessions.retrieve(order.providerPaymentId));
    const paid = session && (await fulfilCheckout(db, toPaidCheckout(session)));
    if (paid) {
      await confirmPaidOrderQuietly(paid.orderId);
      order = await getOrderDownloads(db, token);
    }
  }
  return order;
}

/** "Download all": one zip, built by the buyer's browser. */
function DownloadAll({ order, token, phone }: { order: Order; token: string; phone: boolean }) {
  const bytes = order.photos.reduce((sum, p) => sum + (p.bytes ?? 0), 0);
  const size = bytes > 0 ? ` (${formatMegabytes(bytes)} zip)` : ' (zip)';
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4">
      <DownloadAllButton
        token={token}
        zipName={`lapsnap-photos-${order.id.slice(0, 8)}.zip`}
        label={`Download all ${order.photos.length} photos${size}`}
      />
      {phone && (
        <p className="mt-2 text-xs text-zinc-500">
          Downloads one .zip file, best on a computer. On your phone, use Save to Photos above.
        </p>
      )}
    </div>
  );
}

export default async function DownloadsPage({ params }: Props) {
  const { token } = await params;
  const order = await loadOrder(token);
  if (!order) notFound();

  if (!order.paid) {
    return (
      <div className="mx-auto max-w-lg space-y-3 py-12 text-center">
        <h1 className="text-2xl font-black">Waiting for your payment</h1>
        <p className="text-zinc-600">
          {order.status === 'pending'
            ? "We haven't heard from the bank yet. Refresh this page in a minute."
            : 'This order was refunded, so its downloads are closed.'}
        </p>
      </div>
    );
  }

  const several = order.photos.length > 1;
  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-black">Your photos are ready</h1>
        <p className="text-zinc-600">
          Paid {formatPrice(order.totalCents, order.currency)} · receipt from Stripe to{' '}
          {order.buyerEmail}. We&apos;ve emailed you this page&apos;s link so you can come back for
          them any time.
        </p>
      </header>

      {/* Computers: the zip first. Phones: at the bottom, so it isn't the first thing tapped. */}
      {several && (
        <div className="hidden pointer-fine:block">
          <DownloadAll order={order} token={token} phone={false} />
        </div>
      )}

      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {order.photos.map((photo) => {
          const src = mediaUrl(photo.thumbKey);
          return (
            <li key={photo.id} className="space-y-2">
              <div className="aspect-[3/2] overflow-hidden rounded-lg bg-zinc-200">
                {src && <img src={src} alt="" className="h-full w-full object-cover" />}
              </div>
              <div className="text-xs text-zinc-500">
                📷 {photo.photographerName} · {photo.eventName}
              </div>
              <SavePhotoButton
                href={`/api/downloads/${token}/${photo.id}`}
                fileName={photo.fileName}
              />
              <Link
                href={routes.share(photo.id, null, token)}
                className="block text-center text-sm font-semibold text-brand hover:underline"
              >
                Make a share card
              </Link>
            </li>
          );
        })}
      </ul>

      {several && (
        <div className="pointer-fine:hidden">
          <DownloadAll order={order} token={token} phone />
        </div>
      )}
    </div>
  );
}
