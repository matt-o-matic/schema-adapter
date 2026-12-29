// Layouts of price lists in PDF files. The documents are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDocument } from '@matt-o-matic/schema-adapter';
import { drawPdf, ruled } from './helpers.js';

const read = async marks => (await readDocument(drawPdf([marks]))).tables;
const cells = table => table.rows.map(row => row.cells.map(cell => cell ?? ''));
/** One row of texts, with one x for each text. */
const line = (y, xs, texts, size) => texts.flatMap((text, index) => text ? [['t', xs[index], y, text, size]] : []);

test('reads the names of the columns in a box with round corners', async () => {
  const xs = [50, 150, 330, 450], [left, right, top, bottom, r] = [50, 450, 692, 672, 5];
  const round = `${left + r} ${top} m ${right - r} ${top} l ${right} ${top} ${right} ${top} ${right} ${top - r} c ${right} ${bottom} l ${left} ${bottom} l ${left} ${top - r} l ${left} ${top} ${left} ${top} ${left + r} ${top} c S`;
  const rows = [['K-100', 'Wall hook', '4.10'], ['K-200', 'Door hook', '5.20'], ['K-300', 'Coat rail', '9.90'], ['K-400', 'Towel rail', '12.40']];
  const [table] = await read([
    ['path', round], ...xs.map(x => ['l', x, 105, x, 200]), ...[140, 160, 180, 200].map(y => ['l', 50, y, 450, y]),
    ...line(114, [60, 160, 340], ['Article', 'Name', 'Price']), ...rows.flatMap((row, index) => line(134 + index * 20, [60, 160, 340], row))
  ]);
  assert.deepEqual(table.columns, ['Article', 'Name', 'Price']);
  assert.deepEqual(cells(table), rows);
});

test('keeps a name of two lines in one cell if each line has a shade of its own in the shaded cell', async () => {
  const shade = (y, lines) => [[50, 200], [250, 80], [330, 100]].flatMap(([x, width]) => [['b', x, y - 8, width, lines * 10, 0.8], ...Array.from({ length: lines }, (_, index) => ['b', x + 5, y - 8 + index * 10, width - 10, 10, 0.8])]);
  const xs = [55, 255, 335];
  const tables = await read([
    ...shade(100, 2), ...line(100, xs, ['Zinc cream 5% with', '30', '323']), ...line(110, xs, ['almond oil']),
    ...line(120, xs, ['Zinc cream 10%', '30', '410']),
    ...shade(130, 2), ...line(130, xs, ['Sun lotion factor 30', '100', '870']), ...line(140, xs, ['without perfume']),
    ...line(150, xs, ['Sun lotion factor 50', '100', '990']),
    ...shade(160, 1), ...line(160, xs, ['Lip balm', '5', '120'])
  ]);
  assert.equal(tables.length, 1);
  // The first row holds a pack size that comes again below, so it is not a header.
  assert.deepEqual(tables[0].columns, ['Column 1', 'Column 2', 'Column 3']);
  assert.deepEqual(cells(tables[0]), [
    ['Zinc cream 5% with almond oil', '30', '323'], ['Zinc cream 10%', '30', '410'], ['Sun lotion factor 30 without perfume', '100', '870'],
    ['Sun lotion factor 50', '100', '990'], ['Lip balm', '5', '120']
  ]);
});
