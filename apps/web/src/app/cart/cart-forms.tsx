'use client';
import { useActionState } from 'react';
import Link from 'next/link';
import { Field, FormMessage, inputClass, SubmitButton, valueOf } from '@/components/form';
import type { FormState } from '@/lib/schemas';
import { checkoutAction, setProvinceAction } from './actions';

/** Tax depends on the buyer's province; changing it re-prices the cart. */
export function ProvinceSelect({
  province,
  provinces,
}: {
  province: string;
  provinces: readonly (readonly [string, string])[];
}) {
  return (
    <form action={setProvinceAction}>
      <label className="flex items-center justify-between gap-2 text-sm text-zinc-600">
        <span>Your province</span>
        <select
          name="province"
          defaultValue={province}
          onChange={(e) => e.currentTarget.form?.requestSubmit()}
          className="rounded-lg border border-zinc-300 bg-white px-2 py-1 text-sm text-ink"
        >
          {provinces.map(([code, name]) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <noscript>
        <button type="submit" className="mt-1 text-sm text-brand underline">
          Update tax
        </button>
      </noscript>
    </form>
  );
}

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
