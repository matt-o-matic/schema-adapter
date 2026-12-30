// Review, approval and use of a mapping. The caller stores the approved mapping and is
// responsible for who may approve it.
import { createHash } from 'node:crypto';
import { AdapterError, type Problem } from './errors.js';
import { DEFAULT_LIMITS } from './limits.js';
import { NAME_PARTS, OPERATION_NAMES } from './ops.js';
import { runTask } from './pool.js';
import { sectionLabels, type MovedRecord } from './run.js';
import { requireSchema } from './schema.js';
import type { ApprovedMapping, DateOrder, Mapping, MappingResult, NumberFormat, Operation, SuggestedField, Table, TableSchema } from './types.js';

export interface RunOptions { timeoutMs?: number; maxMemoryMb?: number; signal?: AbortSignal }

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const SCALARS = new Set(['string', 'number', 'boolean']);
const ADVICE = ['op', 'confidence', 'status', 'why'];
const PROPERTIES: Record<string, string[]> = {
  text: ['source', 'fillDown', 'noValue'], number: ['source', 'decimal', 'percent', 'fillDown', 'noValue'], integer: ['source', 'decimal', 'percent', 'fillDown', 'noValue'], boolean: ['source', 'fillDown', 'noValue'],
  date: ['source', 'order', 'fillDown', 'noValue'], datetime: ['source', 'order', 'fillDown', 'noValue'], name: ['source', 'part', 'fillDown'],
  join: ['sources', 'separator'], sum: ['sources', 'decimal', 'percent', 'blankAsZero'], map: ['source', 'values', 'default', 'fillDown'], constant: ['value'], skip: []
};
const NEEDS_SOURCE = new Set(['text', 'number', 'integer', 'boolean', 'date', 'datetime', 'name', 'map']);

export function requireTable(table: unknown): asserts table is Table {
  const value = table as Table;
  if (!isObject(table) || !Array.isArray(value.columns) || value.columns.some(label => typeof label !== 'string') || new Set(value.columns).size !== value.columns.length) {
    throw new AdapterError('INVALID_TABLE', 'A table needs a list of different column names. Use a table from readDocument.');
  }
  if (!Array.isArray(value.rows) || value.rows.some(row => !Array.isArray(row?.cells) || row.cells.length !== value.columns.length)) {
    throw new AdapterError('INVALID_TABLE', 'Each row needs one cell for each column. Use a table from readDocument.');
  }
}

/** Checks a mapping against a schema and a table, and returns every problem. */
export function validateMapping(mapping: unknown, schema: TableSchema, table: Pick<Table, 'columns'>): Problem[] {
  const fields = (mapping as Mapping | undefined)?.fields;
  if (!isObject(fields)) return [{ path: 'fields', message: 'The mapping needs a "fields" object.' }];
  const problems: Problem[] = [];
  const targets = new Set(schema.columns.map(column => column.name));
  const sources = new Set(table.columns);
  for (const name of Object.keys(fields)) if (!targets.has(name)) problems.push({ path: name, message: 'This column is not in the schema.' });
  for (const { name, type } of schema.columns) {
    const add = (message: string): void => { problems.push({ path: name, message }); };
    const field = Object.hasOwn(fields, name) ? fields[name] as any : undefined;
    if (!isObject(field)) { add('This schema column has no entry in the mapping.'); continue; }
    if (!OPERATION_NAMES.includes(field.op as any)) { add(`Use one of: ${OPERATION_NAMES.join(', ')}.`); continue; }
    const unknown = Object.keys(field).filter(key => field[key] !== undefined && !ADVICE.includes(key) && !PROPERTIES[field.op as string]!.includes(key));
    if (unknown.length) add(`"${field.op}" has no property ${unknown.map(key => `"${key}"`).join(', ')}.`);
    if (NEEDS_SOURCE.has(field.op as string) && !sources.has(field.source as string)) add(`The source column "${String(field.source)}" is not in this table.`);
    if (field.op === 'name' && !NAME_PARTS.includes(field.part as any)) add(`Use a name part: ${NAME_PARTS.join(', ')}.`);
    if (field.op === 'join' && !(Array.isArray(field.sources) && field.sources.length && field.sources.every(source => sources.has(source)))) add('Join needs a list of source columns from this table.');
    if (field.op === 'join' && field.separator !== undefined && typeof field.separator !== 'string') add('The separator must be text.');
    if (field.op === 'sum' && !(Array.isArray(field.sources) && field.sources.length > 1 && field.sources.every(source => sources.has(source)) && new Set(field.sources).size === field.sources.length)) add('Sum needs a list of two or more different source columns from this table.');
    if (field.op === 'sum' && type !== 'number' && type !== 'integer') add('Sum needs a number or integer column.');
    if (field.blankAsZero !== undefined && typeof field.blankAsZero !== 'boolean') add('blankAsZero must be true or false.');
    if (field.op === 'map' && !(isObject(field.values) && Object.keys(field.values).length && Object.values(field.values).every(value => typeof value === 'string'))) add('Map needs a "values" object with text values.');
    if (field.op === 'map' && field.default !== undefined && typeof field.default !== 'string') add('The default must be text.');
    if (field.op === 'constant' && !SCALARS.has(typeof field.value)) add('Constant needs a text, number or boolean value.');
    if ((field.op === 'date' || field.op === 'datetime') && field.order !== undefined && field.order !== 'MDY' && field.order !== 'DMY') add('Use MDY or DMY for the date order.');
    if (field.op === 'number' || field.op === 'integer' || field.op === 'sum') {
      if (field.decimal !== undefined && field.decimal !== '.' && field.decimal !== ',') add('Use "." or "," for the decimal mark.');
      if (field.percent !== undefined && field.percent !== 'number' && field.percent !== 'fraction') add('Use "number" or "fraction" for percent.');
    }
    if (field.noValue !== undefined && !(Array.isArray(field.noValue) && field.noValue.every((text: unknown) => typeof text === 'string' && text.trim()))) add('noValue needs a list of texts.');
    if (field.fillDown !== undefined && typeof field.fillDown !== 'boolean') add('fillDown must be true or false.');
  }
  return problems;
}

