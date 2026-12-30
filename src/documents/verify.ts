// Checks each value that a model returned against the lines of the document, and then
// converts it. A value that fails is null in the data, and the review entry holds the candidate.
import { amountFlow, isBefore, near, type Step } from './flow.js';
import { coerce, ConversionError, parseDate } from '../ops.js';
import { normalizeName, similarity } from '../names.js';
import type { ChildSchema, DateOrder, OutputRow, OutputValue, SchemaColumn, TableSchema, TotalCheck } from '../types.js';
import { CURRENCIES, TRANSPORT, amountsIn, cellsAt, codeSpots, conceptOf, creditWord, dateLabel, datesIn, decimalMark, declaredCurrencies, hasWords, isSummary, isWhole, headsBlock, isSlipTitle, joinMarks, joinedDate, labelAt, labelFor, labelIn, namedDate, notSale, onSlip, otherAmount, plainNumber, possibleDate, qualifier, readAmounts, sameDay, spots, strangeDate, unknownWord, withoutCurrency, wordsBehind, type Amount, type Header, type Kind, type Spot } from './labels.js';
import type { Line, Page } from './pages.js';
import { COMPANY_SUFFIX, DOCUMENT_TITLE, ENDS_AS_COMPANY, OWNER, VENDOR_INTRO, greeted, hasOwnLabel, isAddress, isExtra, isFilledField, isGreeting, isIntro, isRegistration, isPlace, isAddressBehind, isCustomerHeading, isReturnAddress, isSenderLine, isStreet, isRivalName, isScrap, isSlogan, letters, notName, sameBrand, withoutIntro } from './parties.js';
import { distance, hasExtraLetter, hasThinSlash, hasUnknownLetters, isMisreadOnce, looksSame } from './lookalike.js';
import { tableHeader } from './table-header.js';
import { CONTACT, OTHER_BOX } from './tidy.js';
import { conceptOfName } from './label-names.js';
import { checkPart, pairsOf } from './parts.js';
import { checkTotal, rankTotals } from './totals.js';
import { TOP, depthOf, leadOf, rankNames } from './vendors.js';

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
/** The message for each value of a row that no line of the document shows. */
export const NO_LINE = 'The line of this item was not found in the document.';
export interface CitedRow { line: number | null; lastLine: number | null; page: number | null; cells: Record<string, string | null> }
/** Several answers for one field come from the parts of a long record. */
export interface RawRecord {
  fields: Record<string, Cited[]>;
  children: Record<string, CitedRow[]>;
  /** The fields for which independent readings of the picture gave the same value. They need no label. */
  agreed?: ReadonlySet<string>;
}

export interface CheckedRecord {
  data: OutputRow;
  children: Record<string, OutputRow[]>;
  sources: Record<string, ValueSource>;
  review: RecordReview[];
  checks: TotalResult[];
}

interface Stamp { place: Place; day: string; label: string | null; time: boolean; other: boolean; event: boolean }
/** The time of day. */
const TIME = /(?<!\d)(?:[01]?\d|2[0-3])(?:[:h][0-5]\d(?!\d|[.,]\d)|\.[0-5]\d\s*(?:uhr|[ap]\.?m))/i;
/** Words of a payment at a counter. */
const RECEIPT = /(?<!\p{L})(?:cash|change|visa|master\s?card|amex|debit|tender\w*|eftpos|card|receipt|table|server|cashier|tips?|check|ticket|recibo|troco|multibanco|dinheiro|efectivo|tarjeta|ticket|bon|kassenbon|quittung|bilhete|park\w*|estacion\w*|parcheggio|tunai|kembali\w*|wechselgeld|r[uü]ckgeld|wisselgeld|scontrino|contanti)(?!\p{L})/iu;

/** An amount that a page takes over from the page before it, or hands on to the next one. */
const CARRIED = /(?<!\p{L})(?:[bc]\s?[/.]?\s?f(?:wd)?|(?:brought|carried)\s+(?:forward|fwd|over|down)|(?:previous|prior)\s+pages?|page\s+(?:sub-?\s?)?total)(?!\p{L})/iu;
/** "Returned checks incur a $35.00 fee." is a rule of the vendor. Its amount belongs to no invoice. */
const FEE_RULE = /(?<!\p{L})(?:fees?|charge[ds]?|penalt(?:y|ies)|minimum|(?:orders?|purchases?)\s+(?:over|under|above|below))(?!\p{L})/iu;
function isFeeSentence({ segments }: Line): boolean {
  if (segments.length !== 1 || !FEE_RULE.test(segments[0]!.text)) return false;
  const text = segments[0]!.text, [amount, ...others] = amountsIn(text);
  if (!amount || others.length || (text.match(/\p{L}{2,}/gu) ?? []).length < 4) return false;
  // Behind the amount of a charge on this invoice there are no more words.
  return /\p{L}{2,}|^\s*\.\s*$/u.test(text.slice(amount.start + amount.text.length)) && !/\b(?:totals?|pay|payable|amount|balance|(?<!past\s)due)\b/i.test(text);
}
const FROM_OTHER_PAGES = /(?<!\p{L})(?:[bc]\s?[/.]\s?f(?:wd)?|(?:brought|carried)\s+(?:forward|fwd|over|down))(?!\p{L})/iu;
/** Words in front of a date that say when to pay: "Remit By", "Payment Required By", "Payment Deadline". "Paid by" says who paid. */
const PAY_UNTIL = /(?<!\p{L})(?:(?:pay|payable|payment|remit|remittance|settle|be\s+(?:paid|settled)|due|net)\b[^\d:]{0,24}\b(?:by|before|until|no\s+later\s+than|deadline)|last\s+da(?:y|te)\s+(?:to\s+pay|for\s+payment))\W*$/iu;
/** Words of a sum without the tax and the shipping: "Net Invoice Total", "Value of Goods". "Net Payable" is the amount to pay. */
const ITEMS_ONLY = /(?<!\p{L})(?:nett?|sub|taxable|goods|merchandise|items?|lines?|products?|services?|materials?|before\s+\p{L}+|excl\p{L}*|without\s+\p{L}+)(?!\p{L})(?!.*\b(?:pay\w*|due|owing|remit)\b)/iu;

/** True for words that can be the name at the top of an address. */
const isBlockName = (words: string): boolean => (words.match(/\p{L}/gu)?.length ?? 0) > 2 && words.length < 100 && !isPlace(words) && !isReturnAddress(words) && !isSlogan(words) && notName(words) === null && !labelIn(words, 'party') && !(['code', 'date', 'money'] as const).some(kind => conceptOfName(words, kind)) && !amountsIn(words).some(amount => amount.money);
/** A name at the top of a page with its address below, and the number of lines below it with a telephone number, a web address or a tax number. */
interface Block { index: number; segment: number; end: number; contacts: number; heading?: { index: number; segment: number } }
/** A line with nothing but a postal code. */
const POSTCODE = /^\W*(?:[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}|[A-Z]\d[A-Z]\s?\d[A-Z]\d|\d{5}(?:-\d{4})?)\W*$/;
/** "Customer No" and "Client ID" are longer than "Customer", so they are the label of a number. */
const isNumberLabel = (text: string): boolean => (labelIn(text, 'code')?.end ?? 0) > (labelIn(text, 'party')?.end ?? 0);
/** "Bill To:" and "Customer". "Customer No 114" is the label of a number. */
const isCustomerLabel = (text: string): boolean => text.length < 100 && labelIn(text, 'party')?.concept === 'customer' && !isNumberLabel(text) && !/:\s*[\p{L}-]*\d[\p{L}\d/-]*\W*$/u.test(text);

const ACCEPTS: Record<string, string[]> = {
  total: ['total', 'due'], due: ['due', 'balance', 'total'], balance: ['balance', 'due'], tax: ['tax', 'tax-included'],
  issue: ['issue', 'date'], date: ['date', 'issue', 'order', 'paid'],
  customer: ['customer', 'contact'], vendor: ['vendor'],
  invoice: ['invoice', 'document'], quote: ['quote', 'document'], receipt: ['receipt', 'document', 'invoice'], document: ['document', 'invoice', 'quote', 'receipt']
};
const accepts = (concept: string): string[] => ACCEPTS[concept] ?? [concept];
/** Other labels that show that a missing field is printed. */
/** "Ltd", "Pty Ltd" and "Co., Inc." alone on a line. */
const ONLY_SUFFIX = new RegExp(`^(?:${COMPANY_SUFFIX.source.slice(1)}\\.?)+\\W*$`, 'i');
const MISREAD_SUFFIX = ['ltd', 'inc', 'llc', 'llp', 'plc', 'corp', 'gmbh', 'sarl', 'limited', 'pty ltd'].map(letters);
/** A note that an order system prints between the items. */
const NOTE = /(?:^|\s)\*{2,}[^*]+\*+|(?:^|\s)(?:(?:attn|attention)\b\W|(?:deliver (?:to|by|before|after)|call (?:before|on|upon|when|ahead)|ring (?:before|on)|hold for|do not|no substitut\w*|ship complete|please)\b)[^*]*$/i;
/** "Sales Rep", "Prepared by": the label of a person, who is no party of the invoice. */
const PERSON = /\b(?:rep|representative|sales\s*(?:person|man|woman)|agent|clerk|cashier|engineer|technician|manager|driver|contact|attn|attention|by)\W*$/i;
/** Words of payment terms. */
const TERMS = /%|\b(?:net\w*|days?|tage|jours|d[ií]as|giorni|dagen|weeks?|months?|eom|mfi|c\.?o\.?d|cwo|cia|cash|due|upon|receipt|immediate\w*|prepa\w+|advance|card|cards|credit|cheque|check|transfer|pay\w*|paid|invoice|delivery|deposit|discount|terms?|comptant|contado|vista|sofort\w*)\b/i;
/** "Hire started 5 May 2026." behind "14 days from invoice date." is another sentence, and it says nothing about the terms. */
const isNextSentence = (rest: string): boolean => /^\W*\s\p{Lu}\p{Ll}/u.test(rest) && !TERMS.test(rest) && !/\b(?:unless|except|subject|if|or|and|after|before|from|otherwise|interest|late|fee)\b/i.test(rest);
/** The header of the quantity that the customer pays for, beside the quantity that was ordered. */
const BILLED = /\b(?:ship\w*|shpd?|deliver\w*|supplied|dispatched|billed|invoiced)\b/i;
/** The header of the sum of the items in a row of sums. */
const NET_HEADER = /^\W*(?:total\s+)?(?:nett?|taxable|goods)(?:\s+(?:amount|value|total|sum))?\W*$/i;
const MISSED: Record<string, string[]> = { tax: ['tax-included'], total: ['due'], subtotal: [], shipping: [], discount: [], tip: [] };
const TOTALS = new Set(['subtotal', 'total', 'tax', 'tax-included', 'due', 'balance', 'shipping', 'tip', 'paid', 'change', 'tendered', 'previous']);
/** Names of time zones that are not the label of a number on a receipt. */
const ZONE = /^(?:UTC|UT|GMT|MSK|MSD|WIB|WITA|WIT|THA|[ECMP]T|(?:[ECMPAHIJKYNB]|AK|HA|MS|NZ|AE|AC|AW|SA|WA|CH|PK|HK|SG|IR|ND)[SD]T|(?:C|W|E)E?S?T|(?:[WCE]A|SG|HK|PK|PH|IC|MY|BR|CL|CO|PE|VE|AR|NP)T)$/;

/** "Tax Invoice No", "GST Reg. No." and "Delivery Note" have no amount. */
const NO_AMOUNT = /\b(?:tax|vat|gst|hst|pst|qst)\s+(?:invoice|receipt|bill|no|number|id|reg\w*|point|date|code)\b|\b(?:ship\w*|deliver\w*|freight|courier|carriage|dispatch)\s+(?:notes?|date|day|time|no|number|ref\w*|address|method|terms?|to|via|by|ticket|slip|docket|order|advice|instructions?|invoice|receipt|statement|confirmation)\b/i;
/** Words of a sentence such as "Please pay this invoice within 10 days". */
const PAYING = new Set(['please', 'kindly', 'pay', 'payment', 'payments', 'payable', 'due', 'is', 'are', 'this', 'the', 'your', 'invoice', 'bill', 'account', 'amount', 'balance', 'total', 'in', 'full', 'settle']);
/** The first word of a phrase that makes another amount out of a total, such as "per month" and "excl. tax". */
const CHANGES_TOTAL = /^\W*(?:[-+]|(?:per|each|every|excl?\w*|before|without|not|un\w+|past|overdue|plus|less|minus|part\w*|deposit|month\w*|week\w*|year\w*|annual\w*|[ymq]td)\b)/i;
const PAY_TO = /\b(?:payable|paid|payments?|pay|remit\w*|cheques?|checks?)\b.{0,20}\bto\b/i;
/** What a form prints in the cell behind a total. */
const HARMLESS_NEXT = /\b(?:signatures?|received\s+by|e\s?&\s?oe?|unpaid|overdue|past\s+due|credit\s+terms?|not\s+an?\s+(?:tax\s+)?(?:invoice|receipt))(?!\p{L})/giu;
/** "E.S.T." without its dots. "p.m." stays. */
const joinLetters = (text: string): string => text.replace(/\b[A-Z](?:\.[A-Z]){1,4}\b\.?/g, letters => /^[AP]\.M/.test(letters) ? letters : letters.replace(/\./g, ''));
const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** Words inside a name that begin with a small letter. */
const PARTICLE = /^(?:a|an|and|as|at|by|da|das|de|dei|del|della|den|der|des|di|do|dos|du|e|el|en|et|for|i|im|in|la|las|le|les|los|of|on|op|og|och|the|to|und|van|vom|von|y|zu|zum|zur)$/;
/** "Hotel Zonneh oek" for the printed "Hotel Zonnehoek": the model saw a space inside a word. */
function withoutSplitWords(value: string, printed: string): string {
  const own = new Set(printed.split(/\s+/));
  return value.split(' ').reduce((text, word) => { const last = /\S*$/.exec(text)![0]; return `${text}${/^\p{Ll}{2,}$/u.test(word) && !PARTICLE.test(word) && !own.has(word) && own.has(last + word) ? '' : ' '}${word}`; });
}
const isNumeric = (column: SchemaColumn): boolean => column.type === 'number' || column.type === 'integer';
const isDate = (column: SchemaColumn): boolean => column.type === 'date' || column.type === 'datetime';

/** How many more signs than all others a name at the top needs to pass without a label, and how many fewer send it to a person. */
const CLEAR = 3, WEAK = -8;
/** `proven` if quantity times price is the amount and the forms of the numbers show which one is which, and `fits` if they do not. */
type Proof = 'none' | 'fits' | 'differs' | 'proven';
/** "7.5" hours between amounts such as "494,00". The arithmetic of the row must show that this is the quantity. */
const plainQuantity = (number: string): string | null => /^\d{1,4}[.,]\d{1,2}$/.test(number) ? number.replace(',', '.') : null;
/** True if a value stands in the column that the proven rows show for this concept. */
type Shown = (place: Place, concept: 'quantity' | 'price') => boolean;
const NUMERIC_CELLS = ['quantity', 'price', 'amount'];
/** The words of a label for the order number of the customer. "Order No" alone can be the number of the vendor. */
const PURCHASE = /(?<!\p{L})(?:p\s?[./]?\s?o(?!\p{L})|purchase|customer|client|your|buyer)/iu;
/** A cell, or the part of it that holds the value. */
interface CellPart { index: number; segment: number; start?: number; end?: number }
interface Place { index: number; segment: number; start: number; end: number; /** A name over several lines. */ joined?: { text: string; cells: Array<{ index: number; segment: number }> } }

/** The day of a printed date, as 2026-03-31. It fails if the date can have two meanings. */
/** "89" with the assumed century 2000 is 1989 and not 2089. A person has to say it. */
function fullYear(digits: string, assume: Assume, printed: string): number {
  const year = assume.century! + Number(digits);
  if (year > new Date().getUTCFullYear() + 50) throw new ConversionError(`The year can be ${year - 100} or ${year}`, printed);
  return year;
}
export function dayOf(printed: string, assume: Assume, order = assume.dateOrder): string {
  const named = namedDate(printed);
  if (named) {
    if (named.year.length === 2 && assume.century === undefined) throw new ConversionError('The year has two digits. Set assume.century', printed);
    const year = named.year.length === 2 ? fullYear(named.year, assume, printed) : Number(named.year);
    return parseDate(`${year}-${named.month}-${named.day}`)!;
  }
  const text = joinedDate(printed);
  const short = /^(\d{1,2}[/.-]\d{1,2}[/.-])(\d{2})$/.exec(text);
  if (short) {
    // "26-03-04" can start with the year, so only the caller can say its order. For "8/2/26", another date of the document can show it.
    const own = assume.dateOrder ?? (text.includes('/') ? order : undefined);
    if (!own || assume.century === undefined) throw new ConversionError('The year has two digits. Set assume.dateOrder and assume.century', text);
    return parseDate(`${short[1]}${fullYear(short[2]!, assume, printed)}`, { order: own })!;
  }
  return parseDate(text, { order })!;
}
const bareCode = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const DOLLARS = /^(?:USD|CAD|AUD|NZD|SGD|HKD|TWD)$/;
/** The words of a line such as "All amounts are in Australian dollars (AUD)" or "Amount due (CAD)". */
const DECLARES = /\b(?:(?:a[li1]+|the)(?:amounts?|prices?|values?|figures|totals?|charges?|rates?|sums?)|a[li1]+|the|our|your|this|on|of|invoices?|invoiced|billed|amounts?|prices?|priced|values?|figures|(?:sub-?\s?)?totals?|charges?|rates?|sums?|are|is|in|as|shown|stated|quoted|given|expressed|listed|calculated|currency|code|unless|otherwise|noted|due|payable|net|gross|grand|unit|line|ext(?:ended)?|balance|to|pay|excl?(?:uding)?|incl?(?:uding)?|tax(?:es)?|gst|hst|pst|qst|vat|(?:us|u\.s\.|american|canadian|australian|new\s+zealand|singapore|hong\s+kong|taiwan)|dollars?|funds)\b/gi;
/**
 * The dollar that the document names for "$", such as AUD in "All amounts in AUD". Null if it names none or two, if the words speak
 * of something else ("Canadian customers: prices in CAD on request"), or if this dollar has amounts of its own, as in "CAD 61.20".
 */
function namedDollar(lines: Line[]): string | null {
  const named = new Set<string>(), used = new Set<string>();
  for (const [index, { segments }] of lines.entries()) {
    for (const { text } of segments) for (const { symbol } of amountsIn(text)) if (symbol && symbol !== '$') used.add(symbol.toUpperCase());
    for (const code of declaredCurrencies(lines, index)) if (DOLLARS.test(code) && segments.some(({ text }) => (text.toUpperCase().includes(code) || /\bdollars?\b/i.test(text)) && !/\p{L}/u.test(text.replace(new RegExp(`\\b${code}\\b`, 'gi'), ' ').replace(DECLARES, ' ')))) named.add(code);
  }
  const [code] = named;
  return named.size === 1 && ![...used].some(symbol => DOLLARS.test(symbol) || symbol.endsWith('$')) ? code! : null;
}


export function checkRecord(schema: TableSchema, raw: RawRecord, printedLines: Line[], pages: Page[], assume: Assume, number: string | null): CheckedRecord {
  return readAmounts(printedLines, () => checkLines(schema, raw, printedLines, pages, assume, number));
}

/**
 * "1,110.00 | 91.58 | $1,201.58" below "Net sales | Freight | Tax | Total": the model does not see that the box "Freight" is empty, so it can
 * give the tax as the freight. The box of a value shows its field. A value in the box of another field is moved to it, or left out.
 */
