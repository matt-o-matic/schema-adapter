import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDemo } from '../dist/demo.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const sample = name => path.join(root, 'samples', name);
const run = (args, cwd, env = {}) => new Promise(resolve => {
  execFile(process.execPath, [path.join(root, 'bin', 'schema-adapter.js'), ...args], { cwd, env: { ...process.env, OPENAI_API_KEY: '', ...env } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
});

test('the command line goes from a workbook to rows', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'schema-adapter-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const at = args => run(args, folder);
  const proposed = await at(['propose', sample('orders.csv'), '--name', 'orders', '--out', 'proposal.json']);
  assert.equal(proposed.code, 2, proposed.stderr);
  assert.match((await at(['accept', 'proposal.json'])).stderr, /^OPEN_QUESTIONS/);
  assert.equal((await at(['accept', 'proposal.json', '--accept-questions', '--out', 'schemas'])).code, 0);
  assert.equal((await at(['map', sample('orders.csv'), '--schema', 'schemas/orders.json', '--out', 'draft.json'])).code, 0);
  assert.match((await at(['approve', 'draft.json', '--file', sample('orders.csv'), '--schema', 'schemas/orders.json'])).stderr, /--reviewed/);
  assert.equal((await at(['approve', 'draft.json', '--file', sample('orders.csv'), '--schema', 'schemas/orders.json', '--reviewed', 'all', '--out', 'mapping.json'])).code, 0);
  const converted = await at(['convert', sample('orders.csv'), '--schema', 'schemas/orders.json', '--mapping', 'mapping.json']);
  assert.deepEqual([converted.code, JSON.parse(converted.stdout).stats.converted], [0, 4]);
  // A draft is not an approved mapping.
  assert.match((await at(['convert', sample('orders.csv'), '--schema', 'schemas/orders.json', '--mapping', 'draft.json'])).stderr, /^INVALID_MAPPING/);
  assert.equal((await at(['convert', sample('orders.csv'), '--schema', 'schemas/orders.json', '--mapping', 'draft.json', '--draft'])).code, 2);
});

test('tables with the same title are told apart by their id and their place', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'schema-adapter-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const lists = 'Price list,,\nItem,Code,Price\nBolt,A1,1.50\nNut,A2,0.50\nScrew,A3,0.75\n,,\nPrice list,,\nName,Unit price,Stock\nPipe,4.50,3\nTee,2.50,8\nElbow,2.75,9\n';
  const schema = { name: 'items', columns: [{ name: 'name', type: 'string', required: true }, { name: 'price', type: 'number' }, { name: 'stock', type: 'integer' }] };
  await Promise.all([writeFile(path.join(folder, 'lists.csv'), lists), writeFile(path.join(folder, 'items.json'), JSON.stringify(schema))]);
  const map = (...args) => run(['map', 'lists.csv', '--schema', 'items.json', ...args], folder), names = /T1 \(Price list, columns A to C, rows 3 to 5\), T2 \(Price list, columns A to C, rows 9 to 11\)/;
  assert.match((await map()).stderr, /Using the table "T2 \(Price list, columns A to C, rows 9 to 11\)"/);
  // The title alone does not say which list is meant, so nothing is chosen.
  const unclear = await map('--table', 'Price list');
  assert.deepEqual([unclear.code, unclear.stdout], [1, '']);
  assert.match(unclear.stderr, names);
  assert.match((await map('--table', 'T9')).stderr, names);
  assert.equal(JSON.parse((await map('--table', 'T1')).stdout).fields.price.source, 'Price');
});

test('the command line explains a wrong call and keeps the key and the document private', async () => {
  const errors = await Promise.all([['tables'], ['tables', 'missing.csv'], ['toString', 'x'], ['tables', sample('orders.csv'), '--ai', 'openai'], ['tables', sample('orders.csv'), '--ai', 'other'], ['extract', sample('invoices.pdf'), '--schema', sample('schemas/invoices.json')]].map(args => run(args)));
  assert.deepEqual(errors.map(({ code }) => code), [1, 1, 1, 1, 1, 1]);
  assert.match(errors[3].stderr, /OPENAI_API_KEY/);
  assert.match(errors[5].stderr, /^PROVIDER_REQUIRED/);
  const extract = await run(['extract', sample('invoices.pdf'), '--schema', path.join(root, 'examples/schemas/invoice.json'), '--ai', 'openai'], root, { OPENAI_API_KEY: 'sk-secret' });
  assert.match(extract.stderr, /^CONSENT_REQUIRED/);
  assert.doesNotMatch(extract.stderr, /sk-secret/);
  assert.equal((await run(['--version'])).stdout.trim(), JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version);
  assert.match((await run(['--help'])).stdout, /Usage/);
});

