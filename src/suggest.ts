// Suggests a mapping without a model. It matches names and then checks them against the data.
import { nameSimilarity, normalizeName, parseName, sameRole, similarity, type Name } from './names.js';
import { profileTable, type ColumnProfile } from './profile.js';
import type { Mapping, NamePart, NumberFormat, SchemaColumn, SuggestedField, Table, TableSchema } from './types.js';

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
  return share < 0.5 ? -0.3 : 0.03;
}

const baseLabel = (label: string): string => label.replace(/ \(\d+\)$/, '');

/** Sets the number format that the source columns show, adds the notes, and returns the highest confidence. */
function numberFacts(field: NumberFormat, column: SchemaColumn, sources: ColumnProfile[], profiles: ColumnProfile[], notes: string[]): number {
  let limit = 1;
  const marks = new Set(sources.map(item => item.decimal));
  const currencies = [...new Set(sources.flatMap(item => item.currencies))];
  if (marks.has('ambiguous') || (marks.has(',') && marks.has('.'))) { limit = 0.6; notes.push('Some numbers have a decimal comma and others a decimal point. Rows with the other mark are set aside.'); }
  else if (marks.has(',')) { field.decimal = ','; notes.push('The numbers have a decimal comma.'); }
  else if (marks.has('either') && !marks.has('.') && profiles.some(item => item.decimal === ',')) { field.decimal = ','; limit = 0.6; notes.push('Other columns have a decimal comma, so 1.234 is read as 1234 and 1,234 as 1.234. Check this column.'); }
  else delete field.decimal;
  if (sources.some(item => item.percents)) {
    const named = [column.name, column.description ?? '', ...(column.aliases ?? [])].some(name => /\b(?:percent(?:age)?|pct)\b/.test(normalizeName(name)));
    field.percent ??= 'number';
    if (!named) limit = 0.6;
    notes.push(field.percent === 'number' ? 'The values are percentages, and 56% becomes 56. If you need 0.56, set percent to "fraction".' : 'The values are percentages, and 56% becomes 0.56.');
  } else delete field.percent;
  if (currencies.length > 1) { limit = 0.6; notes.push(`The amounts are in different currencies: ${currencies.join(', ')}. The number does not keep the currency.`); }
  return limit;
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

/** Facts from the file. They apply whichever engine suggested the column, and a model cannot override them. */
export function applyColumnFacts(field: SuggestedField, column: SchemaColumn, table: Table, profiles: ColumnProfile[]): SuggestedField {
  const notes: string[] = [];
  let limit = 1;
  const profile = 'source' in field ? profiles.find(item => item.label === field.source) : undefined;
  // Each of these cells would stop its row, and the target can be empty.
  if (profile && profile.errors >= 5 && profile.errors * 2 > profile.filled && !column.required) {
    return { op: 'skip', confidence: 0, status: 'review', why: `${profile.errors} of ${profile.filled} cells in the column "${profile.label}" hold an error of the spreadsheet program, so this target stays empty. Save the file again in a spreadsheet program, or choose the column by hand.` };
  }
  if (profile && (field.op === 'number' || field.op === 'integer') && profile.filled >= 5 && profile.shares.number < 0.5 && !column.required) {
    return { op: 'skip', confidence: 0, status: 'review', why: `Only ${Math.round(profile.shares.number * profile.filled)} of ${profile.filled} cells in the column "${profile.label}" are numbers. Each other row would be set aside, so this target stays empty.` };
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
    const twins = profiles.filter(item => baseLabel(item.label) === baseLabel(profile.label));
    if (twins.length > 1) { limit = 0.6; notes.push(`${twins.length} columns share this name. Check that this is the right one.`); }
    if (!table.headerSuspect && !sameRole([column.name, ...(column.aliases ?? [])], baseLabel(profile.label))) { limit = Math.min(limit, 0.6); notes.push('The two names are about different people or parties.'); }
    if (!profile.filled) { limit = Math.min(limit, 0.5); notes.push('This column is empty.'); }
    if (profile.index === 0 && profile.blank > 0 && profile.filled > 0) notes.push(`${profile.blank} cells in this first column are blank. If a blank means "same as above", turn on fillDown.`);
    if (field.op === 'date' || field.op === 'datetime') {
      if (profile.dateOrder === 'ambiguous') { field.order ??= 'MDY'; limit = Math.min(limit, 0.6); notes.push(`The dates can be read in either order, so ${field.order} is not certain.`); }
      else if (profile.dateOrder) { field.order = profile.dateOrder; notes.push(`The dates can only be ${profile.dateOrder}.`); }
      else delete field.order;
    }
    if (field.op === 'number' || field.op === 'integer') limit = Math.min(limit, numberFacts(field, column, [profile], profiles, notes));
    if (column.type === 'enum' && field.op === 'text') {
      const allowed = new Set(column.values!.map(value => value.trim().toLowerCase()));
      const unknown = profile.values.filter(value => !allowed.has(value.trim().toLowerCase())).length;
      if (unknown) { limit = Math.min(limit, 0.8); notes.push(`${unknown} different values are not in the list. Use a map to translate them.`); }
    }
    if (field.op === 'name') { limit = Math.min(limit, 0.75); notes.push('Splitting a name is a best effort. Check unusual names.'); }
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
  return { version: 1, schema: schema.name, engine: 'rules', fields };

  function assignedElsewhere(label: string, name: string): boolean {
    for (const [target, { profile }] of assigned) if (target !== name && profile.label === label) return true;
    return false;
  }
}
