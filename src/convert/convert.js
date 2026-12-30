// Runs inside the extraction worker. Spreadsheet, CSV and JSON inputs return their rows
// directly, so their data never depends on Markdown.
import { posix as path } from 'node:path';
import { openArchive } from './archive.js';
import { wordXmlToMarkdown, markdownTable, stripInertOfficeXml, decodeEntities } from './office-markdown.js';
import { dropPrefix, parseSharedStrings, parseStyles, readWorksheet } from './xlsx.js';
import { pageLines, pagePieces, pageToMarkdown } from '../pdf-tables.js';
import { collectRules } from '../pdf-rules.js';
import { unseenText, withoutUnseen } from '../pdf-unseen.js';
import { splitRow } from './markdown-tables.js';
import { detectEmbeddedMedia } from './officeMedia.js';

const EXTERNAL_LINK_NOTE = 'External links were ignored. Cached values from linked workbooks may be out of date.';
const PREVIEW_ROWS = 200;

function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function attributes(xml) {
  return Object.fromEntries([...xml.matchAll(/([\w:]+)\s*=\s*(["'])(.*?)\2/gs)].map(m => [m[1], decodeEntities(m[3])]));
}
function relationships(xml, base) {
  const map = new Map();
  for (const [tag] of xml.matchAll(/<Relationship\s[^>]*\/?\s*>/g)) {
    const a = attributes(tag);
    if (a.TargetMode === 'External' || !a.Target || !a.Id) continue;
    const target = a.Target.startsWith('/') ? a.Target.slice(1) : path.normalize(path.join(base, a.Target));
    if (!target.startsWith('../')) map.set(a.Id, target);
  }
  return map;
}

async function office(bytes, type, limits, warnings, withLooks) {
  if (Buffer.from(bytes).readUInt32LE(0) !== 0x04034b50) fail('INVALID_FILE', 'The Office file is not a valid document container.');
  const directory = await openArchive(bytes);
  if (directory.files.length > limits.maxArchiveEntries) fail('LIMIT_EXCEEDED', 'The document contains too many archive entries.');
  const entries = new Map();
  let expanded = 0;
  for (const entry of directory.files) {
    const size = entry.uncompressedSize;
    if (!Number.isSafeInteger(size) || size < 0 || (expanded += size) > limits.maxExpandedBytes) fail('LIMIT_EXCEEDED', 'The expanded document exceeds the size limit.');
    if (entry.path.length > 512 || /[\\\0]/.test(entry.path) || entry.path.startsWith('/') || entry.path.split('/').includes('..') || entries.has(entry.path)) fail('INVALID_FILE', 'The document contains invalid archive paths.');
    if (entry.flags & 1) fail('ENCRYPTED_FILE', 'Encrypted documents are not supported.');
    if (/(?:vbaProject|macrosheet)/i.test(entry.path)) {
      if (type !== 'xlsm') fail('ACTIVE_CONTENT', 'Macro-enabled content is not supported in this file type.');
      if (!warnings.includes('Macros were ignored.')) warnings.push('Macros were ignored.');
    }
    if (/(?:externalLink|externalConnections)/i.test(entry.path) && !warnings.includes(EXTERNAL_LINK_NOTE)) warnings.push(EXTERNAL_LINK_NOTE);
    entries.set(entry.path, entry);
  }
  const primary = type === 'docx' ? 'word/document.xml' : type === 'pptx' ? 'ppt/presentation.xml' : 'xl/workbook.xml';
  if (!entries.has('[Content_Types].xml') || !entries.has(primary)) fail('INVALID_FILE', 'The Office file is missing required document parts.');
  const inspection = detectEmbeddedMedia([...entries.keys()], type);
  let xmlBytes = 0;
  const cache = new Map();
  const read = async name => {
    if (cache.has(name)) return cache.get(name);
    const entry = entries.get(name);
    if (!entry) return '';
    if ((xmlBytes += entry.uncompressedSize) > limits.maxXmlBytes) fail('LIMIT_EXCEEDED', 'The document XML exceeds the extraction limit.');
    const chunks = [];
    let actual = 0;
    for await (const chunk of entry.stream()) {
      if ((actual += chunk.length) > entry.uncompressedSize || actual > limits.maxXmlBytes) fail('LIMIT_EXCEEDED', 'The expanded document exceeds its declared size.');
      chunks.push(chunk);
    }
    const xml = Buffer.concat(chunks).toString('utf8');
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) fail('INVALID_FILE', 'Document XML entities are not supported.');
    const plain = name.startsWith('xl/') ? dropPrefix(xml) : xml;
    cache.set(name, plain);
    return plain;
  };
  if (type === 'docx') {
    const names = [primary, ...[...entries.keys()].filter(name => /^word\/(header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/i.test(name)).sort()];
    const parts = [];
    for (const name of names) {
      const xml = await read(name);
      const text = wordXmlToMarkdown(xml) ?? stripInertOfficeXml(xml);
      if (text) parts.push(name === primary ? text : `## ${path.basename(name, '.xml')}\n\n${text}`);
    }
    return { markdown: parts.join('\n\n'), tables: [], inspection };
  }
  if (type === 'pptx') {
    const rels = relationships(await read('ppt/_rels/presentation.xml.rels'), 'ppt');
    const presentation = await read(primary);
    const slides = [...presentation.matchAll(/<p:sldId\s[^>]*>/g)].map(([tag]) => rels.get(attributes(tag)['r:id']));
    if (!slides.length || slides.some(name => !name || !entries.has(name))) fail('INVALID_FILE', 'The presentation slide relationships are missing.');
    if (slides.length > limits.maxPages) fail('LIMIT_EXCEEDED', 'The presentation exceeds the slide limit.');
    const parts = [];
    for (const [index, name] of slides.entries()) {
      const slide = await read(name);
      parts.push(`## Slide ${index + 1}\n\n${drawingText(slide)}`);
      const slideRels = relationships(await read(`${path.dirname(name)}/_rels/${path.basename(name)}.rels`), path.dirname(name));
      for (const target of slideRels.values()) {
        if (!/^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(target)) continue;
        const notes = (await read(target)).replace(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g, shape => /<p:ph\b[^>]*type=["'](?:sldNum|hdr|ftr|dt)["']/.test(shape) ? '' : shape);
        const text = drawingText(notes);
        if (text) parts.push(`### Speaker notes\n\n${text}`);
      }
    }
    return { markdown: parts.join('\n\n'), tables: [], inspection };
  }
  const workbook = await read(primary);
  const rels = relationships(await read('xl/_rels/workbook.xml.rels'), 'xl');
  const shared = parseSharedStrings(await read([...rels.values()].find(name => /sharedStrings\.xml$/i.test(name)) ?? 'xl/sharedStrings.xml'));
  const styles = parseStyles(await read([...rels.values()].find(name => /styles\.xml$/i.test(name)) ?? 'xl/styles.xml'));
  const date1904 = /date1904\s*=\s*["'](?:1|true)["']/i.test(workbook);
  const sheets = [...workbook.matchAll(/<sheet\s[^>]*>/g)].map(([tag]) => attributes(tag));
  const parts = [];
  const tables = [];
  const budget = { cells: 0, rows: 0 };
  // Some programs use another prefix than r: for the relationship.
  const partOf = sheet => rels.get(sheet['r:id'] ?? Object.entries(sheet).find(([name]) => /^(?!xmlns:)\w+:id$/.test(name))?.[1]);
  if (!sheets.some(sheet => entries.has(partOf(sheet)))) fail('INVALID_FILE', 'A workbook sheet relationship is missing.');
  for (const sheet of sheets) {
    const name = partOf(sheet);
    if (!name || !entries.has(name)) { warnings.push(`The sheet ${sheet.name} is not in the file. The other sheets were read.`); continue; }
    if (!/^xl\/worksheets\//.test(name)) { warnings.push(`Non-worksheet sheet ignored: ${sheet.name}`); continue; }
    const notes = [];
    const grid = readWorksheet(await read(name), { shared, styles, date1904, limits, budget, fail, notes, withLooks });
    cache.delete(name);
    if (!grid) continue;
    const heading = sheet.name || 'Sheet';
    if (/^(hidden|veryHidden)$/.test(sheet.state ?? '')) notes.push('This sheet is hidden in the workbook.');
    if (grid.unreadable) notes.push(`${grid.unreadable} cells have a formula with no saved result, or are damaged. They show as #VALUE!. Open and save the file in a spreadsheet program.`);
    if (grid.mergedDown) notes.push('Cells that are merged down a column were repeated on each row that they cover.');
    parts.push(`## ${heading}\n\n${preview(grid.rows)}`);
    tables.push({ heading, sheet: heading, kind: 'sheet', rows: grid.rows, rowNumbers: grid.rowNumbers, faces: grid.faces, money: grid.money, merges: grid.merges, notes, ...(withLooks ? { looks: grid.looks, covers: grid.covers } : {}) });
  }
  return { markdown: parts.join('\n\n'), tables, inspection };
}

const preview = rows => markdownTable(rows.slice(0, PREVIEW_ROWS)) + (rows.length > PREVIEW_ROWS ? `\n\n${rows.length - PREVIEW_ROWS} more rows are not in this preview.` : '');

function drawingText(xml) {
  const parts = [];
  const paragraph = p => [...p.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\s*\/>/g)].map(m => m[1] === undefined ? '\n' : decodeEntities(m[1])).join('');
  for (const [block] of xml.matchAll(/<a:tbl\b[^>]*>[\s\S]*?<\/a:tbl>|<a:p(?:\s[^>]*)?>[\s\S]*?<\/a:p>/g)) {
    if (block.startsWith('<a:tbl')) {
      const above = [];
      const rows = [...block.matchAll(/<a:tr\b[^>]*>[\s\S]*?<\/a:tr>/g)].map(([row]) => [...row.matchAll(/<a:tc\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:tc>)/g)].map(([, marks, cell], column) => {
        const text = [...(cell ?? '').matchAll(/<a:p(?:\s[^>]*)?>[\s\S]*?<\/a:p>/g)].map(([p]) => paragraph(p)).join(' ');
        return above[column] = /\bvMerge="(?:1|true)"/.test(marks) ? above[column] ?? '' : text;
      }));
      parts.push(markdownTable(rows, true));
    } else {
      const text = paragraph(block).trim();
      if (text) parts.push((/<a:bu(?:Char|AutoNum)\b/.test(block) ? '- ' : '') + text);
    }
  }
  return parts.filter(Boolean).join('\n\n');
}

async function openPdf(bytes, limits, options, use) {
  // PDF.js initializes a matrix even for text-only reads. Keep that path usable
  // when consumers omit its optional native canvas packages.
  globalThis.DOMMatrix ||= (await import('@thednp/dommatrix')).default;
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: Uint8Array.from(bytes), stopAtErrors: true, isEvalSupported: false, verbosity: pdfjs.VerbosityLevel.ERRORS, ...options });
  try {
    const document = await task.promise;
    if (document.numPages > limits.maxPages) fail('LIMIT_EXCEEDED', 'The PDF exceeds the page limit.');
    return await use(document, pdfjs);
  } catch (error) {
    if (error?.name === 'PasswordException') fail('ENCRYPTED_FILE', 'The PDF needs a password.');
    throw error;
  } finally { await task.destroy(); }
}

/** Turns page coordinates the right way up, with y from the bottom. A page can be stored on its side. */
function upright(page) {
  const { transform: [a, b, c, d, e, f], height } = page.getViewport({ scale: 1 });
  return [a, -b, c, -d, e, height - f];
}

/** The text of a page, upright. PDF.js already leaves out the text outside the page. */
function uprightItems(items, page) {
  const [a, b, c, d, e, f] = upright(page);
  const scale = Math.hypot(a, b) || 1;
  return items.map(item => {
    if (!Array.isArray(item.transform)) return item;
    const [p, q, r, s, x, y] = item.transform;
    const width = item.width * scale, height = item.height * scale;
    const transform = [a * p + c * q, b * p + d * q, a * r + c * s, b * r + d * s, a * x + c * y + e, b * x + d * y + f];
    return { ...item, width, height, transform };
  });
}

/** The drawn lines of each page, and the pages with invisible text. Large images are left out, so this pass reads only the drawing commands. */
const drawnPages = (bytes, limits) => openPdf(bytes, limits, { stopAtErrors: false, maxImageSize: 1 }, async (document, { OPS }) => {
  const pages = [];
  for (let number = 1; number <= document.numPages; number++) {
    const page = await document.getPage(number);
    const operators = await page.getOperatorList();
    const { fnArray, argsArray } = operators;
    const { width, height } = page.getViewport({ scale: 1 });
    pages.push({ rules: collectRules(operators, OPS, upright(page), { width, height }), unseen: unseenText(operators, OPS, upright(page)), hidden: fnArray.some((fn, index) => fn === OPS.setTextRenderingMode && [3, 7].includes(argsArray[index]?.[0])) });
    page.cleanup();
  }
  return pages;
});

const pdf = (bytes, limits, warnings, drawn, withPieces) => openPdf(bytes, limits, {}, async document => {
  const pages = [];
  const pieces = [];
  const tablePages = [];
  const heads = [];
  const blankPages = [];
  let total = 0;
  let previous = null;
  for (let number = 1; number <= document.numPages; number++) {
    const page = await document.getPage(number);
    const content = await page.getTextContent();
    const items = withoutUnseen(uprightItems(content.items, page), drawn[number - 1]?.unseen ?? []);
    const { text, tableCount, heads: found, unread, last } = pageToMarkdown(items, previous, drawn[number - 1]?.rules);
    if (withPieces && text) { const { width, height } = page.getViewport({ scale: 1 }); pieces.push(pagePieces(items, number, width, height, drawn[number - 1]?.rules)); }
    previous = last;
    if (unread && !withPieces) warnings.push(`Page ${number} has ${unread} lines in columns that were not read as a table. Compare it with the original.`);
    if (tableCount) tablePages.push(number);
    heads.push(...found.map(head => ({ ...head, page: number })));
    if (text) pages.push(`## Page ${number}\n\n${text}`);
    else blankPages.push(number);
    if ((total += Buffer.byteLength(text)) > limits.maxMarkdownBytes) fail('LIMIT_EXCEEDED', 'The extracted text exceeds the output limit.');
    page.cleanup();
  }
  if (tablePages.length && !withPieces) warnings.push(`Tables on ${tablePages.length === 1 ? 'page' : 'pages'} ${tablePages.join(', ')} were rebuilt from text positions. Check them against the original.`);
  return { markdown: pages.join('\n\n'), blankPages, heads, pageCount: document.numPages, pieces };
});

/**
 * The lines of each PDF page, with positions. `hidden` marks a page with invisible text: a scan
 * with an OCR layer. That text is a guess of the scanner, so the page is read as an image.
 */
const pdfLines = async (bytes, limits, wanted) => {
  const pages = await openPdf(bytes, limits, {}, async document => {
    const pages = [];
    let total = 0;
    for (let number = 1; number <= document.numPages; number++) {
      if (wanted && !wanted.includes(number)) continue;
      const page = await document.getPage(number);
      const lines = pageLines((await page.getTextContent()).items);
      for (const line of lines) for (const segment of line) total += segment.text.length;
      if (total > limits.maxMarkdownBytes) fail('LIMIT_EXCEEDED', 'The extracted text exceeds the output limit.');
      pages.push({ page: number, lines, hidden: false });
      page.cleanup();
    }
    return pages;
  });
  const hidden = await hiddenPages(bytes, limits, pages.filter(entry => entry.lines.length).map(entry => entry.page));
  for (const entry of pages) entry.hidden = hidden.includes(entry.page);
  return pages;
};

/** The pages with invisible text. Large images are left out, so this pass reads only the drawing commands. */
const hiddenPages = (bytes, limits, numbers) => !numbers.length ? [] : openPdf(bytes, limits, { stopAtErrors: false, maxImageSize: 1 }, async (document, { OPS }) => {
  const found = [];
  for (const number of numbers) {
    const page = await document.getPage(number);
    const { fnArray, argsArray } = await page.getOperatorList();
    if (fnArray.some((fn, index) => fn === OPS.setTextRenderingMode && [3, 7].includes(argsArray[index]?.[0]))) found.push(number);
    page.cleanup();
  }
  return found;
});

/** The lines of any text file, in the same form as a PDF page. Table cells get x positions by column. */
export async function documentLines({ bytes, format, limits, pages }) {
  if (format === 'pdf') return pdfLines(bytes, limits, pages);
  const { markdown, tables, clipped } = await convert({ bytes, format, limits });
  if (clipped || (format === 'json' && markdown.length > 20_000)) fail('LIMIT_EXCEEDED', 'The extracted text is over limits.maxMarkdownBytes.');
  if (tables.some(table => table.rows.length > PREVIEW_ROWS)) fail('LIMIT_EXCEEDED', `This function reads documents with at most ${PREVIEW_ROWS} table rows. Use readDocument for a table.`);
  const lines = markdown.split('\n').filter(line => line.trim() && !/^\s*\|?\s*:?-{3,}/.test(line)).map(line => {
    const row = line.trim().startsWith('|');
    const parts = row ? splitRow(line, false) : line.replace(/^#{1,6}\s+/, '').split(/\t| {3,}/);
    return parts.map((text, index) => ({ text: text.replace(/\*\*|<\/?u>/g, '').replace(/\s+/g, ' ').trim(), x0: index * 100, x1: index * 100 + 90 })).filter(segment => segment.text);
  }).filter(line => line.length);
  return [{ page: 1, lines, hidden: false }];
}

function sniffDelimiter(text) {
  const sample = (text.includes('\n') ? text : text.slice(0, 100_000).replace(/\r/g, '\n')).split('\n', 25).filter(line => line.trim());
  if (!sample.length) return ',';
  const count = (line, delimiter) => {
    let quoted = false, total = 0;
    for (const c of line) {
      if (c === '"') quoted = !quoted;
      else if (c === delimiter && !quoted) total += 1;
    }
    return total;
  };
  let best = ',', bestScore = 0;
  for (const delimiter of [',', ';', '\t', '|']) {
    // A title line above the header has no delimiter, so the most usual count decides.
    const counts = sample.map(line => count(line, delimiter));
    const usual = counts.filter(Boolean).sort((a, b) => a - b);
    const first = usual[usual.length >> 1];
    if (!first) continue;
    const score = (counts.filter(n => n === first).length / counts.length) * Math.min(first, 8) + first / 1000;
    if (score > bestScore) { best = delimiter; bestScore = score; }
  }
  return best;
}

function delimited(text, delimiter, limits) {
  const rows = [];
  const rowNumbers = [];
  if (!text.includes('\n')) text = text.replace(/\r/g, '\n'); // the line ends of old Mac exports
  let row = [], start = 0, quoted = false, value = null, cells = 0, record = 0, blankSoFar = true;
  // `value` holds the text of a quoted field. An unquoted field is cut from the source in one piece.
  const endField = end => {
    const field = value === null ? text.slice(start, end).replace(/\r$/, '') : value + text.slice(start, end).replace(/\s+$/, '');
    row.push(field === '' ? null : field);
    value = null;
    if (++cells > limits.maxCells) fail('LIMIT_EXCEEDED', `The file has more than ${limits.maxCells} cells.`);
    if (row.length > limits.maxColumns) fail('LIMIT_EXCEEDED', `The file has more than ${limits.maxColumns} columns.`);
  };
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (i === start) blankSoFar = true;
    if (quoted) {
      if (c === undefined) fail('INVALID_FILE', 'The delimited file contains an unterminated quoted field.');
      if (c !== '"') continue;
      value += text.slice(start, i);
      if (text[i + 1] === '"') { value += '"'; i += 1; } else quoted = false;
      start = i + 1;
    } else if (c === '"' && value === null && blankSoFar) {
      // A quote opens a field only at its start. In 5" pipe it is an ordinary character.
      quoted = true;
      value = '';
      start = i + 1;
    } else if (c === delimiter || c === '\n' || c === undefined) {
      if (c === undefined && start === i && !row.length && value === null) break;
      endField(i);
      start = i + 1;
      if (c === delimiter) continue;
      record += 1;
      if (row.some(cell => cell !== null)) {
        rows.push(row);
        rowNumbers.push(record);
        if (rows.length > limits.maxRows) fail('LIMIT_EXCEEDED', `The file has more than ${limits.maxRows} rows.`);
      }
      row = [];
    } else if (c !== ' ' && c !== '\r') blankSoFar = false;
  }
  return { rows, rowNumbers };
}

function decodeText(bytes, warnings) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    warnings.push('The file is not UTF-8, so it was read as Windows-1252. Check accented characters.');
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const isRecord = item => Boolean(item) && typeof item === 'object' && !Array.isArray(item);

function flatten(value, prefix, out) {
  for (const [key, child] of Object.entries(value)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (isRecord(child)) flatten(child, name, out);
    else if (out.has(name)) fail('INVALID_FILE', `Two JSON fields have the same path: ${name}.`);
    else out.set(name, child === undefined ? null : Array.isArray(child) ? JSON.stringify(child) : child);
  }
  return out;
}

// JSON.parse rounds a number with more than about 15 digits. Its source text keeps every digit.
const exactNumbers = (_key, value, context) =>
  typeof value === 'number' && context?.source !== undefined && String(value) !== context.source
    && context.source.replace(/e.*$/i, '').replace(/\D/g, '').length > 15 ? context.source : value;

function jsonTables(value, limits) {
  const lists = Array.isArray(value) ? [[null, value]] : isRecord(value) ? Object.entries(value) : [];
  let cells = 0;
  return lists.filter(([, list]) => Array.isArray(list) && list.length && list.every(isRecord)).map(([heading, list]) => {
    const records = list.map(item => flatten(item, '', new Map()));
    const keys = [...new Set(records.flatMap(record => [...record.keys()]))];
    if (records.length > limits.maxRows) fail('LIMIT_EXCEEDED', `The file has more than ${limits.maxRows} rows.`);
    if (keys.length > limits.maxColumns) fail('LIMIT_EXCEEDED', `The file has more than ${limits.maxColumns} columns.`);
    if ((cells += keys.length * records.length) > limits.maxCells) fail('LIMIT_EXCEEDED', `The file has more than ${limits.maxCells} cells.`);
    return { heading, kind: 'json', keys, rows: records.map(record => keys.map(key => record.get(key) ?? null)) };
  });
}

/** Replaces each block from an opening tag to its closing tag, in one pass over the text. */
function replaceBlocks(text, open, close, replace) {
  // Only the letters A to Z, because the lower case of other letters can be longer.
  const lower = text.replace(/[A-Z]+/g, letters => letters.toLowerCase());
  let out = '', at = 0;
  for (;;) {
    open.lastIndex = at;
    const start = open.exec(text);
    const end = start ? lower.indexOf(close(start), open.lastIndex) : -1;
    if (end < 0) return out + text.slice(at);
    const stop = end + close(start).length;
    out += text.slice(at, start.index) + replace(text.slice(start.index, stop));
    at = stop;
  }
}

/** Runs `edit` on the text up to its last ">". A tag pattern cannot match after it, and would search the rest again for each "<". */
function editTags(text, edit) {
  const end = text.lastIndexOf('>') + 1;
  return edit(text.slice(0, end)) + text.slice(end);
}

/** After the last ">", a "<" is text and cannot open a tag. */
const closed = text => text.slice(0, text.lastIndexOf('>') + 1) + text.slice(text.lastIndexOf('>') + 1).replace(/</g, '&lt;');

function htmlTablesToMarkdown(html, maxColumns, keep) {
  return replaceBlocks(html, /<table\b[^>]*>/gi, () => '</table>', block => {
    const down = []; // for each column, { text, left } while a rowspan covers it
    const rows = [...block.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<\/tr>|<tr\b|<\/table>)/gi)].map(([, row]) => {
      const cells = [];
      const fromAbove = () => {
        while (down[cells.length]?.left > 0) {
          const span = down[cells.length];
          span.left -= 1;
          cells.push(span.text);
        }
      };
      for (const [, marks, body] of closed(row).matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)(?=<\/t[dh]>|<t[dh]\b|$)/gi)) {
        fromAbove();
        const span = name => Math.max(1, Number(new RegExp(`\\b${name}\\s*=\\s*["']?(\\d+)`, 'i').exec(marks)?.[1] ?? 1));
        const text = editTags(body, part => part.replace(/<\/?(?:br|p|div|li|ul|ol|h[1-6]|table|tr|td|section)\b[^>]*>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/&nbsp;/g, ' ');
        if (span('colspan') > maxColumns) fail('LIMIT_EXCEEDED', `The table has more than ${maxColumns} columns.`);
        const left = span('rowspan') - 1;
        for (let index = 0; index < span('colspan'); index++) {
          down[cells.length] = { text: index ? '' : decodeEntities(text), left };
          cells.push(index ? '' : decodeEntities(text));
        }
      }
      fromAbove();
      return cells;
    }).filter(cells => cells.length);
    return keep(markdownTable(rows, true));
  });
}

function htmlToMarkdown(text, maxColumns) {
  // Finished tables wait outside the text, so that nothing below changes a cell.
  const tables = [];
  const keep = markdown => markdown ? `\n\n\u0001${tables.push(markdown) - 1}\u0001\n\n` : '';
  const visible = replaceBlocks(replaceBlocks(text, /<!--/g, () => '-->', () => ''), /<(script|style|noscript|svg|template)\b[^>]*>/gi, match => `</${match[1].toLowerCase()}>`, () => '');
  return decodeEntities(editTags(visible, part => htmlTablesToMarkdown(part, maxColumns, keep)
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n) => '\n\n' + '#'.repeat(Number(n)) + ' ')
    .replace(/<li\b[^>]*>/gi, '\n- ').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|h[1-6]|tr)>/gi, '\n\n').replace(/<[^>]+>/g, '')).replace(/&nbsp;/g, ' ')).replace(/\u0001(\d+)\u0001/g, (_, index) => tables[index] ?? '');
}

