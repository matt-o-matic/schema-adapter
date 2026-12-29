// Prepares the lines of a record for the checks. The model and the sources keep the printed lines.
import { tableHeader } from './table-header.js';
import type { Line } from './pages.js';

const ROW_NUMBER = /^\W*(?:#|(?:line|row|item|pos|position|seq|s|sl|sr|ln|lfd)?[\s.]*(?:#|no|nr|num|number)|line|ln|pos|position|seq|row)?\W*$/i;

/**
 * Takes the column of row numbers out of a table: "# | Description | Qty | Price" above "1 | Coffee | 2 | 4.50".
 * Its header names no value, and its numbers are not quantities.
 */
export function withoutRowNumbers(lines: Line[]): Line[] {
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
