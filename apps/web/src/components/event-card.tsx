import Link from 'next/link';
import { findRegion } from '@lapsnap/core';
import type { EventSummary } from '@/lib/data';
import { disciplineLabel, formatEventDate } from '@/lib/format';
import { routes } from '@/lib/routes';

export function EventCard({ event }: { event: EventSummary }) {
  // Zone4 writes "Barrie, CA-ON"; riders know it as "Barrie, ON".
  const place =
    event.locationName?.replace(/\b(?:CA|US)-([A-Z]{2})\b/, '$1') ??
    findRegion(event.country, event.region)?.name;
  return (
    <Link
      href={routes.event(event.slug)}
      className="block rounded-xl border border-zinc-200 bg-white p-4 shadow-sm transition hover:border-brand hover:shadow"
    >
      <div className="text-xs font-semibold uppercase tracking-wide text-brand">
        {disciplineLabel(event.discipline)}
      </div>
      <div className="mt-1 font-bold leading-snug">{event.name}</div>
      <div className="mt-1 text-sm text-zinc-500">
        {formatEventDate(event.startsOn)}
        {place && ` · ${place}`}
      </div>
      <div className="mt-3 text-sm font-medium text-zinc-700">
        {event.photoCount > 0
          ? `${event.photoCount.toLocaleString()} ${event.photoCount === 1 ? 'photo' : 'photos'}`
          : 'Results only'}
      </div>
    </Link>
  );
}
