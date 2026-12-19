import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ResultsTable } from '@/components/results-table';
import { getEventTeam } from '@/lib/data';
import { getDb } from '@/lib/db';
import { formatEventDate } from '@/lib/format';
import { routes } from '@/lib/routes';

type Props = { params: Promise<{ event: string; team: string }> };

async function load(params: Props['params']) {
  const { event, team } = await params;
  return getEventTeam(getDb(), decodeURIComponent(event), decodeURIComponent(team));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const data = await load(params);
  return { title: data ? `${data.team.label} — ${data.event.name}` : 'Team' };
}

/** One team's riders in every race (wave) of an event. */
export default async function TeamPage({ params }: Props) {
  const data = await load(params);
  if (!data) notFound();
  const { event, team, races } = data;
  const photos = races.reduce(
    (sum, race) => sum + race.riders.reduce((n, r) => n + r.photoCount, 0),
    0,
  );

  return (
    <div className="space-y-8">
      <header>
        <Link href={routes.event(event.slug)} className="text-sm text-zinc-500 hover:text-brand">
          ← {event.name} · {formatEventDate(event.startsOn)}
        </Link>
        <h1 className="mt-1 text-3xl font-black">{team.label}</h1>
        <p className="mt-1 text-zinc-600">
          {team.riders} {team.riders === 1 ? 'rider' : 'riders'} in {races.length}{' '}
          {races.length === 1 ? 'race' : 'races'}
          {photos > 0 && ` · ${photos} photos`}
        </p>
      </header>

      {races.map((race) => (
        <section key={race.slug}>
          <h2 className="mb-3 text-xl font-bold">
            <Link href={routes.race(event.slug, race.slug)} className="hover:text-brand">
              {race.name}
            </Link>
            {race.status === 'provisional' && (
              <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 align-middle text-xs font-normal text-amber-800">
                Provisional
              </span>
            )}
          </h2>
          <ResultsTable
            eventSlug={event.slug}
            raceSlug={race.slug}
            riders={race.riders}
            leaderLaps={race.leaderLaps}
            showTeam={false}
          />
        </section>
      ))}
    </div>
  );
}
