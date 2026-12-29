// The findings of the seventh review. Words in the cells beside, above and below a value count too.
// "U" and "F" are the numbers in docs/review.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPages } from '../dist/documents/extract.js';
import { HEAD, extract, facts, invoice, only, receipt, start } from './record-helpers.js';

const plain = { ...invoice, columns: invoice.columns.filter(column => column.name !== 'currency') };
const visit = { ...invoice, columns: invoice.columns.map(column => column.name === 'issue_date' ? { ...column, type: 'datetime' } : column) };
const TAIL = 'Invoice No: A-1\nDate: 2026-02-03\nTotal 45.00';
const item = amount => ({ rows: [{ line: 5, description: 'Return', quantity: '1', unit_price: '45.00', amount }] });

/** Returns each text that is ready but must go to review, or the other way around. */
async function wrong(wanted, texts, { frame = text => HEAD + text, answer = {}, ...options } = {}) {
  const found = [];
  for (const entry of texts) {
    const [text, more] = [entry].flat();
    const record = await only(frame(text), { ...facts, total: '45.00', ...answer, ...more }, options);
    if (record.ready !== (wanted === 'ready')) found.push(`${text} -> ${record.review.map(({ path, reason }) => `${path} ${reason}`).join(', ') || 'ready'}`);
  }
  return found;
}

test('U1 U2 U3 F1 F2: words in the cells next to a total and its label can change the meaning', async () => {
  assert.deepEqual(await wrong('review', [
    ['Tax | Credit Total\n0.00 | 45.00', { tax: '0.00' }], ['Tax | YTD Total\n0.00 | 45.00', { tax: '0.00' }],
    'Credit Total\n45.00', 'Refunded Total\n45.00', 'Previous Total\n45.00', 'Previous | Total | 45.00',
    'Total | in thousands | 45.00', 'Total | per month | 45.00', 'Total | to date | 45.00',
    ['Tax | exempt | 45.00\nTotal 100.00', { tax: '45.00', total: '100.00' }], ['Tax 45.00 basis\nTotal 100.00', { tax: '45.00', total: '100.00' }], ['Before tax\n45.00\nTotal 100.00', { tax: '45.00', total: '100.00' }],
    'Total 45.00 + 10% VAT', 'Total | 45.00 | + 10% VAT', 'Total 45.00\n+ 10% VAT', 'Total 45.00\nplus VAT', 'Total | 45.00 | plus VAT and shipping',
    'Total 45.00 carried forward', 'Total | 45.00 | carried forward', 'Total 45.00 continued', 'Total 45.00 (net amount)', 'Total | 45.00 | deposit', 'Total | 45.00 | per 100 units', ['Total lines: 12', { total: '12' }]
  ]), []);
  assert.deepEqual(await wrong('ready', [['Tax | Total\n0.00 | 45.00', { tax: '0.00' }], 'Total 45.00 | Thank you', 'Total | 45.00 | Page 1 of 1', 'Total 45.00 incl. VAT']), []);
});

test('U4 U5 F13: a payment beside the amount due, and a label for the rest that is due', async () => {
  const rest = ['Total Now Due 45.00', 'Total Owing Now 45.00', 'Total (now due) 45.00', 'Total you owe 45.00', 'Total to pay 45.00'].map(line => [`Amount Paid 30.00\n${line}`, { amount_paid: '30.00' }]);
  assert.deepEqual(await wrong('review', ['Cash 30.00 | Amount Due 45.00', 'Visa 30.00 | Amount Due 45.00', 'Cash 30.00 Amount Due 45.00', 'Cash | Amount Due\n30.00 | 45.00', 'Payment received 30\nAmount Due 45.00', ...rest]), []);
  assert.deepEqual(await wrong('ready', [
    'Amount Due 45.00 | Cash 45.00', 'Payment Terms: Net 30\nAmount Due\n45.00', 'Payment terms: 2% 10 Net 30\nAmount Due 45.00', 'Payment method: Visa 4242\nAmount Due 45.00', 'Payment details: Account 1234\nAmount Due 45.00',
    'Amount Due 45.00\nRemit payment to: 123 Main St', 'Amount Due 45.00\nPayment Address: 450 Oak Ave, Suite 200', 'Amount Due 45.00\nGoods received: 3', 'Amount Due 45.00\nPayments: 555-010-7788'
  ]), []);
});

