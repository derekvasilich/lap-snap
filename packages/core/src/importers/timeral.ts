/**
 * Timer Al results importer (timeral.info / timeral.ca, eastern Ontario and the Ottawa valley).
 *
 * Results pages are static HTML, one `<table class="rr">` per category:
 *   caption        category name
 *   .rrInfo row    "Start, Scheduled: 6:45 PM Actual: 18:55:28.3, Distance: 19.65 Km, Laps: 4"
 *   lap cells      title="Time: 13:03.45 / Cummulative: 25:17.59 / … / Crossed @: 1:19 PM"
 *   finish cells   title="⌚ 11:00:00.00 → 🏁 12:12:03.81" (the rider's own start and finish)
 * The race date and place are in <meta name="subject-datetime"> and <meta name="geo.lmk">.
 *
 * "Actual" starts are sometimes on a 12-hour clock with no AM/PM; the scheduled start next to
 * it settles which. Clock times are local, so they're read in the race's time zone.
 *
 * Pages also carry summary tables ("Everyone", school standings) and team tables (two-person,
 * relays) with no single rider per plate; riders are kept in the first category they appear in,
 * and tables without Plate and Name columns are skipped.
 */
import { parseDurationMs } from './duration';
import { fetchText, type FetchedResults, type FetchLike } from './http';
import { splitDisplayName } from './raceresult';
import { localTimeToEpochMs } from './timezone';
import {
  assignPlaces,
  ImporterError,
  inferDiscipline,
  type NormalizedLap,
  type NormalizedParticipant,
  type NormalizedRace,
  type NormalizedResults,
  type ParticipantStatus,
  type StartSource,
} from './types';

export function isTimerAlUrl(url: string): boolean {
  try {
    return /(^|\.)timeral\.(info|ca)$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  minus: '-',
  ndash: '-',
  mdash: '-',
  rarr: '→',
};

function decode(text: string): string {
  return text
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, code: string) => {
      if (code[0] !== '#') return NAMED[code.toLowerCase()] ?? match;
      const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return String.fromCodePoint(n);
    })
    .replace(/[−–—]/g, '-');
}

