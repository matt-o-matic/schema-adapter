// The command line. Each command calls the same public functions that an application calls.
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { extractRecords } from './documents/extract.js';
import { rankTables, suggestMapping } from './engine.js';
import { AdapterError } from './errors.js';
import { applyMapping, approveMapping, moveColumns, previewMapping } from './mapping.js';
import { acceptProposal, proposeSchema, type SchemaProposal } from './propose.js';
import { openai } from './providers/openai.js';
import { readDocument, type DocumentResult } from './read.js';
import { requireSchema } from './schema.js';
import { startDemo } from './demo.js';
import { tableNames } from './table-names.js';
import type { ApprovedMapping, Mapping, ModelProvider, Share, SuggestedField, Table, TableSchema, Usage } from './types.js';
import { Meter } from './usage.js';

const HELP = `Usage: schema-adapter <command> [file] [options]

Commands
  tables <file>              List the tables in a file
  propose <file>             Propose a schema from a workbook, SQL, JSON Schema or a data file
  accept <proposal.json>     Write one schema file for each table of a reviewed proposal
  map <file>                 Suggest a mapping from the file to a schema
  approve <draft.json>       Approve a mapping that a person reviewed
  convert <file>             Convert the file to JSON rows with an approved mapping
  extract <file>             Read receipts, quotes or invoices (needs --ai and --send-document)
  demo                       Open the review page on this computer

Options
  --schema <file>            The target schema
  --mapping <file>           The approved mapping (convert)
  --file <file>              The source file of the draft (approve)
  --table <label>            The table to use, by its label or its id, such as T2. The default is the best match for the schema
  --out <path>               Write the result to a file, or to a folder (accept)
  --reviewed <names|all>     The columns that a person checked (approve)
  --values-reviewed          A person compared the values with the original (images and lists)
  --accept-questions         Accept a proposal that has open questions
  --draft                    Run a draft mapping to see the rows (convert)
  --move                     Move the original cells and convert nothing (convert)
  --name <name>              The table name if the source has none (propose)
  --header <label=row|none>  Correct the header row of a table. You can repeat this option
  --ocr                      Read text from images on this computer
  --ai openai                Use a model. The key comes from OPENAI_API_KEY
  --model <name>             The model to use
  --share <masked|raw>       What the model sees of a table. The default is masked
  --send-document            Let the provider see the text and the images of the file
  --date-order <MDY|DMY>     The order of dates that can be read in two ways (extract)
  --century <1900|2000>      The century of two-digit years (extract)
  --dollar <code>            The currency of "$", such as USD (extract)
  --pages <1,2,5-8>          Read only these pages (extract)
  --port <number>            The port of the review page. The default is 4310
  --help, --version

Results go to standard output unless you use --out. Messages go to standard error.
Exit codes: 0 done, 1 error, 2 done but something needs a review.
`;

const OPTIONS = {
  schema: { type: 'string' }, mapping: { type: 'string' }, file: { type: 'string' }, table: { type: 'string' }, out: { type: 'string', short: 'o' },
  reviewed: { type: 'string' }, 'values-reviewed': { type: 'boolean' }, 'accept-questions': { type: 'boolean' }, draft: { type: 'boolean' }, move: { type: 'boolean' },
  name: { type: 'string' }, header: { type: 'string', multiple: true }, ocr: { type: 'boolean' }, ai: { type: 'string' }, model: { type: 'string' }, share: { type: 'string' }, 'send-document': { type: 'boolean' },
  'date-order': { type: 'string' }, century: { type: 'string' }, dollar: { type: 'string' }, pages: { type: 'string' }, port: { type: 'string' },
  help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' }
} as const;

type Values = ReturnType<typeof parse>['values'];
const parse = (args: string[]) => parseArgs({ args, options: OPTIONS, allowPositionals: true });
const usage = (message: string): AdapterError => new AdapterError('INVALID_INPUT', message);
const say = (text: string): void => { process.stderr.write(`${text}\n`); };
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

