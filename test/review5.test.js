// One test for each defect of the fifth review. The numbers are in docs/review.md: R for Astra, N for Neon.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { extractPages } from '../dist/documents/extract.js';
import { HEAD, extract, facts, only, reasons, receipt, start } from './record-helpers.js';
import { text } from './helpers.js';

const ROWS = 'Description | Qty | Price | Amount\n';

/** Two scanned pages with the same words except for the changes. */
async function twoScans(first, second, segment = {}) {
  const slip = line => `Corner Cafe\nReceipt No: 77\nDate: 2026-03-04\nLatte 4.50\n${line}\nThank you for your visit to our store today please keep this slip for your records returns within thirty days with the original receipt and card used for payment`;
  let id = 0;
  const pages = [first, second].map((line, index) => ({ page: index + 1, images: [Buffer.alloc(8)], lines: slip(line).split('\n').map(item => ({ id: ++id, page: index + 1, text: item, fromImage: true, segments: [{ text: item, x0: 0, x1: 120 }] })) }));
  const provider = { name: 'fake', complete: async ({ task, responseSchema }) => ({ output: task === 'split' ? { pages: pages.map(({ page }) => ({ page, segments: [start(null, { number: '77', ...(page === 2 ? segment : {}) })] })) } : Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type }]) => [key, type === 'object' ? { value: null } : []])) }) };
  return extractPages(pages, { schema: receipt, provider, assume: {}, concurrency: 1 });
}

test('R1: two scans are copies only if the words that differ are misread letters', async () => {
  for (const [first, second] of [['Total USD 45.00', 'Total EUR 45.00'], ['Total $45.00', 'Total €45.00'], ['Total 45.00 Paid', 'Total 45.00 Void'], ['Total 45.00', 'Total 45.00 CR'], ['Total 45.00 Debit', 'Total 45.00 Credit'], ['Total 45.00', 'Total 45.00\nCR'], ['Total 45.00\nUSD', 'Total 45.00\nEUR'], ['Total 45.00', 'Total 45.00\nVOID'], ['Total 45.00', 'Total 45.00 -']]) {
    for (const role of ['start', 'continues']) {
      const { records } = await twoScans(first, second, { role });
      assert.deepEqual(records.map(record => reasons(record, null).includes('same-number')), [true, true], `${first}, ${second}, ${role}`);
    }
  }
  for (const [first, second] of [['Total amount 45.00', 'Total amounl 45.00'], ['Total 45.00', 'Total 45.00\nlc be — a']]) {
    const copy = await twoScans(first, second);
    assert.deepEqual([copy.records.length, copy.pages[1].role], [1, 'duplicate'], second);
  }
});

test('R2: a credit mark or a sign is found in every place next to the amount', async () => {
  const lines = ['Total 45.00 | USD CR', 'Total 45.00 | (CR)', 'Total 45.00 (CR)', 'Total | 45.00 | (CR)', 'Total - | USD | 45.00', 'Total | - | $ | 45.00', 'Total | 45.00 | US$ | CR', 'Total | 45.00  USD | CR', 'Total CR 45.00', 'Total | CR | 45.00'];
  for (const line of lines) {
    const record = await only(`${HEAD}${line}`, { ...facts, total: '45.00' });
    assert.deepEqual([record.data.total, reasons(record, 'total')], [null, ['ambiguous']], line);
  }
  const row = await only(`${HEAD}${ROWS}Return | 1 | 45.00 | 45.00 (CR)\nTotal | | | 45.00 (CR)`, { ...facts, total: '45.00', rows: [{ line: 5, description: 'Return', quantity: '1', unit_price: '45.00', amount: '45.00' }] });
  assert.deepEqual([row.children.lines[0].amount, row.data.total], [null, null]);
  // The sign of another number, a card, and a dash in front of words are no sign of this amount.
  for (const line of ['Total 45.00 | Discount | -5.00', 'Total 45.00 | -$5.00', 'Total 45.00 | Credit Card', 'Discount -5.00 | Total 45.00', 'Deposit 5.00 CR | Total 45.00']) assert.equal((await only(`${HEAD}${line}`, { ...facts, total: '45.00' })).data.total, 45, line);
});

