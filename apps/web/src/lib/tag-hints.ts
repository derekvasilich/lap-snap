/**
 * "Could be" suggestions for the tagging box, and the rider typeahead.
 *
 * The tagger stores what it saw on each rider in a photo (services/tagging): partial plate
 * numbers, text read on their chest (jersey words), and a kit fingerprint. Here that evidence
 * is matched against the riders in the gallery's waves:
 *
 * - **Plate**: a partial read whose digits fit the rider's number, in order ("21" fits 219).
 * - **Jersey**: chest text naming the rider's team in the results ("MIDWEEK" → Midweek
 *   Cycling), or a word seen on the rider's confirmed photos before (riders often race in a
 *   sponsor's kit, not their registered club's).
 * - **Kit**: how much the rider looks like their confirmed photos.
 *
 * Evidence counts per rider in the photo (a "2" on one rider and "MIDWEEK" on another prove
 * nothing together), and each suggestion says why it was made.
 */

export interface RosterRider {
  participantId: string;
  bib: string;
  fullName: string;
  team: string | null;
  raceName: string;
}

/** What the tagger saw on one unidentified rider in a photo. */
export interface FigureEvidence {
  /** OCR text on or near the rider (plate reads and chest text). */
  texts: string[];
  /** Kit similarity to riders with confirmed photos (0..1, centred on the gallery). */
  looks: { participantId: string; similarity: number }[];
}

export interface TagHint {
  rider: RosterRider;
  reasons: string[];
  score: number;
}

// Words in team names that say nothing about the kit, in English and French.
const TEAM_STOP_WORDS = new Set([
  'AND',
  'BIKE',
  'BIKES',
  'CLUB',
  'CYCLE',
  'CYCLES',
  'CYCLING',
  'DIVISION',
  'RACING',
  'TEAM',
  'THE',
  'CYCLISME',
  'CYCLISTE',
  'DES',
  'EQUIPE',
  'LES',
  'VELO',
  'VELOS',
]);

/** Kit similarity worth mentioning, and the score it's worth at 1.0. */
export const MIN_LOOK = 0.3;
const LOOK_WEIGHT = 4;
/** Below this a hint isn't shown (a lone "2" on a plate isn't enough). */
export const MIN_HINT_SCORE = 2;

export function compareBibs(a: string, b: string): number {
  const x = Number.parseInt(a, 10);
  const y = Number.parseInt(b, 10);
  if (Number.isNaN(x) || Number.isNaN(y) || x === y) return a.localeCompare(b);
  return x - y;
}

/** Number-like OCR reads that may be (part of) a plate: "2", "21", "#219". */
export function plateNumbers(texts: string[]): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    for (const token of text.split(/\s+/)) {
      const digits = token.replace(/^#/, '');
      if (/^\d{1,4}$/.test(digits)) out.add(digits);
    }
  }
  return [...out];
}

/** A partial read fits a plate when its digits appear in it, in order. */
export function fitsPlate(read: string, bib: string): boolean {
  let i = 0;
  for (const c of bib.toLowerCase()) if (c === read[i]) i += 1;
  return read.length > 0 && i === read.length;
}

/** Words of 3+ letters, upper case, accents dropped ("Vélo Québec" → VELO, QUEBEC). */
export function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((w) => w.length >= 3);
}

/** The word in ``team`` that the jersey text shows, if any. OCR often runs words together
 * ("WILDIIROCK"), so longer team words may start or sit inside a read word. */
export function teamWordOn(jersey: string[], team: string | null): string | null {
  if (!team) return null;
  for (const w of words(team)) {
    if (TEAM_STOP_WORDS.has(w)) continue;
    const seen = jersey.some(
      (t) => t === w || (w.length >= 4 && t.startsWith(w)) || (w.length >= 5 && t.includes(w)),
    );
    if (seen) return w;
  }
  return null;
}

/** Every run of four letters in a word: "SHIMAN" → SHIM, HIMA, IMAN. */
const grams = (w: string) => Array.from({ length: w.length - 3 }, (_, i) => w.slice(i, i + 4));

/**
 * Words each rider has been seen wearing: chest text on their confirmed photos, keeping only
 * words seen on at most ``maxRiders`` riders (so a sponsor half the field wears says nothing).
 * Reads of the same text come out broken differently each time ("SHIMANR", "SHIMAN", "SHIM"
 * from course tape behind riders), so words sharing four letters in a row count as one.
 */
export function learnWords(
  seen: { participantId: string; texts: string[] }[],
  maxRiders = 3,
): Map<string, Set<string>> {
  const byRider = new Map<string, Set<string>>();
  for (const { participantId, texts } of seen) {
    const set = byRider.get(participantId) ?? new Set<string>();
    for (const w of texts.flatMap(words)) if (w.length >= 4) set.add(w);
    byRider.set(participantId, set);
  }
  const riders = new Map<string, number>();
  for (const set of byRider.values()) {
    for (const g of new Set([...set].flatMap(grams))) riders.set(g, (riders.get(g) ?? 0) + 1);
  }
  for (const set of byRider.values()) {
    for (const w of set) if (grams(w).some((g) => riders.get(g)! > maxRiders)) set.delete(w);
  }
  return byRider;
}

