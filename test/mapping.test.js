import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMapping, approveMapping, moveColumns, previewMapping, rankTables, suggestMapping, validateMapping, validateSchema } from '@matt-o-matic/schema-adapter';
import { coerce, parseBoolean, parseDate, parseDateTime, parseInteger, parseName, parseNumber } from '../dist/ops.js';
import { similarity } from '../dist/names.js';
import { profileTable } from '../dist/profile.js';
import { table } from './helpers.js';

const schemaOf = (...columns) => ({ name: 's', columns });
const text = name => ({ name, type: 'string' });
const draft = fields => ({ version: 1, schema: 's', engine: 'rules', fields });

test('schema problems name the path', () => {
  const problems = validateSchema({ name: 'x', columns: [{ name: 'a', type: 'text' }, { name: 'a', type: 'string' }, { name: 'b', type: 'enum' }, { name: '__proto__', type: 'string' }], requireOneOf: [['zz']] });
  assert.deepEqual(problems.map(problem => problem.path), ['columns[0].type', 'columns[1].name', 'columns[2].values', 'columns[3].name', 'requireOneOf[0]']);
  assert.deepEqual(validateSchema(schemaOf(text('a'))), []);
  assert.deepEqual(validateSchema(null).map(problem => problem.path), ['$']);
});

test('numbers parse strictly', () => {
  for (const [value, expected] of [['$1,200.50', 1200.5], ['(1,200.50)', -1200.5], ['-$5', -5], ['', null], ['.5', 0.5], [3, 3], ['0.10', 0.1], ['123456789012345', 123456789012345]]) assert.equal(parseNumber(value), expected);
  for (const bad of ['N/A', '1.200,50', '12%', '1,20', 'two', '--5', '(-5)', '1e5', 'Infinity', '12345678901234567.5']) assert.throws(() => parseNumber(bad), bad);
  assert.throws(() => parseInteger('12345678901234567890'));
  assert.throws(() => parseInteger('1.5'), /whole number/);
});

test('dates never guess and never roll over', () => {
  assert.equal(parseDate('03/07/1984', { order: 'MDY' }), '1984-03-07');
  assert.equal(parseDate('03/07/1984', { order: 'DMY' }), '1984-07-03');
  assert.equal(parseDate('25/03/1984'), '1984-03-25');
  for (const value of ['7 Mar 1984', 'March 7, 1984', '1984-03-07 00:00', 'Wed, Mar 7th 1984']) assert.equal(parseDate(value), '1984-03-07', value);
  for (const [bad, reason] of [['03/07/1984', /either order/], ['13/45/1984', /Not a real date/], ['02/30/2024', /Not a real date/], ['03/07/84', /Two-digit/], ['soon', /recognized/], ['45000', /recognized/]]) assert.throws(() => parseDate(bad), reason);
});

test('times keep their zone or are refused', () => {
  assert.equal(parseDateTime('2026-03-04T05:06:07.123Z'), '2026-03-04T05:06:07Z');
  assert.equal(parseDateTime('2026-03-04 5:06 PM'), '2026-03-04T17:06:00');
  assert.equal(parseDateTime('2026-03-04T05:06:07+02:00'), '2026-03-04T05:06:07+02:00');
  assert.equal(parseDateTime('2026-03-04'), '2026-03-04T00:00:00');
  for (const bad of ['2026-03-04 25:00', '2026-03-04 13:00 pm', '2026-03-04 5:06 ZZZ']) assert.throws(() => parseDateTime(bad), bad);
});

test('booleans accept only clear values', () => {
  assert.deepEqual([parseBoolean('Y'), parseBoolean('false'), parseBoolean('')], [true, false, null]);
  assert.throws(() => parseBoolean('maybe'));
});

