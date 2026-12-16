import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getRaceResults } from '@/lib/data';
import { getDb } from '@/lib/db';
import { formatDuration, formatEventDate, formatGap, resultLabel } from '@/lib/format';
import { routes } from '@/lib/routes';

type Props = { params: Promise<{ event: string; race: string }> };

async function load(params: Props['params']) {
  const { event, race } = await params;
  return getRaceResults(getDb(), decodeURIComponent(event), decodeURIComponent(race));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const data = await load(params);
  return { title: data ? `${data.race.name} — ${data.event.name}` : 'Results' };
}

export default async function RaceResultsPage({ params }: Props) {
  const data = await load(params);
  if (!data) notFound();
  const { event, race, riders, leaderLaps } = data;
  const totalPhotos = riders.reduce((sum, r) => sum + r.photoCount, 0);

  return (
    <div className="space-y-6">
      <header>
        <Link href={routes.event(event.slug)} className="text-sm text-zinc-500 hover:text-brand">
          ← {event.name} · {formatEventDate(event.startsOn)}
        </Link>
        <h1 className="mt-1 text-3xl font-black">{race.name}</h1>
        <p className="mt-1 text-zinc-600">
          {race.expectedLaps != null && `${race.expectedLaps} laps · `}
          {riders.filter((r) => r.status !== 'dns').length} riders
          {totalPhotos > 0 && ` · ${totalPhotos} photos`}
          {race.status === 'provisional' && ' · Provisional results'}
        </p>
      </header>

      <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-zinc-100 text-xs uppercase tracking-wide text-zinc-500">
            <tr>
              <th className="px-3 py-2">Result</th>
              <th className="px-3 py-2">Plate</th>
              <th className="px-3 py-2">Rider</th>
              <th className="hidden px-3 py-2 md:table-cell">Team</th>
              <th className="px-3 py-2 text-right">Laps</th>
              <th className="px-3 py-2 text-right">Time</th>
              <th className="hidden px-3 py-2 text-right sm:table-cell">Gap</th>
              <th className="px-3 py-2 text-right">Photos</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {riders.map((r) => {
              const href = routes.rider(event.slug, race.slug, r.bib);
              return (
                <tr key={r.bib} className="hover:bg-zinc-50">
                  <td className="tabular whitespace-nowrap px-3 py-2 font-semibold">
                    {resultLabel({ ...r, leaderLaps })}
                  </td>
                  <td className="tabular px-3 py-2 text-zinc-500">{r.bib}</td>
                  <td className="px-3 py-2 font-medium">
                    <Link href={href} className="hover:text-brand">
                      {r.fullName}
                    </Link>
                  </td>
                  <td className="hidden px-3 py-2 text-zinc-500 md:table-cell">{r.team ?? ''}</td>
                  <td className="tabular px-3 py-2 text-right">{r.lapsCompleted ?? '—'}</td>
                  <td className="tabular px-3 py-2 text-right">{formatDuration(r.totalTimeMs)}</td>
                  <td className="tabular hidden px-3 py-2 text-right text-zinc-500 sm:table-cell">
                    {r.finalPlace === 1 ? '' : formatGap(r.gapToWinnerMs)}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {r.photoCount > 0 ? (
                      <Link
                        href={href}
                        className="tabular inline-block rounded-full bg-brand px-2.5 py-0.5 text-xs font-semibold text-white hover:bg-brand-dark"
                      >
                        📷 {r.photoCount}
                      </Link>
                    ) : (
                      <span className="text-zinc-300">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
