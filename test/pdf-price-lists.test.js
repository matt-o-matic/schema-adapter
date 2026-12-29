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

test('gives each article in a box its own row, with the name that they share', async () => {
  const xs = [50, 230, 310, 380, 440], text = [55, 235, 315, 385];
  const ys = [100, 120, 146, 172, 210];
  const [table] = await read([
    ...ruled(xs, ys), ...line(113, text, ['Product', 'Item', 'Pack', 'Case']),
    ...line(136, text, ['Garlic salt']), ...line(131, text, ['', '140058', '9 LB', '4']), ...line(141, text, ['', '146506', '30 LB', '1']),
    ...line(162, text, ['Onion salt', '141359', '2 LB', '12']),
    // A bold name with a text of two lines under it, beside three articles.
    ...line(181, text, ['', '4002CM', '4 OZ', '30']), ...line(191, text, ['', '4202CM', '2 OZ', '30']), ...line(201, text, ['', '4302CM', '1 OZ', '24']),
    ['t', 55, 181, 'Berry tea', 8, true], ['t', 55, 191, 'Green tea with the taste of'], ['t', 55, 201, 'blackberries and flowers.']
  ]);
  const tea = 'Berry tea Green tea with the taste of blackberries and flowers.';
  assert.deepEqual(table.columns, ['Product', 'Item', 'Pack', 'Case']);
  assert.deepEqual(cells(table), [
    ['Garlic salt', '140058', '9 LB', '4'], ['Garlic salt', '146506', '30 LB', '1'], ['Onion salt', '141359', '2 LB', '12'],
    [tea, '4002CM', '4 OZ', '30'], [tea, '4202CM', '2 OZ', '30'], [tea, '4302CM', '1 OZ', '24']
  ]);
});

test('repeats a merged cell on rows with a border in one column only, and keeps a list with commas in one cell', async () => {
  const xs = [50, 150, 250, 400, 480], text = [55, 155, 255, 405];
  const [table] = await read([
    ...[100, 120, 150, 170, 260, 280].map(y => ['l', 50, y, 480, y]), ...[200, 220, 240].map(y => ['l', 150, y, 250, y]), ...xs.map(x => ['l', x, 100, x, 280]),
    ...line(113, text, ['Family', 'Groups', 'Remark', 'Valid from']),
    ...line(133, text, ['Clamps', 'AB, AC, AD,', 'List 6 plus 8%', '01.02.2022']), ...line(143, text, ['', 'AE, AF', 'List 7 plus 9%', '01.05.2022']),
    ...line(163, text, ['Tools', 'WK', 'List 9', '01.03.2023']),
    ...line(217, text, ['Plastic', '', 'List 11', '01.06.2023']), ...[184, 212, 232, 252].flatMap((y, index) => line(y, text, ['', `pipe ${'PQRS'[index]}`])),
    ...line(273, text, ['Covers', 'HX', 'List 12', '01.07.2023'])
  ]);
  assert.deepEqual(table.columns, ['Family', 'Groups', 'Remark', 'Valid from']);
  assert.deepEqual(cells(table), [
    ['Clamps', 'AB, AC, AD, AE, AF', 'List 6 plus 8% List 7 plus 9%', '01.02.2022 01.05.2022'], ['Tools', 'WK', 'List 9', '01.03.2023'],
    ...['P', 'Q', 'R', 'S'].map(letter => ['Plastic', `pipe ${letter}`, 'List 11', '01.06.2023']), ['Covers', 'HX', 'List 12', '01.07.2023']
  ]);
});

test('does not read colored bars at the edges of a page as a table', async () => {
  const xs = [250, 330, 420, 500], sizes = Array.from({ length: 14 }, (_, index) => [String(index + 1), `${20 + index * 9}.110`, index < 6 ? 'R100' : 'M100']);
  const list = (top, rows) => [
    // The box of a title touches the side of the table.
    ['b', 60, top + 14, 188, 14, 0.8], ...line(top + 24, [64], ['Cable 450/750 V']), ...line(top + 41, [64], ['Two wires, no halogen,']), ...line(top + 51, [64], ['with a copper core']), ...line(top + 65, [64], ['EN 50525']),
    ...ruled(xs, Array.from({ length: rows.length + 2 }, (_, index) => top + index * 14)), ...line(top + 10, [254, 334, 424], ['Size', 'Price', 'Unit']),
    ...rows.flatMap((row, index) => line(top + 24 + index * 14, [254, 334, 424], row))
  ];
  const tables = await read([
    ['b', 0, 0, 30, 700, 0.5], ['b', 582, 0, 30, 700, 0.5], ['b', 0, 0, 612, 20, 0.2],
    ...list(60, sizes.slice(0, 3)), ...list(130, sizes), ...list(360, sizes.slice(0, 2)), ...list(420, sizes)
  ]);
  const rows = tables.flatMap(cells).map(row => row.slice(-3)).filter(row => row[0]);
  assert.deepEqual(rows, [...sizes.slice(0, 3), ...sizes, ...sizes.slice(0, 2), ...sizes]);
  assert.deepEqual(tables[0].columns.slice(-3), ['Size', 'Price', 'Unit']);
});

