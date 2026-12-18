'use client';
import { useActionState } from 'react';
import type { PayoutSchedule } from '@lapsnap/core';
import type { FormState } from '@/lib/schemas';
import { savePayoutSettingsAction } from './actions';

const SCHEDULES: { value: PayoutSchedule; label: string }[] = [
  { value: 'weekly', label: 'Weekly, on Mondays' },
  { value: 'monthly', label: 'Monthly, on the 1st' },
  { value: 'threshold', label: 'As soon as I reach my minimum' },
];

export function PayoutSettingsForm({
  schedule,
  minimum,
}: {
  schedule: PayoutSchedule;
  /** Dollars, e.g. "25.00". */
  minimum: string;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    savePayoutSettingsAction,
    {},
  );
  const value = (key: string, fallback: string) => String(state.values?.[key] ?? fallback);

  return (
    <form action={action} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="font-semibold">Get paid</span>
          <select
            name="schedule"
            defaultValue={value('schedule', schedule)}
            key={value('schedule', schedule)}
            className="mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2"
          >
            {SCHEDULES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="font-semibold">Minimum payout</span>
          <span className="mt-1 flex items-center rounded-lg border border-zinc-300 bg-white px-3">
            <span className="text-zinc-500">$</span>
            <input
              name="minimum"
              inputMode="decimal"
              defaultValue={value('minimum', minimum)}
              key={value('minimum', minimum)}
              className="w-full px-1 py-2 outline-none"
            />
          </span>
          <span className="mt-1 block text-xs text-zinc-500">
            At least $10. Smaller balances wait for the next payout.
          </span>
        </label>
      </div>
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="rounded-lg bg-ink px-4 py-2 text-sm font-semibold text-white hover:bg-black disabled:opacity-60"
        >
          Save
        </button>
        {state.error && <p className="text-sm text-rose-700">{state.error}</p>}
        {state.ok && <p className="text-sm text-emerald-700">{state.ok}</p>}
      </div>
    </form>
  );
}
