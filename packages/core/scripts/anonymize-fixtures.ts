/**
 * Turn raw downloaded results into anonymized test fixtures.
 *
 * Real riders' names, ages, cities and clubs are replaced with deterministic fake values;
 * bibs, categories, waves and all timing data are kept so the fixtures stay realistic.
 *
 * Usage:
 *   npx tsx packages/core/scripts/anonymize-fixtures.ts zone4 <in.html> <out.html>
 *   npx tsx packages/core/scripts/anonymize-fixtures.ts raceresult-list <in.json> <out.json>
 *   npx tsx packages/core/scripts/anonymize-fixtures.ts crossmgr <in.html> <out.html>
 *   npx tsx packages/core/scripts/anonymize-fixtures.ts table <in.xlsx|in.csv> <out.csv>
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { readResultsFile } from '../../../services/ingest/src/results-file';
import { locateZone4Json } from '../src/importers/zone4';

const FIRST = [
  'Alex',
  'Sam',
  'Jordan',
  'Taylor',
  'Casey',
  'Riley',
  'Morgan',
  'Jamie',
  'Avery',
  'Quinn',
  'Drew',
  'Parker',
  'Rowan',
  'Skyler',
  'Emerson',
  'Hayden',
];
const LAST = [
  'Pedalton',
  'Gearwood',
  'Spokesman',
  'Crankford',
  'Chainey',
  'Saddler',
  'Brakeley',
  'Hubbard',
  'Rimsby',
  'Treadwell',
  'Cogsworth',
  'Sprocket',
  'Fender',
  'Wheelock',
  'Barend',
  'Derailleur',
];

function pick<T>(list: readonly T[], seed: string, salt: string): T {
  const n = createHash('sha256')
    .update(salt + seed)
    .digest()
    .readUInt32BE(0);
  return list[n % list.length]!;
}

function fakePerson(seed: string) {
  return { first: pick(FIRST, seed, 'f'), last: pick(LAST, seed, 'l') };
}

const clubs = new Map<string, string>();
function fakeClub(real: string): string {
  if (!real.trim()) return real;
  if (!clubs.has(real)) clubs.set(real, `Test Cycling Club ${clubs.size + 1}`);
  return clubs.get(real)!;
}

type Pair = [unknown, number | null];

function anonymizeZone4(html: string): string {
  const [start, end] = locateZone4Json(html);
  const data = JSON.parse(html.slice(start, end));
  for (const racer of data.tree._child_racers as Record<string, Pair>[]) {
    const seed = String(racer.bib?.[0] ?? '');
    const { first, last } = fakePerson(seed);
    if (racer.first_name) racer.first_name = [first, racer.first_name[1]];
    if (racer.last_name) racer.last_name = [last, racer.last_name[1]];
    if (racer.team) racer.team = [fakeClub(String(racer.team[0] ?? '')), racer.team[1]];
    for (const key of ['age', 'city', 'email', 'licence', 'birthdate', 'phone']) delete racer[key];
  }
  return html.slice(0, start) + JSON.stringify(data) + html.slice(end);
}

function anonymizeRaceResultList(json: string): string {
  const data = JSON.parse(json);
  const fields: string[] = data.DataFields;
  const nameIdx = fields.findIndex((f) => /DisplayName/i.test(f));
  const clubIdx = fields.findIndex((f) => /club/i.test(f) && !/^if\(len/i.test(f));
  const bibIdx = fields.indexOf('BIB');
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const row of node as string[][]) {
        const { first, last } = fakePerson(row[bibIdx] ?? '');
        if (nameIdx >= 0) row[nameIdx] = `${last.toUpperCase()}, ${first}`;
        if (clubIdx >= 0) row[clubIdx] = fakeClub(row[clubIdx] ?? '').toUpperCase();
      }
    } else if (node && typeof node === 'object') {
      Object.values(node).forEach(walk);
    }
  };
  walk(data.data);
  data.users = {};
  data.comments = null;
  return JSON.stringify(data);
}

function anonymizeCrossMgr(html: string): string {
  const begin = html.indexOf('var payload');
  const start = html.indexOf('{', begin);
  const end = html.indexOf('/* !!! payload end !!! */', begin);
  const body = html.slice(start, end).trim().replace(/;$/, '');
  const data = JSON.parse(body);
  data.email = 'timer@example.com';
  for (const [bib, rider] of Object.entries(data.data as Record<string, Record<string, unknown>>)) {
    const { first, last } = fakePerson(bib);
    rider.FirstName = first;
    rider.LastName = last.toUpperCase();
    if (typeof rider.Team === 'string') rider.Team = fakeClub(rider.Team);
    for (const key of [
      'City',
      'State',
      'StateProv',
      'Prov',
      'Age',
      'License',
      'UCIID',
      'UCICode',
      'NatCode',
      'Nat.',
      'Email',
      'Name',
    ]) {
      delete rider[key];
    }
  }
  return html.slice(0, start) + JSON.stringify(data) + ';\n' + html.slice(end);
}

/** A results spreadsheet (Webscorer download or CSV), written back out as CSV. */
function anonymizeTable(bytes: Buffer): string {
  const rows = readResultsFile(bytes);
  let columns: Record<string, number> = {};
  for (const row of rows) {
    if (row.includes('Bib')) {
      columns = Object.fromEntries(row.map((h, i) => [h, i]));
      continue;
    }
    const bib = row[columns.Bib ?? -1];
    if (!bib) continue;
    const { first, last } = fakePerson(bib);
    const set = (header: string, value: string) => {
      const i = columns[header];
      if (i !== undefined && row[i]) row[i] = value;
    };
    set('Name', `${first} ${last}`);
    set('First name', first);
    set('Last name', last);
    set('Team name', fakeClub(row[columns['Team name'] ?? -1] ?? ''));
  }
  const quote = (cell: string) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);
  return rows.map((row) => row.map(quote).join(',')).join('\n') + '\n';
}

const [kind, input, output] = process.argv.slice(2);
if (!kind || !input || !output) {
  console.error('Usage: anonymize-fixtures.ts <zone4|raceresult-list|crossmgr|table> <in> <out>');
  process.exit(1);
}
const raw = readFileSync(input, 'utf8');
const result =
  kind === 'table'
    ? anonymizeTable(readFileSync(input))
    : kind === 'zone4'
      ? anonymizeZone4(raw)
      : kind === 'crossmgr'
        ? anonymizeCrossMgr(raw)
        : anonymizeRaceResultList(raw);
writeFileSync(output, result);
console.log(`Wrote ${output}`);
