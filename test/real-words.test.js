// Words and layouts that real receipts and invoices print. The values are invented.
// Each rule has the right values that it lets pass, and the wrong values that it still stops.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPages } from '../dist/documents/extract.js';
import { isMisreadPage, pageOf } from '../dist/documents/labels.js';
import { isScrap } from '../dist/documents/parties.js';
import { invoice, only, reasons, receipt, start } from './record-helpers.js';

const kinds = { total: 'number', subtotal: 'number', tax: 'number', issue_date: 'date', vendor: 'string', invoice_number: 'string' };
const schemaOf = (column, type = kinds[column]) => ({ name: 'sales', columns: [{ name: column, type }] });

/** Returns each text for which the value of `column` passes and must not, or the other way around. An entry is a text, or a text and its value. */
async function wrong(wanted, column, value, texts, { frame = text => text, schema = schemaOf(column), ...options } = {}) {
  const found = [];
  for (const entry of texts) {
    const [text, answer] = Array.isArray(entry) ? entry : [entry, value];
    const record = await only(frame(text), { [column]: answer }, { schema, assume: { dollar: 'USD' }, ...options });
    const passes = record.data[column] !== null && !record.review.some(item => item.path === column);
    if (passes !== (wanted === 'pass')) found.push(`${text} -> ${record.data[column]} ${record.review.map(item => item.message).join(' ')}`);
  }
  return found;
}

test('issue 3: the state or the type of an order beside the only date', async () => {
  const words = ['PAID', 'DELIVERY', 'Pickup', 'Payment'];
  const both = after => words.flatMap(word => [`${word}\nDate: 2026-02-03${after}`, `${word} | Date: 2026-02-03${after}`]);
  assert.deepEqual(await wrong('pass', 'issue_date', '2026-02-03', both('\nTotal 45.00')), []);
  // A second date, or the details of the payment or the delivery, make it the date of that event.
  assert.deepEqual(await wrong('stop', 'issue_date', '2026-02-03', [
    ...both('\nDue: 2026-03-03'), ...both('\nMethod: Visa'), 'Delivery\nDate: 2026-02-03\nDriver: Ann', 'Pickup\nDate: 2026-02-03\nLocation: Dock 4', 'Payment\nDate: 2026-02-03\nRef 7781',
    'Printed\nDate: 2026-02-03', 'Renewal | Date: 2026-02-03', 'Invoice A-1, 2026-01-03\nPAID\nDate: 2026-02-03'
  ]), []);
});

test('issue 3: the state of the payment beside a total', async () => {
  const beside = words => words.flatMap(word => [`Total | 45.00 | ${word}`, `Total | 45.00\n${word}`]);
  assert.deepEqual(await wrong('pass', 'total', '45.00', beside(['Past Due', 'Unpaid', 'Overdue', 'Not a tax invoice', 'Credit terms'])), []);
  assert.deepEqual(await wrong('stop', 'total', '45.00', [...beside(['Credit', 'Not paid', 'Refunded', 'per month', 'excl. VAT']), 'Past Due | Total | 45.00', 'Unpaid Total 45.00', 'Past Due 45.00\nTotal 75.00']), []);
});

test('issue 3: a title above the name of the vendor', async () => {
  const titles = ['Guest Check', 'Order Confirmation', 'Work Order', 'TAX INVOICE', 'CASH SALE', 'Delivery Note', 'SALES RECEIPT', 'Rechnung', 'FACTURE', 'DUPLICATE', 'Dine In', 'Thank you!', 'Your order number is', 'Table 12', 'Tel: 555-0100', 'Order: 4471', 'Springfield, IL', 'No. 76, Jalan Besar', 'VAT No. 123456789'];
  assert.deepEqual(await wrong('pass', 'vendor', 'Tidewater Foods', titles.map(title => `${title}\nTidewater Foods\nTotal 45.00`)), []);
  // The other line can be the vendor, or it says that the name is another party.
  assert.deepEqual(await wrong('stop', 'vendor', 'Tidewater Foods', ['Alder Electric', 'Welcome to Birch Cafe', 'Member:', 'Cashier:', 'Bill to:', 'c/o', 'Store: Birch Cafe'].map(line => `${line}\nTidewater Foods\nTotal 45.00`)), []);
});

