// The closed set of conversions. Each one returns a correct value or throws, and the throw
// sends the row to quarantine. None of them guess.
import type { Cell, ColumnType, DateOrder, NamePart, NumberFormat, OperationName, OutputValue, SchemaColumn, SuggestedField } from './types.js';

export class ConversionError extends Error {
  readonly value: unknown;
  constructor(message: string, value: unknown) { super(message); this.value = value; }
}

const reject = (message: string, value: unknown): never => { throw new ConversionError(message, value); };
export const isBlank = (value: unknown): boolean => value === null || value === undefined || (typeof value === 'string' && value.trim() === '');

/**
 * A database writes these words into an export where it holds no value. A word that a person writes, such as "N/A" or
 * "None", is not among them: a person must see that row.
 */
const NO_VALUE = /^(?:null|\(null\)|\\n|nan)$/i;
/** True if a cell for a number, a date or a yes or no is empty or holds such a word. */
const hasNone = (value: unknown): boolean => isBlank(value) || (typeof value === 'string' && NO_VALUE.test(value.trim()));

/** "Sold  out" and "SOLD OUT" are the same text in the list `noValue` of a field. */
export const wordKey = (value: unknown): string => toText(value).trim().replace(/\s+/g, ' ').toLowerCase();

// English, Spanish, French, German, Italian, Portuguese and Dutch, without accents. No name means two months.
const MONTHS = [
  'jan january ene enero janv janvier januar jaenner janner gen gennaio janeiro januari',
  'feb february febrero fev fevr fevrier februar febbraio fevereiro februari',
  'mar march marzo mars marz maerz mrz marco maart mrt',
  'apr april abr abril avr avril aprile',
  'may mayo mai mag maggio maio mei',
  'jun june junio juin juni giu giugno junho',
  'jul july julio juil juillet juli lug luglio julho',
  'aug august ago agosto aout augustus',
  'sep sept september septiembre setiembre septembre set sett settembre setembro',
  'oct october octubre octobre okt oktober ott ottobre out outubro',
  'nov november noviembre novembre novembro',
  'dec december dic diciembre decembre dez dezember dicembre dezembro'
].map(names => new Set(names.split(' ')));
const PREFIXES = /^(mr|mrs|ms|miss|mx|dr|prof|rev|sir|hon)\.?$/i;
const SUFFIXES = /^(jr|sr|ii|iii|iv|phd|md|esq)\.?$/i;
const PARTICLES = new Set(['van', 'von', 'de', 'del', 'della', 'der', 'den', 'di', 'da', 'dos', 'du', 'la', 'le', 'bin', 'ibn', 'al']);
const TRUE_WORDS = new Set(['yes', 'y', 'true', 't', '1']);
const FALSE_WORDS = new Set(['no', 'n', 'false', 'f', '0']);
export const EXCEL_ERROR = /^#(?:N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NULL!|NUM!|SPILL!|CALC!|GETTING_DATA|FIELD!|BLOCKED!|UNKNOWN!|CONNECT!|BUSY!)$/;

export function toText(value: unknown): string {
  if (typeof value === 'number' && Math.abs(value) >= 1e-15 && /e/i.test(String(value))) {
    return value.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 });
  }
  return String(value ?? '');
}

