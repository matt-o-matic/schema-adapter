// Finds text that nobody can see on a PDF page: white text on white paper. Spreadsheets and layout
// programs use it for line numbers and helper values. PDF.js gives no color for the text of a page,
// so the places come from the drawing commands.

type Matrix = readonly [number, number, number, number, number, number];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

interface Operators { fnArray: ArrayLike<number>; argsArray: ArrayLike<any> }
interface Box { x0: number; x1: number; y0: number; y1: number }
/** A run of text that cannot be seen: its baseline, and where it starts and ends. */
export interface UnseenRun { y: number; from: number; to: number }

/** A page with more painted areas or more white text than this is a drawing, and all its text is kept. */
const MOST_AREAS = 20_000;
const MOST_RUNS = 2_000;
const isWhite = (color: unknown): boolean => typeof color === 'string' && /^#f[a-f]f[a-f]f[a-f]$/i.test(color);

/** The box around the corners of a box after `matrix`. */
function boxOf(matrix: Matrix, [x0, y0, x1, y1]: ArrayLike<number> & Iterable<number>, wider = 0): Box {
  const xs = [x0, x1, x0, x1].map((x, index) => matrix[0] * x! + matrix[2] * (index < 2 ? y0! : y1!) + matrix[4]);
  const ys = [x0, x1, x0, x1].map((x, index) => matrix[1] * x! + matrix[3] * (index < 2 ? y0! : y1!) + matrix[5]);
  return { x0: Math.min(...xs) - wider, x1: Math.max(...xs) + wider, y0: Math.min(...ys) - wider, y1: Math.max(...ys) + wider };
}

/** The points of a path as a box. */
function extent(path: ArrayLike<number>): [number, number, number, number] | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let at = 0; at < path.length;) {
    const kind = path[at]!, size = kind === 2 ? 7 : kind === 3 ? 5 : kind <= 1 ? 3 : 1;
    if (kind > 4) return null;
    for (let i = at + 1; i + 1 < at + size; i += 2) { x0 = Math.min(x0, path[i]!); x1 = Math.max(x1, path[i]!); y0 = Math.min(y0, path[i + 1]!); y1 = Math.max(y1, path[i + 1]!); }
    at += size;
  }
  return x0 <= x1 ? [x0, y0, x1, y1] : null;
}

/**
 * White text is visible on a colored area or on a picture. The large pictures are not in the commands,
 * so each place where the page puts an object counts as a picture. In doubt the text stays.
 */
