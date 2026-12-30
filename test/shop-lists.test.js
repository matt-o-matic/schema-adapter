import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, suggestMapping } from '@matt-o-matic/schema-adapter';
import { buildTables } from '../dist/tables.js';
import { table } from './helpers.js';

const answer = (target, source, fields = {}) => ({ target, why: 'ok', op: source ? 'text' : 'skip', source, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 0.95, ...fields });
/** Gives the same answer to both requests. The second one has the columns in the reverse order, with the same ids. */
const says = (...fields) => ({ name: 'fake', complete: async () => ({ output: { fields } }) });
const sections = found => found.sectionColumn && found.rows.filter(row => !row.problem).map(row => row.cells[found.columns.indexOf(found.sectionColumn)]);
const sheet = (rows, more = {}) => buildTables([{ kind: 'sheet', heading: 'Prices', sheet: 'Prices', rows, ...more }]).tables[0];

test('a section title can stand in the column of the names', () => {
  const names = ['Code', 'Description', 'Pack', 'Price'];
  const rows = [names, ['A1', 'Lid, white', 'each', 11.5], ['A2', 'Lid, red', 'each', 12.5], [null, 'GRAINS IN BAGS', null, null], ['B1', 'Oats, rolled', '25 lb', 48.5], ['B2', 'Rice, brown', '25 lb', 43.2],
    [null, 'BEANS', null, null], ['C1', 'Pinto beans', '25 lb', 54.9], ['C2', 'Red lentils', '25 lb', 58.9], [null, 'Prices can change', null, null]];
  // Other capitals than the names.
  assert.deepEqual(sections(sheet(rows)), [null, null, 'GRAINS IN BAGS', 'GRAINS IN BAGS', 'BEANS', 'BEANS']);
  const plain = rows.map(row => [row[0], row[1] === 'GRAINS IN BAGS' ? 'Grains in bags' : row[1] === 'BEANS' ? 'Beans' : row[1], row[2], row[3]]);
  assert.equal(sections(sheet(plain)), undefined);
  // Bold, or after a blank row.
  assert.deepEqual(sections(sheet(plain, { faces: plain.map(row => row[0] ? '0/0' : 'b1/0') })), [null, null, 'Grains in bags', 'Grains in bags', 'Beans', 'Beans']);
  assert.deepEqual(sections(sheet(plain, { rowNumbers: [1, 2, 3, 5, 6, 7, 9, 10, 11, 13] })), [null, null, 'Grains in bags', 'Grains in bags', 'Beans', 'Beans']);
  // A formula that was copied down gives 0 beside some titles. A product in the usual format can have only zeros too.
  const zeros = plain.map(row => row[1] === 'Beans' ? [null, 'Beans', null, 0] : row), faces = plain.map(row => row[0] ? '0/0' : 'b1/0');
  assert.deepEqual(sections(sheet([...zeros.slice(0, 5), [null, 'Peas', null, 0], ...zeros.slice(5)], { faces: [...faces.slice(0, 5), '0/0', ...faces.slice(5)] })), [null, null, 'Grains in bags', 'Grains in bags', 'Grains in bags', 'Beans', 'Beans']);
  // The rest of a text on the next line is no title, and neither is a link.
  const wrapped = [names, ['A1', 'Lid, white', 'each', 11.5], [null, 'for a bucket', null, null], ['A2', 'Lid, red', 'each', 12.5], [null, 'for a can', null, null], ['A3', 'Lid, blue', 'each', 12.5]];
  assert.equal(sections(sheet(wrapped)), undefined);
  assert.equal(sections(sheet(rows.map(row => row[0] || row[1].startsWith('Prices') ? row : [null, 'HTTPS://SHOP.EXAMPLE/LIST', null, null]))), undefined);
});

