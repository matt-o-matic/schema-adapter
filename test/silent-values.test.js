import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { buildTables } from '../dist/tables.js';
import { readText } from '../dist/convert/charset.js';
import { profileTable } from '../dist/profile.js';
import { table } from './helpers.js';

const column = (name, type = 'string', more = {}) => ({ name, type, ...more });
const answer = (target, source, more = {}) => ({ target, why: 'ok', op: source ? 'text' : 'skip', source, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 0.95, ...more });
const says = (...fields) => ({ name: 'test', complete: async () => ({ output: { fields } }) });
const many = (count, make) => Array.from({ length: count }, (_, index) => make(index));
/** Reads the only number column with the local rules: the status, and the value of each row. */
async function read(target, label, values, others = {}) {
  const schema = { name: 'items', columns: [column('name'), target] };
  const source = table(['Name', label, ...Object.keys(others)], values.map((value, index) => [`Lamp ${'abcdefgh'[index]}`, value, ...Object.values(others).map(list => list[index % list.length])]));
  const mapping = await suggestMapping({ schema, table: source });
  assert.equal(mapping.fields[target.name].source, label);
  const approved = approveMapping({ schema, table: source, mapping, reviewed: ['name', target.name] });
  const { rows } = await applyMapping({ schema, table: source, approved });
  return [mapping.fields[target.name].status, ...rows.map(row => row[target.name])];
}

test('a number with exactly three digits behind its only mark goes to a person, and the file decides how it is read', async () => {
  const price = column('price', 'number'), weight = column('weight', 'number'), stock = column('stock', 'integer');
  // An amount of money has no three decimals, also if a code in the file looks like a number with a point.
  assert.deepEqual(await read(price, 'Price', ['$8.099', '$12.990', '$999']), ['review', 8099, 12990, 999]);
  assert.deepEqual(await read(price, 'Price', ['8.099', '12.990'], { Code: ['4742030.0', '4743503.0'] }), ['review', 8099, 12990]);
  assert.deepEqual(await read(stock, 'Stock', ['1.250', '3.000', '75']), ['review', 1250, 3000, 75]);
  // Other amounts of the same file have a decimal point.
  assert.deepEqual(await read(price, 'Price', ['3.899', '4.129'], { 'Old price': ['4.50', '3.75'] }), ['review', 3.899, 4.129]);
  // A weight can have three decimals.
  assert.deepEqual(await read(weight, 'Weight', ['1.250', '2.125']), ['review', 1.25, 2.125]);
  assert.deepEqual(await read(weight, 'Weight', ['1.250', '2.125'], { Length: ['12,5', '7,25'] }), ['review', 1250, 2125]);
  // A comma is the usual mark of the thousands, and a decimal point elsewhere in the file proves it.
  assert.deepEqual(await read(price, 'Price', ['1,250', '900']), ['review', 1250, 900]);
  assert.deepEqual(await read(price, 'Price', ['1,250', '900'], { Weight: ['2.5', '3.75'] }), ['ok', 1250, 900]);
  // The column itself proves the mark.
  assert.deepEqual(await read(price, 'Price', ['12.990', '1.250.000']), ['ok', 12990, 1250000]);
  assert.deepEqual(await read(price, 'Price', ['8.099', '8.50']), ['ok', 8.099, 8.5]);
  assert.deepEqual(await read(weight, 'Weight', ['1.250', '0.750']), ['ok', 1.25, 0.75]);
});

