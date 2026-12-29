import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestMapping } from '@matt-o-matic/schema-adapter';
import { buildTables } from '../dist/tables.js';
import { profileTable } from '../dist/profile.js';
import { table } from './helpers.js';

const sheet = (rows, merges = []) => buildTables([{ kind: 'sheet', heading: 'Sheet1', sheet: 'Sheet1', rows, merges: merges.map(([rowIndex, from, to]) => ({ rowIndex, from, to })) }]).tables;
const answer = (target, source) => ({ target, why: 'ok', op: 'number', source, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 0.95 });
const fake = fields => ({ name: 'fake', async complete() { return { output: { fields } }; } });

test('a form above the names of the columns is not the header', () => {
  const [found] = sheet([
    ['Parts of the Lantern', null, null, null, null, null],
    ['Total price:', null, 'Edited by:', 'Avery', 'Date:', '2026.3.04'],
    ['Version:', 'v1.2', 'Checked by:', 'Quinn', 'Date:', '2026.3.05'],
    ['Number', 'Part Number', 'Part Name', 'Material', 'Quantity', 'Unit'],
    ['Body v1.0', null, null, null, null, null],
    [1, 'KT-01', 'Arm', 'Steel', 2, 'pcs'], [2, 'KT-02', 'Plate', 'Steel', 4, 'pcs'], [3, 'KT-03', 'Cover', 'Brass', 1, 'pcs']
  ]);
  assert.deepEqual([found.headerRow, found.headerSuspect, found.columns], [4, false, ['Number', 'Part Number', 'Part Name', 'Material', 'Quantity', 'Unit']]);
  // Without a complete row of names, nothing moves.
  assert.equal(sheet([['Name:', 'Avery', 'Date:', '2026.3.04'], ['Kettle', 'steel', 'large', 'red'], ['Ladder', 'wood', 'small', 'blue']])[0].headerRow, 1);
  assert.equal(sheet([['Part:', 'Quantity:', 'Unit:'], ['Kettle', 2, 'pcs'], ['Ladder', 1, 'pcs']])[0].headerRow, 1);
});

test('a title or a section label that starts in the second column is not a name', () => {
  const names = [null, 'Reference Designator', 'Requested Quantity 1', 'Manufacturer Name', 'Description', 'Accept Substitutes?'];
  const [first] = sheet([
    [null, 'Order template', null, null, null, null],
    ['Item #', '*Designator', '*Qty', 'Manufacturer', 'Description / Value', 'Your Instructions'],
    [101, 'J1', 1, 'Kettle Works', 'Socket', 'x'], [102, 'J2', 4, 'Kettle Works', 'Plug', 'y'], [103, 'R1', 2, 'Lantern Parts', 'Resistor', 'z']
  ], [[0, 1, 5]]);
  assert.deepEqual([first.columns[1], first.headerSuspect], ['*Designator', false]);
  const [pod] = sheet([[null, 'Rear pod', null, null, null, null], names, [201, 'J1', 5, 'Kettle Works', 'Socket', 'Y'], [202, 'U1', 1, 'Lantern Parts', 'Driver', 'Y']]);
  assert.deepEqual([pod.titles, pod.columns], [['Rear pod'], ['Column 1', ...names.slice(1)]]);
  // A merged label over names that say nothing alone stays a part of the names.
  assert.deepEqual(sheet([[null, 'Hours', null, null], ['Name', 1, 2, 3], ['Avery', 8, 7, 8], ['Quinn', 6, 8, 8]], [[0, 1, 3]])[0].columns, ['Name', 'Hours 1', 'Hours 2', 'Hours 3']);
});

test('one name that is merged over two columns names both', () => {
  const [found] = sheet([['Part', null, 'Pieces', 'Price'], ['Frame', 'Top plate', 1, 150], ['Frame', 'Side plate', 2, 80], ['Bolts', 'M3 bolt', 12, 0.1]], [[0, 0, 1]]);
  assert.deepEqual(found.columns, ['Part', 'Part (2)', 'Pieces', 'Price']);
  // A merged letterhead is still no row of names.
const letter = [['Kettle Works', null, null, 'Form 7', null, null, 'Page'], ['a', 'b', 'c', 'd', 'e', 'f', 'g'], ['h', 'i', 'j', 'k', 'l', 'm', 'n']];
  assert.deepEqual([sheet(letter, [[0, 0, 2], [0, 3, 5]])[0].columns[1], sheet(letter, [[0, 0, 2], [0, 3, 5]])[0].headerSuspect], ['Kettle Works (2)', true]);
});

test('a column without a name and an amount from merged cells go to a person', async () => {
  const schema = { name: 'parts', columns: [{ name: 'quantity', type: 'number', description: 'How many are needed' }, { name: 'total_price', type: 'number', description: 'Price of the line' }] };
  const rows = [['Top', '3', '150'], ['Side', '9', '150'], ['Bolt', '12', '4']];
  const of = async (columns, notes) => { const { fields } = await suggestMapping({ schema, table: table(columns, rows, { notes }), provider: fake([answer('quantity', 'c2'), answer('total_price', 'c3')]) }); return [fields.quantity.status, fields.total_price.status]; };
  assert.deepEqual(await of(['Part', 'Pieces', 'Sum'], []), ['ok', 'ok']);
  assert.deepEqual(await of(['Part', 'Column 2', 'Sum'], []), ['review', 'ok']);
  assert.deepEqual(await of(['Part', 'Pieces', 'Sum'], ['Cells that are merged down a column were repeated on each row that they cover.']), ['ok', 'review']);
});

test('designators with the mark of their board are known', () => {
  assert.deepEqual(profileTable(table(['x', 'y'], [['main_C18/main_C19', 'a'], ['main_R6/main_R18', 'b'], ['top_U7', 'c'], ['top_C2', 'd']]))[0].looks, ['reference designators']);
});
