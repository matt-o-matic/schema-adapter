// Reading PDF pages with text together with a model. The documents are made up, and the model is a function.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { proposeSchema, readDocument } from '@matt-o-matic/schema-adapter';
import { buildTables } from '../dist/tables.js';
import { drawPdf, ruled, sample } from './helpers.js';

const line = (y, xs, texts, size) => texts.flatMap((text, index) => text ? [['t', xs[index], y, text, size]] : []);
const cells = table => table.rows.map(row => row.cells.map(cell => cell ?? ''));

/** The numbers of the pieces in a request, by their text. The last question can hold an answer, which is left out. */
function numbersOf(input) {
  const ids = new Map();
  for (const [, id, text] of input.split('\n\nYour last answer')[0].matchAll(/(\d+) \[[^\]]*\] (.+?)(?= \| |\n|$)/g)) ids.set(text, [...ids.get(text) ?? [], id]);
  return ids;
}

/** Turns tables of texts into an answer. A cell is the text of a piece, a list of them, or `{ use }` for a piece that was used before. */
function answer(input, tables, differs = []) {
  const ids = numbersOf(input), last = new Map();
  const one = text => {
    if (text.use) return last.get(text.use);
    if (/^#/.test(text)) return text.slice(1);
    const id = ids.get(text)?.shift();
    assert.ok(id, `no piece "${text}"`);
    last.set(text, id);
    return id;
  };
  const cell = value => value === '' ? '' : [value].flat().map(one).join(' ');
  return { tables: tables.map(({ title = '', columns, rows, leftOut = '' }) => ({ title: cell(title), columns: columns.map(cell), rows: rows.map(row => row.map(cell)), leftOut: cell(leftOut) })), differs: cell(differs) };
}

/** A provider that gives the replies one after the other, and then the last one again. A reply gets the request. */
function model(...replies) {
  const seen = [];
  return { seen, name: 'fake', async complete(request) { seen.push(request); return { output: replies[Math.min(seen.length, replies.length) - 1](request) }; } };
}
const readPages = provider => ({ provider, sendDocument: true });

const XS = [50, 150, 330, 420], NAMES = ['Article', 'Name', 'Size', 'Price'];
const ROWS = [['K-100', 'Wall hook', '20 mm', '4.10'], ['K-200', 'Door hook', '35 mm', '5.20'], ['K-300', 'Coat rail', '60 mm', '9.90'], ['K-400', 'Towel rail', '80 mm', '12.40']];
const simple = () => drawPdf([[...line(100, XS, NAMES), ...ROWS.flatMap((row, index) => line(120 + index * 14, XS, row))]]);
const right = ({ input }) => answer(input, [{ columns: NAMES, rows: ROWS }]);

test('a page with text leaves only with a provider and consent', async () => {
  const provider = model(right);
  for (const [option, code] of [[{}, 'PROVIDER_REQUIRED'], [{ provider }, 'CONSENT_REQUIRED'], [{ provider, sendDocument: 'yes' }, 'CONSENT_REQUIRED']]) {
    await assert.rejects(readDocument(simple(), { readPages: option }), { code });
  }
  await readDocument(sample('orders.csv'), { readPages: readPages(provider) });
  await readDocument(drawPdf([[['t', 50, 100, 'A page of prose has no table'], ['t', 50, 114, 'and is not sent.']]]), { readPages: readPages(provider) });
  assert.equal(provider.seen.length, 0);
});

test('one reading is enough if it agrees with the rules', async () => {
  const provider = model(right), { tables, warnings } = await readDocument(simple(), { readPages: readPages(provider) });
  assert.equal(provider.seen.length, 1);
  const [{ task, images, input }] = provider.seen;
  assert.equal(task, 'read-table');
  assert.equal(images.length, 1);
  assert.equal(Buffer.from(images[0].data).subarray(1, 4).toString(), 'PNG');
  assert.match(input, /\] Wall hook/);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].columns, NAMES);
  assert.deepEqual(cells(tables[0]), ROWS);
  assert.equal(tables[0].review, null);
  assert.deepEqual(warnings, []);
  const { tables: [proposed] } = await proposeSchema(simple(), { readPages: readPages(model(right)) });
  assert.equal(proposed.columns.length, 4);
});

