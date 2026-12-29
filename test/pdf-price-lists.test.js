// Layouts of price lists in PDF files. The documents are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDocument } from '@matt-o-matic/schema-adapter';
import { drawPdf, ruled } from './helpers.js';

const read = async marks => (await readDocument(drawPdf([marks]))).tables;
const cells = table => table.rows.map(row => row.cells.map(cell => cell ?? ''));
/** One row of texts, with one x for each text. */
const line = (y, xs, texts, size) => texts.flatMap((text, index) => text ? [['t', xs[index], y, text, size]] : []);

test('reads the names of the columns in a box with round corners', async () => {
  const xs = [50, 150, 330, 450], [left, right, top, bottom, r] = [50, 450, 692, 672, 5];
  const round = `${left + r} ${top} m ${right - r} ${top} l ${right} ${top} ${right} ${top} ${right} ${top - r} c ${right} ${bottom} l ${left} ${bottom} l ${left} ${top - r} l ${left} ${top} ${left} ${top} ${left + r} ${top} c S`;
  const rows = [['K-100', 'Wall hook', '4.10'], ['K-200', 'Door hook', '5.20'], ['K-300', 'Coat rail', '9.90'], ['K-400', 'Towel rail', '12.40']];
  const [table] = await read([
    ['path', round], ...xs.map(x => ['l', x, 105, x, 200]), ...[140, 160, 180, 200].map(y => ['l', 50, y, 450, y]),
    ...line(114, [60, 160, 340], ['Article', 'Name', 'Price']), ...rows.flatMap((row, index) => line(134 + index * 20, [60, 160, 340], row))
  ]);
  assert.deepEqual(table.columns, ['Article', 'Name', 'Price']);
  assert.deepEqual(cells(table), rows);
});

test('keeps a name of two lines in one cell if each line has a shade of its own in the shaded cell', async () => {
  const shade = (y, lines) => [[50, 200], [250, 80], [330, 100]].flatMap(([x, width]) => [['b', x, y - 8, width, lines * 10, 0.8], ...Array.from({ length: lines }, (_, index) => ['b', x + 5, y - 8 + index * 10, width - 10, 10, 0.8])]);
  const xs = [55, 255, 335];
  const tables = await read([
    ...shade(100, 2), ...line(100, xs, ['Zinc cream 5% with', '30', '323']), ...line(110, xs, ['almond oil']),
    ...line(120, xs, ['Zinc cream 10%', '30', '410']),
    ...shade(130, 2), ...line(130, xs, ['Sun lotion factor 30', '100', '870']), ...line(140, xs, ['without perfume']),
    ...line(150, xs, ['Sun lotion factor 50', '100', '990']),
    ...shade(160, 1), ...line(160, xs, ['Lip balm', '5', '120'])
  ]);
  assert.equal(tables.length, 1);
  // The first row holds a pack size that comes again below, so it is not a header.
  assert.deepEqual(tables[0].columns, ['Column 1', 'Column 2', 'Column 3']);
  assert.deepEqual(cells(tables[0]), [
    ['Zinc cream 5% with almond oil', '30', '323'], ['Zinc cream 10%', '30', '410'], ['Sun lotion factor 30 without perfume', '100', '870'],
    ['Sun lotion factor 50', '100', '990'], ['Lip balm', '5', '120']
  ]);
});

test('gives each article in a box its own row, with the name that they share', async () => {
  const xs = [50, 230, 310, 380, 440], text = [55, 235, 315, 385];
  const ys = [100, 120, 146, 172, 210];
  const [table] = await read([
    ...ruled(xs, ys), ...line(113, text, ['Product', 'Item', 'Pack', 'Case']),
    ...line(136, text, ['Garlic salt']), ...line(131, text, ['', '140058', '9 LB', '4']), ...line(141, text, ['', '146506', '30 LB', '1']),
    ...line(162, text, ['Onion salt', '141359', '2 LB', '12']),
    // A bold name with a text of two lines under it, beside three articles.
    ...line(181, text, ['', '4002CM', '4 OZ', '30']), ...line(191, text, ['', '4202CM', '2 OZ', '30']), ...line(201, text, ['', '4302CM', '1 OZ', '24']),
    ['t', 55, 181, 'Berry tea', 8, true], ['t', 55, 191, 'Green tea with the taste of'], ['t', 55, 201, 'blackberries and flowers.']
  ]);
  const tea = 'Berry tea Green tea with the taste of blackberries and flowers.';
  assert.deepEqual(table.columns, ['Product', 'Item', 'Pack', 'Case']);
  assert.deepEqual(cells(table), [
    ['Garlic salt', '140058', '9 LB', '4'], ['Garlic salt', '146506', '30 LB', '1'], ['Onion salt', '141359', '2 LB', '12'],
    [tea, '4002CM', '4 OZ', '30'], [tea, '4202CM', '2 OZ', '30'], [tea, '4302CM', '1 OZ', '24']
  ]);
});

test('repeats a merged cell on rows with a border in one column only, and keeps a list with commas in one cell', async () => {
  const xs = [50, 150, 250, 400, 480], text = [55, 155, 255, 405];
  const [table] = await read([
    ...[100, 120, 150, 170, 260, 280].map(y => ['l', 50, y, 480, y]), ...[200, 220, 240].map(y => ['l', 150, y, 250, y]), ...xs.map(x => ['l', x, 100, x, 280]),
    ...line(113, text, ['Family', 'Groups', 'Remark', 'Valid from']),
    ...line(133, text, ['Clamps', 'AB, AC, AD,', 'List 6 plus 8%', '01.02.2022']), ...line(143, text, ['', 'AE, AF', 'List 7 plus 9%', '01.05.2022']),
    ...line(163, text, ['Tools', 'WK', 'List 9', '01.03.2023']),
    ...line(217, text, ['Plastic', '', 'List 11', '01.06.2023']), ...[184, 212, 232, 252].flatMap((y, index) => line(y, text, ['', `pipe ${'PQRS'[index]}`])),
    ...line(273, text, ['Covers', 'HX', 'List 12', '01.07.2023'])
  ]);
  assert.deepEqual(table.columns, ['Family', 'Groups', 'Remark', 'Valid from']);
  assert.deepEqual(cells(table), [
    ['Clamps', 'AB, AC, AD, AE, AF', 'List 6 plus 8% List 7 plus 9%', '01.02.2022 01.05.2022'], ['Tools', 'WK', 'List 9', '01.03.2023'],
    ...['P', 'Q', 'R', 'S'].map(letter => ['Plastic', `pipe ${letter}`, 'List 11', '01.06.2023']), ['Covers', 'HX', 'List 12', '01.07.2023']
  ]);
});

test('does not read colored bars at the edges of a page as a table', async () => {
  const xs = [250, 330, 420, 500], sizes = Array.from({ length: 14 }, (_, index) => [String(index + 1), `${20 + index * 9}.110`, index < 6 ? 'R100' : 'M100']);
  const list = (top, rows) => [
    // The box of a title touches the side of the table.
    ['b', 60, top + 14, 188, 14, 0.8], ...line(top + 24, [64], ['Cable 450/750 V']), ...line(top + 41, [64], ['Two wires, no halogen,']), ...line(top + 51, [64], ['with a copper core']), ...line(top + 65, [64], ['EN 50525']),
    ...ruled(xs, Array.from({ length: rows.length + 2 }, (_, index) => top + index * 14)), ...line(top + 10, [254, 334, 424], ['Size', 'Price', 'Unit']),
    ...rows.flatMap((row, index) => line(top + 24 + index * 14, [254, 334, 424], row))
  ];
  const tables = await read([
    ['b', 0, 0, 30, 700, 0.5], ['b', 582, 0, 30, 700, 0.5], ['b', 0, 0, 612, 20, 0.2],
    ...list(60, sizes.slice(0, 3)), ...list(130, sizes), ...list(360, sizes.slice(0, 2)), ...list(420, sizes)
  ]);
  const rows = tables.flatMap(cells).map(row => row.slice(-3)).filter(row => row[0]);
  assert.deepEqual(rows, [...sizes.slice(0, 3), ...sizes, ...sizes.slice(0, 2), ...sizes]);
  assert.deepEqual(tables[0].columns.slice(-3), ['Size', 'Price', 'Unit']);
});

test('starts a new table where one of the names changes, and reads the names with the columns of the drawn list', async () => {
  const xs = [54, 105, 170, 450, 520, 590], text = [66, 126, 173, 469, 532], over = [56, 113, 172, 452, 522];
  const names = title => ['Code', 'Article number', title, 'Net 0%', 'Net 25%'];
  const list = (top, title, rows) => [...line(top, over, names(title)), ...ruled(xs, Array.from({ length: rows.length + 1 }, (_, index) => top + 20 + index * 11)), ...rows.flatMap((row, index) => line(top + 29 + index * 11, text, row))];
  const one = [['4713', 'P415', 'Repair kit for pumps 3, 4 and 5', '52,29', '65,62'], ['', 'R406', 'Plug', '7,46', '9,36'], ['4714', 'R405', 'Upper rubber cover', '27,95', '35,08']];
  const two = [['', 'K180', 'Corner piece', '19,73', '24,76'], ['', 'S180', 'Straight piece', '14,71', '18,46'], ['4715', 'P601', 'Complete body', '91,41', '114,72']];
  const tables = await read([...line(30, [54, 278, 500], ['Pumps Ltd', 'Phone 555 0100', 'Hand pumps']), ...line(44, [54, 252], ['100 Example Road', 'mail; sales at example']), ...list(80, 'Parts for pumps 3, 4 and 5', one), ...list(160, 'Parts for pump 6 B', two)]);
  assert.deepEqual(tables.map(table => table.columns), [names('Parts for pumps 3, 4 and 5'), names('Parts for pump 6 B')]);
  assert.deepEqual(tables.map(cells), [one, two]);
});

