'use client';

import { useActionState } from 'react';
import { publishAction, type PublishState } from './photo-actions';

/** Where the gallery stands: shown before publishing (it never blocks it). */
export interface PublishChecklist {
  /** Tags LapSnap made public without the photographer looking. */
  unchecked: number;
  /** Photos with riders left to tag or suggestions to check. */
  needTag: number;
  /** Riders in the gallery's waves with no photos. */
  missing: number;
  processing: number;
}

export function PublishForm({
  galleryId,
  published,
  checklist,
}: {
  galleryId: string;
  published: boolean;
  checklist: PublishChecklist;
}) {
  const [state, action, pending] = useActionState<PublishState, FormData>(publishAction, {});
  const items = [
    checklist.processing > 0 && `${checklist.processing} still processing`,
    checklist.needTag > 0 &&
      `${checklist.needTag} photo${checklist.needTag === 1 ? '' : 's'} need a tag (Has / No suggestions)`,
    checklist.unchecked > 0 &&
      `${checklist.unchecked} plate read${checklist.unchecked === 1 ? '' : 's'} not checked (Not checked)`,
    checklist.missing > 0 &&
      `${checklist.missing} rider${checklist.missing === 1 ? '' : 's'} with no photos (below)`,
  ].filter((item): item is string => Boolean(item));
  return (
    <form action={action} className="space-y-2">
      <div className="rounded-lg border border-zinc-200 bg-white p-3 text-sm">
        <p className="font-semibold">
          {items.length === 0
            ? 'Ready: every photo checked and tagged.'
            : published
              ? 'Still to do (riders already see what’s tagged):'
              : 'Before you publish (you can publish now and finish later):'}
        </p>
        {items.length > 0 && (
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-zinc-600">
            {items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </div>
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
