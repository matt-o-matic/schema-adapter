// Changes the package name everywhere: node scripts/rename.mjs new-name (or @scope/new-name).
// Then run: npm install, npm run check. The name of the repository on GitHub does not change.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const [name] = process.argv.slice(2);
if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name ?? '')) { console.error('Usage: node scripts/rename.mjs <new-name>'); process.exit(1); }
const old = JSON.parse(readFileSync('package.json', 'utf8')).name;
const short = value => value.replace(/^@[^/]+\//, '');
const title = value => { const words = short(value).replace(/[-_.]+/g, ' '); return words[0].toUpperCase() + words.slice(1); };
const escaped = value => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
// The full name is for imports and installs. The command, the header and the texts use the short name.
const imports = new RegExp(`([Ff]rom '|(?:[Ff]rom|in) \`|import\\('|resolve\\(\`|"name": "|npm install |npm view |node_modules/)${escaped(old)}(?![\\w-])`, 'g');
for (const file of execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)) {
  if (!existsSync(file)) continue;
  const bytes = readFileSync(file);
  if (bytes.includes(0) || file === 'CHANGELOG.md') continue;
  const text = bytes.toString('utf8');
  const next = text.replace(imports, '$1\0').replaceAll(old, short(name)).replaceAll(short(old), short(name)).replaceAll(title(old), title(name)).replaceAll('\0', name);
  if (next !== text) writeFileSync(file, next);
}
if (existsSync(`bin/${short(old)}.js`)) renameSync(`bin/${short(old)}.js`, `bin/${short(name)}.js`);
console.log(`${old} is now ${name}.`);
