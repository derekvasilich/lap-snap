'use client';
import { useTransition } from 'react';
import { setRegionAction } from '@/app/region-actions';
import { RegionOptions } from '@/components/region-options';
import { ALL_REGIONS } from '@/lib/visitor-region';

/** The region whose events come first, in the nav. Detected from where the visitor is. */
export function RegionPicker({ current }: { current: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <select
      aria-label="Your region"
      title="Events from your region come first"
      value={current}
      disabled={pending}
      onChange={(e) => {
        const key = e.target.value;
        startTransition(() => setRegionAction(key));
      }}
      className="max-w-40 shrink-0 truncate rounded-lg border border-zinc-300 bg-white py-1.5 pl-2 pr-7 text-sm font-medium text-zinc-700 outline-none focus:border-brand disabled:opacity-60"
    >
      <option value={ALL_REGIONS}>All regions</option>
      <RegionOptions />
    </select>
  );
}
