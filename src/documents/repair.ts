// Corrects words that OCR misread, before the checks run. The model reads the image and OCR reads the image, and the two
// differ in one word. The word is corrected only if something else proves the reading of the model: the arithmetic of the
// document, the form of the number, or the same value in another place. All labels and columns are checked after that.
import { TRANSPORT, amountsIn, conceptOf, datesIn, labelIn, plainNumber } from './labels.js';
import type { Header } from './labels.js';
import { distance, hasExtraLetter, hasThinSlash, isDateWithoutSlashes, looksSame, once, shape, withLetters, fitsSeries } from './lookalike.js';
import { normalizeName } from '../names.js';
import { tableHeader } from './table-header.js';
import type { ChildSchema, SchemaColumn, TableSchema } from '../types.js';
import type { Line, Segment } from './pages.js';
import type { CitedRow, RawRecord } from './verify.js';

/** What other records of the file show, because they passed the checks. */
export interface Known {
  /** Names of companies that OCR read in the same way as the model. */
  names: ReadonlySet<string>;
  /** Names of items that passed the checks in any record of the file, in small letters. */
  items?: ReadonlySet<string>;
  /** The number of the document in the answers of the split stage, by its form without spaces. */
  numbers: ReadonlyMap<string, string>;
  /** The forms of the numbers of this vendor on other documents, such as "I999999". */
  forms: ReadonlySet<string>;
  /** The numbers on the other documents of this vendor. */
  series?: readonly string[];
}

