// Invoices on scanned pages: what OCR misreads, what can be corrected with a proof, and what must stay in the review.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { extractPages } from '../dist/documents/extract.js';
import { joinReadings, visualLines, wantedWords, withParts } from '../dist/documents/reading.js';
import { blocksOf, partsOfImage, withoutDarkBands, withoutHoles, withoutRules, withoutShade, withoutShadow, withoutStreaks } from '../dist/documents/scan-image.js';
import { askAgain, boxesOf } from '../dist/documents/second-look.js';
import { labelIn } from '../dist/documents/labels.js';
import { labelWithDigits, misreadColumn, misreadLabel } from '../dist/documents/label-names.js';
import { hasSameForm } from '../dist/documents/lookalike.js';
import { isPlace, isReturnAddress } from '../dist/documents/parties.js';
import { tableHeader } from '../dist/documents/table-header.js';
import { tidyLines } from '../dist/documents/tidy.js';
import { extract, invoice, only as record, reasons, start } from './record-helpers.js';

const only = (content, answer) => record(content, answer, { assume: { dollar: 'USD' } });

/** Columns are separated by " | ". A cell that ends in "~" goes on below the next column. */
const lineOf = (content, id, page) => {
  const segments = content.split('|').map((item, at) => ({ text: item.replace('~', '').trim(), x0: at * 100 + (item.includes('~') ? 60 : 0), x1: at * 100 + (item.includes('~') ? 180 : 80) })).filter(item => item.text);
  return { id, page, segments, text: segments.map(item => item.text).join('  '), fromImage: true };
};
/** What the model answers about labels that the package does not know. */
const MEANT = { Cartage: 'delivery charge', Haulage: 'delivery charge', Handling: 'delivery charge', 'Kindly remit': 'due date', Howmany: 'quantity', Invoicee: 'customer', 'Booked For': 'customer', 'Funds Wanted': 'due date' };
const meantBy = (input, means = label => MEANT[label.replace(/\W+$/, '')]) => ({ output: { answers: [...input.matchAll(/^(\d+)\. The label (".*") names/gm)].map(([, question, label]) => ({ question: +question, meaning: means(JSON.parse(label)) ?? 'something else' })) } });
/** Extracts from scanned pages. `pages` has the OCR lines, `numbers` the number that the split call returns for each page, and `answers` one entry for each record.
 * `look` answers a question of the second look, and `requests` receives these requests. `readings` receives the instructions of the readings of a whole document. */
async function scan(pages, answers, { numbers = [], roles = [], slip, second, parts, look, means, requests = [], readings = [], schema = invoice } = {}) {
  let id = 0, next = 0;
  const list = pages.map((content, index) => ({
    page: index + 1, images: [new Uint8Array(1)], lines: content.trim().split('\n').map(line => lineOf(line, ++id, index + 1)),
    ...(second ? { words: [wordsOf(content)], reread: async () => [wordsOf(second[index])] } : {}),
    ...(parts ? { readParts: async (image, open) => parts[index].filter(part => open(part)) } : {}),
    ...(look ? { images: [blanks[index] ?? blank], words: [wordsOf(content)] } : {})
  }));
  const provider = {
    name: 'fake',
    async complete({ task, input, instructions, images, responseSchema }) {
      if (task === 'look') { requests.push({ input, instructions, images }); return { output: { answers: input.split('\n').filter(line => /^\d+\. Image/.test(line)).map((line, index) => ({ question: index + 1, value: null, label: null, ...look?.(line) })) } }; }
      if (task === 'label') { requests.push({ input, instructions }); return meantBy(input, means); }
      if (task === 'split') return { output: { pages: list.map(({ page }, index) => ({ page, segments: [start(null, { role: roles[index] ?? 'start', number: numbers[index] ?? null }), ...(slip ? [slip] : [])] })) } };
      readings.push(instructions);
      const { rows = [], ...fields } = [answers].flat()[next++];
      return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items, properties }]) => [key, type === 'object' ? { value: fields[key] ?? null, ...(properties?.page ? { page: null } : {}) } : rows.map(row => ({ ...Object.fromEntries(Object.keys(items.properties).map(name => [name, null])), ...row }))])) };
    }
  };
  return (await extractPages(list, { schema, provider, assume: { dollar: 'USD' }, concurrency: 1 })).records;
}
const blankOf = async height => new Uint8Array(await sharp({ create: { width: 800, height, channels: 3, background: '#ffffff' } }).png().toBuffer());
const blanks = await Promise.all([600, 610].map(blankOf));
const [blank] = blanks;
/** The words of OCR lines, with the positions that `lineOf` gives to the columns. */
const wordsOf = content => content.trim().split('\n').map((line, row) => ({ words: line.split('|').flatMap((cell, at) => cell.trim().split(' ').filter(Boolean).map((text, word) => ({ text, x0: at * 100 + word * 14, x1: at * 100 + word * 14 + 10, y0: row * 20, y1: row * 20 + 10, confidence: 80 }))) }));

const table = `Quantity | Description | Unit Price | Amount
2 | Copper pipe | 10.00 | 20.00
3 | Pump seal kit | 5.00 | 15.00
Subtotal | | | 35.00
Tax | | | 3.50
Total | | | $38.50`;
const head = 'Alder Electric\nInvoice No: A-1\nDate: 2026-02-03';
const rows = [{ quantity: '2', description: 'Copper pipe', unit_price: '10.00', amount: '20.00' }, { quantity: '3', description: 'Pump seal kit', unit_price: '5.00', amount: '15.00' }];
const facts = { vendor: 'Alder Electric', invoice_number: 'A-1', issue_date: '2026-02-03', subtotal: '35.00', tax: '3.50', total: '$38.50', currency: '$', rows };
const one = async (content, answer = facts, options = {}) => (await scan([content], [answer], { numbers: [answer.invoice_number], ...options }))[0];

test('a clean scan is ready', async () => {
  const record = await one(`${head}\n${table}`);
  assert.deepEqual(record.review, []);
  assert.equal(record.data.total, 38.5);
});

test('a letter that OCR reads as a digit is corrected, if two answers of the model agree', async () => {
  for (const [number, ocr] of [['I316869', '1316869'], ['SI/0000689', 'S1/0000689'], ['PO-48308', 'P0-48308']]) {
    const page = `${head.replace('A-1', ocr)}\n${table}`;
    const record = await one(page, { ...facts, invoice_number: number });
    assert.deepEqual([record.data.invoice_number, reasons(record, 'invoice_number'), reasons(record, null)], [number, [], []], number);
    const alone = await one(page, { ...facts, invoice_number: number }, { numbers: [ocr] });
    assert.ok(alone.review.length > 0, `${number}: the two answers differ`);
  }
});

test('a different digit in a number stays in the review', async () => {
  for (const [number, ocr] of [['I316869', '1316889'], ['A-1501', 'A-1507'], ['1316869', 'I316869'], ['INV-10B', 'INV-108']]) {
    const record = await one(`${head.replace('A-1', ocr)}\n${table}`, { ...facts, invoice_number: number });
    assert.ok(record.review.some(entry => entry.path === 'invoice_number' || entry.path === null), `${number} against ${ocr}`);
  }
});

test('two of three readings settle the number', async () => {
  const page = `${head.replace('A-1', 'S1/0000697')}\n${table}`;
  const record = await one(page, { ...facts, invoice_number: 'SI/000697' }, { numbers: ['SI/0000697'] });
  assert.deepEqual([record.data.invoice_number, record.review], ['SI/0000697', []]);
  const apart = await one(page, { ...facts, invoice_number: 'SI/000697' }, { numbers: ['SI/0000692'] });
  assert.ok(apart.review.length > 0);
});

test('a digit behind the title is not a second number', async () => {
  const page = `Invoice\n${head.replace('A-1', 'A-1501')}\n${table}`;
  const record = await one(page.replace('Invoice', 'Invoice 7'), { ...facts, invoice_number: 'A-1501' }, { second: [page] });
  assert.deepEqual(record.review, []);
});

test('a number keeps its printed form if the model adds a space', async () => {
  const record = await one(`${head.replace('A-1', 'CL-0040301')}\nPO Number: PO-57172\n${table}`, { ...facts, invoice_number: 'CL -0040301', po_number: 'PO-57 172' });
  assert.deepEqual([record.data.invoice_number, record.data.po_number], ['CL-0040301', 'PO-57172']);
});

test('the arithmetic of a row corrects a misread number, and nothing else does', async () => {
  const wrong = await one(`${head}\n${table.replace('10.00 | 20.00', '10.00 | 2000')}`);
  assert.deepEqual([wrong.children.lines[0].amount, reasons(wrong, 'lines[0].amount')], [20, []]);
  const lost = await one(`${head}\n${table.replace('10.00 | 20.00', '1000 | 2000')}`);
  assert.deepEqual([lost.children.lines[0].unit_price, lost.children.lines[0].amount], [10, 20]);
  // The price and the amount are the same number, and OCR misread one of them.
  const page = `${head}\nQuantity | Description | Unit Price | Amount\n1 | Copper pipe | 1,944.30 | 1.944.30\nTotal | | | $1,944.30`;
  const same = await one(page, { ...facts, subtotal: null, tax: null, total: '$1,944.30', rows: [{ quantity: '1', description: 'Copper pipe', unit_price: '1,944.30', amount: '1,944.30' }] });
  assert.deepEqual([same.children.lines[0].amount, same.review], [1944.3, []]);
  // Two times 10.00 is not 28.00, so nothing shows which reading is right.
  const doubt = await one(`${head}\n${table}`, { ...facts, rows: [{ ...rows[0], amount: '28.00' }, rows[1]] });
  assert.deepEqual([doubt.children.lines[0].amount, doubt.ready], [null, false]);
});

test('the sum of a document corrects one misread total, and two misread totals stay in the review', async () => {
  const fixed = await one(`${head}\n${table.replace('| 3.50', '| 3.90')}`);
  assert.deepEqual([fixed.data.tax, reasons(fixed, 'tax')], [3.5, []]);
  const two = await one(`${head}\n${table.replace('| 3.50', '| 3.90').replace('$38.50', '$33.50')}`);
  assert.equal(two.data.total, null);
  assert.equal(two.data.tax, null);
});

test('dirt in front of a number does not change it', async () => {
  const dash = await one(`${head}\n${table.replace('Subtotal | | | 35.00', 'Subtotal - 35.00')}`);
  assert.deepEqual([dash.data.subtotal, dash.review], [35, []]);
  const spot = await one(`${head}\n${table}`, { ...facts, rows: [{ ...rows[0], quantity: '.2' }, rows[1]] });
  assert.deepEqual([spot.children.lines[0].quantity, spot.review], [2, []]);
});

test('a number with the separators of another country keeps the printed form', async () => {
  const record = await one(`${head}\n${table.replaceAll('5.00 | 15.00', '1,005.00 | 3,015.00').replace('| 35.00', '| 3,035.00').replace('$38.50', '$3,038.50')}`, { ...facts, subtotal: '3.035,00', total: '$3,038.50', rows: [rows[0], { ...rows[1], unit_price: '1,005.00', amount: '3.015,00' }] });
  assert.deepEqual([record.data.subtotal, record.children.lines[1].amount, record.review], [3035, 3015, []]);
});

test('separators that OCR confuses are corrected if all digits are the same', async () => {
  const record = await one(`${head}\n${table.replace('| 35.00', '| 35,00')}`);
  assert.deepEqual([record.data.subtotal, reasons(record, 'subtotal')], [35, []]);
});

test('a narrow space between thousands can be missing on a scan', async () => {
  const page = `${head}\nQuantity | Description | Unit Price | Amount\n5 | Copper pipe | 249.60 | 1248.00\nTotal | | | $1248.00`;
  const record = await one(page, { vendor: 'Alder Electric', invoice_number: 'A-1', issue_date: '2026-02-03', total: '$1 248.00', rows: [{ quantity: '5', description: 'Copper pipe', unit_price: '249.60', amount: '1 248.00' }] });
  assert.deepEqual([record.children.lines[0].amount, record.data.total], [1248, 1248]);
});

test('OCR forms of a page count join the pages of a document', async () => {
  const last = `Alder Electric | Invoice No: A-1\nTotal | | | $38.50`;
  for (const [first, second] of [['Page 1 of 2', 'Page 20f 2'], ['lof2', '20f2'], ['10of2', '2 0f 2'], ['1of2', '2of2']]) {
    const records = await scan([`${head}\n${table.split('\n').slice(0, 3).join('\n')}\n${first}`, `${last}\n${second}`], [{ ...facts, subtotal: null, tax: null }], { numbers: ['A-1', 'A-1'], roles: ['start', 'continues'] });
    assert.equal(records.length, 1, `${first}, ${second}`);
    assert.deepEqual(reasons(records[0], null), [], `${first}, ${second}`);
  }
});

test('one number in two OCR forms is one document', async () => {
  const records = await scan([`${head.replace('A-1', '1316869')}\n${table.split('\n').slice(0, 3).join('\n')}\nPage 1 of 2`, `Alder Electric | Invoice No: I316869\nTotal | | | $38.50\nPage 2 of 2`],
    [{ ...facts, invoice_number: 'I316869', subtotal: null, tax: null }], { numbers: ['I316869', 'I316869'], roles: ['start', 'continues'] });
  assert.equal(records.length, 1);
  assert.deepEqual([records[0].data.invoice_number, reasons(records[0], null)], ['I316869', []]);
});

test('a second reading gives the words that the first one lost', async () => {
  const page = `${head}\n${table.split('\n').slice(0, 3).join('\n')}\nTotal | | | $35.00`;
  const answer = { ...facts, subtotal: null, tax: null, total: '$35.00' };
  const broken = page.replace('$35.00', '$3#.0O');
  assert.equal((await one(broken, answer)).ready, false);
  const record = await one(broken, answer, { second: [page] });
  assert.deepEqual([record.data.total, record.review], [35, []]);
  // Both readings show another amount, so the answer of the model is not used.
  const other = page.replace('$35.00', '$85.00');
  assert.equal((await one(other, answer, { second: [other] })).data.total, null);
});

test('two readings are joined word by word', () => {
  const word = (text, x0, confidence = 90, y0 = 0) => ({ text, x0, x1: x0 + 40, y0, y1: y0 + 10, confidence });
  const text = (first, second, wanted = []) => joinReadings([{ words: first }], [{ words: second }], wantedWords(wanted)).map(line => line.segments.map(item => item.text).join(' | '));
  assert.deepEqual(text([word('Tota1', 0, 60), word('38.50', 200)], [word('Total', 1, 90), word('38.S0', 199, 40)]), ['Total | 38.50']);
  assert.deepEqual(text([word('38.80', 0, 95)], [word('38.50', 0, 60)], ['38.50']), ['38.50']);
  assert.deepEqual(text([word('Tax', 0)], [word('Tax', 0), word('3.50', 200, 90)]), ['Tax | 3.50']);
  // Only the first reading has the sign.
  assert.deepEqual(text([word('10', 0), word('~~', 60, 20), word('Pipe', 200)], [word('10', 0), word('Pipe', 200)]), ['10 | Pipe']);
  assert.deepEqual(text([word('-', 0, 20), word('45.00', 60)], [word('45.00', 60)]), ['- | 45.00']);
  // Only the second reading has these words. The parts of a ruled line have a low confidence.
  assert.deepEqual(text([word('Date', 0)], [word('Date', 0), word('0020', 200, 60)]), ['Date']);
  assert.deepEqual(text([word('Date', 0)], [word('Date', 0), word('45,00', 200, 60)], ['45.00']), ['Date | 45,00']);
  assert.deepEqual(joinReadings([{ words: [word('Tax', 0)] }], [{ words: [word('Tax', 0)] }, { words: [word('Total', 0, 90, 40)] }], wantedWords([])).map(line => line.segments[0].text), ['Tax', 'Total']);
});

test('spots on the page are not words', () => {
  const word = (text, x0, width, height) => ({ text, x0, x1: x0 + width, y0: 10 - height, y1: 10, confidence: 30 });
  const lines = visualLines([{ words: [word('i', 0, 1, 1), word('Item', 40, 40, 10), word('Total', 200, 50, 10), word('¢', 300, 1, 1)] }]);
  assert.deepEqual(lines[0].map(item => item.text), ['Item', 'Total']);
  // A dash is a sign, and it can stand in its own column.
  assert.deepEqual(visualLines([{ words: [word('-', 100, 5, 1), word('45.00', 140, 50, 10)] }])[0].map(item => item.text), ['-', '45.00']);
});

test('ruled lines are removed from the image, and letters and dark areas stay', () => {
  const [width, height] = [600, 200];
  const pixels = new Uint8Array(width * height).fill(255);
  const paint = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) pixels.fill(0, y * width + x0, y * width + x1); };
  paint(10, 20, 590, 23); // a line under a header
  paint(300, 40, 302, 190); // a line between two columns
  paint(50, 60, 53, 80); // a stroke of a letter
  paint(100, 60, 125, 63); // a dash
  paint(400, 100, 590, 180); // a dark area
  const out = withoutRules(pixels, width, height);
  const dark = (x, y) => out[y * width + x] === 0;
  assert.deepEqual([dark(100, 21), dark(301, 100), dark(51, 70), dark(110, 61), dark(500, 140)], [false, false, true, true, true]);
});

test('a company name with the word freight is not a lost amount', async () => {
  const answer = { ...facts, vendor: 'Stonemill Freight' };
  assert.deepEqual(reasons(await one(`${head.replace('Alder Electric', 'Stonemill Freight')}\n${table}`, answer), 'shipping'), []);
  // The label of a lost amount is still found.
  assert.deepEqual(reasons(await one(`${head.replace('Alder Electric', 'Stonemill Freight')}\n${table.replace('Tax |', 'Freight |')}`, { ...answer, tax: null }), 'shipping').length, 1);
});

test('a lost space in front of a currency code, and a misread "ID:", are corrected', () => {
  const read = text => visualLines([{ words: [{ text, x0: 0, x1: 100, y0: 0, y1: 10 }] }])[0][0].text;
  assert.deepEqual(['Invoice TotalUSD 45.00', 'Invoice 1D: 224', 'TotalABC 45.00', 'Flat 1D', 'McUSD'].map(read), ['Invoice Total USD 45.00', 'Invoice ID: 224', 'TotalABC 45.00', 'Flat 1D', 'McUSD']);
});

test('a dot in front of an amount is a spot on the page', async () => {
  const record = await one(`${head}\n${table}`, { ...facts, rows: [{ ...rows[0], amount: '.20.00' }, rows[1]] });
  assert.equal(record.children.lines[0].amount, 20);
});

test('a column of row numbers is not the quantity', async () => {
  const content = `${head}\n# | Description | Qty | Amount\n1 | Copper pipe | 2 | 20.00\n2 | Pump seal kit | 3 | 15.00\nTotal | $35.00`;
  const record = await only(content, { ...facts, subtotal: null, tax: null, total: '$35.00', rows: rows.map((row, index) => ({ ...row, unit_price: null, line: index + 5 })) });
  assert.deepEqual(record.review, []);
  assert.deepEqual(record.children.lines.map(line => line.quantity), [2, 3]);
});

const dated = (issue, due, more = '') => `Alder Electric\nInvoice No: A-1\nInvoice Date: ${issue}\nDue Date: ${due}${more}\nTotal | $35.00`;
const dates = (issue_date, due_date, more = {}) => ({ vendor: 'Alder Electric', invoice_number: 'A-1', issue_date, due_date, total: '$35.00', ...more });

test('the due date and the terms settle the order of the day and the month', async () => {
  const one = await only(dated('04/03/2026', '05/03/2026', '\nTerms: Net 30'), dates('04/03/2026', '05/03/2026', { payment_terms: 'Net 30' }));
  assert.deepEqual([one.data.issue_date, one.data.due_date], ['2026-04-03', '2026-05-03']);
  // In one order the document would be due before it was written.
  const two = await only(dated('05/02/2026', '04/03/2026'), dates('05/02/2026', '04/03/2026'));
  assert.deepEqual([two.data.issue_date, two.data.due_date], ['2026-02-05', '2026-03-04']);
  const open = await only(dated('02/03/2026', '04/05/2026'), dates('02/03/2026', '04/05/2026'));
  assert.deepEqual([open.data.issue_date, open.ready], [null, false]);
});

test('another invoice of the vendor settles the order of the day and the month', async () => {
  const pages = [dated('02/03/2026', '04/05/2026'), dated('25/03/2026', '24/04/2026').replace('A-1', 'A-2')].join('\f');
  const answers = [dates('02/03/2026', '04/05/2026'), dates('25/03/2026', '24/04/2026', { invoice_number: 'A-2' })];
  const { records } = await extract(pages, answers, { assume: { dollar: 'USD' }, pages: { 1: [start(1, { number: 'A-1' })], 2: [start(6, { number: 'A-2' })] } });
  assert.equal(records[0].data.issue_date, '2026-03-02');
  const other = await extract(pages.replace('Alder Electric\nInvoice No: A-2', 'Corbel Roofing\nInvoice No: A-2'), [answers[0], { ...answers[1], vendor: 'Corbel Roofing' }], { assume: { dollar: 'USD' }, pages: { 1: [start(1, { number: 'A-1' })], 2: [start(6, { number: 'A-2' })] } });
  assert.equal(other.records[0].data.issue_date, null);
});

test('a sentence with the due date is not the payment terms', async () => {
  const content = `${head}\nTotal | $35.00\nPayable by March 31, 2026`;
  const answer = { ...facts, subtotal: null, tax: null, currency: null, rows: [], total: '$35.00', payment_terms: 'Payable by March 31, 2026' };
  const missed = await only(content, answer);
  assert.equal(missed.data.payment_terms, null);
  assert.deepEqual(reasons(missed, 'due_date'), ['maybe-missed']);
  const both = await only(content, { ...answer, due_date: 'March 31, 2026' });
  assert.deepEqual([both.data.payment_terms, both.data.due_date, both.ready], [null, '2026-03-31', true]);
});

test('payment terms without a colon behind the label are complete', async () => {
  const record = await only(`${head}\nPayment Terms Net 15 days\nTotal | $35.00`, { ...facts, subtotal: null, tax: null, currency: null, rows: [], total: '$35.00', payment_terms: 'Net 15 days' });
  assert.deepEqual([record.data.payment_terms, record.review], ['Net 15 days', []]);
});

test('the heading of an address beside a number is not a part of the number', async () => {
  const content = `Alder Electric\nBill to: | Inv #: | 0000637\nBrightwater Hotel | Date: | March 1, 2026\nTotal | $35.00`;
  const record = await only(content, { vendor: 'Alder Electric', customer: 'Brightwater Hotel', invoice_number: '0000637', issue_date: 'March 1, 2026', total: '$35.00' });
  assert.deepEqual([record.data.invoice_number, record.review], ['0000637', []]);
  // The letters of a number can stand in their own cell.
  const split = await only(content.replace('Bill to: | Inv #:', 'Invoice # | INV'), { vendor: 'Alder Electric', customer: 'Brightwater Hotel', invoice_number: '0000637', issue_date: 'March 1, 2026', total: '$35.00' });
  assert.deepEqual(reasons(split, 'invoice_number'), ['partial-text']);
});

test('one unknown column name does not hide the other columns', async () => {
  const [parts, wash] = [{ quantity: '2.25', description: 'Pump seal kit', unit_price: '2.00', amount: '4.50' }, { quantity: '3.00', description: 'Copper pipe', unit_price: '5.00', amount: '15.00' }];
  const items = 'Pump seal kit | 2.25 | 2.00 | 4.50\n2 | Copper pipe | 3 | 5.00 | 15.00\nTotal | | | | $19.50';
  const answer = { ...facts, subtotal: null, tax: null, currency: null, total: '$19.50', rows: [parts, wash] };
  const record = await one(`${head}\n# | Description of goods | Hrs/Qty | Price each | Value\n1 | ${items}`, answer);
  assert.deepEqual([record.review, record.children.lines.map(line => line.quantity)], [[], [2.25, 3]]);
  // A number below the unknown name is no quantity.
  const wrong = await one(`${head}\nService | Hrs/Qty | Lot size | Unit cost\nPump seal kit | 7 | 2.25 | 2.00\nTotal | | | $19.50`, { ...answer, rows: [{ ...parts, amount: null }] });
  assert.deepEqual(reasons(wrong, 'lines[0].quantity'), ['label-mismatch']);
});