test('names split across common forms', () => {
  const pick = (value, ...parts) => parts.map(part => parseName(value)[part]);
  assert.deepEqual(pick('Smith, John', 'given', 'last'), ['John', 'Smith']);
  assert.deepEqual(pick("Dr. Mary Ann O'Neil Jr.", 'prefix', 'given', 'first', 'middle', 'last', 'suffix'), ['Dr.', 'Mary Ann', 'Mary', 'Ann', "O'Neil", 'Jr.']);
  assert.deepEqual(pick('Cher', 'given', 'last'), ['Cher', null]);
  assert.deepEqual(pick('Pieter van der Berg', 'last'), ['van der Berg']);
  assert.deepEqual(pick('Smith, John, Jr.', 'suffix'), ['Jr.']);
});

test('column rules apply to every value', () => {
  assert.equal(coerce('east', { type: 'enum', values: ['East', 'West'] }), 'East');
  assert.throws(() => coerce('North', { type: 'enum', values: ['East', 'West'] }), /Not one of/);
  assert.equal(coerce('Z9', { type: 'string', values: ['A1'] }), 'Z9');
  assert.throws(() => coerce('ABCDE', { type: 'string', maxLength: 4 }), /Longer/);
});

test('numbers and months in a name must match', () => {
  for (const [target, source] of [['dependent_2_name', 'Dependent Name'], ['dependent_2_name', 'Dependent 1 Name'], ['jan_code', 'Feb Code'], ['jan_code', 'All 12 Months Code'], ['address_2', 'Address']]) assert.ok(similarity(target, source) < 0.55, `${target} / ${source}`);
  for (const [target, source] of [['jan_code', 'January Code'], ['all_12_code', 'All 12 Months Code'], ['dependent_2_name', 'Dependent #2 Name'], ['zip', 'ZIP Code']]) assert.ok(similarity(target, source) >= 0.55, `${target} / ${source}`);
});

test('the date order comes from the whole column', () => {
  const order = values => profileTable(table(['d'], values.map(value => [value])))[0].dateOrder;
  assert.equal(order(['03/07/1984', '03/25/1984']), 'MDY');
  assert.equal(order(['03/07/1984', '25/03/1984']), 'DMY');
  assert.equal(order(['03/07/1984', '04/08/1984']), 'ambiguous');
  assert.equal(order(['03/25/1984', '25/03/1984']), 'ambiguous');
  assert.equal(order(['1984-03-07', '13/45/2003']), null);
});

test('rules split a full name, use aliases and report doubt', async () => {
  const schema = schemaOf(text('first_name'), text('last_name'), { name: 'joined', type: 'date', aliases: ['Join Date'] }, text('phone'));
  const { fields } = await suggestMapping({ schema, table: table(['Full Name', 'Join Date'], [['Avery Jones', '03/07/1984'], ['Morgan Lee', '04/08/1984']]) });
  assert.deepEqual([fields.first_name.op, fields.first_name.part, fields.last_name.part], ['name', 'given', 'last']);
  assert.equal(fields.joined.status, 'review');
  assert.match(fields.joined.why, /either order/);
  assert.equal(fields.phone.op, 'skip');
});

test('data that contradicts a name, and twin names, go to review', async () => {
  const schema = schemaOf({ name: 'balance', type: 'number' });
  for (const source of [table(['Balance', 'Value'], [['abc', '1']]), table(['Balance', 'Balance (2)'], [['1', '2']])]) {
    assert.equal((await suggestMapping({ schema, table: source })).fields.balance.status, 'review');
  }
});

