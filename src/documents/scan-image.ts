// Prepares the image of a page for OCR: it takes out gray and dark bands, punch holes and ruled lines, and enlarges small text.
import sharp from 'sharp';

/** The length of the longer side at which the text of a letter page is large enough for OCR. */
const GOOD_SIDE = 2800;
const MAX_SCALE = 1.5;
const DARK = 170;

/**
 * Paints ruled lines white. OCR reads a line under a table header as words such as "— 5 SOI", and a box around a table hides its rows.
 * A ruled line is a long run of dark pixels that is thin, so the strokes of letters stay.
 */
export function withoutRules(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const out = Uint8Array.from(pixels);
  const least = Math.max(40, Math.round(width / 28)); // a scan at an angle breaks a line into runs of this length
  const thick = Math.max(4, Math.round(width / 180));
  // `along` goes in the direction of the line, and `across` counts the rows or the columns.
  const wipe = (length: number, count: number, along: number, across: number): void => {
    for (let row = 0; row < count; row++) {
      const base = row * across;
      // Each run that is long enough holds a pixel at a multiple of its smallest length, so only these are looked at first.
      for (let probe = 0; probe < length; probe += least) {
        if (pixels[base + probe * along]! >= DARK) continue;
        let from = probe, at = probe + 1;
        while (from > 0 && pixels[base + (from - 1) * along]! < DARK) from -= 1;
        while (at < length && pixels[base + at * along]! < DARK) at += 1;
        while (probe + least < at) probe += least;
        if (at - from < least) continue;
        let thin = 0, seen = 0;
        for (let point = from; point < at; point += 4) {
          const place = base + point * along;
          let depth = 1;
          for (let up = row - 1; up >= 0 && depth <= thick && pixels[place - (row - up) * across]! < DARK; up--) depth += 1;
          for (let down = row + 1; down < count && depth <= thick && pixels[place + (down - row) * across]! < DARK; down++) depth += 1;
          seen += 1;
          if (depth <= thick) thin += 1;
        }
        if (thin > seen * 0.7) for (let side = Math.max(0, row - 1); side <= Math.min(count - 1, row + 1); side++) for (let point = from; point < at; point++) out[side * across + point * along] = 255;
      }
    }
  };
  wipe(width, height, 1, width);
  wipe(height, width, width, 1);
  return out;
}

/**
 * Paints punch holes white. OCR reads a hole as "@" or "on", and it can misread the words beside it. A hole is a filled round spot
 * near the edge of the page. It is larger than a dot. A bold "B" or "a" of a logo is as dark, but it has white parts inside or no round edge.
 */
export function withoutHoles(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const out = Uint8Array.from(pixels);
  const strip = Math.round(Math.min(width, height) * 0.08);
  const [least, most] = [Math.max(8, Math.round(Math.min(width, height) / 75)), Math.round(Math.min(width, height) / 14)];
  const seen = new Uint8Array(pixels.length);
  const near = (x: number, y: number): boolean => x < strip || y < strip || x >= width - strip || y >= height - strip;
  for (let y = 0; y < height; y += 4) for (let x = 0; x < width; x += 4) {
    if (!near(x, y)) { x = Math.max(x, width - strip - 4); continue; }
    if (seen[y * width + x] || pixels[y * width + x]! >= DARK) continue;
    let [x0, x1, y0, y1, count] = [x, x, y, y, 0];
    const open = [y * width + x];
    seen[open[0]!] = 1;
    while (open.length) {
      const at = open.pop()!;
      const [px, py] = [at % width, Math.floor(at / width)];
      count += 1;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      for (const [next, inside] of [[at - 1, px > 0], [at + 1, px < width - 1], [at - width, py > 0], [at + width, py < height - 1]] as const) {
        if (inside && !seen[next] && pixels[next]! < DARK) { seen[next] = 1; open.push(next); }
      }
    }
    const [w, h] = [x1 - x0 + 1, y1 - y0 + 1];
    if (Math.min(w, h) < least || Math.max(w, h) > most || Math.max(w, h) > Math.min(w, h) * 1.3 || count < w * h * 0.7 || count > w * h * 0.9) continue;
    let inside = 0, filled = 0, corners = 0;
    for (let row = y0; row <= y1; row++) for (let column = x0; column <= x1; column++) {
      const far = ((column - (x0 + x1) / 2) / (w / 2)) ** 2 + ((row - (y0 + y1) / 2) / (h / 2)) ** 2, isDark = pixels[row * width + column]! < DARK;
      if (far < 0.7) { inside += 1; if (isDark) filled += 1; } else if (far > 1.45 && isDark) corners += 1;
    }
    if (filled < inside * 0.97 || corners > w * h * 0.02) continue;
    for (let row = Math.max(0, y0 - 3); row <= Math.min(height - 1, y1 + 3); row++) out.fill(255, row * width + Math.max(0, x0 - 3), row * width + Math.min(width, x1 + 4));
  }
  return out;
}

