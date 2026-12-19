'use client';

import { useState, useTransition } from 'react';
import { deleteGalleryAction } from './photo-actions';

/** "Delete gallery", with a confirmation step naming what goes. */
export function DeleteGallery({
  galleryId,
  name,
  photos,
}: {
  galleryId: string;
  name: string;
  photos: number;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="text-sm font-medium text-red-700 hover:underline"
      >
        Delete gallery…
      </button>
    );
  }
  return (
    <div
      role="alertdialog"
      aria-label="Delete gallery"
      className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm"
    >
      <p className="font-bold text-red-900">
        Delete “{name}” and its {photos} photo{photos === 1 ? '' : 's'}?
      </p>
      <p className="mt-1 text-red-900">
        This can’t be undone. Tags and your settings go too. Anyone who bought photos keeps their
        downloads.
      </p>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => startTransition(() => deleteGalleryAction(galleryId))}
          className="rounded-lg bg-red-700 px-4 py-2 font-semibold text-white disabled:opacity-60"
        >
          {pending ? 'Deleting…' : 'Delete gallery'}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setConfirming(false)}
          className="rounded-lg border border-zinc-300 bg-white px-4 py-2 font-medium"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
