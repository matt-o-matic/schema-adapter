// Draws the chart in the README. Run it after you change a number: node scripts/accuracy-chart.mjs
// A test compares the files with this data, and the data with the README.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** [name, files, percent, true for the first run on new files]. The other bars are the files of the first published test, after repairs that used them. */
export const GROUPS = [
  { title: 'Sheets and CSV files', note: 'cells with the right value in the right column, with a model', rows: [
    ['Stock and price lists', '50 new files', 96.0, true],
    ['', 'first test, 3 files', 100, false],
    ['Bills of materials', '16 new files', 98.9, true],
    ['', 'first test, 12 files', 96.6, false]
  ] },
  { title: 'PDF price lists', note: 'read right, with a model', rows: [
    ['Cells', '30 new pages', 100, true],
    ['', 'first tests, 56 pages', 99.2, false],
    ['Column names', '30 new pages', 100, true],
    ['', 'first tests, 56 pages', 99.0, false]
  ] },
  { title: 'Real receipts', note: 'right values that pass the checks without a review', rows: [
    ['Date', '281 new, SROIE', 99.3, true],
    ['', 'first test, SROIE', 99.4, false],
    ['', 'first test, WildReceipt', 98.7, false],
    ['Shop name', '281 new, SROIE', 98.6, true],
    ['', 'first test, SROIE', 96.7, false],
    ['', 'first test, WildReceipt', 95.2, false],
    ['Total', '281 new, SROIE', 98.2, true],
    ['', 'first test, SROIE', 97.4, false],
    ['', 'first test, WildReceipt', 95.1, false]
  ] },
  { title: 'Made-up invoices', note: 'in 100-page files, with a model', rows: [
    ['Found', '278 new', 100, true],
    ['', 'first test, 278', 100, false],
    ['Need no review, text', '139 new', 98.6, true],
    ['', 'first test, 139', 98.6, false],
    ['Need no review, scans', '139 new', 97.8, true],
    ['', 'first test, 139', 97.5, false]
  ] }
];

const THEMES = {
  light: { surface: '#ffffff', text: '#1f2328', muted: '#59636e', bar: '#257de0', old: '#8c959f', track: '#eaeef2' },
  dark: { surface: '#0d1117', text: '#f0f6fc', muted: '#9198a1', bar: '#338ced', old: '#6e7681', track: '#21262d' }
};
const WIDTH = 760, LEFT = 300, FULL = 390, BAR = 12;

/** 98.9%, and 100% without a decimal. */
export const percent = value => `${value === 100 ? 100 : value.toFixed(1)}%`;

export function draw(theme) {
  const { surface, text, muted, bar, old, track } = THEMES[theme];
  const parts = [];
  const write = (x, y, value, more = '') => parts.push(`<text x="${x}" y="${y}"${more}>${value}</text>`);
  let y = 24;
  write(16, y, 'Measured accuracy', ' class="h1"');
  y += 24;
  for (const [x, fill, label] of [[16, bar, 'First run on new files'], [190, old, 'Files of the first published test, after repairs that used them']]) {
    parts.push(`<rect x="${x}" y="${y - 10}" width="12" height="12" rx="3" fill="${fill}"/>`);
    write(x + 18, y, label, ' class="m"');
  }
  for (const { title, note, rows } of GROUPS) {
    y += 36;
    parts.push(`<text x="16" y="${y}"><tspan class="h2">${title}</tspan><tspan class="m" dx="8">${note}</tspan></text>`);
    y += 8;
    rows.forEach(([name, detail, value, isNew], index) => {
      y += index && name ? 26 : 20;
      if (name) write(16, y, name);
      write(LEFT - 12, y, detail, ' class="m" text-anchor="end"');
      const top = y - 10, end = LEFT + FULL * value / 100;
      parts.push(`<rect x="${LEFT}" y="${top}" width="${FULL}" height="${BAR}" fill="${track}"/>`);
      parts.push(`<path d="M${LEFT} ${top}H${end - 4}a4 4 0 0 1 4 4v${BAR - 8}a4 4 0 0 1 -4 4H${LEFT}z" fill="${isNew ? bar : old}"/>`);
      write(LEFT + FULL + 10, y, percent(value), ' class="v"');
    });
  }
  const height = y + 20;
  const summary = GROUPS.map(({ title, rows }) => { let last = ''; return `${title}: ${rows.map(([name, detail, value]) => `${last = name || last}, ${detail}, ${percent(value)}`).join('; ')}.`; }).join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-labelledby="t d">
<title id="t">Measured accuracy</title>
<desc id="d">${summary}</desc>
<style>text{font:14px -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif;fill:${text}}.h1{font-size:17px;font-weight:600}.h2{font-size:15px;font-weight:600}.m{font-size:13px;fill:${muted}}.v{font-weight:600}</style>
<rect width="100%" height="100%" fill="${surface}"/>
${parts.join('\n')}
</svg>
`;
}

export const chartFile = theme => fileURLToPath(new URL(`../docs/accuracy-${theme}.svg`, import.meta.url));

if (process.argv[1] === fileURLToPath(import.meta.url)) for (const theme of Object.keys(THEMES)) writeFileSync(chartFile(theme), draw(theme));
