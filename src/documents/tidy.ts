// Prepares the lines and the answers of a record for the checks. The model and the sources keep the printed lines.
import { CURRENCIES, amountsIn, conceptOf, datesIn, isSummary, labelIn, type Header } from './labels.js';
import { labelWithDigits, joinedLabel, misreadLabel } from './label-names.js';
import { isLater, tableHeader } from './table-header.js';
import type { TableSchema } from '../types.js';
import type { Line } from './pages.js';
import type { RawRecord } from './verify.js';

const PAGE_NUMBER = /^\W*page\W*\d+\s*(?:of|\/)\s*\d+\W*$|^\W*\d{1,3}\s+of\s+\d{1,3}\W*$/i;
/** "1 of 3" as OCR reads it: "lof3", "20f3", "1 0f 3". */
const MISREAD_PAGE_NUMBER = /^\W*(?:page\W*)?[\dlI|]{1,3}\s*[o0]\s?f\s*[\dlI|]{1,3}\W*$/i;
const isPageNumber = ({ text, fromImage }: Line): boolean => PAGE_NUMBER.test(text) || Boolean(fromImage && MISREAD_PAGE_NUMBER.test(text));
/**
 * "ET Material hoist with remote" in a table with row numbers: OCR joined a misread number with the name. The width of the letters in the other
 * rows shows that the name starts at its own column, and that the short word stands in the column of the numbers.
 */
function nameBehindNumber(line: Line, edge: number, lines: Line[]): Line | null {
  const [first] = line.segments, parts = /^\W*[\p{L}\p{N}]{1,2}\W*\s+(\p{L}.*)$/u.exec(first!.text);
  if (!line.fromImage || !parts || line.segments.length < 3) return null;
  const widths = lines.filter(row => row.page === line.page).flatMap(({ segments }) => segments.filter(({ text, x0 }) => text.length > 8 && Math.abs(x0 - edge) < 20).map(({ text, x0, x1 }) => (x1 - x0) / text.length)).sort((a, b) => a - b);
  const wide = widths[Math.floor(widths.length / 2)], start = wide === undefined ? 0 : first!.x1 - parts[1]!.length * wide;
  if (widths.length < 2 || first!.x0 > edge - 2 * wide! || Math.abs(start - edge) > 2.5 * wide!) return null;
  const segments = [{ ...first!, text: parts[1]!, x0: start }, ...line.segments.slice(1)];
  return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
}

/**
 * "20 Roof ladder", "Ta Roof ladder", "22 | Trestle set": the numbers of the other rows count up, so the short word stands in the place of the 21.
 * The row numbers must fit for three rows and for more than half of the page.
 */
function withoutMisreadNumbers(lines: Line[]): Line[] {
  const changed = new Map<Line, Line>();
  for (const page of new Set(lines.filter(({ fromImage }) => fromImage).map(line => line.page))) {
    const rows = lines.filter(line => line.page === page && line.segments.length > 2 && !tableHeader(line));
    const shifts = rows.map(({ segments: [first] }, at) => { const own = /^\W*(\d{1,3})(?=\W*$|\s+\p{L})/u.exec(first!.text)?.[1]; return own === undefined ? null : Number(own) - at; });
    const shift = shifts.find(value => value !== null && shifts.filter(other => other === value).length > Math.max(2, rows.length / 2));
    if (shift === undefined) continue;
    const [start, end] = [shifts.indexOf(shift), shifts.lastIndexOf(shift)];
    rows.forEach((row, at) => {
      const [first, ...rest] = row.segments, name = /^\W*[\p{L}\p{N}]{1,2}\s+(\p{L}{3}.*)$/u.exec(first!.text)?.[1];
      if (at <= start || at >= end || shifts[at] === shift || !name) return;
      const segments = [{ ...first!, text: name, x0: first!.x1 - (first!.x1 - first!.x0) * name.length / first!.text.length }, ...rest];
      changed.set(row, { ...row, segments, text: segments.map(({ text }) => text).join('  ') });
    });
  }
  return changed.size ? lines.map(line => changed.get(line) ?? line) : lines;
}

/**
 * "Beaconflint | Gauge | Lab" in large letters: the spaces of a large font are as wide as the space between two cells of the text. Cells of
 * letters with the same large width are one name if the space between them is a space of their own font.
 */
function withLargeWordsJoined(lines: Line[]): Line[] {
  const widthOf = ({ text, x0, x1 }: Line['segments'][number]): number => (x1 - x0) / Math.max(1, text.length);
  const all = lines.filter(({ fromImage }) => fromImage).flatMap(({ segments }) => segments.filter(({ text }) => text.length > 5).map(widthOf)).sort((a, b) => a - b), usual = all[Math.floor(all.length / 2)];
  if (usual === undefined) return lines;
  // A large name stands above the table. The column names have large letters too, and they are never one name.
  const tables = new Set<number>();
  return lines.map(line => {
    if (line.segments.length > 2 && tableHeader(line)) tables.add(line.page);
    if (!line.fromImage || line.segments.length < 2 || tables.has(line.page)) return line;
    const segments = line.segments.reduce<Line['segments']>((out, cell) => {
      const last = out.at(-1), a = last && widthOf(last), b = widthOf(cell);
      const isOne = last && a && !/\d/.test(last.text + cell.text) && ![last, cell].some(({ text }) => isPanelLabel(text) || labelIn(text, 'money')) && [last, cell].every(({ text }) => /\p{L}{3}/u.test(text)) && Math.min(a, b) > 1.5 * usual && Math.max(a, b) < 1.35 * Math.min(a, b) && cell.x0 - last.x1 < 1.7 * Math.min(a, b);
      return isOne ? [...out.slice(0, -1), { ...last, text: `${last.text} ${cell.text}`, x1: cell.x1 }] : [...out, cell];
    }, []);
    return segments.length < line.segments.length ? { ...line, segments, text: segments.map(({ text }) => text).join('  ') } : line;
  });
}

