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
  assert.deepEqual(looks('RESC1608X55', 'CAPC1005X30N', 'SOIC127P600X175-8', 'boards:INDC2012X120'), ['package codes']);
  // 0402 and 0603 as numbers.
  assert.deepEqual(looks(402, 603, 805), ['package codes']);
  assert.deepEqual(looks(402, 17, 33), []);
  // No package comes twice here, but the names of cases are clear.
  assert.deepEqual(looks('SOIC-8_L5.0', 'SOP-8_L4.9', 'QFN-24_L4.0', 'SOT-23', 'LQFP-48', 'SOD-323', 'DFN-10', 'TSSOP-20', 'BGA-96', 'large size', 'DIP-8'), ['package codes']);
  assert.deepEqual(looks('10k', '100nF', '4k7', 'Crystal'), ['component values']);
  assert.deepEqual(looks('C104021', 'C95518', 'C2040'), ['order codes of a distributor']);
  assert.deepEqual(looks('311-4099-1-ND', '296-1000-ND'), ['order codes of a distributor']);
  assert.deepEqual(looks('Murata Electronics', 'YAGEO(国巨)', 'Alder Works'), ['makers of parts']);
  assert.deepEqual(looks('Digi-Key', 'Mouser Electronics, Inc.', 'Corner shop'), ['shops and distributors']);
  assert.deepEqual(looks('https://example.com/a', 'www.example.com/b', 'local'), ['web addresses']);
  assert.deepEqual(looks('drawings/P1_side panel.pdf', 'P2_step.dxf', '-'), ['names of files']);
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
  const ask = async (columns, rows) => { await suggestMapping({ schema: parts, table: table(columns, rows, { headerSuspect: true }), provider: fake([], seen) }); return JSON.parse(seen.at(-2).input).source.columns.map(column => column.name); };
  assert.deepEqual(await ask(['DNP', 'Designator', 'Qty', 'Supplier 1', 'Kettle Code'], [['DNP', 'R1', '1', 'x', 'y']]), ['AAA', 'Designator', 'Qty', 'Supplier 9', 'Aaaaaa Code']);
  // Half of the words of a name are enough, and names in other languages count too.
  assert.deepEqual(await ask(['Sr No', 'Qty Reqd', 'Price/piece', 'Kettle Price', 'Lantern'], [['x', '1', '2', '3', 'Lantern']]), ['Sr No', 'Qty Reqd', 'Price/piece', 'Aaaaaa Price', 'Aaaaaaa']);
  assert.deepEqual(await ask(['序号', '名称', '数量', '网址', '灯笼'], [['x', 'y', '1', '网址', 'z']]), ['序号', '名称', '数量', '网址', 'aa']);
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
  assert.equal(fields.unit_price.source, 'Cost');
  // Without a column for one piece the total stays, with a note.
  const total = { ...list, columns: list.columns.map(name => name === 'Cost' ? 'Factor' : name) };
  assert.match((await suggestMapping({ schema: parts, table: total, provider: fake([answer('quantity', 'c2'), answer('unit_price', 'c4')]) })).fields.unit_price.why, /totals/);
  const right = await suggestMapping({ schema: parts, table: list, provider: fake([answer('quantity', 'c2'), answer('unit_price', 'c3'), answer('supplier_part_number', 'c6'), answer('package', 'c5')]) });
  assert.deepEqual([right.fields.quantity.status, right.fields.unit_price.source, right.fields.package.source, right.fields.supplier_part_number.source], ['ok', 'Cost', 'Part', 'Order']);
});