test('merged cells, labels of groups, titles between the rows, words and signs of one piece', async () => {
  const xs = [50, 150, 250, 330, 410], ys = [90, 110, 130, 150, 170, 190, 210, 230];
  const page = () => drawPdf([[
    ...ruled(xs, ys), ['t', 50, 70, 'Rails and hooks', 12, true],
    ...line(104, [55, 155, 255], ['Article', 'Finish', 'Price per piece']), ...line(124, [255, 335], ['white', 'black']),
    ['t', 55, 144, 'Rails for the hall', 9, true], ...line(164, [55, 255, 335], ['R-10 matt', '4.10', '5.10']), ...line(184, [55, 255, 335], ['R-20', '6.10', '7.10']),
    ['t', 55, 204, 'Hooks 12% off', 9, true], ...line(224, [55, 155, 255, 335], ['H-10', 'gloss', '1.10', '2.10'])
  ]]);
  const provider = model(({ input }) => {
    const rail = numbersOf(input).get('R-10 matt')[0];
    return answer(input, [{ title: 'Rails and hooks', columns: ['Article', 'Finish', ['Price per piece', 'white'], [{ use: 'Price per piece' }, 'black']], rows: [
      ['Rails for the hall'], [`#${rail}.1`, `#${rail}.2`, '4.10', '5.10'], ['R-20', `#${rail}.2`, '6.10', '7.10'],
      ['Hooks 12% off'], ['H-10', 'gloss', '1.10', '2.10']
    ] }]);
  });
  const { tables: [table] } = await readDocument(page(), { readPages: readPages(provider) });
  assert.deepEqual(table.columns, ['Article', 'Finish', 'Price per piece white', 'Price per piece black', 'Section']);
  assert.deepEqual(table.titles, ['Rails and hooks']);
  assert.deepEqual(cells(table).filter((_, index) => !/^Section|label/.test(table.rows[index].problem ?? '')).filter(row => row[1]), [
    ['R-10', 'matt', '4.10', '5.10', 'Rails for the hall'], ['R-20', 'matt', '6.10', '7.10', 'Rails for the hall'], ['H-10', 'gloss', '1.10', '2.10', 'Hooks 12% off']
  ]);

  // Two cells that the file writes as one text: words by ".", and signs by "#".
  const glued = [['A-1', 'Filter 60%1', '470.00'], ['A-2', 'Filter 60%2', '330.00'], ['A-3', 'Filter 60%1', '790.00']];
  const parts = ({ input }) => {
    const ids = numbersOf(input), rows = glued.map(([code, name, price]) => { const id = ids.get(name).shift(); return [ids.get(code)[0], `${id}#1-9`, `${id}#10 ${ids.get(price)[0]}`]; });
    return { tables: [{ title: '', columns: ['', '', ''], rows, leftOut: '' }], differs: '' };
  };
  const { tables: [cut] } = await readDocument(drawPdf([glued.flatMap((row, index) => line(100 + index * 14, [50, 150, 203], row))]), { readPages: readPages(model(parts)) });
  assert.deepEqual(cells(cut).map(row => row.slice(0, 3)), [['A-1', 'Filter 60%', '1 470.00'], ['A-2', 'Filter 60%', '2 330.00'], ['A-3', 'Filter 60%', '1 790.00']]);
});

test('an answer that does not fit the page is asked again with the reasons, and the rules stay if it never fits', async () => {
  const long = ({ input }) => { const all = right({ input }); all.tables[0].rows[1].push(all.tables[0].columns[0]); return all; };
  const missing = ({ input }) => { const all = right({ input }); all.tables[0].rows.splice(1, 1); return all; };
  const unknown = ({ input }) => { const all = right({ input }); all.tables[0].rows[1][0] = '999'; return all; };
  const twice = ({ input }) => { const all = right({ input }); all.tables[0].rows[2][1] = all.tables[0].rows[1][0]; return all; };
  for (const [wrong, reason] of [[long, /row 2 has 5 entries and not 4/], [missing, /"K-200" stands inside table 1/], [unknown, /there is no piece 999/], [twice, /"K-200" is in row 2 and in row 3/]]) {
    const provider = model(wrong, right), { tables: [table] } = await readDocument(simple(), { readPages: readPages(provider) });
    assert.equal(provider.seen.length, 2);
    assert.match(provider.seen[1].input, reason);
    assert.match(provider.seen[1].input, /Your last answer was/);
    assert.deepEqual(cells(table), ROWS);
    assert.equal(table.review, null);
  }
  const provider = model(long), { tables: [table], warnings } = await readDocument(simple(), { readPages: readPages(provider) });
  assert.equal(provider.seen.length, 9);
  assert.deepEqual(cells(table), ROWS);
  assert.equal(table.review.reason, 'read-by-rules');
  assert.match(warnings.join(' '), /come from the rules/);
});

test('a page gets more readings if the first one differs from the rules, and what stands alone gets a mark', async () => {
  // The rules take the two lines of a name for two rows, or the model does. A made-up difference is enough here.
  const swap = at => ({ input }) => { const all = right({ input }), rows = all.tables[0].rows; [rows[at][2], rows[at + 1][2]] = [rows[at + 1][2], rows[at][2]]; return all; };
  const agreed = model(swap(1), right), first = await readDocument(simple(), { readPages: readPages(agreed) });
  assert.equal(agreed.seen.length, 2);
  assert.doesNotMatch(agreed.seen[1].input, /Your last answer/);
  assert.deepEqual(cells(first.tables[0]), ROWS);
  assert.equal(first.tables[0].review, null);
  // Three readings that all differ from the rules and from each other: the rows that no other reading has are marked.
  const apart = model(swap(0), swap(1), swap(2)), { tables: [table] } = await readDocument(simple(), { readPages: readPages(apart) });
  assert.equal(apart.seen.length, 3);
  assert.deepEqual(table.rows.map(row => Boolean(row.problem)), [true, true, false, false]);
  assert.equal(table.review, null);
  assert.deepEqual(cells(table).slice(2), ROWS.slice(2));
  // The readings have the same values and other names: that is a note, and not a mark on each row.
  const nameless = at => ({ input }) => { const all = right({ input }); [all.tables[0].leftOut, all.tables[0].columns[at]] = [all.tables[0].columns[at], '']; return all; };
  const names = await readDocument(simple(), { readPages: readPages(model(nameless(1), nameless(2), nameless(3))) });
  assert.deepEqual(names.tables[0].rows.map(row => row.problem ?? null), [null, null, null, null]);
  assert.match(names.warnings.join(' '), /names of the columns on pages 1 are not certain/);
});

