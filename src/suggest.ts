// Suggests a mapping without a model. It matches names and then checks them against the data.
import { describes, nameSimilarity, normalizeName, PART_NAME, parseName, sameRole, similarity, type Name } from './names.js';
import { coerce, ConversionError, EXCEL_ERROR, isBlank, runOperation, toText, wordKey } from './ops.js';
import { profileTable, type ColumnProfile } from './profile.js';
import { sectionLabels } from './run.js';
import type { Cell, Mapping, NamePart, NumberFormat, OutputValue, SchemaColumn, SuggestedField, Table, TableSchema } from './types.js';

export const REVIEW_BELOW = 0.85;
const MATCH_ABOVE = 0.55;
export const NAME_TARGETS: Record<string, NamePart> = {
  __proto__: null as never, last: 'last',
  'first name': 'given', 'given name': 'given', fname: 'given', firstname: 'given', forename: 'given',
  'last name': 'last', 'family name': 'last', surname: 'last', lname: 'last', lastname: 'last',
  'middle name': 'middle', 'name prefix': 'prefix', salutation: 'prefix', 'name suffix': 'suffix'
};
const FULL_NAME = /\b(name|nm|customer|member|contact|employee|person)\b/;
const NOT_A_PERSON = /\b(company|business|vendor|plan|product|file|user|first|last|middle|department|group|item)\b/;

export function typeFit(column: SchemaColumn, profile: ColumnProfile): number {
  const share = { number: profile.shares.number, integer: profile.shares.integer, date: profile.shares.date, datetime: profile.shares.date, boolean: profile.shares.boolean, string: undefined, enum: undefined }[column.type];
  if (share === undefined || !profile.filled) return 0;
  // 1.250 can be a whole number with a mark for the thousands.
  if (column.type === 'integer' && profile.decimal === 'either') return profile.shares.number < 0.5 ? -0.3 : 0.03;
  return share < 0.5 ? -0.3 : 0.03;
}

const baseLabel = (label: string): string => label.replace(/ \(\d+\)$/, '');

const AMOUNT = /\b(?:prices?|costs?|amounts?|totals?|fees?|salary|wages?|revenue|balance|paid|due)\b/;

/**
 * Each number with a mark has exactly three digits behind it, such as 8.099 or 1,250. The values do not show if the mark starts
 * the decimals, so the rest of the file and the kind of the target decide. A person checks the column, unless the file has a
 * decimal point in other columns, because then the comma can only separate the thousands.
 */
function threeDigits(column: SchemaColumn, sources: ColumnProfile[], profiles: ColumnProfile[]): { decimal: '.' | ','; note: string } {
  const marks = sources.map(item => item.marks ?? '').join('');
  const others = profiles.filter(item => !sources.includes(item));
  const check = 'The numbers do not show if the mark starts the decimals. Check this column.';
  if (others.some(item => item.decimal === ',')) return { decimal: ',', note: 'Other columns have a decimal comma, so 1.234 is read as 1234 and 1,234 as 1.234. Check this column.' };
  if (marks.includes('.') && marks.includes(',')) return { decimal: '.', note: `Some numbers have a point before the last three digits and others a comma. ${check}` };
  if (marks.includes(',')) return { decimal: '.', note: others.some(item => item.decimal === '.') ? '' : `1,234 is read as 1234. ${check}` };
  const told = (item: ColumnProfile): boolean => item.currencies.length > 0 || AMOUNT.test(normalizeName(item.label));
  const amount = sources.some(told) || AMOUNT.test(normalizeName(`${column.name} ${column.description ?? ''}`));
  const thousands = column.type === 'integer' || (amount && !others.some(item => item.decimal === '.' && told(item)));
  return { decimal: thousands ? ',' : '.', note: `1.234 is read as ${thousands ? '1234' : 'a number with three decimals'}. ${check}` };
}

/** Sets the number format that the source columns show, adds the notes, and returns the highest confidence. */
function numberFacts(field: NumberFormat, column: SchemaColumn, sources: ColumnProfile[], profiles: ColumnProfile[], notes: string[]): number {
  let limit = 1;
  const marks = new Set(sources.map(item => item.decimal));
  const currencies = [...new Set(sources.flatMap(item => item.currencies))];
  if (marks.has('ambiguous') || (marks.has(',') && marks.has('.'))) { limit = 0.6; notes.push('Some numbers have a decimal comma and others a decimal point. Rows with the other mark are set aside.'); }
  else if (marks.has(',')) { field.decimal = ','; notes.push('The numbers have a decimal comma.'); }
  else {
    const read = marks.has('either') && !marks.has('.') ? threeDigits(column, sources, profiles) : { decimal: '.' as const, note: '' };
    // The mark is written down if a person has to check it. Without it, applyMapping refuses such numbers.
    if (read.decimal === ',' || read.note) field.decimal = read.decimal; else delete field.decimal;
    if (read.note) { limit = 0.6; notes.push(read.note); }
  }
  if (sources.some(item => item.percents)) {
    const named = [column.name, column.description ?? '', ...(column.aliases ?? [])].some(name => /\b(?:percent(?:age)?|pct)\b/.test(normalizeName(name)));
    field.percent ??= 'number';
    if (!named) limit = 0.6;
    notes.push(field.percent === 'number' ? 'The values are percentages, and 56% becomes 56. If you need 0.56, set percent to "fraction".' : 'The values are percentages, and 56% becomes 0.56.');
  } else delete field.percent;
  if (currencies.length > 1) { limit = 0.6; notes.push(`The amounts are in different currencies: ${currencies.join(', ')}. The number does not keep the currency.`); }
  return limit;
}

