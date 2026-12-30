import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, suggestMapping } from '@matt-o-matic/schema-adapter';
import { table } from './helpers.js';

const schema = { name: 'prices', columns: [{ name: 'name', type: 'string', required: true, aliases: ['Product'] }, { name: 'size', type: 'string' }, { name: 'price', type: 'number' }] };
const suggest = async found => (await suggestMapping({ schema, table: found })).fields.name;

test('a row without a name that has another size and a price is the product above, for review', async () => {
  const found = table(['Product', 'Size', 'Price'], [['Rake', 'small', 9.5], [null, 'large', 12.5], ['Hose', '10 m', 19], [null, '20 m', 32], [null, '30 m', 41]]);
  const mapping = await suggestMapping({ schema, table: found });
  assert.deepEqual([mapping.fields.name.fillDown, mapping.fields.name.status], [true, 'review']);
  assert.match(mapping.fields.name.why, /3 rows have no name.*"Size".*turn off fillDown/);
  const approved = approveMapping({ schema, table: found, mapping, reviewed: ['name', 'size', 'price'] });
  assert.deepEqual((await applyMapping({ schema, table: found, approved })).rows.map(row => [row.name, row.size]), [['Rake', 'small'], ['Rake', 'large'], ['Hose', '10 m'], ['Hose', '20 m'], ['Hose', '30 m']]);
  // Most rows fit and some do not: only a note, and a person decides.
  const partly = await suggest(table(['Product', 'Size', 'Price'], [['Rake', 'small', 9.5], [null, 'medium', 11], [null, 'large', 12.5], [null, 'large', 14], ['Hose', '10 m', 19]]));
  assert.deepEqual([partly.fillDown, partly.status], [undefined, 'review']);
  assert.match(partly.why, /turn on fillDown/);
  // Each size can have its own code.
  assert.equal((await suggest(table(['SKU', 'Product', 'Size', 'Price'], [['KT-1', 'Rake', 'small', 9.5], ['KT-2', null, 'large', 12.5], ['KT-3', 'Hose', '10 m', 19]]))).fillDown, true);
  // A size can also be a number with its unit in the next column.
  const units = await suggest(table(['Product', 'Qty', 'Column 3', 'Price'], [['Oats', 5, 'lb', 9.5], [null, 25, 'lb', 32], ['Balm', 8, 'oz', 19], [null, 1, 'gal', 60]]));
  assert.equal(units.fillDown, true);
});

test('a blank name without another size stays blank', async () => {
  // The same size, no price, or other words: the name is not known.
  assert.equal((await suggest(table(['Product', 'Size', 'Price'], [['Rake', 'small', 9.5], [null, 'small', 12.5], ['Hose', '10 m', 19]]))).fillDown, undefined);
  assert.equal((await suggest(table(['Product', 'Size', 'Price'], [['Rake', 'small', 9.5], [null, 'large', null], ['Hose', '10 m', 19]]))).fillDown, undefined);
  assert.equal((await suggest(table(['Product', 'Size', 'Price', 'Comment'], [['Rake', 'small', 9.5, null], [null, 'large', 12.5, 'Garden spade with handle'], ['Hose', '10 m', 19, null]]))).fillDown, undefined);
  assert.equal((await suggest(table(['Product', 'Package', 'Price', 'Device'], [['Lamp driver', 'SO8', 9.5, 'KT900'], [null, 'QFN20', 12.5, 'KT350'], ['Hose', '10 m', 19, null]]))).fillDown, undefined);
  // Amounts and dates differ in each row, so they prove nothing.
  assert.equal((await suggest(table(['Product', 'Quantity', 'Price'], [['Rake', 4, 9.5], [null, 7, 12.5], ['Hose', 3, 19]]))).fillDown, undefined);
  // A title stands between the name and the row.
  const titled = table(['Product', 'Size', 'Price'], [['Rake', 'small', 9.5], ['Hoses', null, null], [null, 'large', 12.5], ['Hose', '10 m', 19]]);
  titled.rows[1].problem = 'This row looks like a section label or a total.';
  assert.equal((await suggest(titled)).fillDown, undefined);
});

test('a size takes the unit from the column beside it, for review', async () => {
  const fields = async (columns, rows, target = schema) => (await suggestMapping({ schema: target, table: table(columns, rows) })).fields;
  const { size } = await fields(['Product', 'Size', 'Column 3', 'Price'], [['Oats', 12.5, 'lb', 9.5], ['Balm', 8, 'oz', 19], ['Wash', 1, 'gal', 60]]);
  assert.deepEqual([size.op, size.sources, size.status], ['join', ['Size', 'Column 3'], 'review']);
  assert.equal((await fields(['Product', 'Size', 'Unit', 'Price'], [['Oats', 12.5, 'lb', 9.5], ['Balm', 8, 'oz', 19]])).size.op, 'join');
  // The unit has its own target, or the column beside the size is no unit.
  const own = { ...schema, columns: [...schema.columns, { name: 'unit', type: 'string' }] };
  assert.equal((await fields(['Product', 'Size', 'Unit', 'Price'], [['Oats', 12.5, 'lb', 9.5], ['Balm', 8, 'oz', 19]], own)).size.op, 'text');
  assert.equal((await fields(['Product', 'Size', 'Column 3', 'Price'], [['Oats', 12.5, 'new', 9.5], ['Balm', 8, 'old', 19]])).size.op, 'text');
});

test('a name that comes again, also with other capitals, never gives a column without a mark', async () => {
  const { price } = (await suggestMapping({ schema, table: table(['Product', 'Price', 'Stock', 'PRICE '], [['Oats', 12.5, 3, 9.5], ['Balm', 8, 4, 19]]) })).fields;
  assert.equal(price.status, 'review');
  assert.match(price.why, /2 columns share this name/);
});

test('a row without a name has the name above if a key says so', async () => {
  const columns = ['Handle', 'Product', 'Scent', 'Price', 'Picture'];
  const rows = [['soap-bar', 'Soap bar', 'Lime', 4.5, 'a.png'], ['soap-bar', null, 'Rose', 4.5, 'b.png'], ['soap-bar', null, 'Mint', 5, null], ['candle', 'Candle', 'Pine', 12, 'c.png'], ['candle', null, 'Rose', 13, null]];
  const sure = await suggest(table(columns, rows));
  assert.deepEqual([sure.fillDown, sure.status], [true, 'review']);
  assert.match(sure.why, /3 rows have no name.*"Handle" has the same value.*turn off fillDown/);
  // Rows with only a picture are no products, so a person decides.
  const pictures = await suggest(table(columns, [...rows, ['candle', null, null, null, 'd.png'], ['candle', null, null, null, 'e.png'], ['candle', null, null, null, 'f.png']]));
  assert.deepEqual([pictures.fillDown, pictures.status], [undefined, 'review']);
  assert.match(pictures.why, /turn on fillDown/);
  // Another key, or a key that says nothing.
  const other = await suggest(table(columns, rows.map((row, index) => index === 2 ? ['brush', ...row.slice(1)] : row)));
  assert.equal(other.fillDown, undefined);
});
