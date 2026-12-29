// Price lists as PDF: tables with drawn lines, without lines, and side by side. All data is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDocument } from '@matt-o-matic/schema-adapter';
import { drawPdf, ruled } from './helpers.js';

const range = (count, make) => Array.from({ length: count }, (_, index) => make(index));
const read = async (...pages) => (await readDocument(drawPdf(pages))).tables.map(table => ({ columns: table.columns, rows: table.rows.filter(row => !row.problem).map(row => row.cells) }));
const row = (y, xs, cells) => cells.flatMap((cell, index) => cell ? [['t', xs[index], y, cell]] : []);

test('drawn lines keep tight columns apart', async () => {
  // The text of one cell ends less than a space before the next cell starts.
  const xs = [40, 82, 200, 240, 290];
  const rows = [['Item', 'Description', 'Pack', 'Price'], ['AB-10042', 'Hex bolt M4 zinc plated 40', '100/box', '12.50'], ['AB-10043', 'Hex bolt M5 zinc plated 50', '100/box', '1,214.00'], ['AB-10044', 'Washer', '', '0.75']];
  const marks = [...ruled(xs, range(5, index => 100 + index * 14)), ...rows.flatMap((cells, index) => row(110 + index * 14, xs.map(x => x + 1), cells))];
  assert.deepEqual(await read(marks), [{ columns: rows[0], rows: rows.slice(1) }]);
});

test('a wrapped cell stays one cell, and text in the middle of a merged cell goes to every row', async () => {
  const xs = [40, 120, 280, 340];
  const marks = [
    ['l', 40, 100, 340, 100], ['l', 40, 114, 340, 114], ['l', 40, 142, 340, 142], ['l', 120, 156, 340, 156], ['l', 40, 170, 340, 170],
    ...xs.map(x => ['l', x, 100, x, 170]),
    ...row(110, [42, 122, 282], ['Series', 'Description', 'Price']),
    ...row(124, [42, 122, 282], ['S1', 'Garden hose with a brass', '20.00']), ['t', 122, 134, 'nozzle and a reel'],
    ['t', 42, 159, 'S2'], ...row(152, [42, 122, 282], ['', 'Rake', '9.00']), ...row(166, [42, 122, 282], ['', 'Spade', '11.00'])
  ];
  assert.deepEqual(await read(marks), [{ columns: ['Series', 'Description', 'Price'], rows: [['S1', 'Garden hose with a brass nozzle and a reel', '20.00'], ['S2', 'Rake', '9.00'], ['S2', 'Spade', '11.00']] }]);
});

test('lists side by side become one list, with and without lines', async () => {
  const names = ['Code', 'Size', 'Price'];
  const item = index => [`K${100 + index}`, `${index + 1} in`, `${index + 2}.25`];
  const half = (x, from, lined) => [
    ...(lined ? ruled([x, x + 50, x + 100, x + 150], range(12, index => 90 + index * 14)) : []),
    ...row(100, [x + 2, x + 52, x + 102], names),
    ...range(10, index => row(114 + index * 14, [x + 2, x + 52, x + 102], item(from + index))).flat()
  ];
  for (const lined of [true, false]) {
    assert.deepEqual(await read([...half(50, 0, lined), ...half(330, 10, lined)]), [{ columns: names, rows: range(20, item) }], lined ? 'with lines' : 'without lines');
  }
});

test('section titles between the rows become a column', async () => {
  const xs = [50, 130, 330];
  const marks = [...row(100, xs, ['Code', 'Description', 'Price']), ['t', 50, 116, 'HAND TOOLS'], ...row(130, xs, ['H1', 'Hammer', '18.00']), ...row(144, xs, ['H2', 'Chisel', '9.50']),
    ['t', 50, 160, 'POWER TOOLS'], ...row(174, xs, ['P1', 'Drill', '89.00']), ...row(188, xs, ['P2', 'Sander', '65.00'])];
  assert.deepEqual(await read(marks), [{ columns: ['Code', 'Description', 'Price', 'Section'], rows: [['H1', 'Hammer', '18.00', 'HAND TOOLS'], ['H2', 'Chisel', '9.50', 'HAND TOOLS'], ['P1', 'Drill', '89.00', 'POWER TOOLS'], ['P2', 'Sander', '65.00', 'POWER TOOLS']] }]);
});

test('dot leaders are not text', async () => {
  const marks = [...row(100, [50, 300], ['Product', 'Price']), ...range(5, index => [['t', 50, 116 + index * 14, `Part ${index + 1} ${'.'.repeat(60)}`], ['r', 330, 116 + index * 14, `${index + 1}.50`]]).flat()];
  assert.deepEqual(await read(marks), [{ columns: ['Product', 'Price'], rows: range(5, index => [`Part ${index + 1}`, `${index + 1}.50`]) }]);
});

test('a currency sign in its own place stays with its amount', async () => {
  const marks = [...row(100, [50, 120, 300], ['Code', 'Name', 'Price']), ...range(5, index => [...row(116 + index * 14, [50, 120, 296], [`C${index}`, `Lamp ${index}`, '$']), ['r', 340, 116 + index * 14, `${index * 40 + 7}.00`]]).flat()];
  const [table] = await read(marks);
  assert.deepEqual(table.columns, ['Code', 'Name', 'Price']);
  assert.deepEqual(table.rows.map(cells => cells[2].replace(/\s/g, '')), range(5, index => `$${index * 40 + 7}.00`));
});

