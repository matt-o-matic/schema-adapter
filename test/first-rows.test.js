import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestMapping } from '@matt-o-matic/schema-adapter';
import { buildTables } from '../dist/tables.js';
import { looksOf } from '../dist/looks.js';
import { table } from './helpers.js';

const build = rows => buildTables([{ kind: 'sheet', heading: 'Stock', sheet: 'Stock', rows }]).tables[0];

test('a first row with the values of a record is not a row of names', () => {
  const rows = [['Lena Ode', 'Northern Lamps', 'Blue House', 'LP', 700], ['Rik Vale', 'Second Street', 'Tall Tree', 'LP', 250], ['Mo Tarn', 'Open Water', 'Blue House', 'CD', 90], ['Ana Bly', 'Copper Sun', 'Tall Tree', 'LP', 120], ['The Rooks', 'Low Tide', 'Kite', 'CD', 300], ['Ida Fen', 'Paper Boats', 'Kite', 'LP', 80]];
  const found = build(rows);
  assert.deepEqual([found.headerRow, found.rows.length, found.columns], [null, 6, ['Column 1', 'Column 2', 'Column 3', 'Column 4', 'Column 5']]);
  // Without a number in the first row, many rows must share a text with it.
  const blank = build([['Lena Ode', 'Northern Lamps', 'Blue House', 'LP', null], ...rows.slice(1), ['Lou Marsh', 'Glass', 'Blue House', 'LP', 55]]);
  assert.deepEqual([blank.headerRow, blank.rows.length], [null, 7]);
});

test('names that come again in the table stay the names', () => {
  // The name of a column can be a value too.
  const plain = build([['City', 'MI', 'Members'], ['Alden', 'MI', 12], ['Bern', 'MI', 9], ['Cole', 'MI', 31], ['Dune', 'MI', 7], ['Eden', 'MI', 18]]);
  assert.deepEqual([plain.headerRow, plain.columns], [1, ['City', 'MI', 'Members']]);
  // The names stand over each block.
  const names = ['Site', 'North', 'South', 2024];
  const blocks = build([names, ['Gate', 'Ann', 'Bo', 4], ['Yard', 'Cy', 'Di', 5], ['Shop', 'Ed', 'Flo', 6], names, ['Gate', 'Gus', 'Hal', 7], ['Yard', 'Ina', 'Jo', 8], ['Shop', 'Kai', 'Lee', 9]]);
  assert.deepEqual([blocks.headerRow, blocks.columns[1]], [1, 'North']);
});

test('a title with the sum of its rows is a section title', () => {
  const names = ['Item', 'Description', 'Shop', 'Quantity', 'Price', 'Total'];
  const rows = [names, [null, 'HAND TOOLS', null, null, null, 57], ['H-20', 'Claw hammer', 'Bolt & Co', 2, 12, 24], ['S-11', 'Hand saw', 'Bolt & Co', 3, 11, 33],
    [null, 'SAFETY', null, null, null, 34.5], ['G-1', 'Gloves', 'Kestrel', 5, 4.5, 22.5], ['G-7', 'Goggles', 'Kestrel', 2, 6, 12], [null, 'CLEANING', null, null, null, null], ['B-3', 'Broom', 'Kestrel', 1, 9, 9], [null, 'Dust pan', null, null, null, null], ['B-5', 'Bucket', 'Kestrel', 2, 4, 8]];
  const found = build(rows);
  assert.deepEqual([found.sectionColumn, found.rows.filter(row => !row.problem).map(row => [row.cells[0], row.cells.at(-1)])], ['Section', [['H-20', 'HAND TOOLS'], ['S-11', 'HAND TOOLS'], ['G-1', 'SAFETY'], ['G-7', 'SAFETY'], ['B-3', 'CLEANING'], ['B-5', 'CLEANING']]]);
  assert.match(found.rows[0].problem, /sum of the rows below/);
  // A product with only a total is a record. The amounts below it do not add up to it.
  const products = build(rows.map(row => row[1] === 'HAND TOOLS' ? [null, 'Drill', null, null, null, 80] : row[1] === 'SAFETY' ? [null, 'Lathe', null, null, null, 410] : row));
  assert.deepEqual([products.sectionColumn, products.rows.filter(row => !row.problem).length], [undefined, 8]);
});

