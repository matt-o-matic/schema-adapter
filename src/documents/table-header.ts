// The header of a table that has a column with an unknown name.
import { misreadColumn } from './label-names.js';
import { headerOf, labelIn } from './labels.js';
import type { Header } from './labels.js';
import type { Line } from './pages.js';

/** "U/M", "UOM" and "U.M.": the unit of a quantity. No field takes its value from it. */
const UNIT = /^\W*(?:u[\s./]*(?:o[\s./]*)?m|einheit|unité|unidade?|unità|eenheid|enhet|enhed|yksikkö|jednotka|jedn|egység|birim)\W*$/iu;
/** "Pos." counts the rows. */
const POSITION = /^\W*pos(?:ition)?\W*$/i;

/** Names of columns that hold a word of another column: "Price/Unit" is not a quantity, and "Total price" is not the price of one. */
const NAMES: [RegExp, string][] = [
  [/^\W*(?:price|cost|rate|charge|fee|value|amt|amount)\s*(?:(?:\/|\bper\b)\s*\p{L}+|\(?(?:each|ea|per\s+(?:unit|item)|unit)\)?)\W*$|^\W*(?:units?|each|ea|u|per\s+(?:unit|item)|selling|sales?|list|hourly|single)\s*[/.]?\s*(?:\p{Sc}|price|cost|rate|value|amt|amount|charge|fee)\W*$|^\W*per\s+(?:unit|item|piece|hour)\W*$|^\W*\p{Sc}\s*(?:\/|per)\s*\p{L}+\W*$/iu, 'Unit price'],
  [/^\W*(?:total|line|ext(?:ended|\.)?|gross|net)\s*(?:price|cost|charge|value|amt|amount|sum)\W*$|^\W*(?:charges?|sum|ext(?:ended|ension)?)\W*$/i, 'Amount'],
  [/^\W*(?:qnty|qnt|quant|q['’]?ty|qté|qtà|menge|cantidad|pieces|pcs|hrs|hours|nos)\W*$|^\W*(?:qty|quantity|amt|amount|number|count|units?|no\.?)\s*(?:of\s+(?:units|items|pieces))?\s*(?:ordered|ord|shipped|shpd|shp|ship|supplied|suppl|delivered|del|billed|sold)\W*$|^\W*(?:ordered|order|ord|shipped|shpd|shp|ship|supplied|suppl|delivered|del|billed|invoiced|inv)\.?\s*(?:qty|quantity|units|pcs|pieces)\W*$|^\W*(?:#|number|no\.?)\s*(?:of\s+)?(?:units|items|pieces|hours)\W*$/iu, 'Qty'],
  [/^\W*(?:articles?|products?|activit(?:y|ies)|goods|merchandise|commodit(?:y|ies)|designation|scope|tasks?|materials?|parts|line\s+items?)(?:\s*(?:\/|&|and|or)\s*(?:services?|description|details?)|\s+(?:supplied|sold|delivered|provided|of\s+work))?\W*$|^\W*(?:job|service|work|item|product)\s*(?:(?:\/|&|and)\s*)?(?:description|name|details?|service|performed|done|completed)\W*$/i, 'Description']
];
/** The part of an order that comes later. It is no quantity of this invoice. */
const LATER = /^\W*(?:(?:qty|quantity)\.?\s*)?(?:b(?:ac)?k[\s-]*ord(?:er(?:ed|s)?)?|b\s?[/.]\s?o\.?|bko|back)(?:\s*(?:qty|quantity))?\W*$/i;
export const isLater = (text: string): boolean => LATER.test(text);
const MONEY_NAME = /^\W*(?:line\s+|item\s+)?(?:value|cost|price|charge|fee|payable|net|gross|sum|(?:sub[\s-]?)?total)s?\W*$/i;
const ONLY_UNIT = /^\W*units?\W*$/i;
/** What a cell names if all of its words are one name. */
function wholeName(text: string): string | null {
  if (LATER.test(text)) return 'later';
  const name = NAMES.find(([pattern]) => pattern.test(text))?.[1];
  const label = labelIn(name ?? text, 'cell');
  return label && (name || !/[\p{L}\p{N}]/u.test(text.slice(0, label.start) + text.slice(label.end))) ? label.concept : null;
}
const ORDERED = /\bord(?:ered)?\b/i, SHIPPED = /\b(?:shp|shpd|ship|shipped|suppl|supplied|del|delivered)\b/i;
/** The names of two columns that can stand in one cell. "Item Qty" and "Labour rate" can be one name each. */
const PAIRS = new Set(['quantity price', 'price quantity', 'quantity amount', 'amount quantity', 'quantity description', 'price amount', 'price discount', 'price tax', 'date quantity', 'date description', 'discount amount', 'tax amount', 'code description', 'description quantity', 'quantity unit', 'position description', 'position code', 'position quantity']);
/** The same as `wholeName`, and also the names of columns that no field uses. */
const anyName = (text: string): string | null => wholeName(text) ?? (UNIT.test(text) || ONLY_UNIT.test(text) ? 'unit' : POSITION.test(text) ? 'position' : null);
/** "Rate per Unit Qty Supplied" in one cell is the name of two columns that stand close together, and "Service Date Hours/Qty Particulars" of three. */
function namesApart(line: Line): Line {
  return { ...line, segments: line.segments.flatMap(segment => {
    const { text, x0, x1 } = segment;
    if (text.length > 60 || !/\S\s+\S/.test(text) || wholeName(text)) return [segment];
    const words = text.trim().split(/\s+/), wide = (x1 - x0) / text.length;
    if (words.length > 8) return [segment];
    /** The words as names of columns, each one with another meaning. */
    const parts = (from: number, had: string[]): string[] | null => {
      if (from === words.length) return had.length > 2 || (had.length === 2 && (PAIRS.has(had.map(anyName).join(' ')) || had.some(name => LATER.test(name)))) ? had : null;
      for (let to = words.length - (from ? 0 : 1); to > from; to--) {
        const name = words.slice(from, to).join(' '), concept = anyName(name);
        // "Ordered Shipped Description" names two quantities.
        if (!concept || had.some(other => anyName(other) === concept && !(concept === 'quantity' && ORDERED.test(other) && SHIPPED.test(name)))) continue;
        const rest = parts(to, [...had, name]);
        if (rest) return rest;
      }
      return null;
    };
    const names = parts(0, []);
    if (!names) return [segment];
    let at = 0;
    return names.map(name => { const start = text.indexOf(name.split(' ')[0]!, at), end = start + name.length; at = end; return { ...segment, text: name, x0: x0 + wide * start, x1: Math.min(x1, x0 + wide * end) }; });
  }) };
}

const USUAL: Record<string, string> = { quantity: 'Qty', price: 'Unit price', amount: 'Amount', description: 'Description', code: 'Item code', discount: 'Discount', tax: 'Tax', date: 'Date' };
/** The line with the usual names of its columns. "Unit" is the unit of the quantity if other columns name the quantity and the price. */
function withUsualNames(line: Line): Line {
  // OCR read a letter wrong, and the other names of the header are known.
  const misread = line.fromImage && !/\d{2}/.test(line.text) && line.segments.length > 2 && line.segments.filter(({ text }) => wholeName(text)).length > 1;
  // "Hrs/Qty" is read as "HrsIQty".
  const slashed = (text: string): string => { const form = line.fromImage ? text.replace(/(?<=\p{Ll})[I|l!i](?=\p{Lu})/u, '/') : text; return form !== text && wholeName(form) ? form : text; };
  // "LineTotal" and "QtyOrdered" are two words each.
  const apart = (text: string): string => { const form = text.replace(/(?<=\p{Ll})(?=\p{Lu})/gu, ' '); return form !== text && !labelIn(text, 'cell') && wholeName(form) ? form : text; };
  const names = line.segments.map(cell => ({ text: apart(slashed(cell.text)) })).map(({ text }) => LATER.test(text) ? 'Later' : NAMES.find(([pattern]) => pattern.test(text))?.[1] ?? (misread && !labelIn(text, 'cell') && !UNIT.test(text) && !POSITION.test(text) ? USUAL[misreadColumn(text) ?? ''] : undefined) ?? text);
  // "Unit" above "$": the sign alone names the price if other columns name the quantity and the amount.
  const last = names.length - 1, isPrice = (name: string): boolean => labelIn(name, 'cell')?.concept === 'price';
  if (!names.some(isPrice) && names.some(name => labelIn(name, 'cell')?.concept === 'quantity') && (names.some(name => labelIn(name, 'cell')?.concept === 'amount') || MONEY_NAME.test(names[last]!))) { const at = names.findIndex(name => /^\s*\p{Sc}\s*$/u.test(name)); if (at >= 0 && at < last) names[at] = 'Unit price'; }
  const own = names.filter(name => !ONLY_UNIT.test(name));
  // "Unit fee, Cost" and "Price each, Value": the last one is the amount of the line.
  if (last > 1 && MONEY_NAME.test(names[last]!) && names.slice(0, last).some(name => labelIn(name, 'cell')?.concept === 'price') && !names.slice(0, last).some(name => labelIn(name, 'cell')?.concept === 'amount')) names[last] = 'Amount';
  const has = (concept: string): boolean => own.some(name => labelIn(name, 'cell')?.concept === concept);
  // "Ord, Ship, Price, Amount" below "Qty, Qty": the shipped quantity is the one that the customer pays for.
  if (has('price') && has('amount') && !has('quantity')) { const at = names.findIndex(name => /^\W*ship\W*$/i.test(name)); if (at >= 0) names[at] = 'Qty'; }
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
  if (known || line.segments.length < 4 || line.segments.some(({ text }) => (line.fromImage ? /\d{2}|^\W*\d/ : /\d/).test(text) || text.length > 30)) return known;
  const cells = line.segments.map(({ text, x0, x1 }) => ({ concept: labelIn(text, 'cell')?.concept ?? (UNIT.test(text) ? 'unit' : 'unknown'), x0, x1 }));
  const has = (...concepts: string[]): boolean => cells.some(cell => concepts.includes(cell.concept));
  const unknown = cells.filter(cell => cell.concept === 'unknown').length;
  // No other line of a document names a quantity and a price without a number. In a header in another language, the model can explain these two only.
  const whole = (concept: string): boolean => line.segments.some(({ text }) => wholeName(text) === concept);
  if (unknown <= (whole('quantity') && whole('price') ? 5 : has('amount') ? 3 : 2) && has('quantity') && has('price')) return cells;
  if (unknown > 2 || new Set(cells.map(cell => cell.concept)).size < (unknown === 2 ? 5 : 4)) return null;
  return (has('description', 'code') && has('quantity', 'price')) || (has('quantity') && has('price') && has('amount')) ? cells : null;
}