test('keeps the last row of the page before apart from a table with names of its own', async () => {
  const xs = [50, 200, 300, 400, 500], text = [55, 205, 305, 405], names = ['Service', 'Internal', 'External', 'Unit'];
  const tables = await read([
    ...ruled(xs, [60, 80]), ...line(74, text, ['Patient consent', '$60.00', '$72.00', 'per patient']), ['t', 50, 130, 'Samples', 14],
    ...ruled(xs, [150, 170, 190, 210]), ...line(164, text, names), ...line(184, text, ['Tissue', '$300.00', '$360.00', 'per case']), ...line(204, text, ['Blood', '$100.00', '$120.00', 'per case'])
  ]);
  assert.deepEqual(tables.map(cells), [[['Patient consent', '$60.00', '$72.00', 'per patient']], [['Tissue', '$300.00', '$360.00', 'per case'], ['Blood', '$100.00', '$120.00', 'per case']]]);
  assert.deepEqual(tables.map(table => table.columns), [['Column 1', 'Column 2', 'Column 3', 'Column 4'], names]);
});

test('reads turned names, and small text beside large text on one line', async () => {
  const turned = (x, y, text, [a, b]) => ['path', `BT /F1 6 Tf ${a} ${b} ${-b} ${a} ${x} ${792 - y} Tm (${text}) Tj ET`];
  const rows = [['1367', '2024', 'Rivaner', '11,5', '7,50'], ['1536', '2025', 'Riesling', '13,0', '8,50'], ['1386', '2024', 'Lemberger', '12,5', '8,90'], ['1368', '2023', 'Trollinger', '12,0', '9,80']];
  const xs = [120, 160, 210, 330, 380], sizes = [6, 10, 9, 6, 10], drops = [0, 2.8, 1.6, 0, 2.8];
  const body = rows.flatMap((row, index) => row.map((cell, column) => ['t', xs[column], 150 + index * 18 + drops[column], cell, sizes[column]]));
  const names = ['Number', 'Year', 'Wine', 'Alcohol', 'Price'];
  for (const direction of [[0.707, 0.707], [0, 1]]) {
    const [table] = await read([...body, ...names.map((name, index) => turned(xs[index] + (direction[0] ? -3 : 8), 135, name, direction))]);
    assert.deepEqual(table.columns, names);
    assert.deepEqual(cells(table), rows);
  }
});

test('does not put a title without a box into the names below it', async () => {
  const xs = [50, 120, 180, 240, 330, 420], text = [54, 124, 184, 244, 334];
  const [table] = await read([
    ...[70, 100, 120, 140, 160].map(y => ['l', 50, y, 420, y]), ['l', 180, 50, 420, 50], ...xs.map(x => ['l', x, 70, x, 160]), ['l', 180, 50, 180, 70], ['l', 420, 50, 420, 70],
    ['t', 54, 63, 'Rectangular tables'], ['t', 184, 63, 'Table price'],
    ...line(88, text, ['Article', 'Length', 'Oak', 'Birch', 'White']),
    ...[['T170', '700', '100,90', '102,50', '108,80'], ['T171', '800', '158,40', '159,10', '166,00'], ['T172', '900', '122,90', '125,00', '132,50']].flatMap((row, index) => line(114 + index * 20, text, row))
  ]);
  assert.deepEqual(table.columns, ['Article', 'Length', 'Table price Oak', 'Table price Birch', 'Table price White']);
});

const white = (x, y, text, size = 8) => ['path', `1 g BT /F1 ${size} Tf 1 0 0 1 ${x} ${792 - y} Tm (${text}) Tj ET 0 g`];

test('leaves out white text on white paper, and keeps white text on a colored box or a picture', async () => {
  const xs = [80, 160, 330, 420], names = ['Article', 'Name', 'Unit', 'Price'];
  const rows = [['K-100', 'Wall hook', 'pc', '4.10'], ['K-200', 'Door hook', 'pc', '5.20'], ['K-300', 'Coat rail', 'set', '9.90'], ['K-400', 'Towel rail', 'set', '12.40'], ['K-500', 'Shoe rack', 'pc', '31.00']];
  const body = [...rows.flatMap((row, index) => line(130 + index * 24, xs, row)), ...rows.flatMap((_, index) => [white(50, 130 + index * 24, `${231 + index * 2}`), white(50, 142 + index * 24, `${232 + index * 2}`)])];
  const [plain] = await read([...line(110, xs, names), ...body]);
  assert.deepEqual(plain.columns, names);
  assert.deepEqual(cells(plain), rows);
  // PDF.js leaves out the picture itself, so only its place is known.
  const picture = ['path', `q 420 0 0 18 60 ${792 - 115} cm BI /W 2 /H 2 /CS /G /BPC 8 ID \0\0\0\0 EI Q`];
  for (const under of [['b', 60, 98, 420, 18, 0.2], picture]) {
    const [table] = await read([under, ...names.map((name, index) => white(xs[index], 110, name)), ...body]);
    assert.deepEqual(table.columns, names);
    assert.deepEqual(cells(table), rows);
  }
});

test('keeps white names of two lists that one command writes over two colored boxes', async () => {
  const xs = [80, 200, 340, 460], rows = [['K-100', '4.10', 'K-500', '31.00'], ['K-200', '5.20', 'K-600', '7.70'], ['K-300', '9.90', 'K-700', '8.80'], ['K-400', '12.40', 'K-800', '6.60']];
  // The numbers move the next word to its column. The middle of the whole text is on the white paper between the boxes.
  const names = ['path', `1 g BT /F1 8 Tf 1 0 0 1 80 ${792 - 110} Tm [(Article) -12222 (Price) -15222 (Article) -12222 (Price)] TJ ET 0 g`];
  const tables = await read([['b', 60, 98, 190, 18, 0.2], ['b', 320, 98, 190, 18, 0.2], names, ...rows.flatMap((row, index) => line(130 + index * 16, xs, row))]);
  assert.deepEqual(tables[0].columns.slice(0, 2), ['Article', 'Price']);
  const alone = await read([names, ...rows.flatMap((row, index) => line(130 + index * 16, xs, row))]);
  assert.doesNotMatch(JSON.stringify(alone), /Article/);
});

test('reads columns without a border at the open sides of a table and between two borders', async () => {
  const top = 90, ys = [126, 156, 186, 216, 246, 276, 306];
  const rows = [['2.1.100', 'Apples, red', 'kg', '0,40', '0,45', '0,43', '-2,0%', '3,1%'], ['2.1.105', 'Apples, green', 'kg', '0,52', '0,55', '0,53', '0,0%', '2,0%'], ['2.1.110', 'Pears', 'kg', '0,63', '0,66', '0,64', '-4,1%', '-7,2%'],
    ['2.1.115', 'Plums', 'kg', '0,74', '0,78', '0,76', '-2,9%', '-1,6%'], ['2.1.120', 'Cherries, sweet', 'kg', '1,90', '2,40', '2,10', '4,7%', '3,8%'], ['2.1.125', 'Nuts in shells', 'kg', '3,10', '3,30', '3,20', '1,5%', '0,0%']];
  const [table] = await read([
    ...ys.map(y => ['l', 40, y, 560, y]), ...[300, 440, 500].map(x => ['l', x, top, x, 306]),
    ['t', 45, 110, 'Code and name of the product'], ['t', 255, 110, 'Unit'], ['t', 350, 100, 'June 2026'], ['t', 450, 110, 'Month'], ['t', 510, 110, 'Year'], ...line(120, [310, 355, 402], ['lowest', 'highest', 'mean']),
    ...rows.flatMap(([code, name, unit, ...values], index) => [['t', 45, 138 + index * 30, code], ...line(148 + index * 30, [45, 255, 313, 360, 404, 450, 510], [name, unit, ...values])])
  ]);
  assert.deepEqual(table.columns, ['Code and name of the product', 'Unit', 'June 2026 lowest', 'June 2026 highest', 'June 2026 mean', 'Month', 'Year']);
  assert.deepEqual(cells(table), rows.map(([code, name, ...rest]) => [`${code} ${name}`, ...rest]));
});

test('does not take a small box beside a name for the borders of a column', async () => {
  const xs = [50, 130, 280, 420, 500], text = [55, 135, 315, 425], ys = [100, 130, 150, 170, 190, 210];
  const rows = [['96052', 'Panel 13+100', 'Lot of 10', '373'], ['96037', 'Panel 13+120', 'Lot of 8', '388'], ['95979', 'Panel 13+140', 'Lot of 8', '403'], ['96159', 'Panel 13+160', 'Lot of 6', '418']];
  const [table] = await read([
    ...ruled(xs, ys), ...ruled([288, 308], [112, 127]), ['t', 290, 121, 'BAG', 6],
    ...line(114, text, ['Code', 'Product', 'Sold as', 'Weight']), ...rows.flatMap((row, index) => line(143 + index * 20, [55, 135, 300, 425], row))
  ]);
  assert.equal(table.columns.length, 4);
  assert.deepEqual(cells(table), rows);
});

