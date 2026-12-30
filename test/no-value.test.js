import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, previewMapping, suggestMapping, validateMapping } from '@matt-o-matic/schema-adapter';
import { table } from './helpers.js';

const column = (name, type = 'string', more = {}) => ({ name, type, ...more });
const schema = { name: 'items', columns: [column('name', 'string', { required: true }), column('price', 'number'), column('added', 'date'), column('picture', 'string')] };
const names = schema.columns.map(({ name }) => name);
const list = rows => table(['Name', 'Price', 'Added', 'Picture'], rows.map(([price, added = '2026-03-01', picture = 'a.jpg'], index) => [`Lamp ${index + 1}`, price, added, picture]));
const suggest = source => suggestMapping({ schema, table: source });
const apply = async (source, mapping, approvedFrom = source) => {
  const { rows, quarantine } = await applyMapping({ schema, table: source, approved: approveMapping({ schema, table: approvedFrom, mapping, reviewed: names }) });
  return { prices: rows.map(({ price }) => price), rows, held: quarantine.map(({ errors }) => [errors[0].column, errors[0].value]) };
};

test('texts such as "sold out" in an optional number column become a list that a person approves', async () => {
  const source = list([['$8.50'], ['Sold out'], ['12.00'], ['SOLD  OUT'], ['Call for price'], ['9.25'], ['15 (10 add on)'], [null]]);
  const mapping = await suggest(source), { price } = mapping.fields;
  assert.deepEqual(price.noValue, ['Sold out', 'Call for price']);
  assert.equal(price.status, 'review');
  assert.match(price.why, /3 cells in the column "Price" hold a text and not a number: "Sold out", "Call for price"\. .*noValue/);
  // A text with a digit can hold a value, so its row is still set aside.
  assert.match(price.why, /1 of 4 cells/);
  assert.deepEqual(await apply(source, mapping).then(({ prices, held }) => [prices, held]), [[8.5, null, 12, null, null, 9.25, null], [['price', '15 (10 add on)']]]);
  // A later file: the approved texts are blank in any case, and a new one sets its row aside.
  const later = await apply(list([['sold out'], ['CALL FOR PRICE'], ['Reserved'], ['$7']]), mapping, source);
  assert.deepEqual([later.prices, later.held], [[null, null, 7], [['price', 'Reserved']]]);
});

test('without an approved list, or for a required target, such a text sets its row aside', async () => {
  const source = list([['8.50'], ['sold out'], ['12.00'], ['7'], ['9']]);
  const plain = { fields: { name: { op: 'text', source: 'Name' }, price: { op: 'number', source: 'Price' }, added: { op: 'skip' }, picture: { op: 'skip' } } };
  assert.deepEqual((await apply(source, plain)).held, [['price', 'sold out']]);
  const strict = { name: 'items', columns: [column('name'), column('price', 'number', { required: true })] };
  const mapping = await suggestMapping({ schema: strict, table: source });
  assert.equal(mapping.fields.price.noValue, undefined);
  assert.equal((await previewMapping({ schema: strict, table: source, mapping })).quarantine.length, 1);
});

test('the other cells must show what the column holds, and the name of a column is no such text', async () => {
  const price = async cells => (await suggest(list(cells.map(cell => [cell])))).fields.price;
  // One word can stand in most of the rows.
  assert.deepEqual((await price(['SOLD', 'SOLD', '$5', 'SOLD', 'SOLD', '$6', 'SOLD', '$7'])).noValue, ['SOLD']);
  // Many different texts beside a few numbers are a column of texts.
  assert.equal((await price(['in a box', 'two of these', '5', 'dropper bottle', 'in a tin', 'three of these', 'in a bag', 'no lid', 'one box'])).op, 'skip');
  // A row with the names of the columns, and a row with a sum, are no records. "Free" is a price.
  // Two values do not show what a column holds.
  assert.equal((await price(['5', '6', 'SOLD'])).noValue, undefined);
  for (const word of ['Price', 'List price', 'Total:', 'Price per unit', 'free']) assert.equal((await price(['5', '6', word, '7', '8'])).noValue, undefined, word);
});

test('a date column, and #N/A in a copied text, use the same list', async () => {
  const source = list([['5', '2026-03-01', 'a.jpg'], ['#N/A', 'unknown', 'b.jpg'], ['6', '2026-03-03', '#N/A'], ['8', '2026-03-04', 'c.jpg'], ['7', 'unknown', 'd.jpg'], ['#DIV/0!', '2026-03-05', 'e.jpg']]);
  const mapping = await suggest(source), { price, added, picture } = mapping.fields;
  assert.deepEqual([price.noValue, added.noValue, picture.noValue], [['#N/A'], ['unknown'], ['#N/A']]);
  assert.deepEqual([price.status, added.status, picture.status], ['review', 'review', 'review']);
  const { rows, held } = await apply(source, mapping);
  assert.deepEqual(rows.slice(1, 3), [{ name: 'Lamp 2', price: null, added: null, picture: 'b.jpg' }, { name: 'Lamp 3', price: 6, added: '2026-03-03', picture: null }]);
  // Another error says that a formula is broken, so a person sees the row.
  assert.deepEqual(held, [['price', '#DIV/0!']]);
});

test('noValue must be a list of texts, and only a column that is copied can have it', () => {
  const check = field => validateMapping({ fields: { name: { op: 'text', source: 'Name' }, price: field, added: { op: 'skip' }, picture: { op: 'skip' } } }, schema, list([['5']])).map(({ message }) => message);
  assert.deepEqual(check({ op: 'number', source: 'Price', noValue: ['sold out', '-999'] }), []);
  for (const bad of ['sold out', [5], ['']]) assert.deepEqual(check({ op: 'number', source: 'Price', noValue: bad }), ['noValue needs a list of texts.']);
  assert.deepEqual(check({ op: 'sum', sources: ['Price', 'Added'], noValue: ['x'] }), ['"sum" has no property "noValue".']);
});