const CODES = 'USD|EUR|GBP|CHF|CAD|AUD|NZD|JPY|CNY|INR|MXN|BRL|SGD|HKD|ZAR|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|ISK|TRY|RUB|UAH|ILS|AED|SAR|THB|PHP|IDR|MYR|KRW|TWD|VND|PKR|BDT|LKR|NPR|NGN|KES|GHS|EGP|CLP|COP|ARS|PEN|UYU|KZT|GEL';
const MONEY = String.raw`(?:(?:US|CA|AU|NZ|HK|NT|[CARS])?\$|[€£¥₹₽₺₩₴₫₱₪₦฿₡₲₸₵₾]|Rs\.?|zł|Kč|kr\.?|руб\.?|${CODES})`;
// "12,34,567" groups the digits as India does. Without a rupee sign it can be a list, such as the quantities 10,25,100.
const LAKHS = /^\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?$/;
const RUPEES = /^(?:₹|Rs\.?|INR|PKR|BDT|LKR|NPR)$/;
const AMOUNTS = { '.': String.raw`(?:\d{1,3}(?:,\d{3})+|\d{1,3}(?: \d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d+)(?:\.\d+)?|\.\d+`, ',': String.raw`(?:\d{1,3}(?:\.\d{3})+|\d{1,3}(?: \d{3})+|\d+)(?:,\d+)?|,\d+` };
const amount = (mark: '.' | ','): RegExp => new RegExp(String.raw`^(-)?\s*(${MONEY})?\s*(-)?\s*(${AMOUNTS[mark]})\s*(${MONEY}|%)?$`);
const PATTERNS = { '.': amount('.'), ',': amount(',') };

export interface NumberText { printed: string; digits: string; negative: boolean; percent: boolean; currency: string | null }

/** Takes a printed number apart: the digits with a decimal point, the sign, the currency and a percent sign. */
export function readNumber(printed: string, mark: '.' | ',' = '.'): NumberText | null {
  if (printed.length > 200) return null;
  let text = printed.trim().replace(/\s+/g, ' ');
  const parenthesized = /^\(.*\)$/.test(text);
  if (parenthesized) text = text.slice(1, -1).trim();
  const match = PATTERNS[mark].exec(text);
  if (!match || [parenthesized, match[1], match[3]].filter(Boolean).length > 1 || (match[2] && match[5])) return null;
  if (LAKHS.test(match[4]!) && !RUPEES.test(match[2] ?? match[5] ?? '')) return null;
  const digits = mark === ',' ? match[4]!.replace(/[. ]/g, '').replace(',', '.') : match[4]!.replace(/[, ]/g, '');
  const percent = match[5] === '%';
  return { printed: match[4]!, digits, negative: Boolean(parenthesized || match[1] || match[3]), percent, currency: match[2] ?? (percent ? null : match[5] ?? null) };
}

// "ea" in some languages. Swedish "5 st" needs the space, because "1st" is no count.
const PIECES = /(?: ?\/ ?| per | a | ?)(?:ea|each|pcs?|pieces?|units?|c\/u|stk|stck|stücke?|pi[èe]ces?|pces?|pzas?|piezas?|unid|unidad(?:es)?|uds?|pz|pezz[oi]|stuks?|szt|шт|个|件|個)\.?$|(?: ?\/ ?| )st\.?$/iu;

/** Reads a number with a unit for one piece too: "$100 ea", "5.00/each" and "12 pcs". "$5.00 / 100" and "12 kg" are not read. */
export function readAmount(printed: string, mark: '.' | ',' = '.'): NumberText | null {
  const read = readNumber(printed, mark);
  if (read || printed.length > 200 || !/\d/.test(printed)) return read;
  const text = printed.trim().replace(/\s+/g, ' '), bare = text.replace(PIECES, '');
  return bare === text ? null : readNumber(bare, mark);
}

export function parseNumber(value: unknown, { decimal = '.', percent }: NumberFormat = {}): number | null {
  if (hasNone(value)) return null;
  if (typeof value === 'number') {
    // A spreadsheet holds 56% as 0.56, and nothing in the value says so.
    if (percent === 'number' && value !== 0) return reject('The cell holds a number without a percent sign, and the column holds percentages', value);
    return Number.isFinite(value) ? value : reject('Not a number', value);
  }
  if (typeof value === 'boolean') return reject('Not a number', value);
  const read = readAmount(String(value), decimal);
  if (!read) {
    const other = decimal === '.' ? ',' : '.';
    return reject(readAmount(String(value), other) ? `Not a number with a decimal ${decimal === '.' ? 'point' : 'comma'}; set decimal to "${other}" if the source uses it` : 'Not a number', value);
  }
  if (read.percent && !percent) return reject('The value is a percentage; set percent to "number" for 56 or to "fraction" for 0.56', value);
  const number = Number(read.percent && percent === 'fraction' ? `${read.digits}e-2` : read.digits);
  if (percent === 'fraction' && !read.percent && number !== 0) return reject('The value has no percent sign, and the column holds percentages', value);
  const significant = read.digits.replace('.', '').replace(/^0+/, '').replace(read.digits.includes('.') ? /0+$/ : /$^/, '');
  if (significant.length > 15 && toText(Number(read.digits)).replace('.', '').replace(/^0+/, '') !== significant) {
    return reject('Too many digits to store exactly as a number; use a string column', value);
  }
  return read.negative ? -number : number;
}

