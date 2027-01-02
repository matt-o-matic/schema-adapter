import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { checkSignature, fileFormat, isImage } from './convert/signatures.js';
import { AdapterError, throwIfAborted } from './errors.js';
import { resolveLimits } from './limits.js';
import { runTask } from './pool.js';
import { readImageTables, requireConsent, type ReadImages } from './image-tables.js';
import { SCAN_REVIEW } from './lists.js';
import { readPageTables, type ReadPages } from './page-reader.js';
import type { PagePieces } from './pdf-tables.js';
import { readSheetTables, type ReadSheets } from './sheet-reader.js';
import type { Sheet } from './sheet-tables.js';
import { buildTables, checkTableLimits, joinPages, type HeaderRows, type RawTable } from './tables.js';
import type { Limits, ModelProvider, Table, Usage } from './types.js';
import { Meter, type OnUsage } from './usage.js';

/** A path, or the bytes of an upload with its file name. */
export type FileInput = string | { bytes: Uint8Array; fileName: string; contentType?: string };

export interface ReadOptions {
  /** Overrides for the default limits. A file over a limit is an error, never a shortened result. */
  limits?: Partial<Limits>;
  /** Corrects a header: the table label or id, with a row number or `'none'`. */
  headerRows?: HeaderRows;
  /** Reads the text of images and scanned pages on this computer. Text only, not tables. */
  ocr?: boolean;
  /** Reads tables from images and scanned pages with a provider. Every value needs a review. */
  readImages?: ReadImages;
  /** Reads the tables of PDF pages with text together with a provider. The provider tells what belongs together, and every value comes from the text of the file. */
  readPages?: ReadPages;
  /** Reads the layout of the sheets of XLSX, XLSM, CSV and TSV files together with a provider. The provider tells what each row and column is, and every value comes from the file. */
  readSheets?: ReadSheets;
  /** Gets the tokens of each provider call when it ends, also if this function throws later. It must not throw. */
  onUsage?: OnUsage;
  signal?: AbortSignal;
}

export interface DocumentResult {
  fileName: string;
  format: string;
  /** Tables with at least two columns and one data row. */
  tables: Table[];
  /** Tables that were left out, with the reason. */
  skipped: { label: string; reason: string }[];
  /** The text of the document. Long sheets are shown as a preview here; `tables` has every row. */
  markdown: string;
  warnings: string[];
  /** Why `tables` is empty, or null. */
  noRecordsReason: string | null;
  /** The tokens of every provider call, also of the calls that failed. */
  usage: Usage;
}

export interface LoadedFile { bytes: Uint8Array; fileName: string; format: string }

export async function loadFile(input: FileInput, limits: Limits): Promise<LoadedFile> {
  let bytes: Uint8Array, fileName: string, contentType: string | undefined;
  if (typeof input === 'string') {
    try { bytes = await readFile(input); } catch (cause) { throw new AdapterError('INVALID_INPUT', `The file ${path.basename(input)} cannot be opened.`, { cause }); }
    fileName = path.basename(input);
  } else if (input && input.bytes instanceof Uint8Array && typeof input.fileName === 'string') ({ bytes, fileName, contentType } = input);
  else throw new AdapterError('INVALID_INPUT', 'Pass a path, or { bytes, fileName } with bytes as a Uint8Array.');
  const format = fileFormat(fileName, contentType);
  if (!format) throw new AdapterError('UNSUPPORTED_FILE', `${fileName}: use DOCX, XLSX, XLSM, PPTX, PDF, CSV, TSV, JSON, HTML, Markdown, text, PNG, JPEG, WebP or GIF.`);
  if (!bytes.byteLength) throw new AdapterError('EMPTY_FILE', `${fileName} is empty.`);
  if (bytes.byteLength > limits.maxInputBytes) throw new AdapterError('FILE_TOO_LARGE', `${fileName} is larger than ${limits.maxInputBytes} bytes. Raise limits.maxInputBytes to accept it.`);
  checkSignature(bytes, format, fileName);
  return { bytes, fileName, format };
}

export interface Extracted {
  markdown: string;
  warnings: string[];
  tables: Table[];
  skipped: { label: string; reason: string }[];
  inspection: { signals: Record<string, number> } | null;
  blankPages: number[];
  pageCount: number | null;
  /** Why repeated entries in a document gave no rows. */
  listReason: string | null;
  /** How many tables the file has, with the ones that were left out. */
  found: number;
  /** With `withPieces`: the tables of each PDF page before they are joined, the numbered text of the pages, and the scans with a text layer. */
  single: RawTable[];
  pieces: PagePieces[];
  scannedPages: number[];
  /** With `withSheets`: each sheet as it is in the file, and the tables that the rules find in it. */
  sheets: { sheet: Sheet; tables: Table[]; skipped: { label: string; reason: string }[] }[];
}

export const extractFile = (file: LoadedFile, limits: Limits, options: Pick<ReadOptions, 'headerRows' | 'readPages' | 'readSheets' | 'signal'>): Promise<Extracted> =>
  runTask<Extracted>('extract', { bytes: file.bytes, format: file.format, limits, headerRows: options.headerRows, withPieces: Boolean(options.readPages), withSheets: Boolean(options.readSheets) }, { timeoutMs: limits.timeoutMs, maxMemoryMb: limits.maxMemoryMb, signal: options.signal });

const list = (pages: number[]): string => pages.length > 12 ? `${pages.slice(0, 12).join(', ')} and ${pages.length - 12} more` : pages.join(', ');