test('two unknown column names do not hide four known columns', async () => {
  const [parts, wash] = [{ quantity: '2.25', description: 'Pump seal kit', unit_price: '2.00', amount: '4.50' }, { quantity: '3.00', description: 'Copper pipe', unit_price: '5.00', amount: '15.00' }];
  const answer = { ...facts, subtotal: null, tax: null, currency: null, total: '$19.50', rows: [parts, wash] };
  const table = names => `${head}\n${names}\nK337 | Pump seal kit | 2.25 | EA | 2.00 | 4.50\nK338 | Copper pipe | 3.00 | FT | 5.00 | 15.00\nTotal | | | | | $19.50`;
  const record = await one(table('Item No. | Details | Qty | U/M | Rate | Net'), answer);
  assert.deepEqual([record.review, record.children.lines.map(line => line.quantity)], [[], [2.25, 3]]);
  // With three known columns, two unknown names are too many.
  const wrong = await one(table('Item No. | Details | Lot size | U/M | Rate | Net'), answer);
  assert.ok(reasons(wrong, 'lines[0].quantity').length);
});

test('the item code in its own column is not a part of the name', async () => {
  const content = `${head}\nCode | Description | Qty | Price | Amount\nK337 | Ball bearing 6204 | 2 | 10.00 | 20.00\nK338 | Pump seal kit | 3 | 5.00 | 15.00\nTotal | | | | $35.00`;
  const record = await one(content, { ...facts, subtotal: null, tax: null, currency: null, total: '$35.00', rows: rows.map((row, at) => ({ ...row, description: ['K337 Ball bearing 6204', 'Pump seal kit'][at] })) });
  assert.deepEqual([record.review, record.children.lines.map(line => line.description)], [[], ['Ball bearing 6204', 'Pump seal kit']]);
});

test('the dots of large letters are not words', () => {
  const word = (text, x0, x1, y0, y1) => ({ text, x0, x1, y0, y1, confidence: 40 });
  const row = [word('Pinnacle', 111, 292, 113, 143), word('.', 140, 148, 114, 121), word('Uniforms', 307, 504, 113, 143), word('3', 371, 378, 113, 121), word('INVOICE', 1147, 1336, 113, 143)];
  const below = [word('471', 110, 148, 166, 183), word('Prospect', 160, 256, 166, 188), word('Pl', 264, 285, 165, 183)];
  assert.deepEqual(visualLines([{ words: row }, { words: below }]).map(line => line.map(item => item.text)), [['Pinnacle Uniforms', 'INVOICE'], ['471 Prospect Pl']]);
});

test('a page of conditions behind the last page of a document is not a part of it', async () => {
  const conditions = `Terms and Conditions of Sale\n${'The buyer accepts these conditions with the order and the goods remain the property of the seller\n'.repeat(3)}`;
  const pages = [`${head}\n${table}\nPage 1 of 1`, conditions].join('\f');
  // The model repeats its answer for the page before it.
  const said = { 1: [start(1, { number: 'A-1' })], 2: [start(1, { role: 'continues', number: 'A-1' })] };
  const bare = { ...facts, rows: [] };
  const result = await extract(pages.replace(table, 'Subtotal | 35.00\nTax | 3.50\nTotal | $38.50'), bare, { assume: { dollar: 'USD' }, fromImage: true, pages: said });
  assert.deepEqual([result.records[0].pages, result.records[0].review, result.pages.map(page => page.role)], [[1], [], ['record', 'terms']]);
  const more = await extract(pages.replace('Terms and Conditions of Sale', 'Copper pipe | 2 | 45.00'), bare, { assume: { dollar: 'USD' }, fromImage: true, pages: said });
  assert.deepEqual(more.records[0].pages, [1, 2]);
});

test('a name that the model misreads is corrected, if another document of the file has it', async () => {
  const page = number => `${head.replace('Alder Electric', 'Windrow Fabrics').replace('A-1', number)}\n${table}`;
  const answer = (vendor, invoice_number) => ({ ...facts, vendor, invoice_number });
  const [first, second] = await scan([page('A-1'), page('A-2')], [answer('Windrow Fabrics', 'A-1'), answer('Window Fabrics', 'A-2')], { numbers: ['A-1', 'A-2'] });
  assert.deepEqual([first.data.vendor, second.data.vendor, second.review], ['Windrow Fabrics', 'Windrow Fabrics', []]);
  // No other document shows which reading is right.
  const [alone] = await scan([page('A-2')], [answer('Window Fabrics', 'A-2')], { numbers: ['A-2'] });
  assert.deepEqual(reasons(alone, 'vendor'), ['not-found']);
});

test('one letter too many in the OCR of a number is left out, if the numbers of the vendor have that form', async () => {
  const numbers = ['A869422', 'A869425', 'A869436'];
  const pages = numbers.map(number => `${head.replace('A-1', number.replace('A869436', 'A8B69436'))}\n${table}`);
  const records = await scan(pages, numbers.map(invoice_number => ({ ...facts, invoice_number })), { numbers });
  assert.deepEqual(records.map(record => [record.data.invoice_number, record.review.length]), numbers.map(number => [number, 0]));
  const [alone] = await scan([pages[2]], [{ ...facts, invoice_number: numbers[2] }], { numbers: [numbers[2]] });
  assert.equal(alone.ready, false);
});

test('a sentence about the payment holds the terms', async () => {
  const content = `${head}\nTotal | $35.00\nPayment due within 10 days.`;
  const answer = { ...facts, subtotal: null, tax: null, currency: null, rows: [], total: '$35.00', payment_terms: 'within 10 days' };
  assert.deepEqual((await only(content, answer)).review, []);
  const part = await only(content.replace('Payment due', '2% discount if paid'), answer);
  assert.deepEqual(reasons(part, 'payment_terms'), ['partial-text']);
});

test('a page number with a stroke in front is read', async () => {
  const pages = [`${head}\nCopper pipe\nl1of2`, `Alder Electric | Invoice No: A-1\n${table}\n2of2`];
  const [record, ...others] = await scan(pages, [{ ...facts }], { numbers: ['A-1', 'A-1'], roles: ['start', 'continues'] });
  assert.deepEqual([record.pages, others.length, reasons(record, null)], [[1, 2], 0, []]);
  // This can be page 1 or page 11.
  const [unclear] = await scan([pages[0].replace('l1of2', 'l1of12')], [{ ...facts }], { numbers: ['A-1'] });
  assert.deepEqual(reasons(unclear, null), []);
});

test('strokes between two cells are not words', () => {
  const words = (text, x0) => ({ text, x0, x1: x0 + text.length * 8, y0: 100, y1: 114, confidence: 60 });
  assert.deepEqual(visualLines([{ words: [words('100', 20), words('~~', 60), words('Work', 100), words('shirt', 140), words('|', 300)] }])[0].map(item => item.text), ['100', 'Work shirt']);
});

test('the other numbers of a vendor show a letter that is read as a digit', async () => {
  const numbers = ['I0016210', 'I0016225', 'I0016231'];
  const pages = number => [...numbers, number].map(item => `${head.replace('A-1', item)}\n${table}`);
  const answers = number => [...numbers, number].map(invoice_number => ({ ...facts, invoice_number }));
  const last = async (said, extracted) => (await scan(pages('10016219'), answers(extracted), { numbers: [...numbers, said] })).at(-1);
  // Both answers of the model and OCR read a digit, so a person must look.
  const unsure = await last('10016219', '10016219');
  assert.deepEqual([unsure.data.invoice_number, reasons(unsure, 'invoice_number')], [null, ['ambiguous']]);
  // The model read a letter there once.
  for (const said of ['I0016219', 'J0016219']) {
    const record = await last(said, '10016219');
    assert.deepEqual([record.data.invoice_number, record.review], ['I0016219', []], said);
  }
  // The first answer can have both forms on two pages, and the form with the letter counts.
  const mixed = numbers.map(number => number.replace('I', '1'));
  const long = [...numbers.flatMap(number => [`${head.replace('A-1', number.replace('I', '1'))}\nCopper pipe\nPage 1 of 2`, `Invoice No: ${number.replace('I', '1')}\n${table}\nPage 2 of 2`])];
  const said = numbers.flatMap((number, at) => [mixed[at], number]);
  const records = await scan(long, mixed.map(invoice_number => ({ ...facts, invoice_number })), { numbers: said, roles: said.map((_, at) => at % 2 ? 'continues' : 'start') });
  assert.deepEqual(records.map(record => [record.data.invoice_number, record.review.length]), numbers.map(number => [number, 0]));
  // A number of another form is not touched.
  const longer = (await scan(pages('100162190'), answers('100162190'), { numbers: [...numbers, '100162190'] })).at(-1);
  assert.deepEqual([longer.data.invoice_number, longer.review], ['100162190', []]);
});

test('pages stay together if OCR reads the number on one of them with other signs', async () => {
  for (const [ocr, number] of [['Al1872', 'A1872'], ['Al861', 'A1861'], ['A8B69436', 'A869436']]) {
    const pages = [`${head.replace('Invoice No: A-1', `Invoice No: | ${ocr}`)}\nCopper pipe\nPage 1/2`, `Alder Electric | Invoice No: ${number}\n${table}\nPage 2/2`];
    const records = await scan(pages, [{ ...facts, invoice_number: number }], { numbers: [number, number], roles: ['start', 'continues'] });
    assert.deepEqual(records.map(record => [record.pages, record.data.invoice_number, record.review]), [[[1, 2], number, []]], ocr);
  }
});

test('two scans of one document are copies, although OCR reads a digit differently', async () => {
  const page = `${head}\n${table}\nCall 212-555-0133`;
  const files = other => scan([page, other], [facts, facts], { numbers: ['A-1', 'A-1'] });
  for (const other of [page.replace('3 | Pump', '3) | Pump'), page.replace('0133', '0138'), page.replace('3 | Pump', 'a | Pump')]) {
    const records = await files(other);
    assert.deepEqual(records.map(record => [record.pages, record.review]), [[[1], []]]);
  }
  // Another word can make it another document.
  for (const other of [page.replace('$38.50', '€38.50'), page.replace('$38.50', '$38.60'), page.replace('$38.50', '$38.50 CR')]) assert.equal((await files(other)).length, 2, other);
  assert.equal((await files(page.replace('Alder Electric', 'CREDIT NOTE\nAlder Electric'))).length, 2);
  const [first, second] = await scan([page, page.replace('0133', '0138')], [facts, { ...facts, customer: 'Harbor Hotel' }], { numbers: ['A-1', 'A-1'] });
  assert.deepEqual([reasons(first, null), reasons(second, null)], [['same-number'], ['same-number']]);
});

test('a currency that OCR joins with the label is found', async () => {
  for (const total of ['Total to paysSD 38.50', 'Total to paysD 38.50']) {
    const record = await one(`${head}\n${table.replace('Total | | | $38.50', total)}`, { ...facts, total: '38.50', currency: 'USD' });
    assert.deepEqual([record.data.currency, record.data.total, record.review], ['USD', 38.5, []], total);
  }
  const other = await one(`${head}\n${table.replace('Total | | | $38.50', 'Total to payEUR 38.50')}`, { ...facts, total: '38.50', currency: 'USD' });
  assert.equal(other.ready, false);
});

test('a misread letter in the name of an item does not take the place of the quantity', async () => {
  const page = `${head}\n${table}`.replace('2 | Copper pipe | 10.00 | 20.00', 'i | Welding rod, 5 1b | 20.00 | 20.00');
  const record = await one(page, { ...facts, rows: [{ quantity: '1', description: 'Welding rod, 5 lb', unit_price: '20.00', amount: '20.00' }, rows[1]] });
  assert.deepEqual([record.review, record.children.lines[0].quantity, record.children.lines[0].description], [[], 1, 'Welding rod, 5 lb']);
});

test('"Tax Invoice No" is not a label of a tax without an amount', async () => {
  const page = `Tax Invoice\n${head}\n${table}`.replace('Tax | | | 3.50\n', '').replace('38.50', '35.00');
  assert.deepEqual((await one(page, { ...facts, tax: null, total: '$35.00' })).review, []);
  const lost = await one(page.replace('Subtotal | | | 35.00', 'Subtotal | | | 35.00\nTax'), { ...facts, tax: null, total: '$35.00' });
  assert.deepEqual(reasons(lost, 'tax'), ['maybe-missed']);
});

test('a title that touches the name of the company is not a part of it', () => {
  const words = [{ text: 'Alder', x0: 0, x1: 80, y0: 0, y1: 20 }, { text: 'LLPINVOICE', x0: 90, x1: 250, y0: 0, y1: 20 }];
  assert.equal(visualLines([{ words }])[0][0].text, 'Alder LLP INVOICE');
});

test('two companies can use the same number', async () => {
  const page = name => `${head.replace('Alder Electric', name)}\n${table}`;
  const both = async (first, second) => scan([page(first), page(second)], [{ ...facts, vendor: first }, { ...facts, vendor: second, customer: 'Harbor Hotel' }], { numbers: ['A-1', 'A-1'] });
  const [one, two] = await both('Alder Electric', 'Tideline Carpets');
  assert.deepEqual([reasons(one, null), reasons(two, null)], [[], []]);
  const [same, other] = await both('Alder Electric', 'Alder Electric Company');
  assert.deepEqual([reasons(same, null), reasons(other, null)], [['same-number'], ['same-number']]);
});

test('a lost space and a misread letter in the name of an item are corrected together', async () => {
  const page = `${head}\n${table}`.replace('Copper pipe', 'Espresso beans, 51b');
  const record = await one(page, { ...facts, rows: [{ ...rows[0], description: 'Espresso beans, 5 lb' }, rows[1]] });
  assert.deepEqual([record.review, record.children.lines[0].description], [[], 'Espresso beans, 5 lb']);
});

test('a price that OCR reads as a word is proven by the arithmetic of the line', async () => {
  const page = `${head}\n${table}`.replace('10.00 | 20.00', 'Taz | 20.00');
  const record = await one(page);
  assert.deepEqual([record.review, record.children.lines[0].unit_price], [[], 10]);
  const wrong = await one(page, { ...facts, rows: [{ ...rows[0], unit_price: '11.00' }, rows[1]] });
  assert.deepEqual(reasons(wrong, 'lines[0].unit_price'), ['not-found']);
});

test('a due date with its label is not the payment terms, also in two cells', async () => {
  const content = `${head}\nPlease pay by: | 2026-03-31\nTotal | $35.00`;
  const answer = { ...facts, subtotal: null, tax: null, currency: null, rows: [], total: '$35.00', due_date: '2026-03-31', payment_terms: 'Please pay by 2026-03-31' };
  const record = await only(content, answer);
  assert.deepEqual([record.data.payment_terms, record.data.due_date, record.review], [null, '2026-03-31', []]);
});

test('short payment terms keep the printed form', async () => {
  const record = await one(`${head}\nTerms: | N14\n${table}`, { ...facts, payment_terms: 'N.14' });
  assert.deepEqual([record.data.payment_terms, record.review], ['N14', []]);
});

test('punch holes are removed from the image, and letters, squares and dots stay', () => {
  const [width, height] = [900, 1200];
  const pixels = new Uint8Array(width * height).fill(255);
  const disc = (cx, cy, radius) => { for (let y = cy - radius; y <= cy + radius; y++) for (let x = cx - radius; x <= cx + radius; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2) pixels[y * width + x] = 0; };
  const paint = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) pixels.fill(0, y * width + x0, y * width + x1); };
  disc(30, 200, 14); // a hole at the left edge
  disc(450, 1170, 14); // a hole at the bottom
  disc(450, 600, 14); // a mark in the middle of the page
  disc(40, 400, 3); // a dot at the edge
  paint(30, 700, 58, 728); // a check box that is filled
  paint(30, 800, 34, 828); paint(30, 824, 50, 828); // an "L"
  const out = withoutHoles(pixels, width, height);
  const dark = (x, y) => out[y * width + x] === 0;
  assert.deepEqual([dark(30, 200), dark(30, 187), dark(450, 1170), dark(450, 600), dark(40, 400), dark(44, 714), dark(32, 810)], [false, false, false, true, true, true, true]);
});

test('a misread letter in a name on two lines is corrected', async () => {
  const content = `${head}\nQuantity | Description | Unit Price | Amount\n2 | Letter paper, 20 | 10.00 | 20.00\n | Ib, case\n3 | Copper pipe | 5.00 | 15.00\nTotal | | | $35.00`;
  const answer = { ...facts, subtotal: null, tax: null, total: '$35.00', rows: [{ ...rows[0], description: 'Letter paper, 20 lb, case' }, { ...rows[1], description: 'Copper pipe' }] };
  const record = await one(content, answer);
  assert.deepEqual([record.review, record.children.lines[0].description], [[], 'Letter paper, 20 lb, case']);
  // Another number in the name is not a misread letter.
  const wrong = await one(content, { ...answer, rows: [{ ...rows[0], description: 'Letter paper, 24 lb, case' }, answer.rows[1]] });
  assert.deepEqual(reasons(wrong, 'lines[0].description'), ['not-found']);
});

test('the name of an item keeps the printed comma', async () => {
  const content = `${head}\nQuantity | Description | Unit Price | Amount\n2 | Wood screws, #8 x2 | 10.00 | 20.00\n | in, box\n3 | Courier delivery, same day | 5.00 | 15.00\nTotal | | | $35.00`;
  const record = await one(content, { ...facts, subtotal: null, tax: null, total: '$35.00', rows: [{ ...rows[0], description: 'Wood screws, #8 x 2 in. box' }, { ...rows[1], description: 'Courier delivery; same day' }] });
  assert.deepEqual([record.review, record.children.lines.map(line => line.description)], [[], ['Wood screws, #8 x 2 in, box', 'Courier delivery, same day']]);
  // A printed point stays.
  const point = await one(content.replace('in, box', 'in. box'), { ...facts, subtotal: null, tax: null, total: '$35.00', rows: [{ ...rows[0], description: 'Wood screws, #8 x 2 in. box' }, { ...rows[1], description: 'Courier delivery, same day' }] });
  assert.equal(point.children.lines[0].description, 'Wood screws, #8 x 2 in. box');
});

test('a page number above the name of the company is not a name', async () => {
  const record = await one(`Page 1 of 1\nAlder Paving | Service Invoice\n311 Chapel St\n${head.replace('Alder Electric\n', '')}\n${table}`, { ...facts, vendor: 'Alder Paving' });
  assert.deepEqual(record.review, []);
});

test('a column with the unit does not hide the row numbers and a misread column name', async () => {
  const content = `Alder Electric | Document No. A-1\nDate: 2026-02-03\nNo. | Description | Qy | U/M | Rate | Ext. Price\n17 | Copper pipe | 1 | ea | 20.00 | 20.00\n18 | Pump seal kit | 1 | ea | 15.00 | 15.00\nTotal | | | | | $35.00`;
  const record = await one(content, { ...facts, subtotal: null, tax: null, total: '$35.00', rows: rows.map(row => ({ ...row, quantity: '1', unit_price: row.amount })) });
  assert.deepEqual(record.review.filter(entry => !/quantity/.test(entry.path)), []);
});

test('the rate "0%" is not an amount of tax', async () => {
  const content = `${head}\nDescription | Qty | Price | Tax | Amount\nCopper pipe | 2 | 10.00 | 0% | 20.00\nPump seal kit | 3 | 5.00 | 0% | 15.00\nTotal Due | | | | $35.00`;
  const record = await one(content, { ...facts, subtotal: null, tax: '0%', total: '$35.00' });
  assert.deepEqual([record.review, record.data.tax], [[], null]);
});

test('a number with its label in the answer of the split call is the same number', async () => {
  const second = table.replace(/^/, 'Alder Electric | No. A-1\nPage 2 of 2\n');
  const first = `${head.replace('No: A-1', 'No. | A-1')}\nPage 1 of 2\nQuantity | Description | Unit Price | Amount\n4 | Ball bearing | 2.00 | 8.00`;
  const answer = { ...facts, subtotal: null, tax: null, total: null, rows: [{ quantity: '4', description: 'Ball bearing', unit_price: '2.00', amount: '8.00' }, ...rows] };
  const records = await scan([first, second], [answer], { numbers: ['A-1', 'Invoice No. A-1'], roles: ['start', 'continues'] });
  assert.deepEqual(records.map(record => [record.pages, reasons(record, null)]), [[[1, 2], []]]);
});

test('a copy with one misread letter in a short word is a copy, and another month is another document', async () => {
  const page = `${head.replace('2026-02-03', '3 Mar 2026')}\n${table.replace('Subtotal', 'Net total')}`;
  const answer = { ...facts, issue_date: '3 Mar 2026' };
  const copied = await scan([page, page.replace('Net total', 'Nat total')], [answer, answer], { numbers: ['A-1', 'A-1'] });
  assert.deepEqual(copied.map(record => reasons(record, null)), [[]]);
  // OCR read "lb" in two wrong ways.
  const coffee = { ...answer, rows: [{ ...rows[0], description: 'Coffee, 5 lb' }, rows[1]] };
  const twice = await scan([page.replace('Copper pipe', 'Coffee, 5 1b'), page.replace('Copper pipe', 'Coffee, 5 Ib')], [coffee, coffee], { numbers: ['A-1', 'A-1'] });
  assert.deepEqual(twice.map(record => record.review), [[]]);
  const other = await scan([page, page.replace('Mar', 'May')], [answer, { ...answer, issue_date: '3 May 2026' }], { numbers: ['A-1', 'A-1'] });
  assert.deepEqual(other.map(record => reasons(record, null)), [['same-number'], ['same-number']]);
});

test('noise on an empty page is not text', async () => {
  const noise = 'EEE EERE A | Ni\nB | she | os]\n2\n£7 | El | 5\n50 | EST';
  const words = (content, confidence) => wordsOf(content).map(line => ({ words: line.words.map(word => ({ ...word, confidence })) }));
  const use = async confidence => {
    let id = 0;
    const pages = [`${head}\n${table}`, noise].map((content, index) => ({ page: index + 1, images: [new Uint8Array(1)], lines: content.split('\n').map(line => lineOf(line, ++id, index + 1)), words: [words(content, index ? confidence : 90)] }));
    const provider = { name: 'fake', complete: async ({ task, responseSchema }) => task === 'split' ? { output: { pages: [{ page: 1, segments: [start(null, { number: 'A-1' })] }, { page: 2, segments: [start(null, { role: 'blank' })] }] } }
      : { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type }]) => [key, type === 'object' ? { value: null } : []])) } };
    return (await extractPages(pages, { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 })).pages[1].role;
  };
  assert.deepEqual([await use(20), await use(90)], ['blank', 'unassigned']);
});

test('a quantity and its unit in one cell are read under their two columns', async () => {
  const content = `${head}\nUnits | Unit | Description | Rate | Line Total\n2 | ea | Copper pipe | 10.00 | 20.00\n3 = case | | Pump seal kit | 5.00 | 15.00\nTotal | | | | $35.00`;
  const lines = content.split('\n').map((line, at) => { const own = lineOf(line, at + 1, 1); if (line.startsWith('3 =')) Object.assign(own.segments[0], { x0: 60, x1: 180 }); return own; });
  const answer = { ...facts, subtotal: null, tax: null, total: '$35.00' };
  const provider = { name: 'fake', complete: async ({ task, responseSchema }) => ({ output: task === 'split' ? { pages: [{ page: 1, segments: [start(null, { number: 'A-1' })] }] }
    : Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items }]) => [key, type === 'object' ? { value: answer[key] ?? null } : rows.map(row => ({ ...Object.fromEntries(Object.keys(items.properties).map(name => [name, null])), ...row }))])) }) };
  const { records } = await extractPages([{ page: 1, images: [new Uint8Array(1)], lines }], { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 });
  assert.deepEqual([records[0].review, records[0].children.lines.map(line => line.quantity)], [[], [2, 3]]);
});

