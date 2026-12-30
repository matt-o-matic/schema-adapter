// Names tables for a person who has to choose one of them.
import { letters } from './sheet-tables.js';
import type { Table } from './types.js';

/** Where the table stands in the file, such as "columns E to G, rows 6 to 11". */
function placeOf({ kind, columnIndexes, rows }: Table): string {
  const at = columnIndexes.filter(index => index >= 0), first = rows[0]!, last = rows.at(-1)!;
  const columns = (kind === 'sheet' || kind === 'delimited') && at.length ? `columns ${letters(Math.min(...at))} to ${letters(Math.max(...at))}, ` : '';
  return `${first.page === null ? '' : `page ${first.page}, `}${columns}rows ${first.row} to ${last.row}`;
}

/** The label of each table. Tables with the same label, such as two lists below one title, get their id and their place too. */
export function tableNames(tables: Table[]): string[] {
  return tables.map(table => tables.some(other => other !== table && other.label === table.label) && table.rows.length ? `${table.id} (${table.label}, ${placeOf(table)})` : table.label);
}