/**
 * Takes out the streaks of a scanner: thin vertical lines from the top of the page to its end, where dust was on the glass. A streak
 * through an "8" makes a "3" for OCR and for the model, so nothing would show the mistake.
 */
export function withoutStreaks(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const [side, most] = [3, 4];
  const isStreak = (x: number): boolean => {
    let [darker, seen] = [0, 0];
    for (let y = 1; y < height; y += 4) { const at = y * width + x; seen += 1; if (pixels[at]! + 8 < Math.min(pixels[at - side]!, pixels[at + side]!)) darker += 1; }
    return darker > seen * 0.6;
  };
  let out: Uint8Array | null = null;
  for (let x = side; x < width - side; x++) {
    if (!isStreak(x)) continue;
    let last = x;
    while (last + 1 < width - side && isStreak(last + 1)) last += 1;
    if (last - x < most) {
      out ??= Uint8Array.from(pixels);
      // A letter goes on behind the streak if it is dark on one of the sides.
      for (let y = 0; y < height; y++) { const row = y * width, value = Math.min(pixels[row + x - 1]!, pixels[row + last + 1]!); for (let at = x; at <= last; at++) out[row + at] = value; }
    }
    x = last;
  }
  return out ?? pixels;
}

/** The smallest number of dots that lead from a label to its value. An ellipsis has three. */
const LEADERS = 5;
/**
 * Paints the dots white that lead from a label to its value: "TERMS ........ NET 30 DAYS". OCR reads them as "os ses semen", and it then
 * misreads the value beside them. Such dots are equally small and stand at equal distances on one line, with nothing between them.
 */
