// Finds the drawn lines of a PDF page: table borders, underlines of rows, and the edges of
// shaded cells. A PDF draws them as strokes, as thin filled boxes, or as rows of dots.

/** A line parallel to an axis. `at` is its x or y, and `from` to `to` is its extent on the other axis. */
export interface Rule { at: number; from: number; to: number }
export interface PageRules { across: Rule[]; down: Rule[] }

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
];

/** The thickest box that still counts as a line, in points. */
const THIN = 3;
/** Lines are often drawn cell by cell, or as dots. Smaller gaps are closed. */
const GAP = 3.5;
const MOST_CORNERS = 60;
/** A page with more pieces than this is a drawing and not a table. */
const MOST_PIECES = 200_000;

/** A part of a path. `curved` tells for each point that a curve leads to it. */
interface Part { points: [number, number][]; curved: boolean[] }

function partsOf(path: ArrayLike<number>): Part[] {
  const parts: Part[] = [];
  let part: Part = { points: [], curved: [] };
  const flush = (): void => { if (part.points.length > 1) parts.push(part); part = { points: [], curved: [] }; };
  const add = (point: [number, number], curved = false): void => { part.points.push(point); part.curved.push(curved); };
  for (let at = 0; at < path.length;) {
    const kind = path[at]!;
    if (kind === 0) flush();
    const size = kind === 2 ? 7 : kind === 3 ? 5 : 3;
    if (kind <= 3) { add([path[at + size - 2]!, path[at + size - 1]!], kind >= 2); at += size; }
    else if (kind === 4) { if (part.points[0]) add(part.points[0]); at += 1; }
    else break;
  }
  flush();
  return parts;
}

/** The corners of a box with round corners, or null if the shape with curves is another one. Most of its outline is straight. */
function roundBox({ points, curved }: Part): [number, number][] | null {
  if (points.length > 12) return null;
  const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (!points.every(([x, y]) => x - x0 < 0.7 || x1 - x < 0.7 || y - y0 < 0.7 || y1 - y < 0.7)) return null;
  const straight = points.reduce((sum, [x, y], index) => index && !curved[index] ? sum + Math.hypot(x - points[index - 1]![0], y - points[index - 1]![1]) : sum, 0);
  return straight >= (x1 - x0 + y1 - y0) * 1.2 ? [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] : null;
}

interface Operators { fnArray: ArrayLike<number>; argsArray: ArrayLike<any> }

interface Box { x0: number; x1: number; y0: number; y1: number }
const isWhite = (color: unknown): boolean => typeof color === 'string' && /^#f[a-f]f[a-f]f[a-f]$/i.test(color);

