// Reads the table images with a real provider and compares each cell with the answers.
//   OPENAI_API_KEY=... node eval/tables.mjs [runs]
import { readFileSync } from 'node:fs';
import { readDocument } from '@matt-o-matic/schema-adapter';
import { openai } from '@matt-o-matic/schema-adapter/openai';

const folder = new URL('./documents/', import.meta.url);
const cases = JSON.parse(readFileSync(new URL('answers.json', folder))).filter(item => !item.schema);
const provider = openai({ apiKey: process.env.OPENAI_API_KEY });
const runs = Number(process.argv[2] ?? 2);

await Promise.all(cases.flatMap(({ file, answers }) => Array.from({ length: runs }, async (_, run) => {
  const started = Date.now();
  const { tables } = await readDocument({ bytes: new Uint8Array(readFileSync(new URL(file, folder))), fileName: file }, { readImages: { provider, sendDocument: true } });
  const [table] = tables;
  const wrong = [];
  answers.rows.forEach((cells, r) => cells.forEach((value, c) => {
    const got = table?.rows[r]?.cells[c] ?? null;
    if (got !== value) wrong.push(`${r}/${c}: ${value} → ${got}`);
  }));
  console.log(`${file} run ${run + 1}: ${tables.length} table, rows ${table?.rows.length}/${answers.rows.length}, header ${JSON.stringify(table?.columns) === JSON.stringify(answers.columns)}, wrong cells ${wrong.length}, ${Date.now() - started} ms`, wrong.slice(0, 5), table?.notes);
})));
