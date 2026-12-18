/** Team names from race results, for filtering a race by team. */

/** A team's URL key: case, accents and punctuation ignored ("Bateman's Bike Co" →
 * "batemans-bike-co"). Empty for no team. */
export function teamSlug(team: string | null | undefined): string {
  return (team ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export interface TeamOption {
  slug: string;
  /** The name as most riders wrote it. */
  label: string;
  riders: number;
}

/** The teams in a race, by name, with how many riders each has. */
export function teamOptions(riders: { team: string | null }[]): TeamOption[] {
  const byTeam = new Map<string, Map<string, number>>();
  for (const { team } of riders) {
    const slug = teamSlug(team);
    if (!slug) continue;
    const names = byTeam.get(slug) ?? new Map<string, number>();
    const name = team!.trim();
    names.set(name, (names.get(name) ?? 0) + 1);
    byTeam.set(slug, names);
  }
  return [...byTeam]
    .map(([slug, names]) => {
      const sorted = [...names].sort((a, b) => b[1] - a[1]);
      return { slug, label: sorted[0]![0], riders: sorted.reduce((n, [, c]) => n + c, 0) };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}
