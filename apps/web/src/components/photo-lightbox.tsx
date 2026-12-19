'use client';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { PhotoViewer, type ViewerPhoto } from './photo-viewer';

/**
 * Opens photo links inside `children` (any `<a data-photo-id>`, e.g. PhotoTile) in the
 * full-screen viewer instead of navigating, paging through `photos` in order. The links stay
 * real links: new-tab clicks (⌘/Ctrl/middle click) and no-JavaScript visits go to the photo page.
 */
export function PhotoLightbox({
  photos,
  cartIds,
  children,
}: {
  photos: ViewerPhoto[];
  /** Photo ids in the buyer's cart. */
  cartIds: string[];
  children: ReactNode;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const openIndex = photos.findIndex((p) => p.id === openId);

  function onClick(e: MouseEvent<HTMLDivElement>) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    const link = (e.target as Element).closest<HTMLAnchorElement>('a[data-photo-id]');
    const id = link?.dataset.photoId;
    if (!id || !photos.some((p) => p.id === id)) return;
    // Capture phase, before the link's own (client navigation) handler.
    e.preventDefault();
    e.stopPropagation();
    setOpenId(id);
  }

  return (
    <div onClickCapture={onClick}>
      {children}
      {openIndex >= 0 && (
        <PhotoViewer
          photos={photos}
          index={openIndex}
          inCart={new Set(cartIds)}
          onIndex={(i) => setOpenId(photos[i]!.id)}
          onClose={() => setOpenId(null)}
        />
      )}
    </div>
  );
}
