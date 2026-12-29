import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { text } from './helpers.js';

const read = async (content, name = 'x.md') => readDocument(text(content, name));

test('repeated labels become rows, and every value needs a review', async () => {
  const { tables, warnings } = await read('Contacts\n\n**Name:** Ann Lee\nCity: Reno\nBalance: 5.50\n\nName: Bo Ray\nBalance: 7\n\nName: Cy Fox\nCity: Lima\nBalance: 9\n');
  const [table] = tables;
  assert.deepEqual([table.kind, table.review.reason, table.columns], ['list', 'read-from-list', ['Name', 'City', 'Balance']]);
  assert.deepEqual(table.rows.map(row => row.cells), [['Ann Lee', 'Reno', '5.50'], ['Bo Ray', null, '7'], ['Cy Fox', 'Lima', '9']]);
  assert.match(warnings.join(), /from a list/);
  const schema = { name: 's', columns: [{ name: 'name', type: 'string', required: true }, { name: 'balance', type: 'number' }] };
  const mapping = await suggestMapping({ schema, table });
  assert.ok(Object.values(mapping.fields).every(field => field.status === 'review'));
  const approved = approveMapping({ schema, table, mapping, reviewed: ['name', 'balance'] });
  await assert.rejects(applyMapping({ schema, table, approved }), { code: 'REVIEW_REQUIRED' });
  assert.equal((await applyMapping({ schema, table, approved, valuesReviewed: true })).rows[1].balance, 7);
});

test('bullets, numbers, labeled parts and titles', async () => {
  const split = (await read('- Ann Lee - Reno - 35\n- Bo Ray - Lima - 41\n- Cy Fox - Oslo - 29\n')).tables[0];
  assert.deepEqual([split.columns, split.rows[2].cells], [['Column 1', 'Column 2', 'Column 3'], ['Cy Fox', 'Oslo', '29']]);
  const labeled = (await read('1. Name: Ann, Age: 35\n2. Name: Bo, Age: 41\n3. Name: Cy, Age: 29\n')).tables[0];
  assert.deepEqual([labeled.columns, labeled.rows[0].cells], [['Name', 'Age'], ['Ann', '35']]);
  const titled = (await read('<h2>Ann</h2><p>City: Reno</p><p>Age: 3</p><h2>Bo</h2><p>City: Lima</p><p>Age: 4</p><h2>Cy</h2><p>City: Oslo</p><p>Age: 5</p>', 'x.html')).tables[0];
  assert.deepEqual([titled.columns, titled.rows[1].cells], [['Title', 'City', 'Age'], ['Bo', 'Lima', '4']]);
});

test('an entry that does not fit is set aside, and an unsteady list gives a reason and no rows', async () => {
  const entries = Array.from({ length: 9 }, (_, index) => `Name: P${index}\nCity: C${index}`);
  const one = (await read([...entries, 'Name: Last\nCity: X\nand a second line'].join('\n'))).tables[0];
  assert.deepEqual([one.rows.length, one.rows.filter(row => row.problem).map(row => row.row)], [10, [19]]);
  for (const content of ['Name: Ann\nCity: Reno\nName: Bo\nName: Cy\nPet: Cat\nHat: Red\n', '- Milk\n- Eggs, large, brown\n- Bread\n- Tea, green\n', '- Ann, Reno\n- Bo\n- Cy, Lima, 3\n- Di\n']) {
    const result = await read(content);
    assert.equal(result.tables.length, 0, content);
    assert.match(result.noRecordsReason, /do not (?:have the same labels|split into the same parts)/);
  }
  assert.match((await read('A letter.\n\nDear Ann,\n\nThank you: we got it.\n')).noRecordsReason, /No table and no steady list/);
});

test('a list with a wrapped entry gives a reason and no cut values (#11)', async () => {
  for (const content of ['- Ann Lee - 35 - West\nHall\n- Bo Ray - 41 - East\n- Cy Fox - 29 - North\n', '- Ann Lee - 35 - West\n- Bo Ray - 41 - East\n- Cy Fox - 29 - North\nHall\n']) {
    const { tables, noRecordsReason } = await read(content);
    assert.equal(tables.length, 0);
    assert.match(noRecordsReason, /second line/);
  }
  assert.equal((await read('- Ann Lee - 35\n- Bo Ray - 41\n- Cy Fox - 29\n\nPrinted on Monday.\n')).tables.length, 1);
});
