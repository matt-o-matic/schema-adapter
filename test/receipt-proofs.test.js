// Receipts whose labels are missing, damaged or one line away from their values. The arithmetic and the
// repeated values prove the answer. The receipts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { only } from './record-helpers.js';

const kinds = { total: 'number', subtotal: 'number', tax: 'number', issue_date: 'date', vendor: 'string' };

/** Returns the pairs of a text and an answer that pass and must not, or the other way around. */
async function wrong(wanted, column, cases, options = {}) {
  const found = [];
  for (const [text, ...answers] of cases) for (const answer of answers) {
    const record = await only(text, { [column]: answer }, { schema: { name: 'sales', columns: [{ name: column, type: kinds[column] }] }, assume: { dollar: 'USD', century: 2000, dateOrder: 'DMY' }, ...options });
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

/** The date that a receipt gives for a printed text, or the reason why it goes to review. */
async function day(text, answer) {
  const record = await only(text, { issue_date: answer }, { schema: { name: 'sales', columns: [{ name: 'issue_date', type: 'date' }] }, assume: { century: 2000, dateOrder: 'DMY' } });
  return record.review.find(item => item.path === 'issue_date')?.reason ?? record.data.issue_date;
}

test('a date is read in the short and joined forms of tills, and with the months of other languages', async () => {
  const forms = {
    "Dec06'15": '2015-12-06', "Dec 06’15": '2015-12-06', "SEP.14'16": '2016-09-14', 'Aug08,2015': '2015-08-08', 'Mar10.2017': '2017-03-10', 'Jul-28-2015': '2015-07-28', JUL152013: '2013-07-15',
    "01APR'17": '2017-04-01', '01Apr15': '2015-04-01', '05Oct2014': '2014-10-05', '15Aug-2016': '2016-08-15', '13-Feb-14': '2014-02-13', '14/JUN/2017': '2017-06-14', '21\\Feb\\2012': '2012-02-21', '05 MAY 18': '2018-05-05',
    '18AVR2014': '2014-04-18', '20 novembre 2014': '2014-11-20', '3 de mayo de 2018': '2018-05-03', '27/dic/2016': '2016-12-27', '04.Okt.2019': '2019-10-04', '12 Mei 2019': '2019-05-12', '2 março 2019': '2019-03-02'
  };
  const read = {};
  for (const form of Object.keys(forms)) read[form] = await day(`Harbor Kitchen\n${form}\nTotal | 5.00`, form);
  assert.deepEqual(read, forms);
  // The day of the week, the time and the label can be joined to it.
  assert.equal(await day('Harbor Kitchen\nMONMAY11.2015 08:15PM\nTotal | 5.00', 'MAY11.2015'), '2015-05-11');
  assert.equal(await day('Harbor Kitchen\n4/3/20127:33AM\nTotal | 5.00', '4/3/2012'), '2012-03-04');
  assert.equal(await day('Bar Sol\n05.11.1318:30 Uhr\nSumme | 5,00', '05.11.13'), '2013-11-05');
  assert.equal(await day('Harbor Kitchen\nDate: 20180428\nTotal | 5.00', '20180428'), '2018-04-28');
  assert.equal(await day('Harbor Kitchen\nDate/Time | : 20180428/191204\nTotal | 5.00', '20180428'), '2018-04-28');
});

test('numbers and words beside each other are not a date', async () => {
  for (const text of ['1 SET 25', '12 Marble 2012', 'Jul 15 10:22', '2 MAR 45.00', '05 MAY 18%', 'Suite 12 2015', 'MON 11 2015', '2018042', 'Invoice 20180428', 'MAR 10-12']) {
    const record = await only(`Harbor Kitchen\n${text}\nTotal | 5.00`, { issue_date: text }, { schema: { name: 'sales', columns: [{ name: 'issue_date', type: 'date' }] }, assume: { century: 2000, dateOrder: 'DMY' } });
    assert.equal(record.data.issue_date, null, text);
  }
});

test('the date with the time of day is the date of a receipt, also beside words that are not known', async () => {
  for (const text of [
    'Table 6\nJARDO X 14:20\nTotal | 5.00\nCash | 5.00', 'Rcpt#: A18 | X 14:20\nTotal | 5.00', 'Original X | N. 12\n14:20:05\nTotal | 5.00', '09:20 X 577\nTotal | 5.00',
    // The other dates are the end of the time to return, a law, and a day that does not exist.
    'KIRI X 14:20\nReturns before 04/06/2018\nTotal | 5.00', 'KIRI X 14:20\nExpires 09/05/2019\nTotal | 5.00', 'KIRI X 14:20\nDate: 2018-37-05\nTotal | 5.00',
    // One day only, and a payment.
    'Entry time X 12:06\nPaid time X 13:51\nCash | 5.00', 'Created: X 14:17\nSettled: X 14:54\nVisa | 5.00',
    'Data de Emissao: X\nTotal | 5,00', 'DATA/H0RA: X\nTotal | 5,00', 'Rechnung vom X\nSumme | 5,00'
  ]) assert.equal(await day(`Harbor Kitchen\n${text.replaceAll('X', '04/05/2018')}`, '04/05/2018'), '2018-05-04', text);
  for (const text of [
    'Expires X 14:20\nTotal | 5.00', 'Delivery X 14:20\nTotal | 5.00\nCash | 5.00', 'Next visit X 14:20\nTotal | 5.00', 'Valid from 01/05/2018 to X 14:20\nTotal | 5.00',
    // Two days with a time, and nothing that shows which one is right.
    'KIRI X 14:20\nMORO 05/05/2018 09:10\nTotal | 5.00',
    // The time without a payment, and the payment without a time.
    'Entry time X 12:06\nHall 4', 'Entry X\nCash | 5.00'
  ]) assert.match(await day(`Harbor Kitchen\n${text.replaceAll('X', '04/05/2018')}`, '04/05/2018'), /^(?:no-label|label-mismatch)$/, text);
});

const SOLD = '\nDate: 03/02/2026 14:20\nSoup | 8.00\nTotal | 8.00\nCash | 8.00';

test('the signs at the top of a receipt show which line is the name of the shop', async () => {
  assert.deepEqual(await wrong('pass', 'vendor', [
    // Words of the till, a slogan or a person stand above the name.
    [`*PARCEL*\nHarbor Kitchen\n12 Main Street${SOLD}`, 'Harbor Kitchen'],
    [`COPY COPY COPY COPY\nHarbor Kitchen\n12 Main Street${SOLD}`, 'Harbor Kitchen'],
    [`RETAIL INVOICE\nHarbor Kitchen\n12 Main Street${SOLD}`, 'Harbor Kitchen'],
    [`Micros Demo System\nHarbor Kitchen\n12 Main Street${SOLD}`, 'Harbor Kitchen'],
    [`Server: Ann Lee\nHarbor Kitchen\n12 Main Street${SOLD}`, 'Harbor Kitchen'],
    [`We love good food\nHarbor Kitchen Ltd\n12 Main Street${SOLD}`, 'Harbor Kitchen Ltd'],
    [`LEE MEI LING\nHARBOR HARDWARE TRADING\n(JM0123456)\nNO. 12, JALAN DAMAI 3${SOLD}`, 'HARBOR HARDWARE TRADING'],
    [`HARBOR\nLAKESIDE\nBIRCH FOODS SDN BHD\n(NO. 123456-M)\nNO. 12, JALAN DAMAI 3${SOLD}`, 'BIRCH FOODS SDN BHD'],
    [`CUSTOMER COPY\nHarbor Kitchen\n12 Main Street${SOLD}`, 'Harbor Kitchen'],
    // Something else stands in the same cell.
    [`2026-02-03 HARBOR KITCHEN EASTSIDE 12:48 PM\n12 Main Street${SOLD}`, 'HARBOR KITCHEN EASTSIDE'],
    [`#000002 Harbor Kitchen\n12 Main Street${SOLD}`, 'Harbor Kitchen'],
    [`Harbor Kitchen Phone 555-010-0199\n12 Main Street${SOLD}`, 'Harbor Kitchen']
  ]), []);
  assert.deepEqual(await wrong('review', 'vendor', [
    [`Harbor Kitchen\nLakeside Terminal\n12 Main Street${SOLD}`, 'Lakeside Terminal'],
    [`Harbor Kitchen Ltd\n12 Main Street\nWindow Seat${SOLD}`, 'Window Seat'],
    [`Harbor Kitchen\nCASHIER [ANN LEE]\n12 Main Street${SOLD}`, 'CASHIER [ANN LEE]'],
    [`Harbor Kitchen\n12, Rua Direita\nAvenida Central 40${SOLD}`, 'Avenida Central 40'],
    [`Birch Trading Ltd\n(123456-M)\n12 Main Street\nCashier:\nHarbor Kitchen${SOLD}`, 'Harbor Kitchen'],
    [`Harbor Kitchen Eastside\n12 Main Street${SOLD}`, 'Harbor']
  ]), []);
});

test('a name over more than one line, with other marks, or behind "Welcome to" is found', async () => {
  const name = async (text, vendor) => { const record = await only(text + SOLD, { vendor }, { schema: { name: 'sales', columns: [{ name: 'vendor', type: 'string' }] }, assume: { century: 2000, dateOrder: 'DMY' } }); return record.data.vendor; };
  assert.equal(await name('HARBOR HARDWARE\nENTERPRISE (LAKE\nVIEW) SDN BHD\nNO. 12, JALAN DAMAI 3', 'HARBOR HARDWARE ENTERPRISE (LAKE VIEW) SDN BHD'), 'HARBOR HARDWARE ENTERPRISE (LAKE VIEW) SDN BHD');
  assert.equal(await name('HARBOR FOODS SDN. BHD.\nNO. 12, JALAN DAMAI 3', 'HARBOR FOODS SDN BHD'), 'HARBOR FOODS SDN. BHD.');
  assert.equal(await name('Welcome to Harbor Kitchen\n12 Main Street', 'Welcome to Harbor Kitchen'), 'Harbor Kitchen');
  // The address below the name is not a part of it, and neither are words from another place.
  assert.equal(await name('Harbor Kitchen\n12 Main Street', 'Harbor Kitchen 12 Main Street'), null);
  assert.equal(await name('Harbor Kitchen\n12 Main Street\nSpecial Soup', 'Harbor Kitchen Special Soup'), null);
});

const FOOD = 'Harbor Kitchen\nSoup | 8.00\nBread | 4.50\nTea | 2.50\n';

test('the total proves its subtotal and its tax, if their labels are damaged, missing or one line away', async () => {
  const taxes = [
    // The word for the tax is joined to a rate or another word, is in another language, or is not known.
    [`${FOOD}Subtotal | 15.00\nT=XXTAX7.0000%on$15.00 | 1.05\nTotal | 16.05`, '1.05'], [`${FOOD}Subtotal | 15.00\nSLSTAX | 1.05\nTotal | 16.05`, '1.05'],
    [`${FOOD}Subtotal | 15.00\nPajak Resto 10% | 1.50\nTotal | 16.50`, '1.50'], [`${FOOD}Subtotal | 15.00\nCity | 1.05\nTotal | 16.05`, '1.05'],
    // The labels stand one line above their amounts.
    [`${FOOD}Subtotal | Tax\n15.00 | 1.05\n16.05\nTotal`, '1.05'], [`${FOOD}Subtotal | 15.00 1.05\nTax | 16.05\nTotal | 16.05`, '1.05'],
    // A row of a table of rates, and a service charge between the two.
    [`${FOOD}Total | 15.00\nCash | 15.00\nRate | Net | VAT | Gross\n20% | 12.50 | 2.50 | 15.00`, '2.50'],
    [`${FOOD}Subtotal | 15.00\nService 10% | 1.50\nGovt.tax 6% | 0.99\nTotal | 17.49`, '0.99'],
    // The total includes the tax.
    [`${FOOD}Total | 15.00\nGSTINCLUDEDINTOTAL | 1.36`, '1.36'], [`${FOOD}Total | 15.00\n(Inclusive 6% GST: 0.85)`, '0.85'],
    // The total is rounded.
    [`${FOOD}Subtotal | 15.00\nGovttax 7% | 1.05\nTTL | 16.05\nRounding | -0.05\nTotal | 16.00`, '1.05'],
    ['Warung Damai\nSoto | 12,455\nTeh | 8,000\nSubtotal | 20,455\nPB1 10% | 2,046\nTotal | 22,500\nTunai | 22,500', '2,046']
  ];
  assert.deepEqual(await wrong('pass', 'tax', taxes), []);
  assert.deepEqual(await wrong('review', 'tax', [
    [taxes[0][0], '2.50', '15.00'], [taxes[4][0], '16.05', '15.00'], [taxes[5][0], '16.05'], [taxes[7][0], '1.50'],
    // The amount beside the tip and the service, and an item that adds up to the total by chance.
    [`${FOOD}Subtotal | 15.00\nTip | 2.00\nTotal | 17.00`, '2.00'], ['Harbor Kitchen\nSoup | 8.00\nTea | 2.00\nTotal | 10.00', '2.00']
  ]), []);
  assert.deepEqual(await wrong('pass', 'subtotal', [
    [`${FOOD}15.00\nTax | 1.05\nTotal | 16.05`, '15.00'], [`${FOOD}SVBTOTL | 15.00\nTax | 1.05\nTotal | 16.05`, '15.00'], [`${FOOD}Net sales | 15.00\nTax 7% | 1.05\nTotal | 16.05`, '15.00'],
    [`${FOOD}Subtotal | 15.00 1.05\nTax | 16.05\nTotal | 16.05`, '15.00'],
    ['Warung Damai\nSoto | 12,455\nTeh | 8,000\nTotal | 20,455\nPajak 10% | 2,046\nGrand Total | 22,501\nTunai | 22,501', '20,455']
  ]), []);
  assert.deepEqual(await wrong('review', 'subtotal', [
    // The label shows the amount before the discount, and the sum is another one.
    [`${FOOD}Subtotal | 15.00\nLoyalty | -5.00\nTax | 0.70\nTotal | 10.70`, '10.00', '0.70'], [`${FOOD}15.00\nSubtotal | 1.05\nTax | 16.05\nTotal`, '1.05', '16.05']
  ]), []);
});

test('scraps of OCR beside a proven total are not a sign and not a word', async () => {
  const image = { fromImage: true };
  assert.deepEqual(await wrong('pass', 'total', [
    [`${ITEMS}Total | 15.00 | -\nVisa | 15.00`, '15.00'], [`${ITEMS}Total | 15.00 | Ca | el Sl`, '15.00'], [`${ITEMS}ET] Total | 15.00`, '15.00'],
    // A whole amount that lost its mark, and a label that is read wrong in one digit.
    ['Harbor Kitchen\nSoup | 7.30\nBread | 8.45\nTOTAL | 165570\nCard | 15.75', '15.75'],
    ['Harbor Kitchen\nSUBTOTAL | 46.08\nVAT | 9.22\nTOTAL | 85.30\nCard | 55.30\nCHANGE | 0.00', '55.30']
  ], image), []);
  assert.deepEqual(await wrong('review', 'total', [
    ['Harbor Kitchen\nSUBTOTAL | 46.08\nVAT | 9.22\nTOTAL | 85.30\nCard | 55.30\nCHANGE | 0.00', '85.30'], [`${ITEMS}Total | 15.00 | CR`, '15.00'],
    // Every amount of a refund has the sign.
    ['Harbor Kitchen\nSoup | 15.00 | -\nTotal | 15.00 | -\nVisa | 15.00 | -', '15.00']
  ], image), []);
});

test('two payments, the small coins and a table of taxes show the total', async () => {
  assert.deepEqual(await wrong('pass', 'total', [
    ['Harbor Post\nTotal | 63.05\nCash | 50.00\nEFTPOS | 13.05\nTotal EFTPOS | 13.05', '63.05'],
    ['Harbor Shop\nLamp | 52.99\nShade | 57.99\nSE | 110.98\nTendered | 200.00\nChange | 89.00\nRounding | 0.02', '110.98'],
    ['Harbor Cafe\nGrand Total |\nRate | Net | VAT | Gross\n9% | 42.98 | 3.87 | 46.85\n42.98 | 3.87 | 46.85', '46.85'],
    ['Harbor Shop\nTea | 531.00\nLunch | 1,000.00\nAmount Due | R1531.00\n188.02 VAT 14% | 1531.00', 'R1531.00'],
    ['Harbor Cafe\nTea | 6.00\nLunch | 13.42\nTotal: | 19.42\nRounding: | 0.02-\nAfter Rounding: | 19.40\nCash | 19.40', '19.40']
  ]), []);
  assert.deepEqual(await wrong('review', 'total', [
    ['Harbor Post\nTotal | 63.05\nCash | 50.00\nEFTPOS | 13.05\nTotal EFTPOS | 13.05', '13.05'],
    ['Harbor Cafe\nGrand Total |\nRate | Net | VAT | Gross\n9% | 42.98 | 3.87 | 46.85\n42.98 | 3.87 | 46.85', '3.87', '42.98']
  ]), []);
});

test('scraps of OCR above the name of a shop do not compete with it', async () => {
  const image = { fromImage: true }, foot = '\n12 Quay Road, Springfield, IL 62701\nSoup | 8.00\nTotal | 8.00';
  assert.deepEqual(await wrong('pass', 'vendor', [
    [`ORRRRRERR ERR RRR\nee TE Lp\n= ial\nHarbor Kitchen${foot}`, 'Harbor Kitchen'], [`Lp ae | aE\nrd Xd | jk\naT oe\nir hs\nbd il\nHarbor Hotel${foot}`, 'Harbor Hotel'], [`nt\nH&M${foot}`, 'H&M']
  ], image), []);
  assert.deepEqual(await wrong('review', 'vendor', [[`ORRRRRERR ERR RRR\nee TE Lp\n= ial\nHarbor Kitchen${foot}`, 'ORRRRRERR ERR RRR', 'ee TE Lp']], image), []);
});
