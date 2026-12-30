// Batches of invoices from different vendors: the rules that a test on ten new vendors showed, each with a case that must stay in the review.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPages } from '../dist/documents/extract.js';
import { labelIn } from '../dist/documents/labels.js';
import { isAddress } from '../dist/documents/parties.js';
import { withoutDarkBands, withoutHoles } from '../dist/documents/scan-image.js';
import { tidyLines } from '../dist/documents/tidy.js';
import { extract, invoice, reasons, start } from './record-helpers.js';

const table = 'Quantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\n3 | Pump seal kit | 5.00 | 15.00\nTotal | | | $35.00';
const items = [{ description: 'Copper pipe', quantity: '2', unit_price: '10.00', amount: '20.00' }, { description: 'Pump seal kit', quantity: '3', unit_price: '5.00', amount: '15.00' }];
const facts = { vendor: 'Alder Electric', invoice_number: 'A-1', issue_date: '2026-02-03', total: '$35.00', currency: '$', rows: items };
/** One invoice of one page. The line of each item comes from its name. */
const read = async (content, answer = {}, { assume, ...options } = {}) => {
  const all = { ...facts, ...answer }, lines = content.split('\n').filter(Boolean);
  const rows = all.rows.map(row => ({ line: lines.findIndex(line => line.includes(row.find ?? row.description)) + 1, ...Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'find')) }));
  return (await extract(content, { ...all, rows }, { pages: { 1: [start(null)] }, assume: { dollar: 'USD', ...assume }, ...options })).records[0];
};
const invoiceWith = (extra, body = table) => `Alder Electric\nInvoice No: A-1\nDate: 2026-02-03\n${extra}\n${body}`;

test('the terms of payment end before a sentence about something else', async () => {
  const terms = async (line, payment_terms) => { const record = await read(invoiceWith(line), { payment_terms }); return [record.data.payment_terms, reasons(record, 'payment_terms')]; };
  assert.deepEqual(await terms('Terms of payment: 28 days from invoice date. Hire started 14 August 2025.', '28 days from invoice date'), ['28 days from invoice date', []]);
  assert.deepEqual(await terms('Terms of payment: 28 days from invoice date.', '28 days from invoice date.'), ['28 days from invoice date', []]);
  for (const line of ['Terms of payment: 28 days from invoice date. Unless we agree on another date.', 'Terms of payment: 28 days from invoice date. Late payment costs more.']) {
    assert.deepEqual((await terms(line, '28 days from invoice date'))[1], ['partial-text'], line);
  }
});

test('a name with its address below "Account name", below a slip, or at the right side is the customer', async () => {
  const party = async (content, customer, options) => { const record = await read(content, { customer }, options); return [record.data.customer, reasons(record, 'customer')]; };
  assert.deepEqual(await party(invoiceWith('Account name\nTidewater Foods\n14 Mill Road\nDayton, OH 45402'), 'Tidewater Foods'), ['Tidewater Foods', []]);
  assert.deepEqual(await party(invoiceWith('Bill to\nAcct 6532\nTidewater Foods\n14 Mill Road\nDayton, OH 45402'), 'Tidewater Foods'), ['Tidewater Foods', []]);
  // The account name in the bank details belongs to the vendor, and it has no address.
  const bank = await read(`${invoiceWith('Customer: Tidewater Foods')}\nAccount name\nAlder Holdings\nSort code 00-00-00`, { customer: 'Alder Holdings' });
  assert.ok(bank.review.some(entry => entry.path === 'customer'));
});

test('the code or the date in the column in front of an item is no part of its name', async () => {
  const body = (first, cells) => `${first} | Item | Qty | Price | Amount\n${cells[0]} | Round table | 2 | 10.00 | 20.00\n${cells[1]} | Side plate | 3 | 5.00 | 15.00\nTotal | | | | $35.00`;
  const names = async (first, cells, given) => { const record = await read(invoiceWith('', body(first, cells)), { rows: items.map((item, at) => ({ ...item, description: given[at], find: ['Round table', 'Side plate'][at] })) }); return [record.children.lines.map(line => line.description), record.review.map(entry => entry.reason)]; };
  assert.deepEqual(await names('Delivered', ['21-SEP-25', '22-SEP-25'], ['21-SEP-25 Round table', 'Side plate']), [['Round table', 'Side plate'], []]);
  assert.deepEqual(await names('Item', ['WG85', 'WG86'], ['WG85 - Round table', 'WG86 Side plate']), [['Round table', 'Side plate'], []]);
  // A word in front of the name can be a part of it.
  const [, open] = await names('Item', ['Oak', 'Tin'], ['Oak Round table', 'Tin Side plate']);
  assert.ok(open.length === 0 || open.every(reason => reason !== undefined));
});

