// One test for each defect of the third review. The numbers are in docs/review.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { acceptProposal, applyMapping, approveMapping, extractRecords, proposeSchema, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { extractPages } from '../dist/documents/extract.js';
import { HEAD, extract, facts, only, reasons, receipt, start } from './record-helpers.js';
import { text, workbook } from './helpers.js';

test('F1: a whole-dollar balance does not replace the total', async () => {
  const record = await only(`${HEAD}Invoice Total 100\nAmount Paid 60\nAmount Due 40`, { ...facts, total: '40', amount_paid: '60' });
  assert.deepEqual([record.data.total, reasons(record, 'total')], [null, ['conflict']]);
});

test('F2: a sign that stands apart is not lost', async () => {
  for (const line of ['Total | - | 45.00', 'Total 45.00 CR', 'Total | 45.00 | CR']) {
    const record = await only(`${HEAD}${line}`, { ...facts, total: '45.00' });
    assert.deepEqual([record.data.total, reasons(record, 'total')], [null, ['ambiguous']], line);
  }
  // A dash in another column is a blank cell.
  const row = await only(`${HEAD}Description | Tax | Amount\nPanel | - | 45.00\nTotal | | 45.00`, { ...facts, total: '45.00', rows: [{ line: 5, description: 'Panel', amount: '45.00' }] });
  assert.equal(row.children.lines[0].amount, 45);
});

test('F3: a reversal and a receipt of another register are not copies', async () => {
  const page = `${HEAD}Total 40.00`;
  const reversal = await extract(`${page}\f${page.replace('40.00', '-40.00')}`, [{ ...facts, total: '40.00' }, { ...facts, total: '-40.00' }], { pages: { 1: [start()], 2: [start(5)] } });
  assert.deepEqual(reversal.records.map(record => [record.data.total, reasons(record, null)]), [[40, ['same-number']], [-40, ['same-number']]]);
  const slip = register => `Alder Cafe\nDate: 2026-02-03\nRegister ${register}\nCoffee 4.00\nTotal 4.00`;
  const slips = await extract(`${slip(1)}\f${slip(2)}`, [{}, {}], { schema: receipt, pages: { 1: [start()], 2: [start(6)] } });
  assert.deepEqual(slips.records.map(record => reasons(record, null)), [['same-number'], ['same-number']]);
  const copy = await extract(`${slip(1)}\f${slip(1)}`, [{}], { schema: receipt, pages: { 1: [start()], 2: [start(6)] } });
  assert.deepEqual([copy.records.length, copy.pages[1].role], [1, 'duplicate']);
});

test('F4: one item does not take the amounts of two printed items', async () => {
  const record = await only(`${HEAD}Description | Qty | Price | Amount\nPanel | 1 | 0.00 | 0.00\nCable | 3 | 10.00 | 30.00\nTotal | | | 30.00`, { ...facts, total: '30.00', rows: [{ line: 5, last_line: 6, description: 'Panel', quantity: '3', unit_price: '10.00', amount: '30.00' }] });
  assert.deepEqual(reasons(record, 'lines[0]'), ['uncited-amount']);
});

test('F5: a wrong first line of a record is a doubt on both sides', async () => {
  const content = `${HEAD}Labor | 30.00\nTotal | 30.00\nWarranty | 0.00\nBirch Electric\nInvoice No: B-2\nDate: 2026-02-03\nCable | 30.00\nTotal | 30.00`;
  for (const first_text of ['Birch Electric', null]) {
    const { records } = await extract(content, [{ ...facts, total: '30.00' }, { invoice_number: 'B-2' }], { pages: { 1: [start(), start(6, { first_text })] } });
    assert.deepEqual(records.map(record => reasons(record, null)), [['uncertain-boundary'], ['uncertain-boundary']]);
  }
});

test('F6: two receipts with the same total in one record are a doubt', async () => {
  const record = await only('Alder Cafe\nDate: 2026-02-03\nTotal 10.00\nBirch Cafe\nDate: 2026-02-03\nTotal 10.00', { vendor: 'Alder Cafe', date: '2026-02-03', total: '10.00' }, { schema: receipt });
  assert.deepEqual(reasons(record, null), ['several-documents']);
});

