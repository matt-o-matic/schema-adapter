// Rebuilds PDF pages as text and Markdown tables from text positions and drawn lines.
//
// A PDF has no table objects. It places runs of text at coordinates. Three kinds of evidence give
// the cells: drawn borders, gaps that no row crosses, and lines that divide the rows. Pieces of a
// table that stand apart on a page, with titles between them, are joined if their columns line up.
import { markdownTable } from './convert/office-markdown.js';
import { findGrids, type Grid, type PageRules, type Rule } from './pdf-rules.js';
import { alignHeaders } from './tables.js';

export interface TextItem { str: string; transform: number[]; width: number; height: number; hasEOL?: boolean; fontName?: string }
/** `line` is the height of the text that a small raised or lowered text belongs to. */
interface Fragment { order: number; text: string; x0: number; x1: number; y: number; h: number; font: string; spaced?: boolean; line?: number }
interface Span { x0: number; x1: number }
interface Segment extends Span { text: string }
interface Line { y: number; h: number; fragments: Fragment[]; segments: Segment[] }
interface Row {
  cells: string[]; top: number; bottom: number; h: number; orders: number[];
  /** A title that stands between two parts of a table. */
  label?: boolean;
  /** A blank label: text stands here that is not a title, so the title above does not hold for the rows below. */
  end?: boolean;
  /** The space between two borders that the row is in. */
  band?: number;
  /** The last column of a cell that covers more than one. */
  spans?: Map<number, number>;
  /** The font of the first text in each cell, and where the text of each cell ends. */
  fonts?: (string | undefined)[]; ends?: (number | undefined)[];
  /** The texts of the line stand close to each other and hold no digit, so they can be one text. */
  narrow?: boolean;
}
interface Block {
  rows: Row[]; columns: Span[]; ruled: boolean; lines: Line[]; top: number; bottom: number;
  /** The last row of a table of the page before, over a table with names of its own. */
  rest?: boolean;
  /** Parts at different places were joined by their names, so `lines` do not fit all rows. */
  fixed?: boolean;
}
interface Settled { rows: Row[]; header?: 'first' | 'none' }
/** `header` tells if the first row holds the names of the columns, if that is certain. */
export interface PageTable { top: number; rows: string[][]; orders: Set<number>; header?: 'first' | 'none'; ends: number[] }

const MIN_TABLE_LINES = 3;
const MAX_MEAN_CELL_CHARS = 40;
/** Text of this size next to other text has another role on the page. */
const LARGER = 1.2;
/** A title between two parts of a table is short. From longer text only the largest lines are kept. */
const MAX_LABEL_CHARS = 200;

const VALUE = /^[-+(]?\s*(?:[$€£]|EUR|USD|CHF)?\s*-?\.?\d[\d,.\s]*(?:[,.][-–—]{1,2})?\)?\s*(?:%|€|EUR|USD|CHF)?$/;
const CURRENCY = /^(?:[$€£¥]|US\$|EUR|USD|CHF|GBP)$/;
const UNIT = /^(?:[$€£¥%]|\p{L}{1,3}\.?)$/u;
const filled = (cells: string[]): number => cells.reduce((sum, cell) => sum + (cell ? 1 : 0), 0);
const values = (cells: string[]): number => cells.reduce((sum, cell) => sum + (VALUE.test(cell) ? 1 : 0), 0);
const middle = (fragment: Fragment): number => fragment.y + (fragment.line ?? fragment.h) * 0.3;

/** The marks of the fonts Wingdings and Symbol have codes without a meaning in Unicode. These are the common ones. */
const MARKS: Record<string, string> = { '\uf06c': '●', '\uf06e': '■', '\uf06f': '□', '\uf071': '❑', '\uf075': '◆', '\uf076': '❖', '\uf09f': '•', '\uf0a7': '▪', '\uf0a8': '□', '\uf0b7': '•', '\uf0d8': '➢', '\uf0e0': '→', '\uf0e8': '➔', '\uf0fb': '✗', '\uf0fc': '✓', '\uf0fd': '☒', '\uf0fe': '☑' };

/** The fonts that a page uses for one letter only, each time in front of a text in another font. The letter is a bullet in a font for marks. */
function bulletFonts(items: TextItem[]): Set<string> {
  const letters = new Map<string, { letter: string; count: number } | null>();
  const shown = items.filter(item => typeof item.str === 'string' && item.str.trim() && Array.isArray(item.transform));
  shown.forEach((item, index) => {
    if (!item.fontName || letters.get(item.fontName) === null) return;
    const letter = item.str.trim(), [, , , , x, y] = item.transform as [number, number, number, number, number, number], h = Math.abs(item.height) || 1;
    // A letter that the font of a word does not have can stand in the word in another font.
    const isApart = (other: TextItem | undefined, gap: number): boolean => !other || Math.abs(other.transform[5]! - y) > h * 0.5 || gap > h * 0.2 || gap < -h;
    const before = shown[index - 1], next = shown[index + 1], gap = next ? next.transform[4]! - x - item.width : 0;
    const isBullet = /^[A-Za-z]$/.test(letter) && next && next.fontName !== item.fontName && Math.abs(next.transform[5]! - y) < h * 0.5 && gap > h * 0.2 && gap < h * 2.5 && isApart(before, before ? x - before.transform[4]! - before.width : 0);
    const seen = letters.get(item.fontName);
    letters.set(item.fontName, isBullet && (!seen || seen.letter === letter) ? { letter, count: (seen?.count ?? 0) + 1 } : null);
  });
  return new Set([...letters].filter(([, seen]) => seen && seen.count >= 3).map(([font]) => font));
}

function toFragments(items: TextItem[]): Fragment[] {
  const fragments: Fragment[] = [], bullets = bulletFonts(items);
  items.forEach((item, order) => {
    if (typeof item.str !== 'string' || !item.str.trim() || !Array.isArray(item.transform)) return;
    const [a, b, , , x, y] = item.transform as [number, number, number, number, number, number];
    if (![a, b, x, y].every(Number.isFinite)) return;
    if (Math.abs(b) > Math.abs(a) * 0.1) return; // rotated text is not part of a table row
    const h = Math.abs(item.height) || Math.hypot(a, b) || 10;
    // Control characters are placeholders that some scanners write between columns.
    // Text recognition can put a space into an amount, such as "4. 30".
    const text = (bullets.has(item.fontName ?? '') ? '•' : item.str.replace(/[\uf06c-\uf0fe]/g, mark => MARKS[mark] ?? mark)).replace(/[\u0000-\u001f\ufffd]+/g, ' ').trim().replace(/^([$€£]?\d{1,3}(?:,\d{3})*\.) (\d{2})$/, '$1$2');
    if (!text) return;
    const kept = withoutLeader(text);
    if (!kept) return;
    const width = (part: string): number => [...part].reduce((sum, char) => sum + (char === '.' || char === ' ' ? 0.27 : 0.5), 0);
    fragments.push({ order, text: kept, x0: x, x1: x + (item.width || 0) * (kept === text ? 1 : width(kept) / width(text)), y, h, font: `${item.fontName ?? ''} ${Math.round(h * 2)}` });
  });
  return settleSmall(fragments);
}

/** Turned text. `at` is the x of its lower end, or of its middle if it stands upright. */
interface Turned { order: number; text: string; at: number; bottom: number; top: number; h: number; upright: boolean; falls: boolean }

/** The names of narrow columns can be turned, so that they stand over the column or lean to one side. */
function turnedTexts(items: TextItem[]): Turned[] {
  return items.flatMap((item, order) => {
    if (typeof item.str !== 'string' || !item.str.trim() || !Array.isArray(item.transform)) return [];
    const [a, b, , , x, y] = item.transform as [number, number, number, number, number, number];
    if (![a, b, x, y].every(Number.isFinite) || Math.abs(b) <= Math.abs(a) * 0.4 || a < -0.1 * Math.abs(b)) return [];
    const size = Math.hypot(a, b), length = item.width || 0, h = Math.abs(item.height) || size;
    const x1 = x + a / size * length, y1 = y + b / size * length;
    const upright = Math.abs(a) < Math.abs(b) * 0.1;
    return [{ order, text: item.str.trim(), at: upright ? x - Math.sign(b) * h * 0.35 : b > 0 ? x : x1, bottom: Math.min(y, y1), top: Math.max(y, y1), h, upright, falls: b < 0 }];
  });
}

/** Puts turned names over the columns that have no name. */
function nameByTurned(settled: Settled, columns: Span[], turned: Turned[]): Settled {
  const width = columns.length, header = settled.header === 'first' ? settled.rows[0]! : null;
  const first = settled.rows.find(row => row !== header && !row.label && filled(row.cells) >= 2);
  if (!turned.length || !first || (header && header.cells.every(Boolean))) return settled;
  const near = turned.filter(({ bottom, h }) => bottom > first.top - h * 0.3 && bottom < Math.max(first.top + first.h, header?.top ?? 0) + h * 3);
  const own: Turned[][] = columns.map(() => []);
  for (const name of near) {
    const distance = ({ x0, x1 }: Span): number => Math.max(x0 - name.at, name.at - x1, 0);
    const column = columns.reduce((best, span, index) => distance(span) < distance(columns[best]!) ? index : best, 0);
    if (distance(columns[column]!) <= name.h * 2.5 && !header?.cells[column]) own[column]!.push(name);
  }
  const named = own.filter(list => list.length).length;
  if (header ? !named : named < Math.max(3, width * 0.6) || own.some(list => list.length > 3)) return settled;
  const cells = own.map((list, column) => header?.cells[column] || list.sort((a, b) => a.at - b.at).map(name => name.text).join(' '));
  const orders = own.flat().map(name => name.order);
  if (header) return { rows: [{ ...header, cells, orders: [...header.orders, ...orders] }, ...settled.rows.slice(1)], header: 'first' };
  return { rows: [{ cells, top: Math.max(...own.flat().map(name => name.top)), bottom: Math.min(...own.flat().map(name => name.bottom)), h: first.h, orders }, ...settled.rows], header: 'first' };
}

/** A line of dots or underscores that leads the eye to the price is not a part of the text. */
function withoutLeader(text: string): string {
  let end = text.length;
  const count: Record<string, number> = { '_': 0, '.': 0, '·': 0, '…': 0, ' ': 0 };
  while (end > 0 && text[end - 1]! in count) count[text[--end]!]! += 1;
  return (!end && count['.']! >= 3) || count['_']! >= 4 || count['.']! >= 5 || count['·']! >= 5 || count['…']! >= 2 ? text.slice(0, end) : text;
}

const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹';
/** The most pairs that are compared on a page to find small raised text. */
const MOST_SMALL = 2_000_000;

/**
 * Small text that is raised or lowered next to larger text is on the line of the larger text: a
 * fraction, a footnote mark, or the cents of a price. A raised number that is not in a fraction
 * becomes superscript digits, because "402-525¹" and "$4⁹⁹" must not be read as 402-5251 and 499.
 */
function settleSmall(fragments: Fragment[]): Fragment[] {
  const starts = [...fragments].sort((a, b) => a.x0 - b.x0), ends = [...fragments].sort((a, b) => a.x1 - b.x1);
  const tallest = fragments.reduce((most, fragment) => Math.max(most, fragment.h), 0);
  const smallest = fragments.reduce((least, fragment) => Math.min(least, fragment.h), Infinity);
  if (tallest < smallest * 1.25) return fragments;
  const lowerBound = (list: Fragment[], key: 'x0' | 'x1', x: number): number => {
    let low = 0, high = list.length;
    while (low < high) { const at = (low + high) >> 1; if (list[at]![key] < x) low = at + 1; else high = at; }
    return low;
  };
  let budget = MOST_SMALL;
  const settled = new Map<Fragment, { host: Fragment; rise: number }>();
  const touching = (fragment: Fragment, side: 'left' | 'right', test: (other: Fragment) => boolean): Fragment | null => {
    const list = side === 'left' ? ends : starts, key = side === 'left' ? 'x1' : 'x0', edge = side === 'left' ? fragment.x0 : fragment.x1;
    const reach = Math.min(tallest, fragment.h * 4) * 0.35;
    for (let at = lowerBound(list, key, edge - reach); at < list.length && list[at]![key] <= edge + reach && budget > 0; at++, budget--) if (list[at] !== fragment && test(list[at]!)) return list[at]!;
    return null;
  };
  for (let pass = 0; pass < 3; pass++) {
    for (const small of fragments) {
      if (settled.has(small)) continue;
      const near = (other: Fragment): boolean => {
        const host = settled.get(other)?.host ?? other;
        const rise = small.y - host.y;
        const gap = Math.max(small.x0 - other.x1, other.x0 - small.x1);
        return host.h >= small.h * 1.25 && Math.abs(gap) <= host.h * 0.3 && rise >= host.h * -0.3 && rise <= host.h * 0.7 && Math.abs(rise) > host.h * 0.05;
      };
      const other = touching(small, 'left', near) ?? touching(small, 'right', near);
      if (other) { const host = settled.get(other)?.host ?? other; settled.set(small, { host, rise: small.y - host.y }); }
    }
  }
  const level = (a: Fragment, b: Fragment): boolean => (settled.get(a)?.host.y ?? a.y) === (settled.get(b)?.host.y ?? b.y) || Math.abs((settled.get(a)?.host.y ?? a.y) - (settled.get(b)?.host.y ?? b.y)) < 1;
  const changes = [...settled].map(([small, { host, rise }]) => {
    const change = { small, y: host.y, text: small.text, spaced: false, line: host.h };
    if (rise <= host.h * 0.12 || !/^\d+$/.test(small.text)) return change;
    const before = touching(small, 'left', other => level(small, other) && other.x0 < small.x0);
    if (touching(small, 'right', other => level(small, other) && /^[⁄/]/.test(other.text))) change.spaced = Boolean(before && /\d$/.test(before.text));
    else if (before) change.text = [...small.text].map(digit => SUPERSCRIPT[Number(digit)]).join('');
    return change;
  });
  for (const { small, y, text, spaced, line } of changes) Object.assign(small, { y, text, spaced, line });
  return fragments;
}

/** True if a run of text continues the word before it. */
const touches = (last: Fragment | Segment, fragment: Fragment, h: number): boolean => !fragment.spaced && fragment.x0 - last.x1 <= h * 0.1 && fragment.x0 - last.x1 > h * -0.5;

/**
 * Some programs print a text two times at the same place, for bold letters or by an error. The
 * second print can miss some letters. Gives each copy with the text that it is a copy of.
 */
function findCopies(fragments: Fragment[]): Map<Fragment, Fragment> {
  const copies = new Map<Fragment, Fragment>();
  const letters = (text: string): string => text.replace(/\s+/g, '');
  for (const line of groupLines(fragments)) {
    let host: Fragment | null = null;
    for (const fragment of [...line.fragments].sort((a, b) => a.x0 - b.x0 || b.x1 - a.x1 || b.text.length - a.text.length)) {
      if (host && fragment.x1 <= host.x1 + fragment.h * 0.1 && Math.abs(fragment.h - host.h) < 0.5 && Math.abs(fragment.y - host.y) < fragment.h * 0.1) {
        const all = letters(host.text), own = letters(fragment.text);
        let at = 0;
        for (const char of own) { at = all.indexOf(char, at) + 1; if (!at) break; }
        if (at) { copies.set(fragment, host); continue; }
      }
      if (!host || fragment.x1 > host.x1) host = fragment;
    }
  }
  return copies;
}

/**
 * Text that is too long for its cell can run under the text of the next cell, as in a spreadsheet.
 * It ends where the next text starts. If the next text starts where the texts of other lines start,
 * that is the start of a column, and the two texts stand apart.
 */
function clip(fragments: Fragment[]): Fragment[] {
  const starts = new Map<number, number>();
  for (const { x0 } of fragments) starts.set(Math.round(x0), (starts.get(Math.round(x0)) ?? 0) + 1);
  const startsColumn = (x: number): boolean => [-1, 0, 1].reduce((sum, step) => sum + (starts.get(Math.round(x) + step) ?? 0), 0) >= 4;
  for (const line of groupLines(fragments)) {
    line.fragments.forEach((fragment, index) => {
      const next = line.fragments[index + 1];
      if (next && next.x0 < fragment.x1 - fragment.h * 0.3 && next.x0 > fragment.x0 + fragment.h) fragment.x1 = startsColumn(next.x0) ? Math.max(fragment.x0 + fragment.h, next.x0 - fragment.h) : next.x0 - 0.1;
    });
  }
  return fragments;
}

function groupLines(fragments: Fragment[]): Line[] {
  const lines: Line[] = [];
  for (const fragment of [...fragments].sort((p, q) => q.y - p.y || p.x0 - q.x0)) {
    // Small text beside large text can stand a little higher. Under or over other text it is another line.
    const fits = (line: Line): boolean => {
      const drop = line.y - fragment.y;
      return drop <= Math.min(line.h, fragment.h) * 0.35 || (drop <= Math.max(line.h, fragment.h) * 0.35 && !line.fragments.some(other => other.x0 < fragment.x1 && other.x1 > fragment.x0));
    };
    const line = lines.slice(-2).filter(fits).sort((a, b) => b.fragments.length - a.fragments.length)[0];
    if (line) {
      line.fragments.push(fragment);
      line.h = Math.max(line.h, fragment.h);
    } else lines.push({ y: fragment.y, h: fragment.h, fragments: [fragment], segments: [] });
  }
  for (const line of lines) {
    line.fragments.sort((p, q) => p.x0 - q.x0);
    for (const fragment of line.fragments) {
      const last = line.segments.at(-1);
      const gap = last ? fragment.x0 - last.x1 : Infinity;
      if (last && gap < line.h * 0.9) {
        last.text += touches(last, fragment, line.h) ? fragment.text : ` ${fragment.text}`;
        last.x1 = Math.max(last.x1, fragment.x1);
      } else line.segments.push({ text: fragment.text, x0: fragment.x0, x1: fragment.x1 });
    }
  }
  return lines;
}

function percentile(numbers: number[], share: number): number {
  const sorted = [...numbers].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!;
}

// ---------------------------------------------------------------- Cells between drawn borders

/** A number goes on in the next line, such as "555-" over "0100". */
export const goesOnBelow = (upper: string, lower: string): boolean => /\d[-/]$/.test(upper) && /^\d/.test(lower);

/** Text in reading order. Pieces on one baseline join without a space if they touch. */
function joinText(fragments: Fragment[]): string {
  let text = '';
  let last: Fragment | null = null;
  const lines = groupLines(fragments);
  for (const line of lines) for (const fragment of line.fragments) {
    const close = last && line.fragments.includes(last) && touches(last, fragment, line.h);
    const cut = last && !line.fragments.includes(last) && goesOnBelow(text, fragment.text);
    text += (text && !close && !cut ? ' ' : '') + fragment.text;
    last = fragment;
  }
  return text;
}

