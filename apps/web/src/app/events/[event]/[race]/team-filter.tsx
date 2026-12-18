'use client';

import { usePathname, useRouter } from 'next/navigation';
import type { TeamOption } from '@/lib/teams';

/** Pick a team to show only its riders (?team=… in the URL, so the view can be shared). */
export function TeamFilter({ teams, current }: { teams: TeamOption[]; current: string }) {
  const router = useRouter();
  const pathname = usePathname();
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-zinc-600">Team</span>
      <select
        value={current}
        onChange={(e) =>
          router.push(e.target.value ? `${pathname}?team=${e.target.value}` : pathname, {
            scroll: false,
          })
        }
        className="max-w-72 rounded-md border border-zinc-300 bg-white px-2 py-1"
      >
        <option value="">All teams</option>
        {teams.map((t) => (
          <option key={t.slug} value={t.slug}>
            {t.label} ({t.riders})
          </option>
        ))}
      </select>
    </label>
  );
}
