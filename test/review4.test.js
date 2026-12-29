// One test for each defect of the fourth review. The numbers are in docs/review.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { proposeSchema, readDocument } from '@matt-o-matic/schema-adapter';
import { extractPages } from '../dist/documents/extract.js';
import { HEAD, extract, facts, only, reasons, receipt, start } from './record-helpers.js';
import { text } from './helpers.js';

const ROWS = 'Description | Qty | Price | Amount\n';

test('A1: an amount due after a payment is never the total', async () => {
  for (const line of ['Amount Paid 100.00', 'Previous Balance 100.00']) {
    const record = await only(`${HEAD}${line}\nAmount Due 100.00`, { ...facts, total: '100.00' });
    assert.deepEqual([record.data.total, record.ready], [null, false], line);
  }
  const unpaid = await only(`${HEAD}Amount Paid 0.00\nAmount Due 100.00`, { ...facts, total: '100.00' });
  assert.equal(unpaid.data.total, 100);
});

test('A2: a credit mark or a sign in the next segment is not lost', async () => {
  for (const line of ['Total 45.00 | CR', 'Total | 45.00 | CREDIT', 'Total - | 45.00', 'Total 45.00 USD CR', 'Total | 45.00 USD | CR', 'Total | 45.00 | USD | CR', 'Total | - | USD 45.00']) {
    const record = await only(`${HEAD}${line}`, { ...facts, total: '45.00' });
    assert.deepEqual([record.data.total, reasons(record, 'total')], [null, ['ambiguous']], line);
  }
  for (const line of ['Total 45.00 USD', 'Total | 45.00 | USD', 'Total: | $45.00']) assert.equal((await only(`${HEAD}${line}`, { ...facts, total: '45.00' })).data.total, 45, line);
});

test('A3: two scans that differ only in a credit mark are not copies', async () => {
  const slip = end => `Corner Cafe\nDate: 2026-03-04\nLatte 4.50\nTotal 4.50${end}\nThank you for your visit to our store today please keep this slip for your records returns within thirty days with the original receipt and card used for payment`;
  const run = async end => {
    let id = 0;
    const pages = ['', end].map((suffix, index) => ({ page: index + 1, images: [Buffer.alloc(8)], lines: slip(suffix).split('\n').map(line => ({ id: ++id, page: index + 1, text: line, fromImage: true, segments: [{ text: line, x0: 0, x1: 120 }] })) }));
    const provider = { name: 'fake', complete: async ({ task, responseSchema }) => ({ output: task === 'split' ? { pages: pages.map(({ page }) => ({ page, segments: [start(null)] })) } : Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type }]) => [key, type === 'object' ? { value: null } : []])) }) };
    return extractPages(pages, { schema: receipt, provider, assume: {}, concurrency: 1 });
  };
  assert.deepEqual((await run(' CR')).records.map(record => reasons(record, null)), [['same-number'], ['same-number']]);
  assert.equal((await run('')).records.length, 1);
});

test('A4: a percent sign in its own segment still marks a rate', async () => {
  const wrong = await only(`${HEAD}Sales Tax 8.25 | % | 18.15\nTotal 238.15`, { ...facts, total: '238.15', tax: '8.25' });
  assert.equal(wrong.data.tax, null);
  const right = await only(`${HEAD}Sales Tax 8.25 | % | 18.15\nTotal 238.15`, { ...facts, total: '238.15', tax: '18.15' });
  assert.equal(right.data.tax, 18.15);
});

test('A5: amounts with a currency code still show two items', async () => {
  const record = await only(`${HEAD}${ROWS}Panel | 1 | USD 0.00 | USD 0.00\nCable | 3 | USD 10.00 | USD 30.00\nTotal | | | USD 30.00`, { ...facts, total: '30.00', rows: [{ line: 5, last_line: 6, description: 'Panel', quantity: '3', unit_price: '10.00', amount: '30.00' }] });
  assert.deepEqual(reasons(record, 'lines[0]'), ['uncited-amount']);
});

test('A6: a line that is wrong by one cent is reported, and a rounded price is not', async () => {
  const run = (quantity, price, amount) => only(`${HEAD}${ROWS}Cable | ${quantity} | ${price} | ${amount}\nTotal | | | ${amount}`, { ...facts, total: amount, rows: [{ line: 5, description: 'Cable', quantity, unit_price: price, amount }] });
  for (const [price, amount] of [['0.29', '0.59'], ['2.30', '4.61'], ['4.10', '8.21']]) assert.deepEqual(reasons(await run('2', price, amount), 'lines[0].amount'), ['line-math'], price);
  for (const row of [['2', '2.30', '4.60'], ['1.5', '3.33', '5.00'], ['1000', '0.123', '123.40']]) assert.deepEqual((await run(...row)).review.filter(entry => entry.path?.startsWith('lines')), [], row.join(' '));
});

