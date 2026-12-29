import { Worker } from 'node:worker_threads';
import { AdapterError, toAdapterError } from './errors.js';

export interface TaskOptions { timeoutMs: number; maxMemoryMb: number; signal?: AbortSignal }

/** Runs one task in its own worker thread and stops the thread when it ends, times out or is canceled. */
export function runTask<T>(task: string, input: unknown, { timeoutMs, maxMemoryMb, signal }: TaskOptions): Promise<T> {
  for (const [name, value] of Object.entries({ timeoutMs, maxMemoryMb })) {
    if (!Number.isSafeInteger(value) || value <= 0) return Promise.reject(new AdapterError('INVALID_LIMIT', `${name} must be a positive whole number.`));
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AdapterError('ABORTED', 'The work was canceled.', { cause: signal.reason }));
    const worker = new Worker(new URL('./worker.js', import.meta.url), {
      workerData: { task, input },
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: maxMemoryMb, maxYoungGenerationSizeMb: 64 }
    });
    let settled = false;
    const finish = (error: AdapterError | null, value?: T): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      void worker.terminate();
      if (error) reject(error); else resolve(value as T);
    };
    const onAbort = (): void => finish(new AdapterError('ABORTED', 'The work was canceled.', { cause: signal!.reason }));
    const timer = setTimeout(() => finish(new AdapterError('TIMEOUT', `The work did not finish in ${timeoutMs} ms.`)), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.once('message', ({ error, result }) => finish(error ? toAdapterError(error, task === 'extract' || task === 'lines' ? 'INVALID_FILE' : 'WORKER_FAILED') : null, result));
    worker.once('error', error => finish((error as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY'
      ? new AdapterError('LIMIT_EXCEEDED', `The work needs more than ${maxMemoryMb} MB of memory. Raise limits.maxMemoryMb or split the file.`)
      : new AdapterError('WORKER_FAILED', /MODULE_NOT_FOUND$/.test((error as NodeJS.ErrnoException).code ?? '') ? 'The worker could not start, because a file of the package or of a dependency is missing. Install the package again.' : 'The worker stopped with an error.', { cause: error })));
    worker.once('exit', () => finish(new AdapterError('WORKER_FAILED', 'The worker stopped before it returned a result.')));
    return undefined;
  });
}
