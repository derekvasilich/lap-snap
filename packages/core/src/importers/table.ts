/**
 * Results from a spreadsheet or CSV the photographer uploads: Webscorer's "Download results"
 * file, another timer's export, or a table copied out of a PDF.
 *
 * The parser looks for header rows (a bib column plus a name column) rather than assuming one
 * layout. Webscorer files repeat everyone in several blocks (overall, by gender, by category),
 * each with its own header row, so riders are kept the first time their bib appears.
 *
 * Lap columns ("Lap 1", "Lap 2", …) may hold lap durations (Webscorer) or running totals; which
 * one is decided from the finish times. Files carry no clock times or wave starts, so races come
 * back with startSource 'unknown' and the start is solved from the photos, as for RaceResult.
 */
import { parseDurationMs } from './duration';
import { splitDisplayName } from './raceresult';
import {
  assignPlaces,
  ImporterError,
  type Discipline,
  type NormalizedLap,
  type NormalizedParticipant,
  type NormalizedRace,
  type NormalizedResults,
  type ParticipantStatus,
} from './types';

/** What we archive for an uploaded file: its rows plus the event details the photographer gave. */
export interface TableUpload {
  fileName: string;
  /** Identifies the results, so uploading the same file again finds the same event. */
  externalEventId: string;
  event: {
    name: string;
    /** YYYY-MM-DD. */
    date: string;
    locationName: string | null;
    discipline: Discipline | null;
  };
  rows: string[][];
}

export const MAX_TABLE_ROWS = 20_000;

type Column =
  'bib' | 'name' | 'first' | 'last' | 'team' | 'category' | 'wave' | 'time' | 'status' | 'gender';

/** Header names we recognize, compared lowercase with everything but letters and digits removed. */
const HEADERS: Record<Column, string[]> = {
  bib: ['bib', 'bibno', 'bibnumber', 'plate', 'plateno', 'number', 'no', 'num', 'racenumber'],
  name: ['name', 'fullname', 'rider', 'racer', 'athlete', 'participant', 'ridername'],
  first: ['firstname', 'first', 'givenname'],
  last: ['lastname', 'last', 'surname', 'familyname'],
  team: ['teamname', 'team', 'club', 'teamclub', 'clubteam', 'school', 'affiliation'],
  category: ['category', 'cat', 'class', 'agegroup', 'division', 'categoryname'],
  wave: ['distance', 'wave', 'race', 'course', 'startgroup', 'heat'],
  time: ['time', 'totaltime', 'finishtime', 'nettime', 'chiptime', 'racetime', 'elapsed'],
  status: ['status'],
  gender: ['gender', 'sex'],
};

const key = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

interface Layout {
  columns: Partial<Record<Column, number>>;
  /** Column index of each lap, in lap order. */
  laps: number[];
}

/** A header row has a bib column and some way to name the rider. */
function readHeader(row: string[]): Layout | null {
  const columns: Partial<Record<Column, number>> = {};
  const laps: [number, number][] = [];
  row.forEach((cell, index) => {
    const k = key(cell);
    const lap = /^lap(\d+)(time)?$/.exec(k);
    if (lap) {
      laps.push([Number(lap[1]), index]);
      return;
    }
    for (const [column, names] of Object.entries(HEADERS) as [Column, string[]][]) {
      if (columns[column] === undefined && names.includes(k)) columns[column] = index;
    }
  });
  const named = columns.name !== undefined || columns.last !== undefined;
  if (columns.bib === undefined || !named) return null;
  return { columns, laps: laps.sort((a, b) => a[0] - b[0]).map(([, index]) => index) };
}

/** Webscorer's downloads have columns no generic export has. */
function looksLikeWebscorer(rows: string[][]): boolean {
  return rows.some((row) => row.some((cell) => ['% Back', 'Place in category'].includes(cell)));
}

/**
 * A time cell: "1:43:03.7", "49:57", "-" (none). Spreadsheet time cells arrive as a fraction of
 * a day ("0.0716…"), which we convert.
 */
export function parseTableTime(text: string | undefined): number | null {
  const value = (text ?? '').trim();
  if (/^0?\.\d+$/.test(value)) return Math.round(Number(value) * 86_400_000);
  return parseDurationMs(value);
}

