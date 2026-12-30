import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { extractRecords } from '@matt-o-matic/schema-adapter';
import { extractPages } from '../dist/documents/extract.js';
import { plainNumber } from '../dist/documents/labels.js';

const schemaOf = name => JSON.parse(readFileSync(new URL(`../examples/schemas/${name}.json`, import.meta.url)));
const invoice = schemaOf('invoice');
const file = name => fileURLToPath(new URL(`../eval/documents/${name}`, import.meta.url));

/** Pages of text. Columns are separated by " | ", and each column has its own place on the page. */
let counter = 0;
const pagesOf = (...texts) => {
  counter = 0;
  return texts.map((text, index) => ({
    page: index + 1,
    lines: text.split('\n').filter(Boolean).map(line => {
      const segments = line.split('|').map((part, at) => ({ text: part.trim(), x0: at * 100, x1: at * 100 + 80 })).filter(segment => segment.text);
      return { id: ++counter, page: index + 1, segments, text: segments.map(segment => segment.text).join('  '), fromImage: false };
    })
  }));
};
const segment = (role, number = null, first_line = null) => ({ role, first_line, first_text: null, number, side_by_side: false });

/** Answers from a list: the segments of each page, and one function or object for each record, found by its number. */
function robot(split, records) {
  const requests = [];
  return {
    name: 'robot', requests,
    async complete(request) {
      requests.push(request);
      if (request.task === 'split') return { output: { pages: Object.entries(split).map(([page, segments]) => ({ page: Number(page), segments })) }, usage: { inputTokens: 10, outputTokens: 5 } };
      const key = Object.keys(records).find(name => request.input.includes(name));
      if (records[key] instanceof Error) throw records[key];
      const { rows = [], ...fields } = records[key] ?? {};
      const output = {};
      for (const [name, { properties, type }] of Object.entries(request.responseSchema.properties)) {
        if (type === 'object') output[name] = { ...Object.fromEntries(Object.keys(properties).map(item => [item, null])), value: fields[name] ?? null };
        else output[name] = rows.map(({ line, last = line, ...cells }) => ({ ...Object.fromEntries(Object.keys(properties ?? request.responseSchema.properties[name].items.properties).map(item => [item, null])), line, last_line: last, ...cells }));
      }
      return { output };
    }
  };
}
const run = (pages, split, records, options = {}) => extractPages(pages, { schema: invoice, provider: robot(split, records), assume: {}, concurrency: 2, ...options });

const ONE = `Alder Electric
Invoice No: A-1 | Bill to: Fern Dental
Date: 2026-02-03
Description | Qty | Price | Amount
Panel | 2 | 95.00 | 190.00
Cable | 3 | 10.00 | 30.00
Subtotal | | | 220.00
Tax | | | 22.00
Total | | | 242.00`;
const GOOD = {
  invoice_number: 'A-1', vendor: 'Alder Electric', customer: 'Fern Dental', issue_date: '2026-02-03', subtotal: '220.00', tax: '22.00', total: '242.00',
  rows: [{ line: 5, description: 'Panel', quantity: '2', unit_price: '95.00', amount: '190.00' }, { line: 6, description: 'Cable', quantity: '3', unit_price: '10.00', amount: '30.00' }]
};
const one = async (change = {}, { text = ONE, ...options } = {}) => (await run(pagesOf(text), { 1: [segment('start', 'A-1')] }, { 'A-1': { ...GOOD, ...change } }, options)).records[0];
const reasons = (record, path) => record.review.filter(entry => entry.path === path).map(entry => entry.reason);

test('a correct answer gives a parent row, child rows with the key, sources and totals', async () => {
  const record = await one();
  assert.deepEqual(record.review, []);
  assert.equal(record.ready, true);
  assert.deepEqual([record.data.vendor, record.data.issue_date, record.data.total, record.data.due_date], ['Alder Electric', '2026-02-03', 242, null]);
  assert.deepEqual(record.children.lines[0], { description: 'Panel', quantity: 2, unit_price: 95, amount: 190, invoice_number: 'A-1' });
  assert.deepEqual(record.sources['lines[1].amount'], { page: 1, line: 6, text: 'Cable 3 10.00 30.00' });
  assert.deepEqual(record.checks.map(check => [check.equals, check.ok]), [['subtotal', true], ['total', true]]);
});