test('a column with a general name gives a code only if its values look like that, and only for review', async () => {
  const list = await csv('Name,Pattern,Quantity,Notes,Comment\nCAP_0402,CAPC1005X55N,2,"R1, R2",ask Avery\nRES_0603,RESC1608X55N,5,"C1, C2, C3",late\nSOT-23,SOT95P280X145,1,Q1,see page 4\n');
  const fields = async (...answers) => (await suggestMapping({ schema: parts, table: list, provider: fake([answer('quantity', 'c3'), ...answers]) })).fields;
  // "CAP_0402" is the name of the part here, "CAPC1005X55N" is its package, and the comments have no order codes.
  const wrong = await fields(answer('package', 'c1'), answer('supplier_part_number', 'c5'));
  assert.deepEqual([wrong.package.source, wrong.package.status, wrong.supplier_part_number.op, wrong.supplier_part_number.status], ['Pattern', 'review', 'skip', 'review']);
  const right = await fields(answer('package', 'c2'), answer('reference', 'c4'));
  assert.deepEqual([right.package.source, right.package.status, right.reference.source, right.reference.status], ['Pattern', 'ok', 'Notes', 'review']);
  assert.match(right.reference.why, /Only the values speak for the column "Notes"/);
});

test('a column with the name of one target is not copied to another one', async () => {
  const list = await csv('Quantity,Manufacturer,Notes\n2,Acme,a\n5,Bolt,b\n1,Acme,c\n');
  const { fields } = await suggestMapping({ schema: parts, table: list, provider: fake([answer('quantity', 'c1'), answer('manufacturer', 'c2'), answer('package', 'c2')]) });
  assert.deepEqual([fields.manufacturer.source, fields.manufacturer.status, fields.package.op, fields.package.status], ['Manufacturer', 'ok', 'skip', 'review']);
});

test('a required text that no name fits gets the column that is most like it, for review', async () => {
  const list = await csv('Pos,Code,Qty,Made by\n1,Left side panel,2,Acme\n2,Long screw with washer,5,Bolt\n3,Rear wheel,1,Acme\n');
  const schema = { name: 'items', columns: [{ name: 'name', type: 'string', required: true }, { name: 'code', type: 'string' }, { name: 'quantity', type: 'number' }] };
  const { fields } = await suggestMapping({ schema, table: list, provider: fake([answer('code', 'c2'), answer('quantity', 'c3')]) });
  assert.deepEqual([fields.name.source, fields.name.status, fields.code.source], ['Code', 'review', 'Code']);
  // With one match only, the table can be about something else.
  const other = await suggestMapping({ schema: { name: 'items', columns: [schema.columns[0], schema.columns[2]] }, table: list, provider: fake([answer('quantity', 'c3')]) });
  assert.equal(other.fields.name.op, 'skip');
});

test('a name such as "Package / Link" goes to both targets, for review', async () => {
  const list = await csv('Package / Link,Pcs\nwide box,2\nflat box,5\nwide box,1\n');
  const { fields } = await suggestMapping({ schema: parts, table: list, provider: fake([answer('quantity', 'c2'), answer('link', 'c1')]) });
  assert.deepEqual([fields.package.source, fields.package.status, fields.link.source, fields.link.status], ['Package / Link', 'review', 'Package / Link', 'review']);
});

test('a column with errors of the spreadsheet program does not stop each row', async () => {
  const text = errors => `Quantity,Manufacturer,Unit price\n${Array.from({ length: 8 }, (_, row) => `${row + 1},Acme,${row < errors ? '#VALUE!' : `${row}.50`}`).join('\n')}\n`;
  for (const provider of [undefined, fake([answer('quantity', 'c1'), answer('manufacturer', 'c2'), answer('unit_price', 'c3')])]) {
    const { fields } = await suggestMapping({ schema: parts, table: await csv(text(6)), ...(provider ? { provider } : {}) });
    assert.deepEqual([fields.unit_price.op, fields.unit_price.status, fields.manufacturer.source], ['skip', 'review', 'Manufacturer']);
    assert.match(fields.unit_price.why, /6 of 8 cells/);
  }
  // A few errors are a problem of their rows only.
  const few = await suggestMapping({ schema: parts, table: await csv(text(3)) });
  assert.deepEqual([few.fields.unit_price.source, few.fields.unit_price.status], ['Unit price', 'review']);
  assert.match(few.fields.unit_price.why, /3 of 8 cells in the column "Unit price" cannot be read as a number/);
});

