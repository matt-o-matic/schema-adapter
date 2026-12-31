// Packs the library, installs it in an empty project, and does what the README says.
// Then installs the last commit from git, because the README tells people to install from GitHub.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { name } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const folder = mkdtempSync(path.join(tmpdir(), 'package-check-'));
const npm = (cwd, ...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, encoding: 'utf8' });
const node = (...args) => nodeIn(folder, ...args);
const nodeIn = (cwd, ...args) => execFileSync(process.execPath, args, { cwd, encoding: 'utf8' });
const need = (ok, message) => { if (!ok) throw new Error(message); };
try {
  if (!process.env.npm_execpath) throw new Error('Run this with npm run check:package.');
  const [packed] = JSON.parse(npm(root, 'pack', '--json', '--pack-destination', folder));
  const files = packed.files.map(file => file.path);
  need(!files.some(file => /^(?:src|test|eval|samples|docs\/(?!api))|\.env|private/.test(file)), 'The package has files that do not belong in it.');
  writeFileSync(path.join(folder, 'package.json'), '{"name":"stranger","private":true,"type":"module"}');
  npm(folder, 'install', '--no-audit', '--no-fund', `./${packed.filename}`, `typescript@${JSON.parse(readFileSync(path.join(root, 'node_modules/typescript/package.json'), 'utf8')).version}`, '@types/node@22');
  const installed = path.join('node_modules', ...name.split('/'));
  need(/ready: false/.test(node(path.join(installed, 'examples', 'quick-start.mjs'))), 'The quick start gave a different result.');
  // The code block in the README, as a reader copies it.
  const code = /```js\n(import \{ fileURLToPath[\s\S]*?)```/.exec(readFileSync(path.join(root, 'README.md'), 'utf8'))[1];
  writeFileSync(path.join(folder, 'start.mjs'), code);
  need(/Sam Ortiz/.test(node('start.mjs')), 'The code in the README does not run.');
  copyFileSync(path.join(root, 'examples', 'files', 'march.csv'), path.join(folder, 'march.csv'));
  const bin = Object.values(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).bin)[0];
  need(JSON.parse(node(path.join(installed, bin), 'tables', 'march.csv'))[0].rows === 3, 'The command line does not work.');
  writeFileSync(path.join(folder, 'types.ts'), `import { readDocument, type Table } from '${name}';\nimport { openai } from '${name}/openai';\nexport const provider = openai({ apiKey: 'x' });\nexport const tables: Table[] = (await readDocument('march.csv')).tables;\n`);
  node(path.join('node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '--strict', '--module', 'nodenext', '--target', 'es2023', '--types', 'node', 'types.ts');
  const git = path.join(folder, 'from-git');
  mkdirSync(git);
  writeFileSync(path.join(git, 'package.json'), '{"name":"stranger","private":true,"type":"module"}');
  npm(git, 'install', '--no-audit', '--no-fund', `git+${pathToFileURL(root).href.replace(/\/$/, '')}`);
  need(/ready: false/.test(nodeIn(git, path.join(installed, 'examples', 'quick-start.mjs'))), 'The quick start does not run after an installation from git.');
  console.log(`${packed.filename}: ${files.length} files, ${Math.round(packed.size / 1024)} KB. The quick start, the command line and the types work in an empty project, and an installation from git works.`);
} finally { rmSync(folder, { recursive: true, force: true, maxRetries: 5 }); }