export function unseenText({ fnArray, argsArray }: Operators, OPS: Record<string, number>, toPage: Matrix = IDENTITY): UnseenRun[] {
  const runs: (UnseenRun & { x: number; middle: number })[] = [], areas: Box[] = [];
  const fills = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const strokes = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  interface State { matrix: Matrix; fill: unknown; stroke: unknown; line: number; size: number; chars: number; words: number; scale: number; leading: number; rise: number; mode: number }
  let now: State = { matrix: toPage, fill: '#000000', stroke: '#000000', line: 1, size: 0, chars: 0, words: 0, scale: 1, leading: 0, rise: 0, mode: 0 };
  const stack: State[] = [];
  let text: Matrix = IDENTITY, start: Matrix = IDENTITY;
  const move = (x: number, y: number): void => { start = multiply(start, [1, 0, 0, 1, x, y]); text = start; };
  for (let index = 0; index < fnArray.length; index++) {
    const fn = fnArray[index], args = argsArray[index];
    if (areas.length > MOST_AREAS) return [];
    if (fn === OPS.save) stack.push({ ...now });
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) now = stack.pop() ?? now;
    else if (fn === OPS.transform) { now.matrix = multiply(now.matrix, args as Matrix); areas.push(boxOf(now.matrix, [0, 0, 1, 1])); }
    else if (fn === OPS.paintFormXObjectBegin) { stack.push({ ...now }); if (args?.[0]) now.matrix = multiply(now.matrix, args[0] as Matrix); }
    else if (fn === OPS.setFillRGBColor) now.fill = args?.[0];
    else if (fn === OPS.setFillColorN || fn === OPS.setFillTransparent) now.fill = null;
    else if (fn === OPS.setStrokeRGBColor) now.stroke = args?.[0];
    else if (fn === OPS.setStrokeColorN || fn === OPS.setStrokeTransparent) now.stroke = null;
    else if (fn === OPS.setLineWidth) now.line = args?.[0] ?? 1;
    // A smooth change of color can fill the whole page.
    else if (fn === OPS.shadingFill) return [];
    else if (fn === OPS.constructPath) {
      const filled = fills.has(args?.[0]) && !isWhite(now.fill), stroked = strokes.has(args?.[0]) && !isWhite(now.stroke);
      const box = (filled || stroked) && args[1]?.[0] ? extent(args[1][0]) : null;
      if (box) areas.push(boxOf(now.matrix, box, stroked ? now.line * Math.hypot(now.matrix[0], now.matrix[1]) / 2 : 0));
    }
    else if (fn === OPS.beginText) { text = IDENTITY; start = IDENTITY; }
    else if (fn === OPS.setFont) now.size = args?.[1] ?? 0;
    else if (fn === OPS.setCharSpacing) now.chars = args?.[0] ?? 0;
    else if (fn === OPS.setWordSpacing) now.words = args?.[0] ?? 0;
    else if (fn === OPS.setHScale) now.scale = (args?.[0] ?? 100) / 100;
    else if (fn === OPS.setLeading) now.leading = args?.[0] ?? 0;
    else if (fn === OPS.setTextRise) now.rise = args?.[0] ?? 0;
    else if (fn === OPS.setTextRenderingMode) now.mode = args?.[0] ?? 0;
    else if (fn === OPS.setTextMatrix) { const m = args?.length === 6 ? args : args?.[0]; if (m?.length === 6) { start = Array.from(m) as unknown as Matrix; text = start; } }
    else if (fn === OPS.moveText) move(args[0], args[1]);
    else if (fn === OPS.setLeadingMoveText) { now.leading = -args[1]; move(args[0], args[1]); }
    else if (fn === OPS.nextLine) move(0, -now.leading);
    else if (fn === OPS.showText) {
      const skip = !isWhite(now.fill) || (now.mode !== 0 && !(now.mode === 2 && isWhite(now.stroke)));
      const at = (x: number): Matrix => multiply(now.matrix, multiply(text, [1, 0, 0, 1, x * now.scale, now.rise]));
      // One text can go over some columns, with a box of its own below each word. So a wide gap divides it.
      let wide = 0, ink = 0, from = 0, before = 0;
      const add = (end: number): void => {
        if (skip || ink === from) return;
        const [start, left, right, last] = [at(before), at(from), at(ink), at(end)];
        // Turned text is left alone.
        if (Math.abs(left[5] - right[5]) > 0.5) return;
        runs.push({ y: left[5], from: Math.min(start[4], last[4]), to: Math.max(start[4], last[4]), x: (left[4] + right[4]) / 2, middle: left[5] + Math.abs(now.size * left[3]) * 0.3 });
      };
      for (const glyph of (args?.[0] ?? []) as (number | { width?: number; isSpace?: boolean } | null)[]) {
        if (typeof glyph === 'number') { wide -= glyph / 1000 * now.size; continue; }
        if (!glyph) continue;
        if (!glyph.isSpace && wide - ink > Math.abs(now.size) * 0.5) { add(ink); before = ink; from = wide; }
        wide += (glyph.width ?? 0) / 1000 * now.size + now.chars + (glyph.isSpace ? now.words : 0);
        if (!glyph.isSpace) ink = wide;
      }
      add(wide);
      text = multiply(text, [1, 0, 0, 1, wide * now.scale, 0]);
      if (runs.length >= MOST_RUNS) return [];
    }
  }
  return runs.filter(({ x, middle }) => !areas.some(area => area.x0 <= x && area.x1 >= x && area.y0 <= middle && area.y1 >= middle)).map(({ y, from, to }) => ({ y, from, to }));
}

/** The text items of a page without the unseen ones. An item is left out only if unseen runs cover all of it. */
export function withoutUnseen<T extends { transform?: number[]; width?: number; str?: string }>(items: T[], runs: UnseenRun[]): T[] {
  if (!runs.length) return items;
  const lines = new Map<number, UnseenRun[]>();
  for (const run of runs) { const key = Math.round(run.y); const line = lines.get(key); if (line) line.push(run); else lines.set(key, [run]); }
  for (const line of lines.values()) line.sort((a, b) => a.from - b.from);
  return items.filter(({ transform, width = 0, str }) => {
    if (!transform || !str?.trim()) return true;
    const [, , , , x, y] = transform as [number, number, number, number, number, number], end = x + width;
    const near = [-1, 0, 1].flatMap(step => lines.get(Math.round(y) + step) ?? []).filter(run => Math.abs(run.y - y) <= 0.6 && run.from <= end && run.to >= x - 0.6).sort((a, b) => a.from - b.from);
    let at = x + 0.6;
    for (const run of near) if (run.from <= at) at = Math.max(at, run.to + 0.6);
    return at < end || !near.length;
  });
}