/** Cuts a run of text at a border that it crosses, at the space next to the border. */
/** The spaces of a text that stand on a border, by the usual widths of characters. `null` if there is no space at one of the borders. */
function cutInSpaces(fragment: Fragment, borders: number[]): Fragment[] | null {
  const crossed = borders.filter(border => border > fragment.x0 + fragment.h * 0.3 && border < fragment.x1 - fragment.h * 0.3);
  if (!crossed.length) return [fragment];
  const widths = [...fragment.text].map(char => /[\s.,:;'’|!iljftrI()[\]/-]/.test(char) ? 0.3 : /[mwMW@%]/.test(char) ? 0.85 : /\p{Lu}/u.test(char) ? 0.68 : 0.55);
  const unit = (fragment.x1 - fragment.x0) / widths.reduce((sum, width) => sum + width, 0), chars = [...fragment.text];
  const parts: Fragment[] = [];
  let x = fragment.x0, from = 0, start = x;
  for (const [index, char] of chars.entries()) {
    const end = x + widths[index]! * unit, border = crossed[parts.length];
    if (char === ' ' && border !== undefined && border > x - fragment.h * 0.55 && border < end + fragment.h * 0.55) {
      const next = widths[index + 1]! * unit;
      // Of two spaces near the border, the nearest one is the gap.
      const later = chars[index + 2] === ' ' && Math.abs(end + next - border) < Math.abs((x + end) / 2 - border);
      if (!later) { parts.push({ ...fragment, text: chars.slice(from, index).join(''), x0: start, x1: Math.min(x, border) }); from = index + 1; start = Math.max(end, border); }
    }
    x = end;
  }
  if (parts.length < crossed.length) return null;
  return [...parts, { ...fragment, text: chars.slice(from).join(''), x0: start }];
}

function cutAt(fragment: Fragment, borders: number[]): Fragment[] {
  for (const border of borders) {
    if (border <= fragment.x0 + fragment.h * 0.4 || border >= fragment.x1 - fragment.h * 0.4) continue;
    const width = (fragment.x1 - fragment.x0) / fragment.text.length;
    const at = Math.round((border - fragment.x0) / width);
    let best = -1;
    for (let index = Math.max(1, at - 3); index <= Math.min(fragment.text.length - 2, at + 3); index++) {
      if (fragment.text[index] === ' ' && (best < 0 || Math.abs(index - at) < Math.abs(best - at))) best = index;
    }
    if (best < 0) continue;
    const left = { ...fragment, text: fragment.text.slice(0, best).trim(), x1: Math.min(border, fragment.x0 + best * width) };
    const right = { ...fragment, text: fragment.text.slice(best + 1).trim(), x0: Math.max(border, fragment.x0 + (best + 1) * width) };
    return [left, ...cutAt(right, borders)].filter(part => part.text);
  }
  return [fragment];
}

const covers = (rule: Rule, at: number, slack = 1): boolean => at >= rule.from - slack && at <= rule.to + slack;

/** The form of a code: "4-17-16" and "4-20-02" have the same one. */
const formOf = (text: string): string => text.replace(/\d/g, '9').replace(/\p{L}/gu, 'a');

/**
 * One box can hold several items, with an empty space between them. Each item then has a code of
 * the same form in the same column, and text in another column. Null if the box does not look so.
 */
function itemsInBox(lines: Line[], columnOf: (fragment: Fragment) => number): Line[][] | null {
  const groups: Line[][] = [];
  for (const line of lines) {
    const last = groups.at(-1)?.at(-1);
    if (last && last.y - line.y < Math.max(last.h, line.h) * 1.8) groups.at(-1)!.push(line); else groups.push([line]);
  }
  if (groups.length < 2) return null;
  // The first text of each column in each group.
  const firsts = groups.map(group => {
    const first = new Map<number, string>();
    for (const line of group) for (const fragment of line.fragments) if (!first.has(columnOf(fragment))) first.set(columnOf(fragment), fragment.text);
    return first;
  });
  const isCode = (text: string | undefined): text is string => Boolean(text && /\d.*[-./\p{L}]|[-./\p{L}].*\d/u.test(text) && !/\s/.test(text) && !VALUE.test(text));
  for (const column of new Set(firsts.flatMap(first => [...first.keys()]))) {
    const own = firsts.filter(first => first.size >= 2 && isCode(first.get(column)));
    const texts = own.map(first => first.get(column)!);
    if (own.length < 2 || own.length < groups.length * 0.6 || new Set(texts).size < texts.length || new Set(texts.map(formOf)).size > 1) continue;
    return groups;
  }
  return null;
}

const ITEM_CODE = /^(?=.*\d)[\p{L}\d][\p{L}\d./*-]{2,}$/u;
const DATE_LIKE = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/;
/** The text of a cell with one item code or value is not longer than this. */
const MAX_VALUE_CHARS = 25;

/**
 * One box can hold a name and several articles with that name: the columns with the codes and the
 * prices have a line for each article, and the name stands beside the middle of them. Gives the
 * records, with the name in each one. Null if the box does not look so.
 */
function sharedName(cells: Fragment[][], h: number): Fragment[][][] | null {
  const columns = cells.map(list => groupLines(list));
  const aligned = (a: Line[], b: Line[]): boolean => a.length === b.length && a.every((line, index) => Math.abs(line.y - b[index]!.y) <= h * 0.3);
  const isShort = (lines: Line[]): boolean => lines.every(line => joinText(line.fragments).length <= MAX_VALUE_CHARS);
  const codes = columns.find(lines => {
    const texts = lines.map(line => joinText(line.fragments));
    return lines.length > 1 && lines.length <= 12 && new Set(texts).size === texts.length && texts.every((text, index) => ITEM_CODE.test(text) && !DATE_LIKE.test(text) && !goesOnBelow(text, texts[index + 1] ?? ''));
  });
  if (!codes) return null;
  const own = columns.map(lines => isShort(lines) && aligned(lines, codes));
  if (own.filter(Boolean).length < 2) return null;
  const centre = (lines: Line[]): number => (lines[0]!.y + lines.at(-1)!.y) / 2;
  const shared = columns.flatMap((lines, column) => !own[column] && lines.length ? [lines] : []);
  // The lines of a text that goes on: the first one has another font, or a later one starts in lower case.
  const goesOn = (lines: Line[]): boolean => lines.slice(1).some(line => line.fragments[0]!.font !== lines[0]!.fragments[0]!.font || /^\p{Ll}/u.test(line.fragments[0]!.text));
  if (!shared.length || shared.length >= own.length - 1 || shared.some(lines => Math.abs(centre(lines) - centre(codes)) > h * 0.8 || (lines.length > 1 && (isShort(lines) || aligned(lines, codes)) && !goesOn(lines)))) return null;
  // Each record can have the same number of lines of the text, with its code beside the first one.
  const each = (lines: Line[]): number => { const size = lines.length / codes.length; return size > 1 && Number.isInteger(size) && codes.every((code, index) => Math.abs(lines[index * size]!.y - code.y) <= h * 0.3) ? size : 0; };
  return codes.map((code, index) => cells.map((list, column) => {
    const lines = columns[column]!, size = own[column] ? 0 : each(lines);
    return own[column] ? lines[index]!.fragments : size ? lines.slice(index * size, (index + 1) * size).flatMap(line => line.fragments) : list;
  }));
}

/** The rows between two borders. Without a border between them, lines are rows if several of them are full. `dividers` are shorter lines between records. */
function rowsInBand(cells: Fragment[][], top: number, bottom: number, dividers: number[] = []): Row[] {
  const all = cells.flat();
  if (!all.length) return [];
  if (dividers.length >= 3) {
    const edges = [top, ...dividers, bottom];
    return edges.slice(1).flatMap((edge, index) => rowsInBand(cells.map(list => list.filter(fragment => middle(fragment) < edges[index]! && middle(fragment) >= edge)), edges[index]!, edge));
  }
  const columnOf = new Map<Fragment, number>();
  cells.forEach((list, column) => list.forEach(fragment => columnOf.set(fragment, column)));
  const lines = groupLines(all);
  const h = percentile(all.map(fragment => fragment.h), 0.5);
  const rowOf = (own: Line[]): Row => {
    const parts: Fragment[][] = cells.map(() => []);
    for (const fragment of own.flatMap(line => line.fragments)) parts[columnOf.get(fragment)!]!.push(fragment);
    return { cells: parts.map(joinText), top: own[0]!.y, bottom: own.at(-1)!.y, h: own[0]!.h, orders: own.flatMap(line => line.fragments.map(fragment => fragment.order)) };
  };
  const articles = sharedName(cells, h);
  if (articles) return articles.map(parts => {
    const own = groupLines(parts.flat());
    return { cells: parts.map(joinText), top: own[0]!.y, bottom: own.at(-1)!.y, h, orders: parts.flat().map(fragment => fragment.order) };
  });
  const items = itemsInBox(lines, fragment => columnOf.get(fragment)!);
  if (items) return items.map(rowOf);
  const rows = lines.map(line => rowOf([line]));
  if (rows.length > 1) {
    const most = Math.max(...rows.map(row => filled(row.cells)));
    const full = rows.filter(row => filled(row.cells) >= Math.max(2, most * 0.6));
    const data = full.filter(row => values(row.cells) >= Math.max(1, filled(row.cells) * 0.25));
    // Lines of two records fill the same columns. The lines of one record with cells at different heights do not.
    const fullest = full.reduce((most, row) => filled(row.cells) > filled(most.cells) ? row : most, full[0] ?? rows[0]!);
    const alike = full.filter(row => row.cells.filter((cell, column) => cell && fullest.cells[column]).length >= filled(row.cells) * 0.6);
    // The same words under each other, such as "On request", are the cells of two records too. A long text does not repeat its lines.
    const repeats = alike.some((row, index) => index && row.cells.some((cell, column) => cell && cell === alike[index - 1]!.cells[column]))
      && rows.every(row => filled(row.cells) < 2 || row.cells.filter((cell, column) => cell && fullest.cells[column]).length >= 3);
    // Each line has its own amount, and its other texts stand in columns that the other lines leave empty.
    const amount = cells.findIndex((_, column) => rows.every(row => VALUE.test(row.cells[column]!) && filled(row.cells) > 1));
    if (amount >= 0 && cells.every((_, column) => column === amount || rows.filter(row => row.cells[column]).length < 2)) return rows;
    // A text that ends with a comma goes on in the next line, so a few lines without amounts are one record.
    const goesOn = rows.length <= 4 && !full.every(row => row.cells.some(cell => VALUE.test(cell) && !DATE_LIKE.test(cell))) && rows.some((row, index) => row.cells.some((cell, column) => /\p{L}.*,$/u.test(cell) && rows[index + 1]?.cells[column]));
    if (!goesOn && alike.length >= 2 && alike.length > full.length * 0.5 && (data.length >= 2 || full.length > 4 || repeats)) return joinWrappedLines(joinCenteredLines(rows), cells.length);
  }
  return [{ cells: cells.map(joinText), top, bottom, h, orders: all.map(fragment => fragment.order) }];
}

/** A cell with more pieces of text than this is not one merged cell. */
/** A copy of the text of a merged cell for one of its rows. The lines of the text keep their order. */
function centredIn(text: Fragment[], top: number, bottom: number): Fragment[] {
  const ys = text.map(middle), shift = (top + bottom) / 2 - (Math.max(...ys) + Math.min(...ys)) / 2;
  return text.map(fragment => ({ ...fragment, y: fragment.y + shift }));
}

const MOST_MERGED = 100;
/** `open` tells for each column that there is no border over the cell. */
interface Band { top: number; bottom: number; cells: Fragment[][]; spans: Map<number, number>; open: boolean[] }

/** The text of a merged cell can stand in the middle of the rows that it covers. It belongs to all of them. */
function spreadMerged(bands: Band[], blank: boolean[][]): void {
  const width = bands[0]?.cells.length ?? 0;
  // Rows without a border between them have texts side by side on each line, with an amount. The text of a merged cell stands alone.
  const printed = bands.map(band => band.cells.map(cell => [...cell]));
  const records = (start: number, end: number): boolean => {
    const own = printed[start]!.flatMap((_, column) => bands.slice(start + 1, end).every(band => band.open[column]) ? [printed.slice(start, end).flatMap(cells => cells[column]!)] : []);
    if (own.length < 2) return false;
    return groupLines(own.flat()).filter(({ fragments }) => {
      const cells = own.map(cell => joinText(fragments.filter(fragment => cell.includes(fragment))));
      return filled(cells) >= 2 && values(cells) > 0;
    }).length > 1;
  };
  // Text on the line of its row belongs to that row, although no border is drawn between the rows.
  const level = (at: number, column: number): boolean => {
    const others = bands[at]!.cells.filter((list, index) => index !== column && list.length && !bands[at]!.open[index] && !bands[at + 1]?.open[index]);
    return bands[at]!.cells[column]!.some(fragment => others.filter(list => list.some(other => Math.abs(other.y - fragment.y) < fragment.h * 0.3)).length >= Math.max(1, others.length * 0.4));
  };
  const found = new Set<string>();
  const spread = (column: number, start: number, end: number): boolean => {
    const run = bands.slice(start, end), text = run.flatMap(band => band.cells[column]!);
    if (run.length < 2 || blank.slice(start, end).some(band => band[column]) || !text.length || text.length > MOST_MERGED || records(start, end) || !run[0]!.cells.some((list, index) => index !== column && list.length)) return false;
    const centre = (run[0]!.top + run.at(-1)!.bottom) / 2;
    if (Math.abs((Math.max(...text.map(middle)) + Math.min(...text.map(middle))) / 2 - centre) > text[0]!.h * 0.8) return false;
    for (const band of run) band.cells[column] = centredIn(text, band.top, band.bottom);
    return true;
  };
  const later: [column: number, start: number, end: number][] = [];
  for (let column = 0; column < width; column++) {
    for (let from = 0; from < bands.length;) {
      let to = from + 1;
      while (to < bands.length && bands[to]!.open[column]) to += 1;
      let start = from, end = to;
      while (start < end && level(start, column)) start += 1;
      while (end > start && level(end - 1, column)) end -= 1;
      if (spread(column, start, end)) found.add(`${start} ${end}`);
      else if (start === end && to - from > 1) later.push([column, from, to]);
      from = to;
    }
  }
  // The lines of a long text can stand on the lines of the rows. The cells beside it show how many rows it covers.
  for (const [column, from, to] of later) if (found.has(`${from} ${to}`)) spread(column, from, to);
}

/**
 * Borders can stand around some of the columns only, for example around a colored column. The texts
 * of the other columns then stand side by side between two borders, on almost every line or in almost
 * every row. `top` is where the border starts, because the label of a group can stand above it.
 */
function undrawnBorders(grid: Grid, inside: Fragment[]): { at: number; top: number }[] {
  return grid.x.slice(1).flatMap((x1, index) => {
    const x0 = grid.x[index]!;
    const all = groupLines(inside.filter(fragment => fragment.x0 > x0 - 2 && fragment.x1 < x1 + 2));
    const first = all.findIndex(line => line.segments.length >= 3), lines = all.slice(Math.max(first, 0));
    // A label of a picture can stand over the names.
    for (let from = 0; from < 3; from++) {
      const each = sameInEachLine(all.slice(from));
      if (each) return each.map(at => ({ at, top: from ? (all[from - 1]!.y + all[from]!.y + all[from]!.h) / 2 : grid.top }));
    }
    if (lines.length < 5) return [];
    // A text over several texts with numbers is the name of one column. Over other names it is the label of a group.
    if (first < 0 || first > 3 || (first > 0 && lines[0]!.segments.some(({ text }) => VALUE.test(text))) || all.slice(0, first).some(line => line.segments.length > 1) || lines.filter(line => line.segments.length >= 3).length < lines.length * 0.8) return twoColumns(grid, all);
    const columns = columnsFromGaps(lines);
    if (columns.length < 3 || aligned(lines, columns) < lines.length * 0.95) return [];
    const top = first ? (all[first - 1]!.y + lines[0]!.y + lines[0]!.h) / 2 : grid.top;
    return columns.slice(1).map((column, at) => ({ at: (columns[at]!.x1 + column.x0) / 2, top }));
  });
}

/** A border that is drawn between two names only. It goes on in the rows if the texts of the next column start there. */
function namesOnly(grid: Grid, inside: Fragment[]): Rule[] {
  return grid.x.slice(1, -1).flatMap((at, index) => {
    const own = grid.down.filter(line => Math.abs(line.at - at) <= 4), end = Math.min(...own.map(line => line.from));
    if (grid.top - end > (grid.top - grid.bottom) * 0.3 || end < grid.bottom + 20) return [];
    const under = inside.filter(fragment => middle(fragment) < end && fragment.x1 > grid.x[index]! && fragment.x0 < grid.x[index + 2]!);
    const starts = under.filter(({ x0 }) => x0 > at - 1 && x0 < at + 4), crossing = under.filter(({ x0, x1 }) => x0 < at - 2 && x1 > at + 2);
    if (starts.length < 5 || crossing.length < 2 || crossing.length > starts.length || !crossing.every(fragment => cutInSpaces(fragment, [at]))) return [];
    return [{ at, from: grid.bottom, to: end }];
  });
}

/** The borders in a wide cell if its first line holds names, and each line below has one text under each name. */
function sameInEachLine(lines: Line[]): number[] | null {
  if (lines.length < 3) return null;
  const parts = lines.map(line => {
    const pieces: Segment[] = [];
    for (const { x0, x1, h, text } of line.fragments) {
      const last = pieces.at(-1);
      if (last && x0 - last.x1 < h * 0.2) { last.x1 = Math.max(last.x1, x1); last.text += text; } else pieces.push({ x0, x1, text });
    }
    return pieces;
  });
  const count = parts[0]!.length;
  if (count < 2 || parts.some(pieces => pieces.length !== count)) return null;
  const [names, ...rows] = parts.map(pieces => pieces.map(({ text }) => text)) as [string[], ...string[][]];
  if (names.some(text => /\d/.test(text)) || names.filter(text => /\p{L}/u.test(text)).length < count || !rows.every(texts => texts.some(text => /\d/.test(text)) && !texts.some(text => CURRENCY.test(text)))) return null;
  const borders: number[] = [];
  for (let index = 0; index < count; index++) {
    const spans = parts.map(pieces => pieces[index]!), spread = (at: (span: Span) => number): number => Math.max(...spans.map(at)) - Math.min(...spans.map(at));
    if (Math.min(spread(({ x0 }) => x0), spread(({ x1 }) => x1), spread(({ x0, x1 }) => (x0 + x1) / 2)) > 1.5) return null;
    if (!index) continue;
    const left = Math.max(...parts.map(pieces => pieces[index - 1]!.x1)), right = Math.min(...spans.map(({ x0 }) => x0));
    if (right - left < 0.5) return null;
    borders.push((left + right) / 2);
  }
  return borders;
}

/** The border between two texts that stand side by side in the names of the columns and in almost every row, with a wide gap between them. */
function twoColumns(grid: Grid, lines: Line[]): { at: number; top: number }[] {
  const columns = occupied(lines.flatMap(line => line.segments), lines[0]!.h * 2, 0);
  if (columns.length !== 2) return [];
  const [left, right] = columns as [Span, Span], at = (left.x1 + right.x0) / 2;
  const levels = grid.across.filter(line => line.from < left.x0 && line.to > right.x1).map(line => line.at);
  const rows = new Map<number, [boolean, boolean]>();
  for (const line of lines) {
    const row = levels.filter(level => level > line.y + line.h * 0.4).length, sides = rows.get(row) ?? [false, false];
    for (const segment of line.segments) sides[segment.x1 < at ? 0 : 1] = true;
    rows.set(row, sides);
  }
  const sides = [...rows.values()];
  return sides.length >= 5 && sides[0]!.every(Boolean) && sides.filter(row => row.every(Boolean)).length >= sides.length * 0.7 ? [{ at, top: grid.top }] : [];
}

/** The lines between the rows can go on after the last border. The table then has a column without a border at its outer side. */
function withOpenSides(grid: Grid, fragments: Fragment[]): Grid {
  const long = grid.across.filter(line => line.to - line.from >= (grid.right - grid.left) * 0.9);
  if (long.length < 4) return grid;
  const from = percentile(long.map(line => line.from), 0.5), to = percentile(long.map(line => line.to), 0.5);
  const inRows = fragments.filter(fragment => middle(fragment) < long[0]!.at && middle(fragment) > long.at(-1)!.at);
  // The first and the last line can be longer than the lines between them.
  const isOpen = (x0: number, x1: number, end: (line: Rule) => number, at: number): boolean => x1 - x0 > 12
    && long.filter(line => Math.abs(end(line) - at) <= 3).length >= long.length * 0.6 && long.filter(line => at === x0 ? end(line) < at + 3 : end(line) > at - 3).length >= long.length * 0.8
    && groupLines(inRows.filter(fragment => fragment.x0 > x0 - 2 && fragment.x1 < x1 + 2)).length >= (long.length - 1) * 0.6;
  const x = [...isOpen(from, grid.left, line => line.from, from) ? [from] : [], ...grid.x, ...isOpen(grid.right, to, line => line.to, to) ? [to] : []];
  if (x.length === grid.x.length) return grid;
  const outer = x.filter(at => !grid.x.includes(at)).map(at => ({ at, from: grid.bottom, to: grid.top }));
  return { ...grid, x, left: x[0]!, right: x.at(-1)!, down: [...grid.down, ...outer] };
}

/** Turned text in a merged cell is the value of each row that the cell covers. The numbers beside a drawing are its dimensions. */
function fillTurned(bands: Band[], columns: Span[], turned: Turned[]): void {
  for (const [column, { x0, x1 }] of columns.entries()) {
    const own = turned.filter(({ at, upright, h }) => upright && at > x0 && at < x1 && h < x1 - x0);
    if (!own.length) continue;
    for (let from = 0; from < bands.length;) {
      let to = from + 1;
      while (to < bands.length && bands[to]!.open[column]) to += 1;
      const run = bands.slice(from, to), top = run[0]!.top, bottom = run.at(-1)!.bottom;
      const text = own.filter(name => name.top < top + 2 && name.bottom > bottom - 2);
      if (text.some(name => /\p{L}{3}/u.test(name.text)) && run.every(({ cells }) => !cells[column]!.length) && run.some(({ cells }) => values(cells.map(joinText)) > 0)) {
        text.sort((a, b) => (Math.abs(a.at - b.at) > a.h * 0.5 ? a.at - b.at : a.bottom - b.bottom) * (a.falls ? -1 : 1));
        const cell = text.map((name, line): Fragment => ({ order: name.order, text: name.text, x0: x0 + 1, x1: x1 - 1, y: (top + bottom) / 2 - line * name.h * 1.2, h: name.h, font: 'turned' }));
        for (const band of run) if (band.cells.some(list => list.length)) band.cells[column] = centredIn(cell, band.top, band.bottom);
      }
      from = to;
    }
  }
}

/** The label of three columns can be as narrow as the column in the middle. It stands alone in the middle between two borders, and there are other borders `between` them in the rows below. */
function isCentred(segment: Segment, line: Line, borders: number[], between: number[], ends: number[]): boolean {
  const from = borders.findLast(x => x <= segment.x0 + 2), to = borders.find(x => x >= segment.x1 - 2);
  return from !== undefined && to !== undefined && between.some(x => x > from + 4 && x < to - 4) && Math.abs(segment.x0 + segment.x1 - from - to) < (to - from) * 0.1
    && !line.segments.some(other => other !== segment && other.x0 < to && other.x1 > from) && ![from, to].every(x => ends.some(end => Math.abs(end - x) <= 4));
}

function gridBlock(drawnGrid: Grid, fragments: Fragment[], firstBand: number, across: Rule[], turned: Turned[]): Block | null {
  let grid = withOpenSides(drawnGrid, fragments);
  const inside = fragments.filter(fragment => {
    const x0 = Math.max(fragment.x0, grid.left), x1 = Math.min(fragment.x1, grid.right), x = (x0 + x1) / 2;
    // A mark beside the table can touch its side.
    if (x1 - x0 < fragment.h * 0.6 && x1 - x0 < (fragment.x1 - fragment.x0) * 0.4) return false;
    return x > grid.left - 2 && x < grid.right + 2 && fragment.x0 < grid.right && fragment.x1 > grid.left && middle(fragment) < grid.top + 1 && middle(fragment) > grid.bottom - 1;
  });
  if (inside.length < 2) return null;
  const extra = undrawnBorders(grid, inside);
  if (extra.length) grid = { ...grid, x: [...grid.x, ...extra.map(border => border.at)].sort((a, b) => a - b), down: [...grid.down, ...extra.map(({ at, top }) => ({ at, from: grid.bottom, to: top }))] };
  const goOn = namesOnly(grid, inside);
  if (goOn.length) grid = { ...grid, down: [...grid.down, ...goOn] };
  const width = grid.right - grid.left;
  // Lines at almost the same height are one border.
  const levels: { y: number; lines: Rule[] }[] = [];
  for (const line of grid.across) {
    const level = levels.at(-1);
    if (level && level.y - line.at <= 3) level.lines.push(line); else levels.push({ y: line.at, lines: [line] });
  }
  const covered = levels.map(level => {
    let sum = 0, end = -Infinity;
    for (const line of [...level.lines].sort((a, b) => a.from - b.from)) { sum += Math.max(0, line.to - Math.max(end, line.from)); end = Math.max(end, line.to); }
    return sum;
  });
  // The box of a title can touch the side of a table. The borders of the rows then have the length of the table only.
  const usual = levels.length >= 4 ? percentile(covered, 0.5) : width;
  // A short border that goes from one side of a column to the other divides the rows beside a merged cell.
  // In the names of the columns, such a border stands under the label of a group.
  // A value in a merged cell stands beside the border that divides the other cells of its first row.
  const firstValue = inside.reduce((most, fragment) => VALUE.test(fragment.text) ? Math.max(most, fragment.y + fragment.h * 1.2) : most, -Infinity);
  const atColumn = (x: number): boolean => grid.x.some(edge => Math.abs(edge - x) <= 3);
  // The shade of a cell can end under its text. Such an edge has no text of its row under it.
  const isEdge = ({ lines, y }: { y: number; lines: Rule[] }, index: number): boolean => {
    const under = levels.slice(index + 1).find(level => level.lines.some(({ from, to }) => lines.some(line => from < line.to - 3 && to > line.from + 3)))?.y ?? grid.bottom;
    return !inside.some(fragment => middle(fragment) < y && middle(fragment) > under && lines.some(({ from, to }) => fragment.x0 > from - 2 && fragment.x0 < to));
  };
  const wide = levels.filter((level, index) => covered[index]! >= Math.min(width * 0.5, Math.max(usual * 0.95, width * 0.3)) || (level.y < firstValue && covered[index]! >= width * 0.2 && level.lines.every(line => atColumn(line.from) && atColumn(line.to)) && !isEdge(level, index)));
  const wideAt = new Set(wide.map(level => Math.round(level.y)));
  const dividers = across.filter(line => line.from > grid.left - 3 && line.to < grid.right + 3 && line.to - line.from >= width * 0.25 && !wideAt.has(Math.round(line.at))).map(line => line.at).sort((a, b) => b - a);
  const borders = [grid.top + 1, ...wide.map(level => level.y).filter(y => y < grid.top - 3 && y > grid.bottom + 3), grid.bottom - 1];
  const columns: Span[] = grid.x.slice(1).map((x1, index) => ({ x0: grid.x[index]!, x1 }));
  // A label over all columns of a list is its title. Lists that stand side by side have an empty column between them.
  const ends = [grid.left, grid.right, ...columns.flatMap(({ x0, x1 }) => inside.some(fragment => fragment.x0 > x0 - 2 && fragment.x1 < x1 + 2) ? [] : [x0, x1])];
  const rows: Row[] = [];
  const linesAt = grid.x.map(x => grid.down.filter(line => Math.abs(line.at - x) <= 4));
  const bands: Band[] = [];
  let counted = false;
  for (let band = 0; band + 1 < borders.length; band++) {
    const top = borders[band]!, bottom = borders[band + 1]!, centre = (top + bottom) / 2;
    const cells: Fragment[][] = columns.map(() => []);
    const spans = new Map<number, number>();
    const drawnAt = (y: number): number[] => grid.x.filter((_, index) => linesAt[index]!.some(line => covers(line, y)));
    let drawn = drawnAt(centre);
    const whole = inside.filter(fragment => middle(fragment) < top && middle(fragment) >= bottom);
    // The label of a group can fill more than half of the band. The names below it have the most borders.
    if (band < 4 && !counted) for (const line of groupLines(whole)) { const here = drawnAt(middle(line.fragments[0]!)); if (here.length > drawn.length) drawn = here; }
    const groups: { fragments: Fragment[]; from: number; to: number }[] = [];
    // A border can start under the label of a group of columns, in the middle of the band.
    if (band < 4 && !counted) {
      for (const line of groupLines(whole)) {
        const here = drawnAt(middle(line.fragments[0]!));
        if (here.length >= drawn.length) continue;
        for (const segment of line.segments) {
          const from = here.findLast(x => x <= segment.x0 + 2), to = here.find(x => x >= segment.x1 - 2);
          if (from === undefined || to === undefined) continue;
          if (!drawn.some(x => segment.x0 < x - 1 && segment.x1 > x + 1) && !isCentred(segment, line, here, drawn, ends)) continue;
          groups.push({ fragments: line.fragments.filter(fragment => fragment.x0 >= segment.x0 && fragment.x1 <= segment.x1), from: columns.findIndex(span => span.x0 >= from - 1), to: columns.findLastIndex(span => span.x1 <= to + 4) });
        }
      }
    }
    const grouped = new Set(groups.flatMap(group => group.fragments));
    const pieces = whole.filter(fragment => !grouped.has(fragment)).flatMap(fragment => cutAt(fragment, drawn.slice(1, -1)));
    const missing = grid.x.filter(x => !drawn.includes(x));
    const over = new Set<Fragment>();
    // A label over the first columns without a border at its side is the title of the list, if the other labels of the band have a box.
    const isOpen = band === 0 && drawn.length >= 2 && drawn[0]! > grid.left + 1;
    if (missing.length) {
      for (const line of groupLines(pieces)) {
        for (const segment of line.segments) {
          const label = band < 4 && !counted && isCentred(segment, line, drawn, missing, ends);
          if (!(label || missing.some(x => segment.x0 < x - 1 && segment.x1 > x + 1)) || drawn.some(x => segment.x0 < x - 2 && segment.x1 > x + 2)) continue;
          for (const fragment of line.fragments) if (fragment.x0 >= segment.x0 && fragment.x1 <= segment.x1) over.add(fragment);
        }
      }
      // All lines of such a name belong to the merged cell, if each of them is one piece of text.
      if (band < 4 && !counted && over.size) for (const [index, x0] of drawn.entries()) {
        const x1 = drawn[index + 1] ?? grid.right, lines = groupLines(pieces.filter(fragment => fragment.x0 > x0 - 2 && fragment.x1 < x1 + 2));
        if (lines.every(line => line.segments.length === 1) && lines.some(line => line.fragments.some(fragment => over.has(fragment)))) for (const line of lines) for (const fragment of line.fragments) over.add(fragment);
      }
    }
    for (const group of groups) for (let column = group.from; column <= group.to; column++) cells[column]!.push(...group.fragments);
    for (const fragment of pieces) {
      const at = (Math.max(fragment.x0, grid.left) + Math.min(fragment.x1, grid.right)) / 2;
      let column = columns.findIndex(span => at < span.x1);
      if (column < 0) column = columns.length - 1;
      // Text over a missing border belongs to a merged cell, and goes to its first column.
      const from = Math.max(grid.left, ...drawn.filter(x => x <= at));
      const start = columns.findIndex(span => span.x0 >= from - 1);
      if (isOpen && at < drawn[0]! && fragment.x1 < drawn[0]! && columns.filter(span => span.x1 <= drawn[0]! + 1).length > 1) continue;
      const crosses = start >= 0 && start < column && (over.has(fragment) || fragment.x0 < columns[column]!.x0 - fragment.h * 0.3);
      cells[crosses ? start : column]!.push(fragment);
      const to = Math.min(grid.right, ...drawn.filter(x => x > at));
      const end = columns.findLastIndex(span => span.x1 <= to + 4);
      if (start >= 0 && end > start && (crosses || column === start)) spans.set(start, end);
    }
    const open = columns.map(({ x0, x1 }) => band > 0 && !wide.some(level => Math.abs(level.y - top) < 0.01 && level.lines.some(line => covers(line, (x0 + x1) / 2))));
    bands.push({ top, bottom, cells, spans, open });
    counted ||= values(cells.map(joinText)) > 0;
  }
  // A band without text is a gap and not a record, so the text of merged cells is not repeated in it.
  const size = percentile(inside.map(fragment => fragment.h), 0.5);
  // An empty column separates two lists that stand side by side. Each of them has its own gaps.
  const side: number[] = [];
  for (const [column] of columns.entries()) side.push((side.at(-1) ?? 0) + (bands.some(({ cells }) => cells[column]!.length) ? 0 : 1));
  const blank = bands.map(({ cells }) => columns.map((_, column) => !cells.some((list, other) => side[other] === side[column] && list.length)));
  spreadMerged(bands, blank);
  fillTurned(bands, columns, turned);
  for (const [band, { top, bottom, cells, spans, open }] of bands.entries()) {
    if (blank[band]!.every(Boolean)) {
      // A band that is too low for text does not end a merged cell.
      if (band && top - bottom < size) cells.forEach((_, column) => { if (open[column]) cells[column] = bands[band - 1]!.cells[column]!; });
      continue;
    }
    // A cell that is merged down has no border above it. Its text is repeated on each row that it covers.
    const above = bands[band - 1]?.cells;
    const names = band < 4 && !rows.some(row => values(row.cells)) && !values(cells.map(joinText));
    if (above) {
      cells.forEach((list, column) => {
        const from = above[column]!;
        if (!open[column] || !from.length || blank[band]![column]) return;
        if (list.length && names && list[0]!.order !== from[0]!.order) {
          // A name that is merged down over two header rows can have a line in each of them.
          cells[column] = [...from, ...list];
          above[column] = cells[column]!;
          const row = rows.at(-1);
          if (row?.band === firstBand + band - 1) { row.cells[column] = joinText(cells[column]!); row.orders.push(...list.map(fragment => fragment.order)); }
        } else if (!list.length) cells[column] = [{ ...from[0]!, text: joinText(from), x0: Math.min(...from.map(({ x0 }) => x0)), x1: Math.max(...from.map(({ x1 }) => x1)), y: (top + bottom) / 2 }];
      });
    }
    rows.push(...rowsInBand(cells, top, bottom, dividers.filter(y => y < top - 3 && y > bottom + 3)).map(row => ({ ...row, band: firstBand + band, spans })));
  }
  const used = columns.map((_, column) => rows.some(row => row.cells[column]));
  if (used.filter(Boolean).length < 2) return null;
  return { rows, columns, ruled: true, lines: [], top: grid.top, bottom: grid.bottom };
}

// ---------------------------------------------------------------- Columns from gaps

function columnFor(span: Span, columns: Span[]): number {
  let best = 0, bestOverlap = -Infinity;
  columns.forEach((column, index) => {
    const overlap = Math.min(span.x1, column.x1) - Math.max(span.x0, column.x0);
    if (overlap > bestOverlap) { best = index; bestOverlap = overlap; }
  });
  return best;
}

/** The x ranges that hold text. `allowed` spans can cross a gap before it stops being one. */
function occupied(spans: Span[], gutter: number, allowed: number): Span[] {
  const events = spans.flatMap(({ x0, x1 }) => [[x0, 1], [Math.max(x1, x0 + 0.1), -1]] as [number, number][]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const ranges: Span[] = [];
  let depth = 0;
  for (const [x, change] of events) {
    const before = depth;
    depth += change;
    if (before <= allowed && depth > allowed) {
      const last = ranges.at(-1);
      if (last && x - last.x1 < gutter) last.x1 = Infinity; else ranges.push({ x0: x, x1: Infinity });
    } else if (before > allowed && depth <= allowed) ranges.at(-1)!.x1 = x;
  }
  return ranges;
}

/** The second lines of records: under a text of the first line, but in another font than the first lines have there. */
function secondLines(lines: Line[]): Set<Line> {
  const x = Math.min(...lines.map(line => line.fragments[0]!.x0));
  const isMain = (line: Line): boolean => line.segments.length >= 3 && Math.abs(line.fragments[0]!.x0 - x) <= 2 && line.segments.some(({ text }, index) => index > 0 && STRONG.test(text));
  const mains = lines.filter(isMain), fonts = new Map<number, Set<string>>();
  for (const { fragments } of mains) for (const { x0, font } of fragments) for (const at of [Math.round(x0) - 1, Math.round(x0), Math.round(x0) + 1]) fonts.set(at, (fonts.get(at) ?? new Set<string>()).add(font));
  const second = mains.length < 3 ? [] : lines.filter((line, index) => {
    const [first] = line.fragments, usual = fonts.get(Math.round(first!.x0));
    return index > 0 && isMain(lines[index - 1]!) && first!.x0 > x + line.h && Boolean(usual) && !usual!.has(first!.font);
  });
  return new Set(second.length >= 3 && second.length >= mains.length * 0.6 ? second : []);
}

function columnsFromGaps(all: Line[]): Span[] {
  const second = secondLines(all), lines = all.filter(line => !second.has(line));
  const multi = lines.filter(line => line.segments.length >= 2);
  if (!multi.length) return [];
  const typical = percentile(multi.map(line => line.segments.length), 0.9);
  const base = multi.filter(line => line.segments.length >= Math.max(2, Math.ceil(typical * 0.6)));
  const h = percentile(base.map(line => line.h), 0.5);
  const allowed = base.length >= 12 ? Math.max(1, Math.floor(base.length * 0.03)) : 0;
  const coarse = occupied(base.flatMap(line => line.segments), Math.max(3, h * 0.5), 0);
  const tolerant = allowed ? occupied(base.flatMap(line => line.segments), Math.max(3, h * 0.5), allowed) : coarse;
  const columns = tolerant.length > coarse.length ? tolerant : coarse;
  if (base.length < 5) return columns;
  // Tight columns: a narrow gap counts if separate runs of text end and start at it on many lines.
  const pieces = occupied(base.flatMap(line => line.fragments), Math.max(0.6, h * 0.1), allowed);
  const refined: Span[] = [];
  for (const column of columns) {
    const within = pieces.filter(piece => piece.x1 > column.x0 && piece.x0 < column.x1);
    let current: Span | null = null;
    for (const piece of within) {
      if (!current) { current = { ...piece }; continue; }
      const gap = (current.x1 + piece.x0) / 2;
      const both = base.filter(line => {
        const left = line.fragments.some(fragment => fragment.x1 <= gap + 0.5 && fragment.x0 >= current!.x0 - h);
        const right = line.fragments.some(fragment => fragment.x0 >= gap - 0.5 && fragment.x1 <= piece.x1 + h);
        return left && right;
      }).length;
      if (both >= Math.max(5, base.length * 0.4)) { refined.push(current); current = { ...piece }; } else current.x1 = Math.max(current.x1, piece.x1);
    }
    if (current) refined.push(current); else refined.push(column);
  }
  return refined.flatMap(column => splitPrices(column, base, h));
}

/** Prices that end at one place are a column, also if long names go up to them, or run over their place in lines without a price. */
function splitPrices(column: Span, lines: Line[], h: number): Span[] {
  const ends = lines.flatMap(({ fragments }) => {
    const own = fragments.filter(({ x0, x1 }) => x0 >= column.x0 - 1 && x1 <= column.x1 + 1), last = own.at(-1), before = own.at(-2);
    return last && before && VALUE.test(last.text) && STRONG.test(last.text) && /\p{L}{2}/u.test(before.text) && last.x0 - before.x1 > h * 0.1 ? [{ name: own[0]!.x0, ...last }] : [];
  });
  const end = percentile(ends.map(({ x1 }) => x1), 0.5), prices = ends.filter(({ x1 }) => Math.abs(x1 - end) <= 1);
  if (prices.length < Math.max(5, lines.length * 0.4) || prices.length < ends.length * 0.9) return [column];
  const x0 = Math.min(...prices.map(price => price.x0));
  return Math.max(...prices.map(({ name }) => name)) < x0 - h ? [{ x0: column.x0, x1: x0 - h * 0.1 }, { x0, x1: column.x1 }] : [column];
}

/** A single word after a name is not a column if other names run over its place. */
function withoutStrayWords(columns: Span[], lines: Line[]): Span[] {
  const kept: Span[] = [];
  const several = lines.filter(({ segments }) => segments.length >= 2), single = lines.filter(({ segments }) => segments.length === 1).map(({ segments }) => segments[0]!);
  for (const column of columns) {
    const before = kept.at(-1), own = several.map(({ fragments }) => fragments.filter(({ x0, x1 }) => (x0 + x1) / 2 > column.x0 && (x0 + x1) / 2 < column.x1)).filter(list => list.length);
    const over = before ? single.filter(({ x0, x1 }) => x0 >= before.x0 - 1 && x0 < before.x1 && x1 > column.x0 + 1).length : 0;
    if (before && own.length === 1 && over >= 2 && !/\d/.test(joinText(own[0]!)) && several.some(line => line.fragments.includes(own[0]![0]!) && values(line.segments.map(({ text }) => text)) > 0)) before.x1 = column.x1;
    else kept.push({ ...column });
  }
  return kept;
}

/** A name can stand beside its values and not over them. A column with only a name takes the column next to it that has no name. */
function findColumns(lines: Line[]): Span[] {
  const columns = withoutStrayWords(columnsFromGaps(lines), lines);
  const first = lines.findIndex(line => values(line.segments.map(segment => segment.text)) > 0);
  if (first < 1 || first > 4 || columns.length < 3) return columns;
  const textsAt = ({ x0, x1 }: Span): string[] => lines.slice(first).flatMap(line => {
    const own = line.fragments.filter(fragment => (fragment.x0 + fragment.x1) / 2 > x0 && (fragment.x0 + fragment.x1) / 2 < x1);
    return own.length ? [joinText(own)] : [];
  });
  // Currency signs that stand apart from their amounts belong to the column of the amounts.
  for (let index = columns.length - 2; index >= 0; index--) {
    const texts = textsAt(columns[index]!), next = columns[index + 1]!;
    if (texts.length < 3 || !texts.every(text => CURRENCY.test(text)) || next.x0 - columns[index]!.x1 > lines[first]!.h * 3) continue;
    const names = [columns[index]!, next].filter(({ x0, x1 }) => lines.slice(0, first).some(({ segments }) => segments.some(segment => columnFor(segment, columns) === columns.findIndex(column => column.x0 === x0 && column.x1 === x1))));
    if (names.length < 2) columns.splice(index, 2, { x0: columns[index]!.x0, x1: next.x1 });
  }
  const named = columns.map(() => false), used = columns.map(() => false);
  lines.forEach((line, index) => { if (line.segments.length >= 2) for (const segment of line.segments) (index < first ? named : used)[columnFor(segment, columns)] = true; });
  // The unit after a price, such as "p/m", has no name of its own.
  const isUnit = (column: number): boolean => {
    if (named[column] || !named[column - 1] || named.filter(Boolean).length < 3 || columns[column]!.x0 - columns[column - 1]!.x1 > lines[first]!.h) return false;
    const units = textsAt(columns[column]!), prices = textsAt(columns[column - 1]!);
    return units.length >= 3 && units.every(text => text.length <= 10 && /^\/|\p{L}/u.test(text) && !/\d/.test(text)) && new Set(units).size <= Math.max(2, units.length * 0.3) && prices.filter(text => STRONG.test(text)).length >= units.length * 0.8;
  };
  const joined: Span[] = [];
  for (let index = 0; index < columns.length; index++) {
    const next = index + 1;
    if (next < columns.length && isUnit(next)) {
      joined.push({ x0: columns[index]!.x0, x1: columns[next]!.x1 });
      index += 1;
    } else if (next < columns.length && ((named[index] && !used[index] && !named[next] && used[next]) || (!named[index] && used[index] && named[next] && !used[next]))) {
      joined.push({ x0: columns[index]!.x0, x1: columns[next]!.x1 });
      index += 1;
    } else joined.push(columns[index]!);
  }
  return joined;
}

function findRegions(lines: Line[]): { start: number; end: number }[] {
  const regions = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.segments.length < 2) { i += 1; continue; }
    let end = i, singles = 0;
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j - 1]!.y - lines[j]!.y > Math.max(lines[end]!.h, lines[j]!.h) * 3) break;
      if (lines[j]!.segments.length >= 2) { end = j; singles = 0; continue; }
      if (++singles > 2) break;
    }
    regions.push({ start: i, end });
    i = end + 1;
  }
  return regions;
}

