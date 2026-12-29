// Reads table definitions: SQL CREATE TABLE, JSON Schema, and the format of this package.
import { AdapterError } from './errors.js';
import { validateSchema } from './schema.js';
import type { ColumnType, SchemaColumn } from './types.js';

export interface DefinedColumn extends SchemaColumn {
  evidence: string;
  /** Set if the definition is not clear. */
  question?: string;
}
export interface DefinedTable {
  name: string;
  description?: string;
  columns: DefinedColumn[];
  leftOut: { column: string; reason: string }[];
  links: { column: string; table: string; references: string }[];
  primaryKey?: string[];
  /** Parts that the package format holds and that are kept as they are. */
  extra?: Record<string, unknown>;
}

const invalid = (message: string): never => { throw new AdapterError('INVALID_DEFINITION', message); };
const MAX_DEFINITION = 5 * 1024 * 1024;

interface Token { kind: 'word' | 'name' | 'text' | 'number' | 'mark'; text: string; comment?: string }

/** Splits SQL into words, quoted names, texts and marks. A comment stays with the token before it. */
function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const comment = (text: string): void => { const last = tokens.at(-1); if (last && text.trim()) last.comment = [last.comment, text.trim()].filter(Boolean).join(' '); };
  while (at < sql.length) {
    const c = sql[at]!;
    if (/\s/.test(c)) { at += 1; continue; }
    if (sql.startsWith('--', at) || (c === '#' && !/[\w]/.test(sql[at - 1] ?? ' '))) {
      const end = sql.indexOf('\n', at);
      comment(sql.slice(at + (c === '#' ? 1 : 2), end < 0 ? undefined : end));
      at = end < 0 ? sql.length : end;
      continue;
    }
    if (sql.startsWith('/*', at)) {
      const end = sql.indexOf('*/', at + 2);
      if (end < 0) invalid('A comment in the SQL has no end.');
      at = end + 2;
      continue;
    }
    const dollar = c === '$' ? /^\$\w*\$/.exec(sql.slice(at, at + 64))?.[0] : undefined;
    if (dollar) {
      const end = sql.indexOf(dollar, at + dollar.length);
      if (end < 0) invalid('A text in the SQL has no end.');
      tokens.push({ kind: 'text', text: sql.slice(at + dollar.length, end) });
      at = end + dollar.length;
      continue;
    }
    // A bracket directly after a word is a list, such as text[] or ARRAY['a'], and not a quoted name.
    const close = c === '[' && !/[\w\]]/.test(sql[at - 1] ?? ' ') ? ']' : c === "'" || c === '"' || c === '`' ? c : null;
    if (close) {
      let text = '';
      let end = at + 1;
      for (;;) {
        const next = sql.indexOf(close, end);
        if (next < 0) invalid('A quoted name or text in the SQL has no end.');
        text += sql.slice(end, next);
        if (sql[next + 1] !== close) { at = next + 1; break; }
        text += close;
        end = next + 2;
      }
      tokens.push({ kind: c === "'" ? 'text' : 'name', text });
      continue;
    }
    const word = /^[\p{L}_@][\p{L}\p{N}_$@]*/u.exec(sql.slice(at, at + 256))?.[0];
    if (word) { tokens.push({ kind: 'word', text: word }); at += word.length; continue; }
    const number = /^\d+(?:\.\d+)?/.exec(sql.slice(at, at + 64))?.[0];
    if (number) { tokens.push({ kind: 'number', text: number }); at += number.length; continue; }
    tokens.push({ kind: 'mark', text: c });
    at += 1;
  }
  return tokens;
}

