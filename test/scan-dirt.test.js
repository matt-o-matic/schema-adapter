// What a scanner adds to a page: dirt that OCR reads as letters, dot leaders, stamps and shifted pages. Each rule has a case that must not change.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { extractPages } from '../dist/documents/extract.js';
import { findPositions } from '../dist/documents/page-position.js';
import { visualLines } from '../dist/documents/reading.js';
import { withoutLeaders } from '../dist/documents/scan-image.js';
import { areScansOfOne } from '../dist/documents/split.js';
import { invoice, start } from './record-helpers.js';

const png = async (height = 600) => new Uint8Array(await sharp({ create: { width: 800, height, channels: 3, background: '#ffffff' } }).png().toBuffer());
const blank = await png();
const word = (text, x0, y0, width, height, confidence) => ({ text, x0, x1: x0 + width, y0, y1: y0 + height, confidence });
const texts = words => visualLines([{ words }]).map(cells => cells.map(({ text }) => text).join(' | '));
let id = 0;
const lineOf = (content, page, fromImage = true) => { const segments = content.split('|').map((cell, at) => ({ text: cell.trim(), x0: at * 200, x1: at * 200 + 180 })).filter(({ text }) => text); return { id: ++id, page, segments, text: segments.map(({ text }) => text).join('  '), fromImage }; };
const linesOf = (content, page = 1, fromImage = true) => { id = page === 1 ? 0 : id; return content.trim().split('\n').map(line => lineOf(line, page, fromImage)); };
const wordsOf = (content, confidence = 95) => content.trim().split('\n').map((line, row) => ({ words: line.split('|').flatMap((cell, at) => cell.trim().split(' ').filter(Boolean).map((text, place) => ({ text, x0: at * 200 + place * 14, x1: at * 200 + place * 14 + 10, y0: row * 20, y1: row * 20 + 10, confidence }))) }));

const items = [{ quantity: '2', description: 'Copper pipe', unit_price: '10.00', amount: '20.00' }, { quantity: '3', description: 'Pump seal kit', unit_price: '5.00', amount: '15.00' }];
const facts = { vendor: 'Alder Electric', invoice_number: 'AE-20417', issue_date: '2026-02-03', subtotal: '35.00', tax: '3.50', total: '$38.50', currency: '$', rows: items };
const head = 'Alder Electric\nInvoice No: AE-20417\nDate: 2026-02-03';
const body = (names = ['Copper pipe', 'Pump seal kit'], end = 'Tax | | | 3.50\nTotal | | | $38.50') => `Quantity | Description | Unit Price | Amount\n2 | ${names[0]} | 10.00 | 20.00\n3 | ${names[1]} | 5.00 | 15.00\nSubtotal | | | 35.00\n${end}`;
/** `segments` has the answers of the split stage for each page, and `again` the ones for a page that is asked alone. */
async function read(pages, answers, { segments = [[start(null, { number: 'AE-20417' })]], again = {}, second, confidence, fromImage = true } = {}) {
  let next = 0;
  const list = pages.map((content, at) => ({ page: at + 1, lines: linesOf(content, at + 1, fromImage), ...(fromImage ? { images: [blank], words: [wordsOf(content, confidence)], ...(second ? { reread: async () => [wordsOf(second)] } : {}) } : {}) }));
  let asked = 0;
  const provider = { name: 'fake', async complete({ task, input, responseSchema }) {
    if (task === 'split') { asked += 1; return { output: { pages: list.filter(({ page }) => asked === 1 || new RegExp(`\\b[Pp]age ${page}\\b`).test(input)).map(({ page }) => ({ page, segments: (asked > 1 && again[page]) || segments[page - 1] })) } }; }
    if (task !== 'extract') return { output: { answers: [] } };
    const { rows, ...fields } = [answers].flat()[Math.min(next++, [answers].flat().length - 1)];
    return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items: of, properties }]) => [key, type === 'object' ? { ...Object.fromEntries(Object.keys(properties).map(name => [name, null])), value: fields[key] ?? null } : rows.map(row => ({ ...Object.fromEntries(Object.keys(of.properties).map(name => [name, null])), ...row }))])) };
  } };
  return extractPages(list, { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 });
}
const opened = ({ review }) => review.map(({ path, reason }) => `${path} ${reason}`);
const one = async (content, answer = {}, options) => { const [record] = (await read([content], { ...facts, ...answer }, options)).records; return { ...record.data, names: record.children.lines.map(({ description }) => description), open: opened(record) }; };