test('a row that the model leaves out is asked for, and the table is marked if the rules have the row', async () => {
  const lose = ({ input }) => { const all = right({ input }); all.tables[0].rows.pop(); return all; };
  const found = model(lose, right), first = await readDocument(simple(), { readPages: readPages(found) });
  assert.match(found.seen[1].input, /"K-400", 18 "Towel rail".* stand on one line under the columns of table 1/);
  assert.deepEqual(cells(first.tables[0]), ROWS);
  assert.equal(first.tables[0].review, null);
  const { tables: [table] } = await readDocument(simple(), { readPages: readPages(model(lose)) });
  assert.equal(table.rows.length, 3);
  assert.equal(table.review.reason, 'two-readings');
});

test('a column with a name and no values is asked for', async () => {
  const xs = [50, 95, 420], names = ['Model', 'Description', 'Price'], rows = [['PS 10 Wall lamp of steel', '49.00'], ['PS 20 Floor lamp of glass', '82.00'], ['PS 30 Desk lamp of wood', '31.00']];
  const draw = start => drawPdf([[...line(100, xs, names), ...rows.flatMap(([text, price], index) => [['t', start, 120 + index * 14, text], ['t', 420, 120 + index * 14, price]])]]), page = draw(50);
  const cut = (input, from, to) => rows.map(([text, price]) => { const ids = numbersOf(input), id = ids.get(text)[0]; return [from && `${id}.${from}`, `${id}.${to}`, ids.get(price)[0]]; });
  const reply = (from, to) => ({ input }) => { const ids = numbersOf(input); return { tables: [{ title: '', columns: names.map(name => ids.get(name)[0]), rows: from ? cut(input, from, to) : rows.map(([text, price]) => ['', ids.get(text)[0], ids.get(price)[0]]), leftOut: '' }], differs: '' }; };
  const provider = model(reply(''), reply('1-2', '3-6')), { tables: [table] } = await readDocument(page, { readPages: readPages(provider) });
  assert.match(provider.seen[1].input, /column 1 has the name "Model", but all its cells are blank/);
  assert.deepEqual(cells(table)[1], ['PS 20', 'Floor lamp of glass', '82.00']);
  // The place under the name is empty, so there is nothing to ask.
  const empty = model(reply('')), other = await readDocument(draw(95), { readPages: readPages(empty) });
  assert.equal(empty.seen.length, 1);
  assert.deepEqual(cells(other.tables[0])[1], ['', 'PS 20 Floor lamp of glass', '82.00']);
});

test('small slips in an answer are corrected: a blank too many, a range of pieces, and a second answer that is worse', async () => {
  const slips = ({ input }) => {
    const all = right({ input }), [, second, third] = all.tables[0].rows;
    second.splice(1, 0, '');
    third.splice(1, 3, `${third[1]}`, `${third[2]}-${third[2]}`, third[3], '');
    return all;
  };
  const provider = model(slips), { tables: [table] } = await readDocument(simple(), { readPages: readPages(provider) });
  assert.equal(provider.seen.length, 1);
  assert.deepEqual(cells(table), ROWS);
  const missing = ({ input }) => { const all = right({ input }); all.tables[0].rows[1][3] = ''; return all; };
  const worse = ({ input }) => { const all = right({ input }); all.tables[0].rows[1] = ['999', '', '', '']; return all; };
  const back = model(missing, worse, worse), read = await readDocument(simple(), { readPages: readPages(back) });
  assert.deepEqual(cells(read.tables[0])[1], ['K-200', 'Door hook', '35 mm', '']);
});