test('a wrong answer never reaches the data without a review entry', async () => {
  const rows = change => GOOD.rows.map((row, index) => ({ ...row, ...change[index] }));
  const cases = [
    [{ vendor: 'Fern Dental', customer: 'Alder Electric' }, 'vendor'], [{ vendor: 'Alder' }, 'vendor'], [{ vendor: 'Other Inc.' }, 'vendor'], [{ total: '220.00' }, 'total'], [{ total: '242.01' }, 'total'],
    [{ total: '-242.00' }, 'total'], [{ tax: null }, 'tax'], [{ total: null }, 'total'], [{ due_date: '2026-02-03' }, 'due_date'], [{ invoice_number: 'A-2' }, 'invoice_number'], [{ po_number: 'A-1' }, 'po_number'],
    [{ rows: rows([{ amount: '30.00' }, { amount: '190.00' }]) }, 'lines[0].amount'], [{ rows: rows([{ amount: '95.00', unit_price: '190.00' }]) }, 'lines[0].amount'], [{ rows: rows([{ amount: null }]) }, 'lines[0].amount'],
    [{ rows: GOOD.rows.slice(1) }, 'lines'], [{ rows: [] }, 'lines'], [{ rows: rows([{ last: 6 }]) }, 'lines[1].amount']
  ];
  for (const [change, path] of cases) {
    const record = await one(change);
    assert.ok(reasons(record, path).length, `${JSON.stringify(change)} needs a review entry for ${path}: ${JSON.stringify(record.review)}`);
    assert.equal(record.ready, false);
  }
  assert.equal((await one({ vendor: 'Alder' })).data.vendor, null);
});

test('values with two meanings need a setting', async () => {
  const text = ONE.replace('2026-02-03', '02/03/2026').replace('| 242.00', '| $242.00');
  const unsure = await one({ issue_date: '02/03/2026', total: '$242.00', currency: '$' }, { text });
  assert.deepEqual([reasons(unsure, 'issue_date'), reasons(unsure, 'currency')], [['ambiguous'], ['ambiguous']]);
  const sure = await one({ issue_date: '02/03/2026', total: '$242.00', currency: '$' }, { text, assume: { dateOrder: 'DMY', dollar: 'CAD' } });
  assert.deepEqual([sure.data.issue_date, sure.data.currency, sure.ready], ['2026-03-02', 'CAD', true]);
  const short = ONE.replace('2026-02-03', '02/13/26');
  assert.deepEqual(reasons(await one({ issue_date: '02/13/26' }, { text: short }), 'issue_date'), ['ambiguous']);
  assert.equal((await one({ issue_date: '02/13/26' }, { text: short, assume: { dateOrder: 'MDY', century: 2000 } })).data.issue_date, '2026-02-13');
  assert.deepEqual([plainNumber('1.234', null), plainNumber('1.234', ','), plainNumber('1.234,50', null), plainNumber('1,234', '.'), plainNumber('12,50', '.')], [null, '1234', '1234.50', '1234', null]);
});

test('a total that does not agree, a second total, and a positive credit note go to review', async () => {
  const wrong = await one({ total: '252.00' }, { text: ONE.replace('242.00', '252.00') });
  assert.deepEqual([wrong.data.total, reasons(wrong, 'total')], [252, ['total-mismatch']]);
  assert.deepEqual(reasons(await one({}, { text: `${ONE}\nTotal | | | 300.00` }), 'total'), ['conflict']);
  assert.deepEqual(reasons(await one({}, { text: ONE.replace('Alder Electric', 'Alder Electric\nCREDIT NOTE'), }), 'total').at(-1), 'credit-sign');
  const euro = structuredClone(invoice);
  euro.columns = euro.columns.filter(column => column.name !== 'currency');
  const foreign = await one({ total: '242.00 €' }, { text: ONE.replace('| 242.00', '| 242.00 €'), schema: euro });
  assert.deepEqual(reasons(foreign, null), ['currency']);
});

