// Finds the pictures that are placed on slides or in a Word document. It runs only after
// convert.js has accepted the file, so the archive already passed the path, size,
// encryption and macro checks.

import path from 'node:path';
import unzipper from 'unzipper';
import { imageSize } from './imageSize.js';

const RASTER = /\.(png|jpe?g|gif|bmp|tiff?|webp)$/i;
const VECTOR = /\.(emf|wmf|svg)$/i;
const LIMITS = Object.freeze({
  maxImages: 40,
  minPixels: 100 * 100,
  maxImageBytes: 20 * 1024 * 1024,
  maxXmlBytes: 16 * 1024 * 1024
});

function attr(tag, name) {
  const m = new RegExp(`\\s${name.replace(':', '\\:')}\\s*=\\s*(["'])(.*?)\\1`, 's').exec(tag);
  return m ? m[2] : undefined;
}

function relationships(xml, base) {
  const out = [];
  for (const [tag] of xml.matchAll(/<Relationship\s[^>]*\/?\s*>/g)) {
    const id = attr(tag, 'Id');
    const target = attr(tag, 'Target');
    if (!id || !target || attr(tag, 'TargetMode') === 'External') continue;
    const resolved = target.startsWith('/') ? target.slice(1) : path.posix.normalize(path.posix.join(base, target));
    if (!resolved.startsWith('../')) out.push({ id, target: resolved, type: attr(tag, 'Type') || '' });
  }
  return out;
}

async function readEntry(entry, max) {
  if (!entry || !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize > max) return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of entry.stream()) {
    if ((size += chunk.length) > max || size > entry.uncompressedSize) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const isPicture = (entries, rel) => /\/image$/.test(rel.type) && entries.has(rel.target) && (RASTER.test(rel.target) || VECTOR.test(rel.target));

// Pictures placed in the content, in reading order: [{ name, label, raster }].
// PowerPoint: images referenced by the slides themselves (not layouts or masters).
// Word: images referenced by the main document.
async function picturesInOrder(entries, type) {
  const text = async name => (await readEntry(entries.get(name), LIMITS.maxXmlBytes))?.toString('utf8') || '';
  const used = new Map();
  if (type === 'pptx') {
    const presentationRels = new Map(relationships(await text('ppt/_rels/presentation.xml.rels'), 'ppt').map(r => [r.id, r.target]));
    const slides = [...(await text('ppt/presentation.xml')).matchAll(/<p:sldId\s[^>]*>/g)]
      .map(([tag]) => presentationRels.get(attr(tag, 'r:id')))
      .filter(Boolean);
    for (const [index, slide] of slides.entries()) {
      const rels = await text(`${path.posix.dirname(slide)}/_rels/${path.posix.basename(slide)}.rels`);
      for (const rel of relationships(rels, path.posix.dirname(slide))) {
        if (!isPicture(entries, rel)) continue;
        if (!used.has(rel.target)) used.set(rel.target, []);
        if (!used.get(rel.target).includes(index + 1)) used.get(rel.target).push(index + 1);
      }
    }
    return [...used].map(([name, slideNumbers]) => ({ name, label: `Slide ${slideNumbers.join(', ')}`, raster: RASTER.test(name) }));
  }
  if (type === 'docx') {
    for (const rel of relationships(await text('word/_rels/document.xml.rels'), 'word')) {
      if (isPicture(entries, rel) && !used.has(rel.target)) used.set(rel.target, true);
    }
    return [...used.keys()].map((name, i) => ({ name, label: `Image ${i + 1}`, raster: RASTER.test(name) }));
  }
  return [];
}

/** Returns { images: [{ label, bytes }], unread }. `unread` counts vector, small, damaged and extra pictures. */
export async function officePictures(bytes, format) {
  const directory = await unzipper.Open.buffer(Buffer.from(bytes));
  const entries = new Map(directory.files.map(entry => [entry.path, entry]));
  const images = [];
  let unread = 0;
  for (const { name, label, raster } of await picturesInOrder(entries, format)) {
    const image = raster && images.length < LIMITS.maxImages ? await readEntry(entries.get(name), LIMITS.maxImageBytes) : null;
    const size = image && imageSize(image);
    if (!image || (size && size.width * size.height < LIMITS.minPixels)) { unread += 1; continue; }
    images.push({ label, bytes: image });
  }
  return { images, unread };
}
