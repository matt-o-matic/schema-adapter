// The picture of a receipt gets more than one reading. Equal readings prove a value, and different ones go to a person.
// The receipts are invented, and a fake provider gives the readings.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { extractPages } from '../dist/documents/extract.js';

const blank = async (width, height) => new Uint8Array(await sharp({ create: { width, height, channels: 3, background: '#fff' } }).png().toBuffer());
const [SMALL, LARGE] = [await blank(300, 700), await blank(800, 1600)];
const columns = [
  { name: 'vendor', type: 'string', required: true }, { name: 'issue_date', type: 'date' }, { name: 'subtotal', type: 'number' },
  { name: 'tax', type: 'number' }, { name: 'total', type: 'number', required: true }
];
const schema = { name: 'receipts', columns };
const withItems = { ...schema, children: [{ name: 'lines', columns: [{ name: 'description', type: 'string' }, { name: 'amount', type: 'number' }] }] };

const PAPER = 'Alder Kitchen\n12 Mill Road\n03/14/2026 18:20\nSoup | 8.00\nBread | 7.00\nSubtotal | 15.00\nTax | 1.05\nTotal | 16.05\nThank you';
const VALUES = { vendor: 'Alder Kitchen', issue_date: '03/14/2026', subtotal: '15.00', tax: '1.05', total: '16.05' };

const linesOf = text => text.split('\n').map((line, index) => {
  const segments = line.split('|').map((part, at) => ({ text: part.trim(), x0: at * 200, x1: at * 200 + 90 }));
  return { id: index + 1, page: 1, segments, text: segments.map(item => item.text).join('  '), fromImage: true };
});
/** Runs one picture. `ocr` is the text of OCR. `first` to `third` change the answers of the readings, and `copy` is the text that the second one copies. */
async function read({ png = SMALL, ocr = PAPER, copy = PAPER, first = {}, second = {}, third = {}, names = [], receipts = 1, items, split = [{ role: 'start', first_line: null, first_text: null, number: null, side_by_side: false }] } = {}) {
  const calls = [];
  const provider = { name: 'fake', async complete({ task, images, input, responseSchema }) {
    const { properties } = responseSchema, kind = task !== 'extract' ? task : properties.lines ? 'second' : !properties.fields ? 'first' : 'third';
    calls.push({ kind, images: images.length, input, data: images[0]?.data });
    if (task === 'split') return { output: { pages: [{ page: 1, segments: split }] } };
    if (task === 'look') return { output: { answers: [] } };
    const change = { first, second, third }[kind], single = kind === 'third';
    if (change instanceof Error) throw change;
    const values = { ...VALUES, ...change };
    if (kind === 'first') return { output: Object.fromEntries(Object.entries(properties).map(([name, part]) => [name, part.type === 'array' ? items : { ...Object.fromEntries(Object.keys(part.properties).map(key => [key, null])), value: values[name] }])) };
    const asked = JSON.parse(input.split('\n').find(line => line.startsWith('Fields: ')).slice(8));
    const fields = Object.fromEntries(asked.map(({ key, name }) => [key, single ? { line: values[name], value: values[name] } : values[name]]));
    return { output: single ? { names, fields } : { lines: copy.split('\n').map(line => ({ cells: line.split('|').map(cell => cell.trim()) })), receipts, names, fields } };
  } };
  const result = await extractPages([{ page: 1, lines: linesOf(ocr), images: [png] }], { schema: items ? withItems : schema, provider, assume: { dateOrder: 'MDY', century: 2000, dollar: 'USD' }, concurrency: 1 });
  const [record] = result.records;
  return { records: result.records, data: record.data, open: [...new Set(record.review.map(({ path }) => path))].sort(), review: record.review, calls: calls.map(({ kind }) => kind), requests: calls };
}
/** The text of OCR with one line that is not readable. */
const without = (...words) => PAPER.split('\n').map(line => words.some(word => line.includes(word)) ? '~ . =' : line).join('\n');