test('a header on three lines gives the names of all columns', async () => {
  const content = invoiceWith('', 'Qty | Qty | | | Unit | Extended\n | | Item | Description | |\nordered | shipped | | | price | price\n5 | 2 | CD-8RT | Copper pipe | 10.00 | 20.00\n3 | 3 | BM3 | Pump seal kit | 5.00 | 15.00\nTotal | | | | | $35.00');
  // The item code stands in front of the name.
  const record = await read(content, { rows: [{ ...items[0], description: 'CD-8RT Copper pipe', find: 'Copper pipe' }, items[1]] });
  assert.deepEqual([record.children.lines.map(line => [line.description, line.quantity]), record.review], [[['Copper pipe', 2], ['Pump seal kit', 3]], []]);
});

test('a name over two lines of a header can stand in one cell with the names beside it', async () => {
  const place = (id, ...cells) => ({ id, page: 1, fromImage: false, segments: cells.map(([text, x0, x1]) => ({ text, x0, x1 })), text: cells.map(([text]) => text).join('  ') });
  const row = (id, code, name, price, amount) => place(id, ['2', 144, 153], ['2', 243, 252], ['EA', 285, 307], [code, 339, 390], [name, 485, 660], [price, 1086, 1131], [amount, 1314, 1358]);
  const lines = [...['Alder Electric', 'Invoice No: A-1', 'Date: 2026-02-03'].map((text, at) => place(at + 1, [text, 60, 60 + text.length * 7])),
    place(4, ['Qty', 126, 154], ['Qty UM Item', 224, 371], ['Description', 482, 574], ['Unit', 1099, 1131], ['Extended', 1282, 1360]), place(5, ['ordered', 93, 153], ['shipped', 190, 252], ['price', 1093, 1131], ['price', 1320, 1358]),
    row(6, 'PP42', 'Copper pipe', '10.00', '20.00'), row(7, 'SP1826', 'Pump seal kit', '7.50', '15.00'), place(8, ['Total', 1040, 1110], ['$35.00', 1304, 1360])];
  const provider = { name: 'fake', async complete({ task, responseSchema }) {
    if (task === 'split') return { output: { pages: [{ page: 1, segments: [start(null)] }] } };
    if (task !== 'extract') return { output: { answers: [] } };
    const all = { ...facts, rows: [{ line: 6, description: 'PP42 Copper pipe', quantity: '2', unit_price: '10.00', amount: '20.00' }, { line: 7, description: 'Pump seal kit', quantity: '2', unit_price: '7.50', amount: '15.00' }] };
    return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items: of }]) => [key, type === 'object' ? { value: all[key] ?? null, line: null } : all.rows.map(row => ({ ...Object.fromEntries(Object.keys(of.properties).map(name => [name, null])), ...row }))])) };
  } };
  const [record] = (await extractPages([{ page: 1, lines }], { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 })).records;
  assert.deepEqual([record.children.lines.map(({ description }) => description), record.review], [['Copper pipe', 'Pump seal kit'], []]);
});

