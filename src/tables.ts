// Turns raw rows into a table with named columns: finds title and header rows, gives every
// column a unique name, joins PDF tables that continue across pages, and marks rows that do
// not line up with the header.
import { AdapterError } from './errors.js';
import type { Cell, Row, Table } from './types.js';
import { isBlank, readNumber, toText } from './ops.js';
import { describes, hasOnlyKnownWords, normalizeName, PART_NAME, readsLikeColumnName } from './names.js';

export interface RawTable {
  heading?: string | null;
  kind: Table['kind'];
  sheet?: string | null;
  page?: number | null;
  rows: Cell[][];
  rowNumbers?: number[];
  pages?: (number | null)[];
  /** Horizontal merges: a label in `from` covers the columns up to `to`. */
  merges?: { rowIndex: number; from: number; to: number }[];
  /** The font and the fill of the first cell with a value in each row. "b" at the start says that the font is bold. */
  faces?: string[];
  /** The columns whose numbers have the format of a currency. */
  money?: number[];
  notes?: string[];
  review?: Table['review'];
  /** The reader already knows whether the first row is a header, so nothing is detected. */
  header?: 'first' | 'none';
  /** The reader knows the titles between the rows, so a long one is a title too. */
  titled?: boolean;
  /** The title that stands over the table and is not in `rows`. */
  titles?: string[];
  /** The row number of the header, if the table was cut out of a wider one. */
  headerRow?: number;
  /** The position in the source of the first column of `rows`, if the table was cut out of a wider one. */
  firstColumn?: number;
  /** The title over this list, if the lists beside it have other titles. It holds for each record. */
  section?: string;
  /** The rows that have a text over them that is not a title. The section title above does not hold for them. */
  sectionEnds?: number[];
  /** A reason for each row that cannot be used. */
  problems?: (string | undefined)[];
  /**
   * The reader knows the role of each row, so nothing is detected. `positions` has the column of the source for each
   * column, or -1. `named` is false if the names in the first row are not from the file, and `proposed` has the columns
   * whose own name is not from there. `sections` has the titles over each row, for one level or two, and `titleProblems`
   * the reason for each row whose title is not certain.
   */
  settled?: { positions: number[]; named: boolean; proposed: number[]; sections: (string | null)[][]; titleProblems?: (string | undefined)[] };
}

const NUMERIC = /^[-+(]?\s*(?:\p{Sc}|EUR|USD|GBP|CHF)?\s*-?\d[\d,.\s]*\)?\s*(?:[%\p{Sc}]|EUR|USD|GBP|CHF)?$/u;
const DATE = /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}\b/;
const YEAR = /^(19|20)\d\d$/;
const EMAIL = /\S@\S+\.\S/;
/** "Tel: 0123 456789", "Email: shop@example.com" or "Website: www.example.com" in the head of a letter. */
const CONTACT = /^(?:tel(?:ephone)?|phone|fax|mob(?:ile)?|e-?mail|web(?:site)?|www)\b[\s.:：]*[^\s:：]*(?:\d{3}|@|\.\p{L}{2})/iu;

const text = (cell: Cell | undefined): string => toText(cell).replace(/\s+/g, ' ').trim();
const isValue = (cell: Cell | undefined): boolean => {
  if (isBlank(cell)) return false;
  if (typeof cell === 'boolean') return true;
  const value = text(cell);
  return !YEAR.test(value) && (NUMERIC.test(value) || DATE.test(value));
};
const countFilled = (cells: Cell[]): number => cells.reduce<number>((sum, cell) => sum + (isBlank(cell) ? 0 : 1), 0);
const looksLikeData = (cells: Cell[]): boolean => countFilled(cells) > 0 && cells.filter(isValue).length * 2 >= countFilled(cells);
const sameRow = (a: Cell[], b: Cell[]): boolean => a.length === b.length && a.every((cell, index) => text(cell) === text(b[index]));

function uniqueLabels(labels: string[], positions: number[]): string[] {
  const seen = new Set<string>();
  return labels.map((label, index) => {
    const base = label || `Column ${positions[index]! + 1}`;
    let name = base;
    for (let count = 2; seen.has(name); count++) name = `${base} (${count})`;
    seen.add(name);
    return name;
  });
}

type Line = { cells: Cell[]; rawIndex: number };

// Labels such as 1 to 12 under one merged "Months" label: at least three, each one higher.
function countsUp(first: Cell[], next: Cell[]): boolean {
  const at = next.flatMap((cell, index) => isValue(cell) ? [index] : []);
  return at.length >= 3 && at.every((column, index) => {
    const value = Number(text(next[column]));
    return Number.isInteger(value) && (index === 0 || (column === at[index - 1]! + 1 && value === Number(text(next[column - 1])) + 1 && isBlank(first[column])));
  });
}

// A second header row must complete the first one. A plain data row under a header with one
// blank label must not become part of the column names, because names can leave the process.
function completesHeader(first: Cell[], next: Cell[], merged: boolean): boolean {
  if (next.some(isValue) && !(merged && countsUp(first, next))) return false;
  // A line such as "Total | 194.50" above the names is not a row of names.
  if (countFilled(first) <= 2 && first.some((cell, index) => isValue(cell) && isBlank(next[index]))) return false;
  if (!first.some((cell, index) => isBlank(cell) && !isBlank(next[index]))) return false;
  const labels = next.map(text).filter(Boolean);
  const repeats = new Set(labels).size < labels.length;
  const standsAlone = first.some((cell, index) => !isBlank(cell) && (isBlank(next[index]) || text(cell) === text(next[index])));
  const clash = first.some((cell, index) => {
    if (isBlank(cell) || isBlank(next[index]) || text(cell) === text(next[index])) return false;
    return !(index + 1 < first.length && isBlank(first[index + 1])); // a group label has a gap on its right
  });
  // A row of a few group labels over a complete row of names.
  const sparse = countFilled(first) * 2 < first.length && countFilled(next) === next.length;
  return (merged || repeats || standsAlone || sparse) && !clash;
}

/**
 * "Name | Size and price (merged over three columns) | Total" over "| 4" | 1G | 2-5G | 0": different texts below a merged
 * label are names, and a record has a value in its first columns. A 0 beside them comes from a formula.
 */
function standsUnderMerged(first: Cell[], next: Cell[], groups: number[]): boolean {
  const seen = new Map<number, Set<string>>();
  let filled = 0, blank = 0;
  for (let column = 0; column < next.length; column++) {
    const cell = next[column], group = groups[column]!;
    if (isBlank(cell)) { if (group < 0 && !isBlank(first[column])) blank += 1; continue; }
    if (group < 0) { if (isZero(cell!)) continue; return false; }
    const names = seen.get(group) ?? new Set<string>();
    if (isValue(cell) || names.has(text(cell))) return false;
    seen.set(group, names.add(text(cell)));
    filled += 1;
  }
  return blank > 0 && filled >= 2 && [...seen.values()].every(names => names.size >= 2);
}

/** For each column, the number of the merged label above it in this row, or -1. */
function mergedAbove(raw: RawTable, used: number[], rawIndex: number): number[] {
  const merges = raw.merges?.filter(merge => merge.rowIndex === rawIndex && merge.to > merge.from) ?? [];
  return used.map(column => merges.findIndex(({ from, to }) => column >= from && column <= to));
}

// "System | System | Product | | | Storage |" over a full row of names that are all different: the groups say nothing that
// the names need. A label of a group comes again, or it has a gap on its right.
function standsUnderGroups(first: Cell[], next: Cell[]): boolean {
  if (!couldBeNames(next)) return false;
  const times = new Map<string, number>();
  for (const cell of first) if (!isBlank(cell)) times.set(text(cell), (times.get(text(cell)) ?? 0) + 1);
  let labels = 0, groups = 0, names = 0, known = 0;
  for (let column = 0; column < next.length; column++) {
    const above = first[column], name = next[column];
    if (!isBlank(name)) {
      names += 1;
      if (readsLikeColumnName(text(name))) known += 1;
    }
    if (isBlank(above)) continue;
    if (isBlank(name)) return false; // a name of its own
    labels += 1;
    if (times.get(text(above))! > 1 || (column + 1 < next.length && isBlank(first[column + 1]) && !isBlank(next[column + 1]))) groups += 1;
  }
  return groups >= 2 && groups * 2 >= labels && names * 4 >= next.length * 3 && known >= 3 && known * 3 >= names;
}

const nameKey = (cell: Cell | undefined): string => text(cell).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') || text(cell);

const rowNumberOf = (raw: RawTable, line: Line): number => raw.rowNumbers?.[line.rawIndex] ?? line.rawIndex + 1;
/** True if blank rows stand between two lines. */
const isApart = (raw: RawTable, above: Line, line: Line): boolean => line.rawIndex > above.rawIndex + 1 || rowNumberOf(raw, line) > rowNumberOf(raw, above) + 1;
/** True if a line comes after a blank row or a title. */
const startsBlock = (raw: RawTable, above: Line, line: Line): boolean => isApart(raw, above, line) || countFilled(above.cells) === 1;

// A header that comes again can leave out a name.
function repeatsNames(header: Cell[], cells: Cell[]): boolean {
  if (!couldBeNames(cells)) return false;
  let same = 0;
  for (let column = 0; column < cells.length; column++) {
    if (isBlank(cells[column])) continue;
    if (isBlank(header[column]) || nameKey(cells[column]) !== nameKey(header[column])) return false;
    same += 1;
  }
  return same >= 3 && same >= countFilled(header) * 0.8;
}

/** A cell such as "R1, R2," goes on in the next row if that row has nothing but the rest of the list. */
function joinContinued(lines: Line[], raw: RawTable): Line[] {
  const joined: Line[] = [];
  let last: Line | undefined;
  let list: { column: number; parts: string[] } | null = null;
  // The parts are joined at the end, so that the time for a long list grows with its length only.
  const close = (): void => {
    if (!list) return;
    const { column, parts } = list;
    const cells = [...joined.at(-1)!.cells];
    cells[column] = parts.join(/[,;]\s/.test(parts[0]!) ? ' ' : '');
    joined[joined.length - 1] = { ...joined.at(-1)!, cells };
    list = null;
  };
  for (const line of lines) {
    const above = joined.at(-1);
    const next = last && !isApart(raw, last, line) && !raw.problems?.[line.rawIndex] && !raw.problems?.[above!.rawIndex] && countFilled(line.cells) === 1 ? line.cells.findIndex(cell => !isBlank(cell)) : -1;
    const start: Cell | undefined = next < 0 ? null : list && list.column === next ? list.parts.at(-1)! : list ? null : above!.cells[next];
    last = line;
    if (typeof start === 'string' && /[,;]$/.test(start.trimEnd()) && (list || countFilled(above!.cells) > 1)) {
      list ??= { column: next, parts: [start.trimEnd()] };
      list.parts.push(text(line.cells[next]));
    } else {
      close();
      joined.push(line);
    }
  }
  close();
  return joined;
}

