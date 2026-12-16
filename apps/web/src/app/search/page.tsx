import type { Metadata } from 'next';
import Link from 'next/link';
import { EventCard } from '@/components/event-card';
import { SearchBox } from '@/components/search-box';
import { listEvents, searchRiders } from '@/lib/data';
import { getDb } from '@/lib/db';
import { formatEventDate, resultLabel } from '@/lib/format';
import { routes } from '@/lib/routes';

export const metadata: Metadata = { title: 'Search' };

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; event?: string }>;
}) {
  const { q = '', event } = await searchParams;
  const db = getDb();
  const [riders, eventHits] = await Promise.all([
    searchRiders(db, q, { eventSlug: event }),
    event || !q.trim() ? Promise.resolve([]) : listEvents(db, { query: q, limit: 6 }),
  ]);

  return (
    <div className="space-y-8">
      <div className="max-w-xl">
        <SearchBox defaultValue={q} event={event} />
        {event && (
          <p className="mt-2 text-sm text-zinc-500">
            Searching one event.{' '}
            <Link href={routes.search(q)} className="text-brand hover:underline">
              Search all events
            </Link>
          </p>
        )}
      </div>

      {q.trim() && riders.length === 0 && eventHits.length === 0 && (
        <p className="text-zinc-600">No riders or events match “{q}”.</p>
      )}

      {riders.length > 0 && (
        <section>
          <h2 className="mb-3 text-xl font-bold">Riders</h2>
          <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 bg-white">
            {riders.map((r) => (
              <li key={`${r.eventSlug}/${r.raceSlug}/${r.bib}`}>
                <Link
                  href={routes.rider(r.eventSlug, r.raceSlug, r.bib)}
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-zinc-50"
                >
                  <span className="tabular w-12 text-zinc-400">#{r.bib}</span>
                  <span className="font-semibold">{r.fullName}</span>
                  <span className="text-sm text-zinc-500">
                    {r.raceName} · {r.eventName} · {formatEventDate(r.startsOn)}
                  </span>
                  <span className="tabular ml-auto text-sm font-medium">
                    {resultLabel(r)}
                    {r.photoCount > 0 && (
                      <span className="ml-3 rounded-full bg-brand px-2 py-0.5 text-xs font-semibold text-white">
                        📷 {r.photoCount}
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {eventHits.length > 0 && (
        <section>
          <h2 className="mb-3 text-xl font-bold">Events</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {eventHits.map((e) => (
              <EventCard key={e.slug} event={e} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