/** "PLASTIC SHEETS", "BALSA AND WOOD", "FOAM", "some of them are used": the last one is no title. Gives the number of such lines. */
function oddTitles(titles: string[]): number {
  const words = titles.filter(title => /\p{L}{2}/u.test(title)), odd = words.filter(title => /\p{Ll}/u.test(title)).length;
  return words.length >= 4 && odd * 10 <= words.length * 3 ? odd : 0;
}

const isCapitals = (value: string): boolean => /\p{Lu}{3}/u.test(value) && !/\p{Ll}/u.test(value);

/**
 * Lines that look like titles, but the rows below them do not carry them. Either the line was set aside and the rows
 * below it have no title, or it stands as a record among records with a price: "HOUSEHOLD GOODS | PER UNIT".
 */
function lostTitles(table: Table): number {
  const section = table.columns.indexOf(table.sectionColumn!);
  const titles = new Set<string>();
  let lost = 0, waiting = 0, plain = 0, amounts = 0, rows = 0;
  for (const { cells, problem } of table.rows) {
    if (problem) { if (titles.size && /looks like a section label/.test(problem)) waiting += 1; continue; }
    if (isBlank(cells[section])) lost += waiting;
    else titles.add(toText(cells[section]));
    waiting = 0;
    const own = cells.filter((cell, index) => index !== section && !isBlank(cell)).map(cell => toText(cell));
    rows += 1;
    if (own.some(value => /\d/.test(value))) amounts += 1;
    else if (own.length && isCapitals(own[0]!)) plain += 1;
  }
  // A record is only a title where the titles are in capitals and nearly every record has a number.
  return lost + (plain && plain * 10 <= rows && amounts * 10 >= rows * 8 && titles.size > 1 && [...titles].filter(isCapitals).length * 10 >= titles.size * 8 ? plain : 0);
}

const TOTAL_WORDS = new Set(['total', 'totals', 'sum', 'combined', 'overall']);
/** These are not parts of a total, or they hold other columns, so adding them can count an amount twice. */
const NOT_A_PART = /^(?:total|totals|sum|combined|overall|subtotal|net|gross|balance|rate|percent|discount|tax|average|avg|mean|min|max|minimum|maximum|ytd|per|unit|budget|planned|target|id|number|code)$/;

/** "Regular Hours" and "Overtime Hours" can be the parts of a target "total_hours". */
function partsOf(column: SchemaColumn, profiles: ColumnProfile[], labels: Name[]): string[] {
  if (column.type !== 'number' && column.type !== 'integer') return [];
  for (const name of [column.name, ...(column.aliases ?? [])]) {
    const words = [...parseName(name).words];
    const kind = words.filter(word => !TOTAL_WORDS.has(word));
    if (!kind.length || kind.length === words.length) continue;
    const parts = profiles.filter((profile, index) => labels[index]!.words.size > kind.length && kind.every(word => labels[index]!.words.has(word)));
    if (parts.length > 1 && parts.every(part => part.shares.number >= 0.9 && ![...parseName(part.label).words].some(word => NOT_A_PART.test(word)))) return parts.map(part => part.label);
  }
  return [];
}

const SIZE_NAME = /\b(?:sizes?|pack(?:s|ing|age|aging)?|weights?|volumes?|lengths?|widths?|heights?|dimensions?|diameters?|gauges?|capacity|colou?rs?|format)\b/;
const MEASURE = '(?:oz|ounces?|lbs?|pounds?|g|gr|grams?|kg|mg|ml|cl|l|lt|lit(?:er|re)s?|gal|gallons?|qt|quarts?|pt|pints?|in|inch(?:es)?|ft|feet|yd|yards?|mm|cm|m|pk|packs?|ct|count)';
const SIZE = new RegExp(`^(?:(?:extra[ -]|x-?)?(?:small|medium|large)|x{0,3}[sml]|\\d+(?:[.,/]\\d+)?(?: \\d+/\\d+)?[ -]?(?:["'”″]|${MEASURE}\\b).{0,20})$`, 'i');
const CODE_LABEL = /\b(?:number|no|nr|code|id|sku|upc|ean|gtin|isbn|barcode)\b/;
const UNIT_OF_SIZE = new RegExp(`^${MEASURE}\\.?$`, 'i');

/**
 * "Rake, small, 9.50" and below it a row with only "large, 12.50": the same product in another size. Gives the number
 * of rows without a name and the column with the sizes, if most of them have another size than the row above. `sure`
 * is false if some rows do not fit, because a blank name can also be a name that is not known.
 */