test('many numbered targets are matched only by their own number', async () => {
  const groups = Array.from({ length: 18 }, (_, i) => i + 1);
  const schema = schemaOf(text('employee_id'), ...groups.flatMap(n => [text(`dependent_${n}_first_name`), text(`dependent_${n}_last_name`), { name: `dependent_${n}_birth_date`, type: 'date' }]));
  const labels = ['Employee ID', ...[1, 2].flatMap(n => [`Dep ${n} First Name`, `Dep ${n} Last Name`, `Dep ${n} DOB`])];
  schema.columns.forEach(column => { column.aliases = [column.name.replace('dependent', 'dep').replace('birth_date', 'dob')]; });
  const { fields } = await suggestMapping({ schema, table: table(labels, [['1', 'A', 'B', '2020-01-02', 'C', 'D', '2021-01-02']]) });
  assert.deepEqual([fields.dependent_2_first_name.source, fields.dependent_2_birth_date.source], ['Dep 2 First Name', 'Dep 2 DOB']);
  for (const n of groups.slice(2)) assert.equal(fields[`dependent_${n}_first_name`].op, 'skip');
});

test('tables are ranked by fit', async () => {
  const schema = schemaOf({ name: 'order_id', type: 'integer' }, { name: 'qty', type: 'integer' });
  const ranked = await rankTables(schema, [table(['Note', 'Author'], [['a', 'b']], { id: 'notes' }), table(['Order ID', 'Qty'], [['1', '2']], { id: 'orders' })]);
  assert.equal(ranked[0].table.id, 'orders');
});

test('mapping problems are found before a run', () => {
  const schema = schemaOf(text('a'), text('b'), text('c'), text('d'));
  const source = table(['x'], [['1']]);
  const problems = validateMapping({ fields: { a: { op: 'text', source: 'missing' }, b: { op: 'eval' }, c: { op: 'join', sources: [] }, zz: { op: 'skip' } } }, schema, source);
  assert.deepEqual(problems.map(problem => problem.path).sort(), ['a', 'b', 'c', 'd', 'zz']);
  assert.ok(validateMapping({ fields: { a: { expr: '1' } } }, schemaOf(text('a')), source).length);
  assert.ok(validateMapping(null, schema, source).length);
});

test('one bad cell sets aside one row with the reason', async () => {
  const schema = schemaOf({ name: 'qty', type: 'integer', required: true }, { name: 'when', type: 'date' });
  const source = table(['Qty', 'When'], [['3', '2026-03-01'], ['N/A', '2026-03-02'], ['5', '2026-13-40'], ['#N/A', null], [null, null]]);
  const result = await previewMapping({ schema, table: source, mapping: draft({ qty: { op: 'integer', source: 'Qty' }, when: { op: 'date', source: 'When' } }) });
  assert.deepEqual(result.rows, [{ qty: 3, when: '2026-03-01' }]);
  assert.deepEqual(result.rowSources, [{ row: 2, page: null }]);
  assert.deepEqual(result.quarantine.map(entry => [entry.row, entry.errors[0].column, entry.errors[0].value]), [[3, 'qty', 'N/A'], [4, 'when', '2026-13-40'], [5, 'qty', '#N/A'], [6, 'qty', '']]);
  assert.deepEqual(result.stats, { total: 5, converted: 1, quarantined: 4 });
});

test('requireOneOf accepts a row with either value', async () => {
  const schema = { ...schemaOf(text('ssn'), { name: 'born', type: 'date' }), requireOneOf: [['ssn', 'born']] };
  const result = await previewMapping({ schema, table: table(['S', 'B'], [['1', null], [null, '2020-01-02'], [null, null]]), mapping: draft({ ssn: { op: 'text', source: 'S' }, born: { op: 'date', source: 'B' } }) });
  assert.deepEqual(result.quarantine.map(entry => entry.row), [4]);
});

test('fill down, maps, joins and constants', async () => {
  const schema = schemaOf(text('region'), text('state'), text('name'), text('source'));
  const mapping = draft({ region: { op: 'text', source: 'R', fillDown: true }, state: { op: 'map', source: 'S', values: { ca: 'California' } }, name: { op: 'join', sources: ['F', 'L'] }, source: { op: 'constant', value: 'import' } });
  const result = await previewMapping({ schema, mapping, table: table(['R', 'S', 'F', 'L'], [['East', 'CA', 'A', 'B'], ['', 'ca', null, 'B'], ['West', 'TX', 'A', 'B'], [null, null, null, null]]) });
  assert.deepEqual(result.rows, [
    { region: 'East', state: 'California', name: 'A B', source: 'import' }, { region: 'East', state: 'California', name: 'B', source: 'import' },
    { region: 'West', state: null, name: null, source: 'import' }
  ]);
  assert.match(result.quarantine[0].errors[0].reason, /No mapping/);
});