const headerKey = (cells: string[]): string => cells.filter(Boolean).join('\u0000');
/** The lines with no more than one text in each column. A currency sign and its amount are one text. */
const aligned = (lines: Line[], columns: Span[]): number => lines.filter(({ segments }) => {
  const at = segments.map(segment => columnFor(segment, columns));
  return at.every((column, index) => column !== at[index + 1] || CURRENCY.test(segments[index]!.text)) && at.every((column, index) => !index || column >= at[index - 1]!);
}).length;

function looksLikeTable(lines: Line[], columns: Span[], header?: string): boolean {
  const second = secondLines(lines), multi = lines.filter(line => line.segments.length >= 2 && !second.has(line));
  // A last page can hold one row under the header of the page before it.
  const continues = header && multi.length > 1 && headerKey(multi[0]!.segments.map(segment => segment.text)) === header;
  if (multi.length < (continues ? 2 : MIN_TABLE_LINES) || columns.length < 2) return false;
  const segments = multi.flatMap(line => line.segments);
  const meanChars = segments.reduce((sum, segment) => sum + segment.text.length, 0) / segments.length;
  if (meanChars > MAX_MEAN_CELL_CHARS) return false;
  if (aligned(multi, columns) / multi.length >= 0.7) return true;
  // The words of a scanned name stand far apart. The other columns then hold one text in each line, and one of them is an amount.
  const named = multi.filter(({ segments }) => {
    const parts = columns.map((): Segment[] => []);
    for (const segment of segments) parts[columnFor(segment, columns)]!.push(segment);
    return parts.filter(part => part.length).length >= 2 && parts.filter(part => part.length > 1).length === 1 && parts.every(part => part.length < 2 || !values(part.map(({ text }) => text)))
      && parts.some(part => part.length === 1 && STRONG.test(part[0]!.text));
  }).length;
  return columns.length <= 6 && (aligned(multi, columns) + named) / multi.length >= 0.9;
}