/** Adds decimal numbers without the rounding of binary fractions, so 0.1 and 0.2 give 0.3. */
function addNumbers(cells: (Cell | undefined)[], { blankAsZero, ...format }: NumberFormat & { blankAsZero?: boolean }): number | null {
  const given = cells.filter(value => !hasNone(value));
  if (!given.length) return null;
  const shown = cells.map(value => hasNone(value) ? '(blank)' : toText(value).trim()).join(' + ');
  if (given.length < cells.length && !blankAsZero) return reject('One of the columns to add is blank; set blankAsZero if a blank means 0', shown);
  const currencies = new Set(given.map(value => typeof value === 'string' ? readAmount(value, format.decimal)?.currency : null).filter(Boolean));
  if (currencies.size > 1) return reject('The amounts to add are in different currencies', shown);
  const parts = given.map(value => toText(parseNumber(value, format)));
  if (parts.some(part => !/^-?\d+(?:\.\d+)?$/.test(part))) return reject('Not numbers that can be added exactly', shown);
  const places = Math.max(...parts.map(part => part.split('.')[1]?.length ?? 0));
  const scaled = parts.reduce((sum, part) => { const [whole, decimals = ''] = part.split('.') as [string, string?]; return sum + BigInt(whole + decimals.padEnd(places, '0')); }, 0n);
  const digits = String(scaled < 0n ? -scaled : scaled).padStart(places + 1, '0');
  const total = Number(`${scaled < 0n ? '-' : ''}${digits.slice(0, digits.length - places)}${places ? `.${digits.slice(-places)}` : ''}`);
  // A number cell of a spreadsheet is binary already, so only text can lose a digit here.
  if (given.every(value => typeof value === 'string') && digits.replace(/^0+/, '').replace(places ? /0+$/ : /$^/, '').length > 15) return reject('Too many digits to store exactly as a number', shown);
  return total;
}

export function parseInteger(value: unknown, format?: NumberFormat): number | null {
  const number = parseNumber(value, format);
  if (number === null) return null;
  if (!Number.isInteger(number)) return reject('Not a whole number', value);
  if (!Number.isSafeInteger(number)) return reject('Too large to store exactly as a number; use a string column', value);
  return number;
}

export function parseBoolean(value: unknown): boolean | null {
  if (hasNone(value)) return null;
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
  const text = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return MONTHS.findIndex(names => names.has(text)) + 1;
}

export interface DateOptions { order?: DateOrder; twoDigitYears?: boolean }

const LONGEST_DATE = 80;
// "2:05:00.000 PM", "14:05", "12:00:00:000AM", and "02.05.00.000000 PM", where only AM or PM tells it from a number.
const CLOCK = String.raw`(\d{1,2}):(\d{2})(?::(\d{2})(?:[.:,]\d{1,9})?)?\s*(?:([ap])\.?m\.?)?|(\d{1,2})\.(\d{2})(?:\.(\d{2})(?:\.\d{1,9})?)?\s*([ap])\.?m\.?`;
// The names of time zones that exports write behind a time. Another word is not part of a date.
const ZONE_NAME = 'EST EDT ET CST CDT CT MST MDT MT PST PDT PT AKST AKDT HST HDT AST ADT NST NDT WET WEST CET CEST MEZ MESZ EET EEST BST MSK IST PKT ICT WIB SGT HKT JST KST AEST AEDT ACST ACDT AWST NZST NZDT SAST EAT WAT CAT BRT ART CLT'.replaceAll(' ', '|');
const ZONE = String.raw`(?:uhr|hrs?\.?|h)|(?:utc|gmt)?\s*([+-]\d{2}(?::?\d{2})?)|(z|utc|gmt)|(${ZONE_NAME})`;
const TIME_BEHIND = new RegExp(String.raw`^(.*?\d)(?:[T\s,:]+(?:(?:at|um)\s+)?)(?:${CLOCK})\s*(?:${ZONE})?$`, 'i');
// "Mon Jul 29 14:05:00 UTC 2019": the year stands behind the time.
const YEAR_BEHIND = /^(\D+\d{1,2})\s+(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?)\s+(?:([a-z]{3,4}|[+-]\d{4})\s+)?(\d{4})$/i;