test('a second reading proves what OCR could not read', async () => {
  const { data, open, requests } = await read({ ocr: '~ . =\n= . ~\nSoup | 8.00\n~ ~\nTotal | 1' });
  assert.deepEqual([data, open], [{ vendor: 'Alder Kitchen', issue_date: '2026-03-14', subtotal: 15, tax: 1.05, total: 16.05 }, []]);
  // The second reading gets the complete picture and larger parts, and it does not get the first answers.
  const second = requests.find(({ kind }) => kind === 'second');
  assert.ok(second.images > 2);
  for (const { input } of requests) assert.doesNotMatch(input, /Alder|16\.05|03\/14/);
});

test('the first reading gets a small picture in a larger size, and a large picture as it is', async () => {
  const sizeOf = async png => { const { width, height } = await sharp(png).metadata(); return [width, height]; };
  const firstOf = async png => { const { requests } = await read({ png }); return sizeOf(requests.find(({ kind }) => kind === 'first').data); };
  const [width, height] = await firstOf(SMALL);
  assert.ok(width > 700 && Math.abs(height / width - 700 / 300) < 0.02 && width * height < 1_600_000, `${width} x ${height}`);
  assert.deepEqual(await firstOf(LARGE), [800, 1600]);
});

test('a receipt gets more readings only if OCR and the sums do not prove the first one', async () => {
  const clear = await read();
  assert.deepEqual([clear.calls, clear.open, clear.data.total], [['split', 'first'], [], 16.05]);
  // OCR did not read the subtotal, and the sums of the second reading prove it.
  assert.deepEqual((await read({ ocr: without('Subtotal') })).calls, ['split', 'first', 'second']);
  // Only the model sees the date, so three readings must give it.
  assert.deepEqual((await read({ ocr: without('03/14') })).calls, ['split', 'first', 'second', 'third']);
  // The first reading leaves out the name.
  assert.ok((await read({ first: { vendor: null } })).calls.includes('second'));
});

test('a doubt about the number of receipts in the picture brings a second reading', async () => {
  const split = [{ role: 'start', first_line: null, first_text: null, number: null, side_by_side: true }];
  const { calls, open } = await read({ split });
  assert.deepEqual([calls, open], [['split', 'first', 'second'], []]);
  assert.ok((await read({ split, receipts: 2 })).review.some(({ reason }) => reason === 'side-by-side'));
});

test('a digit on which the readings do not agree goes to a person, if OCR and the sums do not show it', async () => {
  const other = { issue_date: '03/11/2026' }, copy = PAPER.replace('03/14', '03/11');
  for (const change of [{ first: other }, { second: other, copy }, { third: other }, { second: other, third: other, copy }]) {
    const { data, open } = await read({ ocr: without('03/14'), ...change });
    assert.deepEqual([data.issue_date, open], [null, ['issue_date']], JSON.stringify(change));
  }
  // OCR shows the same day as two of the three readings.
  const { data, open } = await read({ first: other });
  assert.deepEqual([data.issue_date, open], ['2026-03-14', []]);
});

test('OCR proves the digit of a date, also if it misread another part of the date', async () => {
  // OCR did not read the name either, so the first reading is not proven.
  const other = { issue_date: '03/11/2026' }, seen = text => without('Alder').replace('03/14/2026', text);
  const { data, open } = await read({ ocr: seen('03/14/202¢'), first: other });
  assert.deepEqual([data.issue_date, open], ['2026-03-14', []]);
  // The digit is damaged, the text shows the other day, too much is damaged, or the text shows both days.
  for (const text of ['03/1¢/2026', '03/11/202¢', '08/14/202¢', '03/14/202¢ 03/11/2O26']) assert.deepEqual((await read({ ocr: seen(text), first: other })).open, ['issue_date'], text);
});