export function withoutLeaders(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const most = Math.max(4, Math.round(Math.max(width, height) / 400));
  const isDark = (at: number): boolean => pixels[at]! < DARK;
  type Dot = { x: number; y: number; x0: number; x1: number; y0: number; y1: number };
  const dots: Dot[] = [], state = new Uint8Array(pixels.length);
  for (let start = 0; start < pixels.length; start++) {
    if (state[start] || !isDark(start)) continue;
    const open = [start], own = [start];
    let [x0, x1, y0, y1, large] = [width, 0, height, 0, false];
    state[start] = 1;
    while (open.length && !large) {
      const at = open.pop()!, x = at % width, y = Math.floor(at / width);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      large = x1 - x0 >= most || y1 - y0 >= most;
      for (const [next, inside] of [[at - 1, x > 0], [at + 1, x < width - 1], [at - width, y > 0], [at + width, y < height - 1]] as const) {
        if (!inside || !isDark(next)) continue;
        if (state[next] === 2) large = true;
        else if (!state[next]) { state[next] = 1; open.push(next); own.push(next); }
      }
    }
    // A part of a letter that is not looked at yet belongs to the letter too.
    if (large) for (const at of own) state[at] = 2;
    else dots.push({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, x0, x1, y0, y1 });
  }
  let out: Uint8Array | null = null;
  const rows = new Map<number, Dot[]>();
  for (const dot of dots) { const row = Math.round(dot.y); rows.set(row, [...rows.get(row) ?? [], dot]); }
  const used = new Set<Dot>();
  const nextOf = (dot: Dot, least: number, far: number): Dot | undefined => [-1, 0, 1].flatMap(step => rows.get(Math.round(dot.y) + step) ?? []).filter(({ x }) => x - dot.x >= least && x - dot.x <= far).sort((a, b) => a.x - b.x)[0];
  for (const first of dots.sort((a, b) => a.x - b.x)) {
    if (used.has(first)) continue;
    const chain = [first], second = nextOf(first, 3, most * 6);
    if (!second) continue;
    const gap = second.x - first.x;
    for (let next: Dot | undefined = second; next; next = nextOf(next, gap - 2, gap + 2)) chain.push(next);
    const clear = chain.every((dot, at) => { const next = chain[at + 1]; if (!next) return true; for (let y = Math.max(0, dot.y0 - most * 2); y <= dot.y1; y++) for (let x = dot.x1 + 1; x < next.x0; x++) if (isDark(y * width + x) && state[y * width + x] === 2) return false; return true; });
    if (chain.length < LEADERS || !clear) continue;
    out ??= Uint8Array.from(pixels);
    for (const dot of chain) { used.add(dot); for (let y = Math.max(0, dot.y0 - 1); y <= Math.min(height - 1, dot.y1 + 1); y++) out.fill(255, y * width + Math.max(0, dot.x0 - 1), y * width + Math.min(width, dot.x1 + 2)); }
  }
  return out ?? pixels;
}

/** The side of a tile in pixels, for the light on the page. */
const TILE = 96;
/**
 * Gives the paper the same light everywhere. A shadow over a half of the page makes OCR take that half for black, and it loses the
 * lines there. A page with even light stays as it is.
 */
export function withoutShadow(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const [across, down] = [Math.ceil(width / TILE), Math.ceil(height / TILE)];
  // Most pixels of a tile are paper, also between lines of text.
  const levels = Array.from({ length: across * down }, (_, at) => {
    const [left, top] = [(at % across) * TILE, Math.floor(at / across) * TILE], counts = new Uint32Array(256);
    let seen = 0;
    for (let y = top; y < Math.min(height, top + TILE); y += 4) for (let x = left; x < Math.min(width, left + TILE); x += 4) { counts[pixels[y * width + x]!]!++; seen += 1; }
    let value = 255;
    for (let above = 0; value > 0 && (above += counts[value]!) < seen * 0.3;) value -= 1;
    return value;
  });
  const paper = Math.max(...levels), sorted = [...levels].filter(level => level > paper * 0.5).sort((a, b) => a - b);
  if (paper < 100 || sorted[Math.floor(sorted.length * 0.05)]! > paper * 0.88) return pixels;
  // A tile in a dark band or in a picture has no paper. It gets the light of the tiles around it.
  const light = levels.map((level, at) => {
    for (let reach = 0; level <= paper * 0.5 && reach < Math.max(across, down); reach++) {
      const near = levels.filter((other, index) => other > paper * 0.5 && Math.max(Math.abs(index % across - at % across), Math.abs(Math.floor(index / across) - Math.floor(at / across))) === reach);
      if (near.length) return near.reduce((sum, other) => sum + other, 0) / near.length;
    }
    return level;
  });
  const out = new Uint8Array(pixels.length);
  const step = (place: number, count: number): [number, number, number] => { const at = Math.max(0, Math.min(count - 1, (place + 0.5) / TILE - 0.5)), from = Math.floor(at); return [from, Math.min(count - 1, from + 1), at - from]; };
  const columns = Array.from({ length: width }, (_, x) => step(x, across));
  for (let y = 0; y < height; y++) {
    const [upper, lower, share] = step(y, down);
    const row = Array.from({ length: across }, (_, x) => light[upper * across + x]! * (1 - share) + light[lower * across + x]! * share);
    for (let x = 0; x < width; x++) {
      const [left, right, part] = columns[x]!;
      out[y * width + x] = Math.min(255, Math.round(pixels[y * width + x]! * paper / (row[left]! * (1 - part) + row[right]! * part)));
    }
  }
  return out;
}

