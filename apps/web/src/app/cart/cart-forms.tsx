'use client';
import { useActionState } from 'react';
import Link from 'next/link';
import { Field, FormMessage, inputClass, SubmitButton, valueOf } from '@/components/form';
import type { FormState } from '@/lib/schemas';
import { checkoutAction } from './actions';

export function CheckoutForm({ total, enabled }: { total: string; enabled: boolean }) {
  const [state, action] = useActionState<FormState, FormData>(checkoutAction, {});
  return (
    <form action={action} className="space-y-3">
      <FormMessage state={state} />
      <Field label="Email for your download link" name="email" state={state}>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          defaultValue={valueOf(state, 'email', '')}
          className={inputClass}
        />
      </Field>
      {enabled ? (
        <div className="[&>button]:w-full [&>button]:py-3">
          <SubmitButton pendingText="Opening secure checkout…">Pay {total}</SubmitButton>
        </div>
      ) : (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Checkout isn&apos;t switched on yet.
        </p>
      )}
      <p className="text-xs text-zinc-500">
        You&apos;ll pay on Stripe&apos;s secure page. Photographers receive their full price.
        Something wrong with a photo? See our{' '}
        <Link href="/refunds" className="underline hover:text-ink">
          refund policy
        </Link>
        .
      </p>
    </form>
  );
}