test('F7: a summary box is not the header of an item table', async () => {
  const { children, ...flat } = invoice;
  assert.ok(children);
  for (const box of ['Items | Tax | Total\n3 items | 0.00 | 45.00', 'Qty | Tax | Total\n3 pcs | 0.00 | 45.00', 'Qty | Total\n3 | 45.00']) for (const schema of [flat, invoice]) for (const role of ['continues', 'start']) {
    const { records } = await extract(`${HEAD}${box}\f${HEAD}Total 68.00`, [{ ...facts, total: '45.00' }, { ...facts, total: '68.00' }], { schema, pages: { 1: [start(1, { number: 'A-1' })], 2: [start(6, { number: 'A-1', role })] } });
    assert.ok(records.length === 2 || !records[0].ready, `${box} ${role}`);
  }
  const rows = [{ line: 5, description: 'Widget', quantity: '1', unit_price: '40.00', amount: '40.00' }];
  assert.deepEqual(await wrong('ready', ['Items | Tax | Total\n3 | 5.00 | 45.00', 'Qty | Tax | Total\n3 | 5.00 | 45.00', 'Items | Tax | Total\n3 items | 5.00 | 45.00', 'Tax | Total\n5.00 | 45.00'].map(box => [`Description | Qty | Price | Amount\nWidget | 1 | 40.00 | 40.00\n${box}`, { tax: '5.00', rows }])), []);
});

test('U16 F3: the usual labels of a total, a subtotal and a tax stay ready', async () => {
  assert.deepEqual(await wrong('ready', [
    'Sale total 45.00', 'Total charged 45.00', 'Total amount charged 45.00', 'Total (incl. 20% VAT): 45.00', 'Total (inc. GST): 45.00', 'Total (tax included): 45.00', 'Total inc GST | 45.00', 'Total incl. VAT (20%) 45.00',
    ...['Subtotal (excl. VAT): 45.00', 'Subtotal before tax: 45.00', 'Subtotal (ex. GST): 45.00', 'Total ex. VAT 45.00', 'Total (ex GST) 45.00'].map(line => [`${line}\nTotal 45.00`, { subtotal: '45.00' }]),
    ...['Merchandise subtotal', 'Merchandise total'].map(label => [`${label} 40.00\nTax 5.00\nTotal 45.00`, { subtotal: '40.00', tax: '5.00' }])
  ]), []);
  assert.deepEqual(await wrong('review', ['Total ex. VAT 45.00', 'Total (excl. tax): 45.00', ...['Total (incl. 20% VAT): 45.00', 'Total (tax included): 45.00'].map(line => [`${line}\nAmount Due: 45.00`, { tax: '45.00' }])]), []);
});

test('F4: a credit mark or a bracket can be in the next cell', async () => {
  const row = async amount => wrong('review', [[`Description | Qty | Price | Amount\nReturn | 1 | 45.00 | ${amount}\nTotal | | | 45.00`, item('45.00')]]);
  for (const amount of ['CREDIT 45.00', 'Credit | 45.00', '(45.00 kr)', '(kr 45.00)', '(45.00 RM)']) assert.deepEqual(await row(amount), []);
  assert.deepEqual(await wrong('review', ['Total ( 45.00 | ) Thank you', 'Total 45.00 | - only', 'Total 45.00 | ) only']), []);
  assert.deepEqual(await wrong('ready', ['Total 45.00 (incl. VAT)', 'Total 45.00 | (thank you)']), []);
});