/** Reads the lines from the drawing commands. `toPage` turns the coordinates of the page the right way up, and `area` is the size of the page. */
export function collectRules({ fnArray, argsArray }: Operators, OPS: Record<string, number>, toPage: Matrix = IDENTITY, { width, height } = { width: Infinity, height: Infinity }): PageRules {
  const across: Rule[] = [], down: Rule[] = [];
  const shades: Box[] = [];
  let filledBoxes: (Box & { color: unknown })[] = [];
  let color: unknown = '#000000';
  const colors: unknown[] = [];
  const strokes = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const fills = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const stack: Matrix[] = [];
  let matrix = toPage;
  const segment = (x0: number, y0: number, x1: number, y1: number): void => {
    if (Math.abs(y0 - y1) <= 0.7) across.push({ at: (y0 + y1) / 2, from: Math.min(x0, x1), to: Math.max(x0, x1) });
    else if (Math.abs(x0 - x1) <= 0.7) down.push({ at: (x0 + x1) / 2, from: Math.min(y0, y1), to: Math.max(y0, y1) });
  };
  for (let index = 0; index < fnArray.length && across.length + down.length < MOST_PIECES; index++) {
    const fn = fnArray[index], args = argsArray[index];
    if (fn === OPS.save) { stack.push(matrix); colors.push(color); }
    else if (fn === OPS.restore) { matrix = stack.pop() ?? matrix; color = colors.length ? colors.pop() : color; }
    else if (fn === OPS.setFillRGBColor) color = args?.[0];
    else if (fn === OPS.setFillTransparent) color = '#ffffff';
    else if (fn === OPS.setFillColorN) color = '#000000';
    else if (fn === OPS.transform) matrix = multiply(matrix, args as Matrix);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(matrix); colors.push(color); if (args?.[0]) matrix = multiply(matrix, args[0] as Matrix); }
    else if (fn === OPS.paintFormXObjectEnd) { matrix = stack.pop() ?? matrix; color = colors.length ? colors.pop() : color; }
    else if (fn === OPS.constructPath && args?.[1]?.[0]) {
      const stroked = strokes.has(args[0]), filled = fills.has(args[0]);
      if (!stroked && !filled) continue;
      const place = ([x, y]: [number, number]): [number, number] => [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];
      for (const part of partsOf(args[1][0] as ArrayLike<number>)) {
        const round = part.curved.includes(true) ? { ...part, points: part.points.map(place) } : null;
        const box = round && roundBox(round);
        // The round corners of a table are left open. A box with round corners is read as a box.
        if (stroked && round && !box) for (let i = 1; i < round.points.length; i++) if (!round.curved[i]) segment(...round.points[i - 1]!, ...round.points[i]!);
        if (round && !box) continue;
        const points = box ?? part.points.map(place);
        if (stroked) for (let i = 1; i < points.length; i++) segment(...points[i - 1]!, ...points[i]!);
        if (!filled || points.length < 4 || points.length > MOST_CORNERS) continue;
        const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        if (points.length > 6 || !points.every(([x, y]) => (x - x0 < 0.7 || x1 - x < 0.7) && (y - y0 < 0.7 || y1 - y < 0.7))) {
          // The borders of a cell can be one filled shape, such as an L or a frame with thin sides.
          const straight = points.every(([x, y], i) => { const [px, py] = points[i ? i - 1 : points.length - 1]!; return Math.abs(x - px) <= 0.7 || Math.abs(y - py) <= 0.7 || Math.hypot(x - px, y - py) <= THIN; });
          if (straight && !stroked && !isWhite(color)) for (let i = 1; i < points.length; i++) segment(...points[i - 1]!, ...points[i]!);
          continue;
        }
        // A white box on white paper cannot be seen, and a box as large as the page is a background.
        if (!stroked && isWhite(color) && !shades.some(shade => shade.x0 <= x0 + 1 && shade.x1 >= x1 - 1 && shade.y0 <= y0 + 1 && shade.y1 >= y1 - 1)) continue;
        if (!isWhite(color) && shades.length < 500 && y1 - y0 > THIN && x1 - x0 > THIN) shades.push({ x0, x1, y0, y1 });
        if (!stroked && (x1 - x0) * (y1 - y0) > width * height * 0.35) continue;
        if (y1 - y0 <= THIN) across.push({ at: (y0 + y1) / 2, from: x0, to: x1 });
        if (x1 - x0 <= THIN) down.push({ at: (x0 + x1) / 2, from: y0, to: y1 });
        if (y1 - y0 > THIN && x1 - x0 > THIN && !stroked) {
          // Some programs shade each line of text again in the shaded cell. A box in a box of the same color cannot be seen.
          if (filledBoxes.some(box => box.color === color && box.x0 <= x0 + 0.5 && box.x1 >= x1 - 0.5 && box.y0 <= y0 + 0.5 && box.y1 >= y1 - 0.5)) continue;
          filledBoxes = [...filledBoxes.slice(-3), { x0, x1, y0, y1, color }];
          segment(x0, y0, x1, y0); segment(x0, y1, x1, y1);
          segment(x0, y0, x0, y1); segment(x1, y0, x1, y1);
        }
      }
    }
  }
  // Lines outside the page cannot be seen.
  const inside = (lines: Rule[], most: number, end: number): Rule[] => lines.flatMap(({ at, from, to }) => at < -1 || at > most + 1 || to < 0 || from > end ? [] : [{ at, from: Math.max(from, 0), to: Math.min(to, end) }]);
  return { across: inside(join(across), height, width), down: inside(join(down), width, height) };
}

/** Joins the pieces of each line. Pieces that stay shorter than a line of text are not lines. */
function join(pieces: Rule[]): Rule[] {
  const lines: Rule[] = [];
  const sorted = pieces.filter(piece => [piece.at, piece.from, piece.to].every(Number.isFinite)).sort((a, b) => a.at - b.at);
  for (let start = 0; start < sorted.length;) {
    let end = start + 1;
    while (end < sorted.length && sorted[end]!.at - sorted[end - 1]!.at <= 1 && sorted[end]!.at - sorted[start]!.at <= 2.5) end += 1;
    const group = sorted.slice(start, end).sort((a, b) => a.from - b.from);
    const at = group.reduce((sum, piece) => sum + piece.at, 0) / group.length;
    let line: Rule | null = null;
    for (const piece of group) {
      if (line && piece.from - line.to <= GAP) line.to = Math.max(line.to, piece.to);
      else { line = { at, from: piece.from, to: piece.to }; lines.push(line); }
    }
    start = end;
  }
  return lines.filter(line => line.to - line.from >= 6);
}