test('issue 3: a title, an address or another field is not the vendor', async () => {
  const lines = ['Guest Check', 'WORK ORDER', 'TOTAL', 'Qty Item', 'Tel: 555-010-7788', 'Thank you for your visit', 'Your order number is', 'Order 309492', 'Server: Ann', 'Table 12', '12 Main Street', '3690Beltline Road', 'No. 76, Jalan Besar', 'Lot 3, Jalan Besar', '40300 Bandar Lama, Selangor', 'Poway, CA 92064', 'Springfield, IL', 'www.birch.example', '2026-02-03 10:15', 'Company No. 814198'];
  assert.deepEqual(await wrong('stop', 'vendor', null, lines.map(line => [`${line}\nBirch Cafe\nTotal 45.00`, line])), []);
  const names = ['No. 1 Noodle House', '99 Bargain Mart', '7-Eleven', 'Welcome Inn', 'Orderly Desk Supply', 'Tableware Direct', 'Birch Store #337', 'Store 9 Bakery', 'Thanksgiving Farms', 'Cash Converters', 'Way Cafe'];
  assert.deepEqual(await wrong('pass', 'vendor', null, names.map(name => [`${name}\n12 Main St\nTotal 45.00`, name])), []);
});

test('issue 3: a brand above the registered name of its company', async () => {
  const named = (above, below, vendor) => [`${above}\n${vendor}${below}\nTotal 45.00`, vendor];
  assert.deepEqual(await wrong('pass', 'vendor', null, [
    named('SUSHI Q', '\n(894996-D)', 'Eden Foods Sdn Bhd'), named('SUSHI Q', ' (894996-D)', 'Eden Foods Ltd'), named('OLD MILL', '\nCompany reg. no: 1118258', 'Alder Foods Ltd'),
    named('PREMIO', '', 'Premio Stationery Ltd'), named("BEN'S GROCER", '', 'Bens Grocer Ltd'), ['Moonlight Cake Sdn Bhd 862725-U\nTotal 45.00', 'Moonlight Cake Sdn Bhd'], ['Birch Cafe\nTotal 45.00\nThank you for choosing Birch', 'Birch Cafe']
  ]), []);
  // Without its registration, the second name can be the customer. A customer can have a VAT number.
  assert.deepEqual(await wrong('stop', 'vendor', null, [
    named('Alder Electric', '', 'Eden Foods Ltd'), named('Alder Electric', '\nVAT No. 123456789', 'Eden Foods Ltd'), named('Alder Electric Ltd', '\n(894996-D)', 'Eden Foods Ltd'), named('Alder Electric', '\n(894996-D)', 'Tidewater Foods'),
    ['Birch Cafe West\nTotal 45.00', 'Birch Cafe'], ['Birch Cafe\nTotal 45.00\nRemit to: Birch', 'Birch Cafe']
  ]), []);
});

test('issue 3: the usual labels of the only total', async () => {
  assert.deepEqual(await wrong('pass', 'total', '45.00', [
    'Invoice Amount 45.00', 'Balance Due 45.00', 'Bill Amount: 45.00', 'TTL 45.00', 'Total 45.00\nCREDIT 45.00', 'Total 45.00\nCREDIT | 45.00', 'Total Sales (Incl. of GST) 45.00', 'Total after rounding 45.00', 'T0TAL 45.00', 'Rechnungsbetrag 45.00', 'Te betalen 45.00',
    'Subtotal 42.00\nTax 3.00\nVisa 45.00', 'Deposit 10.00\nSubtotal 42.00\nTax 3.00\nThank you\nOrder 5\n45.00', 'Total 44.98\nRounding 0.02\nTotal 45.00', 'Total 42.00\nTax 3.00\nTotal 45.00', 'Total 45.00\nCash 50.00\nChange 5.00', 'Total qty 3\nTotal 45.00', 'Total | 3 | 45.00', 'Total 45.00\nTotal savings 60.00'
  ]), []);
  assert.deepEqual(await wrong('stop', 'total', '45.00', [
    'Balance Due 45.00\nTotal 75.00', 'Paid 30.00\nBalance Due 45.00', 'Previous balance 45.00', 'Total 45.00\nTip 5.00\nVisa 50.00', 'Subtotal 45.00\nTax 3.00\nVisa 48.00', 'Total taxable sales 45.00', 'Total 0% supplies 45.00',
    'Total GST 45.00', 'Total savings 45.00', 'Total rounding 45.00', 'Total 45.00\nTax 60.00', 'Total 45.00 | 60.00', 'Net | Tax | Total\n40.00 | 5.00 | 45.00\n60.00 | 5.00 | 65.00', 'Total qty 45.00\nTotal 60.00'
  ]), []);
});

