// Proposes schemas with a live model from the sample workbooks and definitions, and prints them.
//   OPENAI_API_KEY=... node eval/schema.mjs
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { proposeSchema } from '@matt-o-matic/schema-adapter';
import { cachedProvider, HERE } from './score.mjs';
const folder = path.join(HERE, '..', 'samples');
for (const name of readdirSync(folder).filter(file => /\.(xlsx|csv|sql)$/.test(file))) {
  const proposal = await proposeSchema(path.join(folder, name), { provider: cachedProvider() });
  console.log(`== ${name}`);
  for (const table of proposal.tables) console.log(table.name, table.columns.map(column => `${column.name}:${column.type}${column.required ? '!' : ''}${column.description ? ` (${column.description})` : ''}`).join(', '), table.children ? `children ${table.children.map(child => child.name)}` : '');
  for (const { table, column, text } of proposal.questions) console.log(`  ? ${table}.${column ?? ''}: ${text.slice(0, 200)}`);
}
