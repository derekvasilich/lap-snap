'use client';
import { useState } from 'react';
import { ExternalLink } from '@/components/external-link';

/** The published gallery's public address, to open or copy and share. */
export function PublicLink({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2 rounded-xl border border-zinc-200 bg-white p-4">
      <h2 className="font-bold">Your public gallery</h2>
      <p className="text-sm text-zinc-600">
        Share this link: buyers who come through it see only your photos.
      </p>
      <div className="flex gap-2">
        <ExternalLink
          href={path}
          className="rounded-lg bg-ink px-4 py-2 text-sm font-semibold text-white hover:bg-black"
        >
          View
        </ExternalLink>
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard.writeText(new URL(path, window.location.origin).toString());
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
          className="rounded-lg border border-zinc-300 px-4 py-2 text-sm font-semibold hover:border-ink"
        >
          {copied ? 'Copied ✓' : 'Copy link'}
        </button>
      </div>
    </div>
  );
}
