/**
 * Read an uploaded results file into rows of text: Excel .xlsx (Webscorer's "Download results"),
 * CSV, or tab-separated text.
 *
 * An .xlsx file is a zip of XML documents. We read the first worksheet and its shared strings
 * directly with node:zlib, rather than pull in a spreadsheet library for one table.
 */
import { inflateRawSync } from 'node:zlib';
import { ImporterError, parseDelimited } from '@lapsnap/core';

export const MAX_RESULTS_FILE_BYTES = 5 * 1024 * 1024;
/** Uncompressed size cap for any one file inside an .xlsx, so a zip bomb can't exhaust memory. */
const MAX_ENTRY_BYTES = 50 * 1024 * 1024;

export function readResultsFile(bytes: Uint8Array): string[][] {
  if (bytes.length === 0) throw new ImporterError('That file is empty');
  if (bytes.length > MAX_RESULTS_FILE_BYTES) {
    throw new ImporterError('That file is too big (5 MB at most)');
  }
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  const magic = buf.length >= 4 ? buf.readUInt32BE(0) : 0;
  if (magic === 0x504b0304) return readXlsx(buf);
  if (magic === 0xd0cf11e0) {
    throw new ImporterError('Old Excel (.xls) files can’t be read: save it as .xlsx or .csv');
  }
  return parseDelimited(decodeText(buf));
}

function decodeText(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    return swapped.swap16().toString('utf16le');
  }
  const text = buf.toString('utf8');
  if (text.includes('\u0000')) throw new ImporterError('That doesn’t look like a results file');
  return text;
}

/** Every file in the zip, by name: read from the central directory at the end. */
function unzip(buf: Buffer): Map<string, () => Buffer> {
  const minEnd = Math.max(0, buf.length - 65_557);
  let end = -1;
  for (let i = buf.length - 22; i >= minEnd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ImporterError('That spreadsheet is damaged or not an .xlsx file');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const entries = new Map<string, () => Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) {
      throw new ImporterError('That spreadsheet is damaged or not an .xlsx file');
    }
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const extraLength = buf.readUInt16LE(at + 30);
    const commentLength = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
    entries.set(name, () => {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
      throw new ImporterError('That spreadsheet uses compression we can’t read');
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const n =
        code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return String.fromCodePoint(n);
    }
    return ENTITIES[code] ?? match;
  });
}

/** The text of every <t> in a run of XML (rich text splits a string into several). */
function textOf(xml: string): string {
  return [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1]!)).join('');
}

/** Column letters to a zero-based index: A → 0, Z → 25, AA → 26. */
function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of /^[A-Z]+/.exec(ref)![0]) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

function firstSheetPath(entries: Map<string, () => Buffer>): string {
  const workbook = entries.get('xl/workbook.xml')?.().toString('utf8') ?? '';
  const rels = entries.get('xl/_rels/workbook.xml.rels')?.().toString('utf8') ?? '';
  const id = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbook)?.[1];
  const target = id
    ? (new RegExp(`<Relationship\\b[^>]*\\bId="${id}"[^>]*\\bTarget="([^"]+)"`).exec(rels)?.[1] ??
      new RegExp(`<Relationship\\b[^>]*\\bTarget="([^"]+)"[^>]*\\bId="${id}"`).exec(rels)?.[1])
    : undefined;
  if (target) return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const sheet = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort()[0];
  if (!sheet) throw new ImporterError('That spreadsheet has no worksheets');
  return sheet;
}

function readXlsx(buf: Buffer): string[][] {
  const entries = unzip(buf);
  const sheet = entries.get(firstSheetPath(entries));
  if (!sheet) throw new ImporterError('That spreadsheet has no worksheets');
  const shared = [
    ...(entries.get('xl/sharedStrings.xml')?.().toString('utf8') ?? '').matchAll(
      /<si>([\s\S]*?)<\/si>/g,
    ),
  ].map((m) => textOf(m[1]!));

  const rows: string[][] = [];
  for (const row of sheet()
    .toString('utf8')
    .matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cell of row[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cell[1]!;
      const body = cell[2] ?? '';
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const type = /\bt="(\w+)"/.exec(attrs)?.[1];
      const value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      const text =
        type === 's'
          ? (shared[Number(value)] ?? '')
          : type === 'inlineStr'
            ? textOf(body)
            : decodeXml(value ?? '');
      const index = ref ? columnIndex(ref) : cells.length;
      while (cells.length < index) cells.push('');
      cells[index] = text;
    }
    rows.push(cells);
  }
  return rows;
}
