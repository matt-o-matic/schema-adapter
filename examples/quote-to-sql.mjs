// A quote in Word or PDF into a parent row and its child rows, with a SQL insert.
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { extractRecords } from '@matt-o-matic/schema-adapter';
import { openai } from '@matt-o-matic/schema-adapter/openai';

const here = name => fileURLToPath(new URL(name, import.meta.url));
const schema = JSON.parse(await readFile(here('schemas/quote.json'), 'utf8'));

export async function saveQuotes(file, provider, db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS quotes (id INTEGER PRIMARY KEY, quote_number TEXT NOT NULL, vendor TEXT NOT NULL, quote_date TEXT NOT NULL, total REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS quote_items (quote_id INTEGER NOT NULL REFERENCES quotes(id), sku TEXT, description TEXT NOT NULL, quantity REAL, unit_price REAL, amount REAL);`);
  const addQuote = db.prepare('INSERT INTO quotes (quote_number, vendor, quote_date, total) VALUES (?, ?, ?, ?)');
  const addItem = db.prepare('INSERT INTO quote_items (quote_id, sku, description, quantity, unit_price, amount) VALUES (?, ?, ?, ?, ?, ?)');

  const { records, failed } = await extractRecords(file, { schema, provider, sendDocument: true });
  const toReview = records.filter(record => !record.ready);
  db.exec('BEGIN');
  try {
    for (const { data, children } of records.filter(record => record.ready)) {
      const { lastInsertRowid } = addQuote.run(data.quote_number, data.vendor, data.quote_date, data.total);
      for (const item of children.items) addItem.run(lastInsertRowid, item.sku, item.description, item.quantity, item.unit_price, item.amount);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { saved: records.length - toReview.length, toReview, failed };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const db = new DatabaseSync(':memory:');
  const result = await saveQuotes(process.argv[2] ?? here('files/quote.docx'), openai({ apiKey: process.env.OPENAI_API_KEY }), db);
  console.log(JSON.stringify(result, null, 2));
  console.table(db.prepare('SELECT * FROM quotes').all());
  console.table(db.prepare('SELECT * FROM quote_items').all());
}