test('an approved mapping does not read 8.099 in a later file if nobody said what the point is', async () => {
  const schema = { name: 'items', columns: [column('name'), column('price', 'number')] };
  const list = (...prices) => table(['Name', 'Price'], prices.map((price, index) => [`Lamp ${'abcdefgh'[index]}`, price]));
  const approve = (source, field) => approveMapping({ schema, table: source, mapping: { fields: { name: { op: 'text', source: 'Name' }, price: { op: 'number', source: 'Price', ...field } } }, reviewed: ['name', 'price'] });
  const apply = async (source, approved) => { const { rows, quarantine } = await applyMapping({ schema, table: source, approved }); return [rows.map(row => row.price), quarantine.map(({ errors }) => errors[0])]; };
  // The first file proves the mark, so the mapping does not name it.
  const first = list('8.50', '12.99'), { fields } = await suggestMapping({ schema, table: first });
  assert.equal(fields.price.decimal, undefined);
  const later = list('8.099', '12.990', '999'), [rows, held] = await apply(later, approve(first));
  assert.deepEqual(rows, [999]);
  assert.deepEqual(held.map(({ column: name, value }) => [name, value]), [['price', '8.099'], ['price', '12.990']]);
  assert.match(held[0].reason, /set decimal/);
  // The column proves the mark, a person said it, or the cell of a spreadsheet holds a number.
  assert.deepEqual(await apply(list('8.099', '0.750'), approve(first)), [[8.099, 0.75], []]);
  assert.deepEqual(await apply(list('8.099', '1,250.5'), approve(first)), [[8.099, 1250.5], []]);
  assert.deepEqual(await apply(later, approve(first, { decimal: '.' })), [[8.099, 12.99, 999], []]);
  assert.deepEqual(await apply(later, approve(first, { decimal: ',' })), [[8099, 12990, 999], []]);
  assert.deepEqual(await apply(list(8.099, 12.125), approve(first)), [[8.099, 12.125], []]);
  assert.deepEqual(await apply(list('1,250', '900'), approve(first)), [[1250, 900], []]);
  // The parts of a sum are read in the same way.
  const parts = table(['Name', 'Net', 'Tax'], [['Lamp', '8.099', '1.50'], ['Desk', '750', '2.25']]);
  const sum = approveMapping({ schema, table: parts, mapping: { fields: { name: { op: 'text', source: 'Name' }, price: { op: 'sum', sources: ['Net', 'Tax'] } } }, reviewed: ['name', 'price'] });
  const { rows: sums, quarantine } = await applyMapping({ schema, table: parts, approved: sum });
  assert.deepEqual([sums.map(row => row.price), quarantine.map(({ row }) => row)], [[752.25], [2]]);
});

test('a line between the rows that is not written as the titles are goes to a person', async () => {
  const schema = { name: 'items', columns: [column('name'), column('category'), column('price', 'number')] };
  const statusOf = async list => {
    const provider = says(answer('name', 'c1'), answer('category', 'c4'), answer('price', 'c3', { op: 'number' }));
    return (await suggestMapping({ schema, table: list, provider })).fields.category.status;
  };
  const status = async (...titles) => {
    const rows = titles.flatMap((title, index) => [[title, null, null], [`Sheet ${index}`, 'white', 4.5 + index], [`Board ${index}`, 'grey', 7.25 + index], [`Tile ${index}`, 'blue', 2.25 + index]]);
    const { tables: [list] } = buildTables([{ kind: 'sheet', heading: 'List', sheet: 'List', rows: [['Name', 'Colour', 'Price'], ...rows] }]);
    assert.deepEqual([...new Set(list.rows.filter(row => !row.problem).map(row => row.cells[list.columns.indexOf('Section')]))], titles);
    return statusOf(list);
  };
  assert.equal(await status('PLASTIC SHEETS', 'BALSA AND WOOD', 'some of them are used', 'FOAM', 'ADHESIVES'), 'review');
  assert.equal(await status('PLASTIC SHEETS', 'BALSA AND WOOD', 'FOAM', 'ADHESIVES'), 'ok');
  assert.equal(await status('Plastic sheets', 'Balsa and wood', 'Foam', 'Adhesives'), 'ok');

  // A title that the reader took for a record, or set aside, leaves the rows below it with the title above, or with none.
  const records = many(24, index => [`Sheet ${index}`, 'white', 4.5 + index, index < 12 ? 'CLEANING' : 'PAPER']);
  const label = 'The row holds only one value, so it looks like a section label and not a record';
  const list = (row, problem, below) => { const made = table(['Name', 'Colour', 'Price', 'Section'], [...records.slice(0, 18), row, ...records.slice(18).map(cells => below === undefined ? cells : [...cells.slice(0, 3), below])], { sectionColumn: 'Section' }); if (problem) made.rows[18].problem = problem; return made; };
  assert.equal(await statusOf(list(['Sheet 40', 'white', 9.5, 'PAPER'])), 'ok');
  assert.equal(await status(...many(60, index => `GROUP ${String.fromCharCode(65 + index % 26)}${'AB'[index % 2]}${'CDE'[index % 3]}`)), 'ok');
  assert.equal(await statusOf(list(['ACCESSORIES', null, 'PER UNIT', 'PAPER'])), 'review');
  assert.equal(await statusOf(list(['Accessories', null, null, null], label, null)), 'review');
  assert.equal(await statusOf(list(['Accessories', null, null, null], label, 'Accessories')), 'ok');
});