test('a sum adds number columns exactly, and never hides a blank or a bad part', async () => {
  const schema = schemaOf({ name: 'total', type: 'number' });
  const run = async (rows, more = {}, columns = ['A', 'B']) => {
    const { rows: done, quarantine } = await previewMapping({ schema, table: table(columns, rows), mapping: draft({ total: { op: 'sum', sources: columns, ...more } }) });
    return [done.map(row => row.total), quarantine.map(entry => entry.errors[0].reason)];
  };
  assert.deepEqual(await run([['40', '5'], ['0.1', '0.2'], [0.1, 0.2], ['1,200.50', '(0.50)'], ['-1.5', '1.50'], [null, ' ']]), [[45, 0.3, 0.3, 1200, 0, null], []]);
  assert.deepEqual(await run([['1.234,5', '0,5']], { decimal: ',' }), [[1235], []]);
  assert.deepEqual(await run([['50%', '6%']], { percent: 'fraction' }), [[0.56], []]);
  assert.deepEqual(await run([['1', '2', '3.5']], {}, ['A', 'B', 'C']), [[6.5], []]);
  const [none, why] = await run([['40', null], ['40', 'N/A'], ['40', '#REF!'], ['$5', '€5'], ['5%', '5'], ['99999999999999', '0.55']]);
  assert.deepEqual(none, []);
  [/blank/, /Not a number/, /Excel error/, /different currencies/, /percentage/, /Too many digits/].forEach((reason, index) => assert.match(why[index], reason));
  assert.deepEqual(await run([['40', null], [null, null], ['40', 'x']], { blankAsZero: true }), [[40, null], ['Not a number']]);
  assert.deepEqual((await previewMapping({ schema: schemaOf({ name: 'total', type: 'integer' }), table: table(['A', 'B'], [['1', '2'], ['1', '2.5']]), mapping: draft({ total: { op: 'sum', sources: ['A', 'B'] } }) })).stats, { total: 2, converted: 1, quarantined: 1 });
});

test('a sum needs different number columns and a number target', () => {
  const source = table(['A', 'B'], [['1', '2']]);
  const count = (field, type = 'number') => validateMapping({ fields: { total: { op: 'sum', sources: ['A', 'B'], ...field } } }, schemaOf({ name: 'total', type }), source).length;
  assert.equal(count({}), 0);
  assert.equal(count({ blankAsZero: true, decimal: ',', percent: 'number' }, 'integer'), 0);
  for (const bad of [{ sources: ['A'] }, { sources: ['A', 'A'] }, { sources: ['A', 'C'] }, { sources: 'A' }, { blankAsZero: 'yes' }, { decimal: ';' }, { separator: ' ' }]) assert.equal(count(bad), 1, JSON.stringify(bad));
  assert.equal(count({}, 'string'), 1);
});

