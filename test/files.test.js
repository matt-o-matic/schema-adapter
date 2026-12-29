// Conversion details, limits and hostile files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, readDocument } from '@matt-o-matic/schema-adapter';
import { sniffDelimiter } from '../dist/convert/convert.js';
import { wordXmlToMarkdown } from '../dist/convert/office-markdown.js';
import { parseMarkdownTables, splitRow } from '../dist/convert/markdown-tables.js';
import { joinPages, normalizeTable } from '../dist/tables.js';
import { fixture, sample, text, workbook, zip } from './helpers.js';

const raw = (rows, extra = {}) => ({ kind: 'delimited', rows, ...extra });

test('blank styled cells keep later cells in their columns', async () => {
  const { tables } = await readDocument(fixture('styled-blanks.xlsx'));
  assert.deepEqual(tables[0].rows[0].cells, ['A1', null, 3, 30]);
});

test('Word runs keep formatting, line breaks and entities', () => {
  const xml = '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Scope</w:t></w:r></w:p><w:p><w:r><w:t>AT&amp;T &#8212; carrier</w:t></w:r><w:r><w:br/><w:t>second line</w:t></w:r></w:p></w:body></w:document>';
  const markdown = wordXmlToMarkdown(xml);
  assert.match(markdown, /^#+ Scope$/mu);
  assert.match(markdown, /AT&T — carrier\nsecond line/u);
});

test('PDF tables keep blank cells in position and join wrapped cells', async () => {
  const { markdown, tables } = await readDocument(sample('invoices.pdf'));
  assert.match(markdown, /\| INV-0005 \| Customer 5 \|  \| 500 \|  \|/);
  assert.match(markdown, /\| INV-0007 \| Smith, John and Associates Holdings International LLC \| 21 \| 700 \|  \|/);
  assert.equal(tables.length, 1);
});

for (const name of ['prose.pdf', 'two-columns.pdf']) test(`${name} gives text and no invented table`, async () => {
  const { tables, markdown, noRecordsReason } = await readDocument(fixture(name));
  assert.deepEqual(tables, []);
  assert.ok(markdown.length && noRecordsReason);
});

test('delimiters and encodings are detected', async () => {
  const { tables, warnings } = await readDocument(sample('orders-semicolon.csv'));
  assert.ok(tables[0].rows[0].cells.includes('Renée Müller'));
  assert.equal(warnings.length, 2);
  assert.deepEqual(['a,b,c\n1,2,3\n', 'a;b;c\n1,5;2,5;3\n', 'a\tb\n1\t2\n'].map(sniffDelimiter), [',', ';', '\t']);
  const utf16 = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a,b\n1,2\n', 'utf16le')]));
  assert.deepEqual((await readDocument({ bytes: utf16, fileName: 'x.csv' })).tables[0].columns, ['a', 'b']);
});

test('quoted fields keep delimiters, quotes and line breaks', async () => {
  const { tables } = await readDocument(text('a,b\r\n"x, ""y""\nz",5" pipe\r\n', 'x.csv'));
  assert.deepEqual(tables[0].rows[0].cells, ['x, "y"\nz', '5" pipe']);
});

test('a long number in JSON keeps every digit', async () => {
  const { tables } = await readDocument(text('[{"id":12345678901234567890,"n":1.5,"ok":true}]', 'x.json'));
  assert.deepEqual(tables[0].rows[0].cells, ['12345678901234567890', 1.5, true]);
});

test('pipe tables: escapes, code fences and pages', () => {
  assert.deepEqual(splitRow('| A\\|B |  | **Bold** | *Italic* |', true), ['A|B', '', 'Bold', 'Italic']);
  assert.deepEqual(splitRow('| *raw* |', false), ['*raw*']);
  const found = parseMarkdownTables('## Page 2\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```\n| x | y |\n| - | - |\n```');
  assert.deepEqual([found.length, found[0].page], [1, 2]);
});

test('headers: titles, groups, years, no header, duplicates', () => {
  const columns = (rows, extra) => normalizeTable(raw(rows, extra), 'T').columns;
  assert.deepEqual(columns([['Q3 Export', '', ''], ['', '', ''], ['ID', 'Balance', 'Balance'], ['00123', '10', '20']]), ['ID', 'Balance', 'Balance (2)']);
  assert.deepEqual(columns([['Product', 'Q1', '', 'Q2', ''], ['', 'Units', 'Revenue', 'Units', 'Revenue'], ['Widget', '10', '1,000', '15', '1,500']]), ['Product', 'Q1 Units', 'Q1 Revenue', 'Q2 Units', 'Q2 Revenue']);
  assert.deepEqual(columns([['Item', '2024', '2025'], ['Widget', '10', '20'], ['Gadget', '30', '40']]), ['Item', '2024', '2025']);
  assert.deepEqual(columns([['1001', '12.50', '2026-03-01'], ['1002', '8.00', '2026-03-02']]), ['Column 1', 'Column 2', 'Column 3']);
  assert.deepEqual(columns([['Name', 'City'], ['Ann', 'Reno'], ['Bo', 'Lima']]), ['Name', 'City']);
});

test('a data row under a header with one blank label never joins the header', () => {
  const table = normalizeTable(raw([['Name', '', 'City'], ['Ann Lee', 'ann', 'Reno'], ['Bo Ray', 'bo', 'Lima']]), 'T');
  assert.deepEqual(table.columns, ['Name', 'Column 2', 'City']);
  assert.equal(table.rows.length, 2);
});

test('a header that looks like data is marked', () => {
  assert.equal(normalizeTable(raw([['Ann', 'ann@example.com'], ['Bo', 'bo@example.com']]), 'T').headerSuspect, true);
  assert.equal(normalizeTable(raw([['Name', 'Email'], ['Bo', 'bo@example.com']]), 'T').headerSuspect, false);
});

test('pages join, repeated headers go, and repeated data stays', () => {
  const page = (number, rows) => ({ heading: `Page ${number}`, page: number, kind: 'document', rows });
  const joined = joinPages([page(1, [['Invoice', 'Total'], ['A', '1']]), page(2, [['Invoice', 'Total'], ['A', '1']]), page(3, [['C', '3']]), page(5, [['D', '4']])]);
  const tables = joined.map((item, index) => normalizeTable(item, `T${index + 1}`));
  assert.deepEqual(tables.map(item => item.rows.map(row => row.cells[0])), [['A', 'A', 'C'], []]);
  assert.deepEqual(tables[0].rows.map(row => row.page), [1, 2, 3]);
  assert.deepEqual(normalizeTable(joined[0], 'T1', { T1: 'none' }).rows.length, 5);
});

test('files that are not what they claim are refused by name', async () => {
  for (const [bytes, fileName, code] of [
    [Buffer.from('not a pdf'), 'a.pdf', 'SIGNATURE_MISMATCH'], [Buffer.from('not a zip'), 'b.docx', 'SIGNATURE_MISMATCH'],
    [Buffer.from([0x61, 0, 0x62]), 'c.csv', 'SIGNATURE_MISMATCH'], [Buffer.from('PK\x03\x04garbage'), 'x.docx', 'INVALID_FILE'],
    [Buffer.alloc(0), 'e.csv', 'EMPTY_FILE'], [Buffer.from('MZ'), 'f.exe', 'UNSUPPORTED_FILE'], [Buffer.from('{'), 'g.json', 'INVALID_FILE'],
    [Buffer.from('a,b\n"x'), 'h.csv', 'INVALID_FILE']
  ]) await assert.rejects(readDocument({ bytes: new Uint8Array(bytes), fileName }), error => error.code === code && typeof error.message === 'string', fileName);
});

test('limits are errors and never a shortened result', async () => {
  const csv = text(['a,b', ...Array.from({ length: 100 }, (_, i) => `${i},${i}`)].join('\n'), 'x.csv');
  for (const limits of [{ maxRows: 10 }, { maxCells: 10 }, { maxColumns: 1 }]) await assert.rejects(readDocument(csv, { limits }), { code: 'LIMIT_EXCEEDED' });
  await assert.rejects(readDocument(csv, { limits: { maxInputBytes: 10 } }), { code: 'FILE_TOO_LARGE' });
  await assert.rejects(readDocument(csv, { limits: { nope: 1 } }), { code: 'INVALID_LIMIT' });
  await assert.rejects(readDocument(sample('invoices.pdf'), { limits: { maxPages: 2 } }), { code: 'LIMIT_EXCEEDED' });
  await assert.rejects(readDocument(sample('invoices.pdf'), { limits: { timeoutMs: 1 } }), { code: 'TIMEOUT' });
});

test('a canceled read stops', async () => {
  const controller = new AbortController();
  const reading = readDocument(sample('invoices.pdf'), { signal: controller.signal });
  controller.abort();
  await assert.rejects(reading, { code: 'ABORTED' });
});

test('hostile archives are refused', async () => {
  const read = (bytes, limits, fileName = 'x.xlsx') => readDocument({ bytes, fileName }, { limits });
  const ok = { S: [['a', 'b'], [1, 2]] };
  await assert.rejects(read(workbook(ok, { extra: [['xl/media/big.bin', Buffer.alloc(3_000_000)]] }), { maxExpandedBytes: 1_000_000 }), { code: 'LIMIT_EXCEEDED' });
  await assert.rejects(read(workbook(ok, { extra: [['../evil.xml', 'x']] })), { code: 'INVALID_FILE' });
  await assert.rejects(read(workbook(ok, { extra: [['xl/vbaProject.bin', 'x']] })), { code: 'ACTIVE_CONTENT' });
  await assert.rejects(read(workbook(ok, { extra: [['xl/secret.bin', 'x', { flags: 1 }]] })), { code: 'ENCRYPTED_FILE' });
  await assert.rejects(read(workbook(ok, { styles: '<!DOCTYPE x [<!ENTITY a "aaaa">]><styleSheet/>' })), { code: 'INVALID_FILE' });
  await assert.rejects(read(workbook(ok, { extra: Array.from({ length: 20 }, (_, i) => [`x/${i}`, 'x']) }), { maxArchiveEntries: 10 }), { code: 'LIMIT_EXCEEDED' });
  const lying = zip([['[Content_Types].xml', '<Types/>'], ['xl/workbook.xml', 'x'.repeat(100_000), { declared: 10 }]]);
  await assert.rejects(read(lying), error => ['LIMIT_EXCEEDED', 'INVALID_FILE'].includes(error.code));
  await assert.rejects(read(workbook({ S: [[{ xml: '<c r="ZZZ1"><v>1</v></c>' }]] })), { code: 'LIMIT_EXCEEDED' });
});

test('a worker over its memory limit gives an error and the process survives', { timeout: 60_000 }, async () => {
  const big = text(['a,b', ...Array.from({ length: 150_000 }, (_, i) => `value number ${i},other value ${i}`)].join('\n'), 'x.csv');
  await assert.rejects(readDocument(big, { limits: { maxMemoryMb: 16 } }), { code: 'LIMIT_EXCEEDED' });
});

test('a last page with one row keeps that row', async () => {
  const { tables } = await readDocument(fixture('one-row-last-page.pdf'));
  assert.equal(tables[0].rows.length, 35);
  assert.deepEqual([tables[0].rows.at(-1).cells, tables[0].rows.at(-1).page], [['Person 34', 'Akron', '134'], 2]);
});

test('section labels and totals stay in the table with a mark', async () => {
  const problems = async csv => (await readDocument(text(csv, 'x.csv'))).tables[0].rows.map(row => Boolean(row.problem));
  assert.deepEqual(await problems('Last Name,First Name,Code\nLocation: Hoboken,,\nJones,Avery,1E\nPark,Quinn,1H\nEmployees at Hoboken:,2,\nTotal employees:,2,\n'), [true, false, false, true, true]);
  assert.deepEqual(await problems('Item,Amount\nBolt,1\nNut,2\nTotal,3\n'), [false, false, true]);
  assert.deepEqual(await problems('Client,City,Balance\nTotal Fitness Inc,Reno,1\nAnn,,2\n00417,,\nBo,Lima,\n'), [false, false, false, false]);
});

test('numbers from 1 to 12 under a merged label are header names', async () => {
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const merges = '<mergeCells><mergeCell ref="A1:B1"/><mergeCell ref="C1:D1"/><mergeCell ref="F1:Q1"/></mergeCells>';
  const rows = [['Payer', null, 'Person', null, null, 'Months Covered'], ['Last', 'First', 'Last', 'First', 'Origin', ...months], ['Jones', 'Avery', 'Jones', 'Riley', 'B', ...months.map(() => 'Y')], ['Park', 'Quinn', 'Park', 'Quinn', 'B', ...months.map(m => m > 6 ? 'N' : 'Y')]];
  const { tables: [table] } = await readDocument({ bytes: workbook({ S: rows }, { sheetXml: { S: merges } }), fileName: 'x.xlsx' });
  assert.deepEqual(table.columns, ['Payer Last', 'Payer First', 'Person Last', 'Person First', 'Origin', ...months.map(m => `Months Covered ${m}`)]);
  assert.equal(table.rows.length, 2);
});

test('section titles become a column, and a mapping that does not use it accepts a file without sections', async () => {
  const read = async csv => (await readDocument(text(csv, 'x.csv'))).tables[0];
  const sections = found => [found.sectionColumn, found.rows.filter(row => !row.problem).map(row => row.cells.at(-1))];
  const list = await read('Code,Size,Price\nBolts,,\nA1,M4,1.00\nA2,M5,1.20\nTotal,2,\nNuts (continued),,\nImperial,,\nB1,1/4,0.10\n* Prices can change,,\nB2,1/2,0.20\n');
  assert.deepEqual(sections(list), ['Section', ['Bolts', 'Bolts', 'Nuts / Imperial', 'Nuts / Imperial']]);
  assert.deepEqual([list.columns, list.columnIndexes], [['Code', 'Size', 'Price', 'Section'], [0, 1, 2, -1]]);
  assert.ok(list.rows.every(row => row.cells.length === 4));
  // The title over the first header is a section only if the header comes again under the next title.
  assert.deepEqual(sections(await read('Bolts,,\nCode,Size,Price\nA1,M4,1.00\nNuts,,\nCode,Size,Price\nB1,1/4,0.10\n')), ['Section', ['Bolts', 'Nuts']]);
  assert.equal((await read('Price list,,\nCode,Size,Price\nA1,M4,1.00\nNuts,,\nB1,1/4,0.10\n')).sectionColumn, undefined);
  assert.equal((await read('Code,Section,Price\nBolts,,\nA1,x,1.00\nNuts,,\nB1,y,0.10\n')).sectionColumn, 'Section title');

  const schema = { name: 's', columns: [{ name: 'code', type: 'string' }, { name: 'price', type: 'number' }] };
  const mapping = { version: 1, schema: 's', engine: 'rules', fields: { code: { op: 'text', source: 'Code' }, price: { op: 'number', source: 'Price' } } };
  const approved = approveMapping({ schema, table: list, mapping, reviewed: ['code', 'price'] });
  const plain = await read('Code,Size,Price\nA1,M4,1.00\n');
  assert.equal((await applyMapping({ schema, table: plain, approved })).ready, true);
  const used = approveMapping({ schema, table: list, mapping: { ...mapping, fields: { ...mapping.fields, code: { op: 'text', source: 'Section' } } }, reviewed: ['code', 'price'] });
  await assert.rejects(applyMapping({ schema, table: plain, approved: used }), { code: 'SOURCE_CHANGED' });
});