const GENDERS: Record<string, string> = {
  m: 'Men',
  male: 'Men',
  men: 'Men',
  man: 'Men',
  h: 'Men',
  homme: 'Men',
  hommes: 'Men',
  f: 'Women',
  female: 'Women',
  women: 'Women',
  woman: 'Women',
  w: 'Women',
  femme: 'Women',
  femmes: 'Women',
};

function genderLabel(text: string): string | null {
  return text ? (GENDERS[key(text)] ?? text) : null;
}

/** Category names that already say who's in them: "Cat A Men", "U17 Girls", "Femmes". */
const GENDERED =
  /\b(men|women|male|female|boys|girls|man|woman|hommes?|femmes?|filles|gar[cç]ons)\b/i;

const STATUS_WORDS: Record<string, ParticipantStatus> = {
  dnf: 'dnf',
  dns: 'dns',
  dsq: 'dsq',
  dq: 'dsq',
  otl: 'dnf',
  pul: 'pulled',
  pulled: 'pulled',
  finished: 'finished',
  fin: 'finished',
};

interface Row {
  bib: string;
  firstName: string | null;
  lastName: string | null;
  fullName: string;
  team: string | null;
  category: string;
  wave: string | null;
  gender: string | null;
  status: ParticipantStatus | null;
  totalTimeMs: number | null;
  /** Raw lap values, before deciding whether they're durations or running totals. */
  laps: number[];
}

function readRow(row: string[], { columns, laps }: Layout): Row | null {
  const cell = (column: Column) => {
    const index = columns[column];
    return index === undefined ? '' : (row[index] ?? '').trim();
  };
  const bib = cell('bib');
  if (!bib || !/^[\w-]+$/.test(bib)) return null;

  const first = cell('first') || null;
  const last = cell('last') || null;
  const whole = cell('name');
  const split = whole && !last ? splitDisplayName(whole) : { first, last };
  const fullName = whole || [first, last].filter(Boolean).join(' ');
  if (!fullName) return null;

  const timeText = cell('time');
  const status = STATUS_WORDS[key(cell('status') || timeText)] ?? null;
  const lapTimes: number[] = [];
  for (const index of laps) {
    const ms = parseTableTime(row[index]);
    if (ms === null) break;
    lapTimes.push(ms);
  }
  const wave = cell('wave');
  return {
    bib,
    firstName: split.first,
    lastName: split.last,
    fullName,
    team: cell('team') || null,
    category: cell('category'),
    // Webscorer puts riders who never got a distance (registered no-shows) under "Default".
    wave: wave && key(wave) !== 'default' ? wave : null,
    gender: genderLabel(cell('gender')),
    status,
    totalTimeMs: parseTableTime(timeText),
    laps: lapTimes,
  };
}

/**
 * Lap columns hold either each lap's own time or the running total. Whichever adds up to the
 * finish times for most riders wins; with nothing to compare against, they're lap times.
 */
function lapsAreRunningTotals(rows: Row[]): boolean {
  let durations = 0;
  let totals = 0;
  for (const row of rows) {
    if (row.totalTimeMs === null || row.laps.length < 2) continue;
    const tolerance = 1000 * row.laps.length;
    const sum = row.laps.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - row.totalTimeMs) <= tolerance) durations += 1;
    else if (Math.abs(row.laps.at(-1)! - row.totalTimeMs) <= 1000) totals += 1;
  }
  return totals > durations;
}

function toParticipant(row: Row, runningTotals: boolean): NormalizedParticipant {
  let elapsed = 0;
  const laps: NormalizedLap[] = row.laps.map((ms, i) => {
    elapsed = runningTotals ? ms : elapsed + ms;
    return { lapNumber: i + 1, elapsedMs: elapsed, passingAtMs: null };
  });
  // No lap columns: the finish is the one crossing we know about.
  if (laps.length === 0 && row.totalTimeMs !== null && row.status !== 'dns') {
    laps.push({ lapNumber: 1, elapsedMs: row.totalTimeMs, passingAtMs: null });
  }
  const status = row.status ?? (laps.length > 0 ? 'finished' : 'unknown');
  return {
    bib: row.bib,
    firstName: row.firstName,
    lastName: row.lastName,
    fullName: row.fullName,
    team: row.team,
    status,
    finalPlace: null,
    totalTimeMs: status === 'finished' || status === 'pulled' ? row.totalTimeMs : null,
    laps,
  };
}

