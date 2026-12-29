// Asks the model a second time about the values that did not pass the checks, and compares the answers. The second question does
// not show the first answer. Two equal answers show what an unknown label means, or which word OCR misread. The lines get the
// known label or the correct word, and then all checks run again: the other amounts, the columns and the sums must still agree.
import { distance, looksSame } from './lookalike.js';
import { amountsIn, conceptOf, datesIn, labelIn, type Kind } from './labels.js';
import { normalizeName } from '../names.js';
import type { ModelProvider, ModelResponse, SchemaColumn, TableSchema } from '../types.js';
import type { Line, Page } from './pages.js';
import { rowsOf } from './reading.js';
import { askAgain, boxesOf, formsOfVendors, type Box, type Look, type Question, type Reading } from './second-look.js';
import { formOf } from './repair.js';
import { pool } from './split.js';
import { tableHeader } from './table-header.js';
import type { Assume, RawRecord, ReviewReason } from './verify.js';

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
  due: /\b(?:ship\w*|deliver\w*|order\w*|issue\w*|start\w*|begin\w*|end\w*|print\w*|expir\w*|valid\w*|service|period|from|receiv\w*|invoiced?|billed|discount\w*|paid)\b/i
};
const ACCEPTED: Record<string, string[]> = { order: ['order', 'reference'], invoice: ['invoice', 'document'], total: ['total', 'due', 'balance'], balance: ['balance', 'due'], tax: ['tax', 'tax-included'], issue: ['issue', 'date'], date: ['date', 'issue'], due: ['due'] };
/** Below this confidence, two equal answers of the model count more than the reading of OCR. */
const UNSURE = 90;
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

function withText(lines: Line[], { index, segment, start, end }: Spot, text: string): Line[] {
  return lines.map((line, at) => {
    if (at !== index) return line;
    const segments = line.segments.map((item, cell) => cell === segment ? { ...item, text: `${item.text.slice(0, start)}${text}${item.text.slice(end)}` } : item);
    return { ...line, segments, text: segments.map(item => item.text).join('  ') };
  });
}

/** True if the printed words are the label of something else, for example "Ship date" for the date of an invoice. */
function isOther(label: string, kind: Kind, concept: string | null): boolean {
  if (kind === 'date') return Boolean(concept && OTHER_DATES[concept]?.test(label));
  const known = labelIn(label, kind)?.concept;
  // "Goods total" is a kind of subtotal. The sum of the items decides.
  return Boolean(known && known !== concept && !(ACCEPTED[concept ?? ''] ?? []).includes(known) && !(kind === 'money' && concept === 'subtotal' && known === 'total') && !(kind === 'cell' && known === 'quantity' && /^\W*units?\W*$/i.test(label)));
}

/** True if a cell shows the printed words that the model returned as a label. OCR can misread one letter in five, and add a sign for dirt behind the words. */
function isLabel(text: string, label: string, scanned: boolean): boolean {
  const [have, wanted] = [signs(text), signs(label)];
  if (!have || !wanted) return false;
  if (have === wanted || (wanted.length >= 4 && have.endsWith(wanted))) return true;
  return scanned && ((have.length === wanted.length + 1 && have.startsWith(wanted)) || (wanted.length >= 5 && distance(have, wanted) * 5 <= wanted.length));
}

/** Puts a known label in the place of the printed words that name a value. Null if these words do not stand beside the value or above it. */
function relabel(lines: Line[], spot: Spot, label: string, kind: Kind, concept: string | null, name: string): Line[] | null {
  if (!signs(label) || isOther(label, kind, concept)) return null;
  const known = LABELS[kind][concept ?? ''] ?? normalizeName(name);
  const { segments, page, fromImage } = lines[spot.index]!;
  const own = segments[spot.segment]!;
  const names = (text: string): boolean => isLabel(text, label, Boolean(fromImage));
  if (kind !== 'cell') {
    if (names(own.text.slice(0, spot.start))) return withText(lines, { ...spot, start: 0, end: spot.start }, `${known}: `);
    for (let at = spot.segment - 1; at >= 0; at--) if (names(segments[at]!.text)) return withText(lines, { index: spot.index, segment: at, start: 0, end: segments[at]!.text.length }, `${known}:`);
  }
  for (let up = spot.index - 1; up >= Math.max(0, spot.index - (kind === 'cell' ? 80 : 3)); up--) {
    const line = lines[up]!;
    if (line.page !== page) break;
    const at = line.segments.findIndex(({ text, x0, x1 }) => names(text) && x0 < own.x1 + 12 && x1 > own.x0 - 12);
    if (at >= 0) return withText(lines, { index: up, segment: at, start: 0, end: line.segments[at]!.text.length }, known);
  }
  return null;
}

