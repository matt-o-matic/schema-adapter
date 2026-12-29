// Conversion details, limits and hostile files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, proposeSchema, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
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

test('two tables one below the other are read with their own names', async () => {
  const tables = async (csv, options) => (await readDocument(text(csv, 'x.csv'), options)).tables;
  const rows = table => table.rows.filter(row => !row.problem).map(row => row.cells);
  const plain = await tables('Code,Size,Price\nA1,M4,1.00\nA2,M5,2.00\n\nName,Phone,Balance\nBob,555-1234,20\nAnn,555-1235,30\n');
  assert.deepEqual(plain.map(table => [table.id, table.columns, table.headerRow, table.rows.map(row => row.row)]), [['T1', ['Code', 'Size', 'Price'], 1, [2, 3]], ['T2', ['Name', 'Phone', 'Balance'], 5, [6, 7]]]);
  assert.ok(plain.every(table => /one below the other/.test(table.notes.join(' '))));

  // The titles above the second header belong to it. A total of the first table does not.
  const titled = await tables('Parts,,\nCode,Size,Price\nA1,M4,1.00\nA2,M5,2.00\n,,3.00\n\nServices,,\n2026,,\nService,Hours,Rate\nPaint,2,20.00\nWeld,3,30.00\n');
  assert.deepEqual(titled.map(table => [table.label, table.titles, table.headerRow, table.rows.length]), [['Parts', ['Parts'], 2, 3], ['Services', ['Services', '2026'], 9, 2]]);

  // Records with one value under the first table are not titles of the second one.
  const short = await tables('Item,Price\nTable,5\nCouch,\nLamp,\n\nBuyer,Item,Price\nBob,Couch,7\n');
  assert.deepEqual(short.map(table => [table.titles, table.rows.length]), [[[], 3], [[], 1]]);

  // Some names are the same, the order is not, and the names are not common words.
  assert.deepEqual((await tables('Zorb,Quill,Price\na,b,1\nc,d,2\n\nQuill,Zorb,Price\nb,a,1\n')).map(table => table.columns[0]), ['Zorb', 'Quill']);
  assert.deepEqual((await tables('Zorb,Quill,Vint\na,b,1\nc,d,2\n\nTrell,Mirk,Sool\ne,7,f\ng,8,h\n')).map(table => table.columns[1]), ['Quill', 'Mirk']);

  const wide = workbook({ Stock: [['Code', 'Size', 'Price'], ['A1', 'M4', 1], ['A2', 'M5', 2], [], ['Region', null, null], ['Name', 'Sales', null], [null, 'Q1', 'Q2'], ['Bob', 5, 6], ['Ann', 7, 8]] }, { sheetXml: { Stock: '<mergeCells><mergeCell ref="A6:A7"/><mergeCell ref="B6:C6"/></mergeCells>' } });
  const { tables: sheets } = await readDocument({ bytes: wide, fileName: 'x.xlsx' });
  assert.deepEqual(sheets.map(table => [table.label, table.sheet, table.columns]), [['Stock', 'Stock', ['Code', 'Size', 'Price']], ['Stock, part 2', 'Stock', ['Name', 'Sales Q1', 'Sales Q2']]]);

  // The caller can correct each part by its id or its label.
  assert.deepEqual((await tables('Code,Size,Price\nA1,M4,1.00\nA2,M5,2.00\n\nName,Phone,Balance\nBob,555-1234,20\n', { headerRows: { T2: 'none' } })).map(table => [table.columns[0], rows(table).length]), [['Code', 2], ['Column 1', 2]]);
});

