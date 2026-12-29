// OCR for image files, scanned PDF pages, and pictures in Word and PowerPoint files.
import { eachPdfImage, toPng } from './convert/images.js';
import { recognize } from './convert/ocr.js';
import { officePictures } from './convert/office-images.js';
import { isImage } from './convert/signatures.js';
import { AdapterError } from './errors.js';
import type { LoadedFile } from './read.js';
import type { Limits } from './types.js';

const OCR_NOTE = 'Text was recognized with OCR and can contain errors.';

export async function readImageText(file: LoadedFile, pages: number[], limits: Limits, signal?: AbortSignal): Promise<{ markdown: string; warnings: string[] }> {
  const sections: string[] = [];
  const warnings: string[] = [];
  const deadline = Date.now() + limits.timeoutMs * Math.max(1, pages.length / 4);
  if (isImage(file.format)) {
    const { text } = await recognize(await toPng(file.bytes), { deadline, signal });
    if (text) sections.push(text);
  } else if (file.format === 'pdf' && pages.length) {
    const found = new Map<number, string[]>();
    const incomplete: Set<number> = await eachPdfImage(file.bytes, {
      pages, deadline, signal,
      onImage: async ({ page, png }: { page: number; png: Buffer }) => {
        const { text } = await recognize(png, { deadline, signal });
        if (text) found.set(page, [...(found.get(page) ?? []), text]);
      }
    });
    for (const [page, texts] of [...found].sort((a, b) => a[0] - b[0])) sections.push(`## Page ${page} (OCR)\n\n${texts.join('\n\n')}`);
    const missing = pages.filter(page => !found.has(page));
    if (missing.length) warnings.push(`OCR found no text on pages ${missing.join(', ')}.`);
    if (incomplete.size) warnings.push(`Some images could not be read on pages ${[...incomplete].join(', ')}.`);
  } else if (file.format === 'docx' || file.format === 'pptx') {
    const { images, unread } = await officePictures(file.bytes, file.format);
    let failed = unread;
    for (const { label, bytes } of images) {
      try {
        const { text } = await recognize(await toPng(bytes), { deadline, signal });
        if (text) sections.push(`### ${label} (OCR)\n\n${text}`);
      } catch (error) {
        if (error instanceof AdapterError && error.code === 'INVALID_FILE') failed += 1; else throw error;
      }
    }
    if (failed) warnings.push(`${failed} pictures were not read: too small, damaged, or in a vector format.`);
  }
  if (sections.length) warnings.push(OCR_NOTE);
  return { markdown: sections.join('\n\n'), warnings };
}
