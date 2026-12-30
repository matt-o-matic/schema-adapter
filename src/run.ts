// Applies a mapping to every row. Rows are independent, so one bad cell sets aside one row.
import { coerce, ConversionError, isBlank, readNumber, runOperation, toText } from './ops.js';
import { decimalMark } from './profile.js';
import type { Cell, MappingResult, OutputRow, OutputValue, SuggestedField, Table, TableSchema } from './types.js';

export interface MovedRecord {
  row: number;
  page: number | null;
  /** One value for each mapped target, as the source holds it. */
  values: Record<string, Cell>;
  /** The complete source row, aligned with `sourceColumns`. */
  cells: Cell[];
  problem?: string;
  /** Targets that an operation could not fill, such as a value with no entry in a `map`. */
  errors: { column: string; value: string; reason: string }[];
}

type Fields = Record<string, SuggestedField>;

/** The added columns that hold the titles above each row: the section column, and the added ones after it. */
export function sectionLabels({ columns, sectionColumn, columnIndexes }: Table): string[] {
  const first = sectionColumn === undefined ? -1 : columns.indexOf(sectionColumn);
  return first < 0 ? [] : columns.filter((_, index) => index === first || (index > first && columnIndexes?.[index] === -1));
}

/** The targets that read a section title. */
function titledTargets(table: Table, schema: TableSchema, fields: Fields): string[] {
  const titles = new Set(sectionLabels(table));
  return schema.columns.map(({ name }) => name).filter(name => { const field = fields[name]!; return ('sources' in field ? field.sources : 'source' in field ? [field.source] : []).some(source => titles.has(source)); });
}

function reader(table: Table, fields: Fields) {
  const positions = new Map(table.columns.map((label, index) => [label, index]));
  const lastSeen = new Map<string, Cell>();
  const filled = new Set(Object.values(fields).filter(field => 'fillDown' in field && field.fillDown && 'source' in field).map(field => (field as { source: string }).source));
  return {
    // Every row updates the last value seen, even if an earlier column of the row fails.
    note(cells: Cell[]) {
      for (const source of filled) {
        const value = cells[positions.get(source)!];
        if (!isBlank(value)) lastSeen.set(source, value!);
      }
    },
    read(cells: Cell[], field: SuggestedField, source: string): Cell {
      const value = cells[positions.get(source)!] ?? null;
      return isBlank(value) && 'fillDown' in field && field.fillDown ? lastSeen.get(source) ?? null : value;
    }
  };
}

const UNDECIDED = 'The point can start the decimals or separate the thousands, as in 8.099; set decimal to "." or ","';
/** A text such as 8.099, which is 8.099 or 8099. */
const isUndecided = (value: Cell): boolean => { const read = typeof value === 'string' && value.includes('.') ? readNumber(value) : null; return read !== null && read.printed.includes('.') && decimalMark(read.printed) === 'either'; };

/**
 * The number columns in which each point has exactly three digits behind it, if their field does not say what the point is. A mapping
 * is approved once and used for later files, so nobody looks at such a column again.
 */
function undecidedSources(table: Table, fields: Fields): Set<string> {
  const found = new Set<string>();
  for (const field of Object.values(fields)) {
    if ((field.op !== 'number' && field.op !== 'integer' && field.op !== 'sum') || field.decimal !== undefined) continue;
    for (const source of field.op === 'sum' ? field.sources : [field.source]) {
      const at = table.columns.indexOf(source);
      let some = false, proven = false;
      for (const { cells, problem } of table.rows) {
        const cell = cells[at] ?? null;
        if (problem || typeof cell !== 'string' || !cell.includes('.')) continue;
        if (isUndecided(cell)) some = true;
        else if (readNumber(cell)?.printed.includes('.')) { proven = true; break; }
      }
      if (some && !proven) found.add(source);
    }
  }
  return found;
}

export function executeMapping(schema: TableSchema, table: Table, fields: Fields): Omit<MappingResult, 'ready'> {
  const { note, read } = reader(table, fields);
  const rows: OutputRow[] = [];
  const rowSources: MappingResult['rowSources'] = [];
  const quarantine: MappingResult['quarantine'] = [], titled = titledTargets(table, schema, fields), undecided = undecidedSources(table, fields);
  for (const { row, page, cells, problem, titleProblem } of table.rows) {
    const errors: { column: string; value: string; reason: string }[] = [];
    if (problem) errors.push({ column: '', value: cells.map(toText).join(' | ').slice(0, 200), reason: problem });
    else {
      note(cells);
      const output: OutputRow = {};
      const failed = new Set<string>();
      for (const column of schema.columns) {
        const field = fields[column.name]!;
        try {
          const value: OutputValue = runOperation(field, source => {
            const cell = read(cells, field, source);
            if (undecided.has(source) && (field.op === 'number' || field.op === 'integer' || field.op === 'sum') && field.decimal === undefined && isUndecided(cell)) throw new ConversionError(UNDECIDED, cell);
            return cell;
          });
          output[column.name] = coerce(value, column, 'order' in field ? { order: field.order } : {});
          if (column.required && output[column.name] === null) throw new ConversionError('Required value is missing', '');
        } catch (error) {
          if (!(error instanceof ConversionError)) throw error;
          failed.add(column.name);
          errors.push({ column: column.name, value: toText(error.value), reason: error.message });
        }
      }
      for (const group of schema.requireOneOf ?? []) {
        if (group.every(name => output[name] === null || failed.has(name))) errors.push({ column: group.join(', '), value: '', reason: 'At least one of these columns needs a value' });
      }
      if (titleProblem) for (const name of titled) if (!failed.has(name)) errors.push({ column: name, value: toText(output[name]), reason: titleProblem });
      if (!errors.length) { rows.push(output); rowSources.push({ row, page }); }
    }
    if (errors.length) quarantine.push({ row, page, errors });
  }
  return { rows, rowSources, quarantine, stats: { total: table.rows.length, converted: rows.length, quarantined: quarantine.length } };
}

const MOVES = new Set(['text', 'number', 'integer', 'boolean', 'date', 'datetime']);

export function moveCells(schema: TableSchema, table: Table, fields: Fields): MovedRecord[] {
  const { note, read } = reader(table, fields);
  const targets = schema.columns.map(column => column.name).filter(name => fields[name]!.op !== 'skip'), titled = titledTargets(table, schema, fields);
  return table.rows.map(({ row, page, cells, problem, titleProblem }) => {
    if (!problem) note(cells);
    const values: Record<string, Cell> = {};
    const errors: MovedRecord['errors'] = [];
    for (const name of targets) {
      const field = fields[name]!;
      try {
        values[name] = MOVES.has(field.op) ? read(cells, field, (field as { source: string }).source) : runOperation(field, source => read(cells, field, source));
      } catch (error) {
        if (!(error instanceof ConversionError)) throw error;
        values[name] = null;
        errors.push({ column: name, value: toText(error.value), reason: error.message });
      }
    }
    if (titleProblem) for (const name of titled) if (!errors.some(error => error.column === name)) errors.push({ column: name, value: toText(values[name]), reason: titleProblem });
    return { row, page, values, cells, errors, ...(problem ? { problem } : {}) };
  });
}
