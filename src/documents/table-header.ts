// The header of a table that has one column with an unknown name.
import { headerOf, labelIn } from './labels.js';
import type { Header } from './labels.js';
import type { Line } from './pages.js';

/**
 * The columns of a line such as "Service, Hrs/Qty, Unit cost, Value" or "Item, HSN, Qty, Rate". One name can be unknown if three
 * others are known. A value below the unknown name counts for no field.
 */
export function tableHeader(line: Line): Header[] | null {
  const known = headerOf(line);
  if (known || line.segments.length < 4 || line.segments.some(({ text }) => /\d/.test(text) || text.length > 30)) return known;
  const cells = line.segments.map(({ text, x0, x1 }) => ({ concept: labelIn(text, 'cell')?.concept ?? 'unknown', x0, x1 }));
  const has = (...concepts: string[]): boolean => cells.some(cell => concepts.includes(cell.concept));
  if (cells.filter(cell => cell.concept === 'unknown').length !== 1 || new Set(cells.map(cell => cell.concept)).size < 4) return null;
  return has('description', 'code') && has('quantity', 'price') ? cells : null;
}