test('U6 U7 F5 F12: a currency is found by its code, its symbol and its name', async () => {
  for (const [name, code] of [['Yen', 'JPY'], ['Won', 'KRW'], ['Euro', 'EUR'], ['Euro (EUR)', 'EUR'], ['Canadian dollars (CAD)', 'CAD'], ['US Dollar (USD)', 'USD']]) assert.equal((await only(`${HEAD}Currency: ${name}\nTotal 45.00`, { ...facts, total: '45.00', currency: name })).data.currency, code, name);
  assert.equal((await only(`${HEAD}Currency: TBD\nTotal 45.00`, { ...facts, total: '45.00', currency: 'TBD' })).ready, false);
  // A target without a currency column cannot show another currency, so the amount goes to review.
  assert.deepEqual(await wrong('review', [
    'Total (EUR) 45.00', 'Total (CAD) 45.00', 'Total (PEN) 45.00', 'Total 45.00 PEN', 'Total | PEN | 45.00', 'Total (EUR)\n45.00', 'Total (in EUR) 45.00', 'Total [EUR] 45.00',
    ...['Currency\nTRY', 'Currency:\nCHF', 'Date | Currency\n2026-02-03 | CHF', 'Currency\nEuro', 'All prices in eur', 'Amounts in this invoice are in Canadian dollars', 'Prices in Turkish lira', 'All prices in UAE dirhams'].map(line => `${line}\nTotal 45.00`)
  ], { schema: plain }), []);
  assert.deepEqual(await wrong('ready', ['Total (USD) 45.00', 'TOTAL ALL ITEMS 45.00', 'CAD Design Services\nTotal 45.00', 'PHP Development\nTotal 45.00', 'ATTN: RON SMITH\nTotal 45.00'], { schema: plain }), []);
  assert.deepEqual(await wrong('ready', ['Currency | Total\nUSD | 45.00', 'Date | Currency | Total\n2026-02-03 | USD | 45.00', 'All amounts in Euros\nTotal €45.00', 'All prices in Canadian dollars\nTotal CA$ 45.00', 'Currency: British Pounds\nTotal £45.00', 'Amount (zł)\nTotal 45.00 zł', 'Prices in USD ($)\nTotal $45.00']), []);
});

test('U8 F6: two scans that differ only in a currency are not two copies', async () => {
  const run = async (...totals) => {
    let id = 0;
    const slip = lines => `Corner Cafe\nReceipt No: 77\nDate: 2026-03-04\nLatte 4.50\n${lines}\nThank you for your visit to our store today please keep this slip for your records returns within thirty days with the original receipt and card used for payment`;
    const pages = totals.map((lines, index) => ({ page: index + 1, images: [Buffer.alloc(8)], lines: slip(lines).split('\n').map(text => ({ id: ++id, page: index + 1, text, fromImage: true, segments: [{ text, x0: 0, x1: 120 }] })) }));
    const provider = { name: 'fake', complete: async ({ task, responseSchema }) => ({ output: task === 'split' ? { pages: pages.map(({ page }) => ({ page, segments: [start(null, { number: '77' })] })) } : Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, properties }]) => [key, type === 'object' ? Object.fromEntries(Object.keys(properties).map(name => [name, null])) : []])) }) };
    return (await extractPages(pages, { schema: receipt, provider, assume: {}, concurrency: 1 })).records;
  };
  assert.equal((await run('Total 45.00', 'Total 45.00')).length, 1);
  for (const [a, b] of [['Total ₩ 45.00', 'Total ₱ 45.00'], ['Total ₩ 45.00', 'Total 45.00'], ['Total\n₩\n45.00', 'Total\n45.00'], ['Total ₺4.50', 'Total ₽4.50'], ['Total kr 45.00', 'Total 45.00']]) assert.equal((await run(a, b)).length, 2, `${a} / ${b}`);
  // The first page shows no total here, so the pages are joined. The model called both pages a start, so a person must look.
  const [joined] = await run('Total\nkr\n45.00', 'Total\n45.00');
  assert.ok(joined.review.some(entry => entry.reason === 'uncertain-boundary'));
});

test('U9 U10 F8 F14: the date of another event is not the date of the invoice, in each layout', async () => {
  const frame = line => `Alder Electric\nInvoice No: A-1\n${line.replaceAll('X', '2026-02-03')}\nTotal 45.00`;
  assert.deepEqual(await wrong('review', [
    'Printed: X', 'Printed | X', 'Printed\nX', 'Printed on: X', 'Start: X', 'Received: X', 'Exp. date: X', 'Orig. invoice date: X', 'Svc. date: X', 'Check #123 date: X', 'Start | Date | X', 'Next | Invoice Date | X',
    'Invoice Date (YYYY-MM-DD): 2026-01-21\nPrinted: X', 'Next invoice date: 2026-03-03\nX'
  ], { frame }), []);
  assert.deepEqual(await wrong('ready', ['Inv Date: X', 'Invoice Date (YYYY-MM-DD): X', 'Date (mm/dd/yyyy)\nX', 'VAT Invoice Date: X', 'Commercial Invoice Date: X', 'Inv. Date | X', 'Final Invoice Date X', 'Invoice Date: X\nPrinted: 2026-02-05'], { frame }), []);
  const due = { frame: line => `${HEAD}${line.replace('X', '2026-03-03')}\nTotal 45.00`, answer: { due_date: '2026-03-03' } };
  assert.deepEqual(await wrong('review', ['Pay by | X | for a 2% discount', 'Pay by X | for a 2% discount', 'Pay by X | and save 5.00', 'Prev. due date: X', 'Previous | Due Date | X', 'Deposit | Due | X'], due), []);
  assert.deepEqual(await wrong('ready', ['Due date | X | Tax (8%)', 'Due Date (YYYY-MM-DD): X'], due), []);
});

