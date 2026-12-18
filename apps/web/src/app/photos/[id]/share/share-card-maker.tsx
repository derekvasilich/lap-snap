'use client';
import { useState } from 'react';
import type { ShareFormat } from '@/lib/share-card';

const FORMATS: { value: ShareFormat; label: string; hint: string }[] = [
  { value: 'story', label: 'Story', hint: '9:16 for Instagram and Strava stories' },
  { value: 'post', label: 'Post', hint: '4:5 for Instagram and Strava posts' },
];

/** Pick a format, see the card, then share it (phones) or save it. */
export function ShareCardMaker({ cardUrl, fileName }: { cardUrl: string; fileName: string }) {
  const [format, setFormat] = useState<ShareFormat>('story');
  const [loaded, setLoaded] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const src = `${cardUrl}&format=${format}`;
  const name = `${fileName}-${format}.jpg`;

  async function share() {
    setSharing(true);
    setError(null);
    try {
      const blob = await (await fetch(src)).blob();
      const file = new File([blob], name, { type: 'image/jpeg' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
      } else {
        // No share sheet (most desktops): save the file instead.
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        a.click();
        URL.revokeObjectURL(a.href);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setError('Couldn’t share the card. Try saving it.');
    } finally {
      setSharing(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-2" role="group" aria-label="Card shape">
        {FORMATS.map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={format === f.value}
            title={f.hint}
            onClick={() => setFormat(f.value)}
            className={`rounded-lg px-4 py-2 text-sm font-semibold ${
              format === f.value
                ? 'bg-ink text-white'
                : 'border border-zinc-300 bg-white text-ink hover:border-ink'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div
        className={`relative mx-auto overflow-hidden rounded-xl bg-zinc-200 shadow-sm ${
          format === 'story' ? 'aspect-[9/16] max-w-xs' : 'aspect-[4/5] max-w-sm'
        }`}
      >
        <img
          key={src}
          src={src}
          alt="Your share card"
          onLoad={() => setLoaded(src)}
          className="h-full w-full object-cover"
        />
        {loaded !== src && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-zinc-500">
            Making your card…
          </div>
        )}
      </div>

      <div className="mx-auto flex max-w-sm flex-col gap-2">
        <button
          type="button"
          onClick={share}
          disabled={sharing}
          className="rounded-lg bg-brand px-5 py-3 font-semibold text-white hover:bg-brand-dark disabled:opacity-60"
        >
          {sharing ? 'Getting your card…' : 'Share'}
        </button>
        <a
          href={`${src}&download=1`}
          download={name}
          className="rounded-lg border border-zinc-300 bg-white px-5 py-3 text-center font-semibold hover:border-ink"
        >
          Save image
        </a>
        {error && <p className="text-sm text-red-700">{error}</p>}
      </div>
    </div>
  );
}
