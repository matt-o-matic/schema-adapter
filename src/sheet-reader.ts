// Reads the sheets of a workbook or a CSV file together with a provider. A sheet gets a second and a third
// reading if the first one does not agree with the rules, and each row that only one reading has gets a mark.
import { AdapterError } from './errors.js';
import { isBlank } from './ops.js';
import { ask } from './provider.js';
import { kindsOf, placeOf, placeTables, plain, ranges, sectionsOf, settleHidden, shareNames, SHEET_INSTRUCTIONS, SHEET_RESPONSE, sheetInput, toRawTable, viewOf, widthOf, type Checked, type Sheet, type SheetAnswer, type View } from './sheet-tables.js';
import { buildTables, checkTableLimits, type HeaderRows, type RawTable } from './tables.js';
import type { Cell, Limits, ModelProvider, Table, ValueReview } from './types.js';

export interface ReadSheets {
  provider: ModelProvider;
  /** Confirms that the content of the sheets can go to the provider. Without `true`, nothing is sent. */
  sendDocument: boolean;
  /** Sheets that are read at the same time. The default is 4. */
  concurrency?: number;
}

/** How often the model gets its answer back if it does not fit the sheet. */
const MOST_ANSWERS = 3;
const MOST_READINGS = 3;
const MOST_REASONS = 12;

/** A sheet with one row or one column has no table. */
const canHaveTable = ({ rows }: Sheet): boolean => rows.length > 1 && rows.some(cells => cells.filter(cell => plain(cell)).length > 1);

type Built = ReturnType<typeof buildTables>;
interface Settled { built: Built; warnings: string[] }

/** Lets other work of the process run between two steps. A sheet can have 100,000 rows. */
const pause = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/**
 * Reads the layout of the sheets. `rules` has the tables that the rules found in each sheet. They are compared with
 * the answers of the model, and they stay if no answer fits the sheet. Null for a sheet stands for the tables of the rules.
 */
export async function readSheetTables(sheets: Sheet[], rules: Table[][], { provider, concurrency = 4 }: ReadSheets, limits: Limits, headerRows: HeaderRows = {}, signal?: AbortSignal): Promise<{ sheets: (Built | null)[]; reviews: (ValueReview | null)[]; warnings: string[] }> {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new AdapterError('INVALID_INPUT', 'concurrency must be a positive whole number.');
  const read: (Built | null)[] = sheets.map(() => null), reviews: (ValueReview | null)[] = sheets.map(() => null), warnings: string[][] = sheets.map(() => []);
  // The caller corrected the header of a sheet, so the rules read it with this header.
  const isCorrected = (index: number): boolean => rules[index]!.some(({ id, label }) => Object.hasOwn(headerRows, id) || Object.hasOwn(headerRows, label));
  const wanted = sheets.flatMap((sheet, index) => canHaveTable(sheet) && !isCorrected(index) ? [index] : []);
  const next = async (): Promise<void> => {
    for (let index = wanted.shift(); index !== undefined; index = wanted.shift()) {
      const settled = await settleSheet(sheets[index]!, rules[index]!, provider, limits, signal);
      if (settled) { read[index] = settled.built; warnings[index] = settled.warnings; } else reviews[index] = FAILED;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, wanted.length) }, next));
  const shared = shareNames(read.flatMap(built => built?.tables ?? []));
  return { sheets: read.map(built => built && { ...built, tables: shared.splice(0, built.tables.length) }), reviews, warnings: warnings.flat() };
}

const nameOf = ({ heading }: Sheet): string => heading ? `The sheet "${heading}"` : 'The file';

/** Asks for the layout of a sheet. If the answer does not fit, the model gets the reasons and answers again. */
async function readSheet(view: View, provider: ModelProvider, signal?: AbortSignal): Promise<Checked> {
  const input = sheetInput(view);
  let question = input, asked = '', best: Checked | null = null;
  for (let count = 1; ; count++) {
    const { output } = await ask<SheetAnswer>(provider, { task: 'read-table', instructions: SHEET_INSTRUCTIONS, input: question, responseSchema: SHEET_RESPONSE, signal });
    const checked = placeTables(output, view), { problems, loose, doubts } = checked;
    const reasons = [...problems, ...loose, ...(problems.length ? [] : doubts)];
    if (!best || costOf(checked) <= costOf(best)) best = checked;
    // The model can keep its answer at a place that was only a doubt.
    if (count === MOST_ANSWERS || !reasons.length || (!problems.length && reasons.join() === asked)) return best;
    asked = reasons.join();
    const list = reasons.length > MOST_REASONS ? [...reasons.slice(0, MOST_REASONS), `There are ${reasons.length - MOST_REASONS} more places.`] : reasons;
    question = `${input}\n\nYour last answer was:\n${JSON.stringify(output)}\n\n${problems.length ? 'It does not fit the sheet' : 'Look at these places again. They can be wrong'}:\n${list.join('\n')}\nCorrect it, and give the whole answer again.`;
  }
}

