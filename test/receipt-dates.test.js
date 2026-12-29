// Dates and amounts as tills in many countries print them. The receipts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { only } from './record-helpers.js';

const kinds = { total: 'number', subtotal: 'number', issue_date: 'date' };
const read = async (text, column, value, assume = {}) => {
  const record = await only(text, { [column]: value }, { schema: { name: 'sales', columns: [{ name: column, type: kinds[column] }, { name: 'currency', type: 'string' }] }, assume: { dollar: 'USD', century: 2000, dateOrder: 'DMY', ...assume } });
  return { value: record.data[column], reasons: record.review.filter(({ path }) => path === column).map(({ reason, message }) => `${reason}: ${message}`) };
};
const SALE = 'Harbor Kitchen\nSoup | 8.00\nTotal | 8.00';

test('a date can have spaces, and the signs for year, month and day', async () => {
  for (const [printed, day] of [['2017. 12. 30', '2017-12-30'], ['2017. 12.30', '2017-12-30'], ['30. 12. 2017', '2017-12-30'], ['30 / 12 / 2017', '2017-12-30'], ['2017年12月30日', '2017-12-30'], ['24 二月 15', '2015-02-24'], ['2017년 3월 5일', '2017-03-05'], ["May'31'17", '2017-05-31']])
    assert.deepEqual(await read(`${SALE}\nDate: ${printed}`, 'issue_date', printed), { value: day, reasons: [] }, printed);
});

test('a year of two digits that would be far in the future goes to a person', async () => {
  for (const printed of ['17JUL89', '17/07/89']) {
    const { value, reasons } = await read(`${SALE}\nDate: ${printed}`, 'issue_date', printed);
    assert.equal(value, null);
    assert.match(reasons[0], /1989 or 2089/);
  }
  assert.equal((await read(`${SALE}\nDate: 17/07/89`, 'issue_date', '17/07/89', { century: 1900 })).value, '1989-07-17');
});

test('a second date on the receipt shows that the order is not the assumed one', async () => {
  for (const other of ['Valid until: JUN 04 2024', 'Printed 04/06/2024 07:46']) {
    const { value, reasons } = await read(`${SALE}\nDate: 6/4/2024\n${other}`, 'issue_date', '6/4/2024');
    assert.equal(value, null, other);
    assert.match(reasons[0], /other order/);
  }
  assert.deepEqual(await read(`${SALE}\nDate: 6/4/2024\nPrinted 06 APR 2024`, 'issue_date', '6/4/2024'), { value: '2024-04-06', reasons: [] });
});

test('an amount in brackets in another currency is the same amount', async () => {
  const text = 'Kocsma\nLeves | 6.350\nSor | 1.800\nOsszesen | 8.150 Ft\n | ( 27.17 EUR)';
  assert.deepEqual(await read(text, 'total', '8.150 Ft'), { value: 8150, reasons: [] });
});

test('a rate with many decimals does not change the meaning of the other amounts', async () => {
  const text = 'Harbor Coffee\nIced coffee | 29,000\nLime juice | 39,000\nSub-total | 68,000\nVoucher | -20,000\nTotal | 48,000\nUSD @21.080000\nCash | 48,000';
  assert.deepEqual(await read(text, 'total', '48,000'), { value: 48000, reasons: [] });
});

test('letters in front of an amount can be a currency', async () => {
  for (const sign of ['LE', 'SR', 'QR', 'KD']) assert.equal((await read(`Harbor Foods\nWrap | ${sign}95.00\nSalad | ${sign}189.00\nTotal Amount | ${sign}284.00`, 'total', `${sign}284.00`)).value, 284, sign);
});
