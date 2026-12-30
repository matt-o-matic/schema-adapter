// Forms with their own words for the customer, the order and the sums. The place of a name and its address says what it is.
// Each rule has a case that must stay in the review.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPages } from '../dist/documents/extract.js';
import { labelIn } from '../dist/documents/labels.js';
import { conceptOfName } from '../dist/documents/label-names.js';
import { isCustomerHeading, isPlace } from '../dist/documents/parties.js';
import { tableHeader } from '../dist/documents/table-header.js';
import { tidyLines } from '../dist/documents/tidy.js';
import { extract, invoice, reasons, start } from './record-helpers.js';

const table = 'Quantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\n3 | Pump seal kit | 5.00 | 15.00\nTotal | | | $35.00';
const items = [{ description: 'Copper pipe', quantity: '2', unit_price: '10.00', amount: '20.00' }, { description: 'Pump seal kit', quantity: '3', unit_price: '5.00', amount: '15.00' }];
const facts = { vendor: 'Alder Electric', invoice_number: 'A-1', issue_date: '2026-02-03', total: '$35.00', currency: '$', rows: items };
const read = async (content, answer = {}, options = {}) => {
  const all = { ...facts, ...answer }, lines = content.split('\n').filter(Boolean);
  const rows = all.rows.map(({ find, ...row }) => ({ line: lines.findIndex(line => line.includes(find ?? row.description)) + 1, ...row }));
  return (await extract(content, { ...all, rows }, { pages: { 1: [start(null)] }, assume: { dollar: 'USD' }, ...options })).records[0];
};
const known = 'Invoice No: A-1\nDate: 2026-02-03';
const parties = async (content, answer = {}, options) => { const record = await read(content, { customer: 'Tidewater Foods', ...answer }, options); return [record.data.vendor, record.data.customer, ...reasons(record, 'vendor'), ...reasons(record, 'customer')]; };
const right = ['Alder Electric', 'Tidewater Foods'];

test('a heading that no list has shows the customer, if a name and its address stand below', async () => {
  const block = heading => `Alder Electric\n12 Main Street, Dayton, OH 45402\n${known}\n${heading}\nTidewater Foods\n14 Mill Road\nDayton, OH 45402\n${table}`;
  for (const heading of ['Account holder', 'Commissioned by', 'BILL FREIGHT TO', 'Service customer', 'ACCOUNT', 'Renter', 'Employer', 'Customer account', 'CUSTOMER 6063', 'Bill and ship to', 'Sold & shipped to']) assert.deepEqual(await parties(block(heading)), right, heading);
  // These words do not say who pays. Without an address, "Account" can stand above anything.
  for (const heading of ['Site manager', 'Delivery account', 'Weighed at', 'Account manager']) assert.deepEqual((await parties(block(heading))).slice(2), ['no-label'], heading);
  for (const heading of ['ACCOUNT', 'CUSTOMER 6063']) assert.deepEqual((await parties(`Alder Electric\n${known}\n${heading}\nTidewater Foods\n${table}`)).slice(2), ['no-label'], heading);
  // The name below the heading is the customer, and not the line below it.
  assert.ok((await parties(block('Account holder').replace('14 Mill Road', 'Attn Dana Wells\n14 Mill Road'), { customer: 'Dana Wells' })).length > 2);
  for (const text of ['Account number', 'Customer service', 'Bank account', 'Ship to customer', 'Client 4410 Ltd', 'Invoice']) assert.equal(isCustomerHeading(text), false, text);
});

test('lines of another column can stand between a heading, a name and its address', async () => {
  const content = ['Alder Electric', '12 Main Street, Dayton, OH 45402', 'Account holder', ' | | | | Invoice No: A-1', 'Tidewater Foods', ' | | | | Date: 2026-02-03', '14 Mill Road', ' | | | | Terms: Net 15', 'Dayton, OH 45402'].join('\n');
  assert.deepEqual(await parties(`${content}\n${table}`), right);
});

