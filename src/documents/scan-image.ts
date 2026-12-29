// Prepares the image of a page for OCR: it takes out the ruled lines and enlarges small text.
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

/** The image for OCR, and how much larger it is than the page image. */
export async function forOcr(png: Uint8Array): Promise<{ image: Uint8Array; scale: number }> {
  const { data, info: { width, height } } = await sharp(png).grayscale().raw().toBuffer({ resolveWithObject: true });
  const scale = Math.max(1, Math.min(MAX_SCALE, GOOD_SIDE / Math.max(width, height)));
  const clean = sharp(withoutRules(data, width, height), { raw: { width, height, channels: 1 } });
  const image = await (scale > 1 ? clean.resize({ width: Math.round(width * scale), kernel: 'cubic' }) : clean).toColourspace('b-w').png({ compressionLevel: 1 }).toBuffer();
  return { image, scale };
}