/** A new answer can be worse than the one before it. */
const costOf = ({ problems, loose, doubts }: Checked): number => problems.length * 10_000 + loose.length * 100 + doubts.length;

/**
 * A record of a reading, so that two readings can be compared. `values` stands for the place and the text of each cell, and
 * `full` for the names of these columns too. A name that the file does not have counts as no name.
 */
interface ReadRow { table: number; row: number; values: number; full: number; section: string }

/** Gives equal texts the same number. All readings of a sheet use the same one, and numbers are quick to compare. */
class Numbers {
  private readonly known = new Map<string, number>();
  of(text: string): number { let number = this.known.get(text); if (number === undefined) { number = this.known.size; this.known.set(text, number); } return number; }
}
/** More than the kinds of rows that four readings of the largest sheet can have. */
const MOST_KINDS = 10_000_000;

const PLAIN = /^[!-~]*$/;
const tidy = (cell: unknown): string => { const text = String(cell ?? ''); return PLAIN.test(text) ? text : text.normalize('NFKC').replace(/\s+/g, ''); };
const lettersOf = (text: string): string => tidy(text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Tables with `isNamed`, which says for each table and column if the name is from the file. `places` has the place of each table in the answer. */
interface Named { tables: Table[]; places?: number[]; isNamed: (table: number, column: number) => boolean }

const widthOfTable = (table: Table): number => table.columns.length - sectionsOf(table);
const namesOf = ({ tables, isNamed }: Named, index: number): string[] => tables[index]!.columns.slice(0, widthOfTable(tables[index]!)).map((name, column) => isNamed(index, column) ? tidy(name).replace(/\(\d+\)$/, '') : '');

/** The records of the tables. */
function rowsOf(named: Named, texts: Numbers): ReadRow[] {
  return named.tables.flatMap((table, index) => {
    const width = widthOfTable(table), names = namesOf(named, index), title = lettersOf(table.titles.at(-1) ?? '');
    let made = 0, before: [string, string] = ['', ''];
    const places = table.columnIndexes.slice(0, width).map(at => at < 0 ? `+${++made}` : String(at));
    return table.rows.filter(row => !row.problem).map(({ row, cells }) => {
      let values = `${row}`, filled = '';
      for (let column = 0; column < width; column++) {
        const text = tidy(cells[column]);
        if (text) { values += `|${places[column]}=${text}`; filled += `|${names[column]}`; }
      }
      const own = cells.slice(width).join(''), number = texts.of(values);
      if (own !== before[0]) before = [own, lettersOf(own)];
      return { table: named.places?.[index] ?? index, row, values: number, full: number * MOST_KINDS + texts.of(filled), section: before[1] || title };
    });
  });
}

/** A quick look if the tables are the same, cell by cell. It can say no if only a space is different. */
function isSame(a: Named, b: Named): boolean {
  return a.tables.length === b.tables.length && a.tables.every((table, index) => {
    const other = b.tables[index]!, width = widthOfTable(table), names = namesOf(b, index), titles = [table, other].map(({ titles }) => lettersOf(titles.at(-1) ?? ''));
    if (width !== widthOfTable(other) || namesOf(a, index).some((name, column) => name !== names[column] || table.columnIndexes[column] !== other.columnIndexes[column])) return false;
    const [rows, others] = [table.rows.filter(row => !row.problem), other.rows.filter(row => !row.problem)];
    let last: Cell[] = [], same = false;
    return rows.length === others.length && rows.every(({ row, cells }, at) => {
      const { row: number, cells: right } = others[at]!, texts = [cells.slice(width).join(''), right.slice(width).join('')];
      if (row !== number) return false;
      for (let column = 0; column < width; column++) if (cells[column] !== right[column] && (!isBlank(cells[column]) || !isBlank(right[column]))) return false;
      if (at && texts[0] === last[0] && texts[1] === last[1]) return same;
      last = texts;
      same = sameSection(lettersOf(texts[0]!) || titles[0]!, lettersOf(texts[1]!) || titles[1]!);
      return same;
    });
  });
}

/** The titles can differ by a part, such as the title of the whole sheet above the title of a group. */
const sameSection = (a: string, b: string): boolean => a === b || (a !== '' && b !== '' && (a.includes(b) || b.includes(a)));

const equal = (a: ReadRow[], b: ReadRow[]): boolean => {
  if (a.length !== b.length) return false;
  const byFull = new Map<number, ReadRow[]>();
  for (const row of b) { const same = byFull.get(row.full); if (same) same.push(row); else byFull.set(row.full, [row]); }
  return a.every(row => {
    const found = byFull.get(row.full), at = found?.findIndex(other => sameSection(row.section, other.section)) ?? -1;
    if (at >= 0) found!.splice(at, 1);
    return at >= 0;
  });
};

const FAILED: ValueReview = { reason: 'read-by-rules', message: 'No answer of the model fits the sheet, so these rows come from the rules. Compare the table with the original.' };
const APART: ValueReview = { reason: 'two-readings', message: 'The readings of this table do not agree. Compare the table with the original.' };
const ALONE = 'The readings of this row do not agree. Compare the row with the original.';
const OTHER_TITLE = 'The readings of this row do not agree on the title above it. Compare the section with the original.';

interface Reading extends Named { checked: Checked; hidden: number[]; rows: ReadRow[]; built: (marks?: Map<number, string>[], reviews?: Set<number>) => Built }

/** Makes the tables of an answer. The rows are made only when a comparison needs them. */
async function build(checked: Checked, view: View, limits: Limits, texts: Numbers): Promise<Reading> {
  const hidden = checked.tables.flatMap(table => settleHidden(table, view));
  const raw = (marks: Map<number, string>[] = []): RawTable[] => checked.tables.map((table, index) => {
    const place = placeOf(table, checked.tables, view.sheet), made = toRawTable(table, view.sheet, place, checked.tables.length, limits.maxRows, marks[index]);
    // The label must tell the tables of a sheet apart.
    return index && made.heading ? { ...made, heading: `${made.heading}, ${place}` } : made;
  });
  const first = raw();
  checkTableLimits(first, limits);
  await pause();
  // Each table alone, because a table without a record is left out, and then the numbers of the others change.
  const parts = first.map(own => buildTables([own])), tables = parts.flatMap(part => part.tables), places = parts.flatMap((part, index) => part.tables.map(() => index));
  const named: Named = { tables, places, isNamed: (table, column) => !isProposed(checked, places[table]!, tables[table]!.columnIndexes[column]!) };
  let rows: ReadRow[] | null = null;
  return {
    ...named, checked, hidden,
    get rows() { return rows ??= rowsOf(named, texts); },
    built: (marks, apart) => marks ? buildTables(raw(marks).map((table, index) => apart?.has(index) ? { ...table, review: APART } : table)) : { tables, skipped: parts.flatMap(part => part.skipped) }
  };
}

/** A column of a spread has no place in the source, and its name can be a proposal. */
const isProposed = ({ tables }: Checked, table: number, at: number): boolean => at < 0 || Boolean(tables[table]!.columns.find(column => column.at === at)?.proposed);

/** Reads a sheet until two readings agree. The rules are the first of them. Null if no answer fits the sheet. */
async function settleSheet(sheet: Sheet, rules: Table[], provider: ModelProvider, limits: Limits, signal?: AbortSignal): Promise<Settled | null> {
  const kinds = kindsOf(sheet, widthOf(sheet)), readings: Reading[] = [], texts = new Numbers();
  const named: Named = { tables: rules, isNamed: (table, column) => rules[table]!.columns[column] !== `Column ${rules[table]!.columnIndexes[column]! + 1}` };
  let known: ReadRow[] | null = null;
  for (let count = 1; count <= MOST_READINGS; count++) {
    await pause();
    const view = viewOf(sheet, kinds, count), checked = await readSheet(view, provider, signal);
    if (checked.problems.length) continue;
    await pause();
    const reading = await build(checked, view, limits, texts);
    await pause();
    // A table with one price for each size is only made if two answers of the model say so. The rules never make one.
    let agrees = [named, ...readings].some(other => isSame(other, reading));
    if (!agrees) {
      for (const other of [null, ...readings]) {
        await pause();
        if (equal(other ? other.rows : known ??= rowsOf(named, texts), reading.rows)) { agrees = true; break; }
      }
    }
    if (agrees) return { built: reading.built(), warnings: warningsOf(reading, sheet, rules) };
    readings.push(reading);
  }
  if (!readings.length) return null;
  await pause();
  return chooseReading(readings, known ??= rowsOf(named, texts), sheet, rules);
}

const rowsText = (numbers: number[]): string => `${numbers.length === 1 ? 'row' : 'rows'} ${ranges(numbers)}`;

/** The rows that no table has, so that no value is lost without a trace. */
function warningsOf({ checked: { lost, outside, tables }, hidden }: Reading, sheet: Sheet, rules: Table[]): string[] {
  const inside = (row: number): boolean => tables.some(table => row >= table.from && row <= table.to && table.columns.some(({ at }) => plain(sheet.rows[row]![at])));
  const number = (rows: number[]): string => rowsText([...new Set(rows)].sort((a, b) => a - b).map(row => sheet.rowNumbers[row]!));
  const away = lost.filter(row => !inside(row)), left = [...outside].filter(row => sheet.rows[row]!.some(cell => plain(cell)));
  return [
    ...(!tables.length && rules.some(({ rows }) => rows.some(row => !row.problem)) ? [`The rules found a table in ${nameOf(sheet).replace('The', 'the')}, but the provider found none there.`] : []),
    ...(away.length ? [`${nameOf(sheet)} has values in ${number(away)} that are in no table, and the provider did not say what they are.`] : []),
    ...(left.length && tables.length ? [`${nameOf(sheet)} has text outside of its tables in ${number(left)}.`] : []),
    ...(hidden.length ? [`${nameOf(sheet)} has values of a kind that the provider did not see in ${number(hidden)}, so they are set aside.`] : [])
  ];
}

/** How many readings have a row. */
function votesOf(readings: ReadRow[][], numberOf: (row: ReadRow) => number): Map<number, number> {
  const votes = new Map<number, number>();
  for (const rows of readings) for (const row of new Set(rows.map(numberOf))) votes.set(row, (votes.get(row) ?? 0) + 1);
  return votes;
}

/**
 * No two readings agree on the whole sheet. The best one has the most rows that another one has too. A row that no
 * other reading has gets a mark, and a table without a row that two others have gets a review.
 */
async function chooseReading(readings: Reading[], known: ReadRow[], sheet: Sheet, rules: Table[]): Promise<Settled> {
  const all = [known, ...readings.map(({ rows }) => rows)], values = votesOf(all, row => row.values), full = votesOf(all, row => row.full);
  await pause();
  const counts = new Map<number, number>();
  for (const rows of all) for (const row of new Set(rows.map(({ row }) => row))) counts.set(row, (counts.get(row) ?? 0) + 1);
  /** The rows that at least two others read as a record, but this one does not. */
  const lost = (rows: ReadRow[]): number[] => { const own = new Set(rows.map(({ row }) => row)); return [...counts].flatMap(([row, count]) => count > 1 && !own.has(row) ? [row] : []); };
  const scores = readings.map(({ rows }) => -2 * lost(rows).length + rows.reduce((sum, row) => sum + (full.get(row.full)! > 1 ? 1 : values.get(row.values)! > 1 ? 0.9 : -1), 0));
  const best = readings[scores.indexOf(Math.max(...scores))]!;
  const indexOf = new Map(sheet.rowNumbers.map((number, index) => [number, index]));
  const marks = best.checked.tables.map(() => new Map<number, string>()), others = new Map<number, ReadRow[]>();
  for (const row of all.filter(rows => rows !== best.rows).flat()) { const list = others.get(row.values); if (list) list.push(row); else others.set(row.values, [row]); }
  for (const row of best.rows) {
    const same = others.get(row.values);
    if (!same) marks[row.table]!.set(indexOf.get(row.row)!, ALONE);
    else if (!same.some(other => sameSection(row.section, other.section))) marks[row.table]!.set(indexOf.get(row.row)!, OTHER_TITLE);
  }
  await pause();
  const apart = new Set<number>(), missing = lost(best.rows);
  for (const row of missing) { const at = indexOf.get(row)!, near = best.checked.tables.findLastIndex(({ from }) => from <= at); apart.add(Math.max(0, near)); }
  best.checked.tables.forEach((_, table) => { const rows = best.rows.filter(row => row.table === table); if (rows.length > 1 && rows.every(row => !others.has(row.values))) apart.add(table); });
  const unsure = best.rows.some(row => values.get(row.values)! > 1 && full.get(row.full)! === 1);
  await pause();
  return {
    built: best.built(marks, apart),
    warnings: [
      ...warningsOf(best, sheet, rules),
      ...(missing.length ? [`${nameOf(sheet)} has records in ${rowsText(missing.sort((a, b) => a - b))} in two readings, but not in the chosen one. Look if they are missing.`] : []),
      ...(unsure ? [`Some names of the columns of ${nameOf(sheet).replace('The', 'the')} are not certain, because the readings do not agree on them. Compare the names with the original.`] : [])
    ]
  };
}
