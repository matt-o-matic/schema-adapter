// Checks each value that a model returned against the lines of the document, and then
// converts it. A value that fails is null in the data, and the review entry holds the candidate.
import { coerce, ConversionError, parseDate } from '../ops.js';
import { normalizeName, similarity } from '../names.js';
import type { ChildSchema, DateOrder, OutputRow, OutputValue, SchemaColumn, TableSchema, TotalCheck } from '../types.js';
import { CURRENCIES, amountsIn, cellsAt, codeSpots, conceptOf, creditWord, dateLabel, datesIn, decimalMark, declaredCurrencies, hasWords, headerOf, isSummary, joinMarks, labelAt, labelFor, labelIn, otherAmount, plainNumber, qualifier, spots, strangeDate, unknownWord, withoutCurrency, wordsBehind, type Amount, type Header, type Kind, type Spot } from './labels.js';
import type { Line, Page } from './pages.js';

export interface Assume {
  /** The order of a date such as 03/04/2026. */
  dateOrder?: DateOrder;
  /** The century of a two-digit year, for example 2000. It needs `dateOrder` too. */
  century?: number;
  /** The currency that `$` means, for example `USD`. */
  dollar?: string;
}

export type ReviewReason =
  | 'missing' | 'maybe-missed' | 'not-found' | 'not-readable' | 'partial-text' | 'label-mismatch' | 'no-label' | 'ambiguous' | 'invalid-value'
  | 'conflict' | 'same-source' | 'uncited-amount' | 'line-math' | 'total-mismatch' | 'credit-sign' | 'currency' | 'number-differs' | 'too-few-rows'
  | 'uncertain-boundary' | 'page-out-of-order' | 'page-missing' | 'same-number' | 'several-documents' | 'side-by-side' | 'next-to-failed-page';

export interface RecordReview {
  /** Such as `total` or `lines[0].amount`. Null means the complete record. */
  path: string | null;
  reason: ReviewReason;
  message: string;
  /** What the model or the document says. It is not checked. */
  candidate?: string;
}
export interface ValueSource { page: number; line: number; text: string }
export interface TotalResult { equals: string; sum: string[]; expected: number | null; actual: number | null; ok: boolean | null }

export interface Cited { value: string | null; line: number | null; page: number | null }
export interface CitedRow { line: number | null; lastLine: number | null; page: number | null; cells: Record<string, string | null> }
/** Several answers for one field come from the parts of a long record. */
export interface RawRecord { fields: Record<string, Cited[]>; children: Record<string, CitedRow[]> }

export interface CheckedRecord {
  data: OutputRow;
  children: Record<string, OutputRow[]>;
  sources: Record<string, ValueSource>;
  review: RecordReview[];
  checks: TotalResult[];
}

const ACCEPTS: Record<string, string[]> = {
  total: ['total', 'due'], due: ['due', 'balance', 'total'], balance: ['balance', 'due'], tax: ['tax', 'tax-included'],
  issue: ['issue', 'date'], date: ['date', 'issue', 'order', 'paid'],
  customer: ['customer'], vendor: ['vendor'],
  invoice: ['invoice', 'document'], quote: ['quote', 'document'], receipt: ['receipt', 'document', 'invoice'], document: ['document', 'invoice', 'quote', 'receipt']
};
const accepts = (concept: string): string[] => ACCEPTS[concept] ?? [concept];
/** Other labels that show that a missing field is printed. */
const MISSED: Record<string, string[]> = { tax: ['tax-included'], total: ['due'], subtotal: [], shipping: [], discount: [], tip: [] };
const TOTALS = new Set(['subtotal', 'total', 'tax', 'tax-included', 'due', 'balance', 'shipping', 'tip', 'paid', 'change', 'tendered', 'previous']);
const COMPANIES = 'inc|llc|ltd|limited|corp|corporation|co|company|gmbh|ag|plc|lp|llp|sa|srl|bv|pty|kg|oy|ab';
const COMPANY_SUFFIX = new RegExp(`^[\\s,]*(?:${COMPANIES})\\b`, 'i');
const ENDS_AS_COMPANY = new RegExp(`[\\s,](?:${COMPANIES})\\.?$`, 'i');

const DOCUMENT_TITLE = /^\W*(?:(?:sales|tax|commercial|pro\s?forma|final|customer|original|copy|cash|purchase)\s+)*(?:invoices?|receipt|quot\w+|estimate|credit\s+(?:note|memo)|statement|bill|proposal|order|refund)(?:\s+copy)?\W*$/i;

/** Names of time zones that are not the label of a number on a receipt. */
const ZONE = /^(?:UTC|UT|GMT|MSK|MSD|WIB|WITA|WIT|THA|[ECMP]T|(?:[ECMPAHIJKYNB]|AK|HA|MS|NZ|AE|AC|AW|SA|WA|CH|PK|HK|SG|IR|ND)[SD]T|(?:C|W|E)E?S?T|(?:[WCE]A|SG|HK|PK|PH|IC|MY|BR|CL|CO|PE|VE|AR|NP)T)$/;

/** What can stand in front of the name of a vendor, as a complete cell or in the same cell. "The Original", "Patient:" and "Bank:" are not here. */
const VENDOR_INTRO = /^\W*(?:(?:(?:sales|tax|commercial|pro\s?forma|final|customer)\s+)*(?:invoices?|receipt|quotation|estimate|credit\s+(?:note|memo))(?:\s+(?:from|by))?|welcome\s+to|thank\s+you\s+for\s+(?:choosing|visiting|shopping\s+(?:at|with))|(?:from|(?:issued|sold|billed|invoiced)\s+by))\W*$/i;
const VENDOR_CELL = /^\W*(?:(?:vendor|seller|supplier|merchant|company|business|store|shop|restaurant|provider|contractor)(?:\s+name)?|page|copy|customer\s+copy)\W*$/i;
/** What a form prints in the cell behind a total. */
const HARMLESS_NEXT = /\b(?:signatures?|received\s+by|e\s?&\s?oe?)(?!\p{L})/giu;
/** "Invoice No. A-1" and "Date: 2026-02-03" have their own value, so they say nothing about the name beside them. */
const hasOwnLabel = (text: string): boolean => ['invoice', 'receipt', 'quote', 'document'].includes(labelIn(text, 'code')?.concept ?? '');
const hasOwnValue = (text: string): boolean => (datesIn(text).length > 0 && labelIn(text, 'date') !== null) || (/\d\W*$/.test(text) && hasOwnLabel(text));
const isVendorLabel = (text: string): boolean => VENDOR_INTRO.test(text) || VENDOR_CELL.test(text) || DOCUMENT_TITLE.test(text);
const isIntro = (text: string): boolean => (!/\p{L}{2,}/u.test(text) && !/\bc\/o\b/i.test(text)) || hasOwnValue(text) || isVendorLabel(text);

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();
const isNumeric = (column: SchemaColumn): boolean => column.type === 'number' || column.type === 'integer';
const isDate = (column: SchemaColumn): boolean => column.type === 'date' || column.type === 'datetime';

interface Place { index: number; segment: number; start: number; end: number }

