// Common words of an invoice that a rule read too strictly. Each rule has a case that must stay in the review.
import test from 'node:test';
import assert from 'node:assert/strict';
import { labelIn } from '../dist/documents/labels.js';
import { conceptOfName } from '../dist/documents/label-names.js';
import { extractPages } from '../dist/documents/extract.js';
import { extract, invoice, reasons, start } from './record-helpers.js';

const known = 'Invoice No: A-1\nDate: 2026-02-03';
const goods = 'Quantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\n3 | Pump seal kit | 5.00 | 15.00';
const table = `${goods}\nTotal | | | $35.00`;
const items = [{ description: 'Copper pipe', quantity: '2', unit_price: '10.00', amount: '20.00' }, { description: 'Pump seal kit', quantity: '3', unit_price: '5.00', amount: '15.00' }];
const facts = { vendor: 'Alder Electric', invoice_number: 'A-1', issue_date: '2026-02-03', total: '$35.00', currency: '$', rows: items };
const read = async (content, answer = {}) => {
  const all = { ...facts, ...answer }, lines = content.split('\n').filter(Boolean);
  const rows = all.rows.map(({ find, ...row }) => ({ line: lines.findIndex(line => line.includes(find ?? row.description)) + 1, ...row }));
  return (await extract(content, { ...all, rows }, { pages: { 1: [start(null)] }, assume: { dollar: 'USD' } })).records[0];
};

test('"From" above a street address names no other vendor', async () => {
  const mismatch = async from => reasons(await read(`Alder Electric\nINVOICE\nFrom\n${from}\nDayton, OH 45402\n${known}\nBill to\nTidewater Foods\n14 Mill Road\nDayton, OH 45402\n${table}`, { customer: 'Tidewater Foods' }), 'vendor');
  assert.deepEqual(await mismatch('55 Compiler Way'), []);
  assert.notDeepEqual(await mismatch('Harbor Holdings'), []);
});

test('labels of the rest, the sum of the items and the day of the payment', () => {
  for (const text of ['Left to pay', 'Still to pay']) assert.equal(labelIn(text, 'money')?.concept, 'balance', text);
  for (const text of ['Sum of charges', 'Sum of items']) assert.equal(labelIn(text, 'money')?.concept, 'subtotal', text);
  for (const text of ['Net due date', 'Net due']) assert.equal(conceptOfName(text, 'date'), 'due', text);
});

test('a total that includes the tax can stand below a subtotal without the tax', async () => {
  const total = async (tax, sum) => {
    const record = await read(`Alder Electric\n${known}\n${goods}\nSubtotal | | | 35.00\nGST 10% | | | ${tax}\nTotal incl. GST | | | $${sum}`, { subtotal: '35.00', tax, total: `$${sum}` });
    return [record.data.total, record.review.map(({ path }) => path)];
  };
  assert.deepEqual(await total('3.50', '38.50'), [38.5, []]);
  assert.notDeepEqual((await total('3.50', '39.50'))[1], []);
});

test('payment terms can be a complete sentence at the end of a longer text', async () => {
  const terms = async (text, value, more) => { const record = await read(`Alder Electric\n${known}\n${table}\n${text}`, { payment_terms: value, ...more }); return [record.data.payment_terms, reasons(record, 'payment_terms')]; };
  const sentence = 'Payment is due within 30 days of delivery';
  assert.deepEqual(await terms(`Please put the number on this bill. ${sentence}.`, `${sentence}.`), [sentence, []]);
  // A sentence with only the due date is no rule. The due date has its own field.
  const day = 'Payment is due by April 30, 2026.';
  assert.deepEqual(await terms(`Please put the number on this bill. ${day}`, day, { due_date: 'April 30, 2026' }), [null, []]);
  // A part of a sentence is not the complete rule.
  assert.notDeepEqual((await terms('Please note. Payment is due within 30 days of delivery unless we agree on another day.', sentence))[1], []);
  assert.notDeepEqual((await terms(`If we agree, ${sentence}.`, sentence))[1], []);
});

test('a code in front of a name is no part of it, also if the name of its column stands on another line', async () => {
  const wide = [['Item', 62, 80], ['Quantity', 284, 330], ['Unit Price', 339, 390], ['Amount', 404, 440]];
  const names = async codes => {
    const rows = items.map((item, at) => [[codes[at], 30, 55], [item.description, 62, 140], [item.quantity, 284, 290], [item.unit_price, 339, 365], [item.amount, 404, 430]]);
    const cells = [[['Alder Electric', 30, 100]], [['Invoice No: A-1', 30, 110]], [['Date: 2026-02-03', 30, 120]], wide, ...rows, [['Total', 339, 365], ['$35.00', 404, 440]]];
    const lines = cells.map((list, at) => ({ id: at + 1, page: 1, fromImage: false, segments: list.map(([text, x0, x1]) => ({ text, x0, x1 })), text: list.map(([text]) => text).join('  ') }));
    const provider = { name: 'fake', async complete({ task, responseSchema }) {
      if (task === 'split') return { output: { pages: [{ page: 1, segments: [start(null)] }] } };
      return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items: of }]) => [key, type === 'object' ? { value: facts[key] ?? null, line: null } : items.map((item, at) => ({ ...Object.fromEntries(Object.keys(of.properties).map(name => [name, null])), ...item, description: `${codes[at]} ${item.description}`, line: at + 5, last_line: at + 5 }))])) };
    } };
    const { records: [record] } = await extractPages([{ page: 1, lines }], { schema: invoice, provider, assume: { dollar: 'USD' }, concurrency: 1 });
    return record.children.lines.map(({ description }) => description);
  };
  assert.deepEqual(await names(['IP12', 'IP14']), ['Copper pipe', 'Pump seal kit']);
  // "3M" is a brand, and "Bulk" is a word.
  assert.deepEqual(await names(['3M', 'Bulk']), ['3M Copper pipe', 'Bulk Pump seal kit']);
});
