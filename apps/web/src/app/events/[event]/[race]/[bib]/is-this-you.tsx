'use client';
import { useActionState, useEffect, useState } from 'react';
import Link from 'next/link';
import { claimRiderAction, type ClaimState } from './claim-actions';

export interface UnnamedTile {
  riderId: string;
  photoHref: string;
  teamWord: string | null;
}

/**
 * Riders in this race's photos nobody has named yet. Tap a photo to see (and buy) it; "That's
 * me" emails you a link to confirm (no account), then asks the photographer to tag you, so it
 * shows up in your Race Story.
 */
export function IsThisYou({
  participantId,
  riders,
  total,
  hasPhotos,
}: {
  participantId: string;
  riders: UnnamedTile[];
  total: number;
  hasPhotos: boolean;
}) {
  const [state, action, pending] = useActionState<ClaimState, FormData>(claimRiderAction, {});
  // The rider picked, and the ones already emailed about (kept across claims, like the email).
  const [picked, setPicked] = useState<string | null>(null);
  const [sent, setSent] = useState<Set<string>>(new Set());
  const [email, setEmail] = useState('');
  useEffect(() => {
    if (state.sent && state.riderId) {
      setSent((s) => new Set(s).add(state.riderId!));
      setPicked(null);
    }
  }, [state]);
  return (
    <section className="rounded-xl border border-zinc-200 bg-white p-4" aria-labelledby="unnamed">
      <h2 id="unnamed" className="text-lg font-bold">
        {hasPhotos ? 'Missing a photo? Is this you?' : 'No photos of you yet. Is this you?'}
      </h2>
      <p className="mt-1 text-sm text-zinc-600">
        Riders in photos from your race that nobody has identified yet
        {riders.some((r) => r.teamWord) ? ', your team’s kit first' : ''}. Tap a photo to see it.
      </p>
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
              {sent.has(r.riderId) ? (
                <p className="text-xs font-semibold text-emerald-700">
                  Check your email to confirm
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => setPicked(r.riderId)}
                  aria-pressed={picked === r.riderId}
                  className={`w-full rounded-md border px-2 py-1 text-xs font-semibold hover:border-brand hover:text-brand ${
                    picked === r.riderId ? 'border-brand text-brand' : 'border-zinc-300'
                  }`}
                >
                  That’s me
                </button>
              )}
              {mine && state.error && !picked && (
                <p className="text-xs text-rose-600">{state.error}</p>
              )}
            </li>
          );
        })}
      </ul>
      {picked && (
        <form action={action} className="mt-3 rounded-lg bg-zinc-50 p-3">
          <input type="hidden" name="riderId" value={picked} />
          <input type="hidden" name="participantId" value={participantId} />
          <label htmlFor="claim-email" className="block text-sm font-semibold">
            Your email
          </label>
          <p className="text-xs text-zinc-500">
            We’ll send you a link to confirm it’s you. No account or password.
          </p>
          <div className="mt-2 flex gap-2">
            <input
              id="claim-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-zinc-300 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={pending}
              className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-dark disabled:opacity-60"
            >
              Send link
            </button>
          </div>
          {state.error && state.riderId === picked && (
            <p role="alert" className="mt-2 text-xs text-rose-600">
              {state.error}
            </p>
          )}
        </form>
      )}
      {total > riders.length && (
        <p className="mt-2 text-xs text-zinc-500">
          Showing {riders.length} of {total}. Browse the galleries for the rest.
        </p>
      )}
    </section>
  );
}