function headerLabels(header: Line[], width: number, merges: NonNullable<RawTable['merges']>, used: number[]): string[] {
  const last = header.at(-1)!.cells.map(text);
  const repeats = (label: string): boolean => Boolean(label) && last.filter(item => item === label).length > 1;
  const levels = header.map((line, level) => {
    const labels = line.cells.map(text);
    const covers = merges.filter(merge => merge.rowIndex === line.rawIndex);
    if (level === header.length - 1) {
      // One name that is merged over two columns names both.
      if (header.length === 1) for (const { from, to } of covers) for (let column = 1; column < width; column++) if (!labels[column] && used[column]! > from && used[column]! <= to) labels[column] = labels[column - 1]!;
      return labels;
    }
    for (let column = 1; column < width; column++) {
      if (labels[column] || !labels[column - 1]) continue;
      const source = used[column]!;
      const covered = covers.some(merge => source > merge.from && source <= merge.to);
      if (covered || (!covers.length && repeats(last[column]!))) labels[column] = labels[column - 1]!;
    }
    return labels;
  });
  return Array.from({ length: width }, (_, column) => {
    const parts = levels.map(level => level[column]!).filter(Boolean);
    return parts.filter((part, index) => part !== parts[index - 1]).join(' ');
  });
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function trimmedLength(cells: Cell[]): number {
  let length = cells.length;
  while (length && isBlank(cells[length - 1])) length -= 1;
  return length;
}

/** One value over a later column is a title if more of them follow, or a blank row. Else it can be a group label. */
function isTitleInside(lines: Line[], at: number, raw: RawTable): boolean {
  const single = (index: number): number => index >= 0 && countFilled(lines[index]!.cells) === 1 ? lines[index]!.cells.findIndex(cell => !isBlank(cell)) : -1;
  const column = single(at);
  if (column < 1 || isValue(lines[at]!.cells[column])) return false;
  const next = lines.slice(at + 1, at + 4).find(line => countFilled(line.cells) > 1)?.cells;
  if (!next || looksLikeData(next)) return false;
  if (single(at + 1) === column || single(at - 1) === column || isApart(raw, lines[at]!, lines[at + 1]!)) return true;
  // One value over the first name, or over all names but the first, says nothing about a single column.
  const { cells, rawIndex } = lines[at]!;
  const coversAll = raw.merges?.some(merge => merge.rowIndex === rawIndex && merge.to - merge.from >= cells.length - 1 - column);
  return Boolean((coversAll && column === 1) || column === next.findIndex(cell => !isBlank(cell))) && couldBeNames(next) && readLikeNames(next, 1 / 2);
}

const FORM_LINES = 20;
/**
 * The line after a form such as "Date: | 12 May | Checked by: | Ines", or `start` if there is no form.
 * The names of the columns must follow, and no line of the form can have more cells.
 */
function afterForm(lines: Line[], start: number, raw: RawTable): number {
  let widestLine = 0, labeled = 0, gap = false;
  for (let at = start; at < lines.length - 1 && at <= start + FORM_LINES; at++) {
    const { cells } = lines[at]!;
    const filled = countFilled(cells);
    const hasLabel = cells.some(cell => typeof cell === 'string' && /[:：]$/.test(cell.trimEnd()));
    // A form that stands apart from the names is a table of its own. So is a form with a blank row inside, unless the names go over all of its columns.
    if (at > start && isApart(raw, lines[at - 1]!, lines[at]!)) { if (!hasLabel) return start; gap = true; }
    if (gap && !hasLabel && filled < cells.length) return start;
    if (labeled && !hasLabel && filled >= widestLine && filled >= 3 && couldBeNames(cells) && readLikeNames(cells)) return at;
    if (!hasLabel && filled > 2) return start;
    if (hasLabel) labeled += 1;
    widestLine = Math.max(widestLine, filled);
  }
  return start;
}

/**
 * The line with a full row of column names below a few lines with little in them, such as a caption, a
 * legend, or the labels of groups. Null if there is none, or if the lines above are a table of their own.
 */
function namesBelow(lines: Line[], start: number, end: number, raw: RawTable): number | null {
  let widestLine = 0, names = false, values = false, letter = false;
  for (let at = start; at < lines.length - 1 && at <= start + FORM_LINES; at++) {
    const { cells } = lines[at]!;
    const filled = countFilled(cells);
    // A letterhead can hold a date or a phone number, and it can have a line that is almost as full as the names.
    if (at > start && (names || (values && !letter)) && isApart(raw, lines[at - 1]!, lines[at]!)) return null;
    if (at >= end && filled >= 4 && (filled >= widestLine * 2 || (letter && filled > widestLine && readLikeNames(cells, 1 / 2))) && couldBeNames(cells, true)
      && (readLikeNames(cells, letter ? 1 / 2 : 2 / 3) || wordsOverValues(cells, lines.slice(at + 1, at + 201).map(line => line.cells)) >= 2)) return at;
    widestLine = Math.max(widestLine, filled);
    // Long texts and addresses are the head of a letter. Short names or values can be a table of their own.
    const words = cells.map(text).filter(Boolean);
    const contact = words.some((word, index) => CONTACT.test(word) || CONTACT.test(`${word} ${words[index + 1] ?? ''}`));
    // "Company | Name: | Ann Lee" is a line of a form.
    const label = words.some(word => /[:：]$/.test(word)) && !words.every(word => /[:：]$/.test(word));
    names ||= filled > 1 && !contact && !label && couldBeNames(cells);
    values ||= filled > 1 && cells.some(isValue);
    letter ||= contact;
  }
  return null;
}

/** "Spring sale | Updated 10/6 | https://shop.example" stands above the names. */
function isAddressLine(cells: Cell[], next: Cell[]): boolean {
  if (!cells.some(cell => isLink(text(cell)) || EMAIL.test(text(cell)))) return false;
  const known = (line: Cell[]): number => line.filter(cell => !isBlank(cell) && readsLikeColumnName(text(cell))).length;
  return known(next) >= 2 && known(next) > known(cells) && known(next) * 2 >= countFilled(next) && !next.some(isValue);
}

const FEWEST_RECORDS = 5;
/**
 * True if the first line is a record and no row of names: each column with numbers has a number there too, or nothing,
 * and other columns have the text of that line again below it. Without a number, many lines must share a text with it.
 */
function startsWithRecord(lines: Line[]): boolean {
  const [first, ...rest] = lines;
  const names = first!.cells.map(text), filled = names.filter(Boolean).length;
  // Names that come again as a row are the header of the next block.
  const body = rest.slice(0, 1000).filter(({ cells }) => cells.filter((cell, column) => names[column] && text(cell) === names[column]).length < filled * 0.6);
  let numbers = 0, again = 0;
  const alike = new Set<Line>();
  for (const [column, cell] of first!.cells.entries()) {
    const below = body.map(line => line.cells[column]).filter(value => !isBlank(value));
    const values = below.filter(isValue).length;
    if (below.length >= FEWEST_RECORDS && values >= below.length * 0.8) {
      if (isBlank(cell)) continue;
      if (!isValue(cell)) return false;
      numbers += 1;
    } else if (/\p{L}/u.test(names[column]!) && names[column]!.length > 1) {
      const same = body.filter(line => text(line.cells[column]) === names[column]);
      if (same.length) again += 1;
      for (const line of same) alike.add(line);
    }
  }
  return again > 0 && (numbers > 0 || (again >= 2 && alike.size >= body.length * 0.2));
}

export type HeaderRows = Record<string, number | 'none'>;

const TOP_LINES = 60;
/** The header of the table. An error of the spreadsheet, such as #REF!, is no title and no name of a column. The records keep it. */
function findHeader(lines: Line[], raw: RawTable, used: number[], forced: number | 'none' | undefined): HeaderFound {
  const typical = median(lines.slice(0, 200).map(line => countFilled(line.cells)));
  const found = headerOf(lines, raw, used, forced, typical);
  if (forced !== undefined || !found.header.some(line => line.cells.some(isError))) return found;
  const clean = lines.map((line, index) => index < TOP_LINES && line.cells.some(isError) ? { ...line, cells: line.cells.map(cell => isError(cell) ? null : cell) } : line);
  const again = headerOf(clean, raw, used, forced, typical);
  // A record with nothing but a name and an error must not become a title.
  if (again.body.length < found.body.length * 0.9 && lines.length > FORM_LINES) return found;
  return { ...again, titles: again.titles.filter(Boolean), body: again.body.length ? lines.slice(-again.body.length) : [] };
}

interface HeaderFound { titles: string[]; header: Line[]; body: Line[]; headerless: boolean }

function headerOf(lines: Line[], raw: RawTable, used: number[], forced: number | 'none' | undefined, typical: number): HeaderFound {
  if (forced === undefined && raw.header === 'first' && lines.length) return { titles: raw.titles ?? [], header: [lines[0]!], body: lines.slice(1), headerless: false };
  if (forced === 'none' || (forced === undefined && raw.header === 'none')) return { titles: raw.titles ?? [], header: [], body: lines, headerless: true };
  if (forced !== undefined) {
    const at = lines.findIndex(line => rowNumberOf(raw, line) === forced);
    if (at >= 0) return { titles: [...(raw.titles ?? []), ...lines.slice(0, at).map(line => line.cells.map(text).filter(Boolean).join(' '))], header: [lines[at]!], body: lines.slice(at + 1), headerless: false };
    throw new AdapterError('INVALID_INPUT', `headerRows: the table has no row ${forced} with a value.`);
  }
  const titles: string[] = [...(raw.titles ?? [])];
  let start = 0;
  while (start < lines.length - 1 && start < 30) {
    const cells = lines[start]!.cells;
    const filled = countFilled(cells);
    if (!filled) { start += 1; continue; }
    // A title or a short "Company: X" line above the table. A group label starts in a later column.
    const above = cells.length >= 2 && !isBlank(cells[0]) && !isValue(cells[0]) && (filled === 1 || (typical >= 5 && filled <= 2 && filled < typical / 2));
    // The result of a formula over one of the names, such as a multiplier.
    const next = lines[start + 1]!.cells;
    const result = filled === 1 && cells.some(isValue) && countFilled(next) >= 3 && couldBeNames(next, true) && readLikeNames(next, 1 / 2);
    if (!above && !result && !isTitleInside(lines, start, raw)) break;
    titles.push(cells.map(text).filter(Boolean).join(' '));
    start += 1;
  }
  for (const end = afterForm(lines, start, raw); start < end; start++) titles.push(lines[start]!.cells.map(text).filter(Boolean).join(' '));
  if (start < lines.length - 2 && isAddressLine(lines[start]!.cells, lines[start + 1]!.cells)) titles.push(lines[start++]!.cells.map(text).filter(Boolean).join(' '));
  const rest = lines.slice(start);
  if (rest.length > 1 && looksLikeData(rest[0]!.cells) && looksLikeData(rest[1]!.cells)) return { titles, header: [], body: rest, headerless: true };
  if (rest.length > FEWEST_RECORDS && startsWithRecord(rest)) return { titles, header: [], body: rest, headerless: true };
  let header = rest.slice(0, 1);
  let groups = 0;
  const merged = (line: Line | undefined): boolean => Boolean(line && raw.merges?.some(merge => merge.rowIndex === line.rawIndex));
  while (header.length && header.length < 3 && rest.length > header.length + 1) {
    const next = rest[header.length]!;
    const soFar = header.at(-1)!.cells.map((_, column) => header.map(line => line.cells[column]).find(cell => !isBlank(cell)) ?? null);
    if (standsUnderGroups(soFar, next.cells)) {
      groups = header.length;
      titles.push(...header.map(line => line.cells.map(text).filter(Boolean).join(' ')));
      header = [next];
      break;
    }
    if (completesHeader(soFar, next.cells, header.some(merged))) header.push(next);
    else if (header.length === 1 && merged(header[0]) && standsUnderMerged(soFar, next.cells, mergedAbove(raw, used, header[0]!.rawIndex))) {
      header.push({ ...next, cells: next.cells.map(cell => isZero(cell) ? null : cell) });
      break;
    } else break;
  }
  start += groups;
  const below = namesBelow(lines, start, start + header.length, raw);
  if (below !== null) {
    for (; start < below; start++) titles.push(lines[start]!.cells.map(text).filter(Boolean).join(' '));
    return { titles, header: [lines[below]!], body: lines.slice(below + 1), headerless: false };
  }
  return { titles, header, body: rest.slice(groups + header.length), headerless: false };
}

/** The rows with a value, without the columns that have no value in any row. */
function usedLines(raw: RawTable): { lines: Line[]; used: number[] } {
  let width = 0;
  for (const row of raw.rows) width = Math.max(width, row.length);
  const usedFlags = new Array<boolean>(width).fill(false);
  const lines: Line[] = [];
  raw.rows.forEach((cells, rawIndex) => {
    let any = false;
    for (let column = 0; column < cells.length; column++) if (!isBlank(cells[column])) { usedFlags[column] = true; any = true; }
    if (any || raw.kind === 'json' || raw.problems?.[rawIndex]) lines.push({ cells, rawIndex });
  });
  const used = usedFlags.flatMap((flag, column) => flag ? [column] : []);
  const dense = used.length === width;
  for (const line of lines) {
    if (!dense || line.cells.length !== width) line.cells = used.map(column => line.cells[column] ?? null);
  }
  return { lines, used };
}

/** The header, or the row that the caller chose by the label or the id of the table. */
function chosenHeader(lines: Line[], raw: RawTable, used: number[], id: string, headerRows: HeaderRows): ReturnType<typeof findHeader> {
  const chosen = (label: string | null | undefined): number | 'none' | undefined => label && Object.hasOwn(headerRows, label) ? headerRows[label] : undefined;
  const own = chosen(raw.heading) ?? chosen(id);
  let found = findHeader(lines, raw, used, own);
  if (own === undefined && raw.headerRow !== undefined && !(found.header.length && rowNumberOf(raw, found.header.at(-1)!) === raw.headerRow)) found = findHeader(lines, raw, used, raw.headerRow);
  // Without a heading, the first title is the label that the caller sees.
  const byTitle = raw.heading || own !== undefined ? undefined : chosen(found.titles[0]);
  return byTitle === undefined ? found : findHeader(lines, raw, used, byTitle);
}

/**
 * True if merged cells hold the rows of the header together: "Price" covers "Feb" and "Mar" below it, and "Name" goes down
 * over both rows. No record is merged with the names above it.
 */
function mergedHeader(header: Line[], merges: NonNullable<RawTable['merges']>, used: number[]): boolean {
  return header.slice(1).every((line, index) => {
    const above = header[index]!, covers = merges.filter(merge => merge.rowIndex === above.rawIndex);
    const down = line.cells.map((cell, column) => !isBlank(cell) && text(cell) === text(above.cells[column]));
    return down.some(Boolean) && line.cells.every((cell, column) => isBlank(cell) || down[column] || covers.some(({ from, to }) => used[column]! >= from && used[column]! <= to));
  });
}

/**
 * The rows of a CSV file that end before the header does because the writer left out empty cells at the end. Such rows
 * all have the same number of cells. One short row, or rows of several lengths, can be the parts of a damaged record.
 */
export function endEarly(rows: Cell[][], expected: number): { rows: Set<number>; length: number } | null {
  const short = rows.flatMap((row, index) => row.length < expected && countFilled(row) > 2 ? [index] : []);
  const length = short.length >= 3 ? rows[short[0]!]!.length : 0;
  if (length * 2 <= expected + 1 || short.some(index => rows[index]!.length !== length)) return null;
  const kind = (cell: Cell | undefined): string => isValue(cell!) ? 'value' : /^https?:/i.test(text(cell)) ? 'link' : 'text';
  const whole = rows.filter(row => row.length >= expected).slice(0, 1000);
  const kinds = Array.from({ length }, (_, column) => {
    const filled = whole.map(row => row[column]).filter(cell => !isBlank(cell)).map(kind);
    return ['value', 'link', 'text'].find(item => filled.length >= 3 && filled.filter(other => other === item).length >= filled.length * 0.9);
  });
  return { rows: new Set(short.filter(index => kinds.every((item, column) => !item || isBlank(rows[index]![column]) || kind(rows[index]![column]) === item))), length };
}

/** How many cells are words over a column of numbers or dates. A record has a value of its column there. */
function wordsOverValues(cells: Cell[], below: Cell[][]): number {
  return cells.filter((cell, column) => {
    if (typeof cell !== 'string' || isBlank(cell) || isValue(cell)) return false;
    const filled = below.map(row => row[column]).filter(value => !isBlank(value));
    return filled.length >= 3 && filled.filter(isValue).length >= filled.length * 0.8;
  }).length;
}

export function normalizeTable(raw: RawTable, id: string, headerRows: HeaderRows = {}): Table {
  const notes = [...(raw.notes ?? [])];
  const { lines, used } = usedLines(raw);
  const { titles, header, body, headerless } = chosenHeader(lines, raw, used, id, headerRows);
  if (headerless) notes.push('No header row was found, so columns were numbered.');
  if (header.length > 1) notes.push(`The header was combined from ${header.length} rows.`);
  const labels = headerless ? used.map(() => '') : headerLabels(header, used.length, raw.merges ?? [], used);
  const columns = uniqueLabels(labels, used);
  if (!headerless && columns.some((column, index) => labels[index] && column !== labels[index])) notes.push('Columns with the same name were numbered.');

  const money = new Set(raw.money);
  const amounts = columns.filter((_, index) => money.has(used[index]!) && !MONEY_NAME.test(normalizeName(labels[index]!)));
  if (amounts.length) notes.push(`${MONEY_NOTE}${amounts.map(name => JSON.stringify(name)).join(', ')}.`);

  const records = body.filter((line, index) => !header.some(({ cells }) => sameRow(cells, line.cells) || (index > 0 && startsBlock(raw, body[index - 1]!, line) && repeatsNames(cells, line.cells))));
  if (records.length < body.length) notes.push(`${body.length - records.length} repeated header rows were skipped.`);
  const data = raw.kind === 'json' || raw.kind === 'list' ? records : joinContinued(records, raw);
  if (data.length < records.length) notes.push(`${records.length - data.length} rows continue a list in the row above, such as "R1, R2,", so they were joined to it.`);

  // Rows with a different number of cells than the header can hold values under the wrong name.
  const ragged = raw.kind !== 'sheet' && raw.kind !== 'json' && raw.kind !== 'list';
  const sourceRows = header.length ? header.map(line => raw.rows[line.rawIndex]!) : null;
  const typicalWidth = sourceRows || !ragged ? 0 : median(data.slice(0, 500).map(line => raw.rows[line.rawIndex]!.length));
  // A blank label at the end counts if a row has a value under it.
  const expected = sourceRows ? Math.max(...sourceRows.map(trimmedLength), Math.min(widest(sourceRows), (used.at(-1) ?? 0) + 1)) : typicalWidth;
  // One more delimiter at the end of every record is harmless. On a single record it means a shift.
  const widestAllowed = sourceRows ? widest(sourceRows) : typicalWidth;
  const evenWidth = ragged ? data.every(line => raw.rows[line.rawIndex]!.length === raw.rows[data[0]!.rawIndex]!.length) : true;
  let misaligned = 0;
  const early = sourceRows && raw.kind === 'delimited' ? endEarly(data.map(line => raw.problems?.[line.rawIndex] ? [] : raw.rows[line.rawIndex]!), expected) : null;
  const rows: Row[] = data.map(({ cells, rawIndex }, index) => {
    const row: Row = { row: raw.rowNumbers?.[rawIndex] ?? rawIndex + 1, page: raw.pages?.[rawIndex] ?? raw.page ?? null, cells };
    if (raw.problems?.[rawIndex]) row.problem = raw.problems[rawIndex];
    else if (ragged) {
      const source = raw.rows[rawIndex]!;
      if ((source.length < expected && !early?.rows.has(index)) || trimmedLength(source) > widestAllowed || (source.length > widestAllowed && !evenWidth)) {
        row.problem = `The row has ${source.length} cells and the header has ${expected}`;
        misaligned += 1;
      }
    }
    return row;
  });
  if (misaligned) notes.push(`${misaligned} rows have a different number of cells than the header, so they cannot be converted.`);

  if (early?.rows.size) notes.push(`${early.rows.size} rows have only the first ${early.length} of ${expected} cells. The missing cells are read as empty.`);

  const faces = raw.faces && data.map(line => raw.faces![line.rawIndex]!);
  const summaries = raw.settled ? 0 : markSummaries(rows, faces);
  if (summaries) notes.push(`${summaries} rows look like section labels or totals and not records, so they are set aside.`);
  const pictures = raw.settled ? 0 : markPictures(rows, columns);
  if (pictures) notes.push(`${pictures === 1 ? '1 row holds' : `${pictures} rows hold`} only another picture of the product above, so ${pictures === 1 ? 'it is' : 'they are'} set aside.`);

  const cycle = new Set(header.at(-1)?.cells.map(text).filter(Boolean)).size;
  const names = header.at(-1)?.cells.map(text).filter(Boolean) ?? [];
  const grouped = header.at(-1)?.cells.some(isValue) || (cycle >= 2 && names.length >= cycle * 2 && names.every((name, index) => index < cycle || name === names[index - cycle]));
  // A header joined from two rows without clear evidence can hold the first record.
  // A header with few names is often a letterhead or a form above the table.
  const nameless = (header.length === 1 ? header[0]!.cells : labels).filter(isBlank).length;
  const unnamed = !headerless && !raw.header && nameless * 2 > labels.length;
  const first200 = data.slice(0, 200).map(line => line.cells);
  const overValues = (lines: Line[]): boolean => lines.every(line => wordsOverValues(line.cells, first200) >= 2);
  const joinedByChance = header.length > 1 && !grouped && !mergedHeader(header, raw.merges ?? [], used) && !overValues(header.slice(1));
  // A column can hold its own name, such as "MI" over a state that is always MI.
  const repeated = (): boolean => labels.some((name, index) => name && data.slice(0, 1000).some(line => text(line.cells[index]) === name)) && !overValues(header.slice(-1));
  const headerSuspect = !raw.settled && (unnamed || (!headerless && (joinedByChance || labels.some(name => isValue(name) || EMAIL.test(name)) || repeated())));
  if (headerSuspect) notes.push(unnamed ? 'Most columns have no name. Check the header row, or set headerRows.' : 'The header row looks like data. Check it, or set headerRows.');

  const first = header.at(-1);
  const sections = raw.kind === 'json' || raw.settled ? null : sectionTitles(rows, titles, new Set(data.map(line => line.rawIndex)), data, body, raw, faces);
  let sectionColumn: string | undefined;
  if (sections) {
    const titled = sections.findIndex(section => section !== null);
    if (sections.some((section, index) => index > titled && !section && !rows[index]!.problem)) notes.push('A long text stands between the rows, and it is not clear if it is a title. The rows below it have no section.');
  }
  const proposedNames = used.flatMap((column, index) => raw.settled?.proposed.includes(column) ? [columns[index]!] : []);
  if (raw.settled?.sections.length) data.forEach((line, index) => { const problem = raw.settled!.titleProblems?.[line.rawIndex]; if (problem) rows[index]!.titleProblem = problem; });
  const levels = raw.settled ? raw.settled.sections.map(titles => data.map(line => titles[line.rawIndex] ?? null)) : sections ? [sections] : [];
  for (const [level, titles] of levels.entries()) {
    // A masked request hides the name of the first section column if it is a text of the file. The second one has a fixed name.
    const shared = level ? null : sharedLabel(titles);
    const name = shared ? uniqueLabels([...columns, shared], [...used, -1]).at(-1)! : (level ? ['Subsection'] : ['Section', 'Section title']).find(name => !columns.includes(name)) ?? uniqueLabels([...columns, 'Section'], [...used, -1]).at(-1)!;
    sectionColumn ??= name;
    columns.push(name);
    rows.forEach((row, index) => { const title = titles[index] ?? null; row.cells = [...row.cells, shared && title ? title.slice(title.indexOf(':') + 1).trim() : title]; });
    notes.push(`The column "${name}" was added. It repeats the ${level ? 'second ' : ''}section title above each row.`);
  }
  return {
    id,
    label: raw.heading || titles[0] || id,
    kind: raw.kind,
    sheet: raw.sheet ?? null,
    headerRow: first && raw.settled?.named !== false ? raw.rowNumbers?.[first.rawIndex] ?? first.rawIndex + 1 : null,
    headerSuspect,
    titles,
    columns,
    columnIndexes: [...used.map(column => raw.settled?.positions[column] ?? column + (raw.firstColumn ?? 0)), ...levels.map(() => -1)],
    ...(sectionColumn ? { sectionColumn } : {}),
    ...(proposedNames.length ? { proposedNames } : {}),
    rows,
    notes,
    review: raw.review ?? null
  };
}

const MONEY_NAME = /\b(?:prices?|costs?|amounts?|totals?|sum|value|rate|msrp|rrp)\b/;
/** The start of the note about columns that hold money, although their names do not say so. */
export const MONEY_NOTE = 'These columns have the format of an amount of money: ';

const TOTAL = /^(?:(?:grand|report|page|section)\s+)?(?:sub-?\s?)?totals?$/i;
const TOTAL_START = /^(?:(?:grand|report|page|section)\s+)?(?:sub-?\s?)?totals?\b/i;

const LONGEST_LONE_NAME = 60;
const NOTE_LENGTH = 40;
const LONE_VALUE = 'The row holds only one value, so it looks like a section label and not a record';
const LONE_WITH_ZEROS = 'The row holds only one value and zeros, and it has the format of a section label and not of a record';
const TITLE_WITH_NOTE = 'The row has the format of a section label and not of a record';
const TITLE_WITH_SUM = 'The row holds the sum of the rows below it, so it looks like a section label and not a record';

/**
 * Says for each row if it has the font and the fill of a record or of a title. A title has the face of a row with
 * one value that no usual record has. Without such titles, the faces of a sheet say nothing.
 */
function faceRoles(rows: Row[], filled: number[], faces: string[] | undefined): (index: number) => 'record' | 'title' | 'plain' | null {
  if (!faces) return () => null;
  const records = new Map<string, number>(), singles = new Set<string>();
  let total = 0;
  rows.forEach((_, index) => {
    const face = faces[index]!;
    if (filled[index]! > 1) { records.set(face, (records.get(face) ?? 0) + 1); total += 1; } else if (face.startsWith('b')) singles.add(face);
  });
  const usual = (face: string): boolean => (records.get(face) ?? 0) >= Math.max(3, total * 0.05);
  const titles = new Set([...singles].filter(face => !usual(face)));
  const count = (test: (face: string) => boolean): number => rows.filter((_, index) => test(faces[index]!)).length;
  if (count(face => titles.has(face)) > count(usual)) return () => null;
  return index => !titles.size ? null : usual(faces[index]!) ? 'record' : titles.has(faces[index]!) ? 'title' : faces[index]!.startsWith('b') ? null : 'plain';
}

/** The columns with a value, for a row with one text and one number or a few. Null for each other row. */
function labelShape(cells: Cell[]): string | null {
  const at = cells.flatMap((cell, column) => isBlank(cell) ? [] : [column]);
  return at.length > 1 && !isValue(cells[at[0]!]) && at.slice(1).every(column => typeof cells[column] === 'number' || NUMERIC.test(text(cells[column]))) ? at.join() : null;
}

const isZero = (cell: Cell): boolean => cell === 0 || /^0(?:[.,]0+)?$/.test(text(cell));

function amountOf(cell: Cell | undefined): number {
  if (isBlank(cell)) return 0;
  if (typeof cell === 'number') return cell;
  const read = readNumber(text(cell)) ?? readNumber(text(cell), ',');
  return read ? Number(read.digits) * (read.negative ? -1 : 1) : 0;
}

const MOST_SHAPES = 5;
/**
 * The rows with a title and the sum of the amounts below it, as in "Small tools | 1,809.39". Two such sums must be right,
 * and more than half of them. Then each row with the same cells filled is a title of this kind.
 */
function titlesWithSum(rows: Row[], filled: number[], typical: number): Set<number> {
  const found = new Set<number>(), sparse = rows.flatMap((row, index) => {
    const shape = !row.problem && filled[index]! <= Math.max(2, typical / 2) && filled[index]! < typical ? labelShape(row.cells) : null;
    return shape ? [{ index, shape, columns: shape.split(',').slice(1).map(Number) }] : [];
  });
  const groups = new Map<string, typeof sparse>();
  for (const item of sparse) { const group = groups.get(item.shape); if (group) group.push(item); else groups.set(item.shape, [item]); }
  for (const group of [...groups.values()].sort((a, b) => b.length - a.length).slice(0, MOST_SHAPES)) {
    if (group.length < 2 || group.length * 2 > rows.length) continue;
    for (const column of group[0]!.columns) {
      const checks = group.map(({ index }, at) => {
        const end = group[at + 1]?.index ?? rows.length, own = amountOf(rows[index]!.cells[column]);
        const fits = (): boolean => Math.abs(own - sum) <= 0.011;
        let sum = 0, parts = 0, right = false;
        for (let next = index + 1; next < end && !right; next++) {
          // A name alone can be the title of the next section.
          if (rows[next]!.problem) { right = parts >= 2 && fits(); continue; }
          const amount = amountOf(rows[next]!.cells[column]);
          sum += amount;
          if (amount) parts += 1;
        }
        return { index, right: right || fits(), parts };
      });
      const proven = checks.filter(({ right, parts }) => right && parts >= 2).length;
      if (proven >= 2 && checks.filter(({ right }) => right).length >= checks.length * 0.6) for (const { index } of checks) found.add(index);
    }
  }
  return found;
}

/** Marks section labels, subtotals and totals. They stay in the table, but they are not records. */
function markSummaries(rows: Row[], faces?: string[]): number {
  if (rows.length < 2) return 0;
  const filled = rows.map(row => countFilled(row.cells));
  // A formula that was copied over the whole sheet gives 0 beside a title.
  const solid = faces ? rows.map((row, index) => row.cells.filter(cell => !isBlank(cell) && !isZero(cell)).length || filled[index]!) : filled;
  const face = faceRoles(rows, solid, faces);
  const typical = [...filled].sort((a, b) => a - b)[Math.floor(rows.length * 0.75)]!;
  const lastFull = filled.findLastIndex(count => count > 1);
  // If nearly every record has a number, a row without one is a title.
  const full = faces ? rows.filter((_, index) => filled[index]! > 1).slice(0, 1000) : [];
  const loneNames = full.length > 0 && full[0]!.cells.every((_, column) => !column || full.filter(row => isValue(row.cells[column])).length < full.length * 0.5);
  let marked = 0;
  rows.forEach((row, index) => {
    if (row.problem) return;
    const first = text(row.cells.find(cell => !isBlank(cell)));
    if (!/\p{L}/u.test(first)) return;
    const label = first.replace(/\s*:$/, '');
    const sparse = filled[index]! < typical;
    const summary = TOTAL.test(label) || (sparse && (TOTAL_START.test(label) || first.endsWith(':')));
    // A name alone is a record if it looks like the records, and the titles of this sheet do not. A line right below a title is a note.
    const role = face(index);
    const titled = role === 'title' && !isBlank(row.cells[0]) && (filled[index] === 1 || (filled[index] === 2 && row.cells.some((cell, column) => column && typeof cell === 'string' && cell.length >= NOTE_LENGTH)));
    const named = loneNames && filled[index] === 1 && (role === 'record' || role === 'plain') && index > 0 && !rows[index - 1]!.problem && !isBlank(row.cells[0]) && first.length <= LONGEST_LONE_NAME && index < lastFull;
    if (!summary && !titled && !(filled[index] === 1 && typical >= 3 && !named)) return;
    row.problem = summary ? 'The row looks like a subtotal or a total and not a record'
      : filled[index] === 1 ? LONE_VALUE : TITLE_WITH_NOTE;
    marked += 1;
  });
  const lone = new Set(rows.flatMap(row => row.problem === LONE_VALUE ? [row.cells.findIndex(cell => !isBlank(cell))] : []));
  if (faces && typical >= 3) rows.forEach((row, index) => {
    if (row.problem || solid[index] !== 1 || filled[index] === 1 || filled[index]! > typical / 2 || face(index) !== 'title') return;
    const column = row.cells.findIndex(cell => !isBlank(cell) && !isZero(cell));
    if (!lone.has(column) || !/\p{L}/u.test(text(row.cells[column]))) return;
    row.problem = LONE_WITH_ZEROS;
    marked += 1;
  });
  marked -= keepLongRuns(rows, lastFull);
  for (const index of titlesWithSum(rows, filled, typical)) { rows[index]!.problem = TITLE_WITH_SUM; marked += 1; }
  return marked;
}

const LONGEST_RUN = 4;
/** Titles can stand one below the other, a group over its parts. Many names in a row are records without other values. */
function keepLongRuns(rows: Row[], lastFull: number): number {
  let kept = 0;
  for (let from = 0; from < lastFull; from++) {
    const column = rows[from]!.problem === LONE_VALUE ? rows[from]!.cells.findIndex(cell => !isBlank(cell)) : -1;
    if (column < 0) continue;
    let to = from + 1;
    while (to < lastFull && rows[to]!.problem === LONE_VALUE && !isBlank(rows[to]!.cells[column]) && rows[to]!.row === rows[to - 1]!.row + 1) to += 1;
    const names = rows.slice(from, to).map(row => text(row.cells[column]));
    if (names.length > LONGEST_RUN && names.every(name => name.length <= LONGEST_LONE_NAME && !isError(name) && !SENTENCE.test(name) && !/^\*|:$/.test(name))) {
      for (const row of rows.slice(from, to)) delete row.problem;
      kept += names.length;
    }
    from = to - 1;
  }
  return kept;
}

const PICTURE = /\b(?:images?|img|pictures?|photos?|thumbnails?)\b/;
const isLink = (value: string): boolean => /^(?:(?:https?:)?\/\/|www\.)\S+$/i.test(value) || /^\S+\.(?:jpe?g|png|gif|webp|svg|avif)$/i.test(value);

/** The export of a shop repeats the key of a product for each further picture. Such a row holds no record. */
function markPictures(rows: Row[], columns: string[]): number {
  const pictures = new Set(columns.flatMap((name, index) => index && PICTURE.test(normalizeName(name)) ? [index] : []));
  const links = [...pictures].filter(column => { const values = rows.map(row => text(row.cells[column])).filter(Boolean); return values.length > 0 && values.filter(isLink).length >= values.length * 0.8; });
  if (!links.length) return 0;
  const found = rows.filter((row, index) => index > 0 && !row.problem && !isBlank(row.cells[0]) && text(row.cells[0]) === text(rows[index - 1]!.cells[0])
    && links.some(column => !isBlank(row.cells[column])) && row.cells.every((cell, column) => !column || isBlank(cell) || pictures.has(column)));
  // A list of pictures has no other columns.
  const extra = new Set(found), others = rows.filter(row => !row.problem && !extra.has(row));
  if (columns.filter((_, column) => column && !pictures.has(column) && others.filter(row => !isBlank(row.cells[column])).length * 2 >= others.length).length < 3) return 0;
  for (const row of found) row.problem = 'The row holds only another picture of the product above, so it is not a record';
  return found.length;
}

const CONTINUED = /\s?[([]\s?(?:continued|cont['’]?d|cont)\.?\s?[)\]]|(?:\s?-)?\s(?:continued|cont['’]?d|cont\.)$/gi;

const LONGEST_TITLE = 100;
/** A longer text is a title only if it does not read like a sentence, such as the name of a product with its details. */
const LONGEST_NAME = 300;
const SENTENCE = /[.;:,]$|\p{Ll}[.;] \p{Lu}/u;

/** "Category", if every title in use reads "Category: ...". Then it is the name, and the rest is the value. */
function sharedLabel(sections: (string | null)[]): string | null {
  let label: string | null = null;
  for (const title of new Set(sections)) {
    if (title === null) continue;
    const own = /^([^:/]{2,40}):\s*[^:\s/][^:]*$/.exec(title)?.[1]!.trim();
    // "Elbow: 90° long" and "Elbow: 45° short" are names of items, and "Category: Bolts" is a category.
    if (own && !readsLikeColumnName(own) && /:\s*\d[\d.,\s]*[^\d.,\s]/.test(title)) return null;
    if (!own || !/^\p{L}/u.test(own) || (label !== null && nameKey(own) !== nameKey(label))) return null;
    label ??= own;
  }
  return label;
}

/**
 * "Code | Description | Price" with the section titles in the column "Description". Gives that column if a record follows each
 * of the lone texts, and if they are bold, stand after a blank row or have other capitals than the records. Otherwise 0.
 */
function titleColumn(rows: Row[], faces?: string[]): number {
  const last = rows.findLastIndex(row => !row.problem), groups = new Map<number, number[]>();
  rows.forEach((row, index) => {
    if ((row.problem !== LONE_VALUE && row.problem !== LONE_WITH_ZEROS) || index > last || !index) return;
    const column = row.cells.findIndex(cell => !isBlank(cell) && !isZero(cell)), group = groups.get(column);
    if (group) group.push(index); else groups.set(column, [index]);
  });
  const [column, lone] = [...groups].sort((a, b) => b[1].length - a[1].length)[0] ?? [0, []];
  if (!column || lone.length < 2 || (groups.get(0)?.length ?? 0) > 1) return 0;
  const records = rows.flatMap((row, index) => row.problem ? [] : [index]), alone = new Set(lone);
  const share = (indexes: number[], test: (index: number) => boolean): number => indexes.filter(test).length / (indexes.length || 1);
  const value = (index: number): string => text(rows[index]!.cells[column]);
  if (share(records, index => /\p{L}/u.test(value(index))) < 0.8 || share(lone, index => !rows[index + 1]!.problem || alone.has(index + 1)) < 0.9) return 0;
  const differs = (test: (index: number) => boolean): boolean => share(lone, test) >= 0.8 && share(records, test) <= 0.3;
  const inCapitals = (index: number): boolean => /^[^\p{L}]*\p{Lu}{2,}(?!\p{Ll})/u.test(value(index));
  const afterBlank = (index: number): boolean => index > 0 && rows[index]!.page === rows[index - 1]!.page && rows[index]!.row - rows[index - 1]!.row > 1;
  return (faces && differs(index => faces[index]!.startsWith('b'))) || differs(afterBlank) || Math.abs(share(lone, inCapitals) - share(records, inCapitals)) >= 0.7 ? column : 0;
}

/**
 * The section title above each row, or null if the table has fewer than two sections. A long text that is
 * not a title ends the section above it, because the rows below it can belong to another one. A row with
 * a reason in `problems` is still a record, but a person must look at it.
 */
function sectionTitles(rows: Row[], titles: string[], kept: Set<number>, data: Line[], body: Line[], { sectionEnds: breaks = [], problems = [], titled, section: over }: RawTable, faces?: string[]): (string | null)[] | null {
  const ends = new Set<Row>();
  // Titles with a sum can stand over a later column. Then a name alone in that column is a title too if it has their capitals.
  const summed = rows.filter(row => row.problem === TITLE_WITH_SUM), nameColumn = summed.length ? summed[0]!.cells.findIndex(cell => !isBlank(cell)) : 0;
  const isUpper = (value: string): boolean => value === value.toUpperCase() && value !== value.toLowerCase();
  const inCapitals = summed.length > 0 && summed.every(row => isUpper(text(row.cells[nameColumn])));
  const lead = summed.length ? 0 : titleColumn(rows, faces);
  const labelText = (row: Row): string | null => {
    if (!row.problem || (isBlank(row.cells[lead]) && !summed.length)) return null;
    const filled = row.cells.filter(cell => !isBlank(cell) && (row.problem !== LONE_WITH_ZEROS || !isZero(cell)));
    if (row.problem === TITLE_WITH_SUM) return text(filled[0]);
    if (summed.length) {
      const alone = text(row.cells[nameColumn]);
      if (filled.length !== 1 || !alone || TOTAL_START.test(alone)) return null;
      if (inCapitals) return isUpper(alone) ? alone : null;
      // A name alone can be a product or a title of its own.
      ends.add(row);
      return null;
    }
    // "Category:" and "Bolts" can stand in two cells.
    const pair = filled.length === 2 && text(filled[0]).endsWith(':') && !isValue(filled[1]);
    if (filled.length !== 1 && !pair && row.problem !== TITLE_WITH_NOTE) return null;
    const value = (row.problem === TITLE_WITH_NOTE ? filled.slice(0, 1) : filled).map(text).join(' ').replace(/\s?:$/, '');
    // A notice between two rows is not a title.
    return TOTAL_START.test(value) || value.startsWith('*') || isLink(value) ? null : value;
  };
  const isProse = (value: string): boolean => value.length > LONGEST_TITLE && SENTENCE.test(value);
  // "Part No. 108 ..." and "Part No. 110 ..." are titles, so "Part No. 109 ..." with a sentence is one too.
  const firstWords = (value: string): string => value.split(/\s+/, 2).join(' ').toLowerCase();
  const series = new Map<string, number>();
  for (const row of rows) { const value = labelText(row); if (value && !isProse(value)) series.set(firstWords(value), (series.get(firstWords(value)) ?? 0) + 1); }
  const label = (row: Row): string | null => {
    const value = labelText(row);
    if (value === null) return null;
    if (value.length > LONGEST_NAME || (!titled && isProse(value) && (series.get(firstWords(value)) ?? 0) < 2)) { ends.add(row); return null; }
    return value.replace(CONTINUED, '').trim() || null;
  };
  // If the header comes again under a section title, the title over the first header is a section title too.
  const headerAfter = new Set(body.flatMap((line, index) => index && !kept.has(line.rawIndex) ? [body[index - 1]!.rawIndex] : []));
  let section: string | null = over ?? (rows.some((row, index) => label(row) && headerAfter.has(data[index]!.rawIndex)) ? titles.at(-1)?.replace(CONTINUED, '').trim() || null : null);
  let open = false, next = 0, bold = false;
  const used = new Set<string>();
  const result = rows.map((row, index) => {
    for (; next < breaks.length && breaks[next]! <= data[index]!.rawIndex; next++) section = null;
    const title = label(row);
    // A plain line below a bold title is a note about the section.
    const isBold = Boolean(faces?.[index]?.startsWith('b'));
    if (title && open && bold && !isBold) return null;
    if (title) bold = isBold;
    if (title) section = open && section !== title ? `${section} / ${title}` : title;
    else if (ends.has(row)) section = null;
    else if (section && (!row.problem || problems[data[index]!.rawIndex])) used.add(section);
    open = Boolean(title);
    return title ? null : section;
  });
  return used.size >= (over ? 1 : 2) ? result : null;
}

const widest = (rows: Cell[][]): number => rows.reduce((width, row) => Math.max(width, row.length), 0);

// A first row of names over a column of values is a header, so a new table starts there.
function startsWithHeader(rows: Cell[][]): boolean {
  const [first, ...rest] = rows;
  return Boolean(first) && rest.length > 0 && !first!.some(isValue) && first!.some((cell, column) => {
    const below = rest.map(cells => cells[column]).filter(value => !isBlank(value));
    return !isBlank(cell) && below.length > 0 && below.filter(isValue).length * 2 > below.length;
  });
}

// Column names are short words, all different. A long row can name a few of them again, as in "Qty, Date, Qty, Date".
function couldBeNames(cells: Cell[], repeats = false): boolean {
  const filled = cells.filter(cell => !isBlank(cell));
  // One of several names can be a whole sentence.
  if (filled.filter(cell => text(cell).length > 60).length > filled.length / 4) return false;
  // "oz" and "$/oz" are two names.
  return filled.length >= 2 && filled.every(cell => typeof cell === 'string' && cell.length <= 250 && /\p{L}|^(?:#|\p{Sc}+)$/u.test(cell) && !isValue(cell) && !EMAIL.test(cell)) && new Set(filled.map(cell => text(cell).toLowerCase())).size >= (repeats && filled.length >= 6 ? filled.length * 2 / 3 : filled.length);
}
const NO_WORDS = new Set<string>();
function readLikeNames(cells: Cell[], share = 2 / 3): boolean {
  const filled = cells.filter(cell => !isBlank(cell));
  const known = filled.filter(cell => typeof cell === 'string' && (readsLikeColumnName(cell) || /^\p{Sc}+$/u.test(cell))).length;
  // "The price of salt | good condition" is a book. With two cells, each word must be the word of a column.
  if (filled.length === 2) return known === 2 && filled.every(cell => hasOnlyKnownWords(text(cell), NO_WORDS));
  return known >= 2 && (known === filled.length || (known >= 3 && known >= filled.length * share));
}
// "Size" holds M4 and M5, and "Hours" below it holds 2 and 3.
function changesType(above: Cell[][], below: Cell[][], width: number): boolean {
  const share = (rows: Cell[][], column: number): number | null => {
    const filled = rows.map(cells => cells[column]).filter(cell => !isBlank(cell));
    return filled.length >= 2 ? filled.filter(isValue).length / filled.length : null;
  };
  for (let column = 0; column < width; column++) {
    const before = share(above, column), after = share(below, column);
    if (before !== null && after !== null && Math.abs(before - after) >= 0.8) return true;
  }
  return false;
}

const NEARBY = 20;
/** "Price list 2024", "Inventory of the shop": the title of a sheet and not of a group in it. */
const WHOLE_SHEET = /\d{4}|\b(?:lists?|inventor(?:y|ies)|stock|catalog(?:ue)?s?|prices?|pricing|forms?|reports?|sheets?|orders?|updated|effective|company|inc|ltd|llc|gmbh)\b/i;

/**
 * Splits a sheet or a CSV file in which another table starts below the first one, so that its rows do
 * not get the names of the first one. A header in the middle needs evidence, because the rest of the
 * table goes with it. A header with the same names stays: it only repeats.
 */
function splitStacked(raw: RawTable, id: string, headerRows: HeaderRows): RawTable[] {
  if ((raw.kind !== 'sheet' && raw.kind !== 'delimited') || raw.header) return [raw];
  const { lines, used } = usedLines(raw);
  const { header, body } = chosenHeader(lines, raw, used, id, headerRows);
  const gap = (index: number): boolean => isApart(raw, lines[index - 1]!, lines[index]!);
  const single = (index: number): boolean => countFilled(lines[index]!.cells) === 1;
  let names = header.map(line => line.cells);
  let bodyStart = lines.length - body.length;
  let lastFull = -1;
  /** True for names of the table in other columns. That is another header, also right below a row with values. */
  const movesNames = (cells: Cell[]): boolean => {
    let shared = 0, moved = 0;
    cells.forEach((cell, column) => {
      if (typeof cell !== 'string' || isBlank(cell) || !names.some(row => row.includes(cell))) return;
      shared += 1;
      if (!names.some(row => row[column] === cell)) moved += 1;
    });
    return shared >= 3 && moved >= 2 && readLikeNames(cells);
  };
  /** True for names of the table in their own columns, and other names over the numbers, such as "Batch, 30 ml" and then "Batch, 1 ml, 3 ml". */
  const renamesColumns = (cells: Cell[], index: number): boolean => {
    const same = cells.map((cell, column) => !isBlank(cell) && names.some(row => nameKey(row[column]) === nameKey(cell)));
    const others = cells.map((cell, column) => same[column] ? null : cell);
    return same.filter(Boolean).length >= 2 && countFilled(others) > 0 && couldBeNames(cells) && wordsOverValues(others, lines.slice(index + 1, index + NEARBY).map(line => line.cells)) > 0;
  };
  const isItemName = (cell: Cell | undefined): boolean => !isBlank(cell) && (describes(text(cell)) || PART_NAME.test(normalizeName(text(cell))));
  /** The column of a group title in a row that repeats the other names: "Laptops, Price, Condition" below "Description, Price, Condition". Else -1. */
  const titleOverNames = (cells: Cell[]): number => {
    let title = -1, same = 0;
    for (const [column, cell] of cells.entries()) {
      if (isBlank(cell)) continue;
      if (names.some(row => nameKey(row[column]) === nameKey(cell))) same += 1;
      else if (title >= 0 || typeof cell !== 'string' || isValue(cell)) return -1;
      else title = column;
    }
    return title >= 0 && same >= 2 && names.some(row => isItemName(row[title])) && !isItemName(cells[title]) ? title : -1;
  };
  const groups = new Map<number, Cell[]>();
  const starts = [0];
  const heads = [bodyStart - header.length];
  const unsure = new Map<number, string>(); // by part
  for (let index = bodyStart; index < lines.length - 1; index++) {
    if (single(index)) continue;
    const { cells, rawIndex } = lines[index]!;
    const title = titleOverNames(cells);
    if (title >= 0) { groups.set(rawIndex, raw.rows[rawIndex]!.map((cell, column) => column === used[title] ? cell : null)); continue; }
    const full = lastFull;
    lastFull = index;
    if (full < bodyStart || !(startsBlock(raw, lines[index - 1]!, lines[index]!) || movesNames(cells) || renamesColumns(cells, index)) || gap(index + 1) || !couldBeNames(cells)) continue;
    if (cells.every((cell, column) => isBlank(cell) || names.some(row => nameKey(row[column]) === nameKey(cell)))) continue;
    const below: Cell[][] = [];
    for (let next = index + 1; next < lines.length && next <= index + NEARBY && !gap(next); next++) below.push(lines[next]!.cells);
    const filled = below.reduce((sum, row) => sum + countFilled(row), 0);
    const covers = raw.merges?.filter(merge => merge.rowIndex === rawIndex) ?? [];
    const named = cells.map((cell, column) => !isBlank(cell) || covers.some(merge => used[column]! > merge.from && used[column]! <= merge.to));
    if (below.reduce((sum, row) => sum + row.filter((cell, column) => !isBlank(cell) && named[column]).length, 0) < filled * 0.7) continue;
    const above = lines.slice(Math.max(bodyStart, full - NEARBY + 1), full + 1).map(line => line.cells);
    const known = new Set(names.flat().filter(cell => !isBlank(cell)).map(nameKey));
    const shared = cells.filter(cell => !isBlank(cell) && known.has(nameKey(cell))).length;
    const overValues = startsWithHeader([cells, ...below]);
    const evidence = shared >= 2 || (shared === 1 && overValues)
      || (readLikeNames(cells) && !(below.length > 1 ? below.slice(1) : below).some(readLikeNames) && !above.some(readLikeNames))
      || (overValues && !cells.some(cell => /\d/.test(text(cell))) && changesType(above, below, cells.length));
    if (!evidence) {
      if (overValues && !unsure.has(starts.length)) unsure.set(starts.length, `Row ${rowNumberOf(raw, lines[index]!)} can be the header of another table. Check the rows below it.`);
      continue;
    }
    // Titles above the header belong to it if a blank row parts them from the first table. Else they
    // can be its last records, so only the line directly above the header counts.
    let start = index;
    while (single(start - 1) && !lines[start - 1]!.cells.some(isValue) && (start === index || !gap(start))) start -= 1;
    if (start < index && !gap(start)) start = gap(index) ? index : index - 1;
    starts.push(lines[start]!.rawIndex);
    heads.push(index);
    names = [cells];
    bodyStart = index + 1;
    lastFull = -1;
  }
  if (groups.size) raw = { ...raw, rows: raw.rows.map((row, index) => groups.get(index) ?? row) };
  // "Drinks" directly above the names of the first table and "Crisps" above those of the second one are the groups of their records.
  const over = starts.length > 1 ? heads.map((head, index) => {
    const line = lines[head - 1];
    if (!line || line.rawIndex < starts[index]! || !single(head - 1) || gap(head)) return null;
    const title = text(line.cells.find(cell => !isBlank(cell)));
    return isGroupTitle(title) ? { title, face: raw.faces?.[line.rawIndex] } : null;
  }) : [];
  // The first of them can be the title of the whole sheet, and then it looks different or says what the sheet is.
  const titled = over.flatMap(item => item ? [item] : []), alike = titled.filter(item => item.face === over[0]?.face).length;
  const grouped = Boolean(over[0]) && titled.length >= Math.max(2, over.length * 0.75) && new Set(titled.map(item => item.title)).size >= Math.max(2, titled.length * 0.75)
    && (raw.faces ? alike >= Math.max(2, titled.length * 0.6) : titled.length === over.length && !WHOLE_SHEET.test(over[0]!.title));
  return starts.map((from, index) => {
    const part = index + 1;
    const to = starts[part] ?? raw.rows.length;
    const notes = [...(raw.notes ?? []), ...(starts.length > 1 ? [`This is table ${part} of ${starts.length} that stand one below the other.`] : []), ...(unsure.has(part) ? [unsure.get(part)!] : [])];
    if (starts.length === 1) return { ...raw, notes };
    return {
      ...raw, notes,
      ...(index ? { headerRow: undefined, titles: undefined, section: undefined } : {}),
      ...(grouped && over[index] ? { section: over[index].title } : {}),
      heading: raw.heading && index ? `${raw.heading}, part ${part}` : raw.heading,
      rows: raw.rows.slice(from, to),
      rowNumbers: raw.rowNumbers?.slice(from, to) ?? raw.rows.slice(from, to).map((_, offset) => from + offset + 1),
      ...(raw.pages ? { pages: raw.pages.slice(from, to) } : {}),
      ...(raw.problems ? { problems: raw.problems.slice(from, to) } : {}),
      ...(raw.faces ? { faces: raw.faces.slice(from, to) } : {}),
      ...(raw.merges ? { merges: raw.merges.filter(merge => merge.rowIndex >= from && merge.rowIndex < to).map(merge => ({ ...merge, rowIndex: merge.rowIndex - from })) } : {})
    };
  });
}

const isError = (cell: Cell): boolean => typeof cell === 'string' && /^#(?:N\/A|REF!|VALUE!|NAME\?|DIV\/0!|NUM!|NULL!)$/.test(cell);
const HEADER_WITHIN = 60;

/** "Product, Price, Product, Price": the columns at which a list with the same names starts again, or null. */
function repeatedStarts(cells: Cell[]): number[] | null {
  const first = cells.findIndex(cell => !isBlank(cell));
  if (first < 0 || typeof cells[first] !== 'string' || isError(cells[first]!)) return null;
  const key = nameKey(cells[first]);
  const starts = cells.flatMap((cell, column) => !isBlank(cell) && nameKey(cell) === key ? [column] : []);
  return starts.length > 1 && alikeBlocks(starts.map((from, index) => cells.slice(from, starts[index + 1]))) ? starts : null;
}

/** True if each block of names has at least two names of the first one, and most of them. */
function alikeBlocks(blocks: Cell[][]): boolean {
  const names = blocks.map(block => new Set(block.filter(cell => !isBlank(cell)).map(nameKey)));
  return couldBeNames(blocks[0]!) && names.slice(1).every(block => {
    const shared = [...block].filter(name => names[0]!.has(name)).length;
    return shared >= 2 && shared >= Math.min(block.size, names[0]!.size) * 0.6;
  });
}

/** The parts of a row of names between columns without any value, joined until the names of the first part come again. */
function partedStarts(cells: Cell[], filled: number[], used: number[]): number[] | null {
  const parts: number[] = [];
  cells.forEach((cell, column) => { if (!isBlank(cell) && (!parts.length || hasGap(column))) parts.push(column); });
  function hasGap(column: number): boolean {
    let left = column - 1;
    while (left >= 0 && !filled[left]) left -= 1;
    return left >= 0 && used[column]! - used[left]! > 1;
  }
  const starts = parts.slice(0, 1);
  const known = new Set<string>();
  parts.forEach((from, index) => {
    const names = cells.slice(from, parts[index + 1]).filter(cell => !isBlank(cell)).map(nameKey);
    if (index && names.length > 1 && names.filter(name => known.has(name)).length >= Math.max(2, names.length * 0.6)) { starts.push(from); return; }
    if (starts.length === 1) for (const name of names) known.add(name);
  });
  return starts.length > 1 && alikeBlocks(starts.map((from, index) => cells.slice(from, starts[index + 1]))) ? starts : null;
}

const CODES = /\b(?:upc|ean|gtin|isbn|barcode|sku|mpn|pn|code|item|part|article|artikel|number|no|nr|id)\b/;
/** A list has a column that says what each row is: words, dates, or numbers that are nearly all different. */
function hasKey(rows: Cell[][], names: Cell[]): boolean {
  const width = widest(rows);
  for (let column = 0; column < width; column++) {
    const filled = rows.map(cells => cells[column]).filter(cell => !isBlank(cell));
    if (!filled.length || filled.length * 2 < rows.length) continue;
    if (filled.filter(cell => typeof cell !== 'boolean' && (!isValue(cell) || DATE.test(text(cell)))).length * 2 >= filled.length) return true;
    // The names can come again below a title.
    const texts = filled.map(text).filter(value => value !== text(names[column]));
    // Behind the first column, only long numbers below a name such as "UPC" are codes.
    if ((!column || (CODES.test(normalizeName(text(names[column]))) && texts.every(value => /^\d{5,}$/.test(value)))) && texts.length >= 3 && new Set(texts).size >= texts.length * 0.9) return true;
  }
  return false;
}

const OTHER_END = 3;
interface Extent { end: number; full: boolean; keyed: boolean }

/** Where the rows of a group of columns end, if they are filled from the top, and if a column has a name for each row. */
function measure(rows: Cell[][]): Extent {
  const filled = rows.flatMap((cells, index) => cells.some(cell => !isBlank(cell)) ? [index] : []);
  const inside = filled.slice(0, 1000).map(index => rows[index]!);
  const keyed = Array.from({ length: widest(inside) }, (_, column) => column).some(column => {
    const words = inside.map(cells => cells[column]).filter(cell => !isBlank(cell) && !isValue(cell) && !isError(cell!)).map(text);
    return words.length >= OTHER_END && words.length >= inside.length * 0.8 && new Set(words).size >= words.length * 0.9;
  });
  return { end: filled.at(-1) ?? -1, full: filled.length > 0 && filled.length >= (filled.at(-1)! + 1) * 0.9, keyed };
}

/** Lists of their own are filled from the top, and end at different rows. */
const endApart = (extents: Extent[]): boolean => extents.every(({ full }) => full) && extents.some(({ end }) => Math.abs(end - extents[0]!.end) >= OTHER_END);

const columnLetters = (column: number): string => (column >= 26 ? columnLetters(Math.floor(column / 26) - 1) : '') + String.fromCharCode(65 + column % 26);

/** How many cells of each column have a value, from a line to the last one. All lines are counted only one time. */
function countsBelow(lines: Line[]): (at: number) => number[] {
  let all: number[] | undefined;
  const count = (some: Line[], counts: number[], step: number): number[] => {
    for (const { cells } of some) for (let column = 0; column < counts.length; column++) if (!isBlank(cells[column])) counts[column]! += step;
    return counts;
  };
  return at => {
    all ??= count(lines, lines[0]!.cells.map(() => 0), 1);
    return count(lines.slice(0, at), [...all], -1);
  };
}

/**
 * Splits a sheet or a CSV file in which lists with the same names stand side by side, such as "Product, Price,
 * Product, Price". Without this, a mapping takes the first list, and the records of the others are lost.
 * With `whole`, a column without any value must stand between the lists over the whole sheet, and only titles above them.
 */
function splitBeside(raw: RawTable, id: string, headerRows: HeaderRows, whole = false): RawTable[] {
  if ((raw.kind !== 'sheet' && raw.kind !== 'delimited') || raw.header) return [raw];
  const { lines, used } = usedLines(raw);
  if (whole && !used.some((column, index) => index > 0 && column - used[index - 1]! > 1)) return [raw];
  const { header } = chosenHeader(lines, raw, used, id, headerRows);
  const filledFrom = countsBelow(lines);
  // The usual rules can take a form or a title for the header. The same names twice in one row are stronger evidence.
  const likely = header.length ? lines.findIndex(line => line.rawIndex === header.at(-1)!.rawIndex) : -1;
  const order = [...(likely >= 0 ? [likely] : []), ...Array.from({ length: Math.min(lines.length - 1, HEADER_WITHIN) }, (_, index) => index).filter(index => index !== likely)];
  for (const at of order) {
    const cells = lines[at]!.cells;
    if (countFilled(cells) < 4) continue;
    const body = lines.slice(at + 1);
    let filled: number[] | undefined;
    let starts = repeatedStarts(cells);
    if (!starts) {
      filled = filledFrom(at);
      starts = partedStarts(cells, filled, used);
    }
    if (!starts || (at !== likely && !readLikeNames(cells.slice(starts[0], starts[1])))) continue;
    filled ??= filledFrom(at);
    // Each list can start with a column without a name, such as a column of marks.
    const ahead = starts.map((start, index) => {
      let count = 0;
      while (start - count - 1 > (index ? starts![index - 1]! : -1) && isBlank(cells[start - count - 1]) && filled![start - count - 1] && used[start - count - 1] === used[start]! - count - 1) count += 1;
      return count;
    });
    if (ahead[0] && ahead.every(count => count === ahead[0])) starts = starts.map(start => start - ahead[0]!);
    // Names to the left of the lists belong to all of them, so the row is one record.
    if (filled.slice(0, starts[0]).some(count => count > Math.max(1, body.length * 0.02))) continue;
    // A title can start in the empty column before its list.
    const froms = starts.map((start, index) => {
      if (!index) return 0;
      let last = start - 1;
      while (last > 0 && !filled![last]) last -= 1;
      return used[last]! + 1;
    });
    if (whole && (starts.some((start, index) => index > 0 && used[start]! - used[start - 1]! < 2) || lines.slice(0, at).some(line => countFilled(line.cells) > starts!.length))) return [raw];
    const blocks = froms.map((from, index) => ({ from, to: froms[index + 1] ?? widest(raw.rows) }));
    const records = blocks.map(({ from, to }) => body.map(line => raw.rows[line.rawIndex]!.slice(from, to)).filter(row => countFilled(row) > 1));
    // "Last, First, Last, First, Origin, Amount" is one record with two persons. Lists have about the same names, or end at other rows.
    const sizes = starts.map((start, index) => countFilled(cells.slice(start, starts![index + 1])));
    const uneven = sizes.some(size => Math.abs(size - sizes[0]!) > Math.max(1, sizes[0]! / 2));
    if (uneven && !endApart(blocks.map(({ from, to }) => measure(body.map(line => raw.rows[line.rawIndex]!.slice(from, to)))))) continue;
    if (records.filter(rows => rows.length).length < 2 || records.every(rows => rows.length < 2) || !records.every((rows, index) => !rows.length || hasKey(rows.slice(0, 500), raw.rows[lines[at]!.rawIndex]!.slice(blocks[index]!.from, blocks[index]!.to)))) continue;
    return cutBlocks(raw, lines, at, blocks);
  }
  return [raw];
}

/**
 * Splits a sheet in which another list stands beside the first one, behind an empty column. The names differ, so the
 * second list must have a header and a column of names of its own, and end at another row. With less evidence, the
 * sheet stays whole and gets a note.
 */
function splitApart(raw: RawTable, id: string, headerRows: HeaderRows): RawTable[] {
  if ((raw.kind !== 'sheet' && raw.kind !== 'delimited') || raw.header) return [raw];
  const { lines, used } = usedLines(raw);
  const { header, body } = chosenHeader(lines, raw, used, id, headerRows);
  if (!header.length || body.length < OTHER_END) return [raw];
  const at = lines.length - body.length - 1;
  const names = header.at(-1)!.cells;
  const counts = names.map((name, column) => (isBlank(name) ? 0 : 1) + body.reduce((sum, line) => sum + (isBlank(line.cells[column]) ? 0 : 1), 0));
  const parts: number[][] = [];
  let last = -2;
  // A word that somebody wrote between two lists does not join them.
  const stray = Math.max(1, body.length * 0.02);
  counts.forEach((count, column) => { if (count <= stray && isBlank(names[column])) return; if (used[column]! > last + 1) parts.push([]); parts.at(-1)!.push(column); last = used[column]!; });
  if (parts.length < 2) return [raw];
  const named = (columns: number[]): boolean => columns.length > 1 && couldBeNames(columns.map(column => names[column]!), true) && columns.filter(column => !isBlank(names[column])).length * 2 > columns.length;
  const starts = [parts[0]![0]!];
  let left = parts[0]!;
  const notes: string[] = [];
  for (const part of parts.slice(1)) {
    const [own, before] = [part, left].map(columns => measure(body.map(line => columns.map(column => line.cells[column] ?? null)))) as [Extent, Extent];
    const apart = named(part) && named(left) && endApart([own, before]);
    // "Game title" in both lists is the same evidence as a name for each row.
    const known = new Set(left.map(column => nameKey(names[column])).filter(Boolean));
    if (apart && ((own.end < before.end ? own : before).keyed || part.some(column => !isBlank(names[column]) && known.has(nameKey(names[column]))))) { starts.push(part[0]!); left = part; continue; }
    if (apart) notes.push(`The columns ${columnLetters((raw.firstColumn ?? 0) + used[part[0]!]!)} to ${columnLetters((raw.firstColumn ?? 0) + used[part.at(-1)!]!)} stand apart and end at another row. They can be another list. Check them.`);
    left = [...left, ...part];
  }
  if (starts.length < 2) return notes.length ? [{ ...raw, notes: [...(raw.notes ?? []), ...notes] }] : [raw];
  const lastBefore = (column: number): number => { let index = column - 1; while (!counts[index]) index -= 1; return used[index]!; };
  const froms = starts.map((start, index) => index ? lastBefore(start) + 1 : 0);
  return cutBlocks({ ...raw, notes: [...(raw.notes ?? []), ...notes] }, lines, at, froms.map((from, index) => ({ from, to: froms[index + 1] ?? widest(raw.rows) })));
}

const TITLES_WITHIN = 3;
const LONGEST_GROUP = 60;
const isGroupTitle = (value: string): boolean => value.length <= LONGEST_GROUP && !SENTENCE.test(value) && /\p{L}/u.test(value) && !/[:：]$/.test(value) && !isLink(value) && !EMAIL.test(value);

function cutBlocks(raw: RawTable, lines: Line[], at: number, blocks: { from: number; to: number }[]): RawTable[] {
  const above = lines.slice(0, at).map(line => blocks.map(({ from, to }) => raw.rows[line.rawIndex]!.slice(from, to).map(text).filter(Boolean)));
  const headerRow = rowNumberOf(raw, lines[at]!);
  // "Fruit" over the first list and "Vegetables" over the second one are the groups of their records. One of them can be
  // merged over more rows, or have a title of a part below it. A title of the whole sheet stands over the first list only.
  const over = blocks.map((_, index) => {
    const line = above.slice(-TITLES_WITHIN).findLast(titles => titles[index]!.length);
    return line && line.filter(cells => cells.length).length > 1 && line[index]!.length === 1 && isGroupTitle(line[index]![0]!) ? line[index]![0]! : null;
  });
  const grouped = !over.includes(null) && new Set(over).size === over.length;
  // A row of a CSV file with too many cells can be shifted, so no list can use it.
  const allowed = widest(lines.slice(0, at + 1).map(line => raw.rows[line.rawIndex]!));
  const shifted = raw.kind === 'delimited' ? raw.rows.map((row, index) => raw.problems?.[index] ?? (trimmedLength(row) > allowed ? `The row has ${row.length} cells and the header has ${allowed}` : undefined)) : raw.problems;
  return blocks.map(({ from, to }, index) => {
    // The titles above the first own title of a list are for the whole sheet.
    const own = above.findIndex(titles => titles[index]!.length);
    const shared = index ? above.slice(0, own < 0 ? undefined : own).filter(titles => titles[0]!.length && !titles.slice(1).some(cells => cells.length)).map(titles => titles[0]!.join(' ')) : [];
    const inside = Array.from({ length: to - from }, (_, column) => from + column).filter(column => lines.slice(at).some(line => !isBlank(raw.rows[line.rawIndex]![column])));
    const place = `columns ${columnLetters((raw.firstColumn ?? 0) + (inside[0] ?? from))} to ${columnLetters((raw.firstColumn ?? 0) + (inside.at(-1) ?? from))}`;
    return {
      ...raw,
      headerRow, firstColumn: (raw.firstColumn ?? 0) + from,
      ...(shared.length || raw.titles ? { titles: [...(raw.titles ?? []), ...shared] } : {}),
      ...(grouped ? { section: over[index]! } : {}),
      heading: raw.heading && index ? `${raw.heading}, ${place}` : raw.heading,
      rows: raw.rows.map(row => row.slice(from, to)),
      ...(raw.money ? { money: raw.money.filter(column => column >= from && column < to).map(column => column - from) } : {}),
      ...(raw.rowNumbers ? {} : { rowNumbers: raw.rows.map((_, row) => row + 1) }),
      ...(shifted ? { problems: shifted } : {}),
      merges: raw.merges?.filter(merge => merge.from >= from && merge.from < to).map(merge => ({ ...merge, from: merge.from - from, to: Math.min(merge.to, to - 1) - from })),
      notes: [...(raw.notes ?? []), `This is table ${index + 1} of ${blocks.length} that stand side by side. It has the ${place}.`]
    };
  });
}

/**
 * Lines up two headers with the same names in the same order. A column without a name, such as a
 * column of marks, can be missing in one of them. Gives the source columns for each joined column.
 */
export function alignHeaders(a: string[], b: string[]): { a: number; b: number }[] | null {
  const names = (header: string[]): number[] => header.flatMap((name, column) => name ? [column] : []);
  const left = names(a), right = names(b);
  if (left.length < 2 || left.length !== right.length || new Set(left.map(column => a[column])).size < left.length) return null;
  if (left.some((column, index) => a[column] !== b[right[index]!])) return null;
  const joined: { a: number; b: number }[] = [];
  for (let index = 0; index <= left.length; index++) {
    const fromA = index ? left[index - 1]! + 1 : 0, fromB = index ? right[index - 1]! + 1 : 0;
    const toA = left[index] ?? a.length, toB = right[index] ?? b.length;
    const blankA = toA - fromA, blankB = toB - fromB;
    if (blankA !== blankB && blankA && blankB) return null;
    for (let blank = 0; blank < Math.max(blankA, blankB); blank++) joined.push({ a: blank < blankA ? fromA + blank : -1, b: blank < blankB ? fromB + blank : -1 });
    if (index < left.length) joined.push({ a: toA, b: toB });
  }
  return joined;
}

/** Joins tables on consecutive pages. Only repeated header rows are skipped, never data. */
export function joinPages(tables: RawTable[]): RawTable[] {
  const joined: (RawTable & { lastPage: number | null; firstPage: number | null; width: number })[] = [];
  for (const table of tables) {
    const previous = joined.at(-1);
    const page = table.page ?? null;
    const width = widest(table.rows);
    const known = previous && table.header !== undefined;
    const start = (): void => {
      joined.push({ ...table, notes: [...(table.notes ?? [])], problems: table.rows.map((_, index) => table.problems?.[index]), rows: [...table.rows], rowNumbers: [...(table.rowNumbers ?? table.rows.map((_, index) => index + 1))], pages: table.rows.map(() => page), lastPage: page, firstPage: page, width });
    };
    if (!previous || page === null || previous.lastPage === null || page !== previous.lastPage + 1) { start(); continue; }
    let next = table.rows;
    if (width !== previous.width) {
      const columns = previous.header === 'first' && table.header === 'first' ? alignHeaders(previous.rows[0]!.map(text), table.rows[0]!.map(text)) : null;
      if (!columns) { start(); continue; }
      if (columns.some(column => column.a < 0)) previous.rows = previous.rows.map(row => columns.map(({ a }) => row[a] ?? ''));
      next = table.rows.map(row => columns.map(({ b }) => row[b] ?? ''));
      previous.width = columns.length;
    }
    const lines = previous.rows.map((cells, rawIndex) => ({ cells, rawIndex })).filter(line => countFilled(line.cells));
    const { header } = findHeader(lines, previous, Array.from({ length: widest(previous.rows) }, (_, column) => column), undefined);
    let skip = 0;
    while (skip < header.length && skip < table.rows.length && sameRow(next[skip]!, header[skip]!.cells)) skip += 1;
    if (!skip && (known ? table.header === 'first' : startsWithHeader(table.rows))) { start(); continue; }
    if (previous.firstPage === previous.lastPage) previous.notes!.push('Tables on consecutive pages were joined. Check the first row of each page.');
    // normalizeTable skips the repeated header, unless the caller says that there is no header.
    if (table.sectionEnds) previous.sectionEnds = [...previous.sectionEnds ?? [], ...table.sectionEnds.map(index => index + previous.rows.length)];
    previous.rows.push(...next);
    previous.problems!.push(...table.rows.map((_, index) => table.problems?.[index]));
    previous.rowNumbers!.push(...(table.rowNumbers ?? table.rows.map((_, index) => index + 1)));
    previous.pages!.push(...table.rows.map(() => page));
    previous.notes!.push(...(table.notes ?? []));
    previous.lastPage = page;
    previous.heading = `Pages ${previous.firstPage}–${page}`;
  }
  return joined;
}

/** Applies the table limits to tables that come from text. */
export function checkTableLimits(tables: Pick<RawTable, 'rows'>[], { maxRows, maxCells, maxColumns }: { maxRows: number; maxCells: number; maxColumns: number }): void {
  let rows = 0, cells = 0;
  for (const table of tables) {
    const width = widest(table.rows);
    rows += table.rows.length;
    cells += table.rows.length * width;
    for (const [value, limit, name] of [[width, maxColumns, 'columns'], [rows, maxRows, 'rows'], [cells, maxCells, 'cells']] as const) {
      if (value > limit) throw new AdapterError('LIMIT_EXCEEDED', `The file has more than ${limit} table ${name}.`);
    }
  }
}

export function buildTables(raw: RawTable[], headerRows?: HeaderRows, before = 0): { tables: Table[]; skipped: { label: string; reason: string }[] } {
  const tables: Table[] = [];
  const skipped: { label: string; reason: string }[] = [];
  let next = before + 1;
  for (const item of raw) {
    const own = headerRows ?? {};
    // Lists beside each other can each have other lists below them, and those start at other rows.
    const beside = splitBeside(item, `T${next}`, own, true);
    const blocks = (beside.length > 1 ? beside : splitStacked(item, `T${next}`, own).flatMap(part => splitBeside(part, `T${next}`, own))).flatMap(part => splitApart(part, `T${next}`, own));
    for (const part of blocks.flatMap(part => part.headerRow === undefined ? [part] : splitStacked(part, `T${next}`, own))) {
      const table = normalizeTable(part, `T${next}`, headerRows);
      next += 1;
      if (table.columns.length < 2 || !table.rows.length) skipped.push({ label: table.label, reason: 'Fewer than two columns or no data rows.' });
      else tables.push(table);
    }
  }
  return { tables, skipped };
}
