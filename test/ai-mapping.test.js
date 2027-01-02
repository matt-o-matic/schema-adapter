import test from 'node:test';
import assert from 'node:assert/strict';
import { previewMapping, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';
import { openai } from '@matt-o-matic/schema-adapter/openai';
import { maskValue } from '../dist/provider.js';
import { table } from './helpers.js';

const schema = {
  name: 'members', columns: [
    { name: 'id', type: 'string', aliases: ['Member #'] }, { name: 'region', type: 'enum', values: ['Eastland', 'Westland'] },
    { name: 'hired', type: 'date' }, { name: 'balance', type: 'number' }
  ]
};
const source = () => table(['Member', 'Area', 'Hired', 'Bal', 'Bal (2)'], [['00417', 'Eastland', '03/07/1984', '10.5', '1'], ['00982', 'Zoë Ünal', '04/08/1984', '20', '2']], { titles: ['Secret Report'], sheet: 'Payroll', label: 'Payroll' });
const entry = fields => ({ op: 'text', source: null, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 0.99, why: 'ok', ...fields });
const fake = (output, seen = []) => ({ name: 'fake', async complete(request) { seen.push(request); return { output }; } });

test('nothing is sent unless the caller passes a provider and shares something', async () => {
  const seen = [];
  await suggestMapping({ schema, table: source() });
  assert.equal((await suggestMapping({ schema, table: source(), provider: fake({}, seen), share: 'nothing' })).engine, 'rules');
  assert.equal(seen.length, 0);
  await assert.rejects(suggestMapping({ schema, table: source(), provider: fake({}, seen), share: 'all' }), { code: 'INVALID_INPUT' });
  await assert.rejects(suggestMapping({ schema, table: source(), provider: {} }), { code: 'INVALID_INPUT' });
});

test('a masked request is the default and holds no value, title or sheet name', async () => {
  const seen = [];
  await suggestMapping({ schema, table: source(), provider: fake({ fields: [] }, seen) });
  const input = JSON.parse(seen[0].input);
  assert.deepEqual(input.source.columns[0], { id: 'c1', name: 'Member', filled: 2, distinct: 2, dateOrder: null, shares: { number: 1, integer: 1, date: 0, boolean: 0 }, samples: ['99999', '99999'] });
  assert.deepEqual(input.source.columns[1].samples, ['Aaaaaaaa', 'Aaa Aaaa']);
  assert.deepEqual(input.target.columns[1].values, ['Aaaaaaaa', 'Aaaaaaaa']);
  assert.deepEqual(Object.keys(input).concat(Object.keys(input.target), Object.keys(input.source)), ['target', 'source', 'name', 'columns', 'rows', 'columns']);
  const sent = JSON.stringify(seen[0]);
  for (const secret of ['00417', '00982', 'Eastland', 'Westland', 'Zoë', 'Ünal', '1984', '10.5', 'Secret', 'Payroll']) assert.ok(!sent.includes(secret), secret);
  assert.ok(!seen[0].responseSchema.properties.fields.items.properties.op.enum.includes('map'));
});

test('a header that could be data is masked too', async () => {
  const seen = [];
  await suggestMapping({ schema, table: { ...source(), columns: ['Ann Lee', 'a', 'b', 'c', 'd'], headerSuspect: true }, provider: fake({ fields: [] }, seen) });
  assert.ok(!seen[0].input.includes('Ann'));
  assert.ok(seen[0].input.includes('Aaa Aaa'));
});

test('real values leave only with share: raw', async () => {
  const seen = [];
  await suggestMapping({ schema, table: source(), provider: fake({ fields: [] }, seen), share: 'raw' });
  assert.ok(seen[0].input.includes('00417') && seen[0].input.includes('Zoë Ünal'));
  assert.ok(!seen[0].input.includes('Payroll'));
});

test('masking covers every script', () => {
  assert.equal(maskValue('Avery Jones 42'), 'Aaaaa Aaaaa 99');
  assert.equal(maskValue('ÉCOLE Ångström 山田 ٣٤ é'), 'AAAAA Aaaaaaaa aa 99 a');
  assert.ok(!/[^\x20-\x7e]/.test(maskValue('😀 e\u0301 №')));
});

test('a model chooses columns, and facts from the file limit its confidence', async () => {
  const { engine, fields } = await suggestMapping({ schema, table: source(), provider: fake({ fields: [
    entry({ target: 'id', op: 'number', source: 'c1' }), entry({ target: 'region', source: 'c2' }),
    entry({ target: 'hired', op: 'text', source: 'c3' }), entry({ target: 'balance', op: 'number', source: 'c4' })
  ] }) });
  assert.equal(engine, 'fake');
  assert.deepEqual([fields.id.op, fields.id.source, fields.id.status], ['text', 'Member', 'ok']);
  assert.deepEqual([fields.region.op, fields.region.status], ['text', 'review']);
  assert.deepEqual([fields.hired.op, fields.hired.status], ['date', 'review']);
  assert.deepEqual([fields.balance.confidence, fields.balance.status], [0.6, 'review']);
});

test('hostile answers cannot add an operation, a column or a target', async () => {
  const good = entry({ target: 'id', source: 'c1' });
  const { fields } = await suggestMapping({ schema, table: source(), share: 'raw', provider: fake({ fields: [
    good, entry({ target: 'region', source: 'Area' }), entry({ target: 'hired', op: 'join', sources: ['c1', 'c99'] }),
    entry({ target: 'balance', op: 'constant', value: '5' }), entry({ target: '__proto__', source: 'c1' }), entry({ target: 'extra', source: 'c1' })
  ] }) });
  assert.deepEqual(Object.keys(fields), ['id', 'region', 'hired', 'balance']);
  assert.deepEqual([fields.id.op, fields.region.op === 'join', fields.hired.op === 'join'], ['text', false, false]);
  assert.match(fields.region.why, /refused/);
  assert.deepEqual([fields.region.status, fields.hired.status, fields.balance.status], ['review', 'review', 'review']);
  for (const output of [null, {}, { fields: 'x' }, { fields: [{ ...good, op: 'eval' }] }, { fields: [{ ...good, expr: '1' }] }, { fields: [{ ...good, confidence: NaN }] }, { fields: [{ target: 'id' }] }]) {
    await assert.rejects(suggestMapping({ schema, table: source(), share: 'raw', provider: fake(output) }), { code: 'PROVIDER_INVALID_RESPONSE' });
  }
});

test('a model can add columns, and a person always checks the sum', async () => {
  const one = { name: 's', columns: [{ name: 'total_hours', type: 'number' }, { name: 'note', type: 'string' }] };
  const rows = table(['Std', 'OT', 'Memo'], [['40', '5', 'x']]);
  const seen = [];
  const suggest = async (...fields) => (await suggestMapping({ schema: one, table: rows, provider: fake({ fields }, seen) })).fields;
  const { total_hours: total } = await suggest(entry({ target: 'total_hours', op: 'sum', sources: ['c1', 'c2'], confidence: 1 }));
  assert.deepEqual([total.op, total.sources, total.status], ['sum', ['Std', 'OT'], 'review']);
  assert.ok(seen[0].responseSchema.properties.fields.items.properties.op.enum.includes('sum'));
  for (const bad of [{ target: 'total_hours', sources: ['c1'] }, { target: 'total_hours', sources: ['c1', 'c9'] }, { target: 'note', sources: ['c1', 'c2'] }]) {
    const fields = await suggest(entry({ op: 'sum', ...bad }));
    assert.equal(fields[bad.target].op, 'skip');
  }
  // The model said nothing, so the sum of the local rules goes to the reviewer.
  const named = table(['Regular Hours', 'Overtime Hours'], [['40', '5']]);
  const { fields } = await suggestMapping({ schema: one, table: named, provider: fake({ fields: [] }) });
  assert.deepEqual([fields.total_hours.op, fields.total_hours.status], ['sum', 'review']);
});

test('a map translates values and still obeys the enum', async () => {
  const one = { name: 's', columns: [{ name: 'region', type: 'enum', values: ['East', 'West'] }] };
  const rows = table(['R'], [['e'], ['North']]);
  const mapping = await suggestMapping({ schema: one, table: rows, share: 'raw', provider: fake({ fields: [entry({ target: 'region', op: 'map', source: 'c1', value_map: [{ from: 'e', to: 'East' }] })] }) });
  const result = await previewMapping({ schema: one, table: rows, mapping });
  assert.deepEqual([result.rows, result.stats.quarantined], [[{ region: 'East' }], 1]);
});

test('a failed or canceled call is an error, not a silent fallback', async () => {
  await assert.rejects(suggestMapping({ schema, table: source(), provider: { name: 'fake', async complete() { throw new Error('no network'); } } }), { code: 'PROVIDER_FAILED', message: /no network/ });
  const controller = new AbortController();
  const waiting = suggestMapping({ schema, table: source(), signal: controller.signal, provider: { name: 'fake', complete: ({ signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); controller.abort(); }) } });
  await assert.rejects(waiting, { code: 'ABORTED' });
});

