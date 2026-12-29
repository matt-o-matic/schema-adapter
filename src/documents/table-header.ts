// The header of a table that has a column with an unknown name.
import { headerOf, labelIn } from './labels.js';
import type { Header } from './labels.js';
import type { Line } from './pages.js';

/** "U/M", "UOM" and "U.M.": the unit of a quantity. No field takes its value from it. */
const UNIT = /^\W*u[\s./]*(?:o[\s./]*)?m\W*$/i;

/**
 * The columns of a line such as "Service, Hrs/Qty, Unit cost, Value" or "Item, HSN, Qty, Rate". One name can be unknown if three
 * others are known, and two names if four others are known: "Item No., Details, Qty, U/M, Rate, Net". A value below an unknown
 * name counts for no field.
 */
export function tableHeader(line: Line): Header[] | null {
  const known = headerOf(line);
  if (known || line.segments.length < 4 || line.segments.some(({ text }) => /\d/.test(text) || text.length > 30)) return known;
  const cells = line.segments.map(({ text, x0, x1 }) => ({ concept: labelIn(text, 'cell')?.concept ?? (UNIT.test(text) ? 'unit' : 'unknown'), x0, x1 }));
  const has = (...concepts: string[]): boolean => cells.some(cell => concepts.includes(cell.concept));
  const unknown = cells.filter(cell => cell.concept === 'unknown').length;
  if (unknown > 2 || new Set(cells.map(cell => cell.concept)).size < (unknown === 2 ? 5 : 4)) return null;
  return has('description', 'code') && has('quantity', 'price') ? cells : null;
}
