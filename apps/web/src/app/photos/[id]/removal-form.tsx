'use client';
import { useActionState } from 'react';
import { REMOVAL_REASONS } from '@/lib/removal-reasons';
import { requestRemovalAction, type RemovalState } from './removal-actions';

/** "Request removal": tucked away at the bottom of the photo page. */
export function RemovalForm({ photoId }: { photoId: string }) {
  const [state, action, pending] = useActionState<RemovalState, FormData>(requestRemovalAction, {});
  return (
    <details className="text-sm text-zinc-500">
      <summary className="cursor-pointer hover:text-ink">Request removal</summary>
      {state.ok ? (
        <p role="status" className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900">
          Thanks. We’ll look at it and reply by email.
        </p>
      ) : (
        <form action={action} className="mt-2 space-y-2 rounded-lg border border-zinc-200 p-3">
          <input type="hidden" name="photoId" value={photoId} />
          <label className="block">
            <span className="block font-semibold text-ink">Why should it come down?</span>
            <select
              name="reason"
              required
              defaultValue=""
              className="mt-1 w-full rounded-lg border border-zinc-300 px-2 py-1.5 text-ink"
            >
              <option value="" disabled>
                Pick a reason
              </option>
              {Object.entries(REMOVAL_REASONS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="block font-semibold text-ink">Anything else? (optional)</span>
            <textarea
              name="details"
              rows={2}
              maxLength={1000}
              className="mt-1 w-full rounded-lg border border-zinc-300 px-2 py-1.5 text-ink"
            />
          </label>
          <label className="block">
            <span className="block font-semibold text-ink">Your email</span>
            <input
              name="email"
              type="email"
              required
              autoComplete="email"
              className="mt-1 w-full rounded-lg border border-zinc-300 px-2 py-1.5 text-ink"
            />
          </label>
          <button
            type="submit"
            disabled={pending}
            className="rounded-lg border border-zinc-300 px-3 py-1.5 font-semibold text-ink hover:border-brand hover:text-brand disabled:opacity-60"
          >
            Send request
          </button>
          {state.error && (
            <p role="alert" className="text-rose-600">
              {state.error}
            </p>
          )}
        </form>
      )}
    </details>
  );
}