test('R3: a payment is found in any form', async () => {
  for (const line of ['Amount Paid | USD | 45', 'Amount Paid | SGD | 45', 'Amount Paid: 45', 'Paid PEN 45']) {
    const record = await only(`${HEAD}${line}\nAmount Due 45.00`, { ...facts, total: '45.00' });
    assert.deepEqual([record.data.total, record.ready], [null, false], line);
  }
  assert.equal((await only(`${HEAD}Payment terms: 30 days\nAmount Due 45.00`, { ...facts, total: '45.00' })).data.total, 45);
});

test('R4: amounts with any currency code show two items', async () => {
  for (const code of ['SGD', 'BRL', 'ZAR', 'PEN']) {
    const record = await only(`${HEAD}${ROWS}Panel | 1 | ${code} 0.00 | ${code} 0.00\nCable | 3 | ${code} 15.00 | ${code} 45.00\nTotal | | | ${code} 45.00`, { ...facts, total: '45.00', rows: [{ line: 5, last_line: 6, description: 'Panel', quantity: '3', unit_price: '15.00', amount: '45.00' }] });
    assert.ok(reasons(record, 'lines[0]').includes('uncited-amount'), code);
  }
});

test('R5: the first word after "Currency:" is a currency only if it stands alone', async () => {
  for (const [line, wanted] of [['Currency: All prices in EUR', 'EUR'], ['Currency: ALL PRICES IN EUR', 'EUR'], ['Currency: USD (US Dollar)', 'USD'], ['Currency: sgd', 'SGD'], ['Payable in all cases', null]]) assert.equal((await only(`${HEAD}${line}\nTotal 45.00`, { ...facts, total: '45.00', currency: wanted })).data.currency, wanted, line);
});

test('R6 and N5: letters in front of a number belong to it in each layout', async () => {
  const run = (line, invoice_number) => only(`Alder Electric\n${line}\nDate: 2026-02-03\nTotal 45.00`, { ...facts, invoice_number, total: '45.00' });
  for (const line of ['Invoice # | INV 1001', 'Invoice No: | INV 1001', 'Invoice No.: INV 1001', 'Invoice No\nINV 1001']) {
    const [right, cut] = [await run(line, 'INV 1001'), await run(line, '1001')];
    assert.deepEqual([right.data.invoice_number, right.review, cut.data.invoice_number], ['INV 1001', [], null], line);
  }
  assert.equal((await run('Invoice # SI 1001', '1001')).data.invoice_number, null);
});

test('R7, N2 and N3: a word after the time is no AM, PM or time zone', async () => {
  const schema = { name: 'visits', columns: [{ name: 'issue_date', type: 'datetime' }] };
  const run = async time => (await only(`Date: 2026-02-03 ${time}`, { issue_date: `2026-02-03 ${time.slice(0, 5)}` }, { schema })).data.issue_date;
  for (const time of ['05:30 | P.O. # 123', '05:30 P.O. 1234', '05:30 | P/N 122', '12:15 | A-1', '14:30 | A-1', '12:15 | AUTH 4421', '14:30 | STORE #4', '14:30 | TOTAL 5.00', '14:30 | STATUS PAID', '14:30 | NET 5.00', '14:30 | DEPT 4', '14:30 AT STORE 4']) assert.equal(await run(time), `2026-02-03T${time.slice(0, 5)}:00`, time);
  for (const [time, wanted] of [['05:30p', '17:30'], ['05:30 P', '17:30'], ['05:30 P.M. | P.O. 12', '17:30']]) assert.equal(await run(time), `2026-02-03T${wanted}:00`, time);
  for (const time of ['05:30 P 4', '05:30 CET', '05:30 PT']) assert.equal(await run(time), null, time);
});

test('R8 and N6: a part number does not decide the date order', async () => {
  for (const line of ['SKU: 21-06-1234', 'SKU: 21-06-2024', 'Part No: 15-03-4820', 'Part No: 04-25-0001', 'Serial | 15-03-2020', '# 15-03-2020']) assert.equal((await only(`${HEAD.replace('2026-02-03', '02/03/2026')}${line}\nTotal 45.00`, { ...facts, issue_date: '02/03/2026', total: '45.00' })).data.issue_date, null, line);
  assert.equal((await only(`${HEAD.replace('2026-02-03', '02/03/2026')}Due Date: 15/03/2026\nTotal 45.00`, { ...facts, issue_date: '02/03/2026', total: '45.00' })).data.issue_date, '2026-03-02');
});

