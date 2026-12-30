import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, suggestMapping } from '@matt-o-matic/schema-adapter';
import { parseBoolean, parseDate, parseDateTime, parseInteger, parseNumber } from '../dist/ops.js';
import { buildTables } from '../dist/tables.js';
import { table } from './helpers.js';

const answer = (target, source, fields = {}) => ({ target, why: 'ok', op: source ? 'text' : 'skip', source, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 0.95, ...fields });
const says = (...fields) => ({ name: 'fake', complete: async () => ({ output: { fields } }) });
const sheet = (rows, more = {}) => buildTables([{ kind: 'sheet', heading: 'Prices', sheet: 'Prices', rows, ...more }]).tables;

test('a time can stand behind each form of a date', () => {
  const day = '2019-07-29';
  for (const [value, time] of [
    ['2019 Jul 29 12:00:00 AM', '00:00:00'], ['07/29/2019 12:00:00 AM', '00:00:00'], ['29 Jul 2019 14:05', '14:05:00'], ['Jul 29 2019 12:00AM', '00:00:00'],
    ['Jul 29 2019 12:00:00:000PM', '12:00:00'], ['7/29/2019, 2:05:00 PM', '14:05:00'], ['2019/07/29 00:00:00+00', '00:00:00+00:00'], ['2019-07-29 14:05:00 UTC', '14:05:00Z'],
    ['29JUL2019:14:05:00', '14:05:00'], ['29-JUL-2019 02.05.00.000000 PM', '14:05:00'], ['20190729T140500', '14:05:00'], ['Mon Jul 29 14:05:00 UTC 2019', '14:05:00Z'],
    ['Mon Jul 29 2019 14:05:00 GMT+0200 (Summer Time)', '14:05:00+0200'], ['July 29, 2019 at 2:05 p.m.', '14:05:00']
  ]) assert.deepEqual([parseDate(value, { order: 'MDY' }), parseDateTime(value, { order: 'MDY' })], [day, `${day}T${time}`], value);
  for (const value of ['29.07.2019 14:05 Uhr', '29. Juli 2019', '29-juil.-2019', '29 de julio de 2019', '20190729', '2019-Jul-29', '29JUL2019', '2019年7月29日']) assert.equal(parseDate(value, { order: 'DMY' }), day, value);
  assert.equal(parseDate('2019-07-29 14:05:00 EST'), day);
  for (const [value, reason] of [['29-JUL-19', /Two-digit year/], ['07/29/19 0:00', /Two-digit year/], ['2019-07-29 25:00', /Not a real time/], ['2019-07-29 12.50', /Not a recognized/], ['2019-07-29 14:05 sold', /Not a recognized/], ['Jul 2019', /Not a recognized/], ['20191301', /Not a real date/], ['3/4/2019 1:00 PM', /either order/]]) assert.throws(() => parseDate(value), reason, value);
  assert.throws(() => parseDateTime('2019-07-29 14:05:00 EST'), /time zone/);
});

