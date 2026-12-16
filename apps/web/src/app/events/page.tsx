import type { Metadata } from 'next';
import { EventCard } from '@/components/event-card';
import { listEvents } from '@/lib/data';
import { getDb } from '@/lib/db';

export const metadata: Metadata = { title: 'Events' };

export default async function EventsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const list = await listEvents(getDb(), { query: q, limit: 60 });
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-3xl font-black">Events</h1>
        <form action="/events" method="get" className="w-full max-w-sm">
          <input
            type="search"
            name="q"
            defaultValue={q}
            placeholder="Event name or place"
            aria-label="Search events"
            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 outline-none focus:border-brand"
          />
        </form>
      </div>
      {list.length === 0 ? (
        <p className="text-zinc-500">{q ? `No events match “${q}”.` : 'No events yet.'}</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((event) => (
            <EventCard key={event.slug} event={event} />
          ))}
        </div>
      )}
    </div>
  );
}