test('lists that stand side by side in one table become one list', async () => {
  const left = [50, 110, 180], right = [320, 380, 450], pairs = [['A-1', 'red', '€ 1.10'], ['A-2', 'blue', '€ 1.20'], ['A-3', 'green', '€ 1.30'], ['A-4', 'white', '€ 1.40'], ['A-5', 'black', '€ 1.50'], ['A-6', 'gray', '€ 1.60']];
  const rows = [0, 1, 2].map(at => [...pairs[at], ...pairs[at + 3]]), page = names => drawPdf([[...line(100, [...left, ...right], names), ...rows.flatMap((row, index) => line(120 + index * 14, [...left, ...right], row))]]);
  // With names, the code does it. Without names, the model gets a question.
  const names = ['Code', 'Color', 'Price'], named = model(({ input }) => answer(input, [{ columns: [...names, ...names], rows }]));
  const first = await readDocument(page([...names, ...names]), { readPages: readPages(named) });
  assert.deepEqual(first.tables[0].columns, names);
  assert.deepEqual(cells(first.tables[0]), pairs);
  const blank = ['', '', ''], unnamed = model(({ input }) => answer(input, [{ columns: [...blank, ...blank], rows }]), ({ input }) => answer(input, [{ columns: blank, rows: pairs }]));
  const second = await readDocument(page([]), { readPages: readPages(unnamed) });
  assert.match(unnamed.seen[1].input, /two lists can stand side by side/);
  assert.deepEqual(cells(second.tables[0]), pairs);
});

test('titles with blanks after them, and one list in two tables, are put right without a question', async () => {
  const left = [50, 100, 190], right = [330, 380, 470], names = ['Article', 'Name', 'Price'], list = ROWS.map(([code, name, , price]) => [code, name, price]);
  // The titles stand over the second and the third column.
  const page = drawPdf([[...line(100, left, names), ...line(100, right, names), ['t', 190, 120, 'Hooks'], ['t', 380, 120, 'Rails'], ...[0, 1].flatMap(at => [...line(136 + at * 14, left, list[at]), ...line(136 + at * 14, right, list[at + 2])])]]);
  const provider = model(({ input }) => answer(input, [{ columns: names, rows: [['Hooks', '', ''], ...list.slice(0, 2)] }, { columns: names, rows: [['Rails', '', ''], ...list.slice(2)] }]));
  const { tables } = await readDocument(page, { readPages: readPages(provider) });
  assert.ok(!provider.seen.some(({ input }) => /Look at these places again|does not fit/.test(input)));
  assert.equal(tables.length, 1);
  const under = (first, second) => list.map((row, index) => [...row, index < 2 ? first : second]);
  assert.deepEqual(cells(tables[0]).filter(row => row[1]), under('Hooks', 'Rails'));

  // The title in each column, the first title as the title of the table, and a long title that reads like sentences.
  const long = 'Rails for all rooms. Octagon shoulders for a tight fit in walls of stone, wood or steel. Not for shelves, and not for doors. (black)';
  const down = drawPdf([[...line(100, left, names), ['t', 100, 120, 'Hooks'], ...[0, 1].flatMap(at => line(136 + at * 14, left, list[at])), ['t', 50, 170, long, 8], ...[2, 3].flatMap(at => line(158 + at * 14, left, list[at]))]]);
  const pieces = input => [...numbersOf(input)].filter(([text]) => long.includes(text) && text.length > 6).flatMap(([, ids]) => ids).join(' ');
  for (const [title, before] of [['', [['Hooks', { use: 'Hooks' }, { use: 'Hooks' }]]], ['Hooks', []]]) {
    const reply = model(({ input }) => { const result = answer(input, [{ title, columns: names, rows: [...before, ...list] }]); result.tables[0].rows.splice(before.length + 2, 0, [pieces(input)]); return result; });
    const { tables: [table] } = await readDocument(down, { readPages: readPages(reply) });
    assert.deepEqual(cells(table).filter(row => row[1]), under('Hooks', long));
  }
});

test('a label over all columns of a list is its title, also if two lists stand side by side', async () => {
  const left = [50, 130, 190], right = [320, 400, 460], own = ['Size', 'Price'];
  const short = [['50-70', '26.90'], ['70-90', '32.35'], ['90-110', '37.85']], long = [['80-100', '29.00'], ['100-120', '34.65'], ['120-140', '40.30'], ['140-160', '45.95']];
  const page = drawPdf([[
    ['t', 130, 90, 'Flex board'], ['t', 400, 90, 'Hard board'], ...line(104, [130, 190, 400, 460], [...own, ...own]), ['t', 50, 140, 'Slope 2%'], ['t', 320, 140, 'Slope 3%'],
    ...long.flatMap((row, index) => line(120 + index * 14, [130, 190, 400, 460], [...short[index] ?? ['', ''], ...row]))
  ]]);
  const merged = (text, index) => index ? { use: text } : text, label = (text, names) => names.map((name, index) => [index ? { use: text } : text, name]);
  const rows = long.map((row, index) => [merged('Slope 2%', index), ...short[index] ?? ['', ''], merged('Slope 3%', index), ...row]);
  const both = model(({ input }) => answer(input, [{ columns: ['', ...label('Flex board', own), '', ...label('Hard board', own)], rows }]));
  const { tables: [table] } = await readDocument(page, { readPages: readPages(both) });
  assert.deepEqual(table.columns, ['Column 1', 'Size', 'Price', 'Section']);
  assert.deepEqual(cells(table).filter(row => row[1]), [...short.map(row => ['Slope 2%', ...row, 'Flex board']), ...long.map(row => ['Slope 3%', ...row, 'Hard board'])]);
  assert.equal(table.rows.length, 9);
  const single = model(({ input }) => answer(input, [{ columns: label('Our boards', NAMES), rows: ROWS }]));
  const named = await readDocument(drawPdf([[['t', 200, 86, 'Our boards'], ...line(100, XS, NAMES), ...ROWS.flatMap((row, index) => line(120 + index * 14, XS, row))]]), { readPages: readPages(single) });
  assert.deepEqual(named.tables[0].columns, NAMES);
  // Two years with the same names below them are one record.
  const years = [['1.10', '1.20', '1.30', '1.40'], ['2.10', '2.20', '2.30', '2.40'], ['3.10', '3.20', '3.30', '3.40']], prices = ['Net', 'Gross'];
  const matrix = drawPdf([[['t', 50, 86, 'Year 2025'], ['t', 330, 86, 'Year 2026'], ...line(100, XS, [...prices, ...prices]), ...years.flatMap((row, index) => line(120 + index * 14, XS, row))]]);
  const wide = await readDocument(matrix, { readPages: readPages(model(({ input }) => answer(input, [{ columns: [...label('Year 2025', prices), ...label('Year 2026', prices)], rows: years }]))) });
  assert.deepEqual(wide.tables[0].columns, ['Year 2025 Net', 'Year 2025 Gross', 'Year 2026 Net', 'Year 2026 Gross']);
});

