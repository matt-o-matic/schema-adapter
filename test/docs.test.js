import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import * as api from '@matt-o-matic/schema-adapter';

const read = name => readFile(new URL(`../${name}`, import.meta.url), 'utf8');

test('the API reference names every function, error code, limit and review reason', async () => {
  const reference = await read('docs/api.md');
  const reasons = /type ReviewReason =([\s\S]*?);/.exec(await read('src/documents/verify.ts'))[1].match(/(?<=')[a-z-]+(?=')/g);
  assert.ok(reasons.length > 20);
  for (const name of [...Object.keys(api), ...Object.keys(api.ERROR_CODES), ...Object.keys(api.DEFAULT_LIMITS), ...reasons]) assert.ok(reference.includes(`\`${name}`), name);
  for (const [code, meaning] of Object.entries(api.ERROR_CODES)) assert.ok(reference.includes(`| \`${code}\` | ${meaning} |`), code);
  for (const [name, value] of Object.entries(api.DEFAULT_LIMITS)) assert.match(reference, new RegExp(`\`${name}\` \\| ${value.toLocaleString('en-US')}`));
});

test('the quick start in the README is the example, and every example loads', async () => {
  const [guide, example] = [await read('README.md'), await read('examples/quick-start.mjs')];
  assert.ok(guide.includes(example.slice(example.indexOf('import {')).trim()));
  for (const name of await readdir(new URL('../examples/', import.meta.url))) if (/^(?:receipt|quote|invoices).*\.mjs$/.test(name)) assert.ok(Object.values(await import(`../examples/${name}`)).length);
  for (const [, link] of guide.matchAll(/\]\((?!https?:)([^)#]+)/g)) await read(link);
});
