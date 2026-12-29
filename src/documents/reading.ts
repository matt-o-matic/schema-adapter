// OCR words of a scanned page: puts them on their printed lines, and joins two readings of one image.
import { CURRENCIES } from './labels.js';
import type { Segment } from './pages.js';

export interface Word { text: string; x0: number; x1: number; y0: number; y1: number; confidence?: number }
type Row = Word[];

/** A word of strokes only is a piece of a ruled line or dirt. Between two cells it hides the gap. */
const STROKES = /^[~_|¬«»‹›]+$/u;
/** The size of a spot, as a part of the height of the text. */
const SPOT = 0.2;

const middle = (values: number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
const heightOf = (words: Word[]): number => middle(words.map(word => word.y1 - word.y0)) || 10;

/** How much a line of text climbs on a scan that is not straight. */
function slopeOf(ocrLines: { words: Word[] }[]): number {
  return middle(ocrLines.filter(line => line.words.length > 1).map(({ words }) => {
    const [first, last] = [words[0]!, words.at(-1)!];
    return ((last.y1 + last.y0) - (first.y1 + first.y0)) / 2 / Math.max(1, (last.x0 + last.x1 - first.x0 - first.x1) / 2);
  }));
}

/** Puts OCR words back on their printed lines. OCR splits a wide line, such as a label and its amount, into blocks. */
export function rowsOf(ocrLines: { words: Word[] }[]): { rows: Row[]; slope: number } {
  const read = ocrLines.flatMap(line => line.words).filter(word => word.text.trim() && !STROKES.test(word.text));
  const slope = slopeOf(ocrLines);
  const height = heightOf(read);
  // OCR reads a spot of dirt as "i", ")" or "¢". A dot is part of a word, and a dash is wider.
  const words = read.filter(word => word.y1 - word.y0 >= height * SPOT || word.x1 - word.x0 >= height * SPOT);
  const placed = words.map(word => ({ word, y: levelOf(word, slope) })).sort((a, b) => a.y - b.y);
  const rows: Row[] = [];
  let sum = 0;
  for (const { word, y } of placed) {
    const row = rows.at(-1);
    if (!row || y - sum / row.length > height * 0.7) { rows.push([word]); sum = y; } else { row.push(word); sum += y; }
  }
  return { rows: rows.map(row => withoutInner(row.sort((a, b) => a.x0 - b.x0))), slope };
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

/** The words of a line, with a new segment at each wide gap. The words of a large title have wider gaps than the text below it. */
export function segmentsOf(row: Row, height: number): Segment[] {
  const gap = Math.max(height, heightOf(row)) * 1.5;
  const segments: Segment[] = [];
  for (const { text, x0, x1 } of row) {
    const last = segments.at(-1);
    if (last && x0 - last.x1 < gap) { last.text += ` ${text}`; last.x1 = x1; } else segments.push({ text, x0, x1 });
  }
  for (const segment of segments) segment.text = mend(segment.text);
  return segments;
}

/** Corrects what can be nothing else: "Invoice TotalUSD 45.00", where a space is lost, and "Invoice 1D:". */
const mend = (text: string): string => text
  .replace(/(\p{Ll})([A-Z]{3})(?=\s*\d)/gu, (found, last: string, code: string) => CURRENCIES.has(code) ? `${last} ${code}` : found)
  .replace(/(^|\p{L}\s)1D(?=\s*[:#])/gu, '$1ID')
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