test('a label over several columns is part of their names', async () => {
  const xs = [40, 100, 160, 220, 280];
  const marks = [
    ['l', 40, 100, 280, 100], ['l', 100, 114, 280, 114], ...range(4, index => ['l', 40, 128 + index * 14, 280, 128 + index * 14]),
    ['l', 40, 100, 40, 170], ['l', 100, 100, 100, 170], ['l', 160, 114, 160, 170], ['l', 220, 100, 220, 170], ['l', 280, 100, 280, 170],
    ['t', 42, 124, 'Size'], ['t', 130, 110, 'Copper'], ['t', 222, 124, 'Steel'], ['t', 102, 124, 'Type L'], ['t', 162, 124, 'Type M'],
    ...range(3, index => row(138 + index * 14, xs.map(x => x + 2), [`${index + 1} in`, `${index + 4}.10`, `${index + 3}.20`, `${index + 2}.30`])).flat()
  ];
  const [table] = await read(marks);
  assert.deepEqual(table.columns.map(name => name.replace(/\s+/g, ' ')), ['Size', 'Copper Type L', 'Copper Type M', 'Steel']);
  assert.deepEqual(table.rows, range(3, index => [`${index + 1} in`, `${index + 4}.10`, `${index + 3}.20`, `${index + 2}.30`]));
});

test('a turned page reads as the reader sees it', async () => {
  const xs = [50, 200, 400];
  const marks = [...row(100, xs, ['Code', 'Name', 'Price']), ...range(4, index => row(116 + index * 14, xs, [`T${index}`, `Table ${index}`, `${index + 1}00.00`])).flat()];
  const { tables: [table] } = await readDocument(drawPdf([marks], { rotate: 90 }));
  assert.deepEqual([table.columns, table.rows.map(item => item.cells)], [['Code', 'Name', 'Price'], range(4, index => [`T${index}`, `Table ${index}`, `${index + 1}00.00`])]);
});

test('the next page continues the list without a header', async () => {
  const xs = [40, 100, 260, 320];
  const page = (rows, top) => [...ruled(xs, range(rows.length + 1, index => top + index * 14)), ...rows.flatMap((cells, index) => row(top + 10 + index * 14, xs.map(x => x + 2), cells))];
  const item = index => [`N${index}`, `Nail ${index}`, `${index}.05`];
  assert.deepEqual(await read(page([['Code', 'Name', 'Price'], ...range(8, item)], 100), page(range(4, index => item(index + 8)), 40)), [{ columns: ['Code', 'Name', 'Price'], rows: range(12, item) }]);
});

test('shaded boxes behind the rows are not lines of the table', async () => {
  const xs = [50, 150, 350];
  const marks = [['b', 0, 0, 612, 792, 1], ...range(6, index => index % 2 ? [['b', 45, 106 + index * 14, 400, 14, 0.9]] : []).flat(), ...row(100, xs, ['Code', 'Name', 'Price']), ...range(6, index => row(116 + index * 14, xs, [`B${index}`, `Box ${index}`, `${index}.99`])).flat()];
  assert.deepEqual(await read(marks), [{ columns: ['Code', 'Name', 'Price'], rows: range(6, index => [`B${index}`, `Box ${index}`, `${index}.99`]) }]);
});

test('two tables with other names are not stacked, and prose in two columns is not a table', async () => {
  const xs = [50, 150, 350];
  const list = (top, names, make) => [...row(top, xs, names), ...range(5, index => row(top + 16 + index * 14, xs, make(index))).flat()];
  const tables = await read([...list(100, ['Code', 'Name', 'Price'], index => [`A${index}`, `Bulb ${index}`, `${index}.10`]), ['t', 50, 230, 'The rates for work on your site are in the next list, and they include the travel to you.'], ...list(260, ['Trade', 'Town', 'Hourly rate'], index => [`Trade ${index}`, `Town ${index}`, `${index + 60}.00`])]);
  assert.deepEqual(tables.map(table => table.columns), [['Code', 'Name', 'Price'], ['Trade', 'Town', 'Hourly rate']]);
  const words = 'the order leaves our store after the payment and the carrier brings it to the door in a few days';
  const prose = range(14, index => [['t', 50, 100 + index * 12, words.slice(index, index + 50)], ['t', 320, 100 + index * 12, words.slice(index + 20, index + 70)]]).flat();
  assert.deepEqual(await read(prose), []);
});

test('text that runs under the next cell ends where that cell starts', async () => {
  // Spreadsheet programs draw all of a long text and hide the end with a clip.
  const xs = [40, 100, 200, 260];
  const marks = [...ruled(xs, range(5, index => 100 + index * 14)), ...row(110, [42, 102, 202], ['Code', 'Name', 'Price']),
    ...row(124, [42, 102, 202], ['Q1', 'Garden chair with arms and a high back', '45.00']), ...row(138, [42, 102, 202], ['Q2', 'Stool', '15.00']), ...row(152, [42, 102, 202], ['Q3', 'Bench', '95.00'])];
  const [table] = await read(marks);
  assert.deepEqual(table.rows.map(cells => [cells[0], cells[2]]), [['Q1', '45.00'], ['Q2', '15.00'], ['Q3', '95.00']]);
  assert.match(table.rows[0][1], /^Garden chair with/);
});