/** The side of a cell in pixels, for the search of shaded bands. */
const CELL = 4;
/** A letter is thinner than this number of cells, and a band is higher. */
const STROKE = 7;
/** The largest value in a square around each cell. */
function lightestNear(from: Uint8Array, w: number): Uint8Array {
  const side = (STROKE - 1) / 2;
  const [rows, out] = [new Uint8Array(from.length), new Uint8Array(from.length)];
  for (let at = 0; at < from.length; at++) {
    const x = at % w, first = at - Math.min(side, x), last = at + Math.min(side, w - 1 - x);
    let best = 0;
    for (let near = first; near <= last; near++) if (from[near]! > best) best = from[near]!;
    rows[at] = best;
  }
  for (let at = 0; at < from.length; at++) {
    let best = 0;
    for (let near = at - side * w; near <= at + side * w; near += w) if (near >= 0 && near < from.length && rows[near]! > best) best = rows[near]!;
    out[at] = best;
  }
  return out;
}
/** The value that most pixels have. */
function commonest(pixels: Uint8Array, places: number[] | null): number {
  const counts = new Uint32Array(256);
  if (places) for (const place of places) counts[pixels[place]!]!++;
  else for (let at = 0; at < pixels.length; at++) counts[pixels[at]!]!++;
  return Math.max(1, counts.indexOf(Math.max(...counts)));
}
const inverted = (from: Uint8Array): Uint8Array => from.map(value => 255 - value);
const darkestNear = (from: Uint8Array, w: number): Uint8Array => inverted(lightestNear(inverted(from), w));

/**
 * Makes gray bands as light as the paper. The name of a company or the names of the columns often stand on such a band. OCR takes
 * the band for black, and loses the words. A band is much lighter than text, long, and equally high at all places, also on a page
 * that was scanned at an angle.
 */
export function withoutShade(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const [w, h] = [Math.floor(width / CELL), Math.floor(height / CELL)];
  if (w < 4 * STROKE || h < 4 * STROKE) return pixels;
  const light = new Uint8Array(w * h);
  for (let y = 0; y < h * CELL; y++) for (let at = Math.floor(y / CELL) * w, place = y * width, end = at + w; at < end; at++) {
    let best = light[at]!;
    for (const last = place + CELL; place < last; place++) if (pixels[place]! > best) best = pixels[place]!;
    light[at] = best;
  }
  const paper = commonest(light, null);
  const [darkest, lightest] = [Math.ceil(paper * 0.5), Math.floor(paper * 0.92)];
  const least = Math.ceil(w / 10);
  // The lightest cell nearby and then the darkest one of these: letters go away, and the paper and the bands stay.
  const level = darkestNear(lightestNear(light, w), w);
  const shaded = (at: number): boolean => level[at]! >= darkest && level[at]! <= lightest;
  const seen = new Uint8Array(level.length);
  let out: Uint8Array | null = null;
  for (let start = 0; start < level.length; start++) {
    if (seen[start] || !shaded(start)) continue;
    const cells = [start];
    seen[start] = 1;
    for (let next = 0; next < cells.length; next++) {
      const at = cells[next]!, x = at % w;
      for (const [other, inside] of [[at - 1, x > 0], [at + 1, x < w - 1], [at - w, at >= w], [at + w, at < level.length - w]] as const) if (inside && !seen[other] && shaded(other)) { seen[other] = 1; cells.push(other); }
    }
    const columns = new Map<number, number>();
    for (const at of cells) columns.set(at % w, (columns.get(at % w) ?? 0) + 1);
    const heights = [...columns.values()].sort((a, b) => a - b), middle = heights[heights.length >> 1]!;
    if (columns.size < least || middle < 5 || middle > h / 6 || heights.filter(size => Math.abs(size - middle) <= Math.max(1, middle / 4)).length < heights.length * 0.8) continue;
    const places = cells.flatMap(at => Array.from({ length: CELL * CELL }, (_, step) => (Math.floor(at / w) * CELL + Math.floor(step / CELL)) * width + (at % w) * CELL + step % CELL));
    const lift = commonest(pixels, null) / commonest(pixels, places);
    out ??= Uint8Array.from(pixels);
    for (const place of places) out[place] = Math.min(255, Math.round(pixels[place]! * lift));
  }
  return out ?? pixels;
}

