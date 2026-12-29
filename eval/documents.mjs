// Runs the receipts, quotes and invoices with a live model:
//   OPENAI_API_KEY=... node eval/documents.mjs [runs] [name filter] [--show]
import path from 'node:path';
import { extractRecords } from '@matt-o-matic/schema-adapter';
import { cachedProvider, HERE, readJson, scoreRecord } from './score.mjs';

const args = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const show = process.argv.includes('--show');
const [runs = 1, filter = ''] = [Number(args[0] ?? 1), args[1]];
const cases = readJson(path.join(HERE, 'documents', 'answers.json')).filter(item => item.schema && item.file.includes(filter ?? ''));
let failures = 0;
for (let run = 0; run < runs; run++) {
  const provider = cachedProvider({ run });
  const total = { records: 0, right: 0, marked: 0, silent: 0, ready: 0, tokens: 0 };
  const jobs = [...cases];
  const report = [];
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let item; (item = jobs.shift());) {
      const schema = readJson(path.join(HERE, '..', 'examples', 'schemas', `${item.schema}.json`));
      const started = Date.now();
      const lines = [];
      try {
        const result = await extractRecords(path.join(HERE, 'documents', item.file), { schema, provider, sendDocument: true, assume: { dollar: 'USD' } });
        total.tokens += result.usage.inputTokens + result.usage.outputTokens;
        if (result.records.length !== item.answers.length) lines.push(`  RECORDS ${result.records.length} of ${item.answers.length}, ready ${result.ready}`);
        if (result.records.length !== item.answers.length && result.ready) failures += 1;
        result.records.forEach((record, index) => {
          if (!item.answers[index]) return;
          const score = scoreRecord(schema, record, item.answers[index]);
          total.records += 1; total.right += score.right; total.marked += score.marked; total.silent += score.silent.length; total.ready += Number(record.ready);
          failures += score.silent.length;
          for (const wrong of score.silent) lines.push(`  SILENT ${wrong.critical ? 'critical ' : ''}[${index}] ${wrong.path}: wanted ${wrong.wanted}, got ${wrong.got}`);
          for (const wanted of item.answers[index].review ?? []) if (!record.review.some(entry => entry.path === wanted)) { failures += 1; lines.push(`  SILENT [${index}] ${wanted} needs a review entry`); }
          if (show) for (const entry of record.review) lines.push(`  review [${index}] ${entry.path} ${entry.reason}: ${entry.message} (${entry.candidate ?? ''})`);
        });
        report.push([item.file, `${item.file}  ${Date.now() - started} ms  ${result.records.filter(record => record.ready).length}/${result.records.length} ready`, ...lines]);
      } catch (error) { failures += 1; report.push([item.file, `${item.file}  FAILED ${error.code ?? ''} ${error.message}`, ...(error.code ? [] : [error.stack])]); }
    }
  }));
  for (const [, ...lines] of report.sort((a, b) => a[0].localeCompare(b[0]))) console.log(lines.join('\n'));
  console.log(`run ${run + 1}: ${JSON.stringify(total)} calls ${JSON.stringify(provider.stats)}\n`);
}
process.exitCode = failures ? 1 : 0;