test('a misread letter in the label of a proven subtotal is corrected', async () => {
  const page = `${head}\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\nNat amount | | | 20.00\nTax | | | 3.50\nTotal | | | $23.50`;
  const answer = { ...facts, subtotal: '20.00', total: '$23.50', rows: [rows[0]] };
  assert.deepEqual((await one(page, answer)).review, []);
});

test('a net total above the amount to pay is the subtotal, and the amount to pay is not a balance', async () => {
  const page = `${head}\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\n3 | Pump seal kit | 5.00 | 15.00\nNet Total | | | 35.00\nPlease Pay | | | $35.00`;
  for (const subtotal of ['35.00', null]) {
    const record = await one(page, { ...facts, subtotal, tax: null, total: '$35.00', balance_due: '$35.00' });
    assert.deepEqual([record.data.total, record.data.balance_due], [35, null]);
    assert.deepEqual(reasons(record, 'total'), []);
  }
  // Without a second amount, the net total is the total.
  const alone = await one(page.replace('\nPlease Pay | | | $35.00', ''), { ...facts, subtotal: null, tax: null, total: '35.00' });
  assert.deepEqual([alone.data.total, reasons(alone, 'total')], [35, []]);
});

test('a word that OCR misread is corrected if a second look of the model gives the same value', async () => {
  const page = `${head}\nInvoice Number | Date | P.O. #\nA-1 | 2026-02-03 | 16947\n${table}`;
  const answer = { ...facts, po_number: 'T5947' };
  const requests = [];
  const record = await one(page, answer, { requests, look: () => ({ value: 'T5947', label: 'P.O. #' }) });
  assert.deepEqual([record.data.po_number, record.review], ['T5947', []]);
  // The question must not show the first answer, or the second answer is not independent.
  assert.equal(requests.length, 1);
  assert.doesNotMatch(requests[0].input + requests[0].instructions, /T5947|16947/);
  assert.match(requests[0].input, /po number/);
  // Another answer, no answer, or the label of something else proves nothing.
  for (const look of [{ value: 'T5941', label: 'P.O. #' }, { value: null, label: null }, { value: 'T5947', label: 'Customer No.' }]) {
    const open = await one(page, answer, { look: () => look });
    assert.deepEqual([open.data.po_number, reasons(open, 'po_number')], [null, ['not-found']], JSON.stringify(look));
  }
});

test('the value of the second look counts if OCR reads the same, and the first answer does not', async () => {
  const page = `${head}\nPO Number: | T5947\n${table}`;
  const right = await one(page, { ...facts, po_number: 'T5641' }, { look: () => ({ value: 'T5947', label: 'PO Number:' }) });
  assert.deepEqual([right.data.po_number, right.review], ['T5947', []]);
  const open = await one(page, { ...facts, po_number: 'T5641' }, { look: () => ({ value: 'T5841', label: 'PO Number:' }) });
  assert.deepEqual([open.data.po_number, reasons(open, 'po_number')], [null, ['not-found']]);
});

test('a part of the page that does not show the value is followed by the complete page', async () => {
  const page = `${head}\nPO Number: | 16947\n${table}`;
  const requests = [];
  const record = await one(page, { ...facts, po_number: 'T5947' }, { requests, look: () => requests.length === 1 ? { value: null, label: null } : { value: 'T5947', label: 'PO Number:' } });
  assert.deepEqual([record.data.po_number, record.review, requests.length], ['T5947', [], 2]);
  const sizes = await Promise.all(requests.map(async ({ images }) => (await sharp(images[0].data).metadata()).height));
  assert.notEqual(sizes[0], 600);
  assert.equal(sizes[1], 600);
});

test('two equal answers show the meaning of a label that is misread or not known', async () => {
  for (const [label, printed] of [['Freigkt:', 'Freight:'], ['Haulage:', 'Haulage:']]) {
    const page = `${head}\n${table}`.replace('Tax |', `${label} | | | 4.00\nTax |`).replace('$38.50', '$42.50');
    const answer = { ...facts, shipping: '4.00', total: '$42.50' };
    const record = await one(page, answer, { look: () => ({ value: '4.00', label: printed }) });
    assert.deepEqual([record.data.shipping, record.review], [4, []], label);
    const open = await one(page, answer, { look: () => ({ value: '3.50', label: 'Tax' }) });
    assert.deepEqual(reasons(open, 'shipping'), ['no-label'], label);
  }
  // Two equal answers do not make the date of the delivery the date of the invoice.
  const other = await one(`${head.replace('Date: 2026-02-03', 'Ship Date: 2026-02-03')}\n${table}`, facts, { look: () => ({ value: '2026-02-03', label: 'Ship Date' }) });
  assert.equal(other.data.issue_date, null);
  assert.ok(reasons(other, 'issue_date').length > 0);
});

test('an unknown title in front of the name of the company does not hide it', async () => {
  const page = `Work Statement | Alder Electric\n${head.split('\n').slice(1).join('\n')}\n${table}`;
  const record = await one(page, facts, { look: () => ({ value: 'Alder Electric', label: null }) });
  assert.deepEqual([record.data.vendor, record.review], ['Alder Electric', []]);
  const open = await one(page, facts, { look: () => ({ value: 'Work Statement', label: null }) });
  assert.deepEqual(reasons(open, 'vendor'), ['no-label']);
});

test('a quantity that OCR joins with the item code gets its own cell', async () => {
  const page = `${head}\nQty | Code | Description | Unit Price | Amount\n2 . B298 ~ | | Copper pipe | 10.00 | 20.00\n3 | B299 | Pump seal kit | 5.00 | 15.00\n${table.split('\n').slice(3).join('\n')}`;
  const requests = [];
  const record = await one(page, facts, { requests, look: () => ({ value: '2', label: 'Qty' }) });
  assert.deepEqual([record.children.lines[0].quantity, record.review], [2, []]);
  assert.match(requests[0].input, /the row with "Copper pipe"/);
  const open = await one(page, facts, { look: () => ({ value: '298', label: 'Code' }) });
  assert.deepEqual(reasons(open, 'lines[0].quantity'), ['label-mismatch']);
});

test('a second look corrects the number that OCR gave to the document, and finds that another document has it', async () => {
  const page = number => `${head.replace('A-1', number)}\n${table}`;
  const look = () => ({ value: 'W0133591', label: 'Invoice No:' });
  const answer = { ...facts, invoice_number: 'W0133591' };
  const [record] = await scan([page('woe133591')], [answer], { numbers: ['W0E133591'], look });
  assert.deepEqual([record.data.invoice_number, record.review], ['W0133591', []]);
  const other = page('W0133591').replace('Copper pipe', 'Garden fence');
  const both = await scan([page('woe133591'), other], [answer, { ...answer, rows: [{ ...rows[0], description: 'Garden fence' }, rows[1]] }], { numbers: ['W0E133591', 'W0133591'], look });
  assert.deepEqual(both.map(item => reasons(item, null)), [['same-number'], ['same-number']]);
});

test('the other numbers of a company show if a sign is O or 0', async () => {
  const page = number => `${head.replace('A-1', number)}\n${table}`;
  const answers = ['W0133590', 'W0133588', 'W0133591'].map(invoice_number => ({ ...facts, invoice_number }));
  const read = shown => scan([page(shown[0]), page(shown[1]).replaceAll('Copper pipe', 'Garden fence'), page('woe133591')], answers.map((answer, index) => ({ ...answer, invoice_number: shown[index] ?? answer.invoice_number })).map((answer, index) => index === 1 ? { ...answer, rows: [{ ...rows[0], description: 'Garden fence' }, rows[1]] } : answer), { numbers: [...shown, 'W0E133591'], look: () => ({ value: 'WO133591', label: 'Invoice No:' }) });
  const records = await read(['W0133590', 'W0133588']);
  assert.deepEqual([records[2].data.invoice_number, records[2].review], ['W0133591', []]);
  const alone = await read(['X-590', 'X-588']);
  assert.ok(alone[2].review.length > 0);
});

test('a damaged amount and a misread number do not make a copy another document', async () => {
  const page = `${head.replace('A-1', 'S-796')}\n${table}`;
  const answer = { ...facts, invoice_number: 'S-796' };
  const files = other => scan([page, other], [answer, answer], { numbers: ['S-796', 'S-796'] });
  assert.deepEqual((await files(page.replace('S-796', '5-796').replace('20.00\n', '2%,00\n'))).map(record => [record.pages, record.review]), [[[1], []]]);
  const other = await files(page.replace('S-796', '5-796').replace('10.00', '10.50').replace('20.00\n', '21.00\n'));
  assert.equal(other.length, 2);
});

test('a value without its own label gets no second answer if the request fails', async () => {
  const lines = [lineOf('PO Number: | T5947', 1, 1)];
  const page = { page: 1, lines, images: [blank], words: [wordsOf('PO Number: | T5947')] };
  const questions = Array.from({ length: 13 }, (_, index) => ({ page, place: index % 2 ? [boxesOf(page).get(1)] : null, kind: 'code', what: `value ${index}` }));
  const requests = [];
  const answering = { name: 'fake', complete: async request => { requests.push(request); return { output: { answers: [{ question: 1, value: ' T5947 ', label: '' }, { question: 40, value: 'x', label: null }, { question: 0, value: 'x', label: null }] } }; } };
  const looks = await askAgain(answering, questions);
  assert.deepEqual([looks[0], looks[1], looks[12], requests.map(({ task }) => task)], [{ value: 'T5947', label: null }, null, { value: 'T5947', label: null }, ['look', 'look']]);
  // Equal pages are sent one time.
  assert.equal(requests[0].images.length, 7);
  assert.deepEqual(await askAgain({ name: 'busy', complete: async () => { throw new Error('busy'); } }, questions.slice(0, 2)), [null, null]);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(askAgain(answering, questions, { signal: controller.signal }), { code: 'ABORTED' });
});

test('parts of a page are enlarged and stand below each other', async () => {
  const image = new Uint8Array(await sharp({ create: { width: 800, height: 600, channels: 3, background: '#000000' } }).png().toBuffer());
  const size = async parts => { const { width, height } = await sharp(await partsOfImage(image, parts)).metadata(); return [width, height]; };
  const [width, height] = await size([{ left: 100, right: 300, top: 50, bottom: 70 }, { left: 100, right: 300, top: 200, bottom: 240 }]);
  assert.deepEqual([width, height], [600 + 32, 60 + 120 + 48]);
  // A part outside the page does not fail.
  assert.ok((await size([{ left: -20, right: 900, top: 590, bottom: 700 }]))[0] > 800);
});

test('a gray band behind words becomes as light as the paper, and the words stay', () => {
  const [width, height] = [900, 600];
  const paint = (pixels, tone, x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) pixels.fill(tone, y * width + x0, y * width + x1); };
  const words = pixels => { for (let x = 120; x < 700; x += 24) { paint(pixels, 40, x, 208, x + 4, 230); paint(pixels, 40, x, 226, x + 14, 230); } };
  const page = new Uint8Array(width * height).fill(250);
  paint(page, 205, 100, 200, 800, 240);
  words(page);
  const out = withoutShade(page, width, height);
  const at = (x, y) => out[y * width + x];
  assert.ok(at(110, 204) > 235, `the band is ${at(110, 204)}`);
  assert.ok(at(121, 215) < 90, `a letter is ${at(121, 215)}`);
  assert.ok(at(50, 50) > 235);
  // A page without a band stays as it is.
  const plain = new Uint8Array(width * height).fill(250);
  words(plain);
  assert.deepEqual(withoutShade(plain, width, height), plain);
});

test('other names of columns are read as the usual ones', async () => {
  for (const names of ['Quantity | Description | Price/Unit | Total price', 'Qnty | Description | Unit $ | Line cost', 'Qty | Description | Cost per item | Ext. price']) {
    const record = await one(`${head}\n${table.replace('Quantity | Description | Unit Price | Amount', names)}`);
    assert.deepEqual(record.review, [], names);
    assert.deepEqual(record.children.lines.map(line => [line.quantity, line.unit_price, line.amount]), [[2, 10, 20], [3, 5, 15]]);
  }
  // "Total price" is not the price of one.
  const wrong = await one(`${head}\nQuantity | Description | Total price\n2 | Copper pipe | 20.00\n3 | Pump seal kit | 15.00\n${table.split('\n').slice(3).join('\n')}`, { ...facts, rows: rows.map(row => ({ ...row, unit_price: row.amount, amount: null })) });
  assert.deepEqual([reasons(wrong, 'lines[0].unit_price').length, wrong.children.lines[0].unit_price], [1, null]);
});

test('"Balance due" as the only amount to pay is the total and the balance', async () => {
  const page = `${head}\n${table.replace('Total | | | $38.50', 'Balance Due | | | $38.50')}`;
  const record = await one(page, { ...facts, balance_due: '$38.50' });
  assert.deepEqual([record.data.total, record.data.balance_due, record.review], [38.5, 38.5, []]);
  // "Total due" names the total only.
  const due = await one(page.replace('Balance Due', 'Total Due'), { ...facts, balance_due: '$38.50' });
  assert.deepEqual([due.data.total, due.data.balance_due], [38.5, null]);
  // After a payment, the balance is not the total.
  const paid = await one(page.replace('Balance Due | | | $38.50', 'Deposit received | | | -8.50\nBalance Due | | | $30.00'), { ...facts, total: '$30.00', balance_due: '$30.00' });
  assert.equal(paid.data.total, null);
});

test('the amount due after a discount is the total, and after a payment it is not', async () => {
  const page = line => `${head}\n${table.replace('Tax | | | 3.50\nTotal | | | $38.50', `${line} | | | -3.50\nTotal Due | | | $31.50`)}`;
  for (const label of ['Less Discount:', 'Less trade discount', 'Less 10% discount']) {
    const record = await one(page(label), { ...facts, tax: null, discount: '-3.50', total: '$31.50' });
    assert.deepEqual([record.data.total, reasons(record, 'total')], [31.5, []], label);
  }
  for (const label of ['Less deposit', 'Less payment', 'Less early discount if paid by 10 March']) {
    const record = await one(page(label), { ...facts, tax: null, total: '$31.50' });
    assert.ok(record.review.length > 0, label);
  }
});

test('the second look shows that a heading names the customer', async () => {
  const page = `${head}\nInvoicee | Ship To\nHarbor Hotel | Harbor Annex\n${table}`;
  const answer = { ...facts, customer: 'Harbor Hotel' };
  const record = await one(page, answer, { look: () => ({ value: 'Harbor Hotel', label: 'Invoicee' }) });
  assert.deepEqual([record.data.customer, record.review], ['Harbor Hotel', []]);
  const open = await one(page, answer, { look: () => ({ value: 'Harbor Annex', label: 'Ship To' }) });
  assert.ok(reasons(open, 'customer').length > 0);
});

test('a delivery fee is the shipping, and a late fee is not', async () => {
  for (const [label, right] of [['Delivery fee', true], ['Late fee', false]]) {
    const page = `${head}\n${table}`.replace('Tax |', `${label} | | | 4.00\nTax |`).replace('$38.50', '$42.50');
    const record = await one(page, { ...facts, shipping: '4.00', total: '$42.50' }, { look: () => ({ value: '4.00', label }) });
    assert.deepEqual([record.data.shipping, record.review.length > 0], right ? [4, false] : [null, true], label);
  }
});

test('cells that OCR joined are read with the label of the second look', async () => {
  const page = `Alder Electric\nInvoice No | Date Terms | P.O. Number Sales Rep\nA-1 | 2026-02-03 | 8478 J. Ortiz\n${table}`;
  const look = line => /po number/.test(line) ? { value: '8478', label: 'P.O. Number' } : { value: null, label: null };
  const answer = { ...facts, po_number: '8478' };
  const record = await one(page, answer, { look });
  assert.deepEqual([record.data.po_number, reasons(record, 'po_number')], ['8478', []]);
  const open = await one(page, answer, { look: () => ({ value: '8479', label: 'P.O. Number' }) });
  assert.ok(reasons(open, 'po_number').length > 0);
});

test('a header that the second look explains counts on every page', async () => {
  // Without an amount for each item, only the header shows what "2" is.
  const names = 'Description | Unit Price | Howmany | Tax';
  const pages = [`${head}\n${names}\nCopper pipe | 10.00 | 2 | 10%`, `Alder Electric\n${names}\nPump seal kit | 5.00 | 3 | 10%\nTax | | 3.50\nTotal | | $38.50`];
  // The second look can read one of the cells only.
  const look = line => /Copper pipe/.test(line) ? { value: '2', label: 'Howmany' } : undefined;
  const [record] = await scan(pages, [{ ...facts, subtotal: null, rows: rows.map(row => ({ ...row, amount: null })) }], { numbers: ['A-1', 'A-1'], roles: ['start', 'continues'], look });
  assert.deepEqual([record.pages, record.children.lines.map(line => line.quantity), record.review.filter(({ path }) => /quantity/.test(path))], [[1, 2], [2, 3], []]);
});

test('a border that OCR reads as a digit of the number is settled by the second look', async () => {
  const page = `${head.replace('A-1', '12026-3652')}\n${table}`;
  const read = value => one(page, { ...facts, invoice_number: '2026-3652' }, { look: () => ({ value, label: 'Invoice No:' }) });
  const settled = await read('2026-3652');
  assert.deepEqual([settled.data.invoice_number, settled.review], ['2026-3652', []]);
  const open = await read('12026-3652');
  assert.deepEqual(reasons(open, null), ['several-documents']);
});

test('one spelling of the name of a company counts for all of its documents', async () => {
  const page = number => `${head.replace('A-1', `A-${number}`).replace('Alder Electric', 'Alder Electric Ltd')}\n${table}\nJob ${number * 1111}`;
  const vendors = ['Alder Electric Ltd', 'Alder Electric Ltd', 'Alder Electric Ltd', 'Alder Electric Ltd.'];
  const records = await scan([1, 2, 3, 4].map(page), vendors.map((vendor, index) => ({ ...facts, vendor, invoice_number: `A-${index + 1}` })), { numbers: ['A-1', 'A-2', 'A-3', 'A-4'] });
  assert.deepEqual(records.map(({ data }) => data.vendor), Array(4).fill('Alder Electric Ltd'));
  // The period stays if the page shows it.
  const printed = await scan([page(1), page(2), page(3), page(4).replace('Ltd', 'Ltd.')], vendors.map((vendor, index) => ({ ...facts, vendor, invoice_number: `A-${index + 1}` })), { numbers: ['A-1', 'A-2', 'A-3', 'A-4'] });
  assert.equal(printed[3].data.vendor, 'Alder Electric Ltd.');
});

test('dirt behind the name of an item is not a period', async () => {
  const answer = { ...facts, rows: [{ ...rows[0], description: 'Copper pipe.' }, rows[1]] };
  assert.equal((await one(`${head}\n${table}`, answer)).children.lines[0].description, 'Copper pipe');
  assert.equal((await one(`${head}\n${table.replace('Copper pipe', 'Copper pipe.')}`, answer)).children.lines[0].description, 'Copper pipe.');
});

test('a misread rate of the tax is not a currency', async () => {
  const record = await one(`${head}\n${table.replace('Tax |', 'VAT €% |')}`);
  assert.deepEqual([record.data.currency, record.data.tax, record.review], ['USD', 3.5, []]);
  const euros = await one(`${head}\n${table.replace('$38.50', '€38.50')}`, { ...facts, total: '€38.50', currency: '€' });
  assert.equal(euros.data.currency, 'EUR');
});

test('one damaged text that no value uses does not make a copy another document', async () => {
  const page = `${head}\nCairns QLD 4870 | PO No | 5637383\n${table}`;
  const answer = { ...facts, po_number: '5637383' };
  const files = (other, second = answer) => scan([page, other], [answer, second], { numbers: ['A-1', 'A-1'] });
  const damaged = page.replace('Cairns QLD 4870', 'CalinziotD 2870');
  assert.deepEqual((await files(damaged)).map(record => [record.pages, record.review]), [[[1], []]]);
  // A sentence that the checks drop is not another value.
  const sentence = 'Kindly settle this invoice by 30 Apr 2026.';
  const due = { ...answer, due_date: '30 Apr 2026' };
  assert.equal((await scan([page, damaged].map(text => `${text}\nDue Date | 30 Apr 2026\n${sentence}`), [due, { ...due, payment_terms: sentence }], { numbers: ['A-1', 'A-1'] })).length, 1);
  // Another title, another amount, or two damaged texts make another document.
  for (const other of [damaged.replace('$38.50', '$38.60'), damaged.replace('Copper pipe', 'Garden fence'), page.replace('Cairns QLD 4870', 'Credit Note 4870')]) assert.equal((await files(other)).length, 2, other);
});

test('a customer that OCR misread is corrected, although the address of the delivery shows the name', async () => {
  const page = `${head}\nBill To | Ship To\nParksjde Fanily Practlce | Parkside Family Practice\n${table}`;
  const answer = { ...facts, customer: 'Parkside Family Practice' };
  const record = await one(page, answer, { look: () => ({ value: 'Parkside Family Practice', label: 'Bill To' }) });
  assert.deepEqual([record.data.customer, record.review], ['Parkside Family Practice', []]);
  const open = await one(page.replace('Parksjde Fanily Practlce', 'Harbor Hotel'), answer, { look: () => ({ value: 'Parkside Family Practice', label: 'Bill To' }) });
  assert.ok(reasons(open, 'customer').length > 0);
});

test('a due date with an unknown label keeps the open order of the day and the month', async () => {
  const page = `${head}\nKindly remit | 04/03/2026\n${table}`;
  const answer = { ...facts, due_date: '04/03/2026' };
  const record = await one(page, answer, { look: line => /due date/.test(line) ? { value: '04/03/2026', label: 'Kindly remit' } : undefined });
  assert.deepEqual(record.review.map(({ path, reason, message }) => [path, reason, /day and month/.test(message)]), [['due_date', 'ambiguous', true]]);
});

test('the question about a total goes to the last page of the document', async () => {
  const pages = [`${head}\n${table.split('\n').slice(0, 2).join('\n')}`, `Alder Electric\n${table.split('\n').filter((_, index) => index !== 1).join('\n')}`];
  const requests = [];
  await scan(pages.map(page => page.replace('Total |', 'Altogether |')), [{ ...facts, total: null }], { numbers: ['A-1', 'A-1'], roles: ['start', 'continues'], requests, look: () => ({ value: '$38.50', label: 'Altogether' }) });
  const question = requests.find(({ images }) => images);
  assert.match(question.input, /total/);
  assert.equal((await sharp(question.images[0].data).metadata()).height, 610);
});

test('a closer look at a number that starts with "1" can show the letter "I"', async () => {
  const page = `${head.replace('A-1', '1539913')}\n${table}`;
  const answer = { ...facts, invoice_number: '1539913' };
  const requests = [];
  const read = value => one(page, answer, { requests, look: () => ({ value, label: 'Invoice No:' }) });
  const doubt = await read('I539913');
  assert.deepEqual([doubt.data.invoice_number, reasons(doubt, 'invoice_number')], [null, ['ambiguous']]);
  assert.doesNotMatch(requests[0].input + requests[0].instructions, /539913/);
  // The same number, and the number of something else on the line, change nothing.
  for (const value of ['1539913', '2414964', null]) {
    const record = await read(value);
    assert.deepEqual([record.data.invoice_number, record.review], ['1539913', []], String(value));
  }
  // Other numbers need no closer look.
  requests.length = 0;
  await one(`${head}\n${table}`, facts, { requests, look: () => ({ value: 'I-1', label: null }) });
  assert.equal(requests.length, 0);
});

const items = `Quantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\n3 | Pump seal kit | 5.00 | 15.00`;
/** Text without OCR. Each item gets the line that has its name. */
const onText = (content, answer = facts, assume = {}) => record(content, { ...answer, rows: answer.rows.map(row => ({ ...row, line: content.split('\n').findIndex(line => line.includes(row.description)) + 1 })) }, { assume: { dollar: 'USD', ...assume }, pages: { 1: [start(null)] } });