test('an optional target that most rows cannot fill is left out', async () => {
  const rows = (good, bad, count) => Array.from({ length: 10 }, (_, index) => [`I-${index}`, index < count ? bad : good]);
  const forms = {
    date: { good: '2019-07-29', bad: 'Q3 of 19', text: 'a date' }, datetime: { good: '2019-07-29 10:00', bad: '10 h', text: 'a date and time' }, boolean: { good: 'yes', bad: 'maybe', text: 'yes or no' },
    integer: { good: '3', bad: '3.5', text: 'a whole number' }, number: { good: '3.5', bad: 'ask us', text: 'a number' },
    enum: { good: 'new', bad: 'worn', text: 'one of the allowed values', values: ['new', 'used'] }, string: { good: 'short', bad: 'much too long', text: 'a text of up to 8 characters', maxLength: 8 }
  };
  for (const [type, { good, bad, text, ...more }] of Object.entries(forms)) for (const model of [false, true]) {
    const field = async (required, count) => {
      const schema = { name: 'things', columns: [{ name: 'id', type: 'string' }, { name: 'state', type, required, ...more }] };
      const source = table(['Id', 'State'], rows(good, bad, count));
      const mapping = await suggestMapping({ schema, table: source, ...(model ? { provider: says(answer('id', 'c1'), answer('state', 'c2')) } : {}) });
      return { ...mapping.fields.state, rows: (await applyMapping({ schema, table: source, approved: approveMapping({ schema, table: source, mapping, reviewed: ['id', 'state'] }) })).rows.length };
    };
    const most = await field(false, 9);
    assert.deepEqual([most.op, most.status, most.rows], ['skip', 'review', 10], type);
    assert.ok(most.why.includes(`Only 1 of 10 cells in the column "State" can be read as ${text}`), most.why);
    const some = await field(false, 2), needed = await field(true, 9);
    assert.deepEqual([some.source, some.status, some.rows], ['State', 'review', 8], type);
    assert.ok(some.why.includes(`2 of 10 cells in the column "State" cannot be read as ${text}`), some.why);
    assert.deepEqual([needed.source, needed.status, needed.rows], ['State', 'review', 1], type);
    assert.equal((await field(false, 0)).source, 'State');
  }
  // One wrong cell of two is no proof, but a column in which nothing fits is.
  const small = async (...cells) => (await suggestMapping({ schema: { name: 'things', columns: [{ name: 'price', type: 'number' }] }, table: table(['Price'], cells.map(cell => [cell])) })).fields.price;
  assert.deepEqual([(await small('3.5', 'ask us')).source, (await small('ask us', 'on call')).op], ['Price', 'skip']);
});

test('sizes below a merged label are names, also beside a 0 of a formula', () => {
  const rows = [
    ['Latin name', 'Common name', 'Size and price', null, null, 'Quantity', null, null, 'Total'],
    [null, null, '4"', '1G', '2-5G', '4"', '1G', '2-5G', 0],
    ['Acer example', 'Red maple', null, 7, 12, null, null, null, 0], ['Aster example', 'Blue aster', 4, 7, null, null, null, null, 0], ['Carex example', 'Low sedge', 4, null, null, null, null, null, 0]
  ];
  const merges = [{ rowIndex: 0, from: 2, to: 4 }, { rowIndex: 0, from: 5, to: 7 }];
  const [found] = sheet(rows, { merges });
  assert.deepEqual(found.columns, ['Latin name', 'Common name', 'Size and price 4"', 'Size and price 1G', 'Size and price 2-5G', 'Quantity 4"', 'Quantity 1G', 'Quantity 2-5G', 'Total']);
  assert.deepEqual([found.rows.length, found.headerSuspect], [3, false]);
  // A row with a value of its own in a first column, or with numbers below the label, is a record.
  assert.equal(sheet([rows[0], ['Abies example', null, '4"', '1G', '2-5G', null, null, null, 0], ...rows.slice(2)], { merges })[0].rows.length, 4);
  assert.equal(sheet([rows[0], [null, null, 4, 7, 12, null, null, null, 23], ...rows.slice(2)], { merges })[0].rows.length, 4);
});

const sectionOf = found => found.sectionColumn ? [...new Set(found.rows.filter(row => !row.problem).map(row => row.cells[found.columns.indexOf(found.sectionColumn)]))] : null;

test('each list beside another one has its own title as the section', () => {
  const names = ['Name', 'Price', null, 'Name', 'Price', null, 'Name', 'Price'];
  const goods = ['Oak', 'Elm', 'Ash', 'Fir', 'Yew'].map((name, index) => [name, 1.5 + index, null, `${name} juice`, 2.5 + index, null, index < 3 ? `${name} soap` : null, index < 3 ? 3.5 : null]);
  // The title of the third list is merged over two rows, and the others have a title of a part below their own.
  const found = sheet([['Sweets', null, null, 'Drinks', null, null, 'Household', null], ['Bars', null, null, 'Cans'], names, ...goods]);
  assert.deepEqual(found.map(sectionOf), [['Bars'], ['Cans'], ['Household']]);
  assert.deepEqual(sheet([['Prices in May'], names, ...goods]).map(sectionOf), [null, null, null]);
  assert.deepEqual(sheet([['Prices in May'], [null, null, null, 'Drinks', null, null, 'Household'], names, ...goods]).map(sectionOf), [null, null, null]);
});

