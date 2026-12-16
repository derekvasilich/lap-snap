import Link from 'next/link';
import type { EventSummary } from '@/lib/data';
import { disciplineLabel, formatEventDate } from '@/lib/format';
import { routes } from '@/lib/routes';

export function EventCard({ event }: { event: EventSummary }) {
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
        {event.locationName && ` · ${event.locationName}`}
      </div>
      <div className="mt-3 text-sm font-medium text-zinc-700">
        {event.photoCount > 0 ? `${event.photoCount.toLocaleString()} photos` : 'Results only'}
      </div>
    </Link>
  );
}
