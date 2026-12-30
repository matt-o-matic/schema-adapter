// The entry point of every worker thread. A worker has no environment variables, a memory
// limit and a deadline. It stops runaway work. It is not a security sandbox.
import { parentPort, workerData } from 'node:worker_threads';
import { convert, documentLines } from './convert/convert.js';
import { parseMarkdownTables } from './convert/markdown-tables.js';
import { SCAN_REVIEW, findList } from './lists.js';
import { buildTables, checkTableLimits, joinPages, type HeaderRows, type RawTable } from './tables.js';
import { executeMapping, moveCells } from './run.js';
import { suggestByRules } from './suggest.js';
import { profileTable } from './profile.js';
import type { Limits, SuggestedField, Table, TableSchema } from './types.js';

// Refused values are thrown by the thousand here, and nobody reads their stack traces.
Error.stackTraceLimit = 0;

const SHEETS = ['csv', 'tsv', 'xlsx', 'xlsm'];

type MappingInput = { schema: TableSchema; table: Table; fields: Record<string, SuggestedField> };

async function extract({ bytes, format, limits, headerRows, withPieces, withSheets }: { bytes: Uint8Array; format: string; limits: Limits; headerRows?: HeaderRows; withPieces?: boolean; withSheets?: boolean }) {
  const { tables: direct, heads, ...document } = await convert({ bytes, format, limits, withPieces, withLooks: withSheets });
  let single: RawTable[] = [];
  let raw: RawTable[] = direct;
  let listReason: string | null = null;
  if (format === 'json') {
    // JSON records name their own columns, so the names go in as a header row.
    raw = direct.map((table: RawTable & { keys: string[] }) => ({ ...table, header: 'first' as const, rows: [table.keys, ...table.rows], rowNumbers: [0, ...table.rows.map((_, index) => index + 1)] }));
  } else if (!SHEETS.includes(format)) {
    const found: Omit<RawTable, 'kind'>[] = parseMarkdownTables(document.markdown, { inline: format === 'md' || format === 'txt' });
    // The PDF reader saw which rows are headers. Its tables are in the same order as in the text.
    let next = 0;
    for (const table of found) {
      const head = heads[next] as { page: number; rows: number; header?: 'first' | 'none'; ends?: number[] } | undefined;
      if (head?.page !== table.page || head?.rows !== table.rows.length) continue;
      if (head.header) table.header = head.header;
      if (head.ends?.length) table.sectionEnds = head.ends;
      next += 1;
    }
    raw = found.map(table => ({ ...table, kind: 'document' as const }));
    checkTableLimits(raw, limits);
    if (withPieces) single = raw;
    raw = joinPages(raw);
    // The text layer of a scan is a guess of the scanner.
    const scanned = new Set<number | null | undefined>(document.scannedPages);
    raw = raw.map(table => [table.page, ...table.pages ?? []].some(page => scanned.has(page)) ? { ...table, review: SCAN_REVIEW } : table);
    if (!raw.length) {
      const list = findList(document.markdown);
      listReason = list.reason;
      if (list.table) { checkTableLimits([list.table], limits); raw = [list.table]; }
    }
  }
  if (withSheets && SHEETS.includes(format)) {
    // The tables stay with their sheet, so that they can be compared with the answers of a provider.
    let found = 0;
    const sheets = raw.map(sheet => { const built = buildTables([sheet], headerRows, found); found += built.tables.length + built.skipped.length; return { sheet, ...built }; });
    return { ...document, tables: sheets.flatMap(({ tables }) => tables), skipped: sheets.flatMap(({ skipped }) => skipped), found, listReason, single, sheets };
  }
  const built = buildTables(raw, headerRows);
  return { ...document, ...built, found: built.tables.length + built.skipped.length, listReason, single, sheets: [] };
}

const tasks: Record<string, (input: any) => unknown> = {
  extract,
  lines: documentLines,
  suggest: ({ schema, table }: { schema: TableSchema; table: Table }) => ({ mapping: suggestByRules(schema, table), profiles: profileTable(table) }),
  profile: ({ tables }: { tables: Table[] }) => tables.map(table => profileTable(table, true)),
  apply: ({ schema, table, fields }: MappingInput) => executeMapping(schema, table, fields),
  move: ({ schema, table, fields }: MappingInput) => moveCells(schema, table, fields)
};

if (parentPort) {
  const port = parentPort;
  const { task, input } = workerData as { task: string; input: unknown };
  Promise.resolve().then(() => tasks[task]!(input)).then(
    result => port.postMessage({ result }),
    error => port.postMessage({ error: { code: error?.code, message: error?.code ? error.message : task === 'extract' || task === 'lines' ? 'The file is malformed or unreadable.' : String(error?.message) } })
  );
}
