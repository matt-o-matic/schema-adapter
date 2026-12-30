// Reads each page of a document to lines with positions: from the text of the file, or with
// local OCR for an image.
import { imageSize } from '../convert/imageSize.js';
import { ocrInstalled, recognize } from '../convert/ocr.js';
import { isImage } from '../convert/signatures.js';
import { AdapterError } from '../errors.js';
import { eachPageImage } from '../page-images.js';
import { runTask } from '../pool.js';
import type { LoadedFile } from '../read.js';
import { heightOf, isWeak, visualLines, withClearLines, type AloneReading, type Word } from './reading.js';
import { blocksOf, forOcr, withEvenLight, type Block, type Blocks } from './scan-image.js';
import type { Limits } from '../types.js';

export interface Segment { text: string; x0: number; x1: number }
export interface Line {
  /** Counts from 1 through the whole file. */
  id: number;
  page: number;
  segments: Segment[];
  text: string;
  fromImage: boolean;
  /** The labels that a second look replaced, with the printed words: "Due date:" for "Kindly remit:". */
  renamed?: [now: string, printed: string][];
  /** The cells that are labels of empty boxes. */
  empty?: number[];
}
export interface Page {
  page: number;
  lines: Line[];
  /** Set for a page that is an image. The provider then gets the image and not the lines. */
  images?: Uint8Array[];
  /** True if a part of the page could not be decoded. */
  incomplete?: boolean;
  /** The words of the first OCR reading, for each image. */
  words?: OcrLine[][];
  /** Reads the images one more time, in another way. */
  reread?: () => Promise<OcrLine[][]>;
  /** The page number that a closer look found, such as "Page 2 of 3". */
  position?: { n: number; of: number | null };
  /** Reads the parts of an image that `open` names and the parts beside them, each part alone. `alone` leaves out the parts beside them. */
  readParts?: (image: number, open: (part: AloneReading) => boolean, alone?: boolean) => Promise<AloneReading[]>;
}
export interface OcrLine { words: Word[] }
export { visualLines };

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

type OcrTime = { deadline: number; signal: AbortSignal | undefined };
/** Reads blocks of the page, each one alone. */
async function readAlone(chosen: Block[], stack: Blocks['stack'], time: OcrTime): Promise<AloneReading[]> {
  if (!chosen.length) return [];
  const { image, placeOf } = await stack(chosen);
  const parts = new Map(chosen.map(block => [block, { ...block, words: [] as Word[] }]));
  const { lines } = await recognize(image, { ...time, layout: 'block' }) as { lines: OcrLine[] };
  for (const word of lines.flatMap(line => line.words)) {
    const [from, to] = [placeOf(word.x0, word.y0), placeOf(word.x1, word.y1)];
    if (from && to && from.block === to.block) parts.get(from.block)!.words.push({ ...word, x0: from.x, y0: from.y, x1: to.x, y1: to.y });
  }
  return [...parts.values()];
}
/** Reads the blocks again in which OCR was not sure of a word, or found none. Without this reading, the first one stays. */
async function readWeak(clean: { image: Uint8Array; scale: number }, first: OcrLine[], time: OcrTime): Promise<AloneReading[]> {
  const words = first.flatMap(line => line.words);
  if (!words.length) return [];
  try {
    const { blocks, stack } = await blocksOf(clean, heightOf(words)), weak = isWeak(first);
    return await readAlone(blocks.filter(block => weak({ ...block, words: [] })), stack, time);
  } catch (error) {
    if (!(error instanceof AdapterError) || error.code !== 'OCR_FAILED') throw error;
    return [];
  }
}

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
      page.words = [];
      page.reread = () => Promise.all(pngs.map(async png => (await recognize(await withEvenLight(png), { deadline: Date.now() + limits.timeoutMs, signal })).lines as OcrLine[]));
      page.readParts = async (at, open, alone = false) => {
        const { blocks, stack } = await blocksOf(await forOcr(pngs[at]!), heightOf((page.words![at] ?? []).flatMap(line => line.words)));
        const named = blocks.filter(block => open({ ...block, words: [] }));
        // What confuses OCR on a line confuses it in all parts of the line, also where two readings agree.
        const chosen = alone ? named : blocks.filter(block => named.some(({ top, bottom }) => block.top < bottom && top < block.bottom));
        return readAlone(chosen, stack, { deadline: Date.now() + limits.timeoutMs, signal });
      };
      for (const png of pngs) {
        try {
          const clean = await forOcr(png), { scale } = clean;
          const { lines } = await recognize(clean.image, { deadline, signal, layout: 'block' }) as { lines: OcrLine[] };
          const first = lines.map(line => ({ words: line.words.map(word => ({ ...word, x0: word.x0 / scale, x1: word.x1 / scale, y0: word.y0 / scale, y1: word.y1 / scale })) }));
          const placed = withClearLines(first, await readWeak(clean, first, { deadline, signal }));
          page.words.push(placed);
          page.segments.push(...visualLines(placed));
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
