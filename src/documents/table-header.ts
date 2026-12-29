// The header of a table that has a column with an unknown name.
import { headerOf, labelIn } from './labels.js';
import type { Header } from './labels.js';
import type { Line } from './pages.js';

/** "U/M", "UOM" and "U.M.": the unit of a quantity. No field takes its value from it. */
const UNIT = /^\W*u[\s./]*(?:o[\s./]*)?m\W*$/i;

/** Names of columns that hold a word of another column: "Price/Unit" is not a quantity, and "Total price" is not the price of one. */
const NAMES: [RegExp, string][] = [
  [/^\W*(?:price|cost|rate|charge|fee|value|amt|amount)\s*(?:(?:\/|\bper\b)\s*\p{L}+|\(?(?:each|ea|per\s+(?:unit|item)|unit)\)?)\W*$|^\W*(?:units?|each|ea|u|per\s+(?:unit|item)|selling|sales?|list|hourly|single)\s*[/.]?\s*(?:\p{Sc}|price|cost|rate|value|amt|amount|charge)\W*$|^\W*per\s+(?:unit|item|piece|hour)\W*$|^\W*\p{Sc}\s*(?:\/|per)\s*\p{L}+\W*$/iu, 'Unit price'],
  [/^\W*(?:total|line|ext(?:ended|\.)?|gross|net)\s*(?:price|cost|charge|value|amt|amount|sum)\W*$|^\W*(?:charges?|sum|ext(?:ended|ension)?)\W*$/i, 'Amount'],
  [/^\W*(?:qnty|qnt|quant|q['’]?ty|qté|qtà|menge|cantidad|pieces|pcs|hrs|hours)\W*$/iu, 'Qty'],
  [/^\W*(?:articles?|goods|merchandise|commodit(?:y|ies)|designation|tasks?|materials?|line\s+items?)(?:\s*(?:\/|&|and|or)\s*(?:services?|description|details?))?\W*$|^\W*(?:job|service|work|item|product)\s*(?:\/\s*)?(?:description|name|details?|service|performed)\W*$/i, 'Description']
];
const ONLY_UNIT = /^\W*units?\W*$/i;
/** The line with the usual names of its columns. "Unit" is the unit of the quantity if other columns name the quantity and the price. */
function withUsualNames(line: Line): Line {
  const names = line.segments.map(({ text }) => NAMES.find(([pattern]) => pattern.test(text))?.[1] ?? text);
  const own = names.filter(name => !ONLY_UNIT.test(name));
  const has = (concept: string): boolean => own.some(name => labelIn(name, 'cell')?.concept === concept);
  const unit = own.length < names.length && has('quantity') && has('price');
  if (!unit && names.every((name, at) => name === line.segments[at]!.text)) return line;
  return { ...line, segments: line.segments.map((segment, at) => ({ ...segment, text: unit && ONLY_UNIT.test(names[at]!) ? 'UOM' : names[at]! })) };
}

/**
 * The columns of a line such as "Service, Hrs/Qty, Unit cost, Value" or "Item, HSN, Qty, Rate". One name can be unknown if three
 * others are known, and two names if four others are known: "Item No., Details, Qty, U/M, Rate, Net". A line that names a quantity,
 * a price and an amount is the header of items, also if the name of the items is not known: "Article, Quantity, Price, Amount".
 * A value below an unknown name counts for no field.
 */
export function tableHeader(printed: Line): Header[] | null {
  const line = withUsualNames(printed);
  const known = headerOf(line);
  if (known || line.segments.length < 4 || line.segments.some(({ text }) => /\d/.test(text) || text.length > 30)) return known;
  const cells = line.segments.map(({ text, x0, x1 }) => ({ concept: labelIn(text, 'cell')?.concept ?? (UNIT.test(text) ? 'unit' : 'unknown'), x0, x1 }));
  const has = (...concepts: string[]): boolean => cells.some(cell => concepts.includes(cell.concept));
  const unknown = cells.filter(cell => cell.concept === 'unknown').length;
  if (unknown > 2 || new Set(cells.map(cell => cell.concept)).size < (unknown === 2 ? 5 : 4)) return null;
  return (has('description', 'code') && has('quantity', 'price')) || (has('quantity') && has('price') && has('amount')) ? cells : null;
}
