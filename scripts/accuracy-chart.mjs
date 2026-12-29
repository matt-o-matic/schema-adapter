// Draws the chart in the README. Run it after you change a number: node scripts/accuracy-chart.mjs
// A test compares the files with this data, and the data with the README.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const GROUPS = [
  { title: 'Sheets and CSV files', note: 'cells that reach the right column, with a model', rows: [
    ['Stock and store lists', '3 files, 4,600 rows', 100],
    ['Bills of materials', '12 files, 440 rows', 87]
  ] },
  { title: 'PDF price lists', note: 'cells and column names that are read right, without a model', rows: [
    ['Cells', 'first test, 35 pages', 95],
    ['', 'second test, 21 pages', 83],
    ['Column names', 'first test', 84],
    ['', 'second test', 80]
  ] },
  { title: 'Real receipts', note: 'right values that pass the checks without a review', rows: [
    ['Date', 'SROIE', 98],
    ['', 'WildReceipt', 90],
    ['Vendor', 'SROIE', 95],
    ['', 'WildReceipt', 89],
    ['Total', 'SROIE', 88],
    ['', 'WildReceipt', 68]
  ] },
  { title: 'Made-up invoices', note: '139 invoices in 100-page files, with a model', rows: [
    ['Found', 'text and scans', 100],
    ['Need no review', 'PDFs with text', 98],
    ['', 'scans', 84]
  ] }
];

const THEMES = {
  light: { surface: '#ffffff', text: '#1f2328', muted: '#59636e', bar: '#257de0', track: '#eaeef2' },
  dark: { surface: '#0d1117', text: '#f0f6fc', muted: '#9198a1', bar: '#338ced', track: '#21262d' }
};
const WIDTH = 760, LEFT = 300, FULL = 390, BAR = 12;

export function draw(theme) {
  const { surface, text, muted, bar, track } = THEMES[theme];
  const parts = [];
  const write = (x, y, value, more = '') => parts.push(`<text x="${x}" y="${y}"${more}>${value}</text>`);
  let y = 24;
  write(16, y, 'First run on files that were not used to adjust the library', ' class="h1"');
  for (const { title, note, rows } of GROUPS) {
    y += 36;
    parts.push(`<text x="16" y="${y}"><tspan class="h2">${title}</tspan><tspan class="m" dx="8">${note}</tspan></text>`);
    y += 8;
    rows.forEach(([name, detail, value], index) => {
      y += index && name ? 26 : 20;
      if (name) write(16, y, name);
      write(LEFT - 12, y, detail, ' class="m" text-anchor="end"');
      const top = y - 10, end = LEFT + FULL * value / 100;
      parts.push(`<rect x="${LEFT}" y="${top}" width="${FULL}" height="${BAR}" fill="${track}"/>`);
      parts.push(`<path d="M${LEFT} ${top}H${end - 4}a4 4 0 0 1 4 4v${BAR - 8}a4 4 0 0 1 -4 4H${LEFT}z" fill="${bar}"/>`);
      write(LEFT + FULL + 10, y, `${value}%`, ' class="v"');
    });
  }
  const height = y + 20;
  const summary = GROUPS.map(({ title, rows }) => { let last = ''; return `${title}: ${rows.map(([name, detail, value]) => `${last = name || last}, ${detail}, ${value}%`).join('; ')}.`; }).join(' ');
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
