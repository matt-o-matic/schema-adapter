// The tokens of every provider call reach the caller, also if the call or the complete function fails. No network.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractRecords, proposeSchema, readDocument, suggestMapping, sumUsage } from '@matt-o-matic/schema-adapter';
import { openai } from '@matt-o-matic/schema-adapter/openai';

const at = name => fileURLToPath(new URL(`../${name}`, import.meta.url));
const schema = { name: 's', columns: [{ name: 'vendor', type: 'string' }, { name: 'total', type: 'number' }] };
const TOKENS = { inputTokens: 100, cachedInputTokens: 60, cacheWriteTokens: 10, outputTokens: 20, reasoningTokens: 15 };
const times = (count, more = {}) => ({ calls: count, unreported: 0, ...Object.fromEntries(Object.entries(TOKENS).map(([key, value]) => [key, value * count])), ...more });
const NONE = { ...times(0), models: [] };

/** The smallest answer that has the right shape. */
function emptyAnswer({ type, properties, enum: values }) {
  const kinds = [].concat(type);
  if (values) return values[0];
  if (kinds.includes('null')) return null;
  return { object: () => Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, emptyAnswer(value)])), array: () => [], string: () => '', boolean: () => false }[kinds[0]]?.() ?? 0;
}
function fake(answer = ({ responseSchema }) => ({ output: emptyAnswer(responseSchema), usage: TOKENS, model: 'exact-model' })) {
  const provider = { name: 'fake', asked: [], async complete(request) { provider.asked.push(request.task); return answer(request, provider.asked.length); } };
  return provider;
}
const table = { id: 'T1', label: 'T1', sheet: null, page: null, kind: 'sheet', headerRow: 1, headerSuspect: false, columns: ['Shop', 'Total'], columnIndexes: [0, 1], rows: [{ row: 2, page: null, cells: ['Acme', '5'] }], titles: [], notes: [] };
const refused = async work => { try { await work; } catch (error) { return error; } throw new Error('It did not fail.'); };

test('each function returns the tokens of all its calls, and onUsage gets each call one time', async () => {
  const ways = {
    'a mapping': (provider, onUsage) => suggestMapping({ schema, table, provider, onUsage }),
    'a proposal': (provider, onUsage) => proposeSchema(at('samples/orders.csv'), { provider, onUsage }),
    'a proposal that also reads the file with a model': (provider, onUsage) => proposeSchema(at('samples/orders.csv'), { provider, onUsage, readSheets: { provider, sendDocument: true } }),
    'an image': (provider, onUsage) => readDocument(at('eval/documents/table-scan.png'), { onUsage, readImages: { provider, sendDocument: true } }),
    'the pages of a PDF': (provider, onUsage) => readDocument(at('samples/statement.pdf'), { onUsage, readPages: { provider, sendDocument: true } }),
    'a sheet': (provider, onUsage) => readDocument(at('samples/orders.csv'), { onUsage, readSheets: { provider, sendDocument: true } })
  };
  // This layout fits no sheet, so the tables come from the rules, after several calls.
  const misfit = { tables: [{ title: '', records: '900', titles: '', subtitles: '', heads: '', fill: '', continued: '', leftOut: [], spread: { options: [], labels: '', values: [], of: { name: '', proposed: '' } }, columns: [{ column: 'A', name: 'A900', proposed: '' }] }], outside: '' };
  const answer = ({ task, responseSchema, images }) => ({ output: task === 'read-table' && !images ? misfit : emptyAnswer(responseSchema), usage: TOKENS, model: 'exact-model' });
  for (const [name, work] of Object.entries(ways)) {
    const provider = fake(answer), seen = [];
    const { usage } = await work(provider, call => { seen.push(call); });
    const count = provider.asked.length;
    assert.ok(count > 0, name);
    if (name.includes('also')) assert.deepEqual([...new Set(provider.asked)], ['read-table', 'schema']);
    assert.deepEqual(usage, { ...times(count), models: [{ model: 'exact-model', ...times(count) }] }, name);
    assert.deepEqual(seen.map(({ task }) => task).sort(), [...provider.asked].sort(), name);
    assert.deepEqual(seen[0], { task: provider.asked[0], provider: 'fake', model: 'exact-model', tokens: TOKENS }, name);
  }
});

