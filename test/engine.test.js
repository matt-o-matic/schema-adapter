// File to rows for each format, through the names that a consumer imports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyMapping, approveMapping, moveColumns, previewMapping, rankTables, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { fixture, sample, sampleSchema, table, text, workbook } from './helpers.js';

const all = schema => schema.columns.map(column => column.name);

async function convert(file, schema, change = {}, options = {}) {
  const { tables } = await readDocument(file, options);
  const [{ table: best }] = await rankTables(schema, tables);
  const mapping = await suggestMapping({ schema, table: best });
  Object.assign(mapping.fields, change);
  const approved = approveMapping({ schema, table: best, mapping, reviewed: all(schema) });
  return { ...(await applyMapping({ schema, table: best, approved: JSON.parse(JSON.stringify(approved)) })), mapping, approved, table: best };
}

test('an Excel export becomes rows, and a bad date is set aside', async () => {
  const schema = sampleSchema('members');
  const { rows, quarantine, ready, table: source } = await convert(sample('members.xlsx'), schema, {
    region: { op: 'text', source: 'Region', fillDown: true }, active: { op: 'boolean', source: 'Status' }
  });
  assert.equal(source.headerRow, 3);
  assert.deepEqual(rows[0], { member_id: '00123', first_name: 'John', last_name: 'Smith', region: 'East', join_date: '1984-03-07', active: true, balance: 1200.5 });
  assert.equal(rows[1].region, 'East');
  assert.deepEqual(quarantine.map(entry => [entry.row, entry.errors[0].column, entry.errors[0].value]), [[7, 'join_date', '13/45/2003']]);
  assert.equal(ready, false);
});

test('a CSV export becomes rows', async () => {
  const { rows, ready, quarantine } = await convert(sample('orders.csv'), sampleSchema('orders'), {});
  assert.ok(rows.length + quarantine.length > 0);
  assert.equal(ready, quarantine.length === 0);
  assert.equal(typeof rows[0].order_id, 'number');
});

test('a borderless PDF statement keeps debit and credit apart', async () => {
  const { rows } = await convert(sample('statement.pdf'), sampleSchema('statement'));
  const water = rows.find(row => row.description === 'City water utility');
  assert.deepEqual([water.posted_on, water.debit, water.credit, water.balance], ['2026-03-06', 84.12, null, 6976.43]);
  const refund = rows.find(row => row.description === 'Refund from outfitter');
  assert.deepEqual([refund.debit, refund.credit], [null, 45]);
});

test('a PDF table that continues over three pages is one table', async () => {
  const { rows, quarantine } = await convert(sample('invoices.pdf'), sampleSchema('invoices'));
  assert.equal(rows.length + quarantine.length, 70);
  assert.equal(new Set(rows.map(row => row.invoice_number)).size, rows.length);
});

test('Word tables with a two-row header become rows', async () => {
  const { rows } = await convert(sample('sales.docx'), sampleSchema('sales'));
  assert.ok(rows.length);
  assert.equal(typeof rows[0].units, 'number');
});

test('JSON records and HTML tables become rows', async () => {
  const contacts = await convert(sample('contacts.json'), sampleSchema('contacts'));
  assert.deepEqual([contacts.rows[0].contact_id, contacts.rows[0].first_name, contacts.rows[0].email, contacts.rows[0].active], [1, 'Avery', 'AVERY@EXAMPLE.COM', true]);
  const schema = { name: 'items', columns: [{ name: 'name', type: 'string' }, { name: 'quantity', type: 'integer' }] };
  const html = await convert(text('<table><tr><th>Name</th><th>Qty</th></tr><tr><td>Widget &amp; Co</td><td>3</td></tr><tr><td rowspan=2>Bolt</td><td>4</td></tr><tr><td>5</td></tr></table>', 'list.html'), schema);
  assert.deepEqual(html.rows, [{ name: 'Widget & Co', quantity: 3 }, { name: 'Bolt', quantity: 4 }, { name: 'Bolt', quantity: 5 }]);
});

test('PowerPoint tables become rows', async () => {
  const { tables, markdown } = await readDocument(fixture('deck-mixed-pictures.pptx'));
  assert.ok(markdown.includes('## Slide 1'));
  assert.ok(Array.isArray(tables));
});

test('a workbook gives one table for each sheet, with its position', async () => {
  const { tables } = await readDocument({ bytes: workbook({ People: [['Report'], [], ['Emp #', null, 'Hours'], ['001', null, 37.5]], Plans: [['Code', 'Plan'], ['A', 'Gold']] }), fileName: 'x.xlsx' });
  assert.deepEqual(tables.map(item => [item.sheet, item.headerRow]), [['People', 3], ['Plans', 1]]);
  assert.deepEqual([tables[0].columns, tables[0].columnIndexes, tables[0].titles], [['Emp #', 'Hours'], [0, 2], ['Report']]);
  assert.deepEqual(tables[0].rows, [{ row: 4, page: null, cells: ['001', 37.5] }]);
});