/** Leaves out the lines that hold only a page number, such as "Page 1 of 2", and the column of row numbers. A quantity and its unit get their own cells. */
export const tidyLines = (lines: Line[]): Line[] => withBoxes(withValuesApart(withoutRowNumbers(withNamesOfItemsApart(withAmountsApart(withUnitsApart(withHeadersApart(withOneSign(withoutRates(withNamesApart(withSumsApart(withUsualSigns(withRowsJoined(withLabelsOfLetters(withSeparators(withoutSpots(withLettersOfSigns(withColons(withPanelApart(withRightPanelApart(withoutMisreadNumbers(withLargeWordsJoined(lines.filter(line => line.segments.length && !isPageNumber(line))))))))))))))))))))))));

/**
 * A narrow panel at the left of the table, such as "Issued", "May 19, 2026", "Pay by", "June 2, 2026", stands on the same lines as the rows of
 * items and the sums. Its cells get their own lines in front of the table, so that each label stands above its value. A panel is a column of cells
 * that end before the first column of the table starts, with at least two complete labels, or one if labels and values take turns, and without a name in the header.
 */
function withPanelApart(lines: Line[]): Line[] {
  const out: Line[] = [];
  let withTable: number | undefined;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    // The first cell of the header can belong to the panel: "PLS.2026.088 | What we did | Units | Each | Amount".
    const names = line.segments.length < 3 || line.page === withTable ? [] : tableHeader(line) ? line.segments : line.segments.length > 3 && tableHeader({ ...line, segments: line.segments.slice(1) }) ? line.segments.slice(1) : [];
    if (!names.length) { out.push(line); continue; }
    withTable = line.page;
    const wide = line.segments.reduce((sum, { x0, x1 }) => sum + x1 - x0, 0) / Math.max(1, line.segments.reduce((sum, { text }) => sum + text.length, 0));
    const edge = names[0]!.x0 - wide;
    const after = lines.slice(index).findIndex(other => other.page !== line.page), rows = lines.slice(index, after < 0 ? lines.length : index + after)
      .map(row => row.fromImage && row.segments.some(({ text, x1 }) => x1 < edge && !/[\p{L}\p{N}]/u.test(text)) ? { ...row, segments: row.segments.filter(({ text, x1 }) => x1 >= edge || /[\p{L}\p{N}]/u.test(text)) } : row);
    const [cell] = rows.flatMap(({ segments }) => segments.filter(({ x1 }) => x1 < edge));
    const inPanel = ({ x0, x1 }: Line['segments'][number]): boolean => cell !== undefined && x1 < edge && Math.abs(x0 - cell.x0) < 2 * wide;
    const panel = rows.flatMap(row => row.segments.filter(inPanel).map(segment => ({ ...row, segments: [segment], text: segment.text })));
    const known = panel.filter(({ text }, at) => !/\d/.test(text) && isPanelLabel(text) && panel[at + 1] && !isPanelLabel(panel[at + 1]!.text));
    const inTurn = panel.length > 3 && panel.length % 2 === 0 && known.length > 0 && panel.every(({ text }, at) => at % 2 === 0 ? !/\d/.test(text) : !isPanelLabel(text));
    if ((known.length < 2 && !inTurn) || rows.some(({ segments }) => segments.some(segment => segment.x1 < edge && !inPanel(segment)))) { out.push(line); continue; }
    out.push(...panel, ...rows.flatMap(row => { const segments = row.segments.filter(segment => !inPanel(segment)); return !segments.length ? [] : segments.length === row.segments.length ? [row] : [{ ...row, segments, text: segments.map(({ text }) => text).join('  ') }]; }));
    index += rows.length - 1;
  }
  return out;
}

/**
 * The same panel at the right of the table: "Issue date", "23-Sep-2025", "PO supplied", "7230-74" behind the amounts of the items. It can start above the
 * table, on the same height as the address of the customer. All of its cells get their own lines in front of the table.
 */