test('the OpenAI provider sends one strict request that is not stored', async () => {
  const calls = [];
  const answer = (status, body) => openai({ apiKey: 'sk-test', fetch: async (url, options) => { calls.push([url, options]); return new Response(JSON.stringify(body), { status }); } });
  const request = { task: 'read-table', instructions: 'do', input: 'text', images: [{ mediaType: 'image/png', data: new Uint8Array([1, 2, 3]) }], responseSchema: { type: 'object' } };
  const done = { status: 'completed', output: [{ content: [{ type: 'output_text', text: '{"a":1}' }] }], model: 'gpt-6-luna-dated', usage: { input_tokens: 50, input_tokens_details: { cached_tokens: 20, cache_write_tokens: 10 }, output_tokens: 6, output_tokens_details: { reasoning_tokens: 4 } } };
  assert.deepEqual(await answer(200, done).complete(request), { output: { a: 1 }, usage: { inputTokens: 50, cachedInputTokens: 20, cacheWriteTokens: 10, outputTokens: 6, reasoningTokens: 4 }, model: 'gpt-6-luna-dated' });
  const [url, { headers, body }] = calls[0];
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(headers.authorization, 'Bearer sk-test');
  const sent = JSON.parse(body);
  assert.deepEqual([sent.model, sent.store, sent.text.format.strict, sent.input[0].content[1].image_url], ['gpt-6-luna', false, true, 'data:image/png;base64,AQID']);
  await assert.rejects(answer(401, { error: { message: 'Incorrect API key: sk-secret.' } }).complete(request), error => /401/.test(error.message) && !error.message.includes('sk-secret'));
  await assert.rejects(answer(200, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }).complete(request), /max_output_tokens/);
  assert.throws(() => openai({ apiKey: '' }), { code: 'INVALID_INPUT' });
});