test('the name above its own address is the vendor if a heading shows the customer at another place', async () => {
  const customer = 'Customer account\nTidewater Foods\n14 Mill Road\nDayton, OH 45402';
  // A sign above the name, the heading of the customer beside the name, and the title of a slip say nothing about the vendor.
  const top = 'WEIGH STATION FOUR\nAlder Electric\n12 Main Street, Dayton, OH 45402';
  assert.deepEqual(await parties(` | | | WEIGH STATION FOUR\nAlder Electric\n12 Main Street, Dayton, OH 45402\n${known}\n${customer}\n${table}`), right);
  assert.deepEqual(await parties(`Customer account | | | Alder Electric\nTidewater Foods\n | | | 12 Main Street, Dayton, OH 45402\n14 Mill Road\nDayton, OH 45402\n${known}\n${table}`), right);
  assert.deepEqual(await parties(`PAYMENT STUB\nAlder Electric\n12 Main Street, Dayton, OH 45402\n${known}\nAlder Electric\n${customer}\n${table}`), right);
  // Another name in the same column can be the vendor, and so can a second name above its own address.
  assert.ok((await parties(`${top.replace('WEIGH STATION FOUR', 'Harbor Holdings')}\n${known}\n${customer}\n${table}`)).length > 2);
  assert.ok((await parties(`Harbor Holdings | | | Alder Electric\n9 Quay Road, Dayton, OH 45402 | | | 12 Main Street, Dayton, OH 45402\n${known}\n${customer}\n${table}`)).length > 2);
});

test('a date or a code in its own cell in front of a name is no part of it, also below a header without a known name', async () => {
  const names = async (header, cells, given = cells.map((cell, at) => `${cell} ${items[at].description}`)) => {
    const body = `${header} | Loads and lanes | Number | Per load | Line cost\n${cells[0]} | Copper pipe | 2 | 10.00 | 20.00\n${cells[1]} | Pump seal kit | 3 | 5.00 | 15.00\nTotal | | | | $35.00`;
    const record = await read(`Alder Electric\n${known}\n${body}`, { rows: items.map((item, at) => ({ ...item, description: given[at], find: item.description })) });
    return record.children.lines.map(({ description }) => description);
  };
  assert.deepEqual(await names('PICKUP', ['31 Jul 25', '05 Aug 25']), ['Copper pipe', 'Pump seal kit']);
  assert.deepEqual(await names('Test ID', ['EX34', 'EX31']), ['Copper pipe', 'Pump seal kit']);
  // "3M" is a brand, and "Bulk" is a word.
  assert.deepEqual(await names('Kind', ['3M', 'Bulk']), ['3M Copper pipe', 'Bulk Pump seal kit']);
});

test('labels of sums, charges and orders with words of the trade', () => {
  const money = text => labelIn(text, 'money')?.concept, code = text => labelIn(text, 'code')?.concept;
  for (const text of ['TOTAL FREIGHT BILLED', 'Total service fees', 'Total charges', 'Total work invoiced']) assert.equal(money(text), 'total', text);
  assert.deepEqual(['Total hours billed', 'Total late fees', 'Total tax billed'].map(money).filter(concept => concept === 'total'), []);
  for (const text of ['HAUL FEE', 'Parcel post', 'Outbound freight', 'Container delivery']) assert.equal(money(text), 'shipping', text);
  for (const text of ['To next page', 'From previous page', 'Carried to next sheet', 'Total brought down', 'Übertrag']) assert.equal(money(text), 'carry', text);
  for (const text of ['PO supplied', 'PO on file', 'Purchaser PO', 'Library PO']) assert.equal(code(text), 'order', text);
  assert.equal(code('PO Box'), 'place');
  assert.ok(tableHeader({ segments: ['GRADE', 'MATERIAL', 'TONS', 'PRICE/TON', 'EXTENDED'].map((text, at) => ({ text, x0: at * 100, x1: at * 100 + 60 })), text: '' }));
});

test('a printed tax of zero is the tax, also if the freight fills the sum', async () => {
  const content = freight => `Alder Electric\n${known}\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\n3 | Pump seal kit | 5.00 | 15.00\nSubtotal | ${freight} | Sales tax | Total\n35.00 | 5.00 | 0.00 | $40.00`;
  const tax = async (text, value) => { const record = await read(content(text), { subtotal: '35.00', shipping: text === 'Freight' ? '5.00' : null, tax: value, total: '$40.00' }); return [record.data.tax, reasons(record, 'tax')]; };
  assert.deepEqual(await tax('Freight', '0.00'), [0, []]);
  assert.notDeepEqual((await tax('Freight', '5.00'))[1], []);
});