test('a table stays whole if there is no evidence for a second header', async () => {
  const read = async csv => (await readDocument(text(csv, 'x.csv'))).tables;
  // A record without a price after a blank row, and a list of fields in groups.
  for (const csv of [
    'Code,Size,Price\nA1,M4,1.00\n\nLabour,hourly,TBD\nA2,M5,2.00\nA3,M6,3.00\n',
    'Code,Size,Price\nA1,M4,1.00\nNuts,,\nNut,hex,TBD\nA2,M5,2.00\nA3,M6,3.00\n',
    'Field,Type,Description\nname,text,Name of the item\nprice,number,Unit price\n\nquantity,number,Quantity per unit\ndate,date,Date of the order\n\nstatus,text,Order status\ncity,text,City\n',
    'Field,Type,Length\nname,text,20\ncode,text,8\n\ntype,text,\ncity,text,40\nzone,text,2\n'
  ]) {
    const found = await read(csv);
    assert.equal(found.length, 1, csv);
    assert.equal(found[0].rows.length, csv.trim().split('\n').filter(Boolean).length - 1, csv);
  }
  assert.match((await read('Code,Size,Price\nA1,M4,1.00\n\nLabour,hourly,TBD\nA2,M5,2.00\nA3,M6,3.00\n'))[0].notes.join(' '), /Row 4 can be the header of another table/);

  // The same header again is not a new table, and it can leave out a name.
  const [again, ...others] = await read('date,id,batch,q1,q2,done\n2026-01-01,a,b,1,2,x\n\ndate,id,batch,q1,q2,\n2026-02-01,a,b,3,4,\n');
  assert.deepEqual([others.length, again.rows.map(row => row.row)], [0, [2, 5]]);
  // A record that repeats some of the names is a record.
  assert.equal((await read('Bolt,steel,Nut,brass,x\nPin,steel,Cap,brass,y\nBolt,steel,Nut,,\nKey,steel,Ring,brass,z\n'))[0].rows.length, 3);
});

test('a letterhead does not take the place of the header', async () => {
  const [table] = (await readDocument(text(',,,INVOICE NO,\n,,,A7179,\nItem,Code,Brand,Quantity,Price\n1,B100,Acme,4,16.50\n2,B101,Acme,5,20.00\n', 'x.csv'))).tables;
  assert.deepEqual([table.columns, table.titles, table.headerSuspect], [['Item', 'Code', 'Brand', 'Quantity', 'Price'], ['INVOICE NO', 'A7179'], false]);
  const [form] = (await readDocument(text('Acme Ltd,,Report 7,,,Page A,\n1,a,b,3,4,5,6\n2,a,b,3,4,5,6\n', 'x.csv'))).tables;
  assert.equal(form.headerSuspect, true);
  assert.match(form.notes.join(' '), /Most columns have no name/);
});

test('a list that goes on in the next row stays in one cell', async () => {
  const cells = async csv => (await readDocument(text(csv, 'x.csv'))).tables[0].rows.map(row => [row.row, row.cells[2], Boolean(row.problem)]);
  assert.deepEqual(await cells('Item,Qty,Ref\n1,5,"R1,R2,"\n,,"R3,R4,"\n,,R5\n2,1,C1\n'), [[2, 'R1,R2,R3,R4,R5', false], [5, 'C1', false]]);
  assert.deepEqual(await cells('Item,Qty,Ref\n1,3,"R1, R2,"\n,,R3\n2,1,C1\n'), [[2, 'R1, R2, R3', false], [4, 'C1', false]]);
  // Without a comma, under another column, or after a blank row, it is something else.
  assert.deepEqual(await cells('Item,Qty,Ref\n1,2,"R1,R2"\n,,R3\n2,1,C1\n'), [[2, 'R1,R2', false], [3, 'R3', true], [4, 'C1', false]]);
  assert.deepEqual(await cells('Item,Qty,Ref\n1,2,"R1,"\nBolts,,\n2,1,C1\n'), [[2, 'R1,', false], [3, null, true], [4, 'C1', false]]);
  assert.deepEqual(await cells('Item,Qty,Ref\n1,2,"R1,"\n\n,,R3\n2,1,C1\n'), [[2, 'R1,', false], [4, 'R3', true], [5, 'C1', false]]);
  // The time grows with the length of the list, not with its square.
  const start = Date.now();
  const [[, long]] = await cells(`Item,Qty,Ref\n1,2,"R1,"\n${',,"R200000,"\n'.repeat(100000)}`);
  assert.equal(long.length, 3 + 100000 * 8);
  assert.ok(Date.now() - start < 15000);
});

