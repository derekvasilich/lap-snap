'use client';
import Link from 'next/link';
import { useEffect, useRef, useTransition } from 'react';
import { addToCartAction, removeFromCartAction } from '@/app/cart/actions';

export interface ViewerPhoto {
  id: string;
  previewUrl: string | null;
  /** Who's in it, linked to their Race Story. */
  riders: { label: string; href: string }[];
  /** e.g. "Lap 3 · 5th · 📷 Lauren Daniells". */
  caption?: string | null;
  /** Make a share card of this photo (on a Race Story: for that rider). */
  shareHref?: string;
}

export function cartForm(ids: string[]): FormData {
  const form = new FormData();
  for (const id of ids) form.append('photoId', id);
  return form;
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

/** Full-screen viewer: the watermarked preview, who's in it, and add to cart. */
export function PhotoViewer({
  photos,
  index,
  inCart,
  onIndex,
  onClose,
}: {
  photos: ViewerPhoto[];
  index: number;
  inCart: ReadonlySet<string>;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, startTransition] = useTransition();
  const photo = photos[index]!;
  const added = inCart.has(photo.id);
  const step = (delta: number) => onIndex((index + delta + photos.length) % photos.length);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-label={`Photo ${index + 1} of ${photos.length}`}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
      onKeyDown={(e) => {
        if (isTyping(e.target)) return;
        if (e.key === 'ArrowRight') step(1);
        else if (e.key === 'ArrowLeft') step(-1);
        else return;
        e.preventDefault();
      }}
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-black/95 p-0 text-white backdrop:bg-black/80"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-3 px-3 py-2 text-sm">
          <span className="tabular text-zinc-400">
            {index + 1} / {photos.length}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {photo.riders.map((r, i) => (
              <span key={r.href}>
                {i > 0 && ', '}
                <Link href={r.href} className="font-semibold hover:underline">
                  {r.label}
                </Link>
              </span>
            ))}
            {photo.caption && (
              <span className="text-zinc-400">
                {photo.riders.length > 0 && ' · '}
                {photo.caption}
              </span>
            )}
          </span>
          <button
            type="button"
            aria-label="Close"
            onClick={() => dialog.current?.close()}
            className="rounded px-2 text-xl leading-none text-zinc-300 hover:bg-white/10 hover:text-white"
          >
            ×
          </button>
        </div>
        <div className="relative flex min-h-0 flex-1 items-center justify-center">
          {photo.previewUrl ? (
            <img
              key={photo.id}
              src={photo.previewUrl}
              alt=""
              className="max-h-full max-w-full object-contain"
            />
          ) : (
            <p className="text-zinc-400">Preview processing</p>
          )}
          {photos.length > 1 && (
            <>
              <button
                type="button"
                aria-label="Previous photo"
                onClick={() => step(-1)}
                className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/60 px-3 py-2 text-2xl hover:bg-black"
              >
                ‹
              </button>
              <button
                type="button"
                aria-label="Next photo"
                onClick={() => step(1)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/60 px-3 py-2 text-2xl hover:bg-black"
              >
                ›
              </button>
            </>
          )}
        </div>
        <div className="flex items-center justify-center gap-3 p-3">
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const form = cartForm([photo.id]);
                await (added ? removeFromCartAction(form) : addToCartAction(form));
              })
            }
            className={`rounded-lg px-6 py-3 font-semibold disabled:opacity-60 ${
              added ? 'bg-white text-ink' : 'bg-brand text-white hover:bg-brand-dark'
            }`}
          >
            {added ? '✓ In your cart · Remove' : 'Add to cart'}
          </button>
          {photo.shareHref && (
            <Link href={photo.shareHref} className="text-sm font-semibold text-white underline">
              Share card
            </Link>
          )}
          <Link href={`/photos/${photo.id}`} className="text-sm text-zinc-300 underline">
            Photo details
          </Link>
          {inCart.size > 0 && (
            <Link href="/cart" className="font-semibold text-white underline">
              View cart ({inCart.size})
            </Link>
          )}
        </div>
      </div>
    </dialog>
  );
}
