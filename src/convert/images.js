// Decodes images: single image files, and the images on scanned PDF pages.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { AdapterError } from '../errors.js';

const MAX_PIXELS = 40_000_000; // refuses a small file that expands to a very large image
const MAX_SIDE = 2400;
const MIN_PAGE_IMAGE_PIXELS = 100 * 100;
const MAX_IMAGES_PER_PAGE = 8;
const CHILD_MAX_RSS = 1024 * 1024 * 1024;

/** Turns any supported image into an upright gray PNG, at most 2400 pixels on a side. */
export async function toPng(input, { raw, rotate = 0 } = {}) {
  try {
    const image = sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error', ...(raw ? { raw } : {}) });
    return await (raw ? image.rotate(rotate) : image.rotate())
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).grayscale().toColourspace('b-w').png().toBuffer();
  } catch (error) {
    if (/pixel limit/i.test(String(error?.message))) throw new AdapterError('LIMIT_EXCEEDED', 'The image is larger than 40 megapixels.');
    throw new AdapterError('INVALID_FILE', 'The image could not be decoded.', { cause: error });
  }
}

// Decoded page images can use much memory, so one PDF is decoded at a time in this process.
let turn = Promise.resolve();

/**
 * Calls `onImage({ page, png })` for each image on the given PDF pages, one at a time. With `side`
 * it gives a picture of each whole page instead, with that many pixels on the longer side.
 * Returns the pages that have an image which could not be passed on.
 */
export async function eachPdfImage(bytes, { pages, side = 0, deadline, signal, onImage }) {
  const before = turn;
  let done;
  turn = new Promise(resolve => { done = resolve; });
  try {
    await before;
    if (signal?.aborted) throw new AdapterError('ABORTED', 'The work was canceled.');
    return await runChild(bytes, { pages, side, deadline, signal, onImage });
  } finally { done(); }
}

function runChild(bytes, { pages, side, deadline, signal, onImage }) {
  return new Promise((resolve, reject) => {
    // The child gets only what Node needs to start. It has no keys from the environment.
    const keep = ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR'];
    const child = fork(fileURLToPath(new URL('./pdfImagesChild.js', import.meta.url)), [], {
      execArgv: ['--max-old-space-size=256'],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { ...Object.fromEntries(keep.filter(name => process.env[name]).map(name => [name, process.env[name]])), PDF_IMAGES_MAX_RSS_BYTES: String(CHILD_MAX_RSS) }
    });
    const incomplete = new Set();
    let settled = false;
    let outcome = null;
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      outcome = () => error ? reject(error) : resolve(value);
      if (child.exitCode === null && child.signalCode === null && child.pid) { child.once('exit', outcome); child.kill('SIGKILL'); } else outcome();
    };
    const onAbort = () => settle(new AdapterError('ABORTED', 'The work was canceled.'));
    const timer = setTimeout(() => settle(new AdapterError('TIMEOUT', 'The scanned pages were not read in time.')), Math.max(1, deadline - Date.now()));
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', cause => settle(new AdapterError('WORKER_FAILED', 'The scanned pages could not be read.', { cause })));
    child.on('close', () => settle(new AdapterError('WORKER_FAILED', 'The scanned pages could not be read.')));
    child.on('message', message => {
      if (settled) return;
      if (message.type === 'image') {
        const { page, width, height, channels, rotate } = message;
        const raw = Buffer.from(message.data.buffer, message.data.byteOffset, message.data.byteLength);
        toPng(raw, { raw: { width, height, channels }, rotate })
          .then(png => settled ? undefined : onImage({ page, png }), () => { incomplete.add(page); })
          .then(() => { if (!settled && child.connected) child.send('next'); })
          .catch(error => settle(error));
      } else if (message.type === 'done') settle(null, new Set([...incomplete, ...message.incomplete]));
      else if (message.type === 'memory') settle(new AdapterError('LIMIT_EXCEEDED', 'The scanned pages need more than 1 GB of memory.'));
      else settle(new AdapterError('INVALID_FILE', 'The scanned pages could not be read.'));
    });
    child.send({ type: 'start', workerData: { bytes: Uint8Array.from(bytes), pages, side, maxImagesPerPage: MAX_IMAGES_PER_PAGE, minPixels: MIN_PAGE_IMAGE_PIXELS, maxImagePixels: MAX_PIXELS } });
  });
}
