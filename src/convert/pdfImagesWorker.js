// Worker thread: streams the images drawn on PDF pages as raw pixels, without a canvas.
// PDF.js decodes JPEG, CCITT, JBIG2, Flate and other image streams in JavaScript;
// the page operator list says which images each page paints.
//
// Memory: one image is copied and transferred at a time. The next is read only after the
// parent replies 'next', so at most one raw copy is in flight.
import { parentPort, workerData } from 'node:worker_threads';

const IMAGE_OPS = ['paintImageXObject', 'paintInlineImageXObject', 'paintImageXObjectRepeat', 'paintImageMaskXObject', 'paintImageMaskXObjectRepeat'];

// PDF.js ImageKind: 1 = 1 bit per pixel, 2 = RGB, 3 = RGBA. 1-bit rows are padded
// to whole bytes; a set bit is white and a clear bit is black (ink) for both images
// and stencil masks.
function toRaw(img) {
  const { width, height, data } = img;
  if (!width || !height || !data || !data.length) return null;
  const pixels = width * height;
  if (img.kind === 2 && data.length >= pixels * 3) return { channels: 3, data: Uint8Array.from(data.subarray(0, pixels * 3)) };
  if (img.kind === 3 && data.length >= pixels * 4) return { channels: 4, data: Uint8Array.from(data.subarray(0, pixels * 4)) };
  const stride = (width + 7) >> 3;
  if (data.length < stride * height) return null;
  const out = new Uint8Array(pixels);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0; x < width; x++) {
      out[y * width + x] = (data[row + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0;
    }
  }
  return { channels: 1, data: out };
}

function resolveObject(page, ref) {
  if (typeof ref !== 'string') return Promise.resolve(ref);
  const store = ref.startsWith('g_') ? page.commonObjs : page.objs;
  return new Promise(resolve => {
    if (store.has(ref)) resolve(store.get(ref));
    else store.get(ref, resolve);
  });
}

let resume = null;
parentPort.on('message', message => {
  if (message === 'next' && resume) {
    const next = resume;
    resume = null;
    next();
  }
});
const waitForNext = () => new Promise(resolve => { resume = resolve; });

async function run({ bytes, pages, maxImagesPerPage, minPixels, maxImagePixels }) {
  globalThis.DOMMatrix ||= (await import('@thednp/dommatrix')).default;
  const { getDocument, OPS, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data: bytes,
    isEvalSupported: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    maxImageSize: maxImagePixels,
    verbosity: VerbosityLevel.ERRORS
  });
  const opCodes = new Set(IMAGE_OPS.map(name => OPS[name]).filter(Number.isInteger));
  const maskOps = new Set([OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectRepeat]);
  const incomplete = new Set();
  try {
    const document = await task.promise;
    for (const number of pages) {
      const page = await document.getPage(number);
      try {
        const ops = await page.getOperatorList();
        let found = 0;
        for (let i = 0; i < ops.fnArray.length; i++) {
          const fn = ops.fnArray[i];
          if (!opCodes.has(fn)) continue;
          const arg = ops.argsArray[i]?.[0];
          const ref = maskOps.has(fn) && arg && typeof arg === 'object' && typeof arg.data === 'string' ? arg.data : arg;
          const img = await resolveObject(page, ref);
          const pixels = (img?.width || 0) * (img?.height || 0);
          if (img && pixels < minPixels) continue; // a small logo or a line
          const raw = !img || img.bitmap || pixels > maxImagePixels || found >= maxImagesPerPage ? null : toRaw(maskOps.has(fn) ? { ...img, kind: 1 } : img);
          if (!raw) { incomplete.add(number); continue; }
          parentPort.postMessage({ type: 'image', page: number, rotate: page.rotate, width: img.width, height: img.height, channels: raw.channels, data: raw.data }, [raw.data.buffer]);
          found += 1;
          await waitForNext();
        }
      } finally {
        page.cleanup();
      }
    }
    return { incomplete: [...incomplete] };
  } finally {
    await task.destroy();
  }
}

run(workerData)
  .then(summary => parentPort.postMessage({ type: 'done', ...summary }))
  .catch(error => parentPort.postMessage({ type: 'error', message: error?.message || String(error) }));