test('titles such as "Category: Bolts" give the added column its name', async () => {
  const read = async csv => (await readDocument(text(csv, 'x.csv'))).tables[0];
  const added = table => [table.sectionColumn, table.rows.filter(row => !row.problem).map(row => row.cells.at(-1))];
  const list = await read('Code,Size,Price\nCategory: Bolts,,\nA1,M4,1.00\nCategory: Nuts,,\nB1,M5,2.00\n');
  assert.deepEqual(added(list), ['Category', ['Bolts', 'Nuts']]);
  // The label and the value can stand in two cells.
  assert.deepEqual(added(await read('Code,Size,Price\nCategory:,Bolts,\nA1,M4,1.00\nCategory:,Nuts,\nB1,M5,2.00\n')), ['Category', ['Bolts', 'Nuts']]);
  // The table has that name already, or not every title has the label.
  assert.equal((await read('Category,Size,Price\nCategory: Bolts,,\nA1,M4,1.00\nCategory: Nuts,,\nB1,M5,2.00\n')).sectionColumn, 'Category (2)');
  assert.deepEqual(added(await read('Code,Size,Price\nCategory: Bolts,,\nA1,M4,1.00\nNuts,,\nB1,M5,2.00\n')), ['Section', ['Category: Bolts', 'Nuts']]);
  assert.equal((await read('Code,Size,Price\nCount:,5,\nA1,M4,1.00\nCount:,7,\nB1,M5,2.00\n')).sectionColumn, undefined);

  const { fields } = await suggestMapping({ schema: { name: 's', columns: [{ name: 'code', type: 'string' }, { name: 'category', type: 'string' }] }, table: list });
  assert.equal(fields.category.source, 'Category');
});

test('a masked request shows the name of a section column only if its words are common', async () => {
  const requests = [];
  const provider = { name: 'spy', async complete(request) { requests.push(request.input); return { output: request.task === 'schema' ? { columns: [] } : { fields: [] } }; } };
  const schema = { name: 's', columns: [{ name: 'code', type: 'string' }, { name: 'price', type: 'number' }] };
  const file = label => text(`Code,Size,Price\n${label}: 2025,,\nA1,M4,1.00\n${label}: 2026,,\nB1,M5,2.00\n`, 'x.csv');
  const sent = async (label, share) => {
    requests.length = 0;
    const { tables: [table] } = await readDocument(file(label));
    assert.equal(table.sectionColumn, label);
    await suggestMapping({ schema, table, provider, share });
    await proposeSchema(file(label), { provider, share });
    assert.equal(requests.length, 3); // two for the mapping, one for the schema
    return requests.join('\n');
  };
  const masked = await sent('Avery Jones', 'masked');
  assert.doesNotMatch(masked, /avery|jones/i);
  assert.match(masked, /"Section"/);
  assert.match(await sent('Product category', 'masked'), /Product category/);
  assert.match(await sent('Avery Jones', 'raw'), /Avery Jones/);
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

test('a text file with a few damaged characters is read with a warning, and a binary file is refused', async () => {
  const rows = Array.from({ length: 30 }, (_, index) => `${index + 1},Baker\x1as rack no. ${index + 1},${index + 3}.50`);
  const read = text => readDocument({ bytes: Buffer.from(text), fileName: 'stock.csv' });
  const { tables: [table], warnings } = await read(`Id,Name,Price\n${rows.join('\n')}\n`);
  assert.deepEqual([table.columns, table.rows.length, table.rows[0].cells], [['Id', 'Name', 'Price'], 30, ['1', 'Baker\ufffds rack no. 1', '3.50']]);
  assert.ok(warnings.includes('30 characters are damaged in the file and show as \ufffd. The program that wrote the file lost them, often quotes or dashes.'));
  await assert.rejects(read('Id,Name\n1,a\0b\n'), { code: 'SIGNATURE_MISMATCH' });
  await assert.rejects(read(`Id,Name\n1,${'\x02\x03ab'.repeat(20)}\n`), { code: 'INVALID_FILE' });
});
