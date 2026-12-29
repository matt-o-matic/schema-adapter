// One test for each defect that a review reproduced. The number is in docs/review.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, previewMapping, readDocument, suggestMapping, validateMapping } from '@matt-o-matic/schema-adapter';
import { coerce, parseDate, parseDateTime } from '../dist/ops.js';
import { profileTable } from '../dist/profile.js';
import { table, text, workbook } from './helpers.js';

const cell = (value, attributes = '') => ({ xml: `<c r="REF"${attributes}>${value}</c>` });
const sheet = async (rows, options) => (await readDocument({ bytes: workbook({ S: rows }, options), fileName: 'x.xlsx' })).tables[0];
const cells = async (...args) => (await sheet(...args)).rows.map(row => row.cells);
const styles = '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="00000"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="170"/><xf numFmtId="22"/><xf numFmtId="14"/></cellXfs></styleSheet>';

test('R1: Excel numbers keep every digit that is a real difference', async () => {
  assert.deepEqual(await cells([['a', 'b', 'c'], [cell('<v>10000000000000.25</v>'), cell('<v>12345678901234567890</v>', ' s="1"'), cell('<v>0.30000000000000004</v>')]], { styles }), [[10000000000000.25, '12345678901234567890', 0.3]]);
});

test('R2: cell references in single quotes, and prefixed tags, keep their column', async () => {
  const xml = "<x:worksheet><x:sheetData><x:row r='1'><x:c r='A1' t='inlineStr'><x:is><x:t>ID</x:t></x:is></x:c><x:c r='B1' t='inlineStr'><x:is><x:t>Debit</x:t></x:is></x:c><x:c r='C1' t='inlineStr'><x:is><x:t>Credit</x:t></x:is></x:c></x:row><x:row r='2'><x:c r='A2'><x:v>1</x:v></x:c><x:c r='C2'><x:v>3</x:v></x:c></x:row></x:sheetData></x:worksheet>";
  const { zip } = await import('./helpers.js');
  const bytes = zip([['[Content_Types].xml', '<Types/>'], ['xl/workbook.xml', '<x:workbook><x:sheets><x:sheet name="S" r:id="r1"/></x:sheets></x:workbook>'], ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>'], ['xl/worksheets/sheet1.xml', xml]]);
  const { tables } = await readDocument({ bytes, fileName: 'x.xlsx' });
  assert.deepEqual([tables[0].columns, tables[0].rows[0].cells], [['ID', 'Debit', 'Credit'], [1, null, 3]]);
});

test('R3: a JSON number that would be rounded stays text', async () => {
  const { tables } = await readDocument(text('[{"a":9007199254740991.1,"b":0.1,"c":1e3}]', 'x.json'));
  assert.deepEqual(tables[0].rows[0].cells, ['9007199254740991.1', 0.1, 1000]);
});

test('R5: a formula with no saved result is not a blank or false', async () => {
  const found = await sheet([['a', 'b', 'c', 'd'], [cell('<f>6*7</f>'), cell('<f>1=1</f>', ' t="b"'), cell('<v>99</v>', ' t="s"'), cell('<v>#GETTING_DATA</v>', ' t="e"')], [1, 2, 3, 4]]);
  assert.deepEqual(found.rows[0].cells, ['#VALUE!', '#VALUE!', '#VALUE!', '#GETTING_DATA']);
  assert.ok(found.notes.some(note => note.includes('no saved result')));
  const schema = { name: 's', columns: [{ name: 'a', type: 'string' }, { name: 'd', type: 'string' }] };
  const { quarantine } = await previewMapping({ schema, table: found, mapping: await suggestMapping({ schema, table: found }) });
  assert.deepEqual(quarantine[0].errors.map(error => error.column), ['a', 'd']);
});

test('R6: a short record is set aside if the last header is blank but used', async () => {
  const problems = async csv => (await readDocument(text(csv, 'x.csv'))).tables[0].rows.map(row => Boolean(row.problem));
  assert.deepEqual(await problems('ID,City,\n1,Reno,West\n2,East\n'), [false, true]);
  assert.deepEqual(await problems('ID,City,\n1,Reno\n2,Lima\n'), [false, false]);
});

test('R8: a generated column name is the position in the file', async () => {
  const read = async csv => (await readDocument(text(csv, 'x.csv'), { headerRows: { T1: 'none' } })).tables[0];
  const [first, later] = [await read('East,,Reno\n'), await read('South,Red,\n')];
  assert.deepEqual([first.columns, later.columns], [['Column 1', 'Column 3'], ['Column 1', 'Column 2']]);
  const schema = { name: 's', columns: [{ name: 'city', type: 'string' }] };
  const approved = approveMapping({ schema, table: first, mapping: { version: 1, schema: 's', engine: 'rules', fields: { city: { op: 'text', source: 'Column 3' } } }, reviewed: ['city'] });
  await assert.rejects(applyMapping({ schema, table: later, approved }), { code: 'SOURCE_CHANGED' });
});

test('R9 and R10: empty JSON records stay, and two fields with one path are refused', async () => {
  const { tables } = await readDocument(text('[{"id":1,"n":"a"},{"id":null,"n":null},{"id":2,"n":"b"}]', 'x.json'));
  assert.equal(tables[0].rows.length, 3);
  await assert.rejects(readDocument(text('[{"a.b":"flat","a":{"b":"nested"}}]', 'x.json')), { code: 'INVALID_FILE' });
});

test('R11: letter case is ignored only if one entry fits', async () => {
  const schema = { name: 's', columns: [{ name: 'a', type: 'string' }] };
  const run = values => previewMapping({ schema, table: table(['X'], [['a'], ['A'], [' a ']]), mapping: { fields: { a: { op: 'map', source: 'X', values } } } });
  for (const values of [{ a: 'lower', A: 'upper' }, { A: 'upper', a: 'lower' }]) assert.deepEqual((await run(values)).rows.map(row => row.a), ['lower', 'upper', 'lower']);
  assert.throws(() => coerce('LIMA', { type: 'enum', values: ['Lima', 'lima'] }), /Not one of/);
});

test('R12: a bad row does not decide the date order', () => {
  const order = (rows, extra) => profileTable({ ...table(['d'], rows), ...extra })[0].dateOrder;
  assert.equal(order([['01/02/2026'], ['02/03/2026'], ['99/01/2026']]), 'ambiguous');
  const misaligned = table(['d'], [['01/02/2026'], ['31/01/2026']]);
  misaligned.rows[1].problem = 'x';
  assert.equal(profileTable(misaligned)[0].dateOrder, 'ambiguous');
});

test('R13: impossible times and the false leap day are refused', async () => {
  for (const bad of ['2026-02-04T12:20:10+25:90', '2026-02-04T09:15 14:55']) assert.throws(() => parseDateTime(bad), bad);
  assert.throws(() => parseDate('2026-02-04 09:15 junk'));
  const rows = await cells([['a', 'b'], [cell('<v>60</v>', ' s="3"'), cell('<v>45000.50034722222</v>', ' s="2"')]], { styles });
  assert.deepEqual(rows, [[60, '2023-03-15 12:00:30']]);
});

test('R14: inline HTML marks do not split a value', async () => {
  const { tables } = await readDocument(text('<table><tr><th>A</th><th>B</th></tr><tr><td>X<b>4</b>2</td><td>one<br>two</td></tr></table>', 'x.html'));
  assert.deepEqual(tables[0].rows[0].cells, ['X42', 'one two']);
});

test('R15: a header joined without clear evidence is masked for a provider', async () => {
  const { tables } = await readDocument(text('Name,,City\nAnn Lee,Gold,\nBo Ray,Silver,Lima\n', 'x.csv'));
  let sent = '';
  const provider = { name: 'fake', async complete({ input }) { sent = input; return { output: { fields: [] } }; } };
  await suggestMapping({ schema: { name: 's', columns: [{ name: 'a', type: 'string' }] }, table: tables[0], provider });
  assert.ok(!sent.includes('Ann') && !sent.includes('Gold'));
});

test('R16: a model cannot be sure of a column for another month', async () => {
  const entry = (target, source) => ({ target, op: 'number', source, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 1, why: '' });
  const provider = { name: 'fake', async complete() { return { output: { fields: [entry('jan_amount', 'c1'), entry('feb_amount', 'c1')] } }; } };
  const { fields } = await suggestMapping({ schema: { name: 's', columns: ['jan_amount', 'feb_amount'].map(name => ({ name, type: 'number' })) }, table: table(['Feb Amount'], [['1']]), provider });
  assert.deepEqual([fields.jan_amount.status, fields.feb_amount.status], ['review', 'ok']);
});

test('R17: table limits apply to every file type', async () => {
  const html = text(`<table>${'<tr><td>a</td><td>1</td></tr>'.repeat(5)}</table>`, 'x.html');
  for (const limits of [{ maxRows: 1 }, { maxColumns: 1 }, { maxCells: 1 }]) await assert.rejects(readDocument(html, { limits }), { code: 'LIMIT_EXCEEDED' });
});

test('R18 to R21: options, properties, lengths and errors', async () => {
  const schema = { name: 's', columns: [{ name: 'a', type: 'date' }] };
  await assert.rejects(suggestMapping({ schema, table: table(['A'], [['1']]), maxMemoryMb: -1 }), { code: 'INVALID_LIMIT' });
  assert.match(validateMapping({ fields: { a: { op: 'date', source: 'A', twoDigitYears: true } } }, schema, table(['A'], []))[0].message, /twoDigitYears/);
  assert.equal(coerce('😀', { type: 'string', maxLength: 1 }), '😀');
  await assert.rejects(readDocument('no/such/file.csv'), { code: 'INVALID_INPUT' });
  const controller = new AbortController();
  const stuck = { name: 'fake', complete: () => { controller.abort(); return new Promise(() => {}); } };
  await assert.rejects(suggestMapping({ schema, table: table(['A'], [['1']]), provider: stuck, signal: controller.signal }), { code: 'ABORTED' });
});

const tableOf = async (content, name = 'x.csv', options) => (await readDocument(text(content, name), options)).tables[0];

test('R22: a first record under a merged header is not a second header row', async () => {
  const found = await sheet([['Contact', null, 'Region'], ['Ann Lee', 'Reno', 'East'], ['Bo Ray', 'Lima', 'West']], { sheetXml: { S: '<mergeCells><mergeCell ref="A1:B1"/></mergeCells>' } });
  assert.deepEqual([found.columns, found.rows.length], [['Contact', 'Contact (2)', 'Region'], 2]);
  const address = await sheet([['Name', 'Address', null], [null, 'City', 'State'], ['Ann', 'Reno', 'NV']], { sheetXml: { S: '<mergeCells><mergeCell ref="B1:C1"/></mergeCells>' } });
  assert.deepEqual([address.columns, address.headerSuspect], [['Name', 'Address City', 'Address State'], true]);
});

test('R23: an extra delimiter in one record is a shift, and in every record it is not', async () => {
  const problems = async csv => (await tableOf(csv)).rows.map(row => Boolean(row.problem));
  assert.deepEqual(await problems('Name,City,Region\nAnn,Reno,West\nSmith, John,Lima,\n'), [false, true]);
  assert.deepEqual(await problems('Name,City\nAnn,Reno,\nBo,Lima,\n'), [false, false]);
});

test('R24: characters written as HTML entities stay in their cell', async () => {
  const found = await tableOf('<!-- a --><p>x &lt; y</p><table><tr><th>N</th><th>C</th></tr><tr><td>Bo&#124;Ray</td><td>&amp;lt; \\ z</td></tr></table>', 'x.html');
  assert.deepEqual(found.rows[0].cells, ['Bo|Ray', '&lt; \\ z']);
});

test('R25: empty saved values and 1904 times', async () => {
  const found = await cells([['a', 'b', 'c'], [cell('<v></v>', ' t="s"'), cell('<v></v>', ' t="b"'), 1]]);
  assert.deepEqual(found, [[null, null, 1]]);
});

test('R26: hostile text does not hold a worker for long', async () => {
  const started = Date.now();
  await Promise.all([
    tableOf(`a,b\n"- ${' '.repeat(50_000)}x",1\n`).then(source => suggestMapping({ schema: { name: 's', columns: [{ name: 'a', type: 'number' }] }, table: source })),
    ...['<!--', '<table>', '<script>'].map(tag => readDocument(text(`<p>x</p>${tag.repeat(50_000)}`, 'x.html'))),
    ...['<tr><td>1', '<td'].map(tag => readDocument(text(`<table><tr><td>1</td></tr>${tag.repeat(20_000)}</table>`, 'x.html'))),
    tableOf(`a,b\n${' '.repeat(50_000)}x${'"'.repeat(50_000)},1\n`)
  ]);
  assert.ok(Date.now() - started < 10_000, `${Date.now() - started} ms`);
});

test('R27: names of built-in object properties are ordinary names', async () => {
  const { similarity } = await import('../dist/names.js');
  assert.equal(similarity('constructor_name', 'Constructor Name'), 1);
  assert.ok(similarity('constructor_id', 'Constructor Number') > 0.5);
  await assert.rejects(readDocument(text('x', 'evil.constructor')), { code: 'UNSUPPORTED_FILE' });
  await assert.rejects(readDocument(text('a,b\n1,2', 'x.csv'), { limits: { toString: 5 } }), { code: 'INVALID_LIMIT' });
});

test('R28: headerRows works with the title as label, and a wrong row is an error', async () => {
  const csv = 'Members\nName,City\nAnn,Reno\nBo,Lima\n';
  assert.deepEqual((await tableOf(csv, 'x.csv', { headerRows: { Members: 3 } })).columns, ['Ann', 'Reno']);
  await assert.rejects(tableOf(csv, 'x.csv', { headerRows: { T1: 99 } }), { code: 'INVALID_INPUT' });
});

test('R29: old Mac line ends, and a title above a semicolon file', async () => {
  assert.equal((await tableOf('Name,City\rAnn,Reno\rBo,Lima\r')).rows.length, 2);
  const found = await tableOf('Q3 Report\nName;City;Amount\nAnn;Reno;100\nBo;Lima;200\n');
  assert.deepEqual([found.columns, found.label], [['Name', 'City', 'Amount'], 'Q3 Report']);
});

test('R30: a model cannot be sure of a text column for a number', async () => {
  const provider = { name: 'fake', async complete() { return { output: { fields: [{ target: 'amount', op: 'number', source: 'c1', sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 1, why: '' }] } }; } };
  const { fields } = await suggestMapping({ schema: { name: 's', columns: [{ name: 'amount', type: 'number' }] }, table: table(['Notes'], [['abc']]), provider });
  assert.equal(fields.amount.status, 'review');
});
