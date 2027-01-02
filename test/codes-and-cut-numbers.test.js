// Lists of people with the codes of a form, and numbers that a PDF breaks at their hyphen. All names and numbers are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { goesOnBelow } from '../dist/pdf-tables.js';
import { profileTable } from '../dist/profile.js';
import { drawPdf, ruled, table } from './helpers.js';

const looks = (...values) => profileTable(table(['x', 'y'], values.map(value => [value, 'z'])))[0].looks;
const answer = (target, source) => ({ target, why: 'ok', op: source ? 'text' : 'skip', source, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 0.97 });
const fake = fields => ({ name: 'fake', async complete() { return { output: { fields } }; } });
const cells = ({ rows }) => rows.map(row => row.cells.map(cell => cell ?? ''));
const line = (y, xs, texts) => texts.flatMap((text, index) => text ? [['t', xs[index], y, text]] : []);

test('a digit and a capital letter are a code, and not one ampere or two farads', () => {
  for (const values of [['1A', '1E', '1H'], ['2C', '2F', '2A'], ['1H', '1H'], ['1K', '1R'], ['2F - wages', '2H - rate of pay']]) assert.deepEqual(looks(...values), [], values.join());
  // A list of parts has other values too.
  for (const values of [['1H', '10uH', '4.7uH'], ['1F', '100nF', '10uF'], ['1K', '10K', '4K7'], ['1k', '2k']]) assert.deepEqual(looks(...values), ['component values'], values.join());
});

test('the codes of a form keep the answer of the model', async () => {
  const schema = { name: 'coverage', columns: [{ name: 'person_id', type: 'string' }, { name: 'offer_jan', type: 'string', description: 'Offer of coverage code for January' }, { name: 'relief_jan', type: 'string', description: 'Relief code for January' }] };
  const list = table(['Person', 'Ofr Jan', 'Rlf Jan'], [['P-7', '1A', '2C'], ['P-8', '1E', '2F'], ['P-9', '1H', '2A']]);
  const { fields } = await suggestMapping({ schema, table: list, provider: fake([answer('person_id', 'c1'), answer('offer_jan', 'c2'), answer('relief_jan', 'c3')]) });
  assert.deepEqual([fields.offer_jan.source, fields.offer_jan.status, fields.relief_jan.source, fields.relief_jan.status], ['Ofr Jan', 'ok', 'Rlf Jan', 'ok']);
});

test('values like those of a parts list stop an answer only if the schema is about goods', async () => {
  // H102 and S144 have the form of names on a board.
  const list = table(['Who', 'Badge'], [['Avery', 'H102'], ['Quinn', 'S144'], ['Casey', 'M203'], ['Riley', 'H318']]);
  const ask = async schema => (await suggestMapping({ schema, table: list, provider: fake([answer('name', 'c1'), answer(schema.columns[1].name, 'c2')]) })).fields[schema.columns[1].name];
  const person = await ask({ name: 'staff', columns: [{ name: 'name', type: 'string' }, { name: 'badge_id', type: 'string' }] });
  assert.deepEqual([person.source, person.status], ['Badge', 'review']);
  assert.match(person.why, /look like reference designators/);
  const part = await ask({ name: 'parts', columns: [{ name: 'name', type: 'string' }, { name: 'part_number', type: 'string' }] });
  assert.deepEqual([part.op, part.status], ['skip', 'review']);
});

test('short forms in the exports of payroll programs match without a model', async () => {
  const schema = { name: 'pay', columns: [{ name: 'employee_id', type: 'string' }, { name: 'period_start', type: 'date' }, { name: 'total_hours', type: 'number' }, { name: 'regular_hours', type: 'number' }, { name: 'overtime_hours', type: 'number' }, { name: 'original_hire_date', type: 'date' }, { name: 'federal_wages', type: 'number' }] };
  const list = table(['Empl ID', 'Period Begin', 'Tot Hrs', 'Reg Hrs', 'OT Hrs', 'Orig Hire Dt', 'Fed Wages'], [['007', '2026-02-14', '85', '80', '5', '2019-03-22', '1900.50'], ['008', '2026-02-14', '76', '76', '0', '2021-07-19', '1710.00']]);
  const { fields } = await suggestMapping({ schema, table: list });
  assert.deepEqual(Object.values(fields).map(field => field.source), list.columns);
});

test('a number goes on in the next line only after its own hyphen or slash', () => {
  for (const [upper, lower] of [['910-10-', '1000'], ['555-', '0100'], ['01/10/', '1960']]) assert.equal(goesOnBelow(upper, lower), true, upper);
  for (const [upper, lower] of [['10 -', '20'], ['10-', 'mm'], ['non-', '7'], ['K-100', '200'], ['-', '5'], ['', '5']]) assert.equal(goesOnBelow(upper, lower), false, upper);
});

const NAMES = ['Number', 'First', 'Birth', 'Plan', 'Start', 'Cost'];
const PEOPLE = [['910-10-1000', 'Avery', '01/10/1960', 'Gold HMO', '01/01/2026', '90.00'], ['911-11-1001', 'Jordan', '02/11/1961', 'Silver PPO', '01/01/2026', '91.25'], ['912-12-1002', 'Casey', '03/12/1962', 'Gold HMO', '01/01/2026', '92.50'], ['913-13-1003', 'Riley', '04/13/1963', 'Silver PPO', '01/01/2026', '93.75']];
const broken = ([number, first, birth, plan, start, cost]) => [[number.slice(0, 7), first, birth, plan.split(' ')[0], start, cost], [number.slice(7), '', '', plan.split(' ')[1], '', '']];

test('a person whose number is broken over two lines stays one row', async () => {
  const xs = [50, 120, 190, 270, 330, 410, 470], text = xs.slice(0, 6).map(x => x + 4);
  const drawn = [...ruled(xs, [90, 110, ...PEOPLE.map((_, index) => 136 + index * 26)]), ...line(104, text, NAMES), ...PEOPLE.flatMap((row, index) => broken(row).flatMap((part, at) => line(121 + index * 26 + at * 10, text, part)))];
  // The other cells can also stand in the middle of their box.
  const centred = [...ruled(xs, [90, 110, ...PEOPLE.map((_, index) => 136 + index * 26)]), ...line(104, text, NAMES), ...PEOPLE.flatMap((row, index) => [...broken(row).flatMap((part, at) => line(121 + index * 26 + at * 10, text, [part[0], '', '', part[3]])), ...line(126 + index * 26, text, ['', row[1], row[2], '', row[4], row[5]])])];
  const open = [...line(104, text, NAMES), ...PEOPLE.flatMap((row, index) => broken(row).flatMap((part, at) => line(124 + index * 26 + at * 10, text, part)))];
  for (const [name, marks] of Object.entries({ drawn, centred, open })) {
    const { tables } = await readDocument(drawPdf([marks]));
    assert.deepEqual(tables.map(({ columns }) => columns), [NAMES], name);
    assert.deepEqual(cells(tables[0]), PEOPLE, name);
  }
});
