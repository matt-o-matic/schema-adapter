// Runs the document path on lines of text, with a provider that returns fixed answers.
import { readFileSync } from 'node:fs';
import { extractPages } from '../dist/documents/extract.js';

export const schemaOf = name => JSON.parse(readFileSync(new URL(`../examples/schemas/${name}.json`, import.meta.url)));
export const [invoice, receipt] = [schemaOf('invoice'), schemaOf('receipt')];
export const HEAD = 'Alder Electric\nInvoice No: A-1\nDate: 2026-02-03\n';
export const facts = { vendor: 'Alder Electric', invoice_number: 'A-1', issue_date: '2026-02-03' };
export const start = (first_line = 1, more = {}) => ({ role: 'start', number: null, first_line, first_text: null, side_by_side: false, ...more });

/** Extracts from lines of text. Columns are separated by " | ". `answers` has one entry for each record. */
export async function extract(content, answers, { schema = invoice, pages = { 1: [start()] }, fromImage = false, ...options } = {}) {
  let id = 0, next = 0;
  const lines = content.split('\f').map((part, index) => ({
    page: index + 1,
    lines: part.split('\n').filter(Boolean).map(line => {
      const segments = line.split('|').map((item, at) => ({ text: item.trim(), x0: at * 100, x1: at * 100 + 80 })).filter(item => item.text);
      return { id: ++id, page: index + 1, segments, text: segments.map(item => item.text).join('  '), fromImage };
    })
  }));
  const provider = {
    name: 'fake',
    async complete({ task, responseSchema }) {
      if (task === 'split') return { output: { pages: Object.entries(pages).map(([page, segments]) => ({ page: Number(page), segments })) } };
      const { rows = [], ...fields } = [answers].flat()[next++];
      return { output: Object.fromEntries(Object.entries(responseSchema.properties).map(([key, { type, items }]) => [key, type === 'object' ? { value: Object.hasOwn(fields, key) ? fields[key] : null, line: null } : rows.map(row => ({ ...Object.fromEntries(Object.keys(items.properties).map(name => [name, null])), last_line: row.line, ...row }))])) };
    }
  };
  return extractPages(lines, { schema, provider, assume: {}, concurrency: 1, ...options });
}
export const reasons = (record, path) => record.review.filter(entry => entry.path === path).map(entry => entry.reason);
export const only = async (...args) => (await extract(...args)).records[0];

/** Every way to join the parts with a space or with a column break. */
export function layouts(parts) {
  return parts.filter(Boolean).reduce((lines, part) => lines.length ? lines.flatMap(line => [`${line} ${part}`, `${line} | ${part}`]) : [part], []);
}
export const CURRENCIES = ['', '$', 'USD', 'EUR', 'SGD', 'PEN', 'R$'];

/** Runs all cases and returns the lines with a wrong value that nobody would see. */
export async function silent(cases) {
  const wrong = [];
  for (const { line, answer, path, right, before = '', after = '' } of cases) {
    const record = await only(`${HEAD}${before}${line}${after}`, { ...facts, ...answer });
    const value = record.data[path];
    if (value !== null && value !== right && !record.review.length) wrong.push(`${line} -> ${value}`);
  }
  return wrong;
}