test('gives the label of a group to all its names if the names stand low in the same box', async () => {
  const xs = [50, 130, 210, 270, 330, 410], text = [55, 135, 215, 275, 335], ys = [100, 140, 160, 180, 200, 220];
  const rows = [['99681', '23', '26', '0,71', '31,20'], ['99682', '31', '19', '0,71', '22,80'], ['99684', '52', '11', '0,69', '13,20'], ['99902', '80', '7', '0,67', '8,40']];
  const [table] = await read([
    ...ys.map(y => ['l', 50, y, 410, y]), ['l', 210, 124, 410, 124], ...xs.map((x, index) => ['l', x, index === 3 || index === 4 ? 124 : 100, x, 220]),
    ...line(112, [55, 135, 272], ['Code', 'Thickness', 'Sold in packs of']), ...line(134, text, ['', '(mm)', 'Panels', 'm3', 'm2']), ...rows.flatMap((row, index) => line(153 + index * 20, text, row))
  ]);
  assert.deepEqual(table.columns, ['Code', 'Thickness (mm)', 'Sold in packs of Panels', 'Sold in packs of m3', 'Sold in packs of m2']);
  assert.deepEqual(cells(table), rows);
});

test('reads turned text in a merged cell, and names in two rows of boxes', async () => {
  const xs = [50, 90, 160, 210, 260, 310, 360], text = [55, 95, 165, 215, 265, 315];
  const turned = (x, y, value) => ['path', `BT /F2 8 Tf 0 1 -1 0 ${x} ${792 - y} Tm (${value}) Tj ET`];
  const rows = [['S2A', '252,11', '310,10', '254,41', '312,92'], ['S2B', '354,03', '435,46', '361,43', '444,56'], ['S3A', '185,34', '227,97', '185,34', '227,97'], ['S4', '155,00', '190,65', '135,00', '166,05'], ['M1', '165,41', '203,45', '165,41', '203,45']];
  const ys = [160, 180, 200, 220, 240, 300];
  const [table] = await read([
    ['l', 50, 100, 360, 100], ['l', 160, 140, 360, 140], ['l', 50, 160, 360, 160], ...ys.slice(1, 4).map(y => ['l', 90, y, 360, y]), ['l', 50, 240, 360, 240], ['l', 50, 300, 360, 300],
    ...xs.map((x, index) => ['l', x, index === 3 || index === 5 ? 140 : 100, x, 300]),
    ['t', 55, 132, 'Sort'], ['t', 100, 126, 'Trade'], ['t', 97, 136, 'group'], ['t', 196, 114, 'Pine,'], ['t', 180, 124, 'Weymouth pine'], ['t', 298, 120, 'Spruce'], ...line(153, text, ['', '', 'net', 'gross', 'net', 'gross']),
    turned(68, 225, 'Medium S'), turned(80, 210, '(m3)'), turned(68, 292, 'Small M'), turned(80, 280, '(m3)'),
    ...rows.flatMap((row, index) => line([174, 194, 214, 234, 272][index], text.slice(1), row))
  ]);
  assert.deepEqual(table.columns, ['Sort', 'Trade group', 'Pine, Weymouth pine net', 'Pine, Weymouth pine gross', 'Spruce net', 'Spruce gross']);
  assert.deepEqual(cells(table), rows.map((row, index) => [index < 4 ? 'Medium S (m3)' : 'Small M (m3)', ...row]));
});

test('reads the copies of a list side by side, with a second line in another font under each record', async () => {
  const names = ['Silvaner', 'Riesling', 'Zweigelt', 'Scheurebe', 'Kerner', 'Bacchus', 'Dornfelder', 'Portugieser', 'Traminer', 'Rivaner', 'Weissburgunder', 'Domina'];
  const rows = names.map((name, index) => [`${index + 1}.`, `25${5563 + index * 111}`, `2025 ${name}`, `${8 + index},50 €`]);
  const marks = rows.flatMap(([number, code, name, price], index) => {
    // The records of the third copy stand lower on the page than those of the first two.
    const copy = Math.floor(index / 4), x = 20 + copy * 190, y = 120 + (index % 4) * (copy === 2 ? 32 : 28) + copy * 3;
    return [['t', x, y, number], ['t', x + 20, y, code], ['t', x + 54, y, name, 8, true], ['t', x + 144, y, price, 8, true], ['t', x + 54, y + 10, 'Dry, 12,5 % vol.'], ['t', x + 128, y + 10, '(1 l = 11,33 €)', 6]];
  });
  const [table, ...others] = await read(marks);
  assert.equal(others.length, 0);
  assert.deepEqual(cells(table), rows.map(([number, code, name, price]) => [number, code, `${name} Dry, 12,5 % vol.`, `${price} (1 l = 11,33 €)`]));
});

test('reads names whose words stand far apart, and an amount with a space after its point', async () => {
  const rows = [['Bone', 'china', 'coupe plate', '4. 30'], ['Stoneware', 'rim', 'bowl', '6. 15'], ['Oval', 'coupe', 'platter', '11. 80'], ['Square', 'glass', 'tray', '9. 75'], ['Tall', 'coffee', 'mug', '3. 20']];
  const starts = [[60, 98, 130], [60, 112, 140], [60, 90, 128], [60, 101, 137], [60, 86, 122]];
  const [table] = await read(rows.flatMap((row, index) => line(120 + index * 16, [...starts[index], 320], row)));
  assert.deepEqual(cells(table), rows.map(([a, b, c, price]) => [`${a} ${b} ${c}`, price.replace(' ', '')]));
});

test('keeps the last second line of a list, and a name with one word that stands apart', async () => {
  const rows = [['B-10', 'Bench', '2 seats, oak', '120.00'], ['B-11', 'Bench', '3 seats, oak', '150.00'], ['B-12', 'Bench', '4 seats, oak', '180.00'], ['B-13', 'Stool', 'round, beech', '45.00']];
  const [table] = await read(rows.flatMap(([code, name, more, price], index) => [...line(120 + index * 30, [50, 120, 360], [code, name, price], 9), ['t', 120, 130 + index * 30, more, 7, true]]));
  assert.deepEqual(cells(table), rows.map(([code, name, more, price]) => [code, `${name} ${more}`, price]));
});

test('puts a long name in the column where it starts, and keeps the table together over a note in a drawn row', async () => {
  const xs = [50, 220, 390, 450], text = [54, 224, 420];
  const rows = [['Nitrogen dioxide in air', '', '174'], ['', 'tube sampler', '13'], ['Solvents and other volatile compounds in air, with desorption', '', '131'], ['', 'active carbon', '8'], ['', 'synthetic carbon', '11'], ['', 'silica gel', '11'], ['Volatile compounds in industry, from 1 to 3 compounds', '', '165']];
  const more = [['Metals in samples of air and of materials, one metal', '', '85'], ['', 'wipe', '4'], ['', 'cyclone', '11']];
  const [table, ...others] = await read([
    ...ruled(xs, [100, 120]), ...line(113, [54, 224, 394], ['Analysis', 'Sampler', 'Price']), ...rows.flatMap((row, index) => line(134 + index * 18, text, row)),
    // A row of the table with a border around it holds the title of a part and a long note.
    ...ruled([50, 390, 450], [256, 294]), ['t', 54, 267, 'Metals', 9, true], ['t', 54, 278, 'The elements are to be chosen from this list: Ag, As, Al, B, Ba, Be, Bi, Ca, Cd, Ce, Co, Cr, Cs, Cu, Fe, Ga, Hg', 6], ['t', 54, 286, 'Li, Mg, Mn, Mo, Ni, Pb, Sb, Se, Sn, Te, Th, Ti, Tl, U, V, W, Y and Zn. Ask us for all the other elements that you need.', 6],
    ...more.flatMap((row, index) => line(308 + index * 18, text, row))
  ]);
  assert.equal(others.length, 0);
  assert.deepEqual(table.columns.slice(0, 3), ['Analysis', 'Sampler', 'Price']);
  assert.deepEqual(cells(table).filter(row => row[2]).map(row => row.slice(0, 3)), [...rows, ...more]);
});

test('does not join a paragraph over a list, or a subtitle on the line of a row, to a name', async () => {
  const xs = [58, 120, 280], part = (y, title, note, rows) => [['t', 50, y, title, 8, true], ...note.map((text, index) => ['t', 50, y + 14 * (index + 1), text]), ...rows.flatMap((row, index) => line(y + 14 * (note.length + index + 1), xs, row))];
  const legs = [['90.3083', 'Leg 570x870 mm', '617.00'], ['90.3085', 'Leg 770x870 mm', '663.00'], ['90.3088', '570x660 mm', '712.00']], bars = [['90.3013', '1120 mm', '299.00'], ['90.3021', '1520 mm', '345.00']];
  const [list] = await read([
    ...part(100, 'Leg with a brace', ['To be put on a rail or on the wall. A', '30x30 leg with a fixed height.'], legs), ...part(200, 'Metal bar', ['Made in 50x30 or in a profile for a', 'chest of drawers.'], bars)
  ]);
  assert.deepEqual(cells(list).filter(row => row[2]).map(row => row.slice(0, 3)), [...legs, ...bars]);

  // All lines of this list have the same distance. "Analyst" leaves space for the next word, so the next line is not a part of it.
  const at = [50, 90, 200, 260, 320], rows = [['', '', 'Slide', '$5.55', 'Counterstain with two solutions'], ['', '', 'Slide', '$6.88', 'Cover'], ['21.', 'Testing', '', '', 'MEMBERS'], ['', '', 'Hour', '$90', 'Senior scientist'], ['', '', 'Hour', '$68', 'Analyst'], ['', '', '', '', 'NOT MEMBERS'], ['', '', 'Hour', '$99', 'Senior scientist'], ['', '', 'Hour', '$75', 'Analyst'], ['', '', 'Hour', '$60', 'Advice']];
  const [rates] = await read([
    ...line(110, [90, 200], ['Name of', 'Rates']), ['l', 190, 113, 480, 113], ...line(120, at, ['No.', 'Study', 'Basis', 'Amount', 'Service']), ['l', 45, 123, 480, 123], ...rows.flatMap((row, index) => line(134 + index * 10, at, row))
  ]);
  assert.deepEqual(rates.columns.slice(0, 5), ['No.', 'Name of Study', 'Rates Basis', 'Amount', 'Service']);
  assert.deepEqual(cells(rates).filter(row => row[3]).map(row => row[4]), ['Counterstain with two solutions', 'Cover', 'Senior scientist', 'Analyst', 'Senior scientist', 'Analyst', 'Advice']);
});

