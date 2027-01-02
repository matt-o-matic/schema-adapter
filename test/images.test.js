import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, moveColumns, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { joinPages } from '../dist/tables.js';
import { fixture, sample } from './helpers.js';

const fake = (answer, seen = []) => ({ name: 'fake', async complete(request) { seen.push(request); return { output: typeof answer === 'function' ? answer(request) : answer }; } });
const one = (columns, rows, extra = {}) => ({ tables: [{ title: null, columns, rows, complete: true, ...extra }] });
const read = (name, answer, seen, more = {}) => readDocument(fixture(name), { readImages: { provider: fake(answer, seen), sendDocument: true }, ...more });

test('an image leaves only with a provider and consent', async () => {
  const seen = [];
  for (const [readImages, code] of [[{}, 'PROVIDER_REQUIRED'], [{ provider: fake({}, seen) }, 'CONSENT_REQUIRED'], [{ provider: fake({}, seen), sendDocument: 'yes' }, 'CONSENT_REQUIRED']]) {
    await assert.rejects(readDocument(fixture('scanned-page.png'), { readImages }), { code });
  }
  await assert.rejects(readDocument(fixture('scanned-page.png')), { code: 'NO_READABLE_TEXT' });
  await readDocument(sample('orders.csv'), { readImages: { provider: fake({}, seen), sendDocument: true } });
  assert.equal(seen.length, 0);
});

test('a table from an image needs a review before use, and an unreadable cell is not a blank', async () => {
  const seen = [];
  const { tables, warnings } = await read('scanned-page.png', one(['Name', 'Hours'], [['Avery', '8'], ['Morgan', null], ['Riley', ''], ['Quinn']]), seen);
  assert.equal(seen[0].task, 'read-table');
  assert.equal(Buffer.from(seen[0].images[0].data).subarray(1, 4).toString(), 'PNG');
  const [table] = tables;
  assert.deepEqual([table.kind, table.review.reason, table.columns], ['image', 'read-from-image', ['Name', 'Hours']]);
  assert.ok(warnings.some(text => text.includes('Compare each one')));
  const schema = { name: 's', columns: [{ name: 'name', type: 'string' }, { name: 'hours', type: 'number' }] };
  const mapping = await suggestMapping({ schema, table });
  assert.ok(Object.values(mapping.fields).every(field => field.status === 'review'));
  const approved = approveMapping({ schema, table, mapping, reviewed: ['name', 'hours'] });
  await assert.rejects(applyMapping({ schema, table, approved }), { code: 'REVIEW_REQUIRED' });
  const { rows, quarantine } = await applyMapping({ schema, table, approved, valuesReviewed: true });
  assert.deepEqual(rows, [{ name: 'Avery', hours: 8 }, { name: 'Riley', hours: null }]);
  assert.deepEqual(quarantine.map(entry => entry.row), [2, 4]);
  assert.match((await moveColumns({ schema, table, approved, valuesReviewed: true })).records[1].problem, /could not be read/);
});

test('scanned PDF pages are read, and rows left out are reported', async () => {
  const seen = [];
  const { tables, noRecordsReason } = await read('scanned.pdf', one([], [['A', '1'], ['B', '2']], { complete: false }), seen);
  assert.equal(noRecordsReason, null);
  assert.deepEqual(tables[0].columns, ['Column 1', 'Column 2']);
  assert.equal(tables[0].rows[0].page, 1);
  assert.ok(tables[0].notes.some(note => note.includes('left out rows')));
});

test('blank names for all columns are no header, so the first record stays', async () => {
  const rows = [['Avery', '8'], ['Quinn', '7'], ['Riley', '6']];
  const { tables: [table] } = await read('scanned-page.png', one(['', ' '], rows));
  assert.deepEqual([table.columns, table.rows.map(row => row.cells)], [['Column 1', 'Column 2'], rows]);
  // One name is enough for a header.
  const { tables: [named] } = await read('scanned-page.png', one(['Name', ''], rows));
  assert.deepEqual([named.columns, named.rows.length], [['Name', 'Column 2'], 3]);
});

test('a number that is broken over two lines of an image is one number', async () => {
  const { tables: [table] } = await read('scanned-page.png', one(['Name', 'Phone', 'Note'], [['Avery', '555-\n0100', 'late\nshift'], ['Quinn', '555-0101', '2 -\n3']]));
  assert.deepEqual(table.rows.map(row => row.cells), [['Avery', '555-0100', 'late\nshift'], ['Quinn', '555-0101', '2 -\n3']]);
});

test('an image without a table gives a reason', async () => {
  const { tables, noRecordsReason } = await read('scanned-page.png', { tables: [] });
  assert.deepEqual(tables, []);
  assert.match(noRecordsReason, /no table/);
});

test('malformed answers and failures are errors', async () => {
  for (const answer of [null, { tables: {} }, one(['a'], [[1]]), one(['a'], [['x']], { extra: 1 })]) await assert.rejects(read('scanned-page.png', answer), { code: 'PROVIDER_INVALID_RESPONSE' });
  await assert.rejects(read('scanned.pdf', () => { throw new Error('busy'); }), { code: 'PROVIDER_FAILED' });
  await assert.rejects(read('scanned-page.png', one(Array(600).fill('a'), [])), { code: 'LIMIT_EXCEEDED' });
});

test('two different tables on consecutive pages stay apart', () => {
  const page = (number, rows, extra = {}) => ({ heading: `Page ${number}`, page: number, kind: 'document', rows, ...extra });
  const invoices = page(1, [['Invoice', 'Total'], ['A', '1']]);
  assert.equal(joinPages([invoices, page(2, [['Product', 'Price'], ['Bolt', '2']])]).length, 2);
  assert.equal(joinPages([invoices, page(2, [['Bolt', '2'], ['Nut', '3']])]).length, 1);
  assert.equal(joinPages([{ ...invoices, header: 'first' }, page(2, [['Name', 'City'], ['Ann', 'Reno']], { header: 'first' })]).length, 2);
});