test('issue 3: OCR misreads the number of the last page', async () => {
  assert.deepEqual([pageOf('Page 30 of 3'), pageOf('Page 3 of 3')], [null, { n: 3, of: 3 }]);
  const wanted = { n: 3, of: 3 };
  assert.deepEqual(['Page 30 of 3', 'Page 30 of 4', 'Page 20 of 3', 'Page 2 of 3', 'Page 30'].map(text => isMisreadPage(text, wanted)), [true, false, false, false, false]);
  const read = async (last, image) => {
    const texts = ['Alder Electric\nInvoice No: A-1\nPage 1 of 3', 'Page 2 of 3\nTotal 45.00', `${last}\nGoods stay with the seller until they are paid`];
    const pages = texts.map((text, index) => ({ page: index + 1, ...(image ? { images: [Buffer.alloc(8)] } : {}), lines: text.split('\n').map((line, at) => ({ id: index * 10 + at + 1, page: index + 1, text: line, segments: [{ text: line, x0: 0, x1: 90 }], fromImage: image })) }));
    const provider = { name: 'fake', complete: async ({ task, responseSchema }) => ({ output: task === 'split' ? { pages: pages.map(({ page }) => ({ page, segments: [start(null, { role: page === 1 ? 'start' : 'continues', number: page === 1 ? 'A-1' : null })] })) } : Object.fromEntries(Object.entries(responseSchema.properties).map(([name, { properties }]) => [name, Object.fromEntries(Object.keys(properties).map(key => [key, key === 'value' ? '45.00' : null]))])) }) };
    const { records } = await extractPages(pages, { schema: schemaOf('total'), provider, assume: {}, concurrency: 1 });
    return records.map(record => [record.pages, record.review.map(entry => entry.reason)]);
  };
  assert.deepEqual(await read('Page 30 of 3', true), [[[1, 2, 3], []]]);
  assert.deepEqual(await read('Page 20 of 3', true), [[[1, 2, 3], ['uncertain-boundary', 'page-missing']]]);
  assert.deepEqual(await read('Page 30 of 3', false), [[[1, 2, 3], ['uncertain-boundary', 'page-missing']]]);
});

test('issue 4: the total of a section, if the label of the larger total is not known', async () => {
  const frame = lines => `Birch Cafe\n${lines}`;
  assert.deepEqual(await wrong('stop', 'total', '45.00', ['Labor | Total | 45.00\nAll in | 75.00', 'Total 45.00\nWork and parts 75.00', 'Labor | Total | 45.00\nParts | 30.00\nAll in | | 75.00'], { frame }), []);
  assert.deepEqual(await wrong('pass', 'total', '45.00', ['Labor | Total | 45.00', 'Total 45.00\nHanded over 50.00\nReturned 5.00', 'Total 45.00\nThank you\n+15% = 51.75', 'Total 45.00\nThank you 12.00', 'Total 45.00\nEspèces 50.00'], { frame }), []);
});

test('issue 4: the number of another document', async () => {
  assert.deepEqual(await wrong('stop', 'invoice_number', 'K-77', [
    'Ref. Invoice # K-77', 'Linked Invoice # K-77', 'Vendor Invoice # K-77', 'Supplier Invoice No: K-77', 'Reissue of | Invoice # K-77', 'Reissue of Invoice # K-77', 'Ref. | Invoice # K-77',
    ['No. 76, Jalan Besar', '76'], ['Company No. 1118258', '1118258'], ['Invoice No: XXXXXX1234', 'XXXXXX1234'], ['Invoice | 2026-02-03', '2026-02-03'], ['#1421\nBirch Cafe', '1421']
  ]), []);
  assert.deepEqual(await wrong('pass', 'invoice_number', 'K-77', ['Tax Invoice # K-77', 'Our Invoice # K-77', 'Table 5 Invoice # K-77', 'Cashier: Ann | Invoice # K-77', 'Doc No. K-77\nNo. 76, Jalan Besar', 'INVOICE\n#K-77', 'DUPLICATE | Invoice # K-77']), []);
});

test('issue 4: the date of another event', async () => {
  const events = ['Contract', 'Signature', 'Lease', 'Policy', 'Accepted', 'Approved'];
  assert.deepEqual(await wrong('stop', 'issue_date', '2026-02-03', events.flatMap(word => [`${word} | Date | 2026-02-03`, `${word}\nDate: 2026-02-03`])), []);
  assert.deepEqual(await wrong('pass', 'issue_date', '2026-02-03', ['Cashier: Ann Date: 2026-02-03', 'Reg 4 Cashier 12 | 2026-02-03', 'Biz Date: 2026-02-03', 'Bill Dt: 2026-02-03', 'Lundi 2026-02-03', 'Invoice | Date | 2026-02-03', 'Date: 2026-02-03\nTel. 41-52-24']), []);
  assert.deepEqual(await wrong('stop', 'issue_date', '2026-02-03', ['Print time: Monday, 2026-02-03', 'Suspended on 2026-02-03', '2026-02-03\n2026-03-04']), []);
});

