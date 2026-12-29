// Prepares the image of a page for OCR: it takes out punch holes and ruled lines, and enlarges small text.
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
  const clean = sharp(withoutRules(withoutHoles(data, width, height), width, height), { raw: { width, height, channels: 1 } });
  const image = await (scale > 1 ? clean.resize({ width: Math.round(width * scale), kernel: 'cubic' }) : clean).toColourspace('b-w').png({ compressionLevel: 1 }).toBuffer();
  return { image, scale };
}
