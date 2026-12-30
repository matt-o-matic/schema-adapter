// OCR words of a scanned page: puts them on their printed lines, and joins two readings of one image.
import { CURRENCIES } from './labels.js';
import { distance } from './lookalike.js';
import type { Segment } from './pages.js';

export interface Word { text: string; x0: number; x1: number; y0: number; y1: number; confidence?: number }
type Row = Word[];

/** A word of strokes only is a piece of a ruled line or dirt. Between two cells it hides the gap. */
const STROKES = /^[~_|¬«»‹›]+$/u;
/** The size of a spot, as a part of the height of the text. */
const SPOT = 0.2;

/**
 * OCR reads a dark strip, a ruled line or a row of dots as letters: "TT" is then 207 pixels wide and 4 high. Printed letters are never so flat.
 * `height` is the height of the text of the page.
 */
const isFlat = ({ text, x0, x1, y0, y1, confidence }: Word, height: number): boolean => {
  const tall = Math.max(1, y1 - y0), wide = (x1 - x0) / text.length / tall;
  return /[\p{L}\p{N}]/u.test(text) && (tall < height * 0.35 || wide > 3 || (wide > 1.5 && (confidence ?? 100) < 50));
};

const middle = (values: number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
export const heightOf = (words: Word[]): number => middle(words.map(word => word.y1 - word.y0)) || 10;

/** How much a line of text climbs on a scan that is not straight. */
function slopeOf(ocrLines: { words: Word[] }[]): number {
  return middle(ocrLines.filter(line => line.words.length > 1).map(({ words }) => {
    const [first, last] = [words[0]!, words.at(-1)!];
    return ((last.y1 + last.y0) - (first.y1 + first.y0)) / 2 / Math.max(1, (last.x0 + last.x1 - first.x0 - first.x1) / 2);
  }));
}

/** Puts OCR words back on their printed lines. OCR splits a wide line, such as a label and its amount, into blocks. */
export function rowsOf(ocrLines: { words: Word[] }[], known?: number): { rows: Row[]; slope: number } {
  const read = ocrLines.flatMap(line => line.words).filter(word => word.text.trim() && !STROKES.test(word.text));
  const slope = known ?? slopeOf(ocrLines);
  const height = heightOf(read);
  // OCR reads a spot of dirt as "i", ")" or "¢". A dot is part of a word, and a dash is wider.
  const words = read.filter(word => (word.y1 - word.y0 >= height * SPOT || word.x1 - word.x0 >= height * SPOT) && !isFlat(word, height));
  const titles = levelsOfTitles(ocrLines, slope, height);
  const placed = words.map(word => ({ word, y: titles.get(word) ?? levelOf(word, slope) })).sort((a, b) => a.y - b.y);
  const rows: Row[] = [];
  let sum = 0;
  for (const { word, y } of placed) {
    const row = rows.at(-1);
    if (!row || y - sum / row.length > height * 0.7) { rows.push([word]); sum = y; } else { row.push(word); sum += y; }
  }
  return { rows: rows.map(row => withoutInner(row.sort((a, b) => a.x0 - b.x0))), slope };
}
/** Large words that OCR read next to each other stay together: in "Northlight GmbH" the "g" makes one word lower, and a small line beside it can then divide the name. */
function levelsOfTitles(ocrLines: { words: Word[] }[], slope: number, height: number): Map<Word, number> {
  const levels = new Map<Word, number>();
  for (const { words } of ocrLines) for (let from = 0, to = 1; from < words.length; from = to++) {
    const isNext = (one: Word, two: Word): boolean => [one, two].every(word => word.y1 - word.y0 > height * 1.3) && two.x0 - one.x1 < height * 1.5 && Math.min(one.y1, two.y1) - Math.max(one.y0, two.y0) > Math.min(one.y1 - one.y0, two.y1 - two.y0) * 0.6;
    while (to < words.length && isNext(words[to - 1]!, words[to]!)) to += 1;
    const title = words.slice(from, to), level = title.reduce((sum, word) => sum + levelOf(word, slope), 0) / title.length;
    if (title.length > 1) for (const word of title) levels.set(word, level);
  }
  return levels;
}
/** Leaves out a small word inside the box of a larger one. OCR reads the dot of a large "i" as a word of its own. */
function withoutInner(row: Row): Row {
  let around: Word | undefined;
  return row.filter(word => {
    if (around && word.x1 <= around.x1 && word.y0 >= around.y0 - 2 && word.y1 <= around.y1 + 2 && word.y1 - word.y0 < (around.y1 - around.y0) / 2) return false;
    if (!around || word.x1 > around.x1) around = word;
    return true;
  });
}
const levelOf = (word: Word, slope: number): number => (word.y0 + word.y1) / 2 - slope * (word.x0 + word.x1) / 2;

/** An amount with groups of three digits, such as "€5,918.14". */
const GROUPED = /(?:^|[\s\p{Sc}])\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*(?!\1)[.,]\d{2}$/u;
/** True for "€5,918." and "14", and for "$2" and "1,647.84": large digits stand far from each other, and OCR sees two words. A space between two numbers is wider. */
const isSplit = (before: string, after: string, gap: number, height: number): boolean => gap < height * 0.45 && /^[\d.,]+$/.test(after) && /\d[.,]?$/.test(before) && !/(?:^|\s)\d{1,3}$/.test(before) && GROUPED.test(before + after);

/** "CHF 723.61" and "CHF 3'618.05" are the amounts of two narrow columns: each has its own currency in front. */
const isNextAmount = (before: string, word: string): boolean => {
  const [, sign] = /(?:^|\s)([A-Z]{3}|\p{Sc})\s?\d[\d.,'’]*[.,]\d{2}\)?-?$/u.exec(before) ?? [];
  // "214,62 €" and "1.073,10 €"
  const [, behind] = /\d[.,]\d{2}\s?([A-Z]{3}|\p{Sc})$/u.exec(before) ?? [];
  if (behind !== undefined && (behind.length < 3 || CURRENCIES.has(behind)) && /^-?\d[\d.,'’]*[.,]\d{2}$/.test(word)) return true;
  // "5%" and "(13,022.90)", or "(CHF 13,022.90)"
  if ((/^\(?-?\P{L}?\d[\d.,'’]*[.,]\d{2}\)?-?$/u.test(word) || CURRENCIES.has(word.replace(/^[(-]+/, ''))) && /(?:^|\s)\d{1,2}(?:[.,]\d{1,2})?%$/.test(before)) return true;
  // "458.84" and "(2,294.20)"
  if (/^\(\P{L}?\d[\d.,'’]*[.,]\d{2}\)$/u.test(word) && /\d[.,]\d{2}$/.test(before)) return true;
  return sign !== undefined && (sign.length < 3 || CURRENCIES.has(sign)) && (word === sign || (word.startsWith(sign) && /^\d/.test(word.slice(sign.length))));
};

/** "21 November 2026" and "Monday, 21 December 2026", or "01/02/2026" and "15/02/2026": two dates have two columns. */
const NUMBERS_OF_DATE = /^(?:\d{1,2}([-/.])\d{1,2}\1\d{4}|\d{4}([-/.])\d{1,2}\2\d{1,2})$/;
const isNextDate = (before: string, word: string): boolean => (/^(?:mon|tues|wednes|thurs|fri|satur|sun)day,?$/i.test(word) && /\p{L}{3,},?\s+(?:19|20)\d{2}$/u.test(before))
  || (NUMBERS_OF_DATE.test(word) && NUMBERS_OF_DATE.test(/\S+$/.exec(before)?.[0] ?? ''));

/** The words of a line, with a new segment at each wide gap. The words of a large title have wider gaps than the text below it. */
export function segmentsOf(row: Row, height: number): Segment[] {
  const gap = Math.max(height, heightOf(row)) * 1.5;
  const segments: Segment[] = [];
  for (const { text, x0, x1, y0, y1 } of row) {
    const last = segments.at(-1);
    if (last && x0 - last.x1 < gap && !(x0 - last.x1 > heightOf(row) * 0.4 && (isNextAmount(last.text, text) || isNextDate(last.text, text)))) { last.text += `${isSplit(last.text, text, x0 - last.x1, y1 - y0) ? '' : ' '}${text}`; last.x1 = x1; } else segments.push({ text, x0, x1 });
  }
  for (const segment of segments) segment.text = mend(segment.text);
  return segments;
}

const SPACED = ['CREDIT NOTE', 'CREDIT MEMO', 'DEBIT NOTE', 'TAX INVOICE', 'PAYMENT ADVICE', 'REMITTANCE ADVICE', 'STATEMENT', 'RECEIPT', 'QUOTATION'];
/** Corrects what can be nothing else: "Invoice TotalUSD 45.00", where a space is lost, and "Invoice 1D:". */
const mend = (text: string): string => text
  .replace(/\{/g, '(').replace(/\}/g, ')')
  // "usD 77.76": small and large forms of these letters look the same. "Bob 77.76" is a name.
  .replace(/(?<![\p{L}\p{N}])(?:[ckopsuvwxz]{1,2}[A-Z]{1,2}|[A-Z][ckopsuvwxz][A-Z])(?=\s?\d[\d.,' ]*[.,]\d\d(?!\d))/gu, code => CURRENCIES.has(code.toUpperCase()) ? code.toUpperCase() : code)
  // "VAT included'in total": a spot between two words. "O'Brien" and "children's" stay.
  .replace(/(?<=\p{Ll}{4})['’‘`](?=\p{Ll}{2,}(?!\p{L}))/gu, ' ')
  // "Balance brought forward65.99"
  .replace(/(?<=\p{Ll}{4})(?=\d{1,3}(?:[.,]\d{3})*[.,]\d{2}$)/u, ' ')
  // The apostrophe of "10’389.37" as a degree sign.
  .replace(/(?<=\d)[°º](?=\d{3}(?:[.,'’°º]|$))/gu, '’')
  .replace(/(\p{Ll})([A-Z]{3})(?=\s*\d)/gu, (found, last: string, code: string) => CURRENCIES.has(code) ? `${last} ${code}` : found)
  .replace(/(?<=\b(?:VAT|GST|HST|PST|QST|TAX|DUE|TOTAL))([A-Z]{3})(?=\s*\d)/g, (found, code: string) => CURRENCIES.has(code) ? ` ${code}` : found)
  .replace(/(^|\p{L}\s)1D(?=\s*[:#])/gu, '$1ID').replace(/^P[Il|1]O(?=\s?(?:No|Num|Ref|#))/u, 'P/O').replace(/^F\.\s?0\.\s?B\.?$/, 'F.O.B.')
  .replace(/(?<=(?:^|\s)(?:Number|Date|Total|Amount|Invoice|Subtotal))(?=\d)/giu, ' ')
  // Large digits stand far from each other too: "€3 ,459 .38".
  .replace(/(?<=(?:^|[^\d.,])\d{1,3})\s(?=[.,]\d{3}(?!\d))/gu, '').replace(/(?<=[.,]\d{3})\s(?=[.,]\d{2}(?!\d))/gu, '')
  // Large letters far from each other: "C R E D IT N OTE", "I NVO I CE" and "NVO C E".
  .replace(/^(?:\p{Lu}{1,4}\s+){3,}\p{Lu}{1,4}$/u, found => SPACED.find(title => title.replace(' ', '') === found.replace(/\s+/g, '')) ?? found)
  .replace(/^\W*(?:[I1l|]\s*)?N\s*V\s*O\s*(?:[I1l|]\s*)?C\s*E\W*$/u, 'INVOICE')
  // The title can touch the name of the company: "Alder Partners LLPINVOICE".
  .replace(/(?<=\p{L}{2})INVOICE$/u, ' INVOICE');

/** The segments of each printed line. */
export function visualLines(ocrLines: { words: Word[] }[]): Segment[][] {
  const { rows } = rowsOf(ocrLines);
  const height = heightOf(rows.flat());
  return rows.map(row => segmentsOf(row, height));
}

export interface JoinedLine { /** The line of the first reading that it belongs to. */ from: number; segments: Segment[] }

export const plain = (text: string): string => text.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
/** From this confidence on, a word counts that only the second reading has. Below it, most of them are parts of ruled lines. */
const SURE = 85;

/** One letter or digit, or signs that have no meaning on their own. A dash and a bracket can make an amount negative. */
const DIRT = /^(?:[~_=|.,:;'"`°«»*©®™—‘’“”]+|[\p{L}\p{N}])$/u;

/** The words of the model, to compare OCR words with. A number counts too if only its separators differ. */
export function wantedWords(values: (string | null)[]): (word: Word) => boolean {
  const words = new Set(values.flatMap(value => value?.split(/\s+/) ?? []).map(plain).filter(Boolean));
  const digits = new Set([...words].filter(word => !/\p{L}/u.test(word)).map(word => word.replace(/\D/g, '')).filter(word => word.length >= 3));
  return ({ text }) => words.has(plain(text)) || (!/\p{L}/u.test(text) && digits.has(text.replace(/\D/g, '')));
}

/**
 * Joins two readings of one image. Where they differ, a word that the model also read wins, because two of three then agree.
 * If no reading has such a word, the one with the higher confidence stays.
 */
export function joinReadings(first: { words: Word[] }[], second: { words: Word[] }[], wanted: (word: Word) => boolean): JoinedLine[] {
  const [a, b] = [rowsOf(first), rowsOf(second)];
  if (!a.rows.length) return b.rows.map(row => ({ from: 0, segments: segmentsOf(row, heightOf(b.rows.flat())) }));
  const height = heightOf(a.rows.flat());
  const level = (row: Row): number => row.reduce((sum, word) => sum + levelOf(word, a.slope), 0) / row.length;
  const levels = a.rows.map(level);
  const extra: { at: number; row: Row }[] = [];
  const partners: Row[] = a.rows.map(() => []);
  let near = 0;
  for (const row of b.rows) {
    const at = level(row);
    while (near + 1 < levels.length && Math.abs(levels[near + 1]! - at) <= Math.abs(levels[near]! - at)) near += 1;
    if (Math.abs(levels[near]! - at) <= height * 0.6) partners[near]!.push(...row); else extra.push({ at, row });
  }
  const lines = a.rows.map((row, from) => ({ at: levels[from]!, from, row: partners[from]!.length ? joinRows(row, partners[from]!, wanted) : row }));
  for (const { at, row } of extra) {
    const words = row.filter(word => wanted(word) || (word.confidence ?? 0) >= SURE);
    if (words.length) lines.push({ at, from: Math.max(0, levels.findLastIndex(value => value < at)), row: words });
  }
  return lines.sort((x, y) => x.at - y.at).map(({ from, row }) => ({ from, segments: segmentsOf(row, height) }));
}

/** Compares the words that stand at the same place. */
function joinRows(one: Row, two: Row, wanted: (word: Word) => boolean): Row {
  const all = [...one.map(word => ({ word, side: 0 })), ...two.map(word => ({ word, side: 1 }))].sort((x, y) => x.word.x0 - y.word.x0);
  const out: Row = [];
  let group: typeof all = [];
  let end = -Infinity;
  const close = (): void => {
    if (!group.length) return;
    const [left, right] = [0, 1].map(side => group.filter(item => item.side === side).map(item => item.word)) as [Row, Row];
    const known = (words: Row): number => words.reduce((sum, word) => sum + (wanted(word) ? plain(word.text).length : 0), 0);
    const sure = (words: Row): number => words.reduce((sum, word) => sum + (word.confidence ?? 0), 0) / words.length;
    if (!left.length) out.push(...right.filter(word => wanted(word) || (word.confidence ?? 0) >= SURE));
    else if (!right.length) out.push(...left.filter(word => !DIRT.test(word.text) || (word.confidence ?? 0) >= SURE || wanted(word)));
    else if (known(left) !== known(right)) out.push(...(known(left) > known(right) ? left : right));
    else out.push(...(sure(right) > sure(left) + 5 ? right : left));
    group = [];
  };
  for (const item of all) {
    const width = Math.min(item.word.x1 - item.word.x0, end - (group[0]?.word.x0 ?? 0));
    if (group.length && item.word.x0 > end - Math.max(1, width * 0.3)) { close(); end = -Infinity; }
    group.push(item);
    end = Math.max(end, item.word.x1);
  }
  close();
  return out;
}

/** A part of a page, and the words that OCR read when the part stood alone. */
export interface AloneReading { left: number; right: number; top: number; bottom: number; words: Word[] }
const within = ({ left, right, top, bottom }: AloneReading, { x0, x1, y0, y1 }: Word): boolean => { const [x, y] = [(x0 + x1) / 2, (y0 + y1) / 2]; return x >= left && x <= right && y >= top && y <= bottom; };
/** A word of dirt can reach over two parts. */
const covers = (part: AloneReading, word: Word): boolean => within(part, word) || Math.max(0, Math.min(part.right, word.x1) - Math.max(part.left, word.x0)) * Math.max(0, Math.min(part.bottom, word.y1) - Math.max(part.top, word.y0)) > (word.x1 - word.x0) * (word.y1 - word.y0) / 4;
/** The letters of the words of a part in the order of reading. Two readings with the same letters agree. */
export const lettersIn = (part: AloneReading, ocrLines: { words: Word[] }[]): string => ocrLines.map(line => line.words.filter(word => within(part, word)).map(word => word.text).join('')).join('').replace(/[^\p{L}\p{N}]/gu, '');

/** True if the new words are all old words and more, such as the label above a number, and OCR is sure of one of them. */
function isFuller(words: Word[], old: Word[]): boolean {
  const [now, before] = [words, old].map(list => new Set(list.map(({ text }) => plain(text)))) as [Set<string>, Set<string>];
  return old.every(({ text }) => now.has(plain(text)) || DIRT.test(text)) && words.some(({ text, confidence }) => (confidence ?? 0) >= SURE && plain(text).length > 2 && !before.has(plain(text)));
}

/** A clear word without a digit, which can be the label of a value. */
const isLabelWord = ({ text, confidence }: Word): boolean => /\p{L}{3}/u.test(text) && !/\d/.test(text) && (confidence ?? 0) >= 60;

/**
 * Puts the words of single parts of the page in the place of the first reading. A part changes if the new reading has more words that
 * the model also read. With the same number of them it changes too, but not if OCR is less sure of it: OCR can be sure of "PO Numb umber".
 */
export function withParts(first: { words: Word[] }[], parts: AloneReading[], wanted: (word: Word) => boolean, order = first): JoinedLine[] {
  const known = (words: Word[]): number => words.reduce((sum, word) => sum + (wanted(word) ? plain(word.text).length : 0), 0);
  const sure = (words: Word[]): number => words.reduce((sum, word) => sum + (word.confidence ?? 0) * word.text.length, 0) / Math.max(1, words.reduce((sum, word) => sum + word.text.length, 0));
  const old = rowsOf(order), base = first.map(line => ({ words: [...line.words] }));
  for (const part of parts) {
    const have = base.flatMap(line => line.words.filter(word => covers(part, word)));
    if (!part.words.length || known(part.words) < known(have) || (known(part.words) === known(have) && !isFuller(part.words, have) && sure(part.words) < sure(have) - 3)) continue;
    for (const line of base) line.words = line.words.filter(word => !covers(part, word));
    base.push({ words: part.words });
  }
  // A small label at the edge of a box is often not in the second reading: "SALESMAN" above "27". Dirt, and a word that OCR is not sure of, do not take its place.
  const all = base.flatMap(line => line.words), out = new Set<Word>(), lost = order.flatMap(line => line.words).filter(isLabelWord).filter(word => {
    const under = all.filter(other => other.x0 < word.x1 && other.x1 > word.x0 && other.y0 < word.y1 && other.y1 > word.y0);
    if (under.some(other => wanted(other) || (plain(other.text).length > 1 && (other.confidence ?? 0) > word.confidence! - 40))) return false;
    for (const other of under) out.add(other);
    return true;
  });
  for (const line of base) line.words = line.words.filter(word => !out.has(word));
  base.push({ words: lost });
  const rows = rowsOf(base, old.slope).rows, height = heightOf(rows.flat());
  const level = (row: Row): number => row.reduce((sum, word) => sum + levelOf(word, old.slope), 0) / row.length;
  const levels = old.rows.map(level);
  // Each line belongs to the nearest line of the first reading.
  let near = 0;
  return rows.map(row => {
    const at = level(row);
    while (near + 1 < levels.length && Math.abs(levels[near + 1]! - at) <= Math.abs(levels[near]! - at)) near += 1;
    return { from: near, segments: segmentsOf(row, height) };
  });
}

/** Below this confidence, OCR is often wrong about a word. */
const WEAK = 70;
/** True for a part of the page with a word that OCR is not sure of, or with ink and no word at all. */
export const isWeak = (ocrLines: { words: Word[] }[]): ((part: AloneReading) => boolean) => {
  const words = ocrLines.flatMap(line => line.words);
  return part => { const own = words.filter(word => touches(part, word)); return !own.length || own.some(({ text, confidence }) => (confidence ?? 100) < WEAK && !STROKES.test(text)); };
};
const touches = ({ left, right, top, bottom }: AloneReading, { x0, x1, y0, y1 }: Word): boolean => x0 < right && x1 > left && y0 < bottom && y1 > top;

/**
 * Puts a line of a part that was read alone in the place of the first reading, if OCR is clearly surer of it. A line beside other lines that
 * stand a little higher or lower confuses OCR: "No. 9917-T" becomes "Ne, eit". No word that OCR was sure of can go, and the model has no say here.
 */
export function withClearLines(first: { words: Word[] }[], parts: AloneReading[]): { words: Word[] }[] {
  const base = first.map(line => ({ words: [...line.words] })), slope = slopeOf(first), added: { words: Word[] }[] = [];
  const sure = (words: Word[]): number => words.reduce((sum, word) => sum + (word.confidence ?? 0) * word.text.length, 0) / Math.max(1, words.reduce((sum, word) => sum + word.text.length, 0));
  const height = heightOf(first.flatMap(({ words }) => words));
  for (const part of parts.filter(({ words }) => words.length)) {
    const rows = rowsOf([{ words: part.words }], slope).rows, levels = rows.map(row => row.reduce((sum, word) => sum + levelOf(word, slope), 0) / row.length);
    const old = base.flatMap(({ words }) => words.filter(word => covers(part, word)));
    // The first reading can put a word some pixels higher or lower, so each word belongs to the nearest line.
    const rowOf = new Map(old.map(word => { const far = levels.map(level => Math.abs(level - levelOf(word, slope))), at = far.indexOf(Math.min(...far)); return [word, far[at]! < height ? at : -1]; }));
    rows.forEach((words, at) => {
      const have = old.filter(word => rowOf.get(word) === at);
      const kept = have.every(({ text, confidence }) => (confidence ?? 0) < SURE || plain(text).length < 2 || words.some(word => distance(plain(word.text), plain(text), 2) * 4 <= plain(text).length));
      const isClear = have.length ? kept && sure(words) > sure(have) + 5 : words.every(({ confidence }) => (confidence ?? 0) >= SURE) && plain(words.map(({ text }) => text).join('')).length > 1;
      if (!isClear) return;
      for (const line of base) line.words = line.words.filter(word => !have.includes(word));
      added.push({ words });
    });
  }
  return [...base.filter(line => line.words.length), ...added];
}
