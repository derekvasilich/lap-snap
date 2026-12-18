import Link from 'next/link';
import { EventCard } from '@/components/event-card';
import { SearchBox } from '@/components/search-box';
import { featuredShareCard, listEvents, type EventSummary } from '@/lib/data';
import { getDb } from '@/lib/db';
import { visitorRegion } from '@/lib/region';
import { routes } from '@/lib/routes';

const STEPS = [
  {
    title: 'Search your plate or name',
    body: 'Photographers upload, and LapSnap reads the plates and tags every rider.',
  },
  {
    title: 'Relive your race, lap by lap',
    body: 'Your Race Story puts every photo of you in order, with your position and gap at that moment.',
  },
  {
    title: 'Buy, download and share',
    body: 'Full-size photos with no watermark, plus a share card with your result for Instagram and Strava.',
  },
];

export default async function HomePage() {
  const db = getDb();
  const { region } = await visitorRegion();
  const [near, elsewhere, featured] = await Promise.all([
    region ? listEvents(db, { region, withPhotos: true, limit: 6 }) : Promise.resolve([]),
    listEvents(db, { notRegion: region, withPhotos: true, limit: 6 }),
    featuredShareCard(db),
  ]);
  const sample =
    featured &&
    `/api/share/${featured.photoId}?${new URLSearchParams({ race: featured.race, bib: featured.bib, format: 'post' })}`;

  return (
    <div className="space-y-16">
      <section className="grid items-center gap-10 overflow-hidden rounded-2xl bg-ink px-6 py-12 text-white sm:px-10 lg:grid-cols-[1fr_340px]">
        <div>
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
          <p className="mt-3 text-sm text-zinc-400">
            Or{' '}
            <Link href="/events" className="underline hover:text-white">
              browse events
            </Link>
            .
          </p>
        </div>
        {sample && (
          <img
            src={sample}
            alt="A sample share card: a rider's photo with their result"
            className="mx-auto hidden w-full max-w-[340px] rotate-2 rounded-xl shadow-2xl lg:block"
          />
        )}
      </section>

      <section>
        <h2 className="text-2xl font-bold">How it works</h2>
        <ol className="mt-6 grid gap-6 sm:grid-cols-3">
          {STEPS.map((step, i) => (
            <li key={step.title} className="rounded-xl border border-zinc-200 bg-white p-5">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-brand font-black text-white">
                {i + 1}
              </div>
              <h3 className="mt-3 font-bold">{step.title}</h3>
              <p className="mt-1 text-sm text-zinc-600">{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      {region && (
        <EventSection
          title={`New photos in ${region.name}`}
          events={near}
          empty={`No photos from ${region.name} races yet. Shoot races there? `}
        />
      )}
      {(elsewhere.length > 0 || !region) && (
        <EventSection title={region ? 'Elsewhere' : 'New photos'} events={elsewhere} />
      )}

      <section className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-zinc-200 bg-white p-6 sm:flex-row sm:items-center sm:p-8">
        <div>
          <h2 className="text-xl font-bold">Shoot races?</h2>
          <p className="mt-1 text-zinc-600">
            You set $10, you get $10. LapSnap tags your photos and ties them to the results.
          </p>
        </div>
        <Link
          href={routes.photographers()}
          className="whitespace-nowrap rounded-lg bg-ink px-5 py-3 font-semibold text-white hover:bg-black"
        >
          LapSnap for photographers →
        </Link>
      </section>
    </div>
  );
}

function EventSection({
  title,
  events,
  empty,
}: {
  title: string;
  events: EventSummary[];
  empty?: string;
}) {
  return (
    <section>
      <div className="mb-4 flex items-baseline justify-between">
        <h2 className="text-2xl font-bold">{title}</h2>
        <Link href="/events" className="text-sm font-medium text-brand hover:underline">
          All events →
        </Link>
      </div>
      {events.length === 0 ? (
        <p className="text-zinc-500">
          {empty ?? 'No photos yet.'}
          {empty && (
            <Link href={routes.photographers()} className="text-brand hover:underline">
              Sell them on LapSnap.
            </Link>
          )}
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {events.map((event) => (
            <EventCard key={event.slug} event={event} />
          ))}
        </div>
      )}
    </section>
  );
}