/** The lines without the cells in front of the name of the vendor, for example a title such as "Work Statement". Null if the name is not in the first lines. */
function withoutFront(lines: Line[], { index, segment, start }: Spot): Line[] | null {
  if (!segment || start || index >= 5) return null;
  return lines.map((line, at) => { if (at !== index) return line; const segments = line.segments.slice(segment); return { ...line, segments, text: segments.map(item => item.text).join('  ') }; });
}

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
    for (let count = Math.max(1, size - 1); count <= size + 1; count++) for (let from = 0; from + count <= words.length; from++) {
      const [start, end] = [words[from]!.index, words[from + count - 1]!.index + words[from + count - 1]![0].length];
      const part = text.slice(start, end);
      const far = signs(part) ? distance(goal, signs(part)) : Infinity;
      if (far <= goal.length * most && (!best || far < best.far) && isFree(part, lines[index]!, far)) best = { spot: { index, segment, start, end }, far };
    }
  }
  return best?.spot ?? null;
}
/** The word that OCR misread, if both answers of the model agree on the value. */
function misreadSpot(kind: ValueKind, { value, label }: { value: string; label: string | null }, lines: Line[], within: number[], pages: Map<number, Page>): Spot | null {
  const unsure = (part: string, line: Line): boolean => confidenceOf(pages.get(line.page), line, part) < UNSURE;
  const found = nearestSpot(value, lines, within, 1 / 3, (part, line) => looksSame(value, part) || (kind === 'text' || kind === 'party' || kind === 'money' ? digits(part) === digits(value) : false) || (kind !== 'text' && kind !== 'party' && unsure(part, line)));
  if (found || kind !== 'code' || !label) return found;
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
const wordsOf = ({ name, description, aliases }: SchemaColumn): string => [normalizeName(name), description, aliases?.length ? `also called ${aliases.slice(0, 4).join(', ')}` : ''].filter(Boolean).join('. ');

/** The values with a review entry that a second answer can settle. */
function targetsOf(schema: TableSchema, { checked }: Reading): Target[] {
  const targets = new Map<string, Target>();
  for (const { path, reason, message, candidate } of checked.review) {
    if (!path || !(READING.has(reason) || MEANING.has(reason)) || /day and month/.test(message)) continue;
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
  const near = target.candidate ? lines.find(line => line.text.includes(target.candidate!)) : undefined;
  const page = pages.get(cited ?? near?.page ?? item.numbers[0]!) ?? pages.get(item.numbers[0]!)!;
  const what = `${wordsOf(column)}`;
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
interface Change { raw: RawRecord; lines: Line[]; number?: string }
/** The record with what the two answers prove. Null if they prove nothing. */
function settle(target: Target, answer: Look, item: Reading, pages: Map<number, Page>, { raw: values, lines }: Change, forms: Set<string>): Change[] {
  const { kind, concept, column, child, row } = target;
  if (!answer.value) return [];
  // "W0133631" and "WO133631": the other numbers of the vendor show which one is right.
  const read = firstAnswer(values, target);
  const known = kind === 'code' && NUMBERS.has(concept ?? '') && read && read !== answer.value && looksSame(read, answer.value) ? [read, answer.value].filter(value => forms.has(formOf(value))) : [];
  const look = { value: known.length === 1 ? known[0]! : answer.value, label: answer.label };
  const raw = known.length === 1 ? withAnswer(values, target, look.value, null) : values;
  const first = firstAnswer(raw, target);
  const equal = first !== null && keyOf(kind, first) === keyOf(kind, look.value);
  // The answer that assigned the pages can have a misread sign too.
  const assigned = item.number ?? item.record.number;
  const number: { number?: string } = kind === 'code' && assigned && NUMBERS.has(concept ?? '') && equal && looksSame(assigned, first) ? { number: first } : {};
  const within = child ? rowLines(item, child, row!) : lines.map((_, index) => index);
  const inside = (spots: Spot[]): Spot[] => spots.filter(({ index }) => within.includes(index));
  const labels: Kind | null = child ? 'cell' : kindOfLabels(kind);
  const spots = inside(spotsOf(kind, look.value, lines));
  if (!equal) {
    // OCR and the second answer read the same value, and the first one is not printed. All checks of the label must pass for it.
    // Two different names, or two printed values, need a person.
    const sameName = (kind !== 'party' && kind !== 'text') || (first !== null && distance(signs(first), signs(look.value)) * 3 <= signs(first).length);
    const changed = spots.length && sameName && (first === null || [...target.reasons].every(reason => READING.has(reason))) ? withAnswer(raw, target, look.value, lines[spots[0]!.index]!.page) : null;
    return changed ? [{ raw: changed, lines }, ...labeled(changed, first === null)] : [];
  }
  // OCR can read "W" as "w".
  if (spots.length) return [{ raw, lines, ...number }, ...spots.map(spot => ({ raw, lines: withText(lines, spot, first!), ...number })), ...labeled(raw, true)];
  // OCR misread the value.
  if (!lines.some(line => line.fromImage)) return [];
  const spot = misreadSpot(kind, look, lines, within, pages);
  if (!spot) return [];
  const { start, end } = spot;
  // The pages can be assigned by the same misread word.
  if (kind === 'code' && assigned && NUMBERS.has(concept ?? '') && looksSame(assigned, lines[spot.index]!.segments[spot.segment]!.text.slice(start, end))) number.number = first!;
  const corrected = withText(lines, spot, first!);
  // The label of the value, or the title beside the name, can be damaged too.
  return [{ raw, lines: corrected, ...number }, ...labeled(raw, true, corrected)];

  function labeled(values: RawRecord, allowed: boolean, text = lines): Change[] {
    if (!allowed || !labels) return [];
    return inside(spotsOf(kind, look.value, text)).flatMap(spot => {
      const changes = kind === 'party' ? [withoutFront(text, spot)] : !look.label ? [] : [relabel(text, spot, look.label, labels, concept, column.name), child && labelIn(look.label, 'cell')?.concept === concept ? apart(text, spot) : null];
      return changes.flatMap(changed => changed ? [{ raw: values, lines: changed, ...number }] : []);
    });
  }
}

export interface ConfirmOptions { provider: ModelProvider; concurrency: number; signal?: AbortSignal; onUsage: (usage: ModelResponse['usage']) => void }

/** Gives the values that did not pass the checks a second look of the model. A record changes only if fewer values need a review. */
export async function confirmValues(schema: TableSchema, found: (Reading | null)[], pages: Map<number, Page>, assume: Assume, { provider, concurrency, signal, onUsage }: ConfirmOptions): Promise<void> {
  const open = found.filter((item): item is Reading => Boolean(item && targetsOf(schema, item).length));
  const formsOf = formsOfVendors(schema, found);
  await pool(open, concurrency, async item => {
    const forms = formsOf(item);
    const seen = new Set<string>();
    // A part of the page that did not show the value.
    const again = new Set<string>();
    for (let round = 0; round < 3; round++) {
      const targets = targetsOf(schema, item).filter(({ path }) => !seen.has(path) || again.has(path));
      const chosen = chooseCells(targets);
      const asked = chosen.flatMap(target => { seen.add(target.path); const question = questionFor(target, item, pages, again.has(target.path)); return question ? [{ target, question }] : []; });
      again.clear();
      if (!asked.length) return;
      const looks = await askAgain(provider, asked.map(({ question }) => question), { signal, onUsage });
      const keep = (change: Change): boolean => {
        const number = change.number ?? item.number;
        const checked = item.check(assume, change.lines, change.raw, number);
        if (checked.review.length >= item.checked.review.length) return false;
        Object.assign(item, { checked, raw: change.raw, lines: change.lines, number });
        return true;
      };
      for (const [at, { target, question }] of asked.entries()) if (question.place && !target.child && !looks[at]?.value) again.add(target.path);
      const answered = asked.flatMap(({ target }, at) => looks[at] ? [{ target, look: looks[at]! }] : []);
      // Two unknown columns can need their labels at the same time.
      let all: Change = { raw: item.raw, lines: item.lines };
      for (const { target, look } of answered) all = settle(target, look, item, pages, all, forms)[0] ?? all;
      if (all.lines !== item.lines || all.raw !== item.raw || all.number) keep(all);
      for (const { target, look } of answered) if (item.checked.review.some(({ path }) => path === target.path)) settle(target, look, item, pages, { raw: item.raw, lines: item.lines }, forms).some(keep);
      if (!item.checked.review.length) return;
    }
  });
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