test('package codes are no part number, and the package gets them', async () => {
  const list = await csv('Name,Pattern,Quantity\nCAP_0402,0402,2\nRES_0603,0603,5\nSOT-23,1206,1\n');
  const schema = { name: 'parts', columns: [parts.columns[2], { name: 'manufacturer_part_number', type: 'string', description: 'Part number of the manufacturer' }, parts.columns[1]] };
  const mapped = async (text, ...answers) => (await suggestMapping({ schema, table: text, provider: fake([answer('quantity', 'c3'), ...answers]) })).fields;
  for (const of of ['c1', null]) {
    const fields = await mapped(list, answer('package', of), answer('manufacturer_part_number', 'c2'));
    assert.deepEqual([fields.package.source, fields.package.status, fields.manufacturer_part_number.op, fields.manufacturer_part_number.status], ['Pattern', 'review', 'skip', 'review']);
  }
  // The name of this column says that it holds part numbers.
  const named = await mapped(await csv('Name,Part number,Quantity\nA,0402,2\nB,0603,5\nC,1206,1\n'), answer('manufacturer_part_number', 'c2'));
  assert.equal(named.manufacturer_part_number.source, 'Part number');
});

test('an empty target for component values gets the one column that holds them', async () => {
  const list = await csv('Comment,Quantity,Zone\n100nF,2,a\n10k,5,b\n4.7uF,1,a\nHeader,1,c\n');
  const schema = { name: 'parts', columns: [{ name: 'value', type: 'string', description: 'Component value or short name' }, { name: 'quantity', type: 'number' }] };
  const { fields } = await suggestMapping({ schema, table: list, provider: fake([answer('quantity', 'c2')]) });
  assert.deepEqual([fields.value.source, fields.value.status], ['Comment', 'review']);
  const other = { name: 'orders', columns: [{ name: 'value', type: 'string', description: 'Worth of the order' }, schema.columns[1]] };
  assert.equal((await suggestMapping({ schema: other, table: list, provider: fake([answer('quantity', 'c2')]) })).fields.value.op, 'skip');
});

test('a required name prefers a column that names a part to a column with an id', async () => {
  const list = await csv('ID,part,made of,file\nP02,base-cover,PETG,parts/base-cover.stl\nP30,upper-body,PETG,parts/upper-body.stl\nP06,elbow,TPU,parts/elbow.stl\n');
  const schema = { name: 'parts', columns: [{ name: 'description', type: 'string', required: true }, { name: 'item', type: 'string' }, { name: 'material', type: 'string' }] };
  const { fields } = await suggestMapping({ schema, table: list, provider: fake([answer('item', 'c1'), answer('material', 'c3')]) });
  assert.deepEqual([fields.description.source, fields.description.status], ['part', 'review']);
});

test('a description goes to a person if a column that stays out is named like one', async () => {
  const schema = { name: 'parts', columns: [{ name: 'description', type: 'string', required: true, aliases: ['Details'] }, { name: 'quantity', type: 'number' }] };
  const rows = [['Lamp holder', 'E27 white', '2'], ['Lamp holder', 'E14 white', '5'], ['Ladder step', 'oak', '9']];
  const status = async (...names) => (await suggestMapping({ schema, table: table([...names, 'Pcs'], rows), provider: fake([answer('description', 'c2'), answer('quantity', 'c3', { op: 'number' })]) })).fields.description;
  for (const name of ['物料名称', 'Item name', 'Bezeichnung', 'Наименование']) {
    const field = await status(name, 'Specification');
    assert.deepEqual([field.source, field.status], ['Specification', 'review'], name);
    assert.match(field.why, /fits this target better/);
  }
  // An own name of the target, another name for the same thing, and the name of something else.
  assert.equal((await status('Item name', 'Details')).status, 'ok');
  assert.equal((await status('Item name', 'Description')).status, 'ok');
  assert.equal((await status('Description', 'Item name')).status, 'review');
  assert.equal((await status('Supplier name', 'Specification')).status, 'ok');
});

