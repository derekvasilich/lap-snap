import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getRaceResults } from '@/lib/data';
import { getDb } from '@/lib/db';
import { formatEventDate } from '@/lib/format';
import { routes } from '@/lib/routes';
import { teamOptions, teamSlug } from '@/lib/teams';
import { ResultsTable } from '@/components/results-table';
import { TeamFilter } from './team-filter';

type Props = {
  params: Promise<{ event: string; race: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

async function load(params: Props['params']) {
  const { event, race } = await params;
  return getRaceResults(getDb(), decodeURIComponent(event), decodeURIComponent(race));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const data = await load(params);
  return { title: data ? `${data.race.name} — ${data.event.name}` : 'Results' };
}

export default async function RaceResultsPage({ params, searchParams }: Props) {
  const data = await load(params);
  if (!data) notFound();
  const { event, race, riders: everyone, leaderLaps } = data;
  const teams = teamOptions(everyone);
  const wanted = (await searchParams).team;
  const team = teams.find((t) => t.slug === (typeof wanted === 'string' ? wanted : ''));
  const riders = team ? everyone.filter((r) => teamSlug(r.team) === team.slug) : everyone;
  const totalPhotos = riders.reduce((sum, r) => sum + r.photoCount, 0);
  const raceHref = routes.race(event.slug, race.slug);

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
          {team && ` from ${team.label}`}
          {totalPhotos > 0 && ` · ${totalPhotos} photos`}
          {race.status === 'provisional' && ' · Provisional results'}
        </p>
      </header>

      {teams.length > 1 && (
        <div className="flex flex-wrap items-center gap-3">
          <TeamFilter teams={teams} current={team?.slug ?? ''} />
          {team && (
            <>
              <Link
                href={raceHref}
                scroll={false}
                className="text-sm text-zinc-500 hover:text-brand"
              >
                Show everyone
              </Link>
              <Link
                href={routes.team(event.slug, team.slug)}
                className="text-sm text-zinc-500 hover:text-brand"
              >
                {team.label} in every race →
              </Link>
            </>
          )}
        </div>
      )}

      <ResultsTable
        eventSlug={event.slug}
        raceSlug={race.slug}
        riders={riders}
        leaderLaps={leaderLaps}
      />
    </div>
  );
}
