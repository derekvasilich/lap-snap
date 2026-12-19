import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ExternalLink } from '@/components/external-link';
import { SearchBox } from '@/components/search-box';
import { getEvent } from '@/lib/data';
import { getDb } from '@/lib/db';
import { disciplineLabel, formatEventDate, resultsLinkLabel } from '@/lib/format';
import { mediaUrl } from '@/lib/media';
import { routes } from '@/lib/routes';

type Props = { params: Promise<{ event: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const data = await getEvent(getDb(), decodeURIComponent((await params).event));
  return { title: data?.event.name ?? 'Event' };
}

export default async function EventPage({ params }: Props) {
  const slug = decodeURIComponent((await params).event);
  const data = await getEvent(getDb(), slug);
  if (!data) notFound();
  const { event, races, photographers } = data;
  // "Photos by": each photographer once, linked to their first gallery here.
  const byPhotographer = photographers.filter(
    (g, i) => photographers.findIndex((o) => o.photographerSlug === g.photographerSlug) === i,
  );

  return (
    <div className="space-y-8">
      <header>
        <div className="text-sm font-semibold uppercase tracking-wide text-brand">
          {disciplineLabel(event.discipline)}
        </div>
        <h1 className="mt-1 text-3xl font-black">{event.name}</h1>
        <p className="mt-1 text-zinc-600">
          {formatEventDate(event.startsOn)}
          {event.locationName && ` · ${event.locationName}`}
          {event.sourceUrl && (
            <>
              {' · '}
              <ExternalLink href={event.sourceUrl} className="underline hover:text-ink">
                {resultsLinkLabel(event.sourceUrl)}
              </ExternalLink>
            </>
          )}
        </p>
        {photographers.length > 0 && (
          <p className="mt-2 text-sm text-zinc-600">
            Photos by{' '}
            {byPhotographer.map((p, i) => (
              <span key={p.photographerSlug}>
                {i > 0 && ', '}
                <Link
                  href={routes.gallery(p.photographerSlug, p.slug)}
                  className="font-medium text-ink hover:text-brand"
                >
                  {p.photographerName}
                </Link>
              </span>
            ))}
          </p>
        )}
        <div className="mt-6 max-w-lg">
          <SearchBox placeholder="Find yourself: plate # or name" event={event.slug} compact />
        </div>
      </header>

      {photographers.length > 0 && (
        <section>
          <h2 className="mb-3 text-xl font-bold">Galleries</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {photographers.map((g) => {
              const cover = mediaUrl(g.cover?.thumbKey);
              return (
                <Link
                  key={g.id}
                  href={routes.gallery(g.photographerSlug, g.slug)}
                  className="group block overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm hover:border-brand"
                >
                  <div className="aspect-[3/2] overflow-hidden bg-zinc-200">
                    {cover && (
                      <img
                        src={cover}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover transition group-hover:scale-105"
                      />
                    )}
                  </div>
                  <div className="p-3">
                    <div className="font-bold">📷 {g.photographerName}</div>
                    {g.title && <div className="text-sm text-zinc-700">{g.title}</div>}
                    <div className="text-sm text-zinc-500">{g.photoCount} photos</div>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <section>
        <h2 className="mb-3 text-xl font-bold">Races</h2>
        <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-zinc-100 text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                <th className="px-4 py-2">Race</th>
                <th className="hidden px-4 py-2 sm:table-cell">Wave</th>
                <th className="px-4 py-2 text-right">Riders</th>
                <th className="hidden px-4 py-2 text-right sm:table-cell">Laps</th>
                <th className="px-4 py-2 text-right">Photos</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {races.map((race) => (
                <tr key={race.slug} className="hover:bg-zinc-50">
                  <td className="px-4 py-2 font-medium">
                    <Link href={routes.race(event.slug, race.slug)} className="hover:text-brand">
                      {race.name}
                    </Link>
                    {race.status === 'provisional' && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">
                        Provisional
                      </span>
                    )}
                  </td>
                  <td className="hidden px-4 py-2 text-zinc-500 sm:table-cell">
                    {race.wave ?? '—'}
                  </td>
                  <td className="tabular px-4 py-2 text-right">{race.riderCount}</td>
                  <td className="tabular hidden px-4 py-2 text-right sm:table-cell">
                    {race.expectedLaps ?? '—'}
                  </td>
                  <td className="tabular px-4 py-2 text-right font-medium">
                    {race.photoCount > 0 ? (
                      race.photoCount
                    ) : (
                      <span className="text-zinc-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