test('a dark strip that OCR reads as letters is no text', () => {
  const real = [word('Invoice', 100, 100, 70, 18, 96), word('AE-20417', 180, 100, 90, 18, 95)];
  assert.deepEqual(texts([...real, word('TT', 1017, 105, 207, 4, 19), word('ESSE', 600, 100, 208, 32, 11), word('2s', 300, 95, 233, 33, 71)]), ['Invoice AE-20417']);
  // Large letters far from each other, a wide "mm", and a row number stay.
  assert.deepEqual(texts([word('VO', 100, 90, 73, 38, 91), word('1/2', 300, 100, 30, 17, 90), word('mm', 335, 104, 39, 12, 96), word('1', 600, 100, 8, 17, 40)]), ['VO | 1/2 mm | 1']);
});

test('dots that lead from a label to its value are painted white', () => {
  const [width, height] = [600, 100];
  const page = (...dots) => { const pixels = new Uint8Array(width * height).fill(255); for (const [x, y, w = 3, h = 3] of dots) for (let row = y; row < y + h; row++) pixels.fill(0, row * width + x, row * width + x + w); return pixels; };
  const dark = pixels => pixels.reduce((sum, value) => sum + (value < 128 ? 1 : 0), 0);
  const row = (count, gap = 14, y = 50) => Array.from({ length: count }, (_, at) => [100 + at * gap, y]);
  const letter = [300, 30, 10, 23];
  assert.equal(dark(withoutLeaders(page(...row(8), letter), width, height)), 230);
  // An ellipsis, spots at other distances, and the points between digits stay.
  for (const dots of [row(3), [[100, 50], [114, 50], [140, 50], [149, 50], [171, 50], [180, 50]], row(6).flatMap(([x, y]) => [[x, y], [x + 5, y - 17, 7, 20]])]) {
    const pixels = page(...dots);
    assert.equal(dark(withoutLeaders(pixels, width, height)), dark(pixels), JSON.stringify(dots));
  }
});

test('the small numbers of pages at the lower edge, as OCR misreads them', async () => {
  const positions = async (...last) => { const pages = last.map((text, at) => ({ page: at + 1, images: [blank], lines: linesOf(`Alder Electric\nCopper pipe | 20.00\n${text}`, at + 1) })); await findPositions(pages); return pages.map(({ position }) => position?.n); };
  assert.deepEqual(await positions('-1 of 3-', '-2 of 3-', '-3 of 3-'), [1, 2, 3]);
  assert.deepEqual(await positions('Invoice no. AE-20417 1 of 2', 'Invoice no. AE-20417 2 of 2'), [1, 2]);
  assert.deepEqual(await positions('Set of 1 of 2', 'Box 4 of 9'), [undefined, undefined]);
  // "212" is "2/2" only beside "1/2".
  assert.deepEqual([await positions('1/2', '212'), await positions('1/3', '212'), await positions('Mill Road 1', '212')], [[1, 2], [undefined, undefined], [undefined, undefined]]);
  const missing = async (...last) => (await read(last.map(text => `${head}\n${body()}\n${text}`), facts, { segments: last.map((_, at) => [start(null, { role: at ? 'continues' : 'start', number: 'AE-20417' })]) })).records.flatMap(({ review }) => review.map(({ reason }) => reason)).filter(reason => /page/.test(reason));
  assert.deepEqual(await missing('-1lof2-', '-2 of 2-'), []);
  // "1l of 13" can be page 1 or page 11.
  assert.ok((await missing('-1lof13-', '-2 of 13-')).length > 0);
});