/** The height and the width of a square of cells that no letter can fill. */
const SOLID = 5;
/**
 * Prints dark letters on white where light letters stand on a dark band, for example the names of the columns. OCR loses such a band
 * if the page was scanned at an angle. The search starts between two words, where the band is dark over its full height, and follows
 * the upper and the lower edge in both directions.
 */
export function withoutDarkBands(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const [w, h] = [Math.floor(width / CELL), Math.floor(height / CELL)];
  if (w < 4 * STROKE || h < 4 * STROKE) return pixels;
  const paper = commonest(pixels, null);
  const most = paper * 0.7;
  const dark = new Uint8Array(w * h).fill(1);
  for (let y = 0; y < h * CELL; y++) for (let at = Math.floor(y / CELL) * w, place = y * width, end = at + w; at < end; at++, place += CELL) {
    if (dark[at]) for (let near = place; near < place + CELL; near++) if (pixels[near]! > most) { dark[at] = 0; break; }
  }
  const isDark = (x: number, y: number): boolean => x >= 0 && x < w && y >= 0 && y < h && dark[y * w + x] === 1;
  const seen = new Uint8Array(w * h);
  let out: Uint8Array | null = null;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!isDark(x, y) || seen[y * w + x] || isDark(x, y - 1)) continue;
    let bottom = y;
    while (isDark(x, bottom + 1)) bottom += 1;
    const size = bottom - y + 1;
    if (size < SOLID || size > h / 7 || !Array.from({ length: SOLID }, (_, step) => step).every(step => { for (let row = y + 1; row < bottom; row++) if (!isDark(x + step, row)) return false; return true; })) continue;
    // Letters do not touch the edges of the band.
    const edges = new Map<number, [number, number]>([[x, [y, bottom]]]);
    for (const step of [1, -1]) {
      let [top, low] = [y, bottom];
      for (let at = x + step; at >= 0 && at < w; at += step) {
        const [up, down] = [[-1, 0, 1].find(move => isDark(at, top + move)), [1, 0, -1].find(move => isDark(at, low + move))];
        if (up === undefined || down === undefined || isDark(at, top + up - 2) || isDark(at, low + down + 2)) break;
        [top, low] = [top + up, low + down];
        if (Math.abs(low - top + 1 - size) > 2) break;
        edges.set(at, [top, low]);
      }
    }
    for (const [at, [top, low]] of edges) for (let row = top; row <= low; row++) seen[row * w + at] = 1;
    if (edges.size < w / 10) continue;
    // The space between two lines of letters on a high band is no band: letters stand above and below it, and not the paper.
    const beside = [...edges].flatMap(([at, [top, low]]) => [[at, top - 2], [at, low + 2]] as const).filter(([, row]) => row >= 0 && row < h);
    if (beside.filter(([at, row]) => pixels[(row * CELL + 1) * width + at * CELL + 1]! > most).length < beside.length * 0.7) continue;
    const inside: number[] = [], border: number[] = [], halo: number[] = [];
    const add = (list: number[], at: number, row: number): void => {
      if (at >= 0 && at < w && row >= 0 && row < h) for (let line = 0; line < CELL; line++) for (let near = 0; near < CELL; near++) list.push((row * CELL + line) * width + at * CELL + near);
    };
    for (const [at, [top, low]] of edges) for (let row = top - 2; row <= low + 2; row++) add(row >= top && row <= low ? inside : row === top - 1 || row === low + 1 ? border : halo, at, row);
    const [first, last] = [Math.min(...edges.keys()), Math.max(...edges.keys())];
    for (const [at, side] of [[first, -1], [last, 1]] as const) for (let row = edges.get(at)![0] - 1; row <= edges.get(at)![1] + 1; row++) { add(border, at + side, row); add(halo, at + 2 * side, row); }
    const base = commonest(pixels, inside), middle = (base + paper) / 2;
    const light = inside.filter(place => pixels[place]! > middle).length;
    // Black letters on a gray band are not this case, and a band without letters stays as it is.
    if (light < inside.length * 0.01 || light > inside.length / 2 || inside.filter(place => pixels[place]! < base * 0.6 - 10).length > light) continue;
    out ??= Uint8Array.from(pixels);
    for (const place of inside) out[place] = Math.max(0, Math.min(255, Math.round((paper - pixels[place]!) * 255 / Math.max(1, paper - base))));
    for (const place of border) out[place] = 255;
    // The edge of a band is not sharp on a scan.
    for (const place of halo) if (pixels[place]! > paper / 2) out[place] = 255;
    // The edge of a sloped band leaves short dark lines there. A line that ends before the next cell belongs to the band.
    for (const [at, [top, low]] of edges) for (const [row, far] of [[top - 2, 0], [low + 2, CELL - 1]] as const) if (row >= 0 && row < h) for (let near = 0; near < CELL; near++) {
      const place = (line: number): number => (row * CELL + line) * width + at * CELL + near;
      if (pixels[place(far)]! > most) for (let line = 0; line < CELL; line++) out[place(line)] = 255;
    }
  }
  return out ?? pixels;
}