test('parts of a total are suggested as a sum that a person must check', async () => {
  const schema = schemaOf(text('employee_id'), { name: 'total_hours', type: 'number' });
  const suggest = async (columns, rows) => (await suggestMapping({ schema, table: table(columns, rows) })).fields.total_hours;
  const source = table(['Employee ID', 'Regular Hours', 'Overtime Hours'], [['E1', '40', '5'], ['E2', '38', null]]);
  const mapping = await suggestMapping({ schema, table: source });
  const { op, sources, status, blankAsZero, why } = mapping.fields.total_hours;
  assert.deepEqual([op, sources, status, blankAsZero], ['sum', ['Regular Hours', 'Overtime Hours'], 'review', undefined]);
  assert.match(why, /not in the file.*blankAsZero/);
  assert.deepEqual(mapping.unusedColumns, []);
  const approved = approveMapping({ schema, table: source, mapping, reviewed: ['employee_id', 'total_hours'] });
  const { rows, quarantine, ready } = await applyMapping({ schema, table: source, approved });
  assert.deepEqual([rows, quarantine.map(entry => entry.row), ready], [[{ employee_id: 'E1', total_hours: 45 }], [3], false]);
  const moved = await moveColumns({ schema, table: source, approved });
  assert.deepEqual([moved.columns[1], moved.records.map(record => record.values.total_hours)], [{ target: 'total_hours', op: 'sum', sources: ['Regular Hours', 'Overtime Hours'] }, [45, null]]);
  // A column with the total wins, and columns that are not parts are not added.
  assert.equal((await suggest(['Regular Hours', 'Overtime Hours', 'Total Hours'], [['40', '5', '45']])).op, 'number');
  assert.equal((await suggest(['Regular Hours', 'Hours Rate'], [['40', '5']])).op, 'skip');
  assert.equal((await suggest(['Regular Hours', 'Shift Hours'], [['40', 'Day']])).op, 'skip');
});

test('approval needs every column, and an approved mapping holds no source rows', async () => {
  const schema = schemaOf({ ...text('id'), required: true }, { name: 'hours', type: 'number' });
  const source = table(['Worker', 'Hours'], [['SYNTH-001', '40']]);
  const mapping = draft({ id: { op: 'text', source: 'Worker', why: 'SYNTH-001' }, hours: { op: 'number', source: 'Hours' } });
  const approve = (extra = {}) => approveMapping({ schema, table: source, mapping, reviewed: ['id', 'hours'], ...extra });
  assert.throws(() => approve({ reviewed: ['id'] }), { code: 'REVIEW_REQUIRED' });
  assert.throws(() => approve({ mapping: draft({ ...mapping.fields, id: { op: 'skip' } }) }), { code: 'REQUIRED_NOT_MAPPED' });
  const approved = JSON.parse(JSON.stringify(approve()));
  assert.ok(!JSON.stringify(approved).includes('SYNTH-001'));
  const apply = (extra = {}) => applyMapping({ schema, table: source, approved, ...extra });
  assert.deepEqual((await apply()).rows, [{ id: 'SYNTH-001', hours: 40 }]);
  assert.equal((await apply({ table: table(['Hours', 'Worker'], [['40', 'x']]) })).ready, true);
  const described = { ...schema, columns: schema.columns.map(column => ({ ...column, aliases: ['new'], description: 'new' })) };
  assert.equal((await apply({ schema: described })).ready, true);
  await assert.rejects(apply({ schema: { ...schema, name: 'other' } }), { code: 'SCHEMA_CHANGED' });
  await assert.rejects(apply({ table: table(['ID', 'Hours'], [['1', '2']]) }), { code: 'SOURCE_CHANGED' });
  approved.fields.hours.op = 'text';
  await assert.rejects(apply(), { code: 'MAPPING_CHANGED' });
});

test('columns known only by position must keep their order', async () => {
  const schema = schemaOf(text('a'));
  const approved = approveMapping({ schema, table: table(['X', 'X (2)', 'Y'], [['1', '2', '3']]), mapping: draft({ a: { op: 'text', source: 'X (2)' } }), reviewed: ['a'] });
  await assert.rejects(applyMapping({ schema, table: table(['X', 'Y', 'X (2)'], [['1', '2', '3']]), approved }), { code: 'SOURCE_CHANGED' });
});