test('the title above a row gets a mark if no other reading has it, and a part of the title is enough', async () => {
  const [first, second] = [ROWS.slice(0, 2), ROWS.slice(2)];
  const page = drawPdf([[...line(100, XS, NAMES), ['t', 50, 120, 'HK'], ['t', 90, 120, 'Hooks'], ...first.flatMap((row, index) => line(134 + index * 14, XS, row)), ['t', 50, 162, 'RL'], ['t', 90, 162, 'Rails'], ...second.flatMap((row, index) => line(176 + index * 14, XS, row))]]);
  const reply = (titles, columns, leftOut = '') => ({ input }) => answer(input, [{ columns, rows: [[titles[0]], ...first, ...(titles[1] ? [[titles[1]]] : []), ...second], leftOut }]);
  const read = async (...replies) => { const provider = model(...replies), { tables: [table] } = await readDocument(page, { readPages: readPages(provider) }); return { asked: provider.seen.length, marked: table.rows.flatMap(row => /title above it/.test(row.problem) ? [row.cells[0]] : []) }; };
  // The rules read "HK Hooks" and "RL Rails".
  assert.deepEqual(await read(reply(['Hooks', 'Rails'], NAMES, ['HK', 'RL'])), { asked: 1, marked: [] });
  const both = [['HK', 'Hooks'], ['RL', 'Rails']], without = at => NAMES.map((name, index) => index === at ? '' : name);
  const lost = await read(reply([both[0]], NAMES, both[1]), reply(both, without(0), 'Article'), reply(both, without(1), 'Name'));
  // One title alone gives no sections, so all rows of this reading differ from the others.
  assert.deepEqual(lost, { asked: 3, marked: ROWS.map(([code]) => code) });
  // Two readings leave the titles out. That is no objection to titles that stand over their rows.
  const left = [50, 100, 190], right = [330, 380, 470], names = ['Article', 'Name', 'Price'], list = ROWS.map(([code, name, , price]) => [code, name, price]);
  const far = drawPdf([[['t', 90, 40, 'Hooks'], ['t', 370, 40, 'Rails'], ...line(300, left, names), ...line(300, right, names), ...[0, 1].flatMap(at => [...line(320 + at * 14, left, list[at]), ...line(320 + at * 14, right, list[at + 2])])]]);
  const lists = (titles, gone) => ({ input }) => answer(input, [{ columns: names.map((name, index) => index === gone ? '' : name), rows: titles ? [['Hooks'], ...list.slice(0, 2), ['Rails'], ...list.slice(2)] : list, leftOut: titles ? '' : ['Hooks', 'Rails', names[gone]] }]);
  const { tables: [table] } = await readDocument(far, { readPages: readPages(model(lists(true), lists(false, 0), lists(false, 1))) });
  assert.deepEqual(cells(table).filter(row => row[1]), list.map((row, index) => [...row, index < 2 ? 'Hooks' : 'Rails']));
  assert.ok(table.rows.every(row => !/title above it/.test(row.problem)));
});

test('a row is marked if the model reads another text than the file holds', async () => {
  const provider = model(({ input }) => answer(input, [{ columns: NAMES, rows: ROWS }], [{ use: '5.20' }]));
  const { tables: [table] } = await readDocument(simple(), { readPages: readPages(provider) });
  assert.deepEqual(table.rows.map(row => Boolean(row.problem)), [false, true, false, false]);
  assert.match(table.rows[1].problem, /another text/);
  // A dot stands for a letter in the file, and the model does not tell.
  const names = ['Paral·lel rail', 'Vertik·lni set', 'Coat rail', 'Towel rail'], rows = ROWS.map((row, index) => [row[0], names[index], ...row.slice(2)]);
  const broken = await readDocument(drawPdf([[...line(100, XS, NAMES), ...rows.flatMap((row, index) => line(120 + index * 14, XS, row))]]), { readPages: readPages(model(({ input }) => answer(input, [{ columns: NAMES, rows }]))) });
  assert.deepEqual(broken.tables[0].rows.map(row => Boolean(row.problem)), [false, true, false, false]);
});

