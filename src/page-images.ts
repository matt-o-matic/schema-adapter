// Gives the page images of an image file or a scanned PDF, with a limit on how many pages
// are in memory at one time.
import { eachPdfImage, toPng } from './convert/images.js';
import type { LoadedFile } from './read.js';

/** With `side`, a PDF page is drawn as one picture with that many pixels on its longer side. */
export interface PageImageOptions { deadline: number; concurrency: number; side?: number; signal?: AbortSignal }

/** Calls `handle` once for each page. Returns the pages that have no image, or an image that could not be decoded. */
export async function eachPageImage(file: LoadedFile, pages: number[], { deadline, concurrency, side, signal }: PageImageOptions, handle: (page: number, pngs: Uint8Array[]) => Promise<void>): Promise<{ missing: number[]; incomplete: number[] }> {
  if (file.format !== 'pdf') {
    await handle(1, [await toPng(file.bytes)]);
    return { missing: [], incomplete: [] };
  }
  const running = new Set<Promise<void>>();
  const seen = new Set<number>();
  let failure: { error: unknown } | null = null;
  let current: { page: number; pngs: Uint8Array[] } | null = null;
  const flush = async (): Promise<void> => {
    if (!current) return;
    const { page, pngs } = current;
    current = null;
    while (running.size >= concurrency) await Promise.race(running);
    if (failure) throw failure.error;
    const work: Promise<void> = handle(page, pngs).catch(error => { failure ??= { error }; }).finally(() => running.delete(work));
    running.add(work);
  };
  try {
    const incomplete: Set<number> = await eachPdfImage(file.bytes, {
      pages, side, deadline, signal,
      onImage: async ({ page, png }: { page: number; png: Uint8Array }) => {
        if (current?.page !== page) await flush();
        seen.add(page);
        current ??= { page, pngs: [] };
        current.pngs.push(png);
      }
    });
    await flush();
    return { missing: pages.filter(page => !seen.has(page)), incomplete: [...incomplete] };
  } finally {
    await Promise.all(running);
    if (failure) throw (failure as { error: unknown }).error;
  }
}