const place = (id, cells, fromImage = false) => ({ id, page: 1, fromImage, segments: cells.map(([text, x0, x1]) => ({ text, x0, x1: x1 ?? x0 + text.length * 6 })), text: cells.map(([text]) => text).join('  ') });
const row = (text, quantity, price, amount) => [[text, 94], [quantity, 284], [price, 339], [amount, 404]];

test('a panel at the right of the table gives each label its own value', async () => {
  const rows = [[['Alder Electric', 35]], [['Invoice ref', 466]], [['12 Main Street, Dayton, OH 45402', 35]], [['A-1', 466]], [['Issue date', 466]], [['2026-02-03', 466]], [['Garment', 94], ['Qty', 284], ['Each', 339], ['Value', 404]],
    row('Copper pipe', '2', '10.00', '20.00'), [['Terms', 466]], [...row('Pump seal kit', '3', '5.00', '15.00'), ['Net 15', 466]], [['Total', 339], ['$35.00', 404], ['PO supplied', 466]], [['450088', 466]]];
  const lines = rows.map((cells, at) => place(at + 1, cells));
  const provider = { name: 'fake', async complete({ task, responseSchema }) {
    if (task === 'split') return { output: { pages: [{ page: 1, segments: [start(null)] }] } };
    const fields = { ...facts, po_number: '450088', payment_terms: 'Net 15' };
    return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items: of }]) => [key, type === 'object' ? { value: fields[key] ?? null, line: null } : items.map((item, at) => ({ ...Object.fromEntries(Object.keys(of.properties).map(name => [name, null])), ...item, line: [8, 10][at], last_line: [8, 10][at] }))])) };
  } };
  const { records: [record] } = await extractPages([{ page: 1, lines }], { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 });
  assert.deepEqual([record.data.po_number, record.data.payment_terms, record.data.invoice_number, record.review], ['450088', 'Net 15', 'A-1', []]);
  // A column without labels stays in its rows.
  const notes = rows.map((cells, at) => place(at + 1, cells.map(cell => cell[1] === 466 ? ['see note 4', 466] : cell)));
  assert.equal(tidyLines(notes).length, notes.length);
});

test('one known label is enough for a panel at the left, if labels and values take turns', () => {
  const page = panel => [[['Garment', 200], ['Qty', 384], ['Each', 439], ['Value', 504]], ...panel.map((text, at) => [[text, 40], ['Copper pipe', 200], [String(at + 2), 384], ['10.00', 439], [`${at + 2}0.00`, 504]])].map((cells, at) => place(at + 1, cells));
  assert.deepEqual(tidyLines(page(['Payment terms', 'Net 30', 'Trade desk', '6991-63'])).slice(0, 4).map(({ text }) => text), ['Payment terms', 'Net 30', 'Trade desk', '6991-63']);
  assert.equal(tidyLines(page(['Payment terms', 'Net 30', 'oak', 'tin'])).length, 5);
});

test('a date that OCR joins with the name of an item is no part of the name, if the other items show the column of the days', async () => {
  const names = async (days, header = 'Description', fromImage = true) => {
    const row = (day, text) => day === 'joined' ? `12 Apr 26 ${text}` : `${day} | ${text}`;
    const body = [`Pickup | ${header} | Qty | Unit Price | Amount`, `${row(days[0], 'Copper pipe')} | 2 | 10.00 | 20.00`, `${row(days[1], 'Pump seal kit')} | 3 | 5.00 | 15.00`, `${row(days[2], 'Brass valve')} | 1 | 7.00 | 7.00`, 'Total | | | | $42.00'].join('\n');
    const rows = [...items, { description: 'Brass valve', quantity: '1', unit_price: '7.00', amount: '7.00' }];
    const record = await read(`Alder Electric\n${known}\n${body}`, { total: '$42.00', rows: rows.map((item, at) => ({ ...item, description: days[at] === 'joined' ? `12 Apr 26 ${item.description}` : item.description, find: item.description })) }, { fromImage });
    return record.children.lines.map(({ description }) => description);
  };
  for (const header of ['Description', 'Lane and service']) assert.deepEqual(await names(['joined', '14 Apr 26', '17 Apr 26'], header), ['Copper pipe', 'Pump seal kit', 'Brass valve'], header);
  // With one other day only, or in a file with text, the date can belong to the name.
  assert.equal((await names(['joined', '14 Apr 26', 'joined']))[0], '12 Apr 26 Copper pipe');
  assert.equal((await names(['joined', '14 Apr 26', '17 Apr 26'], 'Description', false))[0], '12 Apr 26 Copper pipe');
});