test('notes are the description only for review if another column names the part', async () => {
  const schema = { name: 'parts', columns: [{ name: 'description', type: 'string', required: true }, { name: 'quantity', type: 'number' }] };
  const status = async (first, notes = 'Notes') => (await suggestMapping({ schema, table: table([first, notes, 'Pcs'], [['lamp holder', 'for the hall', '2'], ['ladder step', 'made of oak', '5'], ['kettle lid', 'without a handle', '9']]), provider: fake([answer('description', 'c2'), answer('quantity', 'c3', { op: 'number' })]) })).fields.description.status;
  assert.deepEqual([await status('Component'), await status('Room'), await status('Component', 'Specification')], ['review', 'ok', 'ok']);
});

test('a name from another column goes to a person if the use of the column with the names is in doubt', async () => {
  const schema = { name: 'parts', columns: [{ name: 'name', type: 'string', required: true }, { name: 'part_number', type: 'string' }, { name: 'quantity', type: 'number' }] };
  const status = async confidence => (await suggestMapping({ schema, table: table(['Part name', 'Description', 'Pcs'], [['LH-01', 'lamp holder for the hall', '2'], ['LH-02', 'step of a ladder', '5'], ['LH-03', 'kettle lid', '9']]), provider: fake([answer('name', 'c2'), answer('part_number', 'c1', { confidence }), answer('quantity', 'c3', { op: 'number' })]) })).fields.name.status;
  assert.deepEqual([await status(0.6), await status(0.95)], ['review', 'ok']);
});

test('names of files are no part number, unless the column is named like one', async () => {
  const schema = { name: 'parts', columns: [{ name: 'part_number', type: 'string' }, { name: 'quantity', type: 'number' }] };
  const field = async name => (await suggestMapping({ schema, table: table([name, 'Pcs'], [['pdf/P1_side.pdf', '2'], ['pdf/P2_back.pdf', '5'], ['pdf/P3_lid.pdf', '9']]), provider: fake([answer('part_number', 'c1'), answer('quantity', 'c2', { op: 'number' })]) })).fields.part_number;
  assert.deepEqual([(await field('Drawing')).op, (await field('Part number')).op], ['skip', 'text']);
});

test('a part number that goes on in the column beside it is for a person', async () => {
  const schema = { name: 'parts', columns: [{ name: 'part_number', type: 'string' }, { name: 'quantity', type: 'number' }] };
  const status = async rows => (await suggestMapping({ schema, table: table(['Part number', 'Column 2', 'Pcs'], rows), provider: fake([answer('part_number', 'c1'), answer('quantity', 'c3', { op: 'number' })]) })).fields.part_number;
  const levels = await status([['KT-100', null, '1'], [null, 'KT-101', '2'], [null, 'KT-102', '2'], ['KT-200', null, '1'], [null, 'KT-201', '4']]);
  assert.equal(levels.status, 'review');
  assert.match(levels.why, /levels/);
  assert.equal((await status([['KT-100', 'old', '1'], ['KT-101', 'new', '2'], [null, 'new', '2'], ['KT-200', null, '1']])).status, 'ok');
});

test('running numbers in a column without a name are not a price', async () => {
  const rows = prices => `Quantity,Maker,\n${prices.map(price => `${price % 3},Acme,${price}`).join('\n')}\n`;
  const price = async prices => (await suggestMapping({ schema: parts, table: await csv(rows(prices)), provider: fake([answer('quantity', 'c1'), answer('unit_price', 'c3')]) })).fields.unit_price;
  assert.deepEqual((await price([201, 202, 203, 204, 205, 206, 207, 208])).op, 'skip');
  assert.deepEqual((await price([2.5, 7, 7, 1.25, 3, 9, 4, 8])).source, 'Column 3');
});

