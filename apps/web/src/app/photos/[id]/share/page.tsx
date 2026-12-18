import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AddToCart } from '@/components/cart-buttons';
import { readCart } from '@/lib/cart';
import { purchasedOriginal } from '@/lib/checkout';
import { getPhoto } from '@/lib/data';
import { getDb } from '@/lib/db';
import { mediaUrl } from '@/lib/media';
import { routes } from '@/lib/routes';
import { ShareCardMaker } from './share-card-maker';

// A download token can be in the URL: keep it out of search engines and Referer headers.
export const metadata: Metadata = {
  title: 'Share card',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ race?: string; bib?: string; token?: string }>;
};

/** Make a share card: pick the rider (when several are tagged), then the shape. */
export default async function SharePage({ params, searchParams }: Props) {
  const db = getDb();
  const { id } = await params;
  const photo = await getPhoto(db, id);
  if (!photo) notFound();
  const { race, bib, token } = await searchParams;
  const bought = token ? Boolean(await purchasedOriginal(db, token, photo.id)) : false;
  const rider =
    photo.riders.find((r) => r.raceSlug === race && r.bib === bib) ??
    (photo.riders.length === 1 ? photo.riders[0] : null);

  const back = (
    <Link href={routes.photo(photo.id)} className="text-sm text-zinc-500 hover:text-brand">
      ← Back to the photo
    </Link>
  );

  if (!rider) {
    const thumb = mediaUrl(photo.previewKey);
    return (
      <div className="mx-auto max-w-lg space-y-6">
        {back}
        <h1 className="text-2xl font-black">Who’s the card for?</h1>
        {thumb && <img src={thumb} alt="" className="w-full rounded-xl" />}
        {photo.riders.length === 0 ? (
          <p className="text-zinc-600">Nobody is tagged in this photo yet.</p>
        ) : (
          <ul className="space-y-2">
            {photo.riders.map((r) => (
              <li key={`${r.raceSlug}-${r.bib}`}>
                <Link
                  href={routes.share(
                    photo.id,
                    { race: r.raceSlug, bib: r.bib },
                    bought ? token : null,
                  )}
                  className="block rounded-lg border border-zinc-200 bg-white px-4 py-3 font-semibold hover:border-brand"
                >
                  {r.fullName} <span className="tabular text-zinc-400">#{r.bib}</span>
                  <span className="block text-sm font-normal text-zinc-500">{r.raceName}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  const query = new URLSearchParams({ race: rider.raceSlug, bib: rider.bib });
  if (bought) query.set('token', token!);
  const cardUrl = `/api/share/${photo.id}?${query}`;
  const inCart = new Set(await readCart());

  return (
    <div className="mx-auto max-w-lg space-y-6">
      {back}
      <header>
        <h1 className="text-2xl font-black">Share your race</h1>
        <p className="mt-1 text-zinc-600">
          {rider.fullName} · {rider.raceName} · {photo.eventName}
        </p>
      </header>
      <ShareCardMaker cardUrl={cardUrl} fileName={`lapsnap-${photo.eventSlug}-${rider.bib}`} />
      {bought ? (
        <p className="text-center text-sm text-zinc-500">
          You bought this photo, so your card is clean, with no watermark.
        </p>
      ) : (
        <div className="rounded-xl border border-zinc-200 bg-white p-4 text-sm text-zinc-600">
          <p>
            The card shows the watermark until you buy the photo. Once you have, make your card from
            your download page and it’s clean.
          </p>
          <div className="mt-3">
            <AddToCart photoIds={[photo.id]} inCart={inCart} label="Add photo to cart" />
          </div>
        </div>
      )}
    </div>
  );
}