test('reads the names at the open side of a table if its outer lines are longer than the others', async () => {
  const text = [175, 325, 405, 485], groups = [['Chrome', '6170029', 'GB4121', '191.00'], ['White', '6170031', 'GB4122', '309.00'], ['Black', '6170099', 'GB4123', '312.00'], ['Brass', '6170100', 'GB4124', '320.00']];
  const [table] = await read([
    ['l', 60, 120, 540, 120], ...[150, 180, 210].map(y => ['l', 170, y, 540, y]), ['l', 60, 240, 540, 240], ...[320, 400, 480, 540].map(x => ['l', x, 100, x, 240]),
    ...line(114, text, ['', 'Number', 'Code', 'Price']), ...groups.flatMap((row, index) => line(139 + index * 30, text, row)), ['t', 80, 165, '155'], ['t', 110, 172, '340']
  ]);
  assert.deepEqual(table.columns.slice(1), ['Number', 'Code', 'Price']);
  assert.deepEqual(cells(table), groups);
});

test('reads the parts of a list if its names come again at other places under a title of two texts', async () => {
  const names = ['Number', 'Article', 'Size', 'Price'], one = [50, 110, 260, 330], two = [50, 170, 300, 400];
  const upper = [['1001', 'Pipe fan', '100', '1 010,-'], ['1002', 'Pipe fan', '125', '1 160,-'], ['1003', 'Pipe fan', '160', '1 390,-'], ['1004', 'Pipe fan', '200', '1 980,-']];
  const lower = [['2001', 'Roof fan with a cover', '250', '4 010,-'], ['2002', 'Roof fan with a cover', '315', '5 160,-'], ['2003', 'Roof fan with a cover', '400', '6 390,-']];
  const part = (y, title, xs, rows) => [['t', 50, y, title[0], 14, true], ['t', 200, y, title[1], 14, true], ...line(y + 14, xs, names), ...rows.flatMap((row, index) => line(y + 26 + index * 12, xs, row))];
  const tables = await read([...part(100, ['Fans', 'for pipes'], one, upper), ...part(190, ['Fans', 'for roofs'], two, lower)]);
  assert.ok(tables.every(table => names.every((name, column) => table.columns[column] === name)));
  assert.deepEqual(tables.flatMap(table => cells(table)).filter(row => row[3]).map(row => row.slice(0, 4)), [...upper, ...lower]);
});

test('reads shaded rows and the plain rows between them and below them as one table', async () => {
  const xs = [50, 130, 330, 420], shade = (y, height) => xs.slice(1).map((x, index) => ['b', xs[index], y, x - xs[index] - 1, height, 0.85]);
  const rows = [['504.10', 'White gloss', '336.96'], ['504.11', 'Lava', '337.10'], ['504.12', 'Sand', '338.20'], ['504.13', 'Sage green', '339.30'], ['504.14', 'Pearl', '340.40'], ['504.15', 'Hickory', '341.50']];
  const [table, ...others] = await read([
    ...shade(100, 16), ...line(111, [54, 134, 334], ['Code', 'Description', 'Price']),
    // The code and the price stand beside the middle of a description of two lines.
    ...rows.flatMap(([code, color, price], index) => {
      const y = 116 + index * 24;
      return [...(index % 2 ? shade(y, 24) : []), ...line(y + 14.5, [54, 334], [code, price]), ['t', 134, y + 10, 'Low cabinet for a basin,'], ['t', 134, y + 19, `with one door, ${color}`]];
    })
  ]);
  assert.equal(others.length, 0);
  assert.deepEqual(table.columns, ['Code', 'Description', 'Price']);
  assert.deepEqual(cells(table), rows.map(([code, color, price]) => [code, `Low cabinet for a basin, with one door, ${color}`, price]));
});

test('joins drawn parts of a table that stand side by side with their rows in step', async () => {
  const left = [50, 90, 130, 180], right = [190, 260, 320], ys = Array.from({ length: 9 }, (_, index) => 160 + index * 16);
  const rows = Array.from({ length: 8 }, (_, index) => [`${index + 1}/4`, String(8 + index * 2), String(15 + index * 3), `wsa-0${15 + index}-20`, `${23 + index},35 €`]);
  const [table, ...others] = await read([
    ...ruled(left, ys), ...ruled(right, [110, ...ys]), ['l', 50, 130, 180, 130], ['l', 50, 145, 130, 145], ...[50, 130, 180].map(x => ['l', x, 130, x, 160]), ['l', 90, 145, 90, 160],
    ['t', 52, 141, 'Nominal size'], ['t', 134, 141, 'Diameter'], ...line(156, [54, 94, 140], ['inch', 'DN', '[mm]']), ...line(141, [194, 264], ['Product', 'Price']),
    ...rows.flatMap((row, index) => line(171 + index * 16, [54, 94, 134, 194, 264], row))
  ]);
  assert.equal(others.length, 0);
  assert.deepEqual(table.columns, ['Nominal size inch', 'Nominal size DN', 'Diameter [mm]', 'Product', 'Price']);
  assert.deepEqual(cells(table), rows);
});

test('reads two lists side by side under the same names if their long names go up to the prices or over them', async () => {
  const names = ['Number', 'Name', 'Price'], starts = [50, 86, 0], ends = 236;
  const row = (y, at, [number, name, price]) => [['t', at + starts[0], y, number], ['t', at + starts[1], y, name], ...(price ? [['r', at + ends, y, price]] : [])];
  // A name without a price can go over the place of the prices.
  const make = (from, long) => Array.from({ length: 12 }, (_, index) => index % 4 === long ? [String(from + index), `Filter in for unit SR30 with a cover and frame`, ''] : [String(from + index), `Filter in for unit ${index % 3 ? 'SR15 and SR200' : 'SR30 with a cover'}`, `${index % 9 + 1} ${470 + index},-`]);
  const left = make(2130, 2), right = make(2470, 1);
  const tables = await read([
    ...[0, 200].flatMap(at => [['t', at + 50, 100, names[0], 7], ['t', at + 86, 100, names[1], 7], ['r', at + 232, 100, names[2], 7]]),
    ...left.flatMap((cells, index) => row(114 + index * 11, 0, cells)), ...right.flatMap((cells, index) => row(114 + index * 11, 200, cells))
  ]);
  assert.ok(tables.length > 0 && tables.every(({ columns }) => names.every((name, index) => columns[index] === name)));
  assert.deepEqual(tables.flatMap(table => cells(table)).map(row => row.slice(0, 3)).sort(), [...left, ...right].sort());
});

test('keeps the currency sign and the unit of a price in the price column', async () => {
  const names = ['Number', 'Name', 'Pack', 'Price', 'Count', 'Total'], xs = [50, 110, 260, 330, 420, 480];
  const rows = [['2801', 'Screw', '200 st', '9,98', 'p/box'], ['2804', 'Joint profile', '2x400 cm', '8,34', 'p/m'], ['2805', 'Base profile', '2x400 cm', '7,93', 'p/m'], ['2806', 'End profile', '2x400 cm', '9,01', 'p/m'], ['2807', 'Base end profile', '2x400 cm', '5,44', 'p/m'], ['2808', 'Start profile', '2x400 cm', '5,32', 'p/m']];
  const [table] = await read([...line(100, xs, names), ...rows.flatMap(([number, name, pack, price, unit], index) => line(116 + index * 14, [50, 110, 260, 330, 345, 367], [number, name, pack, '€', price, unit]))]);
  assert.deepEqual(table.columns, names);
  assert.deepEqual(cells(table), rows.map(([number, name, pack, price, unit]) => [number, name, pack, `€ ${price} ${unit}`, '', '']));
});