/** Lines that touch each other and make at least two columns. */
export interface Grid { x: number[]; across: Rule[]; down: Rule[]; left: number; right: number; top: number; bottom: number }

const MOST_PAIRS = 4_000_000;
const NEAR = 3;
const MARGIN = 8;

// A page can hold more lines than a call can take as arguments.
const highest = (numbers: Iterable<number>): number => { let most = -Infinity; for (const number of numbers) if (number > most) most = number; return most; };
const lowest = (numbers: Iterable<number>): number => { let least = Infinity; for (const number of numbers) if (number < least) least = number; return least; };

/**
 * The frame of a picture can touch a table or go over its edge. Most vertical lines end at the edge
 * of the table. Lines that are mostly outside that edge are not a part of the table, unless they go
 * on as its sides or its borders.
 */
function withoutFrames(lines: { across: Rule[]; down: Rule[] }): { across: Rule[]; down: Rule[] } {
  const total = lines.down.reduce((sum, line) => sum + line.to - line.from, 0);
  // The end where lines with most of the length stop.
  const shared = (end: (line: Rule) => number): number | undefined => {
    const lengths = new Map<number, number>();
    for (const line of lines.down) { const at = Math.round(end(line) / NEAR); lengths.set(at, (lengths.get(at) ?? 0) + line.to - line.from); }
    for (const at of lengths.keys()) if ((lengths.get(at - 1) ?? 0) + lengths.get(at)! + (lengths.get(at + 1) ?? 0) >= total * 0.6) return at * NEAR;
    return undefined;
  };
  const top = shared(line => line.to), bottom = shared(line => line.from);
  const isFrame = (line: Rule): boolean => (top !== undefined && line.to > top + NEAR * 2 && line.to - top > top - line.from)
    || (bottom !== undefined && line.from < bottom - NEAR * 2 && bottom - line.from > line.to - bottom);
  const frames = lines.down.filter(isFrame), table = lines.down.filter(line => !isFrame(line));
  if (!frames.length || !table.length) return lines;
  const at = new Set(table.map(line => Math.round(line.at))), left = lowest(at), right = highest(at);
  const near = (line: Rule, others: Set<number>): boolean => [-4, -3, -2, -1, 0, 1, 2, 3, 4].some(step => others.has(Math.round(line.at) + step));
  const around = frames.some(line => line.at < left - 4) && frames.some(line => line.at > right + 4);
  if (around || frames.every(line => near(line, at))) return lines;
  if (frames.some(line => near(line, new Set([left, right])))) {
    // A box with a title can stand on the table. A picture beside it in the same space touches the table too.
    const apart = frames.filter(line => !near(line, at) && (line.from > (top ?? Infinity) - 1 || line.to < (bottom ?? -Infinity) + 1));
    return apart.length ? { across: lines.across, down: lines.down.filter(line => !apart.includes(line)) } : lines;
  }
  const above = highest(table.map(line => line.to)) + NEAR, below = lowest(table.map(line => line.from)) - NEAR;
  return { across: lines.across.filter(line => line.at <= above && line.at >= below), down: table };
}

/** A shaded row can have a cell without a color, such as a merged cell. The cells after it stand apart, at the same height. */
function withCellsBeside(groups: { across: Rule[]; down: Rule[] }[]): { across: Rule[]; down: Rule[] }[] {
  if (groups.length > 2000) return groups;
  const ends = ({ down }: { down: Rule[] }): { from: number; to: number } | null => {
    const { from, to } = down[0] ?? { from: 0, to: 0 };
    return to - from > 6 && to - from < 60 && down.every(line => Math.abs(line.from - from) <= 1 && Math.abs(line.to - to) <= 1) ? { from, to } : null;
  };
  const taken = new Set<unknown>(), cells = groups.filter(({ down }) => down.length === 2);
  const joined = groups.map(group => {
    const row = group.down.length >= 3 && group.across.length <= 4 ? ends(group) : null;
    if (!row) return group;
    const beside = cells.filter(cell => { const own = ends(cell); return !taken.has(cell) && own && Math.abs(own.from - row.from) <= 1 && Math.abs(own.to - row.to) <= 1; });
    for (const cell of beside) taken.add(cell);
    return { across: [...group.across, ...beside.flatMap(cell => cell.across)], down: [...group.down, ...beside.flatMap(cell => cell.down)] };
  });
  return joined.filter((_, index) => !taken.has(groups[index]));
}

