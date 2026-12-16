'use client';
/** Small form building blocks shared by the dashboard forms. */
import type { ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import type { FormState } from '@/lib/schemas';

export const inputClass =
  'w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20';

export function Field({
  label,
  name,
  state,
  hint,
  children,
}: {
  label: string;
  name: string;
  state: FormState;
  hint?: ReactNode;
  children: ReactNode;
}) {
  const error = state.fieldErrors?.[name];
  return (
    <div className="space-y-1">
      <label htmlFor={name} className="block text-sm font-semibold">
        {label}
      </label>
      {children}
      {hint && !error && <p className="text-xs text-zinc-500">{hint}</p>}
      {error && (
        <p className="text-sm text-rose-600" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function Checkbox({
  name,
  label,
  hint,
  defaultChecked,
  state,
}: {
  name: string;
  label: string;
  hint?: string;
  defaultChecked?: boolean;
  state: FormState;
}) {
  const error = state.fieldErrors?.[name];
  return (
    <label className="flex gap-3">
      <input
        type="checkbox"
        name={name}
        defaultChecked={checkedOf(state, name, defaultChecked)}
        className="mt-1 h-4 w-4 accent-brand"
      />
      <span>
        <span className="block text-sm font-semibold">{label}</span>
        {hint && <span className="block text-xs text-zinc-500">{hint}</span>}
        {error && <span className="block text-sm text-rose-600">{error}</span>}
      </span>
    </label>
  );
}

export function FormMessage({ state }: { state: FormState }) {
  if (state.error) {
    return (
      <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert">
        {state.error}
      </p>
    );
  }
  if (state.ok) {
    return (
      <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700" role="status">
        {state.ok}
      </p>
    );
  }
  return null;
}

export function SubmitButton({
  children,
  pendingText,
}: {
  children: ReactNode;
  pendingText?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded-lg bg-brand px-5 py-2 font-semibold text-white hover:bg-brand-dark disabled:opacity-60"
    >
      {pending ? (pendingText ?? 'Saving…') : children}
    </button>
  );
}

/** Value for an input: what was just submitted (after a rejection), else the saved value. */
export function valueOf(
  state: FormState,
  name: string,
  fallback: string | null | undefined,
): string {
  const submitted = state.values?.[name];
  return typeof submitted === 'string' ? submitted : (fallback ?? '');
}

/** Checked state for a checkbox (single, or one value of a checkbox group). */
export function checkedOf(
  state: FormState,
  name: string,
  fallback: boolean | undefined,
  groupValue?: string,
): boolean {
  if (!state.values) return fallback ?? false;
  const submitted = state.values[name];
  if (groupValue !== undefined) return Array.isArray(submitted) && submitted.includes(groupValue);
  return submitted === 'on';
}