/** The width of a part of a page for the model. A narrow part is enlarged up to three times. */
const PART_WIDTH = 1900;
/** Parts of a page image, one below the other and larger than on the page. A part goes from `top` to `bottom`, over the full width between `left` and `right`. */
export async function partsOfImage(png: Uint8Array, parts: { left: number; right: number; top: number; bottom: number }[]): Promise<Uint8Array> {
  const { width = 1, height = 1 } = await sharp(png).metadata();
  const [left, right] = [Math.max(0, Math.floor(Math.min(...parts.map(part => part.left)))), Math.min(width, Math.ceil(Math.max(...parts.map(part => part.right))))];
  const scale = Math.max(1, Math.min(3, PART_WIDTH / Math.max(1, right - left)));
  const images = await Promise.all(parts.map(async part => {
    const [top, bottom] = [Math.max(0, Math.floor(part.top)), Math.min(height, Math.ceil(part.bottom))];
    const [w, h] = [Math.max(1, right - left), Math.max(1, bottom - top)];
    return { input: await sharp(png).extract({ left, top: Math.min(top, height - h), width: w, height: h }).resize({ width: Math.round(w * scale), height: Math.round(h * scale), fit: 'fill', kernel: 'cubic' }).png().toBuffer(), w: Math.round(w * scale), h: Math.round(h * scale) };
  }));
  const gap = 16;
  let at = gap;
  const placed = images.map(({ input, h }) => { const top = at; at += h + gap; return { input, left: gap, top }; });
  return sharp({ create: { width: images[0]!.w + 2 * gap, height: at, channels: 3, background: '#ffffff' } }).composite(placed).png({ compressionLevel: 6 }).toBuffer();
}

