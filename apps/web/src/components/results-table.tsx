import Link from 'next/link';
import { formatDuration, formatGap, resultLabel } from '@/lib/format';
import { routes } from '@/lib/routes';
import { teamSlug } from '@/lib/teams';

export interface ResultRow {
  bib: string;
  fullName: string;
  team: string | null;
  status: string;
  finalPlace: number | null;
  totalTimeMs: number | null;
  lapsCompleted: number | null;
  gapToWinnerMs: number | null;
  photoCount: number;
}

/** A race's results table. Team names link to the team's page for the whole event. */
export function ResultsTable({
  eventSlug,
  raceSlug,
  riders,
  leaderLaps,
  showTeam = true,
}: {
  eventSlug: string;
  raceSlug: string;
  riders: ResultRow[];
  leaderLaps: number | null;
  showTeam?: boolean;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white">
      <table className="w-full text-left text-sm">
        <thead className="bg-zinc-100 text-xs uppercase tracking-wide text-zinc-500">
          <tr>
            <th className="px-3 py-2">Result</th>
            <th className="px-3 py-2">Plate</th>
            <th className="px-3 py-2">Rider</th>
            {showTeam && <th className="hidden px-3 py-2 md:table-cell">Team</th>}
            <th className="px-3 py-2 text-right">Laps</th>
            <th className="px-3 py-2 text-right">Time</th>
            <th className="hidden px-3 py-2 text-right sm:table-cell">Gap</th>
            <th className="px-3 py-2 text-right">Photos</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {riders.map((r) => {
            const href = routes.rider(eventSlug, raceSlug, r.bib);
            const team = teamSlug(r.team);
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
                {showTeam && (
                  <td className="hidden px-3 py-2 text-zinc-500 md:table-cell">
                    {team ? (
                      <Link
                        href={routes.team(eventSlug, team)}
                        className="hover:text-brand"
                        title={`${r.team?.trim()} in every race`}
                      >
                        {r.team}
                      </Link>
                    ) : (
                      (r.team ?? '')
                    )}
                  </td>
                )}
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
  );
}