test('long alias lists do not grow the request', async () => {
  const seen = [];
  const long = { name: 's', columns: [{ name: 'id', type: 'string', aliases: [...Array.from({ length: 100 }, (_, i) => `Unrelated ${i}`), 'Member Number'] }] };
  await suggestMapping({ schema: long, table: source(), provider: fake({ fields: [] }, seen) });
  const { aliases } = JSON.parse(seen[0].input).target.columns[0];
  assert.ok(aliases.length <= 6 && aliases.includes('Member Number'));
});

const answering = entries => ({ name: 'fixed', async complete() { return { output: { fields: entries.map(entry => ({ source: null, sources: null, part: null, order: null, separator: null, value: null, value_map: null, confidence: 1, why: '', ...entry })) } }; } });
const csv = async content => (await readDocument({ bytes: new TextEncoder().encode(content), fileName: 'x.csv' })).tables[0];

test('one source for two targets stays ok only for the target that it fits (#6)', async () => {
  const table = await csv('First,Acct #\nAvery,900-11\nMorgan,000-12\n');
  const schema = { name: 's', columns: [{ name: 'middle_initial', type: 'string' }, { name: 'account_number', type: 'string', aliases: ['Acct #'] }] };
  const provider = answering([{ target: 'middle_initial', op: 'text', source: 'c2' }, { target: 'account_number', op: 'text', source: 'c2' }]);
  const { fields } = await suggestMapping({ schema, table, provider });
  assert.deepEqual([fields.middle_initial.status, fields.account_number.status], ['review', 'ok']);
  assert.match(fields.middle_initial.why, /Another target/);
});

