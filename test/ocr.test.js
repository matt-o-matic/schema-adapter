import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDocument } from '@matt-o-matic/schema-adapter';
import { fixture } from './helpers.js';

test('a scan needs OCR, and OCR gives its text', { timeout: 120_000 }, async () => {
  await assert.rejects(readDocument(fixture('scanned.pdf')), { code: 'NO_READABLE_TEXT' });
  const scanned = await readDocument(fixture('scanned.pdf'), { ocr: true });
  assert.match(scanned.markdown, /Avery/);
  assert.deepEqual(scanned.tables, []);
  assert.match(scanned.noRecordsReason, /readImages/);
  assert.match((await readDocument(fixture('scanned-page.png'), { ocr: true })).markdown, /Morgan/);
});

test('OCR does not keep the process alive after its result', { timeout: 60_000 }, async () => {
  const code = "import('@matt-o-matic/schema-adapter').then(m => m.readDocument('test/fixtures/scanned-page.png', { ocr: true })).then(() => { globalThis.done = performance.now(); process.on('exit', () => console.log(performance.now() - done)); })";
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], { cwd: new URL('..', import.meta.url) });
  assert.ok(Number(stdout) < 5000, `The process stayed alive for ${stdout} ms.`);
});