test('A7: the next word is not AM or PM, and a named time zone is refused', async () => {
  const schema = { name: 'visits', columns: [{ name: 'issue_date', type: 'datetime' }] };
  const run = async time => (await only(`Date: 2026-02-03 ${time}`, { issue_date: `2026-02-03 ${time.slice(0, 5)}` }, { schema })).data.issue_date;
  for (const [time, wanted] of [['05:30 | Paid', '05:30'], ['05:30 POS #2', '05:30'], ['12:15 | Auth 4421', '12:15'], ['14:30 | Amount 5.00', '14:30'], ['05:30 PM', '17:30'], ['05:30 p.m.', '17:30'], ['05:30 | PM', '17:30'], ['05:30pm', '17:30']]) assert.equal(await run(time), `2026-02-03T${wanted}:00`, time);
  for (const time of ['05:30 PST', '05:30 PM UTC', '05:30 (EST)']) assert.equal(await run(time), null, time);
});

test('A8: a date that does not exist does not decide the date order', async () => {
  const record = await only(`${HEAD.replace('2026-02-03', '02/03/2026')}Part No: 31-02-2026\nTotal 45.00`, { ...facts, issue_date: '02/03/2026', total: '45.00' });
  assert.equal(record.data.issue_date, null);
});

test('A9: a currency in small letters is a currency, and a word is not', async () => {
  const schema = { name: 'bills', columns: [{ name: 'total', type: 'number' }] };
  const run = async line => reasons(await only(`${HEAD}${line}\nTotal 45.00`, { total: '45.00' }, { schema }), null);
  assert.deepEqual(await run('Currency: eur'), ['currency']);
  assert.deepEqual(await run('Payable in all cases within ten days'), []);
});

test('A10: a street address is not a customer', async () => {
  const record = await only(`${HEAD}Bill To:\n123 Main Street\nTotal 45.00`, { ...facts, customer: '123 Main Street', total: '45.00' });
  assert.deepEqual([record.data.customer, reasons(record, 'customer')], [null, ['label-mismatch']]);
});

test('A11: a page of terms with an item or a tax is not left out in silence', async () => {
  for (const [line, role] of [['Installation of replacement control panel and all wiring | 89.00', 'unassigned'], ['Tax | 89', 'unassigned'], ['A late fee of $25.00 applies to each invoice that is not paid on time.', 'terms']]) {
    const result = await extract(`${HEAD}Total 15.00\f${line}`, { ...facts, total: '15.00' }, { pages: { 1: [start()], 2: [start(5, { role: 'terms' })] } });
    assert.equal(result.pages[1].role, role, line);
  }
});

test('A12 and A14: a link uses the name of the parent column, and a generated key is a key', async () => {
  const lines = references => `CREATE TABLE invoice_lines (invoice_id int REFERENCES ${references}, item text);`;
  const named = await proposeSchema({ sql: `CREATE TABLE invoices (ID int PRIMARY KEY, vendor text); ${lines('invoices(id)')}` });
  assert.equal(named.tables[0].children[0].link.references, 'ID');
  const generated = await proposeSchema({ sql: `CREATE TABLE invoices (key_no int GENERATED ALWAYS AS IDENTITY (START WITH 1) PRIMARY KEY, vendor text); ${lines('invoices')}` });
  assert.ok(!generated.questions.some(question => /does not name the column/.test(question.text)));
});

test('A13: read only counts on a reference and on a combined type', async () => {
  const logs = { type: 'string' };
  for (const log of [{ $ref: '#/$defs/logs', readOnly: true }, { allOf: [{ $ref: '#/$defs/logs' }], readOnly: true }, { anyOf: [logs, { type: 'null' }], readOnly: true }]) {
    const { tables, leftOut } = await proposeSchema({ definition: { type: 'object', properties: { id: { type: 'string' }, log }, $defs: { logs } } });
    assert.deepEqual([tables[0].columns.map(column => column.name), leftOut.map(item => item.column)], [['id'], ['log']]);
  }
});

test('A15: a list with the labels Title and Heading keeps its first lines', async () => {
  const { tables: [table] } = await readDocument(text(['Ann', 'Bo', 'Cy'].map(name => `${name}\nTitle: Driver\nHeading: West`).join('\n'), 'staff.md'));
  assert.deepEqual([table.columns.length, table.rows[0].cells], [3, ['Ann', 'Driver', 'West']]);
});

test('A16: a number with a space is one number', async () => {
  for (const [label, number] of [['Invoice No: ', '2026 9'], ['Invoice No: ', 'INV 1001 002'], ['Invoice # ', 'INV 1001'], ['Invoice No. ', 'INV 1001'], ['Invoice Number ', 'INV 1001']]) {
    const record = await only(`Alder Electric\n${label}${number}\nDate: 2026-02-03\nTotal 45.00`, { ...facts, invoice_number: number, total: '45.00' }, { pages: { 1: [start(1, { number })] } });
    assert.deepEqual([record.data.invoice_number, record.review], [number, []], label + number);
  }
});

test('A17: the size limit covers a definition that is an object', async () => {
  await assert.rejects(proposeSchema({ definition: { type: 'object', properties: { id: { type: 'integer' } } } }, { limits: { maxInputBytes: 8 } }), { code: 'FILE_TOO_LARGE' });
});
