// Fails if a package that users install has a license that is not on this list.
import { readFileSync } from 'node:fs';

const ALLOWED = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0']);
// The prebuilt libvips library of sharp. It is a separate shared library, which users can replace.
const LGPL = /^@img\/sharp-(?:libvips-|win32-|wasm32$)/;
const root = new URL('../', import.meta.url);
const { packages } = JSON.parse(readFileSync(new URL('package-lock.json', root), 'utf8'));
const { peerDependencies } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

// Peer packages are development packages in the lock file, and users install them too.
const wanted = new Set();
const queue = Object.keys(peerDependencies);
while (queue.length) {
  const name = queue.pop();
  const key = `node_modules/${name}`;
  if (wanted.has(key) || !packages[key]) continue;
  wanted.add(key);
  queue.push(...Object.keys(packages[key].dependencies ?? {}));
}
const counts = {};
const bad = [];
for (const [key, entry] of Object.entries(packages)) {
  if (!key || (entry.dev && !wanted.has(key))) continue;
  const name = key.replace(/^.*node_modules\//, '');
  const parts = String(entry.license ?? 'none').split(/ AND /);
  counts[entry.license] = (counts[entry.license] ?? 0) + 1;
  if (!parts.every(part => ALLOWED.has(part) || (part === 'LGPL-3.0-or-later' && LGPL.test(name)))) bad.push(`${name}: ${entry.license ?? 'no license'}`);
}
if (bad.length) { console.error(`Licenses to check:\n${bad.join('\n')}`); process.exit(1); }
console.log(`Licenses of installed packages: ${Object.entries(counts).map(([name, count]) => `${name} ${count}`).join(', ')}.`);
