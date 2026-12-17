import { asc, eq } from 'drizzle-orm';
import { races, type AnyDatabase } from '@lapsnap/db';

/** One choice: a start wave with its categories, or a single race when results have no waves. */
export interface WaveOption {
  label: string;
  /** The categories in the wave, when it has more than one. */
  detail: string | null;
  raceIds: string[];
}

export async function listEventWaves(db: AnyDatabase, eventId: string): Promise<WaveOption[]> {
  const rows = await db
    .select({ id: races.id, name: races.name, wave: races.wave })
    .from(races)
    .where(eq(races.eventId, eventId))
    .orderBy(asc(races.sortOrder), asc(races.name));
  const waves = new Map<string, { names: string[]; raceIds: string[] }>();
  const single: WaveOption[] = [];
  for (const r of rows) {
    const wave = r.wave?.trim();
    if (!wave) {
      single.push({ label: r.name, detail: null, raceIds: [r.id] });
      continue;
    }
    const entry = waves.get(wave) ?? { names: [], raceIds: [] };
    entry.names.push(r.name);
    entry.raceIds.push(r.id);
    waves.set(wave, entry);
  }
  const byWave = [...waves.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([label, { names, raceIds }]) => ({
      label,
      detail: [...names].sort((a, b) => a.localeCompare(b)).join(', '),
      raceIds,
    }));
  return [...byWave, ...single];
}