test('a digit that can be a spot does not go into the name of an item', async () => {
  const names = async (printed, given, options) => { const { names, open } = await one(`${head}\n${body([printed, 'Pump seal kit'])}`, { rows: [{ ...items[0], description: given }, items[1]] }, options); return [names[0], open.length > 0]; };
  assert.equal((await names('Water heater anode 1 rod', 'Water heater anode rod'))[0] === 'Water heater anode 1 rod', false);
  // In a text page there are no spots, and the number is printed.
  assert.deepEqual(await names('Labour, 2 technicians', 'Labour, technicians', { fromImage: false }), ['Labour, 2 technicians', false]);
});

test('a small letter l behind a capital letter and a digit is a one', async () => {
  const names = async (printed, given) => { const { names, open } = await one(`${head}\n${body([printed, 'Pump seal kit'])}`, { rows: [{ ...items[0], description: given }, items[1]] }); return [names[0], open]; };
  for (const given of ['HEADLAMP BULB, H11', 'HEADLAMP BULB, H1l']) assert.deepEqual(await names('HEADLAMP BULB, H1l', given), ['HEADLAMP BULB, H11', []]);
  assert.deepEqual(await names('Olive oil 1l', 'Olive oil 1l'), ['Olive oil 1l', []]);
  assert.deepEqual((await names('HEADLAMP BULB, H1l', 'HEADLAMP BULB, H17'))[1], ['lines[0].description not-found']);
});

test('a second reading that repairs one line does not damage the others', async () => {
  const page = (customer, name) => `${head}\nBill To: | ${customer}\n${body([name, 'Pump seal kit'])}`, right = 'Toggle bolt 3/16 x 3', wrong = 'Toggle isin bolt 3/16 de 3';
  const both = async (first, second) => { const { customer, names, open } = await one(page(...first), { customer: 'Marigold Events', rows: [{ ...items[0], description: right }, items[1]] }, { second: page(...second) }); return [customer, names[0], open]; };
  assert.deepEqual(await both(['Mqqgold Fxxxts', right], ['Marigold Events', wrong]), ['Marigold Events', right, []]);
  // If both readings have another name, a person must look.
  assert.deepEqual((await both(['Mqqgold Fxxxts', wrong], ['Marigold Events', wrong]))[2], ['lines[0].description not-found']);
});

test('a second reading that loses the header or an open amount clears no question', async () => {
  const page = body().replace(/^/, `${head}\nPayment due: | 2026-03-05\n`), due_date = '2026-03-05', missing = { due_date, rows: [] };
  const opens = async (first, second, answer = missing) => (await one(first, answer, { second, confidence: 20 })).open;
  // Without the header, nothing shows where the items begin, so the lines would look like notes.
  for (const line of ['OO | OO | OO | OO', 'OO | OO | OO OO | OO']) assert.ok((await opens(page, page.replace(/^Quantity.*$/m, line))).includes('lines uncited-amount'), line);
  // The model left out one item, the new reading lost its amount, and no sum shows it.
  const short = page.replace(/\nSubtotal[^]*$/, ''), last = { due_date, subtotal: null, tax: null, total: null, currency: null, rows: [items[0]] };
  for (const line of ['3 | Pump seal kit | 5.00 | 15.00', '3 | Pump seal kit | OO | OO']) assert.ok((await opens(short, short.replace(/3 \| Pump.*$/m, line), last)).includes('lines uncited-amount'), line);
});

test('an answer without items goes to a person, also if no header can be read', async () => {
  const page = `${head}\nPayment due: | 2026-03-05\n${body().replace(/^Quantity.*$/m, '—')}`;
  for (const fromImage of [true, false]) {
    assert.deepEqual((await one(page, { due_date: '2026-03-05' }, { fromImage })).open, []);
    assert.ok((await one(page, { due_date: '2026-03-05', rows: [] }, { fromImage })).open.includes('lines uncited-amount'));
  }
});

