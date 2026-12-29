// The closed set of conversions. Each one returns a correct value or throws, and the throw
// sends the row to quarantine. None of them guess.
import type { Cell, ColumnType, DateOrder, NamePart, OperationName, OutputValue, SchemaColumn, SuggestedField } from './types.js';

export class ConversionError extends Error {
  readonly value: unknown;
  constructor(message: string, value: unknown) { super(message); this.value = value; }
}

const reject = (message: string, value: unknown): never => { throw new ConversionError(message, value); };
export const isBlank = (value: unknown): boolean => value === null || value === undefined || (typeof value === 'string' && value.trim() === '');

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const PREFIXES = /^(mr|mrs|ms|miss|mx|dr|prof|rev|sir|hon)\.?$/i;
const SUFFIXES = /^(jr|sr|ii|iii|iv|phd|md|esq)\.?$/i;
const PARTICLES = new Set(['van', 'von', 'de', 'del', 'della', 'der', 'den', 'di', 'da', 'dos', 'du', 'la', 'le', 'bin', 'ibn', 'al']);
const TRUE_WORDS = new Set(['yes', 'y', 'true', 't', '1']);
const FALSE_WORDS = new Set(['no', 'n', 'false', 'f', '0']);
const EXCEL_ERROR = /^#(?:N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NULL!|NUM!|SPILL!|CALC!|GETTING_DATA|FIELD!|BLOCKED!|UNKNOWN!|CONNECT!|BUSY!)$/;

export function toText(value: unknown): string {
  if (typeof value === 'number' && Math.abs(value) >= 1e-15 && /e/i.test(String(value))) {
    return value.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 });
  }
  return String(value ?? '');
}

export function parseNumber(value: unknown): number | null {
  if (isBlank(value)) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : reject('Not a number', value);
  if (typeof value === 'boolean') return reject('Not a number', value);
  let text = String(value).trim().replace(/\s+/g, ' ');
  if (text.length > 60) return reject('Not a number', value);
  const parenthesized = /^\(.*\)$/.test(text);
  if (parenthesized) text = text.slice(1, -1).trim();
  const match = /^(-)?\s*[$€£]?\s*(-)?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)$/.exec(text);
  if (!match || [parenthesized, match[1], match[2]].filter(Boolean).length > 1) return reject('Not a number', value);
  const digits = match[3]!.replace(/,/g, '');
  const number = Number(digits);
  const significant = digits.replace('.', '').replace(/^0+/, '').replace(digits.includes('.') ? /0+$/ : /$^/, '');
  if (significant.length > 15 && toText(number).replace('.', '').replace(/^0+/, '') !== significant) {
    return reject('Too many digits to store exactly as a number; use a string column', value);
  }
  return parenthesized || match[1] || match[2] ? -number : number;
}

export function parseInteger(value: unknown): number | null {
  const number = parseNumber(value);
  if (number === null) return null;
  if (!Number.isInteger(number)) return reject('Not a whole number', value);
  if (!Number.isSafeInteger(number)) return reject('Too large to store exactly as a number; use a string column', value);
  return number;
}

export function parseBoolean(value: unknown): boolean | null {
  if (isBlank(value)) return null;
  if (typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (TRUE_WORDS.has(text)) return true;
  if (FALSE_WORDS.has(text)) return false;
  return reject('Not a yes or no value', value);
}

function isoDate(year: number, month: number, day: number, value: unknown): string {
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) reject('Not a real date', value);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function monthNumber(name: string): number {
  const text = name.toLowerCase();
  if (text === 'sept') return 9;
  return text.length === 3 ? MONTHS.indexOf(text) + 1 : MONTH_NAMES.indexOf(text) + 1;
}

export interface DateOptions { order?: DateOrder; twoDigitYears?: boolean }

export function parseDate(value: unknown, { order, twoDigitYears = false }: DateOptions = {}): string | null {
  if (isBlank(value)) return null;
  const text = String(value).trim();
  let match: RegExpExecArray | null;
  if ((match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[ap]m)?\s*(?:Z|[+-]\d{2}:?\d{2})?)?$/i.exec(text))) return isoDate(+match[1]!, +match[2]!, +match[3]!, value);
  if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(text))) {
    const [first, second] = [+match[1]!, +match[2]!];
    if (match[3]!.length === 2 && !twoDigitYears) return reject('Two-digit year is ambiguous', value);
    if (!order && first <= 12 && second <= 12 && first !== second) return reject('The day and month can be either order; set the date order', value);
    const dayFirst = order ? order === 'DMY' : first > 12;
    const year = match[3]!.length === 2 ? 2000 + +match[3]! : +match[3]!;
    return dayFirst ? isoDate(year, second, first, value) : isoDate(year, first, second, value);
  }
  const monthDay = text.replace(/^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i, '');
  if ((match = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(\d{4})$/.exec(monthDay)) && monthNumber(match[2]!)) return isoDate(+match[3]!, monthNumber(match[2]!), +match[1]!, value);
  if ((match = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(monthDay)) && monthNumber(match[1]!)) return isoDate(+match[3]!, monthNumber(match[1]!), +match[2]!, value);
  return reject('Not a recognized date', value);
}

