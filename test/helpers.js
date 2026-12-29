import { readFileSync } from 'node:fs';
import { crc32, deflateRawSync } from 'node:zlib';

const at = path => new URL(`../${path}`, import.meta.url);
export const sample = name => ({ bytes: new Uint8Array(readFileSync(at(`samples/${name}`))), fileName: name });
export const fixture = name => ({ bytes: new Uint8Array(readFileSync(at(`test/fixtures/${name}`))), fileName: name });
export const sampleSchema = name => JSON.parse(readFileSync(at(`samples/schemas/${name}.json`), 'utf8'));
export const text = (content, fileName) => ({ bytes: new TextEncoder().encode(content), fileName });

/** A table in the form that readDocument returns. */
export const table = (columns, rows, extra = {}) => ({
  id: 'T1', label: 'T', kind: 'delimited', sheet: null, headerRow: 1, headerSuspect: false, titles: [], columns,
  columnIndexes: columns.map((_, index) => index), notes: [], review: null,
  rows: rows.map((cells, index) => ({ row: index + 2, page: null, cells })), ...extra
});

/** Writes a zip file. `declared` sets a false uncompressed size, for hostile files. */
export function zip(entries, comment = '') {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, content, { declared, flags = 0 } = {}] of entries) {
    const path = Buffer.from(name), data = Buffer.from(content), packed = deflateRawSync(data);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); common.writeUInt16LE(flags, 2); common.writeUInt16LE(8, 4);
    common.writeUInt32LE(crc32(data), 10); common.writeUInt32LE(packed.length, 14); common.writeUInt32LE(declared ?? data.length, 18);
    common.writeUInt16LE(path.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), common, path, packed]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail.subarray(0, 14), path]));
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1'); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(comment.length, 20);
  return new Uint8Array(Buffer.concat([...locals, directory, end, Buffer.from(comment, 'latin1')]));
}

const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const letters = index => (index >= 26 ? letters(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + (index % 26));

/** Builds a workbook from { sheetName: rows }. A cell is a value, or { xml } for raw cell XML. */
export function workbook(sheets, { styles = '<styleSheet/>', extra = [], sheetXml = {} } = {}) {
  const names = Object.keys(sheets);
  const sheet = (rows, name) => `<worksheet><sheetData>${rows.map((cells, r) => `<row r="${r + 1}">${cells.map((value, c) => {
    const ref = `${letters(c)}${r + 1}`;
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') return value.xml.replace('REF', ref);
    if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`;
    if (typeof value === 'boolean') return `<c r="${ref}" t="b"><v>${Number(value)}</v></c>`;
    return `<c r="${ref}" t="inlineStr"><is><t>${escape(value)}</t></is></c>`;
  }).join('')}</row>`).join('')}</sheetData>${sheetXml[name] ?? ''}</worksheet>`;
  return zip([
    ['[Content_Types].xml', '<Types/>'],
    ['xl/workbook.xml', `<workbook><sheets>${names.map((name, i) => `<sheet name="${escape(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<Relationships>${names.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
    ['xl/styles.xml', styles],
    ...names.map((name, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheet(sheets[name], name)]),
    ...extra
  ]);
}

const WIDTHS = { '.': 278, ',': 278, ' ': 278, '-': 333, '/': 278, '$': 556 };
const widthOf = (value, size) => [...value].reduce((sum, char) => sum + (WIDTHS[char] ?? 556), 0) * size / 1000;

/**
 * Draws a PDF. Each page is a list of marks, with y from the top of the page:
 * ['t', x, y, text, size?, font?] is text from the left (font: true is bold, 3 is another font, 4 is a font for marks without Unicode names), ['r', x, y, text, size?] is text that ends at x (digits and points only),
 * ['l', x0, y0, x1, y1] is a line, and ['b', x, y, width, height, gray] is a filled box.
 */
export function drawPdf(pages, { rotate = 0 } = {}) {
  const [width, height] = [612, 792];
  const escaped = value => value.replace(/[\\()]/g, '\\$&').replace(/€/g, '\x80');
  const mark = ([kind, x, y, a, b, c]) => {
    if (kind === 'path') return x; // drawing commands, with y from the bottom
    if (kind === 'l') return `${x} ${height - y} m ${a} ${height - b} l S`;
    if (kind === 'b') return `${c} g ${x} ${height - y - b} ${a} ${b} re f 0 g`;
    const size = b ?? 8;
    return `BT /F${c === true ? 2 : c || 1} ${size} Tf 1 0 0 1 ${kind === 'r' ? x - widthOf(a, size) : x} ${height - y} Tm (${escaped(a)}) Tj ET`;
  };
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(' ');
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${kids}]/Count ${pages.length}>>`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>'];
  // A turned page is drawn sideways, as a landscape table in a portrait file.
  const turn = rotate === 90 ? `0 1 -1 0 ${height} 0 cm\n` : '';
  const box = rotate === 90 ? [height, width] : [width, height];
  pages.forEach((marks, index) => {
    const stream = `0.5 w\n${turn}${marks.map(mark).join('\n')}`;
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${box.join(' ')}]/Rotate ${rotate}/Contents ${5 + index * 2} 0 R/Resources<</Font<</F1 3 0 R/F2<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>/F3<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>/F4<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding/ToUnicode ${4 + pages.length * 2} 0 R>>>>>>>>`, `<</Length ${stream.length}>>stream\n${stream}\nendstream`);
  });
  const codes = '/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfrange <20> <FE> <F020> endbfrange endcmap end';
  objects.push(`<</Length ${codes.length}>>stream\n${codes}\nendstream`);
  let out = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => { const start = out.length; out += `${index + 1} 0 obj${object}endobj\n`; return start; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(start => `${String(start).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return { bytes: new Uint8Array(Buffer.from(out, 'latin1')), fileName: 'list.pdf' };
}

/** The lines of a table: every row and every column edge from (x0, y0). */
export function ruled(xs, ys) {
  return [...ys.map(y => ['l', xs[0], y, xs.at(-1), y]), ...xs.map(x => ['l', x, ys[0], x, ys.at(-1)])];
}