/**
 * The titles of the parts of a list. A title has a font that no full row has in that column, and it
 * is not closer to the row above it than to the row below it. The second line of a cell can have
 * another font too, but it is closer to its own row, or most rows have one.
 */
function sectionTitles(rows: Row[], pending: Row[], isAnchor: (row: Row) => boolean): Set<Row> {
  const anchors = rows.filter(isAnchor);
  const fontsOf = (list: Row[]): Set<string> => new Set(list.flatMap(row => row.cells.flatMap((cell, column) => cell ? [`${column} ${row.fonts?.[column]}`] : [])));
  // Under the first record, a row of two texts without a value is a title with a second text at the other side of the list.
  const first = rows.findIndex(row => isAnchor(row) && values(row.cells) > 0), used = fontsOf(anchors), usedBelow = first < 0 ? used : fontsOf(anchors.filter(row => values(row.cells) || filled(row.cells) > 2));
  const below = new Set(first < 0 ? [] : rows.slice(first));
  const pitch = percentile(anchors.slice(1).map((row, index) => anchors[index]!.bottom - row.top), 0.5);
  const other = new Set(pending.filter(row => row.fonts && values(row.cells) < filled(row.cells) && row.cells.every((cell, column) => !cell || !(below.has(row) ? usedBelow : used).has(`${column} ${row.fonts![column]}`))));
  const titles: Row[] = [];
  for (let start = 0; start < rows.length; start++) {
    if (!other.has(rows[start]!)) continue;
    let end = start;
    while (other.has(rows[end + 1]!)) end += 1;
    const above = rows.slice(0, start).findLast(isAnchor), next = rows.slice(end + 1).find(isAnchor);
    if (!above || above.bottom - rows[start]!.top >= (next ? rows[end]!.bottom - next.top : pitch) * 0.9) titles.push(...rows.slice(start, end + 1));
    start = end;
  }
  return new Set(titles.length <= anchors.length * 0.7 ? titles : []);
}

/** A record of two lines can have its code in the first line and its price in the second one, if most records of the list have both in one line. */
function joinUnpriced(rows: Row[], divided: (a: number, b: number) => boolean): Row[] {
  const width = rows[0]?.cells.length ?? 0, isFull = ({ cells }: Row): boolean => Boolean(cells[0]) && values([cells[width - 1]!]) > 0;
  const full = rows.filter(isFull), fonts = new Set(full.map(row => row.fonts?.[0]));
  if (width < 3 || full.length < 4 || full.length < rows.length * 0.6) return rows;
  const joined: Row[] = [];
  for (const row of rows) {
    const above = joined.at(-1);
    if (above && !row.cells[0] && values([row.cells[width - 1]!]) && above.cells[0] && !above.cells[width - 1] && filled(above.cells) > 1 && !values(above.cells) && fonts.has(above.fonts?.[0])
      && above.bottom - row.top <= row.h * 1.6 && !divided(above.bottom, row.top) && row.cells.every((cell, column) => !cell || column === width - 1 || above.cells[column])) {
      joined[joined.length - 1] = { ...row, top: above.top, cells: row.cells.map((cell, column) => [above.cells[column], cell].filter(Boolean).join(' ')), orders: [...above.orders, ...row.orders] };
    } else joined.push(row);
  }
  return joined;
}

/**
 * Each record of a list can have a second line in another font, for example the kind of a wine and
 * its price for a litre. If most rows with an amount have such a line close under them, it is the rest of the row.
 */
function joinSecondLines(rows: Row[], divided: (a: number, b: number) => boolean): Row[] {
  const isMain = (row: Row): boolean => filled(row.cells) >= 2 && Boolean(row.cells[0]) && row.cells.some((cell, column) => column > 0 && (VALUE.test(cell) || STRONG.test(cell)) && !/^\(/.test(cell));
  const used = new Set<string>();
  for (const row of rows) if (isMain(row)) row.cells.forEach((cell, column) => { if (cell) used.add(`${column} ${row.fonts?.[column]}`); });
  const isOther = (row: Row): boolean => Boolean(row.fonts) && row.cells.every((cell, column) => !cell || !used.has(`${column} ${row.fonts![column]}`)) && !row.cells.some(cell => VALUE.test(cell));
  // The lines that follow each full row closely.
  const rest = new Map<number, number>();
  let mains = 0;
  rows.forEach((row, index) => {
    if (!isMain(row) || isOther(row)) return;
    mains += 1;
    let end = index;
    while (end - index < 3 && rows[end + 1] && isOther(rows[end + 1]!) && rows[end]!.bottom - rows[end + 1]!.top <= rows[end]!.h * 1.4 && !divided(rows[end]!.bottom, rows[end + 1]!.top)
      && rows[end + 1]!.cells.every((cell, column) => !cell || row.cells[column])) end += 1;
    const below = rows[end + 1];
    if (end > index && (!below || rows[index]!.bottom - rows[index + 1]!.top <= (rows[end]!.bottom - below.top) * 1.1)) rest.set(index, end);
  });
  if (rest.size < 3 || rest.size < mains * 0.5) return rows;
  const joined: Row[] = [];
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!, end = rest.get(index) ?? index;
    const lines = rows.slice(index + 1, end + 1).map(line => line.narrow ? { ...line, cells: line.cells.map((_, column) => column === line.cells.findIndex(Boolean) ? line.cells.filter(Boolean).join(' ') : '') } : line);
    joined.push(end > index ? { ...row, bottom: rows[end]!.bottom, cells: row.cells.map((cell, column) => [cell, ...lines.map(line => line.cells[column])].filter(Boolean).join(' ')), orders: [...row.orders, ...lines.flatMap(line => line.orders)] } : row);
    index = end;
  }
  return joined;
}

// A wrapped cell shows up as its own line holding only that cell. It belongs to the nearest
// full row, but only if that row already has text in the same column. Header rows spread
// across lines keep their separate lines because their cells land in empty columns.
function joinWrappedLines(rows: Row[], columnCount: number, divided: (a: number, b: number) => boolean = () => false): Row[] {
  const merged = new Set<Row>();
  const count = new Map(rows.map(row => [row, filled(row.cells)]));
  const place = new Map(rows.map((row, index) => [row, index]));
  // The first column can hold only marks.
  const several = rows.filter(row => count.get(row)! >= 2);
  const lead = several.filter(row => values(row.cells)).length < 2 ? 0 : Math.max(0, Array.from({ length: columnCount }, (_, column) => column).findIndex(column => several.filter(row => row.cells[column]).length >= several.length * 0.5));
  const maxFilled = Math.max(1, Math.floor(columnCount / 3));
  // A line with the end of a number from the line above is no row of its own.
  const isRest = (row: Row): boolean => {
    const above = rows[place.get(row)! - 1];
    return above !== undefined && count.get(row)! <= maxFilled && row.cells.some((cell, column) => goesOnBelow(above.cells[column]!, cell)) && row.cells.every((cell, column) => !cell || above.cells[column]);
  };
  const isAnchor = (row: Row): boolean => count.get(row)! >= 2 && Boolean(row.cells[0] || row.cells[lead]) && !isRest(row);
  const distance = (row: Row, anchor: Row): number => row.top > anchor.top ? row.top - anchor.top : anchor.bottom - row.top;
  const pending = rows.filter(row => !isAnchor(row) && count.get(row)! <= maxFilled);
  const firstData = rows.findIndex(row => count.get(row)! >= 2 && values(row.cells) > 0);
  // A line over the first name of a header, or larger text over any name, is a title and not a part of the name.
  const isTitle = (row: Row, anchor: Row): boolean => row.top > anchor.top && place.get(anchor)! < firstData && ((count.get(row) === 1 && Boolean(row.cells[0])) || row.h >= anchor.h * LARGER);
  const sections = sectionTitles(rows, pending, isAnchor);
  // If the rows stand as close together as the lines of a name, a new line starts only where the next word does not fit.
  const steps = rows.slice(1).flatMap((row, index) => isAnchor(row) && isAnchor(rows[index]!) ? [rows[index]!.bottom - row.top] : []);
  const sides = Array.from({ length: columnCount }, (_, column) => Math.max(...rows.map(row => row.ends?.[column] ?? -Infinity)));
  const isApart = (upper: Row, lower: Row, gap: number): boolean => steps.filter(step => Math.abs(step - gap) <= gap * 0.05).length >= Math.max(3, steps.length * 0.5) && lower.cells.some((cell, column) => {
    const end = upper.ends?.[column];
    return Boolean(cell) && (end !== undefined && end + (cell.split(' ')[0]!.length + 1) * lower.h * 0.7 < sides[column]!);
  });
  // A line between two rows belongs to the row below it if that one starts in the middle of a text.
  const goesOn = (anchor: Row, row: Row, more: number): boolean => row.top > anchor.top && more < row.h * 0.1 && row.cells.some((cell, column) => /^[\p{Lu}\d]/u.test(cell) && /^[(\p{Ll}]/u.test(anchor.cells[column]!));
  for (let pass = 0; pass < 3; pass++) {
    for (const row of [...pending]) {
      if (sections.has(row)) continue;
      let nearest: Row | null = null;
      const at = place.get(row)!;
      for (const anchor of rows.slice(Math.max(0, at - 6), at + 7)) {
        if (merged.has(anchor) || !isAnchor(anchor) || divided(row.top, anchor.top) || isTitle(row, anchor)) continue;
        const gap = distance(row, anchor);
        if (gap > 0 && gap <= row.h * 1.6 && (!nearest || gap < distance(row, nearest) || goesOn(anchor, row, gap - distance(row, nearest))) && !(row.top > anchor.top ? !goesOn(anchor, row, 0) && isApart(row, { ...anchor, cells: anchor.cells.map((cell, column) => row.cells[column] ? cell : '') }, gap) : isApart(anchor, row, gap))) nearest = anchor;
      }
      if (!nearest || !row.cells.every((cell, index) => !cell || nearest!.cells[index])) continue;
      const target = nearest;
      row.cells.forEach((cell, index) => {
        if (cell) target.cells[index] = row.top > target.top ? `${cell} ${target.cells[index]}` : `${target.cells[index]}${goesOnBelow(target.cells[index]!, cell) ? '' : ' '}${cell}`;
      });
      target.top = Math.max(target.top, row.top);
      if (row.top < target.bottom) target.ends = target.ends?.map((end, column) => row.ends?.[column] ?? end);
      target.bottom = Math.min(target.bottom, row.top);
      target.orders.push(...row.orders);
      merged.add(row);
      pending.splice(pending.indexOf(row), 1);
    }
  }
  return rows.filter(row => !merged.has(row));
}

// Vertically centered cells with two lines print one line above and one line below the cells
// with one line. Lines that are closer than their own height cannot be separate rows.
function joinCenteredLines(rows: Row[]): Row[] {
  const joined: Row[] = [];
  for (let i = 0; i < rows.length; i++) {
    const [above, middle, below] = rows.slice(i, i + 3);
    const centered = below && above!.top - middle!.top < middle!.h && middle!.top - below.top < middle!.h
      && above!.cells.every((cell, index) => Boolean(cell) === Boolean(below.cells[index]) && !(cell && middle!.cells[index]));
    if (!centered) { joined.push(above!); continue; }
    const cells = middle!.cells.map((cell, index) => cell || [above!.cells[index], below.cells[index]].filter(Boolean).join(' '));
    joined.push({ ...middle!, top: above!.top, bottom: below.top, cells, orders: [...above!.orders, ...middle!.orders, ...below.orders] });
    i += 2;
  }
  return joined;
}

function lineRow(line: Line, columns: Span[]): Row {
  const parts: Fragment[][] = columns.map(() => []);
  // One piece of text that starts in the first column is one cell, also if its words stand over more than one column.
  if (line.segments.length === 1 && (line.fragments.length > 1 || line.segments[0]!.x0 <= columns[0]!.x0 + 1) && line.segments[0]!.x0 < columns[0]!.x1 && !line.fragments.some(({ text }) => STRONG.test(text))) parts[0] = line.fragments;
  else for (const fragment of line.fragments) {
    const at = columnFor(fragment, columns), column = columns[at]!, next = columns[at + 1];
    // An amount and its unit can be one piece of text that covers two columns.
    if (next && fragment.x1 > next.x0 + fragment.h * 0.3 && !line.fragments.some(other => other !== fragment && columnFor(other, columns) === at + 1)) {
      const pieces = cutAt(fragment, [(column.x1 + next.x0) / 2]);
      if (pieces.length === 2 && VALUE.test(pieces[0]!.text) && /^\p{L}{1,3}\.?$/u.test(pieces[1]!.text)) { parts[at]!.push(pieces[0]!); parts[at + 1]!.push(pieces[1]!); continue; }
    }
    // The first text of a row can run over the next columns.
    const start = columns.findIndex(({ x0, x1 }) => x1 - x0 > fragment.h * 1.5 && Math.abs(fragment.x0 - x0) <= fragment.h * 0.5 && fragment.x1 > x1);
    const free = start >= 0 && start < at && line.fragments.some(other => other !== fragment && VALUE.test(other.text)) && !line.fragments.some(other => other !== fragment && other.x1 > columns[start]!.x0 && other.x0 < column.x1);
    parts[free ? start : at]!.push(fragment);
  }
  return { cells: parts.map(joinText), top: line.y, bottom: line.y, h: line.h, orders: line.fragments.map(fragment => fragment.order), fonts: parts.map(part => part[0]?.font), ends: parts.map(part => part.at(-1)?.x1), narrow: line.segments.every((segment, index) => !index || segment.x0 - line.segments[index - 1]!.x1 < line.h * 1.6) && !line.segments.some(({ text }) => /\d/.test(text)) };
}

/** More lines across a page than this are a drawing. */
const MOST_RECORDS = 1000;

/** The records of a list that has a line across the page between every two records, and records of several lines. */
function recordsBetween(lines: Line[], columns: Span[], cuts: Rule[]): Row[] | null {
  const x0 = columns[0]!.x0, x1 = columns.at(-1)!.x1, top = lines[0]!.y + lines[0]!.h, bottom = lines.at(-1)!.y - lines.at(-1)!.h;
  const across = [...new Set(cuts.filter(cut => Math.min(cut.to, x1) - Math.max(cut.from, x0) >= (x1 - x0) * 0.8 && cut.at < top && cut.at > bottom).map(cut => cut.at))].sort((a, b) => b - a);
  if (across.length < 4 || across.length > MOST_RECORDS) return null;
  const edges = [Infinity, ...across, -Infinity];
  const groups = edges.slice(1).map((edge, index) => lines.filter(line => line.y < edges[index]! && line.y >= edge).map(line => lineRow(line, columns))).filter(group => group.length);
  const most = Math.max(...groups.flat().map(row => filled(row.cells)));
  const full = (row: Row): boolean => filled(row.cells) >= Math.max(3, most * 0.6);
  // One full line in each part, and other lines that hold the rest of its cells.
  const records = groups.filter(group => group.filter(full).length === 1);
  if (records.length < groups.length * 0.8 || records.length < 3 || !records.some(group => group.length >= 3)) return null;
  return groups.flatMap(group => {
    if (group.filter(full).length !== 1) return group;
    const main = group.find(full)!;
    // A line over the record, in a cell that the record fills, is a title. Larger text over it is one too.
    // Smaller text over a name is a note.
    const isNote = (row: Row): boolean => filled(row.cells) === 1 && row.h * LARGER <= main.h && !group.some(({ cells }) => values(cells));
    const titles = group.slice(0, group.indexOf(main)).filter(row => (filled(row.cells) === 1 && row.cells[0]) || row.h >= main.h * LARGER || isNote(row));
    const own = group.filter(row => !titles.includes(row));
    const cells = columns.map((_, column) => own.map(row => row.cells[column]).filter(Boolean).join(' '));
    return [...titles, { ...main, cells, top: own[0]!.top, bottom: own.at(-1)!.bottom, orders: own.flatMap(row => row.orders) }];
  });
}

/** Lines of text in columns, without borders around the cells. */
function openBlock(lines: Line[], columns: Span[], cuts: Rule[]): Block {
  const divided = (a: number, b: number): boolean => cuts.some(cut => cut.at > Math.min(a, b) && cut.at < Math.max(a, b));
  const rows = recordsBetween(lines, columns, cuts) ?? joinWrappedLines(joinSecondLines(joinUnpriced(joinCenteredLines(lines.map(line => lineRow(line, columns))), divided), divided), columns.length, divided);
  return { rows, columns, ruled: false, lines, top: lines[0]!.y + lines[0]!.h, bottom: lines.at(-1)!.y };
}

// ---------------------------------------------------------------- Parts of a table that stand apart

/** Two amounts in one piece of text, such as "1 349.98", are cut where a border goes between them. */
const amountsAt = (fragment: Fragment, borders: number[]): Fragment[] => /\d \d/.test(fragment.text) && VALUE.test(fragment.text) ? cutAt(fragment, borders) : [fragment];

/** The borders of a header that go between the texts of a list below it. */
function bordersOver(head: Block, lines: Line[], all: Line[]): number[] {
  const x0 = head.columns[0]!.x0 - 6, x1 = head.columns.at(-1)!.x1 + 6;
  if (lines.some(line => line.segments[0]!.x0 < x0 || line.segments.at(-1)!.x1 > x1)) return [];
  const crosses = (fragment: Fragment, x: number): boolean => fragment.x0 < x - 2 && fragment.x1 > x + 2 && amountsAt(fragment, [x]).length === 1;
  return head.columns.slice(1).map(column => column.x0).filter((x, index) => {
    const over = lines.filter(line => line.fragments.some(fragment => crosses(fragment, x)));
    if (over.length <= lines.length * 0.05) return true;
    // Long names can run over the next column where that column is empty. Its own texts all start at one place.
    const from = head.columns[index]!.x0, to = head.columns[index + 1]!.x1;
    const isOwn = ({ x0 }: Span): boolean => x0 > x - 2 && x0 < to;
    const starts = all.filter(line => line.segments.length >= 2).flatMap(line => line.segments.filter(isOwn)).map(({ x0 }) => x0).sort((a, b) => a - b);
    return starts.length >= 3 && starts.at(-1)! - starts[0]! <= 3 && over.every(line => line.segments.every(segment => !isOwn(segment) && (segment.x0 > x || segment.x1 < x || (segment.x0 >= from - 2 && segment.x1 < to))));
  });
}

/** Moves the ends of the texts that run over a border to the left of it. The texts then stand in the column where they start. */
function withoutOverrun(line: Line, borders: number[]): Line {
  let { fragments, segments } = line;
  for (const x of borders) for (const segment of segments) {
    const own = fragments.filter(({ x0, x1 }) => x0 >= segment.x0 && x1 <= segment.x1);
    if (segment.x0 > x - line.h * 2 || segment.x1 <= x || !own.some(({ x0, x1 }) => x0 < x - 2 && x1 > x + 2)) continue;
    const gaps = own.map(({ x0 }, index) => index ? Math.max(0, x0 - own[index - 1]!.x1) : 0), space = x - 1 - segment.x0 - gaps.reduce((sum, gap) => sum + gap, 0);
    const share = space / own.reduce((sum, { x0, x1 }) => sum + x1 - x0, 0);
    if (share <= 0 || share >= 1) continue;
    let at = segment.x0;
    const moved = new Map(own.map((fragment, index) => { const x0 = at + gaps[index]!; at = x0 + (fragment.x1 - fragment.x0) * share; return [fragment, { ...fragment, x0, x1: at }]; }));
    fragments = fragments.map(fragment => moved.get(fragment) ?? fragment);
    segments = segments.map(other => other === segment ? { ...segment, x1: at } : other);
  }
  return { ...line, fragments, segments };
}

/** Cuts the columns of a list at the borders of its header. Two values can almost touch there. */
function cutColumns(columns: Span[], borders: number[], lines: Line[]): Span[] {
  const cut: Span[] = [];
  for (const column of columns) {
    let rest = column;
    for (const x of borders.filter(border => border > column.x0 && border < column.x1)) {
      const own = lines.flatMap(line => line.fragments).filter(fragment => fragment.x1 > rest.x0 && fragment.x0 < rest.x1);
      const left = own.filter(fragment => fragment.x0 + fragment.x1 < x * 2), right = own.filter(fragment => fragment.x0 + fragment.x1 >= x * 2);
      if (!left.length || !right.length) continue;
      cut.push({ x0: rest.x0, x1: Math.min(x, Math.max(...left.map(fragment => fragment.x1))) });
      rest = { x0: Math.max(x, Math.min(...right.map(fragment => fragment.x0))), x1: rest.x1 };
    }
    cut.push(rest);
  }
  return cut;
}

/** A list without borders under a header with borders. Null if the names do not fit over the columns. */
function underHeader(head: Block, names: Fragment[], borders: number[], lines: Line[], columns: Span[], cuts: Rule[]): Block | null {
  if (borders.length < 2 || !lines.some(line => line.segments.length >= 2)) return null;
  const block = openBlock(lines, columns, cuts);
  const cellOf = (span: Span): number => borders.filter(x => x <= (span.x0 + span.x1) / 2).length;
  const cells: Fragment[][] = columns.map(() => []);
  for (let cell = 0; cell <= borders.length; cell++) {
    const own = columns.flatMap((column, index) => cellOf(column) === cell ? [index] : []);
    // One name over an amount and its unit is the name of the amount.
    const amounts = own.filter(index => block.rows.filter(row => VALUE.test(row.cells[index]!)).length > block.rows.length * 0.5);
    for (const line of groupLines(names.filter(fragment => cellOf(fragment) === cell))) {
      if (!own.length) return null;
      for (const segment of line.segments) {
        const at = line.segments.length === 1 && amounts.length === 1 ? amounts[0]! : own[columnFor(segment, own.map(index => columns[index]!))]!;
        cells[at]!.push(...line.fragments.filter(fragment => fragment.x0 >= segment.x0 && fragment.x1 <= segment.x1));
      }
    }
  }
  const row: Row = { cells: cells.map(joinText), top: head.rows[0]!.top, bottom: head.rows.at(-1)!.bottom, h: head.rows[0]!.h, orders: names.map(fragment => fragment.order) };
  // The columns are as wide as the header draws them.
  const edges = [head.columns[0]!.x0, ...borders, head.columns.at(-1)!.x1];
  const wide = columns.map((column, index) => {
    const cell = cellOf(column);
    return { x0: index && cellOf(columns[index - 1]!) === cell ? column.x0 : edges[cell]!, x1: index + 1 < columns.length && cellOf(columns[index + 1]!) === cell ? column.x1 : edges[cell + 1]! };
  });
  return { ...block, columns: wide, rows: [row, ...block.rows], ruled: true, lines: [], top: head.top };
}

/** The columns of `inner` in terms of `outer`, or null if they do not line up. */
function matchColumns(inner: Block, outer: Block): number[] | null {
  const used = inner.columns.map((_, column) => inner.rows.some(row => row.cells[column]));
  // A drawn cell over more than one column of the other part belongs to the first of them.
  const under = (span: Span): number => inner.ruled && outer.ruled ? outer.columns.findIndex(({ x0, x1 }) => Math.abs(x0 - span.x0) <= 3 && x1 < span.x1 + 3) : -1;
  const map = inner.columns.map((span, column) => !used[column] ? -1 : under(span) >= 0 ? under(span) : columnFor(span, outer.columns));
  let last = -1;
  for (const [column, target] of map.entries()) {
    if (target < 0) continue;
    const a = inner.columns[column]!, b = outer.columns[target]!;
    if (target <= last || Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) <= 0) return null;
    last = target;
  }
  return map;
}