export function parseDateTime(value: unknown, options: DateOptions = {}): string | null {
  if (isBlank(value)) return null;
  const text = String(value).trim();
  const match = /^(.*?\d)[T ,]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(am|pm)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(text);
  if (!match) return text.includes(':') ? reject('Not a recognized date and time', value) : `${parseDate(value, options)}T00:00:00`;
  if (match[1]!.includes(':')) return reject('Not a recognized date and time', value);
  const zone = /^[+-](\d{2}):?(\d{2})$/.exec(match[6] ?? '');
  if (zone && (+zone[1]! > 14 || +zone[2]! > 59)) return reject('Not a real time zone', value);
  let hour = +match[2]!;
  const [minute, second] = [+match[3]!, +(match[4] || 0)];
  const half = match[5]?.toLowerCase();
  if (half && (hour < 1 || hour > 12)) return reject('Not a real time', value);
  if (half) hour = (hour % 12) + (half === 'pm' ? 12 : 0);
  if (hour > 23 || minute > 59 || second > 59) return reject('Not a real time', value);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${parseDate(match[1], options)}T${two(hour)}:${two(minute)}:${two(second)}${match[6]?.toUpperCase() ?? ''}`;
}

export function parseName(value: unknown): Record<NamePart, string | null> {
  const empty = { prefix: null, given: null, first: null, middle: null, last: null, suffix: null };
  if (isBlank(value)) return empty;
  const parts = String(value).replace(/\s+/g, ' ').trim().split(',').map(part => part.trim()).filter(Boolean);
  if (!parts.length) return empty;
  let suffix: string | null = null;
  if (parts.length >= 2 && SUFFIXES.test(parts.at(-1)!)) suffix = parts.pop()!;
  if (parts.length > 2) return reject('The name has too many commas to split', value);
  let last: string | null = null;
  let words: string[];
  if (parts.length === 2) {
    last = parts[0]!;
    words = parts[1]!.split(' ');
  } else words = parts[0]!.split(' ');
  let prefix: string | null = null;
  if (words.length > 1 && PREFIXES.test(words[0]!)) prefix = words.shift()!;
  if (words.length > 1 && !suffix && SUFFIXES.test(words.at(-1)!)) suffix = words.pop()!;
  if (!last && words.length > 1) {
    let start = words.length - 1;
    while (start > 1 && PARTICLES.has(words[start - 1]!.toLowerCase())) start -= 1;
    last = words.slice(start).join(' ');
    words = words.slice(0, start);
  }
  return { prefix, given: words.join(' ') || null, first: words[0] || null, middle: words.slice(1).join(' ') || null, last, suffix };
}

export const NAME_PARTS: readonly NamePart[] = ['given', 'first', 'middle', 'last', 'prefix', 'suffix'];
export const OPERATION_NAMES: readonly OperationName[] = ['text', 'number', 'integer', 'boolean', 'date', 'datetime', 'name', 'join', 'map', 'constant', 'skip'];

/** Finds the same text. Letter case is ignored only if one item fits. */
function findText<T>(items: T[], value: unknown, textOf: (item: T) => string): T | undefined {
  const wanted = toText(value).trim();
  const exact = items.find(item => textOf(item).trim() === wanted);
  if (exact !== undefined) return exact;
  const loose = items.filter(item => textOf(item).trim().toLowerCase() === wanted.toLowerCase());
  return loose.length === 1 ? loose[0] : undefined;
}

export function runOperation(field: SuggestedField, read: (source: string) => Cell | undefined): OutputValue {
  const cell = (source: string): Cell | undefined => {
    const value = read(source);
    if (typeof value === 'string' && EXCEL_ERROR.test(value.trim())) reject('The cell holds an Excel error', value);
    return value;
  };
  switch (field.op) {
    case 'text': { const value = cell(field.source); return isBlank(value) ? null : toText(value).trim(); }
    case 'number': return parseNumber(cell(field.source));
    case 'integer': return parseInteger(cell(field.source));
    case 'boolean': return parseBoolean(cell(field.source));
    case 'date': return parseDate(cell(field.source), { order: field.order });
    case 'datetime': return parseDateTime(cell(field.source), { order: field.order });
    case 'name': return parseName(cell(field.source))[field.part];
    case 'join': return field.sources.map(cell).filter(value => !isBlank(value)).map(value => toText(value).trim()).join(field.separator ?? ' ') || null;
    case 'map': {
      const value = cell(field.source);
      if (isBlank(value)) return null;
      const hit = findText(Object.entries(field.values), value, ([from]) => from);
      if (hit) return hit[1];
      return field.default !== undefined ? field.default : reject('No mapping for this value', value);
    }
    case 'constant': return field.value;
    case 'skip': return null;
  }
}

export function coerce(value: OutputValue, column: Pick<SchemaColumn, 'type' | 'values' | 'maxLength'> & { type: ColumnType }, options: DateOptions = {}): OutputValue {
  if (isBlank(value)) return null;
  switch (column.type) {
    case 'string': {
      const text = toText(value);
      if (column.maxLength && [...text].length > column.maxLength) reject(`Longer than ${column.maxLength} characters`, value);
      return text;
    }
    case 'integer': return parseInteger(value);
    case 'number': return parseNumber(value);
    case 'boolean': return parseBoolean(value);
    case 'date': return parseDate(value, options);
    case 'datetime': return parseDateTime(value, options);
    case 'enum': {
      return findText(column.values ?? [], value, item => item) ?? reject(`Not one of: ${column.values?.join(', ')}`, value);
    }
  }
}