test('a text that describes the part is not its number too', async () => {
  const list = await csv('Quantity,Section / Item\n2,Wide front panel\n5,Long screw with washer\n1,Small rear wheel\n');
  const schema = { name: 'parts', columns: [{ name: 'item', type: 'string', description: 'Item or position number' }, { name: 'description', type: 'string' }, { name: 'quantity', type: 'number' }] };
  const { fields } = await suggestMapping({ schema, table: list, provider: fake([answer('item', 'c2'), answer('description', 'c2'), answer('quantity', 'c1')]) });
  assert.deepEqual([fields.item.op, fields.item.status, fields.description.source], ['skip', 'review', 'Section / Item']);
  // The same is true if the model leaves the description out.
  schema.columns[1].required = true;
  const left = (await suggestMapping({ schema, table: list, provider: fake([answer('item', 'c2'), answer('quantity', 'c1')]) })).fields;
  assert.deepEqual([left.item.op, left.description.source, left.description.status], ['skip', 'Section / Item', 'review']);
});

test('a note such as "(optional)" is no part of the name', async () => {
  const list = await csv('Quantity,Manufacturer(optional),Part\n2,Acme,a\n5,Bolt,b\n');
  const { fields } = await suggestMapping({ schema: parts, table: list, provider: fake([answer('quantity', 'c1')]) });
  assert.deepEqual([fields.manufacturer.source, fields.manufacturer.status], ['Manufacturer(optional)', 'review']);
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

const two = (first, second, seen = []) => ({ name: 'fake', async complete(request) { seen.push(request); return { output: { fields: JSON.parse(request.input).source.columns[0].id === 'c1' ? first : second } }; } });
const listed = { name: 'parts', columns: [{ name: 'description', type: 'string' }, { name: 'part_number', type: 'string' }, { name: 'supplier', type: 'string' }, { name: 'quantity', type: 'number', required: true }] };
const list = table(['Item name', 'Specification', 'Order code', 'Second code', 'Pcs'], [['lamp holder', 'E27 white', 'KT-1', 'L-7', '2'], ['ladder step', 'oak', 'KT-2', 'L-8', '5'], ['kettle lid', 'steel', 'KT-3', 'L-9', '9']]);
const pcs = answer('quantity', 'c5', { op: 'number' });

test('the model answers two times, and the second request has the columns in reverse and no word about the first answer', async () => {
  const seen = [];
  await suggestMapping({ schema: listed, table: list, provider: two([pcs], [pcs], seen) });
  const [first, second] = seen.map(request => JSON.parse(request.input));
  assert.equal(seen.length, 2);
  assert.deepEqual(second.source.columns, [...first.source.columns].reverse());
  assert.deepEqual([second.target, seen[1].instructions], [first.target, seen[0].instructions]);
});

test('what both answers say stays, with the lower confidence', async () => {
  const say = confidence => [answer('part_number', 'c3', { confidence }), pcs];
  const status = async (a, b) => { const { part_number: field } = (await suggestMapping({ schema: listed, table: list, provider: two(say(a), say(b)) })).fields; return [field.source, field.confidence, field.status]; };
  assert.deepEqual(await status(0.95, 0.9), ['Order code', 0.9, 'ok']);
  assert.deepEqual(await status(0.95, 0.7), ['Order code', 0.7, 'review']);
});

test('where two answers differ, the names of the columns decide and a person checks it', async () => {
  const both = async (first, second) => (await suggestMapping({ schema: listed, table: list, provider: two([...first, pcs], [...second, pcs]) })).fields;
  for (const [first, second] of [['c2', 'c1'], ['c1', 'c2']]) {
    const { description, quantity } = await both([answer('description', first)], [answer('description', second)]);
    assert.deepEqual([description.source, description.status, quantity.status], ['Item name', 'review', 'ok']);
    assert.match(description.why, /Two answers of the model differ/);
  }
  // One column is enough if the other answer only adds a second one to it.
  const joined = answer('part_number', null, { op: 'join', sources: ['c3', 'c4'], separator: ' ' });
  assert.deepEqual((({ op, source, status }) => [op, source, status])((await both([joined], [answer('part_number', 'c3')])).part_number), ['text', 'Order code', 'review']);
  // One answer has a column and the other has none: a free column goes to the person, a used one does not.
  const { part_number: found, supplier: used } = await both([answer('part_number', 'c3')], [answer('part_number', null), answer('supplier', 'c5')]);
  assert.deepEqual([found.source, found.status, used.op], ['Order code', 'review', 'skip']);
});
