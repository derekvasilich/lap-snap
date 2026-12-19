'use client';
import { useActionState } from 'react';
import { confirmClaimAction, type ConfirmState } from './actions';

export function ConfirmClaimForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState<ConfirmState, FormData>(confirmClaimAction, {});
  if (state.ok) {
    return (
      <p role="status" className="rounded-lg bg-emerald-50 px-4 py-3 text-emerald-900">
        Thanks! We’ve asked the photographer to check it. Once they do, the photo shows up in your
        Race Story.
      </p>
    );
  }
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="t" value={token} />
      <button
        type="submit"
        disabled={pending}
        className="rounded-lg bg-brand px-6 py-3 font-semibold text-white hover:bg-brand-dark disabled:opacity-60"
      >
        Yes, it’s me
      </button>
      {state.error && (
        <p role="alert" className="text-sm text-rose-600">
          {state.error}
        </p>
      )}
    </form>
  );
}
