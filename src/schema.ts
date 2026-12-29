import { AdapterError, type Problem } from './errors.js';
import type { ColumnType, TableSchema } from './types.js';

export const COLUMN_TYPES: readonly ColumnType[] = ['string', 'integer', 'number', 'boolean', 'date', 'datetime', 'enum'];
const isObject = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);

function checkTable(value: Record<string, any>, at: string, add: (path: string, message: string) => void): Set<string> {
  const names = new Set<string>();
  if (typeof value.name !== 'string' || !value.name.trim()) add(`${at}name`, 'Give the table a name.');
  else if (RESERVED.has(value.name)) add(`${at}name`, 'This name is reserved.');
  if (value.description !== undefined && typeof value.description !== 'string') add(`${at}description`, 'Use text.');
  if (!Array.isArray(value.columns) || !value.columns.length) {
    add(`${at}columns`, 'Add at least one column.');
    return names;
  }
  value.columns.forEach((column: unknown, index: number) => {
    const path = `${at}columns[${index}]`;
    if (!isObject(column)) return add(path, 'Each column must be an object.');
    if (typeof column.name !== 'string' || !column.name.trim()) add(`${path}.name`, 'Each column needs a name.');
    else if (RESERVED.has(column.name)) add(`${path}.name`, 'This name is reserved.');
    else if (names.has(column.name)) add(`${path}.name`, `The column "${column.name}" is listed twice.`);
    else names.add(column.name);
    if (!COLUMN_TYPES.includes(column.type)) add(`${path}.type`, `Use one of: ${COLUMN_TYPES.join(', ')}.`);
    if (column.required !== undefined && typeof column.required !== 'boolean') add(`${path}.required`, 'Use true or false.');
    if (column.description !== undefined && typeof column.description !== 'string') add(`${path}.description`, 'Use text.');
    if (column.aliases !== undefined && !isTextList(column.aliases)) add(`${path}.aliases`, 'Use a list of text values.');
    if (column.values !== undefined && !isTextList(column.values)) add(`${path}.values`, 'Use a list of text values.');
    if (column.type === 'enum' && !(isTextList(column.values) && column.values.length)) add(`${path}.values`, 'An enum column needs a list of text values.');
    if (column.maxLength !== undefined && !(Number.isInteger(column.maxLength) && column.maxLength > 0)) add(`${path}.maxLength`, 'Use a positive whole number.');
  });
  if (value.requireOneOf !== undefined) {
    if (!Array.isArray(value.requireOneOf)) add(`${at}requireOneOf`, 'Use a list of groups, such as [["id", "birth_date"]].');
    else value.requireOneOf.forEach((group: unknown, index: number) => {
      if (!isTextList(group) || !group.length || group.some(name => !names.has(name))) add(`${at}requireOneOf[${index}]`, 'Each group is a list of column names from this table.');
    });
  }
  return names;
}

/** Checks a schema and returns every problem. An empty list means that the schema is valid. */
export function validateSchema(value: unknown): Problem[] {
  const problems: Problem[] = [];
  const add = (path: string, message: string) => { problems.push({ path, message }); };
  if (!isObject(value)) return [{ path: '$', message: 'The schema must be a JSON object.' }];
  const names = checkTable(value, '', add);
  const childColumns = new Map<string, Set<string>>();
  if (value.children !== undefined) {
    if (!Array.isArray(value.children)) add('children', 'Use a list of tables.');
    else value.children.forEach((child: unknown, index: number) => {
      const at = `children[${index}]`;
      if (!isObject(child)) return add(at, 'Each child must be a table object.');
      const columns = checkTable(child, `${at}.`, add);
      if (childColumns.has(child.name)) add(`${at}.name`, `The child "${child.name}" is listed twice.`);
      childColumns.set(child.name, columns);
      if (child.children !== undefined) add(`${at}.children`, 'A child cannot have its own children.');
      if (child.link !== undefined && (!isObject(child.link) || typeof child.link.column !== 'string' || !child.link.column || typeof child.link.references !== 'string' || !child.link.references)) {
        add(`${at}.link`, 'Use { "column": "...", "references": "..." }.');
      } else if (child.link && columns.has(child.link.column)) add(`${at}.link.column`, 'Remove the link column from the child columns. It comes from the parent.');
    });
  }
  if (value.checks !== undefined) {
    if (!Array.isArray(value.checks)) add('checks', 'Use a list of totals.');
    else value.checks.forEach((check: unknown, index: number) => {
      const known = (name: string): boolean => {
        const [child, column] = name.replace(/^-/, '').split('.');
        return names.has(name.replace(/^-/, '')) || Boolean(column && childColumns.get(child!)?.has(column));
      };
      if (!isObject(check) || typeof check.equals !== 'string' || !names.has(check.equals)) add(`checks[${index}].equals`, 'Use a column of the parent table.');
      else if (!isTextList(check.sum) || !check.sum.length || !check.sum.every(known)) add(`checks[${index}].sum`, 'Use parent columns or "child.column".');
    });
  }
  return problems;
}

export function requireSchema(value: unknown): asserts value is TableSchema {
  const problems = validateSchema(value);
  if (problems.length) throw new AdapterError('INVALID_SCHEMA', `The schema has errors. ${problems.map(p => `${p.path}: ${p.message}`).join(' ')}`, { problems });
}
