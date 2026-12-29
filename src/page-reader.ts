// Reads the tables of PDF pages with text together with a provider. A page gets a second and a third
// reading if the first one does not agree with the rules, and each row that only one reading has gets a mark.
import { AdapterError } from './errors.js';
import { eachPageImage } from './page-images.js';
import { atMost, buildPage, PAGE_INSTRUCTIONS, PAGE_RESPONSE, pageInput, rowsUnderTitle, textMarks, toRawTables, type Checked, type PageAnswer } from './page-tables.js';
import type { PagePieces, Piece } from './pdf-tables.js';
import { ask } from './provider.js';
import type { LoadedFile } from './read.js';
import { buildTables, type RawTable } from './tables.js';
import type { Limits, ModelProvider, ValueReview } from './types.js';

export interface ReadPages {
  provider: ModelProvider;
  /** Confirms that the pictures and the text of the pages can go to the provider. Without `true`, nothing is sent. */
  sendDocument: boolean;
  /** Pages that are read at the same time. The default is 4. */
  concurrency?: number;
}

/** The longer side of the picture of a page. */
const PICTURE_SIDE = 2000;
/** How often the model gets its answer back if it does not fit the page. */
const MOST_ANSWERS = 3;
const MOST_READINGS = 3;

/** A page without two lines that hold two pieces each has no table. The turned texts of a page are one line. */
const canHaveTable = (page: PagePieces): boolean => page.lines.filter(line => line.length > 1).length >= 2 || page.lines.some(line => line[0]!.turned && line.length > 3);

/**
 * Reads the tables of the pages. `found` are the tables that the rules read. They are compared with the
 * answers of the model, and they stay if the model gives no answer that fits the page. `tables` is null
 * if no page can have a table.
 */
export async function readPageTables(file: LoadedFile, pages: PagePieces[], found: RawTable[], limits: Limits, { provider, concurrency = 4 }: ReadPages, signal?: AbortSignal): Promise<{ tables: RawTable[] | null; warnings: string[] }> {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new AdapterError('INVALID_INPUT', 'concurrency must be a positive whole number.');
  const wanted = new Map(pages.filter(canHaveTable).map(page => [page.page, page]));
  const rules = new Map<number, RawTable[]>();
  for (const table of found) rules.set(table.page ?? 0, [...rules.get(table.page ?? 0) ?? [], table]);
  const settled = new Map<number, RawTable[]>(), warnings: string[] = [], none: number[] = [], unsure: number[] = [];
  const read = async (number: number, pngs: Uint8Array[]): Promise<void> => {
    const { tables, named } = await settlePage(wanted.get(number)!, pngs, rules.get(number) ?? [], provider, signal);
    settled.set(number, tables);
    if (!named) unsure.push(number);
    if (!tables.length && rules.has(number)) none.push(number);
  };
  const deadline = Date.now() + limits.timeoutMs * 10 * (wanted.size + 1);
  const { missing } = await eachPageImage(file, [...wanted.keys()], { deadline, concurrency, side: PICTURE_SIDE, signal }, read);
  if (missing.length) {
    warnings.push(`The picture of pages ${missing.join(', ')} could not be drawn, so the model read them from the places of the text only.`);
    for (let at = 0; at < missing.length; at += concurrency) await Promise.all(missing.slice(at, at + concurrency).map(number => read(number, [])));
  }
  const list = (pages: number[]): string => pages.sort((a, b) => a - b).join(', ');
  if (none.length) warnings.push(`The rules found a table on pages ${list(none)}, but the model found none there.`);
  if (unsure.length) warnings.push(`The readings of pages ${list(unsure)} do not agree on all names of the columns. Compare the names with the original.`);
  const numbers = [...new Set([...rules.keys(), ...settled.keys()])].sort((a, b) => a - b);
  return { tables: !settled.size ? null : numbers.flatMap(number => settled.get(number) ?? rules.get(number) ?? []), warnings };
}

/** The same page with other numbers, so that a second reading is not a copy of the first one. */
function renumber(page: PagePieces, reading: number): PagePieces {
  if (reading === 1) return page;
  const count = page.lines.flat().length;
  return { ...page, lines: page.lines.map(line => line.map(piece => ({ ...piece, id: reading === 2 ? count + 1 - piece.id : 1000 + piece.id }))) };
}

/** Asks for the tables of a page. If the answer does not fit the page, the model gets the reasons and answers again. */
async function readPage(page: PagePieces, pngs: Uint8Array[], provider: ModelProvider, signal?: AbortSignal): Promise<Checked> {
  const input = pageInput(page), images = pngs.map(data => ({ mediaType: 'image/png' as const, data }));
  let question = input, asked = '', best: Checked | null = null;
  for (let count = 1; ; count++) {
    const { output } = await ask<PageAnswer>(provider, { task: 'read-table', instructions: PAGE_INSTRUCTIONS, input: question, images, responseSchema: PAGE_RESPONSE, signal });
    const checked = buildPage(output, page), { problems } = checked, reasons = problems.length ? problems : checked.doubts.map(({ text }) => text);
    if (!best || costOf(checked) <= costOf(best)) best = checked;
    // The model can keep its answer at a place that was only a doubt.
    if (count === MOST_ANSWERS || !reasons.length || (!problems.length && reasons.join() === asked)) return best;
    asked = reasons.join();
    question = `${input}\n\nYour last answer was:\n${JSON.stringify(output)}\n\n${problems.length ? 'It does not fit the page' : 'Look at these places again. They can be wrong'}:\n${atMost(reasons).join('\n')}\nCorrect it, and give the whole answer again.`;
  }
}

