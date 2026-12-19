import type { Metadata } from 'next';
import Link from 'next/link';
import { findRegion } from '@lapsnap/core';
import { readCart, visitorProvince } from '@/lib/cart';
import { quoteCart, type CartGroup } from '@/lib/checkout';
import { getDb } from '@/lib/db';
import { formatPrice } from '@/lib/format';
import { mediaUrl } from '@/lib/media';
import { routes } from '@/lib/routes';
import { visitorRegion } from '@/lib/region';
import { paymentsEnabled } from '@/lib/stripe';
import { removeFromCartAction } from './actions';
import { CheckoutForm } from './cart-forms';

export const metadata: Metadata = { title: 'Your cart', robots: { index: false } };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the gallery's deal means for this cart: a free photo to add, or the next deal. */
function Nudge({ group }: { group: CartGroup }) {
  const money = (cents: number) => formatPrice(cents, group.currency);
  const more = (
    <Link href={routes.event(group.eventSlug)} className="font-semibold underline">
      {group.eventName}
    </Link>
  );
  if (group.price.freeToAdd > 0) {
    return (
      <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
        Your package has room: add {plural(group.price.freeToAdd, 'more photo')} by{' '}
        {group.photographerName} from {more}, it&apos;s free.
      </p>
    );
  }
  const offer = group.price.nextOffer;
  if (!offer) return null;
  return (
    <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
      Add {plural(offer.photos, 'more photo')} by {group.photographerName} for just{' '}
      {money(offer.extraCents)} ({money(Math.round(offer.extraCents / offer.photos))} each) from{' '}
      {more}.
    </p>
  );
}

function GalleryGroup({ group }: { group: CartGroup }) {
  const money = (cents: number) => formatPrice(cents, group.currency);
  const { price } = group;
  const parts = [
    ...price.packages.map(
      (p) => `${p.times > 1 ? `${p.times} × ` : ''}${p.photoCount} for ${money(p.priceCents)}`,
    ),
    ...(price.singles > 0 ? [`${price.singles} × ${money(group.singlePriceCents)}`] : []),
  ];
  return (
    <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="font-bold">
            Photos by{' '}
            <Link href={routes.photographer(group.photographerSlug)} className="hover:text-brand">
              {group.photographerName}
            </Link>
          </h2>
          <p className="text-sm text-zinc-500">{group.eventName}</p>
        </div>
        <div className="text-right">
          <div className="tabular font-bold">{money(price.totalCents)}</div>
          <div className="text-xs text-zinc-500">{parts.join(' + ')}</div>
          {price.savedCents > 0 && (
            <div className="text-xs font-semibold text-emerald-700">
              You save {money(price.savedCents)}
            </div>
          )}
        </div>
      </header>
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {group.photos.map((photo) => {
          const src = mediaUrl(photo.thumbKey);
          return (
            <li key={photo.id} className="relative">
              <Link
                href={routes.photo(photo.id)}
                className="block aspect-[3/2] overflow-hidden rounded-lg bg-zinc-200"
              >
                {src && <img src={src} alt="" className="h-full w-full object-cover" />}
              </Link>
              <form action={removeFromCartAction} className="absolute right-1 top-1">
                <input type="hidden" name="photoId" value={photo.id} />
                <button
                  type="submit"
                  aria-label="Remove from cart"
                  className="rounded-full bg-black/60 px-2 text-sm leading-6 text-white hover:bg-black"
                >
                  ×
                </button>
              </form>
            </li>
          );
        })}
      </ul>
      <Nudge group={group} />
    </section>
  );
}

export default async function CartPage() {
  const quote = await quoteCart(getDb(), await readCart(), await visitorProvince());
  if (!quote) {
    return (
      <div className="mx-auto max-w-lg space-y-4 py-12 text-center">
        <h1 className="text-2xl font-black">Your cart is empty</h1>
        <p className="text-zinc-600">Find your race, then add the photos you like.</p>
        <Link
          href={routes.events()}
          className="inline-block rounded-lg bg-brand px-5 py-2 font-semibold text-white"
        >
          Find your race
        </Link>
      </div>
    );
  }
  const money = (cents: number) => formatPrice(cents, quote.currency);
  // The nav's region sets the tax; a US state or "All regions" falls back to Ontario.
  const taxFromRegion = (await visitorRegion()).region?.country === 'CA';
  const provinceName = findRegion('CA', quote.province)?.name ?? quote.province;
  const { totals } = quote;
  const count = quote.groups.reduce((n, g) => n + g.photos.length, 0);

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_340px]">
      <div className="space-y-4">
        <h1 className="text-2xl font-black">Your cart · {plural(count, 'photo')}</h1>
        {quote.unavailable.length > 0 && (
          <p className="rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-600">
            {plural(quote.unavailable.length, 'photo')} in your cart{' '}
            {quote.unavailable.length === 1 ? "isn't" : "aren't"} for sale any more and{' '}
            {quote.unavailable.length === 1 ? 'was' : 'were'} left out.
          </p>
        )}
        {quote.groups.map((group) => (
          <GalleryGroup key={group.galleryId} group={group} />
        ))}
      </div>

      <aside className="h-fit space-y-4 rounded-xl border border-zinc-200 bg-white p-4 lg:sticky lg:top-4">
        <dl className="tabular space-y-2 text-sm">
          <div className="flex justify-between">
            <dt>Photos</dt>
            <dd>{money(totals.subtotalCents)}</dd>
          </div>
          <div className="flex justify-between">
            <dt>LapSnap service fee</dt>
            <dd>{money(totals.serviceFeeCents)}</dd>
          </div>
          {totals.taxLines.map((tax) => (
            <div key={tax.type} className="flex justify-between">
              <dt>
                {tax.type.toUpperCase()} ({tax.ratePpm / 10_000}%)
              </dt>
              <dd>{money(tax.amountCents)}</dd>
            </div>
          ))}
          <div className="flex justify-between border-t border-zinc-200 pt-2 text-base font-bold">
            <dt>Total</dt>
            <dd>{money(totals.totalCents)}</dd>
          </div>
        </dl>
        <p className="text-xs text-zinc-500">
          {taxFromRegion
            ? `Tax for ${provinceName}, from your region at the top of the page.`
            : `Tax for ${provinceName}. Live elsewhere in Canada? Pick your province at the top of the page.`}
        </p>
        <CheckoutForm total={money(totals.totalCents)} enabled={paymentsEnabled()} />
      </aside>
    </div>
  );
}