async function readJson<T>(file: string | undefined, option: string): Promise<T> {
  if (!file) throw usage(`Add ${option} <file>.`);
  let text: string;
  try { text = await readFile(file, 'utf8'); } catch { throw usage(`The file ${file} cannot be opened.`); }
  try { return JSON.parse(text.replace(/^\uFEFF/, '')) as T; } catch { throw usage(`${file} is not valid JSON.`); }
}

async function write(value: unknown, out: string | undefined): Promise<void> {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (!out) { process.stdout.write(text); return; }
  await mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await writeFile(out, text);
  say(`Wrote ${out}`);
}

/** Control characters in a file could change the terminal. */
const shown = (text: unknown, width: number): string => {
  const line = String(text ?? '').replace(/[\p{Cc}\p{Cf}]+/gu, ' ');
  return line.length > width ? `${line.slice(0, width - 1)}…` : line;
};
function printTable(rows: unknown[][], limits: number[]): void {
  const cells = rows.map(row => row.map((cell, index) => shown(cell, limits[index]!)));
  const widths = limits.map((_, index) => Math.max(...cells.map(row => row[index]!.length)));
  for (const row of cells) say(`  ${row.map((cell, index) => cell.padEnd(widths[index]!)).join('  ').trimEnd()}`);
}

export function providerFrom(values: { ai?: string; model?: string }, meter?: Meter): ModelProvider | undefined {
  if (values.ai === undefined) return undefined;
  if (values.ai !== 'openai') throw usage('The only built-in provider is "openai". To use a different provider, call the library.');
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw usage('Set OPENAI_API_KEY to use --ai openai.');
  const provider = openai({ apiKey, ...(values.model ? { model: values.model } : {}) });
  return meter ? meter.wrap(provider) : provider;
}

function tellUsage({ models }: Usage): void {
  const count = (value: number): string => value.toLocaleString('en-US');
  for (const { model, calls, unreported, ...tokens } of models) {
    say(`${shown(model, 60)}: ${plural(calls, 'call')}, ${count(tokens.inputTokens)} input tokens (${count(tokens.cachedInputTokens)} from the cache, ${count(tokens.cacheWriteTokens)} written to it), ${count(tokens.outputTokens)} output tokens (${count(tokens.reasoningTokens)} for reasoning).${unreported ? ` ${plural(unreported, 'call')} gave no number of tokens.` : ''}`);
  }
}

function headersFrom(values: Values): Record<string, number | 'none'> | undefined {
  if (!values.header) return undefined;
  return Object.fromEntries(values.header.map(item => {
    const at = item.lastIndexOf('=');
    const row = item.slice(at + 1);
    if (at < 1 || !(row === 'none' || /^[1-9]\d*$/.test(row))) throw usage('Write --header as "label=row" or "label=none".');
    return [item.slice(0, at), row === 'none' ? 'none' : Number(row)];
  }));
}

function readOptions(values: Values, provider: ModelProvider | undefined) {
  return { headerRows: headersFrom(values), ...(values.ocr ? { ocr: true } : {}), ...(provider && values['send-document'] ? { readImages: { provider, sendDocument: true as const }, readPages: { provider, sendDocument: true as const }, readSheets: { provider, sendDocument: true as const } } : {}) };
}

function warn(document: Pick<DocumentResult, 'warnings' | 'skipped' | 'noRecordsReason'>): void {
  for (const warning of document.warnings) say(`Note: ${shown(warning, 400)}`);
  for (const { label, reason } of document.skipped) say(`Left out "${shown(label, 60)}": ${shown(reason, 300)}`);
}

async function pickTable(document: DocumentResult, values: Values, schema: TableSchema): Promise<Table> {
  const table = await chooseTable(document, values, schema);
  for (const note of table.notes) say(`Note: ${shown(note, 400)}`);
  return table;
}

