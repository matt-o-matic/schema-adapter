// Prints one fact in every combination of label, sign, currency and column breaks. A value may go
// to review, but it must never be wrong without a review entry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CURRENCIES, layouts, silent } from './record-helpers.js';

test('a credit is never read as a positive total', async () => {
  const cases = [];
  for (const label of ['Total', 'Invoice Total:', 'Total Due']) for (const currency of CURRENCIES) for (const mark of ['CR', '(CR)', 'Cr.', 'CREDIT', '-']) {
    for (const parts of [[label, currency, '45.00', mark], [label, '45.00', currency, mark], [label, '45.00', mark, currency]]) for (const line of layouts(parts)) cases.push({ line, answer: { total: '45.00' }, path: 'total', right: -45 });
  }
  for (const label of ['Total', 'Invoice Total:']) for (const currency of CURRENCIES) for (const mark of ['-', '−', 'CR']) for (const parts of [[label, mark, currency, '45.00'], [label, currency, mark, '45.00'], [label, '(', mark, currency, '45.00', ')'], [label, `(${currency}`, '45.00)']]) for (const line of layouts(parts)) cases.push({ line, answer: { total: '45.00' }, path: 'total', right: -45 });
  assert.ok(cases.length > 2000);
  assert.deepEqual((await silent(cases)).slice(0, 20), []);
});

test('a credit word is found in every position, with any other text on the line', async () => {
  const cases = [];
  for (const label of ['Total', 'Total Due', 'Amount Due:', 'Grand Total']) for (const word of ['CREDIT', 'Credit', 'CR', 'refund', 'Refunded', 'REVERSED', 'credited to your account']) for (const other of ['', 'Page 1 of 1', 'Ref 123', 'Thank you', 'Net 30', '(see note 2)']) {
    for (const parts of [[label, '45.00', word, other], [label, '45.00', other, word], [label, word, '45.00', other], [word, label, '45.00', other], [other, word, label, '45.00']]) for (const line of layouts(parts)) cases.push({ line, answer: { total: '45.00' }, path: 'total', right: -45 });
  }
  assert.ok(cases.length > 3000);
  assert.deepEqual((await silent(cases)).slice(0, 20), []);
});
