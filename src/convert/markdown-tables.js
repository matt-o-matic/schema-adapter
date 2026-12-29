// Reads pipe tables from raw Markdown. A standard GFM parser pads short rows and drops
// extra cells without saying so, so this keeps each row as written.

function stripInline(cell) {
  return cell
    .replace(/<\/?u>/g, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|\s)\*(\S(?:.*?\S)?)\*(?=\s|$)/g, '$1$2')
    .trim();
}

function splitRow(line, inline) {
  const clean = cell => inline ? stripInline(cell) : cell.trim();
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  const cells = [];
  let cell = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && (text[i + 1] === '|' || text[i + 1] === '\\')) {
      cell += text[++i];
    } else if (c === '|') {
      cells.push(clean(cell));
      cell = '';
    } else {
      cell += c;
    }
  }
  if (cell.trim()) cells.push(clean(cell));
  return cells;
}

/** `inline` removes bold, italic and underline marks. Use it only for files that are Markdown. */
function parseMarkdownTables(markdown, { inline = false } = {}) {
  const lines = String(markdown || '').split('\n');
  const tables = [];
  let heading = null;
  let page = null;
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const title = /^#{1,6}\s+(.*)$/.exec(line);
    if (title) {
      heading = title[1].trim();
      const pageNumber = /^Page (\d+)\b/.exec(heading);
      page = pageNumber ? Number(pageNumber[1]) : page;
      continue;
    }
    if (!line.trim().startsWith('|') || i + 1 >= lines.length) continue;
    const delimiter = splitRow(lines[i + 1], inline);
    if (!delimiter.length || !delimiter.every(cell => /^:?-+:?$/.test(cell))) continue;
    const rows = [splitRow(line, inline)];
    const rowNumbers = [i + 1];
    let next = i + 2;
    for (; next < lines.length && lines[next].trim().startsWith('|'); next++) {
      rows.push(splitRow(lines[next], inline));
      rowNumbers.push(next + 1);
    }
    tables.push({ heading, page, rows, rowNumbers });
    i = next - 1;
  }
  return tables;
}

export { parseMarkdownTables, splitRow };