test('a subtotal with an unknown name that passed is not a missed item', async () => {
  const page = `${head}\n${items}\nValue of Goods | | | 35.00\nTax | | | 3.50\nTotal | | | $38.50`;
  const right = await onText(page);
  assert.deepEqual([right.data.subtotal, right.review], [35, []]);
  // An amount that is not the sum of the items can be a missed item.
  const missed = await onText(page.replace('Value of Goods | | | 35.00', 'Garden hose | | | 35.00').replace('$38.50', '$73.50'), { ...facts, subtotal: null, total: '$73.50' });
  assert.ok(reasons(missed, 'lines').includes('uncited-amount'));
});

test('the other rows show which column has the price, if a quantity looks like an amount', async () => {
  const page = (quantity, price) => `${head}\nCount | Thing | Eachone | Lines\n2 | Copper pipe | 10.00 | 20.00\n${quantity} | Pump seal kit | ${price} | 13.50\nTotal | | | $33.50`;
  const answer = row => ({ ...facts, subtotal: null, tax: null, total: '$33.50', rows: [rows[0], { ...rows[1], amount: '13.50', ...row }] });
  const right = await onText(page('2.25', '6.00'), answer({ quantity: '2.25', unit_price: '6.00' }));
  assert.deepEqual([right.children.lines.map(line => [line.quantity, line.unit_price]), right.review], [[[2, 10], [2.25, 6]], []]);
  // The model changed the two columns.
  const wrong = await onText(page('2.25', '6.00'), answer({ quantity: '6.00', unit_price: '2.25' }));
  assert.ok(reasons(wrong, 'lines[1].unit_price').length > 0);
  // Without another row, nothing shows it.
  const alone = await onText(page('2.25', '6.00').replace('2 | Copper pipe | 10.00 | 20.00\n', '').replace('$33.50', '$13.50'), { ...answer({ quantity: '2.25', unit_price: '6.00' }), total: '$13.50', rows: [{ ...rows[1], quantity: '2.25', unit_price: '6.00', amount: '13.50' }] });
  assert.ok(reasons(alone, 'lines[0].unit_price').length > 0);
});

test('the number of a tax registration or of a delivery is not a lost amount', async () => {
  const answer = { ...facts, tax: null, subtotal: '35.00', total: '$35.00' };
  const page = extra => `${head}\n${extra}\n${items}\nSubtotal | | | 35.00\nTotal | | | $35.00`;
  for (const extra of ['GST Reg. No. | 84-1724008', 'Delivery Note | DN72318', 'Delivery Date | 2026-02-01', 'VAT Number | 84-1724008']) assert.deepEqual((await one(page(extra), answer)).review, [], extra);
  for (const [extra, path] of [['GST | x.z0', 'tax'], ['Delivery | IS.z', 'shipping']]) assert.deepEqual(reasons(await one(page(extra), answer), path), ['maybe-missed'], extra);
});

test('the number of a bank account is not a payment', async () => {
  const page = `${head}\nAmount Payable: $38.50`;
  const answer = { ...facts, subtotal: null, tax: null, rows: [] };
  for (const line of ['Please make payment by bank transfer to account 40-11-62 77120934.', 'Payment by bank transfer to IBAN 40116277120934']) {
    const record = await one(`${page}\n${line}`, answer);
    assert.deepEqual([record.data.total, record.review], [38.5, []], line);
  }
  assert.ok(reasons(await one(`${page}\nPayment by bank transfer 20.00`, answer), 'total').length > 0);
});

test('the second look finds a charge that the first answer does not have, if the total does not add up', async () => {
  const page = `${head}\n${table.replace('Tax |', 'Handling | | | 9.95\nTax |').replace('$38.50', '$48.45')}`;
  const answer = { ...facts, total: '$48.45' };
  const record = await one(page, answer, { look: line => /shipping/.test(line) ? { value: '9.95', label: 'Handling' } : undefined });
  assert.deepEqual([record.data.shipping, record.review], [9.95, []]);
  const open = await one(page, answer, { look: line => /shipping/.test(line) ? { value: '8.95', label: 'Handling' } : undefined });
  assert.ok(open.review.length > 0);
});

test('a correction of an amount does not change the same number in a sentence', async () => {
  const page = `${head}\n${table.replace('Tax |', 'Haulage | | | 15.00\nTax |').replace('$38.50', '$53.50')}\nPayment due within 15 days.`;
  const record = await one(page, { ...facts, shipping: '15.00', total: '$53.50', payment_terms: 'Payment due within 15 days.' }, { look: line => /shipping/.test(line) ? { value: '15.00', label: 'Haulage' } : undefined });
  assert.deepEqual([record.data.shipping, record.data.payment_terms, record.review], [15, 'Payment due within 15 days.', []]);
});

test('a few misread euro signs are not another currency', async () => {
  const euros = `${head}\n${table}`.replaceAll('$', '').replace(/(\d+\.\d\d)(?= \||$)/gm, '€$1');
  const answer = { ...facts, currency: '€', total: '€38.50' };
  const record = await one(euros.replace('€5.00', '¢5.00'), answer);
  assert.deepEqual([record.data.currency, record.review], ['EUR', []]);
  assert.ok(reasons(await one(euros.replace('€5.00', '$5.00'), answer), 'currency').length > 0);
});

test('the name of an item gets the printed number back that the model left out', async () => {
  const page = `${head}\n${table.replace('Copper pipe', 'Labour, 2 technicians')}`;
  const answer = { ...facts, rows: [{ ...rows[0], description: 'Labour, technicians' }, rows[1]] };
  assert.equal((await one(page, answer)).children.lines[0].description, 'Labour, 2 technicians');
  // If two printed names differ in the number only, nothing shows which one is meant.
  const both = `${head}\n${table.replace('Copper pipe', 'Labour, 2 technicians').replace('Pump seal kit', 'Labour, 3 technicians')}`;
  assert.equal((await one(both, { ...facts, rows: [answer.rows[0], { ...rows[1], description: 'Labour, 3 technicians' }] })).children.lines[0].description, 'Labour, technicians');
});

test('an invoice with unknown labels gets a closer look and not the readings of a receipt', async () => {
  const page = `${head}\nBooked For | Harbor Hotel\nFunds Wanted | 2026-03-05\n${table}`;
  const tasks = [];
  const lines = page.split('\n').map((line, index) => lineOf(line, index + 1, 1));
  const answer = { ...facts, customer: 'Harbor Hotel', due_date: '2026-03-05' };
  const provider = { name: 'fake', async complete({ task, input, responseSchema }) {
    tasks.push(task);
    if (task === 'split') return { output: { pages: [{ page: 1, segments: [start(null, { number: 'A-1' })] }] } };
    if (task === 'label') return meantBy(input);
    if (task === 'look') return { output: { answers: input.split('\n').filter(line => /^\d+\. Image/.test(line)).map((line, index) => ({ question: index + 1, ...(/customer/.test(line) ? { value: 'Harbor Hotel', label: 'Booked For' } : { value: '2026-03-05', label: 'Funds Wanted' }) })) } };
    const { rows: list, ...fields } = answer;
    return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items: item, properties }]) => [key, type === 'object' ? { value: fields[key] ?? null, ...(properties?.page ? { page: null } : {}) } : list.map(row => ({ ...Object.fromEntries(Object.keys(item.properties).map(name => [name, null])), ...row }))])) };
  } };
  const { records } = await extractPages([{ page: 1, images: [blank], words: [wordsOf(page)], lines }], { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 });
  assert.deepEqual([tasks, records[0].data.due_date, records[0].review], [['split', 'extract', 'look', 'label'], '2026-03-05', []]);
});

test('the due date is not a second form of the invoice date', async () => {
  const page = `${head.replace('2026-02-03', '06/05/2026')}\nDue Date: 05/06/2026\n${table}`;
  const record = (await scan([page], [{ ...facts, issue_date: '06/05/2026', due_date: '05/06/2026' }, facts], { numbers: ['A-1'] }))[0];
  assert.ok(record.review.every(({ message }) => !/Another date/.test(message)), JSON.stringify(record.review));
  const ordered = await onText(page, { ...facts, issue_date: '06/05/2026', due_date: '05/06/2026' }, { dateOrder: 'DMY' });
  assert.deepEqual([ordered.data.issue_date, ordered.data.due_date, ordered.review], ['2026-05-06', '2026-06-05', []]);
});

test('savings on an invoice are its discount, if the second look and the sum agree', async () => {
  const page = `${head}\n${table.replace('Tax |', 'Savings | | | -5.00\nTax |').replace('$38.50', '$33.50')}`;
  const answer = { ...facts, discount: '-5.00', total: '$33.50' };
  const record = await one(page, answer, { look: () => ({ value: '-5.00', label: 'Savings' }) });
  assert.deepEqual([record.data.discount, record.review], [-5, []]);
  assert.ok((await one(page, answer, { look: () => ({ value: '-6.00', label: 'Savings' }) })).review.length > 0);
});

test('the rows that prove themselves show what the columns with other names hold', async () => {
  const named = (names, lines = '2 | Copper pipe | 10.00 | 20.00\n3 | Pump seal kit | 5.00 | 15.00') => `${head}\n${names}\n${lines}\nSubtotal | | | 35.00\nTax | | | 3.50\nTotal | | | $38.50`;
  for (const names of ['# Units | Work done | Unit fee | Cost', 'Goods supplied | Qty Supplied | Price each | Value', 'Scope | Amt Ordered | Rate per Unit | Line Sum']) {
    const lines = names.startsWith('#') ? undefined : 'Copper pipe | 2 | 10.00 | 20.00\nPump seal kit | 3 | 5.00 | 15.00';
    const record = await onText(named(names, lines), facts);
    assert.deepEqual([record.children.lines.map(line => [line.quantity, line.unit_price, line.amount]), record.review], [[[2, 10, 20], [3, 5, 15]], []], names);
  }
  // Two names that stand in one cell are two columns.
  const header = names => tableHeader({ ...lineOf(names, 1, 1), fromImage: false })?.map(({ concept }) => concept);
  assert.deepEqual(header('Service Date | Our Effort | Rate per Unit Qty Supplied | Cost'), ['date', 'unknown', 'price', 'quantity', 'amount']);
  assert.deepEqual(header('Description | Quantity | Unit Price | Amount'), ['description', 'quantity', 'price', 'amount']);
});

test('a quantity such as 7.5 between amounts with a decimal comma is a quantity if the row proves it', async () => {
  const page = `${head}\nQuantity | Description | Unit Price | Amount\n7.5 | Copper pipe | 1.010,00 € | 7.575,00 €\n2 | Pump seal kit | 494,00 € | 988,00 €\nTotal | | | 8.563,00 €`;
  const answer = { ...facts, subtotal: null, tax: null, currency: '€', total: '8.563,00 €', rows: [{ quantity: '7.5', description: 'Copper pipe', unit_price: '1.010,00 €', amount: '7.575,00 €' }, { quantity: '2', description: 'Pump seal kit', unit_price: '494,00 €', amount: '988,00 €' }] };
  const record = await onText(page, answer);
  assert.deepEqual([record.children.lines[0].quantity, record.review], [7.5, []]);
  const wrong = await onText(page.replace('7.5 |', '7.6 |'), { ...answer, rows: [{ ...answer.rows[0], quantity: '7.6' }, answer.rows[1]] });
  assert.ok(wrong.review.length > 0);
});

test('light words in a dark band become dark words on white paper', () => {
  const [width, height] = [1200, 900];
  const paint = (pixels, tone, x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) pixels.fill(tone, y * width + x0, y * width + x1); };
  const words = (pixels, tone, top) => { for (let x = 140; x < 1000; x += 24) if (x % 240 < 170) { paint(pixels, tone, x, top, x + 4, top + 22); paint(pixels, tone, x, top + 18, x + 14, top + 22); } };
  const page = new Uint8Array(width * height).fill(250);
  paint(page, 40, 100, 200, 1100, 250);
  words(page, 245, 214);
  words(page, 20, 414);
  const out = withoutDarkBands(page, width, height);
  const at = (x, y) => out[y * width + x];
  assert.ok(at(141, 220) < 110, `a letter of the band is ${at(141, 220)}`);
  assert.ok(at(150, 220) > 200, `the band is ${at(150, 220)}`);
  assert.ok(at(141, 420) < 40 && at(150, 420) > 200, 'dark letters on paper stay');
  // A page without a band stays as it is.
  const plain = new Uint8Array(width * height).fill(250);
  words(plain, 20, 414);
  assert.deepEqual(withoutDarkBands(plain, width, height), plain);
});

test('the number of a quote on an invoice is a reference', async () => {
  for (const line of ['Quote Ref.: Q-4601', 'Quote No. | Q-4601', 'Quotation Number: 4601']) {
    const page = `${head}\n${line}\n${table}`;
    assert.deepEqual([line, (await onText(page)).review, (await one(page)).review], [line, [], []]);
  }
});

test('other names of the subtotal, the total and the number of an invoice', async () => {
  const net = await onText(`${head}\n${table.replace('Total | | | $38.50', 'Net to pay | | | $38.50')}`);
  assert.deepEqual([net.data.total, net.review], [38.5, []]);
  // The model leaves the subtotal out. The sum of the items shows it.
  const page = `${head}\n${table.replace('Subtotal', 'Taxable Amount')}`;
  const left = await onText(page, { ...facts, subtotal: null });
  assert.deepEqual([left.data.subtotal, left.sources.subtotal?.text.includes('35.00'), left.review], [35, true, []]);
  const other = await onText(page.replace('| 35.00', '| 34.00'), { ...facts, subtotal: null });
  assert.equal(other.data.subtotal, null);
  const look = () => ({ value: '35.00', label: 'Taxable Amount' });
  assert.deepEqual((await one(page, facts, { look })).review, []);
});

test('"Reference invoice" is the number of an invoice, and on a credit note it is another document', async () => {
  const look = () => ({ value: 'A-1501', label: 'Reference Invoice' });
  const page = `${head.replace('Invoice No: A-1', 'Reference Invoice | A-1501')}\n${table}`, answer = { ...facts, invoice_number: 'A-1501' };
  const record = await one(page, answer, { look });
  assert.deepEqual([record.data.invoice_number, record.review], ['A-1501', []]);
  assert.ok((await one(`Credit Note\n${page}`, answer, { look })).review.length > 0);
});

test('the customer is not the company that the line above names for the payment, and a contact is not a part of the name', async () => {
  const page = `${head}\n${table}\nMake checks payable to Alder Electric\nHarbor Hotel`;
  assert.ok(reasons(await onText(page, { ...facts, customer: 'Harbor Hotel' }), 'customer').includes('no-label'));
  for (const contact of ['c/o Dana Wells', 'Attn: Dana Wells']) {
    const record = await onText(`${head}\nBill To\nHarbor Hotel\n${contact}\n${table}`, { ...facts, customer: `Harbor Hotel ${contact}` });
    assert.deepEqual([record.data.customer, record.review], ['Harbor Hotel', []], contact);
  }
});

test('terms of payment behind their label are complete', async () => {
  const page = line => `${head}\n${line}\n${table}`;
  const record = await onText(page('Settlement Terms Net 60'), { ...facts, payment_terms: 'Net 60' });
  assert.deepEqual([record.data.payment_terms, record.review], ['Net 60', []]);
  assert.ok(reasons(await onText(page('Late charges after Net 60'), { ...facts, payment_terms: 'Net 60' }), 'payment_terms').length > 0);
});

test('the only item of an invoice is missed, although the subtotal has the same amount', async () => {
  const page = `${head}\nDescription | Quantity | Unit Price | Amount\nCopper pipe | 1.5 | 20.00 | 30.00\nTotal of Items | | | 30.00\nTax | | | 3.00\nTotal | | | $33.00`;
  const answer = { ...facts, subtotal: '30.00', tax: '3.00', total: '$33.00', rows: [{ ...rows[0], quantity: '1.5', unit_price: '20.00', amount: '30.00' }] };
  assert.deepEqual((await onText(page, answer)).review, []);
  assert.deepEqual(reasons(await onText(page, { ...answer, rows: [] }), 'lines'), ['uncited-amount']);
});

test('a due date that the model leaves out goes to a person, also if its label is not known', async () => {
  for (const line of ['Payment Required By: 2026-03-05', 'Remit By | 2026-03-05', 'Must Be Paid By | Sales person\n2026-03-05 | Dana Wells']) assert.deepEqual(reasons(await onText(`${head}\n${line}\n${table}`), 'due_date'), ['maybe-missed'], line);
  for (const line of ['Paid by card 2026-03-05', 'Payment received 2026-03-05', 'Ship by 2026-03-05']) assert.deepEqual(reasons(await onText(`${head}\n${line}\n${table}`), 'due_date'), [], line);
});

test('"Net" alone is not a term of payment', async () => {
  const page = line => `${head}\n${line}\n${table}`;
  const record = await onText(page('Net Due By: 2026-03-05'), { ...facts, due_date: '2026-03-05', payment_terms: 'Net' });
  assert.deepEqual([record.data.payment_terms, reasons(record, 'payment_terms')], [null, []]);
  const part = await onText(page('Net 30'), { ...facts, payment_terms: 'Net' });
  assert.deepEqual([part.data.payment_terms, reasons(part, 'payment_terms')], [null, ['partial-text']]);
});

test('OCR is sure of a wrong amount, and the sum shows the right one', async () => {
  const page = `${head}\nQuantity | Description | Unit Price | Amount\n15 | Pallet delivery to | 1.00 | 15.00\n | Dayton\n2 | Copper pipe | 10.00 | 20.00\nSubtotal | | | 35.00\nCartage | | | 156.00\nTotal | | | $50.00`;
  const answer = { ...facts, tax: null, shipping: '15.00', total: '$50.00', rows: [{ quantity: '15', description: 'Pallet delivery to Dayton', unit_price: '1.00', amount: '15.00' }, rows[0]] };
  const record = await one(page, answer, { look: () => ({ value: '15.00', label: 'Cartage' }) });
  assert.deepEqual([record.data.shipping, record.children.lines[0].unit_price, record.review], [15, 1, []]);
  // Without the proof, the difference stays.
  assert.ok((await one(page.replace('$50.00', '$51.00'), { ...answer, total: '$51.00' }, { look: () => ({ value: '15.00', label: 'Cartage' }) })).review.length > 0);
  const tax = await one(`${head}\n${table.replace('Tax | | | 3.50', 'G5T | | | 3.50')}`, facts, { look: () => ({ value: '3.50', label: 'GST:' }) });
  assert.deepEqual([tax.data.tax, tax.review], [3.5, []]);
});

test('amounts below the items that no field uses are not lost items if all sums agree', async () => {
  const page = `${head}\n${table.replace('Subtotal', 'Insurance value | | | 12.00\nSubtotal')}`;
  assert.deepEqual((await onText(page)).review, []);
  assert.ok((await onText(page.replace('$38.50', '$50.50'), { ...facts, total: '$50.50' })).review.length > 0);
});

test('a name over several lines is corrected in each of its lines', async () => {
  const printed = (first, second) => `${head}\nDescription | Quantity | Unit Price | Amount\n${first} | 2 | 10.00 | 20.00\n${second}\nPump seal kit | 3 | 5.00 | 15.00\nSubtotal | | | 35.00\nTax | | | 3.50\nTotal | | | $38.50`;
  const answer = { ...facts, rows: [{ ...rows[0], description: 'Mortar mix type S, 80 lb' }, rows[1]] };
  const look = () => ({ value: 'Mortar mix type S, 80 lb', label: 'Description' });
  for (const [first, second] of [['Mortar mix type S,', '80 1b'], ['Mortar mix type S,', '801b'], ['28 December 2025 Mortar mix type S,', '80 1b']]) {
    const record = await one(printed(first, second), answer, { look });
    assert.deepEqual([record.children.lines[0].description, record.review], ['Mortar mix type S, 80 lb', []], `${first} ${second}`);
  }
  assert.ok((await one(printed('Mortar mix type S,', '30 1b'), answer, { look })).review.length > 0);
});

test('a hyphen between two numbers in the name of an item stays', async () => {
  const page = `${head}\n${table.replace('Copper pipe', 'Pressure gauge 0-100 psi')}`;
  const record = await one(page, { ...facts, rows: [{ ...rows[0], description: 'Pressure gauge 0–100 psi' }, rows[1]] });
  assert.deepEqual([record.children.lines[0].description, record.review], ['Pressure gauge 0-100 psi', []]);
});

test('page numbers that OCR misread are read from the other pages of the document', async () => {
  const part = (item, page) => `Alder Electric | Invoice No: A-1501\n${item}\n${page}`;
  const pages = numbers => [`${head.replace('A-1', 'A-1501')}\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\n${numbers[0]}`, part('3 | Pump seal kit | 5.00 | 15.00', numbers[1]), part('Subtotal | | | 35.00\nTax | | | 3.50\nTotal | | | $38.50', numbers[2])];
  const read = async numbers => (await scan(pages(numbers), [{ ...facts, invoice_number: 'A-1501' }], { numbers: ['A-1501', 'A-1501', 'A-1501'], roles: ['start', 'continues', 'continues'] }))[0];
  for (const numbers of [['lof3', '20f3', '3 of 3'], ['lots', '2 of 5', '3 of 5'], ['1of3', '2013', '3013']]) {
    const record = await read(numbers);
    const flags = record.review.filter(({ reason }) => reason === 'page-missing');
    assert.equal(flags.length, numbers[1] === '2 of 5' ? 1 : 0, numbers.join(', '));
    if (flags[0]) assert.match(flags[0].message, /page 4, 5 was/);
  }
  assert.ok((await read(['1 of 3', '9013', '3 of 3'])).review.some(({ reason }) => reason === 'page-missing'));
});

test('a misread quantity is corrected, although another column of the row has the same number', async () => {
  const page = `${head}\nCode | Description | Quantity | Unit Price | Amount\n1 | Copper pipe | if | 20.00 | 20.00\n2 | Pump seal kit | 3 | 5.00 | 15.00\nTotal | | | | $35.00`;
  const answer = { ...facts, subtotal: null, tax: null, total: '$35.00', rows: [{ ...rows[0], quantity: '1', unit_price: '20.00' }, rows[1]] };
  const record = await one(page, answer);
  assert.deepEqual([record.children.lines[0].quantity, record.review], [1, []]);
  // The printed quantity is another number.
  assert.ok((await one(page.replace('| if |', '| 4 |'), answer)).review.length > 0);
});

test('a net total that is the sum of the items is the subtotal, also if it is the same as the total', async () => {
  const page = label => `${head}\n${table.replace('Subtotal', label).replace('Tax | | | 3.50\n', '').replace('38.50', '35.00')}`;
  const answer = { ...facts, subtotal: null, tax: null, total: '$35.00' };
  for (const label of ['Net Invoice Total', 'Value of Goods', 'Items Total']) {
    const record = await onText(page(label), answer);
    assert.deepEqual([record.data.subtotal, record.data.total, record.review], [35, 35, []], label);
  }
  // The model returned it, and only its name was not known.
  const known = await onText(page('Net'), { ...answer, subtotal: '35.00' });
  assert.deepEqual([known.data.subtotal, known.review], [35, []]);
  // A second total and the amount to pay are not a sum before the tax.
  for (const label of ['Invoice Value', 'Net Payable']) assert.equal((await onText(page(label), answer)).data.subtotal, null, label);
});

test('a subtotal that a page takes over from the page before it is not the subtotal of the document', async () => {
  const page = `${head}\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\nSubtotal b/f | | | 20.00\n3 | Pump seal kit | 5.00 | 15.00\nNet Invoice Total | | | 35.00\nTax | | | 3.50\nTotal | | | $38.50`;
  const record = await onText(page, { ...facts, subtotal: '20.00' });
  assert.deepEqual([record.data.subtotal, record.review], [35, []]);
  // The same if an item is missing, so the sums say nothing.
  const lost = await onText(page, { ...facts, subtotal: '20.00', rows: [rows[0]] });
  assert.deepEqual([lost.data.subtotal, reasons(lost, 'subtotal')], [null, ['label-mismatch']]);
  // The items do not prove the other amount.
  assert.ok((await onText(page.replace('| 35.00', '| 36.00'), { ...facts, subtotal: '20.00' })).review.length > 0);
});

