// Names on a scan: the printed spelling counts more than the usual one of the model, and letters that OCR does not know do not hide a name.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { extractPages } from '../dist/documents/extract.js';
import { hasUnknownLetters } from '../dist/documents/lookalike.js';
import { facts, invoice, start } from './record-helpers.js';

const blank = new Uint8Array(await sharp({ create: { width: 800, height: 600, channels: 3, background: '#ffffff' } }).png().toBuffer());
/** One scanned invoice. `names` are the printed names of the items, and `said` has what the model returns for each of them, two times. */
async function scan(names, said) {
  const content = ['Alder Electric', 'Invoice No: A-1', 'Date: 2026-02-03', 'Bill To: Tidewater Foods', 'Quantity | Description | Unit Price | Amount', ...names.map(name => `2 | ${name} | 10.00 | 20.00`), `Total | | | $${names.length * 20}.00`];
  const cells = content.map(line => line.split('|').map((text, at) => ({ text: text.trim(), x0: at * 200, x1: at * 200 + 180 })).filter(({ text }) => text));
  const words = [cells.map((row, at) => ({ words: row.flatMap(({ text, x0 }) => text.split(' ').map((word, place) => ({ text: word, x0: x0 + place * 14, x1: x0 + place * 14 + 10, y0: at * 20, y1: at * 20 + 10, confidence: 95 }))) }))];
  const lines = cells.map((segments, at) => ({ id: at + 1, page: 1, segments, text: segments.map(({ text }) => text).join('  '), fromImage: true }));
  const answers = { ...facts, customer: 'Tidewater Foods', total: `$${names.length * 20}.00`, currency: '$' };
  const provider = { name: 'fake', async complete({ task, input, responseSchema }) {
    if (task === 'split') return { output: { pages: [{ page: 1, segments: [start(null, { number: 'A-1' })] }] } };
    if (task === 'look') return { output: { answers: input.split('\n').filter(line => /^\d+\. Image/.test(line)).map((_, at) => ({ question: at + 1, value: said.at(-1), label: null })) } };
    if (task !== 'extract') return { output: { answers: [] } };
    return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items }]) => [key, type === 'object' ? { value: answers[key] ?? null } : names.map((_, at) => ({ ...Object.fromEntries(Object.keys(items.properties).map(name => [name, null])), quantity: '2', description: said[at], unit_price: '10.00', amount: '20.00' }))])) };
  } };
  const { records } = await extractPages([{ page: 1, images: [blank], lines, words }], { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 });
  return { names: records[0].children.lines.map(({ description }) => description), open: records[0].review.map(({ path }) => path) };
}

test('the printed spelling of a name counts if the model returns it for another row', async () => {
  const [word, other] = ['Monteurstunde Elektriker', 'Monteursstunde Elektriker'];
  assert.deepEqual(await scan([word, word, word], [word, other, other]), { names: [word, word, word], open: [] });
  // If no row shows that OCR read the name well, the answer of the model stays: OCR can lose a letter.
  assert.deepEqual((await scan(['Walbox charger', 'Copper pipe'], ['Wallbox charger', 'Copper pipe'])).names, ['Wallbox charger', 'Copper pipe']);
});

test('letters that the text recognition does not know do not hide a name', async () => {
  for (const [name, ocr] of [['reinweiß', 'reinwei3'], ['warmweiß', 'warmweif3'], ['Möbelhaus', 'Mobelhaus'], ['für', 'fiir']]) assert.ok(hasUnknownLetters(name, ocr), name);
  for (const [name, ocr] of [['reinweiß', 'reinweis5'], ['Möbelhaus', 'Nobelhaus'], ['ß', '3'], ['white', 'whife']]) assert.ok(!hasUnknownLetters(name, ocr), name);
  assert.deepEqual(await scan(['Steckdose, reinwei3'], ['Steckdose, reinweiß']), { names: ['Steckdose, reinweiß'], open: [] });
  // Another letter differs too.
  assert.deepEqual((await scan(['Steckdose, reinwei3'], ['Leuchtdose, reinweiß'])).open, ['lines[0].description']);
});