/** A unit in brackets, such as [mm]. */
const UNIT_NAME = /^[[(][^\d()[\]]{1,12}[\])]$/;
/** Two prices in one cell, such as 120/145. */
const TWO_VALUES = /^\d{2,}(?:[.,]\d+)?\s?\/\s?\d{2,}(?:[.,]\d+)?$/;
const isHeader = ([title, ...rest]: Row[]): boolean => {
  if (!title || !rest.length) return false;
  // One title can stand over the names.
  if (filled(title.cells) === 1 && title.band !== undefined && !values(title.cells)) return isHeader(rest);
  return filled(title.cells) >= 2 && !values(title.cells) && !title.cells.some(cell => TWO_VALUES.test(cell)) && rest.some(row => values(row.cells) > 0);
};

function remap(block: Block, map: number[], columns: Span[]): Row[] {
  return block.rows.map(row => {
    const cells = columns.map(() => '');
    row.cells.forEach((cell, column) => { if (cell) cells[map[column]!] = cell; });
    return { ...row, cells };
  });
}

/** Finds the columns of two parts without borders again, from all their lines. */
function restack(block: Block, next: Block, cuts: Rule[]): Block | null {
  const lines = [...block.lines, ...next.lines];
  const columns = findColumns(lines);
  if (columns.length < Math.max(block.columns.length, next.columns.length) || aligned(lines, columns) < lines.length * 0.7) return null;
  const upper = openBlock(block.lines, columns, cuts), lower = openBlock(next.lines, columns, cuts);
  const labels = block.rows.filter(row => row.label).map(row => ({ ...row, cells: columns.map((_, index) => index ? '' : row.cells.find(Boolean) ?? '') }));
  const rows = [...upper.rows, ...labels].sort((a, b) => b.top - a.top);
  return { rows: [...rows, ...lower.rows], columns, ruled: false, lines, top: block.top, bottom: next.bottom };
}

/** A line over the last columns only is the first line of their names. It is cut at the columns, or null if it is another text. */
function nameLine(line: Line, columns: Span[]): Line | null {
  const x0 = line.segments[0]!.x0, x1 = line.segments.at(-1)!.x1;
  if (columns.length < 4 || x0 < columns[1]!.x1 || x1 - x0 > (columns.at(-1)!.x1 - columns[0]!.x0) * 0.5 || values([joinText(line.fragments)])) return null;
  const borders = columns.slice(1).map((column, index) => (columns[index]!.x1 + column.x0) / 2);
  const fragments = line.fragments.flatMap(fragment => cutAt(fragment, borders));
  const segments = columns.flatMap((_, column) => {
    const own = fragments.filter(fragment => columnFor(fragment, columns) === column);
    return own.length ? [{ text: joinText(own), x0: Math.min(...own.map(fragment => fragment.x0)), x1: Math.max(...own.map(fragment => fragment.x1)) }] : [];
  });
  return segments.length >= 2 ? { ...line, fragments, segments } : null;
}

/** Joins `next` to `block` if both have the same columns. `titles` are the lines between them. A note in a drawn row of the table is `inside` it. */
function stack(block: Block, part: Block, titles: Line[], cuts: Rule[], inside: (line: Line) => boolean): Block | null {
  // Names in two rows can come again over each part.
  const lead = ({ rows }: Block): Row[] => rows.slice(0, Math.max(0, rows.findIndex(row => values(row.cells))));
  const [names, same] = [lead(block), lead(part)];
  const next = block.ruled && part.ruled && same.length > 1 && same.length === names.length && same.length < part.rows.length && same.every((row, index) => filled(row.cells) > 1 && headerKey(row.cells) === headerKey(names[index]!.cells)) ? { ...part, rows: part.rows.slice(same.length) } : part;
  // A part with other names is another table.
  const rows = block.rows.filter(row => !row.label && filled(row.cells) >= 2);
  // A title of a part can have a second text at the other side of the list. The rows under it have no names of their own.
  const isTitle = next.columns.length >= 5 && filled(next.rows[0]!.cells) < 3 && next.rows.slice(1, 6).every(row => filled(row.cells) < 3 || values(row.cells));
  if (isHeader(next.rows) && !isTitle && (rows.length > 1 || values(rows[0]?.cells ?? []) > 1) && !rows.some(row => headerKey(row.cells) === headerKey(next.rows[0]!.cells))) return null;
  // A drawn header with a name in each column is complete. Loose text above it is a title.
  if (!block.ruled && next.ruled && isHeader(next.rows) && next.rows[0]!.cells.every(Boolean) && !block.rows.some(row => values(row.cells))) return null;
  // Text that stands apart from a drawn table, with paragraphs between them, is not a part of it.
  if (block.ruled !== next.ruled && titles.reduce((sum, line) => sum + (inside(line) ? 0 : joinText(line.fragments).length), 0) > MAX_LABEL_CHARS) return null;
  let joined = !block.ruled && !next.ruled && !block.fixed ? restack(block, next, cuts) : null;
  // The same names come again at other places.
  const again = !block.ruled && !next.ruled && isHeader(next.rows) && next.columns.length === block.columns.length && rows.some(row => row.cells.every((cell, column) => cell === next.rows[0]!.cells[column]));
  if (again && joined?.columns.length !== block.columns.length) {
    // A text under a list is not the title of the list beside it.
    const last = block.rows.at(-1)!, beside = next.rows[0]!.top > last.top && filled(last.cells) === 1;
    joined = { ...block, rows: [...block.rows, ...(beside ? [endOfSection(last, block.columns.length)] : []), ...next.rows.slice(1)], bottom: next.bottom, fixed: true };
  }
  if (!joined) {
    const ruled = block.ruled || next.ruled, lines = ruled ? [] : [...block.lines, ...next.lines];
    const down = matchColumns(next, block);
    // The lines of a small part are read again with the columns of the larger part.
    if (down) joined = { ...block, rows: [...block.rows, ...(ruled ? remap(next, down, block.columns) : openBlock(next.lines, block.columns, cuts).rows)], bottom: next.bottom, ruled, lines };
    else {
      const up = matchColumns(block, next);
      if (up) joined = { ...next, rows: [...remap(block, up, next.columns), ...next.rows], top: block.top, ruled, lines, fixed: block.fixed };
      // The names over a drawn list fit its columns better than the columns of the few lines that they stand in.
      const last = block.lines.at(-1);
      if (joined && last && next.ruled && !block.ruled && block.lines.length <= MOST_ROWS_ABOVE && !block.rows.some(row => row.label) && last.segments.length > filled(block.rows.at(-1)!.cells) && aligned([last], next.columns)) {
        joined.rows = [...openBlock(block.lines, next.columns, cuts).rows, ...next.rows];
      }
    }
  }
  if (!joined) return null;
  const columns = joined.columns;
  const named = joined.ruled ? [] : titles.flatMap(line => { const parts = nameLine(line, columns); return parts ? [{ line, row: lineRow(parts, columns) }] : []; });
  for (const { row } of named) joined.rows.push(row);
  if (named.length) joined.rows.sort((a, b) => b.top - a.top);
  const loose = titles.filter(line => !named.some(item => item.line === line));
  const label = titleRow(loose, columns.length) ?? (loose.length && !loose.every(line => /^[*†‡¹²³]/.test(line.segments[0]!.text)) ? endOfSection({ top: loose[0]!.y, bottom: loose.at(-1)!.y, h: loose[0]!.h }, columns.length) : null);
  if (label) joined.rows.splice(joined.rows.findIndex(row => row.top < label.top + 0.01) < 0 ? joined.rows.length : joined.rows.findIndex(row => row.top < label.top + 0.01), 0, label);
  return joined;
}

/** A blank label. The title above it does not hold for the rows below it. */
const endOfSection = ({ top, bottom, h }: Pick<Row, 'top' | 'bottom' | 'h'>, width: number): Row => ({ cells: Array.from({ length: width }, () => ''), top, bottom, h, label: true, end: true, orders: [] });

function titleRow(lines: Line[], width: number): Row | null {
  if (!lines.length) return null;
  const text = (kept: Line[]): string => kept.map(line => joinText(line.fragments)).join(' ');
  // A sentence is not a title.
  let kept = lines.filter(line => !/^.{50,}[.,;:]$|^.{30,}[a-z]\. [A-Z].{10,}/.test(joinText(line.fragments)));
  if (!kept.length) return null;
  if (text(kept).length > MAX_LABEL_CHARS) {
    const tallest = Math.max(...kept.map(line => line.h));
    kept = kept.filter(line => line.h >= tallest * 0.95);
    if (text(kept).length > MAX_LABEL_CHARS) return null;
  }
  return { cells: Array.from({ length: width }, (_, index) => index ? '' : text(kept)), top: kept[0]!.y, bottom: kept.at(-1)!.y, h: kept[0]!.h, label: true, orders: kept.flatMap(line => line.fragments.map(fragment => fragment.order)) };
}

const STRONG = /[$€£%]|\d[.,]\d{2}\b|\d,[-–—]/;
const PLAIN = /^\d{1,6}$/;
/** An amount with its currency sign and a short word, such as "45 €HT", "$3.20 ea" or "£12/kg". */
const PRICE = /^(?:[$€£₹]\s?\d[\d.,]*\s?\/?\s?\p{L}{1,4}\.?|\d[\d.,]*\s?[$€£₹]\s?\/?\s?\p{L}{1,4}\.?)$/u;
const isAmount = (cell: string): boolean => VALUE.test(cell) || PRICE.test(cell);
/** More rows than this above the names of the columns are a table of their own. */
const MOST_ROWS_ABOVE = 8;

/**
 * Finds the row with the names of the columns: the first row above the data that names most of
 * them. Its other lines and the group labels over it are joined to it, and page titles above it
 * are left out of the table. Without a row above the data, the table has no header.
 */
function settleHeader(rows: Row[], divided: (upper: Row, lower: Row) => boolean): Settled {
  const width = rows[0]!.cells.length;
  const columns = Array.from({ length: width }, (_, column) => rows.filter(row => !row.label && row.cells[column]).map(row => row.cells[column]!));
  const numeric = columns.map(cells => { const count = cells.filter(isAmount).length; return count >= 2 && count >= cells.length * 0.6; });
  const decimal = columns.map(cells => cells.filter(cell => STRONG.test(cell)).length > cells.length * 0.5);
  const isData = (row: Row): boolean => {
    if (row.label || filled(row.cells) < 2) return false;
    const at = row.cells.flatMap((cell, column) => numeric[column] && isAmount(cell) ? [column] : []);
    if (!at.length) return false;
    // Quantities such as 1, 10, 50 over prices are names.
    const breaks = at.length >= 2 && at.every((column, index) => PLAIN.test(row.cells[column]!) && decimal[column] && (!index || Number(row.cells[column]) > Number(row.cells[at[index - 1]!])));
    return !breaks;
  };
  const names = (row: Row): number => row.label ? 0 : new Set(row.cells.filter((cell, column) => cell && !isAmount(cell) && columns[column]!.length > 1)).size;
  let first = rows.findIndex(isData);
  if (first < 0) return { rows };
  // A page title can hold a number that stands over a column of numbers. The names come after it.
  const later = rows.findIndex((row, index) => index > first && isData(row));
  if (first < 3 && later > first + 1 && filled(rows[first]!.cells) <= Math.max(2, width * 0.5)) {
    const next = rows.slice(first + 1, later).findIndex(row => !values(row.cells) && names(row) > filled(rows[first]!.cells) && filled(row.cells) >= width * 0.5);
    if (next >= 0) first = later;
  }
  const above = rows.slice(0, first);
  // The label of a group can stand in each of its columns. The names under it are not the same.
  above.forEach((row, index) => {
    const below = above[index + 1];
    if (!below || row.label || row.band === undefined || below.band === undefined) return;
    const spans = new Map(row.spans);
    for (let from = 0; from < width; from++) {
      let to = from;
      while (to + 1 < width && row.cells[from] && row.cells[to + 1] === row.cells[from]) to += 1;
      if (to > from && !spans.has(from) && new Set(below.cells.slice(from, to + 1).filter(Boolean)).size > to - from) spans.set(from, to);
      from = to;
    }
    if (spans.size) row.spans = spans;
  });
  const most = Math.max(0, ...above.map(names));
  const used = columns.filter(cells => cells.length > 1).length;
  // Lists that stand side by side repeat their names.
  const widest = Math.max(0, ...above.map(row => row.label ? 0 : filled(row.cells) - values(row.cells)));
  if (most < 2 || widest < used * 0.4) {
    // Names do not come again below in a row with other values.
    const again = rows.some((row, index) => index > first && !row.label && row.cells.some((cell, column) => cell && cell === rows[first]!.cells[column]) && row.cells.some((cell, column) => cell && rows[first]!.cells[column] && cell !== rows[first]!.cells[column]));
    const strong = above.every(row => row.label || filled(row.cells) < Math.max(2, used * 0.4)) && (again || rows[first]!.cells.some((cell, column) => decimal[column] && STRONG.test(cell)));
    return strong ? { rows: rows.filter((row, index) => index >= first || row.label || filled(row.cells) === 1), header: 'none' } : { rows };
  }
  const at = above.findIndex(row => names(row) >= Math.max(2, most * 0.7));
  if (at > MOST_ROWS_ABOVE) return { rows };
  const cells = [...above[at]!.cells];
  let start = at, end = at + 1;
  const wrapped = (upper: Row, lower: Row): boolean => {
    if (upper.label || lower.label) return false;
    if (upper.band !== undefined || lower.band !== undefined) return upper.band === lower.band;
    return upper.bottom - lower.top <= Math.max(upper.h, lower.h) * 1.6 && !divided(upper, lower);
  };
  const fills = (row: Row): boolean => !row.label && filled(row.cells) >= 2 && row.cells.some((cell, column) => cell && !cells[column]) && row.cells.every((cell, column) => !cell || !cells[column] || cell === cells[column] || row.spans?.has(column));
  const near = (upper: Row, lower: Row): boolean => upper.band !== undefined && lower.band !== undefined ? lower.band - upper.band <= 1 : upper.bottom - lower.top <= Math.max(upper.h, lower.h) * 2.2;
  // Lines below the names: the second line of a name, or names for the columns that are still blank.
  // A label over a group of columns is a part of the name of each one.
  const spread = (upper: Row, lower: Row): boolean => {
    const groups = [...upper.spans ?? []].filter(([from, to]) => upper.cells[from] && to - from + 1 < width * 0.7 && lower.cells.slice(from, to + 1).filter(cell => cell && cell !== upper.cells[from]).length >= 2);
    for (const [from, to] of groups) for (let column = from + 1; column <= to; column++) if (!cells[column]) cells[column] = upper.cells[from]!;
    // Beside the names under the label, the other columns can have their unit.
    return groups.length > 0 && lower.cells.every((cell, column) => !cell || !cells[column] || cell === cells[column] || UNIT_NAME.test(cell) || groups.some(([from, to]) => column >= from && column <= to));
  };
  // One name can have a line more than the others.
  const lastWord = (upper: Row, lower: Row): boolean => {
    const column = lower.cells.findIndex(Boolean);
    return column > 0 && Boolean(upper.cells[column]) && lower.cells[column]!.length <= upper.cells[column]!.length * 2 && upper.bottom - lower.top <= upper.h * 1.4;
  };
  while (end < first && ((near(rows[end - 1]!, rows[end]!) && !rows[end]!.label && spread(rows[end - 1]!, rows[end]!)) || (wrapped(rows[end - 1]!, rows[end]!) && (rows[end]!.band !== undefined || filled(rows[end]!.cells) >= 2 || lastWord(rows[end - 1]!, rows[end]!))) || (near(rows[end - 1]!, rows[end]!) && fills(rows[end]!)))) {
    rows[end]!.cells.forEach((cell, column) => { if (cell && cell !== cells[column]) cells[column] = cells[column] ? `${cells[column]} ${cell}` : cell; });
    end += 1;
  }
  // Lines above: the first line of a name, or the label of a group of columns.
  while (start > 0) {
    const row = rows[start - 1]!;
    const groups = row.spans && [...row.spans].some(([from, to]) => row.cells[from] && to - from + 1 < width * 0.7);
    // If the row has a text over each name, a label over one column only can have the same text as the label of a group.
    const labels = groups ? [...row.spans!].filter(([from]) => row.cells[from]) : [];
    const covered = cells.every((name, column) => !name || row.cells[column] || labels.some(([from, to]) => column >= from && column <= to));
    const over = groups && row.cells.every((cell, column) => !cell || cell === cells[column] || row.spans!.has(column) || !cells[column] || (covered && labels.some(([from]) => row.cells[from] === cell)));
    // Larger text over the names is the title of the page.
    if (row.band === undefined && row.h >= rows[at]!.h * LARGER) break;
    if (!near(row, rows[start]!) || !(wrapped(row, rows[start]!) || fills(row) || over)) break;
    row.cells.forEach((cell, column) => {
      if (!cell) return;
      const to = groups ? row.spans!.get(column) ?? column : column;
      for (let index = column; index <= to; index++) if (cells[index] !== cell) cells[index] = cells[index] ? `${cell} ${cells[index]}` : cell;
    });
    start -= 1;
  }
  const header: Row = { ...rows[at]!, top: rows[start]!.top, cells, orders: rows.slice(start, end).flatMap(row => row.orders) };
  return { rows: [header, ...rows.slice(end)], header: 'first' };
}

/**
 * The names can come again in the middle of a list with one of them changed, such as the name of a
 * group over the articles. Other names can also stand under a title. The rows below them are a table
 * of their own.
 */
