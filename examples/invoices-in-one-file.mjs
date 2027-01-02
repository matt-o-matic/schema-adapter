// One PDF with many invoices into one record for each invoice, with progress and a rerun of failed pages.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extractRecords, sumUsage } from '@matt-o-matic/schema-adapter';
import { openai } from '@matt-o-matic/schema-adapter/openai';

const here = name => fileURLToPath(new URL(name, import.meta.url));
const schema = JSON.parse(await readFile(here('schemas/invoice.json'), 'utf8'));

export async function readInvoices(file, provider, signal) {
  // Every call costs tokens, also in a run that fails.
  const calls = [];
  const options = { schema, provider, sendDocument: true, signal, onUsage: call => { calls.push(call); }, assume: { dollar: 'USD' }, onProgress: ({ stage, done, total }) => console.error(`${stage} ${done}/${total}`) };
  const result = await extractRecords(file, options);
  const records = [...result.records];
  // Every page has a role. A page that is not part of an invoice needs a look.
  const loose = pages => pages.filter(page => ['other', 'unassigned'].includes(page.role));
  const open = loose(result.pages);
  // One failed call does not lose the other invoices. Read only its pages again.
  const failed = [];
  // Two failed invoices can share a page. Their pages are read again together, once.
  const parts = [];
  for (const part of result.failed) {
    const joined = parts.filter(other => other.pages.some(page => part.pages.includes(page)));
    for (const other of joined) parts.splice(parts.indexOf(other), 1);
    parts.push({ ...part, pages: [...new Set([...joined, part].flatMap(({ pages }) => pages))].sort((a, b) => a - b) });
  }
  for (const part of parts) {
    // Another invoice on the same page is already here, and a second run would add it again. A person reads this part.
    if (result.records.some(record => record.pages.some(page => part.pages.includes(page)))) { failed.push(part); continue; }
    try {
      const again = await extractRecords(file, { ...options, pages: part.pages });
      records.push(...again.records);
      failed.push(...(again.records.length || again.failed.length ? again.failed : [part]));
      open.push(...loose(again.pages));
    } catch (error) {
      if (signal?.aborted) throw error;
      failed.push({ ...part, message: error.message });
    }
  }
  return { records, failed, loose: open, usage: sumUsage(...calls) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { records, failed, loose, usage } = await readInvoices(process.argv[2] ?? here('files/invoices.pdf'), openai({ apiKey: process.env.OPENAI_API_KEY }));
  for (const { pages, data, children, review } of records) console.log(`Pages ${pages.join(', ')}: ${data.invoice_number} from ${data.vendor}, total ${data.total}, ${children.lines.length} lines, ${review.length} values to check`);
  console.log({ failed, loose, usage });
}