test('a word that the page does not show is left out with a mark, and a name of this kind gives a warning', async () => {
  const rows = ROWS.map((row, index) => index === 2 ? [row[0], 'VI Coat rail', ...row.slice(2)] : row);
  const page = drawPdf([[...line(100, XS, NAMES), ...rows.flatMap((row, index) => line(120 + index * 14, XS, row))]]);
  const reply = differs => ({ input }) => { const id = numbersOf(input).get('VI Coat rail')[0], all = answer(input, [{ columns: NAMES, rows: ROWS.map((row, index) => index === 2 ? [row[0], `#${id}.2-3`, ...row.slice(2)] : row) }]); return { ...all, differs: differs ? id : '' }; };
  const provider = model(reply(true)), { tables: [table] } = await readDocument(page, { readPages: readPages(provider) });
  assert.ok(!provider.seen.some(({ input }) => /in part only/.test(input)));
  assert.deepEqual(cells(table), ROWS);
  assert.deepEqual(table.rows.map(row => Boolean(row.problem)), [false, false, true, false]);
  // A word cannot be left out without a word about it.
  const silent = model(reply(false), reply(true));
  await readDocument(page, { readPages: readPages(silent) });
  assert.match(silent.seen[1].input, /in part only/);
  const { tables: [named], warnings } = await readDocument(simple(), { readPages: readPages(model(({ input }) => answer(input, [{ columns: NAMES, rows: ROWS }], [{ use: 'Price' }]))) });
  assert.ok(named.rows.every(row => !row.problem));
  assert.match(warnings.join(' '), /names of the columns on pages 1 are not certain/);
});

const PARTS = [['Screw', '8 pcs', '0.40'], ['Plug', '9 pcs', '0.55'], ['Washer', '7 pcs', '0.65'], ['Nut', '6 pcs', '0.75']], PART_NAMES = ['Part', 'Pack', 'Each'];
/** Two lists with other columns, one below the other. */
const lists = () => drawPdf([[...line(100, XS, NAMES), ...ROWS.flatMap((row, index) => line(120 + index * 14, XS, row)), ...line(230, XS, PART_NAMES), ...PARTS.flatMap((row, index) => line(250 + index * 14, XS, row))]]);

test('an answer with blank rows did not read the table', async () => {
  const provider = model(({ input }) => answer(input, [{ columns: NAMES, rows: [ROWS[0], ...ROWS.map(() => ['', '', '', ''])] }]), right);
  const { tables } = await readDocument(simple(), { readPages: readPages(provider) });
  assert.match(provider.seen[1].input, /4 of its 5 rows hold no piece/);
  assert.deepEqual(cells(tables[0]), ROWS);
});

test('a list that the model leaves out is asked for, and a warning tells if it stays out', async () => {
  const first = { columns: NAMES, rows: ROWS }, second = { columns: PART_NAMES, rows: PARTS };
  const read = async (...replies) => { const provider = model(...replies.map(tables => ({ input }) => answer(input, tables))), result = await readDocument(lists(), { readPages: readPages(provider) }); return { ...result, seen: provider.seen }; };
  const found = await read([first], [first, second]);
  assert.match(found.seen[1].input, /"Screw", \d+ "8 pcs", \d+ "0\.40" stand on one line like the cells of a row, but they are in no table/);
  assert.deepEqual(found.tables.map(table => table.rows.length), [4, 4]);
  assert.deepEqual(found.warnings, []);
  const short = await read([first]);
  assert.match(short.warnings.join(' '), /rows on pages 1 that the model leaves out/);
  // One row alone is no table for the rules, but it holds a price.
  const page = drawPdf([[...line(100, XS, NAMES), ...ROWS.flatMap((row, index) => line(120 + index * 14, XS, row)), ...line(300, [70, 240, 500], ['K-900', 'Loose hook', '7.70 EUR']), ...line(30, [70, 240, 500], ['Price list', 'All rooms', 'Page 12'])]]);
  const provider = model(({ input }) => answer(input, [first]));
  await readDocument(page, { readPages: readPages(provider) });
  const asked = provider.seen[1]?.input ?? '';
  assert.match(asked, /"K-900", \d+ "Loose hook", \d+ "7\.70 EUR" stand on one line/);
  assert.doesNotMatch(asked.split('Look at these places again')[1] ?? '', /Price list/);
});