function otherSizes(table: Table, profile: ColumnProfile, profiles: ColumnProfile[]): { rows: number; column: string; sure: boolean } | null {
  if (!profile.blank || profile.filled < 2) return null;
  const share = (item: ColumnProfile, fits: RegExp): number => item.values.filter(value => fits.test(value.trim())).length / (item.values.length || 1);
  // A unit, such as "oz", is a size together with the number beside it.
  const sizes = profiles.filter(item => item !== profile && item.filled > 1 && (SIZE_NAME.test(normalizeName(item.label)) || share(item, SIZE) >= 0.6 || share(item, UNIT_OF_SIZE) >= 0.6))
    .map(item => ({ label: item.label, columns: share(item, UNIT_OF_SIZE) >= 0.6 ? [item.index - 1, item.index] : [item.index] }));
  if (!sizes.length) return null;
  const size = (cells: Cell[], columns: number[]): string => columns.map(column => toText(cells[column] ?? null).trim()).join(' ').trim();
  const holds = sizes.map(() => 0);
  let named: Cell[] | null = null, before: Cell[] = [], rows = 0, priced = 0, sure = true;
  for (const { cells, problem } of table.rows) {
    // The name above a title does not hold below it.
    if (problem) { named = null; continue; }
    if (!isBlank(cells[profile.index] ?? null)) { named = cells; before = cells; continue; }
    rows += 1;
    if (!named) { sure = false; continue; }
    const price = profiles.some(item => item.shares.number >= 0.6 && !isBlank(cells[item.index] ?? null) && !sizes.some(({ columns }) => columns.includes(item.index)));
    // Another text that differs, such as a description or a device, can be another product. A code differs for each size.
    const other = profiles.some(item => item !== profile && item.label !== table.sectionColumn && !CODE_LABEL.test(normalizeName(item.label)) && !sizes.some(({ columns }) => columns.includes(item.index))
      && /\p{L}/u.test(toText(cells[item.index] ?? null)) && cells[item.index] !== named![item.index]);
    if (other) sure = false;
    if (price) priced += 1;
    if (price && !other) sizes.forEach(({ columns }, index) => { const own = size(cells, columns); if (own && own !== size(before, columns) && size(named!, columns)) holds[index] = holds[index]! + 1; });
    before = cells;
  }
  const most = Math.max(...holds);
  if (!rows || most * 2 < rows) return null;
  return { rows, column: sizes[holds.indexOf(most)]!.label, sure: sure && Math.min(most, priced) >= rows * 0.9 };
}

/**
 * A list of products with variants gives the name once, and a key such as "Handle" on each row. Gives the rows without a
 * name whose key is the key of the name above, if that is true for all of them and each other name starts a new key.
 * `sure` is false if some rows have no price, because they can hold only a picture or a note.
 */
function sameGroup(table: Table, profile: ColumnProfile, profiles: ColumnProfile[]): { rows: number; column: string; sure: boolean } | null {
  if (!profile.blank || profile.filled < 2) return null;
  const records = table.rows.filter(row => !row.problem).map(row => row.cells);
  const priced = records.filter(cells => isBlank(cells[profile.index] ?? null) && profiles.some(item => item.shares.number >= 0.9 && item.meanWords <= 1.5 && PRICE_LABEL.test(normalizeName(item.label)) && !isBlank(cells[item.index] ?? null))).length;
  for (const item of profiles) {
    if (item === profile || item.label === table.sectionColumn || item.blank || item.distinct > profile.filled || item.distinct < 2) continue;
    // A size or an amount can come again by chance.
    if (item.shares.date >= 0.5 || (!CODE_LABEL.test(normalizeName(item.label)) && (item.shares.number >= 0.5 || SIZE_NAME.test(normalizeName(item.label)) || item.values.some(value => SIZE.test(value.trim()))))) continue;
    let key: string | null = null, last = '', rows = 0, starts = 0, repeats = 0, fits = true;
    for (const cells of records) {
      const own = toText(cells[item.index] ?? null).trim(), name = toText(cells[profile.index] ?? null).trim();
      if (!name) { rows += 1; if (own !== key) { fits = false; break; } }
      // A product that is in the list two times has its key and its name again.
      else if (own !== key) starts += 1; else if (name !== last) repeats += 1;
      if (name) last = name;
      key = own;
    }
    if (fits && rows >= 2 && starts >= 2 && repeats <= starts * 0.1) return { rows, column: item.label, sure: priced >= rows * 0.9 };
  }
  return null;
}
const PRICE_LABEL = /\b(?:prices?|costs?|amounts?|msrp|rrp)\b/;

/** "Price 4 in", "Price 1 gal" and "Price 100+" are prices of one product. Gives the other columns of this kind. */
function pricesBySize(profile: ColumnProfile, profiles: ColumnProfile[]): string[] {
  const partsOf = (label: string): [string, string] | null => {
    const found = PRICE_LABEL.exec(label.toLowerCase()), rest = found ? label.slice(found.index + found[0].length) : '';
    return found && /\d/.test(rest) ? [label.slice(0, found.index).toLowerCase() + found[0], rest] : null;
  };
  const own = partsOf(baseLabel(profile.label));
  return own ? profiles.filter(item => item !== profile && item.shares.number >= 0.6 && partsOf(baseLabel(item.label))?.[0] === own[0]).map(item => item.label) : [];
}

const UNIT_LABEL = /^(?:Column \d+|(?:units?|uom|um|measures?|units? of (?:measure|size))(?: \(\d+\))?)$/i;

/** "oz", "lb", "gal", "tablets": short words, and many of them are measures. */
const holdsUnits = ({ values }: ColumnProfile): boolean => values.filter(value => UNIT_OF_SIZE.test(value.trim())).length >= Math.max(1, values.length * 0.4) && values.every(value => value.length <= 15 && !/^\W*\d/.test(value));

