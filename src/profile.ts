// Facts about each column, from every row. All rows are needed for questions that a sample
// cannot settle, such as whether 03/07/1984 is in March or in July.
import { looksOf, productsOf, type Look } from './looks.js';
import { isBlank, parseBoolean, parseDate, readNumber, toText } from './ops.js';
import type { Cell, DateOrder, Table } from './types.js';

export interface ColumnProfile {
  label: string;
  index: number;
  filled: number;
  blank: number;
  distinct: number;
  /** Up to 50 different values, in order of appearance. */
  values: string[];
  shares: { number: number; integer: number; date: number; boolean: number };
  dateOrder: DateOrder | 'ambiguous' | null;
  /** The decimal mark that the values prove. `either` is a column such as 1,666, which can be 1666 or 1.666. */
  decimal: '.' | ',' | 'either' | 'ambiguous' | null;
  /** For `either`: the marks in front of exactly three digits, such as "." for 8.099 and 12.990. */
  marks?: string;
  /** Values with a percent sign. */
  percents: number;
  /** Cells such as #VALUE! or #REF!, which a spreadsheet program shows in place of a value. */
  errors: number;
  /** The different currencies beside the amounts. */
  currencies: string[];
  hasTime: boolean;
  leadingZeros: boolean;
  longDigits: boolean;
  maxLength: number;
  meanWords: number;
  /** What the values look like, in words from a fixed list. */
  looks: Look[];
  /** The two columns, by label, whose product this column holds in every row. */
  product?: [string, string];
}

const accepts = (parse: (value: Cell) => unknown, value: Cell): boolean => {
  try { return parse(value) !== null; } catch { return false; }
};
const isDate = (value: Cell): boolean => typeof value === 'string' && (/\d\D+\d/.test(value) || /^(?:19|20)\d{6}$/.test(value)) && value.length <= 80 && (accepts(v => parseDate(v, { order: 'MDY' }), value) || accepts(v => parseDate(v, { order: 'DMY' }), value));
const CELL_ERROR = /^#(?:N\/A|[A-Z/0]{2,12}[!?])$/;
const DATE_TIME = /\d[T ]+\d{1,2}:\d{2}/;

const HAS_DIGIT = /\d/;
const NAMES_THE_ITEM = /(?:^|[^\p{L}])(?:lot|sku|code|asset|serial)(?![\p{L}])/iu;

/** The mark that starts the decimals, if the text proves it. 1,666 proves nothing. */
export function decimalMark(printed: string): '.' | ',' | 'either' | null {
  const marks = printed.replace(/[^.,]/g, '');
  if (!marks) return null;
  const last = marks.at(-1) as '.' | ',';
  const other = last === ',' ? '.' : ',';
  if (marks.includes(other)) return last;
  if (marks.length > 1) return other; // 1,234,567
  const [before, after] = printed.split(last) as [string, string];
  return after.length !== 3 || !/^[1-9]\d{0,2}$/.test(before) ? last : 'either';
}

// A share of a type needs no more than this many different values. Facts that one late value
// can change, such as the date order, always use every row.
const SHARE_SAMPLE = 5000;

