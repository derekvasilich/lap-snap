'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

const REFRESH_MS = 3000;

/** "Reading plates: 64 of 135" while the tagger works through new uploads; the page refreshes
 *  itself so tags appear as they're read, and the line goes once every photo is done. */
export function ReadingProgress({ read, of }: { read: number; of: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [router]);
  return (
    <div role="status" className="rounded-xl border border-zinc-200 bg-white p-3 text-sm">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-semibold">
          Reading plates: <span className="tabular">{read}</span> of{' '}
          <span className="tabular">{of}</span>
        </span>
        <span className="text-zinc-500">Tags appear as photos are read</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-100">
        <div
          className="h-full rounded-full bg-brand transition-[width]"
          style={{ width: `${Math.round((100 * read) / Math.max(of, 1))}%` }}
        />
      </div>
    </div>
  );
}