/** Puts the tables of all sheets together. A sheet without an answer that fits keeps the tables of the rules. */
function joinSheets(sheets: Extracted['sheets'], read: Awaited<ReturnType<typeof readSheetTables>>, limits: Limits): Pick<Extracted, 'tables' | 'skipped' | 'found'> {
  const tables: Table[] = [], skipped: Extracted['skipped'] = [];
  sheets.forEach((own, index) => {
    const built = read.sheets[index] ?? own;
    for (const table of built.tables) {
      const id = `T${tables.length + skipped.length + 1}`;
      tables.push({ ...table, id, label: table.label === table.id ? id : table.label, review: read.reviews[index] ?? table.review });
    }
    skipped.push(...built.skipped);
  });
  // A table with a price for each size has more rows than the sheet.
  checkTableLimits(tables.map(({ columns, rows }) => ({ rows: [columns, ...rows.map(({ cells }) => cells)] })), limits);
  return { tables, skipped, found: tables.length + skipped.length };
}

/** Reads a file into tables. Everything runs on this computer, unless you pass `readImages`, `readPages` or `readSheets`. */
export async function readDocument(input: FileInput, options: ReadOptions = {}): Promise<DocumentResult> {
  const limits = resolveLimits(options.limits);
  if (options.readImages) requireConsent(options.readImages.provider, options.readImages.sendDocument);
  if (options.readPages) requireConsent(options.readPages.provider, options.readPages.sendDocument);
  if (options.readSheets) requireConsent(options.readSheets.provider, options.readSheets.sendDocument);
  const meter = new Meter(options.onUsage);
  const metered = <T extends { provider: ModelProvider }>(reader: T): T => ({ ...reader, provider: meter.wrap(reader.provider) });
  throwIfAborted(options.signal);
  const file = await loadFile(input, limits);
  const warnings: string[] = [];
  let markdown = '';
  let extracted: Extracted | null = null;
  let imagePages: number[] = [];
  if (!isImage(file.format)) {
    extracted = await extractFile(file, limits, options);
    markdown = extracted.markdown;
    warnings.push(...extracted.warnings);
    imagePages = extracted.blankPages;
  }
  if (options.readPages && extracted?.pieces.length) {
    const read = await readPageTables(file, extracted.pieces, extracted.single, limits, metered(options.readPages), options.signal);
    if (read.tables) {
      checkTableLimits(read.tables, limits);
      const scanned = new Set<number | null | undefined>(extracted.scannedPages);
      const joined = joinPages(read.tables.map(table => scanned.has(table.page) ? { ...table, review: SCAN_REVIEW } : table));
      const built = buildTables(joined, options.headerRows);
      extracted = { ...extracted, ...built, found: built.tables.length + built.skipped.length };
    }
    warnings.push(...read.warnings);
  }
  if (options.readSheets && extracted?.sheets.length) {
    const read = await readSheetTables(extracted.sheets.map(({ sheet }) => sheet), extracted.sheets.map(({ tables }) => tables), metered(options.readSheets), limits, options.headerRows, options.signal);
    extracted = { ...extracted, ...joinSheets(extracted.sheets, read, limits) };
    warnings.push(...read.warnings);
  }
  const tables = [...extracted?.tables ?? []];
  const skipped = [...extracted?.skipped ?? []];
  const readable = isImage(file.format) || imagePages.length > 0;
  if (options.readImages && readable) {
    const read = await readImageTables(file, isImage(file.format) ? [1] : imagePages, limits, metered(options.readImages), options.signal);
    const built = buildTables(read.tables, options.headerRows, extracted?.found ?? 0);
    tables.push(...built.tables);
    skipped.push(...built.skipped);
    warnings.push(...read.warnings);
  }
  if (options.ocr) {
    const { readImageText } = await import('./image-text.js');
    const read = await readImageText(file, imagePages, limits, options.signal);
    markdown = [markdown, read.markdown].filter(Boolean).join('\n\n');
    warnings.push(...read.warnings);
  } else {
    if (imagePages.length && !options.readImages) warnings.push(`Pages without text: ${list(imagePages)}. They can be scans. Turn on ocr or readImages.`);
    const pictures = extracted?.inspection?.signals.embeddedImages ?? 0;
    if (pictures) warnings.push(`The file has ${pictures} pictures that were not read.`);
  }
  if (!markdown.trim() && !tables.length && !(options.readImages && readable)) {
    throw new AdapterError('NO_READABLE_TEXT', `${file.fileName} has no text that can be read. For an image or a scan, pass ocr: true for text, or readImages for tables.`);
  }
  const noRecordsReason = tables.length ? null
    : skipped.length ? skipped.length === 1 ? 'The file has a table, but it does not have two columns and a data row.' : `The file has ${skipped.length} tables, but none has two columns and a data row.`
      : options.readImages && readable ? 'The provider found no table in the images.'
      : isImage(file.format) || (imagePages.length && imagePages.length === extracted?.pageCount) ? 'OCR gives text and not tables. Use readImages to read tables from an image.'
        : extracted?.listReason ?? 'No table and no steady list was found in this file.';
  for (const { message } of tables.filter(table => table.review && table.kind !== 'image').map(table => table.review!)) if (!warnings.includes(message)) warnings.push(message);
  return { fileName: file.fileName, format: file.format, tables, skipped, markdown, warnings, noRecordsReason, usage: meter.total };
}
