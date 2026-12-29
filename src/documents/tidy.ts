// Prepares the lines and the answers of a record for the checks. The model and the sources keep the printed lines.
import type { Header } from './labels.js';
import { tableHeader } from './table-header.js';
import type { TableSchema } from '../types.js';
import type { Line } from './pages.js';
import type { RawRecord } from './verify.js';

const PAGE_NUMBER = /^\W*page\W*\d+\s*(?:of|\/)\s*\d+\W*$/i;
/** Leaves out the lines that hold only a page number, such as "Page 1 of 2", and the column of row numbers. A quantity and its unit get their own cells. */
export const tidyLines = (lines: Line[]): Line[] => withoutRowNumbers(withUnitsApart(withoutRates(lines.filter(line => !PAGE_NUMBER.test(line.text)))));

/** OCR reads "VAT 6%" as "VAT €%". This is not an amount in euros. */
const withoutRates = (lines: Line[]): Line[] => lines.map(line => {
  if (!line.fromImage || !/\p{Sc}\s?%/u.test(line.text)) return line;
  const segments = line.segments.map(segment => ({ ...segment, text: segment.text.replace(/\p{Sc}(?=\s?%)/gu, '') }));
  return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
});

/** "6 ea" below the two columns "Qty" and "Unit" is two cells. The gap between them is narrow on a scan. */
function withUnitsApart(lines: Line[]): Line[] {
  let header: Header[] | null = null;
  let page = 0;
  return lines.map(line => {
    const own = line.fromImage ? tableHeader(line) : null;
    if (own || line.page !== page) { header = own; page = line.page; return line; }
    if (!header) return line;
    const at = line.segments.findIndex(({ text }) => /^\d[\d.,]*\s+(?:[^\p{L}\p{N}\s]\s+)?\p{L}{1,10}\.?$/u.test(text));
    const cell = line.segments[at];
    const over = cell ? header.filter(({ x0, x1 }) => x0 < cell.x1 && x1 > cell.x0) : [];
    if (!cell || over.length !== 2 || over[0]!.concept !== 'quantity') return line;
    const [count, unit] = [/^\S+/.exec(cell.text)![0], /\S+$/.exec(cell.text)![0]];
    const wide = (cell.x1 - cell.x0) / cell.text.length;
    const segments = [...line.segments.slice(0, at), { ...cell, text: count, x1: cell.x0 + count.length * wide }, { ...cell, text: unit, x0: cell.x1 - unit.length * wide }, ...line.segments.slice(at + 1)];
    return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
  });
}

const bare = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** How many lines a name in a narrow column can have. */
const NAME_LINES = 3;

/**
 * Gives the names of line items their printed commas. A model can write "2 in. box" for the printed "2 in, box", because that is
 * the usual form. The lines show what is printed.
 */
export function withPrintedCommas(schema: TableSchema, raw: RawRecord, lines: Line[]): RawRecord {
  const changes = (schema.children ?? []).flatMap(child => child.columns.filter(column => column.type === 'string').flatMap(column => (raw.children[child.name] ?? []).flatMap(row => /[.;](?=\s|$)/.test(row.cells[column.name] ?? '') ? [{ row, name: column.name }] : [])));
  if (!changes.length) return raw;
  const printed = new Map<string, string>();
  lines.forEach((line, index) => {
    for (const segment of line.segments) {
      let text = segment.text;
      printed.set(bare(text), text);
      for (const below of lines.slice(index + 1, index + NAME_LINES)) {
        const next = below.page === line.page ? below.segments.find(({ x0 }) => Math.abs(x0 - segment.x0) < 15) : undefined;
        if (!next) break;
        text += ` ${next.text}`;
        printed.set(bare(text), text);
      }
    }
  });
  const cells = new Map<object, Record<string, string | null>>();
  for (const { row, name } of changes) {
    const value = row.cells[name]!, own = printed.get(bare(value));
    if (!own) continue;
    // The place of a sign is the number of letters and digits in front of it, because OCR can lose a space.
    const commas = new Set([...own.matchAll(/,/g)].map(({ index }) => bare(own.slice(0, index)).length));
    const text = value.replace(/[.;](?=\s)/g, (sign, at: number) => commas.has(bare(value.slice(0, at)).length) ? ',' : sign)
      // Dirt behind a name can look like a period.
      .replace(/(?<=\p{L}{3})\.\s*$/u, sign => /\.\s*$/.test(own) ? sign : '');
    cells.set(row, { ...(cells.get(row) ?? row.cells), [name]: text });
  }
  return cells.size ? { ...raw, children: Object.fromEntries(Object.entries(raw.children).map(([name, rows]) => [name, rows.map(row => cells.has(row) ? { ...row, cells: cells.get(row)! } : row)])) } : raw;
}

const ROW_NUMBER = /^\W*(?:#|(?:line|row|item|pos|position|seq|s|sl|sr|ln|lfd)?[\s.]*(?:#|no|nr|num|number)|line|ln|pos|position|seq|row)?\W*$/i;

/**
 * Takes the column of row numbers out of a table: "# | Description | Qty | Price" above "1 | Coffee | 2 | 4.50".
 * Its header names no value, and its numbers are not quantities.
 */
function withoutRowNumbers(lines: Line[]): Line[] {
  let edge: number | null = null; // where the column after the row numbers starts
  let page = 0;
  return lines.map(line => {
    const [first, second] = line.segments;
    if (!first || !second) return line;
    const rest: Line = { ...line, segments: line.segments.slice(1) };
    if (line.segments.length > 2 && first.text.length <= 12 && ROW_NUMBER.test(first.text) && tableHeader(rest)) {
      [edge, page] = [second.x0, line.page];
      return rest;
    }
    if (tableHeader(line)) edge = null;
    // OCR can read "1" as "al" or "7" as "T", so the place of the cell counts and not its text.
    return edge !== null && line.page === page && first.x1 < edge && first.text.length <= 4 && second.x0 > first.x1 && Math.abs(second.x0 - edge) <= Math.abs(second.x0 - first.x0) ? rest : line;
  });
}
