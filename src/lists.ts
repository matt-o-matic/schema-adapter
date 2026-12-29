// Best effort for documents without a table: repeated "Label: value" blocks, and bulleted or
// numbered entries that split in the same way. A pattern that is not steady gives no rows.
import type { RawTable } from './tables.js';
import type { ValueReview } from './types.js';

export const LIST_REVIEW: ValueReview = { reason: 'read-from-list', message: 'These rows come from a list and not from a table. Compare each value with the original.' };
export const SCAN_REVIEW: ValueReview = { reason: 'read-from-image', message: 'These values come from the hidden text of a scan, which can have reading errors. Compare each one with the original.' };
const LEAST_RECORDS = 3;
const BULLET = /^\s*(?:[-*•▪◦‣–]|\(?\d{1,4}[.)])\s+/;
const LABEL = /^([\p{L}][\p{L}\p{N} .#/&'()-]{0,39}?)\s*:\s*(.*)$/u;
const SEPARATORS = ['\t', ' | ', ' — ', ' – ', ' - ', '; ', ', '];

interface Entry { text: string; line: number; page: number | null; bullet: boolean }
export interface ListResult { table: RawTable | null; reason: string | null }

const clean = (text: string): string => text.replace(/\*\*|<\/?u>/g, '').replace(/^#{1,6}\s+/, '').replace(/\\([|\\])/g, '$1').trim();

function entriesOf(markdown: string): Entry[] {
  const entries: Entry[] = [];
  let page: number | null = null;
  markdown.split('\n').forEach((line, index) => {
    const heading = /^#{1,6}\s+(?:Page|Slide) (\d+)\b/.exec(line);
    if (heading) { page = Number(heading[1]); return; }
    const bullet = BULLET.test(line);
    const text = clean(bullet ? line.replace(BULLET, '') : line);
    if (text) entries.push({ text, line: index + 1, page, bullet });
  });
  return entries;
}

interface Item { line: number; page: number | null; values: Map<string, string>; lead: string | null; problem?: string }

function build(items: Item[], labels: string[]): RawTable {
  return {
    kind: 'list', page: items[0]!.page, review: LIST_REVIEW, header: 'first',
    rows: [labels, ...items.map(item => labels.map(label => item.values.get(label) || null))],
    rowNumbers: [0, ...items.map(item => item.line)], pages: [items[0]!.page, ...items.map(item => item.page)], problems: [undefined, ...items.map(item => item.problem)]
  };
}

/** Blocks such as "Name: Ann / Phone: 555". The first label starts each record. */
function labelBlocks(entries: Entry[]): ListResult {
  const parsed = entries.map(entry => ({ ...entry, match: LABEL.exec(entry.text) }));
  const counts = new Map<string, number>();
  for (const { match } of parsed) if (match) counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
  const first = parsed.find(({ match }) => match && counts.get(match[1]!)! >= LEAST_RECORDS)?.match![1];
  if (!first) return { table: null, reason: null };
  const items: Item[] = [];
  const labels: string[] = [];
  let lead: string | null = null;
  let current: Item | null = null;
  for (const { text, line, page, match } of parsed) {
    if (match?.[1] === first) {
      current = { line, page, values: new Map([[first, match[2]!]]), lead };
      items.push(current);
      lead = null;
    } else if (!current) lead = match ? null : text;
    else {
      // The line can be a title of the next record, or more text of this one. The next line decides.
      if (lead !== null) { current.problem = 'The entry has a line without a label'; lead = null; }
      if (!match) { lead = text; continue; }
      if (current.values.has(match[1]!)) current.problem = `The entry has "${match[1]}" twice`;
      else current.values.set(match[1]!, match[2]!);
      if (!labels.includes(match[1]!)) labels.push(match[1]!);
    }
  }
  if (lead !== null && current) current.problem = 'The entry has a line without a label';
  const used = new Set([first, ...labels].map(label => label.toLowerCase()));
  const title = ['Title', 'Heading', ...Array.from({ length: used.size }, (_, index) => `Title ${index + 2}`)].find(name => !used.has(name.toLowerCase()))!;
  const titled = items.filter(item => item.lead !== null);
  if (titled.length === items.length) for (const item of items) item.values.set(title, item.lead!);
  else for (const item of titled) { const before = items[items.indexOf(item) - 1]; if (before) before.problem = 'The entry has a line without a label'; }
  const all = [...(titled.length === items.length ? [title] : []), first, ...labels];
  const shared = all.filter(label => items.filter(item => item.values.has(label)).length * 2 >= items.length);
  const broken = items.filter(item => item.problem).length;
  if (all.length < 2 || shared.length < 2 || shared.length * 2 < all.length || broken * 5 > items.length) return { table: null, reason: `The document has ${items.length} entries that start with "${first.slice(0, 40)}", but they do not have the same labels.` };
  return { table: build(items, all), reason: null };
}

/** Entries such as "- Ann Lee - Reno - 35". Each one must split into the same number of parts. */
function splitEntries(entries: Entry[]): ListResult {
  const list = entries.filter(entry => entry.bullet);
  if (list.length < LEAST_RECORDS) return { table: null, reason: null };
  // A wrapped entry goes on in the next line. Which text belongs to it is not certain, so the list is refused.
  const [first, last] = [entries.indexOf(list[0]!), entries.indexOf(list.at(-1)!)];
  const after = entries[last + 1];
  if (last - first + 1 > list.length || (after && after.line === list.at(-1)!.line + 1)) return { table: null, reason: `The document has a list of ${list.length} entries, but there is other text between or directly after them, such as an entry that goes on in a second line.` };
  let best: { separator: string; size: number; hits: number } | null = null;
  for (const separator of SEPARATORS) {
    const sizes = new Map<number, number>();
    for (const { text } of list) { const size = text.split(separator).length; if (size > 1) sizes.set(size, (sizes.get(size) ?? 0) + 1); }
    for (const [size, hits] of sizes) if (!best || hits > best.hits) best = { separator, size, hits };
  }
  const reason = `The document has a list of ${list.length} entries, but they do not split into the same parts.`;
  if (!best || best.hits < LEAST_RECORDS || best.hits * 5 < list.length * 4) return { table: null, reason };
  const { separator, size } = best;
  const named = list.map(({ text }) => text.split(separator).map(part => LABEL.exec(part.trim())));
  const withLabels = named.filter(parts => parts.length === size && parts.every(Boolean)).length * 5 >= list.length * 4;
  const labels = withLabels ? [...new Set(named.find(parts => parts.length === size && parts.every(Boolean))!.map(match => match![1]!))] : Array.from({ length: size }, (_, index) => `Column ${index + 1}`);
  if (labels.length !== size) return { table: null, reason };
  const items = list.map(({ text, line, page }, index): Item => {
    const parts = text.split(separator).map(part => part.trim());
    const matches = named[index]!;
    const fits = parts.length === size && (!withLabels || matches.every((match, at) => match?.[1] === labels[at]));
    return { line, page, lead: null, values: new Map(labels.map((label, at) => [label, (withLabels ? matches[at]?.[2] : parts[at]) ?? ''])), ...(fits ? {} : { problem: 'The entry does not have the same parts as the others' }) };
  });
  if (items.filter(item => item.problem).length * 5 > items.length) return { table: null, reason };
  const table = build(items, labels);
  return { table: withLabels ? table : { ...table, header: 'none', rows: table.rows.slice(1), rowNumbers: table.rowNumbers!.slice(1), pages: table.pages!.slice(1), problems: table.problems!.slice(1) }, reason: null };
}

export function findList(markdown: string): ListResult {
  const entries = entriesOf(markdown);
  const blocks = labelBlocks(entries);
  if (blocks.table) return blocks;
  const split = splitEntries(entries);
  return split.table ? split : { table: null, reason: blocks.reason ?? split.reason };
}
