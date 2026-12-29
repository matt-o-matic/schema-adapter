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

test('rows of two lists between the same lines are not repeated', async () => {
  // The left list has no lines between some of its rows. The lines beside them belong to the right list.
  const names = ['Size', 'Weight', 'Price'], left = [50, 110, 170], right = [250, 310, 370];
  const item = (kind, index) => [`${kind}${index}X4`, `${index + 10}`, `${index + 60}.00`];
  const marks = [50, 110, 170, 230, 250, 310, 370, 430].map(x => ['l', x, 90, x, 90 + 14 * 11]);
  for (let line = 0; line < 12; line++) {
    const y = 90 + line * 14;
    // Two borders in three are missing on one side.
    if (line < 2 || line > 9 || line % 3 === 0) marks.push(['l', 50, y, 230, y]);
    if (line < 2 || line > 9 || line % 3 !== 0) marks.push(['l', 250, y, 430, y]);
    marks.push(['l', 230, y, 250, y]);
  }
  marks.push(...row(100, left, names), ...row(100, right, names));
  for (let index = 0; index < 10; index++) {
    if (index !== 4) marks.push(...row(114 + index * 14, left, item('W', index)));
    if (index !== 7) marks.push(...row(114 + index * 14, right, item('M', index)));
  }
  const rows = (await read(marks)).flatMap(table => table.rows);
  const expected = [...range(10, index => index).filter(index => index !== 4).map(index => item('W', index)), ...range(10, index => index).filter(index => index !== 7).map(index => item('M', index))];
  assert.deepEqual(rows.map(cells => cells.slice(0, 3)).sort(), expected.sort());
});

test('text and lines outside the page are left out', async () => {
  const xs = [50, 130, 330, 400];
  const rows = [['Code', 'Description', 'Price'], ['A1', 'Bucket', '4.00'], ['A2', 'Ladder', '59.00'], ['A3', 'Rope', '12.00']];
  const list = rows.flatMap((cells, index) => row(110 + index * 14, xs.map(x => x + 2), cells));
  // The page is a part of a larger sheet, with the prices of last year beside this list.
  const other = range(4, index => row(110 + index * 14, [642, 702], index ? [`A${index}`, `${index}.99`] : ['Code', 'Old price'])).flat();
  const ys = range(5, index => 100 + index * 14);
  assert.deepEqual(await read([...ruled(xs, ys), ...list, ...other, ...ruled([640, 700, 760], ys)]), [{ columns: rows[0], rows: rows.slice(1) }]);
  // A list without lines is lost, if the lines outside the page count.
  for (const outside of [[640, 700, 760], [-140, -80, -20]]) assert.deepEqual(await read([...list, ...other, ...ruled(outside, ys)]), [{ columns: rows[0], rows: rows.slice(1) }]);
});

test('the borders of a header also divide the list below it', async () => {
  // The mark in the third column stands close to the price. Read as one text, "1 349.98" is another amount.
  const xs = [50, 130, 300, 330, 390];
  const names = ['Item', 'Description', 'Mark', 'Price'];
  const marks = [...ruled(xs, [90, 104]), ...row(100, xs.map(x => x + 2), names),
    ...range(8, index => [...row(116 + index * 12, [52, 132], [`70000${index}`, `Panel ${index + 1}`]), ...(index % 2 ? [['r', 329, 116 + index * 12, '1']] : []), ['r', 356, 116 + index * 12, `${340 + index}.98`]]).flat()];
  assert.deepEqual(await read(marks), [{ columns: names, rows: range(8, index => [`70000${index}`, `Panel ${index + 1}`, index % 2 ? '1' : '', `${340 + index}.98`]) }]);
});

test('the frame of a picture that touches a table is not a part of it', async () => {
  const xs = [60, 140, 300, 360];
  const names = ['Code', 'Description', 'Price'];
  const marks = [['t', 60, 60, 'Garden pumps', 14], ['t', 270, 92, 'TARIFF 8413'], ['l', 260, 40, 560, 40], ['l', 260, 40, 260, 112], ['l', 560, 40, 560, 112], ['l', 260, 112, 560, 112],
    ...ruled(xs, range(5, index => 100 + index * 14)), ...row(110, xs.map(x => x + 2), names), ...range(3, index => row(124 + index * 14, xs.map(x => x + 2), [`P${index}`, `Pump ${index}`, `${index + 80}.00`])).flat()];
  assert.deepEqual(await read(marks), [{ columns: names, rows: range(3, index => [`P${index}`, `Pump ${index}`, `${index + 80}.00`]) }]);
});