/** The bytes of a text in a character set, from the decoder of Node. */
function encode(text, label) {
  const bytes = new Map(), decoder = new TextDecoder(label);
  for (let byte = 0; byte < 256; byte++) bytes.set(decoder.decode(Uint8Array.of(byte)), [byte]);
  if (/^(?:gb|big5|shift|euc)/.test(label)) for (let first = 0x81; first < 0xff; first++) for (let second = 0x40; second < 0xff; second++) {
    const sign = decoder.decode(Uint8Array.of(first, second));
    if (sign.length === 1 && sign !== '\ufffd' && !bytes.has(sign)) bytes.set(sign, [first, second]);
  }
  return Uint8Array.from([...text].flatMap(sign => bytes.get(sign) ?? assert.fail(`${label} has no ${sign}`)));
}
const listOf = names => `Code,Name,Price\n${names.map((name, index) => `A${index},${name},${index + 1}.50\n`).join('')}`;
const namesIn = async bytes => { const { tables: [list], warnings } = await readDocument({ bytes, fileName: 'list.csv' }); return [list.rows.map(row => row.cells[1]), warnings]; };

test('the words of a file show its character set, and a warning names the guess', async () => {
  const spanish = ['Banco Musculación', 'Máquina de remo', 'Bicicleta elíptica', '85 €'], russian = ['Молоко', 'Хлеб белый', 'Сахар', 'Масло сливочное', 'Кофе'];
  for (const [label, name, names] of [
    ['macintosh', 'Mac Roman', spanish], ['windows-1252', 'Windows-1252', spanish],
    ['windows-1252', 'Windows-1252', ['PIMENTON ESPAñOL', 'CASTAñAS', 'Men’s shirt', '“Blue” hat', '10µF ±10%', '5° tilt', 'foo—bar', '0.1” header']],
    ['macintosh', 'Mac Roman', ['Crème brûlée', 'Pâté de campagne', 'Bœuf haché', 'Gâteau']],
    ['windows-1250', 'Windows-1250', ['Mąka', 'Żółty ser', 'Jabłko', 'Świeży chleb']], ['windows-1250', 'Windows-1250', ['Mléko', 'Žluťoučký kůň', 'Příbor', 'Čaj']],
    ['windows-1254', 'Windows-1254', ['Şeker', 'Çay', 'Yoğurt', 'Balık', 'Süt']], ['windows-1257', 'Windows-1257', ['Šaukštas', 'Sūris', 'Kėdė', 'Ąžuolas']],
    ['windows-1251', 'Windows-1251', russian], ['koi8-r', 'KOI8-R', russian], ['ibm866', 'DOS 866', russian],
    ['windows-1253', 'Windows-1253', ['Γάλα', 'Ψωμί', 'Τυρί', 'Ζάχαρη']], ['windows-1255', 'Windows-1255', ['חלב', 'לחם', 'גבינה', 'סוכר']],
    ['gb18030', 'GB 18030', ['牛奶', '白面包', '咖啡', '木桌子']], ['big5', 'Big5', ['牛奶', '白麵包', '咖啡', '木桌子']],
    ['shift_jis', 'Shift JIS', ['牛乳', '食パン', 'チーズ', 'さとう']], ['euc-jp', 'EUC-JP', ['牛乳', '食パン', 'チーズ', 'さとう']], ['euc-kr', 'EUC-KR', ['우유', '치즈', '설탕', '나무 책상']]
  ]) {
    const [found, warnings] = await namesIn(encode(listOf(names), label));
    assert.deepEqual(found, names, name);
    assert.deepEqual(warnings, [`The file is not UTF-8, so it was read as ${name}. Check accented characters.`]);
  }
  // Old DOS programs, which the decoder of Node does not know.
  const dos = Buffer.from(listOf(['Metr*nomis', 'asim*trica', 'A*o']).replace('Metr*', 'Metr\xa2').replace('asim*', 'asim\x82').replace('A*o', 'A\xa4o'), 'latin1');
  assert.deepEqual((await namesIn(dos))[0], ['Metrónomis', 'asimétrica', 'Año']);
});