test('reads the table in each box of a flyer page', async () => {
  const names = ['Code', 'Key', 'Load', 'Promo', 'Shop', 'NC'];
  // Only the codes and the special prices have a shade. The lines stand between the rows.
  const box = (x, y, title, rows) => {
    const xs = [x, x + 32, x + 72, x + 118, x + 160, x + 190], first = y + 80, low = first + 4 + rows.length * 12;
    return [
      ['t', x, y + 24, title, 14, true], ['t', x, y + 40, 'For every day in the workshop,'], ['t', x, y + 50, 'with a warranty of two years'],
      ...[[x - 2, 30], [x + 114, 40]].flatMap(([at, width]) => [['b', at, first - 9, width, low - first + 9, 0.8]]), ...[first - 9, first + 4, ...rows.map((_, index) => first + 16 + index * 12)].map(at => ['l', x - 2, at, x + 204, at]),
      ...line(first, xs, names, 7), ...rows.flatMap((row, index) => line(first + 12 + index * 12, xs, row, 7))
    ];
  };
  const one = [['43953', 'TN-3', '540 kg', '$90', '$100', '2'], ['43954', 'TN-1', '900 kg', '$121.50', '$135', '2'], ['43955', 'TN-5', '990 kg', '$220.50', '$245', '2']];
  const two = [['43931', 'OR-4', '110 kg', '$166.50', '$185', '3'], ['43932', 'OR-5', '120 kg', '$176.50', '$195', '3'], ['43933', 'OR-6', '130 kg', '$186.50', '$205', '3']], three = [['43743', 'LL-7', '170 kg', '$62.10', '$69', '2'], ['43744', 'LL-8', '180 kg', '$64.10', '$71', '2'], ['43745', 'LL-9', '190 kg', '$66.10', '$73', '2']];
  const tables = await read([
    ['l', 40, 60, 560, 60], ['l', 40, 220, 560, 220], ['l', 40, 400, 560, 400], ...[40, 300, 560].map(x => ['l', x, 60, x, 400]),
    ...box(50, 62, 'Tensioner', one), ...box(310, 70, 'Set of rings', two), ...box(50, 222, 'Valve for water', three)
  ]);
  const found = tables.filter(table => table.columns[0] === 'Code');
  assert.deepEqual(found.map(table => table.columns), [names, names, names]);
  assert.deepEqual(found.map(cells).sort(), [one, two, three].sort());
});

test('reads the lists on a page with a colored bar at the top and at the side', async () => {
  const names = ['Code', 'Size (mm)', 'Pcs/bag', 'Pcs/box', 'EUR/pc'], xs = [200, 290, 350, 420, 510];
  const lists = [[['3078893', '20', '5', '70', '558.48'], ['3078896', '25', '5', '70', '650.53'], ['3078919', '32', '3', '42', '1071.30']], [['3079030', '20', '5', '120', '461.61'], ['3079031', '25', '5', '120', '473.83'], ['3079032', '32', '5', '80', '694.40']]];
  const tables = await read([
    ['b', 0, 0, 612, 28, 0.6], ['b', 0, 0, 28, 792, 0.6], ['t', 60, 60, 'Valves for hot water', 14, true], ['t', 12, 770, '18'],
    ...lists.flatMap((rows, list) => { const y = 120 + list * 140; return [['t', 200, y, ['Stop valve', 'Ball valve'][list], 9, true], ...line(y + 12, xs, names, 7), ...rows.flatMap((row, index) => line(y + 27 + index * 12, xs, row))]; }),
    ['l', 60, 230, 540, 230], ['t', 80, 190, 'Metal head'], ['t', 80, 340, 'Metal handle']
  ]);
  const rows = tables.flatMap(table => { const at = names.map(name => table.columns.indexOf(name)); assert.ok(!at.includes(-1), table.columns.join()); return cells(table).map(row => at.map(column => row[column])); });
  for (const row of lists.flat()) assert.ok(rows.some(other => other.join() === row.join()), row.join());
});

test('tells close columns apart with the borders of their shaded names', async () => {
  // The columns are so close that the reader of the file gives a row as one text.
  const xs = [40, 118, 153, 171, 188.7, 206.5, 224.3, 330, 400, 460], names = [['Item'], ['name'], ['l1', 'mm'], ['l2', 'mm'], ['l3', 'mm'], ['z1', 'mm'], ['z2', 'mm'], ['Pack'], ['Price']];
  const list = (y, rows) => [
    ...xs.slice(1).map((x, index) => ['b', xs[index], y - 16, x - xs[index], 20, 0.85]), ...names.flatMap((lines, index) => lines.map((text, at) => ['t', xs[index] + 2, y - (lines.length - 1 - at) * 7, text, 6])),
    ...rows.flatMap(([code, text, pack, price], index) => [...line(y + 13 + index * 13, [42, 120, 332, 402], [code, text, pack, price]), ['l', 40, y + 17 + index * 13, 460, y + 17 + index * 13]])
  ];
  const tables = await read([
    ...list(120, [['1039946', '25-25-25 47.5 47.5 47.5 19.2 19.2', '20', '15.62']]),
    ...list(300, [['1046390', '40-40-40 67.6 67.5 67.6 28.6 28.5', '72', '35.64'], ['1046391', '50-50-50 72.6 72.5 72.6 33.2 33.1', '28', '60.48']])
  ]);
  const head = ['Item', 'name', 'l1 mm', 'l2 mm', 'l3 mm', 'z1 mm', 'z2 mm', 'Pack', 'Price'];
  assert.ok(tables.length && tables.every(table => table.columns.join() === head.join()));
  assert.deepEqual(tables.flatMap(cells), [
    ['1039946', '25-25-25', '47.5', '47.5', '47.5', '19.2', '19.2', '20', '15.62'],
    ['1046390', '40-40-40', '67.6', '67.5', '67.6', '28.6', '28.5', '72', '35.64'], ['1046391', '50-50-50', '72.6', '72.5', '72.6', '33.2', '33.1', '28', '60.48']
  ]);
});

test('goes on with a border that is drawn between two names only', async () => {
  // The model ends at the border, and the description starts there.
  const part = (y, title, models) => [
    ['t', 251.5, y, title, 8, true], ['t', 251.5, y + 14, '2 frames, black or white'], ['t', 251.5, y + 24, 'Power supply with a driver'], ['t', 251.5, y + 34, 'Weight 18 lbs'],
    ...models.flatMap(([model, text, price], index) => [['t', 251.5 - 2.2 - model.length * 4.448, y + 52 + index * 16, `${model} ${text}`], ['r', 480, y + 52 + index * 16, price]])
  ];
  const [table] = await read([
    ...[100, 122, 222, 322].map(y => ['l', 50, y, 490, y]), ...[50, 420, 490].map(x => ['l', x, 100, x, 322]), ['l', 250, 100, 250, 122], ...line(114, [130, 300, 435], ['MODEL', 'DESCRIPTION', 'PRICE']),
    ...part(134, 'Duo', [['410021', 'White light, 75 watt', '5661'], ['410022', 'Color light, 75 watt', '5856']]), ...part(234, 'Trio', [['410031', 'White light, 90 watt', '6566'], ['410032', 'Color light, 90 watt', '6757']])
  ]);
  assert.deepEqual(table.columns.slice(0, 3), ['MODEL', 'DESCRIPTION', 'PRICE']);
  assert.deepEqual(cells(table).filter(row => row[2]).map(row => row.slice(0, 3)), [['410021', 'White light, 75 watt', '5661'], ['410022', 'Color light, 75 watt', '5856'], ['410031', 'White light, 90 watt', '6566'], ['410032', 'Color light, 90 watt', '6757']]);
});

test('goes on with a list under a title that has a second text at the other side', async () => {
  const xs = [50, 130, 370, 430, 470, 535], row = (y, [code, color, size, count, price]) => line(y, xs, [code, color, size, count, '$', price]);
  const title = (y, text, group) => [['t', 50, y, text, 10, true], ...(group ? [['t', 515, y, group, 10, true]] : [])];
  const upper = [['TA333', 'Grey', '35 lb. Bag', '1', '347.88'], ['TA334', 'White', '35 lb. Bag', '1', '361.68'], ['TA345', 'Grey', '50 lb. Bag', '1', '27.40'], ['TA346', 'White', '50 lb. Bag', '1', '44.89']];
  const lower = [['TA395', 'Grey', '25 lb. Bag', '1', '44.15'], ['TA396', 'White', '25 lb. Bag', '1', '61.78'], ['TA355', 'White', '25 lb. Bag', '1', '37.97'], ['TA354', 'Grey', '25 lb. Bag', '1', '33.91']];
  const tables = await read([
    ...title(94, 'Mortars', 'PG: C76'), ...line(105, [50, 380, 410, 535], ['CODE', 'SIZE', 'UNITS', 'PRICE'], 7),
    ...upper.flatMap((cells, index) => row(120 + index * 11, cells)), ...title(200, 'Tile mortars and mastics'),
    ...title(213, 'Quick mortar that sets in a short time, for tiles', 'PG: C88'), ...lower.slice(0, 2).flatMap((cells, index) => row(225 + index * 11, cells)),
    // The title of a group stands as close to the first row as the rows stand to each other.
    ...title(259, 'Light mortars', 'PG: C76'), ['t', 50, 271, 'A light mortar with latex, thin set 354', 10, true], ...row(282, lower[2]), ['t', 50, 294, 'Special order', 11, true], ...row(305, lower[3])
  ]);
  assert.equal(tables.length, 1);
  assert.deepEqual([0, 2, 3, 4].map(index => tables[0].columns[index]), ['CODE', 'SIZE', 'UNITS', 'PRICE']);
  assert.deepEqual(cells(tables[0]).filter(row => row[2]).map(row => row.slice(0, 5)), [...upper, ...lower].map(([code, color, size, count, price]) => [code, color, size, count, `$ ${price}`]));
});

