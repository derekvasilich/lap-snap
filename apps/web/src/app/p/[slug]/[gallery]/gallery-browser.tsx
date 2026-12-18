'use client';
import Link from 'next/link';
import { useState, useTransition, type CSSProperties } from 'react';
import { addToCartAction } from '@/app/cart/actions';
import { cartForm, PhotoViewer, type ViewerPhoto } from '@/components/photo-viewer';

export interface BrowserPhoto extends ViewerPhoto {
  thumbUrl: string | null;
  width: number | null;
  height: number | null;
}

export interface BrowserSection {
  title: string | null;
  detail: string | null;
  photos: BrowserPhoto[];
}

/** Width over height; 3:2 until the photo's size is known. */
function ratioOf(photo: BrowserPhoto): number {
  return photo.width && photo.height ? photo.width / photo.height : 1.5;
}

/**
 * Every photo in the gallery, by wave. Tap a photo to view it; "Select photos" to add several
 * to the cart at once.
 */
export function GalleryBrowser({
  sections,
  cartIds,
  cartNote,
}: {
  sections: BrowserSection[];
  /** Photo ids in the buyer's cart (any gallery). */
  cartIds: string[];
  /** e.g. "3 in your cart · add 2 more for $8.00", for this gallery. */
  cartNote: string | null;
}) {
  const inCart = new Set(cartIds);
  const all = sections.flatMap((s) => s.photos);
  const [openId, setOpenId] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, startTransition] = useTransition();
  const openIndex = all.findIndex((p) => p.id === openId);

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  function addSelected() {
    const ids = [...selected].filter((id) => !inCart.has(id));
    startTransition(async () => {
      if (ids.length) await addToCartAction(cartForm(ids));
      setSelected(new Set());
      setSelecting(false);
    });
  }

  return (
    <div className="space-y-6 pb-24">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => {
            setSelecting(!selecting);
            setSelected(new Set());
          }}
          className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-semibold hover:border-ink"
        >
          {selecting ? 'Cancel' : 'Select photos'}
        </button>
      </div>

      {sections.map((section, s) => (
        <section key={section.title ?? s} className="space-y-3">
          {section.title && (
            <header>
              <h2 className="text-lg font-bold">{section.title}</h2>
              {section.detail && <p className="text-sm text-zinc-500">{section.detail}</p>}
            </header>
          )}
          {/* Justified rows: each photo keeps its shape (portraits aren't cropped) and grows in
              proportion to its width, so a row's photos share one height. The filler after
              the last photo keeps the final row from stretching. */}
          <ul className="flex flex-wrap gap-2 after:grow-[1000000] after:content-['']">
            {section.photos.map((photo) => {
              const isSelected = selected.has(photo.id);
              return (
                <li
                  key={photo.id}
                  className="relative basis-[calc(var(--ratio)*150px)] sm:basis-[calc(var(--ratio)*220px)]"
                  style={{ '--ratio': ratioOf(photo), flexGrow: ratioOf(photo) } as CSSProperties}
                >
                  <button
                    type="button"
                    onClick={() => (selecting ? toggle(photo.id) : setOpenId(photo.id))}
                    aria-pressed={selecting ? isSelected : undefined}
                    aria-label={selecting ? 'Select photo' : 'View photo'}
                    style={{ aspectRatio: ratioOf(photo) }}
                    className={`block w-full overflow-hidden rounded-lg bg-zinc-200 ${
                      isSelected ? 'ring-4 ring-brand' : ''
                    }`}
                  >
                    {photo.thumbUrl && (
                      <img
                        src={photo.thumbUrl}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    )}
                  </button>
                  {inCart.has(photo.id) && (
                    <span className="pointer-events-none absolute left-1 top-1 rounded-full bg-brand px-2 text-xs font-semibold leading-5 text-white">
                      ✓ In cart
                    </span>
                  )}
                  {selecting && (
                    <span
                      className={`pointer-events-none absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-white text-sm text-white ${
                        isSelected ? 'bg-brand' : 'bg-black/40'
                      }`}
                    >
                      {isSelected && '✓'}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {(selecting || cartNote) && (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-zinc-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
            {selecting ? (
              <>
                <span className="text-sm font-semibold">
                  {selected.size === 0
                    ? 'Tap photos to select them'
                    : `${selected.size} photo${selected.size === 1 ? '' : 's'} selected`}
                </span>
                <button
                  type="button"
                  disabled={selected.size === 0 || pending}
                  onClick={addSelected}
                  className="rounded-lg bg-brand px-5 py-2 font-semibold text-white hover:bg-brand-dark disabled:opacity-50"
                >
                  Add to cart
                </button>
              </>
            ) : (
              <>
                <span className="text-sm">{cartNote}</span>
                <Link
                  href="/cart"
                  className="rounded-lg bg-brand px-5 py-2 font-semibold text-white hover:bg-brand-dark"
                >
                  View cart
                </Link>
              </>
            )}
          </div>
        </div>
      )}

      {openIndex >= 0 && (
        <PhotoViewer
          photos={all}
          index={openIndex}
          inCart={inCart}
          onIndex={(i) => setOpenId(all[i]!.id)}
          onClose={() => setOpenId(null)}
        />
      )}
    </div>
  );
}