/** "Size" holds 12.5 and the column beside it "lb", which has no name of its own or no other use: the size is "12.5 lb". */
export function joinUnits(schema: TableSchema, profiles: ColumnProfile[], fields: Mapping['fields']): void {
  const used = new Set(Object.values(fields).flatMap(field => 'sources' in field ? field.sources : 'source' in field ? [field.source] : []));
  for (const column of schema.columns) {
    const field = fields[column.name]!;
    if (field.op !== 'text' || column.type !== 'string' || field.fillDown) continue;
    const profile = profiles.find(item => item.label === field.source);
    const unit = profile && profiles[profile.index + 1];
    if (!unit || used.has(unit.label) || !UNIT_LABEL.test(unit.label) || !unit.filled || profile.shares.number < 0.8) continue;
    if (![column.name, profile.label].some(name => SIZE_NAME.test(normalizeName(name))) || !holdsUnits(unit)) continue;
    fields[column.name] = { op: 'join', sources: [profile.label, unit.label], separator: ' ', confidence: Math.min(field.confidence ?? 0, 0.8), status: 'review', why: `${field.why ?? ''} The column "${unit.label}" beside it holds the units, so both are joined.`.trim() };
  }
}

const AMOUNT_NAME = /\b(?:prices?|costs?|msrp|rrp|srp)\b/, COUNT_NAME = /\b(?:qty|quantit(?:y|ies)|stock|on hand|counts?)\b/, SALE_NAME = /\b(?:sales?|discount(?:ed)?|special|offer|promo(?:tion)?(?:al)?|reduced|clearance|deal)\b/;
const ITEM_NAME = /\b(?:names?|titles?|descriptions?)\b/, NOT_THE_ITEM = /\b(?:brand|makers?|manufacturers?|suppliers?|vendors?|company|customer|contact|person|file|sheet|user|group|category|class|family|genus|store|shop|location|room|owner|author|artist)\b/;
type Kind = 'price' | 'quantity' | 'name' | 'title' | null;
function kindOf(label: string): Kind {
  const name = normalizeName(baseLabel(label));
  if (AMOUNT_NAME.test(name)) return 'price';
  if (COUNT_NAME.test(name)) return 'quantity';
  return describes(name) || PART_NAME.test(name) || (ITEM_NAME.test(name) && !NOT_THE_ITEM.test(name)) ? 'name' : null;
}

/**
 * "Original price" is blank on the rows without a discount, and "Current price" has a value there. Each blank would pass without a
 * word, so the field goes to a person. A blank sale price beside a price is normal.
 */
export function compareBlanks(schema: TableSchema, table: Table, profiles: ColumnProfile[], fields: Mapping['fields']): void {
  const users = new Map<string, string[]>();
  for (const { name } of schema.columns) { const field = fields[name]!; for (const source of 'sources' in field ? field.sources : 'source' in field ? [field.source] : []) users.set(source, [...users.get(source) ?? [], name]); }
  const isSale = (name: string): boolean => SALE_NAME.test(normalizeName(name)), titles = new Set(sectionLabels(table));
  const kindIn = (label: string): Kind => titles.has(label) ? 'title' : kindOf(label);
  const [first, second] = titles, detail = second !== undefined && !users.has(second) ? profiles.find(item => item.label === second)?.filled ?? 0 : 0;
  for (const column of schema.columns) {
    const field = fields[column.name]!;
    // The titles of the second level say more about the row, and nothing would tell that they are left out.
    if (detail && 'source' in field && field.source === first) {
      Object.assign(field, { confidence: Math.min(field.confidence ?? 0, 0.8), status: 'review', why: `${field.why ?? ''} In ${detail} rows the column "${second}" has a second title below this one. Check which of them this target needs.`.trim() });
      continue;
    }
    if (!CAN_BE_NONE.has(field.op) || !('source' in field) || field.fillDown || isSale(column.name)) continue;
    const own = profiles.find(item => item.label === field.source), kind = own?.blank ? kindIn(own.label) : null, numeric = column.type === 'number' || column.type === 'integer';
    if (!own?.filled || !kind || (kind === 'name' || kind === 'title') === numeric || (kind === 'name' && (column.type !== 'string' || /\b(?:desc|descriptions?)\b/.test(normalizeName(column.name))))) continue;
    let best: ColumnProfile | null = null, most = 0;
    for (const other of profiles) {
      if (other === own || !other.filled || kindIn(other.label) !== kind || (numeric ? other.shares.number < 0.5 : kind === 'name' && other.shares.number > 0.5) || (users.get(other.label) ?? []).some(name => !isSale(name))) continue;
      const rows = table.rows.filter(({ cells, problem }) => !problem && isBlank(cells[own.index]) && !isBlank(cells[other.index]) && (!numeric || /\d/.test(toText(cells[other.index])))).length;
      if (rows > most) { most = rows; best = other; }
    }
    if (!best || most < 2 || most * 200 < table.rows.length) continue;
    const note = `The column "${own.label}" is blank in ${most} rows in which the column "${best.label}" has a value. Check which of them this target needs.`;
    Object.assign(field, { confidence: Math.min(field.confidence ?? 0, 0.8), status: 'review', why: `${field.why ?? ''} ${note}`.trim() });
  }
}