test('F7: a page with an amount is not blank and not only terms', async () => {
  for (const [line, role] of [['Total 89.00', 'blank'], ['Parts 89.00', 'terms']]) {
    const result = await extract(`${HEAD}Total 15.00\f${line}`, { ...facts, total: '15.00' }, { pages: { 1: [start()], 2: [{ ...start(5), role }] } });
    assert.deepEqual([result.pages[1].role, result.ready], ['unassigned', false]);
  }
  const terms = await extract(`${HEAD}Total 15.00\fA late fee of $25.00 applies to each payment that arrives after the due date.`, { ...facts, total: '15.00' }, { pages: { 1: [start()], 2: [{ ...start(5), role: 'terms' }] } });
  assert.equal(terms.pages[1].role, 'terms');
});

test('F8 to F10: a labeled vendor, a number with a space, and a part number that looks like a date', async () => {
  const vendor = await only(`Fern Dental\nVendor: ${HEAD}Total 45.00`, { ...facts, vendor: 'Fern Dental', total: '45.00' });
  assert.deepEqual([vendor.data.vendor, reasons(vendor, 'vendor')], [null, ['conflict']]);
  const cut = await only(`${HEAD.replace('A-1', '2026 0781')}Total 45.00`, { ...facts, invoice_number: '2026', total: '45.00' });
  assert.equal(cut.data.invoice_number, null);
  const complete = await only(`${HEAD.replace('A-1', '2026 0781')}Total 45.00`, { ...facts, invoice_number: '2026 0781', total: '45.00' });
  assert.deepEqual([complete.data.invoice_number, complete.ready], ['2026 0781', true]);
  const date = await only(`${HEAD.replace('2026-02-03', '02/03/2026')}Part No: 38-10-25\nTotal 45.00`, { ...facts, issue_date: '02/03/2026', total: '45.00' });
  assert.deepEqual([date.data.issue_date, reasons(date, 'issue_date')], [null, ['ambiguous']]);
});

test('F11: a printed time is kept', async () => {
  const schema = { name: 's', columns: [{ name: 'issue_date', type: 'datetime' }] };
  for (const [printed, value] of [['2026-02-03 17:25:30', '2026-02-03T17:25:30'], ['2026-02-03T17:25:30Z', '2026-02-03T17:25:30Z'], ['2026-02-03 5:25 PM', '2026-02-03T17:25:00']]) {
    assert.equal((await only(`Date: ${printed}`, { issue_date: printed }, { schema })).data.issue_date, value);
  }
  assert.equal((await only('Date: 2026-02-03\nPrinted 17:25', { issue_date: '2026-02-03' }, { schema })).data.issue_date, null);
});

test('F12 to F14: whole-dollar items, one cent, and requireOneOf', async () => {
  const dropped = await only(`${HEAD}Description | Qty | Price | Amount\nPanel | 2 | 95 | 190\nCable | 3 | 10 | 30\nTotal | | | 220`, { ...facts, total: '220' });
  assert.deepEqual(reasons(dropped, 'lines'), ['uncited-amount', 'uncited-amount']);
  const columns = ['subtotal', 'tax', 'total'].map(name => ({ name, type: 'number' }));
  const cent = await only('Subtotal 60.00\nTax 4.00\nTotal 64.01', { subtotal: '60.00', tax: '4.00', total: '64.01' }, { schema: { name: 's', columns, checks: [{ equals: 'total', sum: ['subtotal', 'tax'] }] } });
  assert.equal(cent.checks[0].ok, false);
  const group = await only('Total 64.00', { total: '64.00' }, { schema: { name: 's', columns: [...columns, { name: 'invoice_number', type: 'string' }], requireOneOf: [['invoice_number']] } });
  assert.deepEqual(reasons(group, null), ['missing']);
});

test('F15 and F16: a shortened preview is an error, and built-in names are ordinary names', async () => {
  const provider = { name: 'fake', async complete() { throw new Error('not called'); } };
  await assert.rejects(extractRecords(text('Name,Value\nTotal,15.00\nTotal,99.00\n', 'x.csv'), { schema: receipt, provider, sendDocument: true, limits: { maxMarkdownBytes: 55 } }), { code: 'LIMIT_EXCEEDED' });
  const record = await only('Total 64.00', { total: '64.00' }, { schema: { name: 's', columns: [{ name: 'total', type: 'number' }, { name: 'toString', type: 'string' }] } });
  assert.equal(record.data.total, 64);
});

