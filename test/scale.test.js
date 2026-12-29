import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, rankTables, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { text } from './helpers.js';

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