test('numbers of shelves are no designators', () => {
  const look = values => looksOf(new Map(values.map(value => [value, 1])), values);
  assert.deepEqual(look(['A-11', 'L-11', 'G-13', 'P-23', 'C-4', 'R-9', 'L-2', 'P-8']), []);
  assert.deepEqual(look(['R1', 'C4', 'L2', 'U8', 'C9']), ['reference designators']);
  assert.deepEqual(look(['R-1, R-2', 'C-4, C-5', 'L-2']), ['reference designators']);
});

test('a column with only a sign fills no target', async () => {
  const schema = { name: 'orders', columns: [{ name: 'item', type: 'string', required: true }, { name: 'unit', type: 'string' }, { name: 'price', type: 'number' }, { name: 'quantity', type: 'number' }] };
  const found = table(['Item', 'Price', 'Column 3', 'Quantity'], [['Wreath', 30, 'x', 2], ['Garland', 48, 'x', 1], ['Bow', 6, 'x', 12]]);
  const field = (target, id) => ({ target, op: id ? 'text' : 'skip', source: id, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 0.6, why: 'x' });
  const provider = { name: 'fake', complete: async () => ({ output: { fields: [field('item', 'c1'), field('unit', 'c3'), field('price', 'c2'), field('quantity', 'c4')] } }) };
  const { fields } = await suggestMapping({ schema, table: found, provider });
  assert.deepEqual([fields.item.source, fields.unit.op, fields.price.source, fields.quantity.source], ['Item', 'skip', 'Price', 'Quantity']);
  assert.match(fields.unit.why, /only the sign "x"/);
});

test('names below a letterhead are found by the numbers below them', () => {
  const letter = [
    ['Fern & Moss Nursery\nOpen Tuesday to Saturday, 8:00 to 16:30, and by appointment', null, null, 'Write to sales@example.com for photos of each plant and for the care sheets', null, null],
    [null, null, null, null, null, null],
    ['The prices on this list are for pickup at the nursery and change with the season', null, null, null, null, null],
    ['Tree', 'Kind', 'Lore', '3 gal', '7 gal', '15 gal'], ['Olive', 'Arbequina', 'Bears early', 50, 95, 180], ['Olive', 'Koroneiki', 'Small fruit', 55, 100, 190], ['Fig', 'Celeste', 'Hardy', 40, 80, 150], ['Fig', 'Kadota', 'Sweet', 42, 85, 160]
  ];
  const found = build(letter);
  assert.deepEqual([found.headerRow, found.columns, found.rows.length], [4, letter[3], 4]);
  // Two lines with little in them, and none of the names is a usual one.
  const plan = build([[null, '(made-up numbers)', null, null], ['Refill planner', null, null, null], ['Good', 'Shelf', 'Pieces sold daily', 'Refill below'], ['Cap', 'A', 4.3, 29], ['Mug', 'B', 6.2, 54], ['Pen', 'A', 11.6, 61], ['Bag', 'C', 2.4, 94]]);
  assert.deepEqual([plan.headerRow, plan.columns[2]], [3, 'Pieces sold daily']);
  // A small table above is a table of its own.
  const two = buildTables([{ kind: 'sheet', heading: 'S', sheet: 'S', rows: [['Shop', 'City'], ['Bolt', 'Alden'], [null, null], ['Tree', 'Kind', 'Small', 'Large'], ['Olive', 'Lucca', 50, 95], ['Fig', 'Celeste', 40, 80], ['Plum', 'Opal', 30, 60]] }]).tables;
  assert.equal(two[0].headerRow, 1);
});

