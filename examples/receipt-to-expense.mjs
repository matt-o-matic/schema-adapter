// A photo of a receipt into the values of an expense form.
// Install the optional OCR packages first: npm install tesseract.js @tesseract.js-data/eng
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extractRecords } from '@matt-o-matic/schema-adapter';
import { openai } from '@matt-o-matic/schema-adapter/openai';

const here = name => fileURLToPath(new URL(name, import.meta.url));
const schema = JSON.parse(await readFile(here('schemas/receipt.json'), 'utf8'));

export async function readReceipt(file, provider) {
  const { records: [record], failed } = await extractRecords(file, { schema, provider, sendDocument: true, assume: { dateOrder: 'MDY', dollar: 'USD' } });
  if (!record) throw new Error(failed[0]?.message ?? 'No receipt was found.');
  return {
    fields: record.data,                       // Pre-fill the form with these. A value that needs a review is null.
    lines: record.children.lines,
    check: record.review.map(({ path, message, candidate }) => ({ field: path, message, printed: candidate })),
    ready: record.ready
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const provider = openai({ apiKey: process.env.OPENAI_API_KEY });
  console.log(JSON.stringify(await readReceipt(process.argv[2] ?? here('files/receipt.jpg'), provider), null, 2));
}