async function chooseTable(document: DocumentResult, values: Values, schema: TableSchema): Promise<Table> {
  const { tables } = document;
  if (!tables.length) throw new AdapterError('INVALID_TABLE', document.noRecordsReason ?? 'The file has no table.');
  const names = tableNames(tables), listed = names.map(name => shown(name, 100)).join(', ');
  if (values.table !== undefined) {
    const own = tables.find(item => item.id === values.table), named = tables.filter(item => item.label === values.table), table = own ?? named[0];
    if (!table || (!own && named.length > 1)) throw usage(`${table ? 'More than one table has the name' : 'There is no table'} "${values.table}". Tables: ${listed}.`);
    return table;
  }
  if (tables.length === 1) return tables[0]!;
  const ranked = await rankTables(schema, tables);
  if (ranked[0]!.score === ranked[1]!.score) throw usage(`More than one table fits the schema. Add --table with one of: ${listed}.`);
  say(`Using the table "${shown(names[tables.indexOf(ranked[0]!.table)]!, 100)}" of ${tables.length}. Use --table to choose a different one.`);
  return ranked[0]!.table;
}

async function schemaFrom(values: Values): Promise<TableSchema> {
  const schema = await readJson<TableSchema>(values.schema, '--schema');
  requireSchema(schema);
  return schema;
}

const describe = (field: SuggestedField): string => {
  if (field.op === 'skip') return '(skip)';
  if (field.op === 'constant') return `always ${JSON.stringify(field.value)}`;
  if (field.op === 'join') return field.sources.join(' + ');
  if (field.op === 'sum') return `sum of ${field.sources.join(' + ')}`;
  return `${field.source}${field.op === 'name' ? ` (${field.part} name)` : ''}`;
};

function pagesFrom(text: string | undefined): number[] | undefined {
  if (text === undefined) return undefined;
  return text.split(',').flatMap(part => {
    const match = /^\s*(\d{1,5})(?:-(\d{1,5}))?\s*$/.exec(part);
    const [from, to] = [Number(match?.[1]), Number(match?.[2] ?? match?.[1])];
    if (!match || from < 1 || to < from) throw usage('Write --pages as "1,2,5-8".');
    return Array.from({ length: to - from + 1 }, (_, index) => from + index);
  });
}

type Command = (file: string, values: Values, signal: AbortSignal, meter: Meter) => Promise<number>;