const post = (url, path_, body, headers = {}) => new Promise((resolve, reject) => {
  const call = request(url + path_, { method: 'POST', headers: { 'x-schema-adapter': '1', ...headers } }, async response => {
    let text = '';
    for await (const chunk of response) text += chunk;
    resolve({ status: response.statusCode, headers: response.headers, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text });
  });
  call.on('error', reject);
  call.end(body);
});

test('the review page tells the tokens of all calls, also of a request that failed', async t => {
  const stop = new AbortController();
  const tokens = { inputTokens: 100, cachedInputTokens: 60, outputTokens: 20, reasoningTokens: 15 };
  let fails = false;
  const provider = { name: 'fake', async complete() { if (fails) throw Object.assign(new Error('cut'), { usage: tokens }); return { output: { fields: [] }, usage: tokens, model: 'exact-model' }; } };
  const { url, closed } = await startDemo({ port: 0, provider, signal: stop.signal });
  t.after(async () => { stop.abort(); await closed; });
  const state = async () => (await post(url, '/api/state', '{}')).body;
  assert.deepEqual([(await state()).model, (await state()).usage.calls], ['fake', 0]);
  const schema = JSON.parse(await readFile(sample('schemas/orders.json'), 'utf8'));
  const { body: { opened, tables } } = await post(url, '/api/open?name=orders.csv', await readFile(sample('orders.csv')));
  const suggest = () => post(url, '/api/suggest', JSON.stringify({ opened, schema, table: tables[0].id }));
  assert.equal((await suggest()).status, 200);
  fails = true;
  assert.equal((await suggest()).body.code, 'PROVIDER_FAILED');
  const { usage } = await state();
  assert.deepEqual([usage.calls, usage.inputTokens, usage.cachedInputTokens, usage.reasoningTokens], [4, 400, 240, 60]);
  assert.deepEqual(usage.models.map(({ model, calls }) => [model, calls]), [['exact-model', 2], ['fake', 2]]);
});

test('the review page converts a file and refuses other sites', async t => {
  const stop = new AbortController();
  const { url, closed } = await startDemo({ port: 0, signal: stop.signal });
  t.after(async () => { stop.abort(); await closed; });
  assert.match(url, /^http:\/\/127\.0\.0\.1:/);
  const page = await fetch(url);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal((await post(url, '/api/state', '{}', { host: 'evil.example' })).status, 403);
  assert.equal((await post(url, '/api/state', '{}', { 'x-schema-adapter': '' })).status, 403);
  assert.equal((await fetch(`${url}/..%2fpackage.json`)).status, 404);
  const bytes = await readFile(sample('orders.csv'));
  const schema = JSON.parse(await readFile(sample('schemas/orders.json'), 'utf8'));
  const { body: { opened, tables } } = await post(url, '/api/open?name=orders.csv', bytes);
  const table = tables[0].id;
  const { body: mapping } = await post(url, '/api/suggest', JSON.stringify({ opened, schema, table }));
  const { body: done } = await post(url, '/api/convert', JSON.stringify({ opened, schema, table, mapping, reviewed: schema.columns.map(column => column.name) }));
  assert.equal(done.result.stats.total, 4);
  const refused = await post(url, '/api/convert', JSON.stringify({ opened, schema, table, mapping, reviewed: [] }));
  assert.deepEqual([refused.status, refused.body.code], [400, 'REVIEW_REQUIRED']);
  assert.equal((await post(url, '/api/extract', JSON.stringify({ opened, schema }))).body.code, 'PROVIDER_REQUIRED');
  // A second tab opens another file. The first tab must not get the rows of that file.
  const same = await post(url, '/api/open?name=lists.csv', 'Price list,,\nItem,Code,Price\nBolt,A1,1.50\nNut,A2,0.50\n,,\nPrice list,,\nName,Unit price,Stock\nPipe,4.50,3\nTee,2.50,8\n');
  assert.equal(new Set(same.body.tables.map(item => item.label)).size, 2, 'the page tells two tables with one title apart');
  await post(url, '/api/open?name=members.xlsx', await readFile(sample('members.xlsx')));
  const other = await post(url, '/api/convert', JSON.stringify({ opened, schema, table, mapping, reviewed: [] }));
  assert.match(other.body.message, /Another file was opened/);
});
