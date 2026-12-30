// "Paid by card" and "Net due date". Each rule has a case that must stay in the review.
import test from 'node:test';
import assert from 'node:assert/strict';
import { labelAt } from '../dist/documents/labels.js';
import { extract, reasons, start } from './record-helpers.js';

const rows = [{ line: 5, description: 'Copper pipe', quantity: '2', unit_price: '10.00', amount: '20.00' }];
const facts = { vendor: 'Alder Electric', invoice_number: 'A-1', issue_date: '2026-02-03', total: '$20.00', currency: '$', rows };

test('"Paid by card" is the label of the amount that was paid', async () => {
  const paid = async label => {
    const { records: [record] } = await extract(`Alder Electric\nInvoice No: A-1\nDate: 2026-02-03\nQuantity | Description | Unit Price | Amount\n2 | Copper pipe | 10.00 | 20.00\nTotal | | | $20.00\n${label} | | | 8.00\nLeft to pay | | | $12.00`, { ...facts, amount_paid: '8.00', balance_due: '$12.00' }, { pages: { 1: [start(null)] }, assume: { dollar: 'USD' } });
    return [record.data.amount_paid, record.data.balance_due, reasons(record, 'amount_paid')];
  };
  assert.deepEqual(await paid('Paid by card'), [8, 12, []]);
  // "Card fee" is no payment.
  assert.notDeepEqual((await paid('Card fee'))[2], []);
});

test('"Net due date" is the day for the full amount, also beside a discount', () => {
  const line = (id, cells) => ({ id, page: 1, segments: cells.map(([text, x0, x1]) => ({ text, x0, x1 })), text: cells.map(([text]) => text).join('  ') });
  const concept = label => labelAt([line(1, [['INVOICE DATE', 150, 190], [label, 240, 282], ['TERMS', 341, 361]]), line(2, [['9/13/26', 156, 184], ['10/13/26', 245, 277], ['1% 10 NET 30', 325, 378]])], 1, 1, 0, 'date').concept;
  assert.equal(concept('NET DUE DATE'), 'due');
  assert.equal(concept('PAY BY'), 'another');
});
