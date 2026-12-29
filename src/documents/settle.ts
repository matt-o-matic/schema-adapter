// Settles what one record alone cannot show, with the other values of the record and with the other records of the file.
import { amountsIn, conceptOf, datesIn, decimalMark, labelIn } from './labels.js';
import { normalizeName } from '../names.js';
import { parseDate } from '../ops.js';
import type { DateOrder, TableSchema } from '../types.js';
import type { Line } from './pages.js';
import type { CheckedRecord, RawRecord } from './verify.js';

interface PrintedDate { column: string; concept: string | null; first: number; second: number; mark: string; text: string }
const ORDERS: DateOrder[] = ['MDY', 'DMY'];

/** The dates of a record that are printed as two numbers and a year. */
function numericDates(schema: TableSchema, raw: RawRecord): PrintedDate[] {
  return schema.columns.filter(column => column.type === 'date' || column.type === 'datetime').flatMap(column => {
    const text = raw.fields[column.name]?.find(item => item.value)?.value ?? '';
    const match = /^\D*(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?!\d)/.exec(text);
    return match ? [{ column: column.name, concept: conceptOf([column.name, ...(column.aliases ?? [])], 'date'), first: Number(match[1]), second: Number(match[3]), mark: match[2]!, text: match[0].replace(/^\D+/, '') }] : [];
  });
}
const isOpen = ({ first, second }: PrintedDate): boolean => first <= 12 && second <= 12 && first !== second;
const dayOf = (date: PrintedDate, order: DateOrder): number | null => { try { return Date.parse(parseDate(date.text, { order })!) / 86_400_000; } catch { return null; } };

/** The order in which the due date is not before the issue date, and fits the printed terms such as "Net 30". */
function orderFromTerms(schema: TableSchema, raw: RawRecord, dates: PrintedDate[]): DateOrder | null {
  const issue = dates.find(date => date.concept === 'issue' || date.concept === 'date');
  const due = dates.find(date => date.concept === 'due');
  if (!issue || !due) return null;
  const between = ORDERS.map(order => { const [a, b] = [dayOf(issue, order), dayOf(due, order)]; return a === null || b === null ? null : b - a; });
  const terms = schema.columns.filter(column => /\bterms\b/.test(normalizeName(column.name))).map(column => /^\D*(\d{1,3})\D*$/.exec(raw.fields[column.name]?.find(item => item.value)?.value ?? '')?.[1]).find(Boolean);
  if (terms) {
    const fits = ORDERS.filter((_, index) => between[index] === Number(terms));
    return fits.length === 1 ? fits[0]! : null;
  }
  const possible = ORDERS.filter((_, index) => between[index] !== null && between[index]! >= 0 && between[index]! <= 190);
  const impossible = ORDERS.filter((_, index) => between[index] === null || between[index]! < 0);
  return possible.length === 1 && impossible.length === 1 ? possible[0]! : null;
}

export interface Settled { raw: RawRecord; checked: CheckedRecord; lines?: Line[] }

/** Countries that write "1.250,00" print the day first. The due date must not be before the issue date then. */
function hasDayFirst(schema: TableSchema, { raw, lines = [] }: Settled, dates: PrintedDate[]): boolean {
  if (decimalMark(lines) !== ',' || !lines.some(line => line.segments.some(({ text }) => amountsIn(text).some(({ number, money }) => money && /,\d{2}$/.test(number))))) return false;
  const [issue, due] = [dates.find(date => date.concept === 'issue' || date.concept === 'date'), dates.find(date => date.concept === 'due')].map(date => date && dayOf(date, 'DMY'));
  return issue === undefined || due === undefined || (issue !== null && due !== null && due >= issue);
}

/**
 * The date order for the records with a date such as 03/04/2026. The terms or the due date can show it, and so can
 * another document of the same vendor in this file, because a company prints its dates in one form. If they show nothing,
 * a decimal comma does.
 */
