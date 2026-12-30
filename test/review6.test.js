// One test for each defect of the sixth review. The numbers are in docs/review.md: S for Astra, T for Neon.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { extractRecords } from '@matt-o-matic/schema-adapter';
import { extractPages } from '../dist/documents/extract.js';
import { readInvoices } from '../examples/invoices-in-one-file.mjs';
import { text } from './helpers.js';
import { HEAD, extract, facts, invoice, only, reasons, receipt, start } from './record-helpers.js';

const total = async (lines, answer = '45.00', more = {}) => only(`${HEAD}${lines}`, { ...facts, total: answer, ...more });

test('S1: a credit mark counts, whatever follows it on the line', async () => {
  for (const line of ['Total | 45.00 | CREDIT | Page 1 of 1', 'Total 45.00 CREDIT | Ref 123', 'Total 45.00 | Ref 123 | CREDIT', 'CREDIT | Total | 45.00', 'Credit Total 45.00', 'Total 45.00 refunded', 'Total\n45.00\nCREDIT', 'Total credit to your account 45.00']) {
    const record = await total(line);
    assert.deepEqual([record.data.total, reasons(record, 'total')], [null, ['ambiguous']], line);
  }
  for (const line of ['Total 45.00 | Credit Card 4242', 'Credit 5.00 | Total 45.00', 'Total due on receipt: 45.00', 'Total for 3 items 45.00', 'Total amount incl. VAT 45.00']) assert.equal((await total(line)).data.total, 45, line);
});

test('S1: a word that nobody knows next to a total goes to review', async () => {
  for (const line of ['Total per month 45.00', 'Total 45.00 thousand', 'YTD Total 45.00', 'Total (in thousands) 45.00', 'Total C 45.00', 'Previous total 45.00']) assert.equal((await total(line)).data.total, null, line);
});

test('S1: a phrase that makes another amount out of a total or a tax goes to review', async () => {
  for (const line of ['Total to date 45.00', 'Total for this page 45.00', 'Total taxes 45.00', 'Total handling 45.00', 'Total 45.00 plus VAT', 'Total 45.00 + tax', 'Total | 45.00 | excl. VAT', 'Total | 45.00 | per month', 'Contract total 45.00', 'Total net 45.00', 'Total 45.00 a day', 'Option A total | 45.00', 'Page total 45.00', 'Carried forward 45.00', 'Total carried forward 45.00', 'Continued 45.00', 'To next page 45.00', 'Total hours billed 45.00', 'Total labor billed 45.00', 'Total setup charges 45.00', 'Total late fees 45.00']) assert.equal((await total(line)).data.total, null, line);
  for (const line of ['Tax exempt 45.00', 'Before tax 45.00', 'Excl. tax 45.00', 'Tax base 45.00', 'Non-tax 45.00', 'Tax on 45.00', 'Tax rate | 45.00']) assert.equal((await only(`${HEAD}${line}`, { ...facts, tax: '45.00' })).data.tax, null, line);
  for (const line of ['Subtotal this page 45.00', 'Subtotal to date 45.00', 'Subtotal Section A | 45.00']) assert.equal((await only(`${HEAD}${line}`, { ...facts, subtotal: '45.00' })).data.subtotal, null, line);
  for (const line of ['Grand Total: 45.00', 'Total Amount Due 45.00', 'Total (USD) 45.00', 'Total incl. taxes 45.00', 'Total due upon receipt 45.00', 'Total for this invoice 45.00', 'Total of all items 45.00', 'Total 45.00 Thank you', 'Total | 45.00 | Paid', 'Total freight billed 45.00', 'Total service fees 45.00']) assert.deepEqual([(await total(line)).data.total, (await total(line)).ready], [45, true], line);
  for (const line of ['Sales Tax (8.25%) 4.00', 'VAT 20% | 4.00', 'Tax rate 8.25% | Tax | 4.00', 'CA State Tax 4.00']) assert.equal((await only(`${HEAD}${line}`, { ...facts, tax: '4.00' })).data.tax, 4, line);
});

