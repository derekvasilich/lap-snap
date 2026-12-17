import Link from 'next/link';
import { formatGap, ordinal } from '@/lib/format';
import { mediaUrl } from '@/lib/media';
import { routes } from '@/lib/routes';

/** A photo thumbnail with the rider's race situation at that moment. */
export function PhotoTile({
  id,
  thumbKey,
  lapNumber,
  position,
  gapToLeaderMs,
  photographerName,
}: {
  id: string;
  thumbKey: string | null;
  lapNumber: number | null;
  position: number | null;
  gapToLeaderMs: number | null;
  photographerName: string;
}) {
  const src = mediaUrl(thumbKey);
  return (
    <Link
      href={routes.photo(id)}
      data-photo-id={id}
      className="group relative block aspect-[3/2] overflow-hidden rounded-lg bg-zinc-200"
    >
      {src ? (
        <img
          src={src}
          alt=""
          className="h-full w-full object-cover transition group-hover:scale-105"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-zinc-300 to-zinc-400 text-xs font-medium text-zinc-600">
          Preview processing
        </div>
      )}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent p-2 text-xs text-white">
        <div className="font-semibold">
          {lapNumber != null && `Lap ${lapNumber}`}
          {position != null && ` · ${ordinal(position)}`}
          {gapToLeaderMs != null && gapToLeaderMs > 0 && ` · ${formatGap(gapToLeaderMs)}`}
        </div>
        <div className="opacity-80">📷 {photographerName}</div>
      </div>
    </Link>
  );
}