test('UTF-16 without its mark and UTF-8 with a damaged character are read', async () => {
  const text = listOf(['Milk', 'Crème brûlée', 'Молоко', '牛奶', 'Tea']), little = Buffer.from(text, 'utf16le');
  assert.deepEqual(readText(little), { text, warning: 'The file is not UTF-8, so it was read as UTF-16LE. Check accented characters.' });
  assert.equal(readText(Buffer.from(little).swap16()).text, text);
  const words = Array.from({ length: 12 }, (_, index) => `Crème ${index}`), damaged = Buffer.concat([Buffer.from(listOf(words)), Buffer.from('Z,Caf\xe9,1\n', 'latin1')]);
  const [found, warnings] = await namesIn(damaged);
  assert.deepEqual(found, [...words, 'Caf\ufffd']);
  assert.deepEqual(warnings, ['1 character is damaged in the file and show as \ufffd. The rest is UTF-8.']);
});

test('a CSV file in UTF-16 without its mark is accepted, and a file that is not text is refused', async () => {
  const bytes = Buffer.from('Name;Preis\nTür;12,50\nLeuchte;8,00\n', 'utf16le');
  const { tables: [list], warnings } = await readDocument({ bytes, fileName: 'list.csv' });
  assert.deepEqual([list.columns, list.rows.map(row => row.cells)], [['Name', 'Preis'], [['Tür', '12,50'], ['Leuchte', '8,00']]]);
  assert.match(warnings.join(), /UTF-16LE/);
  await assert.rejects(readDocument({ bytes: Uint8Array.from({ length: 400 }, (_, index) => index * 7 % 256), fileName: 'list.csv' }), { code: 'SIGNATURE_MISMATCH' });
});

test('codes with zeros in front are no reference designators', async () => {
  const looks = values => profileTable(table(['Code'], values.map(value => [value]))).at(0).looks;
  assert.ok(!looks(many(40, index => `C${String(index + 1).padStart(3, '0')}`)).includes('reference designators'));
  assert.ok(!looks(many(40, index => `${'CRUL'[index % 4]}${String(index + 1).padStart(3, '0')}`)).includes('reference designators'));
  assert.ok(looks(many(40, index => `${'CRUL'[index % 4]}${index + 1}`)).includes('reference designators'));
  assert.ok(looks(many(20, index => `R${String(index * 2 + 1).padStart(3, '0')}, R${String(index * 2 + 2).padStart(3, '0')}`)).includes('reference designators'));
});

test('a column of small numbers that come again and again is no code', async () => {
  const schema = { name: 'cellar', columns: [column('name'), column('code')] };
  const code = async (values, label = '#') => { const { code: sku } = (await suggestMapping({ schema, table: table(['Bottle', label], values.map((value, index) => [`Ale of the ${'abcdefghijklmnopqrstuvwxyz'[index]} street`, value])), provider: says(answer('name', 'c1'), answer('code', 'c2')) })).fields; return [sku.op, sku.status]; };
  assert.deepEqual(await code(many(24, index => [1, 1, 2, 1, 3][index % 5])), ['skip', 'review']);
  assert.equal((await code(many(24, index => 101 + index)))[0], 'text');
  assert.equal((await code(many(24, index => [1, 1, 2, 1, 3][index % 5]), 'Code'))[0], 'text');
});

