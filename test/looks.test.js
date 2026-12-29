import test from 'node:test';
import assert from 'node:assert/strict';
import { readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { LOOKS } from '../dist/looks.js';
import { profileTable } from '../dist/profile.js';
import { table } from './helpers.js';

const parts = {
  name: 'parts', columns: [
    { name: 'reference', type: 'string', description: 'Reference designators on the board, such as R1, R2' }, { name: 'quantity', type: 'number', required: true },
    { name: 'package', type: 'string', description: 'Package or footprint' }, { name: 'manufacturer', type: 'string' }, { name: 'supplier_part_number', type: 'string' },
    { name: 'unit_price', type: 'number', description: 'Price of one piece' }, { name: 'link', type: 'string', description: 'Web address' }
  ]
};
const answer = (target, source, fields = {}) => ({ target, why: 'ok', op: source ? 'text' : 'skip', source, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 0.95, ...fields });
const fake = (fields, seen = []) => ({ name: 'fake', async complete(request) { seen.push(request); return { output: { fields } }; } });
const csv = async content => (await readDocument({ bytes: new TextEncoder().encode(content), fileName: 'x.csv' })).tables[0];
const looks = (...values) => profileTable(table(['x', 'y'], values.map(value => [value, 'z'])))[0].looks;

test('the values of a column show what it holds', () => {
  assert.deepEqual(looks('C1, C4, C7', 'R2 R3', 'U1', 'D1-D4'), ['reference designators']);
  assert.deepEqual(looks('LAMP BOARD - C1, C2', 'LAMP BOARD - R4', 'LAMP BOARD - U1, U2', 'LAMP BOARD - J1'), ['reference designators']);
  assert.deepEqual(looks('-K1', '-K1', '-K2', '-X1, -X2', '-F1'), ['reference designators']);
  assert.deepEqual(looks('R0603', 'R0603', 'C0805', 'SOT-23', 'Resistor_SMD:R_0402_1005Metric'), ['package codes']);
  assert.deepEqual(looks('R0603', 'C0805', 'C1206'), ['package codes']);
  assert.deepEqual(looks('10k', '100nF', '4k7', 'Crystal'), ['component values']);
  assert.deepEqual(looks('C104021', 'C95518', 'C2040'), ['order codes of a distributor']);
  assert.deepEqual(looks('311-4099-1-ND', '296-1000-ND'), ['order codes of a distributor']);
  assert.deepEqual(looks('Murata Electronics', 'YAGEO(国巨)', 'Alder Works'), ['makers of parts']);
  assert.deepEqual(looks('Digi-Key', 'Mouser Electronics, Inc.', 'Corner shop'), ['shops and distributors']);
  assert.deepEqual(looks('https://example.com/a', 'www.example.com/b', 'local'), ['web addresses']);
  assert.deepEqual(looks('1', '2', '3', '4', '5'), ['row numbers']);
  assert.deepEqual(looks('pcs', 'm', 'pcs'), ['units of measure']);
});

test('other lists do not look like a parts list', () => {
  for (const values of [
    ['31-May-13', '14-Jun-13', '02-Jul-13'], ['01-04-13', '01-05-13'], ['2 to 5', '6 to 9', '10 to 14'], ['2010-11', '2011-12'], ['C85', 'C85', 'E46', 'E46', 'C123', 'D7', 'D7'], ['A074', 'A109', 'G117', 'H157'],
    ['1300m', '1200m'], ['27', '35', '3G'], ['555-0100', '555-0101'], ['Avery', 'Quinn'], ['LM358', 'BC547', 'NE555'], ['TARGET', '95.0'], ['3', '1', '2', '4'], ['IR', 'PI']
  ]) assert.deepEqual(looks(...values), [], values.join());
});

test('a column that is the product of two others is known', () => {
  const [, , total, cost] = profileTable(table(['Pcs', 'Each', 'Sum', 'Cost'], [['2', '$1.50', '$3.00', '7'], ['4', '$0.25', '$1.00', '7'], ['1', '$9.00', '$9.00', '7'], [null, null, '$13.00', '7']]));
  assert.deepEqual([total.product, cost.product], [['Pcs', 'Each'], undefined]);
  assert.equal(profileTable(table(['a', 'b', 'c'], [['1', '5', '5'], ['1', '6', '6'], ['1', '7', '7']])).some(profile => profile.product), false);
});

test('a masked request tells the looks in words from a fixed list, and holds no text of a cell', async () => {
  const seen = [];
  const rows = [['7', 'C1, C4', 'C0603', 'Murata', '311-4099-1-ND', '0.25', '1.75', 'https://example.com/kettle'], ['3', 'R2', 'R0402', 'Yageo', '296-1000-ND', '0.10', '0.30', 'https://example.com/ladder'], ['9', 'U1', 'SOT-23', 'Zephyr Works', '296-2210-1-ND', '1.20', '10.80', '-']];
  await suggestMapping({ schema: parts, table: table(['Pcs', 'Customer Reference', 'Case', 'Made by', 'Code', 'Price', 'Sum', 'Info'], rows, { titles: ['Lantern order'], label: 'Lantern order' }), provider: fake([], seen) });
  const columns = JSON.parse(seen[0].input).source.columns;
  assert.deepEqual(columns.map(column => column.looks?.[0]), [undefined, 'reference designators', 'package codes', 'makers of parts', 'order codes of a distributor', undefined, undefined, 'web addresses']);
  assert.deepEqual(columns[6].product, ['c1', 'c6']);
  for (const look of columns.flatMap(column => column.looks ?? [])) assert.ok(LOOKS.includes(look));
  const sent = JSON.stringify(seen[0]);
  for (const secret of [...rows.flat().filter(cell => cell.length > 2), 'Zephyr', 'kettle', 'example.com', 'Lantern']) assert.ok(!sent.includes(secret), secret);
});

test('a header with one name that is also a value still tells its common words', async () => {
  const seen = [];
  const ask = async (columns, rows) => { await suggestMapping({ schema: parts, table: table(columns, rows, { headerSuspect: true }), provider: fake([], seen) }); return JSON.parse(seen.at(-1).input).source.columns.map(column => column.name); };
  assert.deepEqual(await ask(['DNP', 'Designator', 'Qty', 'Supplier 1', 'Kettle Code'], [['DNP', 'R1', '1', 'x', 'y']]), ['AAA', 'Designator', 'Qty', 'Supplier 9', 'Aaaaaa Code']);
  // Most names here are not words for a column, so this can be a record. All of it is masked.
  assert.deepEqual(await ask(['Avery Jones', 'Store', 'Reno', 'Steel', '4417'], [['Avery Jones', 'a', 'b', 'c', 'd']]), ['Aaaaa Aaaaa', 'Aaaaa', 'Aaaa', 'Aaaaa', '9999']);
});

test('a target that the model leaves empty takes the one column that looks like it, and a person checks it', async () => {
  const list = await csv('Quantity,Customer Reference,Info\n2,"C1, C4",https://example.com/a\n5,"R2, R3, R9",https://example.com/b\n1,U1,https://example.com/c\n');
  const { fields } = await suggestMapping({ schema: parts, table: list, provider: fake([answer('quantity', 'c1')]) });
  assert.deepEqual([fields.reference.source, fields.reference.status, fields.link.source, fields.link.status], ['Customer Reference', 'review', 'Info', 'review']);
  assert.match(fields.reference.why, /look like reference designators/);
  // Two columns with web addresses are a choice for a person.
  const two = await csv('Quantity,Photo,Info\n2,https://example.com/p,https://example.com/a\n5,https://example.com/q,https://example.com/b\n');
  assert.equal((await suggestMapping({ schema: parts, table: two, provider: fake([answer('quantity', 'c1')]) })).fields.link.op, 'skip');
});

test('an answer that the values do not support is changed or goes to a person', async () => {
  const list = await csv('No,Pcs,Cost,Sum,Part,Order\n1,2,1.50,3.00,R0603,311-4099-1-ND\n2,4,0.25,1.00,R0603,296-1000-ND\n3,7,2.00,14.00,C0805,296-2210-ND\n4,5,1.00,5.00,C0805,296-2211-ND\n');
  const { fields } = await suggestMapping({ schema: parts, table: list, provider: fake([answer('quantity', 'c1'), answer('unit_price', 'c4'), answer('supplier_part_number', 'c5')]) });
  assert.deepEqual([fields.quantity.status, fields.unit_price.status, fields.supplier_part_number.status], ['review', 'review', 'review']);
  assert.equal(fields.supplier_part_number.source, 'Order');
  assert.match(fields.quantity.why, /numbers of the rows/);
  assert.match(fields.unit_price.why, /totals/);
  const right = await suggestMapping({ schema: parts, table: list, provider: fake([answer('quantity', 'c2'), answer('unit_price', 'c3'), answer('supplier_part_number', 'c6'), answer('package', 'c5')]) });
  assert.deepEqual([right.fields.quantity.status, right.fields.unit_price.source, right.fields.package.source, right.fields.supplier_part_number.source], ['ok', 'Cost', 'Part', 'Order']);
});

test('a column with a general name goes to a person, even if its values fit', async () => {
  const list = await csv('Name,Pattern,Quantity\nCAP_0402,CAPC1005X55N,2\nRES_0603,RESC1608X55N,5\nSOT-23,SOT95P280X145,1\n');
  const of = async source => (await suggestMapping({ schema: parts, table: list, provider: fake([answer('quantity', 'c3'), answer('package', source)]) })).fields.package;
  const wrong = await of('c1');
  assert.deepEqual([wrong.source, wrong.status], ['Name', 'review']);
  assert.match(wrong.why, /Only the values speak for the column "Name"/);
  assert.equal((await of('c2')).status, 'ok');
});

test('a required target that the model leaves out takes the best match of the local rules', async () => {
  const list = await csv('Order Qty.,Min Order Qty.,Supplier\n10,1,a\n25,5,b\n');
  const { fields } = await suggestMapping({ schema: parts, table: list, provider: fake([]) });
  assert.deepEqual([fields.quantity.source, fields.quantity.status], ['Order Qty.', 'review']);
});

test('the request asks for one entry for each target, with the reason before the choice', async () => {
  const seen = [];
  await suggestMapping({ schema: parts, table: table(['a', 'b'], [['1', '2']]), provider: fake([], seen) });
  const names = Object.keys(seen[0].responseSchema.properties.fields.items.properties);
  assert.ok(names.indexOf('why') < names.indexOf('source'));
  assert.match(seen[0].instructions, /one entry for each target column/);
});

test('long cells and many columns do not take long', () => {
  const start = performance.now();
  const long = `${'R1,'.repeat(50_000)}${'0603'.repeat(10_000)}`;
  profileTable(table(['a', 'b', 'c'], Array.from({ length: 30 }, (_, row) => [`${long}${row}`, `${'-'.repeat(50_000)}${row}`, `${'1'.repeat(50_000)}k`])));
  profileTable(table(Array.from({ length: 100 }, (_, column) => `c${column}`), Array.from({ length: 300 }, (_, row) => Array.from({ length: 100 }, (_, column) => String(row * column)))));
  assert.ok(performance.now() - start < 15_000);
});