function splitAtNames(rows: Row[]): Row[][] {
  const parts: Row[][] = [];
  let names = rows[0]!, start = 0;
  const isTitle = (row: Row | undefined): boolean => row !== undefined && (row.label === true || filled(row.cells) === 1);
  const numeric = names.cells.map((_, column) => rows.filter(row => VALUE.test(row.cells[column]!)).length >= 2);
  rows.forEach((row, index) => {
    if (!index || row.label || filled(row.cells) < 3 || values(row.cells)) return;
    const same = row.cells.filter((cell, column) => cell && cell === names.cells[column]).length;
    if (same === filled(row.cells)) return;
    const again = same >= 2 && same * 2 >= filled(row.cells) && filled(row.cells) >= filled(names.cells) * 0.8;
    // Under a title, two or more columns with amounts have texts that come nowhere else.
    const texts = row.cells.filter((cell, column) => numeric[column] && cell);
    const other = isTitle(rows[index - 1]) && texts.length >= 2 && new Set(texts).size === texts.length && texts.every(text => /\p{L}{2}/u.test(text)) && row.cells.every((cell, column) => !cell || !numeric[column] || cell === names.cells[column] || rows.every(next => next === row || next.cells[column] !== cell));
    if (!again && !other) return;
    const below = rows.slice(index + 1).find(next => !isTitle(next));
    if (!below || !values(below.cells)) return;
    // A title above the names belongs to them.
    const from = isTitle(rows[index - 1]) ? index - 1 : index;
    parts.push(rows.slice(start, from));
    start = index;
    names = row;
  });
  parts.push(rows.slice(start));
  return parts.filter(part => part.length > 1).map(part => parts.length > 1 ? withOwnColumns(part) : part);
}

/** A part of a table can have fewer columns than the whole. A name in the middle of a merged cell then stands over an empty column. */
function withOwnColumns([names, ...rows]: Row[]): Row[] {
  const used = names!.cells.map((_, column) => rows.some(row => !row.label && filled(row.cells) > 1 && row.cells[column]));
  const cells = [...names!.cells];
  cells.forEach((name, column) => {
    if (!name || used[column]) return;
    const near = [column - 1, column + 1, column - 2, column + 2].find(at => used[at] && !cells[at] && !used.slice(Math.min(at, column) + 1, Math.max(at, column)).some(Boolean));
    if (near !== undefined) { cells[near] = name; cells[column] = ''; }
  });
  const kept = (row: Row): Row => ({ ...row, cells: row.label || filled(row.cells) === 1 ? used.flatMap((is, column) => is ? [column] : []).map((_, index) => index ? '' : row.cells.find(Boolean) ?? '') : row.cells.filter((cell, column) => used[column] || cells[column]) });
  if (cells.some((name, column) => name && !used[column])) return [{ ...names!, cells }, ...rows];
  return [{ ...names!, cells }, ...rows].map(kept);
}

/** A column that holds only currency signs or one unit belongs to the amounts next to it. */
function joinCurrency(rows: Row[], hasHeader: boolean): string[][] {
  const width = rows[0]?.cells.length ?? 0;
  const drop = new Set<number>();
  for (let column = 0; column < width - 1; column++) {
    const cells = rows.filter(row => !row.label).map(row => row.cells[column]!);
    const signs = cells.filter(cell => CURRENCY.test(cell)).length;
    const others = cells.filter(cell => cell && !CURRENCY.test(cell)).length;
    if (!signs || others > 1 || signs <= others) continue;
    drop.add(column);
    for (const row of rows) if (row.cells[column]) row.cells[column + 1] = [row.cells[column], row.cells[column + 1]].filter(Boolean).join(' ');
  }
  // The same for a unit or a currency sign after the amount. Such a column has no name of its own.
  for (let column = width - 1; column > 0; column--) {
    if (!hasHeader || drop.has(column) || drop.has(column - 1) || (rows[0]!.cells[column] && !CURRENCY.test(rows[0]!.cells[column]!))) continue;
    const data = rows.slice(1).filter(row => !row.label);
    const amounts = data.filter(row => VALUE.test(row.cells[column - 1]!));
    const units = data.filter(row => row.cells[column] && row.cells[column - 1]).map(row => row.cells[column]!);
    if (units.length < 3 || !UNIT.test(units[0]!) || units.some(unit => unit !== units[0]) || amounts.length < units.length * 0.8 || units.length < amounts.length * 0.9) continue;
    // One other text, such as a page number, does not make it a column.
    if (data.filter(row => row.cells[column] && !row.cells[column - 1]).length > 1) continue;
    drop.add(column);
    for (const row of rows) if (row.cells[column]) row.cells[column - 1] = [row.cells[column - 1], row.cells[column]].filter(Boolean).join(' ');
  }
  const used = Array.from({ length: width }, (_, column) => !drop.has(column));
  return rows.map(row => row.cells.filter((_, column) => used[column]));
}

/**
 * Lists that stand side by side repeat the names of their columns. They are put under each other.
 * `ends` are the rows under a text that is not a title. A text under the last row of a list is no
 * title of the list beside it.
 */
function foldRepeats(rows: string[][], ends: number[]): { rows: string[][]; ends: number[] } {
  const used = rows[0]!.flatMap((_, column) => rows.some(row => row[column]) ? [column] : []);
  const names = used.map(column => rows[0]![column]!);
  if (names.length < 4 || names.some(name => !name)) return { rows, ends };
  const size = new Set(names).size;
  if (size < 2 || names.length % size || names.length === size || !names.every((name, index) => name === names[index % size])) return { rows, ends };
  const folded = [names.slice(0, size)], foldedEnds: number[] = [];
  for (let part = 0; part < names.length; part += size) {
    if (part && filled(folded.at(-1)!) === 1) foldedEnds.push(folded.length);
    rows.forEach((row, index) => {
      if (!index) return;
      if (ends.includes(index)) foldedEnds.push(folded.length);
      const cells = used.slice(part, part + size).map(column => row[column]!);
      if (cells.some(Boolean)) folded.push(cells);
    });
  }
  return { rows: folded, ends: foldedEnds };
}

// ---------------------------------------------------------------- The page

/**
 * Lists that stand side by side have their own lines. Each one is read from top to bottom.
 * `splits` are the x between them, and `whole` are the parts of the page with one wide table.
 */
function zonesOf(grids: Grid[], across: Rule[]): { splits: number[]; whole: { top: number; bottom: number }[] } {
  const none = { splits: [], whole: [] };
  const groups: { x0: number; x1: number; top: number; bottom: number; lines: number }[] = grids.filter(grid => grid.right - grid.left > 60).map(grid => ({ x0: grid.left, x1: grid.right, top: grid.top, bottom: grid.bottom, lines: new Set(grid.across.map(line => Math.round(line.at / 3))).size }));
  const free = across.filter(line => !grids.some(grid => grid.across.includes(line)));
  const seen = new Map<string, typeof groups[number]>();
  for (const line of free) {
    const key = [...seen.keys()].find(item => { const group = seen.get(item)!; return Math.abs(group.x0 - line.from) <= 4 && Math.abs(group.x1 - line.to) <= 4; });
    if (key) { const group = seen.get(key)!; group.top = Math.max(group.top, line.at); group.bottom = Math.min(group.bottom, line.at); group.lines += 1; }
    else if (seen.size < 200) seen.set(`${line.from} ${line.to}`, { x0: line.from, x1: line.to, top: line.at, bottom: line.at, lines: 1 });
  }
  groups.push(...[...seen.values()].filter(group => group.lines >= 3 && group.x1 - group.x0 > 60));
  const clusters: (typeof groups[number])[] = [];
  const wide: typeof groups = [];
  for (const group of groups.sort((a, b) => (a.x1 - a.x0) - (b.x1 - b.x0))) {
    const over = clusters.filter(cluster => Math.min(cluster.x1, group.x1) - Math.max(cluster.x0, group.x0) > 6);
    if (over.length > 1) { wide.push(group); continue; }
    const cluster = over[0];
    if (!cluster) { clusters.push({ ...group }); continue; }
    cluster.x0 = Math.min(cluster.x0, group.x0); cluster.x1 = Math.max(cluster.x1, group.x1);
    cluster.top = Math.max(cluster.top, group.top); cluster.bottom = Math.min(cluster.bottom, group.bottom);
    cluster.lines += group.lines;
  }
  clusters.sort((a, b) => a.x0 - b.x0);
  if (clusters.length < 2 || clusters.length > 4) return none;
  const heights = clusters.map(cluster => cluster.top - cluster.bottom);
  const together = Math.min(...clusters.map(cluster => cluster.top)) - Math.max(...clusters.map(cluster => cluster.bottom));
  if (together < Math.max(...heights) * 0.4 || clusters.some(cluster => cluster.lines < 3)) return none;
  const whole = wide.filter(group => group.lines > 4);
  if (whole.some(group => clusters.some(cluster => group.bottom < cluster.top - 3 && group.top > cluster.bottom + 3))) return none;
  return { splits: clusters.slice(1).map((cluster, index) => (clusters[index]!.x1 + cluster.x0) / 2), whole };
}

/** The first text of a line starts in the middle, with a small letter or a bracket. The line over it holds its start. */
const startsBelow = (above: Line, line: Line): boolean => /^[(\p{Ll}]/u.test(line.segments[0]!.text) && /^[\p{Lu}\d]/u.test(above.segments[0]!.text) && Math.abs(above.segments[0]!.x0 - line.segments[0]!.x0) <= 1 && line.segments.length >= 3;

/** True if a line with one piece of text is so close to `line` that it is a part of one of its cells. */
function isWrap(single: Line, line: Line, columns: Span[], spacing = 1.3): boolean {
  if (single.segments.length !== 1 || Math.abs(single.h - line.h) > line.h * 0.15 || Math.abs(single.y - line.y) > line.h * spacing) return false;
  const [segment] = single.segments as [Segment];
  const under = columns.flatMap((column, index) => Math.min(column.x1, segment.x1) > Math.max(column.x0, segment.x0) ? [index] : []);
  // A currency sign can have a narrow column of its own.
  if (!under.length || under.length > 2 || (under.length === 2 && !under.some(index => columns[index]!.x1 - columns[index]!.x0 < line.h * 2))) return false;
  const before = columns[under[0]! - 1]?.x1 ?? columns[0]!.x0 - line.h * 0.5, after = columns[under.at(-1)! + 1]?.x0 ?? columns.at(-1)!.x1 + line.h * 0.5;
  return segment.x0 >= before && segment.x1 <= after;
}

/** True if other rows of the list have a second line of this shape: one text that starts at the same place, as close to the row above it. A title is closer to the row below it. */
function isSecondLine(single: Line, lines: Line[], next?: Line): boolean {
  const gap = lines.at(-1)!.y - single.y, [first] = single.segments;
  return single.segments.length === 1 && gap <= single.h * 1.6 && !(next && single.y - next.y < gap) && !values([first!.text]) && lines.filter((line, index) => index > 0 && line.segments.length === 1 && Math.abs(line.segments[0]!.x0 - first!.x0) <= 1.5
    && line.fragments[0]!.font === single.fragments[0]!.font && Math.abs(lines[index - 1]!.y - line.y - gap) <= 1 && lines[index - 1]!.segments.length > 1).length >= 2;
}

/** True if the line is as wide as a column of running text and holds no value. The spaces of justified text can look like gaps. */
const isProse = (segments: Segment[], width: number): boolean => segments.length > 0 && segments.at(-1)!.x1 - segments[0]!.x0 >= width * 0.75
  && segments.reduce((sum, segment) => sum + segment.text.length, 0) >= 30 && !values(segments.map(segment => segment.text));

/** Columns of running text, as in a newspaper, are read one after the other. They are not the columns of a table. */
function proseSplits(lines: Line[]): number[] {
  if (lines.length < 12) return [];
  const h = percentile(lines.map(line => line.h), 0.5);
  const columns: Span[] = [];
  let numbers: Span | null = null;
  for (const column of occupied(lines.flatMap(line => line.segments), h, Math.max(1, Math.floor(lines.length * 0.05)))) {
    // The numbers of a few headings stand before their text.
    const few = column.x1 - column.x0 < h * 3 && lines.filter(line => line.segments.some(segment => segment.x0 >= column.x0 - 1 && segment.x1 <= column.x1 + 1)).length < lines.length * 0.15;
    if (few) { numbers ??= column; continue; }
    columns.push({ x0: numbers?.x0 ?? column.x0, x1: column.x1 });
    numbers = null;
  }
  if (columns.length < 2 || columns.length > 3) return [];
  const prose = columns.every(column => {
    let used = 0, wide = 0;
    for (const line of lines) {
      const own = line.segments.filter(segment => (segment.x0 + segment.x1) / 2 > column.x0 && (segment.x0 + segment.x1) / 2 < column.x1);
      if (!own.length) continue;
      used += 1;
      if (isProse(own, column.x1 - column.x0)) wide += 1;
    }
    return wide >= 12 && wide >= used * 0.3;
  });
  return prose ? columns.slice(1).map((column, index) => (columns[index]!.x1 + column.x0) / 2) : [];
}

/**
 * Two lists can stand side by side without a line between them. Their rows are independent: some
 * lines have a full row on the left only, and others on the right only.
 */
function listSplits(lines: Line[]): number[] {
  const isRow = (segments: Segment[]): boolean => segments.length >= 3 && segments.some(({ text }) => VALUE.test(text) || STRONG.test(text));
  const multi = lines.filter(line => isRow(line.segments));
  if (multi.length < 6) return [];
  const range = lines.filter(line => line.y <= multi[0]!.y && line.y >= multi.at(-1)!.y);
  const columns = occupied(multi.flatMap(line => line.segments), percentile(multi.map(line => line.h), 0.5) * 0.5, 0);
  for (let index = 2; index + 1 < columns.length; index++) {
    const at = (columns[index - 1]!.x1 + columns[index]!.x0) / 2;
    if (range.some(line => line.segments.some(segment => segment.x0 < at && segment.x1 > at))) continue;
    let left = 0, right = 0, both = 0;
    for (const { segments } of range) {
      const before = segments.filter(segment => segment.x1 < at), after = segments.filter(segment => segment.x0 > at);
      if (isRow(before) && isRow(after)) both += 1;
      else if (isRow(before) && !after.length) left += 1;
      else if (isRow(after) && !before.length) right += 1;
    }
    if (left >= 2 && right >= 2 && left + both >= 4 && right + both >= 4 && left + right >= (left + right + both) * 0.25) return [at];
  }
  return [];
}

/** Copies of a list that stand side by side. `starts` are their left ends, and the rows are between `top` and `bottom`. */
interface Copies { starts: number[]; end: number; top: number; bottom: number }

/**
 * A list without names can go on in the next part of the page, with the same distances between its
 * columns. Each copy starts with a number or a code, and holds a name and an amount.
 */
function copiesOf(lines: Line[]): Copies | null {
  let inside = lines, found: Copies | null = null;
  // Other text above and below the lists can stand at the same places, so the ends are looked for again between the first and the last row.
  for (let pass = 0; pass < 2; pass++) {
    found = copiesIn(inside);
    if (!found) return null;
    inside = lines.filter(({ y }) => y < found!.top && y > found!.bottom);
  }
  // Lists with names over their columns are read with their names.
  const { top } = found!, above = lines.filter(line => line.y >= top && line.y < top + line.h * 4);
  const texts = above.flatMap(line => line.segments.map(({ text }) => text)).filter(text => !/\d/.test(text));
  return texts.length - new Set(texts).size >= 2 ? null : found;
}

function copiesIn(lines: Line[]): Copies | null {
  if (lines.length < 4) return null;
  const pieces = lines.flatMap(line => line.fragments.filter((fragment, index) => !index || fragment.x0 - line.fragments[index - 1]!.x1 > line.h * 0.5).map(fragment => ({ x: fragment.x0, text: fragment.text }))).sort((a, b) => a.x - b.x);
  const clusters: { x: number; kind: 'code' | 'name' | ''; count: number }[] = [];
  for (let from = 0; from < pieces.length;) {
    let to = from + 1;
    while (to < pieces.length && pieces[to]!.x - pieces[from]!.x <= 3) to += 1;
    const texts = pieces.slice(from, to).map(({ text }) => text), share = (test: (text: string) => boolean): boolean => texts.filter(test).length >= texts.length * 0.8;
    if (texts.length >= 2) clusters.push({ x: pieces[from]!.x, count: texts.length, kind: share(text => /^\d+[.)]?$/.test(text) || ITEM_CODE.test(text)) ? 'code' : share(text => /\p{L}{3}/u.test(text)) ? 'name' : '' });
    from = to;
  }
  const first = clusters.findIndex(({ kind, count }) => kind === 'code' && count >= 3), pattern = clusters.slice(first, first + 3);
  if (first < 0 || pattern.length < 3 || !pattern.some(({ kind }) => kind === 'name') || pattern.some(({ kind }) => !kind)) return null;
  const starts = clusters.filter(({ x }) => pattern.every(part => clusters.some(other => other.kind === part.kind && Math.abs(other.x - x - part.x + pattern[0]!.x) <= 3))).map(({ x }) => x);
  if (starts.length < 2 || starts.length > 12) return null;
  // A copy with few rows, or with other text at its place, stands in the regular step of the others.
  const step = percentile(starts.slice(1).map((x, index) => x - starts[index]!), 0.5);
  for (let index = starts.length - 1; index > 0 && starts.length > 3; index--) if (Math.abs(starts[index]! - starts[index - 1]! - step * 2) <= step * 0.1) starts.splice(index, 0, (starts[index]! + starts[index - 1]!) / 2);
  const width = Math.max(...starts.slice(1).map((x, index) => x - starts[index]!)), end = starts.at(-1)! + width;
  // The full rows of each copy.
  const rows = lines.map(line => starts.map((x, index) => line.fragments.some(fragment => Math.abs(fragment.x0 - x) <= 3.5) && line.fragments.some(({ x0, text }) => x0 > x && x0 < (starts[index + 1] ?? end) - 2 && STRONG.test(text))));
  if (starts.some((_, index) => rows.filter(row => row[index]).length < 2) || rows.flat().filter(Boolean).length < 6) return null;
  const from = rows.findIndex(row => row.some(Boolean));
  let to = rows.findLastIndex(row => row.some(Boolean));
  while (to + 1 < lines.length && lines[to]!.y - lines[to + 1]!.y <= lines[to]!.h * 1.6) to += 1;
  if (lines.slice(from, to + 1).some(({ fragments }) => fragments.some(({ x0, x1, h }) => starts.slice(1).some(x => x0 < x - h && x1 > x + h)))) return null;
  return { starts, end, top: lines[from]!.y + lines[from]!.h, bottom: lines[to]!.y - 1 };
}

/** Moves the copies of a list under each other, so that they are read as one list. `seams` are the places of the first line of each copy but the first. */
function underEachOther(fragments: Fragment[], { starts, end }: Copies): { moved: Fragment[]; seams: number[] } {
  const moved: Fragment[] = [], seams: number[] = [];
  let low = 0;
  for (const [index, x] of starts.entries()) {
    const own = fragments.filter(({ x0 }) => x0 >= x - 3.5 && x0 < (starts[index + 1] ?? end) - 3.5);
    const lines = groupLines(own), pitch = lines.length > 1 ? percentile(lines.slice(1).map((line, at) => lines[at]!.y - line.y), 0.9) : 0;
    const shift = index ? low - pitch - lines[0]!.y : 0;
    if (index) seams.push(lines[0]!.y + shift);
    for (const fragment of own) moved.push({ ...fragment, x0: fragment.x0 - x + starts[0]!, x1: fragment.x1 - x + starts[0]!, y: fragment.y + shift });
    low = lines.at(-1)!.y + shift;
  }
  return { moved, seams };
}

/** True if the text is the first line of a name in the header that `lines` start with. Over the first column it is more often a title. */
function isName(segment: Segment, lines: Line[], columns: Span[]): boolean {
  const line = lines[0]!;
  if (values(line.segments.map(({ text }) => text)) || /\d/.test(segment.text) || columnFor(segment, columns) === 0) return false;
  return lines.some(({ segments }) => segments.some(({ x0, x1 }) => Math.min(Math.abs(x0 - segment.x0), Math.abs(x1 - segment.x1), Math.abs(x0 + x1 - segment.x0 - segment.x1) / 2) <= line.h * 0.4));
}

/** Lists that stand side by side under the same names, such as code, name, price, code, name, price. */
function besideEachOther(lines: Line[]): Line[][] {
  for (const { fragments } of lines.slice(0, 6)) {
    const count = fragments.findIndex(({ text }, index) => index > 1 && text === fragments[0]!.text), parts = fragments.length / count;
    if (count < 2 || !Number.isInteger(parts) || fragments.some(({ text }, index) => /\d/.test(text) || text !== fragments[index % count]!.text)) continue;
    const starts = fragments.filter((_, index) => index > 0 && index % count === 0).map(({ x0, h }) => x0 - h * 0.5);
    // One long name can run over the start of the next list.
    if (lines.filter(line => line.fragments.some(({ x0, x1, h }) => starts.some(x => x0 < x - h && x1 > x + h))).length > lines.length * 0.05) return [];
    return [-Infinity, ...starts].map((x, index) => groupLines(lines.flatMap(line => line.fragments.filter(({ x0 }) => x0 >= x && x0 < (starts[index] ?? Infinity)))));
  }
  return [];
}

/** True if a second table starts at this line: names after a title or a gap, over a row with values, and other text above. */
function startsTable(lines: Line[], at: number, from: number): boolean {
  const names = lines[at]!.segments.map(segment => segment.text), next = lines[at + 1]?.segments.map(segment => segment.text) ?? [];
  if (names.length < 3 || names.some(name => /\d/.test(name) || name.length > 30) || new Set(names).size < names.length) return false;
  // The names come again over the next part of a list. Its columns can stand at other places.
  if (values(next) > 0 && lines.slice(from, at).some(({ segments }) => segments.length === names.length && segments.every(({ text }, index) => text === names[index]))) return true;
  if (Math.abs(next.length - names.length) > 1 || values(next) * 2 < next.length) return false;
  const apart = lines[at - 1]!.segments.length === 1 || lines[at - 1]!.y - lines[at]!.y > lines[at]!.h * 1.8;
  return apart && lines.slice(from, at).filter(line => line.segments.length >= 2).length >= 2;
}

