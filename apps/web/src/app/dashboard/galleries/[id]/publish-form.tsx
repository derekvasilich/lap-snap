'use client';

import { useActionState } from 'react';
import { publishAction, type PublishState } from './photo-actions';

export function PublishForm({ galleryId, published }: { galleryId: string; published: boolean }) {
  const [state, action, pending] = useActionState<PublishState, FormData>(publishAction, {});
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="galleryId" value={galleryId} />
      <input type="hidden" name="publish" value={published ? 'false' : 'true'} />
      <button
        type="submit"
        disabled={pending}
        className={`w-full rounded-lg px-5 py-2 font-semibold disabled:opacity-60 ${
          published
            ? 'border border-zinc-300 bg-white text-ink hover:bg-zinc-50'
            : 'bg-brand text-white hover:bg-brand-dark'
        }`}
      >
        {published ? 'Unpublish' : 'Publish gallery'}
      </button>
      <p className="text-xs text-zinc-500">
        {published
          ? 'Racers can find your tagged photos in results and Race Stories.'
          : 'Publishing puts tagged photos in the results and Race Stories.'}
      </p>
      {state.error && (
        <p className="text-sm text-rose-600" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
