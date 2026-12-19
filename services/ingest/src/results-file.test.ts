import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { MAX_RESULTS_FILE_BYTES, readResultsFile } from './results-file';

/** A minimal zip: enough structure for the reader (it doesn't check CRCs). */
function zip(files: Record<string, string>, { store = false, method = 8 } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const data = store ? Buffer.from(text) : deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(store ? 0 : method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const WORKBOOK =
  '<workbook><sheets><sheet name="Results" sheetId="1" r:id="rId7"/></sheets></workbook>';
const RELS =
  '<Relationships><Relationship Id="rId7" Type="worksheet" Target="worksheets/results.xml"/></Relationships>';
const SHARED =
  '<sst><si><t>Bib</t></si><si><r><t>Na</t></r><r><t xml:space="preserve">me</t></r></si>' +
  '<si><t>Al &amp; Co &#233;&#x41;&nbsp;</t></si></sst>';
const SHEET =
  '<worksheet><sheetData>' +
  '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
  '<row r="2"><c r="A2"><v>12</v></c><c r="C2" t="s"><v>2</v></c><c r="D2"/></row>' +
  '<row r="3"><c t="inlineStr"><is><t>7</t></is></c><c t="str"><v>a&lt;b</v></c><c t="s"><v>99</v></c></row>' +
  '</sheetData></worksheet>';

describe('readResultsFile', () => {
  it('reads the first worksheet of an .xlsx, with shared and inline strings', () => {
    const file = zip({
      'xl/workbook.xml': WORKBOOK,
      'xl/_rels/workbook.xml.rels': RELS,
      'xl/sharedStrings.xml': SHARED,
      'xl/worksheets/results.xml': SHEET,
    });
    expect(readResultsFile(file)).toEqual([
      ['Bib', '', 'Name'],
      ['12', '', 'Al & Co éA&nbsp;', ''],
      ['7', 'a<b', ''],
    ]);
  });

  it('finds the sheet with relationship attributes in either order, or by its usual name', () => {
    const swapped =
      '<Relationships><Relationship Target="/xl/worksheets/results.xml" Id="rId7"/></Relationships>';
    const sheet =
      '<worksheet><sheetData><row><c t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>';
    expect(
      readResultsFile(
        zip({
          'xl/workbook.xml': WORKBOOK,
          'xl/_rels/workbook.xml.rels': swapped,
          'xl/worksheets/results.xml': sheet,
        }),
      ),
    ).toEqual([['x']]);
    expect(readResultsFile(zip({ 'xl/worksheets/sheet1.xml': sheet }, { store: true }))).toEqual([
      ['x'],
    ]);
  });

  it('reads CSV and UTF-16 text exports', () => {
    expect(readResultsFile(Buffer.from('a'))).toEqual([['a']]);
    expect(readResultsFile(Buffer.from('Bib,Name\n1,Zoë'))).toEqual([
      ['Bib', 'Name'],
      ['1', 'Zoë'],
    ]);
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Bib\tName', 'utf16le')]);
    expect(readResultsFile(le)).toEqual([['Bib', 'Name']]);
    const be = Buffer.concat([
      Buffer.from([0xfe, 0xff]),
      Buffer.from('Bib\tName', 'utf16le').swap16(),
    ]);
    expect(readResultsFile(be)).toEqual([['Bib', 'Name']]);
  });

  it('explains files it cannot read', () => {
    expect(() => readResultsFile(new Uint8Array())).toThrow(/empty/);
    expect(() => readResultsFile(new Uint8Array(MAX_RESULTS_FILE_BYTES + 1))).toThrow(/too big/);
    const xls = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]);
    expect(() => readResultsFile(xls)).toThrow(/\.xls/);
    expect(() => readResultsFile(Buffer.from([0x50, 0x4b, 3, 4, 0, 0]))).toThrow(/damaged/);
    expect(() => readResultsFile(Buffer.from('PNG\u0000\u0001'))).toThrow(/doesn’t look like/);
    expect(() => readResultsFile(zip({ 'xl/workbook.xml': WORKBOOK }))).toThrow(/no worksheets/);
    expect(() => readResultsFile(zip({ 'other.txt': 'x' }))).toThrow(/no worksheets/);
    expect(() =>
      readResultsFile(zip({ 'xl/workbook.xml': WORKBOOK, 'xl/_rels/workbook.xml.rels': RELS })),
    ).toThrow(/no worksheets/);
    expect(() => readResultsFile(zip({ 'xl/worksheets/sheet1.xml': 'x' }, { method: 12 }))).toThrow(
      /compression/,
    );
    const broken = zip({ 'xl/worksheets/sheet1.xml': 'x' });
    broken.writeUInt32LE(0, broken.length - 22 - 46 - 'xl/worksheets/sheet1.xml'.length);
    expect(() => readResultsFile(broken)).toThrow(/damaged/);
  });
});