function byBoxes(schema: TableSchema, raw: RawRecord, lines: Line[]): RawRecord {
  const rows = lines.flatMap((line, index) => line.empty ? [{ line, index }] : []);
  if (!rows.length) return raw;
  const fields = { ...raw.fields };
  const key = (text: string, kind: Kind): string => kind === 'money' ? (amountsIn(text)[0]?.number ?? '').replace(/\D/g, '') : squash(text).toLowerCase().replace(/^#\s*/, '');
  const same = (a: string, b: string, kind: Kind): boolean => key(a, kind) !== '' && key(a, kind) === key(b, kind);
  const all = schema.columns.flatMap(({ name, aliases, type }) => { const names = [name, ...(aliases ?? [])]; return (type === 'number' || type === 'integer' ? ['money' as const] : type === 'date' ? ['date' as const] : ['code' as const]).flatMap(kind => { const concept = conceptOf(names, kind); return concept ? [{ name, kind, concept }] : []; }); });
  for (const { line, index } of rows) for (const { name, kind, concept } of all) {
    const own = line.empty!.some(at => labelIn(line.segments[at]!.text, kind)?.concept === concept);
    const value = (fields[name] ?? []).find(item => item.value)?.value;
    if (!own || !value) continue;
    const at = lines[index + 1]!.segments.findIndex(({ text }) => same(text, value, kind));
    // "R. Vogel" below "Salesperson" is not the order number of the empty box "Customer P.O.".
    const isOther = at >= 0 && line.segments.some(({ text, x0, x1 }) => OTHER_BOX.test(text) && x0 < lines[index + 1]!.segments[at]!.x1 && x1 > lines[index + 1]!.segments[at]!.x0);
    const other = at < 0 ? null : labelFor(lines, index + 1, at, 0, kind) ?? (isOther ? 'another' : null);
    if (!other || other === concept || lines.some((item, spot) => spot !== index + 1 && item.segments.some(({ text }, segment) => same(text, value, kind) && labelFor(lines, spot, segment, 0, kind) === concept))) continue;
    const target = all.find(item => item.kind === kind && item.concept === other);
    if (target && !(fields[target.name] ?? []).some(item => item.value)) fields[target.name] = fields[name]!;
    fields[name] = [];
  }
  return { ...raw, fields };
}

function checkLines(schema: TableSchema, answers: RawRecord, printedLines: Line[], pages: Page[], assume: Assume, number: string | null): CheckedRecord {
  const lines = printedLines.map(joinMarks), raw = byBoxes(schema, answers, lines);
  const review: RecordReview[] = [];
  const data: OutputRow = {};
  const children: CheckedRecord['children'] = {};
  const sources: CheckedRecord['sources'] = {};
  const add = (path: string | null, reason: ReviewReason, message: string, candidate?: string | null): void => {
    review.push({ path, reason, message, ...(candidate ? { candidate: candidate.slice(0, 300) } : {}) });
  };
  const readable = (page: number): boolean => { const found = pages.find(item => item.page === page); return !found?.images || (!found.incomplete && lines.some(line => line.page === page)); };
  const mark = decimalMark(lines);
  const fromImage = lines.some(line => line.fromImage);
  const indexOf = new Map(lines.map((line, index) => [line.id, index]));
  const cited = new Map<string, string[]>(); // the place of a printed value, with the fields that use it
  const usedLines = new Set<number>();
  /** The amounts of the items, by the first line of each. */
  const rowAmounts = new Map<number, number>();
  const usedAmounts = new Set<string>();
  const concepts = new Map<SchemaColumn, string | null>(); // what each column of the items is for
  const emptyBoxes = new Set<RecordReview>(); // the review entries for labels of boxes without an amount
  const unusedAmounts = new Map<RecordReview, number>(); // the review entries for amounts below the items, with their lines

  const headers = new Map<number, Header[]>();
  lines.forEach((line, index) => { const header = tableHeader(line); if (header && !isSummary(lines, index)) headers.set(index, withNamesAbove(header, index)); });
  /** "Qty | Qty | Unit | Extended" above "U/M | Item | Description" above "ordered | shipped | price | price": one header on three lines. A name that has no name below it belongs to the last line. */
  function withNamesAbove(header: Header[], index: number): Header[] {
    if (header.some(cell => cell.concept === 'description')) return header;
    for (const at of [index - 1, index - 2]) {
      const line = lines[at];
      if (!line || line.page !== lines[index]!.page || line.segments.some(({ text }) => /\d/.test(text) || text.length > 30)) break;
      // OCR can join narrow names: "Qty UM Item" is three columns, and the last two have no name below them.
      const free = (tableHeader(line) ?? line.segments.map(({ text, x0, x1 }) => ({ concept: labelIn(text, 'cell')?.concept ?? 'unknown', x0, x1 }))).filter(cell => !header.some(({ x0, x1 }) => x0 < cell.x1 && x1 > cell.x0));
      if (free.some(cell => cell.concept === 'description')) return [...header, ...free].sort((a, b) => a.x0 - b.x0);
    }
    return header;
  }
  let nearest = -1;
  const above = lines.map((_, index) => { const at = nearest; if (headers.has(index)) nearest = index; return at; });
  const headerAbove = (index: number): Header[] | undefined => { const at = above[index] ?? -1; return at >= 0 && index - at <= 80 ? headers.get(at) : undefined; };

  // Dates that can have only one order settle the others. Only a labeled date or the date at the top counts, because "21-06-2024" can be a part number.
  const orders = new Set<DateOrder>();
  for (const [index, line] of lines.entries()) for (const [segment, { text }] of line.segments.entries()) for (const date of datesIn(text)) {
    const match = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})$/.exec(date.text);
    // "38-10-25" and "31-02-2026" are part numbers.
    if (!match) continue;
    const isShort = match[4]!.length === 2, year = isShort ? (assume.century ?? NaN) + +match[4]! : +match[4]!;
    if (!(year >= 1900 && year <= 2100) || (isShort && match[2] !== '/')) continue;
    const header = headerAbove(index);
    const label = text.slice(0, date.start).trim() || (header ? '' : line.segments[segment - 1]?.text) || '';
    if (/\b(?:sku|part|p\/n|item|model|serial|s\/n|lot|batch|product|catalog|code|ref\w*)\b[^\p{L}]*(?:(?:no|number|nr|id|code)\b)?[^\p{L}\p{N}]*$|#\W*$/iu.test(label)) continue;
    // "03/18/2026" that stands alone at the top of a document is its date.
    const { x0, x1 } = line.segments[segment]!;
    const top = !header && segment === 0 && match[2] === '/' && text.trim() === date.text && !(lines[index - 1]?.page === line.page && lines[index - 1]!.segments.some(item => item.x0 < x1 && item.x1 > x0));
    if (!top && !labelFor(lines, index, segment, date.start, 'date') && !(header && columnAt({ index, segment }, header) === 'date')) continue;
    const [first, second] = [+match[1]!, +match[3]!];
    const exists = (month: number, day: number): boolean => month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
    // "26/03/04" can start with the year. "8/31/26" cannot, because no month is 31.
    if (first > 12 && !isShort && exists(second, first)) orders.add('DMY');
    if (second > 12 && exists(first, second)) orders.add('MDY');
  }
  const order = assume.dateOrder ?? (orders.size === 1 ? [...orders][0] : undefined);

  let days: { named: Set<string>; digits: Set<string> } | undefined;
  /** "6/4/2024" has two meanings. A date with the name of a month, or "04/06/2024" on the same receipt, can show that the order is not the assumed one. */
  const convertDate = (text: string): string => {
    const day = dayOf(text, assume, order), parts = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(joinedDate(text))?.slice(1).map(Number);
    if (!parts || parts[0]! > 12 || parts[1]! > 12 || parts[0] === parts[1]) return day;
    if (!days) {
      days = { named: new Set(), digits: new Set() };
      // "Date 06/05/2026" and "Due 05/06/2026" are two days, and both are answers.
      const answered = new Set(schema.columns.filter(isDate).flatMap(({ name }) => (raw.fields[name] ?? []).map(({ value }) => value?.trim())));
      for (const line of lines) for (const date of datesIn(line.text)) if (!answered.has(date.text.trim())) {
        const digits = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(joinedDate(date.text));
        if (digits) days.digits.add(digits.slice(1).map((part, at) => Number(part) % (at === 2 ? 100 : 1000)).join('/'));
        else try { days.named.add(dayOf(date.text, assume, order)); } catch { /* it does not help */ }
      }
    }
    const swapped = `${day.slice(0, 5)}${day.slice(8, 10)}-${day.slice(5, 7)}`;
    if (!days.named.has(day) && (days.named.has(swapped) || days.digits.has(`${parts[1]}/${parts[0]}/${parts[2]! % 100}`))) throw new ConversionError('Another date of the document has the other order of day and month', text);
    return day;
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
    // "45.00 | -USD 5.00": the sign in the next column has its own number.
    if (/^\s{2,}[-−–(]\s?(?:\p{Sc}|[A-Z]{2,3}\p{Sc}?)\s?\d/u.test(after)) after = '';
    // A dash at the start of the next column, unless it is the sign of another number, as in "-$5.00".
    if (/^\s{2,}[-−–](?!\s?\d)/.test(withoutCurrency(after))) return true;
    [before, after] = [withoutCurrency(before.slice(last)).trimEnd(), withoutCurrency(after.slice(0, next)).trimStart()];
    // Brackets can be in two columns, as in "(- | 45.00)". In "(incl. 6% VAT 7.50)" they are around words.
    const words = /\([^)]*\p{L}{2,}[^)]*$/u, around = words.test(before) || words.test(segments[segment]!.text.slice(Math.max(0, amount.start - 80), amount.start));
    if (/\)$/.test(amount.text) && !around) return true;
    // "(45.00 kr)" is negative. "(45.00 each)" and "(45.00 incl. VAT)" are not.
    const inside = /^[^)]*(?=\))/.exec(after)?.[0];
    if (/^\(/.test(amount.text) && !/\)$/.test(amount.text) && (inside === undefined || !/\p{L}{4,}|\b(?:ea|per|pcs?|hrs?|lbs?|kg|oz|ft|mo|yr|day|net|tax|vat|gst|hst|inc)\b/iu.test(inside))) return true;
    if (/^\)/.test(after) && !around) return true;
    return /(?:^|[\s(])[-−–(]\s*(?:\p{L}{1,3}\.?)?$|\bcr\W*$|\bcredit\W*$/iu.test(before) || /^[-−–]\W*(?:$|\s{2})|\bcr\b/i.test(after) || /^\W*credit\b(?!\s*(?:cards?|terms?|sales?|purchases?)\b)/i.test(after);
  };
  /** What stands next to a total and can change its meaning, such as "credit" or "per month". The words are not in a list of harmless words. */
  const unclearWords = ({ index, segment, start, end }: Place, concept: string | null, negative: boolean, proof?: { certain: boolean }): string | null => {
    const line = lines[index]!;
    const own = line.segments[segment]!.text;
    const [before, after] = [own.slice(0, start), own.slice(end)];
    const label = labelAt(outside, index, segment, start, 'money');
    // A credit mark behind another amount belongs to that amount.
    const others = (text: string): string => text.replace(/(\d[.,]\d{2})\s*\(?\s*(?:cr|credit)\b/gi, '$1');
    const front = others([...line.segments.slice(0, segment).map(item => item.text), before].join('  ')).replace(/\bcredits?\b[^\d]{0,20}\d[\d.,]*[.,]\d{2}/gi, ' ');
    const back = [after, ...line.segments.slice(segment + 1).map(item => item.text)].join('  ');
    const alone = [index - 1, index + 1, (label?.index ?? index) - 1].flatMap(at => lines[at]?.page === line.page ? lines[at]!.segments.filter(({ text }, cell) => !(at === index + 1 && /^\W*credit\W*$/i.test(text) && amountsIn(lines[at]!.segments[cell + 1]?.text ?? '').some(item => item.number === amountsIn(own).find(other => other.start === start)?.number))) : []).find(({ text }) => /^\W*(?:cr|credit|refund(?:ed)?|void)\W*$/i.test(text));
    // The total of a credit note that is printed with its sign is clear.
    const named = concept === 'paid' && /\bpayments?\s*(?:[/&+]|and|or)\s*credits?\b/i.test(label?.text ?? '');
    const credit = negative || named ? null : creditWord(front) ?? creditWord(others(back)) ?? creditWord(label && label.index !== index ? label.text : '') ?? alone?.text ?? null;
    if (credit) return credit;
    const next = line.segments[segment + 1]?.text ?? '';
    const behind = after.slice(0, amountsIn(after)[0]?.start ?? after.length);
    const shortNext = !/[\p{L}\p{N}]/u.test(after) && !amountsIn(next).some(amount => amount.money) && next.split(/\s+/).length <= 5 ? next : '';
    const below = [...new Set([...cellsAt(lines, index + 1, line.segments[segment]!, line.page), ...(label?.index === index ? cellsAt(lines, index + 1, line.segments[label.segment]!, line.page) : [])])];
    const under = lines[index + 1] && !headers.has(index + 1) && !amountsIn(lines[index + 1]!.text).some(amount => amount.money && !/^\W*[+]/.test(below[0] ?? '')) ? below : [];
    if (!['total', 'due', 'balance', 'subtotal'].includes(concept ?? '')) {
      return otherAmount(label ? `${label.lead.trim().split(/\s+/).slice(-3).join(' ')}  ${label.rest}` : before) ?? otherAmount(behind, true) ?? [shortNext, ...under].filter(text => !/\d/.test(text) && text.split(/\s+/).length <= 3).map(text => otherAmount(text, true)).find(Boolean) ?? null;
    }
    // In the cells of the label and the amount, each word must be known. In the cells next to them, only a few words count.
    // "Net to pay" and "Balance payable" are the final amount.
    const lead = label?.concept === 'rounding' ? label.lead.replace(/\bafter\W*$/i, ' ') : label?.concept === 'due' ? label.lead.replace(/\b(?:net|balance)\s*$/i, ' ') : label?.lead;
    const around = label ? `${lead}  ${label.rest}` : before;
    const cell = label ? lines[label.index]!.segments[label.segment]! : null;
    const left = label && label.index === index && !label.lead.trim() ? lines[index]!.segments[label.segment - 1]?.text ?? '' : '';
    const heading = cell && lines[label!.index - 1] && !/\d/.test(lines[label!.index - 1]!.text) && !headers.has(label!.index - 1) ? cellsAt(lines, label!.index - 1, cell, line.page) : [];
    // A dash behind a label above the amount can be its sign.
    if (label && ((label.index !== index && /[-−–]\s*$/.test(label.text)) || /\(\s*[-−–]\s*\)/.test(`${left} ${label.text}`))) return '-';
    // OCR reads the table, the hand or the shadow beside a receipt as words of one to three letters.
    const read = (text: string): string => line.fromImage && !proof ? text.replace(/(?<![\p{L}\p{N}])[ilIjt](?![\p{L}\p{N}])/gu, ' ') : proof && line.fromImage ? text.replace(/(?<![\p{L}\p{N}])\p{L}{1,3}(?![\p{L}\p{N}])/gu, word => qualifier(word) ?? creditWord(word) ?? CHANGES_TOTAL.exec(word) ? word : ' ') : text;
    return unknownWord(read(negative ? around.replace(/\bcredit\b/i, ' ') : around)) ?? unknownWord(read(wordsBehind(after)))
      ?? (!/\d/.test(shortNext) && shortNext.trim().split(/\s+/).length <= 3 && !(['money', 'date', 'code'] as const).some(kind => labelIn(shortNext, kind)) ? unknownWord(read(wordsBehind(shortNext.replace(HARMLESS_NEXT, ' ')))) : null)
      ?? (negative ? null : [left, ...(proof?.certain ? [] : heading), ...[shortNext, ...(proof?.certain ? [] : under)].filter(text => !/^\W*(?:past\s+due|overdue|unpaid)\W*$/i.test(text))].map(qualifier).find(Boolean) ?? null);
  };
  const convertAmount = (amount: Amount): string => {
    const plain = isWhole(amount) ? amount.number.replace(/\D/g, '') : plainNumber(amount.number, mark);
    if (plain === null) throw new ConversionError('The separator can mean a thousand or a decimal', amount.text);
    return amount.negative && Number(plain) !== 0 ? `-${plain}` : plain;
  };

  /** The printed date, with the printed time if the column has one. */
  function dateText(column: SchemaColumn, { index, segment, start }: Place, value: string): string {
    const { text } = lines[index]!.segments[segment]!;
    const date = datesIn(text).find(item => item.start === start)!;
    const iso = convertDate(date.text);
    if (column.type !== 'datetime') return iso;
    // "E.S.T." is EST. The zone can also stand alone on the next line.
    const below = lines[index + 1]?.page === lines[index]!.page ? cellsAt(lines, index + 1, lines[index]!.segments.at(-1)!, lines[index]!.page).map(joinLetters).find(item => /^\W*[A-Za-z]{2,5}\W*$/.test(item) && ZONE.test(item.replace(/[^A-Za-z]/g, '').toUpperCase())) : undefined;
    const rest = joinLetters([text.slice(date.end), ...lines[index]!.segments.slice(segment + 1).map(item => item.text), below?.toUpperCase() ?? ''].join('  '));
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

  /** OCR does not see each narrow space, so "1 248.00" is "1248.00" on a scan. */
  // The model writes "1'722.34" for the printed "1’722.34".
  const tight = (number: string): string => (fromImage ? number.replace(/\s/g, '') : number).replace(/[’‘`´]/g, "'");
  /** Every place where the value is printed as a complete token. */
  function find(value: string, kind: Kind, within: number[]): Place[] {
    const wanted = squash(value);
    const places: Place[] = [];
    if (!wanted) return places;
    for (const index of within) {
      const line = lines[index]!;
      line.segments.forEach(({ text }, segment) => {
        if (kind === 'money' || kind === 'date') {
          let [target, ...others] = kind === 'money' ? amountsIn(wanted) : datesIn(wanted);
          // "20180428" and "Jun22 18" are dates because of the time behind them, which the answer can leave out.
          if (!target && kind === 'date') target = { start: 0, end: wanted.length, text: wanted };
          if (!target || others.length) return;
          for (const item of kind === 'money' ? amountsIn(text) : datesIn(text)) {
            // OCR loses the space in "Jan 15, 2025".
            const same = kind === 'date' ? item.text.toLowerCase().replace(/\s+/g, '') === target.text.toLowerCase().replace(/\s+/g, '')
              : tight((item as Amount).number) === tight((target as Amount).number) && (item as Amount).negative === (target as Amount).negative;
            if (same) places.push({ index, segment, start: item.start, end: item.end });
          }
          return;
        }
        const [hay, needle] = kind === 'code' ? [text, wanted.replace(/^#\s*/, '')] : [text.toLowerCase(), wanted.toLowerCase()];
        for (let at = hay.indexOf(needle); needle && at >= 0; at = hay.indexOf(needle, at + 1)) {
          const [before, after] = [text.slice(0, at), text.slice(at + needle.length)];
          const joined = kind === 'code' ? /[\p{L}\p{N}][-/._]?$/u.test(before) || /^[-/._]?[\p{L}\p{N}]/u.test(after) : (/[\p{L}\p{N}]$/u.test(before) && !(kind === 'party' && VENDOR_INTRO.test(before))) || /^[\p{L}\p{N}]/u.test(after);
          if (!joined) places.push({ index, segment, start: at, end: at + needle.length });
        }
      });
    }
    // "Bill To: Orchard Foods Pty" above "Ltd", and the complete name at "Ship To".
    return kind !== 'party' ? places : places.length ? [...places, ...findName(wanted, within).filter(({ joined, index, segment }) => joined!.cells.length > 1 && !places.some(item => item.index === index && item.segment === segment))] : findName(wanted, within);
  }

  /** The cells that hold a name with other marks, such as "ALDER SDN. BHD." for "ALDER SDN BHD", or a name over two to four lines. */
  function findName(wanted: string, within: number[]): Place[] {
    const name = letters(wanted), places: Place[] = [];
    if (name.length < 5) return places;
    for (const index of within) lines[index]!.segments.forEach((cell, segment) => {
      const cells = [{ index, segment }];
      const label = labelIn(cell.text, 'party'), start = label && !/\p{L}/u.test(cell.text.slice(0, label.start)) && /^\s*:/.test(cell.text.slice(label.end)) ? cell.text.length - cell.text.slice(label.end).replace(/^[\s:]+/, '').length : /^\W*to\s*:\s*/i.exec(cell.text)?.[0].length ?? 0;
      let rest = name, last = cell, text = cell.text.slice(start);
      for (;;) {
        const key = letters(text);
        if (!key || !rest.startsWith(key)) return;
        rest = rest.slice(key.length);
        if (!rest) break;
        const below = index + cells.length, next = lines[below];
        const at = cells.length < 4 && next?.page === lines[index]!.page ? next.segments.findIndex(item => item.x0 < last.x1 && item.x1 > last.x0) : -1;
        if (at < 0 || (isAddress(next!.segments[at]!.text) && !/^\W*\(/.test(next!.segments[at]!.text))) return;
        cells.push({ index: below, segment: at });
        last = next!.segments[at]!;
        text = last.text;
      }
      places.push({ index, segment, start, end: cell.text.length, joined: { text: squash(cells.map((item, at) => lines[item.index]!.segments[item.segment]!.text.slice(at ? 0 : start)).join(' ')), cells } });
    });
    return places;
  }
  /**
   * The line below a name that belongs to it: "Ltd" below "Kestrel Plumbing Pty", "& Sons" below "J. Whitcombe", and "School" below
   * "Westbrook Primary" if the document prints the whole name in another place, or if the address starts only after it.
   */
  function restOfName({ index, segment, end, joined }: Place, value: string, loose: boolean): string | undefined {
    const last = joined?.cells.at(-1) ?? { index, segment }, own = lines[last.index]!.segments[last.segment]!, next = lines[last.index + 1];
    if ((!joined && /[\p{L}\p{N}]/u.test(own.text.slice(end))) || next?.page !== lines[last.index]!.page) return undefined;
    const below = next.segments.filter(({ x0, x1 }) => x0 < own.x1 && x1 > own.x0), text = below[0]?.text.trim() ?? '';
    if (below.length !== 1 || !/\p{L}{2}/u.test(text) || /\d|[:@]|www\./.test(text) || isAddress(text)) return undefined;
    // "Lud" is "Ltd" on a scan. "Cork" below the name of a shop is a town.
    if (ONLY_SUFFIX.test(text) || (loose && next.fromImage && MISREAD_SUFFIX.some(suffix => letters(text).length === suffix.length && distance(letters(text), suffix, 1) <= 1))) return text;
    // "Quill & Co" above "Solicitors"
    if (ENDS_AS_COMPANY.test(value) && !/&\s*co\.?$/i.test(value)) return undefined;
    if (/^(?:&|and\s|of\s|for\s)/.test(text) || /(?:&|\s(?:and|of|for|the))$/i.test(value)) return text;
    const whole = letters(value + text);
    // The name of a shop is often the short one.
    if (!loose) return undefined;
    if (lines.some(line => line.segments.some(cell => letters(cell.text).includes(whole)))) return text;
    if (notName(text) !== null || (['party', 'money', 'date', 'code'] as const).some(kind => labelIn(text, kind)) || text.split(/\s+/).length > 3 || !/^\p{Lu}/u.test(text) || /\s(?!(?:and|of|for|the|de|der|und|et|y)\s)\p{Ll}/u.test(text) || isStreet(text) || /\b(?:airport|mall|terminal|shopping\s+cent(?:er|re))$/i.test(text)) return undefined;
    // "Attn: Rosa Delgado" can stand between the name and its address.
    const at = last.index + 2, person = lines[at]?.segments.some(cell => cell.x0 < own.x1 && cell.x1 > own.x0 && (/^\W*c\/o\b/i.test(cell.text) || labelIn(cell.text, 'party')?.concept === 'contact'));
    const after = lines[person ? at + 1 : at];
    return after?.page === next.page && after.segments.some(cell => cell.x0 < own.x1 && cell.x1 > own.x0 && isPlace(cell.text)) ? text : undefined;
  }
  const sourceOf = ({ index }: Place): ValueSource => ({ page: lines[index]!.page, line: lines[index]!.id, text: squash((lines[index]!.renamed ?? []).reduceRight((text, [now, printed]) => text.replace(now, () => printed), lines[index]!.text)) });
  const cite = (place: Place, path: string): void => {
    const key = `${place.index}:${place.segment}:${place.start}`;
    cited.set(key, [...cited.get(key) ?? [], path]);
  };
  const all = lines.map((_, index) => index);
  const symbols = new Set<string>();
  /** Adds the signs of the lines, without the sentences about fees if other lines have amounts with a sign. */
  const addSymbols = (sentences: boolean): void => lines.forEach((line, index) => {
    if (isFeeSentence(line) !== sentences) return;
    // "£80819 | Oil filter | 17.68 | 212.16" on a scan is the item "E80819", because the amounts of the row have no sign.
    // The same for the number of the document: "£83120" for "883120".
    const isCode = (text: string): boolean => Boolean(line.fromImage) && /^\W*\p{Sc}\d{4,}\W*$/u.test(text) && (number?.slice(1) === text.replace(/\D/g, '') || line.segments.some(cell => cell.text !== text && !/\p{Sc}/u.test(cell.text) && amountsIn(cell.text).some(({ money }) => money)));
    for (const { text } of line.segments) if (!isCode(text)) for (const { symbol } of amountsIn(text)) if (symbol && symbol !== '¢') symbols.add(symbol.toUpperCase());
    for (const code of declaredCurrencies(lines, index)) symbols.add(code);
  });
  addSymbols(false);
  if (!symbols.size) addSymbols(true);
  const ownDollar = namedDollar(lines);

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
    // The model can cite the first line of a long description only. The words of the next line show that it belongs to it.
    const described = child.columns.find(item => cellConcept(item) === 'description');
    if (described) spans.forEach((span, index) => {
      const text = normalizeName(rows[index]!.cells[described.name] ?? '');
      if (!span || !text) return;
      const limit = spans.slice(index + 1).find(Boolean)?.start ?? lines.length;
      for (let next = lines[span.end + 1]; next && span.end + 1 < limit && next.page === lines[span.end]!.page && next.segments.length === 1; next = lines[span.end + 1]) {
        const rest = normalizeName(next.text);
        if (!rest || !` ${text} `.includes(` ${rest} `) || normalizeName(lines[span.end]!.text).includes(rest) || headers.has(span.end + 1)) break;
        span.end += 1;
      }
    });
    const mixed = spans.map((span, index) => Boolean(span) && spans.some((other, at) => at !== index && other && other.start <= span!.end && other.end >= span!.start));
    const disordered = spans.map((span, index) => Boolean(span) && spans.slice(0, index).some(other => other && other.start > span!.start));

    const proofs = rows.map((row, position) => { const span = spans[position]; return span ? provenByMath(child, row, all.slice(span.start, span.end + 1)) : 'none'; });
    // "Ordered 8 | Shipped 7 | 83.80 | 586.60": the quantity of the invoice is the one that gives the amount.
    const counted = child.columns.find(item => isNumeric(item) && cellConcept(item) === 'quantity');
    if (counted) rows = rows.map((row, position) => {
      const span = proofs[position] === 'differs' ? spans[position] : null;
      if (!span) return row;
      // "Quantity | Quantity shipped | Back ordered | Price": not each of these names is known, so the line is not always read as a header.
      const isHeader = ({ segments }: Line): boolean => segments.some(({ text }) => BILLED.test(text)) && segments.some(({ text }) => /\b(?:price|amount|extension|total)\b/i.test(text)) && !segments.some(({ text }) => /\d/.test(text));
      let at = span.start - 1;
      while (at >= 0 && span.start - at < 80 && lines[at]!.page === lines[span.start]!.page && !headers.has(at) && !isHeader(lines[at]!)) at -= 1;
      if (at < 0 || !isHeader(lines[at]!)) at = above[span.start] ?? -1;
      if (at < 0) return row;
      const titles = lines[at]!.segments.map(({ text, x0, x1 }) => ({ concept: text, x0, x1 }));
      const billed = lines[span.start]!.segments.filter(({ text }, segment) => /^\W*\d[\d.,]*\W*$/.test(text) && BILLED.test(columnAt({ index: span.start, segment }, titles)));
      const fixed = [...new Set(billed.map(({ text }) => text.trim()))].map(text => ({ ...row, cells: { ...row.cells, [counted.name]: text } })).filter(item => provenByMath(child, item, all.slice(span.start, span.end + 1)) === 'proven');
      if (fixed.length !== 1) return row;
      proofs[position] = 'proven';
      return fixed[0]!;
    });
    // "*** SPECIAL ORDER - NOT RETURNABLE ***" or "Attn: Receiving" on a line of its own is a note, and not the name of the item above it.
    if (described) rows = rows.map((row, position) => {
      const span = spans[position], text = squash(row.cells[described.name] ?? ''), found = NOTE.exec(text)?.[0].trim();
      if (!span || !found) return row;
      const alone = lines.slice(Math.max(0, span.start - 2), span.end + 2).flatMap(({ segments, fromImage }) => { const cells = segments.filter(item => item.text.replace(/[^\p{L}\p{N}]/gu, '').length > (fromImage ? 1 : 0)); return cells.length === 1 ? [{ text: squash(cells[0]!.text), fromImage }] : []; });
      const same = (line: typeof alone[number]): boolean => { const [a, b] = [letters(line.text), letters(found)]; return a === b || (Boolean(line.fromImage) && distance(a, b) * 5 <= b.length); };
      // The note can stand above the item too: "ATTN: RECEIVING Grease in a tube".
      const note = alone.some(same) ? found : alone.find(line => NOTE.exec(line.text)?.[0].length === line.text.length && text.toLowerCase().startsWith(`${line.text.toLowerCase()} `))?.text;
      if (note === undefined) return row;
      const name = squash(note === found ? text.replace(note, ' ') : text.slice(note.length));
      if (!name) add(`${child.name}[${position}].${described.name}`, 'label-mismatch', 'This is a note between the items and not a name.', text);
      return { ...row, cells: { ...row.cells, [described.name]: name || null } };
    });
    const provenRows = rows.flatMap((row, position) => proofs[position] === 'proven' ? [{ row, within: all.slice(spans[position]!.start, spans[position]!.end + 1) }] : []);
    const pageOfRow = ({ within }: { within: number[] }): number => lines[within[0]!]!.page;
    const columns = new Map([...new Set(provenRows.map(pageOfRow))].map(page => [page, columnsOf(child, provenRows.filter(item => pageOfRow(item) === page))]));
    const everywhere = columnsOf(child, provenRows);
    const corrected = new Map<Header[], Header[]>();
    /** The header of a row, with the meaning of the numeric columns that the rows below it prove. */
    const headerOfRow = (index: number): Header[] | undefined => {
      const header = headerAbove(index);
      if (header && !corrected.has(header)) corrected.set(header, provenHeader(child, header, provenRows.filter(({ within }) => headerAbove(within[0]!) === header)));
      return header && corrected.get(header);
    };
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
      const proof = proofs[position]!;
      const proven = proof === 'proven';
      const shown = (span && columns.get(lines[span.start]!.page)) ?? everywhere;
      const header = span ? headerOfRow(span.start) : undefined;
      for (const column of child.columns) {
        const path = `${at}.${column.name}`;
        const value = row.cells[column.name] ?? null;
        out[column.name] = null;
        if (value === null || !value.trim()) {
          if (column.required) add(path, 'missing', `The document shows no ${column.name} for this line.`);
          continue;
        }
        if (!span) { add(path, 'not-found', NO_LINE, value); continue; }
        if (mixed[position] || disordered[position]) { add(path, 'same-source', 'The lines of two items overlap, so this value can belong to the other item.', value); continue; }
        const accepted = checkCell(column, value, within, header, path, proof, shown);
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
      if (quantity !== undefined && price !== undefined && amount !== undefined && !fitsMath(quantity, price, amount, row.cells[child.columns.find(item => isNumeric(item) && cellConcept(item) === 'price')!.name]!) && !hasDiscount(quantity, price, amount, within, header)) {
        const column = child.columns.find(item => cellConcept(item) === 'amount')!;
        add(`${at}.${column.name}`, 'line-math', `${quantity} times ${price} is not ${amount}.`, String(amount));
      }
      if (span && amount !== undefined) rowAmounts.set(span.start, cents((rowAmounts.get(span.start) ?? 0) + amount));
      return out;
    });

    // An amount between the header and the totals that no item uses can be a missed item.
    const placed = spans.filter((span): span is { start: number; end: number } => span !== null);
    const first = placed.length ? Math.min(...placed.map(span => span.start)) : -1;
    const top = [...headers.keys()].find(index => first < 0 || index < first) ?? (first < 0 ? 0 : Math.max(0, first - 4));
    const isTotal = (index: number): boolean => !headers.has(index) && lines[index]!.segments.some(({ text }) => { const label = labelIn(text, 'money'); return Boolean(label && TOTALS.has(label.concept) && !usedLines.has(index)); });
    let bottom = placed.length ? Math.max(...placed.map(span => span.end)) : top;
    while (bottom < lines.length && !(isTotal(bottom) && !usedLines.has(bottom))) bottom += 1;
    const isSum = (index: number): boolean => isTotal(index) && lines[index]!.segments.some(({ text }) => amountsIn(text).some(amount => amount.money));
    // Without any item, each table can have the items. "Tax Invoice" at the top looks like a header, and "GST Reg. No." like a total.
    const tables = first < 0 ? [...headers].filter(([, cells]) => cells.some(cell => cell.concept === 'amount') && cells.some(cell => ['description', 'quantity', 'price'].includes(cell.concept))).map(([index]) => index) : [];
    const inTables = new Set<number>();
    let last = -1;
    for (const table of tables) for (let index = Math.max(table, last + 1); index < lines.length && !isSum(index); index++) inTables.add(last = index);
    // Without a header, they stand anywhere above the last sum. "Payment due: March 5" is no sum.
    if (first < 0 && !tables.length) bottom = Math.max(bottom, all.findLast(isSum) ?? 0);
    // The number of the document at the top of a page stands above the column of the amounts.
    const isOwnNumber = (text: string): boolean => number !== null && bareCode(text) === bareCode(number);
    // "Over 4,942.13" at the foot of a page and "Taken over 4,942.13" at the top of the next one: the sum of the items before it, in any words.
    const isCarried = (index: number): boolean => {
      const { page, segments } = lines[index]!, own = segments.flatMap(({ text }) => amountsIn(text)), value = own.length === 1 && own[0]!.money ? Number(plainNumber(own[0]!.number, mark)) : NaN;
      const rows = [...rowAmounts].map(([at, amount]) => ({ at, amount, page: lines[at]!.page })), before = rows.filter(({ at }) => at < index), here = rows.filter(row => row.page === page);
      const isFoot = lines.at(-1)!.page > page && here.every(({ at }) => at < index), isHead = lines[0]!.page < page && here.every(({ at }) => at > index);
      return (isFoot || isHead) && [before, isFoot ? here : before.filter(row => row.page === page - 1)].some(list => list.length > 1 && Math.abs(list.reduce((sum, { amount }) => sum + amount, 0) - value) < 0.006);
    };
    let missed = 0;
    for (const index of [...all.slice(top, bottom), ...[...inTables].filter(index => index < top || index >= bottom)]) {
      if (usedLines.has(index) || headers.has(index) || isTotal(index)) continue;
      const line = lines[index]!;
      const header = headerAbove(index);
      const whole = header?.some(cell => cell.concept === 'amount') && line.segments.length > 1 && line.segments.some(({ text }, segment) => amountsIn(text).length === 1 && !/\p{L}/u.test(text) && !isOwnNumber(text) && columnAt({ index, segment }, header) === 'amount' && labelAt(lines, index, segment, 0, 'code')?.index !== index - 1);
      const amount = whole || line.segments.some(({ text }) => amountsIn(text).some(item => item.money));
      if (!amount || isCarried(index)) continue;
      const label = labelIn(line.text, 'money')?.concept;
      if (label && label !== 'fee') continue; // a discount or another labeled amount, which the fields cover
      // "Net" has several meanings. Below the items, with their sum, it is the subtotal.
      const sums = line.segments.filter(({ text }, at) => amountsIn(text).length || amountsIn(line.segments[at + 1]?.text ?? '').length).map(({ text }) => text).join('  ');
      if (/^\W*net\W*(?:\p{Sc}|[A-Z]{3})?[\s\d.,'’]+(?:\p{Sc}|[A-Z]{3})?\s*$/iu.test(sums) && index > Math.max(...rowAmounts.keys())) { const own = amountsIn(line.text).map(({ number }) => Number(plainNumber(number, mark))); if (own.length === 1 && Math.abs(own[0]! - [...rowAmounts.values()].reduce((sum, value) => sum + value, 0)) < 0.006) continue; }
      if (++missed <= 5) add(child.name, 'uncited-amount', `Line ${line.id} on page ${line.page} has an amount that no line item uses.`, squash(line.text));
      if (missed <= 5) unusedAmounts.set(review.at(-1)!, index);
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
  function columnAt(item: CellPart, header: Header[]): string { return cellAt(item, header).concept; }
  function cellAt(item: CellPart, header: Header[]): Header {
    const own = partAt(item, header);
    const distance = (cell: { x0: number; x1: number }): number => Math.max(0, cell.x0 - own.x1, own.x0 - cell.x1) + Math.abs(cell.x0 + cell.x1 - own.x0 - own.x1) / 1000;
    return [...header].sort((a, b) => distance(a) - distance(b))[0]!;
  }

  /** Where the value stands. The middle of "12 Galvanised scaffold tube" is below the name of the next column. A number between the words, as in "44mm", is a part of them. */
  function partAt({ index, segment, start, end }: CellPart, header: Header[]): { x0: number; x1: number } {
    const own = lines[index]!.segments[segment]!, { text, x0, x1 } = own;
    if (start === undefined || end === undefined) return own;
    const sides = [text.slice(0, start), text.slice(end)], isWord = (side: string): boolean => /\p{L}{2}/u.test(side);
    if (!sides.some(isWord) || sides.every(side => /[\p{L}\p{N}]/u.test(side)) || (/\S$/.test(text.slice(0, end)) && /^\p{L}/u.test(sides[1]!))) return own;
    const wide = (x1 - x0) / text.length, part = { x0: x0 + wide * start, x1: x0 + wide * end };
    return header.some(cell => cell.x0 < part.x1 && cell.x1 > part.x0) ? part : own;
  }

  /** On a page that was scanned at an angle, the numbers do not stand below their headers. If each column has one number, their order shows the column. */
  function columnInOrder({ index, segment }: { index: number; segment: number }, header: Header[]): string | null {
    const { segments, fromImage } = lines[index]!;
    if (!fromImage) return null;
    const name = header.find(cell => cell.concept === 'description');
    const columns = header.filter(cell => name && cell.x0 > name.x0).sort((a, b) => a.x0 - b.x0);
    const from = segments.length - columns.length;
    if (!columns.length || from < 1 || segment < from || !segments.slice(from).every(({ text }) => { const [amount, ...others] = amountsIn(text); return amount && !others.length && !/[\p{L}\p{N}]/u.test(text.replace(amount.text, '')); })) return null;
    return /\p{L}{2}/u.test(segments[from - 1]!.text) ? columns[segment - from]!.concept : null;
  }

  function provenByMath(child: ChildSchema, row: CitedRow, within: number[]): Proof {
    const part = (concept: string): { value: number; money: boolean; printed: boolean } | null => {
      const column = child.columns.find(item => isNumeric(item) && cellConcept(item) === concept);
      const text = column && row.cells[column.name];
      const [amount, ...others] = text ? amountsIn(text) : [];
      const plain = amount && !others.length ? plainNumber(amount.number, mark) ?? (concept === 'quantity' ? plainQuantity(amount.number) : null) : null;
      return plain === null ? null : { value: Number(plain) * (amount!.negative ? -1 : 1), money: amount!.money, printed: find(text!, 'money', within).length > 0 };
    };
    const [quantity, price, amount] = [part('quantity'), part('price'), part('amount')];
    if (!quantity || !price || !amount) return 'none';
    if (!fitsMath(quantity.value, price.value, amount.value, row.cells[child.columns.find(item => isNumeric(item) && cellConcept(item) === 'price')!.name]!)) return hasDiscount(quantity.value, price.value, amount.value, within, undefined) ? 'fits' : 'differs';
    return !quantity.money && price.money && amount.money && price.printed && amount.printed && Math.abs(price.value) >= 0.02 ? 'proven' : 'fits';
  }

  /**
   * The columns of the quantities and of the prices, from the rows that prove themselves. "2.25" and "464.00" both look like
   * a price, and the other rows show which one is it. Null if the columns are not apart.
   */
  function columnsOf(child: ChildSchema, proven: { row: CitedRow; within: number[] }[]): Shown | null {
    const ranges = new Map<string, { x0: number; x1: number }>();
    for (const { row, within } of proven) for (const concept of ['quantity', 'price']) {
      const places = find(row.cells[child.columns.find(item => isNumeric(item) && cellConcept(item) === concept)!.name]!, 'money', within);
      if (places.length !== 1) continue;
      const { x0, x1 } = lines[places[0]!.index]!.segments[places[0]!.segment]!, known = ranges.get(concept);
      ranges.set(concept, known ? { x0: Math.min(known.x0, x0), x1: Math.max(known.x1, x1) } : { x0, x1 });
    }
    const [quantity, price] = [ranges.get('quantity'), ranges.get('price')];
    if (!quantity || !price || (quantity.x0 <= price.x1 && quantity.x1 >= price.x0)) return null;
    const meets = (range: { x0: number; x1: number }, { index, segment }: Place): boolean => { const { x0, x1 } = lines[index]!.segments[segment]!; return x0 <= range.x1 && x1 >= range.x0; };
    return (place, concept) => meets(concept === 'price' ? price : quantity, place) && !meets(concept === 'price' ? quantity : price, place);
  }

  /**
   * A header with the meaning of its numeric columns from the rows that prove themselves. "# Units, Unit fee, Cost" above
   * "6, 271.00, 1,626.00" is a quantity, a price and an amount. A column for a discount or a tax keeps its meaning.
   */
  function provenHeader(child: ChildSchema, header: Header[], proven: { row: CitedRow; within: number[] }[]): Header[] {
    const votes = new Map<Header, Set<string>>();
    for (const { row, within } of proven) {
      const cells = NUMERIC_CELLS.map(concept => {
        const places = find(row.cells[child.columns.find(item => isNumeric(item) && cellConcept(item) === concept)!.name]!, 'money', within);
        return places.length === 1 ? cellAt(places[0]!, header) : null;
      });
      // With a quantity of 1, the price and the amount are equal and show nothing.
      if (cells.includes(null) || new Set(cells).size < cells.length) continue;
      cells.forEach((cell, at) => votes.set(cell!, (votes.get(cell!) ?? new Set()).add(NUMERIC_CELLS[at]!)));
    }
    return header.map(cell => {
      const [concept, other] = votes.get(cell) ?? [];
      return concept && !other && [...NUMERIC_CELLS, 'unit', 'unknown'].includes(cell.concept) ? { ...cell, concept } : cell;
    });
  }

  /** Only a price that is printed with more than two decimals can be rounded, by half of its last digit. */
  function fitsMath(quantity: number, price: number, amount: number, printed: string): boolean {
    const decimals = /\.(\d+)$/.exec(plainNumber(amountsIn(printed)[0]?.number ?? '', mark) ?? '')?.[1]!.length ?? 0;
    return Math.abs(quantity * price - amount) <= 0.005 + (decimals > 2 ? Math.abs(quantity) * 0.5 * 10 ** -decimals : 0) + 1e-6;
  }

  /** "24 | 237.21 | 10% | 5,123.74": the discount of the row explains the amount. The discount is a rate, or an amount below the header "Discount". */
  function hasDiscount(quantity: number, price: number, amount: number, within: number[], header: Header[] | undefined): boolean {
    const full = quantity * price;
    return within.some(index => lines[index]!.segments.some(({ text }, segment) => {
      const rates = [...text.matchAll(/(?<![\d.,])(\d{1,2}(?:[.,]\d{1,3})?)\s?%/g)].map(([, rate]) => Number(rate!.replace(',', '.')));
      if (rates.some(rate => rate > 0 && Math.abs(full * (1 - rate / 100) - amount) <= 0.011)) return true;
      const alone = header !== undefined && columnAt({ index, segment }, header) === 'discount' ? /^\W*(\d[\d.,' ]*\d|\d)\W*$/.exec(text)?.[1] : undefined;
      const value = alone === undefined ? NaN : Number(/^\d{1,2}$/.test(alone) ? alone : plainNumber(alone, mark) ?? NaN);
      return value > 0 && [Math.abs(full) * (1 - value / 100), Math.abs(full) - value, Math.abs(full) - value * Math.abs(quantity)].some(rest => rest >= 0 && Math.abs(rest - Math.abs(amount)) <= 0.011);
    }));
  }

  function cellConcept(column: SchemaColumn): string | null {
    let concept = concepts.get(column);
    if (concept === undefined) concepts.set(column, concept = conceptOf([column.name, ...(column.aliases ?? [])], 'cell'));
    return concept;
  }

  /**
   * The cells of a line that are no part of the name: the codes, and "WG85" or "21-SEP-25" below "Item" or "Delivered" with the name in the column behind it.
   * If no header names the column of the names, a complete date or a code in its own cell in front of the first words is no part of the name either. "3M" and "7UP" are no codes.
   */
  function cellsBeforeName(index: number, header: Header[] | undefined): string[] {
    const { segments } = lines[index]!;
    const isAlone = (text: string): boolean => datesIn(text)[0]?.text === text || /^(?=\S*\d)\S+$/.test(text);
    const words = segments.findIndex(({ text }) => /\p{L}{3}/u.test(text) && !isAlone(text));
    // "12 Apr 26 NORTHBOUND" in one cell, above "14 Apr 26 | LOCAL DIRECT": on a scan, the other items show the column of the days.
    const own = segments[0]!, [day] = lines[index]!.fromImage && words === 0 ? datesIn(own.text) : [];
    if (day && own.text.startsWith(`${day.text} `) && lines.filter(({ page, segments: [first, second] }) => page === lines[index]!.page && second && Math.abs(first!.x0 - own.x0) < 15 && datesIn(first!.text)[0]?.text === first!.text).length > 1) return [squash(day.text)];
    if (!header?.some(cell => cell.concept === 'description')) return segments.slice(0, Math.max(0, words)).filter(({ text }) => isAlone(text) && /\d.*\d/.test(text)).map(({ text }) => squash(text));
    const below = segments.map((_, segment) => cellAt({ index, segment }, header));
    const name = below.findLastIndex((cell, segment) => cell.concept === 'description' && /\p{L}{3}/u.test(segments[segment]!.text));
    return segments.filter(({ text }, segment) => {
      const { concept } = below[segment]!;
      if (concept === 'code') return true;
      // "IP12 | Placemat" below a header that starts with "Item": the code has no column name, and stands completely in front of the column of the names.
      if (segment < name && below[segment] === below[name] && segments[segment]!.x1 < below[name]!.x0 && isAlone(text) && /\d.*\d/.test(text)) return true;
      if (segment >= name || below[segment] === below[name]) return false;
      return datesIn(text)[0]?.text === text || ((concept === 'description' || concept === 'unknown') && isAlone(text));
    }).map(({ text }) => squash(text));
  }

  function checkCell(column: SchemaColumn, value: string, within: number[], header: Header[] | undefined, path: string, proof: Proof, shown: Shown | null): { value: OutputValue } | null {
    const kind: Kind = isNumeric(column) ? 'money' : isDate(column) ? 'date' : 'cell';
    const concept = cellConcept(column);
    const proven = proof === 'proven';
    if (kind === 'cell') {
      const scanned = within.some(index => lines[index]!.fromImage);
      // "HEADLAMP BULB, H1l": behind a capital letter and a digit, OCR reads the 1 as a small letter.
      const withOnes = (text: string): string => scanned ? text.replace(/(?<=(?<![\p{L}\p{N}])\p{Lu}+\d+)l(?![\p{L}\p{N}])/gu, '1') : text;
      value = withOnes(value);
      // The item code has its own column, and it is not a part of the name.
      const codes = concept === 'description' ? cellsBeforeName(within[0]!, header) : [];
      let text = squash(value);
      for (const item of codes) if (text.startsWith(`${item} `)) text = text.slice(item.length + 1).replace(/^[-–—:|]\s+/, '');
      const place = find(text, 'cell', within)[0];
      const words = (part: string): string[] => part.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const printed = words(withOnes(within.map(index => lines[index]!.text).join(' ')));
      // A description on two lines is not one piece of text, so its words are compared in order.
      let from = -1;
      const inOrder = words(text).every(word => { from = printed.findIndex((item, at) => at > from && (item === word || (scanned && hasUnknownLetters(word, item)))); return from >= 0; });
      // "Water heater anode 1 rod" for "Water heater anode rod": on a scan, the 1 is a spot, or the model left it out.
      const isShorter = (own: string): boolean => { const parts = own.split(/\s+/), inner = parts.filter((part, at) => at > 0 && at < parts.length - 1 && /^\W*\d\W*$/.test(part)); return inner.length === 1 && words(parts.filter(part => part !== inner[0]).join(' ')).join(' ') === words(text).join(' '); };
      if (scanned && concept === 'description' && !place && within.some(index => lines[index]!.segments.some(cell => isShorter(cell.text)))) { add(path, 'partial-text', 'The printed name can have a number that the value does not have.', value); return null; }
      if (!place && !inOrder) { add(path, readable(lines[within[0]!]!.page) ? 'not-found' : 'not-readable', 'The text is not printed like this in the document.', value); return null; }
      if (place) {
        const own = lines[place.index]!.segments[place.segment]!.text;
        let [before, after] = [own.slice(0, place.start), own.slice(place.end)];
        // OCR can join the column of the days with the names: "30 September 2025 Cedar fence panel".
        for (const { text: day } of datesIn(before)) before = before.replace(day, ' ');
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
        const ordered = proven ? places.find(item => columnInOrder(item, header!) === concept) : undefined;
        const fits = ordered ?? places.find(item => columnAt(item, header!) === concept);
        // OCR can join two numbers or two headers. The numbers are then in the order of their columns.
        const together = fits && !ordered ? numbers.filter(item => item.index === fits.index && columnAt(item, header!) === concept) : [];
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
        const own = proof === 'fits' ? places.find(item => shown?.(item, 'quantity')) : undefined;
        if (!leading && !unit && !proven && !own) { add(path, 'no-label', 'Nothing in the document shows that this is a quantity.', value); return null; }
        place = leading ?? unit ?? own ?? place;
      } else if (concept === 'price') {
        const unit = places.find(item => /(?:@|x|each|per)\s*[$€£]?\s*$/i.test(lines[item.index]!.segments[item.segment]!.text.slice(0, item.start)) || /^\s*(?:\/|each|ea|per)\b/i.test(lines[item.index]!.segments[item.segment]!.text.slice(item.end)));
        const own = proof === 'fits' ? places.find(item => shown?.(item, 'price')) : undefined;
        if (!unit && !proven && !own) { add(path, 'no-label', 'Nothing in the document shows that this is a unit price.', value); return null; }
        place = unit ?? own ?? places.find(item => item.start !== last.start || item.segment !== last.segment) ?? place;
      }
    }
    try {
      const text = lines[place.index]!.segments[place.segment]!.text;
      // A spot in front of the price or the count on a scan: the other one and the amount have no sign, so this one has none.
      const spots = (concept === 'price' || concept === 'quantity') && proven && lines[place.index]!.fromImage ? within.flatMap(index => lines[index]!.segments.filter(({ text }) => /(?:^|[^\p{L}\p{N}])[-−–](?![-−–])|\d\s*[-−–]\s*$/u.test(text) && !/\p{L}/u.test(text))).length : 0;
      if (kind === 'money' && spots !== 1 && signApart(place, amountsIn(text).find(item => item.start === place.start)!, header)) throw new ConversionError('The amount has a sign or a credit mark that stands apart', value);
      const amount = kind === 'money' ? amountsIn(text).find(item => item.start === place.start)! : null;
      const plain = !amount ? dateText(column, place, value) : (concept === 'quantity' && proven && plainNumber(amount.number, mark) === null ? plainQuantity(amount.number) : null) ?? convertAmount(amount);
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
  const sections = sectionSums();
  const outside = lines.map((line, index) => usedLines.has(index) || headers.has(index) || sections.has(index) ? { ...line, segments: line.segments.map(segment => ({ ...segment, text: '' })) } : line);
  let stamps: Stamp[] | undefined;
  const money = spots(outside, 'money');
  const dates = spots(outside, 'date');
  const flow = amountFlow(outside, mark);
  let ranks: ReturnType<typeof rankTotals> | undefined, depths: number[] | undefined;
  /** The line of a name at the top, counted without the scraps of OCR. */
  const depthAt = (item: Place): number => (depths ??= depthOf(lines))[item.index] ?? Infinity;
  let shops: ReturnType<typeof rankNames> | undefined;
  let pairs: ReturnType<typeof pairsOf> | undefined;
  /** A company such as "Alder Freight" is not the label of the freight. */
  const partyNames = schema.columns.filter(column => conceptOf([column.name, ...(column.aliases ?? [])], 'party')).flatMap(column => (raw.fields[column.name] ?? []).map(item => squash(item.value ?? '').toLowerCase())).filter(Boolean);
  const withoutNames = (text: string): string => partyNames.some(name => name.startsWith(`${squash(text).toLowerCase()} `)) || DOCUMENT_TITLE.test(text) ? '' : partyNames.reduce((rest, name) => { const at = rest.toLowerCase().indexOf(name); return at < 0 ? rest : `${rest.slice(0, at)} ${rest.slice(at + name.length)}`; }, squash(text));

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

  /** Every date of the document, with its day, and with the time of day that is printed beside it. */
  function stampsOf(): Stamp[] {
    return stamps ??= outside.flatMap((line, index) => {
      const count = line.segments.reduce((sum, { text }) => sum + datesIn(text).length, 0);
      return line.segments.flatMap(({ text }, segment) => datesIn(text).filter(item => possibleDate(item.text)).map((item, at, all): Stamp => {
        const place = { index, segment, start: item.start, end: item.end };
        const [front, back] = [text.slice(all[at - 1]?.end ?? 0, item.start), text.slice(item.end, all[at + 1]?.start)];
        let day = squash(item.text);
        try { day = convertDate(item.text); } catch { /* compared as text */ }
        // The time stands beside the date, or alone on the line above or below it.
        const beside = count === 1 ? line.segments.some((cell, other) => TIME.test(other === segment ? `${front} ${back}` : cell.text)) : TIME.test(back.slice(0, 24)) || TIME.test(front.slice(-24));
        const near = [lines[index - 1], lines[index + 1]].some(other => other?.page === line.page && TIME.test(other.text) && !datesIn(other.text).length);
        // The words in front of the date, or in the cells beside it and above it.
        const words = /\p{L}{2}/u.test(front) ? front.split(/[;|()]|\s{3,}/).at(-1)!.slice(-40) : besides(place).filter(cell => cell.length <= 40 && !datesIn(cell).length).join(' ; ');
        // "10/17/11-12/16/11" is a period.
        const period = /^\s*(?:[-–]|to)\s*$/i.test(front) && at > 0 || /^\s*(?:[-–]|to)\s*$/i.test(back) && at < all.length - 1;
        const label = labelFor(outside, index, segment, item.start, 'date');
        return { place, day, label, time: beside || (count === 1 && near), other: period || notSale(words) || ['due', 'valid', 'ship', 'period', 'birth'].includes(label ?? ''), event: sameDay(words) };
      }));
    });
  }
  /** The place of the day of a sale: it has a time or a label, and no other day of the document has them. */
  function saleDay({ index, segment, start }: Place): Place | undefined {
    const day = stampsOf().find(({ place }) => place.index === index && place.segment === segment && place.start === start)?.day;
    if (day === undefined) return undefined;
    const labeled = ({ label }: Stamp): boolean => label === 'date' || label === 'issue';
    const own = stampsOf().filter(item => item.day === day), rivals = stampsOf().filter(item => item.day !== day);
    const clear = own.find(item => !item.event && !item.other && (item.time || labeled(item)));
    if (clear) return rivals.every(item => item.other || (!item.time && !labeled(item))) ? clear.place : undefined;
    return rivals.length ? undefined : own.every(item => item.other) ? undefined : own.find(item => !item.other && item.time && RECEIPT.test(outside.map(line => line.text).join('\n')))?.place;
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

  /**
   * "Taxable amount 200.00" is the subtotal if it is the sum of the items, and the total is this amount with the tax or the shipping.
   * The model can leave it out, because the document does not call it a subtotal. Without a tax the two amounts are the same:
   * "Net Invoice Total 200.00" above "Total Cost 200.00". The name must then say that it is the sum of the items.
   */
  function sumOfItems(sums: TotalResult[]): void {
    const column = schema.columns.find(item => isNumeric(item) && conceptOf([item.name, ...(item.aliases ?? [])], 'money') === 'subtotal');
    // The total proves the sum of the items. Without a subtotal, it is checked against the items.
    const proof = sums.find(({ equals, ok }) => ok && conceptOf([equals], 'money') === 'total');
    const [child, name] = (proof && sums.flatMap(({ sum }) => sum).find(part => part.includes('.')))?.split('.') ?? [];
    if (!column || !child || data[column.name] !== null) return;
    // "Subtotal b/f 1,250.00" at the top of a page is the sum of the pages before it. If the model returned this one, the right one is still free.
    const open = review.filter(entry => entry.path === column.name);
    const items = cents(children[child]!.reduce((sum, row) => sum + Number(row[name!] ?? 0), 0));
    if (open.some(({ candidate }) => !candidate || !sameValue(candidate, String(items), 'money') && lines.some((line, index) => !usedLines.has(index) && !CARRIED.test(line.text) && line.segments.some(({ text }) => amountsIn(text).some(({ text: amount }) => sameValue(amount, candidate, 'money')))))) return;
    const taken = new Set([...cited.keys()].map(key => key.split(':', 2).join(':')));
    const same = proof!.sum.length === 1;
    const total = [...cited].find(([, paths]) => paths.some(path => conceptOf([path], 'money') === 'total'))?.[0];
    // The line of the total can be the row "Net | Total to pay", and the total can stand at the top too.
    const start = Math.max(...usedLines, -1) + 1, last = Number(total?.split(':')[0] ?? -1), end = same && last >= start ? last + 1 : same && last < 0 ? 0 : lines.length;
    for (let index = start; index < end; index++) {
      const amounts = lines[index]!.segments.flatMap(({ text }, segment) => amountsIn(text).map(item => ({ ...item, segment })));
      // "Net | VAT | Total" above "100.00 | 20.00 | 120.00"
      const above = amounts.length > 1 && lines[index]!.segments.length > 1 && lines[index - 1]?.page === lines[index]!.page && !lines[index - 1]!.segments.some(({ text }) => amountsIn(text).some(({ money }) => money));
      const under = (isTitle: (title: string) => boolean) => above ? amounts.filter(({ segment }) => { const titles = cellsAt(lines, index - 1, lines[index]!.segments[segment]!, lines[index]!.page); return titles.length === 1 && isTitle(titles[0]!) && !taken.has(`${index}:${segment}`); }) : [];
      let headed = under(title => NET_HEADER.test(title));
      // "NET SALES | FREIGHT | TAX | TOTAL": this package does not know the first name, and the items add up to the amount below it.
      if (!headed.length && !same) headed = under(title => /\p{L}{3}/u.test(title) && !/\d/.test(title) && labelIn(title, 'money') === null).filter(({ number, money }) => money && near(Number(plainNumber(number, mark) ?? NaN), Math.abs(items)));
      if (headed.length === 1) amounts.splice(0, amounts.length, headed[0]!);
      if (amounts.length !== 1 || taken.has(`${index}:${amounts[0]!.segment}`) || (!headed.length && !hasWords(lines[index]!.segments[0]!.text)) || (same && !headed.length && !ITEMS_ONLY.test(lines[index]!.text))) continue;
      const number = plainNumber(amounts[0]!.number, mark), plain = number !== null && amounts[0]!.negative ? `-${number}` : number;
      if (plain === null || !near(Number(plain), items)) continue;
      const result = convert(column, plain, column.name, amounts[0]!.text);
      if (!result) return;
      data[column.name] = result.value;
      sources[column.name] = sourceOf({ index, segment: 0, start: 0, end: 0 });
      for (const entry of open) review.splice(review.indexOf(entry), 1);
      return;
    }
  }

  /** The date behind or below words such as "Payment Required By". */
  function payUntil(): string | undefined {
    for (const [index, line] of outside.entries()) for (const [segment, { text, x0, x1 }] of line.segments.entries()) {
      const [date] = datesIn(text);
      if (date && PAY_UNTIL.test(text.slice(0, date.start))) return date.text;
      if (date || !PAY_UNTIL.test(text)) continue;
      const below = outside[index + 1];
      const near = [line.segments[segment + 1], below?.page === line.page ? below.segments.find(cell => cell.x0 < x1 && cell.x1 > x0) : undefined];
      const next = near.map(cell => cell && datesIn(cell.text).find(({ start }) => start < 3)).find(Boolean);
      if (next) return next.text;
    }
    return undefined;
  }

  /** "Balance Due" or "Balance" if the document has no total and no amount due. */
  function onlyBalance(): Spot | undefined {
    const balances = money.filter(spot => spot.concept === 'balance' && /[1-9]/.test(spot.text));
    const simple = balances.every(({ index, segment, start }) => /^[^\p{L}]*(?:(?:the|your|total|invoice)\s+)*balance(?:\s+(?:due|owing|to\s+pay|payable))?[^\p{L}]*$/iu.test(withoutCurrency(labelAt(outside, index, segment, start, 'money')!.text)));
    return balances.length && simple && balances.every(spot => sameValue(spot.text, balances[0]!.text, 'money')) && !money.some(spot => (spot.concept === 'total' || spot.concept === 'due') && /[1-9]/.test(spot.text)) ? balances[0] : undefined;
  }

  /** "Net Total 22.25" after the tax or the rounding, with nothing behind it that is added. Before the tax it is a subtotal. */
  function isLastNet(place: Place): boolean {
    const label = labelAt(outside, place.index, place.segment, place.start, 'money')!;
    const value = flow.valueAt(place);
    // "Net Total 22.25" above "Please Pay 22.25" is the subtotal. The second one is the total, and not a balance.
    const own = money.some(spot => (spot.concept === 'total' || spot.concept === 'due') && spot.index > place.index && !/\bnett?\s+total\b/i.test(labelAt(outside, spot.index, spot.segment, spot.start, 'money')?.text ?? '') && flow.valueAt(spot) === value);
    return /\bnett?\s+total\b/i.test(label.text) && value !== null && !own && !flow.between(place).some(item => item.value !== 0 && !near(item.value, value) && ['tax', 'tip', 'fee', 'shipping', 'rounding', 'discount', 'total', 'due'].includes(item.concept ?? ''));
  }

  /** The lines with the sum of a group of items: "Subtotal Labour 300.00", more items, "Subtotal Materials 120.00". One such line is the subtotal of the document. */
  function sectionSums(): Set<number> {
    const found = new Set<number>(), starts = [...rowAmounts.keys()].sort((a, b) => a - b), last = starts.at(-1) ?? 0;
    let sum = 0, count = 0;
    for (let index = starts[0] ?? lines.length; index < lines.length && index <= last + 4; index++) {
      const own = rowAmounts.get(index);
      if (own !== undefined) { sum += own; count++; continue; }
      if (!count || usedLines.has(index) || headers.has(index)) continue;
      const { segments } = lines[index]!, amounts = segments.flatMap(({ text }) => amountsIn(text)).filter(({ money }) => money);
      if (amounts.length !== 1 || !segments.some(({ text }) => ['subtotal', 'total', 'carry'].includes(labelIn(text, 'money')?.concept ?? '') || /\btotals?\b/i.test(text))) continue;
      if (!sameValue(amounts[0]!.text, String(cents(sum)), 'money')) continue;
      found.add(index);
      sum = count = 0;
    }
    return found.size > 1 ? found : new Set();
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
    const due = concept === 'total' ? spotsOf('money', 'due').at(-1) ?? onlyBalance() : undefined;
    // "Amount Due 9.07, Amount Paid 10.00, Change 0.93" is a payment of the amount due, so nothing was paid before.
    const owed = due ? flow.valueAt(due) : null;
    const settles = (index: number, paid: number | null): boolean => due !== undefined && index > due.index && owed !== null && paid !== null
      && (near(paid, owed) || flow.between(due).some(item => item.concept === 'change' && item.value > 0 && near(paid - owed, item.value)));
    const payments = concept === 'total' ? [...spotsOf('money', 'paid'), ...spotsOf('money', 'previous'), ...spotsOf('money', 'tendered').filter(spot => due && isBefore(spot, due))].filter(spot => /[1-9]/.test(spot.text)) : [];
    const adjusted = concept === 'total' ? payments.find(spot => !settles(spot.index, flow.valueAt(spot))) ?? adjustment(settles) : undefined;
    if (!answers.length && concept === 'total' && !adjusted && !spotsOf('money', 'total').length) {
      const balance = schema.columns.find(item => isNumeric(item) && item !== column && ['balance', 'due'].includes(conceptOf([item.name], 'money') ?? ''));
      const found = (balance ? raw.fields[balance.name] ?? [] : []).filter(item => item.value && spotsOf('money', 'due').some(spot => sameValue(spot.text, item.value!, 'money')));
      if (found.length) answers = found;
    }
    const own = spotsOf(kind, concept), agreed = raw.agreed?.has(path) ?? false;
    if (!answers.length) {
      if (agreed) return;
      // OCR can lose the amount and keep its label, such as "Tax".
      // "Bill to | Pickup | Delivery" are the headings of three addresses. "To" alone can be dirt.
      const bare = kind !== 'money' || !concept || own.length ? undefined : outside.findLast(line => (line.fromImage && MISSED[concept] !== undefined && !line.segments.some(({ text }) => /\p{L}{4}/u.test(text) && labelIn(text, 'party')?.start === 0) && !line.segments.some(({ text }) => amountsIn(text).some(amount => amount.money)) && line.segments.some(({ text }) => labelIn(withoutNames(text), 'money')?.concept === concept && !NO_AMOUNT.test(text) && !NOTE.test(text) && !(isStreet(text) && /^\W*\d/.test(text)) && normalizeName(text).split(' ').length <= 4)));
      own.push(...(MISSED[concept ?? ''] ?? []).flatMap(other => spotsOf(kind, other)));
      // "Taxable amount 100.00" is the subtotal if the items add up to it.
      const sum = cents([...rowAmounts.values()].reduce((all, amount) => all + amount, 0));
      if (concept === 'subtotal' && rowAmounts.size) own.push(...spotsOf(kind, 'part').filter(spot => near(flow.valueAt(spot) ?? NaN, sum)));
      // "Total inc GST 801.39" is no tax if the total is 801.39 too.
      if (concept === 'tax') { const all = schema.columns.filter(item => isNumeric(item) && conceptOf([item.name, ...(item.aliases ?? [])], 'money') === 'total').flatMap(({ name }) => raw.fields[name] ?? []); own.splice(0, own.length, ...own.filter(spot => !all.some(({ value }) => value && sameValue(spot.text, value, 'money')))); }
      const until = concept === 'due' && !own.length ? payUntil() : undefined;
      if (until) add(path, 'maybe-missed', 'The document says until when to pay, but the model did not return the date.', until);
      else if (bare) {
        add(path, 'maybe-missed', 'The document has this label, but its amount could not be read.', squash(bare.text));
        // Without the lines of a box, the amounts below the other labels show that the place below this label is empty. A tax inside the total changes no sum, so it needs this.
        const at = bare.segments.findIndex(({ text }) => labelIn(withoutNames(text), 'money')?.concept === concept), cell = bare.segments[at]!, beside = bare.segments[at + 1], under = lines[outside.indexOf(bare) + 1]?.segments ?? [];
        const isBelow = (a: Line['segments'][number], b: Line['segments'][number]): boolean => a.x0 < b.x1 && a.x1 > b.x0;
        const isUnread = [...beside && !labelIn(beside.text, 'money') ? [beside] : [], ...bare.segments.length > 1 ? under.filter(item => isBelow(item, cell) && !labelIn(item.text, 'money')) : []].some(({ text }) => /[\p{L}\p{N}]/u.test(text));
        const isRow = under.length > 1 && under.every(value => amountsIn(value.text).some(amount => amount.money) && bare.segments.some(other => other !== cell && isBelow(value, other)));
        if ((!isUnread && (concept !== 'tax' || isRow)) || bare.empty?.some(at => labelIn(bare.segments[at]!.text, 'money')?.concept === concept)) emptyBoxes.add(review.at(-1)!);
      }
      else if (own.length) add(path, 'maybe-missed', 'The document has a value with this label, but the model did not return it.', own[0]!.text);
      else if (kind === 'party' && concept === 'customer' && namedCustomer()) add(path, 'maybe-missed', 'The document names a customer that the model did not return.', namedCustomer());
      else if (column.required) add(path, 'missing', `The document shows no ${column.name}.`);
      return;
    }
    // "Beaum ar ais" in the answer for one page and "Beaumarais" in the others: the one that is printed counts.
    const isOneName = kind === 'party' && answers.length > 1 && new Set(answers.map(item => letters(item.value!))).size === 1;
    const answer = (isOneName && answers.find(item => lines.some(({ segments }) => segments.some(({ text }) => squash(text) === squash(item.value!))))) || answers[0]!;
    const value = kind === 'party' && concept === 'vendor' ? withoutIntro(squash(answer.value!)) : squash(answer.value!);
    const refuse = (reason: ReviewReason, message: string): void => add(path, reason, message, value);
    if (!isOneName && answers.some(item => !sameValue(item.value!, squash(answer.value!), kind))) return refuse('conflict', `The parts of the document give different values: ${answers.map(item => item.value).join(', ')}.`);
    let places = find(value, kind, all).filter(place => (kind !== 'money' && kind !== 'date') || !usedLines.has(place.index));
    // "Subtotal b/f 1,250.00" is the sum of the pages before this one.
    if (concept === 'subtotal' && places.length) {
      places = places.filter(({ index }) => !FROM_OTHER_PAGES.test(lines[index]!.text));
      if (!places.length) return refuse('label-mismatch', 'This amount is the sum of other pages.');
    }
    // A logo or a web address can show the name of a shop without its spaces: "aldercafe".
    const joined = !places.length && agreed && kind === 'party' && letters(value).length > 3;
    if (joined) places = lines.flatMap((line, index) => line.segments.flatMap(({ text }, segment) => letters(text).includes(letters(value)) ? [{ index, segment, start: 0, end: text.length }] : [])).slice(0, 1);
    // "ALDER | GARDEN KITCHEN" is one name in two cells.
    if (joined && !places.length) places = lines.flatMap((line, index) => line.segments.length > 1 && letters(line.text) === letters(value) ? [{ index, segment: 0, start: 0, end: line.segments[0]!.text.length }] : []).slice(0, 1);
    if (kind === 'money' && sections.size && places.length) {
      places = places.filter(({ index }) => !sections.has(index));
      if (!places.length) return refuse('label-mismatch', 'This amount is the sum of a part of the items.');
    }
    if (!places.length) {
      const page = answer.page ?? (answer.line === null ? lines[0]?.page : lines[indexOf.get(answer.line) ?? -1]?.page) ?? pages[0]!.page;
      return refuse(readable(page) ? 'not-found' : 'not-readable', readable(page) ? 'The value is not printed like this in the document.' : 'The text of this page could not be read on this computer, so the value was not checked.');
    }
    // "Balance Due 45.00" is the total of a receipt that shows no other total, and it has the same rules as "Amount Due".
    const balance = concept === 'total' ? onlyBalance() : undefined;
    const labeled = places.map(place => {
      const found = labelAt(outside, place.index, place.segment, place.start, kind);
      // "Make checks payable to Alder Electric" names one company, and not the one on the next line.
      const label = found && kind === 'party' && found.index !== place.index && /\p{L}/u.test(found.rest) && PAY_TO.test(found.text) ? null : found?.concept ?? null;
      return { place, label: label === 'balance' && balance && sameValue(balance.text, value, kind) ? 'due' : concept === 'total' && label === 'subtotal' && isLastNet(place) ? 'total' : label };
    });
    let place = places[0]!, amountOf: number | null = null;
    const printedAmount = kind === 'money' ? amountsIn(value)[0] : undefined;
    const whole = printedAmount && /^\d+$/.test(printedAmount.number) ? Number(printedAmount.number) : null;
    const amount = kind === 'money' && ['total', 'subtotal', 'tax'].includes(concept ?? '') ? flow.valueAt(place) ?? whole : null;
    amountOf = amount;
    // The arithmetic of a receipt can prove a total that has no clear label, or show that it is another amount.
    let proof = amount === null || concept !== 'total' ? undefined : checkTotal(ranks ??= rankTotals(outside, mark), amount);
    // "Total 100.00 | Paid 40.00 | Balance 60.00": the last amount is the rest of this one.
    if (proof === 'other' && amount !== null && labeled.some(item => item.label === 'total') && isPaidOff(amount)) proof = undefined;
    if (proof === 'other' && !(agreed && currencies() < 2)) return refuse('conflict', 'The other amounts of the document show another total.');
    const proven = proof === 'proven', best = ranks?.[0];
    // The total proves its subtotal and its tax, also if their labels are damaged or stand on the next line.
    const part = amount !== null && (concept === 'subtotal' || concept === 'tax') ? checkPart(pairs ??= partsOfTotal(), concept, amount) : undefined;
    // "Net amount 100.00, Discount -5.00, VAT 19.00, Total 114.00", and a table of taxes with the net amount 95.00: the label says which one is meant.
    const told = part === 'other' && labeled.some(item => item.label === concept) && pairs!.some(({ net, tax, signs }) => (signs.chain || signs.pair) && (concept === 'tax' ? tax : net) !== null && near((concept === 'tax' ? tax : net)!, amount!));
    // "Subtotal 368.92, Freight 65.00, Sales tax 0.00, Total 433.92": the amount that fills the sum has the label of another charge.
    const isZero = concept === 'tax' && amount === 0 && labeled.some(item => item.label === 'tax') && pairs!.every(({ tax, signs }) => tax === null || signs.other);
    if (part === 'other' && !agreed && !told && !isZero) return refuse('conflict', `The other amounts of the document show another ${concept}.`);
    const settled = part === 'proven' ? labeled.find(item => item.label === concept)?.place ?? places.find(item => !signApart(item, amountsIn(lines[item.index]!.segments[item.segment]!.text).find(other => other.start === item.start)!)) : undefined;

    if (settled) place = settled;
    // On the slip of a card, the amounts before and after a change of currency can both be meant.
    else if (agreed && kind !== 'code' && kind !== 'cell' && !(kind === 'money' && currencies() > 1)) {
      const free = (item: Place): boolean => kind !== 'money' || !signApart(item, amountsIn(lines[item.index]!.segments[item.segment]!.text).find(other => other.start === item.start)!);
      place = (labeled.find(item => item.label === concept && free(item.place)) ?? labeled.find(item => accepts(concept ?? '').includes(item.label ?? '') && free(item.place)))?.place ?? (kind === 'money' ? places.findLast(free) : places.find(item => complete(item, kind))) ?? places[0]!;
    } else if (kind === 'party') {
      const other = concept === 'vendor' ? 'customer' : 'vendor';
      const named = labeled.filter(({ place, label }) => accepts(concept!).includes(label ?? '') && labelFor(outside, place.index, place.segment, place.start, kind, true) === label);
      // "Checks payable to Alder Electric LLC" does not cut the name "Alder Electric" at the top.
      const good = named.find(item => complete(item.place, kind)) ?? (places.some(item => depthAt(item) < 5 && complete(item, kind)) ? undefined : named[0]);
      // The top of a receipt has no label for the shop, so the signs of all names there are compared.
      const lead = concept === 'vendor' && !good ? leadOf(shops ??= rankNames(lines).filter(({ index, segment }) => labelFor(lines, index, segment, 0, 'party', true) !== 'customer'), value, places.flatMap(item => (item.joined?.cells ?? [item]).map(cell => ({ ...cell, whole: complete(item, kind) || surrounded(item) })))) : null;
      const clear = lead !== null && lead.exact >= CLEAR && !places.some(item => depthAt(item) < TOP && underLabel(item));
      const reason = notName(value);
      if (reason) return refuse('label-mismatch', reason);
      if (concept === 'customer' && good && labelAt(outside, good.place.index, good.place.segment, good.place.start, kind)?.concept === 'contact' && isContact(good.place)) return refuse('label-mismatch', 'This is the person or the department at the customer, and not the customer.');
      const free = concept === 'customer' && !good ? addressee() : undefined, letter = free && places.find(item => item.index === free.index && item.segment === free.segment && complete(item, kind));
      const bad = labeled.find(item => (item.label === other || (item.label === 'ship-to' && !letter)) && (!clear || complete(item.place, kind)));
      if (bad && !good) return refuse('label-mismatch', `The document labels this name as ${bad.label === 'ship-to' ? 'the delivery address' : `the ${bad.label}`}.`);
      if (bad && good && bad.label !== 'ship-to') return refuse('label-mismatch', 'The document uses this name for both parties.');
      // "Alder Ltd - 12 Main Street - Dayton, OH 45402" above the window of an envelope is the sender.
      const isSender = (item: Place): boolean => { const { text } = lines[item.index]!.segments[item.segment]!; return item.start === 0 && item.end < text.length && depthAt(item) < 5 && !isAddress(value) && (isReturnAddress(text) || (Boolean(lines[item.index]!.fromImage) && isAddressBehind(text.slice(item.end)))); };
      const sender = concept === 'vendor' && !good && !lines.slice(0, 12).some((line, index) => line.segments.some(({ text }, segment) => isReturnAddress(text) && !places.some(item => item.index === index && item.segment === segment))) ? places.find(isSender) : undefined;
      if (letter) place = letter;
      else if (sender) place = sender;
      else if (!good) {
        if (concept !== 'vendor') return refuse('no-label', 'Nothing in the document shows that this is the customer.');
        const top = places.filter(item => depthAt(item) < (clear ? TOP : 5));
        const first = top.find(item => complete(item, kind)) ?? top[0];
        // OCR makes words from a logo or a fold. A name that looks like that needs another sign, such as "Ltd", its web address, or "Welcome to" above it.
        const shop = shops?.find(item => item.index === first?.index && item.segment === first.segment)?.signs;
        const signed = shop !== undefined && Boolean(shop.company || shop.registered || shop.trade || shop.again) || (first !== undefined && first.index > 0 && lines[first.index - 1]!.segments.some(({ text }) => isGreeting(text)));
        const noisy = first !== undefined && lines[first.index]!.fromImage && first.index - depthAt(first) > 1;
        if (!first || (shop?.scrap && !signed) || (noisy && !signed && !shop?.address) || (first.index > 4 && (lead?.points ?? 0) <= 0)) return refuse('no-label', 'The name has no label and is not at the top of the document.');
        const letterhead = hasLetterhead(first, value);
        if (lead && lead.points <= WEAK && !registered(first) && !letterhead) return refuse('conflict', `"${squash(lead.rival!).slice(0, 60)}" has more signs of the name of the vendor.`);
        const own = lines[first.index]!.segments[first.segment]!;
        const above = clear || letterhead || registered(first) ? undefined : lines.slice(0, first.index).flatMap(line => line.segments.filter(({ text, x0, x1 }) => (line.segments.length === 1 || (x0 < own.x1 && x1 > own.x0)) && !(line.fromImage && isScrap(text)) && !isSlipTitle(text) && isRivalName(text, value)))[0];
        if (above) return refuse('no-label', `"${squash(above.text).slice(0, 60)}" is above this name, and the document does not show which one is the vendor.`);
        const cells = [...lines[first.index]!.segments.slice(0, first.segment).map(item => item.text), own.text.slice(0, first.start)];
        // OCR reads a part of a logo as "oo".
        const front = clear || letterhead ? undefined : cells.find(text => !isIntro(text) && !(lines[first.index]!.fromImage && (letters(text).length < 3 || isScrap(text))));
        if (front) return refuse('no-label', `The words "${squash(front).slice(0, 60)}" are in front of this name.`);
        place = first;
      } else place = good.place;
      // An invoice with a customer is no receipt of a shop.
      const rest = restOfName(place, value, concept === 'customer' || good !== undefined || schema.columns.some(item => conceptOf([item.name, ...(item.aliases ?? [])], 'party') === 'customer' && raw.fields[item.name]?.some(({ value }) => value?.trim())) || lines.some(line => line.segments.some(({ text }) => isCustomerLabel(text))));
      if (rest) return refuse('partial-text', `The line below, "${rest.slice(0, 60)}", can be a part of this name.`);
      const conflict = concept === 'vendor' ? otherVendor(value) : undefined;
      if (conflict) return refuse('conflict', `The document names "${conflict.slice(0, 100)}" as the vendor.`);
      if (!complete(place, kind) && !(clear && surrounded(place))) return refuse('partial-text', 'The value is only a part of the printed name.');
    } else if (kind === 'money' || kind === 'date' || kind === 'code') {
      // "End date" is similar to "start_date", but its own word is different.
      const sameWords = (text: string, name: string): boolean => { const have = normalizeName(text).split(' '); return normalizeName(name).split(' ').every(word => ['date', 'on', 'at', 'of'].includes(word) || have.includes(word)); };
      // "Job No" can name an order, and not the purchase order of the customer.
      const named = concept === 'order' && !names.some(name => /\b(?:po|p o|purchase)\b/.test(normalizeName(name))) && !spotsOf('code', 'order').length ? ['order', 'job'] : accepts(concept ?? '');
      // "Fuel surcharge" is a cost of the transport if the document has no other amount for it. The model must say so.
      const isTransport = (item: (typeof labeled)[number]): boolean => concept === 'shipping' && item.label === 'fee' && TRANSPORT.test(labelText(item.place)) && !spotsOf('money', 'shipping').length;
      // "Paid by card 119.19": the way of payment stands behind the label of the amount.
      const isPaidBy = (item: (typeof labeled)[number]): boolean => concept === 'paid' && item.label === 'tendered' && /^\W*(?:amount\s+)?paid\s+(?:by|with|via|in)\b/i.test(labelText(item.place));
      const fit = labeled.filter(item => concept ? named.includes(item.label ?? '') || isTransport(item) || isPaidBy(item) : kind === 'date' ? names.some(name => sameWords(labelText(item.place), name)) : similarity(labelText(item.place), column.name) >= 0.6 || names.some(name => similarity(labelText(item.place), name) >= 0.6));
      let chosen = fit.find(item => item.label === concept) ?? fit[0];
      // "Subtotal 10.00, Tax 0.70, Visa 10.70": the labeled amounts above it add up to this value, and nothing is added after it.
      if (!chosen && concept === 'total' && kind === 'money') {
        const [target] = labeled.flatMap(item => { const at = flow.valueAt(item.place); return at === null ? [] : [{ ...item, value: at }]; });
        const summed = target && labeled.map(item => ({ ...item.place, value: target.value })).find(item => flow.steps.some(from => ['total', 'subtotal'].includes(from.concept ?? '') && !near(from.value, item.value) && flow.leadsTo(from, item)));
        if (summed) chosen = { place: summed, label: 'total' };
      }
      const unnamed = !chosen;
      if (!chosen && (proven || proof === 'likely')) chosen = { place: places.findLast(item => !signApart(item, amountsIn(lines[item.index]!.segments[item.segment]!.text).find(other => other.start === item.start)!)) ?? places[0]!, label: 'total' };
      if (!chosen && kind === 'date' && (concept === 'date' || concept === 'issue')) {
        const sale = saleDay(places[0]!);
        if (sale) chosen = { place: places.find(item => item.index === sale.index && item.segment === sale.segment) ?? places[0]!, label: 'date' };
      }
      if (!chosen) {
        const wrong = labeled.find(item => item.label);
        // OCR can read "Date:" as "pate:".
        const front = (item: Place): string => { const text = lines[item.index]!.segments[item.segment]!.text.slice(0, item.start); return lines[item.index]!.fromImage ? text.replace(/^\W*(?:\p{L}ate|d\p{L}te|da\p{L}e|dat\p{L})\s*:/iu, '') : text; };
        const free = !wrong && kind === 'date' && (concept === 'date' || concept === 'issue') && places.every(item => !strangeDate(front(item), besides(item)));
        if (!free) return refuse(wrong ? 'label-mismatch' : 'no-label', wrong ? `The label next to this value is for ${wrong.label === 'another' ? 'another date' : `"${wrong.label}"`}.` : `Nothing in the document shows that this value is ${column.name}.`);
        // A date with no label is the date of the document only if there is no other candidate.
        const rivals = outside.flatMap((line, index) => line.segments.flatMap(({ text }, segment) => datesIn(text).filter(item => possibleDate(item.text) && !sameValue(item.text, value, 'date')).map(item => labelFor(outside, index, segment, item.start, 'date'))));
        if (rivals.some(label => label === null || ['date', 'issue', 'another'].includes(label))) return refuse('no-label', 'The document has more than one date without a clear label.');
      } else place = chosen.place;
      const label = chosen?.label;
      const total = kind === 'money' && concept === 'total' ? flow.valueAt(place) : null;
      const target = total === null ? undefined : { ...place, value: total };
      // In "Total: 2" a document that prints cents counts something.
      const cents = /[.,]\d{2}$/.test(amountsIn(value)[0]?.number ?? '');
      /** A total before the tax, the tip or the rounding, or the net amount in a row such as "Total | 144.68 | 8.68", is not another total. */
      const isPart = (spot: Spot): boolean => {
        const from = target && flow.valueAt(spot);
        if (from === null || from === undefined || !target) return false;
        const next = flow.nextOnLine(spot);
        if (flow.leadsTo({ ...spot, value: from }, target) || (next !== undefined && Math.abs(from + next.value - target.value) < 0.055)) return true;
        if (from === 0 || (from < target.value && flow.steps.some(item => item.concept === 'subtotal' && item.value === from))) return true;
        // The last column of an item, below the header "Total".
        const at = labelAt(outside, spot.index, spot.segment, spot.start, 'money');
        return from <= target.value && at!.index !== spot.index && lines[at!.index]!.segments.length > 1 && spot.segment > 0 && hasWords(lines[spot.index]!.segments[0]!.text) && labelAt(outside, place.index, place.segment, place.start, 'money')?.index === place.index;
      };
      /** The points of an amount as the total. An amount that the search for the total leaves out, such as a tax rate, has none. */
      const pointsAt = (value: number | null): number => value === null ? Infinity : ranks!.find(item => near(item.value, Math.abs(value)))?.points ?? -Infinity;
      const signOf = (text: string): string | null => currencyCode(amountsIn(text)[0]?.symbol?.toUpperCase() ?? '');
      /** "( 27.17 EUR)" below "8.150 Ft" is the same amount in another currency. */
      const isConverted = (text: string): boolean => { const [own, other] = [signOf(lines[place.index]!.segments[place.segment]!.text), signOf(text)]; return /^\s*\(.*\)\s*$/.test(text) && own !== null && other !== null && own !== other; };
      /** OCR splits a number, or reads one on the payment slip with a sign too many: "INV-42 1", "1060-94372". */
      const isSameCode = ({ text, line }: Spot): boolean => text.replace(/\s+/g, '').toLowerCase() === value.replace(/\s+/g, '').toLowerCase()
        // "2640713" on one page and "26-40713" on the others: OCR lost the mark.
        || (/[-/.]/.test(value) && bareCode(text) === bareCode(value) && text.replace(/\s+/g, '').length < value.length && spotsOf(kind, label!).some(item => item.line.page !== line.page && squash(item.text) === value))
        // "FARJ/20397" on one page and "FAR/20397" on the others: a thin letter in front of the slash.
        || (line.fromImage && value.includes('/') && [...text.replace(/\s+/g, '').matchAll(/[IJjl]\//g)].some(({ index }) => text.replace(/\s+/g, '').slice(0, index) + text.replace(/\s+/g, '').slice(index + 1) === value))
        // "S165101" at the top and "SI65101" on the payment slip, and both answers of the model have the letter.
        || (number !== null && (looksSame(value, text) || hasExtraLetter(value, text.replace(/\s+/g, ''))) && bareCode(number) === bareCode(value) && spotsOf(kind, label!).some(item => squash(item.text) === value))
        || isMisreadOnce(value, text, spotsOf(kind, label!).map(item => ({ text: item.text, page: item.line.page })));
      /** "P.O. Number 86801" beside "Order No. 326818": the second one is the number of the vendor for the work. */
      const isPurchase = (at: Pick<Place, 'index' | 'segment' | 'start'>): boolean => PURCHASE.test(labelAt(outside, at.index, at.segment, at.start, 'code')?.text ?? '');
      const isOwnOrder = (spot: Spot): boolean => label === 'order' && isPurchase(place) && !isPurchase(spot);
      const blankOrder = label === 'order' && !isPurchase(place) ? lines.flatMap(line => line.segments).find(({ text }) => /^[^\d:]{2,30}[:#]?\s*$/.test(text) && labelIn(text, 'code')?.concept === 'order' && PURCHASE.test(text)) : undefined;
      if (blankOrder) return refuse('conflict', `The document has the label "${blankOrder.text}" without a number, and this number has another label.`);
      const rival = label ? spotsOf(kind, label).find(spot => !sameValue(spot.text, value, kind) && !isOwnOrder(spot) && !(kind === 'money' && isConverted(spot.text)) && (kind !== 'date' || possibleDate(spot.text)) && !(target && cents && /^\d+$/.test(spot.text)) && !isPart(spot) && !(label === 'subtotal' && FROM_OTHER_PAGES.test(spot.line.text)) && !(kind === 'code' && spot.line.fromImage && isSameCode(spot))) : undefined;
      // "Total 84.50, Total includes GST of 7.68": a small amount with the same label is a part of the total.
      const explained = rival && proof && best && (pointsAt(flow.valueAt(rival)) < (proven ? best.points - 8 : -98) || proven && (best.change || best.misread.includes(flow.valueAt(rival) ?? 0) || (flow.valueAt(rival) ?? 0) <= best.value) || (best.larger === 0 && (flow.valueAt(rival) ?? best.value) < best.value / 4));
      if (rival && !explained) return refuse('conflict', `The document also has "${rival.text}" with the same label, on page ${rival.line.page}.`);
      const better = label !== concept ? own.find(spot => !sameValue(spot.text, value, kind) && !(label === 'due' && isPart(spot) && !flow.between(spot, place).some(item => item.value && ['tip', 'fee', 'shipping', 'discount'].includes(item.concept ?? '')))) : undefined;
      if (better && !proven) return refuse('conflict', `The document has "${better.text}" with the label for this field.`);
      // "Sales total 40.00" and "Amount Due 45.00": without a payment, the two must agree.
      const due = kind === 'money' && concept === 'total' && label === 'total' && !adjusted ? spotsOf('money', 'due').find(spot => !sameValue(spot.text, value, kind)) : undefined;
      if (due && !proven) return refuse('conflict', `The document has "${due.text}" as the amount due, and no payment explains the difference.`);
      if (target && !proven) {
        // "Total 20.70, Tip 2.00, Visa 22.70": the total comes after the tip.
        const later = flow.steps.find(item => item.value !== 0 && !near(item.value, target.value) && flow.leadsTo(target, item));
        if (later) return refuse('conflict', `The document adds an amount to this one, and then shows ${later.value}.`);
        // A total is not smaller than the tax or the subtotal in it, if nothing is taken off.
        const less = flow.steps.some(item => item.value !== 0 && ['discount', 'savings', 'previous', 'paid'].includes(item.concept ?? '')) || lines.some(line => creditWord(line.text));
        const larger = less || target.value < 0 ? undefined : flow.steps.find(item => item.value - target.value > 0.055 && item.labelIndex === item.index && ['tax', 'subtotal', ...(target.value ? [] : ['tendered'])].includes(item.concept ?? ''));
        if (larger) return refuse('conflict', `The document has a larger ${larger.concept === 'tax' ? 'tax' : larger.concept === 'subtotal' ? 'subtotal' : 'payment'}, ${larger.value}.`);
        // In a table with the header "Rate, Net, Tax, Total", each row has its own total.
        const under = label === 'total' && labelAt(outside, place.index, place.segment, place.start, 'money')?.index !== place.index ? cellsAt(outside, place.index + 1, lines[place.index]!.segments[place.segment]!, lines[place.index]!.page) : [];
        if (under.length === 1 && amountsIn(under[0]!).some(amount => amount.money && !sameValue(amount.text, value, 'money')) && !hasWords(outside[place.index + 1]!.text)) return refuse('ambiguous', `Another amount, ${under[0]!.trim().slice(0, 30)}, is below this one in the same column.`);
        const above = (label === 'total' || balance) && !less ? largerBelow(place, target.value) : undefined;
        if (above) return refuse('conflict', `A larger amount, ${above}, is below this one, and its label is not known.`);
        const next = label === 'total' ? flow.nextOnLine(place) : undefined;
        if (next && next.value > 0 && !near(next.value, target.value)) return refuse('ambiguous', `The line has more than one amount. The next one is ${next.value}.`);
      }
      const negative = kind === 'money' && amountsIn(lines[place.index]!.segments[place.segment]!.text).find(item => item.start === place.start)!.negative;
      // The items or the parts add up to this total, and no amount is larger. A word above or below it is not about it.
      const support = concept === 'total' && proof ? { certain: proven && best!.larger === 0 && (best!.items || best!.sum || best!.change || best!.lines > 1) } : undefined;
      let unclear = kind === 'money' ? unclearWords(place, label ?? null, negative, support) : null;
      // "Sub total (incl. tax) 18.80, Total 18.80": the second label is clear.
      if (unclear && kind === 'money' && !creditWord(unclear)) {
        const clear = fit.find(item => item.label === label && item.place !== place && unclearWords(item.place, item.label, negative, support) === null);
        if (clear) { place = clear.place; unclear = null; }
      }
      // "Credit 9.93" below "Total 9.93" is a payment with a card.
      const cardPays = proven && best!.card && best!.lines > 1 && /^\W*credit\W*$/i.test(unclear ?? '');
      if (unclear && !((proven || (unnamed && proof)) && (cardPays || !(creditWord(unclear) ?? qualifier(unclear) ?? CHANGES_TOTAL.exec(unclear))))) return refuse('ambiguous', `The word "${unclear.trim().slice(0, 40)}" next to the amount can change its meaning.`);
      if (adjusted && !(proven && best!.larger === 0 && (best!.items || best!.sum || best!.change)) && (label === 'due' || (label === 'total' && /\b(?:due|owing|owed|payable|pay)\b/i.test(`${labelAt(outside, place.index, place.segment, place.start, 'money')?.text ?? ''} ${lines[place.index]!.segments[place.segment]!.text.slice(place.end)}`)))) return refuse('ambiguous', `The amount due comes after "${adjusted.text}", so it can differ from the total.`);
      if (kind === 'code' && !complete(place, kind)) return refuse('partial-text', 'The value is only a part of the printed number.');
      if (kind === 'code' && (/[x*#•]{4}/i.test(value) || datesIn(value).some(date => date.text === value))) return refuse('label-mismatch', datesIn(value).length ? 'This is a date and not a number.' : 'This is a hidden number of a card or an account.');
      // Below an empty box stands the header of the table: "Customer PO" above "Item code".
      if (kind === 'code' && !/\d/.test(value) && headers.has(place.index)) return refuse('label-mismatch', 'This is the name of a column and not a number.');
      // "#1421" that stands alone can be a store, a table or a cashier.
      if (kind === 'code' && label === 'document' && concept !== 'document' && !titled(place)) return refuse('no-label', 'Only a number sign stands in front of this number.');
    } else {
      // "Payment Terms Net 30 days": the words in front are the label of this field. "Payment due within 10 days" is a sentence about it.
      const label = new Set(names.flatMap(name => normalizeName(name).split(' ')));
      const labeled = (item: Place): boolean => {
        const { text } = lines[item.index]!.segments[item.segment]!;
        const before = normalizeName(text.slice(0, item.start)).split(' ').filter(word => word && word !== 'of');
        // "Settlement terms Net 60"
        const named = label.has('terms') && before.length < 4 && /^(?:terms?|conditions)$/.test(before.at(-1) ?? '');
        return before.length > 0 && (named || before.every(word => label.has(word) || label.has(`${word}s`) || (label.has('terms') && PAYING.has(word)))) && (!/[\p{L}\p{N}]/u.test(text.slice(item.end)) || isNextSentence(text.slice(item.end)));
      };
      /** "For legal services. Payment is due by April 30, 2026.": the value is a complete sentence of the text. */
      const isSentence = ({ index, segment, start, end }: Place): boolean => { const { text } = lines[index]!.segments[segment]!; return label.has('terms') && /[.!]\s+$/.test(text.slice(0, start)) && /^\p{Lu}/u.test(value) && value.split(' ').length > 3 && (!/[\p{L}\p{N}]/u.test(text.slice(end)) || (/[.!]$/.test(value) && isNextSentence(text.slice(end)))); };
      const whole = places.find(item => complete(item, kind) || labeled(item) || isSentence(item));
      if (!whole) return refuse('partial-text', 'The value is only a part of the printed text.');
      place = whole;
      // Below an empty box "Terms" stands the next row: "R/896" of "Our Ref", or the header of the table.
      if (label.has('terms') && !TERMS.test(value)) {
        const isOther = ({ index, segment, start }: Place): boolean => {
          const cells = lines[index]!.segments, own = cells[segment]!, over = lines[index - 1]?.page === lines[index]!.page ? lines[index - 1]!.segments.filter(({ x0, x1 }) => x0 < own.x1 && x1 > own.x0) : [];
          const near = [own.text.slice(0, start), cells[segment - 1]?.text ?? '', ...over.map(({ text }) => text)].filter(text => /\p{L}/u.test(text));
          return headers.has(index) || (near.length > 0 && !near.some(text => /\b(?:terms?|conditions?|payments?)\b/i.test(text)));
        };
        if (places.filter(item => complete(item, kind)).every(isOther)) return refuse('no-label', 'Nothing in the document shows that these are payment terms.');
      }
    }

    let text = value;
    const printed = lines[place.index]!.segments[place.segment]!.text;
    /** OCR reads the edge of the paper as a dash. The same total without it, in another place, shows that it is not a sign. */
    const unsigned = (own: Place): boolean => concept === 'total' && lines[own.index]!.fromImage && ranks !== undefined && amountOf !== null && checkTotal(ranks, amountOf) === 'proven' && places.some(item => item !== own && !signApart(item, amountsIn(lines[item.index]!.segments[item.segment]!.text).find(other => other.start === item.start)!));
    try {
      if (kind === 'date') text = dateText(column, place, value);
      if (kind === 'money' && signApart(place, amountsIn(printed).find(item => item.start === place.start)!) && !unsigned(place)) throw new ConversionError('The amount has a sign or a credit mark that stands apart', value);
      if (kind === 'money') text = convertAmount(amountsIn(printed).find(item => item.start === place.start)!);
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      return refuse('ambiguous', `${error.message}.`);
    }
    if (kind === 'code') text = text.replace(/^#\s*/, '');
    if (kind === 'party') text = withoutSplitWords(text, place.joined?.text ?? printed);
    // Text from the file keeps its printed letters. OCR text does not, because OCR changes them.
    if ((kind === 'party' || kind === 'cell') && !joined && !lines[place.index]!.fromImage) text = place.joined?.text ?? squash(printed.slice(place.start, place.end));
    const result = convert(column, text, path, value);
    if (!result) return;
    data[column.name] = result.value;
    sources[path] = sourceOf(place);
    cite(place, path);
    if (kind === 'code' && number && ['invoice', 'quote', 'receipt', 'document'].includes(concept ?? '') && number.replace(/^#|\s+/g, '').toUpperCase() !== text.replace(/\s+/g, '').toUpperCase() && !(lines[place.index]!.fromImage && hasThinSlash(text.replace(/\s+/g, ''), number.replace(/^#|\s+/g, '')))) add(path, 'number-differs', `The page was assigned by the number "${number}".`, value);
  }

  /**
   * "CGST 210.37, SGST 210.37" or "GST 1,085.24, PST 1,519.34": a document can print several taxes and no sum of them. The tax is then
   * their sum, if the total proves it and the model returned one of them, all of them, the sum or nothing. Returns the name of the column if several taxes are printed.
   */
  function severalTaxes(): string | null {
    const column = schema.columns.find(item => isNumeric(item) && conceptOf([item.name, ...(item.aliases ?? [])], 'money') === 'tax');
    if (!column) return null;
    const parts = outside.flatMap((line, index) => line.segments.flatMap(({ text }, segment) => amountsIn(text).flatMap(({ start, end, number, negative, money: clear }) => {
      const label = labelAt(outside, index, segment, start, 'money');
      if (label?.concept !== 'tax' || unclearWords({ index, segment, start, end }, 'tax', negative)) return [];
      // OCR loses the point of "210.37", and the total shows where it was.
      // "$1.365.74" is "$1,365.74".
      const plain = (clear ? plainNumber(number, mark) : null) ?? (line.fromImage && (clear ? /\d[.,]\d{2}$/.test(number) : /^\W*\d{3,9}\W*$/.test(text)) ? String(Number(number.replace(/\D/g, '')) / 100) : null);
      return plain === null || !Number(plain) ? [] : [{ index, segment, start, end, clear, name: normalizeName(label.text), value: Number(plain) * (negative ? -1 : 1) }];
    })));
    if (parts.length < 2 || parts.length > 12) return null;
    const others = review.filter(entry => entry.path !== column.name);
    const proves = (tax: number): boolean => checkTotals(schema, { ...data, [column.name]: tax }, children, others.filter(entry => !unusedAmounts.has(entry) && !emptyBoxes.has(entry)), lines, extras()).some(({ equals, sum, ok }) => ok && sum.includes(column.name) && conceptOf([equals], 'money') === 'total');
    if (typeof data[column.name] === 'number' && proves(data[column.name] as number)) return column.name;
    const said = (raw.fields[column.name] ?? []).flatMap(({ value }) => amountsIn((value ?? '').replace(/[;+&]|,\s/g, '  ')).map(({ number }) => Number(plainNumber(number, mark) ?? (/^\d+\.\d{2}$/.test(number) ? number : NaN))));
    // One tax can stand in the summary and in a table too.
    const lists = [parts.filter(part => part.clear), parts, parts.filter((part, at) => parts.findIndex(other => other.name === part.name && other.value === part.value) === at), parts.filter((part, at) => parts.findIndex(other => other.value === part.value) === at)];
    // On a credit note each tax has a minus, and OCR loses one of them.
    if (parts.some(({ value }) => value < 0) && lines.some(({ fromImage }) => fromImage)) lists.push(parts.map(part => ({ ...part, value: -Math.abs(part.value) })));
    // OCR reads "₹" as a digit: "12,850.36" for "₹2,850.36". The sum of the taxes and the total both prove it.
    if (symbols.has('₹')) for (const list of [...lists]) lists.push(list.map(part => { const digits = String(Math.abs(part.value).toFixed(2)); return digits.length > 5 && digits[1] !== '0' ? { ...part, value: Math.sign(part.value) * Number(digits.slice(1)) } : part; }));
    for (const list of lists) {
      const sum = cents(list.reduce((all, { value }) => all + value, 0));
      if (list.length < 2 || !said.every(value => near(value, Math.abs(sum)) || list.some(part => near(value, Math.abs(part.value)))) || !proves(sum)) continue;
      const result = convert(column, String(sum), column.name, String(sum));
      if (!result) return column.name;
      review.splice(0, review.length, ...others);
      data[column.name] = result.value;
      sources[column.name] = { ...sourceOf(list[0]!), text: [...new Set(list.map(({ index }) => index))].map(index => squash(lines[index]!.text)).join(' + ') };
      break;
    }
    return column.name;
  }

  /** Where the names of the items start, the first line of an item, and the first subtotal, tax or total below it. */
  let itemPlace: { starts: Set<number>; first: number; sum: number } | undefined;
  function placeOfItems(): { starts: Set<number>; first: number; sum: number } {
    const first = [...usedLines].reduce((least, index) => Math.min(least, index), Infinity);
    const starts = new Set([...usedLines].flatMap(index => lines[index]!.segments.flatMap(({ text, x0 }) => /\p{L}{3}/u.test(text) ? [-10, -5, 0, 5, 10].map(more => Math.round((x0 + more) / 5)) : [])));
    return { starts, first, sum: flow.steps.reduce((least, { concept, index }) => ['subtotal', 'total', 'tax'].includes(concept ?? '') && index > first ? Math.min(least, index) : least, Infinity) };
  }
  /** True for a fee in the table of the items, such as "Fuel surcharge | 81.00": its name starts where the names of the items start, and no subtotal is above it. */
  function isFeeItem(index: number): boolean {
    const name = lines[index]!.segments.find(({ text }) => labelIn(text, 'money')?.concept === 'fee');
    const { starts, sum } = itemPlace ??= placeOfItems();
    return name !== undefined && starts.has(Math.round(name.x0 / 5)) && index < sum;
  }
  /** What the document adds to the total, and no column has: a fee, and the rounding, which is often printed without its sign. */
  function extras(): { name: string; value: number }[] {
    const has = (concept: string): boolean => schema.columns.some(item => isNumeric(item) && conceptOf([item.name, ...(item.aliases ?? [])], 'money') === concept);
    /** The label in a row of boxes with the sums: "Net sales | Fuel surcharge | Total" above "904.24 | 5.00 | 909.24". */
    const boxOf = ({ index, segment, labelIndex }: Step): string | undefined => { const cell = lines[index]!.segments[segment]!, row = lines[labelIndex]!; return labelIndex === index - 1 && !headers.has(labelIndex) && row.segments.some(({ text }) => ['total', 'due'].includes(labelIn(text, 'money')?.concept ?? '')) ? row.segments.find(({ x0, x1 }) => x0 < cell.x1 && x1 > cell.x0)?.text : undefined; };
    const feeLabel = (item: Step): string | undefined => item.labelIndex === item.index ? lines[item.index]!.text : boxOf(item);
    const fees = has('fee') ? [] : flow.steps.filter(item => item.concept === 'fee' && feeLabel(item) !== undefined && !/\b(?:ship|deliver|freight|carriage|courier|post|handling|haul|transport|cart)/i.test(feeLabel(item)!) && !isFeeSentence(lines[item.index]!) && !isFeeItem(item.index));
    const fee = cents(fees.slice(0, 6).reduce((sum, { value }) => sum + value, 0)), round = has('rounding') ? 0 : flow.steps.findLast(item => item.concept === 'rounding' && Math.abs(item.value) < 1)?.value ?? 0;
    return [...(fee ? [{ name: 'fee', value: fee }] : []), ...(round ? [fee, 0].slice(fee ? 0 : 1).flatMap(more => [round, -round].map(value => ({ name: more ? 'fee + rounding' : 'rounding', value: cents(more + value) }))) : [])];
  }

  /** A payment or an earlier balance with any number behind it or below it, such as "Paid by card 30". Dates, terms and account numbers do not count. */
  function adjustment(settles: (index: number, paid: number | null) => boolean): { text: string } | undefined {
    // "All goods remain our property until paid in full."
    const PAYMENT = /\b(?:(?<!\b(?:until|unless|when|once|if|be)\s+)paid|(?<!\b(?:terms|conditions?|methods?|modes?|means|types?|forms?)\s+of\s+|\bwith\s+your\s+|\bfor\s+)payments?(?!\s+(?:terms?|methods?|due|within|upon|on\s+receipt|is|must|should|required|requested|net|days|instructions?|details|options?|ref\w*|address|information|questions?|portal|to(?!\s+date))\b)|pre-?paid|pre-?payments?|deposits?|down\s?payment|advances?|retainer|(?<!\b(?:goods|items?|units?|qty|quantity|orders?|materials?|parts?)\s)received(?!\s+by\s*(?:[:_]|$))|(?:previous|prior|opening|last|old|past)\s+(?:balance|due)|balance\s+(?:forward|brought\s+forward)|(?:balance|amount)\s+from|(?:carried|brought)\s+(?:forward|over)|amounts?\s+applied|gift\s+(?:cards?|certificates?)|vouchers?|credits?(?!\s*(?:(?:cards?|limits?|terms?|notes?|memos?|checks?|no|nr|number|ref\w*)\b|#))|less(?!\s+than|\W{1,4}(?:(?!early|prompt|cash|payment|settlement)[\w.]{1,20}%?\s{1,3})?(?:discounts?|rebates?|allowances?)\b))\b/i;
    const amountOf = (text: string): Amount | undefined => amountsIn(text).find(({ start, end, number, money }) => /[1-9]/.test(number)
      && (money || !(/^\d{4}$/.test(number) && /\b(?:visa|master\s?card|amex|american\s+express|discover|debit|credit|card)[\s.:#*x•]*$/i.test(text.slice(0, start)) || /^\s*(?:days?|months?|weeks?|hours?|hrs?|st|nd|rd|th)\b/i.test(text.slice(end)) || /(?:\bnet|#|\*|[x•]{2,}|\b(?:no|nr|number|ending|in|account|acct|iban|routing|phone|ref|reference|check|cheque|invoice|page|po))[\s.:#]*$|\b(?:account|acct|iban|routing|sort\s+code|bsb)\b[\s.:#\d-]{1,40}$/i.test(text.slice(0, start)))));
    // "Brought forward 1,250.00" between two items is the sum of the items above it, and not an earlier balance.
    const [firstItem, lastItem] = [Math.min(...usedLines), Math.max(...usedLines)];
    for (const [index, { segments, page, text: complete }] of outside.entries()) for (const [at, { text, x0, x1 }] of segments.entries()) {
      if (index > firstItem && index < lastItem && FROM_OTHER_PAGES.test(complete)) continue;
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
        // "Job No | 2924" on the next line is a number with its own label.
        const cells = below.page === page ? below.segments.filter((item, cell, all) => item.x0 < x1 && item.x1 > x0 && !(cell > 0 && /\p{L}{2}/u.test(all[cell - 1]!.text) && !amountsIn(item.text).some(amount => amount.money))) : [];
        // The amount under the next label belongs to that label.
        if (found || !cells.length) break;
        const label = cells.map(item => labelIn(item.text, 'money')).find(Boolean);
        found = cells.map(item => label ? item.text.slice(0, label.start) : item.text).filter(item => !/\p{L}/u.test(withoutCurrency(item))).map(amountOf).find(Boolean);
        if (label) break;
      }
      const plain = found && plainNumber(found.number, mark);
      if (found && !settles(index, plain ? Number(plain) : null)) return found;
    }
    return undefined;
  }

  /** The amounts that add up to the total, if the document has a clear one. */
  function partsOfTotal(): ReturnType<typeof pairsOf> {
    const [first] = ranks ??= rankTotals(outside, mark);
    return first && first.value > 0 && (checkTotal(ranks, first.value) || first.label) ? pairsOf(outside, mark, first.value) : [];
  }

  /** True for the company behind or below "Owned by" or "Operated by". */
  function owned({ index, segment, start }: Place): boolean {
    const { page, segments } = lines[index]!;
    return OWNER.test(start ? segments[segment]!.text.slice(0, start) : segments[segment - 1]?.text ?? (lines[index - 1]?.page === page ? lines[index - 1]!.text : ''));
  }

  /** True for a company that prints its registration number behind its name or on the next line. A brand can stand above it: "SUSHI Q", "Eden Foods Ltd", "(894996-D)". */
  function registered({ index, segment, start, end }: Place): boolean {
    const { page, segments } = lines[index]!;
    const { text, x0, x1 } = segments[segment]!;
    const above = lines.slice(0, index).flatMap(line => line.segments.map(item => squash(item.text)));
    if (owned({ index, segment, start, end })) return true;
    if (!ENDS_AS_COMPANY.test(text.slice(0, end)) || above.some(item => ENDS_AS_COMPANY.test(item))) return false;
    const next = lines[index + 1]?.page === page ? lines[index + 1]!.segments.filter(item => item.x0 < x1 && item.x1 > x0).map(item => item.text) : [];
    return [text.slice(end), segments[segment + 1]?.text ?? '', ...next].some(isRegistration);
  }

  /** The names at the top of a page that stand above their address, with no heading above them, and the number of lines below with a telephone number, a web address or a tax number. */
  function blocksWithAddress(): Block[] {
    const page = lines[0]?.page, found: Block[] = [];
    // The names stand above the items. A name with an address below them is the foot of the page.
    for (let index = 0; index < Math.min(lines.length, 60, ...usedLines) && lines[index]!.page === page; index++) if (!tableHeader(lines[index]!)) lines[index]!.segments.forEach(({ text, x0, x1 }, segment) => {
      // The lines of another column can stand between the lines of this one: "Account holder", "Issue date", "Tidewater Foods", "5 May 2026", "14 Mill Road".
      const rows = (way: 1 | -1): number[] => {
        const out: number[] = [];
        for (let at = index + way, apart = 0; out.length < 13 && apart < 2 && lines[at]?.page === page; at += way) if (lines[at]!.segments.some(item => item.x0 < x1 && item.x1 > x0)) { out.push(at); apart = 0; } else apart++;
        return out;
      };
      const below = rows(1), isApart = below.length > 1 && below.slice(0, 2).some((at, step) => at !== index + 1 + step);
      const lineAt = (at: number): number => (isApart && at > index ? below[at - index - 1] ?? -1 : at);
      const cell = (at: number): string => (lines[lineAt(at)]?.page === page ? lines[lineAt(at)]!.segments.find(item => Math.abs(item.x0 - x0) < 15)?.text : undefined) ?? '';
      const top = rows(-1)[0], heading = top === undefined ? undefined : lines[top]!.segments.findIndex(item => Math.abs(item.x0 - x0) < 15 && isCustomerHeading(item.text));
      // "Your Ref:" above a name or beside it says that it is a value.
      // "Total amount | $1,023.31" is a complete line of a slip above the name.
      const above = lines[index - 1]?.page === page ? lines[index - 1]!.segments : [], at = above.findIndex(item => Math.abs(item.x0 - x0) < 15);
      const isHeaded = heading !== undefined && heading >= 0, over = isHeaded ? lines[top!]!.segments[heading]!.text : at >= 0 && /\d/.test(above[at + 1]?.text ?? '') && (['code', 'date', 'money'] as const).some(kind => conceptOfName(above[at]!.text, kind)) ? '' : cell(index - 1);
      // A town below its street and above its postal code, or in an address whose lines end at the same right side.
      const isInside = lines[index - 1]?.page === page && lines[index - 1]!.segments.some(item => Math.abs(item.x1 - x1) < (lines[index]!.fromImage ? 8 : 3) && Math.abs(item.x0 - x0) >= 15 && (isPlace(item.text) || isStreet(item.text) || isBlockName(item.text)));
      if ((over && !isCustomerHeading(over) && !DOCUMENT_TITLE.test(over) && POSTCODE.test(cell(index + 1))) || isInside) return;
      const beside = lines[index]!.segments[segment - 1]?.text ?? '';
      if (beside && !labelIn(beside, 'party') && (/:\W*$/.test(beside) || PERSON.test(beside) || (['code', 'date', 'money'] as const).some(kind => labelIn(beside, kind)))) return;
      if (!isBlockName(text) || isCustomerHeading(text) || (isBlockName(over) && !isSenderLine(over) && !isCustomerHeading(over)) || (!DOCUMENT_TITLE.test(over) && !isCustomerHeading(over) && (/:\W*$/.test(over) || (['code', 'date', 'money'] as const).some(kind => conceptOfName(over, kind))) && !labelIn(over, 'party'))) return;
      // OCR can misread the street: "480 Commerce Bivd" above "3011 Bern".
      const isMisread = (at: number): boolean => Boolean(lines[at]?.fromImage) && ((/^\W*\d{1,5}\s+\p{Lu}/u.test(cell(at)) && isPlace(cell(at + 1))) || /^\W*[A-Z]{1,2}\d{1,2}[A-Z]?\s?\d[A-Z\d]{2,3}\W*$/.test(cell(at)));
      const place = [1, 2, 3].find(step => isPlace(cell(index + step)) || POSTCODE.test(cell(index + step)) || isMisread(index + step));
      if (!place || lines.slice(index + 1, index + place).some((_, step) => /:\W*$/.test(cell(index + 1 + step)) || ['ship-to', 'vendor', 'customer'].includes(labelIn(cell(index + 1 + step), 'party')?.concept ?? ''))) return;
      let end = index;
      while (cell(end + 1) && end < index + 12 && !(end > index + 1 && isPlace(cell(end)) && isBlockName(cell(end + 1)) && !POSTCODE.test(cell(end + 2)))) end++;
      const contacts = lines.slice(index + 1, end + 1).filter((_, at) => /@|www\.|\b(?:tel|phone|fax|mobile|tax\s+id|vat|abn|ein|gstin|company\s+no|reg)\b/i.test(cell(index + 1 + at))).length;
      found.push({ index, segment, end: isApart ? below[end - index - 1] ?? index : end, contacts, ...(isHeaded ? { heading: { index: top!, segment: heading } } : {}) });
    });
    return found;
  }

  function sellerPlaces(): Place[] {
    const vendor = schema.columns.filter(column => conceptOf([column.name, ...(column.aliases ?? [])], 'party') === 'vendor').map(({ name }) => raw.fields[name]?.find(item => item.value)?.value).find(Boolean);
    return vendor ? find(vendor, 'party', all) : [];
  }

  /** The customer in the window of an envelope: a name above its address, without a label. The document labels no customer, and no other name stands like that but the vendor. */
  function addressee(): Block | undefined {
    const blocks = blocksWithAddress(), from = sellerPlaces();
    const isAt = (block: { index: number; segment: number }, place: Place): boolean => block.index === place.index && block.segment === place.segment;
    const seller = blocks.find(block => from.some(place => isAt(block, place)));
    const free = blocks.filter(block => block !== seller && !from.some(place => isAt(block, place)) && (block.heading ? ['customer', null] : [null]).includes(labelFor(lines, block.index, block.segment, 0, 'party')));
    // "Account holder" or "Commissioned by" above one of the names says which one it is.
    const headed = free.filter(({ heading }) => heading), [own] = headed.length === 1 ? headed : free;
    if (!own || !from.length || (free.length > 1 && headed.length !== 1)) return undefined;
    // A slip at the top of the page names the vendor. Below it, the invoice begins with the vendor again.
    const isBelowSlip = from.some(item => item.index < own.index && onSlip(lines, item.index)) && from.filter(item => item.index <= own.index + 3).length > 1;
    if (onSlip(lines, own.index) && !isBelowSlip) return undefined;
    // "Attn: Dana Wells" below the name is a part of the block.
    const left = lines[own.index]!.segments[own.segment]!.x0, inside = (index: number, x0: number): boolean => index > own.index && index <= own.end && Math.abs(x0 - left) < 15;
    // "Travel to the client office" is an item.
    if (lines.some((line, index) => !usedLines.has(index) && line.segments.some(({ text, x0 }, segment) => !inside(index, x0) && !(own.heading?.index === index && own.heading.segment === segment) && isCustomerLabel(text)))) return undefined;
    // The vendor stands above the customer or has a label, or it is the one with the telephone number and the tax number.
    return own.heading !== undefined || from.some(item => item.index < own.index || labelFor(lines, item.index, item.segment, item.start, 'party') === 'vendor') || (seller && seller.contacts > 0 && !own.contacts) ? own : undefined;
  }

  /** True for a name above its own address at the top of a page where a heading shows the customer at another place, also with an address. No third name stands above an address without a heading. */
  function hasLetterhead(place: Place, value: string): boolean {
    if (!complete(place, 'party')) return false;
    const { page } = lines[place.index]!, cellOf = ({ index, segment }: { index: number; segment: number }) => lines[index]!.segments[segment]!;
    /** The next cells of the column in this direction, with the same left side, right side or middle. */
    const column = (at: { index: number; segment: number }, way: 1 | -1, count: number): string[] => {
      const { x0, x1 } = cellOf(at), out: string[] = [];
      for (let index = at.index + way, apart = 0; out.length < count && apart < 2 && lines[index]?.page === page; index += way) {
        const over = lines[index]!.segments.filter(cell => cell.x0 < x1 && cell.x1 > x0);
        const own = over.find(cell => Math.abs(cell.x0 - x0) < 15 || Math.abs(cell.x1 - x1) < 15 || Math.abs(cell.x0 + cell.x1 - x0 - x1) < 20) ?? (way < 0 ? over[0] : undefined);
        if (own) { out.push(own.text); apart = 0; } else if (over.length) break; else apart++;
      }
      return out;
    };
    const hasAddress = (at: { index: number; segment: number }): boolean => column(at, 1, 2).some(isPlace) || lines[at.index]!.segments.slice(at.segment + 1).some(({ text }) => isAddress(text));
    const isSame = (text: string): boolean => sameBrand(text, value);
    // "49 Quartz Yard" below a name is a line of its block.
    const isInside = (at: { index: number; segment: number }): boolean => { const [over] = column(at, -1, 1); return over !== undefined && isBlockName(over) && !isCustomerHeading(over) && !isSlipTitle(over); };
    const names = lines.slice(0, 16).flatMap((line, index) => (line.page !== page || tableHeader(line) || usedLines.has(index) ? [] : line.segments.flatMap(({ text }, segment) => (isBlockName(text) && !isCustomerHeading(text) && !isSame(text) && hasAddress({ index, segment }) && !isInside({ index, segment }) ? [{ index, segment }] : []))));
    const isPayer = (at: { index: number; segment: number }): boolean => labelFor(lines, at.index, at.segment, 0, 'party') === 'customer' || column(at, -1, 1).some(isCustomerHeading);
    const [over] = column(place, -1, 1);
    return names.some(isPayer) && names.every(at => isPayer(at) || labelFor(lines, at.index, at.segment, 0, 'party') !== null) && hasAddress(place) && !isPayer(place) && !(over !== undefined && !isSlipTitle(over) && isRivalName(over, value));
  }

  /** The name behind or below "Bill To:", or in the window of an envelope, if it is not the vendor. */
  function namedCustomer(): string | undefined {
    const seller = sellerPlaces();
    for (const [index, line] of lines.slice(0, 200).entries()) for (const [segment, { text }] of line.segments.entries()) {
      const label = labelIn(text, 'party'), start = label ? text.length - text.slice(label.end).replace(/^[\s:.#-]+/, '').length : 0, name = text.slice(start);
      if ((label && (label.concept !== 'customer' || label.start > 3 || isNumberLabel(text))) || !isBlockName(name) || (line.fromImage && isScrap(name)) || seller.some(place => place.index === index && place.segment === segment)) continue;
      if (labelFor(lines, index, segment, start, 'party', true) === 'customer') return squash(name);
    }
    const own = addressee();
    return own && squash(lines[own.index]!.segments[own.segment]!.text);
  }

  /** True for a name behind "Attn:" if the document shows the customer at another place: with a label, above its address, or above this line in the same block. */
  function isContact({ index, segment }: Place): boolean {
    const { page, segments } = lines[index]!, { x0, x1 } = segments[segment]!, own = addressee();
    if (own && (own.index !== index || own.segment !== segment)) return true;
    // "Accounts Payable" beside the name of a delivery is the department of another block.
    if (lines[index - 1]?.page === page && lines[index - 1]!.segments.some(cell => cell.x0 < x1 && cell.x1 > x0 && labelIn(cell.text, 'party')?.concept === 'ship-to')) return true;
    if (lines.some((line, at) => line.segments.some(({ text }, cell) => (at !== index || cell !== segment) && isCustomerLabel(text)))) return true;
    return [index - 1, index + 1].some(at => lines[at]?.page === page && lines[at]!.segments.some(({ text, x0: left }) => Math.abs(left - x0) < 15 && isBlockName(text)));
  }

  /** The name that the document gives as the vendor, with "Vendor:", "Remit to:", "Checks payable to" and similar words, if it is not this one. */
  function otherVendor(value: string): string | undefined {
    const labels: string[] = [], phrases: string[] = [];
    // "Billed by:" above "Terra Nova" above "Landscapes" names the complete one.
    const wrapped = find(value, 'party', all).flatMap(({ joined }) => joined && joined.cells.length > 1 ? [squash(lines[joined.cells[0]!.index]!.segments[joined.cells[0]!.segment]!.text)] : []);
    for (const [index, line] of lines.entries()) for (const [segment, { text, x0, x1 }] of line.segments.entries()) {
      const slip = /^\W*(?:to|from)\s*(?::|$)/i.test(text) && onSlip(lines, index);
      const label = slip ? null : /^\W*(?:vendor|seller|supplier|merchant|sold\s+by|issued\s+by|bill(?:ed)?\s+from|from)(?:\s+name)?\s*(:?)\s*(.*)$/i.exec(text);
      const phrase = slip ? /^\W*to\s*:?\s*(.*)$/i.exec(text) : /\b(?:invoiced?\s+(?:from|by)|(?:sold|issued|billed)\s+(?:from|by)|payee|remittance|(?:remit(?:tance)?(?:\s+(?:all\s+)?(?:payments?|checks?|cheques?))?|send\s+(?:all\s+|your\s+)?(?:payments?|checks?|cheques?|remittances?))\s+to|payable\s+to|pay\s+to(?:\s+the\s+order\s+of)?|thank\s+you\s+for\s+(?:choosing|visiting|shopping\s+(?:at|with)))\s*:?\s*(.*)$/i.exec(text);
      if ((!phrase && (!label || (!label[1] && label[2]))) || (phrase && isSlipTitle(text))) continue;
      const below = lines[index + 1]?.page === line.page ? lines[index + 1]!.segments.find(item => item.x0 < x1 && item.x1 > x0)?.text : undefined;
      // "Remit to: | Amount Due $45.00" has the name in the next line.
      const beside = line.segments[segment + 1]?.text;
      const alone = !(phrase ? phrase[1] : label![2])?.trim();
      const name = squash((phrase ? phrase[1] : label![2]) || (beside && !isFilledField(beside) && !labelIn(beside, 'party') && !(alone && headsBlock(lines, index, segment)) ? beside : below) || '');
      // "Dock" in "Birch Supply, 12 Dock Street" is no label.
      const code = labelIn(name, 'code');
      if ((name.match(/\p{L}/gu)?.length ?? 0) < 3 || datesIn(name).length || (/^\W*\d/.test(name) && isAddress(name)) || (code && (code.concept !== 'place' || code.start < 3))) continue;
      // "Remit to: PO Box 12" and "payable to us" have no name.
      if (phrase && (/^\W*(?:\d|p\.?\s?o\.?\s+box|\p{Ll})/u.test(name) || /^\W*p\.?\s?o\.?\s+box/i.test(name) || /\b(?:address|above|below|following|accounts?|bank|us|our|lock\s?box|billing|accounting|finance|treasury|collections|department|dept|office)\b|@|www\.|https?:/i.test(name))) continue;
      // "Thank you for choosing Alder" is said by Alder Electric.
      if (phrase && greeted(text) && sameBrand(name, value)) continue;
      (phrase ? phrases : labels).push(wrapped.includes(name) ? value : name);
    }
    // One name can have "Inc." and the other not. "Alder Electric West" is another name, and so are "Alder Inc" and "Alder LLC".
    const key = (name: string): string => normalizeName(name).replace(/^the /, '');
    const [wanted, suffix] = [key(value), (rest: string): boolean => !rest || (COMPANY_SUFFIX.test(rest) && rest.trim().split(' ').length === 1)];
    // "Remit to: Alder Electric, 12 Main St" continues after the name. "Alder Electric West" and "Alder Electric and Sons" are longer names.
    const continues = (name: string): boolean => {
      if (!name.toLowerCase().startsWith(squash(value).toLowerCase())) return false;
      const rest = name.slice(squash(value).length);
      const company = COMPANY_SUFFIX.exec(rest)?.[0];
      // OCR lost the comma: "Remit to: Alder Electric, Inc. 12 Main St, Dayton, OH 45402".
      if (/^\s\d/.test(rest) && isAddressBehind(rest)) return true;
      if (company && ENDS_AS_COMPANY.test(value)) return false;
      return /^\s*(?:$|[;(|,]|[-–]\s|[.!?](?:\s|$))|^\s(?!(?:and|of|de|du|et|und|y)\b)\p{Ll}/u.test(company ? rest.slice(company.length).replace(/^\./, '') : rest);
    };
    const same = (name: string): boolean => continues(name) || (key(name).startsWith(wanted) && suffix(key(name).slice(wanted.length))) || (wanted.startsWith(key(name)) && suffix(wanted.slice(key(name).length)));
    const names = labels.length ? labels : phrases;
    return names.some(same) ? undefined : names[0];
  }

  /** "Labor | Total | 45.00", and then "Everything together | 75.00": a larger amount without a known label can be the total. Cash and its change, and a table of tips, cannot. */
  function largerBelow(from: Place, total: number): string | undefined {
    const amounts = outside.slice(from.index + 1).flatMap((line, at) => line.segments.flatMap(({ text }, segment) => amountsIn(text).filter(item => item.money).map(item => ({ index: from.index + 1 + at, segment, text: item.text, start: item.start, value: Number(plainNumber(item.number, mark)), percent: /%/.test(line.text) }))));
    const larger = amounts.find(item => item.value > total + 0.055 && (!ranks?.length || ranks.some(rank => rank.points > -50 && near(rank.value, item.value))) && !item.percent && labelAt(outside, item.index, item.segment, item.start, 'money') === null);
    return larger && !amounts.some(item => (item.index >= larger.index && near(item.value, larger.value - total)) || near(item.value, larger.value + total)) ? larger.text : undefined;
  }

  /** False if a number has only "#" in front of it, and no title such as "Invoice" on the same line or directly above it. */
  function titled({ index, segment, start }: Place): boolean {
    const label = labelAt(lines, index, segment, start, 'code');
    if (!label || /\p{L}/u.test(label.text)) return true;
    return [index, index - 1, index - 2].some(at => lines[at]?.page === lines[index]!.page && lines[at]!.segments.some(({ text }) => DOCUMENT_TITLE.test(text) || hasOwnLabel(text.replace(/#/g, ' '))));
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

  /** True for a name behind or below the label of something else, such as "Cashier:" or "Account name". */
  function underLabel({ index, segment, start }: Place): boolean {
    const { page, segments } = lines[index]!;
    const front = segments[segment]!.text.slice(0, start) || segments[segment - 1]?.text;
    return [front ?? '', ...(lines[index - 1]?.page === page ? cellsAt(lines, index - 1, segments[segment]!, page) : [])].some(text => /\p{L}.*:\W*$|(?<!\p{L})(?:name|by|to)\W*$/iu.test(text) && !isIntro(text));
  }

  /** True for a name with a store number, a telephone number, an address or a time in the same cell. */
  function surrounded({ index, segment, start, end }: Place): boolean {
    const { text } = lines[index]!.segments[segment]!;
    return !COMPANY_SUFFIX.test(text.slice(end)) && isExtra(text.slice(0, start), text.slice(end));
  }

  /** False if the value is cut out of a longer name or number. */
  function complete({ index, segment, start, end, joined }: Place, kind: Kind): boolean {
    if (joined) return true;
    const { text } = lines[index]!.segments[segment]!;
    const [before, after] = [text.slice(0, start), kind === 'party' ? text.slice(end).replace(CONTACT, '') : text.slice(end)];
    const labelEnd = kind === 'party' ? labelIn(before, 'party')?.end : undefined;
    // "Merchant Cafe" is a name, so a label of one word needs a mark behind it.
    const labeled = labelEnd !== undefined && (/\s(?:to|from|by|of|for|address)\W*$|^\W*(?:to|from)\W*$|[:|#-]\s*$/i.test(before.slice(0, labelEnd)) || /^\s*[:|–-]/.test(before.slice(labelEnd)));
    // "Ij Tapweld Mechanical Inc.": OCR makes letters from a logo. No word and no initials look like that.
    const isLogo = kind === 'party' && lines[index]!.fromImage && index < 4 && /^\W*(?:[^\P{Lu}AEIOUY][^\P{Ll}aeiouy]|\p{Lu}[jqv])\s+$/u.test(before) && !/^\W*(?:mc|st|dr|mr|ms|sr|jr|ft|mt|pt|rt)\s/i.test(before);
    const lead = labeled ? before.slice(labelEnd) : isLogo || (kind === 'party' && VENDOR_INTRO.test(before)) ? '' : before;
    if (COMPANY_SUFFIX.test(after)) return false;
    // The search already needs a complete token, but "2026 0781" is one number with a space.
    // In "SI 1001" the letters are a part of the number.
    if (kind === 'code' && /\p{L}/u.test(before.slice(labelIn(before, 'code')?.end ?? 0))) return false;
    if (kind === 'code' && /^ \p{L}{1,2}\W*$/u.test(after)) return false;
    // The letters can stand in their own column, as in "Invoice # | SI | 1001". In "Bill to: | Inv #: | 1001", the first cell is the heading of an address.
    const { segments } = lines[index]!;
    const [outer, prefix] = [segments[segment - 2]?.text ?? '', segments[segment - 1]?.text ?? ''];
    // Under "Status | Invoice #", the cell "Open" has its own header, and "PO # 55" has its own number.
    const over = (at: number): string[] => segments[at] ? cellsAt(lines, index - 1, segments[at]!, lines[index]!.page) : [];
    const headed = over(segment).some(item => labelIn(item, 'code')) && over(segment - 1).length > 0 && over(segment - 1)[0] !== over(segment)[0];
    if (kind === 'code' && !headed && !/[\p{L}\p{N}]/u.test(before) && /^\W*\p{L}{1,5}\W*$/u.test(prefix) && (!labelIn(prefix, 'code') || (labelIn(outer, 'code') && !/\d|\b(?:to|for|from|by|address)\W*$/i.test(outer)))) return false;
    const tail = kind === 'code' && !/[\p{L}\p{N}]/u.test(before) ? /(?:[#:]|\b(?:number|num|no|nbr|nr|id)\b)[\s.:#]*(\p{L}{1,6})\W*$/iu.exec(prefix)?.[1] : undefined;
    if (tail && !/^(?:number|num|no|nbr|nr|id)$/i.test(tail)) return false;
    if (kind === 'code' && !/[\p{L}\p{N}]/u.test(after) && /^(?:\W*\p{L}{1,2}\W*|[-/]\s*[\p{L}\p{N}]+)$/u.test(segments[segment + 1]?.text ?? '') && !labelIn(segments[segment + 1]!.text, 'code')) return false;
    // "Invoice # | 2026 | 0781" is one number in two columns.
    const beside = /\p{L}|#/u.test(before) || (!/[\p{L}\p{N}]/u.test(before) && !headed && !/\p{N}/u.test(prefix) && labelIn(prefix, 'code'));
    // OCR reads a spot as one digit. Far from the number it is not a part of it.
    const own = segments[segment]!, next = segments[segment + 1], spot = next !== undefined && lines[index]!.fromImage && /^\W*\d\W*$/.test(next.text) && next.x0 - own.x1 > 12 * (own.x1 - own.x0) / Math.max(1, own.text.length);
    if (kind === 'code' && beside && !spot && !/[\p{L}\p{N}]/u.test(after) && /^\W*\d[\d\s-]*$/.test(next?.text ?? '') && !datesIn(next!.text).length) return false;
    // "1001 - B" and "2026- 1001" are one number too, and so is "INV | 1001" under the label "Invoice #".
    if (kind === 'code' && (/^\s+[-/]\s*[\p{L}\p{N}]{1,3}\W*$/u.test(after) || /\p{N}[-/]\s+$/u.test(before))) return false;
    if (kind === 'code' && !before.trim() && !labelIn(outer, 'code') && /^\W*\p{L}{1,5}\W*$/u.test(prefix) && !headed && over(segment - 1).some(hasOwnLabel)) return false;
    if (kind === 'code' && !beside && !/[\p{L}\p{N}]/u.test(after) && /^\W*\d[\d-]*$/.test(segments[segment + 1]?.text ?? '') && !over(segment + 1).length && over(segment).some(item => labelIn(item, 'code'))) return false;
    if (kind === 'code') return !(/^ [\p{L}\p{N}-]*\d/u.test(after) && !datesIn(after.trim()).some(date => date.start === 0)) && !/\d $/.test(before);
    const startsClean = !/[\p{L}\p{N}&]/u.test(lead) || /[:|]\s*$/.test(before) || (kind === 'party' && /^\W*#\d+\s+$/.test(lead));
    // "Alder Ltd - 12 Main Street - Dayton, OH 45402" is a name with its address.
    if (kind === 'party' && startsClean && /^\s*[·•|–-]\s/.test(after) && isReturnAddress(text.slice(start))) return true;
    if (kind === 'party' && startsClean && index < 5 && lines[index]!.fromImage && isAddressBehind(after)) return true;
    if (kind === 'party' && startsClean && (DOCUMENT_TITLE.test(after) || /^\W+\d{5,}\W*$/.test(after) || (ENDS_AS_COMPANY.test(text.slice(start, end)) && isRegistration(after.replace(/\([A-Z]{2,5}\)\W*$/, ''))))) return true;
    return startsClean && (!/[\p{L}\p{N}&]/u.test(after) || /^\s*[,;|(]/.test(after));
  }

  /** True if a labeled payment and the labeled rest show this total. */
  function isPaidOff(total: number): boolean {
    const [paid, rests] = [['paid'], ['balance', 'due']].map(names => flow.steps.filter(item => names.includes(item.concept ?? '')).map(item => Math.abs(item.value))) as [number[], number[]];
    return paid.some(value => value > 0 && rests.some(rest => near(total - value, rest)));
  }

  /** The number of different currencies beside the amounts. */
  function currencies(): number { return new Set([...symbols].map(currencyCode).filter(Boolean)).size; }

  /** The currencies of the signs in the amounts that the model copied. */
  function copiedCurrencies(): Set<string> {
    const values = [...schema.columns.filter(isNumeric).flatMap(({ name }) => (raw.fields[name] ?? []).map(({ value }) => value)), ...(schema.children ?? []).flatMap(child => (raw.children[child.name] ?? []).flatMap(({ cells }) => child.columns.filter(isNumeric).map(({ name }) => cells[name] ?? null)))];
    return new Set(values.flatMap(value => { const symbol = value ? amountsIn(value)[0]?.symbol?.toUpperCase() : undefined, code = symbol ? currencyCode(symbol) : null; return code ? [code] : []; }));
  }

  /** True for "3 | £784,64 | €2 353,92": the quantity times the price is the amount, and the two have different signs. */
  function isOneCurrency({ segments }: Line): boolean {
    const amounts = segments.flatMap(({ text }) => amountsIn(text).map(({ number, symbol }) => ({ symbol, value: Number(plainNumber(number, mark) ?? NaN) })));
    return amounts.some((price, at) => price.symbol && amounts.slice(at + 1).some(amount => amount.symbol && amount.symbol !== price.symbol && amounts.slice(0, at).some(count => !count.symbol && Number.isInteger(count.value) && count.value > 0 && near(count.value * price.value, amount.value))));
  }

  function currencyField(column: SchemaColumn): void {
    // A lone "$" at the top of the column of prices, and "CAD" beside each amount.
    const named = [...symbols].filter(symbol => symbol !== '$');
    if (symbols.has('$') && named.length === 1 && DOLLARS.test(currencyCode(named[0]!) ?? '') && !lines.some(({ segments }) => segments.some(({ text }) => amountsIn(text).some(({ symbol }) => symbol === '$')))) symbols.delete('$');
    // OCR takes "€" for "£" in worn print. "3 x £784,64 = €2 353,92" in the row of an item shows that the two signs are one currency, and the model saw which one.
    const seen = (raw.fields[column.name] ?? []).map(({ value }) => value && currencyCode(value.trim().toUpperCase())).find(Boolean), both = [...symbols].filter(symbol => symbol === '€' || symbol === '£');
    if (both.length === 2 && [...usedLines].some(index => lines[index]!.fromImage && isOneCurrency(lines[index]!)) && copiedCurrencies().size < 2) for (const symbol of both) if (['EUR', 'GBP'].includes(seen ?? '') && currencyCode(symbol) !== seen) symbols.delete(symbol);
    const codes = new Set([...symbols].map(currencyCode));
    // "$" is the dollar that the document names, if it names one only.
    const dollars = [...codes].filter(code => code && DOLLARS.test(code));
    if (!assume.dollar && dollars.length === 1 && [...symbols].every(symbol => symbol === '$' || currencyCode(symbol) !== null)) codes.delete(null);
    const answer = raw.fields[column.name]?.find(item => item.value)?.value ?? null;
    // India's two taxes of one state are in rupees, and OCR and some fonts lose the sign "₹".
    const isIndian = /^\W*(?:INR|₹|Rs\.?)\W*$/i.test(answer ?? '') && lines.some(({ segments }) => segments.some(({ text }) => /\b(?:CGST|SGST|UTGST)\b/.test(text) && labelIn(text, 'money')?.concept === 'tax'));
    if (!symbols.size && isIndian) { const result = convert(column, 'INR', column.name, 'INR'); if (result) data[column.name] = result.value; return; }
    if (!symbols.size) {
      if (answer) add(column.name, 'not-found', 'The document shows no currency next to its amounts.', answer);
      else if (column.required) add(column.name, 'missing', 'The document shows no currency.');
      return;
    }
    const only = [...codes].find(Boolean);
    if (codes.size > 1 || !only) return add(column.name, codes.size > 1 ? 'conflict' : 'ambiguous', codes.size > 1 ? `The document shows several currencies: ${[...symbols].join(', ')}.` : `"${[...symbols][0]}" does not show which currency it is.${symbols.has('$') ? ' Set assume.dollar.' : ''}`, [...symbols].join(', '));
    // OCR reads "AUD" as "XUD", and the model read "USD".
    const said = answer ? currencyCode(answer.trim().toUpperCase()) : null;
    if (said && said !== only && [...symbols].every(symbol => symbol === only) && !lines.some(({ text }) => text.toUpperCase().includes(only))) return add(column.name, 'conflict', `The document can show ${only}, and the model read ${said}.`, said);
    // The model sees "₹38.50" in the picture, and OCR reads "$38.50".
    const copied = fromImage && symbols.size === 1 && answer ? copiedCurrencies() : new Set<string>(), other = [...copied].find(code => code !== only);
    if (other && !copied.has(only) && said === other) return add(column.name, 'conflict', `The document shows ${[...symbols][0]}, and the model read ${other}.`, other);
    const result = convert(column, only, column.name, only);
    if (result) data[column.name] = result.value;
  }
  function currencyCode(symbol: string): string | null {
    return ({ '$': ownDollar ?? assume.dollar ?? null, 'US$': 'USD', 'C$': 'CAD', 'CA$': 'CAD', 'A$': 'AUD', 'AU$': 'AUD', 'NZ$': 'NZD', 'HK$': 'HKD', 'R$': 'BRL', 'S$': 'SGD', 'MX$': 'MXN', 'NT$': 'TWD', '€': 'EUR', '£': 'GBP', '¥': null, '₹': 'INR', '₩': 'KRW', '₱': 'PHP', '₫': 'VND', '₪': 'ILS', '₺': 'TRY', '₴': 'UAH', '₦': 'NGN', '฿': 'THB', '₽': 'RUB', 'ZŁ': 'PLN', 'KČ': 'CZK', 'RM': 'MYR', 'KSH': 'KES', 'KSHS': 'KES', 'DH': 'AED', 'DHS': 'AED', 'TK': 'BDT', 'FT': 'HUF', 'LE': 'EGP', 'L.E': 'EGP', 'L.E.': 'EGP', 'SR': 'SAR', 'QR': 'QAR', 'TL': 'TRY', 'KD': 'KWD', 'BD': 'BHD', 'JD': 'JOD', 'RO': 'OMR', 'R.O': 'OMR', 'R.O.': 'OMR', 'RP': 'IDR', 'RP.': 'IDR', 'Đ': 'VND', '円': 'JPY', '원': 'KRW', '元': 'CNY', 'EURO': 'EUR', 'EUROS': 'EUR' } as Record<string, string | null>)[symbol] ?? (CURRENCIES.has(symbol) ? symbol : null);
  }
  if (!schema.columns.some(column => /currency/.test(normalizeName(column.name)))) {
    const foreign = [...symbols].filter(symbol => symbol !== '$' && currencyCode(symbol) !== (assume.dollar ?? 'USD'));
    if (foreign.length) add(null, 'currency', `The amounts are in ${foreign.join(', ')}, and the schema has no currency column.`);
  }

  // "Value of Goods 3,600.00" below the items is the subtotal if it passed as one, and not a missed item. The total is not an item too.
  const summed = new Set([...cited].filter(([, paths]) => paths.some(path => ['subtotal', 'total'].includes(conceptOf([path], 'money') ?? '') && data[path] !== null)).map(([key]) => Number(key.split(':')[0])));
  // The row "1.5 | 20.00 | 30.00" stays an item, also if the subtotal of the only item is 30.00 too.
  const isRow = (index: number): boolean => {
    const numbers = lines[index]!.segments.flatMap(({ text }) => amountsIn(text).map(({ number }) => Number(plainNumber(number, mark) ?? NaN)));
    const amount = numbers.pop();
    return amount !== undefined && numbers.some((one, at) => numbers.slice(at + 1).some(two => near(one * two, amount)));
  };
  for (let at = review.length - 1; at >= 0; at--) if (unusedAmounts.has(review[at]!) && summed.has(unusedAmounts.get(review[at]!)!) && !isRow(unusedAmounts.get(review[at]!)!)) review.splice(at, 1);
  // Two fields cannot come from one printed value.
  for (const [key, paths] of cited) {
    if (paths.length < 2) continue;
    // "Total due" fits a total and a balance. The document does not show a separate balance, so only the total keeps it.
    const [index, segment, start] = key.split(':').map(Number) as [number, number, number];
    const total = paths.find(path => conceptOf([path], 'money') === 'total');
    const label = labelFor(outside, index, segment, start, 'money');
    if (total && (label === 'due' || label === 'balance') && paths.every(path => ['total', 'balance', 'due'].includes(conceptOf([path], 'money') ?? ''))) {
      // If "Balance due" is the only amount to pay, and it passed the checks of the total, it is both.
      if (label === 'balance') continue;
      for (const path of paths) if (path !== total) { data[path] = null; delete sources[path]; }
      continue;
    }
    for (const path of paths) {
      if (path.includes('[') || data[path] === null || raw.agreed?.has(path)) continue;
      add(path, 'same-source', `${paths.filter(other => other !== path).join(', ')} comes from the same printed value.`, String(data[path]));
      data[path] = null;
    }
  }
  // "Total 45.00", and "Pay this amount: 45.00" on the payment slip: a model can return the total as the balance too. If nothing was paid
  // and no amount is called a balance, the two are the same. The balance stays only if the document asks for the amount in another place.
  const [totalPath, balancePath] = ['total', 'balance'].map(concept => schema.columns.find(column => isNumeric(column) && conceptOf([column.name, ...(column.aliases ?? [])], 'money') === concept)?.name);
  const twice = review.find(entry => entry.path === balancePath && entry.reason === 'label-mismatch' && entry.candidate);
  if (totalPath && balancePath && twice && typeof data[totalPath] === 'number' && sameValue(twice.candidate!, String(data[totalPath]), 'money') && !money.some(({ concept, text, index }) => ['balance', 'due', 'paid', 'previous', 'tendered'].includes(concept ?? '') && /[1-9]/.test(text) && !(index < Math.max(...usedLines) && CARRIED.test(lines[index]!.text)))) {
    const totalLines = new Set([...cited].filter(([, paths]) => paths.includes(totalPath)).map(([key]) => Number(key.split(':')[0])));
    const asked = lines.findIndex((line, index) => !totalLines.has(index) && /\b(?:pay|remit|owe)\b/i.test(line.text) && line.segments.some(({ text }) => amountsIn(text).some(amount => sameValue(amount.text, twice.candidate!, 'money'))));
    review.splice(review.indexOf(twice), 1);
    if (asked >= 0) { data[balancePath] = data[totalPath]!; sources[balancePath] = sourceOf({ index: asked, segment: 0, start: 0, end: 0 }); }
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

  const taxes = severalTaxes();
  sumOfItems(checkTotals(schema, data, children, review.filter(entry => !unusedAmounts.has(entry)), lines, extras()));
  // If the items add up to the printed subtotal, and the parts to the total, no item is missing. The other amounts mean something else.
  if (unusedAmounts.size) {
    const others = review.filter(entry => !unusedAmounts.has(entry));
    const sums = checkTotals(schema, data, children, others, lines, extras());
    if (sums.every(({ ok }) => ok) && sums.some(({ sum }) => sum.some(name => name.includes('.')))) review.splice(0, review.length, ...others);
  }
  // A box without an amount is empty, and not misread, if the printed subtotal or the items, and the other parts, give the printed total without it.
  if (emptyBoxes.size) {
    const others = review.filter(entry => !emptyBoxes.has(entry));
    const isPrinted = (name: string): boolean => typeof data[name] === 'number' && !others.some(entry => entry.path === name);
    if (checkTotals(schema, data, children, others, lines, extras()).some(({ equals, sum, ok }) => ok && isPrinted(equals) && conceptOf([equals], 'money') === 'total' && sum.some(name => (conceptOf([name], 'money') === 'subtotal' && isPrinted(name)) || (name.includes('.') && !others.some(({ path }) => path?.startsWith(name.split('.')[0]!)))))) review.splice(0, review.length, ...others);
  }
  const checks = checkTotals(schema, data, children, review, lines, extras(), flow.steps.find(({ concept }) => concept === 'previous')?.value ?? null);
  for (const check of checks) if (check.ok === false) {
    // If the readings agree on the total, one of its parts has another meaning. If they agree on all, the document itself does not add up.
    const parts = check.sum.map(name => name.replace(/^-/, ''));
    // A total below the subtotal, without a discount, can be the part that was paid with one card.
    const small = parts.some(name => typeof data[name] === 'number' && conceptOf([name], 'money') === 'subtotal' && (data[name] as number) - (check.actual ?? Infinity) > 0.055) && !check.sum.some(name => name.startsWith('-'));
    // With two taxes, all readings can give the first one only.
    const path = small ? check.equals : [check.equals, ...parts.map(name => name.split('.')[0]!)].find(name => !raw.agreed?.has(name)) ?? (taxes && check.sum.includes(taxes) ? taxes : undefined);
    if (path) add(path, 'total-mismatch', `${check.equals} is ${check.actual}, but ${check.sum.join(' + ')} is ${check.expected}.`, String(data[path] ?? check.actual));
  }

  const title = lines.slice(0, 12).some(line => line.segments.some(({ text }) => /^\W*(?:[\p{L}\p{N}.,&-]+\s+){0,4}credit\s+(?:note|memo)\b|^\W*(?:(?:sales|customer|cash|tax)\s+)?refund(?:\s+(?:receipt|slip|note|invoice|voucher|ticket))?\W*$/iu.test(text)));
  const total = schema.columns.find(column => isNumeric(column) && conceptOf([column.name, ...(column.aliases ?? [])], 'money') === 'total');
  if (title && total && typeof data[total.name] === 'number' && (data[total.name] as number) > 0) add(total.name, 'credit-sign', 'This is a credit note, but its total is printed as a positive amount.', String(data[total.name]));
  return { data, children, sources, review, checks };
}

const cents = (value: number): number => Math.round(value * 100) / 100;

/** Compares the totals. It reports a difference and changes nothing. */
function checkTotals(schema: TableSchema, data: OutputRow, children: CheckedRecord['children'], review: RecordReview[], lines: Line[], extras: { name: string; value: number }[], before: number | null = null): TotalResult[] {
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
      const included = lines.some(line => [line, ...line.segments].some(({ text }) => labelIn(text, 'money')?.concept === 'tax-included'));
      const build = (minus: boolean, tax: boolean) => {
        const parts = used.filter(item => tax || item.concept !== 'tax');
        return { sum: [baseName, ...(minus && less ? [`-${names.discount}`] : []), ...parts.map(item => item.name)], expected: cents(base! - (minus ? less : 0) + parts.reduce((sum, item) => sum + (item.amount as number), 0)) };
      };
      options = [];
      for (const minus of discountInSubtotal === null ? [true, false] : [!discountInSubtotal]) {
        // "GST 10% 7.81" above "Total incl. GST 85.94": the tax is in the total and not in the subtotal.
        options.push(...included ? [build(minus, false), build(minus, true)] : [build(minus, true)]);
        if (!less) break;
      }
      options.push(...options.flatMap(({ sum, expected }) => extras.map(({ name, value }) => ({ sum: [...sum, name], expected: cents(expected + value) }))));
    }
    compare(names.total, options, total);
  }
  if (names.balance && names.total && value('balance') !== null && total !== null) {
    const paid = value('paid');
    const parts = [names.total, ...(names.paid ? [`-${names.paid}`] : [])];
    compare(names.balance, total === undefined || paid === undefined ? null : [{ sum: parts, expected: cents(total - Math.abs(paid ?? 0)) }, ...(before === null ? [] : [{ sum: [...parts, 'previous balance'], expected: cents(total - Math.abs(paid ?? 0) + before) }])], value('balance'));
  }
  return results;
}
