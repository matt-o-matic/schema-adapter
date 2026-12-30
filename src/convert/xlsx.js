// Reads worksheet XML into typed cells. Numbers stay numbers unless that would change them,
// and a number that a format shows with leading zeros keeps those zeros as text.
import { decodeEntities } from './office-markdown.js';

/** Excel writes a character that XML cannot hold as "_x000D_", and a real "_x000D_" as "_x005F_x000D_". */
const withoutEscapes = text => text.includes('_x') ? text.replace(/_x([0-9A-Fa-f]{4})_(\n?)/g, (_, hex, next) => {
  const code = Number.parseInt(hex, 16);
  return code === 13 ? '\n' : (code >= 32 || code === 9 || code === 10 ? String.fromCharCode(code) : '') + next;
}) : text;
const collectText = xml => withoutEscapes([...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gu)].map(match => decodeEntities(match[1])).join(''));
export const parseSharedStrings = xml => [...xml.matchAll(/<si(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/si>)/gu)].map(([, item]) => collectText(item ?? ''));

const BUILTIN = new Map([
  ...[14, 15, 16, 17, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58].map(id => [id, { kind: 'date', seconds: false }]),
  ...[18, 19, 21, 45, 46, 47].map(id => [id, { kind: 'time', seconds: true }]),
  ...[20, 32, 33, 34, 35].map(id => [id, { kind: 'time', seconds: false }]),
  [22, { kind: 'datetime', seconds: false }]
]);

function classify(code) {
  const section = code.split(';')[0].replace(/\[[^\]]*\]/gu, '');
  const plain = section.replace(/"[^"]*"/gu, '').replace(/\\[\s\S]/gu, '').replace(/[_*][\s\S]/gu, '').toLowerCase();
  const hasDate = /[yd]/u.test(plain) || /mmm/u.test(plain);
  const hasTime = /[hs]/u.test(plain);
  if (hasDate || hasTime) return { kind: hasDate && hasTime ? 'datetime' : hasDate ? 'date' : 'time', seconds: plain.includes('s') };
  // "00000" and "000-00-0000" are identifiers: ZIP codes, account numbers, tax numbers.
  const tokens = section.match(/"[^"]*"|\\[\s\S]|[\s\S]/gu) ?? [];
  const parts = tokens.map(token => token === '0' ? null : token.startsWith('"') ? token.slice(1, -1) : token.startsWith('\\') ? token.slice(1) : /[-() /]/.test(token) ? token : undefined);
  if (parts.includes(undefined) || parts.filter(part => part === null).length < 2) return undefined;
  return { kind: 'padded', parts };
}

const CURRENCY = /\p{Sc}|(?<!\p{L})(?:USD|EUR|GBP|CHF|CAD|AUD|NZD|SEK|NOK|DKK|PLN|CZK|INR|JPY|CNY|kr|zł|Kč)(?!\p{L})/u;
/** The built-in formats for amounts, and each own format with the sign or the code of a currency. "[$-409]" only names a language. */
const isMoney = (id, code) => code === undefined ? [5, 6, 7, 8, 42, 44].includes(id) : CURRENCY.test(code.replace(/\[\$-[^\]]*\]/gu, ''));

const isPercent = (id, code) => code === undefined ? id === 9 || id === 10 : code.replace(/"[^"]*"/gu, '').includes('%');

/** The bits of the look of a cell. `sum` is a formula that adds cells. The number of the fill stands above them. */
export const LOOK = { bold: 1, money: 2, percent: 4, formula: 8, sum: 16, fill: 32 };

