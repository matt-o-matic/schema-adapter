// Scores the long files: records first, then values, time, memory and tokens.
//   OPENAI_API_KEY=... node eval/many.mjs dev|held|fresh|final [filter] [run] [--show] [--century=2000] [--date-order=MDY]
// The last two are settings of the caller, for vendors that print "12-AUG-26" or "8/2/25". Without them such a date goes to a person.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { extractRecords } from '@matt-o-matic/schema-adapter';
import { cachedProvider, HERE, readJson, scoreRecord } from './score.mjs';

const [kind = 'dev', filter = '', run = '0'] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const show = process.argv.includes('--show');
const setting = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.split('=')[1];
const assume = { dollar: 'USD', ...(setting('century') && { century: Number(setting('century')) }), ...(setting('date-order') && { dateOrder: setting('date-order') }) };
const schema = readJson(path.join(HERE, '..', 'examples', 'schemas', 'invoice.json'));
const folder = path.join(HERE, 'generated');
let bad = 0;
for (const name of readdirSync(folder).filter(file => file.endsWith('.pdf') && file.startsWith(kind) && file.includes(filter)).sort()) {
  const wanted = readJson(path.join(folder, name.replace('.pdf', '.json')));
  const provider = cachedProvider({ run: Number(run) });
  let peak = 0;
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 200);
  const started = Date.now();
  let read = 0;
  try {
    const result = await extractRecords(path.join(folder, name), { schema, provider, sendDocument: true, concurrency: 6, assume, limits: { maxInputBytes: 200 * 1024 * 1024 }, onProgress: ({ stage }) => { if (stage === 'read') read = Date.now() - started; } });
    const lines = [];
    const counts = { records: result.records.length, wanted: wanted.answers.length, found: 0, ready: result.records.filter(record => record.ready).length, right: 0, marked: 0, silentValues: 0, silentRecords: 0, silentPages: 0 };
    const key = pages => [...pages].sort((a, b) => a - b).join(',');
    const left = new Map(wanted.answers.map(answer => [key(answer.pages), answer]));
    for (const record of result.records) {
      const answer = left.get(key(record.pages));
      if (!answer) {
        if (record.ready) { counts.silentRecords += 1; lines.push(`  SILENT record on pages ${record.pages}`); } else lines.push(`  marked record on pages ${record.pages}: ${record.review.filter(entry => !entry.path).map(entry => entry.reason)}`);
        continue;
      }
      left.delete(key(record.pages));
      if (answer.marked && record.ready) { counts.silentRecords += 1; lines.push(`  SILENT shuffled or missing page in the record on pages ${record.pages}`); }
      const score = scoreRecord(schema, record, answer);
      counts.right += score.right; counts.marked += score.marked; counts.silentValues += score.silent.length;
      for (const wrong of score.silent) lines.push(`  SILENT ${wrong.critical ? 'critical ' : ''}pages ${record.pages} ${wrong.path}: wanted ${wrong.wanted}, got ${wrong.got}`);
      if (show) for (const entry of record.review) lines.push(`  review pages ${record.pages} ${entry.path} ${entry.reason}: ${entry.message} (${entry.candidate ?? ''})`);
    }
    counts.found = wanted.answers.length - left.size;
    if (show) for (const answer of left.values()) lines.push(`  not found: ${answer.data.invoice_number} on pages ${answer.pages}`);
    // A record that is not in the result must show on its pages or in the records that took them.
    for (const answer of left.values()) {
      const seen = answer.pages.every(page => result.pages.some(use => use.page === page && (['failed', 'unassigned'].includes(use.role) || use.records.some(index => !result.records[index].ready))));
      if (!seen) { counts.silentRecords += 1; lines.push(`  SILENT missing record ${answer.data.invoice_number} on pages ${answer.pages}`); }
    }
    wanted.roles.forEach((role, index) => {
      const uses = result.pages.filter(use => use.page === index + 1).map(use => use.role);
      if (!uses.length) { counts.silentPages += 1; lines.push(`  SILENT page ${index + 1} is not listed`); }
      else if (!uses.includes(role) && show) lines.push(`  page ${index + 1} is ${uses} and not ${role}`);
    });
    bad += counts.silentValues + counts.silentRecords + counts.silentPages;
    console.log(`${name}  ${JSON.stringify(counts)}\n  ${((Date.now() - started) / 1000).toFixed(1)} s (reading ${(read / 1000).toFixed(1)} s), ${Math.round(peak / 1048576)} MB, ${result.usage.calls} calls, ${result.usage.inputTokens} + ${result.usage.outputTokens} tokens, live ${provider.stats.called}`);
    if (result.failed.length) console.log('  failed', JSON.stringify(result.failed));
    if (lines.length) console.log(lines.join('\n'));
  } catch (error) { bad += 1; console.log(`${name}  FAILED ${error.code} ${error.message}`); } finally { clearInterval(timer); }
}
process.exitCode = bad ? 1 : 0;