test('F17: a masked request leaves out a list that is perhaps not a dictionary', async () => {
  let sent = null;
  const provider = { name: 'fake', async complete({ input }) { sent = input; return { output: { columns: [] } }; } };
  const file = text('Field Name,Description\nFern,Monthly fee\nAlder,New client\nMaple,Existing client\n', 'x.csv');
  assert.equal((await proposeSchema(file, { provider })).questions.length, 1);
  assert.equal(sent, null);
  await proposeSchema(file, { provider, share: 'raw' });
  assert.match(sent, /Fern/);
});

test('F18 to F20: an empty required column, a numeric identifier and the nullable mark', async () => {
  const book = { bytes: workbook({ Dictionary: [['Field', 'Type', 'Required'], ['id', 'integer', 'yes'], ['name', 'text', 'yes'], ['email', 'text', 'yes']], Data: [['id', 'name', 'email'], ['1', 'Ann', ''], ['2', 'Bo', '']] }), fileName: 'x.xlsx' };
  assert.ok((await proposeSchema(book)).questions.some(({ column, text }) => column === 'email' && /empty/.test(text)));
  const provider = { name: 'fake', async complete() { return { output: { columns: [{ table: 't1', column: 'c1', name: null, description: null, type: 'integer', question: null }] } }; } };
  const proposal = await proposeSchema(text('ID,City\n2456,Reno\n3456,Lima\n', 'x.csv'), { provider });
  assert.equal(proposal.tables[0].columns[0].type, 'string');
  assert.ok(proposal.questions.some(({ column }) => column === 'id'));
  const marks = await proposeSchema(text('Field,Type,Nullable\nCode,text,X\nZip,text,No\n', 'x.csv'));
  assert.deepEqual(marks.tables[0].columns.map(column => Boolean(column.required)), [false, true]);
});

test('F21 to F23: the key of a link, read-only lists, and limits for definitions', async () => {
  const sql = 'CREATE TABLE invoices (id int PRIMARY KEY, vendor text); CREATE TABLE invoice_lines (invoice_id int REFERENCES invoices, item text);';
  const [schema] = acceptProposal(await proposeSchema({ sql }), { acceptOpenQuestions: true });
  assert.deepEqual(schema.children[0].link, { column: 'invoice_id', references: 'id' });
  const definition = { type: 'object', properties: { id: { type: 'string' }, log: { type: 'array', readOnly: true, items: { type: 'object', properties: { at: { type: 'string' } } } } } };
  assert.deepEqual((await proposeSchema({ definition })).leftOut.map(item => item.column), ['log']);
  await assert.rejects(proposeSchema({ sql }, { signal: AbortSignal.abort() }), { code: 'ABORTED' });
  await assert.rejects(proposeSchema({ sql }, { limits: { maxInputBytes: 8 } }), { code: 'FILE_TOO_LARGE' });
});

