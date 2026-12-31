// The chart in the README, its data and the numbers in the README stay the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GROUPS, chartFile, draw, percent } from '../scripts/accuracy-chart.mjs';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('the accuracy chart shows the numbers of the README', () => {
  for (const theme of ['light', 'dark']) {
    assert.equal(readFileSync(chartFile(theme), 'utf8'), draw(theme), 'Run node scripts/accuracy-chart.mjs');
    assert.ok(readme.includes(`docs/accuracy-${theme}.svg`));
  }
  const section = /## Measured accuracy\n([\s\S]*?)\n## /.exec(readme)[1];
  const part = heading => section.split('\n### ').find(text => text.startsWith(heading)).split('\n').filter(line => line.startsWith('|')).join('\n');
  const tables = { 'Sheets and CSV files': part('Tables'), 'PDF price lists': part('Tables'), 'Real receipts': part('Receipts'), 'Made-up invoices': part('Invoices') };
  for (const { title, rows } of GROUPS) for (const [name, detail, value] of rows) assert.ok(tables[title].includes(percent(value)), `${title}, ${name} ${detail}: ${percent(value)}`);
});