export function checkRecord(schema: TableSchema, raw: RawRecord, printedLines: Line[], pages: Page[], assume: Assume, number: string | null): CheckedRecord {
  const lines = printedLines.map(joinMarks);
  const review: RecordReview[] = [];
  const data: OutputRow = {};
  const children: CheckedRecord['children'] = {};
  const sources: CheckedRecord['sources'] = {};
  const add = (path: string | null, reason: ReviewReason, message: string, candidate?: string | null): void => {
    review.push({ path, reason, message, ...(candidate ? { candidate: candidate.slice(0, 300) } : {}) });
  };
  const readable = (page: number): boolean => { const found = pages.find(item => item.page === page); return !found?.images || (!found.incomplete && lines.some(line => line.page === page)); };
  const mark = decimalMark(lines);
  const indexOf = new Map(lines.map((line, index) => [line.id, index]));
  const cited = new Map<string, string[]>(); // the place of a printed value, with the fields that use it
  const usedLines = new Set<number>();
  const usedAmounts = new Set<string>();

  const headers = new Map<number, Header[]>();
  lines.forEach((line, index) => { const header = headerOf(line); if (header && !isSummary(lines, index)) headers.set(index, header); });
  const headerAbove = (index: number): Header[] | undefined => [...headers].filter(([at]) => at < index && index - at <= 80).at(-1)?.[1];

  // Dates that can have only one order settle the others. Only a labeled date or the date at the top counts, because "21-06-2024" can be a part number.
  const orders = new Set<DateOrder>();
  for (const [index, line] of lines.entries()) for (const [segment, { text }] of line.segments.entries()) for (const date of datesIn(text)) {
    const match = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/.exec(date.text);
    // "38-10-25" and "31-02-2026" are part numbers, and "26/03/04" can start with the year.
    if (!match || +match[4]! < 1900 || +match[4]! > 2100) continue;
    const header = headerAbove(index);
    const label = text.slice(0, date.start).trim() || (header ? '' : line.segments[segment - 1]?.text) || '';
    if (/\b(?:sku|part|p\/n|item|model|serial|s\/n|lot|batch|product|catalog|code|ref\w*)\b[^\p{L}]*(?:(?:no|number|nr|id|code)\b)?[^\p{L}\p{N}]*$|#\W*$/iu.test(label)) continue;
    // "03/18/2026" that stands alone at the top of a document is its date.
    const { x0, x1 } = line.segments[segment]!;
    const top = !header && segment === 0 && match[2] === '/' && text.trim() === date.text && !(lines[index - 1]?.page === line.page && lines[index - 1]!.segments.some(item => item.x0 < x1 && item.x1 > x0));
    if (!top && !labelFor(lines, index, segment, date.start, 'date') && !(header && columnAt({ index, segment }, header) === 'date')) continue;
    const [first, second] = [+match[1]!, +match[3]!];
    const exists = (month: number, day: number): boolean => month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(+match[4]!, month, 0)).getUTCDate();
    if (first > 12 && exists(second, first)) orders.add('DMY');
    if (second > 12 && exists(first, second)) orders.add('MDY');
  }
  const order = assume.dateOrder ?? (orders.size === 1 ? [...orders][0] : undefined);

  const convertDate = (text: string): string => {
    const short = /^(\d{1,2}[/.-]\d{1,2}[/.-])(\d{2})$/.exec(text);
    if (short) {
      if (!assume.dateOrder || assume.century === undefined) throw new ConversionError('The year has two digits. Set assume.dateOrder and assume.century', text);
      return parseDate(`${short[1]}${assume.century + Number(short[2])}`, { order: assume.dateOrder })!;
    }
    return parseDate(text, { order })!;
  };
  /** The sign of an amount can stand in its own column, or as CR behind it. */
  const signApart = ({ index, segment }: { index: number; segment: number }, amount: Amount, header?: Header[]): boolean => {
    if (amount.negative) return false;
    const { segments } = lines[index]!;
    // Everything between this amount and the numbers next to it, in the same column.
    const same = (at: number): boolean => at >= 0 && at < segments.length && (!header || columnAt({ index, segment: at }, header) === columnAt({ index, segment }, header));
    let [before, after] = [segments[segment]!.text.slice(0, amount.start), segments[segment]!.text.slice(amount.end)];
    for (let at = segment - 1; !/\d/.test(before) && same(at); at--) before = `${segments[at]!.text}  ${before}`;
    for (let at = segment + 1; !/\d/.test(after) && same(at); at++) after = `${after}  ${segments[at]!.text}`;
    // A sign at the other number belongs to that number.
    const last = /^.*\d(?:\s?(?:[-−–)]|cr\b))?/i.exec(before)?.[0].length ?? 0;
    const next = Math.min(amountsIn(after)[0]?.start ?? after.length, /\d/.exec(after)?.index ?? after.length);
    // A dash at the start of the next column, unless it is the sign of another number, as in "-$5.00".
    if (/^\s{2,}[-−–](?!\s?\d)/.test(withoutCurrency(after))) return true;
    [before, after] = [withoutCurrency(before.slice(last)).trimEnd(), withoutCurrency(after.slice(0, next)).trimStart()];
    // Brackets can be in two columns, as in "(- | 45.00)". In "(incl. VAT 7.50)" they are around words.
    if (/\)$/.test(amount.text) && !/\([^)]*\p{L}{2,}[^)]*$/u.test(before)) return true;
    // "(45.00 kr)" is negative. "(45.00 each)" and "(45.00 incl. VAT)" are not.
    const inside = /^[^)]*(?=\))/.exec(after)?.[0];
    if (/^\(/.test(amount.text) && !/\)$/.test(amount.text) && (inside === undefined || !/\p{L}{4,}|\b(?:ea|per|pcs?|hrs?|lbs?|kg|oz|ft|mo|yr|day|net|tax|vat|gst|hst|inc)\b/iu.test(inside))) return true;
    if (/^\)/.test(after) && !/\([^)]*\p{L}{2,}[^)]*$/u.test(before)) return true;
    return /(?:^|[\s(])[-−–(]\s*(?:\p{L}{1,3}\.?)?$|\bcr\W*$|\bcredit\W*$/iu.test(before) || /^[-−–]\W*(?:$|\s{2})|\bcr\b/i.test(after) || /^\W*credit\b(?!\s*cards?\b)/i.test(after);
  };
  /** What stands next to a total and can change its meaning, such as "credit" or "per month". The words are not in a list of harmless words. */
  const unclearWords = ({ index, segment, start, end }: Place, concept: string | null, negative: boolean): string | null => {
    const line = lines[index]!;
    const own = line.segments[segment]!.text;
    const [before, after] = [own.slice(0, start), own.slice(end)];
    const label = labelAt(outside, index, segment, start, 'money');
    // A credit mark behind another amount belongs to that amount.
    const others = (text: string): string => text.replace(/(\d[.,]\d{2})\s*\(?\s*(?:cr|credit)\b/gi, '$1');
    const front = others([...line.segments.slice(0, segment).map(item => item.text), before].join('  ')).replace(/\bcredits?\b[^\d]{0,20}\d[\d.,]*[.,]\d{2}/gi, ' ');
    const back = [after, ...line.segments.slice(segment + 1).map(item => item.text)].join('  ');
    const alone = [index - 1, index + 1, (label?.index ?? index) - 1].flatMap(at => lines[at]?.page === line.page ? lines[at]!.segments : []).find(({ text }) => /^\W*(?:cr|credit|refund(?:ed)?|void)\W*$/i.test(text));
    // The total of a credit note that is printed with its sign is clear.
    const credit = negative ? null : creditWord(front) ?? creditWord(others(back)) ?? creditWord(label && label.index !== index ? label.text : '') ?? alone?.text ?? null;
    if (credit) return credit;
    const next = line.segments[segment + 1]?.text ?? '';
    const behind = after.slice(0, amountsIn(after)[0]?.start ?? after.length);
    const shortNext = !/[\p{L}\p{N}]/u.test(after) && !amountsIn(next).some(amount => amount.money) && next.split(/\s+/).length <= 5 ? next : '';
    const below = [...new Set([...cellsAt(lines, index + 1, line.segments[segment]!, line.page), ...(label?.index === index ? cellsAt(lines, index + 1, line.segments[label.segment]!, line.page) : [])])];
    const under = lines[index + 1] && !amountsIn(lines[index + 1]!.text).some(amount => amount.money && !/^\W*[+]/.test(below[0] ?? '')) ? below : [];
    if (!['total', 'due', 'balance', 'subtotal'].includes(concept ?? '')) {
      return otherAmount(label ? `${label.lead.trim().split(/\s+/).slice(-3).join(' ')}  ${label.rest}` : before) ?? otherAmount(behind, true) ?? [shortNext, ...under].filter(text => !/\d/.test(text) && text.split(/\s+/).length <= 3).map(text => otherAmount(text, true)).find(Boolean) ?? null;
    }
    // In the cells of the label and the amount, each word must be known. In the cells next to them, only a few words count.
    const around = label ? `${label.lead}  ${label.rest}` : before;
    const cell = label ? lines[label.index]!.segments[label.segment]! : null;
    const left = label && label.index === index && !label.lead.trim() ? lines[index]!.segments[label.segment - 1]?.text ?? '' : '';
    const heading = cell && lines[label!.index - 1] && !/\d/.test(lines[label!.index - 1]!.text) && !headers.has(label!.index - 1) ? cellsAt(lines, label!.index - 1, cell, line.page) : [];
    // A dash behind a label above the amount can be its sign.
    if (label && ((label.index !== index && /[-−–]\s*$/.test(label.text)) || /\(\s*[-−–]\s*\)/.test(`${left} ${label.text}`))) return '-';
    return unknownWord(negative ? around.replace(/\bcredit\b/i, ' ') : around) ?? unknownWord(wordsBehind(after))
      ?? (!/\d/.test(shortNext) && shortNext.trim().split(/\s+/).length <= 3 && !(['money', 'date', 'code'] as const).some(kind => labelIn(shortNext, kind)) ? unknownWord(wordsBehind(shortNext.replace(HARMLESS_NEXT, ' '))) : null)
      ?? (negative ? null : [left, ...heading, shortNext, ...under].map(qualifier).find(Boolean) ?? null);
  };
  const convertAmount = (amount: Amount): string => {
    const plain = plainNumber(amount.number, mark);
    if (plain === null) throw new ConversionError('The separator can mean a thousand or a decimal', amount.text);
    return amount.negative && Number(plain) !== 0 ? `-${plain}` : plain;
  };

  /** The printed date, with the printed time if the column has one. */
  function dateText(column: SchemaColumn, { index, segment, start }: Place, value: string): string {
    const { text } = lines[index]!.segments[segment]!;
    const date = datesIn(text).find(item => item.start === start)!;
    const iso = convertDate(date.text);
    if (column.type !== 'datetime') return iso;
    const rest = [text.slice(date.end), ...lines[index]!.segments.slice(segment + 1).map(item => item.text)].join('  ');
    const time = /^[T\s,]*(?:at\s+|time:?\s*)?(\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(?!\d)\s*(?:([ap])(?:\.?\s?m\b\.?(?![-/.#\w])|\.?(?=\s*$|\s{2}|[,;)])))?\s*(Z\b|[+-]\d{2}:?\d{2}\b)?/i.exec(rest);
    // "05:30 UTC-05:00" and "05:30 -5" have an offset that is not in the usual form.
    if (time && !time[3] && /^[\s,]*[([]?\s*(?:(?:UTC|GMT|[ECMP][SD]T|CES?T|EES?T|WEST|BST|IST|JST|AE[SD]T|utc|gmt|[ecmp][sd]t|ces?t|bst|Utc|Gmt|[ECMP][sd]t)(?!\p{L}{1,2}\b)|[-+−–]\s*\d{1,2}(?::?\d{2})?(?![\d.,/-]))/u.test(rest.slice(time[0].trimEnd().length))) throw new ConversionError('The time has a time zone that is not a number', value);
    if (time && !time[2] && /^\s*[ap](?:\.?m\b|\.?(?=\s|$))/i.test(rest.slice(time[0].trimEnd().length))) throw new ConversionError('The letter after the time is not clear', value);
    // The name of a time zone, such as PST, cannot be converted. A word such as "SGT" is one, if no number follows it as in "AMT 5.00".
    const zone = time && !time[3] ? /^[\s,]*[([]?\s*(?:([A-Z]{2,5})\b(?![-/#&.]?\d)(\W*\d)?|((?:[A-Z][a-z]+\s+){0,3}[Tt]ime\b|Eastern\b|Central\b|Mountain\b|Pacific\b|Atlantic\b|[A-Z][a-z]+\/[A-Z][a-z]+))/.exec(rest.slice(time[0].length)) : null;
    if (zone && (zone[3] || ZONE.test(zone[1]!) || (/^(?!AT$|DEPT$|ACCT$|RCPT$)[A-Z]+T$/.test(zone[1]!) && !zone[2]))) throw new ConversionError('The time has a time zone that is not a number', value);
    if (time) return `${iso} ${time[1]}${time[2] ? `${time[2]}m` : ''}${time[3] ?? ''}`;
    // "1730" in the next column can be a time, if no header says what it is.
    const beside = lines[index]!.segments[segment + 1];
    const bareTime = beside !== undefined && /^\W*(?:[01]\d|2[0-3])[0-5]\d\W*$/.test(beside.text) && !cellsAt(lines, index - 1, beside, lines[index]!.page).length;
    if (/\d:\d{2}|\d\s*[ap]\.?m\b/i.test(`${value} ${text.slice(date.end)}`) || /^[T\s,]*(?:at\s+)?\d{1,4}\s*(?:h|hrs?|uhr|[ap]\.?m)\b/i.test(rest) || /^[T\s,]*(?:at\s+)?\d{1,4}\b(?![.,]\d)/i.test(text.slice(date.end)) || bareTime || lines.some(line => line.page === lines[index]!.page && /\b\d{1,2}:\d{2}\b/.test(line.text))) throw new ConversionError('The time is not printed directly after the date', value);
    return iso;
  }

  /** Every place where the value is printed as a complete token. */
  function find(value: string, kind: Kind, within: number[]): Place[] {
    const wanted = squash(value);
    const places: Place[] = [];
    if (!wanted) return places;
    for (const index of within) {
      const line = lines[index]!;
      line.segments.forEach(({ text }, segment) => {
        if (kind === 'money' || kind === 'date') {
          const [target, ...others] = kind === 'money' ? amountsIn(wanted) : datesIn(wanted);
          if (!target || others.length) return;
          for (const item of kind === 'money' ? amountsIn(text) : datesIn(text)) {
            const same = kind === 'date' ? squash(item.text).toLowerCase() === squash(target.text).toLowerCase()
              : (item as Amount).number === (target as Amount).number && (item as Amount).negative === (target as Amount).negative;
            if (same) places.push({ index, segment, start: item.start, end: item.end });
          }
          return;
        }
        const [hay, needle] = kind === 'code' ? [text, wanted.replace(/^#\s*/, '')] : [text.toLowerCase(), wanted.toLowerCase()];
        for (let at = hay.indexOf(needle); needle && at >= 0; at = hay.indexOf(needle, at + 1)) {
          const [before, after] = [text.slice(0, at), text.slice(at + needle.length)];
          const joined = kind === 'code' ? /[\p{L}\p{N}][-/._]?$/u.test(before) || /^[-/._]?[\p{L}\p{N}]/u.test(after) : /[\p{L}\p{N}]$/u.test(before) || /^[\p{L}\p{N}]/u.test(after);
          if (!joined) places.push({ index, segment, start: at, end: at + needle.length });
        }
      });
    }
    return places;
  }
  const sourceOf = ({ index }: Place): ValueSource => ({ page: lines[index]!.page, line: lines[index]!.id, text: squash(lines[index]!.text) });
  const cite = (place: Place, path: string): void => {
    const key = `${place.index}:${place.segment}:${place.start}`;
    cited.set(key, [...cited.get(key) ?? [], path]);
  };
  const all = lines.map((_, index) => index);
  const symbols = new Set<string>();
  for (const line of lines) for (const { text } of line.segments) for (const { symbol } of amountsIn(text)) if (symbol) symbols.add(symbol.toUpperCase());
  lines.forEach((_, index) => { for (const code of declaredCurrencies(lines, index)) symbols.add(code); });

  // --- Line items first, so that their lines are not read as totals. ---
  for (const child of schema.children ?? []) checkRows(child, raw.children[child.name] ?? []);

  function locate(row: CitedRow, from: number): { start: number; end: number } | null {
    if (row.line !== null) {
      const start = indexOf.get(row.line), end = indexOf.get(row.lastLine ?? row.line);
      return start === undefined || end === undefined || end < start || end - start > 12 ? null : { start, end };
    }
    // An image has no line ids, so the row is found by its own words and numbers, in order.
    const values = Object.values(row.cells).filter((value): value is string => Boolean(value));
    const numbers = values.filter(value => amountsIn(value).length === 1 && amountsIn(value)[0]!.text === squash(value));
    const words = values.filter(value => !numbers.includes(value)).flatMap(value => normalizeName(value).split(' ')).filter(word => word.length > 1);
    let best: { index: number; score: number } | null = null;
    for (let index = from; index < lines.length; index++) {
      if (row.page !== null && lines[index]!.page !== row.page) continue;
      const text = new Set(normalizeName(lines[index]!.text).split(' '));
      const named = words.length ? words.filter(word => text.has(word)).length / words.length : 0;
      const counted = numbers.length ? numbers.filter(value => find(value, 'money', [index]).length).length / numbers.length : 0;
      if (named < 0.3 && counted < 0.5) continue;
      const score = named + counted;
      if (!best || score > best.score + 0.01) best = { index, score };
      if (score >= 1.9) break;
    }
    return best && best.score >= 0.8 ? { start: best.index, end: best.index } : null;
  }

  function checkRows(child: ChildSchema, rows: CitedRow[]): void {
    // Items keep the order in which they are printed.
    if (rows.every(row => row.line !== null && indexOf.has(row.line))) rows = [...rows].sort((a, b) => indexOf.get(a.line!)! - indexOf.get(b.line!)!);
    let next = 0;
    const spans = rows.map(row => {
      const span = locate(row, next);
      if (span && row.line === null) next = span.end + 1;
      return span;
    });
    // A long description can continue on the lines below, up to the next item.
    spans.forEach((span, index) => {
      if (!span || rows[index]!.line !== null) return;
      const limit = spans.slice(index + 1).find(Boolean)?.start ?? lines.length;
      while (span.end + 1 < limit && span.end - span.start < 3 && lines[span.end + 1]!.page === lines[span.start]!.page
        && !lines[span.end + 1]!.segments.some(({ text }) => amountsIn(text).some(amount => amount.money) || labelIn(text, 'money'))) span.end += 1;
    });
    const mixed = spans.map((span, index) => Boolean(span) && spans.some((other, at) => at !== index && other && other.start <= span!.end && other.end >= span!.start));
    const disordered = spans.map((span, index) => Boolean(span) && spans.slice(0, index).some(other => other && other.start > span!.start));

    children[child.name] = rows.map((row, position) => {
      const span = spans[position]!;
      const at = `${child.name}[${position}]`;
      const out: OutputRow = {};
      const amounts: Record<string, number> = {};
      // "Tax 0.80" is a field of the document and not an item. An item called "Delivery" has a quantity or a price too.
      const summary = span && span.start === span.end ? summaryField(span.start) : null;
      if (summary) add(at, 'label-mismatch', `This line is the ${summary} of the document and not an item.`, squash(lines[span!.start]!.text));
      else if (span) for (let index = span.start; index <= span.end; index++) usedLines.add(index);
      const within = span ? all.slice(span.start, span.end + 1) : [];
      const proof = span ? provenByMath(child, row, within) : 'none';
      const proven = proof === 'proven';
      const header = span ? headerAbove(span.start) : undefined;
      for (const column of child.columns) {
        const path = `${at}.${column.name}`;
        const value = row.cells[column.name] ?? null;
        out[column.name] = null;
        if (value === null || !value.trim()) {
          if (column.required) add(path, 'missing', `The document shows no ${column.name} for this line.`);
          continue;
        }
        if (!span) { add(path, 'not-found', 'The line of this item was not found in the document.', value); continue; }
        if (mixed[position] || disordered[position]) { add(path, 'same-source', 'The lines of two items overlap, so this value can belong to the other item.', value); continue; }
        const accepted = checkCell(column, value, within, header, path, proof);
        if (!accepted) continue;
        out[column.name] = accepted.value;
        if (typeof accepted.value === 'number') {
          const concept = cellConcept(column);
          if (concept) amounts[concept] = accepted.value;
        }
      }
      if (span) for (const column of child.columns) {
        const path = `${at}.${column.name}`;
        const concept = isNumeric(column) && out[column.name] === null && !review.some(entry => entry.path === path) ? cellConcept(column) : null;
        if (!concept) continue;
        const free = within.flatMap(index => lines[index]!.segments.flatMap(({ text }, segment) => amountsIn(text).filter(item => !usedAmounts.has(`${index}:${segment}:${item.start}`)).map(item => ({ ...item, index, segment }))));
        const missed = header?.some(cell => cell.concept === concept) ? free.find(item => !hasWords(lines[item.index]!.segments[item.segment]!.text) && columnAt(item, header) === concept) : concept === 'quantity' ? undefined : free.find(item => item.money);
        if (missed) add(path, 'maybe-missed', 'The line has a number that the model did not return.', missed.text);
      }
      // One item cannot have the amounts of two printed items.
      const filled = span && header?.some(cell => cell.concept === 'amount')
        ? new Set(within.filter(index => lines[index]!.segments.some(({ text }, segment) => amountsIn(text).length > 0 && !hasWords(text) && columnAt({ index, segment }, header) === 'amount')))
        : new Set(within.filter(index => { const line = lines[index]!; const last = amountsIn(line.segments.at(-1)!.text).at(-1); return Boolean(last?.money) && !/(?:@|\bx\b|\beach\b|\bper\b|\/)/i.test(line.text) && !(labelIn(line.text, 'money')); }));
      if (filled.size > 1) add(at, 'uncited-amount', 'The lines of this item have several amounts, so it can be two items.');
      const { quantity, price, amount } = amounts;
      if (quantity !== undefined && price !== undefined && amount !== undefined && !fitsMath(quantity, price, amount, row.cells[child.columns.find(item => isNumeric(item) && cellConcept(item) === 'price')!.name]!)) {
        const column = child.columns.find(item => cellConcept(item) === 'amount')!;
        add(`${at}.${column.name}`, 'line-math', `${quantity} times ${price} is not ${amount}.`, String(amount));
      }
      return out;
    });

    // An amount between the header and the totals that no item uses can be a missed item.
    const placed = spans.filter((span): span is { start: number; end: number } => span !== null);
    const first = placed.length ? Math.min(...placed.map(span => span.start)) : -1;
    const top = [...headers.keys()].find(index => first < 0 || index < first) ?? (first < 0 ? 0 : Math.max(0, first - 4));
    const isTotal = (index: number): boolean => !headers.has(index) && lines[index]!.segments.some(({ text }) => { const label = labelIn(text, 'money'); return Boolean(label && TOTALS.has(label.concept) && !usedLines.has(index)); });
    let bottom = placed.length ? Math.max(...placed.map(span => span.end)) : top;
    while (bottom < lines.length && !(isTotal(bottom) && !usedLines.has(bottom))) bottom += 1;
    let missed = 0;
    for (let index = top; index < bottom; index++) {
      if (usedLines.has(index) || headers.has(index) || isTotal(index)) continue;
      const line = lines[index]!;
      const header = headerAbove(index);
      const whole = header?.some(cell => cell.concept === 'amount') && line.segments.length > 1 && line.segments.some(({ text }, segment) => amountsIn(text).length === 1 && !/\p{L}/u.test(text) && columnAt({ index, segment }, header) === 'amount');
      const amount = whole || line.segments.some(({ text }) => amountsIn(text).some(item => item.money));
      if (!amount) continue;
      const label = labelIn(line.text, 'money')?.concept;
      if (label && label !== 'fee') continue; // a discount or another labeled amount, which the fields cover
      if (++missed <= 5) add(child.name, 'uncited-amount', `Line ${line.id} on page ${line.page} has an amount that no line item uses.`, squash(line.text));
    }
  }

  /** The field that a line such as "Tax 0.80" belongs to, or null. */
  function summaryField(index: number): string | null {
    const { text, segments } = lines[index]!;
    if (segments.reduce((count, segment) => count + amountsIn(segment.text).length, 0) !== 1) return null;
    const label = labelIn(text.replace(/[\d.,]+\s*%/g, ' '), 'money');
    if (!label || !(TOTALS.has(label.concept) || label.concept === 'discount')) return null;
    const rest = text.replace(/[\d.,]+\s*%/g, ' ').slice(0, label.start);
    const after = text.replace(/[\d.,]+\s*%/g, ' ').slice(label.end);
    if (/\p{L}/u.test(rest) || /\p{L}/u.test(after.replace(new RegExp([...symbols].map(symbol => symbol.replace(/\$/g, '\\$')).join('|') || '$^', 'gi'), ''))) return null;
    return schema.columns.find(column => isNumeric(column) && accepts(conceptOf([column.name, ...(column.aliases ?? [])], 'money') ?? '').includes(label.concept))?.name ?? null;
  }

  /** The header that is nearest to the value. */
  function columnAt(item: { index: number; segment: number }, header: Header[]): string {
    const own = lines[item.index]!.segments[item.segment]!;
    const distance = (cell: { x0: number; x1: number }): number => Math.max(0, cell.x0 - own.x1, own.x0 - cell.x1) + Math.abs(cell.x0 + cell.x1 - own.x0 - own.x1) / 1000;
    return [...header].sort((a, b) => distance(a) - distance(b))[0]!.concept;
  }

  /** `proven` if quantity times price is the amount, and the forms of the numbers show which one is which. */
  function provenByMath(child: ChildSchema, row: CitedRow, within: number[]): 'none' | 'fits' | 'differs' | 'proven' {
    const part = (concept: string): { value: number; money: boolean; printed: boolean } | null => {
      const column = child.columns.find(item => isNumeric(item) && cellConcept(item) === concept);
      const text = column && row.cells[column.name];
      const [amount, ...others] = text ? amountsIn(text) : [];
      const plain = amount && !others.length ? plainNumber(amount.number, mark) : null;
      return plain === null ? null : { value: Number(plain) * (amount!.negative ? -1 : 1), money: amount!.money, printed: find(text!, 'money', within).length > 0 };
    };
    const [quantity, price, amount] = [part('quantity'), part('price'), part('amount')];
    if (!quantity || !price || !amount) return 'none';
    if (!fitsMath(quantity.value, price.value, amount.value, row.cells[child.columns.find(item => isNumeric(item) && cellConcept(item) === 'price')!.name]!)) return 'differs';
    return !quantity.money && Number.isInteger(quantity.value) && price.money && amount.money && price.printed && amount.printed && Math.abs(price.value) >= 0.02 ? 'proven' : 'fits';
  }

  /** Only a price that is printed with more than two decimals can be rounded, by half of its last digit. */
  function fitsMath(quantity: number, price: number, amount: number, printed: string): boolean {
    const decimals = /\.(\d+)$/.exec(plainNumber(amountsIn(printed)[0]?.number ?? '', mark) ?? '')?.[1]!.length ?? 0;
    return Math.abs(quantity * price - amount) <= 0.005 + (decimals > 2 ? Math.abs(quantity) * 0.5 * 10 ** -decimals : 0) + 1e-6;
  }

  function cellConcept(column: SchemaColumn): string | null {
    return conceptOf([column.name, ...(column.aliases ?? [])], 'cell');
  }

  function checkCell(column: SchemaColumn, value: string, within: number[], header: Header[] | undefined, path: string, proof: 'none' | 'fits' | 'differs' | 'proven'): { value: OutputValue } | null {
    const kind: Kind = isNumeric(column) ? 'money' : isDate(column) ? 'date' : 'cell';
    const concept = cellConcept(column);
    const proven = proof === 'proven';
    if (kind === 'cell') {
      const text = squash(value);
      const place = find(text, 'cell', within)[0];
      const words = (part: string): string[] => part.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const printed = words(within.map(index => lines[index]!.text).join(' '));
      // A description on two lines is not one piece of text, so its words are compared in order.
      let from = -1;
      const inOrder = words(text).every(word => { from = printed.indexOf(word, from + 1); return from >= 0; });
      if (!place && !inOrder) { add(path, readable(lines[within[0]!]!.page) ? 'not-found' : 'not-readable', 'The text is not printed like this in the document.', value); return null; }
      if (place) {
        const own = lines[place.index]!.segments[place.segment]!.text;
        const [before, after] = [own.slice(0, place.start), own.slice(place.end)];
        // A count in front and a price behind are not a part of the text.
        if (/\p{L}{2,}/u.test(before.replace(/^\W*\d+\s*(?:x|ea|pcs?)\b/iu, '')) || /\p{L}{2,}/u.test(after.replace(/\b(?:USD|EUR|GBP|CAD|AUD)\b/g, ''))) {
          if (concept === 'description') { add(path, 'partial-text', 'The value is only a part of the printed text.', value); return null; }
        }
      }
      sources[path] = sourceOf(place ?? { index: within[0]!, segment: 0, start: 0, end: 0 });
      return convert(column, text, path, value);
    }
    const places = find(value, kind, within).filter(place => !cited.has(`${place.index}:${place.segment}:${place.start}`));
    // OCR often loses a single digit. The arithmetic of two printed amounts then confirms the quantity.
    if (!places.length && proven && concept === 'quantity' && lines[within[0]!]!.fromImage) {
      sources[path] = sourceOf({ index: within[0]!, segment: 0, start: 0, end: 0 });
      return convert(column, String(plainNumber(amountsIn(value)[0]!.number, mark)), path, value);
    }
    if (!places.length) { add(path, readable(lines[within[0]!]!.page) ? 'not-found' : 'not-readable', 'The value is not printed on the lines of this item.', value); return null; }
    let place = places[0]!;
    if (kind === 'money' && concept) {
      const numbers = within.flatMap(index => lines[index]!.segments.flatMap(({ text }, segment) => amountsIn(text).map(amount => ({ ...amount, index, segment }))));
      const last = numbers.filter(amount => amount.money).at(-1) ?? numbers.at(-1)!;
      const named = header?.some(cell => cell.concept === concept);
      if (named) {
        const fits = places.find(item => columnAt(item, header!) === concept);
        // OCR can join two numbers or two headers. The numbers are then in the order of their columns.
        const together = fits ? numbers.filter(item => item.index === fits.index && columnAt(item, header!) === concept) : [];
        const isLast = together.at(-1)?.segment === fits?.segment && together.at(-1)?.start === fits?.start;
        if (!fits || (together.length > 1 && ((concept === 'amount' && !isLast) || (concept === 'price' && isLast)))) { add(path, 'label-mismatch', `The value is not in the column for ${column.name}.`, value); return null; }
        place = fits;
      } else if (concept === 'amount') {
        const fits = places.find(item => item.index === last.index && item.segment === last.segment && item.start === last.start);
        if (!fits) { add(path, 'label-mismatch', 'The value is not the last amount of this line.', value); return null; }
        if (proof === 'differs') { add(path, 'line-math', 'Quantity times price is not this amount, and no column header shows which number is the amount.', value); return null; }
        place = fits;
      } else if (concept === 'quantity') {
        const leading = places.find(item => item.segment === 0 && !/[\p{L}\p{N}]/u.test(lines[item.index]!.segments[0]!.text.slice(0, item.start)) && item.index === within[0]);
        const unit = places.find(item => /^\s*(?:x|@|ea|pcs?|hrs?|hours?)\b/i.test(lines[item.index]!.segments[item.segment]!.text.slice(item.end)) || /(?:qty|quantity|x)\s*:?\s*$/i.test(lines[item.index]!.segments[item.segment]!.text.slice(0, item.start)));
        if (!leading && !unit && !proven) { add(path, 'no-label', 'Nothing in the document shows that this is a quantity.', value); return null; }
        place = leading ?? unit ?? place;
      } else if (concept === 'price') {
        const unit = places.find(item => /(?:@|x|each|per)\s*[$€£]?\s*$/i.test(lines[item.index]!.segments[item.segment]!.text.slice(0, item.start)) || /^\s*(?:\/|each|ea|per)\b/i.test(lines[item.index]!.segments[item.segment]!.text.slice(item.end)));
        if (!unit && !proven) { add(path, 'no-label', 'Nothing in the document shows that this is a unit price.', value); return null; }
        place = unit ?? places.find(item => item.start !== last.start || item.segment !== last.segment) ?? place;
      }
    }
    try {
      const text = lines[place.index]!.segments[place.segment]!.text;
      if (kind === 'money' && signApart(place, amountsIn(text).find(item => item.start === place.start)!, header)) throw new ConversionError('The amount has a sign or a credit mark that stands apart', value);
      const plain = kind === 'date' ? dateText(column, place, value) : convertAmount(amountsIn(text).find(item => item.start === place.start)!);
      const result = convert(column, plain, path, value);
      if (result) { cite(place, path); usedAmounts.add(`${place.index}:${place.segment}:${place.start}`); sources[path] = sourceOf(place); }
      return result;
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      add(path, 'ambiguous', `${error.message}.`, value);
      return null;
    }
  }

  function convert(column: SchemaColumn, text: string, path: string, candidate: string): { value: OutputValue } | null {
    try {
      return { value: coerce(text, column, { order }) };
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      add(path, 'invalid-value', `${error.message}.`, candidate);
      return null;
    }
  }

  // --- Fields of the record. ---
  const outside = lines.map((line, index) => usedLines.has(index) || headers.has(index) ? { ...line, segments: line.segments.map(segment => ({ ...segment, text: '' })) } : line);
  const money = spots(outside, 'money');
  const dates = spots(outside, 'date');

  for (const column of schema.columns) {
    data[column.name] = null;
    const names = [column.name, ...(column.aliases ?? [])];
    if (/^(?:currency|currency code|iso currency)$/.test(normalizeName(column.name))) { currencyField(column); continue; }
    const party = conceptOf(names, 'party') ?? (/^(?:store|shop|restaurant|company|payee|from)(?: name)?$/.test(normalizeName(column.name)) ? 'vendor' : null);
    const code = conceptOf(names, 'code');
    const kind: Kind = isNumeric(column) ? 'money' : isDate(column) ? 'date' : party && !/number|code|\bid\b|address|email|phone|tax/.test(normalizeName(column.name)) ? 'party' : code && /number|\bno\b|\bid\b|code|\bpo\b|ref|#/.test(normalizeName(column.name)) ? 'code' : 'cell';
    // A column such as "start_date" needs a label with its own words.
    const words = normalizeName(column.name);
    const label = kind === 'date' ? labelIn(words, 'date') : null;
    const concept = kind === 'party' ? party : kind === 'code' ? code : kind === 'cell' || (label && dateLabel(words, label) === 'another') ? null : conceptOf(names, kind);
    checkField(column, kind, concept, names);
  }

  function sameValue(a: string, b: string, kind: Kind): boolean {
    const key = (text: string): string => {
      try {
        if (kind === 'date') return convertDate(datesIn(text)[0]?.text ?? text);
        if (kind === 'money') { const amount = amountsIn(text)[0]; return amount ? String(Number(convertAmount(amount))) : text; }
      } catch { /* compared as text */ }
      return squash(text).toLowerCase().replace(/^#\s*/, '');
    };
    return key(a) === key(b);
  }

  function spotsOf(kind: Kind, concept: string | null): Spot[] {
    if (!concept) return [];
    if (kind === 'code') return codeSpots(lines, [concept]);
    return (kind === 'money' ? money : kind === 'date' ? dates : []).filter(spot => spot.concept === concept);
  }

  function checkField(column: SchemaColumn, kind: Kind, concept: string | null, names: string[]): void {
    const path = column.name;
    let answers = (raw.fields[column.name] ?? []).filter(item => item.value !== null && item.value.trim());
    // If "Amount due" is the only total on the document, a model can return it as the balance.
    // After a payment or an earlier balance, the amount due is not the total.
    // A card or cash amount in front of the amount due is a payment too. Behind it, it pays the amount due.
    const due = concept === 'total' ? spotsOf('money', 'due').at(-1) : undefined;
    const isBefore = (a: Spot, b: Spot): boolean => a.index !== b.index ? a.index < b.index : a.segment !== b.segment ? a.segment < b.segment : a.start < b.start;
    const adjusted = concept === 'total' ? [...spotsOf('money', 'paid'), ...spotsOf('money', 'previous'), ...spotsOf('money', 'tendered').filter(spot => due && isBefore(spot, due))].find(spot => /[1-9]/.test(spot.text)) ?? adjustment() : undefined;
    if (!answers.length && concept === 'total' && !adjusted && !spotsOf('money', 'total').length) {
      const balance = schema.columns.find(item => isNumeric(item) && item !== column && ['balance', 'due'].includes(conceptOf([item.name], 'money') ?? ''));
      const found = (balance ? raw.fields[balance.name] ?? [] : []).filter(item => item.value && spotsOf('money', 'due').some(spot => sameValue(spot.text, item.value!, 'money')));
      if (found.length) answers = found;
    }
    const own = spotsOf(kind, concept);
    if (!answers.length) {
      // OCR can lose the amount and keep its label, such as "Tax".
      const bare = kind !== 'money' || !concept || own.length ? undefined : outside.find(line => (line.fromImage && MISSED[concept] !== undefined && !line.segments.some(({ text }) => amountsIn(text).some(amount => amount.money)) && line.segments.some(({ text }) => labelIn(text, 'money')?.concept === concept && normalizeName(text).split(' ').length <= 4)));
      own.push(...(MISSED[concept ?? ''] ?? []).flatMap(other => spotsOf(kind, other)));
      if (bare) add(path, 'maybe-missed', 'The document has this label, but its amount could not be read.', squash(bare.text));
      else if (own.length) add(path, 'maybe-missed', 'The document has a value with this label, but the model did not return it.', own[0]!.text);
      else if (column.required) add(path, 'missing', `The document shows no ${column.name}.`);
      return;
    }
    const answer = answers[0]!;
    const value = squash(answer.value!);
    const refuse = (reason: ReviewReason, message: string): void => add(path, reason, message, value);
    if (answers.some(item => !sameValue(item.value!, value, kind))) return refuse('conflict', `The parts of the document give different values: ${answers.map(item => item.value).join(', ')}.`);
    let places = find(value, kind, all).filter(place => (kind !== 'money' && kind !== 'date') || !usedLines.has(place.index));
    if (!places.length) {
      const page = answer.page ?? (answer.line === null ? lines[0]?.page : lines[indexOf.get(answer.line) ?? -1]?.page) ?? pages[0]!.page;
      return refuse(readable(page) ? 'not-found' : 'not-readable', readable(page) ? 'The value is not printed like this in the document.' : 'The text of this page could not be read on this computer, so the value was not checked.');
    }
    const labeled = places.map(place => ({ place, label: labelFor(outside, place.index, place.segment, place.start, kind) }));
    let place = places[0]!;

    if (kind === 'party') {
      const other = concept === 'vendor' ? 'customer' : 'vendor';
      const named = labeled.filter(({ place, label }) => accepts(concept!).includes(label ?? '') && labelFor(outside, place.index, place.segment, place.start, kind, true) === label);
      // "Checks payable to Alder Electric LLC" does not cut the name "Alder Electric" at the top.
      const good = named.find(item => complete(item.place, kind)) ?? (places.some(item => item.index < 5 && complete(item, kind)) ? undefined : named[0]);
      if (DOCUMENT_TITLE.test(value)) return refuse('label-mismatch', 'This is the title of the document and not a name.');
      if (/^\W*\d+\s+\p{L}/u.test(value) && /\b(?:st|street|ave|avenue|rd|road|blvd|ln|lane|dr|drive|way|ct|court|hwy|highway|pkwy|sq|square|pl|place)\b\.?(?:\W|$)/i.test(value)) return refuse('label-mismatch', 'This is an address and not a name.');
      const bad = labeled.find(item => item.label === other || item.label === 'ship-to');
      if (bad && !good) return refuse('label-mismatch', `The document labels this name as ${bad.label === 'ship-to' ? 'the delivery address' : `the ${bad.label}`}.`);
      if (bad && good && bad.label !== 'ship-to') return refuse('label-mismatch', 'The document uses this name for both parties.');
      if (!good) {
        if (concept !== 'vendor') return refuse('no-label', 'Nothing in the document shows that this is the customer.');
        const top = places.filter(item => item.index < 5);
        const first = top.find(item => complete(item, kind)) ?? top[0];
        if (!first) return refuse('no-label', 'The name has no label and is not at the top of the document.');
        const own = lines[first.index]!.segments[first.segment]!;
        const above = lines.slice(0, first.index).some(line => line.segments.some(({ text, x0, x1 }) => (line.segments.length === 1 || (x0 < own.x1 && x1 > own.x0))
          && !(labelIn(text, 'code') && (/\d/.test(text) || hasOwnLabel(text))) && !/\d/.test(text.replace(/^\W*\d{1,2}(?=-?\p{L})/u, '')) && !isVendorLabel(text) && (text.replace(/[^\p{L}]/gu, '').length > 3 || /^\W*c\/o\W*$/i.test(text))));
        if (above) return refuse('no-label', 'Another name is above this one.');
        const cells = [...lines[first.index]!.segments.slice(0, first.segment).map(item => item.text), own.text.slice(0, first.start)];
        const front = cells.find(text => !isIntro(text));
        if (front) return refuse('no-label', `The words "${squash(front).slice(0, 60)}" are in front of this name.`);
        place = first;
      } else place = good.place;
      const conflict = concept === 'vendor' ? otherVendor(value) : undefined;
      if (conflict) return refuse('conflict', `The document names "${conflict.slice(0, 100)}" as the vendor.`);
      if (!complete(place, kind)) return refuse('partial-text', 'The value is only a part of the printed name.');
    } else if (kind === 'money' || kind === 'date' || kind === 'code') {
      // "End date" is similar to "start_date", but its own word is different.
      const sameWords = (text: string, name: string): boolean => { const have = normalizeName(text).split(' '); return normalizeName(name).split(' ').every(word => ['date', 'on', 'at', 'of'].includes(word) || have.includes(word)); };
      const fit = labeled.filter(item => concept ? accepts(concept).includes(item.label ?? '') : kind === 'date' ? names.some(name => sameWords(labelText(item.place), name)) : similarity(labelText(item.place), column.name) >= 0.6 || names.some(name => similarity(labelText(item.place), name) >= 0.6));
      const chosen = fit.find(item => item.label === concept) ?? fit[0];
      if (!chosen) {
        const wrong = labeled.find(item => item.label);
        // OCR can read "Date:" as "pate:".
        const front = (item: Place): string => { const text = lines[item.index]!.segments[item.segment]!.text.slice(0, item.start); return lines[item.index]!.fromImage ? text.replace(/^\W*(?:\p{L}ate|d\p{L}te|da\p{L}e|dat\p{L})\s*:/iu, '') : text; };
        const free = !wrong && kind === 'date' && (concept === 'date' || concept === 'issue') && places.every(item => !strangeDate(front(item), besides(item)));
        if (!free) return refuse(wrong ? 'label-mismatch' : 'no-label', wrong ? `The label next to this value is for ${wrong.label === 'another' ? 'another date' : `"${wrong.label}"`}.` : `Nothing in the document shows that this value is ${column.name}.`);
        // A date with no label is the date of the document only if there is no other candidate.
        const rivals = outside.flatMap((line, index) => line.segments.flatMap(({ text }, segment) => datesIn(text).filter(item => !sameValue(item.text, value, 'date')).map(item => labelFor(outside, index, segment, item.start, 'date'))));
        if (rivals.some(label => label === null || ['date', 'issue', 'another'].includes(label))) return refuse('no-label', 'The document has more than one date without a clear label.');
      } else place = chosen.place;
      const label = chosen?.label;
      const rival = label ? spotsOf(kind, label).find(spot => !sameValue(spot.text, value, kind)) : undefined;
      if (rival) return refuse('conflict', `The document also has "${rival.text}" with the same label, on page ${rival.line.page}.`);
      const better = label !== concept ? own.find(spot => !sameValue(spot.text, value, kind)) : undefined;
      if (better) return refuse('conflict', `The document has "${better.text}" with the label for this field.`);
      // "Sales total 40.00" and "Amount Due 45.00": without a payment, the two must agree.
      const due = kind === 'money' && concept === 'total' && label === 'total' && !adjusted ? spotsOf('money', 'due').find(spot => !sameValue(spot.text, value, kind)) : undefined;
      if (due) return refuse('conflict', `The document has "${due.text}" as the amount due, and no payment explains the difference.`);
      const negative = kind === 'money' && amountsIn(lines[place.index]!.segments[place.segment]!.text).find(item => item.start === place.start)!.negative;
      const unclear = kind === 'money' ? unclearWords(place, label ?? null, negative) : null;
      if (unclear) return refuse('ambiguous', `The word "${unclear.trim().slice(0, 40)}" next to the amount can change its meaning.`);
      if (adjusted && (label === 'due' || (label === 'total' && /\b(?:due|owing|owed|payable|pay)\b/i.test(`${labelAt(outside, place.index, place.segment, place.start, 'money')!.text} ${lines[place.index]!.segments[place.segment]!.text.slice(place.end)}`)))) return refuse('ambiguous', `The amount due comes after "${adjusted.text}", so it can differ from the total.`);
      if (kind === 'code' && !complete(place, kind)) return refuse('partial-text', 'The value is only a part of the printed number.');
    } else {
      const whole = places.find(item => complete(item, kind));
      if (!whole) return refuse('partial-text', 'The value is only a part of the printed text.');
      place = whole;
    }

    let text = value;
    const printed = lines[place.index]!.segments[place.segment]!.text;
    try {
      if (kind === 'date') text = dateText(column, place, value);
      if (kind === 'money' && signApart(place, amountsIn(printed).find(item => item.start === place.start)!)) throw new ConversionError('The amount has a sign or a credit mark that stands apart', value);
      if (kind === 'money') text = convertAmount(amountsIn(printed).find(item => item.start === place.start)!);
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      return refuse('ambiguous', `${error.message}.`);
    }
    if (kind === 'code') text = text.replace(/^#\s*/, '');
    // Text from the file keeps its printed letters. OCR text does not, because OCR changes them.
    if ((kind === 'party' || kind === 'cell') && !lines[place.index]!.fromImage) text = squash(printed.slice(place.start, place.end));
    const result = convert(column, text, path, value);
    if (!result) return;
    data[column.name] = result.value;
    sources[path] = sourceOf(place);
    cite(place, path);
    if (kind === 'code' && number && ['invoice', 'quote', 'receipt', 'document'].includes(concept ?? '') && number.replace(/^#|\s+/g, '').toUpperCase() !== text.replace(/\s+/g, '').toUpperCase()) add(path, 'number-differs', `The page was assigned by the number "${number}".`, value);
  }

  /** A payment or an earlier balance with any number behind it or below it, such as "Paid by card 30". Dates, terms and account numbers do not count. */
  function adjustment(): { text: string } | undefined {
    const PAYMENT = /\b(?:paid|payments?(?!\s+(?:terms?|methods?|due|instructions?|details|options?|ref\w*|address|information|questions?|portal|to(?!\s+date))\b)|pre-?paid|pre-?payments?|deposits?|down\s?payment|advances?|retainer|(?<!\b(?:goods|items?|units?|qty|quantity|orders?|materials?|parts?)\s)received|(?:previous|prior|opening|last|old|past)\s+(?:balance|due)|balance\s+(?:forward|brought\s+forward)|(?:balance|amount)\s+from|(?:carried|brought)\s+(?:forward|over)|amounts?\s+applied|gift\s+(?:cards?|certificates?)|vouchers?|credits?(?!\s*(?:cards?|limits?|terms?|notes?|memos?|checks?)\b)|less(?!\s+than))\b/i;
    const amountOf = (text: string): Amount | undefined => amountsIn(text).find(({ start, end, number, money }) => /[1-9]/.test(number)
      && (money || !(/^\d{4}$/.test(number) && /\b(?:visa|master\s?card|amex|american\s+express|discover|debit|credit|card)[\s.:#*x•]*$/i.test(text.slice(0, start)) || /^\s*(?:days?|months?|weeks?|hours?|hrs?|st|nd|rd|th)\b/i.test(text.slice(end)) || /(?:\bnet|#|\*|[x•]{2,}|\b(?:no|nr|number|ending|in|account|acct|iban|routing|phone|ref|reference|check|cheque|invoice|page|po))[\s.:#]*$/i.test(text.slice(0, start)))));
    for (const [index, { segments, page }] of outside.entries()) for (const [at, { text, x0, x1 }] of segments.entries()) {
      const match = PAYMENT.exec(text);
      if (!match) continue;
      let found = amountOf(text.slice(match.index + match[0].length));
      for (let next = at + 1; !found && next < segments.length; next++) {
        const beside = segments[next]!.text;
        const label = labelIn(beside, 'money');
        const own = label && !['tendered', 'paid'].includes(label.concept);
        // In "Credit | 30.00 Amount Due 45.00" the first amount belongs to the credit.
        found = amountOf(own ? beside.slice(0, label.start) : beside);
        if (own) break;
      }
      for (const below of lines.slice(index + 1, index + 3)) {
        const cells = below.page === page ? below.segments.filter(item => item.x0 < x1 && item.x1 > x0) : [];
        // The amount under the next label belongs to that label.
        if (found || !cells.length) break;
        const label = cells.map(item => labelIn(item.text, 'money')).find(Boolean);
        found = cells.map(item => label ? item.text.slice(0, label.start) : item.text).filter(item => !/\p{L}/u.test(withoutCurrency(item))).map(amountOf).find(Boolean);
        if (label) break;
      }
      if (found) return found;
    }
    return undefined;
  }

  /** The name that the document gives as the vendor, with "Vendor:", "Remit to:", "Checks payable to" and similar words, if it is not this one. */
  function otherVendor(value: string): string | undefined {
    const labels: string[] = [], phrases: string[] = [];
    for (const [index, line] of lines.entries()) for (const [segment, { text, x0, x1 }] of line.segments.entries()) {
      const label = /^\W*(?:vendor|seller|supplier|merchant|sold\s+by|issued\s+by|bill(?:ed)?\s+from|from)(?:\s+name)?\s*(:?)\s*(.*)$/i.exec(text);
      const phrase = /\b(?:invoiced?\s+(?:from|by)|(?:sold|issued|billed)\s+(?:from|by)|payee|remittance|(?:remit(?:tance)?(?:\s+(?:all\s+)?(?:payments?|checks?|cheques?))?|send\s+(?:all\s+|your\s+)?(?:payments?|checks?|cheques?|remittances?))\s+to|payable\s+to|pay\s+to(?:\s+the\s+order\s+of)?|thank\s+you\s+for\s+(?:choosing|visiting|shopping\s+(?:at|with)))\s*:?\s*(.*)$/i.exec(text);
      if (!phrase && (!label || (!label[1] && label[2]))) continue;
      const below = lines[index + 1]?.page === line.page ? lines[index + 1]!.segments.find(item => item.x0 < x1 && item.x1 > x0)?.text : undefined;
      const name = squash((phrase ? phrase[1] : label![2]) || line.segments[segment + 1]?.text || below || '');
      if ((name.match(/\p{L}/gu)?.length ?? 0) < 3 || datesIn(name).length || labelIn(name, 'code')) continue;
      // "Remit to: PO Box 12" and "payable to us" have no name.
      if (phrase && (/^\W*(?:\d|p\.?\s?o\.?\s+box|\p{Ll})/u.test(name) || /^\W*p\.?\s?o\.?\s+box/i.test(name) || /\b(?:address|above|below|following|accounts?|bank|us|our|lock\s?box|billing|accounting|finance|treasury|collections|department|dept|office)\b|@|www\.|https?:/i.test(name))) continue;
      (phrase ? phrases : labels).push(name);
    }
    // One name can have "Inc." and the other not. "Alder Electric West" is another name, and so are "Alder Inc" and "Alder LLC".
    const key = (name: string): string => normalizeName(name).replace(/^the /, '');
    const [wanted, suffix] = [key(value), (rest: string): boolean => !rest || (COMPANY_SUFFIX.test(rest) && rest.trim().split(' ').length === 1)];
    // "Remit to: Alder Electric, 12 Main St" continues after the name. "Alder Electric West" and "Alder Electric and Sons" are longer names.
    const continues = (name: string): boolean => {
      if (!name.toLowerCase().startsWith(squash(value).toLowerCase())) return false;
      const rest = name.slice(squash(value).length);
      const company = COMPANY_SUFFIX.exec(rest)?.[0];
      if (company && ENDS_AS_COMPANY.test(value)) return false;
      return /^\s*(?:$|[;(|,]|[-–]\s|[.!?](?:\s|$))|^\s(?!(?:and|of|de|du|et|und|y)\b)\p{Ll}/u.test(company ? rest.slice(company.length).replace(/^\./, '') : rest);
    };
    const same = (name: string): boolean => continues(name) || (key(name).startsWith(wanted) && suffix(key(name).slice(wanted.length))) || (wanted.startsWith(key(name)) && suffix(wanted.slice(key(name).length)));
    const names = labels.length ? labels : phrases;
    return names.some(same) ? undefined : names[0];
  }

  /** The cell in front of a value and the cell above it. */
  function besides({ index, segment, start }: Place): string[] {
    const line = lines[index]!;
    const own = line.segments[segment]!;
    if (/\p{L}/u.test(own.text.slice(0, start))) return [];
    return [line.segments[segment - 1]?.text ?? '', ...(lines[index - 1]?.page === line.page ? lines[index - 1]!.segments.filter(item => item.x0 < own.x1 && item.x1 > own.x0).map(item => item.text) : [])];
  }

  function labelText({ index, segment, start }: Place): string {
    const { segments } = lines[index]!;
    return segments[segment]!.text.slice(0, start).replace(/[:#\s]+$/, '') || segments[segment - 1]?.text.replace(/[:#\s]+$/, '') || '';
  }

  /** False if the value is cut out of a longer name or number. */
  function complete({ index, segment, start, end }: Place, kind: Kind): boolean {
    const { text } = lines[index]!.segments[segment]!;
    const [before, after] = [text.slice(0, start), text.slice(end)];
    const labelEnd = kind === 'party' ? labelIn(before, 'party')?.end : undefined;
    // "Merchant Cafe" is a name, so a label of one word needs a mark behind it.
    const labeled = labelEnd !== undefined && (/\s(?:to|from|by|of|for|address)\W*$|^\W*(?:to|from)\W*$|[:|#-]\s*$/i.test(before.slice(0, labelEnd)) || /^\s*[:|–-]/.test(before.slice(labelEnd)));
    const lead = labeled ? before.slice(labelEnd) : kind === 'party' && VENDOR_INTRO.test(before) ? '' : before;
    if (COMPANY_SUFFIX.test(after)) return false;
    // The search already needs a complete token, but "2026 0781" is one number with a space.
    // In "SI 1001" the letters are a part of the number.
    if (kind === 'code' && /\p{L}/u.test(before.slice(labelIn(before, 'code')?.end ?? 0))) return false;
    if (kind === 'code' && /^ \p{L}{1,2}\W*$/u.test(after)) return false;
    // The letters can stand in their own column, as in "Invoice # | SI | 1001".
    const { segments } = lines[index]!;
    const [outer, prefix] = [segments[segment - 2]?.text ?? '', segments[segment - 1]?.text ?? ''];
    // Under "Status | Invoice #", the cell "Open" has its own header, and "PO # 55" has its own number.
    const over = (at: number): string[] => segments[at] ? cellsAt(lines, index - 1, segments[at]!, lines[index]!.page) : [];
    const headed = over(segment).some(item => labelIn(item, 'code')) && over(segment - 1).length > 0 && over(segment - 1)[0] !== over(segment)[0];
    if (kind === 'code' && !headed && !/[\p{L}\p{N}]/u.test(before) && /^\W*\p{L}{1,5}\W*$/u.test(prefix) && (!labelIn(prefix, 'code') || (labelIn(outer, 'code') && !/\d/.test(outer)))) return false;
    const tail = kind === 'code' && !/[\p{L}\p{N}]/u.test(before) ? /(?:[#:]|\b(?:number|num|no|nbr|nr|id)\b)[\s.:#]*(\p{L}{1,6})\W*$/iu.exec(prefix)?.[1] : undefined;
    if (tail && !/^(?:number|num|no|nbr|nr|id)$/i.test(tail)) return false;
    if (kind === 'code' && !/[\p{L}\p{N}]/u.test(after) && /^(?:\W*\p{L}{1,2}\W*|[-/]\s*[\p{L}\p{N}]+)$/u.test(segments[segment + 1]?.text ?? '') && !labelIn(segments[segment + 1]!.text, 'code')) return false;
    // "Invoice # | 2026 | 0781" is one number in two columns.
    const beside = /\p{L}|#/u.test(before) || (!/[\p{L}\p{N}]/u.test(before) && labelIn(prefix, 'code'));
    if (kind === 'code' && beside && !/[\p{L}\p{N}]/u.test(after) && /^\W*\d[\d\s-]*$/.test(segments[segment + 1]?.text ?? '') && !datesIn(segments[segment + 1]!.text).length) return false;
    // "1001 - B" and "2026- 1001" are one number too, and so is "INV | 1001" under the label "Invoice #".
    if (kind === 'code' && (/^\s+[-/]\s*[\p{L}\p{N}]{1,3}\W*$/u.test(after) || /\p{N}[-/]\s+$/u.test(before))) return false;
    if (kind === 'code' && !before.trim() && !labelIn(outer, 'code') && /^\W*\p{L}{1,5}\W*$/u.test(prefix) && !headed && over(segment - 1).some(hasOwnLabel)) return false;
    if (kind === 'code' && !beside && !/[\p{L}\p{N}]/u.test(after) && /^\W*\d[\d-]*$/.test(segments[segment + 1]?.text ?? '') && !over(segment + 1).length && over(segment).some(item => labelIn(item, 'code'))) return false;
    if (kind === 'code') return !(/^ [\p{L}\p{N}-]*\d/u.test(after) && !datesIn(after.trim()).some(date => date.start === 0)) && !/\d $/.test(before);
    const startsClean = !/[\p{L}\p{N}&]/u.test(lead) || /[:|]\s*$/.test(before);
    if (kind === 'party' && startsClean && DOCUMENT_TITLE.test(after)) return true;
    return startsClean && (!/[\p{L}\p{N}&]/u.test(after) || /^\s*[,;|(]/.test(after));
  }

  function currencyField(column: SchemaColumn): void {
    const codes = new Set([...symbols].map(currencyCode));
    // "$" is the dollar that the document names, if it names one only.
    const dollars = [...codes].filter(code => code && /^(?:USD|CAD|AUD|NZD|SGD|HKD|TWD)$/.test(code));
    if (!assume.dollar && dollars.length === 1 && [...symbols].every(symbol => symbol === '$' || currencyCode(symbol) !== null)) codes.delete(null);
    const answer = raw.fields[column.name]?.find(item => item.value)?.value ?? null;
    if (!symbols.size) {
      if (answer) add(column.name, 'not-found', 'The document shows no currency next to its amounts.', answer);
      else if (column.required) add(column.name, 'missing', 'The document shows no currency.');
      return;
    }
    const only = [...codes].find(Boolean);
    if (codes.size > 1 || !only) return add(column.name, codes.size > 1 ? 'conflict' : 'ambiguous', codes.size > 1 ? `The document shows several currencies: ${[...symbols].join(', ')}.` : `"${[...symbols][0]}" does not show which currency it is.${symbols.has('$') ? ' Set assume.dollar.' : ''}`, [...symbols].join(', '));
    const result = convert(column, only, column.name, only);
    if (result) data[column.name] = result.value;
  }
  function currencyCode(symbol: string): string | null {
    return ({ '$': assume.dollar ?? null, 'US$': 'USD', 'C$': 'CAD', 'CA$': 'CAD', 'A$': 'AUD', 'AU$': 'AUD', 'NZ$': 'NZD', 'HK$': 'HKD', 'R$': 'BRL', 'S$': 'SGD', 'MX$': 'MXN', 'NT$': 'TWD', '€': 'EUR', '£': 'GBP', '¥': null, '₹': 'INR', '₩': 'KRW', '₱': 'PHP', '₫': 'VND', '₪': 'ILS', '₺': 'TRY', '₴': 'UAH', '₦': 'NGN', '฿': 'THB', '₽': 'RUB', 'ZŁ': 'PLN', 'KČ': 'CZK' } as Record<string, string | null>)[symbol] ?? (CURRENCIES.has(symbol) ? symbol : null);
  }
  if (!schema.columns.some(column => /currency/.test(normalizeName(column.name)))) {
    const foreign = [...symbols].filter(symbol => symbol !== '$' && currencyCode(symbol) !== (assume.dollar ?? 'USD'));
    if (foreign.length) add(null, 'currency', `The amounts are in ${foreign.join(', ')}, and the schema has no currency column.`);
  }

  // Two fields cannot come from one printed value.
  for (const [key, paths] of cited) {
    if (paths.length < 2) continue;
    // "Total due" fits a total and a balance. The document does not show a separate balance, so only the total keeps it.
    const [index, segment, start] = key.split(':').map(Number) as [number, number, number];
    const total = paths.find(path => conceptOf([path], 'money') === 'total');
    if (total && labelFor(outside, index, segment, start, 'money') === 'due' && paths.every(path => ['total', 'balance', 'due'].includes(conceptOf([path], 'money') ?? ''))) {
      for (const path of paths) if (path !== total) { data[path] = null; delete sources[path]; }
      continue;
    }
    for (const path of paths) {
      if (path.includes('[') || data[path] === null) continue;
      add(path, 'same-source', `${paths.filter(other => other !== path).join(', ')} comes from the same printed value.`, String(data[path]));
      data[path] = null;
    }
  }
  const byConcept = (concept: string, kind: 'party'): string | undefined => schema.columns.find(column => conceptOf([column.name], kind) === concept)?.name;
  const [vendor, customer] = [byConcept('vendor', 'party'), byConcept('customer', 'party')];
  if (vendor && customer && data[vendor] && String(data[vendor]).toLowerCase() === String(data[customer]).toLowerCase()) add(vendor, 'same-source', 'The vendor and the customer have the same name.', String(data[vendor]));

  for (const column of schema.columns) if (column.required && data[column.name] === null && !review.some(entry => entry.path === column.name)) add(column.name, 'missing', `The document shows no ${column.name}.`);
  for (const child of schema.children ?? []) if (child.link && schema.columns.some(column => column.name === child.link!.references)) for (const row of children[child.name]!) row[child.link.column] = data[child.link.references] ?? null;

  const groups = (columns: string[][] | undefined, row: OutputRow, at: string | null, missing: (name: string) => boolean): void => {
    for (const group of columns ?? []) if (group.every(name => (row[name] ?? null) === null) && !group.some(missing)) add(at, 'missing', `One of these values is required: ${group.join(', ')}.`);
  };
  groups(schema.requireOneOf, data, null, name => review.some(entry => entry.path === name));
  for (const child of schema.children ?? []) children[child.name]!.forEach((row, index) => groups(child.requireOneOf, row, `${child.name}[${index}]`, name => review.some(entry => entry.path === `${child.name}[${index}].${name}`)));

  const checks = checkTotals(schema, data, children, review, lines);
  for (const check of checks) if (check.ok === false) add(check.equals, 'total-mismatch', `${check.equals} is ${check.actual}, but ${check.sum.join(' + ')} is ${check.expected}.`, String(check.actual));

  const title = lines.slice(0, 12).some(line => line.segments.some(({ text }) => /^\W*(?:[\p{L}\p{N}.,&-]+\s+){0,4}credit\s+(?:note|memo)\b|^\W*(?:(?:sales|customer|cash|tax)\s+)?refund\b/iu.test(text)));
  const total = schema.columns.find(column => isNumeric(column) && conceptOf([column.name, ...(column.aliases ?? [])], 'money') === 'total');
  if (title && total && typeof data[total.name] === 'number' && (data[total.name] as number) > 0) add(total.name, 'credit-sign', 'This is a credit note, but its total is printed as a positive amount.', String(data[total.name]));
  return { data, children, sources, review, checks };
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.0051;
const cents = (value: number): number => Math.round(value * 100) / 100;

/** Compares the totals. It reports a difference and changes nothing. */
function checkTotals(schema: TableSchema, data: OutputRow, children: CheckedRecord['children'], review: RecordReview[], lines: Line[]): TotalResult[] {
  /** Undefined if the value is in review. Null if the document does not have it. */
  const read = (name: string): number | null | undefined => {
    const [child, column] = name.split('.');
    if (!column) return typeof data[name] === 'number' ? data[name] as number : review.some(entry => entry.path === name) ? undefined : null;
    const rows = children[child!] ?? [];
    if (review.some(entry => entry.path === child || (entry.path?.startsWith(`${child}[`) && entry.path.endsWith(`.${column}`) && entry.reason !== 'line-math'))) return undefined;
    const values = rows.map(row => row[column]).filter((value): value is number => typeof value === 'number');
    return values.length ? cents(values.reduce((sum, value) => sum + value, 0)) : null;
  };
  if (schema.checks) {
    return schema.checks.map(({ equals, sum }: TotalCheck) => {
      const parts = sum.map(name => { const value = read(name.replace(/^-/, '')); return value === undefined ? undefined : name.startsWith('-') ? -Math.abs(value ?? 0) : value ?? 0; });
      const actual = read(equals) ?? null;
      const expected = parts.includes(undefined) ? null : cents((parts as number[]).reduce((a, b) => a + b, 0));
      return { equals, sum, expected, actual, ok: expected === null || actual === null ? null : near(expected, actual) };
    });
  }
  const names: Record<string, string> = {};
  for (const column of schema.columns) {
    const concept = isNumeric(column) ? conceptOf([column.name, ...(column.aliases ?? [])], 'money') : null;
    if (concept) names[concept] ??= column.name;
  }
  let lineTotal: string | null = null;
  for (const child of schema.children ?? []) {
    const column = child.columns.find(item => isNumeric(item) && conceptOf([item.name, ...(item.aliases ?? [])], 'cell') === 'amount');
    if (column) lineTotal ??= `${child.name}.${column.name}`;
  }
  const value = (concept: string): number | null | undefined => names[concept] ? read(names[concept]!) : null;
  const results: TotalResult[] = [];
  const compare = (equals: string, options: { sum: string[]; expected: number }[] | null, actual: number | null | undefined): void => {
    const sum = options?.[0]?.sum ?? [];
    const hit = options?.find(option => actual !== null && actual !== undefined && near(option.expected, actual));
    results.push({ equals, sum: hit?.sum ?? sum, expected: options ? (hit ?? options[0]!).expected : null, actual: actual ?? null, ok: !options || actual === null || actual === undefined ? null : Boolean(hit) });
  };
  const items = lineTotal ? read(lineTotal) : null;
  const discount = value('discount');
  const less = Math.abs(discount ?? 0);
  const subtotal = value('subtotal');
  let discountInSubtotal: boolean | null = null;
  if (names.subtotal && lineTotal && subtotal !== null && items !== null) {
    const options = items === undefined || discount === undefined ? null : [{ sum: [lineTotal], expected: items }, ...(less ? [{ sum: [lineTotal, `-${names.discount}`], expected: cents(items - less) }] : [])];
    compare(names.subtotal, options, subtotal);
    if (options && typeof subtotal === 'number' && less) discountInSubtotal = near(subtotal, items! - less) ? true : near(subtotal, items!) ? false : null;
  }
  const base = subtotal ?? items;
  const total = value('total');
  if (names.total && base !== null) {
    const extra = ['tax', 'shipping', 'tip', 'fee'].filter(concept => names[concept]).map(concept => ({ concept, name: names[concept]!, amount: value(concept) }));
    const baseName = typeof subtotal === 'number' || subtotal === undefined ? names.subtotal! : lineTotal!;
    let options: { sum: string[]; expected: number }[] | null = null;
    if (base !== undefined && discount !== undefined && extra.every(item => item.amount !== undefined)) {
      const used = extra.filter(item => item.amount);
      const included = lines.some(line => labelIn(line.text, 'money')?.concept === 'tax-included');
      const build = (minus: boolean, tax: boolean) => {
        const parts = used.filter(item => tax || item.concept !== 'tax');
        return { sum: [baseName, ...(minus && less ? [`-${names.discount}`] : []), ...parts.map(item => item.name)], expected: cents(base! - (minus ? less : 0) + parts.reduce((sum, item) => sum + (item.amount as number), 0)) };
      };
      options = [];
      for (const minus of discountInSubtotal === null ? [true, false] : [!discountInSubtotal]) {
        if (!included) options.push(build(minus, true)); else options.push(build(minus, false));
        if (!less) break;
      }
    }
    compare(names.total, options, total);
  }
  if (names.balance && names.total && value('balance') !== null && total !== null) {
    const paid = value('paid');
    compare(names.balance, total === undefined || paid === undefined ? null : [{ sum: [names.total, ...(names.paid ? [`-${names.paid}`] : [])], expected: cents(total - Math.abs(paid ?? 0)) }], value('balance'));
  }
  return results;
}