test('S2 and S5: every currency that the document declares counts', async () => {
  for (const line of ['Tax Currency: USD | Invoice Currency: EUR', 'Tax Currency: USD, Invoice Currency: EUR', 'Currency: USD\nPrices in EUR']) {
    const record = await total(`${line}\nTotal 45.00`, '45.00', { currency: 'EUR' });
    assert.deepEqual([record.data.currency, reasons(record, 'currency')], [null, ['conflict']], line);
  }
  const plain = { ...invoice, columns: invoice.columns.filter(column => column.name !== 'currency') };
  for (const line of ['Currency: eur (Euro)', 'Currency: eur, all prices', 'Currency: pen (Sol)', 'Currency: PEN Peruvian Sol', 'Currency: Peruvian soles', 'Currency: Euro', 'All prices in Canadian dollars', 'Amounts are in euros']) {
    const record = await only(`${HEAD}${line}\nTotal 45.00`, { ...facts, total: '45.00' }, { schema: plain });
    assert.deepEqual(reasons(record, null), ['currency'], line);
  }
  for (const line of ['Currency: USD', 'Currency: US Dollars', 'Payable in ten days', 'Foreign currency fees can apply', 'Prices in this list are final']) assert.deepEqual((await only(`${HEAD}${line}\nTotal 45.00`, { ...facts, total: '45.00' }, { schema: plain })).review, [], line);
});

test('S3: a summary with the headers Tax and Total ends an invoice', async () => {
  const { children, ...schema } = invoice;
  for (const summary of ['Tax | Total\n0.00 | 45.00', 'Items | Tax | Total\n3 | 0.00 | 45.00']) for (const role of ['start', 'continues']) {
    const { records } = await extract(`${HEAD}${summary}\f${HEAD}Total 68.00`, [{ ...facts, total: '45.00' }, { ...facts, total: '68.00' }], { schema, pages: { 1: [start(1, { number: 'A-1' })], 2: [start(4 + summary.split('\n').length, { number: 'A-1', role })] } });
    assert.deepEqual(records.map(record => [record.pages, record.ready]), [[[1], false], [[2], false]], `${summary} ${role}`);
  }
});

/** Two scanned receipts that are the same except for these lines. */
async function twoScans(first, second) {
  const slip = lines => `Corner Cafe\nReceipt No: 77\nDate: 2026-03-04\nLatte 4.50\n${lines}\nThank you for your visit to our store today please keep this slip for your records returns within thirty days with the original receipt and card used for payment`;
  let id = 0;
  const pages = [first, second].map((lines, index) => ({ page: index + 1, images: [Buffer.alloc(8)], lines: slip(lines).split('\n').map(text => ({ id: ++id, page: index + 1, text, fromImage: true, segments: [{ text, x0: 0, x1: 120 }] })) }));
  const provider = { name: 'fake', complete: async ({ task, responseSchema }) => ({ output: task === 'split' ? { pages: pages.map(({ page }) => ({ page, segments: [start(null, { number: '77' })] })) } : Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, properties }]) => [key, type === 'object' ? Object.fromEntries(Object.keys(properties).map(name => [name, null])) : []])) }) };
  return extractPages(pages, { schema: receipt, provider, assume: {}, concurrency: 1 });
}

test('S4: a sign, a currency or a label on its own line is not noise of the scan', async () => {
  for (const [first, second] of [...['−', '-', '–', '—', '(', 'HK$', 'US$', 'CR', 'Due', 'Net', 'Not'].map(mark => ['Total\n45.00', `Total\n${mark}\n45.00`]), ['Total\nHK$\n45.00', 'Total\nUS$\n45.00']]) {
    const { records } = await twoScans(first, second);
    assert.deepEqual(records.map(record => reasons(record, null).includes('same-number')), [true, true], second);
  }
});