test('a reading that loses rows does not win against readings that divide them in another way', async () => {
  const joined = at => PARTS.map(row => row.flatMap((text, index) => index === at ? [[text, row[at + 1]]] : index === at + 1 ? [] : [text]));
  const without = at => ({ columns: NAMES.map((name, index) => index === at ? '' : name), rows: ROWS, leftOut: NAMES[at] });
  const provider = model(...[[without(0), { columns: ['Part', ['Pack', 'Each']], rows: joined(1) }], [without(1), { columns: [['Part', 'Pack'], 'Each'], rows: joined(0) }], [without(2)]].flatMap(tables => Array(tables.length === 1 ? 3 : 1).fill(({ input }) => answer(input, tables))));
  const { tables } = await readDocument(lists(), { readPages: readPages(provider) });
  assert.equal(tables.reduce((sum, table) => sum + table.rows.length, 0), 8);
});

test('names over the first of two lists, and a label over some columns beside the title, are asked for', async () => {
  const [first, second] = [ROWS.slice(0, 2), ROWS.slice(2)];
  const page = drawPdf([[['t', 50, 80, 'Hooks'], ...line(100, XS, NAMES), ...first.flatMap((row, index) => line(120 + index * 14, XS, row)), ['t', 50, 180, 'Rails'], ...second.flatMap((row, index) => line(200 + index * 14, XS, row))]]);
  const provider = model(({ input }) => answer(input, [{ title: 'Hooks', columns: NAMES, rows: first }, { title: 'Rails', columns: ['', '', '', ''], rows: second }]));
  await readDocument(page, { readPages: readPages(provider) });
  assert.match(provider.seen[1].input, /Table 2 has no names, but its columns stand under the columns of table 1/);
  const label = drawPdf([[['t', 50, 86, 'Our hooks'], ['t', 350, 86, 'For the trade'], ...line(100, XS, NAMES), ...ROWS.flatMap((row, index) => line(120 + index * 14, XS, row))]]);
  const plain = model(({ input }) => answer(input, [{ title: 'Our hooks', columns: NAMES, rows: ROWS }]));
  await readDocument(label, { readPages: readPages(plain) });
  assert.match(plain.seen[1]?.input ?? '', /For the trade/);
});

test('the second line of the names is not the first row', async () => {
  const lower = ['for walls', 'and doors', 'net'], xs = [150, 330, 420], names = ['Hook', 'Rail', 'Price'];
  const page = drawPdf([[...line(100, xs, names), ['t', 50, 105, 'Model'], ...line(110, xs, lower), ...ROWS.flatMap((row, index) => line(130 + index * 14, XS, row))]]);
  const provider = model(({ input }) => answer(input, [{ columns: ['', ...names], rows: [['Model', ...lower], ...ROWS] }]), ({ input }) => answer(input, [{ columns: ['Model', ...names.map((name, index) => [name, lower[index]])], rows: ROWS }]));
  const { tables: [table] } = await readDocument(page, { readPages: readPages(provider) });
  assert.match(provider.seen[1].input, /row 1 stands beside and close below the names/);
  assert.deepEqual(table.columns, ['Model', 'Hook for walls', 'Rail and doors', 'Price net']);
  assert.deepEqual(cells(table), ROWS);
});

test('letters beside a number in a column of numbers are asked for', async () => {
  const sizes = ['200', '350', '600', '800'], rows = sizes.map((size, index) => [size, ...ROWS[index].slice(2)]), xs = [80, 330, 420], names = ['Height', 'Width', 'Price'];
  const page = drawPdf([[...line(100, xs, names), ['t', 50, 134, 'mm'], ...rows.flatMap((row, index) => line(120 + index * 14, xs, row))]]);
  const provider = model(({ input }) => answer(input, [{ columns: names, rows: rows.map((row, index) => index === 1 ? [['mm', '350'], ...row.slice(1)] : row) }]), ({ input }) => answer(input, [{ columns: names, rows, leftOut: 'mm' }]));
  const { tables: [table] } = await readDocument(page, { readPages: readPages(provider) });
  assert.match(provider.seen[1].input, /column 1: other cells hold a number only, but these hold letters too: \d+ \d+ "mm 350"/);
  assert.deepEqual(cells(table), rows);
  // Letters in all cells of a column are a part of its values.
  const coded = rows.map(([size, ...rest]) => [`DN ${size}`, ...rest]), plain = model(({ input }) => answer(input, [{ columns: names, rows: coded }]));
  await readDocument(drawPdf([[...line(100, xs, names), ...coded.flatMap((row, index) => line(120 + index * 14, xs, row))]]), { readPages: readPages(plain) });
  assert.ok(!plain.seen.some(({ input }) => /hold letters too/.test(input)));
});

test('a name that stands over another column is asked for', async () => {
  // Pictures stand under "Key", so the text has no values for it.
  const page = drawPdf([[...line(100, [30, 50, 330, 420], ['Key', 'Item', 'Size', 'Price']), ...ROWS.flatMap((row, index) => line(120 + index * 14, XS, row))]]);
  const provider = model(({ input }) => answer(input, [{ columns: ['Key', 'Item', 'Size', 'Price'], rows: ROWS }]), ({ input }) => answer(input, [{ columns: ['Item', '', 'Size', 'Price'], rows: ROWS, leftOut: 'Key' }]));
  const { tables: [table] } = await readDocument(page, { readPages: readPages(provider) });
  assert.match(provider.seen[1].input, /"Item" is the name of column 2, but it stands over the texts of column 1/);
  assert.equal(table.columns[0], 'Item');
  assert.deepEqual(cells(table), ROWS);
});

