import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, rankTables, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { text } from './helpers.js';
import { HEAD, extract, start } from './record-helpers.js';

const all = schema => schema.columns.map(column => column.name);

async function convert(file, schema, change = {}, options = {}) {
  const { tables } = await readDocument(file, options);
  const [{ table: best }] = await rankTables(schema, tables);
  const mapping = await suggestMapping({ schema, table: best });
  Object.assign(mapping.fields, change);
  const approved = approveMapping({ schema, table: best, mapping, reviewed: all(schema) });
  return { ...(await applyMapping({ schema, table: best, approved: JSON.parse(JSON.stringify(approved)) })), mapping, approved, table: best };
}

test('100,000 rows convert within the default limits', { timeout: 120_000 }, async () => {
  const lines = ['id,name,amount,when'];
  for (let i = 0; i < 100_000; i++) lines.push(`${i},Person ${i},${i}.25,2026-03-${String(1 + (i % 28)).padStart(2, '0')}`);
  const schema = { name: 's', columns: [{ name: 'id', type: 'integer', required: true }, { name: 'name', type: 'string' }, { name: 'amount', type: 'number' }, { name: 'when', type: 'date' }] };
  const { rows, ready } = await convert(text(lines.join('\n'), 'big.csv'), schema);
  assert.equal(rows.length, 100_000);
  assert.equal(ready, true);
  assert.deepEqual(rows[99_999], { id: 99999, name: 'Person 99999', amount: 99999.25, when: '2026-03-12' });
});

test('the time to join pages grows with their number, for one long invoice and for many receipts', { timeout: 120_000 }, async () => {
  // Work that grows with the square of the pages takes more than 30 seconds for each of these two files.
  const rows = page => Array.from({ length: 60 }, (_, index) => `Part ${page}-${index} steel | 2 | 3.00 | 6.00`).join('\n');
  const long = Array.from({ length: 120 }, (_, page) => `${page ? '' : HEAD}Description | Qty | Price | Amount\n${rows(page)}`).join('\f');
  const slips = Array.from({ length: 500 }, (_, page) => `Corner Cafe ${page}\nDate: 2026-03-04\n${Array.from({ length: 40 }, (_, index) => `Latte ${index} ${page * 7 + index} | 4.50`).join('\n')}\nTotal ${page + 20}.50`).join('\f');
  const roles = (count, role) => Object.fromEntries(Array.from({ length: count }, (_, index) => [index + 1, [start(null, { role: index ? role : 'start' })]]));
  const began = performance.now();
  const [invoice, receipts] = [await extract(long, Array(200).fill({}), { pages: roles(120, 'continues') }), await extract(slips, Array(500).fill({}), { pages: roles(500, 'start') })];
  assert.deepEqual([invoice.records.length, receipts.records.length], [1, 500]);
  assert.ok(performance.now() - began < 45_000, `${Math.round(performance.now() - began)} ms`);
});