function plateEvidence(numbers: string[], bib: string): [number, string] | null {
  let best: [number, string] | null = null;
  for (const n of numbers) {
    if (!fitsPlate(n, bib)) continue;
    const score = n === bib.toLowerCase() ? 6 : n.length >= 2 ? 3 : 1;
    const reason = n === bib.toLowerCase() ? `plate ${n}` : `"${n}" on plate`;
    if (!best || score > best[0]) best = [score, reason];
  }
  return best;
}

/** Ranked "Could be" suggestions for one photo. ``taken``: riders already tagged (or
 * rejected) in it. */
export function rankHints(
  roster: RosterRider[],
  figures: FigureEvidence[],
  learned: Map<string, Set<string>>,
  taken: Set<string>,
  limit = 5,
): TagHint[] {
  const best = new Map<string, TagHint>();
  for (const figure of figures) {
    const numbers = plateNumbers(figure.texts);
    const jersey = figure.texts.flatMap(words);
    const looks = new Map(figure.looks.map((l) => [l.participantId, l.similarity]));
    for (const rider of roster) {
      if (taken.has(rider.participantId)) continue;
      let score = 0;
      const reasons: string[] = [];
      const plate = plateEvidence(numbers, rider.bib);
      if (plate) {
        score += plate[0];
        reasons.push(plate[1]);
      }
      const teamWord = teamWordOn(jersey, rider.team);
      const known = learned.get(rider.participantId);
      const kitWord = known && jersey.find((w) => known.has(w));
      if (teamWord) {
        score += 2;
        reasons.push(`${teamWord} jersey`);
      } else if (kitWord) {
        score += 2;
        reasons.push(`${kitWord} jersey, like their other photos`);
      }
      const look = looks.get(rider.participantId) ?? 0;
      if (look >= MIN_LOOK) {
        score += look * LOOK_WEIGHT;
        reasons.push('looks like them');
      }
      const current = best.get(rider.participantId);
      if (score >= MIN_HINT_SCORE && (!current || score > current.score)) {
        best.set(rider.participantId, { rider, reasons, score });
      }
    }
  }
  return [...best.values()]
    .sort((a, b) => b.score - a.score || compareBibs(a.rider.bib, b.rider.bib))
    .slice(0, limit);
}

export interface RiderOption {
  rider: RosterRider;
  /** Why it was suggested (hints only). */
  reasons: string[];
}

/**
 * The typeahead: a number shows riders whose plate starts with it; letters search names and
 * teams. An exact plate comes first, then suggestions, then by plate. Suggestions themselves
 * live in the "Could be" strip, so an empty box shows nothing.
 */