test('the only price is the regular price, and the only column that says what the item is is the name', async () => {
  const prices = { name: 'shop', columns: [column('name'), column('price', 'number'), column('sale_price', 'number')] };
  const read = async label => { const { price, sale_price: sale } = (await suggestMapping({ schema: prices, table: table(['Item', label], many(12, index => [`Chair ${index}`, 20.5 + index])), provider: says(answer('name', 'c1'), answer('price', null), answer('sale_price', 'c2', { op: 'number' })) })).fields; return [price.source ?? null, price.status, sale.source ?? null]; };
  assert.deepEqual(await read('Unit price'), ['Unit price', 'review', null]);
  assert.deepEqual(await read('Sale price'), [null, 'review', 'Sale price']);

  const goods = { name: 'goods', columns: [column('sku'), column('name'), column('price', 'number')] };
  const name = async (label, make = index => `Board ${'abcdefghijkl'[index]}-${index % 3}`) => { const { sku, name: found } = (await suggestMapping({ schema: goods, table: table([label, 'Price'], many(12, index => [make(index), 3.5 + index])), provider: says(answer('sku', 'c1'), answer('name', null), answer('price', 'c2', { op: 'number' })) })).fields; return [sku.source ?? null, found.source ?? null, found.status]; };
  assert.deepEqual(await name('Materials'), [null, 'Materials', 'review']);
  assert.deepEqual((await name('Item no.')).slice(0, 2), ['Item no.', null]);
  assert.deepEqual((await name('Material', index => String(55344380 + index * 37))).slice(0, 2), ['Material', null]);
});

test('a masked mapping with many doubts says that real values give the model more to go on', async () => {
  const schema = { name: 'items', columns: ['name', 'colour', 'maker', 'shelf'].map(name => column(name)) };
  const source = table(['A1', 'B1', 'C1', 'D1'], many(12, index => [`Lamp ${index}`, `red ${index % 3}`, `Firm ${index % 4}`, `Shelf ${index % 5}`]));
  const told = async (confidence, share) => Object.values((await suggestMapping({ schema, table: source, share, provider: says(...['name', 'colour', 'maker', 'shelf'].map((name, index) => answer(name, `c${index + 1}`, { confidence }))) })).fields).filter(({ why }) => /share: 'raw'/.test(why)).length;
  assert.equal(await told(0.5, 'masked'), 1);
  assert.equal(await told(0.5, 'raw'), 0);
  assert.equal(await told(0.95, 'masked'), 0);
});

test('a name that many rows do not have goes to a person', async () => {
  const schema = { name: 'plants', columns: [column('name'), column('price', 'number')] };
  const name = async blank => (await suggestMapping({ schema, table: table(['No.', 'Botanical name', 'Price'], many(30, index => [index + 1, index % 10 < blank ? null : `Carex species ${index}`, 4.5 + index])), provider: says(answer('name', 'c2'), answer('price', 'c3', { op: 'number' })) })).fields.name;
  assert.equal((await name(0)).status, 'ok');
  assert.equal((await name(1)).status, 'ok');
  const half = await name(6);
  assert.deepEqual([half.source, half.status], ['Botanical name', 'review']);
  assert.match(half.why, /18 of 30 rows have no name/);
});

test('a blank beside a value of a second column of the same kind goes to a person', async () => {
  const items = { name: 'items', columns: [column('name'), column('price', 'number'), column('sale_price', 'number'), column('stock', 'integer')] };
  const both = table(['Name', 'Original price', 'Current price', 'Stock', 'Qty in store B'], many(40, index => [`Lamp ${index}`, index % 4 ? null : '9.50', '8.00', index % 2 ? '3' : null, index % 3 ? '4' : null]));
  const fields = async (schema, source, ...answers) => (await suggestMapping({ schema, table: source, provider: says(...answers), share: 'masked' })).fields;
  const { price, sale_price: sale, stock } = await fields(items, both, answer('name', 'c1'), answer('price', 'c2'), answer('sale_price', 'c3'), answer('stock', 'c4'));
  assert.equal(price.status, 'review');
  assert.match(price.why, /"Original price" is blank in 30 rows in which the column "Current price" has a value/);
  assert.match(stock.why, /"Stock" is blank in 13 rows in which the column "Qty in store B" has a value/);
  assert.doesNotMatch(sale.why, /is blank in/);
  // A price that is on sale in a few rows only: these blanks say that there is no sale.
  const usual = await fields(items, table(['Name', 'Price', 'Sale price'], many(40, index => [`Lamp ${index}`, '9.50', index % 4 ? null : '8.00'])), answer('name', 'c1'), answer('price', 'c2'), answer('sale_price', 'c3'), answer('stock', null));
  assert.deepEqual([usual.price.status, usual.sale_price.status], ['ok', 'ok']);
  // A second name, also with the local rules.
  const plants = { name: 'plants', columns: [column('title'), column('price', 'number')] };
  const names = table(['Title', 'Botanical name', 'Price'], many(40, index => [index % 10 ? `Plant ${'abcdefgh'[index % 8]}` : null, `Planta ${'abcdefgh'[index % 8]}`, '5']));
  assert.match((await suggestMapping({ schema: plants, table: names })).fields.title.why, /"Title" is blank in 4 rows in which the column "Botanical name" has a value/);
  // Two levels of titles above the rows, and the lower one is missing over the first rows.
  const levels = { ...table(['Item', 'Price', 'Section', 'Subsection'], many(40, index => [`Lamp ${index}`, '5', index < 20 ? 'Indoor' : 'Outdoor', index < 9 ? null : 'With a switch'])), sectionColumn: 'Section', columnIndexes: [0, 1, -1, -1] };
  const { category } = await fields({ name: 'items', columns: [column('name'), column('category'), column('price', 'number')] }, levels, answer('name', 'c1'), answer('category', 'c4'), answer('price', 'c2'));
  assert.match(category.why, /"Subsection" is blank in 9 rows in which the column "Section" has a value/);
});