export function dateOrders(schema: TableSchema, records: (Settled | null)[]): (DateOrder | null)[] {
  const vendorColumn = schema.columns.find(column => conceptOf([column.name], 'party') === 'vendor')?.name;
  const dates = records.map(record => record ? numericDates(schema, record.raw) : []);
  const vendors = records.map(record => { const name = vendorColumn && record?.checked.data[vendorColumn]; return typeof name === 'string' ? normalizeName(name) : null; });
  const own = records.map((record, index) => {
    const list = dates[index]!;
    if (!record || !list.length) return null;
    // Only a date that passed the checks says something.
    const fixed = new Set(list.filter(date => date.first !== date.second && !isOpen(date) && record.checked.data[date.column]).map((date): DateOrder => date.first > 12 ? 'DMY' : 'MDY'));
    return fixed.size ? fixed.size === 1 ? [...fixed][0]! : 'both' : orderFromTerms(schema, record.raw, list);
  });
  const known = new Map<string, Set<string>>();
  own.forEach((order, index) => {
    if (!order || !vendors[index]) return;
    for (const { mark } of dates[index]!) { const key = `${vendors[index]} ${mark}`; known.set(key, (known.get(key) ?? new Set()).add(order)); }
  });
  return records.map((record, index) => {
    const open = record ? dates[index]!.filter(date => isOpen(date) && !record.checked.data[date.column]) : [];
    if (!open.length || own[index] === 'both') return null;
    const others = vendors[index] ? known.get(`${vendors[index]} ${open[0]!.mark}`) : undefined;
    if (own[index]) return others && [...others].some(order => order !== own[index]) ? null : own[index] as DateOrder;
    return others ? others.size === 1 && !others.has('both') ? [...others][0] as DateOrder : null : hasDayFirst(schema, record!, dates[index]!) ? 'DMY' : null;
  });
}

/** Words that say more than a date: a time, a discount or a fee. */
const OTHER_TERMS = /[\d%]|\b(?:net|discount|interest|charge|fee|late|overdue|penalty|receipt|deposit|instal\w*|after|days?|weeks?|months?|eom)\b/i;
const LATE_CHARGE = /\b(?:late|overdue|past\s+due|unpaid|interest|finance\s+charges?|penalt(?:y|ies))\b/i;
/** "Net" of "Net Due By: 08-07-2026" names no time to pay. */
const NO_TERMS = /^\W*(?:nett?|terms?|payment|days?|due)(?:\s+(?:terms?|payment|days?|due))*\W*$/i;
const PAY_TIME = /\b(?:net|due\s+(?:in|within|on|upon)|within|\d+\s+days?|on\s+receipt|in\s+advance|prepa\w+|cod)\b/i;

/**
 * "Payable by March 31, 2026" is the due date and not the terms of payment. The due date has its own field, so nothing is lost.
 * "Late payments cost 1.5% per month" does not say when to pay.
 */
export function clearTerms(schema: TableSchema, checked: CheckedRecord, lines: Line[]): void {
  const due = schema.columns.find(column => (column.type === 'date' || column.type === 'datetime') && conceptOf([column.name, ...(column.aliases ?? [])], 'date') === 'due');
  for (const column of schema.columns) {
    if (column.type !== 'string' || !/\bterms\b/.test(normalizeName(column.name))) continue;
    const review = checked.review.find(entry => entry.path === column.name);
    const value = checked.data[column.name] ?? (review && ['partial-text', 'not-found'].includes(review.reason) ? review.candidate : null);
    if (typeof value !== 'string') continue;
    const clear = (): void => {
      checked.data[column.name] = null;
      delete checked.sources[column.name];
      if (review) checked.review.splice(checked.review.indexOf(review), 1);
    };
    if (NO_TERMS.test(value)) {
      // "Net" for the printed "Net 30" is a part of the terms.
      const real = lines.find(({ text }) => /\bnett?\W{0,3}\d{1,3}(?![\d.,]*\d)|\bterms\b/i.test(text));
      if (!real) { clear(); continue; }
      checked.data[column.name] = null;
      delete checked.sources[column.name];
      if (!review) checked.review.push({ path: column.name, reason: 'partial-text', message: 'The value is only a part of the printed text.', candidate: value });
      continue;
    }
    const printed = lines.flatMap(line => line.segments).find(({ text }) => text.toLowerCase().includes(value.toLowerCase()))?.text ?? value;
    if (LATE_CHARGE.test(printed) && !PAY_TIME.test(printed) && !/\bterms\b/i.test(printed)) { clear(); continue; }
    const [date, ...others] = datesIn(value);
    // "Please pay by: | March 31, 2026" stands in two cells, so it is not printed as one text.
    if (!due || !date || others.length || (review && (review.reason !== 'not-found' || checked.data[due.name] === null))) continue;
    const before = value.slice(0, date.start);
    if (OTHER_TERMS.test(`${before} ${value.slice(date.end)}`) || (/\p{L}/u.test(before) && labelIn(before, 'date')?.concept !== 'due' && !/\bby\W*$/i.test(before))) continue;
    clear();
    if (checked.data[due.name] === null && !checked.review.some(entry => entry.path === due.name)) checked.review.push({ path: due.name, reason: 'maybe-missed', message: 'The document has a due date that the model did not return.', candidate: value });
  }
}