test('the first record of a list without names is a record', async () => {
  const xs = [50, 120, 300, 360];
  const cells = index => [`SA ${810 + index}`, `Coil ${index + 1} mm`, `${45 + index} €HT`];
  const marks = [...ruled(xs, range(6, index => 100 + index * 14)), ...range(5, index => row(110 + index * 14, xs.map(x => x + 2), cells(index))).flat()];
  const [table] = await read(marks);
  assert.deepEqual(table.rows, range(5, cells));
});

test('rows with words for a price and no line between them stay apart', async () => {
  const xs = [50, 150, 230, 320];
  const marks = [...xs.map(x => ['l', x, 90, x, 160]), ...[90, 104, 118, 160].map(y => ['l', 50, y, 320, y]),
    ...row(100, xs.map(x => x + 2), ['Type', 'Size', 'Price']), ...row(114, xs.map(x => x + 2), ['Plate', '#2', '40.00']),
    ...row(132, xs.map(x => x + 2), ['Coil', '#3 - #8', 'On request']), ...row(146, xs.map(x => x + 2), ['Straight bar', '#3 - #8', 'On request'])];
  const [table] = await read(marks);
  assert.deepEqual(table.rows, [['Plate', '#2', '40.00'], ['Coil', '#3 - #8', 'On request'], ['Straight bar', '#3 - #8', 'On request']]);
});

test('texts that run far under the next column do not hide that column', async () => {
  const xs = [40, 90, 180, 330];
  const marks = [...row(100, xs, ['Code', 'Supplier', 'Brand', 'Price']), ...range(14, index => row(114 + index * 14, xs, [`B${index + 10}`, index % 3 ? 'Hill Farm' : 'Old Valley Trading Company (12)', `Cider ${index + 1}`, `${index + 20}.50`])).flat()];
  const [table] = await read(marks);
  assert.deepEqual(table.columns, ['Code', 'Supplier', 'Brand', 'Price']);
  assert.deepEqual(table.rows.map(cells => cells[2]), range(14, index => `Cider ${index + 1}`));
});

test('a title in another font is not a part of the row above it', async () => {
  // The titles stand under the descriptions, as far from the row above as from the row below.
  const xs = [50, 130, 330];
  const item = index => [`90${index + 10}`, `Pipe ${index + 1} mm`, `${index + 3}.40`];
  const marks = [...row(100, xs, ['Code', 'Description', 'Price'])];
  let y = 100;
  range(9, index => {
    if (index % 3 === 0) marks.push(['t', 130, y += 9, `GROUP ${'ABC'[index / 3]}`, 8, true]);
    marks.push(...row(y += 9, xs, item(index)));
  });
  const [table] = await read(marks);
  assert.deepEqual(table.rows.map(cells => cells.slice(0, 3)), range(9, item));
});

test('the second line of a description can have another font', async () => {
  const xs = [50, 130, 330];
  const marks = [...row(100, xs, ['Code', 'Description', 'Price']), ...range(6, index => [['t', 50, 116 + index * 24, `C${index}`], ['t', 130, 116 + index * 24, `Chair ${index}`, 8, true], ['t', 130, 125 + index * 24, 'oak and leather'], ['t', 330, 116 + index * 24, `${index + 60}.00`]]).flat()];
  const [table] = await read(marks);
  assert.deepEqual(table.rows, range(6, index => [`C${index}`, `Chair ${index} oak and leather`, `${index + 60}.00`]));
});

test('the title and the date of a page are not names of columns', async () => {
  const xs = [40, 90, 240, 300, 360];
  const names = ['Code', 'Supplier', 'Age', 'Size', 'Price'];
  // Every second row has a shaded box behind it.
  const marks = [['t', 90, 80, 'Quarterly list', 14], ['t', 236, 88, 'May 1, 2026', 10], ...range(5, index => ['b', 36, 105 + index * 28, 380, 14, '0.9']),
    ...row(100, xs, names), ...range(10, index => row(115 + index * 14, xs, [`D${index}`, `Farm ${index}`, `${index}Y`, '.75L', `${index + 11}.95`])).flat()];
  assert.deepEqual(await read(marks), [{ columns: names, rows: range(10, index => [`D${index}`, `Farm ${index}`, `${index}Y`, '.75L', `${index + 11}.95`]) }]);
});