/** Text outside the ends of the lines that divide a list, such as a caption of a picture. */
function besideRules(fragments: Fragment[], lists: RuledList[]): Set<Fragment> {
  return new Set(fragments.filter(({ x0, x1, y }) => {
    const here = lists.filter(list => y < list.top && y > list.bottom);
    return here.length > 0 && here.every(list => x1 < list.from + 1 || x0 > list.to - 1);
  }));
}

interface RuledList { from: number; to: number; top: number; bottom: number; count: number }

/** Lists with a line of the same length between the rows. */
function ruledLists(across: Rule[]): RuledList[] {
  const lists: { from: number; to: number; at: number[] }[] = [];
  for (const line of across) {
    if (line.to - line.from < 60) continue;
    const list = lists.find(item => Math.abs(item.from - line.from) <= 3 && Math.abs(item.to - line.to) <= 3);
    if (list) list.at.push(line.at);
    else if (lists.length < 50) lists.push({ from: line.from, to: line.to, at: [line.at] });
  }
  for (const list of lists) list.at.sort((a, b) => b - a);
  return lists.flatMap(({ from, to, at }, own) => {
    // Two lists of the same width can stand far apart, with another list between them.
    const between = (high: number, low: number): boolean => lists.some((other, index) => index !== own && other.from < to && other.to > from && other.at.filter(y => y < high && y > low).length >= 3);
    const usual = percentile(at.slice(1).map((y, index) => at[index]! - y), 0.5), parts: number[][] = [];
    for (const y of at) {
      const last = parts.at(-1)?.at(-1);
      if (last !== undefined && !(last - y > Math.max(usual, 8) * 8 && between(last, y))) parts.at(-1)!.push(y); else parts.push([y]);
    }
    return parts.filter(part => part.length >= 5).map(part => ({ from, to, top: part[0]!, bottom: part.at(-1)!, count: part.length }));
  });
}

function zoneTables(fragments: Fragment[], grids: Grid[], cuts: Rule[], across: Rule[], turned: Turned[], prose: boolean, header?: string): Block[] {
  const blocks: Block[] = [];
  const taken = new Set<number>();
  let nextBand = 0;
  for (const grid of grids) {
    const block = gridBlock(grid, fragments.filter(fragment => !taken.has(fragment.order)), nextBand, across, turned);
    nextBand += grid.across.length + 10;
    if (!block) continue;
    blocks.push(block);
    for (const row of block.rows) for (const order of row.orders) taken.add(order);
  }
  const heads = blocks.filter(({ rows: [names] }) => filled(names!.cells) >= 3 && !values(names!.cells));
  const left = fragments.filter(fragment => !taken.has(fragment.order));
  const lists = ruledLists(across);
  const beside = besideRules(left, lists);
  let loose = groupLines(left.filter(fragment => !beside.has(fragment)));
  if (prose) {
    const width = Math.max(...left.map(fragment => fragment.x1)) - Math.min(...left.map(fragment => fragment.x0));
    // A heading with a number has two pieces of text, but it is not a row.
    const isHeading = ({ segments }: Line): boolean => segments.length === 2 && /^(?:\d+\.|\d+(?:\.\d+)+\.?)$/.test(segments[0]!.text) && /^\p{L}/u.test(segments[1]!.text);
    for (const line of loose) if (isHeading(line) || isProse(line.segments, width)) line.segments = [{ text: joinText(line.fragments), x0: line.segments[0]!.x0, x1: line.segments.at(-1)!.x1 }];
  }
  // Records of many lines between drawn lines are one table, also where a line holds one piece of text.
  for (const list of lists) {
    const start = loose.findIndex(line => line.y < list.top && line.y > list.bottom);
    if (start < 0) continue;
    let end = loose.findLastIndex(line => line.y < list.top && line.y > list.bottom);
    while (end + 1 < loose.length && loose[end]!.y - loose[end + 1]!.y < loose[end]!.h * 1.6 && loose[end + 1]!.segments.every(segment => segment.x0 > list.from - 2 && segment.x1 < list.to + 2)) end += 1;
    const lines = loose.slice(start, end + 1);
    const columns = findColumns(lines);
    if (columns.length < 3 || !recordsBetween(lines, columns, cuts)) continue;
    blocks.push(openBlock(lines, columns, cuts));
    loose = [...loose.slice(0, start), ...loose.slice(end + 1)];
  }
  for (const { start, end } of findRegions(loose)) {
    // A drawn table can stand between two lines of loose text.
    let from = start;
    for (let index = start + 1; index <= end + 1; index++) {
      const starts = index <= end && startsTable(loose, index, from);
      const split = index > end || starts || blocks.some(block => block.ruled && loose[index - 1]!.y > block.top - 1 && loose[index]!.y < block.bottom + 1);
      if (!split) continue;
      const lines = loose.slice(from, index);
      // Larger text over the names is their title and not a row of the table above.
      if (starts) while (lines.length > 2 && lines.at(-1)!.h >= loose[index]!.h * LARGER && !values(lines.at(-1)!.segments.map(({ text }) => text))) lines.pop();
      if (lines.some(line => line.segments.length >= 2)) {
        let columns = findColumns(lines);
        const above = from === start ? loose[start - 1] : undefined, below = index > end ? loose[end + 1] : undefined;
        if (above && isWrap(above, lines[0]!, columns, 1.6) && (above.y - lines[0]!.y <= lines[0]!.h * 1.3 || startsBelow(above, lines[0]!)) && (isName(above.segments[0]!, lines.slice(0, 3), columns) || startsBelow(above, lines[0]!))) lines.unshift(above);
        else if (above && above.segments.length === 1 && above.y - lines[0]!.y <= lines[0]!.h * 1.6 && !values(lines[0]!.segments.map(segment => segment.text))) {
          const names = nameLine(above, columns);
          if (names) lines.unshift(names);
        }
        // The last line of a header can be the end of one long name.
        const spacing = lines.some(line => values(line.segments.map(segment => segment.text))) ? 1.3 : 1.6;
        if (below && (isWrap(below, lines.at(-1)!, columns, spacing) || isSecondLine(below, loose.slice(0, end + 1), loose[end + 2]))) lines.push(below);
        const head = heads.findLast(({ bottom }) => bottom > lines[0]!.y), at = head ? blocks.indexOf(head) : -1;
        const borders = head ? bordersOver(head, lines, loose.filter(line => line.y < head.bottom && !heads.some(({ bottom }) => bottom < head.bottom && line.y < bottom))) : [];
        if (borders.length) {
          lines.forEach((line, index) => { lines[index] = withoutOverrun({ ...line, fragments: line.fragments.flatMap(fragment => amountsAt(fragment, borders)) }, borders); });
          columns = findColumns(lines);
        }
        columns = cutColumns(columns, borders, lines);
        const names = head?.rows[0]!.orders;
        const under = at >= 0 && head!.rows.length === 1 && head!.bottom - lines[0]!.y < lines[0]!.h * 2.5 ? underHeader(head!, fragments.filter(fragment => names!.includes(fragment.order)), borders, lines, columns, cuts) : null;
        if (under) blocks[at] = under;
        else if (columns.length >= 2) {
          const parts = looksLikeTable(lines, columns, header) ? [] : besideEachOther(lines);
          for (const part of parts.length ? parts : [lines]) blocks.push(openBlock(part, parts.length ? findColumns(part) : columns, cuts));
        }
      }
      from = index;
    }
  }
  blocks.sort((a, b) => b.top - a.top);
  const tables: Block[] = [];
  let current: Block | null = null;
  const inBlocks = new Set(blocks.flatMap(block => block.rows.flatMap(row => row.orders)));
  for (const next of blocks) {
    if (current) {
      const x0 = Math.min(current.columns[0]!.x0, next.columns[0]!.x0) - 6, x1 = Math.max(current.columns.at(-1)!.x1, next.columns.at(-1)!.x1) + 6;
      const between = groupLines(fragments.filter(fragment => !inBlocks.has(fragment.order) && fragment.y < current!.bottom + 1 && fragment.y > next.top - next.rows[0]!.h * 0.9 && fragment.x0 >= x0 && fragment.x1 <= x1));
      const { columns } = current, own = grids.filter(grid => Math.abs(grid.left - columns[0]!.x0) <= 3 && Math.abs(grid.right - columns.at(-1)!.x1) <= 3);
      const joined: Block | null = stack(current, next, between, cuts, line => own.some(grid => line.y < grid.top && line.y > grid.bottom));
      if (joined) { current = joined; continue; }
      if (current.rows.length === 1 && current.ruled && next.columns.length === current.columns.length && isHeader(next.rows)) current.rest = true;
      tables.push(current);
    }
    current = next;
  }
  if (current) tables.push(current);
  return tables.filter(block => block.ruled ? block.rows.length > 1 || (block.rest && values(block.rows[0]!.cells) > 1) : looksLikeTable(block.lines, block.columns, header));
}

/** Colored bars at the sides of a page can look like a table with all the text of the page in one cell. */
function isPageFrame({ x, left, right, top, bottom, across }: Grid, fragments: Fragment[]): boolean {
  const levels = [top, ...new Set(across.map(line => line.at)), bottom].filter((y, index, all) => !index || all[index - 1]! - y > 3);
  if (x.length > 4 || levels.length > 4) return false;
  const inside = fragments.filter(fragment => middle(fragment) < top && middle(fragment) > bottom && fragment.x1 > left && fragment.x0 < right);
  return x.slice(1).some((x1, column) => levels.slice(1).some((low, band) => {
    const x0 = x[column]!, high = levels[band]!;
    if ((x1 - x0) * (high - low) < (right - left) * (top - bottom) * 0.8) return false;
    const own = inside.filter(fragment => fragment.x0 > x0 - 2 && fragment.x1 < x1 + 2 && middle(fragment) < high && middle(fragment) > low);
    return own.length >= inside.length * 0.9 && groupLines(own).filter(line => line.segments.length >= 3).length >= 4;
  }));
}

/**
 * The names of a list can stand in shaded cells, with no borders in the rows under them. If the columns
 * are so close that the texts of a row look like one text, the borders of the names tell them apart.
 */
function namesDown(grids: Grid[], fragments: Fragment[], across: Rule[]): Grid[] {
  if (grids.length > 60) return grids;
  return grids.map((grid, index) => {
    const { x, left, right, top, bottom } = grid;
    if (x.length < 5 || !grid.across.every(line => top - line.at <= 3 || line.at - bottom <= 3)) return grid;
    const own = fragments.filter(fragment => fragment.x1 > left && fragment.x0 < right), names = own.filter(fragment => middle(fragment) < top && middle(fragment) > bottom);
    if (names.some(({ text }) => VALUE.test(text)) || x.slice(1).filter((x1, column) => names.some(({ x0, text }) => x0 > x[column]! - 2 && x0 < x1 && /\p{L}/u.test(text))).length < (x.length - 1) * 0.7) return grid;
    const end = Math.max(-Infinity, ...grids.filter((other, at) => at !== index && other.top < bottom + 3 && other.left < right && other.right > left).map(other => other.top));
    let low = bottom, close = false;
    for (const line of groupLines(own.filter(fragment => middle(fragment) < bottom && middle(fragment) > end))) {
      const parts = line.fragments.map(fragment => cutInSpaces(fragment, x)), cells = new Set(parts.flatMap(list => list?.map(({ x0 }) => x.findLastIndex(at => at <= x0 + 1)) ?? []));
      // A name can be a text of some words. The values after it have digits.
      if (low - line.y > line.h * 4 || cells.size < 3 || !line.fragments.some(({ text }) => /\d/.test(text)) || parts.some(list => !list || list.slice(1).some(({ text }) => !/\d/.test(text)))) break;
      close ||= line.segments.some(segment => x.some(at => segment.x0 < at - line.h * 0.5 && segment.x1 > at + line.h * 0.5));
      low = line.y - line.h * 0.4;
    }
    if (!close) return grid;
    const levels = across.filter(line => line.at < bottom - 3 && line.at > low - 6 && line.from <= left + 3 && line.to >= right - 3);
    const last = Math.min(low, ...levels.map(line => line.at));
    return { ...grid, bottom: last, across: [...grid.across, ...levels, { at: last, from: left, to: right }].sort((a, b) => b.at - a.at), down: x.map(at => ({ at, from: last, to: top })) };
  });
}

/**
 * The names or the first rows of a list can have borders at the sides of their cells, and the rows
 * under them only a line below each one. The borders go on down, as far as no text runs over them.
 */
function linesDown(grids: Grid[], fragments: Fragment[], across: Rule[]): Grid[] {
  if (grids.length > 60) return grids;
  const taken = new Set<Grid>();
  const isOver = ({ x0, x1, h }: Fragment, x: number[]): boolean => x.some(at => x0 < at - h * 0.3 && x1 > at + h * 0.3);
  const result = grids.map(grid => {
    const { x, left, right, bottom } = grid;
    if (taken.has(grid) || x.length < 5) return grid;
    // Two names in one box have no border between them, so the borders do not tell the cells apart.
    const names = groupLines(fragments.filter(fragment => fragment.x1 > left && fragment.x0 < right && middle(fragment) < grid.top && middle(fragment) > bottom))[0];
    if (names?.segments.some((segment, index) => { const next = names.segments[index + 1]; return next && next.x0 - segment.x1 > names.h * 3 && !x.some(at => at > segment.x1 - 2 && at < next.x0 + 2); })) return grid;
    // The cells of one row can be shaded to mark it.
    const others = grids.filter(other => other !== grid && !taken.has(other) && other.top < bottom + 3 && other.left < right && other.right > left);
    const marked = others.filter(other => other.across.every(line => other.top - line.at <= 3 || line.at - other.bottom <= 3) && other.x.every(at => x.some(border => Math.abs(border - at) <= 8)));
    const end = Math.max(-Infinity, ...others.filter(other => !marked.includes(other)).map(other => other.top));
    const last = grid.across.filter(line => line.at - bottom <= 3);
    const isBorder = (line: Rule): boolean => (line.from <= left + 4 && line.to >= right - 4) || last.some(({ from, to }) => to - from > (right - left) * 0.5 && Math.abs(line.from - from) <= 3 && Math.abs(line.to - to) <= 3);
    const levels = across.filter(line => line.at < bottom - 3 && line.at > end && isBorder(line)).sort((a, b) => b.at - a.at);
    if (!levels.length) return grid;
    const own = fragments.filter(fragment => fragment.x1 > left && fragment.x0 < right && middle(fragment) < bottom);
    let low = bottom, rows = 0, titles: Rule[] = [];
    const added: Rule[] = [];
    for (const line of levels) {
      const above = titles.at(-1)?.at ?? low;
      if (above - line.at <= 3) continue;
      const row = own.filter(fragment => middle(fragment) < above && middle(fragment) > line.at);
      // The cells of the last drawn row can be shaded down to the end of their text only.
      if (!row.length && !rows && low === bottom) { low = line.at; added.push(line); continue; }
      if (!row.length || above - line.at > row[0]!.h * 20 || row.some(fragment => isOver(fragment, x))) break;
      const cells = x.slice(1).filter((x1, column) => row.some(({ x0 }) => x0 > x[column]! - 2 && x0 < x1)).length;
      if (cells >= (rows >= 3 ? 2 : Math.max(3, (x.length - 1) * 0.5)) && row.some(({ text }) => VALUE.test(text))) { added.push(...titles, line); low = line.at; rows += 1; titles = []; }
      // A title can stand between the rows, with more rows under it.
      else if (rows && cells === 1 && titles.length < 2) titles.push(line);
      else break;
    }
    const hasRows = grid.across.some(line => grid.top - line.at > 3 && line.at - bottom > 3);
    if (rows < (hasRows ? 1 : 3)) return grid;
    for (const other of marked) if (other.top > low) taken.add(other);
    return { ...grid, bottom: low, across: [...grid.across, ...added], down: [...grid.down, ...x.map(at => ({ at, from: low, to: bottom }))] };
  });
  return result.filter((_, index) => !taken.has(grids[index]!));
}

/**
 * The parts of one list can stand under each other, and only the first part has borders at the outer
 * columns. These borders hold for the other parts too, if texts stand between them and none runs over them.
 */
function sidesFromAbove(grids: Grid[], fragments: Fragment[]): Grid[] {
  if (grids.length > 60) return grids;
  const result: Grid[] = [];
  for (const grid of grids) {
    const { x, left, right, top, bottom } = grid;
    const above = x.length < 3 ? undefined : result.findLast(other => other.bottom > top - 3 && other.x.length > x.length && other.bottom - top < (other.top - other.bottom) && x.every(at => other.x.some(border => Math.abs(border - at) <= 3)));
    const more = above?.x.filter(at => at < left - 3 || at > right + 3) ?? [];
    if (!more.length || !above) { result.push(grid); continue; }
    const columns = above.x.slice(1).map((x1, index) => ({ x0: above.x[index]!, x1 })).filter(({ x0, x1 }) => x1 < left + 4 || x0 > right - 4);
    const beside = fragments.filter(fragment => middle(fragment) < top && middle(fragment) > bottom && fragment.x1 > above.left && fragment.x0 < above.right && (fragment.x1 < left + 2 || fragment.x0 > right - 2));
    const isFree = !result.some(other => other !== above && other.top > bottom && other.bottom < top && other.left < above.right && other.right > above.left);
    if (!isFree || beside.some(({ x0, x1, h }) => more.some(at => x0 < at - h * 0.3 && x1 > at + h * 0.3)) || !columns.every(({ x0, x1 }) => beside.some(fragment => fragment.x0 > x0 - 2 && fragment.x0 < x1))) { result.push(grid); continue; }
    result.push({ ...grid, x: [...x, ...more].sort((a, b) => a - b), left: Math.min(left, ...more), right: Math.max(right, ...more), down: [...grid.down, ...more.map(at => ({ at, from: bottom, to: top }))] });
  }
  return result;
}

/** Shaded rows with plain rows between them. The borders of the shaded cells go on in the plain rows, if no text there runs over them. */
function joinStripes(grids: Grid[], fragments: Fragment[], across: Rule[]): Grid[] {
  const joined: { grid: Grid; height: number; rows: number }[] = [];
  for (const grid of grids) {
    const height = grid.top - grid.bottom, isStripe = grid.across.every(line => grid.top - line.at <= 3 || line.at - grid.bottom <= 3);
    const last = isStripe ? joined.slice(-50).findLast(({ grid: { x } }) => x.length === grid.x.length && x.every((at, index) => Math.abs(at - grid.x[index]!) <= 1.5)) : undefined;
    const gap = last ? last.grid.bottom - grid.top : 0;
    if (last?.height && gap > 3 && gap <= Math.max(last.height, height) * 2) {
      const between = fragments.filter(fragment => middle(fragment) < last.grid.bottom && middle(fragment) > grid.top && fragment.x1 > grid.left && fragment.x0 < grid.right);
      // A title over the next part of the list is not a part of the plain row.
      const [upper, ...lower] = groupLines(between), isFirst = ({ segments }: Line): boolean => segments[0]!.x0 < grid.x[1]!;
      const titled = upper?.segments.length === 1 && isFirst(upper) && lower.some(isFirst);
      if (between.length > 1 && !titled && !between.some(({ x0, x1, h }) => grid.x.some(at => x0 < at - h * 0.3 && x1 > at + h * 0.3))) {
        const { x, left, right, top, across: levels } = last.grid;
        levels.push(...grid.across);
        last.grid = { x, left, right, top, bottom: grid.bottom, across: levels, down: x.map(at => ({ at, from: grid.bottom, to: top })) };
        last.height = height;
        last.rows = gap;
        continue;
      }
    }
    joined.push({ grid: { ...grid, across: [...grid.across] }, height: isStripe ? height : 0, rows: 0 });
  }
  return joined.map(({ grid: stripes, rows, height }) => {
    if (!rows) return stripes;
    const grid = withPlainRowAbove(stripes, fragments, across, rows);
    // The last plain row stands under the last shaded one.
    const isClosed = across.some(line => Math.abs(line.at - grid.bottom + rows) <= 4 && line.from <= grid.left + 4 && line.to >= grid.right - 4);
    const under = fragments.filter(fragment => middle(fragment) < grid.bottom && middle(fragment) > grid.bottom - rows - (isClosed ? 0 : height * 0.5) && fragment.x1 > grid.left && fragment.x0 < grid.right);
    const low = Math.min(...under.map(fragment => fragment.y));
    const isRow = under.length > 1 && low > grid.bottom - rows && grid.x.slice(1).every((x1, index) => under.some(({ x0 }) => x0 > grid.x[index]! - 1 && x0 < x1)) && !under.some(({ x0, x1, h }) => grid.x.some(at => x0 < at - h * 0.3 && x1 > at + h * 0.3));
    if (!isRow) return grid;
    const bottom = grid.bottom - rows;
    return { ...grid, bottom, across: [...grid.across, { at: bottom, from: grid.left, to: grid.right }], down: grid.down.map(line => ({ ...line, from: bottom })) };
  });
}