test('each list below another one has its own title as the section', () => {
  const part = (title, names, end) => [[title], names, ...['Oak', 'Elm', 'Ash', 'Fir'].map((name, index) => [`${name} ${end}`, 1.5 + index, `${index + 1} kg`])];
  const rows = first => [...part(first, ['Name', 'Price', 'Weight'], 'bar'), ...part('Drinks', ['Drink', 'Price', 'Volume'], 'juice')];
  const numbers = [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13];
  assert.deepEqual(sheet(rows('Sweets'), { rowNumbers: numbers }).map(sectionOf), [['Sweets'], ['Drinks']]);
  // The first title says what the sheet is, or it looks different.
  assert.deepEqual(sheet(rows('Price list of the shop'), { rowNumbers: numbers }).map(sectionOf), [null, null]);
  const faces = first => rows('Oak & Sons').map((_, index) => index === 0 ? first : index === 6 ? 'b2/0' : index === 1 || index === 7 ? 'b3/1' : '0/0');
  assert.deepEqual(sheet(rows('Oak & Sons'), { rowNumbers: numbers, faces: faces('b9/0') }).map(sectionOf), [null, null]);
  assert.deepEqual(sheet(rows('Oak & Sons'), { rowNumbers: numbers, faces: faces('b2/0') }).map(sectionOf), [['Oak & Sons'], ['Drinks']]);
});

const goods = { name: 'goods', columns: [{ name: 'sku', type: 'string', description: 'Stock number of the item' }, { name: 'name', type: 'string', description: 'Name of the item' }, { name: 'category', type: 'string', description: 'Group that the item belongs to' },
  { name: 'on_hand', type: 'number', description: 'Quantity on hand' }, { name: 'price', type: 'number', description: 'Purchase price' }, { name: 'reorder_level', type: 'number', description: 'Order more at this number' }] };

test('the only column that says what an item is gives its name', async () => {
  const fields = async (columns, rows, ...answers) => (await suggestMapping({ schema: goods, table: table(columns, rows), provider: says(...answers) })).fields;
  const rows = [['Parks', 'Van', 3, 1], ['Parks', 'Truck', 5, 1], ['Water', 'Van', 2, 1]];
  const found = await fields(['Department', 'Equipment class', 'Equipment count', 'Low'], rows, answer('category', 'c2'), answer('on_hand', 'c3'), answer('reorder_level', 'c4'));
  assert.deepEqual([found.name.source, found.name.status, found.category.op, found.category.status], ['Equipment class', 'review', 'skip', 'review']);
  // A code says what the item is, and a list of categories is no list of items.
  const coded = await fields(['Code', 'Equipment class', 'Count', 'Low'], rows, answer('sku', 'c1'), answer('category', 'c2'), answer('on_hand', 'c3'));
  assert.deepEqual([coded.name.op, coded.category.source], ['skip', 'Equipment class']);
  const list = await fields(['Department', 'Category', 'Count', 'Low'], rows, answer('category', 'c2'), answer('on_hand', 'c3'));
  assert.deepEqual([list.name.op, list.category.source], ['skip', 'Category']);
});