test('without a model, all numbers are 0', async () => {
  assert.deepEqual((await suggestMapping({ schema, table })).usage, NONE);
  assert.deepEqual((await suggestMapping({ schema, table, provider: fake(), share: 'nothing' })).usage, NONE);
  assert.deepEqual((await readDocument(at('samples/orders.csv'))).usage, NONE);
  assert.deepEqual((await proposeSchema(at('samples/orders.csv'))).usage, NONE);
});

test('documents count every call: also one whose answer has the wrong shape', async () => {
  const provider = fake(({ task, responseSchema, input }, count) => {
    if (task === 'split') return { output: { pages: [...input.split('\n')[0].matchAll(/\d+/g)].map(([page]) => ({ page: Number(page), segments: [emptyAnswer(responseSchema.properties.pages.items.properties.segments.items)] })) }, usage: TOKENS };
    // One invoice gets an answer with the wrong shape. The model did the work, so its tokens count.
    return { output: count === 2 ? { wrong: true } : emptyAnswer(responseSchema), usage: TOKENS };
  });
  const seen = [];
  const result = await extractRecords(at('samples/invoices.pdf'), { schema, provider, sendDocument: true, concurrency: 1, onUsage: call => { seen.push(call); } });
  assert.deepEqual(result.failed.map(({ code }) => code), ['PROVIDER_INVALID_RESPONSE']);
  assert.ok(provider.asked.length > 3);
  assert.deepEqual([result.usage.calls, result.usage.inputTokens, seen.length], [provider.asked.length, provider.asked.length * 100, provider.asked.length]);
});

test('a function that throws still told the tokens of its calls', async () => {
  const seen = [], onUsage = call => { seen.push(call.tokens); };
  const broken = fake(() => { throw Object.assign(new Error('cut'), { usage: TOKENS, model: 'exact-model' }); });
  assert.equal((await refused(suggestMapping({ schema, table, provider: broken, onUsage }))).code, 'PROVIDER_FAILED');
  // The second of the two calls ends after the function has thrown.
  await new Promise(setImmediate);
  assert.deepEqual(seen, [TOKENS, TOKENS]);

  // The caller cancels, and the service answers later.
  const stop = new AbortController(), late = [];
  let answer;
  const slow = fake(() => new Promise(resolve => { answer = () => resolve({ output: {}, usage: TOKENS }); stop.abort(); }));
  const error = await refused(readDocument(at('samples/orders.csv'), { signal: stop.signal, onUsage: call => { late.push(call.tokens); }, readSheets: { provider: slow, sendDocument: true } }));
  assert.deepEqual([error.code, late], ['ABORTED', []]);
  answer();
  await new Promise(setImmediate);
  assert.deepEqual(late, [TOKENS]);
});

test('a call without usable numbers is unreported, and the totals stay numbers', async () => {
  for (const usage of [undefined, null, {}, { inputTokens: 5 }, { inputTokens: NaN, outputTokens: 1 }, { inputTokens: -1, outputTokens: 1 }, { inputTokens: '5', outputTokens: 1 }]) {
    const seen = [];
    const result = await suggestMapping({ schema, table, provider: fake(({ responseSchema }) => ({ output: emptyAnswer(responseSchema), usage })), onUsage: call => { seen.push(call.tokens); } });
    assert.deepEqual(result.usage, { ...times(0, { calls: 2, unreported: 2 }), models: [{ model: 'fake', ...times(0, { calls: 2, unreported: 2 }) }] });
    assert.deepEqual(seen, [null, null]);
  }
  // A provider from before the new parts gives two numbers.
  const { usage } = await suggestMapping({ schema, table, provider: fake(({ responseSchema }) => ({ output: emptyAnswer(responseSchema), usage: { inputTokens: 5, outputTokens: 1, reasoningTokens: NaN } })) });
  assert.deepEqual([usage.unreported, usage.inputTokens, usage.outputTokens, usage.cachedInputTokens, usage.reasoningTokens], [0, 10, 2, 0, 0]);
  assert.equal((await refused(suggestMapping({ schema, table, onUsage: 'yes' }))).code, 'INVALID_INPUT');
});

