// Compares extracted records with hand-written or generated answers. The number that matters
// is "silent": a wrong or missing value that no review entry points to.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openai } from '@matt-o-matic/schema-adapter/openai';

export const HERE = import.meta.dirname;
export const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
export const CRITICAL = /^(?:vendor|invoice_number|quote_number|date|.*_date|valid_until|subtotal|discount|tax|shipping|tip|total|amount_paid|balance_due|unit_price|amount)$/;

/** Calls the model once for each request and run, and replays the answer after that. `live: false` never calls it. */
export function cachedProvider({ run = 0, live = true, model } = {}) {
  const folder = path.join(HERE, 'results', 'cache');
  mkdirSync(folder, { recursive: true });
  const real = process.env.OPENAI_API_KEY ? openai({ apiKey: process.env.OPENAI_API_KEY, ...(model ? { model } : {}) }) : null;
  const stats = { called: 0, replayed: 0 };
  return {
    name: real?.name ?? 'replay', stats,
    async complete(request) {
      const { signal, images = [], ...rest } = request;
      const hash = createHash('sha256').update(JSON.stringify({ rest, run, model }));
      for (const { data } of images) hash.update(data);
      const file = path.join(folder, `${hash.digest('hex').slice(0, 32)}.json`);
      if (existsSync(file)) { stats.replayed += 1; return readJson(file); }
      if (!live || !real) throw new Error('No recorded answer, and live calls are off.');
      const answer = await real.complete(request);
      stats.called += 1;
      writeFileSync(file, JSON.stringify(answer));
      return answer;
    }
  };
}

const text = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().toLowerCase() : value;
const same = (a, b) => (a ?? null) === (b ?? null) || (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.0001 : a !== null && b !== null && text(a) === text(b));

/** Scores one record against its answer. */
export function scoreRecord(schema, record, answer) {
  const out = { right: 0, marked: 0, silent: [] };
  const whole = record.review.some(entry => entry.path === null);
  const check = (name, value, wanted, paths) => {
    if (same(value, wanted)) { out.right += 1; return; }
    if (whole || record.review.some(entry => paths.includes(entry.path))) { out.marked += 1; return; }
    out.silent.push({ path: paths[0], critical: CRITICAL.test(name), wanted: wanted ?? null, got: value ?? null });
  };
  for (const { name } of schema.columns) check(name, record.data[name], answer.data[name], [name]);
  for (const child of schema.children ?? []) {
    const rows = record.children[child.name];
    if (rows.length !== answer.lines.length) {
      if (whole || record.review.some(entry => entry.path === child.name || entry.path?.startsWith(`${child.name}[`) || ['subtotal', 'total'].includes(entry.path))) out.marked += 1;
      else out.silent.push({ path: child.name, critical: true, wanted: answer.lines.length, got: rows.length });
      continue;
    }
    const names = child.columns.map(column => column.name);
    rows.forEach((row, index) => names.forEach((name, column) => check(name, row[name], answer.lines[index][column], [`${child.name}[${index}].${name}`, child.name])));
  }
  return out;
}