test('R9: an item at the end of a page of terms is not left out in silence', async () => {
  for (const [line, role] of [['Installation of replacement control panel and all wiring 89.00', 'unassigned'], ['Tax | 89.00 CR', 'unassigned'], ['If you pay late, we charge a fee of at least $25.00', 'terms'], ['A late fee of $25.00 applies to each invoice that is not paid on time.', 'terms']]) {
    const result = await extract(`${HEAD}Total 15.00\f${line}`, { ...facts, total: '15.00' }, { pages: { 1: [start()], 2: [start(5, { role: 'terms' })] } });
    assert.equal(result.pages[1].role, role, line);
  }
});

test('R10: a complete page "1 of 1" with the same number is another document', async () => {
  for (const role of ['start', 'continues']) {
    const { records } = await extract(`${HEAD}Total 45.00\f${HEAD.replace('02-03', '03-04')}Page 1 of 1\nTotal 68.00`, [{ ...facts, total: '45.00' }, { ...facts, issue_date: '2026-03-04', total: '68.00' }], { pages: { 1: [start(1, { number: 'A-1' })], 2: [start(5, { number: 'A-1', role })] } });
    assert.deepEqual(records.map(record => [record.pages, record.data.total, reasons(record, null).includes('same-number')]), [[[1], 45, true], [[2], 68, true]], role);
  }
});

test('N4: an item column with the name Total does not end the invoice', async () => {
  for (const name of ['Total', 'Line Total']) {
    const { records } = await extract(`${HEAD}Description | Qty | Price | ${name}\nWidget | 1 | 10.00 | 10.00\fInvoice No: A-1\nGadget | 2 | 20.00 | 40.00\nTotal | | | 50.00`, { ...facts, total: '50.00', rows: [{ line: 5, description: 'Widget', quantity: '1', unit_price: '10.00', amount: '10.00' }, { line: 7, description: 'Gadget', quantity: '2', unit_price: '20.00', amount: '40.00' }] }, { pages: { 1: [start(1, { number: 'A-1' })], 2: [start(6, { number: 'A-1', role: 'continues' })] } });
    assert.deepEqual(records.map(record => [record.pages, record.data.total, record.review]), [[[1, 2], 50, []]], name);
  }
});

test('R11 and R12: a rerun loses nothing and adds nothing twice', async () => {
  const { readInvoices } = await import('../examples/invoices-in-one-file.mjs');
  const threePages = fileURLToPath(new URL('../samples/invoices.pdf', import.meta.url));
  const onePage = text('# Alder Electric\n\nInvoice No: A-1\n\nTotal 15.00\n\n# Birch Electric\n\nInvoice No: B-2\n\nTotal 15.00\n', 'two.md');
  /** The second invoice fails in the calls that `fails` names. In a rerun, its page gets the role `role`. */
  const run = async (file, second, fails, role = 'start') => {
    let calls = 0, splits = 0, looks = 0;
    const provider = { name: 'fake', async complete({ task, input, responseSchema }) {
      const usage = { inputTokens: 10, outputTokens: 1 };
      if (task === 'split') {
        const pages = input.split(/^--- Page /m).slice(1).map(part => {
          const lines = part.split('\n').flatMap(line => { const match = /^(\d+): (.*)$/.exec(line); return match ? [[Number(match[1]), match[2]]] : []; });
          const starts = [lines[0], ...lines.filter(([, line], at) => at > 0 && line.includes('Birch Electric'))];
          return { page: parseInt(part, 10), segments: starts.map(([first_line, first_text]) => start(first_line, { first_text, role: splits ? role : 'start' })) };
        });
        splits += 1;
        return { usage, output: { pages } };
      }
      if (task === 'look' || task === 'label') { looks += 1; return { usage, output: { answers: [] } }; }
      if (input.includes(second) && fails[calls++]) throw new Error('No connection.');
      return { usage, output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type }]) => [key, type === 'object' ? { value: null, line: null } : []])) };
    } };
    const { records, failed, loose, usage } = await readInvoices(file, provider);
    return [records.map(record => record.pages), failed.map(part => part.pages), loose.map(page => page.page), usage.calls - looks];
  };
  assert.deepEqual(await run(onePage, 'B-2', [true]), [[[1]], [[1]], [], 2]);
  // Page 2 starts with INV-0031.
  assert.deepEqual(await run(threePages, 'INV-0031', [true]), [[[1], [3], [2]], [], [], 5]);
  assert.deepEqual(await run(threePages, 'INV-0031', [true, true]), [[[1], [3]], [[2]], [], 3]);
  assert.deepEqual(await run(threePages, 'INV-0031', [true], 'other'), [[[1], [3]], [[2]], [2], 4]);
});