test('sumUsage adds results and keeps the models apart', () => {
  const of = (model, count) => ({ ...times(count), models: [{ model, ...times(count) }] });
  const first = of('a', 1);
  assert.deepEqual(sumUsage(first, of('b', 2), of('a', 3)), { ...times(6), models: [{ model: 'a', ...times(4) }, { model: 'b', ...times(2) }] });
  assert.deepEqual(first, of('a', 1));
  assert.deepEqual(sumUsage(), NONE);
  const call = { task: 'split', provider: 'p', model: 'a', tokens: TOKENS };
  assert.deepEqual(sumUsage(first, call, { ...call, tokens: null }), { ...times(2, { calls: 3, unreported: 1 }), models: [{ model: 'a', ...times(2, { calls: 3, unreported: 1 }) }] });
});

const USAGE = { input_tokens: 100, input_tokens_details: { cached_tokens: 60, cache_write_tokens: 10 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 15 }, total_tokens: 120 };

test('the OpenAI provider keeps the tokens of an answer that it refuses', async () => {
  const text = value => [{ content: [{ type: 'output_text', text: value }] }];
  const bad = [
    [/max_output_tokens/, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }],
    [/refused/, { status: 'completed', output: [{ content: [{ type: 'refusal', refusal: 'no' }] }] }],
    [/no text/, { status: 'completed', output: [] }],
    [/not valid JSON/, { status: 'completed', output: text('{"a":') }]
  ];
  const ask = (body, status = 200) => refused(openai({ apiKey: 'sk-test', fetch: async () => new Response(JSON.stringify(body), { status }) }).complete({ task: 'split', instructions: 'x', input: 'y', responseSchema: { type: 'object' } }));
  for (const [message, body] of bad) {
    const error = await ask({ model: 'gpt-6-luna-dated', usage: USAGE, ...body });
    assert.match(error.message, message);
    assert.deepEqual([error.usage, error.model], [TOKENS, 'gpt-6-luna-dated']);
  }
  const error = await ask({ error: { message: 'Too many requests' } }, 429);
  assert.deepEqual([error.usage, error.model], [undefined, undefined]);
});

test('the command line tells the tokens, also if the command fails', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'schema-adapter-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(path.join(folder, 'schema.json'), JSON.stringify({ name: 's', columns: [{ name: 'customer', type: 'string' }] }));
  const run = async (body, ...args) => {
    const stub = path.join(folder, 'stub.mjs');
    await writeFile(stub, `globalThis.fetch = async () => new Response(${JSON.stringify(JSON.stringify({ model: 'gpt-6-luna-dated', ...body }))});`);
    return new Promise(resolve => execFile(process.execPath, ['--import', pathToFileURL(stub).href, at('bin/schema-adapter.js'), ...args], { cwd: folder, env: { ...process.env, OPENAI_API_KEY: 'sk-test' } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));
  };
  const line = 'gpt-6-luna-dated: 2 calls, 200 input tokens (120 from the cache, 20 written to it), 40 output tokens (30 for reasoning).\n';
  const map = ['map', at('samples/orders.csv'), '--schema', 'schema.json', '--ai', 'openai'];
  const good = await run({ status: 'completed', usage: USAGE, output: [{ content: [{ type: 'output_text', text: '{"fields":[]}' }] }] }, ...map);
  assert.ok(good.stderr.endsWith(line), good.stderr);
  assert.deepEqual([JSON.parse(good.stdout).usage.calls, JSON.parse(good.stdout).usage.models[0].cachedInputTokens], [2, 120]);
  const cut = await run({ status: 'incomplete', usage: USAGE }, ...map);
  assert.equal(cut.code, 1);
  assert.match(cut.stderr, /^PROVIDER_FAILED/);
  assert.ok(cut.stderr.includes('gpt-6-luna-dated: '), cut.stderr);
  const local = await run({}, ...map.slice(0, 4));
  assert.ok(!local.stderr.includes('tokens'), local.stderr);
});