test('S6 and S7: every payment above the amount due counts', async () => {
  for (const line of ['Payment received by card 30.00', 'Paid by Visa 30.00', 'Amount Paid | Amount Due\n30 | 45.00', 'Paid with thanks on 2026-02-01: 30', 'Payment | Visa | 30', 'Advance received 30', 'Less deposit | 30', 'Paid (card)\n30']) {
    const record = await total(`${line}${line.includes('Amount Due') ? '' : '\nAmount Due 45.00'}`);
    assert.deepEqual([record.data.total, record.ready], [null, false], line);
  }
  for (const line of ['Payment terms: Net 30', 'Payment due within 30 days', 'Payment due by 2026-03-04', 'Payment to account 12345678', 'Amount Paid 0.00', 'Payment reference: 1001']) assert.equal((await total(`${line}\nAmount Due 45.00`)).data.total, 45, line);
});

test('S8: only a labeled date decides the order of the other dates', async () => {
  const run = async lines => (await only(`${HEAD.replace('2026-02-03', '02/03/2026')}${lines}\nTotal 45.00`, { ...facts, issue_date: '02/03/2026', total: '45.00' })).data.issue_date;
  for (const lines of ['SKU | Description | Qty | Amount\n21-06-2024 | Panel | 1 | 45.00', 'Item | Qty | Amount\n21-06-2024 | 1 | 45.00', '21-06-2024', 'Panel 21-06-2024 | 45.00']) assert.equal(await run(lines), null, lines);
  for (const lines of ['Date | Description | Amount\n21/06/2024 | Panel | 45.00', 'Due Date | 21/06/2026', 'Ship Date\n21/06/2026']) assert.equal(await run(lines), '2026-03-02', lines);
  // A date that stands alone at the top is the date of the document, and it settles the due date.
  const top = await only('Alder Electric\n | 21/06/2026\nInvoice No: A-1\nDue Date: 04/07/2026\nTotal 45.00', { ...facts, issue_date: '21/06/2026', due_date: '04/07/2026', total: '45.00' });
  assert.deepEqual([top.data.issue_date, top.data.due_date, top.review], ['2026-06-21', '2026-07-04', []]);
});

test('S9: letters in the column between the label and the number belong to the number', async () => {
  for (const line of ['Invoice # | SI | 1001', 'Invoice # | INV | 1001', 'Invoice No: | SI- | 1001', 'Invoice # | 1001 | B', 'Invoice # | 1001 | -2']) {
    const record = await only(`Alder Electric\n${line}\nDate: 2026-02-03\nTotal 45.00`, { ...facts, invoice_number: '1001', total: '45.00' });
    assert.deepEqual([record.data.invoice_number, record.ready], [null, false], line);
  }
  assert.equal((await only('Alder Electric\nInvoice # | 1001 | PO # | 55\nDate: 2026-02-03\nTotal 45.00', { ...facts, invoice_number: '1001', total: '45.00' })).data.invoice_number, '1001');
});

test('S10 and S11: a time zone or PM is found in each column', async () => {
  const schema = { name: 'visits', columns: [{ name: 'issue_date', type: 'datetime' }] };
  const run = async rest => (await only(`Date: 2026-02-03${rest}`, { issue_date: '2026-02-03 05:30' }, { schema })).data.issue_date;
  for (const zone of ['HST', 'SGT', 'SAST', 'WAT', 'MSK', 'NPT', '(HKT)', 'Eastern Time', 'America/New_York']) for (const gap of [' ', ' | ']) assert.equal(await run(` 05:30${gap}${zone}`), null, `${gap}${zone}`);
  for (const rest of [' | 05:30 | PM', ' | 05:30 | P.M.', ' 05:30 | PM', ' | 05:30 PM | Table 4']) assert.equal(await run(rest), '2026-02-03T17:30:00', rest);
  assert.equal(await run(' 5 PM'), null);
  assert.equal(await run(' | 05:30 | HST'), null);
});

