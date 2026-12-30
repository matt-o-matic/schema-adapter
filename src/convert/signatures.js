// Content-signature checks. They run before a file is parsed, so a renamed or damaged file
// gets a clear message and not a parser error.
import { AdapterError } from '../errors.js';
import { wide } from './charset.js';

const starts = signature => bytes => signature.every((value, index) => bytes[index] === value);
const ascii = (bytes, start, end) => Buffer.from(bytes.subarray(start, end)).toString('latin1');

export const IMAGE_EXTENSIONS = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', gif: 'gif' };
const IMAGES = {
  png: starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpeg: starts([0xff, 0xd8, 0xff]),
  webp: bytes => ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP',
  gif: bytes => ['GIF87a', 'GIF89a'].includes(ascii(bytes, 0, 6))
};
const OFFICE = { docx: 'Word document', xlsx: 'Excel workbook', xlsm: 'Excel workbook', pptx: 'PowerPoint presentation' };
const TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroenabled.12',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv',
  tsv: 'text/tab-separated-values', json: 'application/json', html: 'text/html',
  png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif'
};
const OTHER_NAMES = { markdown: 'md', htm: 'html', log: 'txt', jpg: 'jpeg' };

/** The format from the file name, or from the content type if the name has no extension. */
export function fileFormat(fileName, contentType) {
  const extension = String(fileName || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (extension) return Object.hasOwn(TYPES, extension) ? extension : Object.hasOwn(OTHER_NAMES, extension) ? OTHER_NAMES[extension] : null;
  const type = String(contentType || '').toLowerCase().split(';')[0].trim();
  return Object.keys(TYPES).find(key => TYPES[key] === (type === 'image/jpg' ? 'image/jpeg' : type)) ?? null;
}

export function checkSignature(bytes, format, name) {
  const mismatch = label => {
    if (starts([0xd0, 0xcf, 0x11, 0xe0])(bytes)) {
      throw new AdapterError('ENCRYPTED_FILE', `${name} is encrypted, or it is an old Office file with a new extension. Remove the password, or save it again as ${label}.`);
    }
    throw new AdapterError('SIGNATURE_MISMATCH', `${name} is not a valid ${label}. Its content does not match its file type.`);
  };
  if (IMAGES[format]) {
    // An image with the wrong image extension is safe to read as what it is.
    if (!Object.values(IMAGES).some(matches => matches(bytes))) mismatch(`${format.toUpperCase()} image`);
  } else if (format === 'pdf') {
    // PDF readers accept the header anywhere in the first 1024 bytes.
    if (!Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-', 0, 'latin1')) mismatch('PDF');
  } else if (OFFICE[format]) {
    if (!starts([0x50, 0x4b, 0x03, 0x04])(bytes)) mismatch(OFFICE[format]);
  } else {
    const utf16 = starts([0xff, 0xfe])(bytes) || starts([0xfe, 0xff])(bytes);
    if (!utf16 && bytes.includes(0) && !wide(bytes)) mismatch(`${format.toUpperCase()} file`);
  }
}

export const isImage = format => Boolean(IMAGES[format]);
