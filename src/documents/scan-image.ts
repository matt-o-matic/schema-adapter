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
 * near the edge of the page. It is larger than a dot, and letters are not filled.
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
    for (let row = Math.max(0, y0 - 3); row <= Math.min(height - 1, y1 + 3); row++) out.fill(255, row * width + Math.max(0, x0 - 3), row * width + Math.min(width, x1 + 4));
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
  else for (const value of pixels) counts[value]!++;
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
    if (size < SOLID || size > h / 12 || !Array.from({ length: SOLID }, (_, step) => step).every(step => { for (let row = y + 1; row < bottom; row++) if (!isDark(x + step, row)) return false; return true; })) continue;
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
  const clean = sharp(withoutRules(withoutHoles(withoutShade(withoutDarkBands(data, width, height), width, height), width, height), width, height), { raw: { width, height, channels: 1 } });
  const image = await (scale > 1 ? clean.resize({ width: Math.round(width * scale), kernel: 'cubic' }) : clean).toColourspace('b-w').png({ compressionLevel: 1 }).toBuffer();
  return { image, scale };
}