/** A new answer can be worse than the one before it. */
const costOf = ({ problems, doubts }: Checked): number => problems.length * 1000 + doubts.length;

/**
 * A row of a reading as text. `full` has the names of the columns, and `values` has their order only.
 * `text` has the values alone. `section` is the title above the row in the table, and `title` is the title of
 * the table. `placed` is true if the title stands directly above the first row under it. `places` tells which
 * pieces the row uses.
 */
interface ReadRow { key: string; full: string; values: string; text: string; section: string; title: string; placed: boolean; places: string[] }

/** The place of a piece. Its number is another one in each reading. */
const placeOf = ({ piece }: { piece: Piece }): string => `${piece.x0} ${piece.y0}`;

/** The rows of a reading, so that two readings can be compared. The key is "table:row". */
function rowsOf(tables: RawTable[], checked?: Checked): ReadRow[] {
  const plain = (value: unknown): string => String(value ?? '').normalize('NFKC').replace(/\s+/g, '');
  return tables.flatMap((raw, index) => {
    const [table] = buildTables([raw]).tables;
    if (!table) return [];
    // The section is a column more than the page has.
    const width = Math.max(...raw.rows.map(row => row.length)), columns = table.columns.slice(0, width);
    const kept = table.rows.filter(row => !row.problem), filled = columns.map((_, column) => kept.some(row => plain(row.cells[column])));
    const letters = (text: unknown): string => plain(text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''), title = letters(raw.titles?.join(' ')), placed = checked && rowsUnderTitle(checked.tables[index]!);
    let count = 0, unnamed = 0;
    const order = filled.map(some => some ? ++count : 0);
    const names = columns.map((name, column) => /^Column \d+$/.test(name) ? filled[column] ? `#${++unnamed}` : '' : plain(name));
    const first = raw.header === 'first' ? 1 : 0;
    return kept.map(row => {
      const cells = row.cells.slice(0, width), at = row.row - 1 - first, label = (labels: (string | number)[]): string => cells.map((cell, column) => plain(cell) && `${labels[column]}=${plain(cell)}`).filter(Boolean).join('|');
      return { key: `${index}:${at}`, full: label(names), values: label(order), text: cells.map(plain).join(''), section: letters(row.cells.slice(width).join('')), title, placed: placed?.has(at) ?? false, places: checked?.tables[index]?.rows[at]?.flatMap(cell => cell.parts.map(placeOf)) ?? [] };
    });
  });
}

/**
 * The titles can differ by a part, such as a code that stands beside them. One reading can give a table
 * for each title, and another one a table with titles between the rows.
 */
const sameSection = (a: ReadRow, b: ReadRow): boolean => {
  if (a.section === b.section) return true;
  const [one, other] = [a.section || a.title, b.section || b.title];
  return one !== '' && other !== '' && (one.includes(other) || other.includes(one));
};

const equal = (a: ReadRow[], b: ReadRow[]): boolean => {
  const [first, second] = [a, b].map(rows => [...rows].sort((one, other) => one.full < other.full ? -1 : one.full > other.full ? 1 : one.section < other.section ? -1 : 1));
  return a.length === b.length && first!.every((row, index) => row.full === second![index]!.full && sameSection(row, second![index]!));
};

/** How many readings have a row, by its text. */
function votesOf(readings: ReadRow[][], text: (row: ReadRow) => string): Map<string, number> {
  const votes = new Map<string, number>();
  for (const rows of readings) for (const row of new Set(rows.map(text))) votes.set(row, (votes.get(row) ?? 0) + 1);
  return votes;
}

const FAILED: ValueReview = { reason: 'read-by-rules', message: 'No answer of the model fits the page, so these rows come from the rules. Compare the table with the original.' };
const APART: ValueReview = { reason: 'two-readings', message: 'The readings of this table do not agree. Compare the table with the original.' };
const ALONE = 'The readings of this row do not agree. Compare the row with the original.';
const OTHER_TITLE = 'The readings of this row do not agree on the title above it. Compare the section with the original.';

/** `named` is false if the readings do not agree on the names of the columns. */
interface Settled { tables: RawTable[]; named: boolean }