test('S12: the example reads two failed invoices on one page again once', async () => {
  const file = fileURLToPath(new URL('../samples/invoices.pdf', import.meta.url));
  let failures = 0;
  const provider = { name: 'fake', async complete({ task, input, responseSchema }) {
    const pages = input.split(/^--- Page /m).slice(1).map(part => ({ page: Number.parseInt(part, 10), lines: [...part.matchAll(/^(\d+): (.*)$/gm)].map(([, id, text]) => start(Number(id), { first_text: text })) }));
    // Page 1 has two invoices, and both calls for them fail once.
    if (task === 'split') return { output: { pages: pages.map(({ page, lines }) => ({ page, segments: page === 1 ? [lines[0], lines[4]] : [lines[0]] })) } };
    if (Number(/^(\d+): /m.exec(input)[1]) < 8 && failures++ < 2) throw new Error('No connection.');
    return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type }]) => [key, type === 'object' ? { value: null, line: null } : []])) };
  } };
  const { records, failed } = await readInvoices(file, provider);
  assert.deepEqual([records.map(record => record.pages), failed], [[[2], [3], [1], [1]], []]);
});

const ROWS = 'Description | Qty | Price | Amount\n';

test('T1: a box with the headers Tax and Total is not an item table', async () => {
  const item = { line: 5, description: 'Widget', quantity: '1', unit_price: '40.00', amount: '40.00' };
  const one = await only(`${HEAD}${ROWS}Widget | 1 | 40.00 | 40.00\nTax | Total\n5.00 | 45.00`, { ...facts, tax: '5.00', total: '45.00', rows: [item] });
  assert.deepEqual([one.data.tax, one.data.total, one.review], [5, 45, []]);
  const { children, ...schema } = invoice;
  const top = 'Alder Electric\nInvoice No: A-1\n';
  for (const box of ['Invoice Date | Invoice Total\n2026-02-03 | 45.00', 'Date | Total\n2026-02-03 | 45.00', 'Discount | Tax | Total\n0.00 | 0.00 | 45.00']) for (const role of ['start', 'continues']) {
    const { records } = await extract(`${top}${box}\f${top}Date: 2026-02-03\nTotal 68.00`, [{ ...facts, total: '45.00' }, { ...facts, total: '68.00' }], { schema, pages: { 1: [start(1, { number: 'A-1' })], 2: [start(5, { number: 'A-1', role })] } });
    assert.deepEqual(records.map(record => [record.pages, record.data.total, record.ready]), [[[1], 45, false], [[2], 68, false]], `${box} ${role}`);
  }
});

test('T2: the letters of a number are kept under a header, in small letters and with two spaces', async () => {
  const run = (lines, invoice_number) => only(`Alder Electric\n${lines}\nTotal 45.00`, { ...facts, invoice_number, total: '45.00' });
  for (const [lines, number] of [['Date | Invoice No\n2026-02-03 | INV 1001', 'INV 1001'], ['Date | Invoice Number\n2026-02-03 | INV 1001', 'INV 1001'], ['Date: 2026-02-03 | Invoice | Inv 1001', 'Inv 1001'], ['Date: 2026-02-03\nInvoice\ninv 1001', 'inv 1001'], ['Date: 2026-02-03\nInvoice Inv 1001', 'Inv 1001']]) {
    const [right, cut] = [await run(lines, number), await run(lines, '1001')];
    assert.deepEqual([right.data.invoice_number, right.ready, cut.data.invoice_number, cut.ready], [number, true, null, false], lines);
  }
  assert.equal((await run('Date: 2026-02-03\nInvoice No: INV  1001', '1001')).data.invoice_number, null);
});

