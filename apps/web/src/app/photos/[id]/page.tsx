import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AddToCart } from '@/components/cart-buttons';
import { readCart } from '@/lib/cart';
import { getPhoto } from '@/lib/data';
import { getDb } from '@/lib/db';
import { formatEventDate, formatGap, formatPrice, ordinal } from '@/lib/format';
import { mediaUrl } from '@/lib/media';
import { routes } from '@/lib/routes';
import { RemovalForm } from './removal-form';

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const photo = await getPhoto(getDb(), (await params).id);
  if (!photo) return { title: 'Photo' };
  const who = photo.riders.map((r) => r.fullName).join(', ');
  const title = `${who ? `${who} — ` : ''}${photo.eventName}`;
  const first = photo.riders[0];
  const card = first
    ? `/api/share/${photo.id}?${new URLSearchParams({ race: first.raceSlug, bib: first.bib, format: 'post' })}`
    : null;
  return {
    title,
    ...(card && {
      openGraph: { title, images: [{ url: card, width: 1080, height: 1350 }] },
      twitter: { card: 'summary_large_image', images: [card] },
    }),
  };
}

export default async function PhotoPage({ params }: Props) {
  const photo = await getPhoto(getDb(), (await params).id);
  if (!photo) notFound();
  const src = mediaUrl(photo.previewKey);
  const inCart = new Set(await readCart());

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_320px]">
      <div className="overflow-hidden rounded-xl bg-zinc-200">
        {src ? (
          <img src={src} alt="" className="w-full" />
        ) : (
          <div className="flex aspect-[3/2] items-center justify-center text-zinc-500">
            Preview processing
          </div>
        )}
      </div>

      <aside className="space-y-6">
        <div>
          <Link
            href={routes.event(photo.eventSlug)}
            className="text-sm text-zinc-500 hover:text-brand"
          >
            {photo.eventName} · {formatEventDate(photo.startsOn)}
          </Link>
          {photo.riders.length === 0 && <p className="mt-2 text-zinc-600">No riders tagged yet.</p>}
          <ul className="mt-2 space-y-3">
            {photo.riders.map((r) => (
              <li key={`${r.raceSlug}-${r.bib}`}>
                <Link
                  href={routes.rider(photo.eventSlug, r.raceSlug, r.bib)}
                  className="text-lg font-bold hover:text-brand"
                >
                  {r.fullName} <span className="tabular text-zinc-400">#{r.bib}</span>
                </Link>
                <div className="tabular text-sm text-zinc-600">
                  {r.raceName}
                  {r.lapNumber != null &&
                    ` · Lap ${r.lapNumber}${r.expectedLaps ? ` of ${r.expectedLaps}` : ''}`}
                  {r.positionAtCapture != null && ` · ${ordinal(r.positionAtCapture)}`}
                  {r.gapToLeaderMs != null &&
                    (r.gapToLeaderMs === 0 ? ' · Leading' : ` · ${formatGap(r.gapToLeaderMs)}`)}
                </div>
                <Link
                  href={routes.share(photo.id, { race: r.raceSlug, bib: r.bib })}
                  className="mt-1 inline-block text-sm font-semibold text-brand hover:underline"
                >
                  Make a share card →
                </Link>
              </li>
            ))}
          </ul>
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <div className="text-3xl font-black">{formatPrice(photo.priceCents, photo.currency)}</div>
          {photo.packages.length > 0 && (
            <p className="mt-1 text-sm font-semibold text-emerald-700">
              {photo.packages
                .map((p) => `${p.photoCount} for ${formatPrice(p.priceCents, photo.currency)}`)
                .join(' · ')}{' '}
              <span className="font-normal text-zinc-500">
                (any of {photo.photographerName}&apos;s photos from this race)
              </span>
            </p>
          )}
          <p className="mt-1 text-sm text-zinc-500">Full-resolution download, no watermark.</p>
          <div className="mt-4">
            <AddToCart photoIds={[photo.id]} inCart={inCart} label="Add to cart" />
          </div>
        </div>

        <div className="text-sm text-zinc-600">
          <p>
            📷 Photo by{' '}
            <Link
              href={routes.photographer(photo.photographerSlug)}
              className="font-semibold text-ink hover:text-brand"
            >
              {photo.photographerName}
            </Link>
          </p>
          <p className="mt-1">
            Gallery:{' '}
            <Link
              href={routes.gallery(photo.photographerSlug, photo.gallerySlug)}
              className="font-semibold text-ink hover:text-brand"
            >
              {photo.galleryTitle ?? photo.eventName}
            </Link>
          </p>
        </div>
        <RemovalForm photoId={photo.id} />
      </aside>
    </div>
  );
}