/** Reads a page until two readings agree. The rules are the first of them. */
async function settlePage(page: PagePieces, pngs: Uint8Array[], rules: RawTable[], provider: ModelProvider, signal?: AbortSignal): Promise<Settled> {
  const all = [rowsOf(rules)], readings: { checked: Checked; rows: ReadRow[] }[] = [];
  for (let count = 1; count <= MOST_READINGS; count++) {
    const checked = await readPage(renumber(page, count), pngs, provider, signal);
    if (checked.problems.length) continue;
    const rows = rowsOf(toRawTables(checked, page.page), checked);
    if (all.some(other => equal(other, rows))) return { tables: withReview(toRawTables(checked, page.page, textMarks(checked)), lostRows(checked, all[0]!)), named: true };
    readings.push({ checked, rows });
    all.push(rows);
  }
  if (!readings.length) return { tables: rules.map(table => ({ ...table, review: FAILED })), named: true };
  return chooseReading(readings, all, page.page);
}

/**
 * No two readings agree on the whole page. The best one has the most rows that another one has too. A
 * row that no other reading has gets a mark, and so does a row that others read in another way.
 */
function chooseReading(readings: { checked: Checked; rows: ReadRow[] }[], all: ReadRow[][], page: number): Settled {
  const full = votesOf(all, row => row.full), values = votesOf(all, row => row.values);
  const count = (row: ReadRow): number => Math.max(full.get(row.full)!, values.get(row.values)!);
  const used = readings.map(({ checked }) => new Set(checked.tables.flatMap(({ title, names, rows }) => [title, ...names, ...rows.flat()].flatMap(cell => cell.parts.map(placeOf)))));
  // Text that no other reading uses at all is no objection to a reading. The others can have lost the row.
  const isNew = (row: ReadRow, index: number): boolean => used.every((places, other) => other === index || !row.places.some(place => places.has(place)));
  const scores = readings.map(({ rows }, index) => rows.reduce((sum, row) => sum + (full.get(row.full)! > 1 ? 1 : values.get(row.values)! > 1 ? 0.9 : isNew(row, index) ? 0.01 : -1), 0));
  const best = readings[scores.indexOf(Math.max(...scores))]!, { checked, rows } = best;
  const marks = textMarks(checked), apart = new Set<number>(), tableOf = (key: string): number => Number(key.split(':')[0]);
  const mark = (key: string, reason = ALONE): void => { if (!marks.has(key)) marks.set(key, reason); };
  // The same row can stand under more than one title.
  const others = new Map<string, ReadRow[]>();
  for (const row of all.filter(reading => reading !== rows).flat()) for (const text of new Set([row.full, row.values])) { const list = others.get(text); if (list) list.push(row); else others.set(text, [row]); }
  for (const row of rows) {
    if (count(row) === 1) mark(row.key);
    else {
      // A reading without a title is no objection to a title that stands in its place.
      const same = [row.full, row.values].flatMap(text => others.get(text) ?? []);
      if (!same.some(other => sameSection(row, other)) && !(row.placed && same.every(other => !other.section && !other.title))) mark(row.key, OTHER_TITLE);
    }
  }
  const own = new Set(rows.flatMap(row => [row.full, row.values])), byPlace = new Map<string, ReadRow[]>();
  for (const row of rows) for (const place of row.places) byPlace.set(place, [...byPlace.get(place) ?? [], row]);
  for (const row of readings.flatMap(reading => reading === best ? [] : reading.rows)) {
    if (count(row) === 1 || own.has(row.full) || own.has(row.values) || !row.places.length) continue;
    const here = new Set(row.places.flatMap(place => byPlace.get(place) ?? []));
    for (const other of here) if (count(other) <= count(row)) mark(other.key);
    // Two readings have a row that this one does not have. The mark goes to the table above it.
    if (!here.size) apart.add(tableAbove(checked, Number(row.places[0]!.split(' ')[1])));
  }
  checked.tables.forEach((_, table) => { const inside = rows.filter(row => tableOf(row.key) === table); if (inside.length > 1 && inside.every(row => count(row) === 1)) apart.add(table); });
  return {
    tables: withReview(toRawTables(checked, page, marks), new Set([...apart, ...lostRows(checked, all[0]!)])),
    named: rows.every(row => full.get(row.full)! > 1 || count(row) === 1)
  };
}

const withReview = (tables: RawTable[], apart: Set<number>): RawTable[] => tables.map((table, index) => apart.has(index) ? { ...table, review: APART } : table);

/** The tables that a line stands beside which the rules read as a row, but which the model leaves out also after a question. */
function lostRows({ doubts }: Checked, rules: ReadRow[]): Set<number> {
  const texts = new Set(rules.map(({ text }) => text));
  return new Set(doubts.filter(({ lost }) => lost && texts.has(lost)).map(({ table }) => table));
}

/** The last table that starts above a place on the page. */
function tableAbove({ tables }: Checked, y: number): number {
  const tops = tables.map(({ names, rows }) => Math.min(...[...names, ...rows.flat()].flatMap(cell => cell.parts.map(({ piece }) => piece.y0))));
  return tops.reduce((best, top, index) => top <= y && (tops[best]! > y || top > tops[best]!) ? index : best, 0);
}