test('T3: brackets in two columns and local currencies do not hide a sign', async () => {
  for (const line of ['Total (- | 45.00)', 'Total | (- | USD | 45.00)', 'Total ( 45.00', 'Total 45.00 )', 'Total (R$ 45.00)', 'Total - S$ 45.00', 'Total (₩ 45.00)', 'Total (kr 45.00)', 'Total - RM 45.00']) assert.equal((await total(line)).data.total, null, line);
  for (const cells of ['(R$ 45.00)', '- R$ 45.00', '- RM 45.00', '( | 45.00)']) {
    const row = await only(`${HEAD}${ROWS}Return | 1 | 45.00 | ${cells}`, { ...facts, rows: [{ line: 5, description: 'Return', quantity: '1', unit_price: '45.00', amount: '45.00' }] });
    assert.deepEqual([row.children.lines[0].amount, row.ready], [null, false], cells);
  }
  for (const [mark, code] of [['R$', 'BRL'], ['₩', 'KRW'], ['MX$', 'MXN']]) {
    const good = await total(`Total ${mark} 45.00`);
    assert.deepEqual([good.data.total, good.data.currency, good.ready], [45, code, true], mark);
    const two = await only(`${HEAD}${ROWS}Panel | 1 | ${mark} 0.00 | ${mark} 0.00\nCable | 3 | ${mark} 15.00 | ${mark} 45.00\nTotal | | | ${mark} 45.00`, { ...facts, total: '45.00', rows: [{ line: 5, last_line: 6, description: 'Panel', quantity: '3', unit_price: '15.00', amount: '45.00' }] });
    assert.ok(reasons(two, 'lines[0]').includes('uncited-amount'), mark);
  }
  // Brackets around words are not a sign.
  const included = await only(`${HEAD}Total 45.00 (incl. VAT 7.50)`, { ...facts, total: '45.00', tax: '7.50' });
  assert.deepEqual([included.data.total, included.data.tax], [45, 7.5]);
});

test('T4: a card or cash amount above the amount due is a payment, and below it is not', async () => {
  for (const line of ['Visa 45.00', 'Cash | 45.00', 'Card ending 4242 | 45.00', 'Payment - Cash 45.00', 'Amount Paid (Check) 45', 'Amount Paid\nUSD | 45', 'Amount Paid | USD\n45']) assert.equal((await total(`${line}\nAmount Due 45.00`)).data.total, null, line);
  assert.deepEqual([(await total('Amount Due 45.00\nVisa 45.00')).data.total, (await total('Amount Due 45.00\nCash 50.00\nChange 5.00')).data.total], [45, 45]);
  const deposit = await only(`${HEAD}${ROWS}Deposit | 1 | 45.00 | 45.00\nAmount Due 45.00`, { ...facts, total: '45.00', rows: [{ line: 5, description: 'Deposit', quantity: '1', unit_price: '45.00', amount: '45.00' }] });
  assert.deepEqual([deposit.data.total, deposit.ready], [45, true]);
});

test('T6: two scans with different dollars are not copies', async () => {
  const { records } = await twoScans('Total 45.00\nCurrency: US$', 'Total 45.00\nCurrency: CA$');
  assert.deepEqual(records.map(record => reasons(record, null).includes('same-number')), [true, true]);
});

test('a very long line is read in parts, and no word is lost', async () => {
  const words = Array.from({ length: 20000 }, (_, index) => `${index}.00`).join(' ');
  let seen = '';
  const provider = { name: 'fake', async complete({ task, input, responseSchema }) {
    if (task === 'split') return { output: { pages: [{ page: 1, segments: [start(1)] }] } };
    seen = input;
    return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type }]) => [key, type === 'object' ? { value: key === 'total' ? '7.50' : null, line: null } : []])) };
  } };
  const { records } = await extractRecords(text(`# Alder Electric\n\n${words}\n\nTotal 7.50\n`, 'long.md'), { schema: invoice, provider, sendDocument: true });
  const lines = [...seen.matchAll(/^\d+: (.*)$/gm)].map(match => match[1]);
  assert.ok(Math.max(...lines.map(line => line.length)) <= 4000);
  assert.ok(lines.join(' ').includes(words));
  assert.equal(records[0].data.total, 7.5);
});