test('a unique alias can have another number than its target', async () => {
  const schema = schemaOf({ ...text('line_14.jan'), aliases: ['Offer Code Jan', 'Series 1 Code Jan'] }, { ...text('line_16.jan'), aliases: ['Safe Harbor Jan', 'Series 2 Code Jan'] }, { ...text('box_5'), aliases: ['Wage Base Code'] });
  const { fields } = await suggestMapping({ schema, table: table(['Series_1_Jan', 'Series_2_Jan', 'Wage Base Code Id'], [['1E', '2C', 'x']]) });
  assert.deepEqual(['line_14.jan', 'line_16.jan', 'box_5'].map(name => [fields[name].source, fields[name].status]), [['Series_1_Jan', 'review'], ['Series_2_Jan', 'review'], ['Wage Base Code Id', 'review']]);
  const people = schemaOf({ ...text('person_1.ssn'), aliases: ['SSN'] }, { ...text('person_2.ssn'), aliases: ['SSN'] });
  assert.equal((await suggestMapping({ schema: people, table: table(['Person 3 SSN Number'], [['1']]) })).fields['person_2.ssn'].op, 'skip');
  assert.ok(similarity('jan_code', 'Months Covered 1 Code') >= 0.55 && similarity('feb_code', 'Months Covered 1 Code') === 0);
});

test('a decimal comma, a currency and a percent sign are read only as the mapping says', () => {
  const comma = { decimal: ',' };
  for (const [value, format, expected] of [
    ['149,00 €', comma, 149], ['1.234,56', comma, 1234.56], ['1 234,56 EUR', comma, 1234.56], ['1.500', comma, 1500], ['-€5,50', comma, -5.5],
    ['1,666', undefined, 1666], ['12.50 USD', undefined, 12.5], ['CHF 12.50', undefined, 12.5], ['US$ 1,200', undefined, 1200], [12.5, comma, 12.5],
    ['56.0%', { percent: 'number' }, 56], ['56.1%', { percent: 'fraction' }, 0.561], ['7,5 %', { decimal: ',', percent: 'fraction' }, 0.075], ['(2%)', { percent: 'number' }, -2],
    // A space can only separate the thousands, so it says nothing about the decimals.
    ['1 886', undefined, 1886], ['1\u00a0234\u00a0567.50', undefined, 1234567.5], ['4\u202f600 ₽', undefined, 4600],
    ['12', { percent: 'number' }, 12], [0.56, { percent: 'fraction' }, 0.56], ['0', { percent: 'fraction' }, 0],
    // The unit says "one piece", or it names pieces.
    ['12.50 ea', undefined, 12.5], ['$100 ea.', undefined, 100], ['5.00/each', undefined, 5], ['$1,250.00 per piece', undefined, 1250], ['12 pcs', undefined, 12], ['7,50 € / Stück', comma, 7.5], ['3 uds.', undefined, 3], ['5 st', undefined, 5], ['24个', undefined, 24]
  ]) assert.equal(parseNumber(value, format), expected, String(value));
  for (const [value, format, reason] of [
    ['149,00', undefined, /set decimal to ","/], ['1.5', comma, /set decimal to "\."/], ['1,23,456', comma, /^Not a number$/], ['56%', undefined, /percentage; set percent/],
    ['12', { percent: 'fraction' }, /no percent sign/], [0.56, { percent: 'number' }, /without a percent sign/], ['$5 USD', undefined, /Not a number/], ['12.50 kg', undefined, /Not a number/], ['$5.00 / 100', undefined, /Not a number/], ['$5.00 per 100 pcs', undefined, /Not a number/],
    ['12 34', undefined, /Not a number/], ['1 23 456', undefined, /Not a number/], ['1st', undefined, /Not a number/], ['ea', undefined, /Not a number/], ['$ each', undefined, /Not a number/], ['12 pcs per case', undefined, /Not a number/], ['15 (10 add on)', undefined, /Not a number/], ['12,50 ea', undefined, /set decimal to ","/]
  ]) assert.throws(() => parseNumber(value, format), { message: reason }, String(value));
});

