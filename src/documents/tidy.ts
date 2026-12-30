// Prepares the lines and the answers of a record for the checks. The model and the sources keep the printed lines.
import { amountsIn, conceptOf, datesIn, labelIn, type Header } from './labels.js';
import { labelWithDigits, misreadLabel } from './label-names.js';
import { tableHeader } from './table-header.js';
import type { TableSchema } from '../types.js';
import type { Line } from './pages.js';
import type { RawRecord } from './verify.js';

const PAGE_NUMBER = /^\W*page\W*\d+\s*(?:of|\/)\s*\d+\W*$|^\W*\d{1,3}\s+of\s+\d{1,3}\W*$/i;
/** "1 of 3" as OCR reads it: "lof3", "20f3", "1 0f 3". */
const MISREAD_PAGE_NUMBER = /^\W*(?:page\W*)?[\dlI|]{1,3}\s*[o0]\s?f\s*[\dlI|]{1,3}\W*$/i;
const isPageNumber = ({ text, fromImage }: Line): boolean => PAGE_NUMBER.test(text) || Boolean(fromImage && MISREAD_PAGE_NUMBER.test(text));
/** Leaves out the lines that hold only a page number, such as "Page 1 of 2", and the column of row numbers. A quantity and its unit get their own cells. */
export const tidyLines = (lines: Line[]): Line[] => withoutRowNumbers(withUnitsApart(withOneSign(withoutRates(withNamesApart(withUsualSigns(withRowsJoined(withLabelsOfLetters(withoutSpots(lines.filter(line => !isPageNumber(line)))))))))));

/**
 * Two names of columns can touch: "Customer Order RefVendor ID" above "10-3685 | 42350-7". The line below then has more cells, and
 * a capital letter in the middle of a word shows where the second name starts.
 */
const withNamesApart = (lines: Line[]): Line[] => lines.map((line, index) => {
  const below = lines[index + 1], missing = below && below.page === line.page ? below.segments.length - line.segments.length : 0;
  if (missing < 1 || missing > 2 || line.segments.length < 2 || /\d/.test(line.text)) return line;
  const joints = line.segments.flatMap(({ text }, at) => [...text.matchAll(/(?<=\p{L}\p{Ll})(?=\p{Lu}\p{Ll}*\b)/gu)].map(match => ({ at, start: match.index })));
  if (joints.length !== missing) return line;
  const segments = line.segments.flatMap((segment, at) => {
    const joint = joints.find(item => item.at === at);
    if (!joint) return [segment];
    const middle = segment.x0 + (segment.x1 - segment.x0) * joint.start / segment.text.length;
    return [{ ...segment, text: segment.text.slice(0, joint.start), x1: middle }, { ...segment, text: segment.text.slice(joint.start), x0: middle }];
  });
  return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
});

