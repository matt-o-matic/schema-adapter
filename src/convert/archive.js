import unzipper from 'unzipper';

const END = Buffer.from('PK\x05\x06', 'latin1');
const END_BYTES = 22;

/**
 * Opens a zip file. The library looks for the end record in the last 80 bytes only. A comment of up to 65,535
 * bytes can follow the record, and some programs write more bytes there without a note of their length.
 */
export function openArchive(bytes) {
  const buffer = Buffer.from(bytes);
  const ends = [];
  for (let at = buffer.lastIndexOf(END); at >= 0 && at >= buffer.length - END_BYTES - 0xffff; at = at ? buffer.lastIndexOf(END, at - 1) : -1) {
    if (at + END_BYTES <= buffer.length) ends.push(at);
  }
  const end = ends.find(at => at + END_BYTES + buffer.readUInt16LE(at + END_BYTES - 2) === buffer.length) ?? ends[0];
  return unzipper.Open.buffer(buffer, end === undefined ? {} : { tailSize: buffer.length - end });
}