const goods = { name: 'goods', columns: [{ name: 'name', type: 'string', required: true, aliases: ['Title'] }, { name: 'sku', type: 'string', aliases: ['Variant SKU'] }, { name: 'price', type: 'number', aliases: ['Variant Price'] }] };
const exported = [['Handle', 'Title', 'Vendor', 'Size', 'Variant SKU', 'Variant Price', 'Image Src', 'Image Position'],
  ['tee', 'Crew tee', 'Alder', 'S', 'T-S', '19.99', 'https://cdn.example/tee-1.jpg', '1'], ['tee', '', '', 'M', 'T-M', '19.99', 'https://cdn.example/tee-2.jpg', '2'], ['tee', '', '', '', '', '', 'https://cdn.example/tee-3.jpg', '3'],
  ['belt', 'Leather belt', 'Alder', '32', 'B-32', '45', 'https://cdn.example/belt-1.jpg', '1'], ['belt', '', '', '34', 'B-34', '45', '', ''], ['belt', '', '', '', '', '', 'https://cdn.example/belt-2.jpg', '2']];

test('a further picture in the export of a shop is no product, and the variants get the name', async () => {
  const [found] = buildTables([{ kind: 'delimited', rows: exported }]).tables;
  assert.deepEqual(found.rows.filter(row => row.problem).map(row => row.row), [4, 7]);
  assert.match(found.notes.join(' '), /2 rows hold only another picture/);
  const mapping = await suggestMapping({ schema: goods, table: found });
  assert.deepEqual([mapping.fields.name.fillDown, mapping.fields.name.status], [true, 'review']);
  const approved = approveMapping({ schema: goods, table: found, mapping, reviewed: ['name', 'sku', 'price'] });
  assert.deepEqual((await applyMapping({ schema: goods, table: found, approved })).rows.map(row => [row.name, row.sku]), [['Crew tee', 'T-S'], ['Crew tee', 'T-M'], ['Leather belt', 'B-32'], ['Leather belt', 'B-34']]);
  // In a list of pictures each row is a record.
  const pictures = buildTables([{ kind: 'delimited', rows: exported.map(row => [row[0], row[6], row[7]]).filter(row => row[1]) }]).tables[0];
  assert.ok(pictures.rows.every(row => !row.problem));
});

test('the page of a product is not its picture', async () => {
  const schema = { name: 'goods', columns: [{ name: 'name', type: 'string', required: true }, { name: 'image_url', type: 'string', description: 'Web address of the picture' }] };
  const field = async (label, end) => (await suggestMapping({ schema, table: table(['name', label], ['oak', 'elm', 'ash'].map(name => [name, `https://shop.example/${name}${end}`])), provider: says(answer('name', 'c1'), answer('image_url', 'c2')) })).fields.image_url;
  const page = await field('product_url', '');
  assert.deepEqual([page.op, page.status], ['skip', 'review']);
  assert.match(page.why, /none of them looks like a picture/);
  assert.equal((await field('product_url', '.jpg')).source, 'product_url');
  assert.equal((await field('Image link', '')).source, 'Image link');
});

test('a price of another amount gives way to the column that has the name of the target', async () => {
  const schema = { name: 'goods', columns: [{ name: 'name', type: 'string', required: true }, { name: 'price', type: 'number', description: 'Price for one piece' }] };
  const price = async (columns, source, rows = [['Oats', 24, 1.2, 36], ['Rice', 30, 1.5, 45], ['Rye', 18, 0.9, 27]]) => (await suggestMapping({ schema, table: table(['name', ...columns], rows), provider: says(answer('name', 'c1'), answer('price', source)) })).fields.price;
  const swapped = await price(['Price', '$/lb', 'Price for 30 lb'], 'c3');
  assert.deepEqual([swapped.source, swapped.status], ['Price', 'review']);
  assert.match(swapped.why, /The model chose "\$\/lb"/);
  assert.equal((await price(['Cost per 100 g', 'Weight', 'Total cost'], 'c4')).source, 'Cost per 100 g');
  // The name alone does not prove it: the column is empty, or two columns are as good.
  assert.equal((await price(['Price', '$/lb'], 'c3', [['Oats', null, 1.2], ['Rice', null, 1.5], ['Rye', 18, 0.9]])).source, '$/lb');
  assert.equal((await price(['Cost per 100 g', 'Cost per bag', 'Total cost'], 'c4')).source, 'Total cost');
});