export function searchRoster(
  roster: RosterRider[],
  query: string,
  hints: TagHint[],
  taken: Set<string>,
  limit = 8,
): RiderOption[] {
  const q = query.trim().toLowerCase().replace(/^#/, '');
  if (!q) return [];
  const hinted = new Map(hints.map((h, i) => [h.rider.participantId, i]));
  const matches = roster.filter((r) => {
    if (taken.has(r.participantId)) return false;
    if (r.bib.toLowerCase().startsWith(q)) return true;
    if (/^\d/.test(q)) return false;
    return r.fullName.toLowerCase().includes(q) || (r.team ?? '').toLowerCase().includes(q);
  });
  // The plate typed in full comes first (Enter tags it), then suggestions, then by plate.
  const rank = (r: RosterRider) =>
    r.bib.toLowerCase() === q ? -1 : (hinted.get(r.participantId) ?? hints.length);
  return matches
    .sort(
      (a, b) =>
        rank(a) - rank(b) || compareBibs(a.bib, b.bib) || a.raceName.localeCompare(b.raceName),
    )
    .slice(0, limit)
    .map((rider) => ({
      rider,
      reasons: hints.find((h) => h.rider.participantId === rider.participantId)?.reasons ?? [],
    }));
}

/**
 * A photo still needs the photographer: nobody tagged, suggestions to review, or more riders
 * than tags (``riders`` leaves out small ones in the background).
 */
export function needsTag(photo: { tags: { state: string }[]; riders: number }): boolean {
  return (
    photo.tags.length === 0 ||
    photo.tags.some((t) => t.state === 'possible') ||
    photo.riders > photo.tags.length
  );
}

// ── The "Could be" strip ───────────────────────────────────────────────────────────────────

/** A rider's box in a photo, normalized 0..1. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One rider the unknown figure could be. */
export interface StripCandidate {
  rider: RosterRider;
  reasons: string[];
  /** The tagger's own suggestion (a tag waiting for review) on this figure, if that's what
   * this is: confirming it confirms the tag. Null for a "Could be" hint. */
  tagId: string | null;
  /** Another candidate for the same figure on the same team, so likely in the same kit. */
  sameTeamAs: string | null;
  /** Detected riders on other photos where this rider is identified: crops to compare. */
  refs: string[];
}

/** A rider in a photo nobody has named yet, and who it could be. */
export interface StripFigure {
  /** The detected rider (its box is cropped for the strip). */
  riderId: string;
  bbox: Box;
  candidates: StripCandidate[];
}

/** Candidates per figure in the strip (more is slower to compare than to type a plate). */
export const STRIP_CANDIDATES = 3;

/** Why the tagger suggested a tag it wasn't sure of. */
export const SUGGESTION_REASONS: Record<string, string> = {
  ocr: 'plate read, not sure',
  burst: 'same burst as a plate read',
  reid: 'matched by kit',
  timing: 'matched by timing',
  racer_confirmed: 'the rider says it’s them',
};

/** Mark candidates that share a team: same kit, so look at socks, gloves, glasses. */
export function flagTeammates(candidates: StripCandidate[]): StripCandidate[] {
  const team = (c: StripCandidate) => c.rider.team?.toUpperCase() ?? null;
  return candidates.map((c) => {
    const mate = candidates.find((o) => o !== c && team(o) !== null && team(o) === team(c));
    return { ...c, sameTeamAs: mate ? mate.rider.bib : null };
  });
}

/**
 * Up to ``limit`` reference crops per rider: the biggest boxes first (more detail), one per
 * photo, never from ``exclude`` (the photo being tagged).
 */
export function pickRefs(
  seen: { participantId: string; riderId: string; photoId: string; area: number }[],
  exclude: string,
  limit = 3,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const photos = new Map<string, Set<string>>();
  for (const s of [...seen].sort((a, b) => b.area - a.area)) {
    if (s.photoId === exclude) continue;
    const list = out.get(s.participantId) ?? [];
    const used = photos.get(s.participantId) ?? new Set<string>();
    if (list.length >= limit || used.has(s.photoId)) continue;
    list.push(s.riderId);
    used.add(s.photoId);
    out.set(s.participantId, list);
    photos.set(s.participantId, used);
  }
  return out;
}

/** A photo in the "Has suggestions" filter: it needs a tag and there's something to check. */
export function hasSuggestions(
  photo: { needsTag: boolean; tags: { state: string }[] },
  figures: StripFigure[] | undefined,
): boolean {
  return (
    photo.needsTag &&
    (photo.tags.some((t) => t.state === 'possible') ||
      (figures ?? []).some((f) => f.candidates.length > 0))
  );
}

/** A rider's box in pixels with some room around it (feet and helmet are often clipped). */
export function paddedCrop(
  image: { width: number; height: number },
  box: Box,
  pad = 0.08,
): { left: number; top: number; width: number; height: number } {
  const x0 = Math.max(0, box.x - box.w * pad);
  const y0 = Math.max(0, box.y - box.h * pad);
  const x1 = Math.min(1, box.x + box.w * (1 + pad));
  const y1 = Math.min(1, box.y + box.h * (1 + pad));
  const left = Math.min(Math.round(x0 * image.width), image.width - 1);
  const top = Math.min(Math.round(y0 * image.height), image.height - 1);
  return {
    left,
    top,
    width: Math.max(1, Math.min(Math.round((x1 - x0) * image.width), image.width - left)),
    height: Math.max(1, Math.min(Math.round((y1 - y0) * image.height), image.height - top)),
  };
}

/**
 * The one prominent rider among ``figures`` (every other under 40% of its size), if there's
 * exactly one. The tagger's kit.lone_rider, so the strip and the solve agree on who a typed
 * plate names.
 */
export function loneRider<T extends { bbox: Box }>(figures: T[]): T | undefined {
  const area = (f: T) => f.bbox.w * f.bbox.h;
  const biggest = Math.max(0, ...figures.map(area));
  const prominent = figures.filter((f) => area(f) >= 0.4 * biggest);
  return prominent.length === 1 ? prominent[0] : undefined;
}

/**
 * Tags not tied to a box (typed plates, older tagging runs) matched to the box whose plate
 * reads that number: rider id → the tag. Only when exactly one box in the photo shows it.
 */
export function linkByPlate<T extends { detectedRiderId: string | null; bib: string | null }>(
  figures: { id: string; ocr: { text: string }[] | null }[],
  tags: T[],
): Map<string, T> {
  const reads = new Map(
    figures.map((f) => [
      f.id,
      new Set(
        (f.ocr ?? []).flatMap((c) =>
          c.text.split(/\s+/).map((t) => t.replace(/^#/, '').toLowerCase()),
        ),
      ),
    ]),
  );
  const out = new Map<string, T>();
  for (const tag of tags) {
    if (tag.detectedRiderId || !tag.bib) continue;
    const bib = tag.bib.toLowerCase();
    const showing = figures.filter((f) => reads.get(f.id)!.has(bib));
    if (showing.length === 1 && !out.has(showing[0]!.id)) out.set(showing[0]!.id, tag);
  }
  return out;
}