test('numbers with the currency signs of more countries are read, and Indian digit groups need a rupee sign', () => {
  const comma = { decimal: ',' };
  for (const [value, format, expected] of [
    ['₹450.00', undefined, 450], ['Rs. 1,250', undefined, 1250], ['₹1,25,000', undefined, 125000], ['12,34,567.50 INR', undefined, 1234567.5], ['₺ 99', undefined, 99],
    ['R$ 1.234,50', comma, 1234.5], ['1\u00a0234,50 zł', comma, 1234.5], ['12,50 Kč', comma, 12.5], ['1 500 ₽', comma, 1500], ['350 THB', undefined, 350]
  ]) assert.equal(parseNumber(value, format), expected, value);
  for (const value of ['10,25,100', '$1,25,000', '₹1,25,00', '₹1,250,00', '12 zl', '₹450 INR']) assert.throws(() => parseNumber(value), /Not a number/, value);
});

test('the decimal mark comes from the whole column, and then from the other columns', async () => {
  const schema = schemaOf(text('code'), { name: 'price', type: 'number' }, { name: 'weight', type: 'number' });
  const comma = table(['Code', 'Price', 'Weight'], [['A', '1,666', '1.250'], ['B', '149,00', '1.500'], ['C', '12,5', '2.000']]);
  const mapping = await suggestMapping({ schema, table: comma });
  assert.deepEqual([mapping.fields.price.decimal, mapping.fields.price.status], [',', 'ok']);
  assert.deepEqual([mapping.fields.weight.decimal, mapping.fields.weight.status], [',', 'review']);
  assert.deepEqual((await previewMapping({ schema, table: comma, mapping })).rows.map(row => [row.price, row.weight]), [[1.666, 1250], [149, 1500], [12.5, 2000]]);
  const profile = values => profileTable(table(['Price'], values.map(value => [value])))[0].decimal;
  assert.deepEqual([['1,666'], ['1,234,567'], ['1.234.567'], ['1,666', '2.50'], ['2,50', '2.50'], ['0,125'], ['12'], [12.5]].map(profile), ['either', '.', ',', '.', 'ambiguous', ',', null, null]);
  const plain = await suggestMapping({ schema, table: table(['Code', 'Price', 'Weight'], [['A', '1,666', '1.25'], ['B', '900', '3']]) });
  assert.deepEqual([plain.fields.price.decimal, plain.fields.price.status], [undefined, 'ok']);
});

test('percentages and mixed currencies go to review unless the target names a percentage', async () => {
  const source = table(['Item', 'Discount', 'Price'], [['A', '56.0%', '$5.00'], ['B', '12.5%', '7.00 EUR']]);
  const schema = schemaOf(text('item'), { name: 'discount', type: 'number' }, { name: 'price', type: 'number' });
  const mapping = await suggestMapping({ schema, table: source });
  assert.deepEqual([mapping.fields.discount.percent, mapping.fields.discount.status], ['number', 'review']);
  assert.equal(mapping.fields.price.status, 'review');
  assert.match(mapping.fields.price.why, /different currencies: \$, EUR/);
  mapping.fields.discount.percent = 'fraction';
  assert.deepEqual((await previewMapping({ schema, table: source, mapping })).rows.map(row => row.discount), [0.56, 0.125]);
  const named = await suggestMapping({ schema: schemaOf({ name: 'discount', type: 'number', description: 'The discount in percent' }), table: source });
  assert.deepEqual([named.fields.discount.percent, named.fields.discount.status], ['number', 'ok']);
  const field = extra => draft({ discount: { op: 'number', source: 'Discount', ...extra } });
  const problems = extra => validateMapping(field(extra), schemaOf({ name: 'discount', type: 'number' }), source).length;
  assert.deepEqual([problems({ percent: 'fraction', decimal: ',' }), problems({ percent: 'whole' }), problems({ decimal: ';' })], [0, 1, 1]);
});