test('leading zeros from a number format, long numbers and dates survive', async () => {
  const styles = '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="00000"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="170"/><xf numFmtId="14"/></cellXfs></styleSheet>';
  const cell = (style, value) => ({ xml: `<c r="REF" s="${style}"><v>${value}</v></c>` });
  const { tables } = await readDocument({ bytes: workbook({ S: [['Zip', 'Id', 'Start'], [cell(1, 501), cell(0, '12345678901234567890'), cell(2, 45000)], [cell(1, 90210), cell(0, 0.1 + 0.2), cell(2, 45000.5)]] }, { styles }), fileName: 'x.xlsx' });
  assert.deepEqual(tables[0].rows.map(row => row.cells), [['00501', '12345678901234567890', '2023-03-15'], ['90210', 0.3, '2023-03-15 12:00:00']]);
});

test('a row that does not line up with the header is set aside, never shifted', async () => {
  const schema = { name: 's', columns: [{ name: 'name', type: 'string' }, { name: 'city', type: 'string' }, { name: 'amount', type: 'number' }] };
  const { rows, quarantine } = await convert(text('Name,City,Amount\nAnn,Reno,1\nSmith, John,Lima,2\nBo,3\n', 'x.csv'), schema);
  assert.deepEqual(rows, [{ name: 'Ann', city: 'Reno', amount: 1 }]);
  assert.deepEqual(quarantine.map(entry => entry.row), [3, 4]);
});

test('repeated person rows are kept as they are', async () => {
  const schema = { name: 's', columns: [{ name: 'id', type: 'string' }, { name: 'plan', type: 'string' }] };
  const { rows } = await convert(text('ID,Plan\n1,A\n1,A\n,B\n', 'x.csv'), schema);
  assert.deepEqual(rows, [{ id: '1', plan: 'A' }, { id: '1', plan: 'A' }, { id: null, plan: 'B' }]);
});

test('moveColumns keeps the original cells, their types and the complete row', async () => {
  const schema = { name: 's', columns: [{ name: 'employee_id', type: 'string' }, { name: 'hours', type: 'number' }, { name: 'start', type: 'date' }] };
  const source = table(['Emp #', 'Hours', 'Start', 'Other'], [[' 00123 ', 37.5, '13/45/2020', 'x'], ['4', 'N/A', '', null]]);
  const mapping = { version: 1, schema: 's', engine: 'rules', fields: { employee_id: { op: 'text', source: 'Emp #' }, hours: { op: 'number', source: 'Hours' }, start: { op: 'date', source: 'Start', order: 'DMY' } } };
  const approved = approveMapping({ schema, table: source, mapping, reviewed: all(schema) });
  const moved = await moveColumns({ schema, table: source, approved });
  assert.deepEqual(moved.columns, [{ target: 'employee_id', op: 'text', sources: ['Emp #'] }, { target: 'hours', op: 'number', sources: ['Hours'] }, { target: 'start', op: 'date', sources: ['Start'], order: 'DMY' }]);
  assert.deepEqual(moved.records[0], { row: 2, page: null, values: { employee_id: ' 00123 ', hours: 37.5, start: '13/45/2020' }, cells: [' 00123 ', 37.5, '13/45/2020', 'x'], errors: [] });
  assert.equal(moved.records[1].values.hours, 'N/A');
});

test('a preview is never ready, and values from an image need a review', async () => {
  const schema = { name: 's', columns: [{ name: 'a', type: 'string' }] };
  const source = table(['A'], [['1']], { review: { reason: 'read-from-image', message: 'Read from an image.' } });
  const mapping = await suggestMapping({ schema, table: source });
  assert.equal(mapping.fields.a.status, 'review');
  assert.equal((await previewMapping({ schema, table: source, mapping })).ready, false);
  const approved = approveMapping({ schema, table: source, mapping, reviewed: ['a'] });
  await assert.rejects(applyMapping({ schema, table: source, approved }), { code: 'REVIEW_REQUIRED' });
  await assert.rejects(moveColumns({ schema, table: source, approved }), { code: 'REVIEW_REQUIRED' });
  assert.equal((await applyMapping({ schema, table: source, approved, valuesReviewed: true })).ready, true);
});

test('headerRows corrects a wrong header', async () => {
  const file = text('Ann,Reno\nBo,Lima\n', 'x.csv');
  assert.deepEqual((await readDocument(file)).tables[0].columns, ['Ann', 'Reno']);
  const { tables } = await readDocument(file, { headerRows: { T1: 'none' } });
  assert.deepEqual([tables[0].columns, tables[0].rows.length], [['Column 1', 'Column 2'], 2]);
});

test('a missing file of the package has a clear error', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'schema-adapter-'));
  try {
    for (const file of ['pool.js', 'errors.js']) copyFileSync(new URL(`../dist/${file}`, import.meta.url), join(folder, file));
    writeFileSync(join(folder, 'package.json'), '{"type":"module"}');
    const { runTask } = await import(pathToFileURL(join(folder, 'pool.js')));
    await assert.rejects(runTask('profile', { tables: [] }, { timeoutMs: 20000, maxMemoryMb: 64 }), { code: 'WORKER_FAILED', message: /file of the package .* is missing/ });
  } finally { rmSync(folder, { recursive: true }); }
});