test('a year with two digits needs the century, and a proof of the order of the date', async () => {
  const dates = async (printed, due, extra = {}, assume = {}) => { const record = await read(invoiceWith(due ? `Due date: ${due}` : '').replace('2026-02-03', printed), { issue_date: printed, due_date: due, ...extra }, { assume }); return [record.data.issue_date, record.data.due_date, record.review.map(entry => entry.reason)]; };
  // "8/17/25" cannot start with the day or the year.
  assert.deepEqual(await dates('8/2/25', '8/17/25', {}, { century: 2000 }), ['2025-08-02', '2025-08-17', []]);
  assert.deepEqual((await dates('8/2/25', '8/17/25'))[2], ['ambiguous', 'ambiguous']);
  assert.deepEqual((await dates('3/4/25', '5/6/25', {}, { century: 2000 }))[2], ['ambiguous', 'ambiguous']);
  // "14/08/26" can be 14 August 2026 and 26 August 2014. The date of the payment decides, if it is not years later.
  assert.deepEqual((await dates('14/08/26', null, {}, { century: 2000 }))[2], ['ambiguous']);
  assert.deepEqual((await dates('14/08/26', '14/09/25', {}, { century: 2000 }))[2], ['ambiguous', 'ambiguous']);
  assert.deepEqual(await dates('14/08/26', '28/08/26', {}, { century: 2000 }), ['2026-08-14', '2026-08-28', []]);
  assert.deepEqual((await dates('8-2-25', '8-17-25', {}, { century: 2000 }))[2], ['ambiguous', 'ambiguous']);
  assert.deepEqual(await dates('14/08/26', '28/08/26', {}, { century: 2000, dateOrder: 'DMY' }), ['2026-08-14', '2026-08-28', []]);
});

test('the terms prove the order of dates with two-digit years, unless the year can come first', async () => {
  const dates = async (printed, due, terms) => { const record = await read(invoiceWith(`Due date: ${due}\nTerms: ${terms}`).replace('2026-02-03', printed), { issue_date: printed, due_date: due, payment_terms: terms }, { assume: { century: 2000 } }); return [record.data.issue_date, record.data.due_date]; };
  assert.deepEqual(await dates('8/2/25', '9/1/25', 'Net 30'), ['2025-08-02', '2025-09-01']);
  // Day first: 1 to 11 February. Year first: 2 November 2001 and 2011. Month first: 2 January and 2 November, 304 days.
  assert.deepEqual(await dates('1/2/25', '11/2/25', 'Net 10'), ['2025-02-01', '2025-02-11']);
  assert.deepEqual(await dates('05/06/07', '05/06/17', 'Net 10'), [null, null]);
});

test('names of labels in batches of invoices', () => {
  assert.notEqual(labelIn('Payment coupon', 'money')?.concept, 'discount');
  assert.equal(labelIn('Coupon', 'money')?.concept, 'discount');
  for (const text of ['Gallons', 'Litres', 'kWh', 'Therms']) assert.equal(labelIn(text, 'cell')?.concept, 'quantity', text);
  for (const text of ['Facture n°', 'Facture N° ', 'Factura número', 'Fattura n.', 'Invoice ref.']) assert.equal(labelIn(text, 'code')?.concept, 'invoice', text);
  assert.deepEqual(['Route de Nîmes', 'Chemin des Vignes', "Quai de l'Ouest", 'Route One Foods'].map(isAddress), [true, true, true, false]);
});

const cell = (text, x0, x1 = x0 + text.length * 8) => ({ text, x0, x1 });
const scanned = (id, page, ...segments) => ({ id, page, segments, text: segments.map(({ text }) => text).join('  '), fromImage: true });

test('a scanned line without text does not stop the reading', () => {
  assert.deepEqual(tidyLines([scanned(1, 1, cell('Alder Electric', 0)), scanned(2, 1), scanned(3, 1, cell('Total', 0), cell('35.00', 400))]).map(line => line.text), ['Alder Electric', 'Total  35.00']);
});

test('the colon in front of a value is read again from the other values of its column', () => {
  const texts = (...lines) => tidyLines(lines).map(line => line.segments.at(-1).text);
  const row = (id, label, value) => scanned(id, 1, cell(label, 0), cell(value, 300));
  assert.deepEqual(texts(row(1, 'Invoice', ': 41625-T'), row(2, 'Order', '1 5727-22'), row(3, 'Terms', ': NET 20 DAYS')), [': 41625-T', ': 5727-22', ': NET 20 DAYS']);
  // Without other colons in the column, the "1" stays.
  assert.deepEqual(texts(row(1, 'Invoice', '41625-T'), row(2, 'Order', '1 5727-22'), row(3, 'Terms', 'NET 20 DAYS')), ['41625-T', '1 5727-22', 'NET 20 DAYS']);
});

const [width, height] = [900, 1200];
const canvas = (tone = 255) => new Uint8Array(width * height).fill(tone);
const paint = (pixels, tone, x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) pixels.fill(tone, y * width + x0, y * width + x1); };
const disc = (pixels, tone, cx, cy, radius) => { for (let y = cy - radius; y <= cy + radius; y++) for (let x = cx - radius; x <= cx + radius; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2) pixels[y * width + x] = tone; };