test('U11 F9: a time zone that the target cannot keep goes to review', async () => {
  const options = { schema: visit, frame: zone => `Alder Electric\nInvoice No: A-1\nDate: 2026-02-03 05:30 ${zone}\nTotal 45.00`, answer: { issue_date: '2026-02-03 05:30' } };
  assert.deepEqual(await wrong('review', ['UTC-05:00', 'GMT-0700', 'UTC-5', 'GMT', 'utc', 'pst', 'est', '(UTC-5)', 'EST5EDT', '-5', '-05', '+02', '| UTC-05:00'], options), []);
  assert.deepEqual(await wrong('ready', ['', '-05:00', 'Z', '+0530', '| Table 5'], options), []);
  assert.deepEqual(await wrong('ready', [['Date | Invoice #\n2026-02-03 | 1001', { invoice_number: '1001' }], 'Invoice No: A-1\nDate: 2026-02-03 | Page 1'], { schema: visit, frame: lines => `Alder Electric\n${lines}\nTotal 45.00` }), []);
});

test('U12 U13 U14 F10: a similar name, another party and a part of a name are not the vendor', async () => {
  const other = (top, line, vendor = top.split('\n')[0]) => [`${top}\n${TAIL}${line ? `\n${line}` : ''}`, { vendor }];
  const frame = text => text;
  assert.deepEqual(await wrong('review', [
    other('North Ridge Plumbing', 'Vendor: South Ridge Plumbing'), other('Alder Electric East', 'Vendor: Alder Electric West'), other('Alder Electric Inc', 'Vendor: Alder Electric LLC'),
    other('North Ridge Plumbing', 'Vendor: Birch Foods\nSend to: North Ridge Plumbing'), other('North Ridge Plumbing', 'Send payment to: Birch Foods'),
    ...['Sold by', 'Issued by', 'Billed from', 'Payee:', 'Remittance:'].map(words => other('Tidewater Foods\n12 Main St', `${words} Alder Electric`)),
    ...['Account Name:', 'Member:', 'Job Name:', 'Cashier:', 'c/o', 'Client #'].map(words => other(`${words}\nTidewater Foods`, '', 'Tidewater Foods')),
    ...[['The Copper Mill', 'Copper Mill'], ['Cash River Supply', 'River Supply'], ['Bill Smith Plumbing', 'Smith Plumbing'], ['Merchant Cafe', 'Cafe'], ['The | Birch Cafe', 'Birch Cafe']].map(([printed, vendor]) => other(printed, '', vendor))
  ], { frame }), []);
  assert.deepEqual(await wrong('ready', [
    other('Alder Electric', 'Vendor: Alder Electric, Inc.'), other('Alder Electric', 'Remit to: Alder Electric Co'), other('North Ridge Plumbing', 'Send to: Accounts Payable'),
    ...['Remit to: ar@tidewater.example', 'Remit payment to: Accounts Receivable', 'Remit to: Lockbox 4421', 'Issued by the accounting department', 'Sold by weight'].map(line => other('Tidewater Foods', line)),
    ...['INVOICE', 'INVOICE |', 'Welcome to', 'Receipt from', 'Tax Invoice |', 'PROFORMA INVOICE |', 'SALES ORDER |', 'Vendor:', 'Sold by'].map(words => other(`${words} Birch Cafe`, '', 'Birch Cafe'))
  ], { frame }), []);
});