const COMMANDS: Record<string, Command> = {
  async tables(file, values, signal, meter) {
    const document = await readDocument(file, { ...readOptions(values, providerFrom(values, meter)), signal });
    warn(document);
    if (!document.tables.length) say(document.noRecordsReason ?? 'The file has no table.');
    await write(document.tables.map(({ id, label, kind, headerRow, headerSuspect, columns, rows, review, notes }) => ({ id, label, kind, headerRow, headerSuspect, columns, rows: rows.length, needsReview: review?.reason ?? null, notes })), values.out);
    return document.tables.length ? 0 : 2;
  },

  async propose(file, values, signal, meter) {
    const provider = providerFrom(values, meter);
    const { headerRows, readImages, readPages, readSheets } = { readImages: undefined, readPages: undefined, readSheets: undefined, ...readOptions(values, provider) };
    const proposal = await proposeSchema(file, { name: values.name, provider, share: values.share as Share, headerRows, readImages, readPages, readSheets, signal });
    for (const warning of proposal.warnings) say(`Note: ${shown(warning, 400)}`);
    for (const table of proposal.tables) {
      say(`\n${shown(table.name, 60)}`);
      printTable([['column', 'type', 'required', 'confidence', 'evidence'], ...table.columns.map(column => [column.name, column.type, column.required ? 'yes' : '', column.confidence, column.evidence])], [40, 10, 8, 10, 60]);
      for (const child of table.children ?? []) say(`  with lines "${shown(child.name, 60)}": ${child.columns.map(column => shown(column.name, 60)).join(', ')}`);
    }
    if (proposal.questions.length) {
      say('\nQuestions to settle. Correct the proposal and remove each settled question from "questions".');
      for (const { id, table, column, text } of proposal.questions) say(`  ${shown(id, 20)} ${shown([table, column].filter(Boolean).join('.'), 120)}: ${shown(text, 400)}`);
    }
    say('');
    await write(proposal, values.out);
    return proposal.questions.length ? 2 : 0;
  },

  async accept(file, values) {
    const schemas = acceptProposal(await readJson<SchemaProposal>(file, '<proposal.json>'), { acceptOpenQuestions: values['accept-questions'] });
    const folder = values.out ?? '.';
    for (const schema of schemas) {
      if (!/^[\p{L}\p{N}_][\p{L}\p{N}_ .-]*$/u.test(schema.name)) throw usage(`The table name "${shown(schema.name, 60)}" cannot be a file name.`);
      await write(schema, path.join(folder, `${schema.name}.json`));
    }
    return 0;
  },

  async map(file, values, signal, meter) {
    const schema = await schemaFrom(values);
    const provider = providerFrom(values, meter);
    const document = await readDocument(file, { ...readOptions(values, provider), signal });
    warn(document);
    const table = await pickTable(document, values, schema);
    const mapping = await suggestMapping({ schema, table, provider, share: values.share as Share, signal });
    printTable([['target', 'source', 'operation', 'status', 'why'], ...Object.entries(mapping.fields).map(([name, field]) => [name, describe(field), field.op, field.status, field.why])], [40, 40, 10, 6, 80]);
    if (mapping.unusedColumns?.length) say(`Source columns that are not used: ${mapping.unusedColumns.map(label => shown(label, 60)).join(', ')}`);
    await write(mapping, values.out);
    return Object.values(mapping.fields).some(field => field.status !== 'ok') ? 2 : 0;
  },

  async approve(file, values, signal, meter) {
    const [mapping, schema] = [await readJson<Mapping>(file, '<draft.json>'), await schemaFrom(values)];
    if (!values.file) throw usage('Add --file with the source file of the draft.');
    if (!values.reviewed) throw usage('Check every column of the draft, then add --reviewed all, or --reviewed with the names of the columns.');
    const document = await readDocument(values.file, { ...readOptions(values, providerFrom(values, meter)), signal });
    const table = await pickTable(document, values, schema);
    const reviewed = values.reviewed === 'all' ? schema.columns.map(column => column.name) : values.reviewed.split(',').map(name => name.trim());
    await write(approveMapping({ schema, table, mapping, reviewed }), values.out);
    return 0;
  },

  async convert(file, values, signal, meter) {
    const [schema, saved] = [await schemaFrom(values), await readJson<ApprovedMapping | Mapping>(values.mapping, '--mapping')];
    const document = await readDocument(file, { ...readOptions(values, providerFrom(values, meter)), signal });
    warn(document);
    const table = await pickTable(document, values, schema);
    if (values.draft && values.move) throw usage('Use --draft or --move, and not both.');
    if (values.move) {
      const moved = await moveColumns({ schema, table, approved: saved as ApprovedMapping, valuesReviewed: values['values-reviewed'], signal });
      say(`Moved ${plural(moved.records.length, 'row')}.`);
      await write(moved, values.out);
      return 0;
    }
    const result = values.draft
      ? await previewMapping({ schema, table, mapping: saved as Mapping, signal })
      : await applyMapping({ schema, table, approved: saved as ApprovedMapping, valuesReviewed: values['values-reviewed'], signal });
    say(`Converted ${result.stats.converted} of ${plural(result.stats.total, 'row')}. ${result.stats.quarantined} set aside.`);
    for (const { row, errors } of result.quarantine.slice(0, 10)) say(`  Row ${row}: ${errors.map(error => `${error.column}: ${shown(error.reason, 200)}`).join(' ')}`);
    if (result.quarantine.length > 10) say(`  and ${result.quarantine.length - 10} more in "quarantine".`);
    await write(result, values.out);
    return result.ready ? 0 : 2;
  },

  async extract(file, values, signal, meter) {
    const [schema, provider] = [await schemaFrom(values), providerFrom(values, meter)];
    if (!provider) throw new AdapterError('PROVIDER_REQUIRED', 'Reading receipts, quotes and invoices needs a model. Add --ai openai.');
    const order = values['date-order'];
    if (order !== undefined && order !== 'MDY' && order !== 'DMY') throw usage('Write --date-order as MDY or DMY.');
    let last = '';
    const result = await extractRecords(file, {
      schema, provider, sendDocument: values['send-document'] === true, pages: pagesFrom(values.pages), signal,
      assume: { ...(order ? { dateOrder: order } : {}), ...(values.century ? { century: Number(values.century) } : {}), ...(values.dollar ? { dollar: values.dollar } : {}) },
      onProgress: ({ stage, done, total }) => {
        const line = `${{ read: 'Reading pages', split: 'Finding records', extract: 'Reading records' }[stage]} ${done}/${total}`;
        if (process.stderr.isTTY) process.stderr.write(`\r${line.padEnd(last.length)}`);
        last = line;
      }
    });
    if (process.stderr.isTTY && last) say('');
    for (const warning of result.warnings) say(`Note: ${shown(warning, 400)}`);
    say(`Found ${plural(result.records.length, 'record')}. ${result.records.filter(record => record.ready).length} need no review.`);
    result.records.forEach((record, index) => {
      for (const { path: at, reason, message, candidate } of record.review.slice(0, 20)) say(`  Record ${index + 1}, ${at || 'record'}: ${reason}. ${shown(message, 200)}${candidate ? ` Printed: ${shown(candidate, 60)}` : ''}`);
    });
    for (const { pages, code, message } of result.failed) say(`  Pages ${pages.join(', ')} failed: ${code}. ${shown(message, 200)} Run again with --pages ${pages.join(',')}.`);
    await write(result, values.out);
    return result.ready ? 0 : 2;
  }
};

