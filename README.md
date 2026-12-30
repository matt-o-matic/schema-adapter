# schema-adapter

Turn spreadsheets, documents and scans into JSON rows that match your table schema.

You give it a workbook, SQL or a JSON Schema. It proposes a target schema, and you correct it.
Then it maps each file to that schema. You review the mapping once, and code converts the rows.
A row that does not convert safely is set aside with a reason. It is never guessed.

- Works without a network and without a model. Local rules read files, propose schemas and suggest mappings.
- With a model, it understands unusual column names, reads tables from scans, and reads receipts, quotes and invoices.
- TypeScript, Node 22.13 or later, ESM. Files are read in worker threads.
- [Measured accuracy](#measured-accuracy) on public files, with the weak results too.

## Install

```sh
npm install @matt-o-matic/schema-adapter
```

To read text in scans on your own computer, also install the optional OCR packages (English):

```sh
npm install tesseract.js @tesseract.js-data/eng
```

`extractRecords` needs them for scanned pages. Without them, every value from a scan goes to review.

## Quick start

This runs without a key. The two CSV files are in `node_modules/@matt-o-matic/schema-adapter/examples/files`.
Run the same code with `node node_modules/@matt-o-matic/schema-adapter/examples/quick-start.mjs`.

```js
import { fileURLToPath } from 'node:url';
import { acceptProposal, applyMapping, approveMapping, proposeSchema, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';

const file = name => fileURLToPath(import.meta.resolve(`@matt-o-matic/schema-adapter/examples/files/${name}`));

// 1. Propose a schema. Show it to a person, with its evidence and its questions.
const proposal = await proposeSchema(file('members-target.csv'), { name: 'members' });
for (const question of proposal.questions) console.log(`Question: ${question.text}`);

// 2. Correct it. It is plain JSON. An alias is a name that other files use.
const column = name => proposal.tables[0].columns.find(item => item.name === name);
column('member_id').aliases.push('Member #');
column('birth_date').aliases.push('DOB');
column('active').aliases.push('Is Active');
proposal.questions = []; // A person settled them.
const [schema] = acceptProposal(proposal);

// 3. Read a file and suggest a mapping.
const { tables: [table] } = await readDocument(file('march.csv'));
const mapping = await suggestMapping({ schema, table });
for (const [target, field] of Object.entries(mapping.fields)) console.log(`${target} <- ${field.source ?? field.op} (${field.status}) ${field.why}`);

// 4. A person checks every column, once. Store the approved mapping for later files with the same columns.
const approved = approveMapping({ schema, table, mapping, reviewed: schema.columns.map(item => item.name) });

// 5. Convert. Use the rows only if `ready` is true, or decide what to do with the quarantine.
const { rows, quarantine, ready } = await applyMapping({ schema, table, approved });
console.log({ ready, rows, quarantine: quarantine.map(item => ({ row: item.row, reasons: item.errors.map(error => `${error.column}: ${error.reason}`).join(' ') })) });
```

The last row has the date `13/45/1990`, so it is in `quarantine` with the reason, and `ready` is false:

```text
{
  ready: false,
  rows: [ { member_id: '00201', full_name: 'Sam Ortiz', birth_date: '1991-02-13', plan: 'Basic', active: true }, ... ],
  quarantine: [ { row: 4, reasons: 'birth_date: ...' } ]
}
```

Each entry in `quarantine` is `{ row, page, errors: [{ column, value, reason }] }`.

### Correct a mapping

A mapping is plain JSON, with one entry for each target column. Replace an entry before you call `approveMapping`:

```js
mapping.fields.start_date = { op: 'date', source: 'Start', order: 'MDY' };   // 03/04/2026 is March 4
mapping.fields.department = { op: 'map', source: 'Dept Code', values: { WH: 'Warehouse', OFF: 'Office' } };
mapping.fields.last_name = { op: 'name', source: 'Full Name', part: 'last' };
mapping.fields.region = { op: 'skip' };                                       // stays null
```

A column that matches nothing gets `skip` with the status `review`, so look at each entry that is not `ok`.
A code that is not in `values` sends its row to the quarantine. [The API reference](docs/api.md#map-a-table) lists every operation.

### Start from a table definition

`proposeSchema` also takes a file with SQL `CREATE TABLE`, a JSON Schema or a data dictionary, or the SQL itself:

```js
const proposal = await proposeSchema({ sql: 'CREATE TABLE staff (id SERIAL PRIMARY KEY, last_name VARCHAR(50) NOT NULL, start_date DATE)' });
```

Columns that the database fills in, such as `id` here, are left out. `proposal.leftOut` lists them.
Text lengths are checked. The size and the decimals of a type such as `NUMERIC(5,2)` are not, so your database must check them.

Prefer to click? Start the local review page and open the address that it prints:

```sh
npx schema-adapter demo
```

## What it reads

| Content | Support |
|---|---|
| **Tables** in XLSX, XLSM, CSV, TSV, JSON, DOCX, PPTX, HTML and Markdown | Full. No model is needed. For a sheet with a difficult layout, a model can say what each row and column is (`readSheets`). |
| **Tables** in PDF with text, such as price lists | No model is needed. The reader uses the drawn lines and the places of the text. Quality depends on the layout, see [Measured accuracy](#measured-accuracy). A model can place the text instead (`readPages`). Compare the rows with the file before you approve a mapping. |
| **Tables** in images (PNG, JPEG, WebP, GIF) and scanned PDFs | Full. Needs a model that reads images. Every value needs a review. |
| **Receipts, quotes and invoices**, one or many in a file | Needs a model. Code checks every value against the document. A value that fails is null and goes to review. |
| **Lists**, such as repeated "Name: ..." blocks or steady bullets | Best effort, only in a document without a table. Every value needs a review. An unsteady list gives no rows and a reason. |
| **Prose**, such as contracts and letters | Not supported. |
| `.doc`, `.xls`, `.ppt` | Not supported. Save the file in the current format. |

## Measured accuracy

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/accuracy-dark.svg">
  <img src="docs/accuracy-light.svg" width="760" alt="Bar chart of the measured accuracy. Stock and store lists 96%, bills of materials 99%, cells and column names of PDF price lists 100%, receipt totals 88% and 68%, invoices found 100%. The tables below have every number.">
</picture>

Each number is the first run on files that were not used to adjust the library. Some of the errors are fixed since then. The chart does not include those fixes.
Real documents are more varied than any test. Test with your own files before you rely on a rate.

### Tables

"Right" means that the cell has the right value in the right column. A cell that is wrong but marked for review, or that stands in a row that was set aside, counts as not right. Columns where more than one answer can be right were not scored.
About half of the cells are blank in the right answer, and a blank that stays blank counts as right. So the table also gives the rate for the cells that hold a value.
All runs used `gpt-6-luna`. Each number is the mean of two runs, and nobody corrected the mapping.

| Files | What the model sees | All cells | Cells that hold a value | Wrong and not marked |
|---|---|---|---|---|
| Stock, store and price lists: 50 public files, 10,725 rows | Five real values for each column, and the layout of the sheet (`share: 'raw'`, `readSheets`) | 96% | 97% | 0 of 72,092 cells in both runs |
| The same 50 files | Masked samples (the default) | 90% | 92% | 0 and 91 |
| Bills of materials: 16 public files, 755 rows | Masked samples | 99% | 99% | 1 of 5,011 |

- The lists are XLSX and CSV files from shops, firms, museums, public bodies and research data. Earlier versions got 73%, 94%, 85%, 91%, 87%, 83% and 93% on seven other sets of new lists, the first six of them with masked samples. After each set, the causes were fixed, and the next set was new again.
- None of the 50 lists has one price column for each size or shop. This is the weakest layout: the one such list in the set before got 25%.
- An earlier version got 96% on 16 other bills of materials with 603 rows. 17 of the 4,760 cells were wrong and not marked.

| PDF price lists: 30 pages of 17 public lists | Cells right | Column names right |
|---|---|---|
| With a model (`readPages`) | 100% | 100% |
| Without a model | 96% | 85% |

In two earlier tests without a model, 95% and 83% of the cells were right, and 84% and 80% of the column names. [The plan](docs/plan.md#tables-in-pdfs-with-text) says what went wrong.

### Receipts

The checks were measured alone on real receipts from two public research sets, SROIE and WildReceipt. This measurement uses the text and the answers of the sets, without a model and without OCR.
The rules were adjusted on one half of each set. The numbers are from the other half, 1,182 receipts, which was scored only at the end.

| Field | Right values that pass without a review | Wrong printed values that would pass |
|---|---|---|
| Date | 98% and 90% | 0 of 52 |
| Total | 88% and 68% | 12 of 6,284 |
| Vendor | 95% and 89% | 147 of 5,326 |

The first percentage is for SROIE and the second is for WildReceipt. "Wrong printed values" are all the other amounts, dates and lines at the top of the same receipts. One of them reaches you only if the model also picks it.

### Invoices

These documents are made up. "Silent" means a wrong value that was not marked for review. Each file ran two times with `gpt-6-luna`.

| Files | Invoices found, with the right pages | Records that need no review | Silent wrong money, dates, vendors or invoice numbers |
|---|---|---|---|
| 100-page PDFs with text (2, 37 and 100 invoices) | 139 of 139 (100%) | 136 (98%) | 0 |
| 100-page scans (2, 37 and 100 invoices) | 139 of 139 (100%) | 116 and 117 (84%) | 0 |

In the scans, one repeated copy of an invoice stayed as an extra record that is marked for review. Three payment terms were wrong and not marked in the six scan runs: a sentence such as "Payable by March 31, 2026" was taken as payment terms.

A 100-page PDF with text took 33 to 65 seconds and 85,000 to 198,000 tokens. A 100-page scan took 111 to 156 seconds and 683,000 to 774,000 tokens, with up to 490 MB of memory.

## Use a model

Nothing leaves your process until you pass a provider. OpenAI is built in, with GPT-6 Luna as the default model.

```js
import { openai } from '@matt-o-matic/schema-adapter/openai';

const provider = openai({ apiKey: process.env.OPENAI_API_KEY });
const mapping = await suggestMapping({ schema, table, provider });          // share: 'masked' is the default
const proposal = await proposeSchema('members.xlsx', { provider });
const scan = await readDocument('scan.png', { readImages: { provider, sendDocument: true } });
const list = await readDocument('prices.pdf', { readPages: { provider, sendDocument: true } });
const stock = await readDocument('stock.xlsx', { readSheets: { provider, sendDocument: true } });
```

`share` decides what the model sees of a table:

| `share` | What leaves your process |
|---|---|
| `'nothing'` | Nothing. |
| `'masked'` | The schema, the column names, statistics, samples in which `Avery 12` becomes `Aaaaa 99`, and what a check of the values found, such as "reference designators". |
| `'raw'` | The same, with up to five real values for each column. |

A model can only choose from a closed set of operations. It cannot run code or return a converted value of a table.
Column names are not masked. If they are sensitive, use `'nothing'`. A name that the reader took from a title between the rows is sent only if its words are common column words or stand in your schema or the header.
For images, PDF pages, sheets with `readSheets`, receipts, quotes and invoices, the provider must see the document. This needs `sendDocument: true`.
With `readPages` and `readSheets`, the model answers only with places in the file. The library takes every value from the file itself.

A different provider is one object with a `name` and a `complete(request)` function. See [the API reference](docs/api.md#providers).

## Receipts, quotes and invoices

```js
import { extractRecords } from '@matt-o-matic/schema-adapter';

const { records, pages, failed, ready } = await extractRecords('invoices.pdf', { schema, provider, sendDocument: true });
// records[0].data      { invoice_number: 'AE-101', vendor: 'Alder Electric', total: 190, ... }
// records[0].children  { lines: [{ description: 'Panel inspection', quantity: 2, unit_price: 95, amount: 190 }] }
// records[0].review    [] or [{ path: 'total', reason: 'not-found', message: '...', candidate: '14.70' }]
```

A file can hold many records. The library finds where each one starts, reads each one on its own, and gives every page a role.
If one part fails, the other records are still there. Call again with `pages: failed[0].pages`.
If another record is on the same page, the second result has that record again. [invoices-in-one-file.mjs](examples/invoices-in-one-file.mjs) shows a rerun that adds no second copy.
A total that does not agree with its lines is reported and not corrected.

Runnable examples, each with a sample file. They need `OPENAI_API_KEY`:

| Example | What it shows |
|---|---|
| [receipt-to-expense.mjs](examples/receipt-to-expense.mjs) | A photo of a receipt into the values of an expense form |
| [quote-to-sql.mjs](examples/quote-to-sql.mjs) | A Word quote into a parent row and child rows, with the SQL insert |
| [invoices-in-one-file.mjs](examples/invoices-in-one-file.mjs) | One PDF with several invoices, with progress and a rerun of failed pages |

These two need no key: [quick-start.mjs](examples/quick-start.mjs), and [your-own-rules.mjs](examples/your-own-rules.mjs) for an application that has its own parser.

### What `ready: true` means

- Every value passed the checks: the value is printed in the document, next to a label that fits. It does not prove that the value is right.
- The checks know labels from lists, most of them English. A value with a label that they do not know goes to review.
- A wrong value can still pass in rare layouts. One is the total of a section, such as "Labor | Total | 45.00", if the document shows no larger amount below it. Another is a slogan or a brand at the top of a receipt, which can pass as the name of the vendor.
- Free text, such as payment terms and descriptions, is only compared with the printed text.
- Two documents with the same number, date and total are marked for review and not separated.
- The checks run in your process. One document of 100 pages can take 25 seconds. See [SECURITY.md](SECURITY.md) before you accept uploads.

## Command line

Install the package first. `npx schema-adapter` then runs the command from your project.

```sh
npx schema-adapter propose members.xlsx --out proposal.json
npx schema-adapter accept proposal.json --accept-questions --out schemas
npx schema-adapter map march.csv --schema schemas/members.json --out draft.json
npx schema-adapter approve draft.json --file march.csv --schema schemas/members.json --reviewed all --out mapping.json
npx schema-adapter convert march.csv --schema schemas/members.json --mapping mapping.json --out rows.json
OPENAI_API_KEY=... npx schema-adapter extract receipt.jpg --schema receipt.json --ai openai --send-document
```

`npx schema-adapter --help` lists every command and option. Exit code 2 means that something needs a review.

## Errors and limits

Every error is an `AdapterError` with a stable `code`. [The API reference](docs/api.md#error-codes) lists them.
A file over a limit is an error and never a shortened result. Pass `limits` to change one: `readDocument(file, { limits: { maxRows: 25_000 } })`.
Read [SECURITY.md](SECURITY.md) before you accept files from the internet.

## Versions

This package follows semantic versioning. Before 1.0, a minor version can change the API. [CHANGELOG.md](CHANGELOG.md) lists each change.
An approved mapping has a `version`, and a newer package that cannot read it refuses it with a code.

## License

[Apache-2.0](LICENSE). Copyright 2026 Matt Bradford.
The packages that it installs have permissive licenses, with one exception: `sharp` installs a prebuilt `libvips` library, which has the license LGPL-3.0-or-later.