test('U15 F11: a split number and the number of another invoice are not the invoice number', async () => {
  const frame = line => `Alder Electric\n${line}\nDate: 2026-02-03\nTotal 45.00`;
  const number = (line, invoice_number) => [line, { invoice_number }];
  assert.deepEqual(await wrong('review', [
    number('Invoice # | 2026 | 0781', '2026'), number('Invoice # | 2026 | 0781', '0781'), number('Invoice # | 1001 | 002', '1001'),
    ...['Replaces | Invoice # A-1', 'Correction of Invoice # A-1', 'Replaces\nInvoice # A-1', 'Reversal of | Invoice # | A-1', 'Original Inv # A-1', 'Previous Inv No. A-1', 'Credit for Inv # A-1', 'Original Sales Invoice #: A-1', 'Re: invoice # A-1', 'Refer to invoice # A-1']
  ], { frame }), []);
  assert.deepEqual(await wrong('ready', [
    'Invoice # | A-1', 'ORIGINAL\nInvoice # A-1', 'Copy of Invoice # A-1', number('Invoice # | 2026', '2026'),
    ...['Invoice # | Page\n1001 | 1', 'Invoice # 1001 | Customer # 55', 'Status | Invoice #\nOpen | 1001', 'Terms | Invoice #\nNet | 1001', 'Rep | Invoice # | Page\nJD | 1001 | 1'].map(line => number(line, '1001'))
  ], { frame }), []);
});

// The items below are from the ruling of the judge.
test('J1 J3: a note behind a total, and an amount due that differs from the total', async () => {
  assert.deepEqual(await wrong('review', [
    'Total | 45.00 | Ex. VAT', 'Total | 45.00 | Hours\nAmount Due | 3,375.00', 'Total | 45.00 | Labor',
    ...['Sales total', 'Products total', 'Total charged'].map(label => [`${label} 40.00\nSales tax 5.00\nAmount Due 45.00`, { total: '40.00', tax: '5.00' }]), 'Labor | Total | 45.00\nAmount Due | 75.00'
  ]), []);
  assert.deepEqual(await wrong('ready', [
    'Total | 45.00 | Signature', 'Total | 45.00 | E&OE', 'Total | 45.00 | Received by', ['Total | 45.00 | Due Date | 2026-03-03', { due_date: '2026-03-03' }], 'Total | 45.00 | Thank you', 'Total 45.00\nAmount Due 45.00',
    'Total | 45.00\nNet 30', 'Net 30 days\nTotal | 45.00', 'Total | 45.00 | Net 30'
  ]), []);
});

test('J2: a table with one item is not a summary box', async () => {
  const rows = [{ line: 5, description: 'Widget', quantity: '1', amount: '40.00' }];
  assert.deepEqual(await wrong('ready', [['Qty | Item | Total\n1 | Widget | 40.00\nTax | | 5.00\nTotal | | 45.00', { tax: '5.00', rows }]]), []);
  const { children, ...flat } = invoice;
  assert.ok(children);
  assert.deepEqual(await wrong('review', [['Qty | Item | Total\n1 | Widget | 40.00\nShipping | | 5.00\n| | 45.00', { shipping: '5.00', total: '40.00' }]], { schema: flat }), []);
});

test('J4 J5 J7: right numbers, names and dates beside ordinary words stay ready', async () => {
  const frame = text => text;
  assert.deepEqual(await wrong('ready', ['Alder Electric\nInvoice No: A-1\nThank you for your visit\n2026-02-03\nTotal 45.00'], { frame }), []);
  const record = await only('Alder Electric\nReference | Invoice #\nJob 12 | 1001\nDate: 2026-02-03\nTotal 45.00', { ...facts, invoice_number: '1001', total: '45.00' });
  assert.equal(record.data.invoice_number, '1001');
  const named = (vendor, line) => [`${vendor}\n${TAIL}\n${line}`, { vendor }];
  assert.deepEqual(await wrong('ready', [
    'Remit to: Tidewater Foods, 12 Main St, Boise ID 83702', 'Remit to: Tidewater Foods, Inc., 12 Main St', 'Thank you for visiting Tidewater Foods. Come again!', 'Vendor: Tidewater Foods (ID 4455)', 'Thank you for shopping at Tidewater Foods today'
  ].map(line => named('Tidewater Foods', line)), { frame }), []);
  assert.deepEqual(await wrong('review', [
    named('Tidewater Foods', 'Vendor: St. Mary Supply'), named('Tidewater Foods', 'Remit to: Tidewater Foods West, 12 Main St'), named('Tidewater', 'Vendor: Tidewater and Sons'), named('Tidewater Inc', 'Vendor: Tidewater, LLC, 12 Main St'), named('Tidewater Foods', 'Remit to: Birch Foods, 12 Main St')
  ], { frame }), []);
});