/** A page with visible text, or with the invisible text that a scanner adds. */
function pdf(rows, mode, tops = rows.map((_, line) => 700 - line * 20)) {
  const stream = `BT /F1 12 Tf ${mode} Tr\n${rows.map((row, line) => row.map((item, at) => item && `1 0 0 1 ${72 + at * 150} ${tops[line]} Tm (${item}) Tj`).filter(Boolean).join('\n')).join('\n')}\nET`;
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${stream.length}>>stream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => { const at = out.length; out += `${index + 1} 0 obj${object}endobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return { bytes: Buffer.from(out, 'latin1'), fileName: 'x.pdf' };
}
test('F24: the hidden text of a scan needs a review', async () => {
  const rows = [['Name', 'Amount'], ['Ann', '10.00'], ['Bo', '20.00'], ['Cy', '30.00']];
  assert.equal((await readDocument(pdf(rows, 0))).tables[0].review, null);
  assert.equal((await readDocument(pdf(rows, 3))).tables[0].review.reason, 'read-from-image');
});

test('F25 and F26: an unreadable row stays, and only true confirms the values', async () => {
  const schema = { name: 's', columns: [{ name: 'part', type: 'string' }, { name: 'cost', type: 'number' }] };
  const provider = { name: 'fake', async complete() { return { output: { tables: [{ title: null, columns: ['Part', 'Cost'], rows: [['A', '1.00'], [null, null], ['B', '2.00']], complete: true }] } }; } };
  const { tables: [table] } = await readDocument(fileURLToPath(new URL('../eval/documents/table-scan.png', import.meta.url)), { readImages: { provider, sendDocument: true } });
  const approved = approveMapping({ schema, table, mapping: await suggestMapping({ schema, table }), reviewed: ['part', 'cost'] });
  await assert.rejects(applyMapping({ schema, table, approved, valuesReviewed: 'false' }), { code: 'REVIEW_REQUIRED' });
  const result = await applyMapping({ schema, table, approved, valuesReviewed: true });
  assert.deepEqual([result.stats.converted, result.stats.quarantined, result.ready], [2, 1, false]);
});

test('F27 and F28: a list with its own Title, and fractions for an integer', async () => {
  const entries = ['Ann', 'Bo', 'Cy'].map(name => `${name}\nTitle: Driver\nCity: Reno`).join('\n');
  const { tables: [list] } = await readDocument(text(entries, 'x.md'));
  assert.deepEqual([list.columns, list.rows[0].cells], [['Heading', 'Title', 'City'], ['Ann', 'Driver', 'Reno']]);
  const { tables: [table] } = await readDocument(text('Name,Quantity\nTom,1.5\nTim,2.5\nTed,3.5\n', 'x.csv'));
  const { fields } = await suggestMapping({ schema: { name: 's', columns: [{ name: 'quantity', type: 'integer' }] }, table });
  assert.equal(fields.quantity.status, 'review');
});

test('vertically centered cells with two lines stay in one row', async () => {
  const rows = [['', '', 'Seller'], ['Tag', 'Item'], ['', '', 'Listed Price'], ['A-1', 'Desk', '520.00'], ['', 'Oak'], ['A-2', '', '61.25'], ['', 'Shelf'], ['A-3', 'Lamp', '88.00']];
  const { tables: [table] } = await readDocument(pdf(rows, 0, [700, 693, 686, 660, 640, 633, 626, 600]));
  assert.deepEqual(table.columns, ['Tag', 'Item', 'Seller Listed Price']);
  assert.deepEqual(table.rows.map(row => row.cells), [['A-1', 'Desk', '520.00'], ['A-2', 'Oak Shelf', '61.25'], ['A-3', 'Lamp', '88.00']]);
});

const RECEIPT = 'Corner Cafe\nDate: 2026-03-04\n';
const receiptFacts = { vendor: 'Corner Cafe', date: '2026-03-04' };

test('N2: a tax line is not an item, and a delivery with a quantity is one', async () => {
  const rows = [['Coffee', '4.50', 3], ['Tax', '0.80', 4], ['Tip', '1.20', 5]].map(([description, amount, line]) => ({ description, amount, line }));
  const record = await only(`${RECEIPT}Coffee | 4.50\nTax | 0.80\nTip | 1.20\nTotal | 6.50`, { ...receiptFacts, total: '6.50', rows }, { schema: receipt });
  assert.deepEqual(['lines[0]', 'lines[1]', 'lines[2]', 'tax', 'tip'].map(path => reasons(record, path)[0]), [undefined, 'label-mismatch', 'label-mismatch', 'maybe-missed', 'maybe-missed']);
  const delivery = await only(`${HEAD}Description | Qty | Price | Amount\nDelivery | 2 | 15.00 | 30.00\nTotal | | | 30.00`, { ...facts, total: '30.00', rows: [{ line: 5, description: 'Delivery', quantity: '2', unit_price: '15.00', amount: '30.00' }] });
  assert.equal(delivery.ready, true);
});

test('N3 and N4: scans of two dates are two receipts, and a page that nobody could read is not blank', async () => {
  const slip = date => `Corner Cafe\nDate: ${date}\nLatte 4.50\nTotal 4.95\nThank you for your visit to our store today please keep this slip for your records returns within thirty days with the original receipt and card used for payment`;
  const { records } = await extract(`${slip('2026-03-01')}\f${slip('2026-03-02')}`, [{ ...receiptFacts, date: '2026-03-01', total: '4.95' }, { ...receiptFacts, date: '2026-03-02', total: '4.95' }], { schema: receipt, fromImage: true, pages: { 1: [start()], 2: [start(6)] } });
  assert.deepEqual(records.map(record => record.data.date), ['2026-03-01', '2026-03-02']);
  const pages = [{ page: 1, lines: [{ id: 1, page: 1, segments: [{ text: 'Total 15.00', x0: 0, x1: 80 }], text: 'Total 15.00', fromImage: false }] }, { page: 2, lines: [], images: [Buffer.alloc(8)], incomplete: true }];
  const provider = { name: 'fake', readsImages: true, async complete({ task }) { return { output: task === 'split' ? { pages: [{ page: 1, segments: [start()] }, { page: 2, segments: [start(null, { role: 'blank' })] }] } : { total: { value: '15.00', line: 1 } } }; } };
  const result = await extractPages(pages, { schema: { name: 's', columns: [{ name: 'total', type: 'number' }] }, provider, assume: {}, concurrency: 1 });
  assert.deepEqual([result.pages.map(page => page.role), result.ready], [['record', 'unassigned'], false]);
});

test('N5 to N7: the rest after a payment, a tax rate, and a tax credit note', async () => {
  const rest = await only(`${HEAD}Amount Paid | 100.00\nAmount Due | 120.00`, { ...facts, amount_paid: '100.00', balance_due: '120.00' });
  assert.deepEqual([rest.data.total, rest.data.balance_due, reasons(rest, 'total')], [null, 120, ['maybe-missed']]);
  const taken = await only(`${HEAD}Amount Paid | 100.00\nAmount Due | 120.00`, { ...facts, amount_paid: '100.00', total: '120.00' });
  assert.deepEqual([taken.data.total, reasons(taken, 'total')], [null, ['ambiguous']]);
  const unpaid = await only(`${HEAD}Amount Paid | 0.00\nAmount Due | 120.00`, { ...facts, amount_paid: '0.00', total: '120.00' });
  assert.equal(unpaid.data.total, 120);
  const rate = answer => only(`${RECEIPT}Sales Tax 8.25 % | 18.15\nTotal | 238.15`, { ...receiptFacts, tax: answer, total: '238.15' }, { schema: receipt });
  assert.deepEqual([(await rate('8.25')).data.tax, (await rate('18.15')).data.tax], [null, 18.15]);
  const credit = await only(`Alder Electric\nTAX CREDIT NOTE\n${HEAD.slice(15)}Total | 95.00`, { ...facts, total: '95.00' });
  assert.deepEqual(reasons(credit, 'total'), ['credit-sign']);
});

test('N8 and N9: a title, an address and a part of a name are not a name', async () => {
  const two = 'Acme Supply Co. | INVOICE\n123 Main Street | Invoice No: A-1\nSpringfield, IL | Date: 2026-02-03\nTotal | 190.00';
  for (const [vendor, kept] of [['INVOICE', null], ['123 Main Street', null], ['Springfield, IL', null], ['Acme Supply Co.', 'Acme Supply Co.']]) assert.equal((await only(two, { ...facts, vendor, total: '190.00' })).data.vendor, kept);
  assert.equal((await only('Alder Electric Inc.\nInvoice No: A-1\nDate: 2026-02-03\nTotal | 190.00\nAlder | Page 1', { ...facts, vendor: 'Alder', total: '190.00' })).data.vendor, null);
  const from = 'From: Acme Supply Co.\n123 Main Street\nInvoice No: A-1\nDate: 2026-02-03\nBill To: Fern Dental Clinic\n456 Oak Avenue\nTotal | 190.00';
  const address = await only(from, { ...facts, vendor: '123 Main Street', customer: '456 Oak Avenue', total: '190.00' });
  assert.deepEqual([address.data.vendor, address.data.customer], [null, null]);
  const name = await only(from, { ...facts, vendor: 'Acme Supply Co.', customer: 'Fern Dental Clinic', total: '190.00' });
  assert.deepEqual([name.data.vendor, name.data.customer, name.ready], ['Acme Supply Co.', 'Fern Dental Clinic', true]);
});

test('N10 to N12 and N16: a suite number, a short year, a word like a currency, and a number with letters', async () => {
  const suite = await only('Acme Supply Co. | INV-2026-001\n123 Main St, Suite # 400 | Date: 2026-02-03\nTotal | 190.00', { ...facts, vendor: 'Acme Supply Co.', invoice_number: '400', total: '190.00' });
  assert.equal(suite.data.invoice_number, null);
  const date = await only(`${HEAD.replace('2026-02-03', '03/04/2026')}Ref: 26/03/04\nTotal 190.00`, { ...facts, issue_date: '03/04/2026', total: '190.00' });
  assert.deepEqual([date.data.issue_date, reasons(date, 'issue_date')], [null, ['ambiguous']]);
  for (const [line, currency] of [['Payable in ten days.', null], ['PAYABLE IN TEN DAYS', null], ['Payable in EUR', 'EUR']]) assert.equal((await only(`${HEAD}Total 190.00\n${line}`, { ...facts, total: '190.00' })).data.currency, currency);
  for (const number of ['inv-1001', 'INV 1001']) {
    const record = await only(`${HEAD.replace('A-1', number)}Total 190.00`, { ...facts, invoice_number: number, total: '190.00' }, { pages: { 1: [start(1, { number })] } });
    assert.deepEqual([record.data.invoice_number, record.ready], [number, true]);
  }
});

test('N13 and N14: short hostile inputs do not stop the process', async () => {
  const started = performance.now();
  await only(`${HEAD}Total 190.00`, { ...facts, total: '190.00', rows: [{ line: 4, description: 'x', quantity: `${' '.repeat(5000)}x`, amount: '190.00' }] });
  await proposeSchema(text(`Field Name,Data Type,References\nx,"a${' '.repeat(5000)}!","a${' '.repeat(2000)}.a${' '.repeat(2000)}!"\ny,int,\nz,int,\nw,int,\nv,int,\n`, 'x.csv'));
  const $defs = { d0: { type: 'object', properties: { a: { type: 'string' } } } };
  for (let i = 1; i <= 6; i++) $defs[`d${i}`] = { allOf: Array(10).fill({ $ref: `#/$defs/d${i - 1}` }) };
  let deep = { type: 'string' };
  for (let i = 0; i < 5000; i++) deep = { anyOf: [deep] };
  for (const definition of [{ $defs, allOf: [{ $ref: '#/$defs/d6' }] }, { type: 'object', properties: { a: deep } }]) await assert.rejects(proposeSchema({ definition }), { code: 'INVALID_DEFINITION' });
  const proposal = await proposeSchema({ definition: { allOf: [{ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }], required: 123 } });
  assert.equal(proposal.tables[0].columns[0].required, true);
  assert.ok(performance.now() - started < 3000);
});

