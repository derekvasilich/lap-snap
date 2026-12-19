import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth/session';
import { listEvents } from '@/lib/data';
import { getDb } from '@/lib/db';
import { visitorRegion } from '@/lib/region';
import { disciplineLabel, formatEventDate } from '@/lib/format';
import { getEventForGallery, getProfile, listEventWaves } from '@/lib/photographer';
import { CustomEventForm, GalleryForm, ImportForm, UploadResultsForm } from '../gallery-forms';

export const metadata: Metadata = { title: 'New gallery' };

export default async function NewGalleryPage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string; q?: string }>;
}) {
  const user = await requireUser('/dashboard/galleries/new');
  const db = getDb();
  const profile = await getProfile(db, user.id);
  if (!profile) redirect('/dashboard/profile?welcome=1');
  const { event: eventSlug, q } = await searchParams;

  if (eventSlug) {
    const event = await getEventForGallery(db, eventSlug);
    if (!event) notFound();
    return (
      <div className="max-w-2xl space-y-6">
        <div>
          <Link href="/dashboard/galleries/new" className="text-sm text-zinc-500 hover:text-brand">
            ← Choose a different event
          </Link>
          <h1 className="mt-1 text-3xl font-black">New gallery</h1>
          <p className="mt-1 text-zinc-600">
            <span className="font-semibold text-ink">{event.name}</span> ·{' '}
            {formatEventDate(event.startsOn)}
            {event.locationName && ` · ${event.locationName}`}
          </p>
        </div>
        <GalleryForm
          eventSlug={event.slug}
          accreditation={{
            required: event.mediaAccreditationRequired,
            url: event.mediaAccreditationUrl,
          }}
          waves={await listEventWaves(db, event.id)}
          defaults={{ singlePriceCents: profile.defaultSinglePriceCents ?? 1200 }}
        />
      </div>
    );
  }

  const region = await visitorRegion();
  const found = await listEvents(db, { query: q, limit: 12 });
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-black">New gallery</h1>
        <p className="mt-1 text-zinc-600">Which race did you shoot?</p>
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-bold">1. Find the event</h2>
        <form action="/dashboard/galleries/new" method="get" className="flex max-w-lg gap-2">
          <input
            type="search"
            name="q"
            defaultValue={q}
            placeholder="Event name or place"
            aria-label="Search events"
            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 outline-none focus:border-brand"
          />
          <button
            type="submit"
            className="rounded-lg border border-zinc-300 bg-white px-4 font-medium"
          >
            Search
          </button>
        </form>
        {found.length > 0 ? (
          <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 bg-white">
            {found.map((e) => (
              <li key={e.slug}>
                <Link
                  href={`/dashboard/galleries/new?event=${encodeURIComponent(e.slug)}`}
                  className="flex flex-wrap items-center gap-x-4 px-4 py-3 hover:bg-zinc-50"
                >
                  <span className="font-semibold">{e.name}</span>
                  <span className="text-sm text-zinc-500">
                    {disciplineLabel(e.discipline)} · {formatEventDate(e.startsOn)}
                    {e.locationName && ` · ${e.locationName}`}
                  </span>
                  <span className="ml-auto text-sm font-medium text-brand">Choose →</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-zinc-500">
            {q ? `No events match “${q}”.` : 'No events yet.'}
          </p>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-bold">2. Not listed? Import its results</h2>
        <p className="text-sm text-zinc-600">
          Paste the results link from Zone4, racetiming.ca, Timer Al or a CrossMgr results page.
          Riders, laps and times come in automatically, so your photos can be matched to them.
        </p>
        <ImportForm defaultRegion={region.key === 'all' ? 'CA-ON' : region.key} />
        <details className="rounded-xl border border-zinc-200 bg-white p-4">
          <summary className="cursor-pointer font-semibold">
            Have a results file instead? (Webscorer, Excel, CSV)
          </summary>
          <div className="mt-3 space-y-4">
            <p className="text-sm text-zinc-600">
              On Webscorer, open the results and download them as an Excel file. Other timers’
              exports and spreadsheets work too.
            </p>
            <UploadResultsForm defaultRegion={region.key === 'all' ? 'CA-ON' : region.key} />
          </div>
        </details>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-bold">3. No results at all? Create the event</h2>
        <details className="rounded-xl border border-zinc-200 bg-white p-4">
          <summary className="cursor-pointer font-semibold">Create an event by hand</summary>
          <div className="mt-4">
            <CustomEventForm defaultRegion={region.key === 'all' ? 'CA-ON' : region.key} />
          </div>
        </details>
      </section>
    </div>
  );
}