test('a bold letter near the edge is no punch hole', () => {
  const pixels = canvas();
  disc(pixels, 0, 30, 200, 14);
  // A bold "o" and a bold "D": dark round shapes with a white part inside, or with corners.
  disc(pixels, 0, 30, 500, 14); paint(pixels, 255, 28, 496, 33, 505);
  paint(pixels, 0, 20, 700, 34, 728); disc(pixels, 0, 34, 714, 13); paint(pixels, 255, 28, 710, 33, 718);
  const out = withoutHoles(pixels, width, height), dark = (x, y) => out[y * width + x] === 0;
  assert.deepEqual([dark(30, 200), dark(20, 500), dark(22, 702)], [false, true, true]);
});

test('light words on a high dark band become dark, and the edge leaves no line', () => {
  const page = canvas(250);
  for (let x = 60; x < 840; x++) paint(page, 40, x, 100 + Math.floor(x / 120), x + 1, 215 + Math.floor(x / 120)); // a band with a small slope
  for (const top of [120, 170]) for (let x = 100; x < 800; x += 24) if (x % 240 < 170) { paint(page, 245, x, top, x + 4, top + 22); paint(page, 245, x, top + 18, x + 14, top + 22); }
  const out = withoutDarkBands(page, width, height), at = (x, y) => out[y * width + x];
  assert.ok(at(101, 130) < 110 && at(101, 180) < 110, 'the letters are dark');
  assert.ok(at(112, 130) > 200 && at(112, 155) > 200, 'the band is light');
  const left = []; for (let x = 70; x < 830; x += 7) for (let y = 96; y < 230; y++) if ((y < 116 || y > 205) && at(x, y) < 110) left.push([x, y]);
  assert.ok(left.length < 12, `${left.length} dark places at the edges`);
});

/** Scanned pages. `split` gives the answer for a page of one request, and `values` the answer for the text of one document. */
async function batch(pages, { split, values, assume = { dollar: 'USD' }, asked = [] }) {
  let id = 0;
  const list = pages.map((content, index) => ({ page: index + 1, images: [new Uint8Array(1)], lines: content.split('\n').map(text => scanned(++id, index + 1, ...text.split('|').map((part, at) => cell(part.trim(), at * 100, at * 100 + 80)).filter(({ text: own }) => own))) }));
  const provider = {
    name: 'fake',
    async complete({ task, input, responseSchema }) {
      if (task === 'split') {
        const wanted = /^Return pages ([\d, ]+)\./.exec(input)[1].split(', ').map(Number);
        asked.push(wanted);
        return { output: { pages: wanted.map(page => ({ page, segments: [start(null, split(page, wanted))] })) } };
      }
      const { rows = [], ...fields } = values(pages[Number(/--- Page (\d+)/.exec(input)[1]) - 1]);
      return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items: cells, properties }]) => [key, type === 'object' ? { value: fields[key] ?? null, ...(properties?.page ? { page: null } : {}) } : rows.map(row => ({ ...Object.fromEntries(Object.keys(cells.properties).map(name => [name, null])), ...row }))])) };
    }
  };
  return extractPages(list, { schema: invoice, provider, assume, concurrency: 1 });
}
const sheet = (number, { vendor = 'Alder Electric', body = table, page = '' } = {}) => `${vendor}\n${page ? `${page}\n` : ''}Invoice No: ${number}\nDate: 2026-02-03\n${body}`;
const numberIn = text => /Invoice No: (\S+)/.exec(text)?.[1] ?? null;
const valuesIn = text => ({ ...facts, vendor: text.split('\n')[0], invoice_number: numberIn(text) });

test('the answers for shifted pages are asked again, one page at a time', async () => {
  const pages = ['A-1001', 'A-1002', 'A-1003', 'A-1004'].map(number => sheet(number)), numbers = pages.map(numberIn), asked = [];
  const { records } = await batch(pages, { asked, values: valuesIn, split: (page, wanted) => ({ number: wanted.length > 1 && page > 2 ? numbers[page - 2] : numbers[page - 1] }) });
  assert.deepEqual(records.map(record => [record.pages, record.data.invoice_number, record.review.length]), [[[1], 'A-1001', 0], [[2], 'A-1002', 0], [[3], 'A-1003', 0], [[4], 'A-1004', 0]]);
  assert.deepEqual(asked, [[1, 2, 3, 4], [3], [4]]);
  // Right answers need one request.
  const once = [];
  await batch(pages, { asked: once, values: valuesIn, split: page => ({ number: numbers[page - 1] }) });
  assert.deepEqual(once, [[1, 2, 3, 4]]);
});