test('issue 4: a time zone with dots or on the next line', async () => {
  const options = { schema: schemaOf('issue_date', 'datetime') };
  assert.deepEqual(await wrong('stop', 'issue_date', '2026-02-03 05:30', ['05:30 E.S.T.', '05:30 P.S.T', '05:30 | E.S.T.', '05:30\nEST', '05:30\nE.S.T.', '05:30\n(PST)'].map(time => `Date: 2026-02-03 ${time}\nTotal 45.00`), options), []);
  assert.deepEqual(await wrong('pass', 'issue_date', null, [['05:30', '05:30'], ['05:30 p.m.', '05:30 p.m.'], ['05:30\nThank you', '05:30'], ['05:30\nTABLE', '05:30']].map(([time, value]) => [`Date: 2026-02-03 ${time}\nTotal 45.00`, `2026-02-03 ${value}`]), options), []);
});

test('the amounts and currencies that real receipts print', async () => {
  const schema = { name: 'sales', columns: [{ name: 'total', type: 'number' }, { name: 'currency', type: 'string' }] };
  const read = async (text, total, currency) => { const { data } = await only(text, { total, currency }, { schema }); return [data.total, data.currency]; };
  assert.deepEqual(await read('Total RM 45.00', 'RM 45.00', 'RM'), [45, 'MYR']);
  assert.deepEqual(await read('Total 45.00 Euro', '45.00', 'Euro'), [45, 'EUR']);
  assert.deepEqual(await read('Total USD45.00', '45.00', 'USD'), [45, 'USD']);
  assert.deepEqual(await wrong('stop', 'total', '45.00', ['Total 45.00 thousand', 'Total 45.00 points']), []);
  assert.ok(invoice.columns.length);
});

test('shop names with a store number or a second brand, below a greeting, and beside words that are no names', async () => {
  const REST = '12 Mill Road\nDayton, OH 45402\nDate: 2026-02-03\nSoup | 8.00\nTotal | 8.00';
  const read = async (vendor, top) => { const record = await only(`${top}\n${REST}`, { vendor, issue_date: '2026-02-03', total: '8.00' }, { schema: receipt, fromImage: true }); return [record.data.vendor, reasons(record, 'vendor')]; };
  for (const [vendor, top] of [
    ['Fox-214', 'Fox-214'], ['Sun Go#3601', 'Sun Go#3601'], ['QFC/AM', 'QFC/AM'],
    ['Alderfil-A', 'Thank You For Choosing\nAlderfil-A'], ['Alder Cafe', 'WELECOME TO\nAlder Cafe'], ['ALDER COFFEE', 'WELCOME TO\nOUR STORE\nALDER COFFEE'],
    ['ALDERCOFFEE', 'HOST\nALDERCOFFEE'], ['ALDERCOFFEE', 'Call us today\nALDERCOFFEE'], ['ALDERCOFFEE', 'Buy with Aldercoffeevouchers!\nALDERCOFFEE'],
    ['Alder Restauration S, L,', 'Alder Restauration S, L,'], ['ALDERFOODSSDNBHD(583469-0)', 'ALDERFOODSSDNBHD(583469-0)']
  ]) assert.deepEqual(await read(vendor, top), [vendor, []], top);
  assert.deepEqual(['Fox-214', 'Sun Go#3601', 'QFC/AM', 'Tq-Lp', 'Fx-12', 'xQ/AM'].map(isScrap), [false, false, false, true, true, true]);
  // Another name above it still goes to a person.
  for (const [vendor, top] of [['Alder Cafe', 'Birch Market\nAlder Cafe'], ['OUR STORE', 'OUR STORE']]) assert.equal((await read(vendor, top))[1].length > 0, true, top);
});

test('totals with the Scandinavian label, a joined label, and a misread "Due"', async () => {
  const read = async label => { const record = await only(`Alder Cafe\n12 Mill Road\nDate: 2026-02-03\nSoup and bread\nPoints | 4.00\n${label} | 15.00\nCash | 20.00`, { vendor: 'Alder Cafe', issue_date: '2026-02-03', total: '15.00' }, { schema: receipt, fromImage: true }); return reasons(record, 'total'); };
  for (const label of ['SUM', 'Summa', 'TTLDUE', 'Amount Oue']) assert.deepEqual(await read(label), [], label);
});
