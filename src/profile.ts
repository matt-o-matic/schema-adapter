// Facts about each column, from every row. All rows are needed for questions that a sample
// cannot settle, such as whether 03/07/1984 is in March or in July.
import { isBlank, parseBoolean, parseDate, parseNumber, toText } from './ops.js';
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
  hasTime: boolean;
  leadingZeros: boolean;
  longDigits: boolean;
  maxLength: number;
  meanWords: number;
}

const accepts = (parse: (value: Cell) => unknown, value: Cell): boolean => {
  try { return parse(value) !== null; } catch { return false; }
};
const isDate = (value: Cell): boolean => typeof value === 'string' && /\d\D+\d/.test(value) && value.length <= 40 && (accepts(v => parseDate(v, { order: 'MDY' }), value) || accepts(v => parseDate(v, { order: 'DMY' }), value));
const DATE_TIME = /\d[T ]+\d{1,2}:\d{2}/;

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
  const totals = { number: 0, integer: 0, date: 0, boolean: 0 };
  let hasTime = false, leadingZeros = false, longDigits = false, maxLength = 0, words = 0, seen = 0, sampled = 0;
  for (const [value, count] of counts) {
    const text = toText(value).trim();
    if (exact || seen++ < SHARE_SAMPLE) {
      sampled += count;
      // The cheap tests come first, because a refused value costs much more than an accepted one.
      if (!/\p{L}/u.test(text) && accepts(parseNumber, value)) {
        totals.number += count;
        if (!/[.]\d*[1-9]/.test(text)) totals.integer += count;
      }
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
    hasTime ||= DATE_TIME.test(text) && !/[T ]0{1,2}:00(:00)?$/.test(text);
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
    hasTime, leadingZeros, longDigits, maxLength, meanWords: words / (filled || 1)
  };
}

export function profileTable(table: Table, exact = false): ColumnProfile[] {
  return table.columns.map((label, index) => profileColumn(label, index, table, exact));
}