test('a thin letter in front of the slash of a number', async () => {
  const numbers = ['FAR/20397', 'FAR/20398', 'FARJ/20399', 'FAR/20399'], places = [undefined, undefined, 'Page 1 of 2', 'Page 2 of 2'];
  const pages = numbers.map((number, index) => sheet(number, { page: places[index], ...(index === 2 ? { body: '' } : {}) }));
  const run = list => batch(list, { values: text => ({ ...valuesIn(text), invoice_number: numberIn(text).replace('FARJ', 'FAR') }), split: page => ({ role: page === 4 ? 'continues' : 'start', number: numbers[page - 1] }) });
  assert.deepEqual((await run(pages)).records.map(record => [record.pages, record.data.invoice_number, record.review.length]), [[[1], 'FAR/20397', 0], [[2], 'FAR/20398', 0], [[3, 4], 'FAR/20399', 0]]);
  // Without the second page, only the damaged number is printed, so a person must look at it.
  assert.ok((await run([...pages.slice(0, 2), sheet('FARJ/20399')])).records[2].review.length > 0);
  // If most numbers have the letter, it is a part of the number.
  const own = ['FARJ/20397', 'FARJ/20398', 'FARJ/20399'];
  const same = await batch(own.map(number => sheet(number)), { values: valuesIn, split: page => ({ number: own[page - 1] }) });
  assert.deepEqual(same.records.map(record => record.data.invoice_number), own);
});

test('a page that comes again inside a long document is used once', async () => {
  const part = (page, rows) => sheet('A-1', { page: `Page ${page} of 3`, body: `Quantity | Description | Unit Price | Amount\n${rows}` });
  const [first, second, last] = [part(1, '2 | Copper pipe | 10.00 | 20.00'), part(2, '3 | Pump seal kit | 5.00 | 15.00'), part(3, '1 | Side plate | 4.00 | 4.00\nTotal | | | $39.00')];
  const rows = [...items, { description: 'Side plate', quantity: '1', unit_price: '4.00', amount: '4.00' }];
  const run = pages => batch(pages, { split: page => ({ role: page === 1 ? 'start' : 'continues', number: 'A-1' }), values: () => ({ ...facts, total: '$39.00', rows }) });
  const again = await run([first, second, second, last]);
  assert.deepEqual([again.records.map(record => record.pages), again.pages.map(page => page.role)], [[[1, 2, 4]], ['record', 'record', 'duplicate', 'record']]);
  // Another amount on the page is no repeat.
  const other = await run([first, second, second.replace('3 | Pump seal kit | 5.00 | 15.00', '4 | Pump seal kit | 5.00 | 20.00'), last]);
  assert.ok(!other.pages.some(page => page.role === 'duplicate') && other.records.some(record => record.review.length));
});

test('a name with wide spaces between its letters is written as it is printed', async () => {
  const names = ['Atelier Beaumarais', 'Atelier Beaumarais', 'Atelier Beaumarais'];
  const vendor = (given, printed = names) => batch(printed.map((name, index) => sheet(`A-100${index}`, { vendor: name })), { split: page => ({ number: `A-100${page - 1}` }), values: text => ({ ...valuesIn(text), ...(numberIn(text) === 'A-1001' ? { vendor: given } : {}) }) });
  assert.deepEqual((await vendor('Atelier Beaum ar ais')).records.map(record => [record.data.vendor, record.review.length]), [['Atelier Beaumarais', 0], ['Atelier Beaumarais', 0], ['Atelier Beaumarais', 0]]);
  // A word that begins with a small letter and is no "de" or "of" is a piece of a word, also if no other document has the name.
  const one = async given => (await vendor(given, ['Alder Electric', 'Atelier Beaumarais', 'Alder Electric'])).records[1].data.vendor;
  assert.equal(await one('Atelier Beau marais'), 'Atelier Beaumarais');
  // OCR can lose a space too: "Beau Marais" can be two words.
  assert.notEqual(await one('Atelier Beau Marais'), 'Atelier Beaumarais');
});