/** The first plain row can stand over the first shaded one, under a drawn line or the bar of a title. */
function withPlainRowAbove(grid: Grid, fragments: Fragment[], across: Rule[], height: number): Grid {
  const top = across.find(line => line.at > grid.top + height * 0.6 && line.at < grid.top + height * 1.4 && line.from <= grid.left + 4 && line.to >= grid.right - 4)?.at;
  if (top === undefined) return grid;
  const row = fragments.filter(fragment => middle(fragment) > grid.top && middle(fragment) < top && fragment.x1 > grid.left && fragment.x0 < grid.right);
  const cells = grid.x.slice(1).filter((x1, index) => row.some(({ x0 }) => x0 > grid.x[index]! - 1 && x0 < x1)).length;
  if (cells < 3 || cells < grid.x.length - 2 || !(row.some(({ x0 }) => x0 < grid.x[1]!) && row.some(({ text }) => VALUE.test(text))) || row.some(({ x0, x1, h }) => grid.x.some(at => x0 < at - h * 0.3 && x1 > at + h * 0.3))) return grid;
  return { ...grid, top, across: [{ at: top, from: grid.left, to: grid.right }, ...grid.across], down: grid.down.map(line => ({ ...line, to: top })) };
}

/**
 * Parts of one table that stand side by side, with a narrow empty space between them. Their rows are
 * in step down to the last one. Lists that stand side by side have the same names.
 */
function joinBeside(grids: Grid[], fragments: Fragment[]): Grid[] {
  if (grids.length < 2 || grids.length > 60) return grids;
  const levelsOf = ({ across }: Grid): number[] => [...new Set(across.map(line => Math.round(line.at)))];
  const namesOf = ({ left, right, top, bottom }: Grid): { names: string[]; h: number } => {
    const inside = fragments.filter(fragment => fragment.x0 > left - 2 && fragment.x1 < right + 2 && middle(fragment) < top && middle(fragment) > bottom);
    const first = inside.reduce((most, { text, y }) => VALUE.test(text) ? Math.max(most, y) : most, -Infinity);
    return { names: inside.filter(({ text, y, h }) => y > first + h * 0.5 && /\p{L}{3}/u.test(text)).map(({ text }) => text), h: percentile(inside.map(({ h }) => h), 0.5) };
  };
  const joined: { grid: Grid; names: string[]; h: number }[] = [];
  for (const grid of [...grids].sort((a, b) => a.left - b.left)) {
    const levels = levelsOf(grid), own = namesOf(grid);
    const part = levels.length < 6 ? undefined : joined.find(({ grid: other, names, h }) => {
      if (names.length < 2 || grid.left < other.right || grid.left - other.right > h * 2 || Math.abs(grid.bottom - other.bottom) > 2) return false;
      // The names of one part can have more lines between them than the names of the other part.
      const before = levelsOf(other), both = levels.filter(at => before.some(y => Math.abs(y - at) <= 1)), top = Math.max(...both) + 1;
      return both.length >= 6 && both.length >= Math.max(...[before, levels].map(list => list.filter(at => at <= top).length)) * 0.9 && !own.names.some(name => names.includes(name));
    });
    if (part) {
      const { grid: { x, left, top, bottom, across, down } } = part;
      part.grid = { x: [...x, ...grid.x], left, right: grid.right, top: Math.max(top, grid.top), bottom, across: [...across, ...grid.across].sort((a, b) => b.at - a.at), down: [...down, ...grid.down] };
    } else joined.push({ grid, ...own });
  }
  return joined.map(({ grid }) => grid).sort((a, b) => b.top - a.top);
}

interface PageBox { x0: number; x1: number; top: number; bottom: number }

/**
 * Drawn lines can divide a page in boxes with a table of its own in each, as in a flyer. Gives the
 * boxes if a line down stands between two tables that have a title of their own, or rows that are not in step.
 */
function layoutBoxes(fragments: Fragment[], { across, down }: PageRules): PageBox[] {
  if (!fragments.length) return [];
  const x0 = Math.min(...fragments.map(fragment => fragment.x0)), x1 = Math.max(...fragments.map(fragment => fragment.x1));
  const long = across.filter(line => line.to - line.from >= (x1 - x0) * 0.4);
  if (long.length < 2 || long.length > 200) return [];
  const all = groupLines(fragments);
  const rowsIn = (box: PageBox): { rows: number[]; titled: boolean } => {
    const rows: number[] = [], sizes: number[] = [];
    let largest = 0;
    for (const { y, fragments: list } of all) {
      if (y > box.top || y < box.bottom) continue;
      const inside = list.filter(fragment => fragment.x0 >= box.x0 - 1 && fragment.x1 <= box.x1 + 1);
      const pieces = inside.filter((fragment, index) => !index || fragment.x0 - inside[index - 1]!.x1 > fragment.h * 0.5);
      if (pieces.length >= 3 && inside.some(({ text }) => VALUE.test(text))) { rows.push(y); sizes.push(percentile(inside.map(({ h }) => h), 0.5)); }
      else if (!rows.length) for (const { h, text } of inside) if (/\p{L}{3}/u.test(text)) largest = Math.max(largest, h);
    }
    return { rows, titled: rows.length > 0 && largest >= percentile(sizes, 0.5) * 1.3 };
  };
  let split = false;
  const cut = (box: PageBox, depth: number): PageBox[] => {
    if (depth > 4) return [box];
    const levels = long.filter(line => line.at < box.top - 10 && line.at > box.bottom + 10 && line.from <= box.x0 + 4 && line.to >= box.x1 - 4).map(line => line.at).sort((a, b) => b - a);
    const boxes: PageBox[] = [];
    let open: PageBox | null = null;
    for (const [index, bottom] of [...levels, box.bottom].entries()) {
      const band = { ...box, top: levels[index - 1] ?? box.top, bottom };
      const borders = [...new Set(down.filter(line => line.at > box.x0 + 30 && line.at < box.x1 - 30 && line.from <= bottom + 4 && line.to >= band.top - 4).map(line => line.at))].sort((a, b) => a - b);
      const parts = [box.x0, ...borders].map((left, part) => ({ ...band, x0: left, x1: borders[part] ?? box.x1 }));
      const tables = parts.map(rowsIn).filter(({ rows }) => rows.length);
      const inStep = tables.slice(1).some(({ rows }, part) => rows.filter(y => tables[part]!.rows.some(other => Math.abs(other - y) <= 1.5)).length > Math.min(rows.length, tables[part]!.rows.length) * 0.5);
      if (tables.length > 1 && (!inStep || tables.every(({ titled }) => titled))) {
        split = true;
        boxes.push(...parts.flatMap(part => cut(part, depth + 1)));
        open = null;
      } else if (open) open.bottom = bottom; else { open = band; boxes.push(open); }
    }
    return boxes;
  };
  const boxes = cut({ x0: Math.min(...long.map(line => line.from)), x1: Math.max(...long.map(line => line.to)), top: Math.max(...long.map(line => line.at)), bottom: Math.min(...long.map(line => line.at)) }, 0);
  return split && boxes.length <= 40 ? boxes : [];
}

/** The lines in a box. The sides of the box are left out, unless the lines in it go on to them. */
function rulesIn({ across, down }: PageRules, { x0, x1, top, bottom }: PageBox): PageRules {
  const clip = (lines: Rule[], low: number, high: number, from: number, to: number): Rule[] => lines.filter(line => line.at >= low - 3 && line.at <= high + 3 && line.to > from + 3 && line.from < to - 3).map(line => ({ at: line.at, from: Math.max(line.from, from), to: Math.min(line.to, to) }));
  const own = { across: clip(across, bottom, top, x0, x1), down: clip(down, x0, x1, bottom, top) };
  const inner = own.down.filter(line => line.at > x0 + 3 && line.at < x1 - 3);
  if (inner.length > 1 && inner.filter(line => line.from < bottom + 3 || line.to > top - 3).length > inner.length * 0.5) return own;
  return { across: own.across.filter(line => line.at > bottom + 3 && line.at < top - 3), down: inner };
}

/** `seams` are the places where a list goes on beside itself. A text over a seam is not the title of the rows under it. */
function detectTables(fragments: Fragment[], turned: Turned[], rules: PageRules, header?: string, seams: number[] = []): PageTable[] {
  const boxes = layoutBoxes(fragments, rules);
  if (boxes.length) {
    const isIn = (box: PageBox) => (fragment: Fragment): boolean => { const x = (fragment.x0 + fragment.x1) / 2, y = middle(fragment); return x >= box.x0 && x < box.x1 && y < box.top && y >= box.bottom; };
    const outside = fragments.filter(fragment => !boxes.some(box => isIn(box)(fragment)));
    return [...boxes.flatMap(box => detectTables(fragments.filter(isIn(box)), [], rulesIn(rules, box), header)), ...detectTables(outside, turned, NO_RULES, header)];
  }
  const drawn = findGrids(rules).filter(grid => !isPageFrame(grid, fragments));
  const grids = joinBeside(sidesFromAbove(namesDown(linesDown(joinStripes(drawn, fragments, rules.across), fragments, rules.across), fragments, rules.across), fragments), fragments);
  const { splits: lists, whole } = zonesOf(grids, rules.across);
  const lines = lists.length || grids.length ? [] : groupLines(fragments);
  const prose = proseSplits(lines);
  const copies = lists.length || prose.length ? null : copiesOf(lines);
  if (copies) {
    const isRow = ({ x0, y }: Fragment): boolean => y < copies.top && y > copies.bottom && x0 >= copies.starts[0]! - 3.5 && x0 < copies.end - 3.5;
    const { moved, seams: own } = underEachOther(fragments.filter(isRow), copies);
    const list = detectTables(moved, [], NO_RULES, header, own);
    if (list.length) return [...list, ...detectTables(fragments.filter(fragment => !isRow(fragment)), turned, rules, header)];
  }
  const splits = lists.length ? lists : prose.length ? prose : listSplits(lines);
  const edges = [-Infinity, ...splits, Infinity];
  const tables: PageTable[] = [];
  const isWhole = (y: number): boolean => whole.some(part => y < part.top + 1 && y > part.bottom - 1);
  const read = (inside: Fragment[], own: Grid[], left: number, right: number): PageTable[] => {
    const across = rules.across.filter(line => line.to > left && line.from < right);
    const cuts = across.filter(line => line.to - line.from > 60);
    return zoneTables(inside, own, cuts, across, turned, prose.length > 0, header).flatMap(block => {
      if (block.rest) return [{ rows: block.rows, header: 'none' as const }];
      // A short line under the label of a group divides the names of that group only.
      const divided = (upper: Row, lower: Row): boolean => cuts.some(cut => cut.at < upper.bottom && cut.at > lower.top && upper.cells.every((cell, column) => !cell || (cut.from < block.columns[column]!.x1 && cut.to > block.columns[column]!.x0)));
      const all = nameByTurned(settleHeader(block.rows, divided), block.columns, turned);
      return all.header === 'first' ? splitAtNames(all.rows).map(rows => ({ rows, header: all.header })) : [all];
    }).map(({ rows: all, header }) => {
      const kept = all.filter(row => !row.end), rows = joinCurrency(kept, header === 'first');
      const ends = all.flatMap((row, index) => row.end ? [index - all.slice(0, index).filter(({ end }) => end).length] : []);
      for (const seam of seams) { const at = kept.findIndex(row => row.top <= seam + 1); if (at > 0 && filled(kept[at - 1]!.cells) === 1) ends.push(at); }
      ends.sort((a, b) => a - b);
      return { top: kept[0]!.top + kept[0]!.h, ...(header === 'first' ? foldRepeats(rows, ends) : { rows, ends }), orders: new Set(kept.flatMap(row => row.orders)), header };
    });
  };
  for (let zone = 0; zone + 1 < edges.length; zone++) {
    const left = edges[zone]!, right = edges[zone + 1]!;
    const within = (x0: number, x1: number): boolean => (x0 + x1) / 2 >= left && (x0 + x1) / 2 < right;
    const inside = fragments.filter(({ x0, x1, h, y }) => within(x0, x1) && !isWhole(y) && !splits.some(split => x0 < split - h && x1 > split + h));
    for (const table of read(inside, grids.filter(grid => within(grid.left, grid.right) && !isWhole((grid.top + grid.bottom) / 2)), left, right)) {
      const previous = lists.length ? tables.at(-1) : undefined;
      if (!previous || !joinHalves(previous, table)) tables.push(table);
    }
  }
  for (const part of whole) tables.push(...read(fragments.filter(({ y }) => y < part.top + 1 && y > part.bottom - 1), grids.filter(grid => (grid.top + grid.bottom) / 2 < part.top && (grid.top + grid.bottom) / 2 > part.bottom), -Infinity, Infinity));
  return tables;
}

/** Two halves of one list have the same header. One half can have a column of marks that the other half does not need. */
function joinHalves(table: PageTable, next: PageTable): boolean {
  const [head, other] = [table.rows[0]!, next.rows[0]!];
  if (table.header !== next.header) return false;
  // A text under the last row of the first half is not the title of the second half.
  const start = table.rows.length, ends = filled(table.rows.at(-1)!) === 1 ? [start] : [], names = table.header === 'none' ? 0 : 1;
  if (table.header === 'none' ? head.length === other.length : head.length === other.length && headerKey(head) === headerKey(other)) table.rows.push(...next.rows.slice(table.header === 'none' ? 0 : 1));
  else {
    const columns = table.header === 'first' ? alignHeaders(head, other) : null;
    if (!columns) return false;
    table.rows = [...table.rows.map(row => columns.map(({ a }) => row[a] ?? '')), ...next.rows.slice(1).map(row => columns.map(({ b }) => row[b] ?? ''))];
  }
  table.ends.push(...ends, ...next.ends.map(index => index - names + start));
  for (const order of next.orders) table.orders.add(order);
  return true;
}

function textLines(items: TextItem[], skip: Set<number>): { text: string; y: number | undefined }[] {
  const lines: { text: string; y: number | undefined }[] = [];
  let line = '', lastY: number | undefined, lineY: number | undefined;
  const flush = (): void => {
    if (line.trim()) lines.push({ text: line.trim(), y: lineY });
    line = '';
    lineY = undefined;
  };
  items.forEach((item, order) => {
    if (typeof item.str !== 'string' || skip.has(order)) return;
    const y = item.transform?.[5];
    if (item.str.trim()) {
      if (line && lastY !== undefined && y !== undefined && Math.abs(y - lastY) > 1) flush();
      line = line ? `${line} ${item.str}` : item.str;
      lineY ??= y;
    }
    if (item.hasEOL) { flush(); lastY = undefined; } else if (item.str.trim()) lastY = y;
  });
  flush();
  return lines;
}

const NO_RULES: PageRules = { across: [], down: [] };

/** `previous` describes the last table of the page before this one. */
export function pageToMarkdown(items: TextItem[], previous: { header: string; width: number } | null = null, rules: PageRules = NO_RULES): { text: string; tableCount: number; heads: { rows: number; header?: 'first' | 'none'; ends: number[] }[]; unread: number; last: { header: string; width: number } | null } {
  const printed = toFragments(items), copies = findCopies(printed);
  const fragments = clip(printed.filter(fragment => !copies.has(fragment)));
  const tables = detectTables(fragments, turnedTexts(items), rules, previous?.header);
  const placed = new Map<object, PageTable>();
  const consumed = new Set(tables.flatMap(table => [...table.orders]));
  for (const [copy, host] of copies) if (consumed.has(host.order)) consumed.add(copy.order);
  const blocks: { text: string; y: number | undefined; inline: boolean }[] = textLines(items, consumed).map(line => ({ text: line.text, y: line.y, inline: true }));
  for (const table of tables) {
    const at = blocks.findIndex(block => block.y !== undefined && block.y < table.top);
    const block = { text: markdownTable(table.rows), y: table.top, inline: false };
    if (at < 0) blocks.push(block); else blocks.splice(at, 0, block);
    placed.set(block, table);
  }
  const ordered = blocks.flatMap(block => placed.get(block) ?? []);
  const text = blocks.reduce((out, block, index) => {
    if (!index) return block.text;
    return out + (block.inline && blocks[index - 1]!.inline ? '\n' : '\n\n') + block.text;
  }, '');
  const last = tables.at(-1);
  // Lines with as many parts as the table before them can be rows that were read as text.
  const unread = previous && !tables.length ? groupLines(fragments).filter(line => line.segments.length >= 2 && line.segments.length === previous.width).length : 0;
  return { text, tableCount: tables.length, heads: ordered.map(table => ({ rows: table.rows.length, header: table.header, ends: table.ends })), unread, last: last ? { header: headerKey(last.rows[0]!), width: last.rows[0]!.length } : null };
}

/** The lines of a page from top to bottom. Each segment is a run of text with its x range. */
export function pageLines(items: TextItem[]): Segment[][] {
  return groupLines(toFragments(items)).map(line => line.segments.map(({ text, x0, x1 }) => ({ text: text.replace(/\s+/g, ' '), x0, x1 })));
}

/** A piece of text on a page. A reader tells by its number which cell it belongs to. `y0` is the upper edge, from the top of the page. */
export interface Piece { id: number; text: string; x0: number; x1: number; y0: number; y1: number; turned?: boolean }
/** A drawn line: its place, and the parts of it that are drawn. */
export interface Drawn { at: number; parts: [from: number, to: number][] }
/** The pieces of a page in lines from top to bottom, and the turned texts as the last line. `across` and `down` are the drawn lines and the edges of shades. */
export interface PagePieces { page: number; width: number; height: number; lines: Piece[][]; across: Drawn[]; down: Drawn[] }

/** A page with more drawn lines than this is a drawing, and only the longest ones are kept. */
const MOST_DRAWN = 120;

/** The drawn lines at almost the same place are one line. Short marks are left out. */
function drawnLines(rules: Rule[], place: (at: number) => number): Drawn[] {
  const lines: Drawn[] = [];
  for (const { at, from, to } of rules.map(rule => ({ ...rule, at: place(rule.at) })).filter(({ from, to }) => to - from >= 8).sort((a, b) => a.at - b.at || a.from - b.from)) {
    const line = lines.at(-1);
    if (line && at - line.at <= 1.5) line.parts.push([from, to]); else lines.push({ at, parts: [[from, to]] });
  }
  for (const line of lines) {
    const parts: [number, number][] = [];
    for (const [from, to] of line.parts.sort((a, b) => a[0] - b[0])) {
      const last = parts.at(-1);
      if (last && from <= last[1] + 3) last[1] = Math.max(last[1], to); else parts.push([from, to]);
    }
    line.parts = parts;
  }
  const length = ({ parts }: Drawn): number => parts.reduce((sum, [from, to]) => sum + to - from, 0);
  const least = lines.length > MOST_DRAWN ? lines.map(length).sort((a, b) => b - a)[MOST_DRAWN]! : 0;
  return lines.filter(line => length(line) > least);
}

/** Programs can put a whole row in one text, with many spaces between its cells. */
function cutAtWideSpaces(fragment: Fragment): Fragment[] {
  if (!/\S\s{2,}\S/.test(fragment.text)) return [fragment];
  const width = (fragment.x1 - fragment.x0) / fragment.text.length;
  return [...fragment.text.matchAll(/\S+(?:\s\S+)*/g)].map(({ 0: text, index }) => ({ ...fragment, text, x0: fragment.x0 + index * width, x1: fragment.x0 + (index + text.length) * width }));
}

/** Text with letters and without digits. */
const isWords = (text: string): boolean => /\p{L}/u.test(text) && !/\d/.test(text);

/** The text of a page in numbered pieces. A piece ends at a gap that is wider than a space, where the font changes, and at a space beside a number. */
export function pagePieces(items: TextItem[], page: number, width: number, height: number, rules: PageRules = NO_RULES): PagePieces {
  const printed = toFragments(items), copies = findCopies(printed);
  let id = 0;
  const lines = groupLines(clip(printed.filter(fragment => !copies.has(fragment))).flatMap(cutAtWideSpaces)).map(({ fragments }) => {
    const pieces: (Piece & { h: number })[] = [];
    let last: Fragment | null = null;
    for (const fragment of fragments) {
      const piece = pieces.at(-1), gap = last ? fragment.x0 - last.x1 : Infinity;
      const joins = last && piece && gap > fragment.h * -0.5 && (touches(last, fragment, piece.h) || (gap <= fragment.h * 0.35 && fragment.font === last.font && isWords(fragment.text) && isWords(last.text)));
      if (joins) { piece.text += (touches(last!, fragment, piece.h) ? '' : ' ') + fragment.text; piece.x1 = Math.max(piece.x1, fragment.x1); piece.y0 = Math.min(piece.y0, height - fragment.y - fragment.h * 0.75); }
      else pieces.push({ id: 0, text: fragment.text, x0: fragment.x0, x1: fragment.x1, y0: height - fragment.y - fragment.h * 0.75, y1: height - fragment.y + fragment.h * 0.2, h: fragment.h });
      last = fragment;
    }
    return pieces.map(({ h, ...piece }): Piece => ({ ...piece, id: ++id }));
  });
  const turned = turnedTexts(items).map(({ text, at, top, bottom, h }): Piece => ({ id: ++id, text, x0: at - h / 2, x1: at + h / 2, y0: height - top, y1: height - bottom, turned: true }));
  const upsideDown = (line: Drawn): Drawn => ({ at: line.at, parts: line.parts.map(([from, to]): [number, number] => [height - to, height - from]).reverse() });
  return { page, width, height, lines: turned.length ? [...lines, turned] : lines, across: drawnLines(rules.across, y => height - y), down: drawnLines(rules.down, x => x).map(upsideDown) };
}