test('a count is no amount of money', async () => {
  const price = async (label, values, required = false) => (await suggestMapping({ schema: { name: 'things', columns: [goods.columns[1], { ...goods.columns[4], required }] },
    table: table(['Item', label], values.map((value, index) => [`Thing ${index}`, value])), provider: says(answer('name', 'c1'), answer('price', 'c2')) })).fields.price;
  for (const label of ['Total', 'Number of units', 'Qty']) {
    const field = await price(label, ['1', '2', '2', '14']);
    assert.deepEqual([field.op, field.status], ['skip', 'review'], label);
    assert.match(field.why, /looks like a count/);
  }
  assert.equal((await price('Total', ['1', '2', '3'], true)).source, 'Total');
  for (const [label, values] of [['Total', ['120', '250', '90']], ['Total', ['$1', '$2', '$3']], ['Total', ['1.50', '2', '3']], ['Total price', ['1', '2', '3']], ['Stock price', ['1', '2', '3']]]) assert.equal((await price(label, values)).source, label);
});

test('a price for each size goes to a person', async () => {
  const price = async (...columns) => (await suggestMapping({ schema: { name: 'things', columns: [goods.columns[1], goods.columns[4]] },
    table: table(['Item', ...columns], ['Oak', 'Elm', 'Ash'].map((name, index) => [name, ...columns.map((_, column) => 2.5 + index + column)])), provider: says(answer('name', 'c1'), answer('price', 'c2')) })).fields.price;
  const many = await price('Price 4"', 'Price 1 gal');
  assert.deepEqual([many.source, many.status], ['Price 4"', 'review']);
  assert.match(many.why, /a price for each size or quantity: "Price 4"", "Price 1 gal"/);
  assert.doesNotMatch((await price('Price', 'Price 1 gal')).why, /each size/);
});

test('the word that a database writes for no value leaves a number, a date or a yes or no empty', async () => {
  for (const word of ['Null', 'null ', 'NULL', '(null)', '\\N', 'NaN']) {
    assert.deepEqual([parseNumber(word), parseInteger(word), parseBoolean(word), parseDate(word), parseDateTime(word)], [null, null, null, null, null], word);
  }
  // A person wrote these, or they are a fault of the file, so a person must see the row.
  for (const word of ['N/A', 'None', '-', 'nil', 'not available', 'TBD', '#N/A', 'Null 5']) for (const parse of [parseNumber, parseDate]) assert.throws(() => parse(word), /Not a/, word);
  const schema = { name: 'things', columns: [{ name: 'id', type: 'string' }, { name: 'price', type: 'number' }] };
  const source = table(['Id', 'Price'], [['A1', '3.5'], ['A2', '\\N'], ['A3', 'Null'], ['A4', '4']]);
  const mapping = await suggestMapping({ schema, table: source });
  assert.equal(mapping.fields.price.status, 'ok');
  assert.match(mapping.fields.price.why, /2 other cells say that they have no value/);
  const run = async columns => applyMapping({ schema: { ...schema, columns }, table: source, approved: approveMapping({ schema: { ...schema, columns }, table: source, mapping, reviewed: ['id', 'price'] }) });
  const optional = await run(schema.columns);
  assert.deepEqual([optional.rows.map(row => row.price), optional.quarantine.length], [[3.5, null, null, 4], 0]);
  // A text keeps its words.
  assert.equal((await applyMapping({ schema, table: table(['Id', 'Price'], [['Null', '1']]), approved: approveMapping({ schema, table: source, mapping, reviewed: ['id', 'price'] }) })).rows[0].id, 'Null');
});

test('cells that say there is no value do not count when most of the other cells cannot be read', async () => {
  const schema = { name: 'things', columns: [{ name: 'id', type: 'string' }, { name: 'bought', type: 'date' }] };
  const rows = Array.from({ length: 12 }, (_, index) => [`A${index}`, index < 8 ? 'NULL' : 'Q3']);
  const { bought } = (await suggestMapping({ schema, table: table(['Id', 'Bought'], rows) })).fields;
  assert.equal(bought.op, 'skip');
  assert.match(bought.why, /Only 0 of 4 cells/);
});

test('an error of the spreadsheet above the names is no title and no name', () => {
  const plants = Array.from({ length: 6 }, (_, index) => [`P-${index}`, `Plant ${'abcdef'[index]}`, 32, 1.5 + index, 40 * index, '2027-04-19', 100 + index]);
  const names = ['Code', 'Plant name', 'Tray', 'List price', 'Quantity', 'Next date', 'Next quantity'];
  const [list] = sheet([[null, null, null, null, null, 'Availability of spring'], [null, '#VALUE!', '#VALUE!'], [], [null, null, null, 2, null, '#VALUE!'], [], names, ...plants, ['P-9', 'Plant z', '#N/A', 3, 5, '2027-04-19', 9]]);
  assert.deepEqual(list.columns, names);
  assert.equal(list.headerRow, 6);
  assert.deepEqual(list.titles, ['Availability of spring', '2']);
  // A record keeps its error, so that a person sees it.
  assert.equal(list.rows.at(-1).cells[2], '#N/A');
  // Errors below good names change nothing.
  const [plan] = sheet([['Break', '2027-01-04', '2027-01-05', '2027-01-06'], ...['Early', 'Noon', 'Late'].map(name => [name, '#VALUE!', '#VALUE!', '#VALUE!'])]);
  assert.deepEqual(plan.columns, ['Break', '2027-01-04', '2027-01-05', '2027-01-06']);
  assert.equal(plan.rows.length, 3);
});

test('the head of a letter with a date stands above the names', () => {
  const goods = Array.from({ length: 6 }, (_, index) => [`N-${index}`, `Laptop ${'abcdef'[index]}`, 300 + index, 'NEW', '1-year']);
  const names = ['Manufacturer P/N', 'Description', 'Price', 'Condition', 'Warranty'], wide = names.map(name => name === 'Price' ? `${' '.repeat(45)}Price ` : name);
  const letter = [['2014-04-03', 'TERMS AND CONDITIONS:', '11 Long Street, Upper Town'], [null, '1. A price can change without a notice to the customer.', 'Tel: 01234567890'], [null, '2. The warranty is the one of the maker of the goods.', 'Email: sales@example.com'], []];
  const [list] = sheet([...letter, wide, ...goods]);
  assert.deepEqual(list.columns, names);
  assert.equal(list.rows.length, 6);
  // A small table of its own with a phone number stays a table.
  const [people] = sheet([['Name', 'Phone', 'Town'], ['Ines', 'Tel: 01234567890', 'Upper Town'], ['Omar', 'Tel: 01234567891', 'Lower Town'], [], names, ...goods]);
  assert.deepEqual(people.columns.slice(0, 3), ['Name', 'Phone', 'Town']);
});

test('a group title in a row that repeats the other names is a section, and no new table', () => {
  const names = ['Part no.', 'Description', 'Price', 'Condition', 'Warranty'], group = title => [null, title, 'Price', 'Condition', 'Warranty'];
  const rows = (code, count) => Array.from({ length: count }, (_, index) => [`${code}-${index}`, `Machine ${code}${index}`, 100 + index, 'good', '90 days']);
  const lists = sheet([names, group('NEW, 1-YEAR WARRANTY'), ...rows('A', 9), group('FACTORY REFURBISHED'), ...rows('B', 4), group('USED'), ...rows('C', 3)]);
  assert.equal(lists.length, 1);
  assert.deepEqual(lists[0].columns, [...names, 'Section']);
  const records = lists[0].rows.filter(row => !row.problem);
  assert.equal(records.length, 16);
  assert.deepEqual([0, 9, 15].map(index => records[index].cells[5]), ['NEW, 1-YEAR WARRANTY', 'FACTORY REFURBISHED', 'USED']);
  // Another name over the numbers or the sizes is the header of another table.
  assert.equal(sheet([names, ...rows('A', 9), [], ['Part no.', 'Description', 'Price', 'Length', 'Warranty'], ...rows('B', 4)]).length, 2);
});
