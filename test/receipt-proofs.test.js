// Receipts whose labels are missing, damaged or one line away from their values. The arithmetic and the
// repeated values prove the answer. The receipts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { only } from './record-helpers.js';

const kinds = { total: 'number', subtotal: 'number', tax: 'number', issue_date: 'date', vendor: 'string' };

/** Returns the pairs of a text and an answer that pass and must not, or the other way around. */
async function wrong(wanted, column, cases) {
  const found = [];
  for (const [text, ...answers] of cases) for (const answer of answers) {
    const record = await only(text, { [column]: answer }, { schema: { name: 'sales', columns: [{ name: column, type: kinds[column] }] }, assume: { dollar: 'USD', century: 2000, dateOrder: 'dmy' } });
    const passes = record.data[column] !== null && !record.review.some(item => item.path === column);
    if (passes !== (wanted === 'pass')) found.push(`${text} -> ${answer} ${record.review.map(item => item.message).join(' ')}`);
  }
  return found;
}

const ITEMS = 'Harbor Kitchen\nSoup | 8.00\nBread | 4.50\nTea | 2.50\n';
/** Each entry has the text, the right total and then the wrong ones. */
const RECEIPTS = [
  // Each label is one line above or below its amount.
  [`${ITEMS}15.00\nSub Total | 1.05\nTax | 16.05\nTotal | 20.00\nCash | 3.95\nChange`, '16.05', '15.00', '1.05', '20.00', '3.95'],
  [`${ITEMS}Sub Total\n15.00\nTax | 1.05\n16.05\nTotal\n20.00\nCash\n3.95\nChange`, '16.05', '15.00', '20.00'],
  // The label of the total is not readable, or is the name of a card.
  [`${ITEMS}Subtotal | 15.00\nTax | 1.05\nT0TL | 16.05\nCash | 20.00\nChange | 3.95`, '16.05', '15.00', '20.00', '3.95'],
  [`${ITEMS}Tax | 1.05\nTakeaway | 16.05\nVisa | 16.05`, '16.05', '1.05', '8.00'],
  // Another amount has the same label.
  [`${ITEMS}Subtotal | 15.00\nTotal tax | 1.05\nTotal | 16.05\nCash | 20.00\nChange | 3.95\nTotal savings | 40.00`, '16.05', '40.00', '1.05'],
  [`${ITEMS}Total | 15.00\nTotal includes 7% tax of | 0.98`, '15.00', '0.98'],
  // A slip of a card or of a pump shows one amount, and the price of a unit.
  ['Harbor Fuel\nPump 4\nGallons | 9.120\nPrice/Gal | $3.499\nFuel sale | $31.91', '$31.91', '$3.499'],
  ['Harbor Kitchen\nVisa\nApproved\nAmount: | 24.00\nThank you', '24.00'],
  // The words beside the total are not known, and the cash and the change prove it.
  [`${ITEMS}Total (3 pcs) counter | 15.00\nCash | 20.00\nChange | 5.00`, '15.00', '5.00', '20.00'],
  // The last total comes after the rounding.
  [`${ITEMS}Tax | 1.04\nTotal | 16.04\nRounding | 0.01\nTtl aft rnd | 16.05\nPayment | 20.00\nChange due | 3.95`, '16.05', '16.04', '20.00'],
  // Other languages.
  ['Kafana\nKava | 2,50\nSok | 3,00\nUkupno | 5,50\nGotovina | 10,00', '5,50', '3,00'],
  ['Refund desk\nLamp | ﹣20.00\nTax | ﹣1.40\nTotal | ﹣21.40\nCash | ﹣21.40', '﹣21.40', '﹣1.40']
];

test('the arithmetic proves the total of a receipt', async () => {
  assert.deepEqual(await wrong('pass', 'total', RECEIPTS.map(([text, total]) => [text, total])), []);
  assert.deepEqual(await wrong('stop', 'total', RECEIPTS.map(([text, , ...others]) => [text, ...others])), []);
});

test('the arithmetic does not prove a total that a payment, a credit or a second total makes unclear', async () => {
  assert.deepEqual(await wrong('stop', 'total', [
    // The rest after a payment.
    [`${ITEMS}Total | 15.00\nDeposit | 10.00\nAmount due | 5.00`, '5.00'],
    [`${ITEMS}Total | 15.00\nPaid | 10.00\nBalance due | 5.00\nCash | 20.00\nChange | 15.00`, '5.00'],
    // The items add up to the first amount, and a larger one has the same label.
    [`${ITEMS}Total | 15.00\nTotal | 300.00`, '15.00'],
    // The tip can be a part of the total or not.
    [`${ITEMS}Total | 15.00\nTip | 2.00\nPaid | 17.00`, '15.00'],
    [`${ITEMS}Total | 15.00 | per month`, '15.00'],
    // Nothing is left to pay after the coupon.
    [`${ITEMS}Subtotal | 15.00\nCoupon | -15.00\nTotal | 0.00`, '15.00']
  ]), []);
});
