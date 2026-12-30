// The place of a page in its document, such as "Page 2 of 3", as OCR reads it.
import { AdapterError } from '../errors.js';
import { labelIn, pageOf } from './labels.js';
import type { Line, Page } from './pages.js';
import { lettersIn, visualLines } from './reading.js';

export interface Position { n: number; of: number | null }

/** The page number of a line. OCR reads "2 of 3" as "20f 3", "2 0f 3", "20of3" or "lof3", "1 of 3" as "l1of3", and "Page 5 of 5" as "Page50t5" or "Paged5 of 5". Without the word "page", nothing else can be there. */
const positionIn = (text: string, image: boolean): Position | null =>
  // "1l of 3" is page 1, as "l1 of 3" is.
  pageOf(image ? text.replace(/(?<=(?:\b(?:page|sheet)\W{0,3}|^\W*))(\d)[lI|](?=\s?[0oO]{1,2}\s?f[.:]?\s?(\d{1,3})(?!\d))/i, (found, n: string, of: string) => +`${n}1` <= +of ? found : n).replace(/^\W*\p{L}age(?=\W{0,3}\d{1,3}\W{0,3}[o0]f)/iu, 'Page').replace(/\bpage\p{Ll}(?=\d)/iu, 'Page ').replace(/(?<=\bpage\W{0,3}[\dlI|]{1,3}\s?[oO0]\s?)[tl](?=\s?\d{1,3}\W*$)/i, 'f').replace(/(\b(?:page|sheet)\W{0,3}|^\W*)([lI|]?\d{1,3}|[lI|])[.,:]?\s?[0oO]{1,2}\s?f[.:]?\s?(\d{1,3})(?!\d)/i, (found, lead: string, n: string, of: string, at: number, whole: string) => {
    if (!/page|sheet/i.test(lead) && /[\p{L}\p{N}]/u.test(whole.slice(at + found.length))) return found;
    // "l1 of 13" can be page 1 or page 11.
    if (/^\D\d/.test(n) && +`1${n.slice(1)}` <= +of) return found;
    const page = /\d/.test(n) ? n.replace(/^\D/, '') : '1';
    return `${lead}${+page > +of && page.endsWith('0') ? page.slice(0, -1) : page} of ${of}`;
  }) : text);

/** The first page number in the lines. On a scan, "Page 2 | 4" has lost the word between the numbers. */
export function positionOf(lines: Line[], image: boolean): Position | null {
  for (const { segments } of lines) for (const [at, { text }] of segments.entries()) {
    const found = positionIn(text, image), next = segments[at + 1]?.text ?? '';
    if (found) return image && found.of === null && /^\W*\d{1,3}\W*$/.test(next) && +next.replace(/\D/g, '') >= found.n ? { n: found.n, of: +next.replace(/\D/g, '') } : found;
  }
  return null;
}

/** "1 / 2" alone in a cell of the first or the last lines, or "2/2" and "2 of 2" behind the number of the document. It can be a fraction or a date too, so it needs the next page with "2 / 2". */
function shortPosition({ lines }: Page): Position | null {
  for (const { segments } of [...lines.slice(0, 5), ...lines.slice(-3)]) for (const { text } of segments) {
    const match = /^\s*[(\[-]?\s*(\d{1,3})\s*(?:\/|\bof\b)\s*(\d{1,3})\s*[)\]-]?\s*$/i.exec(text) ?? (labelIn(text, 'code') ? /[\p{L}\p{N}]\s+[(\[]?(\d{1,3})(?:\/|\s+of\s+)(\d{1,3})[)\]]?\s*$/iu.exec(text) : null);
    if (match && +match[1]! > 0 && +match[1]! <= +match[2]!) return { n: +match[1]!, of: +match[2]! };
  }
  return null;
}

/**
 * Looks again for the page number of scanned pages that stand beside a page with "Page 2 of 3" and have none. It is often small and
 * pale, so OCR loses it. Only the parts of the page without words, or with a damaged page number, are read, each part alone.
 */
export async function findPositions(pages: Page[], signal?: AbortSignal): Promise<void> {
  const short = pages.map(shortPosition);
  // "212" or "2l2" for "2/2" on the page behind "1/2", and the other way round.
  for (const [at, page] of pages.entries()) for (const [near, step] of [[short[at - 1], 1], [short[at + 1], -1]] as const) {
    if (short[at] || !page.images || !near || near.n + step < 1 || near.n + step > near.of!) continue;
    const wanted = `${near.n + step}/${near.of}`, isWanted = (text: string): boolean => new RegExp(`^\\W*${near.n + step}[1Il|7!]${near.of}\\W*$`).test(text);
    const index = page.lines.findIndex(({ segments }, place) => (place < 5 || place > page.lines.length - 4) && segments.some(({ text }) => isWanted(text)));
    if (index < 0) continue;
    const line = page.lines[index]!, segments = line.segments.map(cell => isWanted(cell.text) ? { ...cell, text: wanted } : cell);
    page.lines[index] = { ...line, segments, text: segments.map(({ text }) => text).join('  ') };
    short[at] = { n: near.n + step, of: near.of };
  }
  // "1/3", "3/3", "2/3" on three pages: the numbers from 1 to 3 are complete, so the pages are in the wrong order.
  const isComplete = (from: number, of: number): boolean => from >= 0 && of > 1 && of < 100 && new Set(Array.from({ length: of }, (_, step) => short[from + step]).map(item => item?.of === of ? item.n : 0).filter(Boolean)).size === of;
  short.forEach((own, at) => {
    if (own && ([at - 1, at + 1].some(next => short[next]?.of === own.of && short[next].n - own.n === next - at) || Array.from({ length: Math.min(own.of!, 100) }, (_, step) => at - step).some(from => isComplete(from, own.of!)))) pages[at]!.position ??= own;
  });
  const known = new Map(pages.map(page => [page, page.images ? positionOf(page.lines, true) : null]));
  const look = async (page: Page, wanted: number): Promise<void> => {
    if (!page.readParts || known.get(page)) return;
    try {
      for (const [image, first] of page.words!.entries()) {
        const parts = await page.readParts(image, part => { const letters = lettersIn(part, first); return !letters || /p[aeo]g|[o0][ftl]\d/i.test(letters); }, true);
        const found = positionOf(parts.flatMap(({ words }) => visualLines([{ words }])).map((segments, id) => ({ id, page: page.page, segments, text: '', fromImage: true })), true);
        if (found?.n === wanted) { page.position = found; known.set(page, found); }
      }
    } catch (error) {
      if (!(error instanceof AdapterError) || error.code === 'ABORTED' || signal?.aborted) throw error;
    }
  };
  for (const [at, page] of pages.entries()) { const before = known.get(pages[at - 1]!); if (before?.of && before.n < before.of) await look(page, before.n + 1); }
  for (const [at, page] of [...pages.entries()].reverse()) { const after = known.get(pages[at + 1]!); if (after?.of && after.n > 1) await look(page, after.n - 1); }
}
