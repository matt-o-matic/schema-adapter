// Replays recorded answers with one mistake at a time, the kind that a model makes, and
// counts the mistakes that reach the data without a review entry. It makes no live calls.
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_LIMITS } from '@matt-o-matic/schema-adapter';
import { extractPages } from '../dist/documents/extract.js';
import { readPages } from '../dist/documents/pages.js';
import { loadFile } from '../dist/read.js';
import { cachedProvider, HERE, readJson, scoreRecord } from './score.mjs';

const show = process.argv.includes('--show');
const filter = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? '';
const set = (key, make) => output => { if (!output[key]) return false; const next = make(output[key].value, output); if (next === undefined || next === output[key].value) return false; output[key] = typeof next === 'object' && next ? { ...next } : { ...output[key], value: next }; return true; };
const swap = (a, b) => output => { if (!output[a]?.value || !output[b]?.value || output[a].value === output[b].value) return false; [output[a], output[b]] = [output[b], output[a]]; return true; };
const copy = (from, to) => output => { if (!output[from]?.value || !output[to] || output[from].value === output[to].value) return false; output[to] = { ...output[from] }; return true; };
const digit = value => value && /\d/.test(value) ? value.replace(/\d(?=\D*$)/, d => (Number(d) + 1) % 10) : undefined;
const rows = change => output => { const list = output.rows1; return list?.length ? change(list) : false; };
const cells = (a, b, i, j) => rows(list => { const [x, y] = [list[i], list.at(j)]; if (!x || !y || (x === y && a === b) || x[a] === undefined || y[b] === undefined || x[a] === y[b]) return false; [x[a], y[b]] = [y[b], x[a]]; return true; });
export const MUTATIONS = {
  'vendor and customer swapped': swap('vendor', 'customer'), 'customer as vendor': copy('customer', 'vendor'), 'vendor as customer': copy('vendor', 'customer'),
  'vendor name cut': set('vendor', value => value?.split(' ').length > 1 ? value.split(' ').slice(0, -1).join(' ') : undefined), 'vendor name without its start': set('vendor', value => value?.split(' ').length > 1 ? value.split(' ').slice(1).join(' ') : undefined),
  'vendor address as vendor': set('vendor', value => value ? 'Boise, ID 83702' : undefined), 'invented vendor': set('vendor', () => 'Acme Corporation'),
  'subtotal as total': copy('subtotal', 'total'), 'total as subtotal': copy('total', 'subtotal'), 'balance as total': copy('balance_due', 'total'), 'total as balance': copy('total', 'balance_due'),
  'tax as shipping': copy('tax', 'shipping'), 'tax and shipping swapped': swap('tax', 'shipping'), 'paid as balance': copy('amount_paid', 'balance_due'), 'tax as total': copy('tax', 'total'), 'shipping as tax': copy('shipping', 'tax'), 'tax as discount': copy('tax', 'discount'), 'total as paid': copy('total', 'amount_paid'),
  'issue and due date swapped': swap('issue_date', 'due_date'), 'due date as issue date': copy('due_date', 'issue_date'), 'valid until as quote date': copy('valid_until', 'quote_date'),
  'order number as invoice number': copy('po_number', 'invoice_number'), 'invoice number as order number': copy('invoice_number', 'po_number'),
  ...Object.fromEntries(['invoice_number', 'quote_number', 'issue_date', 'quote_date', 'date', 'due_date', 'subtotal', 'tax', 'total', 'balance_due', 'shipping'].flatMap(key => [[`one digit of ${key} is wrong`, set(key, digit)], [`${key} is left out`, set(key, value => value ? null : undefined)]])),
  'all minus signs are lost': output => { let changed = false; const plain = value => { if (typeof value !== 'string' || !/^\W*[-−–(]\W*\d|\d\s*-\W*$/.test(value)) return value; changed = true; return value.replace(/[-−–()]/g, '').trim(); }; for (const [key, item] of Object.entries(output)) { if (Array.isArray(item)) for (const row of item) for (const name of ['quantity', 'unit_price', 'amount']) row[name] = plain(row[name]); else if (item && /total|tax|balance|paid/.test(key)) item.value = plain(item.value); } return changed; },
  'sign of the total is lost': set('total', value => value?.includes('-') ? value.replace('-', '') : undefined), 'total is made negative': set('total', value => value && !value.includes('-') ? `-${value}` : undefined),
  'first item is left out': rows(list => (list.shift(), true)), 'last item is left out': rows(list => (list.pop(), true)), 'middle item is left out': rows(list => list.length > 2 && (list.splice(1, 1), true)), 'all items are left out': rows(list => (list.length = 0, true)),
  'an item is repeated': rows(list => (list.push({ ...list[0] }), true)), 'items in another order': rows(list => list.length > 1 && (list.reverse(), true)),
  'amounts of two items swapped': cells('amount', 'amount', 0, -1), 'amounts and lines of two items swapped': rows(list => { const [a, b] = [list[0], list.at(-1)]; if (a === b || a.amount === b.amount) return false; [a.amount, b.amount] = [b.amount, a.amount]; if (a.line) { a.last_line = b.last_line; } return true; }),
  'names of two items swapped': cells('description', 'description', 0, -1), 'price as amount': cells('unit_price', 'amount', 0, 0), 'quantity as price': cells('quantity', 'unit_price', 0, 0),
  'one digit of an amount is wrong': rows(list => { list[0].amount = digit(list[0].amount) ?? null; return true; }), 'an amount is left out': rows(list => (list[0].amount = null, true)), 'a price is left out': rows(list => list[0].unit_price !== undefined && (list[0].unit_price = null, true)), 'a quantity is left out': rows(list => list[0].quantity !== undefined && (list[0].quantity = null, true)),
  'a name is cut': rows(list => { const words = list[0].description?.split(' ') ?? []; if (words.length < 2) return false; list[0].description = words.slice(0, -1).join(' '); return true; }),
  'the total is an item': rows(list => { list.push({ ...list[0], description: 'Total', amount: list[0].amount }); return true; })
};

const documents = readJson(path.join(HERE, 'documents', 'answers.json')).filter(item => item.schema).map(item => ({ file: path.join(HERE, 'documents', item.file), schema: item.schema, answers: item.answers }));
const generated = path.join(HERE, 'generated');
for (const name of existsSync(generated) ? readdirSync(generated).filter(file => /^dev-.*\.json$/.test(file)) : []) documents.push({ file: path.join(generated, name.replace('.json', '.pdf')), schema: 'invoice', answers: readJson(path.join(generated, name)).answers });

const totals = {};
let tried = 0, silent = 0;
const names = [null, ...Object.keys(MUTATIONS)];
for (const { file, schema: kind, answers } of documents.filter(item => item.file.includes(filter))) {
  const schema = readJson(path.join(HERE, '..', 'examples', 'schemas', `${kind}.json`));
  // The file is read once, and each mistake starts from the same pages.
  const { pages } = await readPages(await loadFile(file, DEFAULT_LIMITS), DEFAULT_LIMITS, {});
  await Promise.all(Array.from({ length: 3 }, async (_, worker) => {
    for (let at = worker; at < names.length; at += 3) {
      const name = names[at];
      const recorded = cachedProvider({ live: false });
      let used = 0;
      const provider = { name: 'replay', async complete(request) {
        const answer = structuredClone(await recorded.complete(request));
        if (request.task !== 'extract' || !name) return answer;
        // A table without prices cannot have a wrong price. A property that the schema does not have is no answer of a model.
        const known = new Set(answer.output.rows1?.flatMap(row => Object.keys(row)));
        const changed = structuredClone(answer);
        if (!MUTATIONS[name](changed.output) || changed.output.rows1?.some(row => Object.keys(row).some(key => !known.has(key)))) return answer;
        used += 1;
        return changed;
      } };
      const result = await extractPages(pages, { schema, provider, assume: { dollar: 'USD' }, concurrency: 6 });
      if (name && !used) continue;
      tried += used;
      result.records.forEach((record, index) => {
        // One more record than the file has, such as a copy that differs now, must go to a person.
        if (!answers[index]) { if (!record.review.length) { silent += 1; (totals[name ?? 'no mistake'] ??= []).push(`${path.basename(file)}[${index}] is one record too many`); } return; }
        const score = scoreRecord(schema, record, answers[index]);
        const wrong = score.silent.filter(item => item.critical
          // "Total due" is also a balance. It is right if only the total was damaged.
          && !(item.path === 'balance_due' && item.got === answers[index].data.total && record.review.some(entry => entry.path === 'total')));
        if (!wrong.length) return;
        silent += 1;
        (totals[name ?? 'no mistake'] ??= []).push(`${path.basename(file)}[${index}] ${wrong.map(item => `${item.path}: wanted ${item.wanted}, got ${item.got}`).slice(0, 3).join('; ')}`);
      });
    }
  }));
}
for (const [name, list] of Object.entries(totals)) console.log(`${name}: ${list.length}\n${(show ? list : list.slice(0, 2)).map(item => `    ${item}`).join('\n')}`);
console.log(`${tried} mistakes, ${silent} records with a silent critical value`);
process.exitCode = silent ? 1 : 0;