test('leaves a picture and a box with a title out of the names of the table under them', async () => {
  const xs = [100, 200, 290, 350, 420, 490], names = ['Product', 'Type', 'Item', 'Case', 'Price'], ys = [200, 218, 240, 262, 284];
  const rows = [['Breakfast blend', 'Single', '12500', '6 boxes', '39.00'], ['French roast', 'Single', '12501', '6 boxes', '39.50'], ['Evening blend', 'Single', '12502', '6 boxes', '41.00']];
  const [table] = await read([
    ...ruled(xs, ys), ...ruled([118, 180], [130, 198]), ...ruled([197, 487], [140, 198]), ['t', 205, 156, 'Single cups', 14, true], ['t', 205, 172, 'For those who want a cup that can be used again.'], ['t', 205, 184, 'A good choice for the office or at home.'],
    ...line(212, xs.map(x => x + 5), names), ...rows.flatMap((row, index) => line(232 + index * 22, xs.map(x => x + 5), row))
  ]);
  assert.deepEqual(table.columns.slice(0, 5), names);
  assert.deepEqual(cells(table).filter(row => row[4]).map(row => row.slice(0, 5)), rows);
});

test('keeps the cells after an uncolored cell in their shaded row', async () => {
  const xs = [50, 110, 290, 460, 520], shade = (y, columns) => columns.map(index => ['b', xs[index], y - 12, xs[index + 1] - xs[index] - 1, 18, 0.85]);
  const rows = [['KC 1', 'Sample, one time', '', '28.75'], ['KC 2', 'Sample, two hours', 'EN 5667-6', '37.25'], ['KC 3', 'Sample, one day', '', '50.45'], ['KC 4', 'Conductivity', 'SM 2510-B', '6.30'], ['KC 5', 'Temperature', 'SM 2550-B', '6.30'], ['KC 6', 'Total solids', 'SM 2540-B', '11.00'], ['KC 7', 'Total phosphor', 'SM 4500-P, SM 3030', '32.50']];
  const [table, ...others] = await read([
    ['b', 50, 82, 469, 18, 0.4], ['t', 55, 94, 'Water', 8, true], ...rows.flatMap((_, index) => index % 2 ? shade(112 + index * 18, index === 1 ? [0, 1, 3] : [0, 1, 2, 3]) : []), ...rows.slice(0, -1).flatMap((row, index) => line(112 + index * 18, xs.map(x => x + 5), row)),
    // The last row has no shade, a cell of two lines, and a note close under it.
    ...line(220, xs.map(x => x + 5), ['KC 7', 'Total phosphor', '', '32.50']), ['t', 295, 216, 'SM 4500-P,'], ['t', 295, 224, 'SM 3030'], ['l', 50, 226.5, 520, 226.5], ['t', 55, 233, 'The prices do not hold the tax.', 8, true], ['t', 55, 241, 'The tax is added to the bill at the end.', 8, true]
  ]);
  assert.equal(others.length, 0);
  // The cell without a color covers three rows.
  assert.deepEqual(cells(table).filter(row => row[3]).map(row => row.slice(0, 4)), rows.map((row, index) => index < 3 ? [row[0], row[1], 'EN 5667-6', row[3]] : row));
});

test('joins the two lines of a record if the code is in the first one and the price in the second one', async () => {
  const xs = [57, 164], row = (y, code, name, price) => [...line(y, xs, [code, name], 8.5), ...(price ? [['r', 540, y, price, 8.5]] : [])];
  const [table] = await read([
    ...row(100, 'S-RF', 'Rheuma factor', '46.70'), ...row(113, 'F-SalmVi', 'Salmonella, culture', '49.10'), ...row(126, 'S-CCPAb', 'Peptide, antibodies', '63.60'), ...row(139, 'P-TSH', 'Thyrotropin', '77.30'), ...row(152, 'P-T4-V', 'Thyroxin, free', '89.80'), ...row(165, 'B-TVK', 'Full blood count', '82.90'),
    ['t', 57, 200, 'Packages for a health check', 12, true], ...row(219, 'Check 1'), ...row(232, '(no fasting)', 'Lipids, sugar, liver', '272.20'), ...row(245, 'Check 2', 'Lipids, sugar', '183.70'), ...row(258, 'Check 2b'), ...row(271, '(no fasting)', 'Lipids, liver', '212.70'),
    ['t', 57, 306, 'Pathology', 12, true], ...row(325, 'Ts-PAD-1', 'Tissue sample, a study of'), ...row(338, '', 'one to three pieces', '112.80'), ...row(351, 'Ts-PAD-3', 'Tissue sample, small', '171.00'), ...row(364, 'Pt-Papa', 'Smear', '84.30')
  ]);
  assert.deepEqual(cells(table).filter(row => row[2]).map(row => row.slice(0, 3)).slice(6), [
    ['Check 1 (no fasting)', 'Lipids, sugar, liver', '272.20'], ['Check 2', 'Lipids, sugar', '183.70'], ['Check 2b (no fasting)', 'Lipids, liver', '212.70'],
    ['Ts-PAD-1', 'Tissue sample, a study of one to three pieces', '112.80'], ['Ts-PAD-3', 'Tissue sample, small', '171.00'], ['Pt-Papa', 'Smear', '84.30']
  ]);
});

test('puts the label of a group before each name, also if the last group has one column', async () => {
  const xs = [40, 130, 200, 270, 340, 410, 480], names = ['', 'Stone', 'Clay', 'Metal', 'Oak', 'Cotton'], rows = [['Tools', '22.00', '-', '21.00', '148.00', '270.00'], ['Pots', '20.00', '22.50', '21.50', '70.00', '187.00'], ['Covers', '-', '-', '-', '87.00', '195.00']];
  const [table] = await read([
    ...[100, 180, 200, 220, 240].map(y => ['l', 40, y, 480, y]), ['l', 130, 125, 480, 125], ...[40, 130, 270, 410, 480].map(x => ['l', x, 100, x, 240]), ...[200, 340].map(x => ['l', x, 125, x, 240]),
    ['t', 160, 116, 'ONE (95%)', 8, true], ['t', 300, 116, 'MOST (>50%)', 8, true], ['t', 416, 116, 'MOST (>50%)', 8, true], ...line(155, xs.map(x => x + 6), names), ...rows.flatMap((row, index) => line(194 + index * 20, xs.map(x => x + 6), row))
  ]);
  assert.deepEqual(table.columns, ['Column 1', 'ONE (95%) Stone', 'ONE (95%) Clay', 'MOST (>50%) Metal', 'MOST (>50%) Oak', 'MOST (>50%) Cotton']);
  assert.deepEqual(cells(table), rows);
});

test('starts a new table where other names stand under a title in the middle of a drawn list', async () => {
  const bar = (y, text) => [['b', 50, y, 450, 20, 0.6], ['t', 230, y + 13, text]];
  const upper = [['140', '270', 'Sand', '13385', '16999'], ['140', '270', 'White', '12598', '15999'], ['140', '420', 'Sand', '21259', '26999']], lower = [['Sheet clip (6 per set)', '1023', '1299'], ['Hook for a sheet (30 per set)', '3621', '4599'], ['Wire rope with a cord', '26771', '33999']];
  const xs = [50, 140, 230, 320, 410, 500], wide = [50, 320, 410, 500];
  const tables = await read([
    ...bar(100, 'Sheets'), ...ruled(xs, [120, 145, 165, 185, 205]), ...line(136, xs.map(x => x + 6), ['Width', 'Length', 'Color', 'Net / piece', 'Gross / piece']), ...upper.flatMap((row, index) => line(159 + index * 20, xs.map(x => x + 6), row)),
    ...bar(205, 'Parts'), ...ruled(wide, [225, 250, 270, 290, 310]), ...line(241, [175, 326, 416], ['Name', 'Net / set', 'Gross / set']), ...lower.flatMap((row, index) => line(264 + index * 20, wide.map(x => x + 6), row))
  ]);
  assert.deepEqual(tables.map(table => table.columns), [['Width', 'Length', 'Color', 'Net / piece', 'Gross / piece'], ['Name', 'Net / set', 'Gross / set']]);
  assert.deepEqual(tables.map(cells), [upper, lower]);
});

test('starts a new table at names with a column more, also if a title stands over the first row', async () => {
  const xs = [50, 130, 260, 350, 430, 500], bar = (y, text) => [['b', 50, y, 450, 18, 0.5], ['t', 55, y + 12, text, 10]];
  const shades = (y, at) => at.slice(1).map((x, index) => ['b', at[index], y - 13, x - at[index] - 1, 18, 0.9]);
  const list = (y, at, names, rows) => [...shades(y, at), ...line(y, at.map(x => x + 5), names), ...rows.flatMap((row, index) => [...shades(y + 18 + index * 18, at), ...line(y + 18 + index * 18, at.map(x => x + 5), row)])];
  const first = [['FP 100', 'Box 100', '0925920', '38,00'], ['FP 160', 'Box 160', '0925921', '43,70'], ['FP 250', 'Box 250', '0925922', '47,60']], second = [['CP-1M', '-', 'One phase, 15 kW', '0234360', '141,00'], ['CP-1T', '4271700', 'Three phases, 50 kW', '0276230', '400,00'], ['CP-1B', '-', 'Three phases, 90 kW', '0276242', '390,00']];
  const tables = await read([
    // The two lists have the same frame.
    ['l', 50, 100, 50, 318], ['l', 500, 100, 500, 318], ['l', 50, 190, 500, 190],
    ...bar(100, 'Brackets'), ...list(131, [50, 130, 350, 430, 500], ['Name', 'For the box', 'Code', 'Price'], first),
    ...bar(210, 'Meters'), ...list(241, xs, ['Name', 'No. IB', 'Supply', 'Code', 'Price'], []), ['l', 50, 264, 500, 264], ['t', 55, 258, 'Direct', 10], ...second.flatMap((row, index) => [...shades(277 + index * 18, xs), ...line(277 + index * 18, xs.map(x => x + 5), row)])
  ]);
  const at = tables.at(-1).columns;
  assert.deepEqual(at.slice(0, 5), ['Name', 'No. IB', 'Supply', 'Code', 'Price']);
  assert.deepEqual(cells(tables.at(-1)).filter(row => row[3]).map(row => row.slice(0, 5)), second);
  assert.ok(first.every(row => tables.some(table => cells(table).some(cells => cells.filter(Boolean).slice(0, 4).join() === row.join()))));
});

