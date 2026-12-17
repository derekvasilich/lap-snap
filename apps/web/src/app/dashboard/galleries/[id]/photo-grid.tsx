'use client';

import { useActionState, useTransition } from 'react';
import {
  confirmTagAction,
  deletePhotoAction,
  removeTagAction,
  tagPhotoAction,
  type TagState,
} from './photo-actions';

export interface PhotoCardTag {
  id: string;
  label: string;
  detail: string | null;
  source: string;
  /** auto: public, machine-tagged · possible: needs review · confirmed: by the photographer */
  state: string;
}

const SOURCE_LABELS: Record<string, string> = {
  manual: 'Tagged by you',
  ocr: 'Plate read',
  burst: 'Same burst as a plate read',
  reid: 'Matched by kit',
  timing: 'Matched by timing',
  racer_confirmed: 'Confirmed by the racer',
};

export interface PhotoCardData {
  id: string;
  status: string;
  thumbUrl: string | null;
  filename: string | null;
  capturedAt: string;
  tags: PhotoCardTag[];
}

const STATUS_LABELS: Record<string, string> = {
  uploaded: 'Waiting to process',
  processing: 'Processing…',
  hidden: 'Hidden',
};

function TagForm({ photoId }: { photoId: string }) {
  const [state, action, pending] = useActionState<TagState, FormData>(tagPhotoAction, {});
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="photoId" value={photoId} />
      <div className="flex gap-1">
        <input
          name="bib"
          inputMode="numeric"
          autoComplete="off"
          placeholder="Plate #"
          aria-label="Plate number"
          className="w-full min-w-0 rounded-md border border-zinc-300 px-2 py-1 text-sm placeholder:text-zinc-400"
        />
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-ink px-2 py-1 text-xs font-semibold text-white disabled:opacity-60"
        >
          Tag
        </button>
      </div>
      {state.error && (
        <p className="text-xs text-rose-600" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}

function PhotoCard({ photo }: { photo: PhotoCardData }) {
  const [pending, startTransition] = useTransition();
  return (
    <li
      className={`overflow-hidden rounded-lg border border-zinc-200 bg-white ${pending ? 'opacity-50' : ''}`}
      data-testid="gallery-photo"
    >
      <div className="relative aspect-[3/2] bg-zinc-100">
        {photo.thumbUrl ? (
          <img
            src={photo.thumbUrl}
            alt={photo.filename ?? 'Photo'}
            className="h-full w-full object-cover"
            loading="lazy"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-zinc-500">
            {STATUS_LABELS[photo.status] ?? photo.status}
          </div>
        )}
        <button
          type="button"
          aria-label={`Delete ${photo.filename ?? 'photo'}`}
          onClick={() => {
            if (confirm('Delete this photo?')) startTransition(() => deletePhotoAction(photo.id));
          }}
          className="absolute right-1 top-1 rounded bg-black/60 px-1.5 text-sm text-white hover:bg-black"
        >
          ×
        </button>
      </div>
      <div className="space-y-2 p-2">
        <p className="tabular flex justify-between text-xs text-zinc-500">
          <span>{photo.capturedAt}</span>
          <span className="truncate pl-2">{photo.filename}</span>
        </p>
        {photo.tags.length > 0 && (
          <ul className="space-y-1">
            {photo.tags.map((tag) => (
              <li
                key={tag.id}
                data-state={tag.state}
                className={`flex w-full items-center gap-1 rounded-lg py-1 pl-2 pr-1 text-xs ${
                  tag.state === 'possible'
                    ? 'border border-dashed border-amber-500 bg-amber-50'
                    : 'bg-zinc-100'
                }`}
                title={`${SOURCE_LABELS[tag.source] ?? tag.source}${
                  tag.state === 'possible' ? ' · not public until you confirm' : ''
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">
                    {tag.state === 'possible' && '? '}
                    {tag.label}
                  </span>
                  {tag.detail && <span className="block text-zinc-500">{tag.detail}</span>}
                </span>
                {tag.state !== 'confirmed' && (
                  <button
                    type="button"
                    aria-label={`Confirm ${tag.label}`}
                    onClick={() => startTransition(() => confirmTagAction(tag.id))}
                    className="px-1 text-zinc-400 hover:text-emerald-600"
                  >
                    ✓
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${tag.label}`}
                  onClick={() => startTransition(() => removeTagAction(tag.id))}
                  className="px-1 text-zinc-400 hover:text-rose-600"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <TagForm photoId={photo.id} />
      </div>
    </li>
  );
}

export function PhotoGrid({ photos }: { photos: PhotoCardData[] }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
      {photos.map((photo) => (
        <PhotoCard key={photo.id} photo={photo} />
      ))}
    </ul>
  );
}
