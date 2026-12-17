/**
 * Splitting a gallery into sections by wave, using the timing data: each photo goes to the
 * last wave that had started (or was about to) when it was taken. Waves at an event run one
 * after another, so a wave's photos are the ones between its start and the next wave's.
 */

/** Photos taken up to this long before a wave's start belong to it (the start line). */
export const WAVE_LEAD_MS = 15 * 60_000;

export interface WaveWindow {
  label: string;
  detail: string | null;
  startAt: Date;
}

export interface Section<P> {
  /** Null when the event has no wave times: one untitled section. */
  title: string | null;
  detail: string | null;
  photos: P[];
}

export function sectionPhotos<P extends { capturedAt: Date | null }>(
  photos: readonly P[],
  waves: readonly WaveWindow[],
): Section<P>[] {
  // Untimed photos last; the sort is stable, so they keep their order.
  const time = (p: P) => p.capturedAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const byTime = [...photos].sort((a, b) => time(a) - time(b));
  // No wave times, or no capture times (e.g. photos re-saved from social media): one section.
  if (waves.length === 0 || !byTime.some((p) => p.capturedAt)) {
    return byTime.length ? [{ title: null, detail: null, photos: byTime }] : [];
  }

  const ordered = [...waves].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  const before: P[] = [];
  const untimed: P[] = [];
  const perWave = ordered.map(() => [] as P[]);
  for (const photo of byTime) {
    if (!photo.capturedAt) {
      untimed.push(photo);
      continue;
    }
    const taken = photo.capturedAt.getTime();
    let index = -1;
    ordered.forEach((wave, i) => {
      if (wave.startAt.getTime() - WAVE_LEAD_MS <= taken) index = i;
    });
    if (index < 0) before.push(photo);
    else perWave[index]!.push(photo);
  }

  const sections: Section<P>[] = [];
  if (before.length) sections.push({ title: 'Before racing', detail: null, photos: before });
  ordered.forEach((wave, i) => {
    if (perWave[i]!.length) {
      sections.push({ title: wave.label, detail: wave.detail, photos: perWave[i]! });
    }
  });
  if (untimed.length) sections.push({ title: 'More photos', detail: null, photos: untimed });
  return sections;
}
