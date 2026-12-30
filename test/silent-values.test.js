import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { buildTables } from '../dist/tables.js';
import { readText } from '../dist/convert/charset.js';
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

test('a name that many rows do not have goes to a person', async () => {
  const schema = { name: 'plants', columns: [column('name'), column('price', 'number')] };
  const name = async blank => (await suggestMapping({ schema, table: table(['No.', 'Botanical name', 'Price'], many(30, index => [index + 1, index % 10 < blank ? null : `Carex species ${index}`, 4.5 + index])), provider: says(answer('name', 'c2'), answer('price', 'c3', { op: 'number' })) })).fields.name;
  assert.equal((await name(0)).status, 'ok');
  assert.equal((await name(1)).status, 'ok');
  const half = await name(6);
  assert.deepEqual([half.source, half.status], ['Botanical name', 'review']);
  assert.match(half.why, /18 of 30 rows have no name/);
});
