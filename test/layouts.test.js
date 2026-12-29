// Prints one fact in every combination of label, sign, currency and column breaks. A value may go
// to review, but it must never be wrong without a review entry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CURRENCIES, layouts, silent } from './record-helpers.js';

test('an amount due after a payment is never the total', async () => {
  const cases = [];
  for (const label of ['Amount Paid', 'Paid:', 'Payment Received', 'Deposit', 'Previous Balance', 'Less Payment']) for (const currency of CURRENCIES) for (const amount of ['45', '45.00', '100', '1,045.50']) {
    for (const parts of [[label, currency, amount], [label, amount, currency], [label, currency, `(${amount})`]]) for (const line of layouts(parts)) for (const due of ['Amount Due 45.00', 'Balance Due | 45.00']) cases.push({ line, after: `\n${due}`, answer: { total: '45.00' }, path: 'total', right: undefined });
  }
  assert.ok(cases.length > 1000);
  assert.deepEqual((await silent(cases)).slice(0, 20), []);
});

test('a rate is never the tax', async () => {
  const cases = [];
  for (const label of ['Tax', 'Sales Tax:', 'VAT', 'GST']) for (const [open, close] of [['', ''], ['(', ')'], ['@', '']]) for (const currency of ['', '$', 'EUR']) {
    for (const parts of [[label, `${open}8.25`, `%${close}`, currency, '18.15'], [label, `${open}8.25%${close}`, currency, '18.15'], [label, open, '8.25', '%', close, currency, '18.15']]) for (const line of layouts(parts)) cases.push({ line, after: '\nTotal 238.15', answer: { tax: '8.25', total: '238.15' }, path: 'tax', right: 18.15 });
  }
  assert.ok(cases.length > 500);
  assert.deepEqual((await silent(cases)).slice(0, 20), []);
});

test('a payment in any words, by any means and in any column is found', async () => {
  const cases = [];
  const due = { answer: { total: '45.00' }, path: 'total', right: undefined };
  for (const paid of ['Paid', 'Payment', 'Payment received', 'Prepayment', 'Deposit', 'Down payment', 'Advance', 'Less payment', 'Amount received']) for (const means of ['', 'by card', 'by Visa', 'with thanks', '(cash)', 'by check 1042', 'on 2026-02-01', 'Visa ending 4242']) for (const amount of ['30', '30.00', '$30', '(30.00)']) {
    for (const line of layouts([paid, means, amount])) cases.push({ line, after: '\nAmount Due 45.00', ...due });
  }
  for (const paid of ['Amount Paid', 'Paid', 'Payments', 'Deposit', 'Previous Balance']) for (const amount of ['30', '30.00', '$30']) for (const [names, values] of [[[paid, 'Amount Due'], [amount, '45.00']], [['Amount Due', paid], ['45.00', amount]], [['Subtotal', paid, 'Amount Due'], ['75.00', amount, '45.00']]]) cases.push({ line: `${names.join(' | ')}\n${values.join(' | ')}`, ...due });
  assert.ok(cases.length > 700);
  assert.deepEqual((await silent(cases)).slice(0, 20), []);
});