test('a charge for the way between the subtotal and the total is the shipping, if the sums prove it', async () => {
  const end = (...lines) => `${head}\n${body(undefined, [...lines, 'Tax | | | 3.50', 'Total | | | $51.45'].join('\n'))}`, total = '$51.45';
  const shipping = async (content, answer) => { const result = await one(content, { total, ...answer }); return [result.shipping, result.names.length, result.open]; };
  for (const name of ['Trip charge', 'Fuel surcharge', 'Freight']) {
    assert.deepEqual(await shipping(end(`${name} | | | 12.95`), { shipping: '12.95' }), [12.95, 2, []], name);
    // The model left it out, or returned it as an item.
    assert.deepEqual(await shipping(end(`${name} | | | 12.95`)), [12.95, 2, []], name);
  }
  assert.deepEqual(await shipping(end('Trip charge | | | 12.95'), { rows: [...items, { description: 'Trip charge', quantity: null, unit_price: null, amount: '12.95' }] }), [12.95, 2, []]);
  // The sums do not prove it, or the charge has another purpose.
  assert.equal((await shipping(end('Fuel surcharge | | | 12.59')))[0], null);
  assert.equal((await shipping(end('Late fee | | | 12.95')))[0], null);
  // With an amount for the freight, the surcharge for the fuel is another charge.
  const both = await shipping(end('Freight | | | 10.00', 'Fuel surcharge | | | 2.95'), { shipping: '2.95' });
  assert.ok(both[2].some(entry => entry.startsWith('shipping')));
});

test('a scan with the stamp COPY is the same document', () => {
  const page = (...more) => linesOf(`${head}\n${more.join('\n')}\nTERMS ........ | NET 30 DAYS\n${body()}`), values = ['AE-20417', '2026-02-03', '38.50', '35.00', '3.50'];
  for (const stamp of ['COPY', '*** DUPLICATE ***', 'File copy', 'Kopie']) assert.ok(areScansOfOne(page('Bill To: Marigold Events'), page('Bill To: Marigold Events', stamp), values), stamp);
  // OCR lost the point of an amount that passed all checks in both documents.
  const lost = (one, two, values) => { const [a, b] = [one, two].map(price => linesOf(`${head}\n${body().replace('10.00', price)}`)); return areScansOfOne(a, b, values); };
  assert.deepEqual([lost('115.75', '11575', [...values, '115.75']), lost('115.75', '11575', values), lost('12.2', '12,2', [...values, '12.2']), lost('115.75', '11515', [...values, '115.75'])], [true, false, true, false]);
  // Another customer, or a line that is no stamp.
  assert.ok(!areScansOfOne(page('Bill To: Marigold Events'), page('Bill To: Tidewater Foods Ltd', 'COPY'), values));
});

test('a name that the scan prints three times in the same way is written like that', async () => {
  const pages = (name, times) => [`${name}\nInvoice No: AE-20417\nDate: 2026-02-03\n${body()}`, ...Array.from({ length: times - 1 }, (_, at) => `${name}\n${['Notes to the invoice AE-20417', 'The pump seal kit has a warranty of one year.'][at]}`)];
  const vendor = async (name, times, answer) => { const { records: [record] } = await read(pages(name, times), { ...facts, vendor: answer }, { segments: Array.from({ length: times }, (_, at) => [at ? { ...start(null, { number: 'AE-20417' }), role: 'continues' } : start(null, { number: 'AE-20417' })]) }); return record.data.vendor; };
  assert.equal(await vendor('Alder Croft Uniforms', 3, 'Alder Craft Uniforms'), 'Alder Croft Uniforms');
  // Two times can be chance, and OCR can always read "l" as "t".
  assert.notEqual(await vendor('Alder Croft Uniforms', 2, 'Alder Craft Uniforms'), 'Alder Croft Uniforms');
  assert.notEqual(await vendor('Atder Croft Uniforms', 3, 'Alder Croft Uniforms'), 'Atder Croft Uniforms');
});
