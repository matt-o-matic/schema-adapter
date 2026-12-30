// Asks the model a second time about the values that did not pass the checks, and compares the answers. The second question does
// not show the first answer. Two equal answers show what an unknown label means, or which word OCR misread. The lines get the
// known label or the correct word, and then all checks run again: the other amounts, the columns and the sums must still agree.
import { distance, fitsSeries, hasOtherDigits, hasSameForm, hasUnknownLetters, looksSame, shape, withLetters } from './lookalike.js';
import { amountsIn, codeSpots, conceptOf, datesIn, isSlipTitle, labelFor, labelIn, remembering, withoutWeekday, type Kind } from './labels.js';
import { throwIfAborted } from '../errors.js';
import { normalizeName } from '../names.js';
import type { ModelProvider, ModelResponse, SchemaColumn, TableSchema } from '../types.js';
import { LabelMeanings, type PrintedLabel } from './label-meaning.js';
import type { Line, Page } from './pages.js';
import { DOCUMENT_TITLE, isAddress, isCustomerHeading, isPlace, isScrap } from './parties.js';
import { rowsOf } from './reading.js';
import { askAgain, boxesOf, formsOfVendors, markDoubt, numbersOfVendors, type Box, type Look, type Question, type Reading } from './second-look.js';
import { compact, formOf } from './repair.js';
import { pool } from './split.js';
import { tableHeader } from './table-header.js';
import type { Assume, CheckedRecord, RawRecord, RecordReview, ReviewReason } from './verify.js';

type ValueKind = Question['kind'];
interface Target {
  path: string;
  column: SchemaColumn;
  kind: ValueKind;
  concept: string | null;
  reasons: Set<ReviewReason>;
  candidate: string | null;
  /** For a line item: the name of the child table and the position of the row. */
  child?: string;
  row?: number;
}

/** Reasons that say that OCR and the model read a different text. The other ones say that the meaning of the value is not clear. */
const READING = new Set<ReviewReason>(['not-found', 'not-readable', 'partial-text', 'number-differs']);
const MEANING = new Set<ReviewReason>(['no-label', 'label-mismatch', 'conflict', 'maybe-missed', 'missing', 'same-source', 'ambiguous']);
/** A label that this package knows, for each concept. */
const LABELS: Record<Kind, Record<string, string>> = {
  money: { subtotal: 'Subtotal', total: 'Total', due: 'Amount due', tax: 'Tax', shipping: 'Shipping', discount: 'Discount', tip: 'Tip', paid: 'Amount paid', balance: 'Balance', fee: 'Fee' },
  date: { issue: 'Invoice date', date: 'Date', due: 'Due date' },
  code: { order: 'PO number', invoice: 'Invoice number', quote: 'Quote number', receipt: 'Receipt number', document: 'Document number' },
  party: { vendor: 'Vendor', customer: 'Bill to' },
  cell: { quantity: 'Qty', price: 'Unit price', amount: 'Amount', description: 'Description', discount: 'Discount', tax: 'Tax', code: 'Item code', date: 'Date' }
};
/** Words of a date that is not the date of the document, and words of a date that is not the due date. */
const OTHER_DATES: Record<string, RegExp> = {
  issue: /\b(?:due|pay\w*|ship\w*|deliver\w*|order\w*|start\w*|begin\w*|end\w*|print\w*|expir\w*|valid\w*|service|period|from|until|to|receiv\w*|deadline|settle\w*|remit\w*|paid)\b/i,
  due: /\b(?:ship\w*|deliver\w*|order\w*|issue\w*|start\w*|begin\w*|end\w*|print\w*|expir\w*|valid\w*|service|period|from|receiv\w*|invoiced?|billed|discount\w*|(?<!\bbe\s+)paid)\b/i
};
/** The amounts between the subtotal and the total. */
const PARTS = new Set(['tax', 'shipping', 'discount']);
const SHIPPING = /\b(?:ship\w*|deliver\w*|freight|carriage|courier|postage|handling|haulage|transport\w*|cartage|post)\b/i;
const ACCEPTED: Record<string, string[]> = { order: ['order', 'reference'], invoice: ['invoice', 'document'], total: ['total', 'due', 'balance'], balance: ['balance', 'due'], tax: ['tax', 'tax-included'], discount: ['discount', 'savings'], issue: ['issue', 'date'], date: ['date', 'issue'], due: ['due'] };
const DAY_ORDER = /day and month/;
/** Below this confidence, two equal answers of the model count more than the reading of OCR. */
const UNSURE = 90;
/** Below this confidence, OCR hardly read the word. */
const HARDLY_READ = 60;
const MOST_CELLS = 40;
/** Unknown columns are the same in all rows, so a few rows show what they hold. */
const ROWS_FOR_COLUMNS = 2;

/** The numbers that can name a document. */
const NUMBERS = new Set(['invoice', 'quote', 'receipt', 'document']);

const signs = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const digits = (text: string): string => text.replace(/\D/g, '');
const kindOfLabels = (kind: ValueKind): Kind | null => kind === 'number' || kind === 'text' ? null : kind;