const page = (number, n, of, body = '') => `Alder Electric | Invoice No: ${number}\n${n ? `Page ${n} of ${of}\n` : ''}${body}`;
const roles = result => result.pages.map(use => `${use.page}:${use.role}${use.records.length ? `>${use.records}` : ''}`);
const flags = result => result.records.map(record => record.review.filter(entry => entry.path === null).map(entry => entry.reason));

test('pages join a record only with evidence, in any order', async () => {
  const total = 'Total | 10.00';
  const pages = pagesOf(page('A-1', 1, 2), page('A-1', 2, 2, total), page('B-7', 0, 0, total), page('C-3', 2, 2, total), page('C-3', 1, 2), page('D-9', 2, 3, total), 'More text without a number');
  const result = await run(pages, { 1: [segment('start', 'A-1')], 2: [segment('continues', 'A-1')], 3: [segment('start', 'B-7')], 4: [segment('continues', 'C-3')], 5: [segment('start', 'C-3')], 6: [segment('continues', 'D-9')], 7: [segment('continues')] }, {});
  assert.deepEqual(roles(result), ['1:record>0', '2:record>0', '3:record>1', '4:record>2', '5:record>2', '6:record>3', '7:record>3']);
  assert.deepEqual(result.records.map(record => record.pages), [[1, 2], [3], [5, 4], [6, 7]]);
  assert.deepEqual(flags(result), [[], [], ['uncertain-boundary', 'page-out-of-order'], ['uncertain-boundary', 'page-missing']]);
});

test('duplicates, equal numbers, blank pages and pages that belong nowhere are all listed', async () => {
  const first = page('A-1', 0, 0, 'Total | 10.00');
  const pages = pagesOf(first, '', first, page('A-1', 0, 0, 'Total | 99.00'), 'General terms apply to every sale', 'Batch total | 500.00\nTotal | 500.00', 'Text on a page called blank');
  const result = await run(pages, { 1: [segment('start', 'A-1')], 2: [segment('blank')], 3: [segment('start', 'A-1')], 4: [segment('start', 'A-1')], 5: [segment('terms')], 6: [segment('cover')], 7: [segment('blank')] }, {});
  assert.deepEqual(roles(result), ['1:record>0', '2:blank', '3:duplicate', '4:record>1', '5:terms', '6:unassigned', '7:unassigned']);
  assert.deepEqual(flags(result), [['same-number'], ['same-number']]);
  assert.equal(result.ready, false);
});

test('two documents that a model joins, or that are side by side, are marked', async () => {
  const merged = await run(pagesOf(`${page('A-1', 0, 0, 'Total | 10.00')}\n${page('B-2', 0, 0, 'Total | 20.00')}`), { 1: [segment('start', 'A-1')] }, {});
  assert.ok(flags(merged)[0].includes('several-documents'));
  const beside = await run(pagesOf('Shop A | | Shop B\nTotal | 10.00 | Total | 20.00'), { 1: [segment('start')] }, {});
  assert.ok(flags(beside)[0].includes('side-by-side'));
  const half = await run(pagesOf(`${page('A-1', 0, 0, 'Total | 10.00')}\n${page('B-2', 0, 0, 'Total | 20.00')}`), { 1: [segment('start', 'A-1', 1), segment('start', 'B-2', 3)] }, {});
  assert.deepEqual([half.records.length, flags(half)], [2, [[], []]]);
});

test('one failed record does not lose the others, and its pages can run again', async () => {
  const pages = pagesOf(ONE, ONE.replace('A-1', 'B-2'));
  const split = { 1: [segment('start', 'A-1')], 2: [segment('start', 'B-2')] };
  const rows = GOOD.rows.map(row => ({ ...row, line: row.line + 9 }));
  const result = await run(pages, split, { 'A-1': new Error('busy'), 'B-2': { ...GOOD, invoice_number: 'B-2', rows } });
  assert.deepEqual([result.records.length, result.records[0].ready, result.ready], [1, true, false]);
  assert.deepEqual(result.failed.map(({ pages, stage, code }) => [pages, stage, code]), [[[1], 'extract', 'PROVIDER_FAILED']]);
  assert.deepEqual(roles(result), ['1:failed', '2:record>0']);
  await assert.rejects(run(pages, split, { 'A-1': new Error('busy'), 'B-2': new Error('busy') }), { code: 'PROVIDER_FAILED' });
});

