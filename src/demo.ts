// The local review page. It listens on 127.0.0.1 only and keeps the last file in memory.
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extractRecords, type ExtractProgress } from './documents/extract.js';
import { rankTables, suggestMapping } from './engine.js';
import { AdapterError } from './errors.js';
import { DEFAULT_LIMITS } from './limits.js';
import { applyMapping, approveMapping, previewMapping } from './mapping.js';
import { acceptProposal, proposeSchema } from './propose.js';
import { readDocument } from './read.js';
import { tableNames } from './table-names.js';
import type { ModelProvider, Table } from './types.js';
import { Meter } from './usage.js';

const FILES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/styles.css': ['styles.css', 'text/css']
};
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store'
};
const MAX_JSON = 32 * 1024 * 1024;

async function bodyOf(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    if ((size += chunk.length) > limit) throw new AdapterError('FILE_TOO_LARGE', `The file is larger than ${limit} bytes.`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function startDemo({ port = 4310, provider: given, signal }: { port?: number; provider?: ModelProvider; signal?: AbortSignal } = {}): Promise<{ url: string; closed: Promise<void> }> {
  // The page shows all calls since its start, also those of a request that failed.
  const meter = new Meter(), provider = given && meter.wrap(given);
  let file: { bytes: Uint8Array; fileName: string } | null = null;
  let tables: Table[] = [];
  // A second tab opens its own file, so each request says which file it means.
  let opened = 0;
  let progress: ExtractProgress | null = null;
  const tableOf = (id: unknown): Table => {
    const table = tables.find(item => item.id === id);
    if (!table) throw new AdapterError('INVALID_INPUT', 'Open the file again.');
    return table;
  };

  const actions: Record<string, (input: any, signal: AbortSignal) => Promise<unknown>> = {
    accept: async ({ proposal }) => acceptProposal(proposal),
    async rank({ schema }) { return tables.length > 1 ? (await rankTables(schema, tables)).map(({ table }) => table.id) : tables.map(table => table.id); },
    suggest: async ({ schema, table, share }, stop) => suggestMapping({ schema, table: tableOf(table), signal: stop, ...(provider ? { provider, share } : {}) }),
    preview: async ({ schema, table, mapping }, stop) => previewMapping({ schema, table: tableOf(table), mapping, signal: stop }),
    async convert({ schema, table, mapping, reviewed, valuesReviewed }, stop) {
      const approved = approveMapping({ schema, table: tableOf(table), mapping, reviewed });
      return { approved, result: await applyMapping({ schema, table: tableOf(table), approved, valuesReviewed: valuesReviewed === true, signal: stop }) };
    },
    async extract({ schema, assume, sendDocument, pages }, stop) {
      if (!file) throw new AdapterError('INVALID_INPUT', 'Open the file again.');
      if (!provider) throw new AdapterError('PROVIDER_REQUIRED', 'Start the page with --ai openai to read receipts, quotes and invoices.');
      try { return await extractRecords(file, { schema, provider, assume, sendDocument: sendDocument === true, pages, signal: stop, onProgress: now => { progress = now; } }); } finally { progress = null; }
    }
  };

  async function answer(request: IncomingMessage, url: URL, stop: AbortSignal): Promise<unknown> {
    const name = url.pathname.slice('/api/'.length);
    if (name === 'state') return { model: provider?.name ?? null, progress, usage: meter.total };
    const query = url.searchParams;
    const fileName = query.get('name') ?? '';
    const consent = provider && query.get('send') === 'true' ? { readImages: { provider, sendDocument: true } } : {};
    if (name === 'propose') {
      const bytes = await bodyOf(request, DEFAULT_LIMITS.maxInputBytes);
      return proposeSchema({ bytes, fileName }, { signal: stop, ...consent, ...(provider ? { provider, share: (query.get('share') ?? 'masked') as 'masked' } : {}) });
    }
    if (name === 'open') {
      const next = { bytes: await bodyOf(request, DEFAULT_LIMITS.maxInputBytes), fileName };
      const document = query.get('read') === 'false' ? null : await readDocument(next, { signal: stop, ...consent });
      [file, tables] = [next, document?.tables ?? []];
      opened += 1;
      if (!document) return { opened, tables: [] };
      const names = tableNames(tables);
      return {
        opened,
        warnings: document.warnings, skipped: document.skipped, reason: document.noRecordsReason,
        tables: tables.map(({ id, columns, rows, review, headerSuspect, notes }, index) => ({ id, label: names[index], columns, review, headerSuspect, notes, count: rows.length, sample: rows.slice(0, 5).map(row => row.cells) }))
      };
    }
    const action = Object.hasOwn(actions, name) ? actions[name] : undefined;
    if (!action) return undefined;
    let input: unknown;
    try { input = JSON.parse((await bodyOf(request, MAX_JSON)).toString('utf8')); } catch (error) { throw error instanceof AdapterError ? error : new AdapterError('INVALID_INPUT', 'The request is not valid JSON.'); }
    if (!input || typeof input !== 'object') throw new AdapterError('INVALID_INPUT', 'The request is not a JSON object.');
    if (name !== 'accept' && (input as { opened?: unknown }).opened !== opened) throw new AdapterError('INVALID_INPUT', 'Another file was opened after this one. Open the file again.');
    return action(input, stop);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const send = (status: number, type: string, body: string | Buffer): void => { response.writeHead(status, { ...HEADERS, 'content-type': `${type}; charset=utf-8` }).end(body); };
    const { port: open } = server.address() as AddressInfo;
    // A page on the internet can point its own name at 127.0.0.1, and can post to a local port.
    if (![`127.0.0.1:${open}`, `localhost:${open}`].includes(request.headers.host ?? '')) return send(403, 'text/plain', 'Open the page at 127.0.0.1.');
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (!url.pathname.startsWith('/api/')) {
      const entry = Object.hasOwn(FILES, url.pathname) ? FILES[url.pathname] : undefined;
      if (request.method !== 'GET' || !entry) return send(404, 'text/plain', 'Not found.');
      return send(200, entry[1], await readFile(new URL(`../demo/${entry[0]}`, import.meta.url)));
    }
    if (request.method !== 'POST' || request.headers['x-schema-adapter'] !== '1') return send(403, 'text/plain', 'Use the page to call this address.');
    const stop = new AbortController();
    response.once('close', () => stop.abort());
    try {
      const result = await answer(request, url, stop.signal);
      if (result === undefined) return send(404, 'text/plain', 'Not found.');
      send(200, 'application/json', JSON.stringify(result));
    } catch (error) {
      const known = error instanceof AdapterError ? error : new AdapterError('WORKER_FAILED', 'Something went wrong. The terminal shows the details.');
      if (known !== error) console.error(error);
      if (!response.destroyed) send(400, 'application/json', JSON.stringify({ code: known.code, message: known.message, problems: known.problems }));
    }
  }

  const server = createServer((request, response) => { handle(request, response).catch(error => { console.error(error); response.destroy(); }); });
  await new Promise<void>((resolve, reject) => {
    server.once('error', error => reject(new AdapterError('INVALID_INPUT', `The page cannot start: ${error.message}. Use --port to choose a different port.`, { cause: error })));
    server.listen(port, '127.0.0.1', resolve);
  });
  const closed = new Promise<void>(resolve => server.once('close', () => resolve()));
  const close = (): void => { server.close(); server.closeAllConnections(); };
  if (signal?.aborted) close(); else signal?.addEventListener('abort', close, { once: true });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, closed };
}
