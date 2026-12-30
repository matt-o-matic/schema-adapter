// The header of a table that has a column with an unknown name.
import { misreadColumn } from './label-names.js';
import { headerOf, labelIn } from './labels.js';
import type { Header } from './labels.js';
import type { Line } from './pages.js';

/** "U/M", "UOM" and "U.M.": the unit of a quantity. No field takes its value from it. */
const UNIT = /^\W*u[\s./]*(?:o[\s./]*)?m\W*$/i;

/** Names of columns that hold a word of another column: "Price/Unit" is not a quantity, and "Total price" is not the price of one. */
const NAMES: [RegExp, string][] = [
  [/^\W*(?:price|cost|rate|charge|fee|value|amt|amount)\s*(?:(?:\/|\bper\b)\s*\p{L}+|\(?(?:each|ea|per\s+(?:unit|item)|unit)\)?)\W*$|^\W*(?:units?|each|ea|u|per\s+(?:unit|item)|selling|sales?|list|hourly|single)\s*[/.]?\s*(?:\p{Sc}|price|cost|rate|value|amt|amount|charge|fee)\W*$|^\W*per\s+(?:unit|item|piece|hour)\W*$|^\W*\p{Sc}\s*(?:\/|per)\s*\p{L}+\W*$/iu, 'Unit price'],
  [/^\W*(?:total|line|ext(?:ended|\.)?|gross|net)\s*(?:price|cost|charge|value|amt|amount|sum)\W*$|^\W*(?:charges?|sum|ext(?:ended|ension)?)\W*$/i, 'Amount'],
  [/^\W*(?:qnty|qnt|quant|q['’]?ty|qté|qtà|menge|cantidad|pieces|pcs|hrs|hours|nos)\W*$|^\W*(?:qty|quantity|amt|amount|number|count|units?|no\.?)\s*(?:of\s+(?:units|items|pieces))?\s*(?:ordered|shipped|supplied|delivered|billed|sold)\W*$|^\W*(?:#|number|no\.?)\s*(?:of\s+)?(?:units|items|pieces|hours)\W*$/iu, 'Qty'],
  [/^\W*(?:articles?|products?|activit(?:y|ies)|goods|merchandise|commodit(?:y|ies)|designation|scope|tasks?|materials?|parts|line\s+items?)(?:\s*(?:\/|&|and|or)\s*(?:services?|description|details?)|\s+(?:supplied|sold|delivered|provided|of\s+work))?\W*$|^\W*(?:job|service|work|item|product)\s*(?:\/\s*)?(?:description|name|details?|service|performed|done|completed)\W*$/i, 'Description']
];
const MONEY_NAME = /^\W*(?:line\s+|item\s+)?(?:value|cost|price|charge|fee|payable|net|gross|sum|(?:sub[\s-]?)?total)s?\W*$/i;
const ONLY_UNIT = /^\W*units?\W*$/i;
/** What a cell names if all of its words are one name. */
function wholeName(text: string): string | null {
  const name = NAMES.find(([pattern]) => pattern.test(text))?.[1];
  const label = labelIn(name ?? text, 'cell');
  return label && (name || !/[\p{L}\p{N}]/u.test(text.slice(0, label.start) + text.slice(label.end))) ? label.concept : null;
}
/** "Rate per Unit Qty Supplied" in one cell is the name of two columns that stand close together. */
function namesApart(line: Line): Line {
  return { ...line, segments: line.segments.flatMap(segment => {
    const { text, x0, x1 } = segment;
    if (text.length > 40 || !/\S\s+\S/.test(text) || wholeName(text)) return [segment];
    for (const space of text.matchAll(/\s+/g)) {
      const [left, right] = [text.slice(0, space.index), text.slice(space.index + space[0].length)];
      const concepts = [wholeName(left), wholeName(right)];
      if (!concepts.includes('quantity') || !(concepts.includes('price') || concepts.includes('amount'))) continue;
      const wide = (x1 - x0) / text.length;
      return [{ ...segment, text: left, x1: x0 + wide * left.length }, { ...segment, text: right, x0: x1 - wide * right.length }];
    }
    return [segment];
  }) };
}

const USUAL: Record<string, string> = { quantity: 'Qty', price: 'Unit price', amount: 'Amount', description: 'Description', code: 'Item code', discount: 'Discount', tax: 'Tax', date: 'Date' };
/** The line with the usual names of its columns. "Unit" is the unit of the quantity if other columns name the quantity and the price. */
function withUsualNames(line: Line): Line {
  // OCR read a letter wrong, and the other names of the header are known.
  const misread = line.fromImage && !/\d{2}/.test(line.text) && line.segments.length > 2 && line.segments.filter(({ text }) => wholeName(text)).length > 1;
  const names = line.segments.map(({ text }) => NAMES.find(([pattern]) => pattern.test(text))?.[1] ?? (misread && !labelIn(text, 'cell') && !UNIT.test(text) ? USUAL[misreadColumn(text) ?? ''] : undefined) ?? text);
  const own = names.filter(name => !ONLY_UNIT.test(name));
  // "Unit fee, Cost" and "Price each, Value": the last one is the amount of the line.
  const last = names.length - 1;
  if (last > 1 && MONEY_NAME.test(names[last]!) && names.slice(0, last).some(name => labelIn(name, 'cell')?.concept === 'price') && !names.slice(0, last).some(name => labelIn(name, 'cell')?.concept === 'amount')) names[last] = 'Amount';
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
  // A record is checked again after each correction, and most of its lines stay the same.
  let header = headers.get(printed);
  if (header === undefined) headers.set(printed, header = readHeader(printed));
  return header;
}
const headers = new WeakMap<Line, Header[] | null>();

function readHeader(printed: Line): Header[] | null {
  const line = withUsualNames(namesApart(printed));
  const known = headerOf(line);
  if (known || line.segments.length < 4 || line.segments.some(({ text }) => /\d/.test(text) || text.length > 30)) return known;
  const cells = line.segments.map(({ text, x0, x1 }) => ({ concept: labelIn(text, 'cell')?.concept ?? (UNIT.test(text) ? 'unit' : 'unknown'), x0, x1 }));
  const has = (...concepts: string[]): boolean => cells.some(cell => concepts.includes(cell.concept));
  const unknown = cells.filter(cell => cell.concept === 'unknown').length;
  // No other line of a document names a quantity and a price without a number.
  if (unknown <= 2 && has('quantity') && has('price')) return cells;
  if (unknown > 2 || new Set(cells.map(cell => cell.concept)).size < (unknown === 2 ? 5 : 4)) return null;
  return (has('description', 'code') && has('quantity', 'price')) || (has('quantity') && has('price') && has('amount')) ? cells : null;
}