test('a line with a link above the names is a title', () => {
  const found = sheet([['Spring sale of games', 'Updated 10/6', 'https://shop.example/list'], ['Title', 'Publisher', 'These are only the games that we have looked at so far. More of them follow.'], ['Harbor', null, null], ['Sundial', 'Alder', null], ['Copper road', 'Birch', null]]);
  assert.deepEqual([found.headerRow, found.columns.slice(0, 2), found.rows.length], [2, ['Title', 'Publisher'], 3]);
  assert.match(found.titles.join(' '), /Spring sale of games/);
  // Without names below it, the line stays.
  assert.equal(sheet([['Mill', 'Contact', 'https://shop.example/a'], ['Oak & Co', 'Ines', 'https://shop.example/b'], ['Elm Ltd', 'Mara', 'https://shop.example/c']]).headerRow, 1);
});

test('two values with words of column names do not start another table', () => {
  const books = part => ['Harbor lights', 'Copper road', 'Night ferry', 'Stone soup', 'River song', 'Glass hill'].map(title => [`${title} ${part}`, null]);
  const found = buildTables([{ kind: 'sheet', heading: 'Books', sheet: 'Books', rows: [['Title', 'State'], ...books('I'), ['Moss', 'worn'], ...books('II'), ['The price of salt', 'good condition'], ...books('III')] }]).tables;
  assert.deepEqual(found.map(item => item.rows.length), [20]);
});

test('a row of groups above different names is a title', () => {
  const groups = ['System', 'System', 'Product', null, null, null, 'Storage', null, 'System', 'Product', 'Notes'];
  const names = ['Row ID', 'Product key', 'Vintage', 'Product name', 'Category', 'Bottle cost', 'Room', 'Bin', 'Active', 'Supplier', 'Read me first'];
  const records = ['Alder', 'Birch', 'Cedar', 'Elm'].map((name, index) => [`r${index}`, `k${index}`, 2010 + index, `${name} red`, 'Wine', 21.5 + index, 'Cellar', `${index}A`, 'y', 'North Trade', null]);
  const found = sheet([groups, names, ...records]);
  assert.deepEqual([found.headerRow, found.headerSuspect, found.columns, found.rows.length], [2, false, names, 4]);
  assert.match(found.titles.join(' '), /System System Product Storage/);
  // The names below come again, so they need the groups.
  const pairs = sheet([['Item', 'Small box', null, 'Large box', null], [null, 'Price', 'Quantity', 'Price', 'Quantity'], ['Alder', 2.5, 10, 4.5, 20], ['Birch', 3.5, 10, 5.5, 20]]);
  assert.deepEqual(pairs.columns, ['Item', 'Small box Price', 'Small box Quantity', 'Large box Price', 'Large box Quantity']);
  // A name of its own in the first row stays a name.
  assert.equal(sheet([['Item', 'Size', null, 'Box', null], [null, 'Width', 'Height', 'Price', 'Quantity'], ['Alder', 2.5, 10, 4.5, 20], ['Birch', 3.5, 10, 5.5, 20]]).columns[0], 'Item');
});

test('a product that is two times in a shop export gives its name to its variants', async () => {
  const schema = { name: 'goods', columns: [{ name: 'name', type: 'string', required: true }, { name: 'sku', type: 'string' }, { name: 'price', type: 'number' }] };
  const name = async second => (await suggestMapping({ schema, table: table(['Handle', 'Title', 'Variant SKU', 'Variant Price'], [
    ['crew-tee', 'Crew tee', 'T-S', 20], ['crew-tee', null, 'T-M', 20], ['crew-tee', second, 'T-S', 40], ['crew-tee', null, 'T-M', 40], ['leather-belt', 'Leather belt', 'B-32', 30], ['leather-belt', null, 'B-34', 30]]),
    provider: says(answer('name', 'c2'), answer('sku', 'c3'), answer('price', 'c4')) })).fields.name;
  const twice = await name('Crew tee');
  assert.deepEqual([twice.fillDown, twice.status], [true, 'review']);
  // Another name under the same key: the key does not tell the products apart.
  const mixed = await name('Night cap');
  assert.deepEqual([mixed.source, mixed.fillDown], ['Title', undefined]);
});
