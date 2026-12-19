import { asc, eq } from 'drizzle-orm';
import { races, type AnyDatabase } from '@lapsnap/db';

/** One choice: a start wave with its categories, or a single race when results have no waves. */
export interface WaveOption {
  label: string;
  /** The categories in the wave, when it has more than one. */
  detail: string | null;
  raceIds: string[];
  /** Minors race in it, or started with it (a mixed start): no kit matching. */
  youth: boolean;
}

export async function listEventWaves(db: AnyDatabase, eventId: string): Promise<WaveOption[]> {
  const rows = await db
    .select({
      id: races.id,
      name: races.name,
      wave: races.wave,
      youth: races.youth,
      startMs: races.actualStartAt,
    })
    .from(races)
    .where(eq(races.eventId, eventId))
    .orderBy(asc(races.sortOrder), asc(races.name));
  // Same rule as the tagger's (_GALLERY_YOUTH_SQL): a youth race, or one sharing its start.
  const youthStarts = new Set(
    rows.filter((r) => r.youth && r.startMs).map((r) => r.startMs!.getTime()),
  );
  const youthWaves = new Set(rows.filter((r) => r.youth && r.wave).map((r) => r.wave!.trim()));
  const isYouth = (r: (typeof rows)[number]) =>
    r.youth || (r.startMs !== null && youthStarts.has(r.startMs.getTime()));
  const waves = new Map<string, { names: string[]; raceIds: string[]; youth: boolean }>();
  const single: WaveOption[] = [];
  for (const r of rows) {
    const wave = r.wave?.trim();
    if (!wave) {
      single.push({ label: r.name, detail: null, raceIds: [r.id], youth: isYouth(r) });
      continue;
    }
    const entry = waves.get(wave) ?? { names: [], raceIds: [], youth: youthWaves.has(wave) };
    entry.names.push(r.name);
    entry.raceIds.push(r.id);
    entry.youth ||= isYouth(r);
    waves.set(wave, entry);
  }
  const byWave = [...waves.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([label, { names, raceIds, youth }]) => ({
      label,
      detail: [...names].sort((a, b) => a.localeCompare(b)).join(', '),
      raceIds,
      youth,
    }));
  return [...byWave, ...single];
}