const PICTURE = /\b(?:images?|img|pictures?|photos?|thumbnails?)\b/;
const PICTURE_LINK = /\.(?:jpe?g|png|gif|webp|svg|bmp|avif|tiff?)\b|\b(?:images?|img|photos?|pictures?|pics?|thumb\w*|media|cdn)\b/i;
const NUMBERED = /^Column \d+$/;
const SIGN = /^\s*(?:x|[^\p{L}\p{N}\s]{1,3})\s*$/iu;

const LONGEST_WORDS = 80;
const NOT_AVAILABLE = '#N/A';
/** The other errors of a spreadsheet program say that a formula is broken, and then a person must see the row. */
const isWord = (cell: Cell): boolean => typeof cell === 'string' && cell.length <= LONGEST_WORDS && !/\d/.test(cell) && (cell.trim() === NOT_AVAILABLE || !EXCEL_ERROR.test(cell.trim()));

interface Losses {
  filled: number; failed: number;
  /** Cells such as "Null", which a database writes where it holds no value. */
  none: number;
  /** Texts without a digit that cannot be read, such as "sold out", and the number of rows with each. */
  words: Map<string, { text: string; rows: number }>;
}
const LOSSES = new WeakMap<Table, Map<string, Losses>>();

/** Runs the real conversion of a field over all rows: how many cells have a value, and how many of them stop their row. */
function lossesOf(table: Table, field: SuggestedField, column: SchemaColumn): Losses {
  const { confidence: _, status: __, why: ___, ...choice } = field;
  const key = JSON.stringify([choice, column.type, column.values, column.maxLength]);
  const known = LOSSES.get(table) ?? new Map<string, Losses>();
  LOSSES.set(table, known);
  const before = known.get(key);
  if (before) return before;
  const sources = 'sources' in field ? field.sources : 'source' in field ? [field.source] : [];
  const at = sources.map(source => table.columns.indexOf(source));
  // A blank part of a sum has a note of its own, because a person can turn on blankAsZero.
  const tested: SuggestedField = field.op === 'sum' ? { ...field, blankAsZero: true } : field;
  const tryRow = (cells: Cell[]): 'failed' | 'none' | 'read' => {
    try {
      const value: OutputValue = runOperation(tested, source => cells[sources.indexOf(source)] ?? null);
      coerce(value, column, 'order' in field ? { order: field.order } : {});
      return value === null ? 'none' : 'read';
    } catch (error) {
      if (error instanceof ConversionError) return 'failed';
      throw error;
    }
  };
  // A column repeats many of its values, so each value of a single source is tried once.
  const tried = new Map<Cell, ReturnType<typeof tryRow>>();
  const losses: Losses = { filled: 0, failed: 0, none: 0, words: new Map() };
  for (const { cells, problem } of table.rows) {
    if (problem) continue;
    const own = at.map(index => cells[index] ?? null);
    if (own.every(isBlank)) continue;
    let result = own.length === 1 ? tried.get(own[0]!) : undefined;
    if (result === undefined) { result = tryRow(own); if (own.length === 1) tried.set(own[0]!, result); }
    if (result === 'none') { losses.none += 1; continue; }
    losses.filled += 1;
    if (result !== 'failed') continue;
    losses.failed += 1;
    if (own.length === 1 && isWord(own[0]!)) {
      const key = wordKey(own[0]), known = losses.words.get(key);
      if (known) known.rows += 1; else losses.words.set(key, { text: toText(own[0]).trim().replace(/\s+/g, ' '), rows: 1 });
    }
  }
  known.set(key, losses);
  return losses;
}

const CAN_BE_NONE = new Set(['number', 'integer', 'date', 'datetime', 'text']);
const MOST_WORDS = 20;
/** "List price", "Price per unit" and "Total:" are the names of columns, and their row is no record. "Free" is a price. */
const HEADING = /^(?:(?:prices?|list|units?|per|costs?|(?:sub ?|grand ?)?totals?|qty|quantit(?:y|ies)|amounts?|date|sum|retail|net|each|rates?|wholesale|dealer|msrp|usd|of|free|gratis)(?: |$))+$/;

/**
 * "Sold out" and "Call for price" in a column of prices say that there is no value. The list of such texts goes to a person: when
 * they approve the mapping, a cell with one of them is blank, and each other text still sets its row aside. Null if the other cells
 * do not show what the column holds.
 */
function wordsForNone(field: SuggestedField, column: SchemaColumn, { filled, failed, words }: Losses): { texts: string[]; rows: number } | null {
  if (column.required || !CAN_BE_NONE.has(field.op) || !('source' in field)) return null;
  const all = [...words].filter(([key, { text }]) => key !== wordKey(baseLabel(field.source)) && !HEADING.test(normalizeName(text)) && (field.op !== 'text' || text === NOT_AVAILABLE)).map(([, word]) => word);
  const read = filled - failed, rows = all.reduce((sum, word) => sum + word.rows, 0), other = failed - rows;
  // A few words can stand in most of the rows, such as "sold". Many different ones are a column of texts.
  if (!rows || read < 3 || other > read || read * (all.length <= 3 ? 20 : 4) < filled) return null;
  const most = all.sort((a, b) => b.rows - a.rows).slice(0, MOST_WORDS);
  return { texts: most.map(word => word.text), rows: most.reduce((sum, word) => sum + word.rows, 0) };
}

