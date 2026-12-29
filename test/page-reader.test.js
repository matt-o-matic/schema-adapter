// Reading PDF pages with text together with a model. The documents are made up, and the model is a function.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { proposeSchema, readDocument } from '@matt-o-matic/schema-adapter';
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
  assert.match(names.warnings.join(' '), /page.* 1 do not agree on all names/);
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

test('a row is marked if the model reads another text than the file holds', async () => {
  const provider = model(({ input }) => answer(input, [{ columns: NAMES, rows: ROWS }], [{ use: '5.20' }]));
  const { tables: [table] } = await readDocument(simple(), { readPages: readPages(provider) });
  assert.deepEqual(table.rows.map(row => Boolean(row.problem)), [false, true, false, false]);
  assert.match(table.rows[1].problem, /another text/);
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
  assert.equal(sent.stderr.match(/REQUEST/g)?.length, 2, sent.stderr);
  assert.match(sent.stderr, /the model found none/);
  assert.equal(sent.code, 2);
});