/** A cell or a line of dirt: ".", "|", "' ." or "~". A dash, a bracket and the sign of a currency can belong to an amount. */
const isDirt = (text: string): boolean => /^[\s.,|~_'"`´‘’“”…]+$/.test(text);
/**
 * OCR reads a dark spot between two cells as "oo" or ".", and the edge of the paper as "i" or "-". The label and its value then stand
 * beside each other again. A dash is the sign of an amount only near it. In a column of a ledger it can stand at the left edge of the column.
 */
function withoutSpots(lines: Line[]): Line[] {
  const edges = new Map<number, { left: number; right: number }>();
  for (const { fromImage, page, segments } of lines) if (fromImage) for (const { text, x0, x1 } of segments) if (/[\p{L}\p{N}](?:.*[\p{L}\p{N}]){2}/u.test(text)) {
    const edge = edges.get(page);
    edges.set(page, { left: Math.min(edge?.left ?? x0, x0), right: Math.max(edge?.right ?? x1, x1) });
  }
  const isFar = (segments: Line['segments'], at: number): boolean => {
    const { x0, x1 } = segments[at]!, wide = (item: Line['segments'][number] | undefined): number => item ? (item.x1 - item.x0) / Math.max(1, item.text.length) : 0;
    const [before, after] = [segments[at - 1], segments[at + 1]];
    return (!before || x0 - before.x1 > 8 * wide(before)) && (!after || after.x0 - x1 > 25 * wide(after));
  };
  /** A dash between a label and a number or a date. In front of an amount it can be the sign. */
  const isBetween = (segments: Line['segments'], at: number): boolean => at > 0 && at + 1 < segments.length && /\d/.test(segments[at + 1]!.text) && !amountsIn(segments[at + 1]!.text).some(({ money }) => money) && (['code', 'date'] as const).some(kind => labelIn(segments[at - 1]!.text, kind) !== null);
  // A dash behind each amount, or several in one column, are the signs of a refund.
  const dashes = new Map<number, number[]>(), sums = new Map<number, number>();
  for (const { fromImage, page, segments } of lines) if (fromImage) {
    const found = segments.filter(({ text }) => /^\s*[-–—_]\s*$/.test(text)).map(({ x0 }) => x0);
    if (found.length) dashes.set(page, [...dashes.get(page) ?? [], ...found]);
  }
  for (const { page, segments } of lines) if (dashes.has(page) && segments.some(({ text }) => amountsIn(text).some(({ money }) => money))) sums.set(page, (sums.get(page) ?? 0) + 1);
  const isColumn = ({ page, segments }: Line, at: number): boolean => { const all = dashes.get(page) ?? []; return all.length * 2 > (sums.get(page) ?? 0) || all.filter(x0 => Math.abs(x0 - segments[at]!.x0) < 12).length > 1; };
  return lines.flatMap(line => {
    if (!line.fromImage) return [line];
    const edge = edges.get(line.page);
    const isSpot = (at: number): boolean => { const { text, x0, x1 } = line.segments[at]!; return /^\s*[oO]{2,3}\s*$/.test(text) || isDirt(text) || (/^\s*[-–—_]\s*$/.test(text) && ((isFar(line.segments, at) && !isColumn(line, at)) || isBetween(line.segments, at))) || (edge !== undefined && /^\W*\p{L}?\W*$/u.test(text) && !/[()\p{Sc}]/u.test(text) && (x0 > edge.right || x1 < edge.left) && !(/[-–—_]/.test(text) && isColumn(line, at))); };
    const segments = line.segments.filter((_, at) => !isSpot(at));
    if (segments.length === line.segments.length) return [line];
    return segments.length ? [{ ...line, segments, text: segments.map(({ text }) => text).join('  ') }] : line.segments.every(({ text }) => isDirt(text)) ? [] : [line];
  });
}

const labelIsKnown = (text: string): boolean => (['party', 'money', 'date', 'code'] as const).some(kind => { const found = labelIn(text, kind); return found !== null && !/\p{L}/u.test(text.slice(0, found.start) + text.slice(found.end)); });
/** "Tota1: 45.00", "8ill From" and "Dve on:": OCR read letters of a label wrong. */
const withLabelsOfLetters = (lines: Line[]): Line[] => lines.map(line => {
  if (!line.fromImage) return line;
  const renamed: [string, string][] = [];
  const segments = line.segments.map(segment => {
    const head = /^[^:]*/.exec(segment.text)![0].trimEnd(), form = misreadLabel(head, /^\s*:/.test(segment.text.slice(head.length)) || /\s\.$/.test(head)), read = labelWithDigits(head) ?? (form && !labelIsKnown(head) ? form : null);
    if (read) renamed.push([read, head]);
    return read ? { ...segment, text: read + segment.text.slice(head.length) } : segment;
  });
  return renamed.length ? { ...line, segments, text: segments.map(({ text }) => text).join('  '), renamed: [...line.renamed ?? [], ...renamed] } : line;
});

/** The lines with their labels as they are printed. */
export const asPrinted = (lines: Line[]): Line[] => lines.map(line => {
  if (!line.renamed) return line;
  const segments = line.segments.map(segment => { const known = line.renamed!.find(([now]) => segment.text.startsWith(now)); return known ? { ...segment, text: known[1] + segment.text.slice(known[0].length) } : segment; });
  return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
});

/**
 * OCR reads the end of a row as a line of its own if the page is not straight: "2 | Copper pipe | 10.00" and then "20.00", or
 * "Subtotal" and then "35.00" far to the right of it. The amounts fill the empty columns of the row, and the value belongs to its label.
 */
function withRowsJoined(lines: Line[]): Line[] {
  let header: Header[] | null = null, page = 0;
  const out: Line[] = [];
  const over = (one: { x0: number; x1: number }, two: { x0: number; x1: number }, more = 0): boolean => one.x0 < two.x1 + more && one.x1 > two.x0 - more;
  const joined = (line: Line, cells: Line['segments']): Line => { const segments = [...line.segments, ...cells].sort((a, b) => a.x0 - b.x0); return { ...line, segments, text: segments.map(({ text }) => text).join('  ') }; };
  /** A row of items without a value in the columns of these cells. "10 ft" can be the end of a description, and it belongs to no row of sums. */
  const isRow = (line: Line | undefined, cells: Line['segments']): boolean => Boolean(line && header && line.fromImage && line.page === page && !tableHeader(line) && line.segments.length > 1 && /\d/.test(line.text) && !line.segments.some(({ text }) => /\p{L}:\s*\S/u.test(text) || labelIn(text, 'money'))
    && cells.every(cell => { const column = header!.find(item => over(item, cell, 6)); return column !== undefined && column.concept !== 'description' && line.segments.every(own => !over(own, cell) && !over(own, column)); }));
  /** A label without its value. Another label above the value would name it. */
  const isLabel = (line: Line | undefined, [cell, more]: Line['segments'], above: Line | undefined): boolean => {
    const last = line?.segments.at(-1);
    if (!cell || more || !line?.fromImage || line.page !== page || !last || last.x1 >= cell.x0 || /\d/.test(last.text.replace(/\d[\d.,]*\s?%/, ' '))) return false;
    const label = (['money', 'date', 'code'] as const).map(kind => labelIn(last.text, kind)).find(Boolean);
    return Boolean(label && !/[\p{L}\p{N}]/u.test(last.text.slice(0, label.start) + last.text.slice(label.end))) && !above?.segments.some(item => over(item, cell) && /\p{L}{2}/u.test(item.text) && !/\d/.test(item.text));
  };
  /** One amount, date or number alone on a line, or two amounts. */
  const isEnd = (line: Line | undefined): boolean => Boolean(line?.fromImage && line.page === page && line.segments.length < 3 && line.segments.every(({ text }) => /^[^\p{L}]*\d[\d.,]*[^\p{L}\d]*$/u.test(text) || (line.segments.length === 1 && (datesIn(text).length === 1 || /^\S*\d\S*$/.test(text) || amountsIn(text).some(({ money }) => money)))));
  let waiting: Line['segments'] | null = null;
  for (const [index, line] of lines.entries()) {
    const own = line.fromImage ? tableHeader(line) : null;
    if (own || line.page !== page) { header = own; page = line.page; out.push(line); continue; }
    if (waiting) { out.push(joined(line, waiting)); waiting = null; continue; }
    const last = out.at(-1), next = lines[index + 1], cells = line.segments;
    if (isEnd(line)) {
      const before = isRow(last, cells) || isLabel(last, cells, out.at(-2)), after = (isRow(next, cells) || isLabel(next, cells, last)) && !(before && isEnd(lines[index + 2]));
      if (before && !after) { out[out.length - 1] = joined(last!, cells); continue; }
      if (after && !before) { waiting = cells; continue; }
    }
    out.push(line);
  }
  return out;
}

/** A dark spot in a name looks like a period: "Month end close.and review". If at least three other lines have the name without it, the spot is dirt. */
function withUsualSigns(lines: Line[]): Line[] {
  // The letters and digits, with the marks between two digits: "1.5 in" and "15 in" are two names.
  const key = (text: string): string => text.toLowerCase().replace(/(?<=\d)[.,/](?=\d)/g, mark => ({ '.': 'p', ',': 'c' })[mark] ?? 's').replace(/[^\p{L}\p{N}]/gu, '');
  const isName = (text: string): boolean => text.length >= 8 && text.length <= 120 && /\p{L}{3}/u.test(text);
  const forms = new Map<string, Map<string, number>>();
  for (const { fromImage, segments } of lines) if (fromImage) for (const { text } of segments) if (isName(text)) {
    const own = forms.get(key(text)) ?? new Map<string, number>();
    forms.set(key(text), own.set(text, (own.get(text) ?? 0) + 1));
  }
  const usual = new Map<string, string>();
  for (const own of forms.values()) {
    if (own.size < 2) continue;
    const [[form, count]] = [...own].sort((a, b) => b[1] - a[1]) as [[string, number]];
    if (count >= 3) for (const [text, times] of own) if (times === 1 && text !== form && text.replace(/[.,;:'`´·\s]/g, '') === form.replace(/[.,;:'`´·\s]/g, '')) usual.set(text, form);
  }
  return !usual.size ? lines : lines.map(line => {
    if (!line.fromImage || !line.segments.some(({ text }) => usual.has(text))) return line;
    const segments = line.segments.map(segment => ({ ...segment, text: usual.get(segment.text) ?? segment.text }));
    return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
  });
}

/** OCR reads "VAT 6%" as "VAT €%". This is not an amount in euros. */
const withoutRates = (lines: Line[]): Line[] => lines.map(line => {
  if (!line.fromImage || !/\p{Sc}\s?%/u.test(line.text)) return line;
  const segments = line.segments.map(segment => ({ ...segment, text: segment.text.replace(/\p{Sc}(?=\s?%)/gu, '') }));
  return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
});

/** "6 ea" below the two columns "Qty" and "Unit" is two cells. The gap between them is narrow on a scan. */
function withUnitsApart(lines: Line[]): Line[] {
  let header: Header[] | null = null;
  let page = 0;
  return lines.map(line => {
    const own = line.fromImage ? tableHeader(line) : null;
    if (own || line.page !== page) { header = own; page = line.page; return line; }
    if (!header) return line;
    const at = line.segments.findIndex(({ text }) => /^\d[\d.,]*\s+(?:[^\p{L}\p{N}\s]\s+)?\p{L}{1,10}\.?$/u.test(text));
    const cell = line.segments[at];
    const over = cell ? header.filter(({ x0, x1 }) => x0 < cell.x1 && x1 > cell.x0) : [];
    if (!cell || over.length !== 2 || over[0]!.concept !== 'quantity') return line;
    const [count, unit] = [/^\S+/.exec(cell.text)![0], /\S+$/.exec(cell.text)![0]];
    const wide = (cell.x1 - cell.x0) / cell.text.length;
    const segments = [...line.segments.slice(0, at), { ...cell, text: count, x1: cell.x0 + count.length * wide }, { ...cell, text: unit, x0: cell.x1 - unit.length * wide }, ...line.segments.slice(at + 1)];
    return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
  });
}

const bare = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const plainAmount = (text: string): number | null => { const value = /^\W*\d[\d.,' ]*\W*$/.test(text) ? text.replace(/[^\d.,]/g, '') : ''; return value ? Number(/[.,]\d{2}$/.test(value) ? `${value.slice(0, -3).replace(/[.,]/g, '')}.${value.slice(-2)}` : value.replace(/[.,]/g, '')) : null; };
/**
 * OCR reads a few of many "€" signs as "¢", "¥" or "£". "¢" is always dirt there. The two others are signs of a currency, so the row must
 * prove that the amount is in the usual one: 2 x €165.00 is 330.00, and not "¥330.00".
 */
function withOneSign(lines: Line[]): Line[] {
  const counts = new Map<string, number>();
  for (const { text, fromImage } of lines) if (fromImage) for (const sign of text) if ('€£¥¢'.includes(sign)) counts.set(sign, (counts.get(sign) ?? 0) + 1);
  const [[main = '', most = 0] = [], ...others] = [...counts].sort((a, b) => b[1] - a[1]);
  if (!others.length || main === '¢' || most < 3) return lines;
  const few = others.filter(([sign, count]) => sign === '¢' && main === '€' ? count * 3 <= most : sign !== '¢' && count * 8 <= most).map(([sign]) => sign);
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.006;
  return !few.length ? lines : lines.map(line => {
    if (!line.fromImage || !few.some(sign => line.text.includes(sign))) return line;
    const values = line.segments.map(({ text }) => plainAmount(text));
    const proven = (at: number): boolean => values.some((x, one) => one !== at && x !== null && line.segments[one]!.text.includes(main) && values.some((y, two) => two !== at && two !== one && y !== null && (near(x * y, values[at]!) || near(values[at]! * y, x))));
    const segments = line.segments.map((segment, at) => {
      const signs = few.filter(sign => segment.text.includes(sign) && (sign === '¢' || (values[at] !== null && proven(at))));
      return signs.length ? { ...segment, text: signs.reduce((text, sign) => text.replaceAll(sign, main), segment.text) } : segment;
    });
    // A sign alone in front of an amount with the usual sign is dirt.
    const clean = segments.filter(({ text }, at) => !(few.includes(text.trim()) && segments[at + 1]?.text.startsWith(main) && plainAmount(segments[at + 1]!.text) !== null));
    return { ...line, segments: clean, text: clean.map(({ text }) => text).join('  ') };
  });
}

/** How many lines a name in a narrow column can have. */
const NAME_LINES = 3;

/** The person or the office that stands behind the name of a company. */
export const CONTACT = /[\s,;]+(?:(?:c\/o|care\s+of|attn|attention|att|fao)\b[\s.:].*|(?:[-–]\s*)?(?:(?:accounts?\s+payable|a\/p)(?:\s+(?:dept\.?|department|team|office|division))?|(?:purchasing|procurement)\s+(?:dept\.?|department|team|office|division)|(?:dept\.?|department|suite|ste\.?)\s*#?\s*\d+\w?)\W*)$/isu;
/**
 * "Ferris Logistics Inc c/o Dana Wells" is the name of a company and of the person who gets the letter, and "Lakeview Schools
 * Accounts Payable Dept." is a company and its office. The field takes the company.
 */
export function withoutContacts(schema: TableSchema, raw: RawRecord, lines: Line[] = []): RawRecord {
  const parties = schema.columns.filter(column => column.type === 'string' && conceptOf([column.name, ...(column.aliases ?? [])], 'party')).map(({ name }) => name);
  // "M/s" in its own line above the name is a label, as "To" is.
  const own = (value: string): string => { const name = value.replace(/^\W*(?:M\s?\/\s?s|Messrs)\b[\s.:,]*/i, ''); return name && name !== value && !lines.some(line => line.segments.some(({ text }) => text.includes(value))) ? name : value; };
  if (!parties.some(name => raw.fields[name]?.some(({ value }) => value && (CONTACT.test(value) || own(value) !== value)))) return raw;
  return { ...raw, fields: Object.fromEntries(Object.entries(raw.fields).map(([name, items]) => [name, parties.includes(name) ? items.map(item => item.value ? { ...item, value: own(item.value).replace(CONTACT, '') || item.value } : item) : items])) };
}

/** The names without the words that have a digit: "Labour, 2 technicians" is "labourtechnicians". */
const wordsOnly = (text: string): string => bare(text.split(/\s+/).filter(word => !/\d/.test(word)).join(' '));

/** The header of a table with a column for the day of the work in front of the names: "Service Date, Description, Rate". The two columns can touch. */
const hasDayColumn = (line: Line): boolean => {
  const day = line.segments.find(({ text }) => /^\W*(?:\p{L}+\s+)?(?:date|day|datum|fecha)(?:\s+of\s+\p{L}+)?\W*$/iu.test(text));
  return Boolean(day && tableHeader(line)?.some(({ concept, x0 }) => concept === 'description' && x0 > day.x0));
};

/**
 * Gives the names of line items their printed commas, hyphens and numbers. A model can write "2 in. box" for the printed "2 in, box", because
 * that is the usual form, or "Labour, technicians" for "Labour, 2 technicians". The lines show what is printed.
 */
export function withPrintedNames(schema: TableSchema, raw: RawRecord, lines: Line[]): RawRecord {
  const names = (schema.children ?? []).flatMap(child => child.columns.filter(column => column.type === 'string' && conceptOf([column.name, ...(column.aliases ?? [])], 'cell') === 'description').flatMap(column => (raw.children[child.name] ?? []).flatMap(row => row.cells[column.name] ? [{ row, name: column.name }] : [])));
  if (!names.length) return raw;
  const dated = lines.some(hasDayColumn);
  const printed = new Map<string, string>();
  // Null if two printed names differ in their numbers only.
  const numbered = new Map<string, string | null>();
  const show = (text: string): void => {
    printed.set(bare(text), text);
    if (!/\d/.test(text) || !/\p{L}{3}/u.test(text)) return;
    const key = wordsOnly(text), known = numbered.get(key);
    numbered.set(key, known === undefined || (known !== null && bare(known) === bare(text)) ? text : null);
  };
  // "Oak flooring, 22 sq" above "ft box" is complete in most answers for its rows, and one answer can stop at the end of the line.
  const given = new Set(names.map(({ row, name }) => bare(row.cells[name]!)));
  const completed = new Map<string, string | null>();
  lines.forEach((line, index) => {
    for (const segment of line.segments) {
      let text = segment.text, complete: string | null = null;
      show(text);
      for (const below of lines.slice(index + 1, index + NAME_LINES)) {
        const next = below.page === line.page ? below.segments.find(({ x0 }) => Math.abs(x0 - segment.x0) < 15) : undefined;
        if (!next) break;
        // A line with signs only is dirt.
        if (!bare(next.text)) continue;
        text += ` ${next.text}`;
        show(text);
        if (given.has(bare(text))) complete = text;
      }
      const start = bare(segment.text), known = completed.get(start), next = lines[index + 1];
      // OCR can misread the second line. A line with one cell is not the next item.
      const unsure = !complete && next?.page === line.page && next.segments.length === 1 && Math.abs(next.segments[0]!.x0 - segment.x0) < 15;
      if (given.has(start) && !unsure) completed.set(start, known === undefined || (known !== null && complete !== null && bare(known) === bare(complete)) ? complete : null);
    }
  });
  const cells = new Map<object, Record<string, string | null>>();
  for (const { row, name } of names) {
    let value = row.cells[name]!;
    const day = dated ? datesIn(value).find(({ start }) => start === 0) : undefined;
    const rest = day ? value.slice(day.text.length).trim() : '';
    if (/\p{L}{2}/u.test(rest)) cells.set(row, { ...(cells.get(row) ?? row.cells), [name]: value = rest });
    const whole = completed.get(bare(value));
    if (whole) cells.set(row, { ...(cells.get(row) ?? row.cells), [name]: value = whole.toLowerCase().startsWith(value.toLowerCase()) ? value + whole.slice(value.length) : whole });
    const own = printed.get(bare(value));
    if (!own) {
      // The answer "Oak flooring, 22 sq ft" stops inside a printed name, and all printed names that start like it are "Oak flooring, 22 sq ft box".
      const start = bare(value), longer = start.length > 5 ? [...printed.keys()].filter(key => key.startsWith(start)) : [];
      const shortest = longer.reduce((best: string | undefined, key) => best === undefined || key.length < best.length ? key : best, undefined);
      const full = shortest !== undefined && given.has(shortest) && longer.every(key => key.startsWith(shortest)) ? printed.get(shortest)! : null;
      if (full?.toLowerCase().startsWith(`${value.toLowerCase()} `)) { cells.set(row, { ...(cells.get(row) ?? row.cells), [name]: value + full.slice(value.length) }); continue; }
      const complete = /\d/.test(value) ? null : numbered.get(bare(value));
      // The number stands inside the name. In front of it or behind it, it can be the quantity.
      const words = complete?.split(/\s+/) ?? [];
      if (complete && !/\d/.test(words[0]!) && !/\d/.test(words.at(-1)!)) cells.set(row, { ...(cells.get(row) ?? row.cells), [name]: complete });
      continue;
    }
    if (!/[.;](?=\s|$)|[–—]|\p{L}[.,;:'`][\p{L}\d]|^[.,;:'`]/u.test(value)) continue;
    // The place of a sign is the number of letters and digits in front of it, because OCR can lose a space.
    const placesOf = (sign: RegExp): Set<number> => new Set([...own.matchAll(sign)].map(({ index }) => bare(own.slice(0, index)).length));
    const [commas, hyphens, spaces] = [placesOf(/,/g), placesOf(/-/g), placesOf(/(?<![.,;:'`])\s/g)];
    const text = value.replace(/[.;](?=\s)/g, (sign, at: number) => commas.has(bare(value.slice(0, at)).length) ? ',' : sign)
      // The model writes "0–100 psi" for the printed "0-100 psi".
      .replace(/[–—]/g, (sign, at: number) => hyphens.has(bare(value.slice(0, at)).length) ? '-' : sign)
      // The model and OCR can both read a spot between two words as a period.
      .replace(/(?<=\p{L})[.,;:'`](?=[\p{L}\d])/gu, (sign, at: number) => spaces.has(bare(value.slice(0, at)).length) ? ' ' : sign)
      // Dirt behind a name can look like a period.
      .replace(/(?<=\p{L}{3})\.\s*$/u, sign => /\.\s*$/.test(own) ? sign : '');
    cells.set(row, { ...(cells.get(row) ?? row.cells), [name]: text });
  }
  return cells.size ? { ...raw, children: Object.fromEntries(Object.entries(raw.children).map(([name, rows]) => [name, rows.map(row => cells.has(row) ? { ...row, cells: cells.get(row)! } : row)])) } : raw;
}

const ROW_NUMBER = /^\W*(?:#|(?:line|row|item|pos|position|seq|s|sl|sr|ln|lfd)?[\s.]*(?:#|no|nr|num|number)|line|ln|pos|position|seq|row)?\W*$/i;

/**
 * Takes the column of row numbers out of a table: "# | Description | Qty | Price" above "1 | Coffee | 2 | 4.50".
 * Its header names no value, and its numbers are not quantities.
 */
function withoutRowNumbers(lines: Line[]): Line[] {
  let edge: number | null = null; // where the column after the row numbers starts
  let page = 0;
  return lines.map(line => {
    const [first, second] = line.segments;
    if (!first || !second) return line;
    const rest: Line = { ...line, segments: line.segments.slice(1) };
    if (line.segments.length > 2 && first.text.length <= 12 && ROW_NUMBER.test(first.text) && tableHeader(rest)) {
      [edge, page] = [second.x0, line.page];
      return rest;
    }
    if (tableHeader(line)) edge = null;
    // OCR can read "1" as "al" or "7" as "T", so the place of the cell counts and not its text.
    // "VAT" and "S&H" below the table are labels.
    return edge !== null && line.page === page && first.x1 < edge && first.text.length <= 4 && !/\p{L}{3}/u.test(first.text) && !labelIn(first.text, 'money') && second.x0 > first.x1 && Math.abs(second.x0 - edge) <= Math.abs(second.x0 - first.x0) ? rest : line;
  });
}