/** Visible text: tags removed, entities decoded, whitespace collapsed. */
function textOf(html: string): string {
  return decode(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

interface Cell {
  tag: 'td' | 'th';
  title: string;
  text: string;
  /** Bold text, which Timer Al uses for the name or team within a cell. */
  bold: string | null;
}

/**
 * The cells of a stretch of table HTML. Attribute values can hold "<" and ">" (lap tooltips
 * say "-> Lap time"), so tags are scanned with quotes in mind rather than by regex alone.
 */
function cellsOf(html: string): Cell[][] {
  const rows: Cell[][] = [];
  let row: Cell[] | null = null;
  let i = 0;
  while ((i = html.indexOf('<', i)) >= 0) {
    let end = i + 1;
    let quote: string | null = null;
    for (; end < html.length; end++) {
      const ch = html[end];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
    }
    const tag = html.slice(i, end + 1);
    const name = /^<\s*(\/?\w+)/.exec(tag)?.[1]?.toLowerCase();
    if (name === 'tr') {
      row = [];
      rows.push(row);
    } else if ((name === 'td' || name === 'th') && row) {
      const close = html.indexOf(`</${name}`, end);
      const inner = html.slice(end + 1, close < 0 ? html.length : close);
      const bold = /<b>([\s\S]*?)<\/b>/i.exec(inner);
      const cell: Cell = {
        tag: name,
        title: decode(/\btitle\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? ''),
        text: textOf(inner),
        bold: bold ? textOf(bold[1]!) : null,
      };
      // A note spanning columns ("cramps" across Difference and Speed) fills each of them, so
      // the lap columns after it stay where the header says.
      const span = Number(/\bcolspan\s*=\s*"?(\d+)/i.exec(tag)?.[1] ?? 1);
      for (let n = 0; n < span; n++) row.push(cell);
      i = close < 0 ? html.length : close;
      continue;
    }
    i = end + 1;
  }
  return rows;
}

interface Table {
  caption: string;
  info: string;
  header: string[];
  rows: Cell[][];
}

function tablesOf(html: string): Table[] {
  const tables: Table[] = [];
  const open = /<table\b[^>]*class\s*=\s*"rr"[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = open.exec(html))) {
    const end = html.indexOf('</table>', match.index);
    const body = html.slice(match.index, end < 0 ? html.length : end);
    const caption = /<caption>([\s\S]*?)<\/caption>/i.exec(body);
    // Race pages have <thead>/<tbody>; 24-hour pages are bare rows. Either way the rows after
    // the heading row are the results (a footer row has no plate, so it's passed over).
    const rows = cellsOf(body);
    const headerAt = rows.findIndex((r) => r.some((c) => c.tag === 'th'));
    tables.push({
      caption: caption ? textOf(caption[1]!) : '',
      info: textOf(/class\s*=\s*"rrInfo"[^>]*>([\s\S]*?)<\/td>/i.exec(body)?.[1] ?? ''),
      header: headerAt < 0 ? [] : rows[headerAt]!.map((c) => c.text),
      rows: headerAt < 0 ? [] : rows.slice(headerAt + 1),
    });
  }
  return tables;
}

/** "6:45 PM" → seconds since midnight. */
function clock12(text: string): number | null {
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*([AP])M/i.exec(text);
  if (!m) return null;
  const hour = (Number(m[1]) % 12) + (m[4]!.toUpperCase() === 'P' ? 12 : 0);
  return hour * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0);
}

/** "18:55:28.3" or "9:04:37.7" (no AM/PM: the one nearer the scheduled start wins). */
function actualClock(text: string, scheduled: number | null): number | null {
  const m = /(\d{1,2}):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text);
  if (!m) return null;
  const hour = Number(m[1]);
  const rest = Number(m[2]) * 60 + Number(m[3]);
  if (hour === 0 || hour > 12) return hour * 3600 + rest;
  const morning = (hour % 12) * 3600 + rest;
  const evening = morning + 12 * 3600;
  if (scheduled === null) return hour < 7 ? evening : morning;
  return Math.abs(morning - scheduled) <= Math.abs(evening - scheduled) ? morning : evening;
}

/** A 24-hour clock time in a finish tooltip: "⌚ 11:00:00.00 → 🏁 12:12:03.81". */
function tooltipClocks(title: string): { start: number; finish: number } | null {
  const m =
    /⌚\s*(\d{1,2}):(\d{2}):(\d{2}(?:\.\d+)?)\s*→\s*🏁\s*(\d{1,2}):(\d{2}):(\d{2}(?:\.\d+)?)/u.exec(
      title,
    );
  if (!m) return null;
  const at = (h: string, mi: string, s: string) => Number(h) * 3600 + Number(mi) * 60 + Number(s);
  return { start: at(m[1]!, m[2]!, m[3]!), finish: at(m[4]!, m[5]!, m[6]!) };
}

const SKIPPED_TABLES = /^(everyone|overall|all|general classification|school best|team)/i;

function statusOf(place: string): ParticipantStatus {
  const text = place.replace(/[*\s]/g, '').toUpperCase();
  if (/^\d+$/.test(text)) return 'finished';
  if (text === 'DNF' || text === 'OTL') return 'dnf';
  if (text === 'DNS') return 'dns';
  if (text === 'DSQ' || text === 'DQ') return 'dsq';
  return 'unknown';
}

interface Columns {
  place: number;
  plate: number;
  name: number;
  team: number | null;
  time: number | null;
  laps: number[];
}

function columnsOf(header: string[]): Columns | null {
  const find = (re: RegExp) => header.findIndex((h) => re.test(h));
  const plate = find(/^plates?$/i);
  const name = find(/^name$/i);
  if (plate < 0 || name < 0 || /plates/i.test(header[plate]!)) return null;
  const team = find(/team|club|school/i);
  const time = find(/^time$/i);
  const laps = header
    .map((h, index) => ({ n: /^lap\s*(\d+)$/i.exec(h)?.[1], index }))
    .filter((l) => l.n !== undefined)
    .sort((a, b) => Number(a.n) - Number(b.n))
    .map((l) => l.index);
  return {
    place: Math.max(0, find(/^place$/i)),
    plate,
    name,
    team: team < 0 ? null : team,
    time: time < 0 ? null : time,
    laps,
  };
}