test('a title in the second cell of a full row is asked for, so that the rows below it get their section', async () => {
  const [first, second] = [ROWS.slice(0, 2), ROWS.slice(2)];
  const page = drawPdf([[...line(100, XS, NAMES), ['t', 150, 120, 'Hooks'], ...first.flatMap((row, index) => line(134 + index * 14, XS, row)), ['t', 150, 162, 'Rails'], ...second.flatMap((row, index) => line(176 + index * 14, XS, row))]]);
  const reply = title => ({ input }) => answer(input, [{ columns: NAMES, rows: [title('Hooks'), ...first, title('Rails'), ...second] }]);
  const provider = model(reply(text => ['', text, '', '']), reply(text => [text]));
  const { tables: [table] } = await readDocument(page, { readPages: readPages(provider) });
  assert.match(provider.seen[1].input, /rows 1, 4 hold one text only, and it is not in the first column/);
  assert.deepEqual(cells(table).filter(row => row[2]), ROWS.map((row, index) => [...row, index < 2 ? 'Hooks' : 'Rails']));
});

test('a code on a line of its own is a column, and a description below a name is not', async () => {
  const cards = [['Wall hook', 'K-100', '4.10'], ['Door hook', 'K-200', '5.20'], ['Coat rail', 'K-300', '9.90']], notes = ['for the hall', 'for one door', 'of oiled oak'];
  const page = under => drawPdf([cards.flatMap(([name, , price], index) => [['t', 50, 100 + index * 40, name], ['t', 50, 112 + index * 40, under[index]], ['t', 330, 100 + index * 40, price]])]);
  const asked = async under => { const provider = model(({ input }) => answer(input, [{ columns: ['', '', ''], rows: cards.map(([name, , price], index) => [name, under[index], price]) }])); await readDocument(page(under), { readPages: readPages(provider) }); return provider.seen.some(({ input }) => /stand under each other/.test(input)); };
  assert.equal(await asked(cards.map(([, code]) => code)), false);
  assert.equal(await asked(notes), true);
});

test('an error of the provider is an error of the call, and pages are joined after the reading', async () => {
  const broken = { name: 'fake', complete: async () => { throw new Error('no connection'); } };
  await assert.rejects(readDocument(simple(), { readPages: readPages(broken) }), { code: 'PROVIDER_FAILED' });
  const page = rows => [...line(100, XS, NAMES), ...rows.flatMap((row, index) => line(120 + index * 14, XS, row))];
  const more = ROWS.map(([code, ...rest]) => [code.replace('K', 'L'), ...rest]);
  const provider = model(({ input }) => answer(input, [{ columns: NAMES, rows: /L-100/.test(input) ? more : ROWS }]));
  const { tables } = await readDocument(drawPdf([page(ROWS), page(more)]), { readPages: readPages(provider) });
  assert.equal(tables.length, 1);
  assert.deepEqual(cells(tables[0]), [...ROWS, ...more]);
});

test('the command line reads pages with the model only with --send-document, and tells if the model finds no table', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'schema-adapter-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'list.pdf');
  await writeFile(file, simple().bytes);
  // Nothing leaves the computer: this replaces fetch, and says that a request was made.
  const stub = `globalThis.fetch = async () => { process.stderr.write('REQUEST '); return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"tables":[],"differs":""}' }] }] }); };`;
  const run = more => new Promise(resolve => execFile(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(stub)}`, fileURLToPath(new URL('../bin/schema-adapter.js', import.meta.url)), 'tables', file, '--ai', 'openai', ...more],
    { env: { ...process.env, OPENAI_API_KEY: 'sk-made-up' } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })));
  const local = await run([]);
  assert.doesNotMatch(local.stderr, /REQUEST/);
  assert.equal(JSON.parse(local.stdout)[0].rows, 4);
  const sent = await run(['--send-document']);
  // Two readings, and each one is asked for the rows that the rules have.
  assert.equal(sent.stderr.match(/REQUEST/g)?.length, 4, sent.stderr);
  assert.match(sent.stderr, /the model found none/);
  assert.equal(sent.code, 2);
});

test('a row with a mark keeps the title above it', () => {
  const [{ rows }] = buildTables([{ heading: 'Page 1', kind: 'document', page: 1, header: 'first', rows: [NAMES, ['Hooks', '', '', ''], ROWS[0], ['Rails', '', '', ''], ROWS[2]], problems: [undefined, undefined, 'Look at this row.', undefined, 'Look at this row.'] }]).tables;
  assert.deepEqual(rows.map(row => [row.cells[4] ?? '', row.problem === 'Look at this row.']), [['', false], ['Hooks', true], ['', false], ['Rails', true]]);
});