test('what OCR does to accents, postal codes, large letters and row numbers', () => {
  assert.deepEqual(['Fecha de emisién', 'Fecha de emision', 'Echéance', 'Fecha de misión'].map(text => conceptOfName(text, 'date')), ['issue', 'issue', 'due', null]);
  assert.deepEqual(['London ON N6A 979', 'Barrie ON L4N 9Z9', 'Section ON N6A', 'Model N6A 979'].map(isPlace), [true, true, false, false]);
  const text = lines => tidyLines(lines).map(({ segments }) => segments.map(cell => cell.text).join(' | '));
  const small = [[['595 Zero Bend, Akron, OH 44308', 1026, 1340]], [['Calibration invoice', 96, 286]]].map((cells, at) => place(at + 2, cells, true));
  assert.equal(text([place(1, [['Beaconflint', 87, 330], ['Gauge', 357, 468], ['Lab', 496, 560], ['595 Zero Bend, Akron', 1026, 1240]], true), ...small])[0], 'Beaconflint Gauge Lab | 595 Zero Bend, Akron');
  assert.equal(text([place(1, [['Beaconflint', 87, 197], ['Gauge', 217, 267], ['Lab', 290, 320]], true), ...small])[0], 'Beaconflint | Gauge | Lab');
  const rows = numbers => numbers.map((number, at) => place(at + 1, [[`${number} Roof ladder, double section`, 90], ['1', 806], ['26.75', 938], ['26.75', 1240]], true));
  assert.equal(text(rows(['17', '18', '19', 'Ta', '21', '22']))[3], 'Roof ladder, double section | 1 | 26.75 | 26.75');
  assert.equal(text(rows(['17', '30', '19', 'Ta', '40', '22']))[3], 'Ta Roof ladder, double section | 1 | 26.75 | 26.75');
  // Known labels and the names of the columns stay apart, however large they are.
  assert.equal(text([place(1, [['Net', 87, 167], ['VAT', 187, 267], ['Total', 287, 367]], true), ...small])[0], 'Net | VAT | Total');
  assert.equal(text([place(1, [['Qty', 0, 80], ['Code', 100, 180], ['Description', 200, 280], ['Unit Price', 300, 380], ['Amount', 400, 480]], true), ...small])[0], 'Qty | Code | Description | Unit Price | Amount');
});

test('the sum at the foot of a page is no item, whatever its words are', async () => {
  const pages = (foot, head) => `Alder Electric\n${known}\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\n3 | Pump seal kit | 5.00 | 15.00\nOver the leaf | | | ${foot}\fInvoice No: A-1\nTaken over | | | ${head}\nQuantity | Description | Unit Price | Amount\n1 | Brass elbow | 4.00 | 4.00`;
  const open = async (foot, head) => {
    const rows = [...items, { description: 'Brass elbow', quantity: '1', unit_price: '4.00', amount: '4.00' }].map((item, at) => ({ ...item, line: [5, 6, 11][at] }));
    const { records: [record] } = await extract(pages(foot, head), { ...facts, total: null, currency: null, rows }, { pages: { 1: [start(null)], 2: [start(null, { role: 'continues' })] }, assume: { dollar: 'USD' } });
    return record.review.map(({ reason }) => reason).filter(reason => reason === 'uncited-amount');
  };
  assert.deepEqual(await open('35.00', '35.00'), []);
  // Another amount can be an item that the model left out.
  assert.deepEqual(await open('35.00', '12.00'), ['uncited-amount']);
  assert.deepEqual(await open('12.00', '35.00'), ['uncited-amount']);
});