test('a category with a title of a lower level above the rows goes to a person', async () => {
  const levels = lower => ({ ...table(['Item', 'Price', 'Section', 'Subsection'], many(40, index => [`Lamp ${index}`, '5', index < 20 ? 'Indoor' : 'Outdoor', index < 9 || !lower ? null : `Kind ${index % 4}`])), sectionColumn: 'Section', columnIndexes: [0, 1, -1, -1] });
  const category = async (source, column) => (await suggestMapping({ schema: { name: 'items', columns: [{ name: 'name', type: 'string' }, { name: 'category', type: 'string' }, { name: 'price', type: 'number' }] }, table: source, provider: says(answer('name', 'c1'), answer('category', column), answer('price', 'c2')) })).fields.category;
  const upper = await category(levels(true), 'c3');
  assert.deepEqual([upper.source, upper.status], ['Section', 'review']);
  assert.match(upper.why, /In 31 rows the column "Subsection" has a second title below this one/);
  assert.equal((await category(levels(false), 'c3')).status, 'ok');
});

test('the price of a unit is no unit', async () => {
  const goods = { name: 'goods', columns: [{ name: 'name', type: 'string' }, { name: 'unit', type: 'string', description: 'Unit of measure' }, { name: 'price', type: 'number' }] };
  const unit = async (label, value) => (await suggestMapping({ schema: goods, table: table(['Item', label, 'Price'], many(12, index => [`Lamp ${index}`, value(index), '5.00'])), provider: says(answer('name', 'c1'), answer('unit', null), answer('price', 'c3', { op: 'number' })) })).fields.unit;
  assert.equal((await unit('Amount / Unit', index => 20 + index)).op, 'skip');
  assert.equal((await unit('Pack / Unit', index => index % 2 ? 'box' : 'bag')).source, 'Pack / Unit');
});

test('a second column with the text of the item name is no category of it', async () => {
  const goods = { name: 'goods', columns: [{ name: 'name', type: 'string', required: true }, { name: 'category', type: 'string', description: 'Group of the item' }] };
  const names = ['Lantern', 'Kettle', 'Ladder', 'Whistle', 'Basket', 'Hammer', 'Bucket', 'Candle', 'Saddle', 'Mirror', 'Barrel', 'Shovel'];
  const category = async (title, kinds) => (await suggestMapping({ schema: goods, table: table(['Object', title], names.map((name, index) => [name, kinds(name, index)])), provider: says(answer('name', 'c1'), answer('category', 'c2')), share: 'raw' })).fields.category;
  const copy = await category('Sort', (name, index) => index === 3 ? 'Pipe' : name.toUpperCase());
  assert.deepEqual([copy.op, copy.status], ['skip', 'review']);
  assert.match(copy.why, /same text as the column "Object"/);
  // A real group stays, and so does a column that has the name of the target.
  assert.equal((await category('Sort', (_, index) => index % 2 ? 'Tools' : 'House')).source, 'Sort');
  assert.equal((await category('Category', name => name)).source, 'Category');
});