export async function main(args: string[]): Promise<number> {
  const stop = new AbortController();
  const cancel = (): void => stop.abort(new Error('Stopped by the user.'));
  process.once('SIGINT', cancel);
  const meter = new Meter();
  try {
    let parsed: ReturnType<typeof parse>;
    try { parsed = parse(args); } catch (error) { throw usage(`${(error as Error).message.split('. ')[0]}. Run schema-adapter --help.`); }
    const { values, positionals: [command, file, ...rest] } = parsed;
    if (values.version) { process.stdout.write(`${JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version}\n`); return 0; }
    if (values.help || !command) { process.stdout.write(HELP); return values.help ? 0 : 1; }
    if (command === 'demo') {
      const port = Number(values.port ?? 4310);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw usage('Write --port as a number from 0 to 65535.');
      const provider = providerFrom(values, meter);
      const { url, closed } = await startDemo({ port, provider, signal: stop.signal });
      say(`The review page is at ${url}\nPress Ctrl+C to stop.${provider ? '' : '\nNo model is configured. Add --ai openai to read images and invoices.'}`);
      await closed;
      return 0;
    }
    const run = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
    if (!run) throw usage(`There is no command "${shown(command, 40)}". Run schema-adapter --help.`);
    if (!file) throw usage(`Add a file: schema-adapter ${command} <file>.`);
    if (rest.length) throw usage(`Too many files. ${command} takes one file.`);
    if (command !== 'accept' && command !== 'approve') await stat(file).catch(() => { throw usage(`The file ${file} cannot be opened.`); });
    return await run(file, values, stop.signal, meter);
  } catch (error) {
    if (!(error instanceof AdapterError)) throw error;
    say(`${error.code}: ${shown(error.message, 2000)}`);
    return 1;
  } finally {
    process.removeListener('SIGINT', cancel);
    tellUsage(meter.total);
  }
}
