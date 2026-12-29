// Local OCR with tesseract.js and its English model. Both packages are optional. Nothing is
// downloaded: the model is read from @tesseract.js-data/eng on disk.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AdapterError } from '../errors.js';

const require = createRequire(import.meta.url);
const IDLE_MS = 30_000;

async function createTesseractWorker() {
  let tesseract, langPath;
  try {
    tesseract = require('tesseract.js');
    langPath = path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
  } catch (cause) {
    throw new AdapterError('OCR_NOT_INSTALLED', 'OCR needs two optional packages. Run: npm install tesseract.js @tesseract.js-data/eng', { cause });
  }
  const worker = await tesseract.createWorker('eng', tesseract.OEM.LSTM_ONLY, { workerPath: fileURLToPath(new URL('./ocrWorker.cjs', import.meta.url)), langPath, gzip: true, cacheMethod: 'none', errorHandler: () => {} });
  // Page images carry no usable resolution. Without this, Tesseract guesses 70 dpi.
  await worker.setParameters({ user_defined_dpi: '300', preserve_interword_spaces: '1' });
  return worker;
}

export function ocrInstalled() {
  try { require.resolve('tesseract.js'); require.resolve('@tesseract.js-data/eng/package.json'); return true; } catch { return false; }
}

// How Tesseract looks for text: it finds the columns of the page itself, or it takes the page as one block.
const LAYOUT = { page: '3', block: '6' };
const layoutOf = new WeakMap();
async function read(worker, { png, layout }) {
  if ((layoutOf.get(worker) ?? 'page') !== layout) { layoutOf.set(worker, layout); await worker.setParameters({ tessedit_pageseg_mode: LAYOUT[layout] }); }
  return worker.recognize(png, {}, { text: true, blocks: true });
}

// One Tesseract worker per process, one job at a time. Tesseract cannot stop a job, so
// canceling the running job replaces the worker. Jobs of other callers keep their place.
const queue = [];
let workerPromise = null;
let running = null;
let pumping = false;
let idleTimer = null;

function getWorker() {
  if (!workerPromise) {
    const attempt = createTesseractWorker().catch(error => {
      if (workerPromise === attempt) workerPromise = null;
      throw error;
    });
    workerPromise = attempt;
  }
  return workerPromise;
}

export async function stopOcr() {
  const pending = workerPromise;
  workerPromise = null;
  clearTimeout(idleTimer);
  if (!pending) return;
  try { await (await pending).terminate(); } catch { /* already gone */ }
}

// An idle worker must not keep the caller's process alive.
const hold = (worker, active) => { active ? worker.worker.ref?.() : worker.worker.unref?.(); return worker; };

async function pump() {
  if (pumping) return;
  pumping = true;
  clearTimeout(idleTimer);
  try {
    while (queue.length) {
      const job = queue.shift();
      running = job;
      const killed = new Promise((_, reject) => { job.kill = reject; });
      const work = getWorker().then(worker => job.settled ? null : read(hold(worker, true), job));
      work.catch(() => {});
      try {
        const result = await Promise.race([work, killed]);
        job.finish(null, toLines(result?.data));
      } catch (error) {
        job.finish(error instanceof AdapterError ? error : new AdapterError('OCR_FAILED', 'OCR could not read the image.', { cause: error }));
      } finally {
        running = null;
      }
    }
  } finally {
    pumping = false;
    workerPromise?.then(worker => { if (!running) hold(worker, false); }, () => {});
    idleTimer = setTimeout(() => { if (!running && !queue.length) void stopOcr(); }, IDLE_MS);
    idleTimer.unref?.();
  }
}

function toLines(data) {
  const lines = (data?.blocks ?? []).flatMap(block => block.paragraphs).flatMap(paragraph => paragraph.lines).map(line => ({
    text: line.text.replace(/\s+/g, ' ').trim(),
    words: line.words.map(word => ({ text: word.text, confidence: word.confidence, ...word.bbox }))
  })).filter(line => line.text);
  return { text: lines.map(line => line.text).join('\n'), confidence: Number(data?.confidence) || 0, lines };
}

/** Reads one PNG. `deadline` is a time in milliseconds and includes the wait in the queue. `layout` is `page` or `block`. */
export function recognize(png, { deadline, signal, layout = 'page' }) {
  return new Promise((resolve, reject) => {
    const aborted = () => new AdapterError('ABORTED', 'The work was canceled.');
    if (signal?.aborted) return reject(aborted());
    const job = { png, layout, settled: false, kill: null };
    const onAbort = () => cancel(aborted());
    const timer = setTimeout(() => cancel(new AdapterError('TIMEOUT', 'OCR did not finish in time.')), Math.max(1, deadline - Date.now()));
    job.finish = (error, value) => {
      if (job.settled) return;
      job.settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      job.png = null;
      if (error) reject(error); else resolve(value);
    };
    function cancel(error) {
      if (job.settled) return;
      const index = queue.indexOf(job);
      job.finish(error);
      if (index >= 0) queue.splice(index, 1);
      else if (running === job) { void stopOcr(); job.kill?.(error); }
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    queue.push(job);
    void pump();
    return undefined;
  });
}
