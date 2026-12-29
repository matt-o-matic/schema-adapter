// Phrases that are next to a date, a document number or a name. The value of another thing must go
// to review, and the usual phrases must not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { facts, only } from './record-helpers.js';

const isReady = (record, path) => record.data[path] !== null && !record.review.some(entry => entry.path === path || entry.path === null);

/** A label in front of the value, in the cell beside it, and in the line above it. */
const inLayouts = phrase => /^[^|\n]* X$/.test(phrase) ? [phrase, phrase.replace(/ X$/, ' | X'), phrase.replace(/ X$/, '\nX')] : [phrase];

/** The phrases that pass although they are in `other`, and the phrases that do not pass although they are in `own`. */
async function wrong({ path, value, head, more = {}, other, own }) {
  const found = [];
  for (const [phrases, wanted] of [[other, false], [own, true]]) for (const phrase of phrases.flatMap(inLayouts)) {
    const record = await only(`${head}\n${phrase.replace('X', value)}\nTotal 45.00`, { ...facts, ...more, total: '45.00', [path]: value });
    if (isReady(record, path) !== wanted) found.push(`${phrase} -> ${record.data[path]}`);
  }
  return found;
}

test('only a label of the issue date gives the issue date', async () => {
  assert.deepEqual(await wrong({
    path: 'issue_date', value: '2026-02-03', head: 'Alder Electric\nInvoice No: A-1',
    other: ['Start date: X', 'End date: X', 'Print date: X', 'Printed X', 'Report date X', 'Effective date X', 'Date of service X', 'Service date: X', 'Date of last payment X', 'Payment date X', 'Contract date: X', 'Date received: X', 'Renewal date X', 'Next invoice date: X', 'Previous invoice date: X', 'Last invoice date X', 'Original invoice date: X', 'Date shipped X', 'Date required: X', 'Date ordered: X', 'Return by date X', 'Dated check X', 'Meter read date X', 'Date | Start | X', 'Installation date | X', 'Tax point date X', 'Closing date X', 'Date acquired X', 'Date of birth X'],
    own: ['Date: X', 'Invoice Date: X', 'Date of invoice: X', 'Date of issue X', 'Issued: X', 'Issue date X', 'Invoice date | X', 'Date\nX', 'Billing date X', 'Bill date: X', 'Dated X', 'Date (UTC): X', 'Statement date X', 'Invoice A-1, Date X', 'Date: | Tue | X', 'X']
  }), []);
});

test('only a label of the due date gives the due date', async () => {
  assert.deepEqual(await wrong({
    path: 'due_date', value: '2026-02-03', head: 'Alder Electric\nInvoice No: A-1\nDate: 2026-01-02', more: { issue_date: '2026-01-02' },
    other: ['Discount due date X', 'Past due since X', 'Library book due X', 'Next payment due X', 'Deposit due X', 'Previous due date X', 'Return due X', 'First installment due X', 'Pay by X for a 2% discount', 'Shipping date X'],
    own: ['Due date: X', 'Due X', 'Payment due X', 'Payment due by X', 'Due on X', 'Pay by X', 'Please pay by X', 'Payable by X', 'Due Date | X', 'Date due: X', 'Invoice due date X', 'Total due by X']
  }), []);
});

test('the number of another invoice is not the invoice number', async () => {
  assert.deepEqual(await wrong({
    path: 'invoice_number', value: 'K-77', head: 'Alder Electric\nDate: 2026-02-03',
    other: ['Previous invoice X', 'Original invoice # X', 'Last invoice no. X', 'Next invoice # X', 'Replaces invoice X', 'Credit for invoice X', 'Cancels invoice no X', 'Corrects invoice no. X', 'Parent invoice # X', 'Master invoice no. X', 'Bill of lading no. X', 'Invoice line # X', 'See invoice X', 'Invoice total X', 'Bill to X'],
    own: ['Invoice # X', 'Invoice No: X', 'INVOICE X', 'Tax invoice no. X', 'Invoice number | X', 'Invoice: X', 'Our invoice no. X', 'Sales Invoice X', 'Bill No. X', 'Commercial Invoice # X', 'Alder Electric Invoice # X']
  }), []);
});

test('the name of another party is not the vendor', async () => {
  const name = 'Tidewater Foods', tail = 'Invoice No: A-1\nDate: 2026-02-03\nTotal 45.00', found = [];
  const front = ['Attn:', 'Prepared for', 'Account name:', 'Project:', 'Client -', 'Tenant:', 'Patient:', 'Member:', 'Subscriber', 'Insured:', 'Guest:', 'Cashier:', 'Salesperson:', 'Bank:', 'c/o', 'Dear', 'Property:', 'Job name:', 'Buyer |', 'Recipient |', 'Ordered by:', 'Requested by', 'Payer:', 'Billing contact:', 'Powered by', 'Processed by', 'A division of', 'Name:'].flatMap(words => inLayouts(`${words.replace(/ \|$/, '')} X`)).map(line => `${line.replace('X', name)}\n${tail}`);
  const behind = ['Remit to: Alder Electric', 'Make checks payable to Alder Electric', 'Pay to the order of Alder Electric', 'Please remit payment to:\nAlder Electric', 'Thank you for choosing Alder Electric', 'Invoice from Alder Electric'].map(line => `${name}\n12 Main St\n${tail}\n${line}`);
  const own = [`${name}\n${tail}`, ...['Vendor:', 'From:', 'Seller:', 'Remit to:', 'Supplier name:', 'Sold by', 'Invoice from', 'Company:', 'Merchant:', 'Store:', 'Welcome to', 'INVOICE'].flatMap(words => inLayouts(`${words.replace(/ \|$/, '')} X`)).map(line => `${line.replace('X', name)}\n${tail}`), ...['Remit to: Tidewater Foods', 'Remit to: PO Box 12, Boise', 'Checks payable to us'].map(line => `${name}\n${tail}\n${line}`)];
  for (const [list, wanted] of [[[...front, ...behind], false], [own, true]]) for (const lines of list) {
    const record = await only(lines, { ...facts, vendor: name, total: '45.00' });
    if (isReady(record, 'vendor') !== wanted) found.push(lines.replace(tail, '…'));
  }
  assert.deepEqual(found, []);
});

test('a column with its own kind of date needs a label with the same words', async () => {
  const schema = { name: 'jobs', columns: [{ name: 'start_date', type: 'date' }] };
  const run = async label => (await only(`${label} 2026-02-03`, { start_date: '2026-02-03' }, { schema })).data.start_date;
  assert.deepEqual([await run('Start date:'), await run('Start:'), await run('Job start date |'), await run('Date:'), await run('End date:')], ['2026-02-03', '2026-02-03', '2026-02-03', null, null]);
  const hired = { name: 'people', columns: [{ name: 'hired_on', type: 'date' }] };
  assert.equal((await only('Hired: 2026-02-03', { hired_on: '2026-02-03' }, { schema: hired })).data.hired_on, '2026-02-03');
});
