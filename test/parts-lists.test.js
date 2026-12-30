import test from 'node:test';
import assert from 'node:assert/strict';
import { readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { buildTables } from '../dist/tables.js';
import { profileTable } from '../dist/profile.js';
import { readWorksheet } from '../dist/convert/xlsx.js';
import { table, workbook, zip } from './helpers.js';

const sheet = (rows, merges = []) => buildTables([{ kind: 'sheet', heading: 'Sheet1', sheet: 'Sheet1', rows, merges: merges.map(([rowIndex, from, to]) => ({ rowIndex, from, to })) }]).tables;
const answer = (target, source) => ({ target, why: 'ok', op: 'number', source, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 0.95 });
const fake = fields => ({ name: 'fake', async complete() { return { output: { fields } }; } });

test('a form above the names of the columns is not the header', () => {
  const [found] = sheet([
    ['Parts of the Lantern', null, null, null, null, null],
    ['Total price:', null, 'Edited by:', 'Avery', 'Date:', '2026.3.04'],
    ['Version:', 'v1.2', 'Checked by:', 'Quinn', 'Date:', '2026.3.05'],
    ['Number', 'Part Number', 'Part Name', 'Material', 'Quantity', 'Unit'],
    ['Body v1.0', null, null, null, null, null],
    [1, 'KT-01', 'Arm', 'Steel', 2, 'pcs'], [2, 'KT-02', 'Plate', 'Steel', 4, 'pcs'], [3, 'KT-03', 'Cover', 'Brass', 1, 'pcs']
  ]);
  assert.deepEqual([found.headerRow, found.headerSuspect, found.columns], [4, false, ['Number', 'Part Number', 'Part Name', 'Material', 'Quantity', 'Unit']]);
  // Without a complete row of names, nothing moves.
  assert.equal(sheet([['Name:', 'Avery', 'Date:', '2026.3.04'], ['Kettle', 'steel', 'large', 'red'], ['Ladder', 'wood', 'small', 'blue']])[0].headerRow, 1);
  assert.equal(sheet([['Part:', 'Quantity:', 'Unit:'], ['Kettle', 2, 'pcs'], ['Ladder', 1, 'pcs']])[0].headerRow, 1);
});

test('a full row of names below a caption, a legend or labels of groups is the header', () => {
  const names = ['Item', 'Designator', 'Quantity', 'Part number', 'Description', 'Manufacturer', 'Value', 'Footprint'];
  const data = [[1, 'C1, C2', 2, 'KT-104', 'Capacitor 100nF', 'Kettle Works', '100n', '0603'], [2, 'R1', 1, 'KT-222', 'Resistor 10k', 'Kettle Works', '10k', '0402'], [3, 'U1', 1, 'KT-900', 'Lamp driver', 'Lantern Parts', null, 'SOT-23']];
  const header = (above, merges) => { const [found] = sheet([...above, names, ...data], merges); return [found.headerRow, found.headerSuspect, found.rows.length, found.columns[1]]; };
  const blank = Array(8).fill(null);
  const caption = [['Board: Lantern', null, null, 'Revision: 1', null, null, null, null], ['File: lantern_v1', null, null, 'Set: 1', 'Date: 4 March', null, null, null]];
  assert.deepEqual(header(caption, [[0, 0, 2], [1, 0, 2]]), [3, false, 3, 'Designator']);
  const totals = [['Lantern', ...Array(7).fill(null)], ['Total for 3 sets', 174.87, null, null, null, 'Per set', 37.91, null]];
  assert.deepEqual(header(totals), [3, false, 3, 'Designator']);
  const legend = [[null, null, 'Parts list', ...Array(5).fill(null)], [null, null, 'Lantern board', ...Array(5).fill(null)], blank, [null, null, null, '= Not placed', ...Array(4).fill(null)], blank];
  assert.deepEqual(header(legend), [6, false, 3, 'Designator']);
  const groups = [[null, 'Parts to buy', null, 'Project', null, null, null, null], [null, 'Identification', null, null, null, null, 'Customer', 'Pieces']];
  assert.deepEqual(header(groups, [[0, 1, 2], [1, 1, 5]]), [3, false, 3, 'Designator']);
  // A small table that stands apart is not a caption, and a row of names with as many cells above it stays data.
  const apart = sheet([['Board', 'Count', 'Cost', ...Array(5).fill(null)], ['Lantern', 10, 110, ...Array(5).fill(null)], blank, names, ...data]);
  assert.ok(apart.some(found => found.rows.some(({ cells }) => cells[0] === 'Lantern' && cells[1] === 10)));
  assert.equal(sheet([names, ...data, ['Item', 'Reference', 'Quantity', 'Value', 'Description', 'Supplier', 'Price', 'Unit']])[0].headerRow, 1);
});

test('a blank row inside a form, or a total above the names, does not hide the names', () => {
  const names = ['Description', 'Case', 'Quantity', 'Designator', 'Manufacturer', 'Part number'];
  const data = [['Capacitor 100nF', '0603', 2, 'C1, C2', 'Kettle Works', 'KT-104'], ['Resistor 10k', '0402', 1, 'R1', 'Kettle Works', 'KT-222'], ['Lamp driver', 'SOT23', 1, 'U1', 'Lantern Parts', 'KT-900']];
  const blank = Array(6).fill(null);
  const form = [[null, null, 'Component list', null, 'Lantern', null], [null, null, 'Project:', null, 'Lantern', '01-02'], [null, null, 'Version:', null, '1.0', null], blank, [null, null, 'Report Date:', '12/3/2025', '4:19:52 PM', null], [null, null, 'Print Date:', '2025-12-03', '2025-12-03 16:21', null]];
  const [found] = sheet([...form, names, ...data]);
  assert.deepEqual([found.headerRow, found.headerSuspect, found.columns, found.rows.length], [7, false, names, 3]);
  // A form beside the columns of the names stays a table of its own.
  const wide = row => [...row, ...Array(9 - row.length).fill(null)];
  const beside = sheet([['Site:', 'Lantern', 'County:', 'Franklin'], ['City:', 'Kettle'], [], ['Number:', '25-01'], ['Bid date:', '2025-12-03']].map(wide).concat([[null, null, null, ...names]], data.map(row => [null, null, null, ...row]))).map(found => found.columns);
  assert.ok(!beside.some(columns => columns.includes('Designator') && columns.includes('Column 1')));
  // The amount of a total is not part of a name, so it does not go into a request.
  const parts = [[2, 'Motor', 'https://example.com/1', 160, null, null], [4, 'Rod', 'https://example.com/2', 22, null, null], [1, 'Plate', 'https://example.com/3', 12.5, null, null]];
  const [listed] = sheet([[null, null, null, null, 'Total', 194.5], ['quantity', 'Hardware', 'link', '$$', null, null], ...parts]);
  assert.deepEqual([listed.headerRow, listed.headerSuspect, listed.columns.slice(0, 4), listed.rows.length], [2, false, ['quantity', 'Hardware', 'link', '$$'], 3]);
  assert.ok(!listed.columns.some(name => /194/.test(name)));
  // Numbers that are names of columns still join with the names in the next row.
  assert.deepEqual(sheet([['Part', null, 10, 20, 30], [null, 'Material', null, null, null], ['Bolt', 'steel', 4, 5, 6], ['Nut', 'brass', 7, 8, 9]])[0].columns, ['Part', 'Material', '10', '20', '30']);
});

test('a second list with the same names in other columns is a table of its own', () => {
  const rows = [
    ['Part number', 'Description', 'Price', 'Pieces', 'Shop', 'Link'],
    ['KT-1', 'Motor', 34, 1, 'Lantern shop', 'https://example.com/1'], ['KT-2', 'Rod', 7, 2, 'Lantern shop', 'https://example.com/2'],
    ['Lantern stand', null, null, null, null, null], ['Total for the stand', 180.37, null, null, null, null],
    ['Part number', 'Description', 'Pieces', 'Shop', 'Link', 'Price'],
    ['KT-7', 'Plate', 3, 'Kettle shop', 'https://example.com/7', 12], ['KT-8', 'Bolt', 8, 'Kettle shop', 'https://example.com/8', 1]
  ];
  assert.deepEqual(sheet(rows).map(found => [found.columns.slice(2), found.rows.length]), [[rows[0].slice(2), 4], [rows[5].slice(2), 2]]);
  // The same names in the same columns only repeat the header.
  assert.equal(sheet([...rows.slice(0, 5), rows[0], ...rows.slice(1, 3)]).length, 1);
  // Words in another order are not names of columns.
  const turns = ['North', 'East', 'South', 'West'];
  assert.equal(sheet([0, 1, 2, 3, 1, 2].map(by => [...turns.slice(by), ...turns.slice(0, by)])).length, 1);
});

test('a column of texts stays out of an optional number, so that it does not stop each row', async () => {
  const rows = [['1', 'Lamp', 'FREE'], ['2', 'Rod', 'Kettle shop - $3.33'], ['1', 'Plate', 'on hand'], ['4', 'Bolt', '0.10'], ['1', 'Cap', 'on hand']];
  const price = async (required, list) => {
    const schema = { name: 'parts', columns: [{ name: 'quantity', type: 'number' }, { name: 'unit_price', type: 'number', required }] };
    return (await suggestMapping({ schema, table: table(['Pieces', 'Part', 'Cost'], list), provider: fake([answer('quantity', 'c1'), answer('unit_price', 'c3')]) })).fields.unit_price;
  };
  const left = await price(false, rows);
  assert.deepEqual([left.op, left.status], ['skip', 'review']);
  assert.match(left.why, /Only 1 of 5 cells in the column "Cost" can be read as a number/);
  assert.equal((await price(true, rows)).source, 'Cost');
  assert.equal((await price(false, rows.map(([a, b, c], index) => [a, b, index < 3 ? '$1.50' : c]))).source, 'Cost');
});

test('names under the title of a group show their common words in a masked request', async () => {
  const groups = ['Kettle set', null, null, null, 'Lantern shop', null, 'Ladder shop', null];
  const rows = [groups, ['Refs', 'Value', 'Footprint', 'Qty', 'Unit price', 'Order code', 'Unit price', 'Order code'], ['C1', '100n', 'RESC1608X55', '2 pcs', 'on request', 'KT-1', 'ask', 'L1'], ['R1', '10k', 'CAPC1005X30', '1 pcs', 'on request', 'KT-2', 'ask', 'L2'], ['R2', '22k', 'SOIC127P600X175-8', 1, 0.3, 'KT-3', 0.2, 'L3']];
  const [found] = sheet(rows, [[0, 0, 3], [0, 4, 5], [0, 6, 7]]);
  assert.deepEqual([found.headerSuspect, found.columns[2]], [true, 'Kettle set Footprint']);
  let sent;
  const provider = { name: 'fake', async complete(request) { sent ??= JSON.parse(request.input).source.columns; return { output: { fields: [] } }; } };
  await suggestMapping({ schema: { name: 'parts', columns: [{ name: 'package', type: 'string' }, { name: 'quantity', type: 'number' }] }, table: found, provider });
  assert.deepEqual(sent.map(column => column.name).slice(0, 4), ['Aaaaaa aaa Refs', 'Aaaaaa aaa Value', 'Aaaaaa aaa Footprint', 'Aaaaaa aaa Qty']);
  assert.deepEqual(sent[2].looks, ['package codes']);
});

test('a title or a section label that starts in the second column is not a name', () => {
  const names = [null, 'Reference Designator', 'Requested Quantity 1', 'Manufacturer Name', 'Description', 'Accept Substitutes?'];
  const [first] = sheet([
    [null, 'Order template', null, null, null, null],
    ['Item #', '*Designator', '*Qty', 'Manufacturer', 'Description / Value', 'Your Instructions'],
    [101, 'J1', 1, 'Kettle Works', 'Socket', 'x'], [102, 'J2', 4, 'Kettle Works', 'Plug', 'y'], [103, 'R1', 2, 'Lantern Parts', 'Resistor', 'z']
  ], [[0, 1, 5]]);
  assert.deepEqual([first.columns[1], first.headerSuspect], ['*Designator', false]);
  const [pod] = sheet([[null, 'Rear pod', null, null, null, null], names, [201, 'J1', 5, 'Kettle Works', 'Socket', 'Y'], [202, 'U1', 1, 'Lantern Parts', 'Driver', 'Y']]);
  assert.deepEqual([pod.titles, pod.columns], [['Rear pod'], ['Column 1', ...names.slice(1)]]);
  // A merged label over names that say nothing alone stays a part of the names.
  assert.deepEqual(sheet([[null, 'Hours', null, null], ['Name', 1, 2, 3], ['Avery', 8, 7, 8], ['Quinn', 6, 8, 8]], [[0, 1, 3]])[0].columns, ['Name', 'Hours 1', 'Hours 2', 'Hours 3']);
});

test('one name that is merged over two columns names both', () => {
  const [found] = sheet([['Part', null, 'Pieces', 'Price'], ['Frame', 'Top plate', 1, 150], ['Frame', 'Side plate', 2, 80], ['Bolts', 'M3 bolt', 12, 0.1]], [[0, 0, 1]]);
  assert.deepEqual(found.columns, ['Part', 'Part (2)', 'Pieces', 'Price']);
  // A merged letterhead is still no row of names.
const letter = [['Kettle Works', null, null, 'Form 7', null, null, 'Page'], ['a', 'b', 'c', 'd', 'e', 'f', 'g'], ['h', 'i', 'j', 'k', 'l', 'm', 'n']];
  assert.deepEqual([sheet(letter, [[0, 0, 2], [0, 3, 5]])[0].columns[1], sheet(letter, [[0, 0, 2], [0, 3, 5]])[0].headerSuspect], ['Kettle Works (2)', true]);
});

test('a column without a name and an amount from merged cells go to a person', async () => {
  const schema = { name: 'parts', columns: [{ name: 'quantity', type: 'number', description: 'How many are needed' }, { name: 'total_price', type: 'number', description: 'Price of the line' }] };
  const rows = [['Top', '3', '150'], ['Side', '9', '150'], ['Bolt', '12', '4']];
  const of = async (columns, notes) => { const { fields } = await suggestMapping({ schema, table: table(columns, rows, { notes }), provider: fake([answer('quantity', 'c2'), answer('total_price', 'c3')]) }); return [fields.quantity.status, fields.total_price.status]; };
  assert.deepEqual(await of(['Part', 'Pieces', 'Sum'], []), ['ok', 'ok']);
  assert.deepEqual(await of(['Part', 'Column 2', 'Sum'], []), ['review', 'ok']);
  // A number is no name either.
  assert.deepEqual(await of(['Part', 'Pieces', '37.91'], []), ['ok', 'review']);
  assert.deepEqual(await of(['Part', 'Pieces', 'Sum'], ['Cells that are merged down a column were repeated on each row that they cover.']), ['ok', 'review']);
});

test('designators with the mark of their board are known', () => {
  assert.deepEqual(profileTable(table(['x', 'y'], [['main_C18/main_C19', 'a'], ['main_R6/main_R18', 'b'], ['top_U7', 'c'], ['top_C2', 'd']]))[0].looks, ['reference designators']);
});

test('empty cells at the right side do not count for the limit of columns, and values do', async () => {
  const names = ['Part', 'Pcs', 'Note'];
  const wide = (last, value) => [...Array(last - names.length).fill({ xml: '<c r="REF" s="1"/>' }), value];
  const read = value => readDocument({ bytes: workbook({ List: [[...names, ...wide(1500, value)], ['Lamp holder', 2, 'hall', ...wide(1500, value)], ['Kettle lid', 5, 'steel']] }), fileName: 'list.xlsx' });
  for (const empty of [{ xml: '<c r="REF" s="1"/>' }, { xml: '<c r="REF" t="inlineStr"><is><t> </t></is></c>' }]) {
    const [found] = (await read(empty)).tables;
    assert.deepEqual([found.columns, found.rows.length], [names, 2]);
  }
  await assert.rejects(read('oak'), { code: 'LIMIT_EXCEEDED' });
});

test('a row filled to the last column of the sheet keeps one copy, with a note', () => {
  const limits = { maxColumns: 512, maxCells: 100_000, maxRows: 100 };
  const letters = index => (index >= 26 ? letters(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + (index % 26));
  const read = (rows, notes) => readWorksheet(`<worksheet><sheetData>${rows.map((cells, r) => `<row r="${r + 1}">${cells.map((value, c) => value === null ? '' : `<c r="${letters(c)}${r + 1}" t="str"><v>${value}</v></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`,
    { shared: [], styles: new Map(), date1904: false, limits, budget: { cells: 0, rows: 0 }, fail: code => { throw new Error(code); }, notes });
  const filled = (length, change = {}) => Object.assign(Array.from({ length }, (_, index) => index < 2 ? ['Kettle', '7'][index] : ['Lamp', '2', null, 'oak'][(index - 2) % 4]), change);
  const notes = [];
  const { rows } = read([['Part', 'Pcs'], filled(16_384), ['Ladder', '1']], notes);
  assert.deepEqual(rows, [['Part', 'Pcs', null, null, null, null], ['Kettle', '7', 'Lamp', '2', null, 'oak'], ['Ladder', '1', null, null, null, null]]);
  assert.deepEqual(notes, ['Row 2 repeats the same 4 cells up to the last column of the sheet. The copies from column G on were left out.']);
  // Another value past the limit, copies that end before the last column, and a caller that takes no notes.
  for (const cells of [filled(16_384, { 9000: 'maple' }), filled(900), filled(16_390)]) assert.throws(() => read([['Part'], cells], []), /LIMIT_EXCEEDED/);
  assert.throws(() => read([['Part'], filled(16_384)]), /LIMIT_EXCEEDED/);
  assert.deepEqual(read([filled(500)], []).rows, [filled(500)]);
});

test('a workbook with a row filled to the last column is read, and the table shows the note', async () => {
  const filled = Array.from({ length: 16_384 }, (_, index) => ['Lamp', 2, 'oak'][index % 3]);
  const [found] = (await readDocument({ bytes: workbook({ List: [['Part', 'Pcs', 'Note'], ['Kettle', 5, 'steel'], filled, ['Ladder', 1, 'wood']] }), fileName: 'list.xlsx' })).tables;
  assert.deepEqual([found.columns, found.rows.map(row => row.cells)], [['Part', 'Pcs', 'Note'], [['Kettle', 5, 'steel'], ['Lamp', 2, 'oak'], ['Ladder', 1, 'wood']]]);
  assert.ok(found.notes.includes('Row 3 repeats the same 3 cells up to the last column of the sheet. The copies from column D on were left out.'));
});

test('merged cells show that two rows are one header, so its names are not masked', async () => {
  const read = async merged => (await readDocument({ bytes: workbook({ Prices: [
    ['No.', 'Product_x000D_ name', 'Price from:', null], [null, null, 'Feb', 'Mar'],
    ['A-1', 'Kettle', 'on request', 'low'], ['A-2', 'Lamp', 'low', 'low'], ['A-3', 'Ladder', 'high', 'high']
  ] }, { sheetXml: { Prices: merged ? '<mergeCells><mergeCell ref="A1:A2"/><mergeCell ref="B1:B2"/><mergeCell ref="C1:D1"/></mergeCells>' : '' } }), fileName: 'prices.xlsx' })).tables[0];
  const found = await read(true);
  assert.deepEqual([found.headerSuspect, found.columns, found.rows.length], [false, ['No.', 'Product name', 'Price from: Feb', 'Price from: Mar'], 3]);
  // Without the merged cells, the second row can be a record.
  assert.equal((await read(false)).headerSuspect, true);
});

test('character codes of Excel are read as characters', async () => {
  const [found] = (await readDocument({ bytes: workbook({ List: [['Part', 'Note'], ['Kettle', 'two_x000D_\nlines'], ['Lamp', 'a _x005F_x000D_ code'], ['Ladder', 'M_x00D8_LLER']] }), fileName: 'list.xlsx' })).tables;
  assert.deepEqual(found.rows.map(row => row.cells[1]), ['two\nlines', 'a _x000D_ code', 'MØLLER']);
});


/** A workbook with one sheet part, and the sheet tags and the zip comment that the test gives. */
const written = (tags, comment) => ({ fileName: 'list.xlsx', bytes: zip([
  ['[Content_Types].xml', '<Types/>'], ['xl/workbook.xml', `<workbook><sheets>${tags}</sheets></workbook>`],
  ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>'],
  ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>Part</v></c><c r="B1" t="str"><v>Pcs</v></c></row><row r="2"><c r="A2" t="str"><v>Kettle</v></c><c r="B2"><v>5</v></c></row></sheetData></worksheet>']
], comment) });

test('a workbook with a missing sheet, another prefix or a comment behind the zip file is read', async () => {
  const good = '<sheet name="Stock" sheetId="1" r:id="rId1"/>', missing = '<sheet name="Old" sheetId="2" r:id="rId2"/>';
  const read = async (...from) => { const { tables, warnings } = await readDocument(written(...from)); return [tables.map(found => [found.sheet, found.rows[0].cells]), warnings]; };
  const stock = [['Stock', ['Kettle', 5]]];
  assert.deepEqual(await read(`${missing}${good}`), [stock, ['The sheet Old is not in the file. The other sheets were read.']]);
  assert.deepEqual(await read('<sheet xmlns:ns="urn:rel" name="Stock" sheetId="1" ns:id="rId1"/>'), [stock, []]);
  for (const comment of ['x'.repeat(200), `PK\x05\x06${'x'.repeat(65_531)}`]) assert.deepEqual(await read(good, comment), [stock, []]);
  const { bytes } = written(good);
  assert.equal((await readDocument({ fileName: 'list.xlsx', bytes: Buffer.concat([bytes, Buffer.alloc(300, 'x')]) })).tables[0].sheet, 'Stock');
  await assert.rejects(readDocument(written(missing)), { code: 'INVALID_FILE' });
});

test('names over columns of numbers are a header, also if one name comes again below it', () => {
  const rows = names => [names, ['Tea', 'MI', 120, '500 g', 7.5], ['Coffee', 'MI', 121, '1 kg', 18], ['Cocoa', 'MI', 122, '250 g', 5.25]];
  assert.equal(sheet(rows(['Group', 'MI', 'Order no.', 'Pack', 'Shelf price']))[0].headerSuspect, false);
  // Two rows of names without merged cells.
  const [two] = sheet([['Item', 'State', null, 'Pack', null], [null, null, 'Order no.', null, 'Shelf price'], ...rows([]).slice(1)]);
  assert.deepEqual([two.headerSuspect, two.columns], [false, ['Item', 'State', 'Order no.', 'Pack', 'Shelf price']]);
  // A first record has numbers there too, and words over words say nothing.
  assert.equal(sheet(rows(['Tea', 'MI', 119, '100 g', 2]))[0].headerSuspect, true);
  assert.equal(sheet([['Tea', 'MI', 'green'], ['Tea', 'MI', 'black'], ['Coffee', 'OH', 'brown'], ['Cocoa', 'MI', 'dark']])[0].headerSuspect, true);
});

test('a header with repeated names is found below the lines of an order form', () => {
  const only = (column, value) => Array.from({ length: 8 }, (_, index) => index === column ? value : null);
  const [found] = sheet([
    only(2, 'Seedlings and order form'), only(2, 'www.example.com/seedlings'), only(2, 'orders@example.com'), only(2, 'Phone: 555-0100'), only(1, 'Company:'), only(1, 'Notes:'),
    ['Do you want labels?', null, null, null, 'Next crop', null, null, null],
    ['Botanical name', 'Size', 'Flat price', 'In stock now', 'Qty', 'Date', 'Qty', 'Date'],
    only(0, 'Perennials'), ['Yarrow', 72, 82.5, 26, 6, '2026-05-17', 24, '2026-08-02'], ['Aster', 72, 82.5, 2, 7, '2026-02-22', 13, '2026-05-10'], ['Sage', 50, 93.4, 0, 9, '2026-08-23', 10, '2027-04-10'],
    only(0, 'Grasses'), ['Sedge', 72, 60, 5, 1, '2026-05-17', 2, '2026-08-02'], ['Fescue', 72, 61, 5, 1, '2026-05-17', 2, '2026-08-02']
  ]);
  assert.deepEqual([found.headerRow, found.headerSuspect, found.columns], [8, false, ['Botanical name', 'Size', 'Flat price', 'In stock now', 'Qty', 'Date', 'Qty (2)', 'Date (2)', 'Section']]);
  assert.deepEqual(found.rows.filter(row => !row.problem).map(row => [row.cells[0], row.cells.at(-1)]), [['Yarrow', 'Perennials'], ['Aster', 'Perennials'], ['Sage', 'Perennials'], ['Sedge', 'Grasses'], ['Fescue', 'Grasses']]);
});

const styled = '<styleSheet><fonts><font><sz val="10"/></font><font><b/><sz val="10"/></font></fonts><fills><fill/><fill/><fill/></fills><cellXfs><xf fontId="0" fillId="0"/><xf fontId="1" fillId="2"/></cellXfs></styleSheet>';
const bold = value => ({ xml: `<c r="REF" s="1" t="inlineStr"><is><t>${value}</t></is></c>` });
const plants = title => [
  ['Name', 'Uses', 'Notes'], [title('Trees'), null, null], ['Bare roots 10, potted 15', null, null],
  ['Plum', 'Fruit', 'Hardy'], ['Oak', 'Shade', 'Slow'], ['Mulberry', null, null], ['Sweet fern', null, null], ['Birch', 'Shade', 'Fast'],
  [title('Perennials'), title('Potted plants cost 2 to 12 each, by the size of the pot'), null], ['Sedum', 'Cover', 'Hardy'], ['Thyme', 'Kitchen', 'Low'], ['Mint', 'Tea', 'Spreads'], ['Call us for more', null, null]
];

test('a name alone is a record if the sheet shows its titles in another font', async () => {
  const read = async title => (await readDocument({ bytes: workbook({ Plants: plants(title) }, { styles: styled }), fileName: 'plants.xlsx' })).tables[0];
  const found = await read(bold);
  assert.deepEqual(found.rows.filter(row => !row.problem).map(row => [row.cells[0], row.cells.at(-1)]), [
    ...['Plum', 'Oak', 'Mulberry', 'Sweet fern', 'Birch'].map(name => [name, 'Trees']), ...['Sedum', 'Thyme', 'Mint'].map(name => [name, 'Perennials'])
  ]);
  assert.deepEqual(found.rows.filter(row => row.problem).map(row => row.cells[0]), ['Trees', 'Bare roots 10, potted 15', 'Perennials', 'Call us for more']);
  // Without another font, a row with one value is set aside as before.
  assert.ok((await read(value => value)).rows.find(row => row.cells[0] === 'Mulberry').problem);
  // A sheet in which each record has a number: a line without one is a title, in any font.
  const [stock] = buildTables([{ kind: 'sheet', heading: 'S', sheet: 'S', faces: ['b1/0', 'b1/0', ...Array(4).fill('0/0'), '0/0', '0/0', '0/0'], rows: [['Name', 'Shelf', 'Pcs'], ['Tools', null, null], ['Saw', 'A', 1], ['Drill', 'B', 2], ['File', 'C', 3], ['Hammer', 'C', 4], ['Garden', null, null], ['Rake', 'D', 5], ['Hoe', 'D', 6]] }]).tables;
  assert.equal(stock.rows.find(row => row.cells[0] === 'Garden').cells.at(-1), null);
  assert.equal(stock.rows.find(row => row.cells[0] === 'Rake').cells.at(-1), 'Garden');
});

test('the numbers of lots count up from one, but they name the lots', () => {
  const looks = name => profileTable(table([name, 'Item'], [1, 2, 3, 4, 5].map(number => [number, 'Lamp'])))[0].looks;
  assert.deepEqual([looks('Lot number'), looks('No.'), looks('Item')], [[], ['row numbers'], ['row numbers']]);
});
