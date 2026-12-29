// Fails if a file, an old version of a file or a commit message has a private term. The terms are
// not in the repository: they come from the PRIVATE_TERMS variable or from the ignored file
// .private-terms, one regular expression on each line. The general patterns below always run.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { inflateRawSync, inflateSync } from 'node:zlib';

const git = (args, input) => execFileSync('git', args, { input, maxBuffer: 1 << 30 });
const general = [
  ['a home folder', /(?:\/home\/|\/Users\/|[A-Z]:\\Users\\)(?!runner\b)[\w.-]+/],
  ['a secret key', /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{30,}|AKIA[A-Z0-9]{16})\b|-----BEGIN [A-Z ]*PRIVATE KEY/],
  ['an email address', /\b[\w.+-]+@(?!(?:[\w-]+\.)*example\.(?:com|org|net)\b)(?!users\.noreply\.github\.com\b)[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|co|us|ai)\b/i]
];
const source = process.env.PRIVATE_TERMS || (existsSync('.private-terms') ? readFileSync('.private-terms', 'utf8') : '');
const terms = source.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#')).map((line, index) => [`private term ${index + 1}`, new RegExp(line, 'i')]);
if (!terms.length) {
  // A pull request from a fork gets no secrets. Every other run must have the list.
  if (process.env.CI && process.env.PRIVATE_TERMS_OPTIONAL !== 'true') { console.error('PRIVATE_TERMS is not set.'); process.exit(1); }
  console.warn('No list of private terms. Only the general patterns were checked.');
}

const found = [];
const check = (where, text, patterns = [...general, ...terms]) => { for (const [name, pattern] of patterns) if (pattern.test(text)) found.push(`${where}: ${name}`); };

/** The text parts of an Office file. They are compressed, so a search in the file itself finds nothing. */
function officeParts(bytes) {
  const parts = [];
  let at = bytes.readUInt32LE(bytes.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1')) + 16);
  while (bytes.readUInt32LE(at) === 0x02014b50) {
    const [method, size, nameLength, extra, comment, start] = [bytes.readUInt16LE(at + 10), bytes.readUInt32LE(at + 20), bytes.readUInt16LE(at + 28), bytes.readUInt16LE(at + 30), bytes.readUInt16LE(at + 32), bytes.readUInt32LE(at + 42)];
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    const from = start + 30 + bytes.readUInt16LE(start + 26) + bytes.readUInt16LE(start + 28);
    const data = bytes.subarray(from, from + size);
    if (/\.(?:xml|rels|txt|vml)$/.test(name)) parts.push([name, (method ? inflateRawSync(data) : data).toString('utf8')]);
    at += 46 + nameLength + extra + comment;
  }
  return parts;
}

function checkFile(where, bytes) {
  if (/package-lock\.json$/.test(where)) return check(where, bytes.toString('utf8'), terms);
  if (/\.pdf$/.test(where)) {
    const text = bytes.toString('latin1');
    // The encoded streams of a PDF have random letters. Only the streams with text are read.
    check(where, text.replace(/stream\r?\n[\s\S]*?endstream/g, ''));
    for (const { 1: stream } of text.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) {
      let plain = '';
      try { plain = inflateSync(Buffer.from(stream, 'latin1')).toString('latin1'); } catch { /* another encoding */ }
      if (/\bBT\b[\s\S]*\bET\b/.test(plain)) check(where, plain, terms);
    }
    return;
  }
  if (bytes.toString('latin1', 0, 4) === 'PK\x03\x04') { for (const [name, text] of officeParts(bytes)) check(`${where}!${name}`, text); return; }
  if (bytes.includes(0)) { check(where, bytes.toString('latin1')); return; }
  bytes.toString('utf8').split('\n').forEach((line, index) => check(`${where}:${index + 1}`, line));
}

// New files count too, so that the check fails before the commit.
const files = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).toString().split('\0').filter(Boolean);
for (const file of files) { check(`the name ${file}`, file); if (existsSync(file)) checkFile(file, readFileSync(file)); }

// A public repository shows every old version too.
let commits = 0;
const refs = ['--branches', '--tags', '--remotes'];
if (git(['rev-list', '--max-count=1', ...refs]).length) {
  const names = new Map(git(['rev-list', '--objects', ...refs]).toString().split('\n').map(line => [line.slice(0, 40), line.slice(41)]).filter(([, name]) => name));
  const out = git(['cat-file', '--batch'], [...names.keys()].join('\n'));
  for (let at = 0; at < out.length;) {
    const end = out.indexOf(10, at);
    const [hash, type, size] = out.toString('latin1', at, end).split(' ');
    if (type === 'blob') { check(`an old name ${names.get(hash)}`, names.get(hash)); checkFile(`${hash.slice(0, 9)} ${names.get(hash)}`, out.subarray(end + 1, end + 1 + Number(size))); }
    at = end + 1 + Number(size) + 1;
  }
  for (const entry of git(['log', ...refs, '--format=%h%x00%B%x01']).toString().split('\x01').filter(item => item.trim())) {
    const [hash, body = ''] = entry.trim().split('\0');
    check(`commit ${hash}`, body.replace(/^Co-Authored-By:.*$/gim, ''));
    commits += 1;
  }
}
if (found.length) { console.error(`Private content:\n${[...new Set(found)].join('\n')}`); process.exit(1); }
console.log(`No private content in ${files.length} files and ${commits} commits. ${terms.length} private terms and ${general.length} general patterns.`);