/** The image for OCR, and how much larger it is than the page image. */
export async function forOcr(png: Uint8Array): Promise<{ image: Uint8Array; scale: number }> {
  const { data, info: { width, height } } = await sharp(png).grayscale().raw().toBuffer({ resolveWithObject: true });
  const scale = Math.max(1, Math.min(MAX_SCALE, GOOD_SIDE / Math.max(width, height)));
  const clean = sharp(withoutLeaders(withoutRules(withoutHoles(withoutShade(withoutDarkBands(withoutShadow(withoutStreaks(data, width, height), width, height), width, height), width, height), width, height), width, height), width, height), { raw: { width, height, channels: 1 } });
  const image = await (scale > 1 ? clean.resize({ width: Math.round(width * scale), kernel: 'cubic' }) : clean).toColourspace('b-w').png({ compressionLevel: 1 }).toBuffer();
  return { image, scale };
}

/** The smallest value near each cell, up to `across` cells to the side and `down` cells up and down. */
function nearestDark(from: Uint8Array, w: number, h: number, across: number, down: number): Uint8Array {
  const [rows, out] = [new Uint8Array(from.length), new Uint8Array(from.length)];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let best = 255; for (let near = Math.max(0, x - across); near <= Math.min(w - 1, x + across); near++) best = Math.min(best, from[y * w + near]!); rows[y * w + x] = best; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let best = 255; for (let near = Math.max(0, y - down); near <= Math.min(h - 1, y + down); near++) best = Math.min(best, rows[near * w + x]!); out[y * w + x] = best; }
  return out;
}

/** The image with even light and without streaks, or the same image if it has no shadow and no streak. */
export async function withEvenLight(png: Uint8Array): Promise<Uint8Array> {
  const { data, info: { width, height } } = await sharp(png).grayscale().raw().toBuffer({ resolveWithObject: true });
  const even = withoutShadow(withoutStreaks(data, width, height), width, height);
  return even === (data as Uint8Array) ? png : await sharp(even, { raw: { width, height, channels: 1 } }).toColourspace('b-w').png({ compressionLevel: 1 }).toBuffer();
}

/** A part of a page image that holds text without a wide gap, in pixels of the page image. */
export interface Block { left: number; right: number; top: number; bottom: number }
/** The blocks of text of a page. `stack` puts some of them one below the other on an empty image. */
export interface Blocks { blocks: Block[]; stack: (chosen: Block[]) => Promise<{ image: Uint8Array; /** The place on the page of a point in the image. */ placeOf: (x: number, y: number) => { block: Block; x: number; y: number } | null }> }
/** The largest height of a stack in pixels. */
const STACK = 9000;
/**
 * Finds the blocks of text in the image for OCR. Lines of small text beside a large amount confuse OCR, and it reads two lines as
 * one. A block that stands alone has no such neighbor. `size` is the height of the text on the page.
 */
