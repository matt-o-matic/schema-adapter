// Gives a record from a scan a second look, if a value did not pass the checks. Most of these values are right, and OCR
// misread a word. First, words that something else proves are corrected. Then the pages are read again in another way.
import { AdapterError, throwIfAborted } from '../errors.js';
import type { TableSchema } from '../types.js';
import { conceptOf, readAmounts } from './labels.js';
import { foldLine, type Line, type Page } from './pages.js';
import { joinReadings, visualLines, wantedWords } from './reading.js';
import { looksSame, withLetters } from './lookalike.js';
import { compact, formOf, repairLines, type Known } from './repair.js';
import type { FoundRecord } from './split.js';
import { withoutRowNumbers } from './tidy.js';
import type { Assume, CheckedRecord, RawRecord } from './verify.js';

export interface Reading {
  record: FoundRecord;
  raw: RawRecord;
  numbers: number[];
  /** The lines that the values were checked against. */
  lines: Line[];
  /** The number of the document, if it differs from the reading of OCR. */
  number?: string;
  checked: CheckedRecord;
  check: (assume: Assume, lines: Line[], raw: RawRecord, number?: string) => CheckedRecord;
}

/** The numbers in the answers of the split stage. */
const said = (item: Reading): Map<string, string> => new Map(item.record.segments.flatMap(({ said }) => said ? [[compact(said), said.replace(/^#\s*|\s+/g, '')] as const] : []));

/** Checks the records of scans again, and keeps a new reading only if fewer values need a review. */
export async function lookAgain(schema: TableSchema, found: (Reading | null)[], pages: Map<number, Page>, assume: Assume, signal?: AbortSignal): Promise<void> {
  const parties = schema.columns.filter(column => conceptOf([column.name, ...(column.aliases ?? [])], 'party'));
  const names = new Set(found.flatMap(item => item ? parties.map(({ name }) => item.checked.data[name]) : []).filter(name => typeof name === 'string').map(name => name.toLowerCase()));
  // The form of a number counts if two other documents of the vendor have it.
  const numbered = schema.columns.filter(column => ['invoice', 'quote', 'receipt', 'document'].includes(conceptOf([column.name, ...(column.aliases ?? [])], 'code') ?? ''));
  const forms = new Map<Reading, { vendor: string; form: string }>();
  for (const item of found) if (item) {
    const vendor = parties.map(({ name }) => item.raw.fields[name]?.[0]?.value).find(Boolean)?.toLowerCase();
    const number = numbered.map(({ name }) => item.raw.fields[name]?.[0]?.value).find(Boolean);
    // Of two answers, "I872" and "1872", the one with the letter shows the form.
    const letters = (text: string): number => text.replace(/\P{L}/gu, '').length;
    const [first] = number ? [...said(item).keys()].filter(other => looksSame(other, compact(number))).sort((a, b) => letters(b) - letters(a)) : [];
    if (vendor && first) forms.set(item, { vendor, form: formOf(first) });
  }
  const formsOf = (item: Reading): Set<string> => {
    const vendor = parties.map(({ name }) => item.raw.fields[name]?.[0]?.value).find(Boolean)?.toLowerCase();
    const others = [...forms].filter(([other, entry]) => other !== item && entry.vendor === vendor).map(([, { form }]) => form);
    return new Set(others.filter((form, index) => others.indexOf(form) !== index));
  };
  for (const item of found) if (item?.lines.some(line => line.fromImage)) askForLetters(item, numbered.map(({ name }) => name), formsOf(item), assume);
  const open = found.filter((item): item is Reading => Boolean(item?.checked.review.length) && item!.lines.some(line => line.fromImage));
  const attempt = (item: Reading, lines: Line[]): void => {
    if (!item.checked.review.length) return;
    const known: Known = { names, numbers: said(item), forms: formsOf(item) };
    const repaired = readAmounts(lines, () => repairLines(schema, item.raw, lines, known));
    for (const { raw, lines: within, number } of [...(lines === item.lines ? [] : [{ raw: item.raw, lines, number: item.number }]), ...(repaired ? [repaired] : [])]) {
      const checked = item.check(assume, within, raw, number);
      if (checked.review.length < item.checked.review.length) Object.assign(item, { checked, raw, number, lines: within });
    }
  };
  for (const item of open) {
    attempt(item, item.lines);
    if (!item.checked.review.length) continue;
    const lines = await readAgain(item, pages, signal);
    if (lines) attempt(item, lines);
  }
}

/** The model and OCR can both read the "I" of "I0016219" as "1". If the other numbers of the vendor have a letter there, a person must look. */
function askForLetters(item: Reading, columns: string[], forms: Set<string>, assume: Assume): void {
  const { check } = item;
  const doubt = (value: unknown): string | undefined => typeof value === 'string' && !forms.has(formOf(value)) ? [...forms].map(form => withLetters(compact(value), form)).find(Boolean) ?? undefined : undefined;
  if (!columns.some(name => doubt(item.checked.data[name]))) return;
  item.check = (...options) => {
    const checked = check(...options);
    for (const name of columns) {
      const value = checked.data[name];
      const other = doubt(value);
      if (!other) continue;
      checked.review.push({ path: name, reason: 'ambiguous', message: `The other numbers of this vendor have a letter here, so this number can be "${other}".`, candidate: String(value) });
      checked.data[name] = null;
      delete checked.sources[name];
    }
    return checked;
  };
  item.checked = item.check(assume, item.lines, item.raw, item.number);
}

/** The pages with a value that needs a review. Null is every page. */
function openPages({ raw, checked }: Reading): Set<number> | null {
  const pages = checked.review.map(({ path }) => {
    const [, name, index] = /^([^[]+)(?:\[(\d+)\])?/.exec(path ?? '') ?? [];
    return (index ? raw.children[name!]?.[Number(index)] : raw.fields[name ?? '']?.find(item => item.value))?.page ?? null;
  });
  return pages.includes(null) ? null : new Set(pages as number[]);
}

/** The lines of a record after a second OCR reading of the pages that need it. */
async function readAgain(item: Reading, pages: Map<number, Page>, signal?: AbortSignal): Promise<Line[] | null> {
  const { record, raw } = item;
  const wanted = wantedWords([...Object.values(raw.fields).flat().map(({ value }) => value), ...Object.values(raw.children).flat().flatMap(row => Object.values(row.cells))]);
  const own = new Set(record.segments.flatMap(segment => segment.lines.map(line => line.id)));
  const open = openPages(item);
  const out: Line[] = [];
  let changed = false;
  for (const number of item.numbers) {
    const page = pages.get(number)!;
    const second = (!open || open.has(number)) && page.words && page.reread ? await secondReading(page, signal) : null;
    if (!second) { out.push(...item.lines.filter(line => line.page === number)); continue; }
    changed = true;
    let offset = 0;
    for (const [image, first] of page.words!.entries()) {
      for (const { from, segments } of joinReadings(first, second[image] ?? [], wanted)) {
        const line = page.lines[offset + from];
        if (line && own.has(line.id)) out.push({ ...line, segments, text: segments.map(({ text }) => text).join('  ') });
      }
      offset += visualLines(first).flatMap(foldLine).length;
    }
  }
  throwIfAborted(signal);
  return changed ? withoutRowNumbers(out) : null;
}

const readings = new WeakMap<Page, Awaited<ReturnType<NonNullable<Page['reread']>>>>();
/** A page can have parts of several records, and it is read one time only. */
async function secondReading(page: Page, signal?: AbortSignal) {
  try {
    if (!readings.has(page)) readings.set(page, await page.reread!());
    return readings.get(page)!;
  } catch (error) {
    // The first reading stays, and its values stay in the review.
    if (!(error instanceof AdapterError) || error.code === 'ABORTED' || signal?.aborted) throw error;
    return null;
  }
}
