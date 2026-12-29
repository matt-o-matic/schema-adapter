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
  // "Total pago" is the cash, because the change follows it. The capital of the company is not an amount of the sale.
  ['Cafe Mondego\nCapital Social: 50.000,00 Euros\nMeia de leite | 1,40\nTosta | 3,10\nTOTAL | 4,50\nTOTAL PAGO | 10,00\nTROCO | 5,50', '4,50', '10,00', '5,50', '50.000,00 Euros'],
  // The amount to pay comes after the savings, and a digit of the savings is not readable. The card pays it.
  ['Loja Azul\nQueijo | 8,97\nVinho | 12,00\nTOTAL | 20,97\nTOTAL POUPANCA | (B, 40)\nTOTAL A PAGAR | 12,57\nCOMPRA | 12, 57\nMULTIBANCO | 12,57', '12,57', '20,97'],
  // A tax rate stands in front of its base and its tax.
  ['Loja Azul\nCha | 3,69\nTOTAL | 3,69\n23,00 | 3,00 | 0,69\nNUMERARIO | 3,69', '3,69', '23,00', '3,00'],
  // The total stands above its subtotal.
  ['Harbor Grill\nSteak | 90.00\nFish | 44.00\n157.72\nSub total | 134.00\n10% Serv Chg | 13.40\n7% GST | 10.32', '157.72', '134.00', '13.40'],
  // The label stands below the amount, at the end.
  ['Bar Sol\n1x Sopa | 3,55\n1x Arroz | 4,35\n1x Agua | 2,00\n9,95 Euro\nTotal:', '9,95 Euro', '4,35'],
  // The prize of a survey is larger than the total.
  ['Harbor Fuel\nTOTALFUEL | $33.00\nTell us about your visit and you could win a\n$500.00 Harbor Gift Card', '$33.00', '$500.00'],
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

test('amounts in groups of three digits are whole amounts, if the document prints no cents', async () => {
  const warung = 'Warung Melati\n2 Nasi goreng | 25.000 | 50.000\n1 Es teh | 6.500\nSubtotal | 56.500\nPajak 10% | 5.650\nTotal | 62.150\nTunai | 100.000\nKembali | 37.850';
  assert.deepEqual(await wrong('pass', 'total', [[warung, '62.150'], [warung.replaceAll('.', ','), '62,150'], [warung.replace('62.150', 'Rp 62.150'), 'Rp 62.150'],
    // One item, so the same amount is printed again and again. A reader can also mix up the two marks.
    ['Warung Melati\n1 Es kopi | 13,000\nTOTAL | 13,000\nCASH | 13,000\nCHANGE | 0', '13,000'],
    ['Warung Melati\n1 Es kopi | 13,000\n1 Roti | 9.000\nTOTAL | 22,000\nCASH | 50.000\nCHANGE | 28,000', '22,000'],
    ['Warung Melati\n1.00 Es kopi | 19,500\nSUBTOTAL | 19,500\nDUE | 19,500\nCASH | 20,000\nCHANGE | 500\nTOTAL QTY | 1', '19,500'],
    // No amount has a mark.
    ['Warung Melati\nJahe | 15000\nMadu | 9000\nSub Total | 24000\nTunai | 50000\nKembalian | 26000', '24000']]), []);
  assert.deepEqual(await wrong('stop', 'total', [[warung, '56.500', '100.000', '37.850']]), []);
  const record = await only(warung, { total: '62.150' }, { schema: { name: 'sales', columns: [{ name: 'total', type: 'number' }] } });
  assert.equal(record.data.total, 62150);
  // One and a quarter dinar, quantities with three decimals, and a weight beside prices with cents are not thousands.
  for (const [text, answer] of [
    ['Gulf Cafe\nTea | 1.250\nMeal | 12.500\nTotal | 13.750 KWD', '13.750'],
    ['Paper Works\nPaper | 1.000 | 195\nInk | 2.000 | 40\nTotal | 1.000', '1.000'],
    ['Farm Shop\nPears | 1.250 kg\nPlums | 10.500 kg\nTotal | 11.750', '11.750'],
    ['Farm Shop\nPears | 1.250 | 2.50\nPlums | 10.500 | 8.00\nTotal | 10.500', '10.500']
  ]) assert.ok(![1250, 13750, 1000, 11750, 10500].includes((await only(text, { total: answer }, { schema: { name: 'sales', columns: [{ name: 'total', type: 'number' }] } })).data.total), text);
});