interface Moment { date: string; hour: number; minute: number; second: number; /** "", "Z", "+02:00" as printed, or null for a name such as EST. */ zone: string | null }

/** Takes the time off a date. Gives null if there is none. */
function splitTime(text: string, value: unknown): Moment | null {
  if (text.length > LONGEST_DATE) return null;
  const behind = YEAR_BEHIND.exec(text);
  const match = TIME_BEHIND.exec(behind ? `${behind[1]} ${behind[4]} ${behind[2]} ${behind[3] ?? ''}`.trim() : text.replace(/\s+\([^()]*\)$/, '').replace(/^(\d{8}T\d{2})(\d{2})(\d{2})(?!\d)/i, '$1:$2:$3'));
  if (!match || match[1]!.includes(':')) return null;
  const half = (match[5] ?? match[9])?.toLowerCase();
  let hour = +(match[2] ?? match[6])!;
  const minute = +(match[3] ?? match[7])!, second = +(match[4] ?? match[8] ?? 0);
  if (half && (hour < 1 || hour > 12)) return reject('Not a real time', value);
  if (half) hour = (hour % 12) + (half === 'p' ? 12 : 0);
  if (hour > 23 || minute > 59 || second > 59) return reject('Not a real time', value);
  const offset = /^[+-](\d{2}):?(\d{2})?$/.exec(match[10] ?? '');
  if (offset && (+offset[1]! > 14 || +(offset[2] ?? 0) > 59)) return reject('Not a real time zone', value);
  return { date: match[1]!, hour, minute, second, zone: match[12] ? null : offset ? offset[2] ? match[10]! : `${match[10]!.slice(0, 3)}:00` : match[11] ? 'Z' : '' };
}

/** Reads a date. A time behind it is left out, so the day is the one that the source shows. */
export function parseDate(value: unknown, { order, twoDigitYears = false }: DateOptions = {}): string | null {
  if (hasNone(value)) return null;
  const whole = String(value).trim();
  const text = splitTime(whole, value)?.date ?? whole;
  if (text.length > LONGEST_DATE) return reject('Not a recognized date', value);
  const yearOf = (digits: string): number => digits.length === 4 ? +digits : twoDigitYears ? 2000 + +digits : reject('Two-digit year is ambiguous', value);
  let match: RegExpExecArray | null;
  if ((match = /^(\d{4})(?:[-/.](\d{1,2})[-/.](\d{1,2})(?:z|[+-]\d{2}:\d{2})?|\s?[年년]\s?(\d{1,2})\s?[月월]\s?(\d{1,2})\s?[日일])$/i.exec(text))) return isoDate(+match[1]!, +(match[2] ?? match[4])!, +(match[3] ?? match[5])!, value);
  // "20190729" is the short ISO form. No other order of day, month and year gives a real date of these centuries.
  if ((match = /^((?:19|20)\d{2})(\d{2})(\d{2})$/.exec(text))) return isoDate(+match[1]!, +match[2]!, +match[3]!, value);
  if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(text))) {
    const [first, second] = [+match[1]!, +match[2]!];
    const year = yearOf(match[3]!);
    if (!order && first <= 12 && second <= 12 && first !== second) return reject('The day and month can be either order; set the date order', value);
    const dayFirst = order ? order === 'DMY' : first > 12;
    return dayFirst ? isoDate(year, second, first, value) : isoDate(year, first, second, value);
  }
  const monthDay = text.replace(/^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i, '');
  // "29 Jul 2019", "29-Jul-2019", "29JUL2019", "29. Juli 2019", "29 de julio de 2019"
  if ((match = /^(\d{1,2})(?:st|nd|rd|th|er|º)?[\s./-]*(?:de\s+)?(\p{L}{3,10})[\s.,/-]*(?:del?\s+)?(\d{4}|\d{2})$/iu.exec(monthDay)) && monthNumber(match[2]!)) return isoDate(yearOf(match[3]!), monthNumber(match[2]!), +match[1]!, value);
  // "Jul 29 2019", "July 29, 2019", "Jul-29-2019"
  if ((match = /^(\p{L}{3,10})[\s./-]*(\d{1,2})(?:st|nd|rd|th)?(?:,\s*|[\s/-]+)(\d{4}|\d{2})$/iu.exec(monthDay)) && monthNumber(match[1]!)) return isoDate(yearOf(match[3]!), monthNumber(match[1]!), +match[2]!, value);
  // "2019 Jul 29", "2019-Jul-29", "2019, July 29"
  if ((match = /^(\d{4})[\s.,/-]*(\p{L}{3,10})[\s./-]*(\d{1,2})(?:st|nd|rd|th)?$/iu.exec(monthDay)) && monthNumber(match[2]!)) return isoDate(+match[1]!, monthNumber(match[2]!), +match[3]!, value);
  return reject('Not a recognized date', value);
}