test('N17 and N18: HTML with a dotted capital I, and SQL names in another case', async () => {
  const { markdown } = await readDocument(text(`<p>${'İstanbul '.repeat(5)}</p><table><tr><th>Name</th><th>Val</th></tr><tr><td>A</td><td>1</td></tr></table><p>After</p>`, 'x.html'));
  assert.match(markdown, /\nAfter$/);
  const { tables: [table] } = await proposeSchema({ sql: 'CREATE TABLE invoices (id int PRIMARY KEY, v text); CREATE TABLE invoice_lines (Invoice_Id int NOT NULL, item text, FOREIGN KEY (invoice_id) REFERENCES invoices(id));' });
  assert.deepEqual([table.children[0].link.column, table.children[0].columns.map(column => column.name)], ['Invoice_Id', ['item']]);
});

test('a second complete page with the same number is a copy or a second document, also if the model says "continues"', async () => {
  const page = `${HEAD}Total 40.00`;
  const pages = { 1: [start()], 2: [start(5, { role: 'continues' })] };
  const copy = await extract(`${page}\f${page}`, [{ ...facts, total: '40.00' }], { pages });
  assert.deepEqual([copy.records.length, copy.records[0].pages, copy.pages[1].role], [1, [1], 'duplicate']);
  const other = await extract(`${page}\f${page.replace('40.00', '55.00')}`, [{ ...facts, total: '40.00' }, { ...facts, total: '55.00' }], { pages });
  assert.deepEqual(other.records.map(record => [record.data.total, reasons(record, null).includes('same-number')]), [[40, true], [55, true]]);
});