function withRightPanelApart(lines: Line[]): Line[] {
  const at = lines.findIndex(line => line.segments.length > 2 && tableHeader(line));
  if (at < 0) return lines;
  const { page, segments: names } = lines[at]!, last = names.at(-1)!;
  const isRow = (line: Line, index: number): boolean => index > at && line.page === page;
  const wide = names.reduce((sum, { x0, x1 }) => sum + x1 - x0, 0) / Math.max(1, names.reduce((sum, { text }) => sum + text.length, 0));
  // The amounts can be wider than the name of their column.
  const edge = Math.max(last.x1, ...lines.filter(isRow).flatMap(({ segments }) => segments.filter(cell => cell.x0 < last.x1 && cell.x1 > last.x0 && amountsIn(cell.text).length > 0).map(({ x1 }) => x1))) + wide;
  const [cell] = lines.filter(isRow).flatMap(({ segments }) => segments.filter(({ x0 }) => x0 > edge));
  if (!cell) return lines;
  const inPanel = (line: Line, { x0 }: Line['segments'][number]): boolean => line.page === page && x0 > edge && Math.abs(x0 - cell.x0) < 2 * wide;
  if (lines.some((line, index) => isRow(line, index) && line.segments.some(segment => segment.x0 > edge && !inPanel(line, segment)))) return lines;
  const panel = lines.flatMap(line => line.segments.filter(segment => inPanel(line, segment)).map(segment => ({ ...line, segments: [segment], text: segment.text })));
  // Each label stands above its value, and nothing else is in the panel.
  const labels = panel.filter(({ text }, index) => index % 2 === 0 && !/\d/.test(text) && panel[index + 1] !== undefined);
  if (labels.length < 2 || labels.length * 2 !== panel.length || labels.filter(({ text }) => isPanelLabel(text)).length < 2 || panel.some(({ text }, index) => index % 2 === 1 && isPanelLabel(text))) return lines;
  const rest = lines.flatMap((line, index) => { const segments = line.segments.filter(segment => !inPanel(line, segment)); return !segments.length ? [] : [{ index, line: segments.length === line.segments.length ? line : { ...line, segments, text: segments.map(({ text }) => text).join('  ') } }]; });
  return [...rest.filter(({ index }) => index < at).map(({ line }) => line), ...panel, ...rest.filter(({ index }) => index >= at).map(({ line }) => line)];
}

/** ": NET 20 DAYS" above "1 5727-22" and "© 41625-T": OCR read the colon in front of a value as another sign. The other values of the column show it. */
function withColons(lines: Line[]): Line[] {
  const COLON = /^:\s+\S/, MISREAD = /^\s*[1©¢®|!.;]\s+(?=\S*\d)/;
  if (!lines.some(({ fromImage, segments }) => fromImage && segments.some(({ text }) => COLON.test(text)))) return lines;
  return lines.map((line, index) => {
    if (!line.fromImage || !line.segments.some(({ text }) => MISREAD.test(text))) return line;
    const near = lines.slice(Math.max(0, index - 6), index + 7).filter(other => other !== line && other.page === line.page);
    const segments = line.segments.map((cell, at) => {
      if (!at || !MISREAD.test(cell.text)) return cell;
      const inColumn = (rows: Line[], pattern: RegExp): number => rows.flatMap(other => other.segments.filter(({ text, x0 }) => Math.abs(x0 - cell.x0) < 8 && pattern.test(text))).length;
      return inColumn(near, COLON) > 1 && inColumn([lines[index - 1], lines[index + 1]].filter(other => other?.page === line.page) as Line[], /^(?:[^\p{L}\p{N}]|1)\s+\S/u) ? { ...cell, text: cell.text.replace(MISREAD, ': ') } : cell;
    });
    return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
  });
}

/**
 * "fis Price each" above "10 | 73.75": OCR lost the name of the first column and joined it with the next name. Two numbers in each of the
 * rows below show that there are two columns. The misread word stays, and it names no value.
 */