test('nothing is sent without consent, and an image goes without its OCR text', async () => {
  const provider = robot({ 1: [segment('start')] }, {});
  await assert.rejects(extractRecords(file('receipt-scan.png'), { schema: schemaOf('receipt'), provider }), { code: 'CONSENT_REQUIRED' });
  await assert.rejects(extractRecords(file('receipt-scan.png'), { schema: schemaOf('receipt'), sendDocument: true }), { code: 'PROVIDER_REQUIRED' });
  assert.equal(provider.requests.length, 0);
  const stages = new Set();
  const { records, usage } = await extractRecords(file('receipt-scan.png'), { schema: schemaOf('receipt'), provider, sendDocument: true, onProgress: ({ stage }) => stages.add(stage) });
  assert.deepEqual([[...stages], usage.calls, records.length], [['read', 'split', 'extract'], 3, 1]);
  assert.deepEqual(provider.requests.map(({ task }) => task), ['split', 'extract', 'extract', 'look']);
  // The second reading of a receipt also gets larger parts of the picture.
  assert.deepEqual(provider.requests.map(({ images }) => images.length > 1), [false, false, true, false]);
  for (const request of provider.requests) { assert.ok(request.images.length); assert.doesNotMatch(request.input, /CORNER|20\.74/); }
  // The model returned nothing, and the text on the page shows that this is wrong.
  assert.deepEqual([reasons(records[0], 'total'), reasons(records[0], 'vendor')], [['maybe-missed'], ['missing']]);
});

test('a real PDF of two pages is read by page, and a canceled run stops', async () => {
  const provider = robot({ 1: [segment('start', 'Q-7741')], 2: [segment('continues', 'Q-7741')] }, { 'Q-7741': { vendor: 'Summit Office Interiors', customer: 'Elmwood Clinic', quote_number: 'Q-7741', quote_date: '2026-07-08', total: '9,135.18' } });
  const result = await extractRecords(file('quote-multi-page.pdf'), { schema: schemaOf('quote'), provider, sendDocument: true });
  assert.deepEqual([result.records[0].pages, result.records[0].data.customer, result.records[0].data.total], [[1, 2], 'Elmwood Clinic', 9135.18]);
  assert.deepEqual((await extractRecords(file('quote-multi-page.pdf'), { schema: schemaOf('quote'), provider: robot({ 2: [segment('continues', 'Q-7741')] }, {}), sendDocument: true, pages: [2] })).pages.map(use => use.page), [2]);
  const controller = new AbortController();
  await assert.rejects(extractRecords(file('quote-multi-page.pdf'), { schema: schemaOf('quote'), sendDocument: true, signal: controller.signal, provider: { name: 'slow', complete: () => new Promise(() => { controller.abort(); }) } }), { code: 'ABORTED' });
});

test('an empty page belongs to no record, also if the model says that the invoice goes on there', async () => {
  const [first, second] = [ONE.split('\n').slice(0, -1).join('\n') + '\nPage 1 of 2', `Alder Electric\nInvoice No: A-1\nPage 2 of 2\n${ONE.split('\n').at(-1)}`];
  for (const empty of ['', 'This page is intentionally left blank.']) {
    const { pages } = await run(pagesOf(first, empty, second), { 1: [segment('start', 'A-1')], 2: [segment('continues', 'A-1')], 3: [segment('continues', 'A-1')] }, { 'A-1': GOOD });
    assert.deepEqual(pages.map(({ role }) => role), ['record', 'blank', 'record'], empty);
  }
  // On a picture, OCR can miss the text of the page.
  const scanned = pagesOf(first, '', second).map((page, at) => (at === 1 ? { ...page, images: [new Uint8Array(1)] } : page));
  assert.notEqual((await run(scanned, { 1: [segment('start', 'A-1')], 2: [segment('continues', 'A-1')], 3: [segment('continues', 'A-1')] }, { 'A-1': GOOD })).pages[1].role, 'blank');
});
