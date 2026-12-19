import type { Metadata } from 'next';
import { EventCard } from '@/components/event-card';
import { eventYears, listEvents, type EventSummary } from '@/lib/data';
import { getDb } from '@/lib/db';
import { disciplineLabel } from '@/lib/format';
import { visitorRegion } from '@/lib/region';
import { DISCIPLINES } from '@/lib/schemas';
import { EventFilters } from './event-filters';

export const metadata: Metadata = { title: 'Events' };

type Props = {
  searchParams: Promise<{
    q?: string;
    discipline?: string;
    year?: string;
    all?: string;
  }>;
};

const select =
  'rounded-lg border border-zinc-300 bg-white px-2 py-2 text-sm outline-none focus:border-brand';

/** "October 2026" for each month, newest first (events are already newest first). */
function byMonth(list: EventSummary[]) {
  const months = new Map<string, EventSummary[]>();
  for (const event of list) {
    const label = new Date(`${event.startsOn}T12:00:00Z`).toLocaleDateString('en-CA', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    months.set(label, [...(months.get(label) ?? []), event]);
  }
  return [...months];
}

export default async function EventsPage({ searchParams }: Props) {
  const params = await searchParams;
  const db = getDb();
  // The region in the nav is the only region setting; null means every region.
  const { region } = await visitorRegion();
  const year = Number(params.year) || undefined;
  const includeAll = params.all === '1';
  const [list, years] = await Promise.all([
    listEvents(db, {
      query: params.q,
      region,
      discipline: params.discipline,
      year,
      withPhotos: !includeAll,
      limit: 120,
    }),
    eventYears(db),
  ]);

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-black">
        Events{region ? <span className="text-zinc-500"> in {region.name}</span> : ''}
      </h1>
      <EventFilters>
        <input
          type="search"
          name="q"
          defaultValue={params.q}
          placeholder="Event name or place"
          aria-label="Search events"
          className="w-full max-w-xs rounded-lg border border-zinc-300 bg-white px-3 py-2 outline-none focus:border-brand"
        />
        <select
          name="discipline"
          defaultValue={params.discipline ?? ''}
          aria-label="Discipline"
          className={select}
        >
          <option value="">All disciplines</option>
          {DISCIPLINES.map((d) => (
            <option key={d} value={d}>
              {disciplineLabel(d)}
            </option>
          ))}
        </select>
        <select name="year" defaultValue={year ?? ''} aria-label="Year" className={select}>
          <option value="">All years</option>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 px-1 text-sm text-zinc-600">
          <input type="checkbox" name="all" value="1" defaultChecked={includeAll} />
          Include events without photos
        </label>
      </EventFilters>

      {list.length === 0 ? (
        <p className="text-zinc-500">
          No events{includeAll ? '' : ' with photos'} match
          {region ? ` in ${region.name}` : ''}. Try another year
          {includeAll ? '' : ', include events without photos'}, or change your region at the top of
          the page.
        </p>
      ) : (
        byMonth(list).map(([month, events]) => (
          <section key={month}>
            <h2 className="mb-3 text-lg font-bold text-zinc-700">{month}</h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {events.map((event) => (
                <EventCard key={event.slug} event={event} />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
