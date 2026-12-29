// Detects images, media, charts, diagrams and embedded objects inside Office files.
// The text extractor does not transcribe them, so a file that has any is marked as
// needing visual inspection. It reads names from the archive directory
// that convert.js has already opened.

const IMAGE_EXT = /\.(png|jpe?g|gif|bmp|tiff?|emf|wmf|svg|webp|ico)$/i;
const MEDIA_EXT = /\.(mp3|mp4|m4a|m4v|wav|wma|wmv|avi|mov|mpe?g|ogg|oga|ogv|webm|aac|flac|3gp)$/i;
const ROOTS = { docx: 'word', pptx: 'ppt', xlsx: 'xl', xlsm: 'xl' };

function detectEmbeddedMedia(names, documentType) {
  const root = ROOTS[documentType];
  if (!root) return null;
  const signals = { embeddedImages: 0, embeddedMedia: 0, charts: 0, diagrams: 0, embeddedObjects: 0 };
  const charts = new RegExp(`^${root}/charts/chart[^/]*\\.xml$`, 'i');
  const diagrams = new RegExp(`^${root}/diagrams/data[^/]*\\.xml$`, 'i');
  for (const name of names) {
    if (!name.startsWith(`${root}/`)) continue;
    if (name.startsWith(`${root}/media/`)) {
      if (MEDIA_EXT.test(name)) signals.embeddedMedia += 1;
      else if (IMAGE_EXT.test(name)) signals.embeddedImages += 1;
      else signals.embeddedMedia += 1;
    } else if (charts.test(name)) {
      signals.charts += 1;
    } else if (diagrams.test(name)) {
      signals.diagrams += 1;
    } else if (name.startsWith(`${root}/embeddings/`)) {
      signals.embeddedObjects += 1;
    }
  }
  return { inspectable: Object.values(signals).some(n => n > 0), signals };
}

export { detectEmbeddedMedia };