/** The value without what can differ between two correct readings: spaces, separators and capital letters. */
function keyOf(kind: ValueKind, text: string): string {
  if (kind === 'money' || kind === 'number') {
    const [amount] = amountsIn(text);
    if (!amount) return signs(text);
    const cents = /[.,](\d{1,2})$/.exec(amount.number)?.[1] ?? '';
    return `${amount.negative ? '-' : ''}${digits(amount.number.slice(0, amount.number.length - (cents ? cents.length + 1 : 0))).replace(/^0+(?=\d)/, '')}.${cents.replace(/0+$/, '')}`;
  }
  return kind === 'code' ? text.replace(/^#\s*/, '').replace(/\s+/g, '').toUpperCase() : signs(text);
}

interface Spot { index: number; segment: number; start: number; end: number }
/** The places where the lines show a value. */
function spotsOf(kind: ValueKind, value: string, lines: Line[]): Spot[] {
  const wanted = keyOf(kind, value);
  if (!wanted) return [];
  return lines.flatMap((line, index) => line.segments.flatMap(({ text }, segment) => {
    const at = (start: number, end: number): Spot => ({ index, segment, start, end });
    if (kind === 'money' || kind === 'number') return amountsIn(text).filter(item => keyOf(kind, item.text) === wanted).map(item => at(item.start, item.end));
    if (kind === 'date') return datesIn(text).filter(item => signs(item.text) === wanted).map(item => at(item.start, item.end));
    if (kind === 'code') return [...text.matchAll(/\S+/g)].filter(([word]) => keyOf('code', word.replace(/^[#:(]+|[,;:)]+$/g, '')) === wanted).map(match => at(match.index, match.index + match[0].length));
    const start = text.toLowerCase().indexOf(value.toLowerCase());
    return start >= 0 ? [at(start, start + value.length)] : signs(text) === wanted ? [at(0, text.length)] : [];
  }));
}

const textAt = (lines: Line[], { index, segment, start, end }: Spot): string => lines[index]!.segments[segment]!.text.slice(start, end);
function withText(lines: Line[], { index, segment, start, end }: Spot, text: string): Line[] {
  return lines.map((line, at) => {
    if (at !== index) return line;
    const segments = line.segments.map((item, cell) => cell === segment ? { ...item, text: `${item.text.slice(0, start)}${text}${item.text.slice(end)}` } : item);
    return { ...line, segments, text: segments.map(item => item.text).join('  ') };
  });
}

/** How many printed places of one value are tried. */
const MOST_PLACES = 8;
const INVOICE_REFERENCE = /^\W*(?:our\s+|tax\s+|sales\s+)?(?:inv(?:oice)?|bill(?:ing)?|doc(?:ument)?)\W+ref(?:erence)?\b(?:\W+(?:number|num|no|nbr|nr))?\W*$/i;
const CORRECTION = /\b(?:credit|debit|correction|corrective|corrected|amended|replacement|refund)\s+(?:note|memo|invoice|slip)\b|^\W*(?:refund|credit|correction)\W*$/i;
/** "Reference invoice 915" is the number of the document if it has no other number. A credit note prints the number of another document there. */
const isOnlyNumber = (lines: Line[]): boolean => !codeSpots(lines, [...NUMBERS]).length && !lines.some(({ segments }) => segments.some(({ text }) => CORRECTION.test(text)));

/** The known concept of a label. "Settlement date" is only known as a date, so its meaning is a question for the model. */
function knownConcept(label: string, kind: Kind): string | null {
  const found = labelIn(label, kind);
  return found?.concept === 'date' && kind === 'date' && /\p{L}{3,}/u.test(label.slice(0, found.start) + label.slice(found.end)) ? null : found?.concept ?? null;
}
/** True if the printed words are the label of something else, for example "Ship date" for the date of an invoice. For words that this package does not know, `meanings` must have the concept. */
function isOther(label: string, kind: Kind, concept: string | null, lines: Line[], meanings: string[]): boolean {
  // "Inv Ref No" is the number of the invoice, and "Invoice reference" is one of its forms.
  if (kind === 'code' && concept === 'invoice' && INVOICE_REFERENCE.test(label)) return false;
  if (kind === 'code' && concept === 'invoice' && labelIn(label, kind)?.concept === 'original') return !isOnlyNumber(lines);
  const known = knownConcept(label, kind), accepted = [concept, ...(ACCEPTED[concept ?? ''] ?? [])];
  // "Buyer file" is a reference, but not the number of the order. "Handling" is an extra charge and a kind of shipping, and "Late charge" is not.
  if (concept && !known) return !meanings.some(meaning => (accepted.includes(meaning) && meaning !== 'reference') || (meaning === 'fee' && concept === 'shipping' && SHIPPING.test(label)));
  if (kind === 'date') return Boolean(concept && (OTHER_DATES[concept]?.test(label) || !accepted.includes(known!)));
  // "Delivery fee" is a kind of shipping, and "Late fee" is not.
  if (kind === 'money' && concept === 'shipping' && known === 'fee') return !SHIPPING.test(label);
  // "Goods total", "Items total" and "Taxable amount" are a kind of subtotal. The sum of the items decides.
  return Boolean(known && !accepted.includes(known) && !(kind === 'money' && concept === 'subtotal' && ['total', 'count', 'part'].includes(known)) && !(kind === 'cell' && known === 'quantity' && /^\W*units?\W*$/i.test(label)));
}

/** True if a cell shows the printed words that the model returned as a label. OCR can misread one letter in five, and add a sign for dirt behind the words. */
function isLabel(text: string, label: string, scanned: boolean): boolean {
  const [have, wanted] = [signs(text), signs(label)];
  if (!have || !wanted) return false;
  if (have === wanted || (wanted.length >= 4 && have.endsWith(wanted))) return true;
  return scanned && (hasSameForm(have, wanted) || (have.length === wanted.length + 1 && have.startsWith(wanted)) || (wanted.length >= 5 && distance(have, wanted) * 5 <= wanted.length) || (wanted.length === 4 && have.length === 4 && distance(have, wanted) === 1));
}

/** The printed words that name a value, beside it or above it. Null if they stand in no such place. */
function placeOfLabel(lines: Line[], spot: Spot, kind: Kind, names: (text: string) => boolean): Spot | null {
  const { segments, page } = lines[spot.index]!;
  const own = segments[spot.segment]!;
  if (kind !== 'cell') {
    const front = kind === 'date' ? withoutWeekday(own.text.slice(0, spot.start)) : own.text.slice(0, spot.start);
    if (names(front)) return { ...spot, start: 0, end: front.length };
    for (let at = spot.segment - 1; at >= 0; at--) if (names(segments[at]!.text)) return { index: spot.index, segment: at, start: 0, end: segments[at]!.text.length };
  }
  for (let up = spot.index - 1; up >= Math.max(0, spot.index - (kind === 'cell' ? 80 : 3)) && lines[up]!.page === page; up--) {
    const at = lines[up]!.segments.findIndex(({ text, x0, x1 }) => names(text) && x0 < own.x1 + 12 && x1 > own.x0 - 12);
    if (at >= 0) return { index: up, segment: at, start: 0, end: lines[up]!.segments[at]!.text.length };
  }
  return null;
}

/** The lines with a known label in the place of the printed one. The line remembers the printed one for the source of the value. */
function withLabel(lines: Line[], place: Spot, known: string, spot: Spot): Line[] {
  const text = place.index === spot.index ? place.segment === spot.segment ? `${known}: ` : `${known}:` : known, printed = textAt(lines, place);
  return withText(lines, place, text).map((line, at) => at === place.index ? { ...line, renamed: [...line.renamed ?? [], [text, printed]] } : line);
}

/** Puts a known label in the place of the printed words that name a value. Null if these words do not stand beside the value or above it. */
function relabel(lines: Line[], spot: Spot, label: string, kind: Kind, concept: string | null, name: string, meanings: string[]): Line[] | null {
  if (!signs(label) || isOther(label, kind, concept, lines, meanings)) return null;
  // "Funds wanted" is the amount to pay. It is the total only if nothing was paid before, and the checks look at this for "Amount due".
  const known = LABELS[kind][concept === 'total' && meanings.includes('due') ? 'due' : concept ?? ''] ?? normalizeName(name);
  const { fromImage } = lines[spot.index]!;
  // "Balance due" is an accepted label of the total, and it names the balance too, so it stays. "VAT included" says that the total has the tax.
  const shared = labelIn(label, kind)?.concept;
  const stays = kind === 'money' && (shared === 'balance' || shared === 'tax-included' || (shared === 'due' && !/\bnet\b/i.test(label))) && shared !== concept && (ACCEPTED[concept ?? ''] ?? []).includes(shared);
  // "Date" is not the label in "Ship Date".
  const longer = (text: string): boolean => signs(text) !== signs(label) && labelIn(text, kind) !== null && isOther(text, kind, concept, lines, meanings);
  const names = (text: string): boolean => isLabel(text, label, Boolean(fromImage)) && !(stays && signs(text) === signs(label)) && !longer(text);
  const place = placeOfLabel(lines, spot, kind, names);
  if (!place) return null;
  if (kind !== 'cell') return withLabel(lines, place, known, spot);
  // The header of a table stands on each page.
  const { x0, x1 } = lines[place.index]!.segments[place.segment]!;
  return lines.reduce((all, other, index) => {
    const same = other.segments.length < 3 || /\d/.test(other.text) ? -1 : other.segments.findIndex(item => names(item.text) && item.x0 < x1 + 30 && item.x1 > x0 - 30);
    return same < 0 ? all : withText(all, { index, segment: same, start: 0, end: other.segments[same]!.text.length }, known);
  }, lines);
}

/** The label that the second answer returned, with its place in the lines, if this package does not know it. */
function unknownLabel({ kind, child }: Target, { value, label }: Look, item: Reading): { lines: Line[]; label: PrintedLabel } | null {
  const labels: Kind | null = child ? 'cell' : kindOfLabels(kind);
  if (!labels || !value || !label || !/\p{L}/u.test(label) || knownConcept(label, labels)) return null;
  const scanned = item.lines.some(line => line.fromImage);
  const place = spotsOf(kind, value, item.lines).map(spot => placeOfLabel(item.lines, spot, labels, text => isLabel(text, label, scanned))).find(Boolean);
  // OCR can misread the label or join it with the next one. The question then has the label only.
  const line: Line = { id: 0, page: 0, fromImage: scanned, text: label, segments: [{ text: label, x0: 0, x1: 0 }] };
  return place ? { lines: item.lines, label: { kind: labels, text: label, ...place } } : { lines: [line], label: { kind: labels, text: label, index: 0, segment: 0, start: 0, end: label.length } };
}

/** The lines without the cells in front of the name of the vendor, for example a title such as "Work Statement". Null if the name is not in the first lines, or if a label such as "Job Site:" stands in front of it. */
function withoutFront(lines: Line[], { index, segment, start }: Spot): Line[] | null {
  if (!segment || start || index >= 5 || lines[index]!.segments.slice(0, segment).some(({ text }) => labelIn(text, 'party'))) return null;
  return lines.map((line, at) => { if (at !== index) return line; const segments = line.segments.slice(segment); return { ...line, segments, text: segments.map(item => item.text).join('  ') }; });
}

/**
 * True for a name that shows by itself which party it is, if both answers of the model agree on it: it fills its cell, no words label it as another
 * party, and its address stands below it or beside it. The name of a vendor can also stand on the document again, or in its web address.
 */
function hasOwnSign(lines: Line[], { index, segment, start, end }: Spot, value: string, concept: string): boolean {
  const { page, segments, fromImage } = lines[index]!, own = segments[segment]!;
  if (signs(own.text.slice(0, start) + own.text.slice(end)) || signs(value).length < 5 || isAddress(value)) return false;
  const label = labelFor(lines, index, segment, 0, 'party');
  if (label !== null && label !== concept) return false;
  /** The next cells of the column in this direction. Lines of another column can stand between them. */
  const column = (way: 1 | -1, count: number): string[] => {
    const out: string[] = [];
    for (let at = index + way, apart = 0; out.length < count && apart < 2 && lines[at]?.page === page; at += way) {
      const cell = lines[at]!.segments.find(({ x0, x1 }) => x0 < own.x1 && x1 > own.x0);
      if (cell) { out.push(cell.text); apart = 0; } else apart++;
    }
    return out;
  };
  // "Weighed for the yard" above a name says that it can be a third party. The title of the document and dirt on a scan say nothing.
  const [over = ''] = column(-1, 1), below = column(1, 3), isBeside = segments.slice(segment + 1).some(({ text }) => isAddress(text));
  const isHeading = /\p{L}{3}/u.test(over) && !/\d/.test(over) && !DOCUMENT_TITLE.test(over) && !isSlipTitle(over) && !(fromImage && isScrap(over));
  if (concept === 'customer') return below.some(isPlace) && (!isHeading || isCustomerHeading(over));
  if (isHeading && isCustomerHeading(over)) return false;
  const name = signs(value), again = lines.flatMap(line => line.segments).filter(cell => cell !== own && signs(cell.text) === name).length;
  return (below.slice(0, 2).some(isPlace) || isBeside || again > 0 || lines.some(({ text }) => new RegExp(`(?:@|www\\.|https?://)[\\w.-]*${name.slice(0, 12).replace(/[^a-z0-9]/g, '.')}`, 'i').test(text))) && (!isHeading || again > 0);
}
/** The lines with a known label in front of a value that has none. The source of the value shows the printed words only. */
const withFront = (lines: Line[], { index, segment }: Spot, front: string): Line[] => withText(lines, { index, segment, start: 0, end: 0 }, front).map((line, at) => at === index ? { ...line, renamed: [...line.renamed ?? [], [front, '']] } : line);

/** The lines with a value in its own cell. OCR joins two cells if dirt lies between them: "8 . B298" for "8" and "B298". */
function apart(lines: Line[], { index, segment, start, end }: Spot): Line[] | null {
  const { text, x0, x1 } = lines[index]!.segments[segment]!;
  const at = (sign: number): number => x0 + (x1 - x0) * sign / Math.max(1, text.length);
  const parts = [[0, start], [start, end], [end, text.length]].flatMap(([from, to]) => {
    const part = text.slice(from, to), own = part.replace(/^[^\p{L}\p{N}(\p{Sc}-]+|\s+$/gu, '');
    return own ? [{ text: own, x0: at(from! + part.indexOf(own)), x1: at(from! + part.indexOf(own) + own.length) }] : [];
  });
  if (parts.length < 2) return null;
  return lines.map((line, position) => { if (position !== index) return line; const segments = line.segments.toSpliced(segment, 1, ...parts); return { ...line, segments, text: segments.map(item => item.text).join('  ') }; });
}

/**
 * The lines with a value and its label in cells of their own. In a narrow table, OCR joins the cells: "Purchase order # Sales Rep"
 * above "September 13, 2025 September 23, 2025 Net 10". Null if both have their own cell already.
 */
function isolated(lines: Line[], spot: Spot, label: string, kind: Kind): Line[] | null {
  const { text, x0, x1 } = lines[spot.index]!.segments[spot.segment]!;
  const at = (sign: number): number => x0 + (x1 - x0) * sign / Math.max(1, text.length);
  const own = text.trim().length > spot.end - spot.start ? apart(lines, spot) : null;
  const [left, right] = own ? [at(spot.start), at(spot.end)] : [x0, x1];
  for (let up = spot.index - 1; up >= Math.max(0, spot.index - (kind === 'cell' ? 80 : 3)) && lines[up]!.page === lines[spot.index]!.page; up--) {
    for (const [segment, cell] of lines[up]!.segments.entries()) {
      if (cell.x0 > right || cell.x1 < left || isLabel(cell.text, label, true)) continue;
      const words = [...cell.text.matchAll(/\S+/g)];
      for (let from = 0; from < words.length; from++) for (let to = from; to < words.length; to++) {
        const [start, end] = [words[from]!.index, words[to]!.index + words[to]![0].length];
        const [near, far] = [start, end].map(sign => cell.x0 + (cell.x1 - cell.x0) * sign / cell.text.length) as [number, number];
        if (isLabel(cell.text.slice(start, end), label, Boolean(lines[up]!.fromImage)) && near < right && far > left) return apart(own ?? lines, { index: up, segment, start, end });
      }
    }
  }
  return own;
}

/** The lines without a digit inside a name that no answer of the model has, if OCR is not sure of it: "Water heater anode 1 rod". */
function withoutSpot(lines: Line[], within: number[], name: string, pages: Map<number, Page>): Line[] | null {
  for (const index of within) for (const [segment, { text }] of lines[index]!.segments.entries()) {
    const words = text.split(/\s+/), spot = words.findIndex((word, at) => at > 0 && at < words.length - 1 && /^\d$/.test(word));
    if (spot > 0 && signs(words.toSpliced(spot, 1).join(' ')) === signs(name) && confidenceOf(pages.get(lines[index]!.page), lines[index]!, words[spot]!) < UNSURE) return withText(lines, { index, segment, start: 0, end: text.length }, name);
  }
  return null;
}

/** The confidence of OCR in the words of a line. */
function confidenceOf(page: Page | undefined, line: Line, text: string): number {
  let at = 0;
  for (const words of page?.words ?? []) for (const row of rowsOf(words).rows) if (page!.lines[at++]?.id === line.id) {
    const found = row.filter(word => text.split(/\s+/).includes(word.text));
    return found.length ? Math.min(...found.map(word => word.confidence ?? 100)) : 0;
  }
  return 0;
}

/** The word that OCR read in the place of a value. `most` is the part of its signs that can differ. */
function nearestSpot(value: string, lines: Line[], within: number[], most: number, isFree: (part: string, line: Line, far: number) => boolean = () => true): Spot | null {
  const goal = signs(value);
  const size = value.trim().split(/\s+/).length;
  let best: { spot: Spot; far: number } | null = null;
  for (const index of within) for (const [segment, { text }] of lines[index]!.segments.entries()) {
    const words = [...text.matchAll(/\S+/g)];
    for (let count = Math.max(1, size - 1); count <= size + 2; count++) for (let from = 0; from + count <= words.length; from++) {
      const [start, end] = [words[from]!.index, words[from + count - 1]!.index + words[from + count - 1]![0].length];
      const part = text.slice(start, end);
      // "50549986 . 001" is one number.
      if (count > size + 1 && !/\s[.\/-]\s/.test(part)) continue;
      const far = signs(part) ? distance(goal, signs(part)) : Infinity;
      if (far <= goal.length * most && (!best || far < best.far) && isFree(part, lines[index]!, far)) best = { spot: { index, segment, start, end }, far };
    }
  }
  return best?.spot ?? null;
}
/**
 * The lines with a name that OCR misread, if the name goes over several lines: "Mortar mix type S," and "80 1b" or "801b" for "80 lb".
 * OCR can also join the column of the days with the name: "28 December 2025 Mortar mix type S,".
 */
function withName(lines: Line[], within: number[], name: string): Line[] | null {
  const wanted = name.replace(/\s+/g, ' ').trim();
  const letters = [...wanted].flatMap((sign, at) => sign === ' ' ? [] : [at]);
  for (const [segment, own] of (lines[within[0]!]?.segments ?? []).entries()) {
    const [day] = datesIn(own.text);
    const cells = [{ index: within[0]!, segment, start: day && !own.text.slice(0, day.start).trim() ? day.end : 0, end: own.text.length }];
    for (const index of within.slice(1)) {
      const at = lines[index]!.segments.findIndex(({ x0, x1 }) => x0 < own.x1 && x1 > own.x0 - 12);
      if (at < 0) break;
      cells.push({ index, segment: at, start: 0, end: lines[index]!.segments[at]!.text.length });
      const printed = cells.map(cell => lines[cell.index]!.segments[cell.segment]!.text.slice(cell.start, cell.end));
      const lengths = printed.map(text => text.replace(/\s+/g, '').length);
      if (lengths.includes(0) || lengths.reduce((sum, length) => sum + length, 0) !== letters.length || !looksSame(wanted, printed.join(''))) continue;
      const parts: string[] = [];
      let from = 0;
      for (const length of lengths) parts.push(wanted.slice(letters[from]!, letters[(from += length) - 1]! + 1));
      // Each line ends at the end of a word.
      if (parts.join(' ') !== wanted) continue;
      return cells.reduce((all, cell, place) => withText(all, cell, `${cell.start ? ' ' : ''}${parts[place]!}`), lines);
    }
  }
  return null;
}
/** True if the longer text has all signs of the shorter one, in the same order, and one or two more. */
function isInside(less: string, more: string): boolean {
  let at = 0;
  for (const sign of more) if (sign === less[at]) at += 1;
  return at === less.length && more.length > less.length && more.length <= less.length + 2;
}
/** True if no digit of the one text stands against another digit of the other one: "I" for "1", "$" for "S" and a lost letter are no other digit. */
function digitsAgree(value: string, part: string): boolean {
  const own = signs(value), [a, b] = [own, signs(part.replace(/[$§](?=[\p{L}\d])/gu, 'S'))].map(shape) as [string, string];
  const agree = (text: string): boolean => text.length === b.length && [...text].every((sign, at) => sign === b[at] || !(/\d/.test(sign) && /\d/.test(b[at]!)));
  // The border of a box beside the number is one more "1".
  if (agree(a) || `1${a}` === b || `${a}1` === b || digits(own) === digits(signs(part)) || digits(a) === digits(b)) return true;
  return a.length === b.length + 1 && [...own].some((sign, at) => /\p{L}/u.test(sign) && agree(a.slice(0, at) + a.slice(at + 1)));
}
/** The word that OCR misread, if both answers of the model agree on the value. */
function misreadSpot(kind: ValueKind, { value, label }: { value: string; label: string | null }, lines: Line[], within: number[], pages: Map<number, Page>, inSeries: (part: string) => boolean): Spot | null {
  // The model can make the same error two times. Another digit in the reading of OCR is a reason to ask a person, also if OCR is not sure.
  // A digit that OCR lost or read two times counts less if OCR says that it hardly read the word.
  const unsure = (part: string, line: Line): boolean => {
    const confidence = confidenceOf(pages.get(line.page), line, part);
    return confidence < UNSURE && (kind !== 'code' && kind !== 'date' || digitsAgree(value, part) || (confidence > 0 && confidence < HARDLY_READ && (isInside(digits(value), digits(part)) || isInside(digits(part), digits(value)))));
  };
  const found = nearestSpot(value, lines, within, 1 / 3, (part, line) => looksSame(value, part) || (kind === 'text' || kind === 'party' || kind === 'money' ? digits(part) === digits(value) || hasUnknownLetters(value, part) : false) || (kind !== 'text' && kind !== 'party' && unsure(part, line)));
  const own = found ?? (kind === 'code' ? nearestSpot(value, lines, within, 1 / 3, inSeries) : null);
  if (own || kind !== 'code' || !label) return own;
  // A number that OCR read worse must stand behind the label that the model returned, or below it.
  return nearestSpot(value, lines, within, 1 / 2, (part, line) => part.replace(/\W/g, '').length === value.replace(/\W/g, '').length && unsure(part, line) && besideLabel(line, part));

  function besideLabel(line: Line, part: string): boolean {
    const at = line.segments.findIndex(({ text }) => text.includes(part)), own = line.segments[at]!;
    if (line.segments[at - 1] && isLabel(line.segments[at - 1]!.text, label!, true)) return true;
    const above = lines[lines.indexOf(line) - 1];
    return above?.page === line.page && above.segments.some(({ text, x0, x1 }) => isLabel(text, label!, true) && x0 < own.x1 && x1 > own.x0);
  }
}

const isNumeric = (column: SchemaColumn): boolean => column.type === 'number' || column.type === 'integer';
function kindOf(column: SchemaColumn): ValueKind {
  const names = [column.name, ...(column.aliases ?? [])];
  if (isNumeric(column)) return 'money';
  if (column.type === 'date' || column.type === 'datetime') return 'date';
  if (conceptOf(names, 'party')) return 'party';
  return /number|\bno\b|\bid\b|code|\bpo\b|ref|#/.test(normalizeName(column.name)) && conceptOf(names, 'code') ? 'code' : 'text';
}
/** What a field means, if the schema does not say it. */
const MEANINGS: Record<string, string> = {
  'money:total': 'The final amount of the document, with tax and all charges', 'money:subtotal': 'The sum of the items, before tax', 'money:tax': 'The amount of tax and not its rate',
  'money:shipping': 'The charge for shipping, delivery or handling that is added to the sum of the items. It is not one of the items', 'money:balance': 'The amount that is still open', 'money:paid': 'The amount that was paid already',
  'date:issue': 'The date of the document, and not of an order or a delivery', 'date:due': 'The last day to pay', 'code:order': 'The number of the purchase order'
};
const wordsOf = ({ name, description, aliases }: SchemaColumn, meaning?: string): string => [normalizeName(name), description ?? meaning, aliases?.length ? `also called ${aliases.slice(0, 4).join(', ')}` : ''].filter(Boolean).join('. ');

/** The split stage and OCR read two numbers for one document. */
const isTwoNumbers = ({ reason, message }: RecordReview): boolean => reason === 'several-documents' && message.startsWith('The document number can be');
/** The values with a review entry that a second answer can settle. */
function targetsOf(schema: TableSchema, { checked, record }: Reading): Target[] {
  const targets = new Map<string, Target>();
  // OCR can read a border as a digit: "12026-3652" for "2026-3652".
  if (record.flags.some(isTwoNumbers)) for (const column of schema.columns) {
    const concept = kindOf(column) === 'code' ? conceptOf([column.name, ...(column.aliases ?? [])], 'code') : null;
    if (NUMBERS.has(concept ?? '') && checked.data[column.name] === record.number) targets.set(column.name, { path: column.name, column, kind: 'code', concept, reasons: new Set(['several-documents']), candidate: record.number });
  }
  for (const { path, reason, message, candidate } of checked.review) {
    if (!path || !(READING.has(reason) || MEANING.has(reason)) || DAY_ORDER.test(message)) continue;
    const [, first, position, cell] = /^([^[\]]+)(?:\[(\d+)\]\.(.+))?$/.exec(path) ?? [];
    const child = cell ? schema.children?.find(({ name }) => name === first) : undefined;
    const column = child ? child.columns.find(({ name }) => name === cell) : schema.columns.find(({ name }) => name === first);
    if (!column || /\bcurrency\b/.test(normalizeName(column.name))) continue;
    const known = targets.get(path);
    if (known) { known.reasons.add(reason); continue; }
    const kind = child && isNumeric(column) ? 'number' : kindOf(column);
    const names = [column.name, ...(column.aliases ?? [])];
    const concept = child ? conceptOf(names, 'cell') : kindOfLabels(kind) ? conceptOf(names, kindOfLabels(kind)!) : null;
    targets.set(path, { path, column, kind, concept, reasons: new Set([reason]), candidate: candidate ?? null, ...(child ? { child: child.name, row: Number(position) } : {}) });
  }
  // The total does not fit the parts, so the model can have missed one of them: "Handling 9.95".
  if (checked.review.some(({ path, reason }) => reason === 'total-mismatch' && !path?.includes('['))) for (const column of schema.columns) {
    const concept = isNumeric(column) ? conceptOf([column.name, ...(column.aliases ?? [])], 'money') : null;
    if (concept && PARTS.has(concept) && checked.data[column.name] === null && !targets.has(column.name)) targets.set(column.name, { path: column.name, column, kind: 'money', concept, reasons: new Set(['maybe-missed']), candidate: null });
  }
  return [...targets.values()];
}

/** The first answer of the model for a value. */
function firstAnswer(raw: RawRecord, { column, child, row }: Target): string | null {
  return (child ? raw.children[child]?.[row!]?.cells[column.name] : raw.fields[column.name]?.find(item => item.value?.trim())?.value)?.trim() || null;
}
function withAnswer(raw: RawRecord, { column, child, row }: Target, value: string, page: number | null): RawRecord {
  if (child) return { ...raw, children: { ...raw.children, [child]: raw.children[child]!.map((item, at) => at === row ? { ...item, cells: { ...item.cells, [column.name]: value } } : item) } };
  const items = raw.fields[column.name] ?? [];
  return { ...raw, fields: { ...raw.fields, [column.name]: items.some(item => item.value) ? items.map(item => item.value === null ? item : { ...item, value }) : [{ value, line: null, page }] } };
}

/** The lines of a row, from the values in it that passed the checks. */
function rowLines({ checked, lines }: Reading, child: string, row: number): number[] {
  const lineOf = (at: number): number => {
    const found = Object.entries(checked.sources).filter(([path]) => path.startsWith(`${child}[${at}].`)).map(([, { line }]) => lines.findIndex(({ id }) => id === line)).filter(index => index >= 0);
    return found.length ? Math.min(...found) : -1;
  };
  const start = lineOf(row);
  if (start < 0) return [];
  const next = lineOf(row + 1);
  const end = next > start ? next : start + 2;
  return Array.from({ length: Math.min(3, end - start) }, (_, at) => start + at).filter(index => lines[index]?.page === lines[start]!.page);
}

/** The line that shows a value, also if OCR misread it: the most similar word, or else a line with its label. -1 if there is none. */
function lineOf({ kind, concept }: Target, value: string, lines: Line[], page: number): number {
  const own = lines.flatMap((line, index) => line.page === page ? [index] : []);
  const found = nearestSpot(value, lines, own, 1 / 2);
  if (found) return found.index;
  const kinds = kindOfLabels(kind);
  if (!kinds || kinds === 'party') return -1;
  const wanted = [concept, ...(ACCEPTED[concept ?? ''] ?? [])];
  return own.find(index => lines[index]!.segments.some(({ text }) => wanted.includes(labelIn(text, kinds)?.concept ?? null)) && /\d/.test(lines[index]!.text)) ?? -1;
}

/** The page that shows the label of a value without an answer. The amounts of the document stand on its last page. */
function pageOfLabel({ kind, concept }: Target, { lines, numbers }: Reading): number {
  const kinds = kindOfLabels(kind);
  const wanted = [concept, ...(ACCEPTED[concept ?? ''] ?? [])];
  const isLabeled = (line: Line): boolean => line.segments.some(({ text }) => { const known = labelIn(text, kinds!)?.concept; return Boolean(known && wanted.includes(known)); }) && !tableHeader(line);
  return (kinds ? kind === 'money' ? lines.findLast(isLabeled) : lines.find(isLabeled) : undefined)?.page ?? (kind === 'money' ? numbers.at(-1)! : numbers[0]!);
}

/** What to ask for a value, and where. `wide` shows the complete page. */
function questionFor(target: Target, item: Reading, pages: Map<number, Page>, wide: boolean): Question | null {
  const { lines, raw } = item;
  const { column, kind, child, row, concept } = target;
  if (child) {
    const own = rowLines(item, child, row!);
    if (!own.length) return null;
    const page = pages.get(lines[own[0]!]!.page)!;
    const above = lines.slice(Math.max(0, own[0]! - 80), own[0]!).filter(line => line.page === page.page);
    const header = above.findLast(line => tableHeader(line)) ?? above.findLast(line => line.segments.filter(({ text }) => labelIn(text, 'cell') && !/\d/.test(text)).length >= 2);
    // Another value of the row shows which row to read.
    const cells = raw.children[child]![row!]!.cells;
    const anchor = Object.entries(cells).filter(([name, value]) => name !== column.name && value && value.length > 2).map(([, value]) => value!).sort((a, b) => b.replace(/\P{L}/gu, '').length - a.replace(/\P{L}/gu, '').length)[0];
    const which = `the row${anchor ? ` with ${JSON.stringify(anchor.slice(0, 80))}` : ''}`;
    if (!page.images) return { page, place: null, kind, what: `${which} in line ${lines[own[0]!]!.id}: ${wordsOf(column)}` };
    const boxes = boxesOf(page);
    const place = [header ? [boxes.get(header.id)] : [], own.map(index => boxes.get(lines[index]!.id))].map(part => joined(part.filter((box): box is Box => Boolean(box)))).filter((box): box is Box => Boolean(box));
    return place.length ? { page, place, kind, what: `${which}: ${wordsOf(column)}` } : null;
  }
  const answer = firstAnswer(raw, target);
  const cited = raw.fields[column.name]?.find(entry => entry.value)?.page;
  // An amount of the document stands below the items, and "15.00" is not a part of "9,815.00".
  const spots = target.candidate ? spotsOf(kind, target.candidate, lines) : [];
  const near = spots.length ? lines[(kind === 'money' ? spots.at(-1)! : spots[0]!).index] : target.candidate ? lines.find(line => line.text.includes(target.candidate!)) : undefined;
  const page = pages.get(cited ?? near?.page ?? pageOfLabel(target, item)) ?? pages.get(item.numbers[0]!)!;
  const what = wordsOf(column, MEANINGS[`${kind}:${concept}`]);
  // The meaning of a value needs the complete page. A misread word needs a closer look.
  const at = page.images && answer && !wide && [...target.reasons].every(reason => READING.has(reason)) ? lineOf(target, answer, lines, page.page) : -1;
  if (at >= 0) {
    const boxes = boxesOf(page);
    const box = joined([at - 2, at - 1, at, at + 1].map(index => lines[index]?.page === page.page ? boxes.get(lines[index]!.id) : undefined).filter((item): item is Box => Boolean(item)));
    if (box) return { page, place: [box], kind, what };
  }
  return { page, place: null, kind, what };
}
/** One box around several ones, with a margin. */
function joined(boxes: Box[]): Box | null {
  if (!boxes.length) return null;
  const image = boxes[0]!.image, own = boxes.filter(box => box.image === image);
  const margin = Math.max(8, Math.max(...own.map(box => box.bottom - box.top)) * 0.5);
  return { image, left: Math.min(...own.map(box => box.left)) - 3 * margin, right: Math.max(...own.map(box => box.right)) + 3 * margin, top: Math.min(...own.map(box => box.top)) - margin, bottom: Math.max(...own.map(box => box.bottom)) + margin };
}

/** `number` is the number of the document, if the pages were assigned with a misread one. */
interface Change { raw: RawRecord; lines: Line[]; number?: string; /** Sums with these fields must prove the change. */ proofs?: string[] }
/** The other numbers of the vendor in the file, and their forms. `cells` counts the cells of the file with the same text. */
interface Series { forms: Set<string>; numbers: string[]; cells: Map<string, number> }
const cellKey = (text: string): string => shape(text.replace(/\s+/g, ' ').trim().toUpperCase());
/** A second answer, and the concepts that its label can stand for if this package does not know the label. */
interface Answered { target: Target; look: Look; meanings: string[] }
/** The record with what the two answers prove. Null if they prove nothing. */
function settle({ target, look: answer, meanings }: Answered, item: Reading, pages: Map<number, Page>, { raw: values, lines }: Change, series: Series): Change[] {
  const { kind, concept, column, child, row } = target;
  if (!answer.value) return [];
  // "W0133631" and "WO133631": the other numbers of the vendor show which one is right.
  const read = firstAnswer(values, target);
  const known = kind === 'code' && NUMBERS.has(concept ?? '') && read && read !== answer.value && looksSame(read, answer.value) ? [read, answer.value].filter(value => series.forms.has(formOf(value))) : [];
  const look = { value: known.length === 1 ? known[0]! : answer.value, label: answer.label };
  const raw = known.length === 1 ? withAnswer(values, target, look.value, null) : values;
  const first = firstAnswer(raw, target);
  const equal = first !== null && keyOf(kind, first) === keyOf(kind, look.value);
  // The answer that assigned the pages can have a misread sign too.
  const assigned = item.number ?? item.record.number;
  const number: { number?: string } = kind === 'code' && assigned && NUMBERS.has(concept ?? '') && equal && (looksSame(assigned, first) || fitsSeries(compact(first), compact(assigned), series.numbers)) ? { number: first } : {};
  const within = child ? rowLines(item, child, row!) : lines.map((_, index) => index);
  /** "15.00" is printed as "15.00", and "within 15 days" is another number, if both are there. */
  const placesOf = (text: Line[]): Spot[] => {
    const all = spotsOf(kind, look.value, text).filter(({ index }) => within.includes(index));
    const exact = all.filter(spot => signs(textAt(text, spot)) === signs(look.value));
    // A long document prints its number on each page in the same way, and each place needs a complete check.
    const places = [...new Map((exact.length ? exact : all).map(spot => [`${text[spot.index]!.text} ${spot.segment}`, spot])).values()];
    return places.length > MOST_PLACES ? [...places.slice(0, MOST_PLACES - 2), ...places.slice(-2)] : places;
  };
  const labels: Kind | null = child ? 'cell' : kindOfLabels(kind);
  const spots = placesOf(lines);
  if (!equal) {
    // OCR and the second answer read the same value, and the first one is not printed. All checks of the label must pass for it.
    // Two different names, or two printed values, need a person.
    const sameName = (kind !== 'party' && kind !== 'text') || (first !== null && distance(signs(first), signs(look.value)) * 3 <= signs(first).length);
    const changed = spots.length && sameName && (first === null || [...target.reasons].every(reason => READING.has(reason))) ? withAnswer(raw, target, look.value, lines[spots[0]!.index]!.page) : null;
    return changed ? [{ raw: changed, lines }, ...labeled(changed, first === null)] : [];
  }
  if (target.reasons.has('several-documents')) return [];
  // OCR can read "W" as "w".
  if (spots.length) {
    // The name of the customer can be right in the address of the delivery only.
    const other = kind === 'party' ? nearestSpot(look.value, lines, within, 1 / 5, (part, line) => !line.segments.some(({ text }) => text.includes(part) && signs(text).includes(signs(look.value)))) : null;
    const corrected = other ? withText(lines, other, first!) : null;
    // "120,71-" for "120.71-", below a label that this package does not know.
    const exact = spots.filter(spot => signs(textAt(lines, spot)) === signs(first!) && (kind !== 'money' || !/\p{Sc}/u.test(textAt(lines, spot))) && textAt(lines, spot) !== first).map(spot => withText(lines, spot, first!));
    return [{ raw, lines, ...number }, ...exact.map(changed => ({ raw, lines: changed, ...number })), ...labeled(raw, true), ...exact.flatMap(changed => labeled(raw, true, changed)), ...(corrected ? [{ raw, lines: corrected }, ...labeled(raw, true, corrected)] : []), ...misreadAmount()];
  }
  // OCR misread the value.
  if (!lines.some(line => line.fromImage)) return [];
  if (kind === 'text' && child) { const printed = withName(lines, within, first!) ?? withoutSpot(lines, within, first!, pages); if (printed) return [{ raw, lines: printed }]; }
  // Both answers say "012905-00", OCR says "912905-00", and all other numbers of the vendor start with "012".
  const inSeries = (part: string): boolean => NUMBERS.has(concept ?? '') && series.numbers.every(number => number !== compact(part)) && fitsSeries(compact(look.value), compact(part), series.numbers);
  // Both answers say "WIRE 500FT", OCR says "WIRE 560FT", and OCR reads "WIRE 500FT" in at least three other rows of the file.
  const usual = (text: string): number => series.cells.get(cellKey(text)) ?? 0;
  const isKnownName = (part: string): boolean => usual(first!) >= 3 && usual(part) * 3 <= usual(first!) && hasOtherDigits(first!, part);
  const spot = misreadSpot(kind, look, lines, within, pages, inSeries) ?? (kind === 'text' && child ? nearestSpot(first!, lines, within, 1 / 5, isKnownName) : null);
  if (!spot) return misreadAmount();
  const { start, end } = spot;
  // The pages can be assigned by the same misread word.
  if (kind === 'code' && assigned && NUMBERS.has(concept ?? '') && looksSame(assigned, lines[spot.index]!.segments[spot.segment]!.text.slice(start, end))) number.number = first!;
  const corrected = withText(lines, spot, first!);
  // Another digit in an amount needs a sum that proves it: the model can make the same error two times.
  const proofs = (kind === 'money' || kind === 'number') && !digitsAgree(look.value, textAt(lines, spot)) ? [target.path] : null;
  // The label of the value, or the title beside the name, can be damaged too.
  return [...[{ raw, lines: corrected, ...number }, ...labeled(raw, true, corrected)].map(change => proofs ? { ...change, proofs } : change), ...misreadAmount()];

  /** OCR is sure of "366,72" for "355,72", or of "156.00" for "15.00". The subtotal, the tax and the total show which one is right. */
  function misreadAmount(): Change[] {
    if (kind !== 'money' || child || !lines.some(line => line.fromImage)) return [];
    // "Pallet delivery to Dayton, 817.00, 8,170.00" is an item and not the charge for the delivery.
    const named = (part: string, { segments }: Line): boolean => segments.flatMap(({ text }) => amountsIn(text)).length === 1
      && segments.some(({ text }) => (look.label && isLabel(text.replace(part, ''), look.label, true)) || labelIn(text, 'money')?.concept === concept);
    const other = nearestSpot(look.value, lines, within, 1 / 2, (part, line) => signs(part) !== signs(look.value) && Math.abs(digits(part).length - digits(look.value).length) <= 1 && named(part, line));
    // "Subtotal 100.45, Rounding 0.02, Total 100.47": a printed amount explains the difference, so OCR read the total right.
    const cents = (text: string): number => Number(digits(text)), gap = other ? Math.abs(cents(textAt(lines, other)) - cents(look.value)) : 0;
    if (gap && lines.some(({ segments }) => segments.some(({ text }) => amountsIn(text).some(({ number, money }) => money && cents(number) === gap)))) return [];
    const corrected = other && withText(lines, other, first!);
    return corrected ? [{ raw, lines: corrected }, ...labeled(raw, true, corrected)].map(change => ({ ...change, proofs: [column.name] })) : [];
  }

  function labeled(values: RawRecord, allowed: boolean, text = lines): Change[] {
    if (!allowed || !labels) return [];
    return placesOf(text).flatMap(spot => {
      if (kind === 'party' && (!look.label || (concept !== 'customer' && labelIn(look.label, 'party')?.concept !== 'vendor'))) {
        const known = LABELS.party[concept ?? ''], changes = [concept === 'customer' ? null : withoutFront(text, spot), known && hasOwnSign(text, spot, look.value, concept!) ? withFront(text, spot, `${known}: `) : null];
        return changes.flatMap(changed => changed ? [{ raw: values, lines: changed, ...number }] : []);
      }
      if (!look.label) return [];
      const named = (from: Line[], at: Spot): Line[] | null => relabel(from, at, look.label!, labels, concept, column.name, meanings);
      const cells = kind === 'party' ? null : isolated(text, spot, look.label, labels);
      const changes = [cells && labelIn(look.label, labels)?.concept === concept ? cells : null, named(text, spot), ...(cells ? placesOf(cells).map(at => named(cells, at)) : [])];
      return changes.flatMap(changed => changed ? [{ raw: values, lines: changed, ...number }] : []);
    });
  }
}

/** The open entries of a record. The order of the day and the month can still come from other documents of the vendor. */
const left = ({ review }: CheckedRecord): number => review.filter(({ message }) => !DAY_ORDER.test(message)).length;

export interface ConfirmOptions { provider: ModelProvider; concurrency: number; signal?: AbortSignal; onUsage: (usage: ModelResponse['usage']) => void }

/** In many fonts "I539913" and "1539913" look the same on a complete page, for OCR and for the model. */
const LEADING_ONE = /^1\d{3,}$/;
/** "PO91015" and "P091015" too. "PO" is the usual start of the number of a purchase order. */
const LEADING_PO = /^P0\d{3,}$/;
/** Looks closer at the numbers of documents that start with "1", and at the order numbers that start with "P0". If the enlarged line shows a letter there, a person must look. */
async function lookForLetters(schema: TableSchema, item: Reading, pages: Map<number, Page>, assume: Assume, orders: ReadonlyMap<string, number>, { provider, signal, onUsage }: ConfirmOptions): Promise<void> {
  const asked = schema.columns.flatMap(column => {
    const value = item.checked.data[column.name];
    const concept = kindOf(column) === 'code' ? conceptOf([column.name, ...(column.aliases ?? [])], 'code') : null;
    if (typeof value !== 'string' || !(concept === 'order' ? LEADING_PO : LEADING_ONE).test(value) || !(concept === 'order' || NUMBERS.has(concept ?? ''))) return [];
    const target: Target = { path: column.name, column, kind: 'code', concept, reasons: new Set(['not-found']), candidate: value };
    const question = questionFor(target, item, pages, false);
    return question?.place ? [{ value, name: column.name, target, question }] : [];
  });
  if (!asked.length) return;
  const looks = await askAgain(provider, asked.map(({ question }) => question), { signal, onUsage });
  for (const [at, { value, name, target }] of asked.entries()) {
    const seen = looks[at]?.value;
    if (target.concept === 'order') lookForPO(item, target, value, seen ? compact(seen) : null, orders, assume);
    else {
      const other = seen ? withLetters(value, formOf(seen)) : null;
      if (other) markDoubt(item, [name], text => text === value ? other : null, letter => `A closer look at this number shows "${letter}".`, assume);
    }
  }
}

/** Signs of currencies that OCR does not know, so it leaves them out or reads a digit or a bracket. */
const UNKNOWN_SIGN = /^[₹₱₦₫₺₴₪₽฿]$/u;
/** OCR saw no sign of a currency, and the model copied "₹" with its amounts. A closer look at the total alone must show the same sign. */
async function lookForSign(schema: TableSchema, item: Reading, pages: Map<number, Page>, assume: Assume, { provider, signal, onUsage }: ConfirmOptions): Promise<void> {
  const currency = schema.columns.find(({ name }) => /\bcurrency\b/.test(normalizeName(name)));
  if (!currency || !item.lines.every(line => line.fromImage) || !item.checked.review.some(({ path, reason }) => path === currency.name && reason === 'not-found')) return;
  const signs = new Set([...Object.values(item.raw.fields).flat(), ...Object.values(item.raw.children).flat().flatMap(({ cells }) => Object.values(cells).map(value => ({ value })))].flatMap(({ value }) => amountsIn(value ?? '').flatMap(({ symbol, money }) => symbol && money ? [symbol] : [])));
  const [sign] = signs, column = schema.columns.find(item => isNumeric(item) && conceptOf([item.name, ...(item.aliases ?? [])], 'money') === 'total');
  if (signs.size !== 1 || !UNKNOWN_SIGN.test(sign!) || !column) return;
  const source = item.checked.sources[column.name], value = firstAnswer(item.raw, { column, path: column.name, kind: 'money', concept: 'total', reasons: new Set(), candidate: null });
  const number = amountsIn(value ?? '')[0]?.number, at = source ? item.lines.findIndex(({ id }) => id === source.line) : -1;
  if (!number || at < 0 || typeof item.checked.data[column.name] !== 'number') return;
  const question = questionFor({ path: column.name, column, kind: 'money', concept: 'total', reasons: new Set(['not-found']), candidate: value }, item, pages, false);
  if (!question?.place) return;
  const [look] = await askAgain(provider, [{ ...question, what: `${question.what}. Copy the sign or the code of its currency too, if one is printed` }], { signal, onUsage });
  const [seen, ...others] = amountsIn(look?.value ?? '');
  if (seen?.symbol !== sign || others.length || digits(seen!.number) !== digits(number)) return;
  const withSign = (text: string): string => { const place = text.lastIndexOf(number); return place < 0 ? text : `${text.slice(0, place)}${sign}${text.slice(place)}`; };
  const lines = item.lines.map((line, index) => { if (index !== at) return line; const segments = line.segments.map(segment => ({ ...segment, text: withSign(segment.text) })); return { ...line, segments, text: segments.map(({ text }) => text).join('  ') }; });
  const checked = item.check(assume, lines, item.raw, item.number);
  if (checked.review.length < item.checked.review.length && checked.data[column.name] === item.checked.data[column.name]) Object.assign(item, { lines, checked });
}

/** The closer look also reads "PO" as "P0" in some fonts. Then the other order numbers of the file show the letter, or a person must look. */
function lookForPO(item: Reading, target: Target, value: string, seen: string | null, orders: ReadonlyMap<string, number>, assume: Assume): void {
  const name = target.column.name, right = `PO${value.slice(2)}`;
  // "P0012345" can be a number with zeros in front.
  const zeros = value.startsWith('P00');
  if (zeros && seen !== right) return;
  if (!zeros && (seen === right || (seen === value && (orders.get(formOf(right)) ?? 0) >= 3))) {
    const lines = item.lines.map(line => line.fromImage && line.text.includes(value) ? { ...line, text: line.text.replaceAll(value, right), segments: line.segments.map(segment => ({ ...segment, text: segment.text.replaceAll(value, right) })) } : line);
    const raw = withAnswer(item.raw, target, right, null), checked = item.check(assume, lines, raw, item.number);
    if (checked.review.length <= item.checked.review.length && checked.data[name] === right) { Object.assign(item, { raw, lines, checked }); return; }
  }
  markDoubt(item, [name], text => text === value ? right : null, letter => `This number can also be "${letter}".`, assume);
}

/** How many records have an order number of each form, such as "PO" with five digits. */
function ordersOf(schema: TableSchema, found: Reading[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const column of schema.columns) if (kindOf(column) === 'code' && conceptOf([column.name, ...(column.aliases ?? [])], 'code') === 'order') for (const { checked } of found) {
    const value = checked.data[column.name];
    if (typeof value === 'string' && /^PO\d{3,}$/.test(value)) counts.set(formOf(value), (counts.get(formOf(value)) ?? 0) + 1);
  }
  return counts;
}

/** True if a sum of the document has the value and is right. For a value of an item, quantity times price can be the proof. */
function isProved(schema: TableSchema, { checks, children }: CheckedRecord, path: string): boolean {
  const [, child, row, name] = /^([^[\]]+)\[(\d+)\]\.(.+)$/.exec(path) ?? [];
  const field = child ? `${child}.${name}` : path;
  if (checks.some(({ ok, equals, sum }) => ok && [equals, ...sum].some(part => part.replace(/^-/, '') === field))) return true;
  if (!child) return false;
  const columns = schema.children?.find(item => item.name === child)?.columns ?? [];
  const parts = ['quantity', 'price', 'amount'].map(concept => columns.find(column => isNumeric(column) && conceptOf([column.name, ...(column.aliases ?? [])], 'cell') === concept)?.name);
  const [quantity, price, amount] = parts.map(part => part ? children[child]?.[Number(row)]?.[part] : null);
  if (!parts.includes(name) || typeof quantity !== 'number' || typeof price !== 'number' || typeof amount !== 'number') return false;
  const fits = (count: number, each: number): boolean => Math.abs(count * each - amount) <= 0.0051;
  // 0.25 times 900.95 and 0.25 times 900.96 are both 225.24, so such a row does not prove the last digit.
  const nextTo = (value: number, places: number): number[] => { const step = 10 ** -Math.max(places, String(value).split('.')[1]?.length ?? 0); return [value - step, value + step]; };
  return fits(quantity, price) && !(name === parts[0] ? nextTo(quantity, 0).some(count => fits(count, price)) : name === parts[1] && nextTo(price, 2).some(each => fits(quantity, each)));
}

/** Changes a record by the second answers. A change stays only if fewer values need a review. */
function settleAll(schema: TableSchema, item: Reading, answered: Answered[], pages: Map<number, Page>, assume: Assume, series: Series): void {
  const isOpen = ({ target }: Answered): boolean => targetsOf(schema, item).some(({ path }) => path === target.path);
  const keep = (change: Change): boolean => {
    const number = change.number ?? item.number;
    const checked = item.check(assume, change.lines, change.raw, number);
    if (change.proofs?.some(path => !isProved(schema, checked, path))) return false;
    if (change.proofs?.length && checked.review.some(({ path }) => !item.checked.review.some(entry => entry.path === path))) return false;
    if (left(checked) >= left(item.checked)) return false;
    Object.assign(item, { checked, raw: change.raw, lines: change.lines, number });
    return true;
  };
  // The first answer gave the customer as the vendor, and the vendor as the customer. A label shows that this is wrong, the second answer has them the other way around, and both names then pass.
  const [vendor, customer] = ['vendor', 'customer'].map(concept => answered.find(answer => answer.target.concept === concept && answer.target.kind === 'party' && isOpen(answer)));
  const isFirst = ({ look }: Answered, { target }: Answered): boolean => signs(look.value ?? '').length > 2 && signs(look.value!) === signs(firstAnswer(item.raw, target) ?? '');
  if (vendor && customer && [vendor, customer].some(({ target }) => target.reasons.has('label-mismatch')) && isFirst(vendor, customer) && isFirst(customer, vendor)) {
    const raw = [vendor, customer].reduce((all, { target, look }) => withAnswer(all, target, look.value!, null), item.raw), checked = item.check(assume, item.lines, raw, item.number);
    if (!checked.review.some(({ path }) => path === vendor.target.path || path === customer.target.path)) keep({ raw, lines: item.lines });
  }
  // Two unknown columns can need their labels at the same time.
  for (const part of [answered, answered.filter(({ target }) => target.child)]) {
    let all: Change = { raw: item.raw, lines: item.lines };
    for (const answer of part) if (isOpen(answer)) {
      const changes = settle(answer, item, pages, all, series);
      const next = changes.findLast(change => !change.proofs) ?? changes.at(-1);
      if (next) all = { ...all, ...next, proofs: [...(all.proofs ?? []), ...(next.proofs ?? [])] };
    }
    if ((all.lines !== item.lines || all.raw !== item.raw || all.number) && keep(all)) break;
  }
  for (const answer of answered) if (isOpen(answer)) settle(answer, item, pages, { raw: item.raw, lines: item.lines }, series).some(keep);
  // The split stage and both answers agree on the number, so OCR misread the other one.
  const { data, review } = item.checked;
  if (answered.some(({ target: { path, kind, concept }, look }) => kind === 'code' && NUMBERS.has(concept ?? '') && look.value === item.record.number && data[path] === look.value && !review.some(entry => entry.path === path))) item.record.flags = item.record.flags.filter(flag => !isTwoNumbers(flag));
}

/** Words of a label in front of a value: a few words without numbers. */
const isWords = (text: string): boolean => /\p{L}{2,}/u.test(text) && !/\d/.test(text) && text.trim().split(/\s+/).length <= 6;
/** A file with more unknown labels than this is not a set of forms. */
const MOST_LABELS = 60;
const KINDS_OF_LABELS = ['money', 'date', 'code', 'party'] as const;
/** The fields without a value, and the values that no field has and whose label this package does not know, such as "Cut-off for funds | 2026-03-05". */
function unusedValues(schema: TableSchema, { raw, checked, lines }: Reading): { label: PrintedLabel; spot: Spot; fields: string[] }[] {
  const columns = schema.columns.flatMap(column => { const kind = kindOf(column); return kind === 'date' || kind === 'code' || kind === 'money' ? [{ column, kind, concept: conceptOf([column.name, ...(column.aliases ?? [])], kind) }] : []; });
  return (['date', 'code', 'money'] as const).flatMap(kind => {
    const own = columns.filter(item => item.kind === kind && item.concept);
    const fields = own.flatMap(({ column, concept }) => checked.data[column.name] === null && !checked.review.some(({ path }) => path === column.name) && LABELS[kind][concept!] ? [concept!] : []);
    if (!fields.length) return [];
    const used = new Set(own.flatMap(({ column }) => (raw.fields[column.name] ?? []).flatMap(({ value }) => value ? [keyOf(kind, value)] : [])));
    // A row of the table has several amounts, and its header is not a label of the document.
    const isRow = ({ segments }: Line): boolean => kind !== 'date' && segments.flatMap(({ text }) => amountsIn(text)).length > 1;
    return lines.flatMap((line, index) => isRow(line) ? [] : line.segments.flatMap(({ text }, segment) => {
      const found = kind === 'date' ? datesIn(text) : kind === 'money' ? amountsIn(text).filter(({ money }) => money) : [...text.matchAll(/\S*\d\S*$/g)].map(match => ({ start: match.index, end: text.length, text: match[0] }));
      if (found.length !== 1 || used.has(keyOf(kind, found[0]!.text)) || (kind === 'code' && (datesIn(text).length || amountsIn(text).some(({ money }) => money)))) return [];
      const spot = { index, segment, start: found[0]!.start, end: found[0]!.end };
      // In "Napier 4110" and "Suite 204" the words are no label. A label has its own cell, or a mark behind it.
      const inside = kind === 'date' ? withoutWeekday(text.slice(0, spot.start)) : text.slice(0, spot.start), alone = !/[\p{L}\p{N}]/u.test(inside + text.slice(spot.end));
      const place = alone || (isWords(inside) && (kind !== 'code' || /[:#]\s*$/.test(inside))) ? placeOfLabel(lines, spot, kind, isWords) : null;
      const label = place && textAt(lines, place).trim();
      return label && !KINDS_OF_LABELS.some(other => other === kind ? knownConcept(label, other) : labelIn(label, other)) ? [{ label: { kind, text: label, ...place }, spot, fields }] : [];
    }));
  });
}

/** Asks for the meaning of labels that the package does not know, if a field has no value. "Cut-off for funds" is then a due date that the model did not return. */
async function findMissed(schema: TableSchema, found: Reading[], assume: Assume, labels: LabelMeanings): Promise<void> {
  const all = found.flatMap(item => remembering(() => unusedValues(schema, item)).map(value => ({ item, value })));
  const names = [...new Set(all.map(({ value }) => value.label.text))].slice(0, MOST_LABELS);
  const open = all.filter(({ value }) => names.includes(value.label.text));
  const meant = await labels.of(open.map(({ item, value }) => ({ lines: item.lines, label: value.label })));
  for (const [at, { item, value: { label, spot, fields } }] of open.entries()) {
    const concept = fields.find(field => meant[at]!.includes(field));
    if (!concept || signs(textAt(item.lines, label)) !== signs(label.text)) continue;
    const lines = withLabel(item.lines, label, LABELS[label.kind][concept]!, spot);
    Object.assign(item, { lines, checked: item.check(assume, lines, item.raw, item.number) });
  }
}

/** Gives the values that did not pass the checks a second look of the model. A record changes only if fewer values need a review. */
export async function confirmValues(schema: TableSchema, found: (Reading | null)[], pages: Map<number, Page>, assume: Assume, options: ConfirmOptions): Promise<void> {
  const { provider, concurrency, signal, onUsage } = options;
  const labels = new LabelMeanings({ provider, signal, onUsage });
  await findMissed(schema, found.filter((item): item is Reading => item !== null), assume, labels);
  const open = found.filter((item): item is Reading => Boolean(item && targetsOf(schema, item).length));
  const [formsOf, numbersOf] = [formsOfVendors(schema, found), numbersOfVendors(schema, found)];
  const cells = new Map<string, number>();
  for (const item of found) for (const { segments } of item?.lines ?? []) for (const { text } of segments) cells.set(cellKey(text), (cells.get(cellKey(text)) ?? 0) + 1);
  let states = open.map(item => ({ item, seen: new Set<string>(), /** A part of the page did not show these values. */ again: new Set<string>() }));
  for (let round = 0; round < 3 && states.length; round++) {
    // The labels of all records are collected before the question, so the same file always gives the same questions.
    const looked: { target: Target; look: Look; label: ReturnType<typeof unknownLabel> }[][] = [];
    await pool(states, concurrency, async ({ item, seen, again }, index) => {
      const chosen = chooseCells(targetsOf(schema, item).filter(({ path }) => !seen.has(path) || again.has(path)));
      const asked = remembering(() => chosen.flatMap(target => { seen.add(target.path); const question = questionFor(target, item, pages, again.has(target.path)); return question ? [{ target, question }] : []; }));
      again.clear();
      const looks = asked.length ? await askAgain(provider, asked.map(({ question }) => question), { signal, onUsage }) : [];
      for (const [at, { target, question }] of asked.entries()) if (question.place && !target.child && !looks[at]?.value) again.add(target.path);
      looked[index] = asked.flatMap(({ target }, at) => looks[at] ? [{ target, look: looks[at]!, label: unknownLabel(target, looks[at]!, item) }] : []);
    });
    const meant = await labels.of(looked.flatMap(answers => answers.flatMap(({ label }) => label ? [label] : [])));
    for (const [at, answers] of looked.entries()) {
      throwIfAborted(signal);
      const { item } = states[at]!;
      const answered = answers.map(({ target, look, label }): Answered => ({ target, look, meanings: label ? meant.shift()! : [] }));
      remembering(() => settleAll(schema, item, answered, pages, assume, { forms: formsOf(item), numbers: numbersOf(item), cells }));
    }
    states = states.filter(({ item, again }, at) => (looked[at]!.length || again.size) && targetsOf(schema, item).length);
  }
  const all = found.filter((item): item is Reading => item !== null), orders = ordersOf(schema, all);
  await pool(all, concurrency, async item => { await lookForLetters(schema, item, pages, assume, orders, options); await lookForSign(schema, item, pages, assume, options); });
}

/** All fields, the misread cells, and a few rows with cells in an unknown column. */
function chooseCells(targets: Target[]): Target[] {
  const rows = new Set<number>();
  let cells = 0;
  return targets.filter(({ child, row, reasons }) => {
    if (!child) return true;
    if (![...reasons].some(reason => READING.has(reason) || reason === 'maybe-missed')) { rows.add(row!); if (rows.size > ROWS_FOR_COLUMNS && [...rows].indexOf(row!) >= ROWS_FOR_COLUMNS) return false; }
    return ++cells <= MOST_CELLS;
  });
}