test('no vote settles a digit, also on a large picture', async () => {
  const large = await read({ png: LARGE, ocr: without('03/14'), first: { issue_date: '03/11/2026' } });
  assert.deepEqual([large.data.issue_date, large.open, large.calls], [null, ['issue_date'], ['split', 'first', 'second', 'third']]);
  // "03/1/2026" is "03/14/2026" with one digit less.
  assert.deepEqual((await read({ ocr: without('03/14'), first: { issue_date: '03/1/2026' } })).open, ['issue_date']);
});

test('a day without its year is not another day', async () => {
  const copy = PAPER.replace('03/14/2026', "14 MAR '26");
  const { data, open } = await read({ ocr: without('03/14'), copy, first: { issue_date: '14 MAR' }, second: { issue_date: "14 MAR '26" }, third: { issue_date: "MAR'14'26" } });
  assert.deepEqual([data.issue_date, open], ['2026-03-14', []]);
});

test('a date that one of the readings cannot see goes to a person', async () => {
  const { open, review } = await read({ ocr: without('03/14'), third: { issue_date: null } });
  assert.deepEqual(open, ['issue_date']);
  assert.match(review[0].message, /Not every reading/);
});

test('the sums choose between two totals', async () => {
  const wrong = await read({ ocr: without('Total', 'Subtotal'), first: { total: '18.05' } });
  assert.deepEqual([wrong.data.total, wrong.open], [16.05, []]);
  // Nothing on this slip proves one of the two amounts.
  const slip = 'Alder Kitchen\n03/14/2026\nTotal | 16.05';
  const { data, open } = await read({ ocr: 'Alder Kitchen\n03/14/2026\n~ . =', copy: slip, first: { subtotal: null, tax: null, total: '18.05' }, second: { subtotal: null, tax: null }, third: { subtotal: null, tax: null } });
  assert.deepEqual([data.total, open], [null, ['total']]);
});

test('the sums prove a total against two readings and OCR, if one digit differs', async () => {
  const items = 'Alder Kitchen\n12 Mill Road\n03/14/2026 18:20\nSoup | 8.00\nBread | 7.00\nTea | 1.05\nTotal | 16.05\nCash | 16.05\nThank you', none = { subtotal: null, tax: null };
  const readWith = total => read({ ocr: items.replaceAll('16.05', total).replace('Alder Kitchen', '~ . ='), copy: items, first: { ...none, total }, second: none, third: { ...none, total } });
  const less = await readWith('16.03');
  assert.deepEqual([less.data.total, less.open], [16.05, []]);
  // A larger amount can have a tip in it, so a person decides.
  const more = await readWith('16.08');
  assert.deepEqual([more.data.total, more.open], [null, ['total']]);
});

test('amounts with a mark in front that nobody can read keep their value', async () => {
  const paper = 'Alder Kitchen\n03/14/2026\nSoup | .45,600\nRice | .74,000\nTotal | .119,600\nCash | .119,600', none = { subtotal: null, tax: null };
  const { data, open } = await read({ ocr: 'Alder Kitchen\n03/14/2026\n~ . =', copy: paper, first: { ...none, total: '119,600' }, second: { ...none, total: '119,600' }, third: { ...none, total: '119,600' } });
  assert.deepEqual([data.total, open], [119600, []]);
});

test('a mark that a person wrote on the receipt is not the name of the shop', async () => {
  // One reading takes the mall for the shop, so the checks look at the lines around the name.
  for (const mark of ['(handwritten) (P)', '(handwritten) ?-4', '(handwritten) R-1-2']) {
    const { data, open } = await read({ ocr: without('Subtotal').replace('Alder Kitchen', 'C. Alder'), copy: `${mark}\n${PAPER.replace('Alder Kitchen', 'C. Alder')}`, first: { vendor: 'C. Alder' }, second: { vendor: 'Mill Mall' }, third: { vendor: 'C. Alder' } });
    assert.deepEqual([data.vendor, open], ['C. Alder', []], mark);
  }
});