export async function blocksOf({ image, scale }: { image: Uint8Array; scale: number }, size: number): Promise<Blocks> {
  const { data, info: { width, height } } = await sharp(image).grayscale().raw().toBuffer({ resolveWithObject: true });
  const [w, h] = [Math.ceil(width / CELL), Math.ceil(height / CELL)];
  const paper = commonest(data, null), most = paper * 0.88, counts = new Uint8Array(w * h);
  for (let y = 0; y < height; y++) for (let x = 0, row = Math.floor(y / CELL) * w; x < width; x++) if (data[y * width + x]! < most) counts[row + Math.floor(x / CELL)]!++;
  // Text in one line and lines close to each other are joined.
  const filled = new Uint8Array(w * h);
  const fill = (length: number, count: number, along: number, across: number, gap: number): void => {
    for (let row = 0; row < count; row++) for (let at = 0, last = -Infinity; at < length; at++) {
      if (counts[row * across + at * along]! < 2) continue;
      for (let between = at - last <= gap ? last : at; between <= at; between++) filled[row * across + between * along] = 1;
      last = at;
    }
  };
  fill(w, h, 1, w, Math.max(2, Math.round(size * scale * 1.2 / CELL)));
  fill(h, w, w, 1, Math.max(2, Math.round(size * scale * 0.8 / CELL)));
  const part = new Int32Array(w * h), found: { id: number; x0: number; x1: number; y0: number; y1: number }[] = [];
  for (let start = 0; start < filled.length; start++) if (filled[start] && !part[start]) {
    const id = found.length + 1, cells = [start], box = { id, x0: w, x1: 0, y0: h, y1: 0 };
    part[start] = id;
    for (let next = 0; next < cells.length; next++) {
      const at = cells[next]!, x = at % w, y = Math.floor(at / w);
      box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x); box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y);
      for (const [other, inside] of [[at - 1, x > 0], [at + 1, x < w - 1], [at - w, y > 0], [at + w, y < h - 1]] as const) if (inside && filled[other] && !part[other]) { part[other] = id; cells.push(other); }
    }
    found.push(box);
  }
  // Pale labels above black values: OCR loses them. Each line of text becomes as dark as the darkest one.
  const deepest = new Uint8Array(w * h).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0, row = Math.floor(y / CELL) * w; x < width; x++) { const at = row + Math.floor(x / CELL); if (counts[at]! > 1 && data[y * width + x]! < deepest[at]!) deepest[at] = data[y * width + x]!; }
  const around = nearestDark(deepest, w, h, Math.max(1, Math.round(size * scale * 2 / CELL)), Math.max(1, Math.round(size * scale * 0.3 / CELL)));
  const inked = (value: number, at: number): number => { const depth = paper - around[at]!; return depth < paper * 0.12 || value >= paper ? value : Math.max(0, Math.round(paper - (paper - value) * paper / depth)); };
  const least = size * scale / CELL / 2;
  const placed = new Map<Block, (typeof found)[number]>(found.filter(box => box.y1 - box.y0 + 1 >= least && box.x1 - box.x0 + 1 >= least)
    .map(box => [{ left: box.x0 * CELL / scale, right: (box.x1 + 1) * CELL / scale, top: box.y0 * CELL / scale, bottom: (box.y1 + 1) * CELL / scale }, box]));
  return {
    blocks: [...placed.keys()],
    async stack(chosen) {
      const gap = Math.round(size * scale * 1.5), rows: { block: Block; box: (typeof found)[number]; at: number }[] = [];
      let end = gap;
      for (const block of chosen) {
        const box = placed.get(block)!, tall = (box.y1 - box.y0 + 1) * CELL;
        if (end + tall + gap > STACK) break;
        rows.push({ block, box, at: end });
        end += tall + gap;
      }
      const wide = Math.max(...rows.map(({ box }) => (box.x1 - box.x0 + 1) * CELL), 1) + 2 * gap, out = new Uint8Array(wide * end).fill(255);
      for (const { box, at } of rows) for (let y = box.y0 * CELL; y < Math.min(height, (box.y1 + 1) * CELL); y++) for (let x = box.x0 * CELL; x < Math.min(width, (box.x1 + 1) * CELL); x++) {
        // Text of another block that stands in the same box is left out.
        const owner = part[Math.floor(y / CELL) * w + Math.floor(x / CELL)]!;
        if (!owner || owner === box.id) out[(at + y - box.y0 * CELL) * wide + gap + x - box.x0 * CELL] = inked(data[y * width + x]!, Math.floor(y / CELL) * w + Math.floor(x / CELL));
      }
      return {
        image: await sharp(out, { raw: { width: wide, height: end, channels: 1 } }).toColourspace('b-w').png({ compressionLevel: 1 }).toBuffer(),
        placeOf: (x, y) => { const row = rows.find(({ box, at }) => y >= at - gap / 2 && y < at + (box.y1 - box.y0 + 1) * CELL + gap / 2); return row ? { block: row.block, x: (x - gap + row.box.x0 * CELL) / scale, y: (y - row.at + row.box.y0 * CELL) / scale } : null; }
      };
    }
  };
}