test('the day of the work in front of a name is not a part of the name, if the table has a column for it', async () => {
  const page = header => `${head}\n${header} | Quantity | Unit Price | Amount\n25 September 2025 Copper pipe | 2 | 10.00 | 20.00\n24 September 2025 Pump seal kit | 3 | 5.00 | 15.00\nSubtotal | | | 35.00\nTax | | | 3.50\nTotal | | | $38.50`;
  const answer = { ...facts, rows: rows.map((row, index) => ({ ...row, description: `2${5 - index} September 2025 ${row.description}` })) };
  const names = record => record.children.lines.map(({ description }) => description);
  const record = await onText(page('Service Date | Description'), answer);
  assert.deepEqual([names(record), record.review], [['Copper pipe', 'Pump seal kit'], []]);
  assert.equal(names(await onText(page('Description'), answer))[0], '25 September 2025 Copper pipe');
});

test('a freight row with a quantity and a price is an item, if the subtotal proves it', async () => {
  const page = `${head}\nProducts | Quantity | Unit Price | Subtotal\nCopper pipe | 2 | 10.00 | 20.00\nFreight, LTL, 3 | 2.25 | 4.00 | 9.00\npallets\nPump seal kit | 3 | 5.00 | 15.00\nNet amount | | | 44.00\nTax | | | 3.50\nTotal | | | $47.50`;
  const answer = { ...facts, subtotal: '44.00', shipping: '9.00', total: '$47.50' };
  for (const read of [onText, one]) {
    const record = await read(page, answer);
    assert.deepEqual([record.data.shipping, record.children.lines.map(({ description, quantity, amount }) => [description, quantity, amount]), record.review],
      [null, [['Copper pipe', 2, 20], ['Freight, LTL, 3 pallets', 2.25, 9], ['Pump seal kit', 3, 15]], []]);
  }
  // Below the subtotal, the freight is a charge of the document.
  const charge = await onText(`${head}\n${table.replace('Tax | | | 3.50', 'Tax | | | 3.50\nFreight | | | 9.00').replace('38.50', '47.50')}`, { ...facts, shipping: '9.00', total: '$47.50' });
  assert.deepEqual([charge.data.shipping, charge.children.lines.length, charge.review], [9, 2, []]);
});

test('two names of columns that touch each other are two names', () => {
  const names = (header, values) => tidyLines([lineOf(header, 1, 1), lineOf(values, 2, 1)])[0].segments.map(({ text }) => text);
  assert.deepEqual(names('Invoice No | Date | Customer Order RefVendor ID', 'A-1501 | 2026-02-03 | PO-59813 | 41686-7'), ['Invoice No', 'Date', 'Customer Order Ref', 'Vendor ID']);
  // The line below has no value for a second name.
  assert.deepEqual(names('Invoice No | Date | Sold by McAdam', 'A-1501 | 2026-02-03 | Dana'), ['Invoice No', 'Date', 'Sold by McAdam']);
});

test('other names of the invoice number and of the due date, and a dark spot in front of a value', async () => {
  const number = await one(`${head.replace('Invoice No: A-1', 'Inv Ref No | A-1501')}\n${table}`, { ...facts, invoice_number: 'A-1501' }, { look: () => ({ value: 'A-1501', label: 'Inv Ref No' }) });
  assert.deepEqual([number.data.invoice_number, number.review], ['A-1501', []]);
  const page = `${head}\nMust Be Paid By | 2026-03-05\n${table}`;
  const due = await one(page, { ...facts, due_date: '2026-03-05' }, { look: () => ({ value: '2026-03-05', label: 'Must Be Paid By' }) });
  assert.deepEqual([due.data.due_date, due.review], ['2026-03-05', []]);
  assert.ok((await one(page.replace('Must Be Paid By', 'Paid On'), { ...facts, due_date: '2026-03-05' }, { look: () => ({ value: '2026-03-05', label: 'Paid On' }) })).review.length > 0);
  const spot = await one(`${head}\n${table.replace('Total | | | $38.50', 'Total | oo | $38.50')}`);
  assert.deepEqual([spot.data.total, spot.review], [38.5, []]);
});

test('two scans are copies, although dirt covers a part of a name in one of them', async () => {
  const names = page => page.replace('Pump seal kit', 'Filter 16x25x1, MERV 11');
  const answer = { ...facts, po_number: '9553839', rows: [rows[0], { ...rows[1], description: 'Filter 16x25x1, MERV 11' }] };
  const page = names(`${head}\nYour P.O.: 9553839\n${table}`);
  // A second reading of the page shows the complete name.
  const read = other => scan([page, other], [answer, answer], { numbers: ['A-1', 'A-1'], second: [page, page], look: () => ({ value: '9553839', label: 'Your P.O.' }) });
  const records = await read(page.replace('MERV 11', 'MERV x').replace('P.O.', 'P.0.').concat('\nB'));
  assert.deepEqual(records.map(record => [record.pages, record.review]), [[[1], []]]);
  assert.equal((await read(page.replace('9553839', '9553839\nReplaces the invoice of January'))).length, 2);
});

test('"Pay this amount" on the payment slip is the balance, and a total alone is not', async () => {
  const answer = { ...facts, balance_due: '$38.50' };
  const slip = await one(`${head}\n${table}\nPay this amount: $38.50`, answer);
  assert.deepEqual([slip.data.total, slip.data.balance_due, slip.review], [38.5, 38.5, []]);
  // After a payment, the total is not the balance.
  assert.ok((await one(`${head}\n${table}\nPayments received | | | 10.00\nPay this amount: $28.50`, { ...answer, amount_paid: '10.00' })).review.length > 0);
});

test('a name that a wide space cuts in two cells is corrected in both of them', async () => {
  const page = `${head}\n${table}`.replace('2 | Copper pipe | 10.00 | 20.00', '2 | Alfalfa pellets, | 40 1b | 10.00 | 20.00').replace('Quantity | Description | Unit', 'Quantity | Description | | Unit').replace('3 | Pump seal kit |', '3 | Pump seal kit | |');
  const answer = name => ({ ...facts, rows: [{ ...rows[0], description: name }, rows[1]] });
  const record = await one(page, answer('Alfalfa pellets, 40 lb'));
  assert.deepEqual([record.children.lines[0].description, record.review], ['Alfalfa pellets, 40 lb', []]);
  assert.ok((await one(page, answer('Alfalfa pellets, 60 lb'))).review.length > 0);
});

test('a long invoice that prints its number on each page is not checked again for each page', async () => {
  const checksOf = async count => {
    const items = Array.from({ length: count }, (_, page) => [1, 2].map(row => ({ quantity: '2', description: `Copper pipe ${page + 1}-${row}`, unit_price: '10.00', amount: '20.00' })));
    const total = `$${(count * 40).toLocaleString('en-US')}.00`;
    const pages = items.map((list, page) => `Alder Electric | Reference | A-1501 | Sheet ${page + 1} / ${count}${page ? '' : '\nDate: 2026-02-03'}\nQuantity | Description | Unit Price | Amount\n${list.map(row => Object.values(row).join(' | ')).join('\n')}${page === count - 1 ? `\nTotal | | | ${total}` : ''}`);
    const answers = Array.from({ length: Math.ceil(count / 6) }, (_, part) => ({ ...(part ? {} : { vendor: 'Alder Electric', invoice_number: 'A-1501', issue_date: '2026-02-03', currency: '$' }), total: part * 6 + 6 >= count ? total : null, rows: items.slice(part * 6, part * 6 + 6).flat() }));
    let reads = 0;
    // Each check of the record reads the sums of the schema.
    const schema = { ...invoice, get checks() { reads += 1; return undefined; } };
    const [record] = await scan(pages, answers, { schema, numbers: pages.map(() => 'A-1501'), roles: pages.map((_, page) => page ? 'continues' : 'start'), look: () => ({ value: 'A-1501', label: 'Customer code' }) });
    assert.equal(record.children.lines.length, count * 2);
    return reads;
  };
  const [few, many] = [await checksOf(12), await checksOf(48)];
  assert.ok(many < few * 1.5, `${few} and ${many}`);
});

test('a sentence about a fee does not show the currency of the invoice', async () => {
  const euros = `${head}\n${table.replace('$38.50', '€38.50')}`, answer = { ...facts, total: '€38.50', currency: '€' };
  for (const sentence of ['Returned checks incur a $35.00 fee.', 'A $25 charge applies to orders below the minimum']) {
    const record = await one(`${euros}\n${sentence}`, answer);
    assert.deepEqual([record.data.currency, record.review], ['EUR', []], sentence);
  }
  for (const line of ['Total to pay in dollars with all fees is $41.00 today', 'Handling fee | $3.00']) assert.ok((await one(`${euros}\n${line}`, answer)).review.length > 0, line);
});

test('"Balance payable" is the final amount', async () => {
  const page = `${head}\n${table}\nBalance Payable | | | $38.50`, answer = { ...facts, balance_due: '$38.50' };
  const record = await one(page, answer);
  assert.deepEqual([record.data.total, record.data.balance_due, record.review], [38.5, 38.5, []]);
  assert.ok((await one(page.replace('Balance Payable', 'Prior Balance Payable'), answer)).review.length > 0);
});

test('a department or a suite behind the name of the customer is not a part of the name', async () => {
  for (const office of ['Accounts Payable Dept.', 'Accounts Payable', 'Purchasing Department', 'Dept. 31', 'Suite 204']) {
    const record = await one(`${head}\nBill To | Lakeview Schools ${office}\n${table}`, { ...facts, customer: `Lakeview Schools ${office}` });
    assert.deepEqual([record.data.customer, record.review], ['Lakeview Schools', []], office);
  }
  const whole = await one(`${head}\nBill To | Lakeview Health Department\n${table}`, { ...facts, customer: 'Lakeview Health Department' });
  assert.equal(whole.data.customer, 'Lakeview Health Department');
});

test('a decimal comma shows that the day comes first, if the due date fits', async () => {
  const page = `${head.replace('2026-02-03', '06.12.2025')}\nDue Date: 05.01.2026\n${table.replaceAll('.', ',')}`;
  const commas = text => text.replace('.', ',');
  const answer = { ...facts, issue_date: '06.12.2025', due_date: '05.01.2026', subtotal: '35,00', tax: '3,50', total: '$38,50', rows: rows.map(row => ({ ...row, unit_price: commas(row.unit_price), amount: commas(row.amount) })) };
  const record = await one(page, answer);
  assert.deepEqual([record.data.issue_date, record.data.due_date, record.review], ['2025-12-06', '2026-01-05', []]);
  // With a point, nothing shows the order.
  const points = await one(`${head.replace('2026-02-03', '06.07.2025')}\n${table}`, { ...facts, issue_date: '06.07.2025' });
  assert.deepEqual([points.data.issue_date, reasons(points, 'issue_date').length], [null, 1]);
});

test('a name that the answer cuts at the end of a line is complete, if all printed names that start like it agree', async () => {
  const items = [['24', '7.00', '168.00'], ['8', '10.00', '80.00'], ['2', '5.00', '10.00']];
  const page = (second = 'ft box') => `${head}\nQuantity | Description | Unit Price | Amount\n${items.map(([quantity, price, amount], at) => `${quantity} | Oak flooring, 22 sq | ${price} | ${amount}\n | ${at === 1 ? second : 'ft box'}`).join('\n')}\nSubtotal | | | 258.00\nTotal | | | $258.00`;
  const answer = name => ({ ...facts, subtotal: '258.00', tax: null, total: '$258.00', rows: items.map(([quantity, unit_price, amount], at) => ({ quantity, description: at === 1 ? name : 'Oak flooring, 22 sq ft box', unit_price, amount })) });
  for (const name of ['Oak flooring, 22 sq', 'Oak flooring, 22 sq ft']) {
    const record = await one(page(), answer(name));
    assert.deepEqual([record.children.lines[1].description, record.review], ['Oak flooring, 22 sq ft box', []], name);
  }
  // Another second line is another item.
  assert.notEqual((await one(page('ft roll'), answer('Oak flooring, 22 sq'))).children.lines[1].description, 'Oak flooring, 22 sq ft box');
  // A line of dirt below a name is not a part of it.
  const spot = await one(`${head}\nQuantity | Description | Unit Price | Amount\n2 | Same day courier | 10.00 | 20.00\n | ’\nTotal | | | $20.00`, { ...facts, subtotal: null, tax: null, total: '$20.00', rows: [rowOf('2', 'Same day courier', '10.00', '20.00')] });
  assert.deepEqual([spot.children.lines[0].description, spot.review], ['Same day courier', []]);
});

/** Three pages with a number on each, and a payment slip on the last one. */
const longInvoice = (slip, { carried = '', page = at => `Page ${at} of 3` } = {}) => [1, 2, 3].map(at => `Alder Electric | Invoice No: 10-94372\n${at === 1 ? 'Date: 2026-02-03\n' : ''}Quantity | Description | Unit Price | Amount
${at > 1 && carried ? `Brought forward | | | ${(at - 1) * 20}.00\n` : ''}2 | Copper pipe ${at} | 10.00 | 20.00\n${at === 3 ? `Subtotal | | | 60.00\nTotal Due | | | $60.00\n${slip}\n` : carried ? `Subtotal c/f | | | ${at * 20}.00\n` : ''}${page(at)}`);
const longAnswer = { ...facts, invoice_number: '10-94372', subtotal: '60.00', tax: null, total: '$60.00', rows: [1, 2, 3].map(at => ({ quantity: '2', description: `Copper pipe ${at}`, unit_price: '10.00', amount: '20.00' })) };
const long = async (pages, answer = longAnswer) => scan(pages, [answer], { numbers: pages.map(() => answer.invoice_number), roles: pages.map((_, at) => at ? 'continues' : 'start') });

test('a number that OCR misreads on the payment slip is not a second number', async () => {
  for (const number of ['1060-94372', '10-943 72', '10-994372']) {
    const [record] = await long(longInvoice(`Invoice No: ${number} | Amount enclosed`));
    assert.deepEqual([record.data.invoice_number, record.review], ['10-94372', []], number);
  }
  for (const number of ['10-94373', '10-94', '1060-94373']) assert.ok((await long(longInvoice(`Invoice No: ${number} | Amount enclosed`)))[0].review.length > 0, number);
});

test('a sum that a page takes over is no second subtotal and no earlier balance', async () => {
  const [record] = await long(longInvoice('', { carried: 'yes' }));
  assert.deepEqual([record.data.subtotal, record.data.total, record.review], [60, 60, []]);
  // Behind the items it can be the balance of another month.
  assert.ok((await long(longInvoice('Balance brought forward | | | 20.00')))[0].review.length > 0);
});

test('numbers that a tilted page moves to the next column are read in their order, if the row proves it', async () => {
  const tilted = row => `${head}\nDescription | Qty | Unit Price | Amount\nCopper pipe | 2 | 10.00 | 20.00\n${row}\nSubtotal | | | 35.00\nTax | | | 3.50\nTotal | | | $38.50`;
  const record = await one(tilted('Pump seal kit | 3~ | 5.00~ | 15.00'));
  assert.deepEqual([record.children.lines[1].quantity, record.children.lines[1].unit_price, record.review], [3, 5, []]);
  assert.ok((await one(tilted('Pump seal kit | 3~ | 5.10~ | 15.00'), { ...facts, rows: [rows[0], { ...rows[1], unit_price: '5.10' }] })).review.length > 0);
});

test('a second page without its first page goes to a person, and "Page: Tof 3" is the first page', async () => {
  const page = `Alder Electric\nInvoice No: A-1\nPayment is due by 2026-03-05\n${table}\nPage 2`;
  const [record] = await scan([page], [{ ...facts, issue_date: null, due_date: '2026-03-05' }], { numbers: ['A-1'], roles: ['continues'] });
  assert.ok(reasons(record, null).includes('page-missing'));
  const [complete] = await long(longInvoice('', { page: at => at === 1 ? 'Page: Tof 3' : `Page: ${at} of 3` }));
  assert.deepEqual(complete.review, []);
});

test('an answer without items goes to a person, also if the title looks like a header and a tax number like a total', async () => {
  const page = `Nutmeg Tree Service LLC | Tax Invoice\nInvoice No: A-1\nDate: 2026-02-03\nGST Reg. No. : 84-1564465\n${table}`;
  const answer = { ...facts, vendor: 'Nutmeg Tree Service LLC' };
  assert.deepEqual((await one(page, answer)).review, []);
  assert.ok((await one(page, { ...answer, rows: [] })).review.some(entry => entry.reason === 'uncited-amount'));
});

test('a complete label with a usual name counts, and the same words in a sentence do not', async () => {
  const concept = (text, kind) => labelIn(text, kind)?.concept ?? null;
  for (const [kind, wanted, labels] of [
    ['date', 'due', ['Settle by', 'Settle by: ', 'Last Date for Payment', 'To be paid by', 'Due Dt.', 'Net Due By']], ['date', 'issue', ['Raised On', 'Invoiced on:', 'Inv. Dt.', 'Date of Bill']], ['date', 'ship', ['Date of Supply', 'Despatched on']],
    ['code', 'order', ['P/O', 'P.O. #', "Buyer's Order No.", 'Your Order Ref']], ['code', 'invoice', ['Inv Ref No', 'Inv. No.', 'Credit Note No']], ['code', 'ship', ['E-Way Bill No.', 'Bill of Lading No', 'Delivery Challan No.']], ['code', 'tax-id', ['GSTIN/UIN', 'ABN', 'PAN No.']],
    ['party', 'customer', ['Bill-To', 'Buyer (Bill to)', 'Payer', 'M/s.', 'Invoiced Party']], ['party', 'ship-to', ['Consignee', 'Job Site', 'Place of Supply']], ['party', 'vendor', ['Make cheques payable to', 'Service Provider']],
    ['money', 'tax', ['CGST', 'SGST @ 9%', 'GST/HST', 'State Tax (6%)']], ['money', 'subtotal', ['Total Excl. VAT', 'Goods Value', 'Items total', 'Amount net of tax']], ['money', 'total', ['Total Incl. GST', 'Total Cost', 'Overall Total']], ['money', 'due', ['Sum Due', 'Amount to Remit', 'Pay this amount']], ['money', 'shipping', ['P&P', 'S&H', 'Freight Fee', 'Courier Charges']], ['money', 'previous', ['Past Due', 'Balance B/F']],
    ['cell', 'amount', ['Total price', 'Line cost', 'Ext. Price']], ['cell', 'price', ['Price/Unit', 'Unit Fee', 'Rate per Hour']], ['cell', 'quantity', ['Qnty', 'Nos.']], ['cell', 'code', ['HSN/SAC', 'Stock Code']], ['cell', 'description', ['Article', 'Particulars', 'Description of Goods']]
  ]) for (const label of labels) assert.equal(concept(label, kind), wanted, label);
  for (const [text, kind] of [['Settle by cash or card', 'date'], ['Raised on a small farm', 'date'], ['The payer keeps this copy', 'party'], ['Pay 45.00 or remit by post', 'date'], ['Sum of all parts', 'money']]) assert.equal(concept(text, kind), null, text);
});

test('a label that nobody knows needs a third answer, and this question shows no value and no field', async () => {
  const page = `${head}\nBooked For | Harbor Hotel\nCut-off for funds | 2026-03-05\n${table}`;
  const answer = { ...facts, customer: 'Harbor Hotel', due_date: '2026-03-05' };
  const look = line => /customer/.test(line) ? { value: 'Harbor Hotel', label: 'Booked For' } : /due date/.test(line) ? { value: '2026-03-05', label: 'Cut-off for funds' } : undefined;
  const means = { 'Booked For': 'customer', 'Cut-off for funds': 'due date' };
  const requests = [], ready = await one(page, answer, { look, means: label => means[label], requests });
  assert.deepEqual([ready.data.customer, ready.data.due_date, ready.review], ['Harbor Hotel', '2026-03-05', []]);
  const { input } = requests.find(request => /The label/.test(request.input));
  assert.match(input, /<<Cut-off for funds>> \| \[date\]/);
  assert.doesNotMatch(input, /2026-03-05|38\.50|due_date/);
  for (const other of ['something else', 'delivery or work date', 'document date']) {
    const record = await one(page, answer, { look, means: label => label === 'Booked For' ? 'customer' : other });
    assert.deepEqual([record.data.due_date, reasons(record, 'due_date').length > 0, reasons(record, 'customer')], [null, true, []], other);
  }
});

test('each unknown label of a file is asked once', async () => {
  const pages = ['A-1', 'A-2', 'A-3'].map(number => `${head.replace('A-1', number)}\nCut-off for funds | 2026-03-05\n${table}`);
  const requests = [];
  const records = await scan(pages, ['A-1', 'A-2', 'A-3'].map(number => ({ ...facts, invoice_number: number, due_date: '2026-03-05' })), {
    numbers: ['A-1', 'A-2', 'A-3'], look: line => /due date/.test(line) ? { value: '2026-03-05', label: 'Cut-off for funds' } : undefined, means: () => 'due date', requests
  });
  assert.deepEqual([records.map(record => record.review), requests.filter(({ input }) => /The label/.test(input)).length], [[[], [], []], 1]);
});

test('a right value under a wrong field stays in the review, also if its label is not known', async () => {
  const names = { 'Day of writing': 'document date', 'Cut-off for funds': 'due date', 'Whole lot before levies': 'subtotal', 'All told': 'total', 'Works done at': 'delivery place', 'Booked For': 'customer', 'Your paperwork': 'order number', 'Our paperwork': 'document number' };
  const page = `Alder Electric\nOur paperwork | A-1501\nYour paperwork | 77123\nDay of writing | 2026-02-03\nCut-off for funds | 2026-03-05\nBooked For | Harbor Hotel\nWorks done at | Harbor Annex\n${table.replace('Subtotal', 'Whole lot before levies').replace('Total |', 'All told |')}`;
  const truth = { invoice_number: ['A-1501', 'Our paperwork'], po_number: ['77123', 'Your paperwork'], issue_date: ['2026-02-03', 'Day of writing'], due_date: ['2026-03-05', 'Cut-off for funds'], customer: ['Harbor Hotel', 'Booked For'], subtotal: ['35.00', 'Whole lot before levies'], total: ['$38.50', 'All told'] };
  const fields = { 'invoice number': 'invoice_number', 'purchase order': 'po_number', 'date of the document': 'issue_date', 'last day to pay': 'due_date', customer: 'customer', 'sum of the items': 'subtotal', 'final amount': 'total' };
  const look = line => { const field = Object.entries(fields).find(([words]) => line.includes(words))?.[1]; return field && { value: truth[field][0], label: truth[field][1] }; };
  const answer = { ...facts, ...Object.fromEntries(Object.entries(truth).map(([name, [value]]) => [name, value])) };
  const read = values => one(page, { ...answer, ...values }, { look, means: label => names[label], numbers: ['A-1501'] });
  assert.deepEqual((await read({})).review, []);
  for (const wrong of [{ issue_date: '2026-03-05', due_date: '2026-02-03' }, { total: '35.00' }, { subtotal: '$38.50' }, { customer: 'Harbor Annex' }, { invoice_number: '77123', po_number: 'A-1501' }, { due_date: '2026-02-03' }]) {
    const record = await read(wrong);
    assert.ok(record.review.length > 0, JSON.stringify(wrong));
    for (const name of Object.keys(wrong)) assert.notDeepEqual([record.data[name], reasons(record, name)], [wrong[name], []], name);
  }
});

test('a label with a word for shipping counts as shipping if its meaning is an extra charge', async () => {
  const page = label => `${head}\n${table.replace('Tax | | | 3.50', `${label} | | | 3.50`)}`;
  const read = async label => reasons(await one(page(label), { ...facts, tax: null, shipping: '3.50' }, { look: line => /shipping/.test(line) ? { value: '3.50', label } : undefined, means: () => 'other charge' }), 'shipping').length;
  assert.deepEqual([await read('Handling'), await read('Late paperwork')], [0, 1]);
});