function requireMapping(mapping: unknown, schema: TableSchema, table: Pick<Table, 'columns'>): void {
  const problems = validateMapping(mapping, schema, table);
  if (problems.length) throw new AdapterError('INVALID_MAPPING', `The mapping has errors. ${problems.map(p => `${p.path}: ${p.message}`).join(' ')}`, { problems });
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const fingerprint = (value: unknown): string => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
// Only the table part of a schema affects a table mapping.
// Aliases, descriptions and known values do not change a result.
const schemaFingerprint = ({ name, columns, requireOneOf }: TableSchema): string => fingerprint({
  name, requireOneOf,
  columns: columns.map(({ name, type, required, maxLength, values }) => ({ name, type, required: Boolean(required), maxLength, values: type === 'enum' ? values : undefined }))
});

/** Keeps the operation and drops the advice around it, which can quote the source file. */
function operationOf(field: SuggestedField): Operation {
  const { confidence: _confidence, status: _status, why: _why, ...operation } = field;
  return structuredClone(operation) as Operation;
}

/**
 * Turns a reviewed draft into a mapping that can be stored and used again.
 * `reviewed` lists every schema column that a person checked, including skipped columns.
 */
export function approveMapping({ schema, table, mapping, reviewed }: { schema: TableSchema; table: Table; mapping: Mapping; reviewed: string[] }): ApprovedMapping {
  requireSchema(schema);
  requireTable(table);
  requireMapping(mapping, schema, table);
  const missing = schema.columns.filter(column => !Array.isArray(reviewed) || !reviewed.includes(column.name)).map(column => column.name);
  if (missing.length) throw new AdapterError('REVIEW_REQUIRED', `A person must review every column. Not reviewed: ${missing.join(', ')}.`, { problems: missing.map(path => ({ path, message: 'Not reviewed.' })) });
  const skipped = schema.columns.filter(column => column.required && mapping.fields[column.name]!.op === 'skip').map(column => column.name);
  if (skipped.length) throw new AdapterError('REQUIRED_NOT_MAPPED', `These required columns are skipped: ${skipped.join(', ')}.`, { problems: skipped.map(path => ({ path, message: 'Required.' })) });
  const saved = {
    format: 'approved-mapping' as const,
    version: 1 as const,
    schemaFingerprint: schemaFingerprint(schema),
    sourceColumns: columnsFor(table, mapping.fields),
    fields: Object.fromEntries(schema.columns.map(column => [column.name, operationOf(mapping.fields[column.name]!)]))
  };
  return { ...saved, digest: fingerprint(saved) };
}

/** Next month's file can have no section titles, so an added column counts only if a field reads it. */
const columnsFor = (table: Table, fields: Record<string, Operation>): string[] => {
  const read = new Set(Object.values(fields).flatMap(field => 'sources' in field ? field.sources : 'source' in field ? [field.source] : []));
  const added = new Set(sectionLabels(table));
  return table.columns.filter(label => !added.has(label) || read.has(label));
};

// "Balance (2)" and "Column 3" name a position, and so does a name that a provider proposed. Those files must keep their column order.
const positional = (label: string): boolean => / \(\d+\)$/.test(label) || /^Column \d+$/.test(label);

function requireApproved(approved: ApprovedMapping, schema: TableSchema, table: Table): void {
  requireSchema(schema);
  requireTable(table);
  if (!isObject(approved) || approved.format !== 'approved-mapping' || approved.version !== 1) throw new AdapterError('INVALID_MAPPING', 'This is not an approved mapping. Use approveMapping, or previewMapping for a draft.');
  const { digest, ...saved } = approved;
  if (fingerprint(saved) !== digest) throw new AdapterError('MAPPING_CHANGED', 'The approved mapping was edited. Review and approve it again.');
  if (saved.schemaFingerprint !== schemaFingerprint(schema)) throw new AdapterError('SCHEMA_CHANGED', 'The schema changed after approval. Review the mapping again.');
  const current = columnsFor(table, saved.fields);
  const ordered = saved.sourceColumns.some(positional) || current.some(label => positional(label) || table.proposedNames?.includes(label));
  const key = (labels: string[]): string => JSON.stringify(ordered ? labels : [...labels].sort());
  if (key(saved.sourceColumns) !== key(current)) {
    const [was, is] = [new Set(saved.sourceColumns), new Set(current)];
    const gone = saved.sourceColumns.filter(label => !is.has(label));
    const added = current.filter(label => !was.has(label));
    const detail = gone.length || added.length ? `Missing: ${gone.join(', ') || 'none'}. New: ${added.join(', ') || 'none'}.` : 'The order changed, and some columns are known only by position.';
    throw new AdapterError('SOURCE_CHANGED', `The source columns changed after approval. ${detail} Review the mapping again.`);
  }
  requireMapping(approved, schema, table);
}

function requireValuesReviewed(table: Table, valuesReviewed: boolean): void {
  if (table.review && valuesReviewed !== true) throw new AdapterError('REVIEW_REQUIRED', `${table.review.message} Use previewMapping to show the values, then pass valuesReviewed: true for this file.`);
}

const taskOptions = ({ timeoutMs, maxMemoryMb, signal }: RunOptions) => ({ timeoutMs: timeoutMs ?? DEFAULT_LIMITS.timeoutMs, maxMemoryMb: maxMemoryMb ?? DEFAULT_LIMITS.maxMemoryMb, signal });
const payload = (schema: TableSchema, table: Table, fields: Mapping['fields']) => ({ schema, fields, table: { columns: table.columns, sectionColumn: table.sectionColumn, columnIndexes: table.columnIndexes, rows: table.rows } });

/** Runs a draft, so a person can see the result before approval. The result is never `ready`. */
export async function previewMapping({ schema, table, mapping, ...options }: { schema: TableSchema; table: Table; mapping: Mapping } & RunOptions): Promise<MappingResult> {
  requireSchema(schema);
  requireTable(table);
  requireMapping(mapping, schema, table);
  const result = await runTask<Omit<MappingResult, 'ready'>>('apply', payload(schema, table, mapping.fields), taskOptions(options));
  return { ...result, ready: false };
}

/**
 * Converts a file with an approved mapping. Check `ready` before you use the rows.
 * `valuesReviewed: true` says that a person checked the values of this file. It is needed only if `table.review` is set.
 */
export async function applyMapping({ schema, table, approved, valuesReviewed = false, ...options }: { schema: TableSchema; table: Table; approved: ApprovedMapping; valuesReviewed?: boolean } & RunOptions): Promise<MappingResult> {
  requireApproved(approved, schema, table);
  requireValuesReviewed(table, valuesReviewed);
  const result = await runTask<Omit<MappingResult, 'ready'>>('apply', payload(schema, table, approved.fields), taskOptions(options));
  return { ...result, ready: !result.quarantine.length };
}

export interface MovedTable {
  columns: ({ target: string; op: Operation['op']; sources: string[]; order?: DateOrder } & NumberFormat)[];
  records: MovedRecord[];
  sourceColumns: string[];
  sheet: string | null;
  headerRow: number | null;
}

/**
 * Moves the original cells to the target columns and converts nothing. Use it if your
 * application has its own parser. Only `name`, `join`, `sum`, `map` and `constant` make a new value.
 */
export async function moveColumns({ schema, table, approved, valuesReviewed = false, ...options }: { schema: TableSchema; table: Table; approved: ApprovedMapping; valuesReviewed?: boolean } & RunOptions): Promise<MovedTable> {
  requireApproved(approved, schema, table);
  requireValuesReviewed(table, valuesReviewed);
  const records = await runTask<MovedRecord[]>('move', payload(schema, table, approved.fields), taskOptions(options));
  const columns = schema.columns.flatMap(({ name }) => {
    const field = approved.fields[name]!;
    if (field.op === 'skip') return [];
    return [{ target: name, op: field.op, sources: 'sources' in field ? field.sources : 'source' in field ? [field.source] : [], ...('order' in field && field.order ? { order: field.order } : {}), ...('decimal' in field && field.decimal ? { decimal: field.decimal } : {}), ...('percent' in field && field.percent ? { percent: field.percent } : {}) }];
  });
  return { columns, records, sourceColumns: table.columns, sheet: table.sheet ?? null, headerRow: table.headerRow ?? null };
}