test('columns without borders beside a column with borders stay apart', async () => {
  const xs = [52, 120, 260, 330, 400];
  const item = index => [`SB${index + 40}`, `Bumper ${index + 1}`, `$${index + 120}.99`, `$${index + 80}.99`, `${index + 41}%`];
  // Lines stand around the whole list and around the fourth column only.
  const marks = [...ruled([50, 325, 390, 440], [100, 100 + 8 * 14]), ...range(8, index => row(110 + index * 14, xs, item(index))).flat()];
  const [table] = await read(marks);
  assert.deepEqual(table.rows, range(8, item));
});

test('items with an empty space between them in one box are rows', async () => {
  const xs = [40, 200, 300, 400, 520];
  const item = (y, code, number, size, order) => [...row(y, [202, 302, 402], [code, size, order]), ['t', 202, y + 11, number]];
  const marks = [...ruled(xs, [80, 100, 240, 360]), ...row(94, xs.slice(0, 4).map(x => x + 2), ['Description', 'Code', 'Size', 'Order']),
    ['t', 42, 116, 'Fuse, dual sensing'], ...item(116, '7-49-60', '5000770', '8 Amp', 'RT 58C05'), ...item(156, '7-49-61', '5000771', '15 Amp', 'RT 58C08'), ...item(196, '7-49-62', '5000772', '25 Amp', 'RT 58C10'),
    ['t', 42, 256, 'Fuse, current sensing'], ...item(256, '7-49-65', '5000773', '40 Amp', 'RT 53C12'), ...item(296, '7-49-66', '5000774', '65 Amp', 'RT 53C14')];
  const [table] = await read(marks);
  assert.deepEqual(table.rows.map(cells => cells.slice(1, 4)), [['7-49-60 5000770', '8 Amp', 'RT 58C05'], ['7-49-61 5000771', '15 Amp', 'RT 58C08'], ['7-49-62 5000772', '25 Amp', 'RT 58C10'], ['7-49-65 5000773', '40 Amp', 'RT 53C12'], ['7-49-66 5000774', '65 Amp', 'RT 53C14']]);
});

test('one item with paragraphs in one box stays one row', async () => {
  const xs = [40, 120, 320, 400];
  const at = xs.slice(0, 3).map(x => x + 2);
  const marks = [...ruled(xs, [80, 100, 170, 240]), ...row(94, at, ['Code', 'Description', 'Price']),
    ...row(112, at, ['PX-10', 'Pump of 10 bar', '80.00']), ['t', 122, 134, 'For garden and pool.'], ['t', 122, 156, 'With a 3-pin plug.'],
    ...row(182, at, ['PX-20', 'Pump of 20 bar', '95.00']), ['t', 122, 204, 'For wells.'], ['t', 122, 226, 'With a 5-pin plug.']];
  assert.deepEqual(await read(marks), [{ columns: ['Code', 'Description', 'Price'], rows: [['PX-10', 'Pump of 10 bar For garden and pool. With a 3-pin plug.', '80.00'], ['PX-20', 'Pump of 20 bar For wells. With a 5-pin plug.', '95.00']] }]);
});

test('a row that is printed two times at the same place is read one time', async () => {
  const xs = [50, 130, 330, 400];
  const rows = [['Line', 'Description', 'Price'], ['1', 'Buffer 7.00 20 mL', '20.30'], ['2', 'Beaker 50 mL', '9.42'], ['3', 'Test strips', '12.15']];
  // The second print of the first record misses some letters.
  const marks = [...ruled(xs, range(5, index => 100 + index * 14)), ...rows.flatMap((cells, index) => row(110 + index * 14, xs.map(x => x + 2), cells)), ...row(124, xs.map(x => x + 2), ['1', 'B ff', '20 30'])];
  assert.deepEqual(await read(marks), [{ columns: rows[0], rows: rows.slice(1) }]);
});