test('one name can be a whole sentence', () => {
  const long = 'Usual weight of one packet, as you find it on the shelf of a supermarket';
  const found = build([
    [null, null, 'Send this form back before the end of the month', null, null, null], [null, null, 'We pack on Monday', null, null, null],
    [null, null, 'Name:', null, null, null], [null, null, 'Street:', null, null, null], [null, null, 'Phone:', null, null, null], [],
    [null, 'Order', 'Cost for 100 g', 'Total', 'Notes', long],
    ['Oats', null, 0.4, 0, null, '500 g'], ['Rice', null, 0.6, 0, 'short grain', '1 kg'], ['Lentils', null, 0.7, 0, null, '500 g'], ['Salt', null, 0.1, 0, null, '750 g']
  ]);
  assert.deepEqual([found.headerRow, found.columns.slice(1), found.rows.length], [7, ['Order', 'Cost for 100 g', 'Total', 'Notes', long], 4]);
});

test('names that change over the prices start another table', () => {
  const found = buildTables([{ kind: 'sheet', heading: 'Stock', sheet: 'Stock', rows: [
    ['House', 'New scents', 'Batch', '30 ml', null], ['Alder', 'Moss', 'F25', 64.5, null], ['Alder', 'Pine', 'F26', 61, null],
    ['House', 'Old scents', 'Batch', '1 ml', '3 ml'], ['Birch', 'Rain', 'C02', 11.5, 35], ['Birch', 'Clay', 'W15', 8.5, 27], ['Birch', 'Rust', 'H01', 4.5, 14]
  ] }]).tables;
  assert.deepEqual(found.map(item => [item.headerRow, item.columns, item.rows.length]), [[1, ['House', 'New scents', 'Batch', '30 ml'], 2], [4, ['House', 'Old scents', 'Batch', '1 ml', '3 ml'], 3]]);
});

test('rows of a CSV file can leave out the empty cells at the end', () => {
  const csv = rows => buildTables([{ kind: 'delimited', rows }]).tables[0];
  const names = ['Item', 'Quantity', 'Link', 'Notes'];
  const whole = [['Tube', '1', 'https://shop.example/tube', 'long'], ['Cap', '2', 'https://shop.example/cap', 'red'], ['Clip', '9', 'https://shop.example/clip', 'steel']];
  const short = [['Knob', '4', 'https://shop.example/knob'], ['Lamp', '6', 'https://shop.example/lamp'], ['Wire', '3', 'https://shop.example/wire']];
  const found = csv([names, ...whole, ...short]);
  assert.deepEqual(found.rows.map(row => [row.cells[0], row.cells[3], row.problem]).slice(3), [['Knob', null, undefined], ['Lamp', null, undefined], ['Wire', null, undefined]]);
  assert.match(found.notes.join(' '), /3 rows have only the first 3 of 4 cells/);
  // All rows can end early.
  assert.ok(csv([names, ...short]).rows.every(row => !row.problem));
  // A lost cell in the middle, one short row, and rows of several lengths stay with a person.
  const lost = [names, ...whole, ...short.slice(0, 2), ['Wire', 'https://shop.example/wire', 'thin']];
  assert.deepEqual(csv(lost).rows.map(row => Boolean(row.problem)), [false, false, false, false, false, true]);
  assert.ok(csv([names, ...whole, short[0]]).rows.at(-1).problem);
  assert.equal(csv([names, ...whole, ...short, ['Bolt', 'x', 'y'].slice(0, 2), ['Nut', '4', 'https://shop.example/nut']]).rows.filter(row => row.problem).length, 1);
  assert.equal(csv([[...names, 'Shop'], ...whole.map(row => [...row, 'A']), ...short, ['Nut', '4', 'https://shop.example/nut', 'thin']]).rows.filter(row => row.problem).length, 4);
});