/** "Kanata Peak Academy/Dunrobin", "<b>Sacred Heart</b> from Stittsville", "from Thunder Bay". */
function teamOf(cell: Cell | undefined): string | null {
  if (!cell) return null;
  if (cell.bold) return cell.bold;
  const text = cell.text.split('/')[0]!.trim();
  return !text || /^from\b/i.test(text) ? null : text;
}

interface RiderRow {
  participant: NormalizedParticipant;
  /** The rider's own start and finish, seconds since midnight, when the page gives them. */
  clocks: { start: number; finish: number } | null;
}

function readRider(cells: Cell[], columns: Columns): RiderRow | null {
  const bib = cells[columns.plate]?.text ?? '';
  if (!/^[\w-]+$/.test(bib)) return null;
  const nameCell = cells[columns.name]!;
  const fullName = nameCell.bold ?? nameCell.text;
  if (!fullName) return null;
  const placeCell = cells[columns.place];
  // "1*" with a "Pulled:" tooltip: taken out a lap or more down, still ranked.
  const status: ParticipantStatus = /^pulled/i.test(placeCell?.title ?? '')
    ? 'pulled'
    : statusOf(placeCell?.text ?? '');
  const timeCell = columns.time === null ? undefined : cells[columns.time];
  const totalMs = parseDurationMs(timeCell?.text.replace(/^\*\s*/, ''));
  const clocks = timeCell ? tooltipClocks(timeCell.title) : null;

  const laps: NormalizedLap[] = [];
  for (const index of columns.laps) {
    const cumulative = /Cumm?ulative:\s*([\d:.]+)/i.exec(cells[index]?.title ?? '')?.[1];
    const elapsedMs = parseDurationMs(cumulative);
    if (elapsedMs === null) break;
    laps.push({ lapNumber: laps.length + 1, elapsedMs, passingAtMs: null });
  }
  const ranked = status === 'finished' || status === 'pulled';
  if (columns.laps.length === 0 && ranked && totalMs !== null) {
    laps.push({ lapNumber: 1, elapsedMs: totalMs, passingAtMs: null });
  }

  const { first, last } = splitDisplayName(fullName);
  return {
    participant: {
      bib,
      firstName: first,
      lastName: last,
      fullName,
      team: teamOf(columns.team === null ? undefined : cells[columns.team]),
      status,
      finalPlace: null,
      totalTimeMs: ranked ? totalMs : null,
      laps,
    },
    clocks,
  };
}

/** The most common value: the start shared by a wave, ignoring the odd late starter. */
function mostCommon(values: number[]): number | null {
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: number | null = null;
  for (const [v, n] of counts) if (best === null || n > counts.get(best)!) best = v;
  return best;
}