test('starts a new table where one of the names changes, and reads the names with the columns of the drawn list', async () => {
  const xs = [54, 105, 170, 450, 520, 590], text = [66, 126, 173, 469, 532], over = [56, 113, 172, 452, 522];
  const names = title => ['Code', 'Article number', title, 'Net 0%', 'Net 25%'];
  const list = (top, title, rows) => [...line(top, over, names(title)), ...ruled(xs, Array.from({ length: rows.length + 1 }, (_, index) => top + 20 + index * 11)), ...rows.flatMap((row, index) => line(top + 29 + index * 11, text, row))];
  const one = [['4713', 'P415', 'Repair kit for pumps 3, 4 and 5', '52,29', '65,62'], ['', 'R406', 'Plug', '7,46', '9,36'], ['4714', 'R405', 'Upper rubber cover', '27,95', '35,08']];
  const two = [['', 'K180', 'Corner piece', '19,73', '24,76'], ['', 'S180', 'Straight piece', '14,71', '18,46'], ['4715', 'P601', 'Complete body', '91,41', '114,72']];
  const tables = await read([...line(30, [54, 278, 500], ['Pumps Ltd', 'Phone 555 0100', 'Hand pumps']), ...line(44, [54, 252], ['100 Example Road', 'mail; sales at example']), ...list(80, 'Parts for pumps 3, 4 and 5', one), ...list(160, 'Parts for pump 6 B', two)]);
  assert.deepEqual(tables.map(table => table.columns), [names('Parts for pumps 3, 4 and 5'), names('Parts for pump 6 B')]);
  assert.deepEqual(tables.map(cells), [one, two]);
});

test('keeps the last row of the page before apart from a table with names of its own', async () => {
  const xs = [50, 200, 300, 400, 500], text = [55, 205, 305, 405], names = ['Service', 'Internal', 'External', 'Unit'];
  const tables = await read([
    ...ruled(xs, [60, 80]), ...line(74, text, ['Patient consent', '$60.00', '$72.00', 'per patient']), ['t', 50, 130, 'Samples', 14],
    ...ruled(xs, [150, 170, 190, 210]), ...line(164, text, names), ...line(184, text, ['Tissue', '$300.00', '$360.00', 'per case']), ...line(204, text, ['Blood', '$100.00', '$120.00', 'per case'])
  ]);
  assert.deepEqual(tables.map(cells), [[['Patient consent', '$60.00', '$72.00', 'per patient']], [['Tissue', '$300.00', '$360.00', 'per case'], ['Blood', '$100.00', '$120.00', 'per case']]]);
  assert.deepEqual(tables.map(table => table.columns), [['Column 1', 'Column 2', 'Column 3', 'Column 4'], names]);
});

test('reads turned names, and small text beside large text on one line', async () => {
  const turned = (x, y, text, [a, b]) => ['path', `BT /F1 6 Tf ${a} ${b} ${-b} ${a} ${x} ${792 - y} Tm (${text}) Tj ET`];
  const rows = [['1367', '2024', 'Rivaner', '11,5', '7,50'], ['1536', '2025', 'Riesling', '13,0', '8,50'], ['1386', '2024', 'Lemberger', '12,5', '8,90'], ['1368', '2023', 'Trollinger', '12,0', '9,80']];
  const xs = [120, 160, 210, 330, 380], sizes = [6, 10, 9, 6, 10], drops = [0, 2.8, 1.6, 0, 2.8];
  const body = rows.flatMap((row, index) => row.map((cell, column) => ['t', xs[column], 150 + index * 18 + drops[column], cell, sizes[column]]));
  const names = ['Number', 'Year', 'Wine', 'Alcohol', 'Price'];
  for (const direction of [[0.707, 0.707], [0, 1]]) {
    const [table] = await read([...body, ...names.map((name, index) => turned(xs[index] + (direction[0] ? -3 : 8), 135, name, direction))]);
    assert.deepEqual(table.columns, names);
    assert.deepEqual(cells(table), rows);
  }
});

test('does not put a title without a box into the names below it', async () => {
  const xs = [50, 120, 180, 240, 330, 420], text = [54, 124, 184, 244, 334];
  const [table] = await read([
    ...[70, 100, 120, 140, 160].map(y => ['l', 50, y, 420, y]), ['l', 180, 50, 420, 50], ...xs.map(x => ['l', x, 70, x, 160]), ['l', 180, 50, 180, 70], ['l', 420, 50, 420, 70],
    ['t', 54, 63, 'Rectangular tables'], ['t', 184, 63, 'Table price'],
    ...line(88, text, ['Article', 'Length', 'Oak', 'Birch', 'White']),
    ...[['T170', '700', '100,90', '102,50', '108,80'], ['T171', '800', '158,40', '159,10', '166,00'], ['T172', '900', '122,90', '125,00', '132,50']].flatMap((row, index) => line(114 + index * 20, text, row))
  ]);
  assert.deepEqual(table.columns, ['Article', 'Length', 'Table price Oak', 'Table price Birch', 'Table price White']);
});