/** What a cell must be for this field, for the text "can be read as ...". */
function readAs(field: SuggestedField, column: SchemaColumn): string {
  if (field.op === 'sum') return 'an amount to add';
  if (field.op === 'name') return 'the name of a person';
  if (field.op === 'map') return 'one of the values in the map';
  if (column.type === 'enum') return 'one of the allowed values';
  return { string: column.maxLength ? `a text of up to ${column.maxLength} characters` : 'a text', number: 'a number', integer: 'a whole number', boolean: 'yes or no', date: 'a date', datetime: 'a date and time' }[column.type];
}

/** Facts from the file. They apply whichever engine suggested the column, and a model cannot override them. */
export function applyColumnFacts(field: SuggestedField, column: SchemaColumn, table: Table, profiles: ColumnProfile[]): SuggestedField {
  const notes: string[] = [];
  let limit = 1;
  const profile = 'source' in field ? profiles.find(item => item.label === field.source) : undefined;
  // Each of these cells would stop its row, and the target can be empty.
  if (profile && profile.errors >= 5 && profile.errors * 2 > profile.filled && !column.required) {
    return { op: 'skip', confidence: 0, status: 'review', why: `${profile.errors} of ${profile.filled} cells in the column "${profile.label}" hold an error of the spreadsheet program, so this target stays empty. Save the file again in a spreadsheet program, or choose the column by hand.` };
  }
  // "Price | x | Quantity | = | Total": the sign is there for the eye.
  if (profile && !column.required && profile.distinct === 1 && NUMBERED.test(profile.label) && SIGN.test(profile.values[0] ?? '')) {
    return { op: 'skip', confidence: 0, status: 'review', why: `The column "${profile.label}" has no name and holds only the sign "${profile.values[0]!.trim()}".` };
  }
  // The page of a product is no picture of it.
  if (profile && !column.required && field.op === 'text' && PICTURE.test(normalizeName(`${column.name} ${column.description ?? ''}`)) && !PICTURE.test(normalizeName(profile.label)) && profile.looks.includes('web addresses') && !profile.values.some(value => PICTURE_LINK.test(value))) {
    return { op: 'skip', confidence: 0, status: 'review', why: `The column "${profile.label}" holds web addresses, but none of them looks like a picture.` };
  }
  if (field.op === 'sum') {
    const { sources } = field;
    const parts = profiles.filter(item => sources.includes(item.label));
    limit = 0.8;
    notes.push('The sum is not in the file. Check that these columns are all the parts, and that no part is counted twice.');
    if (parts.some(part => !part.filled)) { limit = 0.5; notes.push('One of these columns is empty.'); }
    if (parts.some(part => part.filled && part.blank) && !field.blankAsZero) notes.push('Some cells in these columns are blank. A row with only some of the parts is set aside. If a blank means 0, turn on blankAsZero.');
    limit = Math.min(limit, numberFacts(field, column, parts, profiles, notes));
  }
  if (profile) {
    const twins = profiles.filter(item => normalizeName(baseLabel(item.label)) === normalizeName(baseLabel(profile.label)));
    if (twins.length > 1) { limit = 0.6; notes.push(`${twins.length} columns share this name. Check that this is the right one.`); }
    if (!table.headerSuspect && !sameRole([column.name, ...(column.aliases ?? [])], baseLabel(profile.label))) { limit = Math.min(limit, 0.6); notes.push('The two names are about different people or parties.'); }
    if (!profile.filled) { limit = Math.min(limit, 0.5); notes.push('This column is empty.'); }
    const isName = field.op === 'text' && column.type === 'string' && [column.name, profile.label].every(name => describes(name) || PART_NAME.test(normalizeName(name)));
    const sizes = isName ? otherSizes(table, profile, profiles) : null, group = isName && !sizes?.sure ? sameGroup(table, profile, profiles) : null;
    if (group) {
      limit = Math.min(limit, 0.8);
      const facts = `${group.rows === 1 ? '1 row has' : `${group.rows} rows have`} no name, and the column "${group.column}" has the same value there as in the row above.`;
      if (group.sure) (field as { fillDown?: boolean }).fillDown = true;
      notes.push(group.sure ? `${facts} This looks like the same product, so its name is repeated. If this is wrong, turn off fillDown.` : `${facts} If each of these rows is a variant of the same product, turn on fillDown.`);
    } else if (sizes) {
      limit = Math.min(limit, 0.8);
      const facts = `${sizes.rows === 1 ? '1 row has' : `${sizes.rows} rows have`} no name, and most of them have another value in the column "${sizes.column}" than the row above.`;
      if (sizes.sure) (field as { fillDown?: boolean }).fillDown = true;
      notes.push(sizes.sure ? `${facts.replace('most of them have', sizes.rows === 1 ? 'it has' : 'they have')} This looks like the product above in another size, so its name is repeated. If this is wrong, turn off fillDown.`
        : `${facts} If a blank name means the product above in another size, turn on fillDown.`);
    } else if (profile.index === 0 && profile.blank > 0 && profile.filled > 0) notes.push(`${profile.blank} cells in this first column are blank. If a blank means "same as above", turn on fillDown.`);
    // A record without a name says too little about the item. Often the name stands in a row above, in a form that no rule knows.
    const isTitle = field.op === 'text' && column.type === 'string' && (describes(column.name) || PART_NAME.test(normalizeName(column.name))) && !/\b(?:desc|descriptions?)\b/.test(normalizeName(column.name));
    if (isTitle && !group?.sure && !sizes?.sure && profile.filled && profile.blank * 5 >= profile.filled + profile.blank) {
      limit = Math.min(limit, 0.8);
      notes.push(`${profile.blank} of ${profile.filled + profile.blank} rows have no name. Check where their names stand.`);
    }
    const odd = profile.label === table.sectionColumn ? oddTitles(profile.values) : 0;
    if (odd) { limit = Math.min(limit, 0.6); notes.push(`Most titles between the rows are in capital letters, and ${odd} ${odd === 1 ? 'is' : 'are'} not. Such a line can be a remark, and then the title above it holds for the rows below.`); }
    const lost = profile.label === table.sectionColumn ? lostTitles(table) : 0;
    if (lost) { limit = Math.min(limit, 0.6); notes.push(`${lost} other ${lost === 1 ? 'row looks' : 'rows look'} like a title between the rows, but the rows below do not carry it. Check them.`); }
    if (field.op === 'date' || field.op === 'datetime') {
      if (profile.dateOrder === 'ambiguous') { field.order ??= 'MDY'; limit = Math.min(limit, 0.6); notes.push(`The dates can be read in either order, so ${field.order} is not certain.`); }
      else if (profile.dateOrder) { field.order = profile.dateOrder; notes.push(`The dates can only be ${profile.dateOrder}.`); }
      else delete field.order;
    }
    if (field.op === 'number' || field.op === 'integer') {
      limit = Math.min(limit, numberFacts(field, column, [profile], profiles, notes));
      const sizes = pricesBySize(profile, profiles);
      if (sizes.length) { limit = Math.min(limit, 0.6); notes.push(`The table has a price for each size or quantity: ${[profile.label, ...sizes].slice(0, 6).map(label => `"${label}"`).join(', ')}. This target takes only one of them.`); }
    }
    if (column.type === 'enum' && field.op === 'text') {
      const allowed = new Set(column.values!.map(value => value.trim().toLowerCase()));
      const unknown = profile.values.filter(value => !allowed.has(value.trim().toLowerCase())).length;
      if (unknown) { limit = Math.min(limit, 0.8); notes.push(`${unknown} different values are not in the list. Use a map to translate them.`); }
    }
    if (field.op === 'name') { limit = Math.min(limit, 0.75); notes.push('Splitting a name is a best effort. Check unusual names.'); }
  }
  // An optional target must not set aside most of the rows. This is the last fact, because the ones above set the format.
  // One wrong cell among others is no proof that the column is wrong.
  if (field.op !== 'skip' && field.op !== 'constant') {
    const losses = lossesOf(table, field, column), { none } = losses, words = 'noValue' in field && field.noValue ? null : wordsForNone(field, column, losses);
    const filled = losses.filled - (words?.rows ?? 0), failed = losses.failed - (words?.rows ?? 0);
    const named = 'sources' in field ? `the columns ${field.sources.map(source => `"${source}"`).join(' and ')}` : `the column "${field.source}"`;
    if (failed > (filled > 1 ? 1 : 0) && failed * 2 >= filled && !column.required) {
      return { op: 'skip', confidence: 0, status: 'review', why: `Only ${filled - failed} of ${filled} cells in ${named} can be read as ${readAs(field, column)}. Each other row would be set aside, so this target stays empty.${column.type === 'enum' ? ' Use a map to translate the values.' : ''}` };
    }
    if (words) {
      (field as { noValue?: string[] }).noValue = words.texts;
      limit = Math.min(limit, 0.8);
      const shown = words.texts.slice(0, 6).map(text => `"${text}"`).join(', '), more = words.texts.length - 6, one = words.rows === 1;
      notes.push(`${words.rows} ${one ? 'cell in' : 'cells in'} ${named} ${one ? 'holds' : 'hold'} a text and not ${readAs(field, column)}: ${shown}${more > 0 ? ` and ${more} more` : ''}. ${words.texts.length === 1 ? 'This text counts' : 'These texts count'} as no value (noValue), so the target stays empty there. Check that this is right.`);
    }
    if (none && filled) notes.push(`${none} other ${none === 1 ? 'cell says that it has' : 'cells say that they have'} no value, as "Null" does, so ${none === 1 ? 'it stays' : 'they stay'} empty.`);
    if (failed) { limit = Math.min(limit, 0.8); notes.push(`${failed} of ${filled} cells in ${named} cannot be read as ${readAs(field, column)}, so ${failed === 1 ? 'this row is' : 'these rows are'} set aside.`); }
  }
  if (table.review) { limit = Math.min(limit, 0.5); notes.push(table.review.message); }
  field.confidence = Math.round(Math.min(limit, Math.max(0, field.confidence ?? 0)) * 100) / 100;
  field.status = field.confidence >= REVIEW_BELOW && field.op !== 'skip' ? 'ok' : 'review';
  field.why = [field.why, ...notes].filter(Boolean).join(' ');
  return field;
}