const TYPES: [RegExp, ColumnType][] = [
  [/^(?:bit|bool(?:ean)?)$/, 'boolean'],
  [/^(?:tiny|small|medium|big)?int(?:eger)?\d*$|^(?:small|big)?serial\d*$|^int[248]$|^year$/, 'integer'],
  [/^(?:decimal|dec|numeric|number|float\d*|real|double|money|smallmoney)$/, 'number'],
  [/^date$/, 'date'],
  [/^(?:datetime\w*|smalldatetime|timestamp\w*)$/, 'datetime'],
  [/^(?:var|n|nvar|long)?char2?\d*$|^(?:var)?character$|^n?varchar2?$|^(?:tiny|medium|long|n|ci)?text$|^(?:n?clob|string|uuid|uniqueidentifier|guid|citext|time|timetz|interval|inet|json|jsonb|xml|set)$/, 'string']
];
/** The column type for a SQL or dictionary type name, or null. */
export function typeOf(name: string): ColumnType | null {
  const plain = name.toLowerCase().trim();
  return TYPES.find(([pattern]) => pattern.test(plain))?.[1] ?? null;
}

class Reader {
  at = 0;
  constructor(readonly tokens: Token[]) {}
  get done(): boolean { return this.at >= this.tokens.length; }
  peek(offset = 0): Token | undefined { return this.tokens[this.at + offset]; }
  next(): Token { return this.tokens[this.at++] ?? invalid('The SQL ends too early.'); }
  is(...words: string[]): boolean { return words.every((word, index) => { const token = this.peek(index); return token !== undefined && token.kind !== 'text' && token.kind !== 'name' && token.text.toUpperCase() === word; }); }
  take(...words: string[]): boolean { if (!this.is(...words)) return false; this.at += words.length; return true; }
  name(): string {
    let token = this.next();
    if (token.kind !== 'word' && token.kind !== 'name') invalid(`A name was expected near "${token.text.slice(0, 40)}".`);
    while (this.is('.')) { this.at += 1; token = this.next(); }
    return token.text;
  }
  /** The tokens inside the next pair of parentheses. */
  group(): Token[] {
    if (!this.take('(')) invalid(`"(" was expected near "${this.peek()?.text.slice(0, 40) ?? 'the end'}".`);
    const start = this.at;
    for (let depth = 1; depth > 0;) {
      const token = this.next();
      if (token.kind === 'mark') depth += token.text === '(' ? 1 : token.text === ')' ? -1 : 0;
    }
    return this.tokens.slice(start, this.at - 1);
  }
}

function splitList(tokens: Token[]): Token[][] {
  const parts: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === 'mark') {
      if (token.text === '(') depth += 1;
      if (token.text === ')') depth -= 1;
      if (token.text === ',' && depth === 0) {
        // The comment behind a comma belongs to the column in front of it.
        if (token.comment && parts.at(-1)!.length) parts.at(-1)!.at(-1)!.comment = token.comment;
        parts.push([]);
        continue;
      }
    }
    parts.at(-1)!.push(token);
  }
  return parts.filter(part => part.length);
}
const textsOf = (tokens: Token[]): string[] => tokens.filter(token => token.kind === 'text').map(token => token.text);
const namesOf = (tokens: Token[]): string[] => splitList(tokens).map(part => part[0]!.text);

/** `CHECK (status IN ('a', 'b'))`, also in the form that PostgreSQL writes: `status = ANY (ARRAY['a'::text, 'b'::text])`. */
function checkValues(tokens: Token[]): { column: string; values: string[] } | null {
  const words = tokens.map(token => token.kind === 'text' ? '' : token.text.toUpperCase());
  const at = Math.max(words.indexOf('IN'), words.indexOf('ANY'));
  if (at < 1 || words.includes('OR') || words.includes('AND') || words.includes('NOT')) return null;
  const column = tokens.slice(0, at).find(token => token.kind === 'word' || token.kind === 'name')?.text;
  const values = textsOf(tokens.slice(at));
  return column && values.length ? { column, values } : null;
}

