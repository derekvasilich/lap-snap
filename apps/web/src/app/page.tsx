import Link from 'next/link';
import { EventCard } from '@/components/event-card';
import { SearchBox } from '@/components/search-box';
import { listEvents } from '@/lib/data';
import { getDb } from '@/lib/db';

export default async function HomePage() {
  const recent = await listEvents(getDb(), { limit: 6 });
  return (
    <div className="space-y-12">
      <section className="rounded-2xl bg-ink px-6 py-12 text-white sm:px-10">
        <h1 className="max-w-2xl text-4xl font-black leading-tight sm:text-5xl">
          Your race, lap by lap, <span className="text-brand">in photos.</span>
        </h1>
        <p className="mt-4 max-w-xl text-lg text-zinc-300">
          Every photo is tied to your results: which lap, what position, and the gap at the moment
          the shutter clicked.
        </p>
        <div className="mt-8 max-w-xl">
          <SearchBox placeholder="Plate number or name" />
        </div>
      </section>

      <section>
        <div className="mb-4 flex items-baseline justify-between">
          <h2 className="text-2xl font-bold">Recent events</h2>
          <Link href="/events" className="text-sm font-medium text-brand hover:underline">
            All events →
          </Link>
        </div>
        {recent.length === 0 ? (
          <p className="text-zinc-500">No events yet.</p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {recent.map((event) => (
              <EventCard key={event.slug} event={event} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
