import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { describePrices, priceGalleryPhotos } from '@lapsnap/core';
import { readCart } from '@/lib/cart';
import { getDb } from '@/lib/db';
import { formatEventDate, formatPrice } from '@/lib/format';
import { mediaUrl } from '@/lib/media';
import { getPhotographerGallery, type GalleryPhoto } from '@/lib/public-gallery';
import { routes } from '@/lib/routes';
import { GalleryBrowser, type BrowserPhoto, type BrowserSection } from './gallery-browser';

type Props = {
  params: Promise<{ slug: string; gallery: string }>;
  searchParams: Promise<{ q?: string }>;
};

async function load({ params, searchParams }: Props) {
  const { slug, gallery: gallerySlug } = await params;
  const { q } = await searchParams;
  return getPhotographerGallery(
    getDb(),
    decodeURIComponent(slug),
    decodeURIComponent(gallerySlug),
    typeof q === 'string' ? q.slice(0, 60) : '',
  );
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const data = await load(props);
  if (!data) return { title: 'Gallery' };
  const { gallery, cover, photoCount } = data;
  const title = `${gallery.title ?? gallery.eventName} photos by ${gallery.photographerName}`;
  const image = mediaUrl(cover?.previewKey);
  return {
    title,
    description: `${photoCount} photos from ${gallery.eventName}, ${formatEventDate(gallery.startsOn)}. Find yourself by plate number or name.`,
    openGraph: { title, type: 'website', ...(image ? { images: [{ url: image }] } : {}) },
  };
}

export default async function GalleryPage(props: Props) {
  const data = await load(props);
  if (!data) notFound();
  const { gallery, cover, photoCount, sections, search } = data;
  const money = (cents: number) => formatPrice(cents, gallery.currency);
  const coverUrl = mediaUrl(cover?.previewKey ?? cover?.thumbKey);

  const toBrowser = (photo: GalleryPhoto): BrowserPhoto => ({
    id: photo.id,
    thumbUrl: mediaUrl(photo.thumbKey),
    previewUrl: mediaUrl(photo.previewKey),
    width: photo.width,
    height: photo.height,
    riders: photo.riders.map((r) => ({
      label: `#${r.bib} ${r.fullName}`,
      href: routes.rider(gallery.eventSlug, r.raceSlug, r.bib),
    })),
  });
  const shown: BrowserSection[] = search
    ? [
        {
          title: search.photos.length ? `Photos of “${search.query}”` : null,
          detail: null,
          photos: search.photos.map(toBrowser),
        },
      ]
    : sections.map((s) => ({ ...s, photos: s.photos.map(toBrowser) }));

  // The cart, as far as this gallery's deal goes.
  const cartIds = await readCart();
  const galleryIds = new Set(sections.flatMap((s) => s.photos.map((p) => p.id)));
  const fromHere = cartIds.filter((id) => galleryIds.has(id)).length;
  let cartNote: string | null = null;
  if (fromHere > 0) {
    const price = priceGalleryPhotos(fromHere, gallery);
    const nudge =
      price.freeToAdd > 0
        ? ` · add ${price.freeToAdd} more, it's free`
        : price.nextOffer
          ? ` · add ${price.nextOffer.photos} more for just ${money(price.nextOffer.extraCents)}`
          : '';
    cartNote = `${fromHere} photo${fromHere === 1 ? '' : 's'} from ${gallery.photographerName} in your cart (${money(price.totalCents)})${nudge}`;
  }

  return (
    <div className="space-y-6">
      <header className="relative overflow-hidden rounded-2xl bg-ink text-white">
        {coverUrl && (
          <img
            src={coverUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover opacity-50"
          />
        )}
        <div className="relative bg-gradient-to-t from-black/80 via-black/30 to-transparent p-6 pt-24 sm:p-8 sm:pt-32">
          <Link
            href={routes.photographer(gallery.photographerSlug)}
            className="text-sm font-semibold text-zinc-200 hover:text-white"
          >
            📷 {gallery.photographerName}
          </Link>
          <h1 className="mt-1 text-3xl font-black sm:text-4xl">
            {gallery.title ?? gallery.eventName}
          </h1>
          <p className="mt-1 text-zinc-200">
            {gallery.title && (
              <Link href={routes.event(gallery.eventSlug)} className="hover:underline">
                {gallery.eventName} ·{' '}
              </Link>
            )}
            {formatEventDate(gallery.startsOn)}
            {gallery.locationName && ` · ${gallery.locationName}`} · {photoCount} photos
          </p>
          <p className="mt-3 inline-block rounded-lg bg-white/15 px-3 py-1 text-sm font-semibold backdrop-blur">
            {describePrices(gallery, money)}
          </p>
        </div>
      </header>

      <form
        action={routes.gallery(gallery.photographerSlug, gallery.slug)}
        className="flex max-w-lg gap-2"
        role="search"
      >
        <input
          type="search"
          name="q"
          defaultValue={search?.query ?? ''}
          placeholder="Find yourself: plate # or name"
          aria-label="Plate number or name"
          className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
        />
        <button
          type="submit"
          className="rounded-lg bg-ink px-4 py-2 font-semibold text-white hover:bg-black"
        >
          Search
        </button>
      </form>

      {search && (
        <div className="space-y-1 text-sm">
          {search.photos.length === 0 ? (
            <p className="text-zinc-600">
              No tagged photos match “{search.query}” yet. Not every rider is tagged: scroll the
              gallery to find yourself.
            </p>
          ) : (
            search.riders.map((r) => (
              <p key={`${r.raceSlug}/${r.bib}`}>
                <Link
                  href={routes.rider(gallery.eventSlug, r.raceSlug, r.bib)}
                  className="font-semibold text-brand hover:underline"
                >
                  #{r.bib} {r.fullName}: your Race Story, lap by lap →
                </Link>
              </p>
            ))
          )}
          <p>
            <Link
              href={routes.gallery(gallery.photographerSlug, gallery.slug)}
              className="text-zinc-600 underline hover:text-ink"
            >
              Show all {photoCount} photos
            </Link>
          </p>
        </div>
      )}

      {photoCount === 0 ? (
        <p className="text-zinc-500">No photos here yet.</p>
      ) : (
        <GalleryBrowser sections={shown} cartIds={cartIds} cartNote={cartNote} />
      )}
    </div>
  );
}