/** The record after a second look, with the same answer to each question, or one for each party. */
const settle = async (content, second, first = {}) => {
  const lines = content.split('\n').map((line, at) => { const segments = line.split('|').map((cell, place) => ({ text: cell.trim(), x0: place * 100, x1: place * 100 + 80 })).filter(({ text }) => text); return { id: at + 1, page: 1, fromImage: false, segments, text: segments.map(({ text }) => text).join('  ') }; });
  const rows = items.map(item => ({ ...item, line: lines.findIndex(({ text }) => text.includes(item.description)) + 1 }));
  const asked = [];
  const provider = { name: 'fake', async complete({ task, input, responseSchema }) {
    if (task === 'split') return { output: { pages: [{ page: 1, segments: [start(null)] }] } };
    if (task === 'extract') return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items: of }]) => [key, type === 'object' ? { value: first[key] ?? facts[key] ?? null, line: null } : rows.map(row => ({ ...Object.fromEntries(Object.keys(of.properties).map(name => [name, null])), ...row, last_line: row.line }))])) };
    if (task !== 'look') return { output: { answers: [] } };
    const questions = input.split('\n').filter(line => /^\d+\. /.test(line));
    asked.push(...questions);
    return { output: { answers: questions.map((question, at) => ({ question: at + 1, value: typeof second === 'string' ? second : second[/customer/i.test(question) ? 'customer' : 'vendor'], label: null })) } };
  } };
  const { records: [record] } = await extractPages([{ page: 1, lines }], { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 });
  return { record, asked };
};

test('exchanged parties change places only if the second answer and the labels show it', async () => {
  const page = heading => `Alder Electric\n12 Main Street, Dayton, OH 45402\n${known}\n${heading}\nTidewater Foods\n14 Mill Road\nDayton, OH 45402\n${table}`;
  const turned = { vendor: 'Tidewater Foods', customer: 'Alder Electric' }, seen = { vendor: 'Alder Electric', customer: 'Tidewater Foods' };
  const names = async (heading, second) => { const { record } = await settle(page(heading), second, turned); return [record.data.vendor, record.data.customer, record.review.length > 0]; };
  for (const heading of ['Bill to', 'Customer account']) {
    assert.deepEqual(await names(heading, seen), [...right, false], heading);
    // The same wrong answer again, or the same name for both, changes nothing.
    assert.equal((await names(heading, turned))[2], true, heading);
    assert.equal((await names(heading, 'Tidewater Foods'))[2], true, heading);
  }
  // Nothing on the page says which one is the customer.
  assert.equal((await names('Weighed for the yard', seen))[2], true);
});

test('two equal answers settle a vendor with its own address below another name', async () => {
  const vendorOf = async (content, second) => { const { record, asked } = await settle(content, second); return [record.data.vendor, record.review.map(({ path }) => path), asked.length]; };
  const page = (address, over = 'Harbor Row Works') => `${over}\n | Alder Electric\n | ${address}\n${known}\n${table}`;
  assert.deepEqual(await vendorOf(page('12 Main Street, Dayton, OH 45402'), 'Alder Electric'), ['Alder Electric', [], 1]);
  // Another answer, and a name without another sign, stay open. So does a name below the heading of the customer.
  assert.deepEqual((await vendorOf(page('12 Main Street, Dayton, OH 45402'), 'Harbor Row Works'))[1], ['vendor']);
  assert.deepEqual((await vendorOf(page('Work of all kinds'), 'Alder Electric'))[1], ['vendor']);
  assert.deepEqual((await vendorOf(page('12 Main Street, Dayton, OH 45402', 'Harbor Row Works\n | Account holder'), 'Alder Electric'))[1], ['vendor']);
});

test('the title of an invoice for freight is no label of an amount that OCR lost', async () => {
  // The items do not add up to the total, so an amount is missing.
  const open = async title => { const record = await read(`Alder Electric\n${title}\n${known}\n${table.replace('$35.00', '$40.00')}`, { total: '$40.00' }, { fromImage: true }); return record.review.map(({ path, reason }) => `${path}: ${reason}`); };
  assert.deepEqual(await open('Freight'), ['shipping: maybe-missed']);
  // The headings of addresses are no charges.
  assert.deepEqual((await open('Bill to | Pickup | Delivery')).filter(item => item.startsWith('shipping')), []);
  for (const title of ['FREIGHT INVOICE', 'FREIGHT INVOICE C830539', 'Delivery statement']) assert.deepEqual(await open(title), ['total: total-mismatch'], title);
});
