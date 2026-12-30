import test from 'node:test';
import assert from 'node:assert/strict';
import { readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { buildTables } from '../dist/tables.js';
import { table, workbook } from './helpers.js';

const answer = (target, source, fields = {}) => ({ target, why: 'ok', op: source ? 'text' : 'skip', source, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 0.95, ...fields });
const says = (...fields) => ({ name: 'fake', complete: async () => ({ output: { fields } }) });
const sheet = (rows, more = {}) => buildTables([{ kind: 'sheet', heading: 'Prices', sheet: 'Prices', rows, ...more }]).tables;
const column = (name, type = 'string', more = {}) => ({ name, type, ...more });
const many = (count, make) => Array.from({ length: count }, (_, index) => make(index));
const kept = item => item.rows.filter(row => !row.problem).length;

test('lists beside each other with a code for each row are split, and their titles name the items', async () => {
  const names = ['Size', 'UPC', 'Weight'];
  const block = (title, sizes, code) => [[title, null, null], names, ...sizes.map((size, index) => [size, code + index * 7, 10 + size])];
  const left = [...block('ELBOW 90', [3, 4, 6], 291671), [null, null, null], ...block('TEE', [3, 4, 6, 8], 292001), [null, null, null], ...block('CAP', [4, 6], 293001)];
  const right = [...block('ELBOW 45', [3, 4, 6, 8], 391671), [null, null, null], ...block('CROSS', [3, 4], 392001), [null, null, null], ...block('PLUG', [4, 6, 8], 393001)];
  const rows = many(Math.max(left.length, right.length), index => [...(left[index] ?? [null, null, null]), null, ...(right[index] ?? [null, null, null])]);
  const tables = sheet(rows);
  assert.deepEqual(tables.map(item => [item.columns.join(), kept(item)]), [['Size,UPC,Weight,Section', 9], ['Size,UPC,Weight,Section', 9]]);
  assert.deepEqual([...new Set(tables[1].rows.map(row => row.cells[3]).filter(Boolean))], ['ELBOW 45', 'CROSS', 'PLUG']);
  const schema = { name: 'items', columns: [column('code'), column('name'), column('category'), column('size')] };
  const { fields } = await suggestMapping({ schema, table: tables[0], provider: says(answer('code', 'c2'), answer('name', null), answer('category', 'c4'), answer('size', 'c1')) });
  assert.deepEqual([fields.name.source, fields.name.status, fields.category.op], ['Section', 'review', 'skip']);
  // A column with words can hold the name, so the title stays the group.
  const other = table(['Size', 'UPC', 'Details'], many(6, index => [index + 3, 291671 + index, `Cast elbow number ${index} black`]));
  other.columns.push('Section'); other.columnIndexes.push(-1); other.sectionColumn = 'Section'; other.rows.forEach((row, index) => row.cells.push(index < 3 ? 'ELBOWS' : 'TEES'));
  const kinds = (await suggestMapping({ schema, table: other, provider: says(answer('code', 'c2'), answer('name', null), answer('category', 'c4'), answer('size', 'c1')) })).fields;
  assert.deepEqual([kinds.name.op, kinds.category.source], ['skip', 'Section']);
});

test('a title such as "Elbow: 90° long" stays whole, and "Category: Bolts" is a category', () => {
  const list = word => sheet([['Size', 'Code', 'Price'], [`${word}: 90° long`, null, null], ...many(3, index => [`M${index}`, `B-${index}`, 2.5]), [`${word}: 45° short`, null, null], ...many(3, index => [`M${index}`, `C-${index}`, 3.5])])[0];
  assert.deepEqual([list('Elbow').sectionColumn, list('Elbow').rows[1].cells[3]], ['Section', 'Elbow: 90° long']);
  assert.deepEqual([list('Category').sectionColumn, list('Category').rows[1].cells[3]], ['Category', '90° long']);
});

test('two groups of amounts beside a gap are one record', () => {
  const rows = [['Material', 'Group', '0 to 6 months', '6 to 12 months', null, '0 to 6 months', '6 to 12 months'], ...many(6, index => [`M-${index}`, 'Steel', 10000 + index * 31, 20000 + index * 17, null, 30000 + index * 13, 40000 + index * 11])];
  assert.deepEqual(sheet(rows).map(item => item.rows.length), [6]);
});

test('a stray word between two lists does not join them, and the same name for the item splits them', () => {
  const rows = [['Game title', 'Copies', 'Link', null, 'Your name', 'Game title'], ...many(30, index => [`Game ${index}`, 1 + index % 3, null, index === 9 ? 'x' : null, ...(index < 12 ? [['Ann', 'Bo'][index % 2], `Loan ${index % 7}`] : [null, null])])];
  assert.deepEqual(sheet(rows).map(item => [item.columns.slice(0, 2).join(), item.rows.length]), [['Game title,Copies', 30], ['Your name,Game title', 12]]);
});

test('many names below each other without other values are records, and a few are titles', () => {
  const rooms = ['Private room', 'Shared room', 'Ward bed', 'Nursery', 'Isolation room', 'Day bed'];
  const priced = many(12, index => [`Test ${index}`, `${80000 + index}`, 12.5 + index]);
  const [list] = sheet([['Description', 'Code', 'Price'], ...rooms.map(name => [name, null, null]), ...priced]);
  assert.deepEqual([kept(list), list.sectionColumn], [18, undefined]);
  const [grouped] = sheet([['Description', 'Code', 'Price'], ['Laboratory', null, null], ['Blood', null, null], ...priced.slice(0, 6), ['Imaging', null, null], ...priced.slice(6)]);
  assert.deepEqual([kept(grouped), grouped.rows[2].cells[3], grouped.rows.at(-1).cells[3]], [12, 'Laboratory / Blood', 'Imaging']);
  // The notes below the last record are no records.
  const [noted] = sheet([['Description', 'Code', 'Price'], ...priced, ...rooms.map(name => [name, null, null])]);
  assert.equal(kept(noted), 12);
});

test('the lines of a form with a phone number stand above the names', () => {
  const names = ['Maker', 'Part number', 'Bid number', 'Material', 'Thickness', 'Color', 'Style', 'Price per roll'];
  const [list] = sheet([
    ['State of Example', ...many(7, () => null)], ['Company', 'Name:', 'Ann Example', ...many(5, () => null)], ['Contact', 'Telephone:', '555-010-6800', ...many(5, () => null)], [null, 'E-mail:', 'ann@example.com', ...many(5, () => null)],
    many(8, () => null), ['Trash bags, clear', ...many(7, () => null)], names, ...many(10, index => ['Acme', `INT-${index}`, `Item #${index}`, 'Yes', '1.2 nominal', 'Clear', 'Flat', 40 + index])
  ]);
  assert.deepEqual([list.columns, list.headerRow, kept(list)], [names, 7, 10]);
});

const pharmacy = { name: 'items', columns: [column('code'), column('name'), column('brand'), column('pack', 'string', { description: 'Pack size or unit of sale' })] };
const drugs = (...more) => table(['Item code', 'Drug', 'Brand name', 'Product pack', ...more], many(12, index => [`${1000 + index}X`, `Drug ${index}`, `Brand${index}`, `Brand${index} ${index + 5} mg tablet, ${index + 20}`, ...more.map(() => index + 20)]));

test('a text that starts with the brand describes the item and not its pack', async () => {
  const provider = says(answer('code', 'c1'), answer('name', 'c2'), answer('brand', 'c3'), answer('pack', 'c4'));
  const pack = async source => { const { source: from, status, why } = (await suggestMapping({ schema: pharmacy, table: source, provider })).fields.pack; return [from, status, /describe the whole item/.test(why)]; };
  assert.deepEqual(await pack(drugs('Pack quantity')), ['Pack quantity', 'review', true]);
  assert.deepEqual(await pack(drugs()), ['Product pack', 'review', true]);
  assert.deepEqual(await pack(drugs('Pack quantity', 'Pack width')), ['Product pack', 'review', true]);
  const plain = table(['Item code', 'Drug', 'Brand name', 'Product pack'], many(12, index => [`${1000 + index}X`, `Drug ${index}`, `Brand${index}`, `Box of ${index + 20}`]));
  assert.deepEqual(await pack(plain), ['Product pack', 'ok', false]);
});

test('the price of another thing gives way to the price of the item', async () => {
  const schema = { name: 'items', columns: [column('code'), column('name'), column('price', 'number')] };
  const names = ['Appliance', 'Product price', 'Original spare part no.', 'Part description', 'Original spare part price'];
  const source = table(names, many(8, index => ['Washer', 900 + index, `P-${index}`, `Pump ${index}`, 50 + index]));
  const { price } = (await suggestMapping({ schema, table: source, provider: says(answer('code', 'c3'), answer('name', 'c4'), answer('price', 'c2', { op: 'number' })) })).fields;
  assert.deepEqual([price.source, price.status], ['Original spare part price', 'review']);
  // One word in common says nothing.
  const usual = table(['Part no.', 'Part name', 'List price', 'Part cost'], many(8, index => [`P-${index}`, `Pump ${index}`, 50 + index, 30 + index]));
  assert.equal((await suggestMapping({ schema, table: usual, provider: says(answer('code', 'c1'), answer('name', 'c2'), answer('price', 'c3', { op: 'number' })) })).fields.price.source, 'List price');
});

test('the names of picture files go to a person', async () => {
  const schema = { name: 'items', columns: [column('name'), column('image_url', 'string', { description: 'Web address of the picture' })] };
  const source = table(['Title', 'Image'], many(12, index => [`Clock ${index}`, `40/${index}/medium_${index}.jpg`]));
  const { image_url: picture } = (await suggestMapping({ schema, table: source, provider: says(answer('name', 'c1'), answer('image_url', null)) })).fields;
  assert.deepEqual([picture.source, picture.status], ['Image', 'review']);
});

test('a column without a name that holds one value or a few marks fills no optional target', async () => {
  const schema = { name: 'items', columns: [column('title', 'string', { required: true }), column('brand'), column('quantity', 'number')] };
  const provider = says(answer('title', 'c1'), answer('brand', 'c4'), answer('quantity', 'c3', { op: 'number' }));
  const fields = async (names, make) => (await suggestMapping({ schema, table: table(names, many(20, make)), provider })).fields;
  const marks = await fields(['Title', 'Price', 'Column 3', 'Column 4', 'Color', 'Size', 'Weight', 'Height', 'Width', 'Depth'], index => [`Clock ${index}`, 5, 3, index < 6 ? 'New' : null, 'red', 1, 1, 1, 1, 1]);
  assert.deepEqual([marks.brand.op, marks.quantity.op], ['skip', 'skip']);
  const full = await fields(['Title', 'Price', 'Column 3', 'Column 4'], index => [`Clock ${index}`, 5, index % 4, index % 2 ? 'Acme' : 'Bolt']);
  assert.deepEqual([full.brand.source, full.quantity.source], ['Column 4', 'Column 3']);
});

test('a name that is empty in most rows gives way to the only text in each row', async () => {
  const schema = { name: 'stock', columns: [column('sku'), column('name'), column('location')] };
  const make = (more, title = 'Catalog title') => table(['Library', title, 'Call number', ...more], many(20, index => [['MO', 'SC', 'LA'][index % 3], index % 4 ? null : `Craft box ${index}`, `KIT CRAFT BOX ${index}`, ...more.map(() => `Shelf with things ${index}`)]));
  const provider = says(answer('sku', null), answer('name', 'c2'), answer('location', 'c1'));
  const name = async source => { const { source: from, status } = (await suggestMapping({ schema, table: source, provider })).fields.name; return [from, status]; };
  assert.deepEqual(await name(make([])), ['Call number', 'review']);
  assert.equal((await name(make(['Notes for the desk'])))[0], 'Catalog title');
  // The column with the name of the target stays, and so does a description beside a name.
  assert.equal((await name(make([], 'Name')))[0], 'Name');
  const both = { name: 'stock', columns: [column('name'), column('description')] };
  const { fields } = await suggestMapping({ schema: both, table: table(['Part name', 'Part details', 'Shelf'], many(20, index => [`Pump ${index}`, index % 4 ? null : `Small pump ${index}`, `Shelf by door ${index}`])), provider: says(answer('name', 'c1'), answer('description', 'c2')) });
  assert.equal(fields.description.source, 'Part details');
});

test('a list that the model refuses goes to a person if it has a code, a description and an amount', async () => {
  const schema = { name: 'items', columns: [column('code'), column('name'), column('size'), column('price', 'number')] };
  const provider = says(...schema.columns.map(({ name }) => answer(name, null)));
  const fees = table(['Proc code', 'Procedure description', 'Begin date', 'Max rate', 'PC rate'], many(12, index => [`${30000 + index}`, `Repair of nose number ${index}`, '2026-07-01', `0000${95 + index}.78`, '000000.00']));
  const { fields } = await suggestMapping({ schema, table: fees, provider });
  const closest = [['Proc code', 'review'], ['Procedure description', 'review'], [null, 'review'], ['Max rate', 'review']];
  assert.deepEqual(schema.columns.map(({ name }) => [fields[name].source ?? null, fields[name].status]), closest);
  // One of two answers can still have the code.
  const half = (await suggestMapping({ schema, table: fees, provider: says(answer('code', 'c1'), ...['name', 'size', 'price'].map(name => answer(name, null))) })).fields;
  assert.deepEqual(schema.columns.map(({ name }) => half[name].source ?? null), closest.map(([source]) => source));
  const people = table(['Id', 'Description', 'City'], many(12, index => [index + 1, `Friend of the shop ${index}`, 'York']));
  assert.ok(Object.values((await suggestMapping({ schema, table: people, provider })).fields).every(field => field.op === 'skip' || /local rules/.test(field.why)));
});

const formats = '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="&quot;$&quot;#,##0.00_);[Red]\\(&quot;$&quot;#,##0.00\\)"/><numFmt numFmtId="171" formatCode="[$€-407] #,##0.00"/><numFmt numFmtId="172" formatCode="[$-409]#,##0.00"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="170"/><xf numFmtId="171"/><xf numFmtId="172"/><xf numFmtId="44"/></cellXfs></styleSheet>';
const styled = (value, style) => ({ xml: `<c r="REF" s="${style}"><v>${value}</v></c>` });

test('a price that only the format of its cells shows goes to a person', async () => {
  const schema = { name: 'items', columns: [column('code'), column('name'), column('price', 'number'), column('sale_price', 'number')] };
  const provider = says(answer('code', 'c2'), answer('name', 'c1'), answer('price', null), answer('sale_price', null));
  const read = async (names, make) => (await readDocument({ bytes: workbook({ Sheet: [names, ...many(8, make)] }, { styles: formats }), fileName: 'list.xlsx' })).tables[0];
  const price = async source => { const { price: found, sale_price: sale } = (await suggestMapping({ schema, table: source, provider })).fields; return [found.source ?? null, found.status, sale.op]; };
  const names = ['Description', 'Item no.', 'Less accessories', 'Weight'];
  for (const style of [1, 2, 4]) {
    const list = await read(names, index => [`Sleeve ${index}`, `S-${index}`, styled(149 + index, style), 18 + index]);
    assert.ok(list.notes.some(note => note === 'These columns have the format of an amount of money: "Less accessories".'), String(list.notes));
    assert.deepEqual(await price(list), ['Less accessories', 'review', 'skip']);
  }
  // A limit and a sum are amounts of money, but no price.
  for (const other of ['MAX $', 'Sums']) assert.deepEqual(await price(await read(['Description', 'Item no.', other, 'Weight'], index => [`Sleeve ${index}`, `S-${index}`, styled(149 + index, 1), 18 + index])), [null, 'review', 'skip']);
  // Two such columns, or a format that only names a language, prove nothing. A column named "Price" needs no note.
  assert.deepEqual(await price(await read(names, index => [`Sleeve ${index}`, `S-${index}`, styled(149 + index, 1), styled(18 + index, 1)])), [null, 'review', 'skip']);
  assert.deepEqual(await price(await read(names, index => [`Sleeve ${index}`, `S-${index}`, styled(149 + index, 3), 18 + index])), [null, 'review', 'skip']);
  assert.deepEqual((await read(['Description', 'Item no.', 'List price', 'Weight'], index => [`Sleeve ${index}`, `S-${index}`, styled(149 + index, 1), 18])).notes, []);
});

test('the only or the middle price goes to a person if the model finds none', async () => {
  const schema = { name: 'items', columns: [column('name'), column('price', 'number')] };
  const price = async (...names) => { const { fields } = await suggestMapping({ schema, table: table(['Dish', ...names], many(8, index => [`Soup ${index}`, ...names.map((_, at) => 5 + index * 1.5 + at * 0.75)])), provider: says(answer('name', 'c1'), answer('price', null)) }); return [fields.price.source ?? null, fields.price.status]; };
  assert.deepEqual(await price('P25 price', 'Median price', 'P75 price'), ['Median price', 'review']);
  assert.deepEqual(await price('Price seen', 'Weight'), ['Price seen', 'review']);
  assert.deepEqual(await price('P25 price', 'P75 price'), [null, 'review']);
  const two = { name: 'items', columns: [column('name'), column('cost', 'number', { description: 'Price that a dealer pays' }), column('retail_price', 'number', { description: 'Price for the end customer' })] };
  const { fields } = await suggestMapping({ schema: two, table: table(['Dish', 'Median price'], many(8, index => [`Soup ${index}`, 5.5 + index])), provider: says(answer('name', 'c1'), answer('cost', null), answer('retail_price', null)) });
  assert.deepEqual([fields.cost.op, fields.retail_price.source], ['skip', 'Median price']);
  assert.deepEqual(await price('Shipping cost', 'Weight'), [null, 'review']);
});

test('a long number in a spreadsheet keeps all of its digits', async () => {
  const rows = [['Item', 'Serial number'], ['Printer', styled('6.10052202071812E16', 0)], ['Scanner', styled('1.2345678901234567E+16', 0)], ['Laptop', styled('61005220207181200', 0)], ['Star', styled('1E300', 0)], ['Gauge', styled('2.5E3', 0)]];
  const { tables: [list] } = await readDocument({ bytes: workbook({ Sheet: rows }, { styles: formats }), fileName: 'list.xlsx' });
  assert.deepEqual(list.rows.map(row => row.cells[1]), ['61005220207181200', '12345678901234567', '61005220207181200', '1E300', 2500]);
});

test('a quantity from which a price holds goes to a person', async () => {
  const schema = { name: 'stock', columns: [column('sku', 'string', { required: true }), column('on_hand', 'number'), column('unit_cost', 'number')] };
  const provider = says(answer('sku', 'c1'), answer('on_hand', 'c2', { op: 'number' }), answer('unit_cost', 'c3', { op: 'number' }));
  const status = async rows => (await suggestMapping({ schema, table: table(['Material', 'Menge', 'Preis'], rows), provider })).fields.on_hand.status;
  const breaks = many(3, item => [[0, '22,50'], [100, '6,25'], [300, '6,25'], [600, '5,95'], [1200, '5,10']].map(([much, price]) => [`5534438${item}`, much, price])).flat();
  assert.equal(await status(breaks), 'review');
  // One wrong price, and the largest quantity first.
  assert.equal(await status(breaks.map((row, at) => (at === 6 ? [row[0], row[1], '0,20'] : row)).reverse()), 'review');
  // The same item at more places has one price, and different items have no order.
  assert.equal(await status(breaks.map(([item, much]) => [item, much, '22,50'])), 'ok');
  assert.equal(await status(many(15, index => [`5534438${index}`, 1200 - index * 7, `${5 + index},10`])), 'ok');
});