/** `withPieces` also gives the text of each PDF page in numbered pieces, for a provider that reads the layout. The provider reads the tables again, so the warnings about them are left out. */
export async function convert({ bytes, format, limits, withPieces = false, withLooks = false }) {
  const warnings = [];
  let markdown;
  let tables = [];
  let inspection = null;
  let blankPages = [];
  let scannedPages = [];
  let heads = [];
  let clipped = false;
  let pageCount = null;
  let pieces = [];
  if (['docx', 'xlsx', 'xlsm', 'pptx'].includes(format)) ({ markdown, tables, inspection } = await office(bytes, format, limits, warnings, withLooks));
  else if (format === 'pdf') {
    const drawn = await drawnPages(bytes, limits);
    ({ markdown, blankPages, heads, pageCount, pieces } = await pdf(bytes, limits, warnings, drawn, withPieces));
    scannedPages = drawn.flatMap((page, index) => page?.hidden ? [index + 1] : []);
  }
  else {
    let text = decodeText(bytes, warnings);
    // Old programs write a control code for a character that they cannot store, often a curly quote. A binary file is full of such codes.
    const codes = text.match(/[\x01-\x08\x0e-\x1f]/g)?.length ?? 0;
    if (text.includes('\0') || codes * 20 > text.length) fail('INVALID_FILE', 'The file contains binary data and not text.');
    if (codes) {
      text = text.replace(/[\x01-\x08\x0e-\x1f]/g, '\ufffd');
      warnings.push(`${codes} ${codes === 1 ? 'character is' : 'characters are'} damaged in the file and show as \ufffd. The program that wrote the file lost them, often quotes or dashes.`);
    }
    if (format === 'csv' || format === 'tsv') {
      const declared = /^sep=(.)\r?\n/i.exec(text);
      if (declared) text = text.slice(declared[0].length);
      const delimiter = declared?.[1] ?? (format === 'tsv' ? '\t' : sniffDelimiter(text));
      if (format === 'csv' && delimiter !== ',') warnings.push(`The file uses ${delimiter === '\t' ? 'tabs' : `"${delimiter}"`} as its delimiter.`);
      const { rows, rowNumbers } = delimited(text, delimiter, limits);
      if (declared) for (let index = 0; index < rowNumbers.length; index++) rowNumbers[index] += 1;
      tables = [{ heading: null, kind: 'delimited', rows, rowNumbers }];
      markdown = preview(rows);
    } else if (format === 'json') {
      let value;
      try { value = JSON.parse(text, exactNumbers); } catch (error) { fail('INVALID_FILE', `The file is not valid JSON. ${error.message}`); }
      tables = jsonTables(value, limits);
      markdown = `\`\`\`json\n${text.slice(0, 20000).trim()}\n\`\`\``;
    } else if (format === 'html') markdown = htmlToMarkdown(text, limits.maxColumns);
    else markdown = text;
  }
  markdown = String(markdown || '').replace(/\r\n?/g, '\n').trim();
  if (Buffer.byteLength(markdown) > limits.maxMarkdownBytes) {
    if (!tables.length) fail('LIMIT_EXCEEDED', 'The extracted text is over limits.maxMarkdownBytes.');
    const start = Buffer.from(markdown).subarray(0, limits.maxMarkdownBytes).toString('utf8');
    markdown = start.slice(0, start.lastIndexOf('\n'));
    clipped = true;
    warnings.push('The Markdown preview was shortened. The table rows are complete.');
  }
  return { markdown, format, warnings, tables, inspection, blankPages, scannedPages, heads, clipped, pageCount, pieces };
}

export { sniffDelimiter };