export function operationFor(column: SchemaColumn, source: string): SuggestedField {
  return { op: column.type === 'enum' || column.type === 'string' ? 'text' : column.type, source } as SuggestedField;
}

export function suggestByRules(schema: TableSchema, table: Table): Mapping {
  const profiles = profileTable(table);
  const labels = profiles.map(profile => parseName(baseLabel(profile.label)));
  const aliasOwners = new Map<string, Set<string>>();
  for (const column of schema.columns) for (const alias of column.aliases ?? []) {
    const key = normalizeName(alias);
    aliasOwners.set(key, (aliasOwners.get(key) ?? new Set()).add(column.name));
  }
  const scored: { column: SchemaColumn; profile: ColumnProfile; score: number }[] = [];
  for (const column of schema.columns) {
    const own = parseName(column.name);
    const names: Name[] = [own, ...(column.aliases ?? []).map(parseName)];
    profiles.forEach((profile, index) => {
      const label = labels[index]!;
      let score = 0;
      names.forEach((name, position) => {
        let value = nameSimilarity(name, label);
        if (position) {
          // An alias that several targets share says nothing about which one is meant.
          const exact = name.plain === label.plain && aliasOwners.get(name.plain)?.size === 1;
          if (exact) value = 0.98;
          else {
            // "SSN" can belong to person 1 and to person 2, so the number in the target decides.
            const differs = (own.numbers && own.numbers !== label.numbers) || (own.months && own.months !== label.months);
            const shared = (aliasOwners.get(name.plain)?.size ?? 0) > 1;
            value = differs && shared ? 0 : Math.min(value, differs ? 0.8 : 0.95);
          }
        }
        score = Math.max(score, value);
      });
      // The proposal of a workbook names a repeated column by its position, such as "Balance (2)".
      if (profile.label !== baseLabel(profile.label) && column.aliases?.includes(profile.label)) score = 0.98;
      if (score >= 0.4) score += typeFit(column, profile);
      if (!profile.filled) score = Math.min(score, 0.56);
      if (score >= MATCH_ABOVE) scored.push({ column, profile, score: Math.min(1, score) });
    });
  }
  scored.sort((a, b) => b.score - a.score);
  const assigned = new Map<string, { profile: ColumnProfile; score: number }>();
  const used = new Set<string>();
  for (const { column, profile, score } of scored) {
    if (assigned.has(column.name) || used.has(profile.label)) continue;
    assigned.set(column.name, { profile, score });
    used.add(profile.label);
  }

  const wantsWholeName = (label: string): boolean => schema.columns.some(column => assigned.get(column.name)?.profile.label === label && /^(full )?name$/.test(normalizeName(column.name)));
  const nameSource = profiles.filter(profile => !used.has(profile.label) || wantsWholeName(profile.label))
    .filter(profile => { const name = normalizeName(baseLabel(profile.label)); return FULL_NAME.test(name) && !NOT_A_PERSON.test(name) && profile.shares.number < 0.2 && profile.meanWords >= 1.2; })
    .sort((a, b) => b.meanWords - a.meanWords)[0];
  const hasMiddle = schema.columns.some(column => NAME_TARGETS[normalizeName(column.name)] === 'middle');

  const fields: Mapping['fields'] = {};
  for (const column of schema.columns) {
    const match = assigned.get(column.name);
    const part = NAME_TARGETS[normalizeName(column.name)];
    let field: SuggestedField;
    if ((!match || match.score < REVIEW_BELOW) && part && nameSource) {
      field = { op: 'name', source: nameSource.label, part: part === 'given' && hasMiddle ? 'first' : part, confidence: 0.75, why: `Split from the column "${nameSource.label}".` };
    } else if (match) {
      field = { ...operationFor(column, match.profile.label), confidence: match.score, why: `Matched the column "${match.profile.label}".` } as SuggestedField;
      // Two sources that fit almost equally well are a choice for a person.
      const rival = scored.find(item => item.column === column && item.profile !== match.profile && item.score > match.score - 0.05 && !assignedElsewhere(item.profile.label, column.name));
      if (rival) { field.confidence = Math.min(match.score, 0.7); field.why += ` "${rival.profile.label}" fits as well.`; }
    } else {
      const amounts = partsOf(column, profiles, labels);
      const parts = ['first name', 'last name'].map(wanted => profiles.find(profile => similarity(profile.label, wanted) >= 0.9));
      field = /^(full )?name$/.test(normalizeName(column.name)) && parts[0] && parts[1]
        ? { op: 'join', sources: [parts[0].label, parts[1].label], separator: ' ', confidence: 0.85, why: 'Joined from the first and last name columns.' }
        : amounts.length ? { op: 'sum', sources: amounts, confidence: 0.6, why: `Adds the columns ${amounts.map(label => `"${label}"`).join(' and ')}.` }
        : { op: 'skip', confidence: 0, why: column.required ? 'This column is required, but no source column matched.' : 'No source column matched.' };
    }
    fields[column.name] = applyColumnFacts(field, column, table, profiles);
  }
  joinUnits(schema, profiles, fields);
  compareBlanks(schema, table, profiles, fields);
  return { version: 1, schema: schema.name, engine: 'rules', fields };

  function assignedElsewhere(label: string, name: string): boolean {
    for (const [target, { profile }] of assigned) if (target !== name && profile.label === label) return true;
    return false;
  }
}