test('a brand, a shop and a company are names of one business', async () => {
  const copy = `ALDER\n${PAPER.replace('Alder Kitchen', 'Mill Road Foods Ltd')}`, names = ['ALDER', 'Mill Road Foods Ltd'];
  const { data, open } = await read({ ocr: `~\n${without('Alder')}`, copy, names, first: { vendor: 'ALDER' }, second: { vendor: 'Mill Road Foods Ltd' }, third: { vendor: 'ALDER' } });
  assert.deepEqual([names.includes(data.vendor), open], [true, []]);
  // A name that no other reading lists is a doubt.
  const doubt = await read({ ocr: without('Alder'), names: ['Alder Kitchen'], first: { vendor: 'Birch Cafe' }, second: { vendor: 'Alder Kitchen' }, third: { vendor: 'Cedar Bakery' } });
  assert.deepEqual([doubt.data.vendor, doubt.open], [null, ['vendor']]);
});

test('two letters that one reading does not take for a name go to a person', async () => {
  const copy = PAPER.replace('Alder Kitchen', 'OE');
  assert.deepEqual((await read({ ocr: without('Alder'), copy, names: ['OE'], first: { vendor: null }, second: { vendor: 'OE' }, third: { vendor: 'OE' } })).open, ['vendor']);
});

test('a letter on which the readings of a name differ goes to a person, if OCR and the address do not show it', async () => {
  const names = ['Alder Kitchen'], first = { vendor: 'Aldar Kitchen' }, nameOf = async change => { const { data, open } = await read({ ocr: without('Alder'), names, first, ...change }); return [data.vendor, open]; };
  // Two of three readings can misread the same worn letter.
  assert.deepEqual(await nameOf({}), [null, ['vendor']]);
  // OCR misread another letter of the name, or it has the name on two lines.
  assert.deepEqual(await nameOf({ ocr: PAPER.replace('Alder Kitchen', 'Alder Kitcnen') }), ['Alder Kitchen', []]);
  assert.deepEqual(await nameOf({ ocr: PAPER.replace('Alder Kitchen', 'Alder\nKitcnen') }), ['Alder Kitchen', []]);
  // OCR shows the letter of the other reading, or none of the two.
  assert.deepEqual(await nameOf({ ocr: PAPER.replace('Alder Kitchen', 'Aldar Kitcnen') }), [null, ['vendor']]);
  assert.deepEqual(await nameOf({ ocr: PAPER.replace('Alder Kitchen', 'Ald¢r Kitchen') }), [null, ['vendor']]);
  // The address on the receipt counts if OCR read it, or if the reading that copied it gives another name.
  const address = `${PAPER}\nwww.alderkitchen.example`;
  assert.deepEqual(await nameOf({ copy: address }), [null, ['vendor']]);
  assert.deepEqual(await nameOf({ copy: address, ocr: `${without('Alder')}\nwww.alderkitchen.example` }), ['Alder Kitchen', []]);
  assert.deepEqual(await nameOf({ copy: address.replace('Alder Kitchen', 'Aldar Kitchen'), names: ['Aldar Kitchen'], first: { vendor: 'Alder Kitchen' }, second: { vendor: 'Aldar Kitchen' }, third: { vendor: 'Aldar Kitchen' } }), ['Alder Kitchen', []]);
});

test('a name that one of the readings cannot see, or sees as another name, goes to a person', async () => {
  const names = ['Alder Kitchen'];
  assert.deepEqual((await read({ ocr: without('Alder'), names, first: { vendor: null } })).open, ['vendor']);
  assert.deepEqual((await read({ ocr: without('Alder'), names, first: { vendor: 'Cedar' } })).open, ['vendor']);
  // OCR shows the name too.
  for (const vendor of [null, 'Cedar']) assert.deepEqual((await read({ names, first: { vendor } })).data.vendor, 'Alder Kitchen');
});