test('codes such as F7711 in a column "Cod" are codes of articles and no parts of a board', async () => {
  const goods = { name: 'goods', columns: [column('code', 'string', { description: 'Item code' }), column('name'), column('price', 'number')] };
  const codes = many(40, index => index % 3 ? `F${7700 + index}` : index === 9 ? 'C118' : `C${1140 + index * 7}`);
  const { code } = (await suggestMapping({ schema: goods, table: table(['Cod', 'Producto', 'Precio'], codes.map((value, index) => [value, `Caja ${index}`, 5 + index])), provider: says(answer('code', 'c1'), answer('name', 'c2'), answer('price', 'c3', { op: 'number' })) })).fields;
  assert.deepEqual([code.source, code.status], ['Cod', 'ok']);
  assert.deepEqual(profileTable(table(['Ref'], many(40, index => [`${'CRUL'[index % 4]}${index + 1}`])))[0].looks, ['reference designators']);
});

test('if the model leaves all prices or all quantities empty, the closest column goes to a person', async () => {
  const stock = { name: 'stock', columns: [column('name'), column('on_hand', 'number', { description: 'Quantity on hand' }), column('unit_cost', 'number', { description: 'Cost of one unit' }), column('total_value', 'number')] };
  const none = [answer('on_hand', null), answer('unit_cost', null), answer('total_value', null)];
  const fields = async (labels, row) => (await suggestMapping({ schema: stock, table: table(['Item', ...labels], many(20, index => [`Lamp ${index}`, ...row(index)])), provider: says(answer('name', 'c1'), ...none) })).fields;
  const retail = (await fields(['Розница'], index => [100 + index * 5])).unit_cost;
  assert.deepEqual([retail.source, retail.status], ['Розница', 'review']);
  assert.match(retail.why, /found no price for this target/);
  // The column with the most values wins, and the reason names the other one.
  const two = (await fields(['Precio USD', 'Precio'], index => [index % 3 ? 4 + index : null, 900 + index])).unit_cost;
  assert.deepEqual([two.source, two.status], ['Precio', 'review']);
  assert.match(two.why, /"Precio USD" holds a price too/);
  // 規格 is a size, and an amount for the freight or for the whole row is the price of no item.
  assert.equal((await fields(['規格'], index => [10 + index])).unit_cost.op, 'skip');
  assert.equal((await fields(['Freight cost', 'Max price'], index => [10 + index, 50])).unit_cost.op, 'skip');
  const count = (await fields(['Qty (EA)', 'Quantity (M)'], index => [1 + index, 6 * index + 6])).on_hand;
  assert.deepEqual([count.source, count.status], ['Qty (EA)', 'review']);
  assert.match(count.why, /"Quantity \(M\)" holds a quantity too/);
  // The size of a carton and the pieces that came in are no stock.
  assert.equal((await fields(['Carton qty', 'Qty in'], index => [12, index])).on_hand.op, 'skip');
});

test('in an auction the opening bid is the lowest price, a plain bid is the last one, and a retail value is none of them', async () => {
  const lots = { name: 'lots', columns: [column('title', 'string', { required: true }), column('reserve_price', 'number', { description: 'Lowest price that the seller accepts' }), column('sold_price', 'number', { description: 'Price at which the lot was sold' })] };
  const prices = async (...labels) => { const { fields } = await suggestMapping({ schema: lots, table: table(['Lot', ...labels], many(12, index => [`Vase ${index}`, ...labels.map((_, at) => 40 + index * 5 + at * 100)])), provider: says(answer('title', 'c1'), answer('reserve_price', null), answer('sold_price', null)) }); return [fields.reserve_price.source ?? null, fields.sold_price.source ?? null, fields.reserve_price.status, fields.sold_price.status]; };
  assert.deepEqual(await prices('Retail value', 'Opening bid'), ['Opening bid', null, 'review', 'review']);
  assert.deepEqual(await prices('Starting bid', 'Bid'), ['Starting bid', 'Bid', 'review', 'review']);
  assert.deepEqual(await prices('Retail value'), [null, null, 'review', 'review']);
});