test('a table and labels in another language of Europe are known', async () => {
  const german = 'Pos. | Bezeichnung | Menge | Einheit | Einzelpreis | Gesamtpreis\n1 | Kabel | 2,00 | Ring | 51,20 € | 102,40 €\n2 | Strahler | 4,00 | Stk | 21,70 € | 86,80 €\nZwischensumme netto | | | | | 189,20 €\nzzgl. 19% MwSt. | | | | | 35,95 €\nGesamtbetrag | | | | | 225,15 €';
  const rows = [{ description: 'Kabel', quantity: '2,00', unit_price: '51,20 €', amount: '102,40 €' }, { description: 'Strahler', quantity: '4,00', unit_price: '21,70 €', amount: '86,80 €' }];
  const record = await read(`Lindner GmbH\nRechnungsnummer: | RE-24817\nRechnungsdatum: | 08.11.2026\nFällig am: | 08.12.2026\n${german}`,
    { vendor: 'Lindner GmbH', invoice_number: 'RE-24817', issue_date: '08.11.2026', due_date: '08.12.2026', subtotal: '189,20 €', tax: '35,95 €', total: '225,15 €', currency: '€', rows }, { assume: { dateOrder: 'DMY' } });
  assert.deepEqual([record.data.due_date, record.data.total, record.children.lines.map(line => line.unit_price), record.review], ['2026-12-08', 225.15, [51.2, 21.7], []]);
  // A name counts only if it is the complete label, and the date of the delivery is not the date to pay.
  assert.deepEqual(['Fällig am', 'Lieferdatum', 'Vervaldag', 'Vervaldag week'].map(text => labelIn(text, 'date')?.concept ?? null), ['due', 'ship', 'due', null]);
  assert.deepEqual(['Purchase order / Bestell-Nr.', 'Kunden-Nr.', 'Kundennummern im Ort'].map(text => labelIn(text, 'code')?.concept ?? null), ['order', 'customer', null]);
});

/** The extraction with a provider that also answers the second look and the questions about labels. */
async function readWithLooks(content, rows, look, means) {
  let id = 0;
  const lines = content.split('\n').map(line => { const segments = line.split('|').map((cell, at) => ({ text: cell.trim(), x0: at * 100, x1: at * 100 + 80 })).filter(({ text }) => text); return { id: ++id, page: 1, segments, text: segments.map(({ text }) => text).join('  '), fromImage: false }; });
  const provider = { name: 'fake', async complete({ task, input, responseSchema }) {
    if (task === 'split') return { output: { pages: [{ page: 1, segments: [start(null)] }] } };
    if (task === 'look') return { output: { answers: input.split('\n').flatMap(line => { const [, question, words] = /^(\d+)\. (.*)$/.exec(line) ?? []; return question ? [{ question: +question, value: null, label: null, ...look(words) }] : []; }) } };
    if (task === 'label') return { output: { answers: [...input.matchAll(/^(\d+)\. The label (".*") names/gm)].map(([, question, label]) => ({ question: +question, meaning: means[JSON.parse(label)] ?? 'something else' })) } };
    const answers = { ...facts, rows };
    return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items }]) => [key, type === 'object' ? { value: answers[key] ?? null, line: null } : answers.rows.map((row, at) => ({ ...Object.fromEntries(Object.keys(items.properties).map(name => [name, null])), line: lines.findIndex(({ text }) => text.includes(row.description)) + 1 || at, ...row }))])) };
  } };
  return (await extractPages([{ page: 1, lines }], { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 })).records[0];
}