test('the dollar that the document names is the meaning of "$"', async () => {
  const read = async (words, extra = '') => { const { data, review } = await onText(`${head}\n${words}\n${table}${extra}`); return data.currency ?? review.filter(({ path }) => path === 'currency').map(({ reason }) => reason)[0]; };
  for (const [words, code] of [['All amounts are in Australian dollars (AUD).', 'AUD'], ['Currency: NZD', 'NZD'], ['Currency | CAD', 'CAD'], ['All prices in Canadian dollars', 'CAD'], ['Thank you', 'USD'], ['Currency: USD', 'USD']]) assert.equal(await read(words), code, words);
  for (const [words, extra] of [['Canadian customers: prices in CAD on request'], ['Currency: CAD', '\nPlease pay | AUD 40.10'], ['Prices in USD / CAD'], ['Thank you', '\nTotal in Canada | CAD 61.20']]) assert.equal(await read(words, extra), 'conflict', words);
});

test('a value that the model did not return is found by the meaning of its label', async () => {
  const answer = { ...facts, customer: 'Harbor Hotel' }, page = `${head}\nBill to: | Harbor Hotel\nCut-off for funds: | 2026-03-05\nYour paperwork: | 77123\nDay you asked | 2026-01-20\nNapier 4110\n${table}`;
  const means = label => ({ 'Cut-off for funds:': 'due date', 'Your paperwork:': 'order number', 'Day you asked': 'order date' })[label];
  const requests = [], open = await one(page, answer, { means, requests });
  assert.deepEqual([reasons(open, 'due_date'), reasons(open, 'po_number'), reasons(open, 'issue_date')], [['maybe-missed'], ['maybe-missed'], []]);
  assert.doesNotMatch(requests.map(({ input }) => input).join('\n'), /The label "Napier/);
  const look = line => /last day to pay/.test(line) ? { value: '2026-03-05', label: 'Cut-off for funds:' } : /purchase order/.test(line) ? { value: '77123', label: 'Your paperwork:' } : undefined;
  const ready = await one(page, answer, { means, look });
  assert.deepEqual([ready.data.due_date, ready.data.po_number, ready.review], ['2026-03-05', '77123', []]);
  assert.match(ready.sources.due_date.text, /^Cut-off for funds:/);
  assert.deepEqual((await one(page, answer, { means: () => undefined })).review, []);
});

test('an unknown label that names some reference does not prove an order number', async () => {
  const read = async meaning => reasons(await one(`${head}\nBuyer shelf: | TAM081\n${table}`, { ...facts, customer: 'Harbor Hotel', po_number: 'TAM081' }, { look: line => /purchase order/.test(line) ? { value: 'TAM081', label: 'Buyer shelf:' } : undefined, means: () => meaning }), 'po_number');
  assert.deepEqual([await read('order number'), await read('reference'), await read('customer number')], [[], ['no-label'], ['no-label']]);
});

const rowOf = (quantity, description, unit_price, amount) => ({ quantity, description, unit_price, amount });
const opened = ({ review }) => review.map(({ path, reason }) => `${path} ${reason}`);

test('the day of the week belongs to the date, and "Tax Point" is a date of its own', async () => {
  const read = async (lines, answer = {}) => { const record = await one(`Alder Electric\n${lines}\n${table}`, { ...facts, ...answer }); return [record.data.issue_date, record.data.due_date, opened(record)]; };
  assert.deepEqual(await read('Invoice No | Invoice Date | Pay By\nA-1 | Tue 3 Feb 2026 | Thu 5 Mar 2026', { issue_date: 'Tue 3 Feb 2026', due_date: 'Thu 5 Mar 2026' }), ['2026-02-03', '2026-03-05', []]);
  assert.deepEqual(await read('Invoice No | Tax Point | Invoice Date\nA-1 | 2026-02-01 | 2026-02-03'), ['2026-02-03', null, []]);
  assert.deepEqual(await read('Invoice No | Date/Tax Point\nA-1 | 2026-02-03'), ['2026-02-03', null, []]);
  assert.equal((await read('Invoice No | Tax Point\nA-1 | 2026-02-03'))[0], null);
  // The time of a print is no due date, although "Total due" stands above it.
  const till = await one(`Alder Electric\nInvoice No: A-1\n${table.replace('Total |', 'Total Due |')}\n19:13 Thursday 5 Mar 2026`, { ...facts, issue_date: null, due_date: '5 Mar 2026' });
  assert.equal(till.data.due_date, null);
});

test('"M/s" above a name is the label of the customer', async () => {
  for (const customer of ['M/s Harbor Hotel', 'Harbor Hotel']) {
    const record = await one(`${head}\nM/s\nHarbor Hotel\n12 Quay Road\n${table}`, { ...facts, customer });
    assert.deepEqual([record.data.customer, opened(record)], ['Harbor Hotel', []], customer);
  }
});

test('dirt beside a label does not hide it', async () => {
  const read = async dirt => reasons(await one(`${head}\nSold To | ${dirt}\nHarbor Hotel~\n${table}`, { ...facts, customer: 'Harbor Hotel' }), 'customer');
  assert.deepEqual([await read('*'), await read('a'), (await read('Remarks')).length], [[], [], 1]);
  // The names of columns are no dirt, so the title above them is not the label of a number in a row.
  const row = await one('Alder Electric\nTAX INVOICE~\nDescription | Amount\n07 # ZZ-207 Copper pipe | 35.00\nTotal | $35.00', { ...facts, invoice_number: 'ZZ-207', issue_date: null, subtotal: null, tax: null, total: '$35.00', rows: [rowOf(null, 'Copper pipe', null, '35.00')] });
  assert.equal(row.data.invoice_number, null);
});

test('groups of two digits are amounts on a document that has such groups', async () => {
  const read = async ([price, amount, tax, total]) => {
    const record = await one(`${head}\nQuantity | Description | Unit Price | Amount\n3 | Pump house | ${price} | ${amount}\nSubtotal | | | ${amount}\nTax | | | ${tax}\nTotal | | | ${total}`, { ...facts, currency: 'INR', subtotal: amount, tax, total, rows: [rowOf('3', 'Pump house', price, amount)] });
    return [record.data.subtotal, record.data.total, opened(record)];
  };
  assert.deepEqual(await read(['1,20,088.60', '3,60,265.80', '64,847.84', '₹4,25,113.64']), [360265.8, 425113.64, []]);
  // On other documents, a group of two digits is a misread number.
  assert.equal((await read(['1,200.88', '3,60,2.65', '648.47', '$4,251.12']))[0], null);
});

test('two taxes of one invoice are added, if the total proves the sum', async () => {
  const text = lines => `${head}\n${table.replace('Tax | | | 3.50', lines)}`;
  const read = async (lines, tax) => { const record = await one(text(lines), { ...facts, tax }); return [record.data.tax, reasons(record, 'tax')]; };
  const both = 'CGST 5% | | | 1.75\nSGST 5% | | | 1.75';
  for (const tax of ['1.75', '1.75; 1.75', '3.50']) assert.deepEqual(await read(both, tax), [3.5, []], tax);
  assert.deepEqual(await read('GST 5% | | | 1.50\nPST 5% | | | 2.00', '1.50'), [3.5, []]);
  assert.equal((await one(text(both), { ...facts, tax: '1.75' })).sources.tax.text, 'CGST 5% 1.75 + SGST 5% 1.75');
  // Without the proof of the total, a person looks at the tax.
  const [value, open] = await read('CGST 5% | | | 1.75\nSGST 5% | | | 1.95', '1.75');
  assert.deepEqual([value, open.length > 0], [null, true]);
});

test('a rounding between the tax and the total is a part of the sum, also if the schema has no column for it', async () => {
  const read = async (line, total) => opened(await one(`${head}\n${table.replace('Total | | | $38.50', `${line}\nTotal | | | ${total}`)}`, { ...facts, total })).length;
  assert.deepEqual([await read('Rounding | | | 0.50', '$39.00'), await read('Round off | | | -0.50', '$38.00'), await read('Rounding | | | 0.50', '$41.00') > 0], [0, 0, true]);
});

test('"¢" beside one amount is dirt and not another currency, and a misread word does not hide the name of the dollar', async () => {
  const record = await one(`${head}\n${table.replace('5.00 | 15.00', '5.00 | 15.00 | ¢')}\nAl amounts are in Australian dollars (AUD).`);
  assert.deepEqual([record.data.currency, opened(record)], ['AUD', []]);
});

test('a street that is called "Dock Street" does not name the number beside it', async () => {
  const record = await one(`Alder Electric | Invoice No | Invoice Date\n18 Dock Street | A-1 | 2026-02-03\n${table}`);
  assert.deepEqual([record.data.invoice_number, opened(record)], ['A-1', []]);
});

test('a dash that OCR sees in front of a price is dirt, if the count and the amount have no sign', async () => {
  const read = async line => { const record = await one(`${head}\n${table.replace('2 | Copper pipe | 10.00 | 20.00', line)}`); return [record.children.lines[0].unit_price, opened(record).length]; };
  assert.deepEqual([await read('2 | Copper pipe | -10.00 | 20.00'), await read('2 | Copper pipe | - 10.00 | 20.00')], [[10, 0], [10, 0]]);
  const credit = await one(`${head}\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | -10.00 | -20.00\nTotal | | | $-20.00`, { ...facts, subtotal: null, tax: null, total: '$20.00', rows: [rowOf('2', 'Copper pipe', '10.00', '20.00')] });
  assert.ok(opened(credit).length > 0);
});

test('a date that lost its slashes is corrected, and another date is not', async () => {
  const day = '22/09/2025';
  const read = async printed => (await one(`Alder Electric\nInvoice Number | Date Issued\nA-1 | ${printed}\nDate | Quantity | Description | Unit Price | Amount\n${day} | 2 | Copper pipe | 10.00 | 20.00\n${day} | 3 | Pump seal kit | 5.00 | 15.00\nSubtotal | | | | 35.00\nTax | | | | 3.50\nTotal | | | | $38.50`, { ...facts, issue_date: day })).data.issue_date;
  assert.deepEqual([await read('2210912025'), await read('2210812025')], ['2025-09-22', null]);
});

test('the name of an item that OCR reads well in another row corrects the misread one', async () => {
  const names = ['A4 letterheads, printed', 'Drainage survey with report', 'Timber 38 x 89 long'];
  const read = async (printed, wanted = names) => opened(await one(`${head}\nQuantity | Description | Unit Price | Amount\n${[...names, ...printed].map((name, at) => `${at + 1} | ${name} | 1.00 | ${at + 1}.00`).join('\n')}\nSubtotal | | | 21.00\nTotal | | | $21.00`,
    { ...facts, subtotal: '21.00', tax: null, total: '$21.00', rows: [...names, ...wanted].map((name, at) => rowOf(`${at + 1}`, name, '1.00', `${at + 1}.00`)) }));
  assert.deepEqual(await read(['Ad letterheads, printed', names[1], 'Timber ic x 89 long']), []);
  assert.deepEqual(await read(['Ad4 letterheads, printed', names[1], names[2]]), []);
  // Another digit is another item, and a name that no other row has stays open.
  assert.deepEqual(await read(['A5 letterheads, printed', names[1], 'Timber 36 x 89 long']), ['lines[3].description not-found', 'lines[5].description not-found']);
  assert.deepEqual(await read([names[0], names[1], 'Bq envelopes, white'], [names[0], names[1], 'B4 envelopes, white']), ['lines[5].description not-found']);
});

/** An invoice with one item on each page. `place` gives the words for the position of a page, `number` its number, and `claimed` the number in the answer. */
const longScan = async (of, place, number = () => 'T-40713', claimed = () => 'T-40713') => {
  const sum = `${of * 10}.00`, at = Array.from({ length: of }, (_, index) => index + 1);
  const pages = at.map(n => `Alder Electric | Invoice No | ${number(n)}\n${place(n)}\n${n === 1 ? 'Date: 2026-02-03\n' : ''}Quantity | Description | Unit Price | Amount\n1 | Pump part ${n} | 10.00 | 10.00${n === of ? `\nSubtotal | | | ${sum}\nTotal | | | $${sum}` : ''}`);
  const records = await scan(pages, { ...facts, invoice_number: 'T-40713', subtotal: sum, tax: null, total: `$${sum}`, rows: at.map(n => rowOf('1', `Pump part ${n}`, '10.00', '10.00')) }, { numbers: at.map(claimed), roles: at.map(n => n === 1 ? 'start' : 'continues') });
  return records.map(record => [record.pages.length, ...opened(record)]);
};

test('"Sheet 2 of 4", "Side 2 av 4" and "Page 13" in front of "2/3" are places of a page', async () => {
  for (const place of [n => `Sheet ${n} of 4`, n => `Side ${n} av 4`, n => `Sheet ${n} ${n === 3 ? 'of' : 'of 4'}`]) assert.deepEqual(await longScan(4, place), [[4]], place(3));
  assert.deepEqual(await longScan(3, n => n === 1 ? 'Page 13' : `Page ${n}/3`), [[3]]);
  assert.notDeepEqual(await longScan(3, n => n === 1 ? 'Page 14' : `Page ${n}/3`), [[3]]);
});

test('a page whose count OCR lost has its place between its neighbors', async () => {
  const lost = (...pages) => n => pages.includes(n) ? 'Fage' : `Page ${n} of 6`;
  assert.deepEqual([await longScan(6, lost(2, 4)), await longScan(6, lost(2, 3))], [[[6]], [[6, 'null page-missing']]]);
});

test('a letter or a mark that OCR lost on one page does not make another number', async () => {
  const read = (printed, claimed) => longScan(5, n => `Sheet ${n} of 5`, n => n === 3 ? printed : 'T-40713', n => n === 3 ? claimed ?? 'T-40713' : 'T-40713');
  assert.deepEqual([await read('T40713'), await read('-40713', '-40713')], [[[5]], [[5]]]);
  // One digit that looks like the right one, on one page of five that follow each other. Another digit is another number.
  assert.deepEqual([await read('T-40718'), await read('T-40718', 'T-40718')], [[[5]], [[5]]]);
  assert.notDeepEqual(await read('T-40712'), [[5]]);
  assert.notDeepEqual(await read('T-40712', 'T-40712'), [[5]]);
});

test('a customer with a place below the name is on an invoice, so it is not read again as a receipt is', async () => {
  const read = async (below, readings = []) => { await one(`${head}\nBill to\nHarbor Hotel\n${below}\n${table}`, { ...facts, customer: 'Harbor Hotel', total: '$99.00' }, { look: () => ({}), readings }); return readings.filter(text => /picture of one receipt/.test(text)).length; };
  assert.deepEqual(await Promise.all(['Thane 400604', 'Leeds LS9 8AG', 'Fremantle WA 6160', 'Shop 6, Laxmi Market'].map(place => read(place))), [0, 0, 0, 0]);
  assert.equal(await read('Thank you'), 1);
});

test('a field with its own amount beside "Remit to:" is not the name of the vendor', async () => {
  const read = async (beside, below = 'Alder Electric') => reasons(await one(`${head}\n${table}\nHarbor Hotel | Remit to: | ${beside}\nInvoice No A-1 | ${below}`), 'vendor');
  for (const beside of ['Amount Due $38.50', 'Balance due: 38.50', 'Amount Enclosed $', 'Due date: 2026-03-03', 'Amount Paid: ____']) assert.deepEqual(await read(beside), [], beside);
  assert.deepEqual([await read('Birch Supply Ltd'), await read('Amount Due $38.50', 'Birch Supply Ltd')], [['conflict'], ['conflict']]);
  assert.deepEqual(await read('Total Wine 24'), ['conflict']);
});

test('a sign without an amount on a scan is dirt and not another currency', async () => {
  const read = async line => { const record = await one(`${head}\n${line}\n${table}`); return [record.data.currency, reasons(record, 'currency')]; };
  assert.deepEqual([await read('¢ | Please detach this part'), await read('Harbor Hotel | ¥')], [['USD', []], ['USD', []]]);
  assert.deepEqual((await read('Deposit | € | 12.00'))[1], ['conflict']);
});

test('two taxes are added also if the model could not choose one of them', async () => {
  const read = async second => { const record = await one(`${head}\n${table.replace('Tax | | | 3.50', `State Tax (6%) | | | 1.75\nCounty Tax (6%) | | | ${second}`)}`, { ...facts, tax: null }); return [record.data.tax, reasons(record, 'tax').length > 0]; };
  assert.deepEqual([await read('1.75'), await read('1.95')], [[3.5, false], [null, true]]);
});

test('a dash in front of a count is dirt, if the price and the amount have no sign', async () => {
  // The dash stands in a cell of its own between the name and the count, and the part number has a dash too.
  const dash = { text: '-', x0: 183, x1: 186 }, columns = ['Part No.', 'Item', 'Quantity', 'Unit Price', 'Amount'];
  const lines = [...head.split('\n'), columns.join(' | '), '420-9691 | Copper pipe | 2 | 10.00 | 20.00', '815-2260 | Pump seal kit | 3 | 5.00 | 15.00', 'Total | | | | $35.00'].map((line, at) => lineOf(line, at + 1, 1));
  lines[3].segments[1].x1 = 130; lines[4].segments.splice(2, 0, dash); lines[4].text = lines[4].segments.map(({ text }) => text).join('  ');
  const provider = { name: 'fake', async complete({ task, responseSchema }) {
    if (task === 'split') return { output: { pages: [{ page: 1, segments: [start(null, { number: 'A-1' })] }] } };
    const answer = { ...facts, subtotal: null, tax: null, total: '$35.00' };
    return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items }]) => [key, type === 'object' ? { value: answer[key] ?? null } : rows.map(row => ({ ...Object.fromEntries(Object.keys(items.properties).map(name => [name, null])), ...row }))])) };
  } };
  const { records: [record] } = await extractPages([{ page: 1, images: [new Uint8Array(1)], lines }], { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 });
  assert.deepEqual([record.children.lines[0].quantity, opened(record)], [2, []]);
});

test('a minus behind an amount is not dirt, also if the model leaves it out', async () => {
  const read = async (count, amount, total) => { const record = await one(`${head}\nItem | Quantity | Unit Price | Amount\nCopper pipe | ${count} | 10.00 | ${amount}\nTotal | | | ${total}`, { ...facts, subtotal: null, tax: null, total: '$20.00', rows: [rowOf('2', 'Copper pipe', '10.00', '20.00')] }); return [record.data.total, reasons(record, 'total').length > 0, record.children.lines[0].amount]; };
  for (const [count, amount, total] of [['2', '20.00-', '$20.00-'], ['- 2', '20.00-', '$20.00-'], ['2', '20.00', '$20.00-'], ['-2', '-20.00', '$-20.00']]) assert.deepEqual(await read(count, amount, total), [null, true, amount === '20.00' ? 20 : null], total);
});

test('the second page of two belongs to the page before it with the same number, also if the column for amounts is called "Total"', async () => {
  const first = place => `Alder Electric | Invoice No | A-1\n${place}\nDate: 2026-02-03\nQuantity | Description | Unit Price | Total\n2 | Copper pipe | 10.00 | 20.00\nTotal | | | 20.00`;
  const second = 'Alder Electric | Invoice No | A-1\nPage 2 of 2\nQuantity | Description | Unit Price | Total\n3 | Pump seal kit | 5.00 | 15.00\nSubtotal | | | 35.00\nTax | | | 3.50\nTotal | | | $38.50';
  const read = async place => (await scan([first(place), second], [facts, facts], { numbers: ['A-1', 'A-1'], roles: ['start', 'continues'] })).map(({ pages }) => pages);
  assert.deepEqual([await read('Page age 1 Lo 2'), await read('Page 2 of 2')], [[[1, 2]], [[1], [2]]]);
});

test('a page whose rows the model invented is read once more on its own', async () => {
  const page = n => `Alder Electric | Invoice No | A-1\nPage ${n} of 2\n${n === 1 ? 'Date: 2026-02-03\n' : ''}Quantity | Description | Unit Price | Amount\n${n === 1 ? '2 | Copper pipe | 10.00 | 20.00\n3 | Pump seal kit | 5.00 | 15.00' : '4 | Brass elbow | 2.00 | 8.00\n5 | Gate valve | 3.00 | 15.00\nSubtotal | | | 58.00\nTotal | | | $58.00'}`;
  const [good, wrong] = [[rowOf('4', 'Brass elbow', '2.00', '8.00'), rowOf('5', 'Gate valve', '3.00', '15.00')], [rowOf('6', 'Steel plate', '7.00', '42.00'), rowOf('1', 'Floor drain', '9.00', '9.00')]]; const paged = (list, page) => list.map(row => ({ ...row, page }));
  const answer = own => ({ ...facts, subtotal: '58.00', tax: null, total: '$58.00', rows: own });
  const all = own => answer([...paged(rows, 1), ...paged(own, 2)]);
  const read = async (...answers) => { const readings = []; const [record] = await scan([page(1), page(2)], answers, { numbers: ['A-1', 'A-1'], roles: ['start', 'continues'], readings }); return [readings.length, record.children.lines.map(({ description }) => description), opened(record).length > 0]; };
  const names = ['Copper pipe', 'Pump seal kit', 'Brass elbow', 'Gate valve'];
  assert.deepEqual([await read(all(good)), await read(all(wrong), answer(good))], [[1, names, false], [2, names, false]]);
  // The second answer is not better, so the first one stays and a person looks at it.
  assert.deepEqual((await read(all(wrong), answer(wrong))).at(-1), true);
});

test('a dot in one of many equal names of a scan is dirt', async () => {
  const name = 'Month end close and review', page = names => `${head}\nDescription | Amount\n${names.map((text, at) => `${text} | ${at + 1}.00`).join('\n')}\nTotal | $10.00`;
  const read = async (printed, given) => { const record = await one(page([name, name, printed, name]), { ...facts, subtotal: null, tax: null, total: '$10.00', rows: [name, name, given, name].map((text, at) => rowOf(null, text, null, `${at + 1}.00`)) }); return [record.children.lines[2].description, opened(record).length]; };
  for (const [printed, given] of [['Month end close.and review', 'Month end close.and review'], ['Month end close.and review', name], ['Month end close and review.', name]]) assert.deepEqual(await read(printed, given), [name, 0], `${printed} / ${given}`);
  assert.equal((await read('Month end close and reviews', 'Month end close and reviews'))[0], 'Month end close and reviews');
});

test('an amount that lost its point is the amount of its own row', async () => {
  const page = `${head}\nDescription | Amount\nCleaning, two floors | 131850\nMulch, front beds | 1,318.50\nLumper fee | 20.25\nFuel surcharge | 4750\nLine haul | 12.00\nTotal | $2,716.75`;
  const names = [['Cleaning, two floors', '1,318.50'], ['Mulch, front beds', '1,318.50'], ['Lumper fee', '20.25'], ['Fuel surcharge', '47.50'], ['Line haul', '12.00']];
  const record = await one(page, { ...facts, subtotal: null, tax: null, total: '$2,716.75', rows: names.map(([text, amount]) => rowOf(null, text, null, amount)) });
  assert.deepEqual([record.children.lines.map(({ description, amount }) => [description, amount]), opened(record)], [[[names[0][0], 1318.5], [names[1][0], 1318.5], ['Lumper fee', 20.25], ['Fuel surcharge', 47.5], ['Line haul', 12]], []]);
});

test('a fee in the table of the items is an item, and a left-out one goes to a person', async () => {
  const names = [['Line haul, 412 miles', '120.25'], ['Fuel surcharge', '81.00'], ['Lumper fee', '186.50']];
  const page = names => `${head}\nDate | Description | Amount\n${names.map(([name, amount]) => `2026-01-05 | ${name} | ${amount}`).join('\n')}\n | Total | $387.75`;
  const read = async (...left) => { const record = await one(page(names), { ...facts, subtotal: null, tax: null, total: '$387.75', rows: names.filter((_, at) => !left.includes(at)).map(([name, amount]) => rowOf(null, name, null, amount)) }); return opened(record).length > 0; };
  assert.deepEqual([await read(), await read(0), await read(1), await read(2), await read(1, 2)], [false, true, true, true, true]);
  // A fee below the subtotal is a part of the total and no item.
  assert.deepEqual(opened(await one(`${head}\n${table.replace('Total | | | $38.50', 'Fuel surcharge | | | 2.00\nTotal | | | $40.50')}`, { ...facts, total: '$40.50' })), []);
});

