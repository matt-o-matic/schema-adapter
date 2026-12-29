// Turns raw rows into a table with named columns: finds title and header rows, gives every
// column a unique name, joins PDF tables that continue across pages, and marks rows that do
// not line up with the header.
import { AdapterError } from './errors.js';
import type { Cell, Row, Table } from './types.js';
import { isBlank, toText } from './ops.js';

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
  notes?: string[];
  review?: Table['review'];
  /** The reader already knows whether the first row is a header, so nothing is detected. */
  header?: 'first' | 'none';
  /** A reason for each row that cannot be used. */
  problems?: (string | undefined)[];
}

const NUMERIC = /^[-+(]?\s*(?:[$€£]|EUR|USD|GBP|CHF)?\s*-?\d[\d,.\s]*\)?\s*(?:[%€£$]|EUR|USD|GBP|CHF)?$/;
const DATE = /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}\b/;
const YEAR = /^(19|20)\d\d$/;
const EMAIL = /\S@\S+\.\S/;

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
  const gaps = first.map((cell, index) => isBlank(cell) ? index : -1).filter(index => index >= 0);
  if (!gaps.some(index => !isBlank(next[index]))) return false;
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

function headerLabels(header: Line[], width: number, merges: NonNullable<RawTable['merges']>, used: number[]): string[] {
  const last = header.at(-1)!.cells.map(text);
  const repeats = (label: string): boolean => Boolean(label) && last.filter(item => item === label).length > 1;
  const levels = header.map((line, level) => {
    const labels = line.cells.map(text);
    if (level === header.length - 1) return labels;
    const covers = merges.filter(merge => merge.rowIndex === line.rawIndex);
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

export type HeaderRows = Record<string, number | 'none'>;

function findHeader(lines: Line[], raw: RawTable, forced: number | 'none' | undefined): { titles: string[]; header: Line[]; body: Line[]; headerless: boolean } {
  const rowNumber = (line: Line): number => raw.rowNumbers?.[line.rawIndex] ?? line.rawIndex + 1;
  if (forced === undefined && raw.header === 'first' && lines.length) return { titles: [], header: [lines[0]!], body: lines.slice(1), headerless: false };
  if (forced === 'none' || (forced === undefined && raw.header === 'none')) return { titles: [], header: [], body: lines, headerless: true };
  if (forced !== undefined) {
    const at = lines.findIndex(line => rowNumber(line) === forced);
    if (at >= 0) return { titles: lines.slice(0, at).map(line => line.cells.map(text).filter(Boolean).join(' ')), header: [lines[at]!], body: lines.slice(at + 1), headerless: false };
    throw new AdapterError('INVALID_INPUT', `headerRows: the table has no row ${forced} with a value.`);
  }
  const typical = median(lines.slice(0, 200).map(line => countFilled(line.cells)));
  const titles: string[] = [];
  let start = 0;
  while (start < lines.length - 1 && start < 30) {
    const cells = lines[start]!.cells;
    const filled = countFilled(cells);
    // A title or a short "Company: X" line above the table. A group label starts in a later column.
    const above = cells.length >= 2 && !isBlank(cells[0]) && !isValue(cells[0]) && (filled === 1 || (typical >= 5 && filled <= 2 && filled < typical / 2));
    if (!above) break;
    titles.push(cells.map(text).filter(Boolean).join(' '));
    start += 1;
  }
  const rest = lines.slice(start);
  if (rest.length > 1 && looksLikeData(rest[0]!.cells) && looksLikeData(rest[1]!.cells)) return { titles, header: [], body: rest, headerless: true };
  const header = rest.slice(0, 1);
  const merged = (line: Line | undefined): boolean => Boolean(line && raw.merges?.some(merge => merge.rowIndex === line.rawIndex));
  while (header.length && header.length < 3 && rest.length > header.length + 1) {
    const next = rest[header.length]!;
    const soFar = header.at(-1)!.cells.map((_, column) => header.map(line => line.cells[column]).find(cell => !isBlank(cell)) ?? null);
    if (!completesHeader(soFar, next.cells, header.some(merged))) break;
    header.push(next);
  }
  return { titles, header, body: rest.slice(header.length), headerless: false };
}

export function normalizeTable(raw: RawTable, id: string, headerRows: HeaderRows = {}): Table {
  const notes = [...(raw.notes ?? [])];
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

  const chosen = (label: string | null | undefined): number | 'none' | undefined => label && Object.hasOwn(headerRows, label) ? headerRows[label] : undefined;
  let result = findHeader(lines, raw, chosen(raw.heading) ?? chosen(id));
  // Without a heading, the first title is the label that the caller sees.
  if (!raw.heading && chosen(id) === undefined && chosen(result.titles[0]) !== undefined) result = findHeader(lines, raw, chosen(result.titles[0]));
  const { titles, header, body, headerless } = result;
  if (headerless) notes.push('No header row was found, so columns were numbered.');
  if (header.length > 1) notes.push(`The header was combined from ${header.length} rows.`);
  const labels = headerless ? used.map(() => '') : headerLabels(header, used.length, raw.merges ?? [], used);
  const columns = uniqueLabels(labels, used);
  if (!headerless && columns.some((column, index) => labels[index] && column !== labels[index])) notes.push('Columns with the same name were numbered.');

  const headerKeys = header.map(line => line.cells);
  const data = body.filter(line => !headerKeys.some(cells => sameRow(cells, line.cells)));
  if (data.length < body.length) notes.push(`${body.length - data.length} repeated header rows were skipped.`);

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
  const rows: Row[] = data.map(({ cells, rawIndex }) => {
    const row: Row = { row: raw.rowNumbers?.[rawIndex] ?? rawIndex + 1, page: raw.pages?.[rawIndex] ?? raw.page ?? null, cells };
    if (raw.problems?.[rawIndex]) row.problem = raw.problems[rawIndex];
    else if (ragged) {
      const source = raw.rows[rawIndex]!;
      if (source.length < expected || trimmedLength(source) > widestAllowed || (source.length > widestAllowed && !evenWidth)) {
        row.problem = `The row has ${source.length} cells and the header has ${expected}`;
        misaligned += 1;
      }
    }
    return row;
  });
  if (misaligned) notes.push(`${misaligned} rows have a different number of cells than the header, so they cannot be converted.`);

  const summaries = markSummaries(rows);
  if (summaries) notes.push(`${summaries} rows look like section labels or totals and not records, so they are set aside.`);

  const cycle = new Set(header.at(-1)?.cells.map(text).filter(Boolean)).size;
  const names = header.at(-1)?.cells.map(text).filter(Boolean) ?? [];
  const grouped = header.at(-1)?.cells.some(isValue) || (cycle >= 2 && names.length >= cycle * 2 && names.every((name, index) => index < cycle || name === names[index - cycle]));
  // A header joined from two rows without clear evidence can hold the first record.
  const headerSuspect = !headerless && ((header.length > 1 && !grouped) || columns.some((label, index) => {
    const name = labels[index]!;
    if (isValue(name) || EMAIL.test(name)) return true;
    return Boolean(name) && data.slice(0, 1000).some(line => text(line.cells[index]) === name);
  }));
  if (headerSuspect) notes.push('The header row looks like data. Check it, or set headerRows.');

  const first = header.at(-1);
  const sections = raw.kind === 'json' ? null : sectionTitles(rows, titles, new Set(data.map(line => line.rawIndex)), data, body);
  let sectionColumn: string | undefined;
  if (sections) {
    sectionColumn = ['Section', 'Section title'].find(name => !columns.includes(name)) ?? uniqueLabels([...columns, 'Section'], [...used, -1]).at(-1)!;
    columns.push(sectionColumn);
    rows.forEach((row, index) => { row.cells = [...row.cells, sections[index] ?? null]; });
    notes.push(`The column "${sectionColumn}" was added. It repeats the section title above each row.`);
  }
  return {
    id,
    label: raw.heading || titles[0] || id,
    kind: raw.kind,
    sheet: raw.sheet ?? null,
    headerRow: first ? raw.rowNumbers?.[first.rawIndex] ?? first.rawIndex + 1 : null,
    headerSuspect,
    titles,
    columns,
    columnIndexes: sectionColumn ? [...used, -1] : used,
    ...(sectionColumn ? { sectionColumn } : {}),
    rows,
    notes,
    review: raw.review ?? null
  };
}

const TOTAL = /^(?:(?:grand|report|page|section)\s+)?(?:sub-?\s?)?totals?$/i;
const TOTAL_START = /^(?:(?:grand|report|page|section)\s+)?(?:sub-?\s?)?totals?\b/i;

/** Marks section labels, subtotals and totals. They stay in the table, but they are not records. */
function markSummaries(rows: Row[]): number {
  if (rows.length < 2) return 0;
  const filled = rows.map(row => countFilled(row.cells));
  const typical = [...filled].sort((a, b) => a - b)[Math.floor(rows.length * 0.75)]!;
  let marked = 0;
  rows.forEach((row, index) => {
    if (row.problem) return;
    const first = text(row.cells.find(cell => !isBlank(cell)));
    if (!/\p{L}/u.test(first)) return;
    const label = first.replace(/\s*:$/, '');
    const sparse = filled[index]! < typical;
    const summary = TOTAL.test(label) || (sparse && (TOTAL_START.test(label) || first.endsWith(':')));
    if (!summary && !(filled[index] === 1 && typical >= 3)) return;
    row.problem = summary ? 'The row looks like a subtotal or a total and not a record' : 'The row holds only one value, so it looks like a section label and not a record';
    marked += 1;
  });
  return marked;
}

const CONTINUED = /\s?[([]\s?(?:continued|cont['’]?d|cont)\.?\s?[)\]]|(?:\s?-)?\s(?:continued|cont['’]?d|cont\.)$/gi;

const LONGEST_TITLE = 100;

/** The section title above each row, or null if the table has fewer than two sections. */
function sectionTitles(rows: Row[], titles: string[], kept: Set<number>, data: Line[], body: Line[]): (string | null)[] | null {
  const label = (row: Row): string | null => {
    if (!row.problem || countFilled(row.cells) !== 1 || isBlank(row.cells[0])) return null;
    const value = text(row.cells[0]).replace(/\s?:$/, '');
    // A notice between two rows is not a title.
    return TOTAL_START.test(value) || value.startsWith('*') || value.length > LONGEST_TITLE ? null : value.replace(CONTINUED, '').trim() || null;
  };
  // If the header comes again under a section title, the title over the first header is a section title too.
  const headerAfter = new Set(body.flatMap((line, index) => index && !kept.has(line.rawIndex) ? [body[index - 1]!.rawIndex] : []));
  let section: string | null = rows.some((row, index) => label(row) && headerAfter.has(data[index]!.rawIndex)) ? titles.at(-1)?.replace(CONTINUED, '').trim() || null : null;
  let open = false;
  const used = new Set<string>();
  const result = rows.map(row => {
    const title = label(row);
    if (title) section = open && section !== title ? `${section} / ${title}` : title;
    else if (!row.problem && section) used.add(section);
    open = Boolean(title);
    return title ? null : section;
  });
  return used.size >= 2 ? result : null;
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
    const { header } = findHeader(lines, previous, undefined);
    let skip = 0;
    while (skip < header.length && skip < table.rows.length && sameRow(next[skip]!, header[skip]!.cells)) skip += 1;
    if (!skip && (known ? table.header === 'first' : startsWithHeader(table.rows))) { start(); continue; }
    if (previous.firstPage === previous.lastPage) previous.notes!.push('Tables on consecutive pages were joined. Check the first row of each page.');
    // normalizeTable skips the repeated header, unless the caller says that there is no header.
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
export function checkTableLimits(tables: RawTable[], { maxRows, maxCells, maxColumns }: { maxRows: number; maxCells: number; maxColumns: number }): void {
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
  raw.forEach((item, index) => {
    const table = normalizeTable(item, `T${before + index + 1}`, headerRows);
    if (table.columns.length < 2 || !table.rows.length) skipped.push({ label: table.label, reason: 'Fewer than two columns or no data rows.' });
    else tables.push(table);
  });
  return { tables, skipped };
}