test('writes the marks of a font for symbols as signs that can be read', async () => {
  const xs = [50, 220, 290, 360, 420], rows = [['Tank 80', true, false, '199.00'], ['Tank 100', false, true, '215.00'], ['Tank 125', true, true, '278.00']];
  const [table] = await read([
    ...ruled(xs, [100, 120, 160, 200, 240]), ...line(114, xs.map(x => x + 5), ['Name', 'Top', 'Side', 'Price']),
    ...rows.flatMap(([name, top, side, price], index) => {
      const y = 134 + index * 40;
      return [['t', 55, y, name, 8, true], ['t', 55, y + 16, 'W', 6, 3], ['t', 64, y + 16, 'Steel, 2 mm'], ...(top ? [['t', 250, y, 'n', 10, 4]] : []), ...(side ? [['t', 320, y, 'n', 10, 4]] : []), ['t', 365, y, price]];
    })
  ]);
  assert.deepEqual(cells(table), rows.map(([name, top, side, price]) => [`${name} • Steel, 2 mm`, top ? '■' : '', side ? '■' : '', price]));
});

test('divides the first row beside a merged cell with a value', async () => {
  const xs = [50, 130, 210, 270, 330, 400, 470], rows = [['Tank 200', '9.020016', 'upper', '24 kW', '670 l/h', '330000'], ['Tank 300', '9.020020', 'upper', '26 kW', '690 l/h', '465000'], ['Tank 500', '9.020008', 'upper', '40 kW', '970 l/h', '682000']];
  const [table] = await read([
    ...[100, 130, 160, 190, 220].map(y => ['l', 50, y, 470, y]), ...[145, 175, 205].map(y => ['l', 210, y, 400, y]), ...xs.map(x => ['l', x, 100, x, 220]), ...line(118, xs.map(x => x + 5), ['Name', 'Code', 'Coil', 'Power', 'Flow', 'Price']),
    ...rows.flatMap(([name, code, coil, power, flow, price], index) => [...line(148 + index * 30, xs.map(x => x + 5), [name, code, '', '', '', price]), ...line(140 + index * 30, xs.map(x => x + 5), ['', '', coil, power, flow]), ...line(155 + index * 30, xs.map(x => x + 5), ['', '', 'lower', '35 kW', '860 l/h'])])
  ]);
  assert.deepEqual(cells(table), rows.flatMap(row => [row, [row[0], row[1], 'lower', '35 kW', '860 l/h', row[5]]]));
});

test('leaves a small note over the last name, and a mark at the side of the table, out of the cells', async () => {
  const xs = [50, 130, 300, 370, 440], names = ['Code', 'Name', 'Pack', 'Price'], rows = [['CW20', 'Strap, olive', '30', '42.84'], ['CW25', 'Strap, olive', '30', '55.02'], ['CW30', 'Strap, khaki', '20', '33.60'], ['CW35', 'Strap, green', '20', '27.72'], ['CW40', 'Strap, blue', '10', '29.40']];
  const [first] = await read([
    ['r', 440, 88, '', 5], ['t', 395, 88, 'Without the tax', 5.5], ...line(101, [50, 130, 300, 370], ['', '', 'Pack', 'Price']), ...line(111, [50, 130, 300, 370], ['Code', 'Name', '(pcs)', '(carton)']),
    ...[116, 132, 148, 164, 180, 196].map(y => ['l', 50, y, 440, y]), ...rows.flatMap((row, index) => [...line(125 + index * 16, xs, row, 8)]), ['t', 130, 131, '20 mm', 6]
  ]);
  assert.deepEqual(first.columns, ['Code', 'Name', 'Pack (pcs)', 'Price (carton)']);
  const [second] = await read([
    ...ruled(xs, [100, 120, 140, 160, 180, 200, 220]), ...line(114, xs.map(x => x + 5), names), ...rows.flatMap((row, index) => line(134 + index * 20, xs.map(x => x + 5), row)), ['t', 39, 153, 'NEW', 6, true], ['t', 39, 193, 'NEW', 6, true]
  ]);
  assert.deepEqual(cells(second), rows);
});

test('keeps a raised currency sign in the row over a shaded row', async () => {
  const xs = [50, 150, 240, 330, 420], names = ['CODE', 'POWER', 'DEALER', 'RETAIL'], shade = y => xs.slice(1).map((x, index) => ['b', xs[index], y, x - xs[index] - 1, 14, 0.9]);
  const row = (y, [code, power, ...prices]) => [...line(y, [55, 155], [code, power], 7.5), ...prices.flatMap((price, index) => [['t', 245 + index * 90, y - 1.2, '$', 5.5], ['t', 248.4 + index * 90, y, price, 8]])];
  const [table] = await read([
    ...xs.slice(1).map((x, index) => ['b', xs[index], 100, x - xs[index] + (index === 3 ? 3 : -1), 20, 0.8]), ...line(114, xs.map(x => x + 5), names, 6), ...row(129, ['LT18', '2 W', '994', '1,093']), ...shade(128.2), ...row(139, ['LT40', '3 W', '1,206', '1,327'])
  ]);
  assert.deepEqual(cells(table).map(row => row.slice(0, 4)), [['LT18', '2 W', '$994', '$1,093'], ['LT40', '3 W', '$1,206', '$1,327']]);
});

test('keeps the first cell of a wide list between two narrow lists', async () => {
  const list = (y, x0, rows) => rows.flatMap((row, index) => [...line(y + index * 11, [x0, x0 + 90, x0 + 130, x0 + 175, x0 + 270], row), ['l', x0 - 3, y - 8 + index * 11, x0 + 300, y - 8 + index * 11]]);
  const narrow = ['0.5', '0.75', '1', '1.25', '1.5'].map((size, index) => [size, '10', '60', `8180 M0${index}`, `${index + 6}.93`]), wide = ['1/2 x 3/8', '3/4 x 1/2', '1 x 1/2', '1 x 3/4', '1 1/4 x 1', '1 1/2 x 1', '2 x 1'].map((size, index) => [size, '5', '90', `8240 M0${index}`, `${index + 11}.63`]);
  const names = ['Size', 'Bag', 'Box', 'Code', 'Each'];
  const tables = await read([['t', 100, 80, 'Cross', 12, true], ...list(110, 130, [names, ...narrow]), ['t', 100, 280, 'Coupling', 12, true], ...list(310, 100, [names, ...wide.map(([size, ...rest]) => [size.startsWith('2') ? '' : size, ...rest])]), ['t', 100, 376 + 11, '2'], ['t', 108.5, 376 + 11, 'x 1'], ['t', 100, 480, 'Elbow', 12, true], ...list(510, 130, [names, ...narrow])]);
  const rows = tables.flatMap(cells);
  for (const row of wide) assert.ok(rows.some(other => other.slice(0, 5).join() === row.join()), row.join());
});

test('goes on with the borders of shaded names through rows with a line below each of them', async () => {
  const xs = [30, 90, 300, 370, 460, 490, 545], names = ['Picture', 'Name', 'Code', 'Barcode', 'Unit', 'Price'], shade = (x, y, width, height) => ['b', x, y, width, height, 0.85];
  const record = (y, [text, more, code, bar, price]) => [...line(y, [32 + 60, 92, 305, 374, 464, 496].slice(1), [text, code, bar, 'PC', price]), ['t', 92, y + 12, more]];
  const rows = [['Mixer for a sink with a', 'round spout, QU60', '306030032', '5603480064743', '221.00'], ['Mixer for a sink with a long and', 'straight spout, QU61', '306030034', '5603480083188', '216.66'], ['Mixer for a bath,', 'ES40', '306040001', '5603480064750', '342.13'], ['Mixer for a shower,', 'ES30', '306040010', '5603480064767', '322.17']];
  const pair = [['Mixer for a basin, high spout of', '220 mm, ES50', '306040018', '5603480064798', '354.12'], ['Mixer for a basin, high spout of', '120 mm, ES51', '306040019', '5603480064804', '297.20']];
  const tables = await read([
    ...xs.slice(1).map((x, index) => ['b', xs[index], 80, x - xs[index] - 1.5, 24, 0.4]), ...line(95, xs.map(x => x + 6), names),
    // The cells of the first row are shaded, each down to the end of its own text.
    shade(90, 106, 208, 26), shade(300, 106, 70, 14), shade(460, 106, 30, 14), shade(490, 106, 55, 14),
    ...rows.flatMap((row, index) => [...record(115 + index * 62, row), ['b', 30, 156 + index * 62, 515, 2.5, 0.4]]), ...record(115 + 4 * 62, pair[0]), ...record(139 + 4 * 62, pair[1]), ['b', 30, 156 + 4 * 62, 515, 2.5, 0.4]
  ]);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].columns, names);
  assert.deepEqual(cells(tables[0]), [...rows, ...pair].map(([text, more, code, bar, price]) => ['', `${text} ${more}`, code, bar, 'PC', price]));
});

