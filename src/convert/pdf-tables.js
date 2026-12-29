// Rebuilds PDF pages as text and Markdown tables from PDF.js text positions.
//
// A PDF has no table objects. It places runs of text at coordinates, so columns have to be
// inferred. Lines that share a baseline are grouped, and runs of multi-segment lines become
// candidate tables. Columns are the x ranges separated by gaps that no full row crosses.
// Keeping cells by position is what preserves blank cells; joining the text would lose them.

import { markdownTable } from './office-markdown.js';

const MIN_TABLE_LINES = 3;
const MAX_MEAN_CELL_CHARS = 40;

function toFragments(items) {
  const fragments = [];
  items.forEach((item, order) => {
    if (typeof item.str !== 'string' || !item.str.trim() || !Array.isArray(item.transform)) return;
    const [a, b, , , x, y] = item.transform;
    if (![a, b, x, y].every(Number.isFinite)) return;
    if (Math.abs(b) > Math.abs(a) * 0.1) return; // rotated text is not part of a table row
    const h = Math.abs(item.height) || Math.hypot(a, b) || 10;
    fragments.push({ order, text: item.str.trim(), x0: x, x1: x + (item.width || 0), y, h });
  });
  return fragments;
}

function groupLines(fragments) {
  const lines = [];
  for (const fragment of [...fragments].sort((p, q) => q.y - p.y || p.x0 - q.x0)) {
    const line = lines.at(-1);
    if (line && Math.abs(line.y - fragment.y) <= Math.min(line.h, fragment.h) * 0.35) {
      line.fragments.push(fragment);
      line.h = Math.max(line.h, fragment.h);
    } else {
      lines.push({ y: fragment.y, h: fragment.h, fragments: [fragment] });
    }
  }
  for (const line of lines) {
    line.fragments.sort((p, q) => p.x0 - q.x0);
    line.segments = [];
    for (const fragment of line.fragments) {
      const last = line.segments.at(-1);
      const gap = last ? fragment.x0 - last.x1 : Infinity;
      if (gap < line.h * 0.9) {
        last.text += gap > line.h * 0.1 ? ` ${fragment.text}` : fragment.text;
        last.x1 = Math.max(last.x1, fragment.x1);
      } else {
        line.segments.push({ text: fragment.text, x0: fragment.x0, x1: fragment.x1 });
      }
    }
  }
  return lines;
}

function percentile(values, share) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

function findColumns(lines) {
  const multi = lines.filter(line => line.segments.length >= 2);
  const typical = percentile(multi.map(line => line.segments.length), 0.9);
  const base = multi.filter(line => line.segments.length >= Math.max(2, Math.ceil(typical * 0.6)));
  const segments = base.flatMap(line => line.segments);
  if (!segments.length) return [];
  const h = percentile(base.map(line => line.h), 0.5);
  const minGutter = Math.max(3, Math.round(h * 0.5));
  const columns = [];
  for (const { x0, x1 } of segments.map(s => ({ x0: Math.floor(s.x0), x1: Math.ceil(s.x1) })).sort((p, q) => p.x0 - q.x0)) {
    const last = columns.at(-1);
    if (last && x0 - last.x1 <= minGutter) last.x1 = Math.max(last.x1, x1); else columns.push({ x0, x1 });
  }
  return columns;
}

function columnFor(segment, columns) {
  let best = 0, bestOverlap = -Infinity;
  columns.forEach((column, index) => {
    const overlap = Math.min(segment.x1, column.x1) - Math.max(segment.x0, column.x0);
    if (overlap > bestOverlap) { best = index; bestOverlap = overlap; }
  });
  return best;
}

function findRegions(lines) {
  const regions = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].segments.length < 2) { i += 1; continue; }
    let end = i;
    let singles = 0;
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j - 1].y - lines[j].y > lines[j].h * 3) break;
      if (lines[j].segments.length >= 2) { end = j; singles = 0; continue; }
      if (++singles > 2) break;
    }
    regions.push({ start: i, end });
    i = end + 1;
  }
  return regions;
}

const headerKey = cells => cells.filter(Boolean).join('\u0000');

function looksLikeTable(lines, columns, header) {
  const multi = lines.filter(line => line.segments.length >= 2);
  // A last page can hold one row under the header of the page before it.
  const continues = header && multi.length > 1 && headerKey(multi[0].segments.map(s => s.text)) === header;
  if (multi.length < (continues ? 2 : MIN_TABLE_LINES) || columns.length < 2) return false;
  const segments = multi.flatMap(line => line.segments);
  const meanChars = segments.reduce((sum, s) => sum + s.text.length, 0) / segments.length;
  if (meanChars > MAX_MEAN_CELL_CHARS) return false;
  const aligned = multi.filter(line => new Set(line.segments.map(s => columnFor(s, columns))).size === line.segments.length);
  return aligned.length / multi.length >= 0.7;
}