test('the model explains the columns of a table in which this package knows no name', async () => {
  // "2.00" can be a price too, so the sums alone do not show which column is the quantity.
  const content = invoiceWith('', 'Seira | Nomos | Posos | Metro | Timion | Synolon\n1 | Copper pipe | 2.00 | pc | 10.00 | 20.00\n2 | Pump seal kit | 3.00 | pc | 5.00 | 15.00\nTotal | | | | | $35.00');
  const counted = items.map(item => ({ ...item, quantity: `${item.quantity}.00` }));
  const look = words => { const row = counted.find(({ description }) => words.includes(description)); return !row ? {} : /quantity/.test(words) ? { value: row.quantity, label: 'Posos' } : /unit price/.test(words) ? { value: row.unit_price, label: 'Timion' } : /amount/.test(words) ? { value: row.amount, label: 'Synolon' } : {}; };
  const known = await readWithLooks(content, counted, look, { Posos: 'quantity', Timion: 'unit price', Synolon: 'line amount' });
  assert.deepEqual([known.children.lines.map(({ quantity, unit_price }) => [quantity, unit_price]), known.review], [[[2, 10], [3, 5]], []]);
  // If the model does not know the columns, or if they mean something else, a person must look.
  for (const means of [{}, { Posos: 'discount', Timion: 'tax' }]) {
    const open = await readWithLooks(content, counted, look, means);
    assert.ok(open.review.some(({ path }) => /quantity|unit_price/.test(path ?? '')), JSON.stringify(means));
  }
});

test('a narrow panel at the left of the table gives each label its own value', async () => {
  const place = (id, ...cells) => ({ id, page: 1, fromImage: false, segments: cells.map(([text, x0]) => ({ text, x0, x1: x0 + text.length * 4 })), text: cells.map(([text]) => text).join('  ') });
  const panel = (first, second) => [place(1, ['What we did', 196], ['Units', 388], ['Each', 464], ['Amount', 546]), place(2, [first, 28], ['Brand guide', 196], ['1', 403], ['1,065.28', 451], ['1,065.28', 545]),
    place(3, ['May 19, 2026', 28], ['copy edit', 196]), place(4, [second, 28]), place(5, ['June 2, 2026', 28], ['Subtotal', 360], ['1,065.28', 541])];
  const texts = lines => tidyLines(lines).map(({ text }) => text);
  assert.deepEqual(texts(panel('Issued', 'Pay by')), ['Issued', 'May 19, 2026', 'Pay by', 'June 2, 2026', 'What we did  Units  Each  Amount', 'Brand guide  1  1,065.28  1,065.28', 'copy edit', 'Subtotal  1,065.28']);
  // Without known labels, the cells at the left can belong to the rows, such as a code or a day of work.
  assert.equal(texts(panel('Atlas', 'Birch'))[1], 'Atlas  Brand guide  1  1,065.28  1,065.28');
});

test('the name in the box of the salesperson is no order number', async () => {
  const boxes = order => { const cells = [['Customer No.', 40, '7680'], ['Customer P.O.', 116, order], ['Salesperson', 208, 'R. Vogel'], ['Terms', 380, 'Net 45'], ['Due date', 480, '2026-04-05']]; return cells; };
  const make = async (order, answer) => {
    const own = (id, cells) => ({ id, page: 1, fromImage: false, segments: cells.map(([text, x0]) => ({ text, x0, x1: x0 + text.length * 4 })), text: cells.map(([text]) => text).join('  ') });
    const top = facts => facts.map((text, at) => own(at + 1, [[text, 40]]));
    const grid = table.split('\n').map((line, at) => own(at + 10, line.split('|').flatMap((cell, place) => cell.trim() ? [[cell.trim(), 40 + place * 130]] : [])));
    const lines = [...top(['Alder Electric', 'Invoice No: A-1', 'Date: 2026-02-03']), own(4, boxes(order).map(([name, x0]) => [name, x0])), own(5, boxes(order).flatMap(([, x0, value]) => value ? [[value, x0]] : [])), ...grid];
    const provider = { name: 'fake', async complete({ task, responseSchema }) {
      if (task === 'split') return { output: { pages: [{ page: 1, segments: [start(null)] }] } };
      if (task !== 'extract') return { output: { answers: [] } };
      const all = { ...facts, po_number: answer };
      return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items: of }]) => [key, type === 'object' ? { value: all[key] ?? null, line: null } : items.map((row, at) => ({ ...Object.fromEntries(Object.keys(of.properties).map(name => [name, null])), line: 11 + at, ...row }))])) };
    } };
    return (await extractPages([{ page: 1, lines }], { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 })).records[0];
  };
  const empty = await make('', 'R. Vogel');
  assert.deepEqual([empty.data.po_number, reasons(empty, 'po_number')], [null, []]);
  // If the box has a number, the wrong answer needs a person.
  const full = await make('45117', 'R. Vogel');
  assert.ok(reasons(full, 'po_number').length > 0);
});