test('on the slip for the payment, "To:" is the vendor and "From:" is the customer', async () => {
  const slip = (title, to = 'To: Alder Electric', from = 'Customer | Marigold Events') => `${head}\nBill To: Marigold Events\n${table}\n${title} | | ${from}\n${to} | | Amount Due | $38.50`;
  const read = async (page, answer) => { const record = await one(page, { ...facts, customer: 'Marigold Events', ...answer }); return [record.data.vendor, record.data.customer, opened(record)]; };
  const good = ['Alder Electric', 'Marigold Events', []];
  for (const title of ['PAYMENT ADVICE', 'PAYM ENT ADVICE', 'Remittance Slip', 'Please detach and return with your payment']) assert.deepEqual(await read(slip(title)), good, title);
  assert.deepEqual(await read(slip('PAYMENT ADVICE', 'To: Alder Electric', 'From: Marigold Events')), good);
  // Two names in the wrong order, and a slip that names another company.
  assert.ok((await read(slip('PAYMENT ADVICE'), { customer: 'Alder Electric' }))[2].some(item => item.startsWith('customer')));
  assert.ok((await read(slip('PAYMENT ADVICE', 'To: Birch Holdings')))[2].some(item => item.startsWith('vendor')));
  // Without a slip, "To:" stays the label of the customer.
  assert.deepEqual((await read(slip('Thank you')))[2], ['vendor label-mismatch']);
});

test('a slip for the payment that the model takes for another document belongs to the invoice above it', async () => {
  const page = amount => `${head}\nBill To: Marigold Events\n${table}\nPAYMENT ADVICE | | Invoice No: A-1\nTo: Alder Electric | | Amount Due | ${amount}`;
  const read = async amount => (await scan([page(amount)], [{ ...facts, customer: 'Marigold Events' }, { ...facts, rows: [] }], { numbers: ['A-1'], slip: { first_line: 11, first_text: null, role: 'start', number: 'A-1', side_by_side: false } })).map(opened);
  assert.deepEqual(await read('$38.50'), [[]]);
  // The slip has the amount of another invoice.
  assert.ok((await read('$99.50')).flat().length > 0);
});

test('a lost space does not hide the currency that a line declares', async () => {
  const page = text => `${head}\n${table}\n${text}`;
  const read = async text => (await one(page(text), { ...facts })).data.currency;
  assert.deepEqual([await read('All amounts in CAD'), await read('Allamounts in CAD'), await read('Allprices in AUD')], ['CAD', 'CAD', 'AUD']);
});

/** A page of one color with letters: each letter is a dark block of 4 by 10 pixels. */
const pageOf = (width, height, light, letters) => { const page = Uint8Array.from({ length: width * height }, (_, at) => light(at % width, Math.floor(at / width))); for (const [left, top] of letters) for (let y = top; y < top + 10; y++) for (let x = left; x < left + 4; x++) page[y * width + x] = 40; return page; };

test('a shadow over a half of the page becomes white, and a page with even light stays the same', () => {
  const [width, height] = [800, 1000], letters = [[100, 100], [600, 120], [100, 900]];
  const shadow = pageOf(width, height, (x, y) => Math.round(200 + 55 * y / height), letters), out = withoutShadow(shadow, width, height);
  const at = (x, y) => out[y * width + x];
  assert.ok([[50, 20], [400, 300], [790, 500], [300, 990]].every(([x, y]) => at(x, y) >= 245), 'paper');
  assert.ok(letters.every(([x, y]) => at(x + 1, y + 5) < 60), 'letters');
  const even = pageOf(width, height, x => 236 + x % 8, letters);
  assert.equal(withoutShadow(even, width, height), even);
});

test('a thin line from the top to the end of a scan is taken out, and a short one and a letter stay', () => {
  const [width, height] = [300, 400], page = pageOf(width, height, () => 245, [[118, 50], [200, 80]]);
  for (let y = 0; y < height; y++) page[y * width + 120] = 180;
  for (let y = 0; y < 100; y++) page[y * width + 250] = 180;
  const out = withoutStreaks(page, width, height), at = (x, y) => out[y * width + x];
  assert.deepEqual([at(120, 10), at(120, 55), at(119, 55), at(201, 85), at(250, 10)], [245, 40, 40, 40, 180]);
  const plain = pageOf(width, height, () => 245, [[118, 50]]);
  assert.equal(withoutStreaks(plain, width, height), plain);
});

test('blocks of text stand alone in the image for a closer look, and each point has its place on the page', async () => {
  const [width, height] = [800, 1000], letters = [...[0, 8, 16, 24].flatMap(x => [[100 + x, 200], [100 + x, 216]]), ...[0, 8, 16].map(x => [600 + x, 206])];
  const png = new Uint8Array(await sharp(pageOf(width, height, () => 255, letters), { raw: { width, height, channels: 1 } }).png().toBuffer());
  const { blocks, stack } = await blocksOf(png, 10);
  assert.deepEqual(blocks.map(({ left }) => Math.round(left / 100)).sort(), [1, 6]);
  const { image, placeOf } = await stack(blocks), info = await sharp(image).metadata();
  assert.ok(info.width < 200 && info.height < 200, `${info.width} x ${info.height}`);
  const places = Array.from({ length: info.height }, (_, y) => placeOf(20, y)?.block).filter(Boolean);
  assert.deepEqual([new Set(places).size, places[0]], [2, blocks[0]]);
});

test('labels that two readings lost are read from their part of the page', async () => {
  const page = label => `${head}\n${label} | 2026-03-05\n${table}`;
  const words = wordsOf(page('Due Date')).slice(3, 4).flatMap(({ words }) => words).map(word => ({ ...word, confidence: 95 }));
  const part = { left: -5, right: 170, top: 58, bottom: 76, words };
  const read = async (parts, options) => opened(await one(page('Oe Dafe'), { ...facts, due_date: '2026-03-05' }, { second: [page('Dne Uale')], parts: [parts], ...options }));
  assert.deepEqual([await read([part]), await read([])], [[], ['due_date no-label']]);
  // A part in which the model finds fewer of its words does not count, although OCR is sure of it.
  const lost = withParts(wordsOf('Pump seal | 12.00'), [{ left: -5, right: 300, top: -5, bottom: 20, words: words.slice(0, 1) }], wantedWords(['Pump seal']));
  assert.equal(lost[0].segments.map(({ text }) => text).join(' '), 'Pump seal 12.00');
});

test('a page number that OCR lost is read again, if a page beside it has one', async () => {
  const page = (n, printed) => `Alder Electric | Invoice No | A-1\n${n === 1 ? 'Date: 2026-02-03\n' : ''}Quantity | Description | Unit Price | Amount\n${n} | Copper pipe ${n} | 10.00 | ${n}0.00${n === 3 ? '\nTotal | | | $60.00' : ''}\n${printed}`;
  const pages = [page(1, 'Page 1 of 3'), page(2, '.'), page(3, 'Pog o')], answer = { ...facts, subtotal: null, tax: null, total: '$60.00', rows: [1, 2, 3].map(n => rowOf(`${n}`, `Copper pipe ${n}`, '10.00', `${n}0.00`)) };
  const part = (n, text) => { const top = (pages[n - 1].split('\n').length - 1) * 20; return [{ left: 0, right: 90, top: top - 2, bottom: top + 12, words: text.split(' ').map((word, at) => ({ text: word, x0: at * 14, x1: at * 14 + 10, y0: top, y1: top + 10, confidence: 90 })) }]; };
  const read = async (...texts) => (await scan(pages, [answer], { numbers: ['A-1', 'A-1', 'A-1'], roles: ['start', 'continues', 'continues'], second: pages, parts: [[], ...texts.map((text, at) => part(at + 2, text))] })).flatMap(opened);
  assert.deepEqual(await read('Page 2 of 3', 'Page 3 of 3'), []);
  // A page number that does not follow the one before it does not count.
  assert.deepEqual(await read('Page 7 of 9', 'Page 5 of 7'), ['null page-missing']);
});

test('"Page50t5", "Paged4 of 5" and "Page 2 | 5" are places of a page', async () => {
  const printed = { 1: 'Page 1 of 5', 2: 'Page 2 | 5', 3: 'Page3ol5', 4: 'Paged4 of 5', 5: 'Page50t5' };
  assert.deepEqual(await longScan(5, n => printed[n]), [[5]]);
});

test('the first page of a document for which the model repeated the answer of the page before it', async () => {
  const page = (number, n, of) => `Alder Electric${number ? ` | Invoice No | ${number}` : ''}\n${n === 1 ? 'Date: 2026-02-03\n' : ''}Quantity | Description | Unit Price | Amount\n${n} | Copper pipe ${n} | 10.00 | ${n}0.00\n${n === of ? `Total | | | $${of}0.00\n` : ''}Page ${n} of ${of}`;
  const read = async (...pages) => (await scan(pages, [facts, facts, facts], { numbers: ['B-77', 'B-77', 'C-88'], roles: ['start', 'continues', 'start'] })).map(record => record.pages);
  assert.deepEqual(await read(page('B-77', 1, 1), page(null, 1, 2), page('C-88', 2, 2)), [[1], [2, 3]]);
  // The page has the number of the document before it, so a person must look.
  assert.equal((await read(page('B-77', 1, 1), page('B-77', 1, 2), page('C-88', 2, 2))).length, 3);
});

test('"¥" and "£" on a few rows are a misread "€", if the row proves it', async () => {
  const items = Array.from({ length: 9 }, (_, at) => [`${at + 1}`, `Copper pipe ${at + 1}`, '€10.00', `€${at + 1}0.00`]);
  const page = change => `${head}\nQuantity | Description | Unit Price | Amount\n${items.map((cells, at) => cells.map((cell, column) => change[`${at}.${column}`] ?? cell).join(' | ')).join('\n')}\nTotal | | | €450.00`;
  const read = async change => { const record = await one(page(change), { ...facts, subtotal: null, tax: null, total: '€450.00', currency: 'EUR', rows: items.map(cells => rowOf(...cells)) }); return [record.data.currency, opened(record)]; };
  assert.deepEqual([await read({ 2.3: '¥30.00' }), await read({ 4.2: '£10.00' })], [['EUR', []], ['EUR', []]]);
  assert.ok((await read({ '2.2': '¥11.00', 2.3: '¥35.00' }))[1].includes('currency conflict'), 'another amount');
  // A sign alone is dirt only if the amount behind it has its own sign.
  const total = async line => { const answer = { ...facts, subtotal: null, tax: null, total: '€450.00', currency: 'EUR', rows: items.map(cells => rowOf(...cells)) }; return opened(await one(page({}).replace('Total | | | €450.00', line), answer)); };
  assert.deepEqual([await total('Total | | ¥ | €450.00'), (await total('Total | | ¥ | 450.00')).includes('currency conflict')], [[], true]);
  assert.ok((await read({ 1.1: 'Copper pipe 2 (£17.00)' }))[1].includes('currency conflict'), 'an amount in a name');
});

test('large digits and letters that stand far from each other are one amount and one title', () => {
  const cell = (...words) => { let x = 0; const row = words.map(text => { const word = { text, x0: x, x1: x + text.length * 18, y0: 0, y1: 28 }; x = word.x1 + 9; return word; }); return visualLines([{ words: row }])[0].map(({ text }) => text).join('|'); };
  assert.deepEqual([cell('€5,918.', '14'), cell('$2', '1,647.84'), cell('€3', ',459', '.38')], ['€5,918.14', '$21,647.84', '€3,459.38']);
  assert.deepEqual([cell('2', '1,647.84'), cell('Suite', '2', '1,647.84'), cell('$2', '647.84')], ['2 1,647.84', 'Suite 2 1,647.84', '$2 647.84']);
  assert.deepEqual([cell('C', 'R', 'E', 'D', 'IT', 'N', 'OTE'), cell('NVO', 'C', 'E'), cell('I', 'NVO', 'I', 'CE'), cell('A', 'B', 'C', 'D')], ['CREDIT NOTE', 'INVOICE', 'INVOICE', 'A B C D']);
});

test('a spot beside a number, a date without its spaces, and the number of the document above the amounts', async () => {
  const page = far => `${head.replace('Invoice No: A-1', `Invoice No: | A-1501 |${far} 3`)}\nDue Date: | Mar 15,2026\n${table}`;
  const read = async far => opened(await one(page(far), { ...facts, invoice_number: 'A-1501', due_date: 'Mar 15, 2026' }));
  assert.deepEqual([await read(' | | | | | | | | | |'), await read('')], [[], ['invoice_number partial-text']]);
  const row = (n, name, amount) => `Quantity | Description | Unit Price | Amount\n${n} | ${name} | 10.00 | ${amount}`;
  const pages = [`Alder Electric | Invoice No | 0000222\nDate: 2026-02-03\n${row(2, 'Copper pipe', '20.00')}\nPage 1 of 2`, `Alder Electric | | | 0000222\n${row(3, 'Pump seal kit', '30.00')}\nTotal | | | $50.00\nPage 2 of 2`];
  const answer = { ...facts, invoice_number: '0000222', subtotal: null, tax: null, total: '$50.00', rows: [rowOf('2', 'Copper pipe', '10.00', '20.00'), rowOf('3', 'Pump seal kit', '10.00', '30.00')] };
  assert.deepEqual((await scan(pages, [answer], { numbers: ['0000222', '0000222'], roles: ['start', 'continues'] })).flatMap(opened), []);
});

test('a vendor and a customer that the model changed over get their places from the labels', async () => {
  const read = async (...lines) => { const record = await one(`INVOICE | Invoice No | A-1\n${lines.join('\n')}\nDate: 2026-02-03\n${table}`, { ...facts, vendor: 'Marigold Events', customer: 'Alder Electric' }); return [record.data.vendor, record.data.customer, opened(record).length > 0]; };
  assert.deepEqual(await read('From: Alder Electric', 'Bill To: Marigold Events'), ['Alder Electric', 'Marigold Events', false]);
  // Without a label for the vendor, nothing shows that the names are changed over.
  assert.equal((await read('Alder Electric', 'Bill To: Marigold Events'))[2], true);
});

test('on a credit note with its own number, "Invoice No" is the invoice that it corrects', async () => {
  const page = top => `Alder Electric\nCREDIT NOTE\n${top}\nDate: 2026-02-03\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | -10.00 | -20.00\nTotal | | | -$20.00`;
  const read = async (top, number = 'CN-INV-0375') => { const record = await one(page(top), { ...facts, invoice_number: number, subtotal: null, tax: null, total: '-$20.00', rows: [rowOf('2', 'Copper pipe', '-10.00', '-20.00')] }, { numbers: [number] }); return [record.data.invoice_number, opened(record)]; };
  for (const top of ['Main St 1 | # CN-INV-0375\nInvoice#: | INV-0372', 'Credit Note No: CN-INV-0375\nInvoice No: INV-0372', 'Credit Note No | Invoice No\nCN-INV-0375 | INV-0372']) assert.deepEqual(await read(top), ['CN-INV-0375', []], top);
  // The number of the credited invoice is not the number of the credit note.
  assert.equal((await read('Credit Note No: CN-INV-0375\nInvoice No: INV-0372', 'INV-0372'))[0], null);
  // With no other number, or with the title of an invoice between them, "Invoice No" is the number of a document.
  assert.deepEqual(await read('Invoice No: INV-0372', 'INV-0372'), ['INV-0372', []]);
  assert.ok((await read('# CN-INV-0375\nINVOICE\nInvoice No: INV-0372'))[1].length > 0);
});

test('a large name stays on one line, and a label that only the closer look shows is added', () => {
  const at = (text, x0, y0, height, width = text.length * height * 0.5) => ({ text, x0, x1: x0 + width, y0, y1: y0 + height, confidence: 90 });
  const small = Array.from({ length: 6 }, (_, row) => ({ words: [at('Copper', 100, 200 + row * 30, 16)] }));
  const lines = visualLines([{ words: [at('500', 900, 88, 16), at('Folsom', 940, 88, 16)] }, { words: [at('Northlight', 100, 100, 40), at('GmbH', 310, 97, 30)] }, ...small]).map(segments => segments.map(({ text }) => text).join('|'));
  assert.deepEqual(lines.slice(0, 2).sort(), ['500 Folsom', 'Northlight GmbH']);
  const [label, dim, number] = [{ ...at('Invoice', 100, 100, 16), confidence: 96 }, { ...at('Number', 170, 100, 16), confidence: 20 }, { ...at('0000584', 100, 130, 16), confidence: 96 }];
  const joined = (part, first = [number]) => withParts([{ words: first }, ...small], [{ left: 90, right: 300, top: 95, bottom: 150, words: part }], wantedWords(['0000584'])).slice(0, 2).map(({ segments }) => segments.map(({ text }) => text).join('|'));
  assert.deepEqual(joined([label, dim, number]), ['Invoice Number', '0000584']);
  // A word that OCR is not sure of is no reason to change the reading.
  assert.deepEqual(joined([{ ...label, confidence: 40 }, dim, number])[0], '0000584');
});

/** What a record says about some fields: their values, and what a person must look at. */
const said = async (content, answer, ...names) => { const record = await one(content, { ...facts, ...answer }); return [...names.map(name => record.data[name]), opened(record)]; };

test('the customer is found by its place, and the person at the customer is not the customer', async () => {
  const under = (...block) => `Alder Electric\n12 Dock Street\nDayton, OH 45402\nInvoice No: A-1\nDate: 2026-02-03\n${block.join('\n')}\n${table}`;
  // No label, but an address stands below the name.
  assert.deepEqual(await said(under('Harbor Hotel', '9 Quay Road', 'Dayton, OH 45403'), { customer: 'Harbor Hotel' }, 'customer'), ['Harbor Hotel', []]);
  // The sender in one line above the window of an envelope is the vendor.
  const envelope = `Alder Electric - 12 Dock Street - Dayton, OH 45402\nHarbor Hotel\n9 Quay Road\nDayton, OH 45403\nInvoice No: A-1\nDate: 2026-02-03\n${table}`;
  assert.deepEqual(await said(envelope, { customer: 'Harbor Hotel' }, 'vendor', 'customer'), ['Alder Electric', 'Harbor Hotel', []]);
  assert.ok((await said(envelope, { vendor: 'Harbor Hotel', customer: 'Alder Electric' }))[0].length > 0, 'changed over');
  const labelled = under('Bill To:', 'Harbor Hotel', 'Attn: Rosa Delgado', '9 Quay Road', 'Dayton, OH 45403');
  assert.deepEqual(await said(labelled, { customer: 'Harbor Hotel' }, 'customer'), ['Harbor Hotel', []]);
  assert.deepEqual((await said(labelled, { customer: 'Rosa Delgado' }))[0], ['customer label-mismatch']);
  // A customer with a label that the model left out goes to a person.
  assert.deepEqual((await said(labelled, { customer: null }))[0], ['customer maybe-missed']);
  assert.deepEqual((await said(under('Prepared by: Rosa Delgado'), { customer: null }))[0], []);
});

test('a name that goes on below its line is not complete', async () => {
  const page = (vendor, customer) => `${vendor.join('\n')}\n12 Dock Street\nDayton, OH 45402\nInvoice No: A-1\nDate: 2026-02-03\nBill To:\n${customer.join('\n')}\n9 Quay Road\nDayton, OH 45403\n${table}`;
  const read = async (vendor, customer, answer = { vendor: vendor.join(' '), customer: customer.join(' ') }) => said(page(vendor, customer), answer, 'vendor', 'customer');
  assert.deepEqual(await read(['Alder Electric Pty', 'Ltd'], ['Harbor Primary', 'School']), ['Alder Electric Pty Ltd', 'Harbor Primary School', []]);
  assert.deepEqual((await read(['Alder Electric Pty', 'Ltd'], ['Harbor Hotel'], { vendor: 'Alder Electric Pty', customer: 'Harbor Hotel' }))[2], ['vendor partial-text']);
  assert.deepEqual((await read(['Alder Electric'], ['Harbor Primary', 'School'], { customer: 'Harbor Primary' }))[2], ['customer partial-text']);
  assert.deepEqual((await read(['Alder Electric'], ['Bramble', '& Sons'], { customer: 'Bramble' }))[2], ['customer partial-text']);
  // A department and a street without a number are not the rest of a name.
  assert.deepEqual((await read(['Alder Electric'], ['Harbor Hotel', 'Accounts Payable'], { customer: 'Harbor Hotel' }))[2], []);
  assert.deepEqual((await read(['Alder Electric'], ['Harbor Hotel', 'Kings Court'], { customer: 'Harbor Hotel' }))[2], []);
});

test('a slogan is not the name of the vendor', async () => {
  const page = `Quality you can trust since 1984\nAlder Electric\n12 Dock Street\nInvoice No: A-1\nDate: 2026-02-03\n${table}`;
  assert.deepEqual(await said(page, {}, 'vendor'), ['Alder Electric', []]);
  assert.ok((await said(page, { vendor: 'Quality you can trust since 1984' }))[0].includes('vendor label-mismatch'));
});

test('the number of a job, a customer or a quote is not the number of the order or of the invoice', async () => {
  const page = (...lines) => `Alder Electric\nInvoice No: A-1\nDate: 2026-02-03\n${lines.join('\n')}\n${table}`;
  for (const label of ['P/O No.', 'P.O. No.', 'Purchase Order']) assert.deepEqual(await said(page(`${label} | 77123`), { po_number: '77123' }, 'po_number'), ['77123', []], label);
  assert.ok((await said(page('Job No | 2924'), { po_number: '2924' }))[0].length > 0);
  // "Reference" beside "PO #" is the header of another number, so the number of the order is not lost.
  assert.deepEqual((await said(page('Reference | PO # | Terms', '8459-X | WB762 | Net 30'), { po_number: null }))[0], ['po_number maybe-missed']);
  // On an invoice, the number of the quote is a reference.
  const title = `TAX INVOICE\nAlder Electric\nNo.: A-1\nQuote No: Q-491\nInvoice Date: 2026-02-03\n${table}`;
  assert.deepEqual(await said(title, {}, 'invoice_number'), ['A-1', []]);
});

test('a header above its value wins over the words of the cell beside it', async () => {
  const page = (left, value) => `Alder Electric\nTerms | | | Invoice No\n${left} | | | ${value}\nDate: 2026-02-03\n${table}`;
  assert.deepEqual(await said(page('30 days from invoice date', 'A-1'), {}, 'invoice_number'), ['A-1', []]);
  assert.deepEqual(await said(page('Due on receipt', 'A-1'), {}, 'invoice_number'), ['A-1', []]);
});

test('dates: a label above with its own value, and "Date of Invoice : 14 Jun 2026"', async () => {
  const page = (...lines) => `Alder Electric\nInvoice No: A-1\n${lines.join('\n')}\n${table}`;
  assert.deepEqual(await said(page('Date of Invoice : 14 Jun 2026'), { issue_date: '14 Jun 2026' }, 'issue_date', 'invoice_number'), ['2026-06-14', 'A-1', []]);
  assert.deepEqual(await said(page('Payment Due | 21 May 2026', 'Date | 23 Apr 2026'), { issue_date: '23 Apr 2026', due_date: '21 May 2026' }, 'issue_date', 'due_date'), ['2026-04-23', '2026-05-21', []]);
  assert.deepEqual(await said(page('Date: 2026-02-03', 'Due for payment on: 2026-03-05'), { due_date: '2026-03-05' }, 'due_date'), ['2026-03-05', []]);
});