// A wrapped cell shows up as its own line holding only that cell. It belongs to the nearest
// full row, but only if that row already has text in the same column. Header rows spread
// across lines keep their separate lines because their cells land in empty columns.
function joinWrappedLines(rows, columnCount) {
  const isAnchor = row => row.filled >= 2 && Boolean(row.cells[0]);
  const maxFilled = Math.max(1, Math.floor(columnCount / 3));
  const distance = (row, anchor) => row.y > anchor.top ? row.y - anchor.top : anchor.bottom - row.y;
  const pending = rows.filter(row => !isAnchor(row) && row.filled <= maxFilled);
  for (let pass = 0; pass < 3; pass++) {
    for (const row of [...pending]) {
      let nearest = null;
      for (const anchor of rows) {
        if (anchor.merged || !isAnchor(anchor)) continue;
        const gap = distance(row, anchor);
        if (gap > 0 && gap <= row.h * 1.6 && (!nearest || gap < distance(row, nearest))) nearest = anchor;
      }
      if (!nearest || !row.cells.every((cell, index) => !cell || nearest.cells[index])) continue;
      row.cells.forEach((cell, index) => {
        if (cell) nearest.cells[index] = row.y > nearest.top ? `${cell} ${nearest.cells[index]}` : `${nearest.cells[index]} ${cell}`;
      });
      nearest.top = Math.max(nearest.top, row.y);
      nearest.bottom = Math.min(nearest.bottom, row.y);
      row.merged = true;
      pending.splice(pending.indexOf(row), 1);
    }
  }
  return rows.filter(row => !row.merged);
}

// Vertically centered cells with two lines print one line above and one line below the cells
// with one line. Lines that are closer than their own height cannot be separate rows.
function joinCenteredLines(rows) {
  const joined = [];
  for (let i = 0; i < rows.length; i++) {
    const [above, middle, below] = rows.slice(i, i + 3);
    const centered = below && above.y - middle.y < middle.h && middle.y - below.y < middle.h
      && above.cells.every((cell, index) => Boolean(cell) === Boolean(below.cells[index]) && !(cell && middle.cells[index]));
    if (!centered) { joined.push(above); continue; }
    const cells = middle.cells.map((cell, index) => cell || [above.cells[index], below.cells[index]].filter(Boolean).join(' '));
    joined.push({ ...middle, top: above.y, bottom: below.y, cells, filled: cells.filter(Boolean).length });
    i += 2;
  }
  return joined;
}

function buildTable(lines, columns) {
  const rows = lines.map(line => {
    const cells = Array(columns.length).fill('');
    for (const segment of line.segments) {
      const column = columnFor(segment, columns);
      cells[column] = cells[column] ? `${cells[column]} ${segment.text}` : segment.text;
    }
    return { y: line.y, top: line.y, bottom: line.y, h: line.h, cells, filled: cells.filter(Boolean).length };
  });
  return joinWrappedLines(joinCenteredLines(rows), columns.length).map(row => row.cells);
}

function detectTables(lines, header) {
  const tables = [];
  for (const region of findRegions(lines)) {
    let start = region.start;
    const body = lines.slice(start, region.end + 1);
    const columns = findColumns(body);
    if (!looksLikeTable(body, columns, header)) continue;
    // A group label above the header, such as "Q1", sits over a later column on its own line.
    for (let i = start - 1; i >= Math.max(0, start - 2); i--) {
      const line = lines[i];
      if (line.segments.length !== 1 || lines[i].y - lines[i + 1].y > line.h * 1.8) break;
      const segment = line.segments[0];
      if (segment.x0 < columns[0].x1 || segment.x1 > columns.at(-1).x1) break;
      start = i;
    }
    const included = lines.slice(start, region.end + 1);
    tables.push({
      top: included[0].y,
      rows: buildTable(included, columns),
      orders: new Set(included.flatMap(line => line.fragments.map(f => f.order)))
    });
  }
  return tables;
}

function textLines(items, skip) {
  const lines = [];
  let line = '', lastY, lineY;
  const flush = () => {
    if (line.trim()) lines.push({ text: line.trim(), y: lineY });
    line = '';
    lineY = undefined;
  };
  items.forEach((item, order) => {
    if (typeof item.str !== 'string' || skip.has(order)) return;
    const y = item.transform?.[5];
    if (item.str.trim()) {
      if (line && lastY !== undefined && y !== undefined && Math.abs(y - lastY) > 1) flush();
      line = line ? `${line} ${item.str}` : item.str;
      lineY ??= y;
    }
    if (item.hasEOL) { flush(); lastY = undefined; } else if (item.str.trim()) lastY = y;
  });
  flush();
  return lines;
}

/** `previous` describes the last table of the page before this one. */
function pageToMarkdown(items, previous = null) {
  const lines = groupLines(toFragments(items));
  const tables = detectTables(lines, previous?.header);
  const consumed = new Set(tables.flatMap(table => [...table.orders]));
  const blocks = textLines(items, consumed).map(line => ({ text: line.text, y: line.y, inline: true }));
  for (const table of tables) {
    const at = blocks.findIndex(block => block.y !== undefined && block.y < table.top);
    const block = { text: markdownTable(table.rows), y: table.top, inline: false };
    if (at < 0) blocks.push(block); else blocks.splice(at, 0, block);
  }
  const text = blocks.reduce((out, block, index) => {
    if (!index) return block.text;
    return out + (block.inline && blocks[index - 1].inline ? '\n' : '\n\n') + block.text;
  }, '');
  const last = tables.at(-1);
  // Lines with as many parts as the table before them can be rows that were read as text.
  const unread = previous && !tables.length ? lines.filter(line => line.segments.length >= 2 && line.segments.length === previous.width).length : 0;
  return { text, tableCount: tables.length, unread, last: last ? { header: headerKey(last.rows[0]), width: last.rows[0].length } : null };
}

/** The lines of a page from top to bottom. Each segment is a run of text with its x range. */
function pageLines(items) {
  return groupLines(toFragments(items)).map(line => line.segments.map(({ text, x0, x1 }) => ({ text: text.replace(/\s+/g, ' '), x0, x1 })));
}

export { pageToMarkdown, pageLines };