const withHeadersApart = (lines: Line[]): Line[] => lines.map((line, index) => {
  if (!line.fromImage || line.segments.length < 4 || /\d/.test(line.text) || !tableHeader(line)) return line;
  const segments = line.segments.flatMap(segment => {
    const { text, x0, x1 } = segment, words = /^(\S{2,5})\s+(\p{L}\S*(?:\s+\S+)?)$/u.exec(text);
    if (!words || labelIn(words[1]!, 'cell') || !NUMBERS.has(labelIn(words[2]!, 'cell')?.concept ?? '') || labelIn(words[2]!, 'cell')!.start > 0) return [segment];
    const middle = x0 + (x1 - x0) * (words[1]!.length + 0.5) / text.length;
    const below = lines.slice(index + 1, index + 12).filter(row => row.page === line.page && row.segments.length >= line.segments.length)
      .map(row => row.segments.filter(cell => cell.x0 < x1 && cell.x1 > x0));
    const isTwo = (cells: Line['segments']): boolean => cells.length === 2 && cells.every(cell => /^\W*\d[\d.,'’]*\W*$/.test(cell.text)) && cells[0]!.x1 < middle && cells[1]!.x1 > middle;
    return below.length > 0 && below.every(isTwo) ? [{ ...segment, text: words[1]!, x1: middle }, { ...segment, text: words[2]!, x0: middle }] : [segment];
  });
  return segments.length > line.segments.length ? { ...line, segments, text: segments.map(({ text }) => text).join('  ') } : line;
});

/** "Qty Backord" in one cell below "Ship": the word above stands over the first name only, "Ship Qty". Returns null if the line has no such cell. */
function headedByWord(line: Line, above: Line | undefined): Line | null {
  if (!line.fromImage || above?.page !== line.page || line.segments.length < 3 || /\d/.test(line.text + above.text)) return null;
  const segments = line.segments.flatMap(segment => {
    const { text, x0, x1 } = segment, words = /^(q'?ty\.?|quantity|units)\s+(\S.*)$/i.exec(text);
    if (!words || !isLater(words[2]!)) return [segment];
    const middle = x0 + (x1 - x0) * (words[1]!.length + 0.5) / text.length;
    const over = above.segments.filter(cell => cell.x0 < x1 && cell.x1 > x0);
    return over.length === 1 && /^\W*(?:ship(?:ped)?|del(?:ivered)?|supplied|billed|order(?:ed)?)\W*$/i.test(over[0]!.text) && over[0]!.x1 < middle + (x1 - x0) / text.length ? [{ ...segment, text: words[1]!, x1: middle }, { ...segment, text: words[2]!, x0: middle }] : [segment];
  });
  return segments.length > line.segments.length ? { ...line, segments, text: segments.map(({ text }) => text).join('  ') } : null;
}

/**
 * Two names of columns can touch: "Customer Order RefVendor ID" above "10-3685 | 42350-7". The line below then has more cells, and
 * a capital letter in the middle of a word shows where the second name starts.
 */
const withNamesApart = (lines: Line[]): Line[] => lines.map((line, index) => {
  const below = lines[index + 1], missing = below && below.page === line.page ? below.segments.length - line.segments.length : 0;
  const headed = headedByWord(line, lines[index - 1]);
  if (headed) return headed;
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

/** The labels that stand in one cell, "Total (incl. tax) Deposit received Balance", or null if there is no such number of them. */
function labelsIn(text: string, count: number, isLabel: (text: string) => boolean): string[] | null {
  if (count === 1) return isLabel(text) ? [text] : null;
  const words = text.trim().split(/\s+/);
  if (words.length > 14) return null;
  for (let to = words.length - count + 1; to > 0; to--) {
    const name = words.slice(0, to).join(' '), rest = isLabel(name) ? labelsIn(words.slice(to).join(' '), count - 1, isLabel) : null;
    if (rest) return [name, ...rest];
  }
  return null;
}
const isSumLabel = (printed: string, kind: 'money' | 'code' | 'date' = 'money'): boolean => { const text = printed.replace(/^\W*(?:less|add|plus)\s*:\s*/i, ''), found = labelIn(text, kind); return found !== null && !/\p{L}/u.test(text.slice(0, found.start) + text.slice(found.end)); };
const isFormLabel = (text: string): boolean => (['code', 'date', 'money'] as const).some(kind => isSumLabel(text, kind));
/** "372659 €" is "3 726,59 €" if the page shows this amount too. OCR loses a comma and a narrow space in small print. */
function withSeparators(lines: Line[]): Line[] {
  const WHOLE = /^\W*\d{5,9}\W*$/, isMoney = (text: string): boolean => /\p{Sc}/u.test(text) || /^\W*[A-Z]{3}\s|\s[A-Z]{3}\W*$/.test(text), digits = (text: string): string => text.replace(/\D/g, '');
  const isLost = (text: string): boolean => isMoney(text) && WHOLE.test(text.replace(/[A-Z]{3}/, ''));
  // "EUR 5.67545" is "EUR 5.675,45": the other amounts have a comma in front of their cents.
  const HALF = /(?<![\d.,])([1-9]\d{0,2})([.,])(\d{3})(\d{2})(?![\d.,])/, isHalf = (text: string): boolean => isMoney(text) && HALF.test(text) && !/%|\p{L}{4}/u.test(text);
  const ends = (sign: string): number => lines.reduce((count, { segments }) => count + segments.filter(({ text }) => amountsIn(text).some(({ number }) => number.at(-3) === sign)).length, 0);
  if (lines.some(({ fromImage, segments }) => fromImage && segments.some(({ text }) => isHalf(text) && ends(HALF.exec(text)![2] === '.' ? ',' : '.') > 2 * ends(HALF.exec(text)![2]!)))) return withSeparators(lines.map(line => {
    if (!line.fromImage || !line.segments.some(({ text }) => isHalf(text))) return line;
    const segments = line.segments.map(segment => isHalf(segment.text) ? { ...segment, text: segment.text.replace(HALF, (_, first: string, sign: string, more: string, cents: string) => `${first}${sign}${more}${sign === '.' ? ',' : '.'}${cents}`) } : segment);
    return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
  }));
  if (!lines.some(({ fromImage, segments }) => fromImage && segments.some(({ text }) => isLost(text)))) return lines;
  const printed = new Map(lines.flatMap(({ segments }) => segments.flatMap(({ text }) => amountsIn(text).filter(({ number }) => /\d[.,]\d{2}$/.test(number)).map(({ number }) => [digits(number), number] as const))));
  return lines.map(line => {
    if (!line.fromImage || !line.segments.some(({ text }) => isLost(text) && printed.has(digits(text)))) return line;
    const segments = line.segments.map(segment => isLost(segment.text) && printed.has(digits(segment.text)) ? { ...segment, text: segment.text.replace(/\d{5,9}/, printed.get(digits(segment.text))!) } : segment);
    return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
  });
}
/** The labels above a row of sums stand close together on a scan: "Total excl. VAT VAT 10% | Balance" above three amounts, and "Date | Invoice Number Customer PO #" above three values of a form. */
const withSumsApart = (lines: Line[]): Line[] => lines.map((line, index) => {
  const below = lines[index + 1], missing = line.fromImage && below?.page === line.page ? below.segments.length - line.segments.length : 0;
  if (missing < 1 || missing > 3 || line.segments.length > 8 || line.text.length > 160) return line;
  const areSums = below!.segments.every(({ text }) => /^\s*[\d\p{Sc}(-]/u.test(text) && amountsIn(text).some(({ money }) => money)), isLabel = areSums ? isSumLabel : isFormLabel;
  if (!areSums && (/\d/.test(line.text) || line.segments.length < 2 || tableHeader(line) || !line.segments.some(({ text }) => isFormLabel(text)) || below!.segments.some(({ text }) => !/\d/.test(text) && isFormLabel(text)) || below!.segments.filter(({ text }) => /\d/.test(text)).length * 2 <= below!.segments.length)) return line;
  // A joined cell stands above as many amounts as it has labels. The place of a label inside the cell is only known from its amount.
  let at = 0;
  const segments: Line['segments'] = [];
  for (const cell of line.segments) {
    const own = below!.segments.filter(({ x0, x1 }) => x0 < cell.x1 && x1 > cell.x0), names = own.length > 1 ? labelsIn(cell.text, own.length, text => isLabel(text)) : [cell.text];
    if (!own.length || !names || own[0] !== below!.segments[at]) return line;
    at += own.length;
    segments.push(...(own.length > 1 ? names.map((text, part) => ({ ...cell, text, x0: own[part]!.x0, x1: own[part]!.x1 })) : [cell]));
  }
  return at === below!.segments.length ? { ...line, segments, text: segments.map(({ text }) => text).join('  ') } : line;
});

/** A cell or a line of dirt: ".", "|", "' ." or "~". A dash, a bracket and the sign of a currency can belong to an amount. */
const isDirt = (text: string): boolean => /^[\s.,|~_'"`´‘’“”…]+$/.test(text);
/** A spot behind the names of the columns, "Quantity | Description | Price | Amount | 1": a name of a column has letters. */
function withoutLoneDigit(segments: Line['segments'], line: Line): Line['segments'] {
  const words = segments.filter(({ text }) => !/^\W*\d\W*$/.test(text));
  return segments.length > 4 && words.length === segments.length - 1 && !words.some(({ text }) => /\d/.test(text)) && tableHeader({ ...line, segments: words, text: words.map(({ text }) => text).join('  ') }) ? words : segments;
}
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
    const segments = withoutLoneDigit(line.segments.filter((_, at) => !isSpot(at)), line);
    if (segments.length === line.segments.length) return [line];
    return segments.length ? [{ ...line, segments, text: segments.map(({ text }) => text).join('  ') }] : line.segments.every(({ text }) => isDirt(text)) ? [] : [line];
  });
}

/** "Payment within 30 days R/389" below the labels "Terms" and "Our Ref": a narrow gap on a scan. The last word starts below the second label, and it is a number. */
const withValuesApart = (lines: Line[]): Line[] => lines.map((line, index) => {
  const labels = lines[index - 1];
  if (!line.fromImage || labels?.page !== line.page || labels.segments.length <= line.segments.length || /\d/.test(labels.text) || labels.segments.filter(({ text }) => isFormLabel(text)).length < 2 || tableHeader(labels)) return line;
  const segments = line.segments.flatMap(cell => {
    const over = labels.segments.filter(({ x0, x1 }) => x0 < cell.x1 && x1 > cell.x0), [, second] = over;
    // "14 days from invoice date 14.05.2026" below "Terms | Issued on".
    const date = datesIn(cell.text).at(-1), day = date && date.start > 0 && date.end === cell.text.length && /\p{L}{2}\s+$/u.test(cell.text.slice(0, date.start));
    const [, front, code] = day ? ['', cell.text.slice(0, date.start).trimEnd(), date.text] : /^(.*\S)\s+(\p{L}{1,4}[/-]?\d[\w/-]*|\d{5,}|\d+[/-]\d{3,})$/u.exec(cell.text) ?? /^(.*\d{4})(\p{Lu}{1,4}[/-]\d+)$/u.exec(cell.text) ?? [];
    if (over.length !== 2 || !front || !code || !isSumLabel(second!.text, day ? 'date' : 'code') || line.segments.some(other => other !== cell && other.x0 < second!.x1 && other.x1 > second!.x0)) return [cell];
    const wide = (cell.x1 - cell.x0) / cell.text.length, start = cell.x1 - code.length * wide;
    return start > second!.x0 - 3 * wide && start > over[0]!.x1 ? [{ ...cell, text: front, x1: cell.x0 + front.length * wide }, { ...cell, text: code, x0: start }] : [cell];
  });
  return segments.length > line.segments.length ? { ...line, segments, text: segments.map(({ text }) => text).join('  ') } : line;
});

const KINDS = ['party', 'money', 'date', 'code'] as const;
/** Names of boxes on a form that no field needs. */
export const OTHER_BOX = /^\W*(?:(?:(?:payment|pmt|credit|sales|delivery|shipping)\s+)?terms(?:\s+of\s+(?:payment|sale|delivery))?|ship(?:ping|ped)?\s+(?:via|by|method)|via|route|f\.?\s?o\.?\s?b\.?(?:\s+point)?|project(?:\s+name)?|contract(?:\s+no\.?)?|sales\s?(?:person|man|rep(?:resentative)?)|zone|carrier|dep(?:artmen)?t\.?|incoterms?)\W*$/i;
interface Boxes { names: Line['segments']; cells: { cell: Line['segments'][number]; box: number; centered: boolean | null }[]; aligned?: boolean }
/** The place of each value in a row of boxes, or null if the line is not a row of values below a row of labels. On a scan, a sign or two between the cells is dirt. */
function boxesOf(labels: Line, values: Line | undefined): Boxes | null {
  if (values?.page !== labels.page) return null;
  const isKnown = (text: string): boolean => OTHER_BOX.test(text) || KINDS.some(kind => labelIn(text, kind));
  const isSmall = (text: string): boolean => Boolean(labels.fromImage) && text.replace(/[^\p{L}\p{N}]/gu, '').length <= 2;
  const names = labels.segments.filter(({ text }) => !isSmall(text) || isKnown(text));
  if (names.length < 2 || !values.segments.some(({ text }) => /\d/.test(text))) return null;
  // "Sold to | Ship to" stands above two addresses.
  if (names.filter(({ text }) => labelIn(text, 'party')).length * 2 >= names.length) return null;
  // "Tax 10%" and "Discount (5%)" are labels too.
  if (!names.every(({ text }) => (/\p{L}{2}|^\W*(?:\p{L}\.){2}/u.test(text) || isKnown(text)) && !/\d|:\s*\S/.test(text.replace(/\(?\d+(?:[.,]\d+)?\s*%\)?|^\W*(?:less|add|plus)\s*:/gi, '')) && text.length <= 30) || names.filter(({ text }) => isKnown(text)).length < 2) return null;
  const wide = values.segments.reduce((sum, { x0, x1 }) => sum + x1 - x0, 0) / values.segments.reduce((sum, { text }) => sum + Math.max(1, text.length), 0);
  // Each value starts where its label starts, or ends where its label ends. The other labels have no value.
  for (const edge of ['x0', 'x1'] as const) {
    const own = values.segments.map(cell => names.findIndex(name => Math.abs(name[edge] - cell[edge]) < 1.5 * wide));
    if (own.length > 1 && own.length < names.length && own.every((box, at) => box >= 0 && (!at || box > own[at - 1]!))) return { names, cells: values.segments.map((cell, at) => ({ cell: { ...cell, x0: Math.max(cell.x0, names[own[at]!]!.x0 - wide) }, box: own[at]!, centered: null })), aligned: true };
  }
  // Boxes with one width: the last one has it too.
  const gaps = names.slice(1).map((name, at) => name.x0 - names[at]!.x0), step = gaps.length > 1 && Math.max(...gaps) - Math.min(...gaps) < 1.5 * wide ? gaps[0]! : undefined;
  const placed = values.segments.map(cell => {
    const box = names.findLastIndex(name => name.x0 <= cell.x0 + wide), next = names[box + 1] ?? (box >= 0 && step !== undefined ? { x0: names[box]!.x0 + step } : undefined);
    // The end of the last box is not known.
    return { cell, box, inside: box >= 0 && (!next || cell.x1 < next.x0 + wide), centered: box < 0 || !next ? null : Math.abs((cell.x0 + cell.x1) / 2 - (names[box]!.x0 + next.x0) / 2) < 1.5 * wide };
  });
  const cells = placed.filter(({ cell, box, centered }) => !isSmall(cell.text) || (centered ?? !placed.some(other => other.box === box && !isSmall(other.cell.text))));
  return cells.length > 0 && cells.length <= names.length && cells.every(({ box, inside }, at) => inside && (!at || box > cells[at - 1]!.box)) ? { names, cells } : null;
}
/**
 * A form has rows of boxes with a small label at the left of each box and the value in the middle: "FREIGHT" above "      18.95". The two
 * share no column on the paper, so the label gets the width of its box. If a box is empty, all other values of the page must stand in the middle.
 * On a scan four of five are enough: OCR loses the first word of a label, or reads a spot as a part of a value. A line of dirt between the two is left out.
 */
function withBoxes(printed: Line[]): Line[] {
  // "Discount | Shipping cost | Total" can be the names of columns too, but each value below it is an amount, and no value is a name or a quantity.
  const areSums = (names: Line, values: Line | undefined): boolean => Boolean(values) && names.segments.length === values!.segments.length && names.segments.every(({ text }) => labelIn(text, 'money')) && names.segments.some(({ text }) => ['total', 'due', 'balance'].includes(labelIn(text, 'money')!.concept)) && values!.segments.every(({ text }) => amountsIn(text).some(({ money }) => money) && !/\p{L}{4}/u.test(text));
  const isSpot = ({ fromImage, segments }: Line): boolean => Boolean(fromImage) && segments.length < 3 && segments.every(({ text }) => !/\d/.test(text) && text.replace(/\P{L}/gu, '').length <= 2);
  const lines = printed.filter((line, index) => !(index > 0 && isSpot(line) && boxesOf(printed[index - 1]!, printed[index + 1])));
  const rows = lines.map((line, index) => tableHeader(line) && !isSummary(lines, index) && !areSums(line, lines[index + 1]) ? null : boxesOf(line, lines[index + 1]));
  const middle = new Map<number, number>(), sided = new Set<number>();
  // The end of the last box is only known from the other ones, so it does not count for the page.
  rows.forEach((row, index) => row?.cells.forEach(({ centered, box }) => { if (centered === false && box < row.names.length - 1) sided.add(lines[index]!.page); if (centered !== null && box < row.names.length - 1) middle.set(lines[index]!.page, (middle.get(lines[index]!.page) ?? 0) + (centered ? 1 : lines[index]!.fromImage ? -3 : -100)); }));
  // One row with all of its values in the middle of their boxes is enough: two values if no other value of the page stands at the side of its box, or three.
  const isRow = (index: number): boolean => { const row = rows[index], count = middle.get(lines[index]!.page) ?? 0; return Boolean(row) && (row!.aligned || row!.cells.length === row!.names.length || count >= 3 || (row!.cells.length > (sided.has(lines[index]!.page) ? 2 : 1) && row!.cells.every(({ centered }) => centered))); };
  const withCells = (line: Line, segments: Line['segments']): Line => segments.length === line.segments.length ? { ...line, segments } : { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
  return lines.map((line, index) => {
    if (index > 0 && isRow(index - 1)) return withCells(line, rows[index - 1]!.cells.map(({ cell }) => cell));
    if (!isRow(index)) return line;
    const { names, cells } = rows[index]!;
    const empty = names.flatMap((_, at) => cells.some(({ box }) => box === at) ? [] : [at]);
    const wide = !empty.length && cells.every(({ cell, box }) => names[box]!.x0 < cell.x1 && names[box]!.x1 > cell.x0);
    return { ...withCells(line, wide ? names : names.map((name, at) => { const own = cells.find(({ box }) => box === at); return own ? { ...name, x1: Math.max(name.x1, own.cell.x1) } : name; })), ...(empty.length ? { empty } : {}) };
  });
}

const isPanelLabel = (text: string): boolean => labelIsKnown(text) || OTHER_BOX.test(text);
const labelIsKnown = (text: string): boolean => (['party', 'money', 'date', 'code'] as const).some(kind => { const found = labelIn(text, kind); return found !== null && !/\p{L}/u.test(text.slice(0, found.start) + text.slice(found.end)); });
/** "Round of f" is "Round off" and "T otal Due" is "Total Due", if only the joined words are a label. */
function labelOfParts(text: string): string | null {
  if (text.length > 40 || !/(?<!\S)\p{L}(?!\S)/u.test(text) || labelIsKnown(text)) return null;
  return [text.replace(/(?<=(?<!\S)\p{L}) (?=\p{L})/gu, ''), text.replace(/(?<=\p{L}) (?=\p{L}(?!\S))/gu, '')].find(form => form !== text && labelIsKnown(form)) ?? null;
}
/** "§124875" is the number "S124875" or "SI24875" on a scan. A paragraph of a law has a short number. */
const withLettersOfSigns = (lines: Line[]): Line[] => lines.map(line => {
  if (!line.fromImage || !line.text.includes('§')) return line;
  const segments = line.segments.map(segment => ({ ...segment, text: segment.text.replace(/(?<!\S)§(?=[\p{L}\d/-]*\d{4})/gu, 'S') }));
  return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
});
/** "Tota1: 45.00", "8ill From" and "Dve on:": OCR read letters of a label wrong. "InvoiceDate:" is a label in any document. */
const withLabelsOfLetters = (lines: Line[]): Line[] => lines.map(line => {
  const renamed: [string, string][] = [], image = Boolean(line.fromImage);
  const segments = line.segments.map(segment => {
    const head = /^[^:]*/.exec(segment.text)![0].trimEnd(), colon = /^\s*:/.test(segment.text.slice(head.length)), joined = joinedLabel(head, colon, image), form = image ? misreadLabel(head, colon || /\s\.$/.test(head)) : null;
    const read = (image ? labelWithDigits(head) ?? labelOfParts(head) : null) ?? ((joined ?? form) && !labelIsKnown(head) ? joined ?? form : null);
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
  // "$505.83 | % | $5,058.30": OCR lost the number of the rate, and "$505.83 %" would be a rate.
  if (line.fromImage && line.segments.length > 3 && line.segments.some(({ text }) => /^\s*%\s*$/.test(text)) && amountsIn(line.segments.at(-1)!.text).some(({ money }) => money)) { const segments = line.segments.filter(({ text }) => !/^\s*%\s*$/.test(text)); line = { ...line, segments, text: segments.map(({ text }) => text).join('  ') }; }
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
    // "7,023.85 AUD" is an amount in a row of sums.
    if (CURRENCIES.has(unit)) return line;
    const wide = (cell.x1 - cell.x0) / cell.text.length;
    const segments = [...line.segments.slice(0, at), { ...cell, text: count, x1: cell.x0 + count.length * wide }, { ...cell, text: unit, x0: cell.x1 - unit.length * wide }, ...line.segments.slice(at + 1)];
    return { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
  });
}

const NUMBERS = new Set(['quantity', 'price', 'amount', 'discount', 'tax']);
/** "-1 CHF 526.89 -CHF 526.89" below the columns "Qty", "Unit price" and "Amount": a cell with one number for each column that it touches. */
function withAmountsApart(lines: Line[]): Line[] {
  let header: Header[] | null = null;
  return lines.map(line => {
    const own = line.fromImage ? tableHeader(line) : null;
    if (own) { header = own; return line; }
    if (!line.fromImage || !header) return line;
    const segments = line.segments.flatMap(cell => {
      const over = header!.filter(({ x0, x1 }) => x0 < cell.x1 && x1 > cell.x0);
      if (over.length < 2 || !over.some(({ concept }) => NUMBERS.has(concept))) return [cell];
      const wide = (cell.x1 - cell.x0) / cell.text.length, parts = [...cell.text.matchAll(/(?<!\S)[-−–(]?(?:(?:[A-Z]{3}|\p{Sc})\s?)?[-−–]?\d[\d.,'’]*(?:\s?(?:%|\p{Sc}|\)))?(?!\S)/gu)];
      // A column with an unknown name has a count, such as the number of pieces that come later.
      if (!over.every(({ concept }, at) => NUMBERS.has(concept) || (['unknown', 'unit'].includes(concept) && /^\d{1,4}$/.test(parts[at]?.[0] ?? '')))) return [cell];
      if (parts.length !== over.length || cell.text.replace(/\s/g, '').length !== parts.reduce((sum, [text]) => sum + text.replace(/\s/g, '').length, 0)) return [cell];
      const placed = parts.map(({ 0: text, index }) => ({ ...cell, text, x0: cell.x0 + index * wide, x1: cell.x0 + (index + text.length) * wide }));
      return placed.every(({ x0, x1 }, at) => x0 < over[at]!.x1 && x1 > over[at]!.x0) ? placed : [cell];
    });
    return segments.length > line.segments.length ? { ...line, segments, text: segments.map(({ text }) => text).join('  ') } : line;
  });
}

/**
 * "5 Quarterly pest treatment" and "24 hrs Travel time" below the columns "Qty" and "Description": a narrow gap on a scan. The cell starts in the
 * column of the quantity or of the code, so its first word is not a part of the name.
 */
function withNamesOfItemsApart(lines: Line[]): Line[] {
  let header: Header[] | null = null;
  let page = 0;
  return lines.map(line => {
    const own = line.fromImage ? tableHeader(line) : null;
    if (own) { header = own; page = line.page; return line; }
    // The table goes on, and the next page has no header. Two more cells show that this is a row of it.
    if (!line.fromImage || (line.page !== page && line.segments.length < 3)) return line;
    const at = header?.findIndex(({ concept }, place) => (concept === 'quantity' || concept === 'code') && header![place + 1]?.concept === 'description') ?? -1;
    if (!header || at < 0) return line;
    const [first, name] = [header[at]!, header[at + 1]!], segment = line.segments.findIndex(({ x0, x1 }) => x0 < first.x1 && x1 > name.x0), cell = line.segments[segment];
    if (!cell) return line;
    const wide = (cell.x1 - cell.x0) / Math.max(1, cell.text.length), [, front, rest] = (first.concept === 'quantity' ? /^(-?\d[\d.,]*(?:\s?\p{L}{1,5}\.?(?=\s+\p{Lu}))?)\s+(\p{L}.*|\d.*\p{L}{3}.*)$/u : /^(\S*\d\S*)\s+(\p{L}.*)$/u).exec(cell.text) ?? [];
    // "7,023.85 AUD" is an amount in a row of sums.
    if (!front || !rest || cell.x0 > name.x0 - wide || CURRENCIES.has(rest)) return line;
    const segments = line.segments.toSpliced(segment, 1, { ...cell, text: front, x1: cell.x0 + front.length * wide }, { ...cell, text: rest, x0: Math.max(cell.x1 - rest.length * wide, cell.x0 + front.length * wide) });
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
  const show = (text: string, fromImage: boolean): void => {
    printed.set(bare(text), text);
    // On a scan, a number of one digit can be a spot: "Water heater anode 1 rod". The name then goes to the checks as the model gave it.
    if (fromImage && text.split(/\s+/).some(word => /^\W*\d\W*$/.test(word))) return;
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
      show(text, line.fromImage);
      for (const below of lines.slice(index + 1, index + NAME_LINES)) {
        const next = below.page === line.page ? below.segments.find(({ x0 }) => Math.abs(x0 - segment.x0) < 15) : undefined;
        if (!next) break;
        // A line with signs only is dirt.
        if (!bare(next.text)) continue;
        text += ` ${next.text}`;
        show(text, line.fromImage);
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
    const joined = edge !== null && line.page === page ? nameBehindNumber(line, edge, lines) : null;
    if (joined) return joined;
    const rest: Line = { ...line, segments: line.segments.slice(1) };
    if (line.segments.length > 2 && first.text.length <= 12 && ROW_NUMBER.test(first.text) && tableHeader(rest)) {
      [edge, page] = [second.x0, line.page];
      return rest;
    }
    if (tableHeader(line)) edge = null;
    // OCR can read "1" as "al" or "7" as "T", so the place of the cell counts and not its text.
    // "VAT" and "S&H" below the table are labels, and "0.02" in a row of boxes with sums is an amount.
    return edge !== null && line.page === page && first.x1 < edge && first.text.length <= 4 && !/\p{L}{3}/u.test(first.text) && !labelIn(first.text, 'money') && !amountsIn(first.text).some(({ money }) => money) && second.x0 > first.x1 && Math.abs(second.x0 - edge) <= Math.abs(second.x0 - first.x0) ? rest : line;
  });
}