function profileColumn(label: string, index: number, table: Table, exact: boolean): ColumnProfile {
  const counts = new Map<Cell, number>();
  let filled = 0, usable = 0;
  for (const row of table.rows) {
    // A row that is set aside says nothing about the others.
    if (row.problem) continue;
    usable += 1;
    const value = row.cells[index] ?? null;
    if (isBlank(value)) continue;
    filled += 1;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let monthFirst = false, dayFirst = false, eitherOrder = false;
  let comma = false, point = false, either = '', percents = 0, errors = 0;
  const currencies = new Set<string>();
  const totals = { number: 0, integer: 0, date: 0, boolean: 0 };
  let hasTime = false, leadingZeros = false, longDigits = false, maxLength = 0, words = 0, seen = 0, sampled = 0;
  for (const [value, count] of counts) {
    const text = toText(value).trim();
    if (CELL_ERROR.test(text)) errors += count;
    const number = typeof value === 'string' && HAS_DIGIT.test(text) ? readNumber(text) ?? readNumber(text, ',') : null;
    if (number) {
      const mark = decimalMark(number.printed);
      comma ||= mark === ',';
      point ||= mark === '.';
      if (mark === 'either') for (const sign of number.printed.match(/[.,]/g)!) if (!either.includes(sign)) either += sign;
      if (number.percent) percents += count;
      if (number.currency) currencies.add(number.currency);
    }
    if (exact || seen++ < SHARE_SAMPLE) {
      sampled += count;
      const digits = typeof value === 'number' && Number.isFinite(value) ? text : number?.digits;
      // More digits than JavaScript holds are not a number that a column can take.
      if (digits && digits.replace(/\D/g, '').length <= 17) {
        totals.number += count;
        if (!/[.]\d*[1-9]/.test(digits)) totals.integer += count;
      }
      // The cheap tests come first, because a refused value costs much more than an accepted one.
      if (text.length <= 5 && accepts(parseBoolean, value)) totals.boolean += count;
      if (isDate(value)) totals.date += count;
    }
    const slashed = /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{4}\b/.exec(text);
    if (slashed && isDate(value)) {
      const [first, second] = [+slashed[1]!, +slashed[2]!];
      if (first > 12 && second <= 12) dayFirst = true;
      else if (second > 12 && first <= 12) monthFirst = true;
      else if (first <= 12 && first !== second) eitherOrder = true;
    }
    hasTime ||= DATE_TIME.test(text) && !/[T ](?:0{1,2}:00(?::00(?:\.0+)?)?(?:\s*(?:Z|[+-]00:?(?:00)?))?|12:00(?::00)?\s*AM)$/i.test(text);
    leadingZeros ||= /^0\d+$/.test(text);
    longDigits ||= /^\d{16,}$/.test(text);
    maxLength = Math.max(maxLength, text.length);
    words += count * text.split(/\s+/).length;
  }
  const of = sampled || 1;
  return {
    label, index, filled, blank: usable - filled, distinct: counts.size,
    values: [...counts.keys()].slice(0, 50).map(toText),
    shares: { number: totals.number / of, integer: totals.integer / of, date: totals.date / of, boolean: totals.boolean / of },
    dateOrder: monthFirst !== dayFirst ? (monthFirst ? 'MDY' : 'DMY') : monthFirst || eitherOrder ? 'ambiguous' : null,
    decimal: comma !== point ? comma ? ',' : '.' : comma ? 'ambiguous' : either ? 'either' : null,
    ...(comma === point && !comma && either ? { marks: either } : {}),
    percents, errors, currencies: [...currencies],
    hasTime, leadingZeros, longDigits, maxLength, meanWords: words / (filled || 1),
    // The lots of an auction count up from one too, but their numbers name the lots.
    looks: looksOf(counts, table.rows.filter(row => !row.problem).map(row => row.cells[index] ?? null)).filter(look => look !== 'row numbers' || !NAMES_THE_ITEM.test(label))
  };
}

const numberIn = (decimal: ColumnProfile['decimal']) => (cell: Cell): number | null => {
  if (typeof cell === 'number') return cell;
  const read = typeof cell === 'string' && cell.length <= 40 ? readNumber(cell, decimal === ',' ? ',' : '.') : null;
  return read ? Number(read.digits) * (read.negative ? -1 : 1) : null;
};

export function profileTable(table: Table, exact = false): ColumnProfile[] {
  const profiles = table.columns.map((label, index) => profileColumn(label, index, table, exact));
  const numbers = profiles.filter(profile => profile.filled && profile.shares.number >= 0.6 && !profile.looks.includes('row numbers'));
  for (const [index, parts] of productsOf(table, numbers.map(({ index, decimal }) => ({ index, read: numberIn(decimal) })))) {
    profiles[index]!.product = parts.map(part => table.columns[part]!) as [string, string];
  }
  return profiles;
}