test('leaves out names in two rows that come again over the next part of the list', async () => {
  const xs = [40, 130, 200, 270, 340], names = ['', 'Stone', 'Clay', 'Metal'];
  const part = (y, rows) => [
    ...[0, 50, 70, 90].map(at => ['l', 40, y + at, 340, y + at]), ['l', 130, y + 25, 340, y + 25], ...[40, 130, 270, 340].map(x => ['l', x, y, x, y + 90]), ['l', 200, y + 25, 200, y + 90],
    ['t', 165, y + 16, 'ONE PART', 8, true], ['t', 282, y + 16, 'ONE PART', 8, true], ...line(y + 40, xs.map(x => x + 6), names), ...rows.flatMap((row, index) => line(y + 64 + index * 20, xs.map(x => x + 6), row))
  ];
  const upper = [['1 kg', '0.01', '0.03', '0.04'], ['2 kg', '0.02', '0.05', '0.07']], lower = [['1 kg', '0.11', '0.13', '0.14'], ['2 kg', '0.12', '0.15', '0.17']];
  const tables = await read([...part(100, upper), ['t', 60, 215, 'Pots', 12, true], ...part(230, lower)]);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].columns.slice(0, 4), ['Column 1', 'ONE PART Stone', 'ONE PART Clay', 'ONE PART Metal']);
  assert.deepEqual(cells(tables[0]).map(row => row.slice(0, 4)), [...upper, ['Pots', '', '', ''], ...lower]);
});

test('keeps the outer borders of the first part of a list for the parts under it', async () => {
  const xs = [40, 110, 160, 370, 430, 480], shade = (x, y, width, height) => ['b', x, y, width, height, 0.88];
  const part = (y, rows) => [...[[110, 50], [160, 210]].map(([x, width]) => shade(x, y, width - 1, rows.length * 16)), ...rows.slice(1).map((_, index) => ['l', 110, y + 16 + index * 16, 370, y + 16 + index * 16]), ...rows.flatMap((row, index) => line(y + 12 + index * 16, xs.map(x => x + 6), row))];
  const parts = ['Bend', 'Joint', 'Tee'].map((name, part) => [1, 2, 3].map(size => [`${name[0]}-${size}00`, `G${size}0`, `${name} ${size}00 mm`, `${part + 1}${size},95`, `${size * 5}pc`]));
  const tables = await read([...xs.slice(1).map((x, index) => ['b', xs[index], 84, x - xs[index] - 1, 15, 0.7]), ...line(95, xs.map(x => x + 6), ['Ref.', 'Family', 'Article', 'Price', 'Pack']), ...ruled(xs, [100, 116, 132, 148]), ...parts[0].flatMap((row, index) => line(112 + index * 16, xs.map(x => x + 6), row)), ...part(160, parts[1]), ...part(220, parts[2])]);
  assert.deepEqual(tables.flatMap(cells).filter(row => row[3]), parts.flat());
});

test('keeps a size with a dash in one cell', async () => {
  const xs = [50, 90, 260, 330, 400], sizes = [['251', '400'], ['401', '500'], ['501', '630'], ['631', '800'], ['801', '999'], ['1000', '1250']];
  const [size] = await read([
    ...ruled(xs, Array.from({ length: 8 }, (_, index) => 100 + index * 16)), ...line(112, [95, 265, 335], ['Size around the duct', 'Basic', 'Total']),
    ...sizes.flatMap(([from, to], index) => [...line(128 + index * 16, [55, 95, 125, 142, 172, 265, 335], ['2', from, '-', to, 'mm Damper', `${index + 39},03`, `${index + 47},24`])])
  ]);
  assert.deepEqual(cells(size).map(row => row[1]), sizes.map(([from, to]) => `${from} - ${to} mm Damper`));
});

test('joins the label of a group with the names under it', async () => {
  const columns = [40, 100, 160, 220, 280, 340], ys = [100, 118, 136, 152, 168, 184];
  const [group] = await read([
    ...ys.map((y, index) => ['l', index === 1 ? 100 : 40, y, 340, y]), ...columns.map(x => ['l', x, [160, 280].includes(x) ? 107.5 : 100, x, 184]),
    ['t', 46, 121, 'Symbol'], ['t', 151, 107, 'Zinc', 7], ['t', 268, 107, 'Copper', 7], ...line(130, [106, 166, 226, 286], ['net', 'gross', 'net', 'gross']),
    ...[['A-10', '5,80', '7,00', '9,80', '11,90'], ['A-20', '6,00', '7,30', '9,90', '12,00'], ['A-30', '6,40', '7,70', '9,95', '12,10']].flatMap((row, index) => line(148 + index * 16, columns.map(x => x + 6), row))
  ]);
  assert.deepEqual(group.columns, ['Symbol', 'Zinc net', 'Zinc gross', 'Copper net', 'Copper gross']);
});

test('keeps a name over an empty column', async () => {
  const [empty] = await read([
    ...line(100, [40, 68, 120, 300, 380], ['Item', '*', 'Description', 'Model', 'Price']),
    ...[['61046', 'Chrome', 'AB35', '$223.02'], ['Tubes of standard length with a turned end'], ['61125', 'Chrome', 'AB17', '$262.96'], ['Tubes of standard length with a straight end'], ['61130', 'White', 'AB19', '$269.10'], ['61140', 'Black', 'AB21', '$271.40']]
      .flatMap((row, index) => line(116 + index * 14, row.length === 1 ? [40] : [40, 120, 300, 380], row))
  ]);
  assert.deepEqual(empty.columns.slice(0, 5), ['Item', '*', 'Description', 'Model', 'Price']);
});

test('starts a new section at a title of five lines, and ends the section at a long text that is not a title', async () => {
  const xs = [50, 140, 230, 320, 420], names = ['Size', 'Code', 'Carton', 'Pallet', 'Price'];
  const rows = (first, count) => Array.from({ length: count }, (_, index) => [`${index + 1} in`, `0${first + index}`, '25', '720', `${first - 3200 + index}.50`]);
  const page = long => read([
    ...line(80, xs, names, 9), ['t', 50, 100, 'Part No. 108 Flush Bushing', 10, true], ...rows(3271, 3).flatMap((row, index) => line(116 + index * 13, xs, row)),
    ...long.map((text, index) => ['t', 50, 168 + index * 12, text, 10, true]), ...rows(3285, 4).flatMap((row, index) => line(232 + index * 13, xs, row)),
    ['t', 50, 298, 'Part No. 110 Cleanout Plug', 10, true], ...rows(3391, 3).flatMap((row, index) => line(314 + index * 13, xs, row))
  ]);
  const sectionOf = (table, code) => { const at = table.columns.indexOf('Section'); return table.rows.find(row => row.cells[1] === code).cells[at]; };
  const title = ['Part No. 109 Male Adapter', '(will not accept a tail piece with a', 'ferrule of any other brand or size)', '(spigot by thread, for cold water,', 'gray, with a short collar)'];
  const [named] = await page(title);
  assert.equal(sectionOf(named, '03271'), 'Part No. 108 Flush Bushing');
  assert.equal(sectionOf(named, '03285'), title.join(' '));
  assert.equal(sectionOf(named, '03391'), 'Part No. 110 Cleanout Plug');
  // A title with a sentence in it starts with the same words as the other titles.
  const advice = ['Part No. 109 Male Adapter', '(will not accept a tail piece).', 'Octagon shoulders for a tight fit with', 'all tools of the usual kind.', 'Thread by spigot'];
  const [series] = await page(advice);
  assert.equal(sectionOf(series, '03285'), advice.join(' '));
  assert.equal(sectionOf(series, '03391'), 'Part No. 110 Cleanout Plug');
  const [ended] = await page(['The adapters below fit pipes of both kinds', 'and are sold by the piece. Ask the office', 'for the date of the next delivery before you', 'order more than one pallet, and tell us the', 'place where the truck can stop']);
  assert.notEqual(sectionOf(ended, '03285'), 'Part No. 108 Flush Bushing');
  if (!sectionOf(ended, '03285')) assert.match(ended.notes.join(' '), /rows below it have no section/);
});

test('does not take a note under a list for the title of the list beside it', async () => {
  const names = ['Size', 'Code', 'Price'], left = [50, 120, 200], right = [330, 400, 480];
  const row = (index, first) => [`${index + 1} in`, String(first + index), `${10 + index}.50`];
  const marks = [
    ...line(80, left, names, 9), ...line(80, right, names, 9),
    ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].flatMap(index => [...(index < 9 ? line(96 + index * 13, left, row(index, 4100)) : []), ...(index === 5 || index === 9 ? [] : line(96 + index * 13, right, row(index, 5100)))]),
    ['t', 330, 161, 'Couplings', 10, true], ['t', 330, 213, 'Tees', 10, true], ['t', 50, 214, 'Sizes are those of the thread', 9]
  ];
  // With and without a line under each row.
  const drawn = [46, 326].flatMap(x => Array.from({ length: 14 }, (_, index) => ['l', x, 71 + index * 13, x + 200, 71 + index * 13]));
  for (const extra of [[], drawn]) {
    const [table] = await read([...marks, ...extra]);
    const at = table.columns.indexOf('Section'), sectionOf = code => table.rows.find(cells => cells.cells[1] === code).cells[at];
    assert.ok(!sectionOf('4105'));
    assert.ok(!sectionOf('5100'));
    assert.equal(sectionOf('5106'), 'Couplings');
    assert.equal(sectionOf('5110'), 'Tees');
  }
});