function readTable(name: string, body: Token[], enums: Map<string, string[]>): DefinedTable {
  const table: DefinedTable = { name, columns: [], leftOut: [], links: [] };
  const required = new Set<string>();
  const generated: string[] = [];
  const checks: { column: string; values: string[] }[] = [];
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  for (const part of splitList(body)) {
    const reader = new Reader(part);
    if (reader.take('CONSTRAINT')) reader.name();
    if (reader.peek()?.kind === 'word') {
      if (reader.take('PRIMARY', 'KEY')) { while (!reader.done && !reader.is('(')) reader.next(); table.primaryKey = namesOf(reader.group()); for (const key of table.primaryKey) required.add(key.toLowerCase()); continue; }
      if (reader.take('FOREIGN', 'KEY')) {
        if (!reader.is('(')) reader.name();
        const columns = namesOf(reader.group());
        if (reader.take('REFERENCES')) { const other = reader.name(); const targets = reader.is('(') ? namesOf(reader.group()) : []; if (columns.length === 1) table.links.push({ column: columns[0]!, table: other, references: targets[0] ?? '' }); }
        continue;
      }
      if (reader.take('CHECK')) { const found = checkValues(reader.group()); if (found) checks.push(found); continue; }
      const second = reader.peek(1);
      if (['UNIQUE', 'INDEX', 'KEY', 'FULLTEXT', 'SPATIAL', 'EXCLUDE', 'PERIOD', 'LIKE'].includes(reader.peek()!.text.toUpperCase()) && (second?.text === '(' || !second || !typeOf(second.text))) continue;
    }
    const label = reader.name();
    const comment = part.map(token => token.comment).filter(Boolean).join(' ');
    if (reader.done) { table.columns.push({ name: label, type: 'string', evidence: `${name}.${label}`, question: `The definition gives no type for "${label}". Is text correct?` }); continue; }
    let type = reader.peek()!.text;
    if (reader.is('AS') || reader.is('GENERATED')) type = '';
    else { type = reader.name(); if (reader.is('VARYING') || reader.is('PRECISION')) reader.next(); }
    const args = type && reader.is('(') ? reader.group() : [];
    if (reader.is('WITH') || reader.is('WITHOUT')) { if (/time/i.test(reader.peek(1)?.text ?? '')) reader.at += 3; }
    const column: DefinedColumn = { name: label, type: 'string', evidence: `${name}.${label} ${type.toUpperCase()}${args.length ? `(${args.map(token => token.kind === 'text' ? `'${token.text}'` : token.text).join('').slice(0, 80)})` : ''}`.trim() };
    const lower = type.toLowerCase();
    const known = typeOf(lower);
    const digits = args.filter(token => token.kind === 'number').map(token => Number(token.text));
    if (lower === 'enum') { column.type = 'enum'; column.values = textsOf(args); }
    else if (enums.has(lower)) { column.type = 'enum'; column.values = enums.get(lower)!; }
    else if (known) {
      column.type = known;
      if (lower === 'number' || lower === 'numeric' || lower === 'decimal') column.type = digits.length && !(digits[1] ?? 0) ? 'integer' : 'number';
      if (lower === 'tinyint' && digits[0] === 1) column.type = 'boolean';
      if (known === 'string' && digits[0] && /char/.test(lower)) column.maxLength = digits[0];
    } else if (type) column.question = `The type "${type}" of "${label}" is not known. Is text correct?`;
    let skip: string | null = /^(?:small|big)?serial\d*$/.test(lower) ? 'The database generates it.' : /^(?:rowversion|binary|varbinary|image|\w*blob|bytea|geometry|geography)$/.test(lower) ? 'A document cannot fill this type.' : null;
    let isArray = false;
    while (!reader.done) {
      if (reader.take('NOT', 'NULL')) required.add(label.toLowerCase());
      else if (reader.take('PRIMARY', 'KEY')) { required.add(label.toLowerCase()); table.primaryKey = [label]; }
      else if (reader.is('IDENTITY') || reader.is('AUTO_INCREMENT') || reader.is('AUTOINCREMENT')) { reader.next(); skip = 'The database generates it.'; }
      else if (reader.is('AS') || reader.is('GENERATED')) {
        skip = 'The database calculates or generates it.';
        while (!reader.done) {
          if (reader.take('PRIMARY', 'KEY')) table.primaryKey = [label];
          else if (reader.is('(')) reader.group();
          else reader.next();
        }
      }
      else if (reader.take('DEFAULT')) {
        const start = reader.at;
        if (reader.is('(')) reader.group(); else { reader.next(); if (reader.is('(')) reader.group(); }
        const value = part.slice(start, reader.at).map(token => token.text).join('').toLowerCase();
        if (/uuid|newid|newsequentialid|nextval/.test(value)) skip = 'The database generates it.';
        else if (/now\(|current_timestamp|getdate|getutcdate|sysdatetime|current_date/.test(value) && /creat|updat|modif|insert/i.test(label)) skip = 'The database sets it.';
        else generated.push(label.toLowerCase());
      } else if (reader.take('REFERENCES')) {
        const other = reader.name();
        table.links.push({ column: label, table: other, references: reader.is('(') ? namesOf(reader.group())[0]! : '' });
      } else if (reader.take('CHECK')) { const found = checkValues(reader.group()); if (found) checks.push(found); }
      else if (reader.take('COMMENT')) { const text = reader.next(); if (text.kind === 'text') column.description = text.text; }
      else if (reader.is('[')) { isArray = true; reader.next(); }
      else reader.next();
    }
    if (isArray) column.question = `"${label}" is a list in the database. Is one text value correct?`;
    if (comment && !column.description) column.description = comment.slice(0, 500);
    if (skip) table.leftOut.push({ column: label, reason: skip }); else table.columns.push(column);
  }
  for (const column of table.columns) {
    // A column with a default can be blank in the file.
    if (required.has(column.name.toLowerCase()) && !generated.includes(column.name.toLowerCase())) column.required = true;
    const check = checks.find(item => same(item.column, column.name));
    if (check && column.type === 'string') { column.type = 'enum'; column.values = check.values; delete column.maxLength; }
  }
  return table;
}

/** Reads the CREATE TABLE statements of common SQL dialects and skips every other statement. */
export function parseSql(sql: string): DefinedTable[] {
  if (sql.length > MAX_DEFINITION) throw new AdapterError('LIMIT_EXCEEDED', 'The definition is larger than 5 MB.');
  const reader = new Reader(tokenize(sql));
  const enums = new Map<string, string[]>();
  const tables: DefinedTable[] = [];
  const find = (name: string): DefinedTable | undefined => tables.find(table => table.name.toLowerCase() === name.toLowerCase());
  while (!reader.done) {
    if (reader.take('CREATE', 'TYPE')) { const name = reader.name(); if (reader.take('AS', 'ENUM')) enums.set(name.toLowerCase(), textsOf(reader.group())); continue; }
    if (reader.is('CREATE')) {
      const start = reader.at++;
      while (reader.is('GLOBAL') || reader.is('LOCAL') || reader.is('TEMPORARY') || reader.is('TEMP') || reader.is('UNLOGGED') || reader.is('OR') || reader.is('REPLACE')) reader.next();
      if (!reader.take('TABLE')) { reader.at = start + 1; continue; }
      reader.take('IF', 'NOT', 'EXISTS');
      const name = reader.name();
      if (!reader.is('(')) continue; // CREATE TABLE ... AS SELECT
      if (find(name)) invalid(`The table "${name}" is defined twice.`);
      tables.push(readTable(name, reader.group(), enums));
      continue;
    }
    if (reader.take('ALTER', 'TABLE')) {
      reader.take('ONLY'); reader.take('IF', 'EXISTS'); reader.take('ONLY');
      const table = find(reader.name());
      while (!reader.done && !reader.is(';') && !reader.is('CREATE') && !reader.is('ALTER', 'TABLE') && !reader.is('GO')) {
        if (table && reader.take('FOREIGN', 'KEY')) {
          const columns = namesOf(reader.group());
          if (reader.take('REFERENCES')) { const other = reader.name(); const targets = reader.is('(') ? namesOf(reader.group()) : []; if (columns.length === 1) table.links.push({ column: columns[0]!, table: other, references: targets[0] ?? '' }); }
        } else if (table && reader.take('PRIMARY', 'KEY')) {
          while (!reader.done && !reader.is('(')) reader.next();
          table.primaryKey = namesOf(reader.group());
          for (const key of table.primaryKey) for (const column of table.columns) if (column.name.toLowerCase() === key.toLowerCase()) column.required = true;
        } else reader.next();
      }
      continue;
    }
    if (reader.take('COMMENT', 'ON')) {
      const isColumn = reader.is('COLUMN');
      if (!isColumn && !reader.is('TABLE')) { reader.next(); continue; }
      reader.next();
      const path = [reader.next().text];
      while (reader.take('.')) path.push(reader.next().text);
      if (!reader.take('IS')) continue;
      const text = reader.next();
      const table = find(path.at(isColumn ? -2 : -1) ?? '');
      if (!table || text.kind !== 'text') continue;
      if (!isColumn) table.description = text.text;
      else { const column = table.columns.find(item => item.name.toLowerCase() === path.at(-1)!.toLowerCase()); if (column) column.description = text.text; }
      continue;
    }
    reader.next();
  }
  // "REFERENCES invoices" without a column means the primary key of that table.
  for (const table of tables) for (const link of table.links) if (!link.references) {
    const parent = find(link.table);
    if (parent?.primaryKey?.length === 1) link.references = parent.primaryKey[0]!;
    else {
      link.references = link.column;
      const column = table.columns.find(item => item.name === link.column);
      if (column) column.question = `"${link.column}" links to "${link.table}", but the definition does not name the column there. Is it "${link.column}"?`;
    }
  }
  if (!tables.length) invalid('The SQL has no CREATE TABLE statement with columns.');
  for (const table of tables) if (!table.columns.length) invalid(`The table "${table.name}" has no column that a document can fill.`);
  return tables;
}

const isObject = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function readJsonTable(name: string, schema: Record<string, any>, root: Record<string, any>, tables: DefinedTable[], depth = 0): DefinedTable {
  if (depth > 5) invalid('The JSON Schema has too many levels.');
  const table: DefinedTable = { name, columns: [], leftOut: [], links: [], ...(typeof schema.description === 'string' ? { description: schema.description } : {}) };
  tables.push(table);
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  for (const [key, raw] of Object.entries(schema.properties as Record<string, unknown>)) {
    const property = resolve(raw, root);
    const types = ([] as unknown[]).concat(property.type ?? (property.enum ? 'string' : [])).filter(type => type !== 'null');
    const type = types.length === 1 ? types[0] as string : null;
    const evidence = `${name}.${key}`;
    if (property.readOnly === true) { table.leftOut.push({ column: key, reason: 'It is read only.' }); continue; }
    if (type === 'array') {
      const item = resolve(property.items ?? {}, root);
      if (isObject(item.properties)) { const child = readJsonTable(key, item, root, tables, depth + 1); child.links.push({ column: '', table: name, references: '' }); }
      else table.leftOut.push({ column: key, reason: 'It is a list of single values, and a row holds one value.' });
      continue;
    }
    if (type === 'object') { table.leftOut.push({ column: key, reason: 'It is a nested object, and a row is flat.' }); continue; }
    const column: DefinedColumn = { name: key, type: 'string', evidence };
    const texts = Array.isArray(property.enum) ? property.enum.filter((value: unknown) => value !== null) : null;
    if (texts?.length && texts.every((value: unknown) => typeof value === 'string')) { column.type = 'enum'; column.values = texts; }
    else if (type === 'integer' || type === 'number' || type === 'boolean') column.type = type;
    else if (type === 'string') {
      if (property.format === 'date') column.type = 'date';
      if (property.format === 'date-time') column.type = 'datetime';
      if (Number.isInteger(property.maxLength) && property.maxLength > 0) column.maxLength = property.maxLength;
    } else column.question = `The type of "${key}" is not one simple type. Is text correct?`;
    if (required.has(key)) column.required = true;
    if (typeof property.description === 'string') column.description = property.description;
    table.columns.push(column);
  }
  return table;
}

function resolve(value: unknown, root: Record<string, any>, depth = 0, budget = { left: 2000 }): Record<string, any> {
  if (!isObject(value)) return {};
  if (depth > 20 || --budget.left < 0) invalid('The JSON Schema has too many levels or references.');
  const own = { ...(value.description ? { description: value.description } : {}), ...(value.readOnly === true ? { readOnly: true } : {}) };
  if (typeof value.$ref === 'string') {
    if (!value.$ref.startsWith('#/')) invalid(`The reference "${value.$ref.slice(0, 80)}" cannot be followed. Only references inside the file work.`);
    let found: any = root;
    for (const part of value.$ref.slice(2).split('/').map((item: string) => item.replace(/~1/g, '/').replace(/~0/g, '~'))) found = isObject(found) && Object.hasOwn(found, part) ? found[part] : undefined;
    if (!isObject(found)) invalid(`The reference "${value.$ref.slice(0, 80)}" has no target.`);
    return { ...resolve(found, root, depth + 1, budget), ...own };
  }
  for (const key of ['anyOf', 'oneOf']) {
    const options = Array.isArray(value[key]) ? value[key].filter((item: any) => item?.type !== 'null') : [];
    if (options.length === 1) return { ...resolve(options[0], root, depth + 1, budget), ...own };
  }
  if (Array.isArray(value.allOf)) {
    const parts = value.allOf.map((item: unknown) => resolve(item, root, depth + 1, budget));
    const names = [...parts, value].flatMap(part => Array.isArray(part.required) ? part.required : []);
    return Object.assign({}, ...parts, { properties: Object.assign({}, ...parts.map((part: any) => part.properties ?? {}), value.properties ?? {}), required: [...new Set(names)] }, own);
  }
  return value;
}

/** Reads a JSON Schema or the format of this package. Returns null if the JSON is something else, such as data. */
export function parseJsonDefinition(value: unknown, fallbackName: string): DefinedTable[] | null {
  const list = Array.isArray(value) ? value : [value];
  if (list.length && list.every(item => isObject(item) && Array.isArray(item.columns) && item.columns.every((column: unknown) => isObject(column) && typeof column.type === 'string'))) {
    return list.map(item => {
      const problems = validateSchema(item);
      if (problems.length) throw new AdapterError('INVALID_DEFINITION', `The table definition has errors. ${problems.map(problem => `${problem.path}: ${problem.message}`).join(' ')}`, { problems });
      const { name, description, columns, ...extra } = structuredClone(item) as any;
      return { name, ...(description ? { description } : {}), columns: columns.map((column: SchemaColumn) => ({ ...column, evidence: `${name}.${column.name}` })), leftOut: [], links: [], extra };
    });
  }
  if (!isObject(value)) return null;
  const tables: DefinedTable[] = [];
  const title = (schema: Record<string, any>, name: string): string => typeof schema.title === 'string' && schema.title.trim() ? schema.title.trim() : name;
  const root = value.type === 'array' && isObject(value.items) ? resolve(value.items, value) : resolve(value, value);
  if (isObject(root.properties) && (root.type === 'object' || root.type === undefined || value.$schema)) readJsonTable(title(root, fallbackName), root, value, tables);
  else {
    const definitions = isObject(value.$defs) ? value.$defs : isObject(value.definitions) ? value.definitions : isObject(value.components?.schemas) ? value.components.schemas : null;
    for (const [name, item] of Object.entries(definitions ?? {})) { const found = resolve(item, value); if (isObject(found.properties)) readJsonTable(name, found, value, tables); }
  }
  return tables.length ? tables : null;
}