function readRows(rows: string[][]): { riders: Row[]; hasLaps: boolean } {
  if (rows.length > MAX_TABLE_ROWS) {
    throw new ImporterError(`That file has more than ${MAX_TABLE_ROWS} rows`);
  }
  let layout: Layout | null = null;
  let sawHeader = false;
  let hasLaps = false;
  const byBib = new Map<string, Row>();
  for (const cells of rows) {
    const header = readHeader(cells);
    if (header) {
      layout = header;
      sawHeader = true;
      hasLaps ||= header.laps.length > 0;
      continue;
    }
    if (!layout) continue;
    const row = readRow(cells, layout);
    if (row && !byBib.has(row.bib)) byBib.set(row.bib, row);
  }
  if (!sawHeader) {
    throw new ImporterError(
      "Couldn't find the column headings. The file needs a Bib (or Plate) column and a Name column.",
    );
  }
  return { riders: [...byBib.values()], hasLaps };
}

export function parseResultsTable(upload: TableUpload): NormalizedResults {
  const { riders, hasLaps } = readRows(upload.rows);
  const runningTotals = lapsAreRunningTotals(riders);

  // Timers often keep one category for both genders and rank them separately (Webscorer's
  // "35-49 Open - Female"); a category name that already says who's in it is left alone.
  const groups = new Map<string, { wave: string | null; category: string; rows: Row[] }>();
  for (const row of riders) {
    const category =
      row.gender && !GENDERED.test(row.category)
        ? [row.category, row.gender].filter(Boolean).join(' ')
        : row.category;
    const id = `${row.wave ?? ''}|${category}`;
    const group = groups.get(id) ?? { wave: row.wave, category, rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }

  const races: NormalizedRace[] = [];
  for (const [externalRaceId, group] of groups) {
    const participants = group.rows.map((row) => toParticipant(row, runningTotals));
    // A race nobody started (Webscorer's list of no-shows) has nothing to match photos to.
    if (!participants.some((p) => p.laps.length > 0)) continue;
    assignPlaces(participants);
    const finishedLaps = participants
      .filter((p) => p.status === 'finished')
      .map((p) => p.laps.length);
    races.push({
      externalRaceId,
      name: group.category || group.wave || 'Results',
      wave: group.wave,
      expectedLaps: hasLaps && finishedLaps.length > 0 ? Math.max(...finishedLaps) : null,
      startAtMs: null,
      startSource: 'unknown',
      participants,
    });
  }
  if (races.length === 0) {
    throw new ImporterError('No finish or lap times found in that file');
  }

  // The same category in two distances ("35-49 Open" at 30k and 60k) needs telling apart.
  const names = races.map((r) => r.name);
  for (const race of races) {
    if (race.wave && names.filter((n) => n === race.name).length > 1) {
      race.name = `${race.name} (${race.wave})`;
    }
  }

  return {
    platform: looksLikeWebscorer(upload.rows) ? 'webscorer' : 'csv',
    externalEventId: upload.externalEventId,
    sourceUrl: null,
    event: {
      name: upload.event.name,
      date: upload.event.date,
      locationName: upload.event.locationName,
      region: null,
      country: null,
      discipline: upload.event.discipline,
    },
    races,
  };
}

/**
 * Split CSV or tab-separated text into rows. Handles quoted cells with commas, quotes ("") and
 * line breaks inside them. The separator is whichever of comma, tab or semicolon the first line
 * uses most.
 */
export function parseDelimited(text: string): string[][] {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const firstLine = body.slice(0, body.search(/\r?\n|$/));
  const separator = [',', '\t', ';'].reduce((best, sep) =>
    firstLine.split(sep).length > firstLine.split(best).length ? sep : best,
  );
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === separator) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && body[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
