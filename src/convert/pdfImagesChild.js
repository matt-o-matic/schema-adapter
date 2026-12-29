// Child process for scanned-PDF page images (forked by ocr.js with --max-old-space-size).
// PDF.js decodes every image of a page inside getOperatorList(), before any budget check,
// and decoded pixels live in external buffers that V8 heap limits do not bound. Running
// the extraction here keeps that memory out of the caller's process:
//   - the decode runs in a worker thread (pdfImagesWorker.js), so this process's main
//     thread stays free to watch the whole process's resident memory;
//   - when RSS passes the limit, the process reports it and exits; the parent also kills
//     it on timeout, abort or silence.
// Protocol with the parent (advanced IPC serialization, so pixel buffers are not JSON):
//   parent -> { type: 'start', workerData }      child -> { type: 'image', ... } | 'done' | 'error' | 'memory'
//   parent -> 'next' after each image
import { Worker } from 'node:worker_threads';

const maxRssBytes = Math.max(1, Number(process.env.PDF_IMAGES_MAX_RSS_BYTES) || 768 * 1024 * 1024);
let peakRss = 0;
let exiting = false;

function exitWith(message, code) {
  if (exiting) return;
  exiting = true;
  const hardExit = setTimeout(() => process.exit(code), 200);
  try {
    process.send(message, () => { clearTimeout(hardExit); process.exit(code); });
  } catch {
    process.exit(code);
  }
}

const watchdog = setInterval(() => {
  const rss = process.memoryUsage.rss();
  if (rss > peakRss) peakRss = rss;
  if (rss > maxRssBytes) exitWith({ type: 'memory', rss, limit: maxRssBytes }, 3);
}, 10);

// Exit if the parent goes away.
process.on('disconnect', () => process.exit(0));

process.once('message', message => {
  if (message?.type !== 'start') return exitWith({ type: 'error', message: 'bad start message' }, 1);
  const worker = new Worker(new URL('./pdfImagesWorker.js', import.meta.url), {
    workerData: message.workerData,
    resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 }
  });
  process.on('message', m => { if (m === 'next') worker.postMessage('next'); });
  worker.on('message', m => {
    if (m?.type === 'image') {
      process.send(m);
    } else if (m?.type === 'done') {
      clearInterval(watchdog);
      exitWith({ ...m, peakRss: Math.max(peakRss, process.memoryUsage.rss()) }, 0);
    } else {
      exitWith({ type: 'error', message: m?.message || 'PDF image extraction failed' }, 1);
    }
  });
  worker.on('error', error => exitWith({ type: 'error', message: error?.message || String(error) }, 1));
  worker.on('exit', code => { if (!exiting) exitWith({ type: 'error', message: `worker exited (${code})` }, 1); });
});