/** Styles that change how a number reads: dates, times and leading zeros. Index is the cell style. */
export function parseStyles(xml) {
  const custom = new Map(), codes = new Map();
  for (const [tag] of xml.matchAll(/<numFmt\s[^>]*>/gu)) {
    const id = Number(/numFmtId=["'](\d+)["']/u.exec(tag)?.[1]);
    const code = /formatCode=(?:"([^"]*)"|'([^']*)')/u.exec(tag)?.slice(1).find(Boolean);
    const style = code ? classify(decodeEntities(code)) : undefined;
    if (Number.isInteger(id)) { custom.set(id, style); codes.set(id, code ? decodeEntities(code) : ''); }
  }
  const styles = new Map();
  const fonts = /<fonts(?:\s[^>]*)?>([\s\S]*?)<\/fonts>/u.exec(xml)?.[1] ?? '';
  const bold = [...fonts.matchAll(/<font(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/font>)/gu)].map(match => /<b(?:\s*\/|\s*>|\s+val=["'](?:1|true)["'])/u.test(match[1] ?? ''));
  // The font and the fill of each style, so that a title can look different from a record.
  styles.faces = [];
  // The styles that show a number as an amount of money.
  styles.money = new Set();
  // The look of each style as one number: see LOOK.
  styles.looks = [];
  const formats = /<cellXfs(?:\s[^>]*)?>([\s\S]*?)<\/cellXfs>/u.exec(xml)?.[1] ?? '';
  [...formats.matchAll(/<xf(?:\s([^>]*))?\/?>/gu)].forEach((match, index) => {
    const id = Number(/numFmtId=["'](\d+)["']/u.exec(match[1] ?? '')?.[1]);
    const style = custom.has(id) ? custom.get(id) : BUILTIN.get(id);
    if (style) styles.set(index, style);
    if (isMoney(id, codes.get(id))) styles.money.add(index);
    const [font, fill] = ['fontId', 'fillId'].map(name => Number(new RegExp(`${name}=["'](\\d+)["']`, 'u').exec(match[1] ?? '')?.[1] ?? 0));
    styles.faces[index] = `${bold[font] ? 'b' : ''}${font}/${fill}`;
    // The first two fills of each workbook are "none" and a pattern that no program shows.
    styles.looks[index] = (bold[font] ? LOOK.bold : 0) + (styles.money.has(index) ? LOOK.money : 0) + (isPercent(id, codes.get(id)) ? LOOK.percent : 0) + (fill > 1 && fill < 2048 ? fill * LOOK.fill : 0);
  });
  return styles;
}

function formatSerial(serial, style, date1904) {
  // Excel counts a leap day that 1900 never had, so its earlier serials sit one day low.
  const days = date1904 ? serial + 1462 : serial >= 1 && serial < 60 ? serial + 1 : serial;
  // Serial 60 is 29 February 1900, a day that never was.
  if (days < 0 || days > 3_000_000 || (!date1904 && Math.floor(serial) === 60)) return undefined;
  const iso = new Date(Math.round((days - 25_569) * 86_400) * 1000).toISOString();
  const time = style.seconds || iso.slice(17, 19) !== '00' ? iso.slice(11, 19) : iso.slice(11, 16);
  if (style.kind === 'time') return serial < 1 ? time : undefined;
  // A date format on a value with a time hides the time. Keep it, so nothing is lost.
  if (style.kind === 'date') return Number.isInteger(serial) ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
  return `${iso.slice(0, 10)} ${time}`;
}

function padded(value, { parts }) {
  const zeros = parts.filter(part => part === null).length;
  const digits = String(value).padStart(zeros, '0');
  const extra = digits.length - zeros;
  let at = extra;
  let first = true;
  return parts.map(part => {
    if (part !== null) return part;
    const text = first ? digits.slice(0, extra + 1) : digits[at];
    first = false;
    at += 1;
    return text;
  }).join('');
}

/** "6.10052202071812E16" is the serial number 61005220207181200. */
function allDigits(source) {
  const [, sign, whole, fraction = '', exponent] = /^(-?)(\d+)(?:\.(\d+))?[eE]\+?(\d{1,2})$/u.exec(source) ?? [];
  const zeros = Number(exponent) - fraction.length;
  return exponent && zeros >= 0 && Number(exponent) <= 30 ? sign + (whole + fraction).replace(/^0+/u, '') + '0'.repeat(zeros) : source;
}

function numberCell(source, style, date1904) {
  const value = Number(source);
  if (!source || !Number.isFinite(value)) return source || null;
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) return allDigits(source);
  if (style?.kind === 'padded') return Number.isInteger(value) && value >= 0 ? padded(value, style) : value;
  if (style) return formatSerial(value, style, date1904) ?? value;
  // Digits after the fifteenth are noise from binary fractions, such as 0.30000000000000004.
  // A larger difference is a real value.
  const rounded = Number(value.toPrecision(15));
  return Math.abs(rounded - value) <= Math.abs(value) * Number.EPSILON * 2 ? rounded : value;
}

const columnNumber = letters => [...letters].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;

const columnName = index => (index >= 26 ? columnName(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26);
/** Column XFD, the last one that a sheet can have. */
const LAST_COLUMN = 16_383;
const LONGEST_COPY = 32;
const isEmpty = value => value === null || value === undefined || (typeof value === 'string' && !value.trim());

/**
 * A row that somebody filled to the right by mistake repeats the same few cells up to the last column
 * of the sheet. Returns how many cells repeat and where the copies start, or null if the cells past
 * the limit hold anything else.
 */
function copiesToTheEnd(cells, beyond, limit) {
  if (beyond.size * LONGEST_COPY < LAST_COLUMN + 1 - limit) return null;
  const at = index => { const value = index < limit ? cells[index] : beyond.get(index); return isEmpty(value) ? null : value; };
  for (let size = 1; size <= Math.min(LONGEST_COPY, limit); size++) {
    let column = limit;
    while (column <= LAST_COLUMN && at(column) === at(column - size)) column += 1;
    if (column <= LAST_COLUMN) continue;
    let start = limit;
    while (start > size && at(start - 1) === at(start - 1 - size)) start -= 1;
    return { size, start };
  }
  return null;
}

/**
 * Returns { rows, rowNumbers, faces, money, merges, mergedDown, unreadable } or null for a sheet with no cells. `budget.cells` is shared by all sheets.
 * Empty cells do not count for the limit of columns. Copies up to the last column are left out only if the caller gives
 * a list for `notes`, so that the user reads about it. With `withLooks`, the result also has the look of each cell in
 * `looks`, row after row, and each merged range in `covers`, with the row numbers of the sheet.
 */
export function readWorksheet(xml, { shared, styles, date1904, limits, budget, fail, notes, withLooks = false }) {
  const tooWide = () => fail('LIMIT_EXCEEDED', `The worksheet has more than ${limits.maxColumns} columns.`);
  const grid = [];
  const rowNumbers = [];
  const faces = [];
  const seen = [];
  // For each column, the cells with a number and those with the format of a currency.
  const numbers = [], amounts = [];
  let width = 0;
  let lastNumber = 0;
  let unreadable = 0;
  // Excel writes blank styled cells as <c r="B2" s="1"/>. The lazy match keeps the next cell separate.
  for (const rowMatch of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/gu)) {
    const number = Number(/(?:^|\s)r=["'](\d+)["']/u.exec(rowMatch[1])?.[1]) || lastNumber + 1;
    lastNumber = number;
    if (!rowMatch[2]) continue;
    const cells = [];
    const beyond = new Map();
    const looks = [];
    let next = 0, face;
    for (const match of rowMatch[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gu)) {
      const attributes = match[1];
      const body = match[2] ?? '';
      const letters = /(?:^|\s)r=["']([A-Z]+)\d+["']/u.exec(attributes)?.[1];
      const column = letters ? columnNumber(letters) : next;
      next = column + 1;
      if (!body) continue;
      if (++budget.cells > limits.maxCells) fail('LIMIT_EXCEEDED', `The workbook has more than ${limits.maxCells} cells.`);
      const type = /(?:^|\s)t=["']([^"']*)["']/u.exec(attributes)?.[1] ?? 'n';
      const saved = /<v(?:\s[^>]*)?>/u.test(body);
      const cached = withoutEscapes(decodeEntities(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/u.exec(body)?.[1] ?? ''));
      let value;
      // A formula with no saved result, or a broken reference, is not a blank cell.
      if ((!saved && /<f\b/u.test(body)) || (type === 's' && cached.trim() && shared[Number(cached)] === undefined)) { value = '#VALUE!'; unreadable += 1; }
      else if (type !== 'inlineStr' && !cached.trim()) value = type === 'str' ? cached : null;
      else if (type === 'inlineStr') value = collectText(body);
      else if (type === 's') value = shared[Number(cached)];
      else if (type === 'b') value = cached.trim() === '1';
      else if (type === 'n') value = numberCell(cached.trim(), styles.get(Number(/(?:^|\s)s=["'](\d+)["']/u.exec(attributes)?.[1])), date1904);
      else if (type === 'd') value = cached.replace(/T00:00:00(?:\.0+)?Z?$/, '');
      else value = cached;
      if (column >= limits.maxColumns) {
        if (isEmpty(value)) continue;
        if (!notes || column > LAST_COLUMN) tooWide();
        beyond.set(column, value);
        continue;
      }
      if (!isEmpty(value)) {
        const style = Number(/(?:^|\s)s=["'](\d+)["']/u.exec(attributes)?.[1] ?? 0);
        face ??= styles.faces?.[style] ?? '';
        if (withLooks) looks[column] = (styles.looks?.[style] ?? 0) + (/<f\b/u.test(body) ? /<f\b[^>]*>[^<]*\b(?:SUM|SUBTOTAL)\(/iu.test(body) ? LOOK.formula + LOOK.sum : LOOK.formula : 0);
        if (typeof value === 'number') {
          numbers[column] = (numbers[column] ?? 0) + 1;
          if (styles.money?.has(style)) amounts[column] = (amounts[column] ?? 0) + 1;
        }
      }
      while (cells.length < column) cells.push(null);
      cells[column] = value === '' ? null : value;
    }
    if (beyond.size) {
      const copies = copiesToTheEnd(cells, beyond, limits.maxColumns) ?? tooWide();
      cells.length = Math.min(cells.length, copies.start);
      notes.push(`Row ${number} repeats the same ${copies.size === 1 ? 'cell' : `${copies.size} cells`} up to the last column of the sheet. The copies from column ${columnName(copies.start)} on were left out.`);
    }
    if (!cells.length) continue;
    width = Math.max(width, cells.length);
    grid.push(cells);
    rowNumbers.push(number);
    faces.push(face ?? '');
    if (withLooks) seen.push(looks);
    if (++budget.rows > limits.maxRows) fail('LIMIT_EXCEEDED', `The workbook has more than ${limits.maxRows} rows.`);
  }
  if (!grid.length) return null;
  for (const cells of grid) while (cells.length < width) cells.push(null);

  // A merged cell holds its value once. A merge down one column applies to every row it covers.
  const position = new Map(rowNumbers.map((number, index) => [number, index]));
  const merges = [], covers = [];
  let mergedDown = false;
  for (const [, from, top, to, bottom] of xml.matchAll(/<mergeCell\s[^>]*ref=["']([A-Z]+)(\d+):([A-Z]+)(\d+)["']/gu)) {
    const [left, right] = [columnNumber(from), columnNumber(to)];
    const start = position.get(Number(top));
    if (withLooks) covers.push({ from: left, top: Number(top), to: right, bottom: Number(bottom) });
    if (start === undefined) continue;
    if (right > left && right - left + 1 < width) merges.push({ rowIndex: start, from: left, to: right });
    if (right !== left || bottom === top || grid[start][left] === null || grid[start][left] === undefined) continue;
    for (let index = start + 1; index < grid.length && rowNumbers[index] <= Number(bottom); index++) {
      grid[index][left] = grid[start][left];
      if (withLooks) seen[index][left] = seen[start][left];
    }
    mergedDown = true;
  }
  const money = [...amounts.keys()].filter(column => amounts[column] >= 2 && amounts[column] * 2 > numbers[column]);
  if (!withLooks) return { rows: grid, rowNumbers, faces, money, merges, mergedDown, unreadable };
  const looks = new Uint16Array(grid.length * width);
  seen.forEach((row, index) => row.forEach((look, column) => { if (column < width) looks[index * width + column] = look; }));
  return { rows: grid, rowNumbers, faces, money, merges, mergedDown, unreadable, looks, covers };
}

/** Some writers put a prefix on every tag, such as <x:row>. */
export function dropPrefix(xml) {
  const prefix = /<([\w-]+):(?:worksheet|workbook|sst|styleSheet)\b/u.exec(xml.slice(0, 2000))?.[1];
  return prefix ? xml.replaceAll(`<${prefix}:`, '<').replaceAll(`</${prefix}:`, '</') : xml;
}
