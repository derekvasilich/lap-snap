'use client';
import { useActionState } from 'react';
import Link from 'next/link';
import { claimRiderAction, type ClaimState } from './claim-actions';

export interface UnnamedTile {
  riderId: string;
  photoHref: string;
  teamWord: string | null;
}

/**
 * Riders in this race's photos nobody has named yet. Tap a photo to see (and buy) it; "That's
 * me" asks the photographer to tag you, so it shows up in your Race Story.
 */
export function IsThisYou({
  participantId,
  riders,
  total,
  signInHref,
  hasPhotos,
}: {
  participantId: string;
  riders: UnnamedTile[];
  total: number;
  signInHref: string;
  hasPhotos: boolean;
}) {
  const [state, action, pending] = useActionState<ClaimState, FormData>(claimRiderAction, {});
  return (
    <section className="rounded-xl border border-zinc-200 bg-white p-4" aria-labelledby="unnamed">
      <h2 id="unnamed" className="text-lg font-bold">
        {hasPhotos ? 'Missing a photo? Is this you?' : 'No photos of you yet. Is this you?'}
      </h2>
      <p className="mt-1 text-sm text-zinc-600">
        Riders in photos from your race that nobody has identified yet
        {riders.some((r) => r.teamWord) ? ', your team’s kit first' : ''}. Tap a photo to see it.
      </p>
      {state.signIn && (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <Link href={signInHref} className="font-semibold underline">
            Sign in
          </Link>{' '}
          to tell the photographer it’s you. You don’t need to sign in to buy the photo.
        </p>
      )}
      <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
        {riders.map((r) => {
          const mine = state.riderId === r.riderId;
          return (
            <li key={r.riderId} className="space-y-1">
              <Link
                href={r.photoHref}
                className="block overflow-hidden rounded-lg bg-zinc-100 hover:ring-2 hover:ring-brand"
              >
                <img
                  src={`/api/riders/${r.riderId}/crop?size=s`}
                  alt="A rider nobody has identified yet"
                  loading="lazy"
                  className="aspect-[2/3] w-full object-cover"
                />
              </Link>
              {r.teamWord && <p className="truncate text-xs text-zinc-500">{r.teamWord} kit</p>}
              {mine && state.ok ? (
                <p className="text-xs font-semibold text-emerald-700">
                  Sent: the photographer will check it
                </p>
              ) : (
                <form action={action}>
                  <input type="hidden" name="riderId" value={r.riderId} />
                  <input type="hidden" name="participantId" value={participantId} />
                  <button
                    type="submit"
                    disabled={pending}
                    className="w-full rounded-md border border-zinc-300 px-2 py-1 text-xs font-semibold hover:border-brand hover:text-brand disabled:opacity-60"
                  >
                    That’s me
                  </button>
                </form>
              )}
              {mine && state.error && <p className="text-xs text-rose-600">{state.error}</p>}
            </li>
          );
        })}
      </ul>
      {total > riders.length && (
        <p className="mt-2 text-xs text-zinc-500">
          Showing {riders.length} of {total}. Browse the galleries for the rest.
        </p>
      )}
    </section>
  );
}