test('a column that holds only the last name is copied and not split (#7)', async () => {
  const table = await csv('Last Name,First Name\nJones,Avery\nde la Cruz,Morgan\nSmith Jones,Sam\n');
  const schema = { name: 's', columns: [{ name: 'last_name', type: 'string' }] };
  const { fields } = await suggestMapping({ schema, table, provider: answering([{ target: 'last_name', op: 'name', part: 'last', source: 'c1' }]) });
  assert.deepEqual((await previewMapping({ schema, table, mapping: { fields } })).rows.map(row => row.last_name), ['Jones', 'de la Cruz', 'Smith Jones']);
});

test('names about different people are never sure, with rules or with a model', async () => {
  const table = await csv('Spouse Enrolled in Coverage,Member Id\nyes,1\nno,2\n');
  const schema = { name: 's', columns: [{ name: 'employee_enrolled_in_coverage', type: 'boolean', aliases: ['Enrolled in Coverage'] }, { name: 'employee_id', type: 'string' }] };
  for (const provider of [undefined, answering([{ target: 'employee_enrolled_in_coverage', op: 'boolean', source: 'c1' }, { target: 'employee_id', op: 'text', source: 'c2' }])]) {
    const { fields } = await suggestMapping({ schema, table, provider });
    assert.equal(fields.employee_enrolled_in_coverage.status, 'review');
    if (provider) assert.equal(fields.employee_id.status, 'ok');
  }
});

test('columns that the model leaves out go to the reviewer (#9)', async () => {
  const table = await csv('Name,Active 1,Active 2,Shoe Size\nAvery Jones,Y,N,9\nQuinn Park,Y,Y,8\n');
  const schema = { name: 's', columns: [{ name: 'name', type: 'string' }, { name: 'active_1', type: 'boolean' }, { name: 'active_2', type: 'boolean' }, { name: 'region', type: 'string' }] };
  const { fields, unusedColumns } = await suggestMapping({ schema, table, provider: answering([{ target: 'name', op: 'text', source: 'c1' }]) });
  assert.deepEqual([fields.active_1.source, fields.active_1.status, fields.active_2.source, fields.region.op], ['Active 1', 'review', 'Active 2', 'skip']);
  assert.match(fields.active_1.why, /local rules/);
  assert.deepEqual(unusedColumns, ['Shoe Size']);
  assert.deepEqual((await suggestMapping({ schema, table })).unusedColumns, ['Shoe Size']);
});

test('a weak match of the local rules does not fill a target that the model left out (#10)', async () => {
  const table = await csv('First Name,Dep 1 DOB,Overtime Hours,Active 1\nAvery,02/13/2010,5,Y\nQuinn,03/14/2012,2,N\n');
  const schema = { name: 's', columns: [{ name: 'first_name', type: 'string' }, { name: 'member_birth_date', type: 'date', aliases: ['DOB'] }, { name: 'vacation_hours', type: 'number', aliases: ['Time Off Hours'] }, { name: 'active_1', type: 'boolean' }] };
  const { fields, unusedColumns } = await suggestMapping({ schema, table, provider: answering([{ target: 'first_name', op: 'text', source: 'c1' }]) });
  assert.deepEqual([fields.active_1.source, fields.active_1.status, fields.member_birth_date.op, fields.vacation_hours.op], ['Active 1', 'review', 'skip', 'skip']);
  assert.deepEqual(unusedColumns, ['Dep 1 DOB', 'Overtime Hours']);
});
