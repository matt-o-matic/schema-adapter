// Reads each page of a document to lines with positions: from the text of the file, or with
// local OCR for an image.
import { imageSize } from '../convert/imageSize.js';
import { ocrInstalled, recognize } from '../convert/ocr.js';
import { isImage } from '../convert/signatures.js';
import { AdapterError } from '../errors.js';
import { eachPageImage } from '../page-images.js';
import { runTask } from '../pool.js';
import type { LoadedFile } from '../read.js';
import type { Limits } from '../types.js';

export interface Segment { text: string; x0: number; x1: number }
export interface Line {
  /** Counts from 1 through the whole file. */
  id: number;
  page: number;
  segments: Segment[];
  text: string;
  fromImage: boolean;
}
export interface Page {
  page: number;
  lines: Line[];
  /** Set for a page that is an image. The provider then gets the image and not the lines. */
  images?: Uint8Array[];
  /** True if a part of the page could not be decoded. */
  incomplete?: boolean;
}

interface Word { text: string; x0: number; x1: number; y0: number; y1: number }

const middle = (values: number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

/** Puts OCR words back on their printed lines. OCR splits a wide line, such as a label and its amount, into blocks. */
export function visualLines(ocrLines: { words: Word[] }[]): Segment[][] {
  const words = ocrLines.flatMap(line => line.words).filter(word => word.text.trim());
  if (!words.length) return [];
  const slopes = ocrLines.filter(line => line.words.length > 1).map(({ words }) => {
    const [first, last] = [words[0]!, words.at(-1)!];
    return ((last.y1 + last.y0) - (first.y1 + first.y0)) / 2 / Math.max(1, (last.x0 + last.x1 - first.x0 - first.x1) / 2);
  });
  const slope = middle(slopes);
  const height = middle(words.map(word => word.y1 - word.y0)) || 10;
  const placed = words.map(word => ({ ...word, y: (word.y0 + word.y1) / 2 - slope * (word.x0 + word.x1) / 2 })).sort((a, b) => a.y - b.y);
  const rows: (typeof placed)[] = [];
  let center = -Infinity;
  for (const word of placed) {
    if (word.y - center > height * 0.7) rows.push([word]); else rows.at(-1)!.push(word);
    const row = rows.at(-1)!;
    center = row.reduce((sum, item) => sum + item.y, 0) / row.length;
  }
  return rows.map(row => {
    const segments: Segment[] = [];
    for (const { text, x0, x1 } of row.sort((a, b) => a.x0 - b.x0)) {
      const last = segments.at(-1);
      if (last && x0 - last.x1 < height * 1.5) { last.text += ` ${text}`; last.x1 = x1; } else segments.push({ text, x0, x1 });
    }
    return segments;
  });
}

const LONG_LINE = 4000;

/** Breaks a very long line at spaces. The checks compare all parts of a line, so a line without an end would take too long. */
export function foldLine(segments: Segment[]): Segment[][] {
  if (segments.reduce((sum, { text }) => sum + text.length, 0) <= LONG_LINE) return [segments];
  const lines: Segment[][] = [];
  let length = Infinity;
  for (const { text, x0, x1 } of segments) for (let rest = text; rest;) {
    const space = rest.length > LONG_LINE ? rest.lastIndexOf(' ', LONG_LINE) : -1;
    const part = rest.slice(0, space > 0 ? space : LONG_LINE);
    rest = rest.slice(part.length).trimStart();
    if (length + part.length > LONG_LINE) { lines.push([]); length = 0; }
    lines.at(-1)!.push({ text: part, x0, x1 });
    length += part.length;
  }
  return lines;
}

const SCAN_PIXELS = 600_000;
const SPARSE_CHARACTERS = 200;

export interface ReadPagesOptions { pages?: number[]; signal?: AbortSignal; onPage?: (done: number, total: number) => void }

/** Decoded pixels are in memory for one page at a time. The compressed page images stay until the end. */
export async function readPages(file: LoadedFile, limits: Limits, { pages: wanted, signal, onPage }: ReadPagesOptions): Promise<{ pages: Page[]; warnings: string[] }> {
  const warnings: string[] = [];
  type Found = { page: number; lines: Segment[][]; hidden: boolean };
  const found: Found[] = isImage(file.format) ? [{ page: 1, lines: [], hidden: false }]
    : await runTask<Found[]>('lines', { bytes: file.bytes, format: file.format, limits, pages: wanted }, { timeoutMs: limits.timeoutMs, maxMemoryMb: limits.maxMemoryMb, signal });
  const unknown = (wanted ?? []).filter(page => !found.some(item => item.page === page));
  if (unknown.length) throw new AdapterError('INVALID_INPUT', `The file has no page ${unknown.join(', ')}.`);
  const pages = new Map<number, Omit<Page, 'lines'> & { segments: Segment[][] }>(found.map(({ page, lines }) => [page, { page, segments: lines }]));
  let done = 0;
  const report = (): void => { done += 1; onPage?.(done, pages.size); };

  const size = (lines: Segment[][]): number => lines.flat().reduce((sum, segment) => sum + segment.text.length, 0);
  // A page with very little text can be a scan with a digital stamp on it.
  const candidates = isImage(file.format) || file.format === 'pdf' ? found.filter(item => item.hidden || size(item.lines) < SPARSE_CHARACTERS) : [];
  for (const item of found) if (!candidates.includes(item)) report();
  if (candidates.length) {
    const installed = ocrInstalled();
    const deadline = Date.now() + limits.timeoutMs * (candidates.length + 1);
    let scans = 0;
    const { incomplete } = await eachPageImage(file, candidates.map(item => item.page), { deadline, concurrency: 2, signal }, async (number, pngs) => {
      const page = pages.get(number)!;
      const large = pngs.some(png => { const info = imageSize(png); return !info || info.width * info.height >= SCAN_PIXELS; });
      const item = candidates.find(candidate => candidate.page === number)!;
      if (item.lines.length && !item.hidden && !large) return;
      page.images = pngs;
      scans += 1;
      page.segments = [];
      if (!installed) { page.incomplete = true; return; }
      for (const png of pngs) {
        try {
          const { lines } = await recognize(png, { deadline, signal });
          page.segments.push(...visualLines(lines));
        } catch (error) {
          if (!(error instanceof AdapterError) || error.code !== 'OCR_FAILED') throw error;
          page.incomplete = true;
        }
      }
      report();
    });
    for (const number of incomplete) pages.get(number)!.incomplete = true;
    while (done < pages.size) report();
    if (scans && !installed) warnings.push('OCR is not installed, so no value from an image can be checked. Every value goes to review. Run: npm install tesseract.js @tesseract.js-data/eng');
  }
  let id = 0;
  return {
    warnings,
    pages: [...pages.values()].map(({ segments, ...page }) => ({
      ...page, lines: segments.flatMap(foldLine).map(line => ({ id: ++id, page: page.page, segments: line, text: line.map(segment => segment.text).join('  '), fromImage: Boolean(page.images) }))
    }))
  };
}