const isNumeric = (column: SchemaColumn): boolean => column.type === 'number' || column.type === 'integer';
const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();
export interface Repaired { raw: RawRecord; lines: Line[]; /** The number of the document, if OCR misread a letter in it. */ number?: string }
export const compact = (text: string): string => text.replace(/^#\s*/, '').replace(/\s+/g, '').toUpperCase();
interface Token { segment: number; start: number; end: number; text: string }
/** True if the texts differ only where the first one has one or two digits and OCR read letters: "38 x 89" and "ic x 89". */
const isLetterForDigit = (wanted: string, ocr: string): boolean => {
  if (wanted.length !== ocr.length) return false;
  const other = [...wanted].flatMap((sign, at) => sign === ocr[at] ? [] : [[sign, ocr[at]!] as const]);
  return other.length > 0 && other.length <= 2 && other.every(([sign, read]) => /\d/.test(sign) && /\p{L}/u.test(read));
};
/** True for "Ad4 letterheads" as "A4 letterheads": one letter too many beside a digit. */
const hasLetterTooMany = (wanted: string, ocr: string): boolean => {
  if (ocr.length !== wanted.length + 1) return false;
  const at = [...ocr].findIndex((sign, index) => sign !== wanted[index]);
  return /\p{L}/u.test(ocr[at]!) && /\d/.test(`${ocr[at - 1] ?? ''}${ocr[at + 1] ?? ''}`) && ocr.slice(at + 1) === wanted.slice(at);
};
const digitsOf = (text: string): string => text.replace(/\D/g, '');
/** An amount without spaces, and with one form of the apostrophe. */
const plainMarks = (number: string): string => number.replace(/\s/g, '').replace(/[’‘`´]/g, "'");
/** The letters and digits of a text. */
const signs = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** "S1/0000689" and "P0-48308" mix letters and digits. "SI/0000689" has a group of letters and a group of digits. */
const orderly = (text: string): boolean => text.split(/[^\p{L}\p{N}]+/u).every(part => /^(?:\p{L}*|\p{N}*|\p{L}+\p{N}+)$/u.test(part));

/** True for an amount with a minus or a bracket, also with the minus behind it: "20.00-". */
const isSigned = (text: string): boolean => /^\W*[-−–(]|\d\s*[-−–]\W*$/.test(text);

/** Money with the same digits and the same number of decimals: "9.793.20" and "9,793.20". */
function sameDigits(model: string, ocr: string): boolean {
  const decimals = (text: string): number => /[^\d](\d+)\D*$/.exec(text)?.[1]!.length ?? 0;
  return digitsOf(model).length >= 3 && digitsOf(model) === digitsOf(ocr) && decimals(model) === decimals(ocr) && /^\W*\d(?:\W?\d)*\W*$/.test(ocr) && isSigned(model) === isSigned(ocr);
}
/** "27.57497" for "27.574,97": one of the two marks is lost, and the other one has its place. */
const hasOneMark = (model: string, ocr: string): boolean => { const [, front, rest] = /^\D{0,4}(\d{1,3})[.,](\d{5})\W?$/.exec(ocr) ?? [], [, own, more, end] = /(\d{1,3})[.,'’ ](\d{3})[.,](\d\d)\W*$/.exec(model) ?? []; return front !== undefined && front === own && rest === `${more}${end}`; };
/** True for "131850" as the reading of "1,318.50": OCR lost the point and the comma, and all digits agree. */
const isWithoutPoint = (model: string, ocr: string): boolean => (/^\D{0,4}\d{3,9}\W?$/.test(ocr) || hasOneMark(model, ocr)) && !/\p{L}/u.test(ocr) && /\d[.,]\d\d\W*$/.test(model) && digitsOf(model) === digitsOf(ocr) && isSigned(model) === isSigned(ocr);
/** The number of digits that can differ if arithmetic proves the number. OCR loses and adds digits where dirt touches them. */
const closeTo = (wanted: string, text: string): number => { const far = distance(digitsOf(wanted), digitsOf(text)); return digitsOf(text) && far <= Math.max(1, Math.ceil(digitsOf(wanted).length / 2)) ? far : Infinity; };

/** The words of a line without the signs around them, such as "#1421," and "(1421)". */
const codeWords = (line: Line): string[] => line.segments.flatMap(({ text }) => text.split(/\s+/)).map(word => word.replace(/^[#:(]+|[,;:)]+$/g, '')).filter(Boolean);
const nearest = (wanted: string, tokens: Token[]): Token | undefined => tokens.map(token => ({ token, far: closeTo(wanted, token.text) })).filter(({ far }) => far < Infinity).sort((a, b) => a.far - b.far)[0]?.token;

/** The decimal mark of most amounts. One misread separator does not change it. */
function usualMark(lines: Line[], text = ''): '.' | ',' | null {
  const ends = [...lines.flatMap(line => line.segments.map(segment => segment.text)), text].flatMap(part => amountsIn(part)).map(({ number }) => /([.,])\d{2}$/.exec(number)?.[1]).filter(Boolean);
  const points = ends.filter(end => end === '.').length;
  return points * 3 > ends.length * 2 ? '.' : (ends.length - points) * 3 > ends.length * 2 ? ',' : null;
}

/** Usual labels, to compare a misread label with. */
const LABELS: Record<string, string[]> = { subtotal: ['net amount', 'net total', 'subtotal', 'sub total', 'sub-total', 'total before tax'] };
/** The columns of a record that hold its parts and its total. */
const PARTS: Record<string, number> = { subtotal: 1, tax: 1, shipping: 1, tip: 1, fee: 1, discount: -1 };

/** "SI/0000689" has the form "SI/9999999". */
export const formOf = (number: string): string => compact(number).replace(/\d/g, '9');

/** Returns the lines with corrected words, and the values in the form in which they are printed. Lines that did not change are the same objects. */
export function repairLines(schema: TableSchema, answer: RawRecord, lines: Line[], known: Known): Repaired | null {
  const raw = trimmed(schema, answer);
  const out = [...lines];
  let found: string | undefined;
  let changed = false;
  const mark = usualMark(lines);
  const number = (text: string | null | undefined): number | null => {
    const [amount, ...others] = text ? amountsIn(text) : [];
    const plain = amount && !others.length ? plainNumber(amount.number, mark) ?? plainNumber(amount.number, usualMark([], text!)) : null;
    return plain === null ? null : Number(plain) * (amount!.negative ? -1 : 1);
  };
  /** True if the amounts of the document have cents. An amount without them has then lost its point. */
  const withCents = mark !== null && lines.reduce((sum, { segments }) => sum + segments.filter(({ text }) => /\d[.,]\d\d\W*$/.test(text)).length, 0) >= 4;
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.0051;
  const change = (index: number, segment: number, start: number, end: number, text: string): void => {
    changed = true;
    const line = out[index]!;
    const segments = line.segments.map((item, at): Segment => at === segment ? { ...item, text: `${item.text.slice(0, start)}${text}${item.text.slice(end)}` } : item);
    out[index] = { ...line, segments, text: segments.map(item => item.text).join('  ') };
  };
  /** The word with the brackets of its cell: "2371.59)" of "(CHF 2371.59)" is "(2371.59)". */
  const inBrackets = (index: number, { segment, text }: Token): string => /^\s*\(.*\)\s*$/.test(out[index]!.segments[segment]!.text) && /\d/.test(text) ? `(${text.replace(/[()]/g, '')})` : text;
  /** Puts an amount in the place of a word. The currency beside the word stays: "EUR 30.321.93" becomes "EUR 30.321,93". */
  const put = (index: number, { segment, start, end, text: word }: Token, text: string): void => {
    const cell = out[index]!.segments[segment]!.text, beside = `${cell.slice(0, start)} ${cell.slice(end)}`, [amount] = amountsIn(text);
    const isNamed = amount?.symbol && !/[\p{L}\p{Sc}]/u.test(word) && beside.toUpperCase().includes(amount.symbol.toUpperCase());
    change(index, segment, start, end, isNamed ? `${amount.negative && !/[-−–(]/.test(beside) ? '-' : ''}${amount.number}${beside.includes('(') && word.endsWith(')') ? ')' : ''}` : text);
  };
  /** Each word that has a digit, and each cell of one word or of digits only, such as "124 44". */
  const tokens = (index: number): Token[] => out[index]!.segments.flatMap(({ text }, segment) => [
    ...[...text.matchAll(/\S+/g)].filter(([word]) => /\d/.test(word) || word === text.trim()).map(match => ({ segment, start: match.index, end: match.index + match[0].length, text: match[0] })),
    // "i i" for "1"
    ...(/^\s*\D\s\D\s*$/.test(text) ? [{ segment, start: 0, end: text.length, text }] : []),
    ...(/^\W*\d[^\p{L}]*\s[^\p{L}]*\d\W*$/u.test(text) ? [{ segment, start: 0, end: text.length, text }] : [])
  ]);
  /** Of two forms with the same digits, the one with the separators of this document is right. Returns true if it is the form of OCR. */
  const printedForm = (model: string, ocr: string): boolean => number(ocr) !== null && amountsIn(ocr)[0]!.number.replace(/\d/g, '') !== amountsIn(model)[0]?.number.replace(/\d/g, '')
    && usualMark([], ocr) === mark && usualMark([], model) !== mark;
  /** True if the line has the amount with the same separators. A narrow space can be missing. */
  const holds = (index: number, value: string, isOwn: (segment: number) => boolean = () => true): boolean => {
    const [wanted] = amountsIn(value);
    return Boolean(wanted) && out[index]!.segments.some(({ text }, segment) => isOwn(segment) && amountsIn(text).some(item => item.negative === wanted!.negative && plainMarks(item.number) === plainMarks(wanted!.number)));
  };
  withSigns();
  const fieldOf = (name: string): string | null => { const values = [...new Set((raw.fields[name] ?? []).map(item => item.value).filter((value): value is string => Boolean(value?.trim())).map(squash))]; return values.length === 1 ? values[0]! : null; };

  // --- The rows of the line items. ---
  const rowIndexes = new Set<number>();
  for (const child of schema.children ?? []) {
    let from = 0;
    for (const row of raw.children[child.name] ?? []) {
      const index = findRow(child, row, from);
      if (index === null) continue;
      from = index + 1;
      rowIndexes.add(index);
      repairRow(child, row, index);
    }
  }

  /**
   * OCR does not know each currency sign: it reads "₹428.68" as "3428.68", and "₹14,151.84" as "vl4,151.84". If the model reads one sign in
   * front of the amounts, and two or more of them stand in the lines with one other sign there, each of these signs is the currency.
   */
  function withSigns(): void {
    const digits = (text: string): string => shape(text).replace(/[^\p{L}\p{N}]/gu, ''), amounts = new Map<string, string>(), found = new Set<string>();
    const values = [...schema.columns.filter(isNumeric).flatMap(({ name }) => (raw.fields[name] ?? []).map(({ value }) => value)), ...(schema.children ?? []).flatMap(child => (raw.children[child.name] ?? []).flatMap(({ cells }) => child.columns.filter(isNumeric).map(({ name }) => cells[name] ?? null)))];
    for (const value of values) {
      const [, sign, rest] = /^[-−–(]?\s*(\p{Sc})\s?(\d[\d.,'’ ]*[.,]\d{2})(?:\)|\s?[-−–])?$/u.exec(value?.trim() ?? '') ?? [];
      if (sign) { found.add(sign); amounts.set(digits(rest!), rest!); }
    }
    if (found.size !== 1) return;
    const [sign] = found, places: { index: number; segment: number; start: number; end: number; text: string }[] = [];
    let plain = 0;
    lines.forEach((line, index) => { if (line.fromImage) line.segments.forEach(({ text }, segment) => { for (const match of text.matchAll(/((?:^|(?<=\s))[:;]?[-−–(]?)(\S+?)(\)|-)?(?=\s|$)/gu)) {
      const [, front, word, end = ''] = match, isOpen = sign === '₹' && /^[[({|]/.test(word!) && !end, rest = amounts.get(digits(word!.slice(1))) ?? (isOpen ? amounts.get(digits(word!.slice(2))) : undefined);
      // OCR knows "$", "€" and "£", so they are what the page shows.
      if (word!.includes(sign!) || word!.length < 4 || /^[$€£]/.test(word!)) continue;
      if (amounts.has(digits(word!)) && /^[\p{L}\p{N}]/u.test(word!)) plain += 1; else if (rest) places.push({ index, segment, start: match.index, end: match.index + match[0].length, text: `${sign === '₹' && !end ? front!.replace('(', '') : front}${sign}${rest}${end}` });
    } }); });
    // OCR does not know "₹" at all. A document can have it only once: "₹20,923.68", with the same amount without the sign in another place.
    // "¥" is a sign of its own, so one place at least has another reading.
    const isUnknown = places.some(({ index, segment, start, text }) => !lines[index]!.segments[segment]!.text.slice(start, start + text.length).includes('¥'));
    if (isUnknown && (sign === '₹' || (places.length > plain && new Set(places.map(({ text }) => text)).size > 1))) {
      // "02,106.52" and "-X0.01" beside "₹11,702.90", which OCR read as "011,702.90", and "3462.22" in a document that writes "3,462.22".
      if (sign === '₹') {
        const seen = new Set(places.map(({ index, segment, start }) => /[^\s:;(-]/.exec(lines[index]!.segments[segment]!.text.slice(start))?.[0])), isGrouped = [...amounts.values()].some(text => /\d,\d{3}\.\d/.test(text));
        lines.forEach((line, index) => { if (line.fromImage) line.segments.forEach(({ text }, segment) => {
          const found = /(?<=^|\s)(-?\(?)([oO0](?=[l1-9])|[^\p{N}\p{Sc}\s.,()-])([l1-9][\dl]{0,2}(?:,[\dl]{2,3})*\.\d{2}|0\.\d{2})(?=\)?\s*$)/u.exec(text) ?? (isGrouped ? /(?<=^|\s)(-?\(?)(\d)([1-9]\d\d\.\d{2})(?=\)?\s*$)/.exec(text) : null) ?? (line.segments.some(cell => labelIn(cell.text, 'money')?.concept === 'rounding') ? /(?<=^|\s)(-?\(?)(\d)(0\.\d{2})(?=\)?\s*$)/.exec(text) : null);
          if (!found || (/\d/.test(found[2]!) && found[2] !== '0' && !seen.has(found[2])) || places.some(place => place.index === index && place.segment === segment) || (found.index > 0 && !labelIn(text.slice(0, found.index), 'money'))) return;
          places.push({ index, segment, start: found.index, end: found.index + found[0].length, text: `${found[1]}${sign}${found[3]!.replace(/l/g, '1')}` });
        }); });
      }
      for (const { index, segment, start, end, text } of places.reverse()) change(index, segment, start, end, text);
    }
  }

  /** The line that has the most words and numbers of the item. */
  function findRow(child: ChildSchema, row: CitedRow, from: number): number | null {
    const values = child.columns.flatMap(column => { const value = row.cells[column.name]; return value ? [{ column, value }] : []; });
    const words = values.filter(({ column }) => !isNumeric(column)).flatMap(({ value }) => normalizeName(value).split(' ')).filter(word => word.length > 1);
    const numbers = values.filter(({ column }) => isNumeric(column)).map(({ value }) => value);
    let best: { index: number; score: number } | null = null;
    for (let index = from; index < lines.length && index < from + 60; index++) {
      if (row.page !== null && lines[index]!.page !== row.page) continue;
      const have = normalizeName(lines[index]!.text).split(' ');
      const named = words.length ? words.filter(word => have.some(other => other === word || (word.length >= 4 && distance(word, other, 3) * 4 <= word.length))).length / words.length : 0;
      const counted = numbers.length ? numbers.filter(value => holds(index, value) || (withCents && lines[index]!.segments.some(({ text }) => isWithoutPoint(value, text.trim())))).length / numbers.length : 0;
      const score = named + counted;
      if (score >= 0.8 && (!best || score > best.score + 0.01)) best = { index, score };
      if (score >= 1.9) break;
    }
    return best?.index ?? null;
  }

  function repairRow(child: ChildSchema, row: CitedRow, index: number): void {
    // First the words of the description, because the "1" in "5 1b" is not a quantity. The digits must agree, and the letters can differ a little.
    for (const column of child.columns.filter(item => !isNumeric(item))) {
      const value = row.cells[column.name];
      if (!value || out[index]!.segments.some(({ text }) => text.toLowerCase().includes(squash(value).toLowerCase()))) continue;
      const usual = agreedName(squash(value), index);
      if (usual) { row.cells[column.name] = usual; changed = true; continue; }
      if (!repairText(value, [index]) && !repairKnown(squash(value), index)) repairWrapped(squash(value), index);
    }
    const read = () => child.columns.filter(isNumeric).flatMap(column => {
      const text = row.cells[column.name];
      const value = number(text);
      return text && value !== null ? [{ name: column.name, concept: conceptOf([column.name, ...(column.aliases ?? [])], 'cell'), text: squash(text), value }] : [];
    });
    let cells = read();
    const by = (concept: string) => cells.find(cell => cell.concept === concept);
    // "1 x 281.86 less 5% is 267.77": the discount stands in the row.
    const rates = out[index]!.segments.flatMap(({ text }) => [...text.matchAll(/(?<![\d.,])(\d{1,2}(?:[.,]\d{1,2})?)\s?%/g)].map(match => Number(match[1]!.replace(',', '.')) / 100));
    const multiplies = (read?: { concept: string | null; value: number }): boolean => { const [quantity, price, amount] = ['quantity', 'price', 'amount'].map(concept => concept === read?.concept ? read : by(concept)); return Boolean(quantity && price && amount && quantity.value !== 0 && price.value !== 0 && [0, ...rates].some(rate => near(quantity.value * price.value * (1 - rate), amount.value))); };
    // The model can copy a spot in front of a count: ".1" for "1".
    const spot = child.columns.find(column => isNumeric(column) && /^\s*[.,]\s?\d+\s*$/.test(row.cells[column.name] ?? ''))?.name;
    if (spot && !multiplies()) {
      const before = row.cells[spot]!;
      row.cells[spot] = before.replace(/^\s*[.,]/, '').trim();
      cells = read();
      if (multiplies()) changed = true; else { row.cells[spot] = before; cells = read(); }
    }
    // Dirt in front of the price: "1 | -192.05 | 192.05". The count and the amount have no sign, so the price has none.
    const dashed = out[index]!.segments.flatMap(({ text }, segment) => amountsIn(text).filter(item => item.negative).map(() => ({ text, segment }))), price = by('price');
    if (dashed.length === 1 && price && price.value > 0 && multiplies() && by('amount')!.value > 0 && dashed[0]!.text.replace(/^\s*[-−–]\s*/, '') === price.text) change(index, dashed[0]!.segment, 0, dashed[0]!.text.length, price.text);
    // The amount is the last number of the line, and the price can be the same number.
    const numbers = tokens(index).filter(({ text }) => /\d/.test(text));
    const alone = by('price')?.text === by('amount')?.text ? numbers.findIndex(({ text }) => amountsIn(text)[0]?.number === amountsIn(by('amount')?.text ?? '')[0]?.number) : -1;
    const twice = alone >= 0 && numbers.slice(alone + 1).some(({ text }) => amountsIn(text)[0]?.number === amountsIn(numbers[alone]!.text)[0]?.number);
    const hidden = alone < 0 || twice ? null : numbers.slice(alone + 1).length ? 'amount' : 'price';
    const missing = ['amount', 'price', 'quantity'].map(by).filter(cell => cell !== undefined).filter(cell => cell.concept === hidden || !holds(index, cell.text));
    // Quantity times price is the amount, and OCR read two of the three in the same way. The digits of a number without its separators count too.
    const unread = missing.filter(cell => digitsOf(cell.text).length < 3 || !tokens(index).some(({ text }) => digitsOf(text) === digitsOf(cell.text)));
    const proven = multiplies() && unread.length <= 1 && missing.length <= 2;
    // OCR read the quantity "1" as "if", and another column of the row has a "1".
    const count = by('quantity');
    if (count && multiplies() && !missing.some(cell => cell !== count)) {
      const below = inColumn(tokens(index), 'quantity', index);
      if (below && !/\d/.test(below.text) && below.text.length <= Math.max(3, count.text.length + 1)) { change(index, below.segment, below.start, below.end, count.text); return; }
    }
    // The "5" of "Welding rod, 5 lb" belongs to the name.
    const named = new Set(child.columns.filter(item => !isNumeric(item)).flatMap(column => (row.cells[column.name] ?? '').toLowerCase().split(/\s+/)));
    for (const cell of missing) {
      const words = tokens(index), numberOf = ({ text }: { text: string }): string | undefined => amountsIn(text)[0]?.number;
      // "-1 | $949.32 | $949.32": the price and the amount are the same number, and the last one is the amount.
      const isSecond = (token: Token): boolean => cell.concept === 'amount' && words.findLast(other => numberOf(other) === numberOf(token)) === token && words.filter(other => numberOf(other) === numberOf(token)).length > cells.filter(other => other !== cell && numberOf(other) === numberOf(token)).length;
      const free = words.filter(token => (!named.has(token.text.toLowerCase()) || token.text === out[index]!.segments[token.segment]!.text.trim()) && (!cells.some(other => other !== cell && numberOf(token) === numberOf(other)) || isSecond(token)));
      const same = free.filter(token => sameDigits(cell.text, inBrackets(index, token)) || (withCents && cell.concept !== 'quantity' && token.text === out[index]!.segments[token.segment]!.text.trim() && isWithoutPoint(cell.text, token.text)));
      const place = (cell.concept === 'amount' ? same.at(-1) : same[0]) ?? (proven ? misreadCell(cell.text, free, cell.concept, index) : undefined);
      if (!place) continue;
      // 0.25 times 900.95 and 0.25 times 900.96 are both 225.24, so such a row does not prove that OCR misread the price.
      const seen = same.includes(place) ? null : number(place.text);
      if (seen !== null && seen !== cell.value && multiplies({ concept: cell.concept, value: seen })) continue;
      if (same.includes(place) && printedForm(cell.text, place.text)) { row.cells[cell.name] = place.text; changed = true; } else put(index, place, cell.text);
    }
  }

  /** The word that stands where the missing number must be. */
  function misreadCell(wanted: string, free: Token[], concept: string | null, index: number): Token | undefined {
    const close = nearest(wanted, free), counts = lines.slice(Math.max(0, index - 60), index).map(tableHeader).findLast(Boolean)?.find(cell => cell.concept === 'quantity');
    // An amount with a minus is a return or a credit, and the model can leave the minus out. The sums do not show it if they have the same error.
    // Beside a quantity with a minus, such as "-10 hrs", the amount has one too.
    if (close && concept === 'amount' && isSigned(close.text) !== isSigned(wanted) && !(isSigned(wanted) && digitsOf(close.text) === digitsOf(wanted) && out[index]!.segments.some(({ text, x0, x1 }) => /^\s*[-−–]\s?\d+(?:[.,]\d+)?(?:\s*\p{L}{1,6}\.?)?\s*[-.]?\s*$/u.test(text) && (counts ? counts.x0 < x1 + 12 && counts.x1 > x0 - 12 : !/\d[.,]\d\d\W*$/.test(text))))) return undefined;
    if (close) return close;
    // A quantity of one digit is often read as a letter or a sign, and dirt can make a word of a price.
    if (concept !== 'quantity' && concept !== 'price') return undefined;
    const token = inColumn(free, concept, index);
    return token && token.text.length <= Math.max(3, wanted.length + 1) ? token : undefined;
  }

  /** The only word of the cell that stands in this column of the table. */
  function inColumn(words: Token[], concept: string, index: number): Token | undefined {
    const column = lines.slice(Math.max(0, index - 60), index).map(tableHeader).findLast(Boolean)?.find(cell => cell.concept === concept);
    return column && words.find(token => { const own = out[index]!.segments[token.segment]!; return token.text === own.text.trim() && own.x0 < column.x1 + 12 && own.x1 > column.x0 - 12; });
  }

  /** Puts the text of the model in the place of the words that OCR read a little differently. */
  function repairText(value: string, within: number[]): boolean {
    const wanted = squash(value);
    for (const index of within) for (const [segment, { text }] of out[index]!.segments.entries()) {
      const place = similarPart(wanted, text);
      if (place) { change(index, segment, place.start, place.end, wanted); return true; }
    }
    return false;
  }

  /** "Monteurstunde" for the answer "Monteursstunde": the model can write another spelling of a word. OCR and the model agree on the printed one in another row of the file, and no row has the other one. */
  function agreedName(value: string, index: number): string | null {
    if (value.length < 8 || known.items?.has(value.toLowerCase())) return null;
    for (const { text } of out[index]!.segments) {
      const place = similarPart(value, text), part = place && text.slice(place.start, place.end);
      if (part && known.items?.has(part.toLowerCase()) && digitsOf(part) === digitsOf(value)) return part;
    }
    return null;
  }

  /** The name of an item that OCR read well in another row of the file: "Ad letterheads, 120gsm" is "A4 letterheads, 120gsm" there. Only a digit that OCR read as a letter counts, because two digits can be two items. */
  function repairKnown(value: string, index: number): boolean {
    if (value.length < 8 || !known.items?.has(value.toLowerCase())) return false;
    const goal = value.toLowerCase();
    for (const [segment, { text }] of out[index]!.segments.entries()) for (const start of new Set([0, /^\W*\d[\d.,]*\s+/.exec(text)?.[0].length ?? 0])) {
      const own = text.slice(start).trimEnd().toLowerCase();
      if (!isLetterForDigit(goal, own) && !hasLetterTooMany(goal, own)) continue;
      change(index, segment, start, start + own.length, value);
      return true;
    }
    // A word that OCR lost leaves a wide space: "Drainage | with CCTV report" for "Drainage survey with CCTV report".
    const words = goal.split(' ');
    for (const [segment, { text }] of out[index]!.segments.entries()) {
      const [front, back] = [squash(text).toLowerCase(), squash(out[index]!.segments[segment + 1]?.text ?? '').toLowerCase()];
      const lost = front.split(' ').length;
      if (words.length < 4 || !/^\p{L}{3,}$/u.test(words[lost] ?? '') || front !== words.slice(0, lost).join(' ') || back !== words.slice(lost + 1).join(' ')) continue;
      change(index, segment, 0, text.length, value.split(' ').slice(0, lost + 1).join(' '));
      return true;
    }
    return false;
  }

  /** The same for a name in a narrow column, which goes on below: "Letter paper, 20" above "Ib, case". Each line gets its own words. */
  function repairWrapped(wanted: string, index: number): void {
    for (const [segment, { text, x0, x1 }] of out[index]!.segments.entries()) {
      // The second line of a name can stand a little to the right.
      const indent = Math.max(15, 2.5 * (x1 - x0) / Math.max(1, text.length));
      const cells = [{ index, segment, text }];
      const beside = out[index]!.segments[segment + 1];
      for (let at = index; at < out.length && at <= index + 3 && out[at]!.page === out[index]!.page; at++) {
        // A wide space can cut a name in two cells: "Letter paper, | 20 Ib".
        const apart = at === index && beside !== undefined && similarPart(wanted, `${text} ${beside.text}`) !== null;
        const below = at === index ? apart ? segment + 1 : -1 : out[at]!.segments.findIndex(item => Math.abs(item.x0 - x0) < indent);
        if (at === index && !apart) continue;
        if (below < 0) break;
        cells.push({ index: at, segment: below, text: out[at]!.segments[below]!.text });
        const all = cells.map(cell => cell.text).join(' ');
        const place = similarPart(wanted, all);
        if (!place || place.start > 0 || place.end < all.length) continue;
        let words = wanted.split(' ');
        for (const [position, cell] of cells.entries()) {
          const size = signs(cell.text).length;
          const lengths = words.map((_, end) => Math.abs(signs(words.slice(0, end + 1).join('')).length - size));
          const count = position === cells.length - 1 ? words.length : lengths.indexOf(Math.min(...lengths)) + 1;
          change(cell.index, cell.segment, 0, cell.text.length, words.slice(0, count).join(' '));
          words = words.slice(count);
        }
        return;
      }
    }
  }

  // --- The fields. ---
  const cellLines = new Set([...rowIndexes]);
  /** OCR can join the currency with the label in front of it, and misread a letter: "Total to paysSD 45.00" for "Total to pay USD 45.00". */
  function repairCurrency(code: string): void {
    for (const [index, line] of out.entries()) for (const [segment, { text }] of line.segments.entries()) {
      const amount = amountsIn(text).find(item => item.money);
      const word = amount && /\p{L}{4,}\s*$/u.exec(text.slice(0, amount.start))?.[0].trimEnd();
      if (!word) continue;
      const end = text.slice(0, amount.start).trimEnd().length;
      const cut = [2, 3].find(size => distance(word.slice(-size).toUpperCase(), code, 2) <= 1 && labelIn(text.slice(0, end - size), 'money')?.end === end - size);
      if (cut) { change(index, segment, end - cut, end, ` ${code}`); return; }
    }
  }

  /** The model can misread a name too. OCR read a similar name here, and both read that name on another document. */
  function printedName(text: string): string | null {
    const similar = new Map<string, string>();
    for (const line of out) for (const segment of line.segments) {
      const own = squash(segment.text);
      if (known.names.has(own.toLowerCase()) && own.length >= 6 && own[0]!.toLowerCase() === text[0]!.toLowerCase() && distance(own.toLowerCase(), text.toLowerCase(), 2) <= 2 && digitsOf(own) === digitsOf(text)) similar.set(own.toLowerCase(), own);
    }
    return similar.size === 1 ? [...similar.values()][0]! : null;
  }

  const hasAmount = (line: Line | undefined): boolean => Boolean(line?.segments.some(({ text }) => amountsIn(text).some(({ money }) => money)));
  /** The lines with this label. In a row of boxes the amounts stand on the line below. */
  const isLabelOf = (text: string, concept: string, kind: 'money' | 'date' | 'code'): boolean => { const label = labelIn(text, kind)?.concept; return label === concept || (concept === 'subtotal' && label === 'part') || (concept === 'tax' && label === 'tax-included') || (concept === 'total' && (label === 'due' || label === 'balance')) || (concept === 'due' && label === 'total'); };
  const labeled = (concept: string, kind: 'money' | 'date' | 'code'): number[] => out.flatMap((line, index) => !cellLines.has(index) && line.segments.some(({ text }) => isLabelOf(text, concept, kind)) ? kind === 'money' && line.segments.length > 1 && !hasAmount(line) && !tableHeader(line) && !cellLines.has(index + 1) && out[index + 1]?.page === line.page && !out[index + 1]!.segments.some(({ text }) => labelIn(text, 'money')) ? [index, index + 1] : [index] : []);
  /** True for a cell that can have the amount of this label. In a row of boxes it is the cell below the label. */
  const isInBox = (concept: string, index: number): ((segment: number) => boolean) => {
    const line = out[index]!, above = out[index - 1];
    if (!above || line.segments.some(({ text }) => labelIn(text, 'money'))) return () => true;
    const names = above.segments.filter(({ text }) => isLabelOf(text, concept, 'money')), below = line.segments.map(({ x0, x1 }) => names.some(name => name.x0 < x1 && name.x1 > x0));
    return below.includes(true) ? segment => below[segment]! : () => true;
  };

  const sums = schema.columns.filter(isNumeric).flatMap(column => {
    const concept = conceptOf([column.name, ...(column.aliases ?? [])], 'money');
    const text = fieldOf(column.name);
    const value = number(text);
    return concept && text && value !== null ? [{ name: column.name, concept, text, value, printed: out.some((_, index) => !cellLines.has(index) && holds(index, text)) }] : [];
  });
  const items = (schema.children ?? []).flatMap(child => {
    const column = child.columns.find(item => isNumeric(item) && conceptOf([item.name, ...(item.aliases ?? [])], 'cell') === 'amount');
    return column ? [(raw.children[child.name] ?? []).map(row => number(row.cells[column.name]))] : [];
  })[0];
  const itemSum = items?.length && items.every(value => value !== null) ? (items as number[]).reduce((sum, value) => sum + value, 0) : null;
  const part = (concept: string) => sums.find(item => item.concept === concept);
  /** "Nat amount 45.00" for "Net amount 45.00": the amount is proven, and one letter of its label is misread. */
  function repairLabel(item: { concept: string; text: string }): void {
    if (labeled(item.concept, 'money').some(index => holds(index, item.text))) return;
    for (const [index, line] of out.entries()) {
      if (cellLines.has(index) || !holds(index, item.text)) continue;
      const cell = line.segments.findIndex(({ text }) => LABELS[item.concept]?.some(label => distance(label, text.toLowerCase().replace(/[\s:.]+$/, ''), 1) === 1));
      const text = line.segments[cell]?.text;
      if (text) { change(index, cell, 0, text.replace(/[\s:.]+$/, '').length, LABELS[item.concept]!.find(label => distance(label, text.toLowerCase().replace(/[\s:.]+$/, ''), 1) === 1)!); return; }
    }
  }
  const itemsProve = (item: { concept: string; value: number }): boolean => item.concept === 'subtotal' && itemSum !== null && near(itemSum, item.value) && (items?.length ?? 0) > 0;
  for (const item of sums.filter(entry => entry.printed && itemsProve(entry))) repairLabel(item);
  /** "$2,847.25" as the total of a credit note with items of "$629.80-": OCR lost the minus. */
  const lostMinus = ({ text: wanted, concept }: { text: string; concept?: string }, ocr: string): boolean => itemSum !== null && itemSum < 0 && ['total', 'subtotal', 'due', 'tax'].includes(concept ?? '') && isSigned(wanted) && !isSigned(ocr) && sameDigits(wanted.replace(/[-−–()]/g, ''), ocr);
  /** OCR read the marks of this amount wrong or not at all, and all digits agree. */
  const isSameAmount = (item: { text: string; concept?: string }, token: Token & { index: number }): boolean => { const text = inBrackets(token.index, token).replace(/^[^\d(-]+/, ''); return sameDigits(item.text, text) || lostMinus(item, text) || (withCents && out[token.index]!.segments[token.segment]!.text.replace(token.text, '').replace(/^\W*(?:[A-Z]{3})?\W*$/, '') === '' && isWithoutPoint(item.text, text)); };
  // "Taxable amount | 27.57497" and "Amount due | 27.574,97": the same amount is printed well beside another label.
  for (const item of sums.filter(entry => entry.printed)) {
    const own = labeled(item.concept, 'money');
    if (own.some(index => holds(index, item.text, isInBox(item.concept, index)))) continue;
    for (const index of own) { const isOwn = isInBox(item.concept, index), same = tokens(index).find(token => /\d/.test(token.text) && isOwn(token.segment) && isSameAmount(item, { ...token, index })); if (same) { put(index, same, item.text); break; } }
  }
  for (const item of sums.filter(entry => !entry.printed)) {
    // The sum must hold, and OCR must agree with every other amount in it.
    const [subtotal, total] = [part('subtotal'), part('total')];
    const parts = sums.filter(entry => PARTS[entry.concept] && entry.concept !== 'subtotal');
    const all = subtotal ?? (itemSum === null ? undefined : { name: '', concept: 'items', text: '', value: itemSum, printed: true });
    const others = [...parts, ...(all ? [all] : []), ...(total ? [total] : [])].filter(entry => entry !== item);
    const adds = Boolean(all && total && others.every(entry => entry.printed) && near(all.value + parts.reduce((sum, entry) => sum + PARTS[entry.concept]! * Math.abs(entry.value), 0), total.value) && others.length >= 2);
    const sumsUp = item.concept === 'subtotal' && itemSum !== null && near(itemSum, item.value) && (items?.length ?? 0) > 1;
    // "VAT 8.1% 1,215.00" and "VAT 7% 1,050.00" for a tax of 2,265.00: the two amounts are right, and none of them is a misread sum.
    const several = item.concept === 'tax' ? labeled('tax', 'money').flatMap(index => out[index]!.segments.flatMap(({ text }) => amountsIn(text).filter(({ money }) => money).map(found => number(found.text)))).filter(value => value !== null) : [];
    const isSum = several.length > 1 && near(Math.abs(several.reduce((sum, value) => sum + value, 0)), Math.abs(item.value));
    for (const index of labeled(item.concept, 'money')) {
      const isOwn = isInBox(item.concept, index), places = tokens(index).filter(token => /\d/.test(token.text) && isOwn(token.segment));
      // "Subtotal - 45.00" with a spot in front of an amount that is not negative.
      const signed = !adds && !sumsUp ? undefined : out[index]!.segments.flatMap(({ text }, segment) => amountsIn(text).map(({ start, end, text }) => ({ segment, start, end, text }))).find(token => item.value > 0 && /^[-−–]\s/.test(token.text) && digitsOf(token.text) === digitsOf(item.text));
      if (signed) { change(index, signed.segment, signed.start, signed.end, item.text); break; }
      const same = places.find(token => isSameAmount(item, { ...token, index }));
      if (same && printedForm(item.text, same.text)) { raw.fields[item.name] = raw.fields[item.name]!.map(entry => entry.value === null ? entry : { ...entry, value: same.text }); changed = true; break; }
      if (same) { put(index, same, item.text); break; }
      // "Total including taxi7,068.25" is "tax 17,068.25": OCR lost the space, and the first digit looks like a letter.
      const plainText = item.text.replace(/^[^\d]+/, ''), joined = item.value > 0 && plainText.length > 4 ? places.find(({ text }) => /\p{L}{3}$/u.test(text.slice(0, -plainText.length)) && looksSame(plainText, text.slice(-plainText.length))) : undefined;
      if (joined) {
        // "Total new chargesi12,511.66": the letter is a spot if the label is only known without it and the items give this amount.
        const cut = joined.end - plainText.length, front = out[index]!.segments[joined.segment]!.text.slice(0, cut), isSpot = /[iIl|]$/.test(front) && (adds || (itemSum !== null && near(itemSum, item.value))) && labelIn(front, 'money')?.end !== front.length && labelIn(front.slice(0, -1), 'money')?.end === front.length - 1;
        change(index, joined.segment, cut - (isSpot ? 1 : 0), joined.end, ` ${item.text}`);
        break;
      }
      // "Taxable amount 30.00" can differ from the sum of the items, 35.00, so no digit of it changes.
      const isPart = item.concept === 'subtotal' && [index, index - 1].some(at => out[at]?.segments.some(({ text }) => labelIn(text, 'money')?.concept === 'part'));
      if ((!adds && !sumsUp) || isSum || isPart) continue;
      const place = nearest(item.text, places);
      if (place) { put(index, place, item.text); break; }
    }
  }

  for (const column of schema.columns) {
    let text = fieldOf(column.name);
    if (!text || isNumeric(column)) continue;
    const names = [column.name, ...(column.aliases ?? [])];
    const code = column.type === 'string' && /number|\bno\b|\bid\b|code|\bpo\b|ref|#/.test(normalizeName(column.name)) ? conceptOf(names, 'code') : null;
    // OCR can read a number in two ways on two pages, so a number that is printed is compared too.
    const dated = column.type === 'date' || column.type === 'datetime';
    // A date in the rows does not show that OCR read the same date at the top of the page: "2210912025".
    const thin = dated && out.some(line => line.fromImage && line.segments.some(segment => segment.text.split(/\s+/).some(word => isDateWithoutSlashes(text!, word))));
    if (!code && !thin && out.some(line => line.segments.some(segment => segment.text.includes(text!)))) continue;
    if (dated) {
      // A date has digits in known places, so a letter there is a misread digit. A misread letter in the name of a month changes nothing.
      const [date] = datesIn(text);
      if (!date) continue;
      const words = text.split(/\s+/);
      for (const [index, line] of out.entries()) for (const [segment, { text: own }] of line.segments.entries()) {
        const have = [...own.matchAll(/\S+/g)];
        const at = have.findIndex((_, from) => from + words.length <= have.length && words.every((word, offset) => { const other = have[from + offset]![0]; return word === other || looksSame(word, other) || isDateWithoutSlashes(word, other) || (/^\p{L}{4,}\W?$/u.test(word) && /^\p{L}+\W?$/u.test(other) && distance(word.toLowerCase(), other.toLowerCase(), 2) <= 1) || word.replace(/\W+$/, '') === other.replace(/\W+$/, ''); }));
        const [first, last] = [have[at], have[at + words.length - 1]];
        if (first && last && own.slice(first.index, last.index + last[0].length) !== text) change(index, segment, first.index, last.index + last[0].length, text);
      }
      continue;
    }
    if (code) {
      const own = ['invoice', 'quote', 'receipt', 'document'].includes(code);
      const wanted = compact(text);
      const printed = own && out.some(line => codeWords(line).some(word => looksSame(wanted, compact(word))));
      // The other numbers of the vendor have a letter here, and the model read a letter here once: "J0016219" and then "10016219".
      const lettered = own ? [...known.forms].map(form => known.forms.has(formOf(text!)) ? null : withLetters(wanted, form)).find(number => number && [...known.numbers.keys()].some(said => said.length === number.length
        && [...number].every((sign, at) => sign === said[at] || (sign !== wanted[at] && /\p{L}/u.test(said[at]!))))) : undefined;
      // OCR and the first answer of the model read the same number, and the second answer differs in a sign or two. A slash is easy to take for a letter, but not a letter for a slash.
      const other = lettered ? lettered : !own || printed ? undefined : [...known.numbers].find(([number]) => distance(number, wanted, 2) <= 2 && !hasThinSlash(wanted, number) && !fitsSeries(wanted, number, known.series ?? []) && out.some(line => codeWords(line).some(word => looksSame(number, compact(word)))))?.[1];
      if (other) { text = other; raw.fields[column.name] = raw.fields[column.name]!.map(item => item.value === null ? item : { ...item, value: other }); changed = true; }
      if (!/\d/.test(text)) continue;
      // Two calls of the model read the same number, and a letter in it stands where letters are.
      const agreed = !own || Boolean(lettered) || known.numbers.has(compact(text)) || known.forms.has(formOf(text));
      const tight = text.replace(/^#\s*/, '').replace(/\s+/g, '');
      const elsewhere = own && lines.some(line => codeWords(line).includes(tight));
      for (const [index, line] of out.entries()) for (const [segment, { text: cell }] of line.segments.entries()) for (const match of cell.matchAll(/\S+/g)) {
        const lead = /^[#:(]*/.exec(match[0])![0].length;
        const word = match[0].slice(lead).replace(/[,;:)]+$/, '');
        // The model wrote a space into a number that is printed as one word.
        const extra = hasExtraLetter(tight, word) && known.numbers.has(compact(text)) && (known.forms.has(formOf(text)) || elsewhere);
        if (word === tight || extra || (agreed && looksSame(tight, word) && orderly(tight) && (!orderly(word) || /^\p{L}/u.test(tight)))) {
          if (word !== tight) change(index, segment, match.index + lead, match.index + lead + word.length, tight);
          if (own && word !== tight) found = tight;
          if (raw.fields[column.name]!.some(item => item.value !== null && item.value !== tight)) changed = true;
          raw.fields[column.name] = raw.fields[column.name]!.map(item => item.value === null ? item : { ...item, value: tight });
        }
      }
      continue;
    }
    // "N.14" for the printed "N14".
    const short = signs(text).length < 4 && /\d/.test(text) ? out.flatMap(line => line.segments.flatMap(segment => segment.text.split(/\s+/))).find(word => signs(word) === signs(text!)) : undefined;
    if (short) { raw.fields[column.name] = raw.fields[column.name]!.map(item => item.value === null ? item : { ...item, value: short }); changed = true; continue; }
    if (/^[A-Z]{3}$/.test(text) && /\bcurrency\b/.test(normalizeName(column.name))) { repairCurrency(text); continue; }
    // A name that OCR read correctly on another document of the file, or that stands in another place of this one.
    if (!conceptOf(names, 'party')) continue;
    if (!known.names.has(text.toLowerCase())) { const name = printedName(text); if (name) { raw.fields[column.name] = raw.fields[column.name]!.map(item => item.value === null ? item : { ...item, value: name }); changed = true; } continue; }
    // "Vega Freight" above "Ltd" is the complete name in two lines, and the first line stays as it is.
    const goal = signs(text), wrapped = out.some((line, index) => out[index + 1]?.page === line.page && line.segments.some(({ text: front, x0 }) => goal.startsWith(signs(front) || ' ') && out[index + 1]!.segments.some(({ text: rest, x0: left }) => Math.abs(left - x0) < 15 && signs(rest) !== '' && signs(front) + signs(rest) === goal)));
    if (wrapped) continue;
    for (const index of out.keys()) if (index < 12 || index > out.length - 6) repairText(text, [index]);
  }
  const complete = withChargeRows(schema, raw, out);
  return changed || JSON.stringify(complete) !== JSON.stringify(answer) ? { raw: complete, lines: out, ...(found ? { number: found } : {}) } : null;
}

/** The cell of a line that covers the most of a column. A name can be a little wider than its column. */
function cellBelow(column: Header, line: Line): Segment | undefined {
  const cover = ({ x0, x1 }: Segment): number => Math.min(x1, column.x1 + 12) - Math.max(x0, column.x0 - 12);
  return line.segments.filter(cell => cover(cell) > 0).sort((a, b) => cover(b) - cover(a))[0];
}

/**
 * "Trip charge 142.60" below the subtotal is no item, but a model can return it as the last one. The items add up to the subtotal only without
 * this row, and the field for the charge is empty. The value moves to the field, and all checks follow.
 */
function withoutChargeItems(schema: TableSchema, raw: RawRecord, lines: Line[]): RawRecord {
  const mark = usualMark(lines);
  const valueOf = (text: string | null | undefined): number | null => { const [amount, ...others] = text ? amountsIn(text) : [], plain = amount && !others.length && !amount.negative ? plainNumber(amount.number, mark) : null; return plain === null ? null : Number(plain); };
  const columnFor = (concept: string): SchemaColumn | undefined => schema.columns.find(column => isNumeric(column) && conceptOf([column.name, ...(column.aliases ?? [])], 'money') === concept);
  const answer = (column: SchemaColumn | undefined): string | null => raw.fields[column?.name ?? '']?.find(({ value }) => value)?.value ?? null;
  const field = columnFor('shipping'), sum = valueOf(answer(columnFor('subtotal')));
  if (!field || answer(field) || sum === null) return raw;
  const from = lines.findIndex(({ segments }) => segments.some(({ text }) => labelIn(text, 'money')?.concept === 'subtotal') && segments.some(({ text }) => valueOf(text) === sum));
  if (from < 0) return raw;
  for (const child of schema.children ?? []) {
    const amount = child.columns.find(column => isNumeric(column) && conceptOf([column.name, ...(column.aliases ?? [])], 'cell') === 'amount')?.name, rows = raw.children[child.name] ?? [], amounts = rows.map(row => valueOf(row.cells[amount ?? '']));
    if (!amount || rows.length < 2 || amounts.includes(null)) continue;
    const items = amounts.reduce((total: number, value) => total + value!, 0);
    const at = rows.findIndex((row, index) => Math.abs(items - amounts[index]! - sum) < 0.0051 && amounts[index]! > 0 && lines.slice(from + 1).some(({ segments }) => segments.some(({ text }, cell) => labelIn(text, 'money')?.concept === 'shipping' && Object.values(row.cells).some(value => value && normalizeName(value) === normalizeName(text)) && valueOf(segments[cell + 1]?.text) === amounts[index])));
    if (at < 0) continue;
    const { line, page, cells } = rows[at]!;
    return { ...raw, fields: { ...raw.fields, [field.name]: [{ value: cells[amount]!, line, page }] }, children: { ...raw.children, [child.name]: rows.toSpliced(at, 1) } };
  }
  // The model left it out: "Fuel surcharge 12.95" between the subtotal and the total. A schema with a field for fees has another place for it.
  const total = valueOf(answer(columnFor('total')));
  if (total === null || schema.columns.some(column => isNumeric(column) && conceptOf([column.name, ...(column.aliases ?? [])], 'money') === 'fee')) return raw;
  const end = lines.findIndex(({ segments }, at) => at > from && segments.some(({ text }) => labelIn(text, 'money')?.concept === 'total') && segments.some(({ text }) => valueOf(text) === total));
  const isCharge = ({ segments: [name] }: Line): boolean => { const label = labelIn(name!.text, 'money')?.concept; return label === 'shipping' || (label === 'fee' && TRANSPORT.test(name!.text)); };
  const charges = end < 0 ? [] : lines.slice(from + 1, end).filter(isCharge), cells = charges[0]?.segments ?? [], charge = valueOf(cells[1]?.text);
  const others = (valueOf(answer(columnFor('tax'))) ?? 0) - (valueOf(answer(columnFor('discount'))) ?? 0);
  if (charges.length !== 1 || cells.length !== 2 || !charge || Math.abs(sum + charge + others - total) > 0.0051) return raw;
  return { ...raw, fields: { ...raw.fields, [field.name]: [{ value: cells[1]!.text, line: raw.fields[columnFor('total')!.name]!.find(({ value }) => value)!.line === null ? null : charges[0]!.id, page: charges[0]!.page }] } };
}

/**
 * "Freight, 3 pallets | 2 | 61.00 | 122.00" between the items is an item, and a model can return its amount as the shipping of the
 * document. The subtotal proves it: the items add up to it only with this row, and the row has a quantity, a price and an amount that fit.
 */
export function withChargeRows(schema: TableSchema, printed: RawRecord, lines: Line[]): RawRecord {
  const raw = withoutChargeItems(schema, printed, lines);
  const mark = usualMark(lines);
  const valueOf = (text: string | null | undefined): number | null => { const [amount, ...others] = text ? amountsIn(text) : []; const plain = amount && !others.length ? plainNumber(amount.number, mark) : null; return plain === null ? null : Number(plain) * (amount!.negative ? -1 : 1); };
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.0051;
  const answered = (column: SchemaColumn): number | null => { const values = [...new Set((raw.fields[column.name] ?? []).map(({ value }) => valueOf(value)).filter(value => value !== null))]; return values.length === 1 ? values[0]! : null; };
  const meaning = (column: SchemaColumn): string | null => conceptOf([column.name, ...(column.aliases ?? [])], 'money');
  const sum = schema.columns.filter(column => isNumeric(column) && meaning(column) === 'subtotal').map(answered).find(value => value !== null) ?? null;
  const charges = schema.columns.filter(column => isNumeric(column) && ['shipping', 'fee'].includes(meaning(column) ?? '') && answered(column));
  if (sum === null || !charges.length) return raw;
  for (const child of schema.children ?? []) {
    const columnOf = (concept: string): string | undefined => child.columns.find(column => conceptOf([column.name, ...(column.aliases ?? [])], 'cell') === concept && isNumeric(column) === (concept !== 'description'))?.name;
    const [description, quantity, price, amount] = ['description', 'quantity', 'price', 'amount'].map(columnOf);
    const rows = raw.children[child.name] ?? [];
    if (!description || !quantity || !price || !amount || !rows.length) continue;
    const amounts = rows.map(row => valueOf(row.cells[amount]));
    if (amounts.includes(null)) continue;
    const items = amounts.reduce((total: number, value) => total + value!, 0);
    for (const charge of charges) {
      const value = answered(charge)!;
      if (!near(items + value, sum)) continue;
      let header: Header[] | null = null, passed = 0;
      for (const [index, line] of lines.entries()) {
        header = tableHeader(line) ?? header;
        if (!header) continue;
        const cell = (concept: string): string | undefined => { const column = header!.find(item => item.concept === concept); return column && cellBelow(column, line)?.text; };
        // Without a known name above them, the names stand in the only cell with words.
        const named = line.segments.filter(({ text }) => /\p{L}{2}/u.test(text) && !datesIn(text).length);
        const words = header.some(item => item.concept === 'description') ? cellBelow(header.find(item => item.concept === 'description')!, line) : named.length === 1 ? named[0] : undefined;
        const own = valueOf(cell('amount'));
        if (own === null) continue;
        const [count, each] = [valueOf(cell('quantity')), valueOf(cell('price'))];
        if (!near(own, value) || count === null || each === null || !near(count * each, value) || !words || !/\p{L}{2}/u.test(words.text)) {
          // The row of the next item, in the order of the document. OCR can misread the amounts of one or two of them.
          const next = amounts.slice(passed, passed + 3).findIndex(other => near(own, other!));
          if (next >= 0) passed += next + 1;
          continue;
        }
        const name = [words.text];
        // The name can go on below, in a line of its own.
        for (const below of lines.slice(index + 1, index + 3)) {
          const [next, ...others] = below.segments;
          if (!next || others.length || below.page !== line.page || Math.abs(next.x0 - words.x0) > 15 || labelIn(next.text, 'money') || valueOf(next.text) !== null) break;
          name.push(next.text);
        }
        const place = rows[0]!.line === null ? null : line.id;
        const row: CitedRow = { line: place, lastLine: place === null ? null : lines[index + name.length - 1]!.id, page: line.page, cells: { ...Object.fromEntries(child.columns.map(column => [column.name, null])), [description]: name.join(' '), [quantity]: cell('quantity')!, [price]: cell('price')!, [amount]: cell('amount')! } };
        return {
          ...raw,
          fields: { ...raw.fields, [charge.name]: raw.fields[charge.name]!.map(item => ({ ...item, value: null })) },
          children: { ...raw.children, [child.name]: [...rows.slice(0, passed), row, ...rows.slice(passed)] }
        };
      }
    }
  }
  return raw;
}

/** Takes a dot or a comma off the front of a number that has its own separators: ".821.50" is "821.50" beside a spot of dirt. The rate "0%" is no amount of tax. */
function trimmed(schema: TableSchema, raw: RawRecord): RawRecord {
  const clean = (value: string | null): string | null => value?.replace(/^\s*[.,:;'’`·]\s*(?=\d{1,3}(?:[.,\s]\d{3})*[.,]\d{2}$)/, '') ?? null;
  const numeric = (columns: SchemaColumn[]) => new Set(columns.filter(isNumeric).map(column => column.name));
  const fields = numeric(schema.columns);
  const amounts = numeric(schema.columns.filter(({ name }) => !/\b(?:rate|percent\w*|pct)\b/.test(normalizeName(name))));
  return {
    fields: Object.fromEntries(Object.entries(raw.fields).map(([name, items]) => [name, fields.has(name) ? items.map(item => ({ ...item, value: amounts.has(name) && /^\s*0+(?:[.,]0+)?\s*%\s*$/.test(item.value ?? '') ? null : clean(item.value) })) : items])),
    children: Object.fromEntries(Object.entries(raw.children).map(([name, rows]) => {
      const cells = numeric(schema.children?.find(child => child.name === name)?.columns ?? []);
      return [name, rows.map(row => ({ ...row, cells: Object.fromEntries(Object.entries(row.cells).map(([key, value]) => [key, cells.has(key) ? clean(value) : value])) }))];
    }))
  };
}

/** "2-112in" for "2-1/2 in": OCR reads the slash of a fraction as a thin sign, and all other signs are the same. */
function hasSlashes(wanted: string, ocr: string): boolean {
  const [a, b] = [wanted, ocr].map(text => text.replace(/\s+/g, '').toLowerCase()) as [string, string];
  return a.length === b.length && /\d\/\d/.test(a) && [...a].every((sign, at) => sign === b[at] || (sign === '/' && /[1l|i7]/.test(b[at]!) && /\d/.test(a[at - 1] ?? '') && /\d/.test(a[at + 1] ?? '')));
}

/** The part of a printed text that is the wanted text with a few misread letters. All digits must be the same. */
export function similarPart(wanted: string, text: string): { start: number; end: number } | null {
  const have = [...text.matchAll(/\S+/g)];
  const goal = signs(wanted);
  if (goal.length < 4) return null;
  const count = wanted.split(' ').length;
  let best: { start: number; end: number; far: number } | null = null;
  for (let size = Math.max(1, count - 2); size <= Math.min(have.length, count + 2); size++) for (let from = 0; from + size <= have.length; from++) {
    const [start, end] = [have[from]!.index, have[from + size - 1]!.index + have[from + size - 1]![0].length];
    const part = signs(text.slice(start, end));
    // "5 1b" and "51b" for "5 lb": OCR read a letter as the digit that looks like it.
    if (looksSame(goal, part) || hasSlashes(wanted, text.slice(start, end))) return { start, end };
    if (Math.abs(part.length - goal.length) * 5 > goal.length || digitsOf(once(part)) !== digitsOf(goal)) continue;
    const far = distance(goal, part, Math.ceil(goal.length / 5));
    // OCR does not change the order of letters. "TCN" for "CTN" is an error of the model.
    if (far * 6 <= goal.length && (!best || far < best.far) && [...goal].sort().join('') !== [...part].sort().join('')) best = { start, end, far };
  }
  return best;
}