function hhmmss(seconds: number): string {
  const s = Math.floor(seconds);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

function meta(html: string, name: string): string | null {
  const re = new RegExp(`<meta\\s+name\\s*=\\s*"${name}"\\s+content\\s*=\\s*"([^"]*)"`, 'i');
  const value = re.exec(html)?.[1];
  return value ? decode(value).trim() || null : null;
}

const isLapCell = (cell: Cell) => /\bfinish:/i.test(cell.title);

/**
 * A 24-hour (or 8-hour) event table: one entry per plate, its laps wrapped ten to a row, each
 * lap cell a lap time with its finish clock in the tooltip ("finish: 12:47 PM"). Solo riders are
 * riders; a relay team is one entry under its team name, since teammates share the plate.
 */
function readEnduranceTable(
  table: Table,
  seen: Set<string>,
  startEstimates: number[],
): NormalizedRace | null {
  const plateAt = table.header.findIndex((h) => /^plate$/i.test(h));
  const nameAt = table.header.findIndex((h) => /^(team|name)$/i.test(h));
  if (plateAt < 0 || nameAt < 0) return null;
  const solo = /\bsolo\b/i.test(table.caption);
  const entries: { participant: NormalizedParticipant; lapMs: number[] }[] = [];
  let current: (typeof entries)[number] | null = null;
  for (const cells of table.rows) {
    const plate = cells[plateAt]?.text ?? '';
    const name = cells[nameAt]?.bold;
    if (/^[\w-]+$/.test(plate) && name && !seen.has(plate)) {
      // "Adam Palmer / Hammertown Mtb": a solo rider and their team.
      const [who, team] = solo ? name.split(/\s+\/\s+/) : [name];
      const split = solo ? splitDisplayName(who!) : { first: null, last: null };
      current = {
        participant: {
          bib: plate,
          firstName: split.first,
          lastName: split.last,
          fullName: who!,
          team: team ?? null,
          status: statusOf(cells[0]?.text ?? ''),
          finalPlace: null,
          totalTimeMs: null,
          laps: [],
        },
        lapMs: [],
      };
      seen.add(plate);
      entries.push(current);
    } else if (!cells.some(isLapCell)) {
      current = null; // "Riders: …", or a plate already counted
    }
    if (!current) continue;
    for (const cell of cells) {
      if (!isLapCell(cell)) continue;
      // A lap with a mechanical shows an adjusted time ("59:00*"); its tooltip has the real one:
      // "Mechanical@7:38 AM took: 00:55:47 total: 01:54:47 finish: 8:43 AM".
      const lap =
        parseDurationMs(/\btotal:\s*([\d:.]+)/i.exec(cell.title)?.[1]) ??
        parseDurationMs(cell.text.replace(/\*$/, ''));
      if (lap === null) continue;
      if (current.lapMs.length === 0) {
        const finish = clock12(/\bfinish:\s*(.*)$/i.exec(cell.title)![1]!);
        if (finish !== null) startEstimates.push(finish + 30 - lap / 1000);
      }
      current.lapMs.push(lap);
    }
  }
  if (entries.length === 0) return null;
  const participants = entries.map(({ participant, lapMs }) => {
    let elapsed = 0;
    participant.laps = lapMs.map((ms, i) => {
      elapsed += ms;
      return { lapNumber: i + 1, elapsedMs: elapsed, passingAtMs: null };
    });
    // Ranked with no laps (a team that never went out) didn't start.
    if (participant.status === 'finished' && lapMs.length === 0) participant.status = 'dns';
    if (participant.status === 'finished') participant.totalTimeMs = elapsed;
    return participant;
  });
  assignPlaces(participants);
  return {
    externalRaceId: table.caption,
    name: table.caption,
    wave: null,
    expectedLaps: null,
    startAtMs: null,
    startSource: 'unknown',
    participants,
  };
}

export interface TimerAlOptions {
  /** IANA zone the page's clock times are in. */
  timeZone?: string;
  /** YYYY-MM-DD, for pages that don't say (24-hour events); the page's own date wins. */
  eventDate?: string;
  sourceUrl?: string | null;
}

export function parseTimerAl(html: string, options: TimerAlOptions = {}): NormalizedResults {
  const timeZone = options.timeZone ?? 'America/Toronto';
  const title = textOf(/<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(
    /\s+(official\s+)?results$/i,
    '',
  );
  const dateMeta = meta(html, 'subject-datetime');
  const date =
    dateMeta && /^\d{4}-\d{2}-\d{2}$/.test(dateMeta) ? dateMeta : (options.eventDate ?? null);
  const description = meta(html, 'description') ?? '';

  const seen = new Set<string>();
  const races: NormalizedRace[] = [];
  const endurance: NormalizedRace[] = [];
  const startEstimates: number[] = [];
  for (const table of tablesOf(html)) {
    if (!table.caption || SKIPPED_TABLES.test(table.caption)) continue;
    if (table.header.some((h) => /^elapsed$/i.test(h))) {
      const race = readEnduranceTable(table, seen, startEstimates);
      if (race) endurance.push(race);
      continue;
    }
    const columns = columnsOf(table.header);
    if (!columns) continue;
    const riders = table.rows
      .map((cells) => readRider(cells, columns))
      .filter((r): r is RiderRow => r !== null && !seen.has(r.participant.bib));
    if (!riders.some((r) => r.participant.laps.length > 0)) continue;
    for (const r of riders) seen.add(r.participant.bib);

    const scheduled = clock12(/Scheduled:\s*([^,A-Za-z]*[AP]M)/i.exec(table.info)?.[1] ?? '');
    const actual = actualClock(/Actual:\s*([\d:.]+)/i.exec(table.info)?.[1] ?? '', scheduled);
    // Best first: the riders' own start clocks, the recorded start, then the schedule. An
    // "actual" start identical to the schedule to the tenth was most likely never recorded.
    const ownStart = mostCommon(riders.flatMap((r) => (r.clocks ? [r.clocks.start] : [])));
    const recorded = ownStart ?? (actual !== scheduled ? actual : null);
    const startSeconds = recorded ?? scheduled;
    const startAtMs =
      date && startSeconds !== null ? localTimeToEpochMs(date, startSeconds, timeZone) : null;
    const startSource: StartSource =
      startAtMs === null ? 'unknown' : recorded !== null ? 'recorded' : 'scheduled';

    const participants = riders.map(({ participant, clocks }) => {
      // A rider who set off on their own (late, or a time trial) has their own clock.
      if (date && clocks && clocks.start !== startSeconds) {
        const own = localTimeToEpochMs(date, clocks.start, timeZone);
        participant.laps = participant.laps.map((lap) => ({
          ...lap,
          passingAtMs: own + lap.elapsedMs!,
        }));
      }
      return participant;
    });
    assignPlaces(participants);
    const lapsInfo = /Laps:\s*(\d+)/i.exec(table.info)?.[1];
    races.push({
      externalRaceId: table.caption,
      name: table.caption,
      wave: startSeconds === null ? null : `Start ${hhmmss(startSeconds)}`,
      expectedLaps: lapsInfo ? Number(lapsInfo) : columns.laps.length > 0 ? null : 1,
      startAtMs,
      startSource,
      participants,
    });
  }
  if (endurance.length > 0) {
    // 24-hour events are one mass start, which the page doesn't state: each first lap's finish
    // clock (to the minute) less its lap time puts it within a minute; the middle of all those,
    // to the nearest minute, is the start. Marked 'scheduled' so the photos can refine it.
    const sorted = startEstimates.sort((a, b) => a - b);
    const middle = sorted[Math.floor(sorted.length / 2)];
    const startSeconds = middle === undefined ? null : Math.round(middle / 60) * 60;
    const startAtMs =
      date && startSeconds !== null ? localTimeToEpochMs(date, startSeconds, timeZone) : null;
    for (const race of endurance) {
      race.wave = startSeconds === null ? null : `Start ${hhmmss(startSeconds)}`;
      race.startAtMs = startAtMs;
      race.startSource = startAtMs === null ? 'unknown' : 'scheduled';
      races.push(race);
    }
  }
  if (races.length === 0) {
    throw new ImporterError('No results found on that Timer Al page');
  }

  return {
    platform: 'timeral',
    externalEventId: options.sourceUrl ? timerAlEventId(options.sourceUrl) : title,
    sourceUrl: options.sourceUrl ?? null,
    event: {
      name: title,
      date,
      locationName: meta(html, 'geo.lmk'),
      region: null,
      country: null,
      discipline:
        inferDiscipline(title) ?? (/off.?road|mountain|mtb/i.test(description) ? 'xc_mtb' : null),
    },
    races,
  };
}

/** The page path identifies the event: timeral.info and timeral.ca serve the same archive. */
export function timerAlEventId(url: string): string {
  return new URL(url).pathname.toLowerCase();
}

export async function fetchTimerAlResults(
  url: string,
  fetchImpl: FetchLike = fetch,
  options: Pick<TimerAlOptions, 'timeZone' | 'eventDate'> = {},
): Promise<FetchedResults> {
  const body = await fetchText(url, fetchImpl, 'Timer Al');
  return {
    results: parseTimerAl(body, { ...options, sourceUrl: url }),
    raw: { platform: 'timeral', sourceUrl: url, contentType: 'text/html', body },
  };
}