export function findGrids({ across, down }: PageRules): Grid[] {
  if (across.length * down.length > MOST_PAIRS) return [];
  const parent = Array.from({ length: across.length + down.length }, (_, index) => index);
  const root = (index: number): number => { while (parent[index] !== index) { parent[index] = parent[parent[index]!]!; index = parent[index]!; } return index; };
  down.forEach((v, i) => across.forEach((h, j) => {
    if (v.at >= h.from - NEAR && v.at <= h.to + NEAR && h.at >= v.from - NEAR && h.at <= v.to + NEAR) parent[root(across.length + i)] = root(j);
  }));
  const groups = new Map<number, { across: Rule[]; down: Rule[] }>();
  const group = (index: number) => { const key = root(index); if (!groups.has(key)) groups.set(key, { across: [], down: [] }); return groups.get(key)!; };
  across.forEach((h, j) => group(j).across.push(h));
  down.forEach((v, i) => group(across.length + i).down.push(v));
  const grids: Grid[] = [];
  for (const lines of withCellsBeside([...groups.values()])) {
    if (!lines.across.length || lines.down.length < 3) continue;
    const { across, down } = withoutFrames(lines);
    const x: number[] = [];
    for (const at of down.map(line => line.at).sort((a, b) => a - b)) if (!x.length || at - x.at(-1)! > 4) x.push(at);
    const ys = [...across.map(line => line.at), ...down.flatMap(line => [line.from, line.to])];
    const top = highest(ys), bottom = lowest(ys);
    // Marked text has a colored box of its own inside the cell. Its edges stand close to a border and are not borders.
    const covered = x.map(at => down.filter(line => Math.abs(line.at - at) <= 4).reduce((sum, line) => sum + line.to - line.from, 0));
    const inner = x.filter((at, index) => covered[index]! < (top - bottom) * 0.5 && x.some((other, place) => Math.abs(other - at) <= MARGIN && covered[place]! >= (top - bottom) * 0.8));
    inner.push(...marks(x, covered.map(length => length < (top - bottom) * 0.2), { across, down }));
    const isInner = (at: number): boolean => inner.some(edge => Math.abs(edge - at) <= 1);
    const borders = x.filter(at => !inner.includes(at));
    if (borders.length < 3) continue;
    const kept = inner.length ? across.filter(line => !(isInner(line.from) && isInner(line.to))) : across;
    grids.push({ x: borders, across: kept.sort((a, b) => b.at - a.at), down: down.filter(line => !isInner(line.at)), left: borders[0]!, right: borders.at(-1)!, top, bottom });
  }
  return withoutPageFrames(grids).sort((a, b) => b.top - a.top);
}

/** The sides of a small box, such as an icon, that stands alone between two borders and touches none of them. `low` tells which borders are short. */
function marks(x: number[], low: boolean[], { across, down }: { across: Rule[]; down: Rule[] }): number[] {
  return x.flatMap((x0, index) => {
    const x1 = x[index + 1], before = x[index - 1], after = x[index + 2];
    if (!low[index] || !low[index + 1] || before === undefined || x1 === undefined || after === undefined) return [];
    const sides = [x0, x1].map(at => down.filter(line => Math.abs(line.at - at) <= 1)), [side] = sides[0]!;
    if (!side || sides.some(lines => lines.length !== 1 || Math.abs(lines[0]!.from - side.from) > 1 || Math.abs(lines[0]!.to - side.to) > 1)) return [];
    const closed = [side.from, side.to].every(y => across.some(line => Math.abs(line.at - y) <= NEAR && Math.abs(line.from - x0) <= 1.5 && Math.abs(line.to - x1) <= 1.5));
    const alone = [before, after].every(at => down.some(line => Math.abs(line.at - at) <= 1 && line.from < side.from && line.to > side.to));
    return closed && alone ? [x0, x1] : [];
  });
}

/** Colored bars at the edges of a page can look like a table as large as the page. The tables of the page then stand in one of its columns. */
function withoutPageFrames(grids: Grid[]): Grid[] {
  const area = (grid: Grid): number => (grid.right - grid.left) * (grid.top - grid.bottom);
  const largest = [...grids].sort((a, b) => area(b) - area(a)).slice(0, 3);
  const frames = new Set(largest.filter(frame => {
    const inner = grids.filter(grid => grid !== frame && grid.top <= frame.top + 1 && grid.bottom >= frame.bottom - 1
      && frame.x.some((x, index) => index + 1 < frame.x.length && grid.left >= x - 1 && grid.right <= frame.x[index + 1]! + 1));
    return inner.reduce((sum, grid) => sum + area(grid), 0) >= area(frame) * 0.2;
  }));
  return grids.filter(grid => !frames.has(grid));
}