export function parseDateTime(value: unknown, options: DateOptions = {}): string | null {
  if (hasNone(value)) return null;
  const text = String(value).trim();
  const moment = splitTime(text, value);
  if (!moment) return text.includes(':') ? reject('Not a recognized date and time', value) : `${parseDate(value, options)}T00:00:00`;
  if (moment.zone === null) return reject('The name of the time zone is not clear; use an offset such as -05:00', value);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${parseDate(moment.date, options)}T${two(moment.hour)}:${two(moment.minute)}:${two(moment.second)}${moment.zone}`;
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
export const OPERATION_NAMES: readonly OperationName[] = ['text', 'number', 'integer', 'boolean', 'date', 'datetime', 'name', 'join', 'sum', 'map', 'constant', 'skip'];

/** Finds the same text. Letter case is ignored only if one item fits. */
function findText<T>(items: T[], value: unknown, textOf: (item: T) => string): T | undefined {
  const wanted = toText(value).trim();
  const exact = items.find(item => textOf(item).trim() === wanted);
  if (exact !== undefined) return exact;
  const loose = items.filter(item => textOf(item).trim().toLowerCase() === wanted.toLowerCase());
  return loose.length === 1 ? loose[0] : undefined;
}

export function runOperation(field: SuggestedField, read: (source: string) => Cell | undefined): OutputValue {
  const none = 'noValue' in field && field.noValue?.length ? new Set(field.noValue.map(wordKey)) : null;
  const cell = (source: string): Cell | undefined => {
    const value = read(source);
    if (none && !isBlank(value) && none.has(wordKey(value))) return null;
    if (typeof value === 'string' && EXCEL_ERROR.test(value.trim())) reject('The cell holds an Excel error', value);
    return value;
  };
  switch (field.op) {
    case 'text': { const value = cell(field.source); return isBlank(value) ? null : toText(value).trim(); }
    case 'number': return parseNumber(cell(field.source), field);
    case 'integer': return parseInteger(cell(field.source), field);
    case 'boolean': return parseBoolean(cell(field.source));
    case 'date': return parseDate(cell(field.source), { order: field.order });
    case 'datetime': return parseDateTime(cell(field.source), { order: field.order });
    case 'name': return parseName(cell(field.source))[field.part];
    case 'join': return field.sources.map(cell).filter(value => !isBlank(value)).map(value => toText(value).trim()).join(field.separator ?? ' ') || null;
    case 'sum': return addNumbers(field.sources.map(cell), field);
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