/** The items, and other sums below them. */
const summed = (...lines) => `${head}\n${items}\n${lines.join('\n')}`;
test('words in a sentence are no payment, and a real payment is one', async () => {
  for (const line of ['Terms of payment | 30 days', 'Please quote 77123 with your payment.', 'Please pay within 30 days', 'Credit No. | 75190']) {
    const page = `Alder Electric\nCREDIT NOTE\nNumber: A-1\n${line}\nDate: 2026-02-03\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | -10.00 | -20.00\nTotal Due | | | -$20.00`;
    assert.equal((await said(page, { subtotal: null, tax: null, total: '-$20.00', rows: [rowOf('2', 'Copper pipe', '-10.00', '-20.00')] }, 'total'))[0], -20, line);
  }
  assert.equal((await said(summed('Subtotal | | | 35.00', 'Tax | | | 3.50', 'Payment received | | | 10.00', 'Total Due | | | $28.50'), { total: '$28.50' }, 'total'))[0], null);
});

test('a row of sums below a row of labels', async () => {
  const row = (labels, sums) => summed(labels.join(' | '), sums.join(' | '));
  assert.deepEqual(await said(row(['Net', 'VAT', 'Total'], ['35.00', '3.50', '$38.50']), {}, 'subtotal', 'tax', 'total'), [35, 3.5, 38.5, []]);
  // The model left the net amount out, and the items prove it.
  assert.deepEqual(await said(row(['Net', 'VAT', 'Total'], ['35.00', '3.50', '$38.50']), { subtotal: null }, 'subtotal'), [35, []]);
  const two = row(['Net', 'VAT Standard Rate 20%', '', 'VAT reduced 7%', '', 'Total'], ['35.00', '3.00', '', '0.50', '', '$38.50']);
  assert.deepEqual(await said(two, { tax: '3.50' }, 'tax'), [3.5, []]);
  assert.notDeepEqual(await said(two, { tax: '3.00' }, 'tax'), [3, []], 'one tax of two');
});

test('"Total net" comes before the tax, also in brackets', async () => {
  assert.deepEqual(['Total (net)', 'Total net', 'Total'].map(text => labelIn(text, 'money').concept), ['subtotal', 'subtotal', 'total']);
  assert.deepEqual(await said(summed('Total (net) | | | 35.00', 'VAT 10% | | | 3.50', 'Total | | | $38.50'), {}, 'subtotal', 'total'), [35, 38.5, []]);
  assert.equal((await said(summed('Total (net) | | | 35.00', 'VAT 10% | | | 3.50'), { total: '35.00', subtotal: null, tax: null }, 'total'))[0], null);
});

test('several taxes are proved by the items if the net amount has no clear label', async () => {
  const page = `${head}\nDescription | Quantity | Unit Price | Net\nCopper pipe | 2 | 10,00 € | 20,00 €\nPump seal kit | 3 | 5,00 € | 15,00 €\nNet | | | 35,00 €\nVAT 21% | | | 3,00 €\nVAT reduced 7% | | | 2,45 €\nTotal incl. VAT | | | 40,45 €`;
  const record = await onText(page, { ...facts, subtotal: '35,00 €', tax: '5.45', total: '40,45 €', currency: 'EUR', rows: [rowOf('2', 'Copper pipe', '10,00 €', '20,00 €'), rowOf('3', 'Pump seal kit', '5,00 €', '15,00 €')] });
  assert.deepEqual([record.data.subtotal, record.data.tax, record.data.total, opened(record)], [35, 5.45, 40.45, []]);
});

test('a discount in a row explains its amount', async () => {
  const page = (discount, amount) => `${head}\nQuantity | Description | Unit Price | Disc. | Amount\n2 | Copper pipe | 10.00 | ${discount} | ${amount}\nTotal | | | | $${amount}`;
  const read = async (discount, amount) => (await said(page(discount, amount), { subtotal: null, tax: null, total: `$${amount}`, rows: [rowOf('2', 'Copper pipe', '10.00', amount)] }))[0];
  assert.deepEqual(await read('5%', '19.00'), []);
  assert.ok((await read('5%', '19.40')).length > 0);
});

test('on a credit note, "Credit No." is its number and "Invoice Ref" is the invoice that it corrects', async () => {
  const page = `Alder Electric\nCREDIT NOTE\nCredit No.: | 24-5619\nDate: 2026-02-03\nInvoice Ref: | INV-5221\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | -10.00 | -20.00\nTotal | | | -$20.00`;
  const read = async number => { const record = await one(page, { ...facts, invoice_number: number, subtotal: null, tax: null, total: '-$20.00', rows: [rowOf('2', 'Copper pipe', '-10.00', '-20.00')] }, { numbers: [number] }); return [record.data.invoice_number, opened(record)]; };
  assert.deepEqual(await read('24-5619'), ['24-5619', []]);
  assert.equal((await read('INV-5221'))[0], null);
});

test('a town with its code in front is a place, and a town alone is not the address of a sender', () => {
  for (const text of ['1012 AB Amsterdam', '8001 Zürich', 'CH-3011 Bern', 'Leeds LS1 4DY', 'Ottawa, ON K1A 0B1', 'Dayton, OH 45402']) assert.ok(isPlace(text), text);
  for (const text of ['Harbor Hotel', 'Copper pipe']) assert.ok(!isPlace(text), text);
  assert.deepEqual(['Alder Ltd · 12 Dock Street · 8001 Zürich', 'Dayton, OH 45402', 'Alder Ltd'].map(isReturnAddress), [true, false, false]);
});

test('a letter of a label that OCR read as a digit, and a damaged name of a column', async () => {
  const page = `Alder Electric\nInvoice N0: A-1\nDate: 2026-02-03\n8ill To: | Harbor Hotel\nHcurs | Detai1s | UNlT PRICE | Va1ue\n2 | Copper pipe | 10.00 | 20.00\n3 | Pump seal kit | 5.00 | 15.00\nSubtota1 | | | 35.00\nTax | | | 3.50\nTota1 | | | $38.50`;
  assert.deepEqual(await said(page, { customer: 'Harbor Hotel' }, 'customer', 'subtotal', 'total'), ['Harbor Hotel', 35, 38.5, []]);
  // The source keeps the printed words.
  assert.match((await one(page, { ...facts, customer: 'Harbor Hotel' })).sources.total.text, /^Tota1/);
  assert.deepEqual(['Tota1', '8ill From', 'U0M', 'Total', 'B01', '10 pcs'].map(labelWithDigits), ['Total', 'bill From', 'UoM', null, null, null]);
  assert.deepEqual(['Qfy', 'Hcurs', 'Copper'].map(misreadColumn), ['quantity', 'quantity', null]);
  assert.deepEqual([hasSameForm('vai', 'vat'), hasSameForm('paicl', 'paid'), hasSameForm('tax', 'fee')], [true, true, false]);
});

test('the end of a row that OCR reads as a line of its own', async () => {
  const split = table.replace('Pump seal kit | 5.00 | 15.00', 'Pump seal kit | 5.00\n | | | 15.00').replace('Subtotal | | | 35.00', 'Subtotal\n | | | 35.00');
  assert.notEqual(split, table);
  assert.deepEqual(await said(`${head}\n${split}`, {}, 'subtotal', 'tax', 'total'), [35, 3.5, 38.5, []]);
  // One amount between a row and a label that both have none can belong to each of them.
  const open = table.replace('Pump seal kit | 5.00 | 15.00', 'Pump seal kit | 5.00\n | | | 15.00').replace('Subtotal | | | 35.00', 'Subtotal');
  assert.ok((await said(`${head}\n${open}`, { subtotal: null }))[0].length > 0);
});

test('dirt between two cells and at the edge of the paper, and a dash that can be a sign', async () => {
  const far = ' | | | | | | | | ';
  assert.deepEqual(await said(`Alder Electric\nInvoice No: | . | A-1 ${far} i\nDate: | ~ | 2026-02-03\n' .\n${table}`, {}, 'invoice_number', 'issue_date'), ['A-1', '2026-02-03', []]);
  const total = async line => (await said(`${head}\n${table.replace('Total | | | $38.50', line)}`, {}, 'total'))[0];
  assert.deepEqual([await total(`Total | | | $38.50 ${far} -`), await total('Total | | - | $38.50'), await total('Total | | | $38.50 -')], [38.5, null, null]);
});

test('a second look proves a short label with a damaged letter, also for the vendor', async () => {
  const page = `${head}\n${table.replace('Tax |', 'VAI |')}`;
  const look = label => ({ look: line => /tax/.test(line) ? { value: '3.50', label } : undefined });
  assert.deepEqual([(await one(page, facts, look('VAT'))).data.tax, (await one(page, facts, look('Fee'))).data.tax], [3.5, null]);
  const low = `TAX INVOICE\nInvoice No: A-1\nDate: 2026-02-03\nDue Date: 2026-03-05\nTerms: Net 30\nOrder No: 77123\nSupqlier: | | | Bill To:\nAlder Electric | | | Harbor Hotel\n12 Dock Street | | | 9 Quay Road\n${table}`;
  const read = async label => { const record = await one(low, { ...facts, customer: 'Harbor Hotel', due_date: '2026-03-05', po_number: '77123' }, { look: line => /vendor/.test(line) ? { value: 'Alder Electric', label } : undefined }); return [record.data.vendor, opened(record)]; };
  assert.deepEqual(await read('Supplier:'), ['Alder Electric', []]);
  assert.equal((await read('Printed by'))[0], null);
});

test('a label names the first of two companies beside it, and "Total inc GST" is no tax', async () => {
  const page = `${head}\nCustomer | Harbor Hotel | Ship Tc | Fenwick Trading\n${table}`;
  assert.deepEqual(await said(page, { customer: 'Harbor Hotel' }, 'customer'), ['Harbor Hotel', []]);
  assert.equal((await said(page, { customer: 'Fenwick Trading' }, 'customer'))[0], null);
  assert.deepEqual(await said(`${head}\n${items}\nAmount before tax | | | 35.00\nTctal inc GST | | | $35.00`, { tax: null, total: '$35.00' }, 'total'), [35, []]);
});

test('an earlier balance and its payment stand between the total and the amount due', async () => {
  const page = (last, more = '') => `${head}\n${table.replace('Total |', 'Total this invoice |')}\nPrevious balance | | | 50.00\nPayments received | | | -20.00\nAmount due | | | ${last}${more}`;
  const answer = { total: '$38.50', amount_paid: '-20.00', balance_due: '68.50' };
  assert.deepEqual(await said(page('68.50'), answer, 'total', 'balance_due'), [38.5, 68.5, []]);
  // The amount due is not the total of the invoice, and a sum that does not fit is open.
  assert.ok((await said(page('68.50'), { ...answer, total: '68.50' }, 'total'))[1].length > 0);
  assert.ok((await said(page('78.50'), { ...answer, balance_due: '78.50' }, 'balance_due'))[1].length > 0);
});

test('a tax that is inside the total is not added to it', async () => {
  const page = label => `${head}\n${items}\nTotal | | | $35.00\n${label} | | | 3.18`;
  const answer = { subtotal: null, tax: '3.18', total: '$35.00' };
  for (const label of ['VAT included', 'Tax included:', 'GST included in total', 'Includes GST of']) assert.deepEqual(await said(page(label), answer, 'tax', 'total'), [3.18, 35, []], label);
  assert.ok((await said(page('VAT'), answer, 'tax', 'total'))[2].length > 0);
  const row = `${head}\n${items}\nTotal including tax | Includes GST of | | \n$35.00 | 3.18`;
  assert.deepEqual(await said(row, answer, 'tax', 'total'), [3.18, 35, []]);
});

test('the sum of a group of items is not the subtotal of the document', async () => {
  const [header, first, second] = items.split('\n');
  const page = `${head}\n${header}\nLabour\n${first}\nSubtotal Labour | | | 20.00\nMaterials\n${second}\nSubtotal Materials | | | 15.00\nTotal net | | | 35.00\nTax | | | 3.50\nTotal | | | $38.50`;
  assert.deepEqual(await said(page, {}, 'subtotal', 'total'), [35, 38.5, []]);
  assert.equal((await said(page, { subtotal: '20.00' }, 'subtotal'))[0], null);
  assert.equal((await said(page, { subtotal: '15.00' }, 'subtotal'))[0], null);
  // Without the net amount, the sums of the groups do not ask for a subtotal.
  assert.deepEqual(await said(page.replace('Total net | | | 35.00\n', ''), { subtotal: null }, 'subtotal', 'total'), [null, 38.5, []]);
});

test('a description on three lines, and the words that say which copy this is', async () => {
  const long = items.replace('3 | Pump', ' | with two-year warranty\n | colour: graphite\n3 | Pump');
  const answer = text => ({ rows: [{ ...rows[0], description: text }, rows[1]] });
  assert.deepEqual(await said(`${head}\n${table.replace(items, long)}`, answer('Copper pipe with two-year warranty colour: graphite'), 'total'), [38.5, []]);
  assert.ok((await said(`${head}\n${table.replace(items, long)}`, answer('Copper pipe with two-year warranty colour: blue'), 'total'))[1].length > 0);
  for (const copy of ['Original for recipient', 'DUPLICATE', 'Customer Copy', 'Triplicate for Supplier']) {
    assert.deepEqual(await said(`${copy}\n${head}\n${table}`, {}, 'vendor'), ['Alder Electric', []], copy);
    assert.equal((await said(`${copy}\n${head}\n${table}`, { vendor: copy }, 'vendor'))[0], null, copy);
  }
});

test('the next page belongs to the document if the page before it says so', async () => {
  const [first, ...more] = table.split('\n').slice(1), header = table.split('\n')[0];
  // The amount due at the top of the first page looks like the end of a document.
  const pages = (one, two) => [`${head}\nAmount due: $38.50\n${header}\n${first}${one}`, `${two}${header}\n${more.join('\n')}`];
  const read = async (one, two) => (await scan(pages(one, two), [{ ...facts, balance_due: '$38.50' }], { numbers: ['A-1', null], roles: ['start', 'continues'] })).map(record => [record.pages, record.review.map(({ reason }) => reason)]);
  assert.deepEqual(await read('\nContinued on next page', ''), [[[1, 2], []]]);
  assert.deepEqual(await read('\n1 / 2', '2 / 2\n'), [[[1, 2], []]]);
  assert.deepEqual(await read('', ''), [[[1, 2], ['uncertain-boundary']]]);
  assert.deepEqual(await read('\n1 / 2', '3 / 4\n'), [[[1, 2], ['uncertain-boundary']]]);
});

test('a credit note prints a quote number as a reference, and its net amount has a sign', async () => {
  const credit = `Alder Electric\nCREDIT NOTE\nCredit Note No: A-1\nQuote No: Q-858\nDate: 2026-02-03\nQuantity | Description | Unit Price | Amount\n-2 | Copper pipe | 10.00 | -20.00\nNet | VAT 10% | Please pay | \n-20.00 | -2.00 | -22.00`;
  const answer = { rows: [{ quantity: '-2', description: 'Copper pipe', unit_price: '10.00', amount: '-20.00' }], subtotal: '-20.00', tax: '-2.00', total: '-22.00', currency: null };
  assert.deepEqual(await said(credit, answer, 'invoice_number', 'subtotal', 'total'), ['A-1', -20, -22, []]);
  assert.deepEqual(await said(credit, { ...answer, subtotal: null }, 'subtotal'), [-20, []]);
});

test('"Taxable amount" is the subtotal if the items add up to it', async () => {
  const page = amount => `${head}\n${table.replace('Subtotal | | | 35.00', `Taxable amount | | | ${amount}`)}`;
  assert.deepEqual(await said(page('35.00'), { subtotal: null }, 'subtotal'), [35, []]);
  assert.ok((await said(page('30.00'), {}, 'subtotal'))[1].length > 0);
  // Without the total there is no proof by the sums, and a person must see that the subtotal is left out too.
  assert.deepEqual(await said(page('35.00'), { subtotal: null, total: null }), [['subtotal maybe-missed', 'total maybe-missed']]);
});

test('"Date" of a second look is not the label "Ship Date"', async () => {
  const page = `${head.replace('Date:', 'Order Date: 2026-01-30\nShip Date: 2026-02-01\nDate:')}\n${table}`;
  for (const date of ['2026-01-30', '2026-02-01']) {
    const record = await one(page, { ...facts, issue_date: date }, { look: line => /date/.test(line) ? { value: date, label: 'Date:' } : undefined });
    assert.equal(record.data.issue_date, null, date);
  }
});

test('OCR reads letters of a label as others of the same form', async () => {
  for (const [text, colon, label] of [['Bill tc party', false, 'bill to party'], ['Payoble by', false, 'payable by'], ['Amounl Duc', false, 'amount due'], ['SUBTOIAL', false, 'subtotal'], ['OUE DATE', false, 'due date'], ['Oue', true, 'due'], ['Tc', true, 'to'],
    ['Farms', false, null], ['Fax Number', true, null], ['Order No', true, null], ['Tc', false, null], ['Client', true, null]]) assert.equal(misreadLabel(text, colon), label, text);
  const page = `${head.replace('A-1', 'A-1\nBill tc party: | Harbor Hotel\nPO Nc.: | - | 77123\nPayoble by: | 2026-03-05')}\n${table.replace('Subtotal', 'SUBTOIAL')}`;
  const answer = { customer: 'Harbor Hotel', po_number: '77123', due_date: '2026-03-05' };
  assert.deepEqual(await said(page, answer, 'customer', 'po_number', 'due_date', 'subtotal'), ['Harbor Hotel', '77123', '2026-03-05', 35, []]);
  for (const [field, value] of [['customer', null], ['po_number', null], ['due_date', null]]) assert.ok((await said(page, { ...answer, [field]: value }, field))[1].length > 0, `${field} left out`);
  assert.deepEqual(await said(page, { ...answer, subtotal: null }, 'subtotal'), [35, []]);
  // The source has the printed label.
  const { sources } = await one(page, { ...facts, ...answer });
  assert.match(sources.due_date.text, /Payoble by/);
});

test('words and spots near an amount that do not change it', async () => {
  // "0008419" is a number and not "in thousands", and the header of the items is not about the amount above it.
  const top = `${head}\nBalance Due | Invoice No\n$38.50 | 0008419\nHourly rate | Description | Hours | Amount\n10.00 | Copper pipe | 2 | 20.00\n5.00 | Pump seal kit | 3 | 15.00\nSubtotal | | | 35.00\nTax | | | 3.50\nTotal | | | $38.50`.replace('A-1', '0008419');
  assert.deepEqual(await said(top, { invoice_number: '0008419', balance_due: '$38.50' }, 'balance_due'), [38.5, []]);
  assert.deepEqual(await said(`${head}\n${table}\nAmount Paid | | | 8.50\nBalance Due | i | | 30.00`, { amount_paid: '8.50', balance_due: '30.00' }, 'balance_due'), [30, []]);
  // "Rounding" in a row of sums is about its own column only.
  const row = `${head}\n${items}\nSubtotal | Tax | Rounding | Total\n35.00 | 3.51 | -0.01 | $38.50`;
  assert.deepEqual(await said(row, { tax: '3.51' }, 'subtotal', 'tax', 'total'), [35, 3.51, 38.5, []]);
});

test('the words below a name: a slogan, the rest of the name, and a freight company', async () => {
  const page = second => `Alder Fencing\n${second}\n12 Dock Street\nDayton, OH 45402\nInvoice No: A-1\nDate: 2026-02-03\nBill To: | Harbor Hotel\n${table}`;
  const read = second => said(page(second), { vendor: 'Alder Fencing', customer: 'Harbor Hotel' }, 'vendor');
  assert.deepEqual(await read('A family business'), ['Alder Fencing', []]);
  assert.deepEqual(await said(`Vega Freight\nLines\n12 Dock Street\nDayton, OH 45402\nInvoice No: A-1\nDate: 2026-02-03\nBill To: | Harbor Hotel\n${table}`, { vendor: 'Vega Freight Lines', customer: 'Harbor Hotel' }, 'vendor'), ['Vega Freight Lines', []]);
  assert.equal((await read('Supply'))[0], null);
});

test('a receipt with the short name of the shop, cash, and an address in one line', async () => {
  const receipt = `COSTCO\nWHOLESALE\n12 Dock Street\nDayton, OH 45402\n2026-02-03\nCopper pipe | 20.00\nPump seal kit | 5.00\nTotal | 25.00\nCash | 50.00\nChange | 25.00\nThank you for shopping at COSTCO WHOLESALE`;
  const answer = { invoice_number: null, vendor: 'COSTCO', subtotal: null, tax: null, total: '25.00', currency: null, rows: [{ description: 'Copper pipe', amount: '20.00' }, { description: 'Pump seal kit', amount: '5.00' }] };
  assert.deepEqual((await said(receipt, answer, 'vendor', 'total')).slice(0, 2), ['COSTCO', 25]);
  assert.equal((await said(receipt.replace('COSTCO\nWHOLESALE\n12 Dock Street', 'Unit 5, Alder Tower\nAlder Tower, Dock Road, Dayton, OH 45402'), { ...answer, vendor: 'Alder Tower, Dock Road, Dayton, OH 45402' }, 'vendor'))[0], null);
});

test('the end of a description with a number in it does not belong to the row of sums below it', async () => {
  for (const [first, second] of [['Extension cord', '12/3, 50 ft'], ['Downspout, white,', '10 ft'], ['Cedar fence panel', '6x8']]) {
    const page = `${head}\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\n3 | ${first} | 5.00 | 15.00\n | ${second}\n | | Merchandise Total | 35.00\n | | Tax | 3.50\n | | Total | $38.50`;
    assert.deepEqual(await said(page, { rows: [rows[0], { ...rows[1], description: `${first} ${second}` }] }, 'subtotal'), [35, []], second);
  }
});

test('the line of an address at the top does not make the next line the name of the shop', async () => {
  const receipt = 'BATHURSTST.POSTSHOP 7000\nCARDPACK SIMx1 | 5.00\nTOTAL | $5.00\nInvoice No: A-1\nDate: 2026-02-03';
  const answer = { invoice_number: 'A-1', issue_date: '2026-02-03', subtotal: null, tax: null, total: '$5.00', rows: [] };
  assert.ok((await said(receipt, { ...answer, vendor: 'CARDPACK SIMx1' }))[0].includes('vendor conflict'));
  const town = '200BOUL.CAVENDISH\nVille St-Laurent-H4R2J7\nMagasin 33\nPicard Tools Inc\nTOTAL | $5.00\nInvoice No: A-1\nDate: 2026-02-03';
  assert.ok((await said(town, { ...answer, vendor: 'Ville St-Laurent-H4R2J7' }))[0].some(text => text.startsWith('vendor')));
});

test('a second look does not take the label "Job Site:" away from the name of another customer', async () => {
  const page = `INVOICE | Alder Electric\n | 12 Dock Street\n | Tucson, AZ 85701\nHarbor Hotel | Job Site: | Rosewood Clinic\n1500 Technology Way | | 9 Quay Road\nDayton, OH 45402 | | Albany, NY 12207\nInvoice No: A-1\nDate: 2026-02-03\n${table}`;
  const record = await one(page, { ...facts, customer: 'Rosewood Clinic' }, { look: line => /customer/.test(line) ? { value: 'Rosewood Clinic', label: null } : undefined });
  assert.equal(record.data.customer, null);
  assert.ok(opened(record).includes('customer label-mismatch'));
});

test('two equal answers do not change a total that a printed rounding explains', async () => {
  const page = `${head}\n${table.replace('Tax | | | 3.50', 'Round off | | | 0.02').replace('Total | | | $38.50', 'Grand Total | | | $35.02')}`;
  const wrong = { ...facts, tax: null, total: '$35.00' };
  assert.equal((await one(page, wrong, { look: line => /total/.test(line) ? { value: '$35.00', label: 'Grand Total' } : undefined })).data.total, null);
});

test('the net amount beside the total in a row of sums is the subtotal, and "Paymenf Due" is a due date', async () => {
  const page = `${head}\nTotal: $35.00\n${table.split('\n').slice(0, 3).join('\n')}\nNet | Total to pay\n35.00 | 35.00`;
  assert.deepEqual(await said(page, { subtotal: null, tax: null, total: '$35.00' }, 'subtotal', 'total'), [35, 35, []]);
  assert.ok((await said(`${head}\nPaymenf Due: 2026-03-05\n${table}`, {}))[0].includes('due_date maybe-missed'));
});