test('a dispute about a letter of a name brings the third reading', async () => {
  assert.deepEqual((await read({ names: ['Alder Kitchen'], first: { vendor: 'Aldar Kitchen' } })).calls, ['split', 'first', 'second', 'third']);
});

test('a longer form of a name is not another spelling', async () => {
  // "The Alder Kitchen" is not another spelling of "Alder Kitchen".
  const article = await read({ ocr: without('Alder'), copy: `Alder Kitchen\n${PAPER.replace('Alder', 'The Alder')}`, names: ['Alder Kitchen', 'The Alder Kitchen'], first: { vendor: 'The Alder Kitchen' }, second: { vendor: 'The Alder Kitchen' }, third: { vendor: 'The Alder Kitchen' } });
  assert.deepEqual([article.data.vendor, article.open], ['The Alder Kitchen', []]);
});

test('a name on two lines stays complete', async () => {
  const copy = PAPER.replace('Alder Kitchen', 'ALDER\nMILL KITCHEN'), full = { vendor: 'ALDER MILL KITCHEN' };
  const { data, open } = await read({ ocr: without('Alder'), copy, names: ['ALDER', 'MILL KITCHEN'], first: full, second: { vendor: 'ALDER' }, third: full });
  assert.deepEqual([data.vendor, open], ['ALDER MILL KITCHEN', []]);
});

test('a name in two cells of one line stays complete', async () => {
  const text = PAPER.replace('Alder Kitchen', 'ALDER | GARDEN KITCHEN'), value = { vendor: 'ALDER GARDEN KITCHEN' };
  const { data, open } = await read({ ocr: text.replace('ALDER | GARDEN KITCHEN', '~ . ='), copy: text, first: value, second: value, third: value });
  assert.deepEqual([data.vendor, open], ['ALDER GARDEN KITCHEN', []]);
});

test('a name that goes on in the next line gives its printed part', async () => {
  const copy = PAPER.replace('Alder Kitchen', 'Restaurant: | Alder Kitchen\nHarbor'), full = { vendor: 'Alder Kitchen Harbor' };
  const { data, open } = await read({ ocr: without('Alder'), copy, first: full, second: full, third: full });
  assert.deepEqual([data.vendor, open], ['Alder Kitchen', []]);
});

test('a total below the subtotal stays in the review, also if all readings give it', async () => {
  const part = { total: '6.05' }, copy = PAPER.replace('Total | 16.05', 'Total | 6.05');
  const { open } = await read({ ocr: copy, copy, first: part, second: part, third: part });
  assert.ok(open.includes('total'), open.join());
});

test('two halves of one receipt become one record, and two receipts stay two', async () => {
  const part = (role, first_line) => ({ role, first_line, first_text: null, number: null, side_by_side: false });
  const split = [part('start', 1), part('start', 6)];
  const one = await read({ split });
  assert.deepEqual([one.records.length, one.data.total, one.data.vendor, one.open], [1, 16.05, 'Alder Kitchen', []]);
  const two = await read({ split, receipts: 2 });
  assert.equal(two.records.length, 2);
});

test('the values stay in the review if the second reading fails', async () => {
  const { data, open } = await read({ ocr: without('03/14'), second: new Error('busy') });
  assert.deepEqual([data.total, open.includes('issue_date')], [16.05, true]);
});

test('an item that the first reading left out goes to a person', async () => {
  const all = [{ description: 'Soup', amount: '8.00' }, { description: 'Bread', amount: '7.00' }];
  // OCR misread the amount of the last item, so only the sums and the second reading can show that it is missing.
  const ocr = without('Bread').replace('~ . =', 'Bread | 7215');
  assert.deepEqual((await read({ ocr, items: all })).open, []);
  assert.deepEqual((await read({ ocr, items: all.slice(0, 1) })).open, ['lines']);
  assert.deepEqual((await read({ items: all.slice(0, 1) })).open, ['lines']);
});
