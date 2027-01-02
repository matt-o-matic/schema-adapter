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

The package is not on npm yet. Install it from GitHub:

```sh
npm install github:matt-o-matic/schema-adapter
```

npm builds the package during the installation. To stay on one version, add a commit, such as `github:matt-o-matic/schema-adapter#<commit>`.
pnpm asks you to allow the build first, and its message says how.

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
  <img src="docs/accuracy-light.svg" width="760" alt="Bar chart of the measured accuracy, all bars between 95.1% and 100%. First runs on new files: stock and price lists 96.0%, bills of materials 98.9%, cells and column names of PDF price lists 100%, receipt dates 99.3%, shop names 98.6% and totals 98.2%, invoices found 100%, text invoices without a review 98.6%, scans 97.8%. The tables below have every number.">
</picture>

The chart has two kinds of numbers:

- **First run on new files.** Nobody used these files to adjust the library before the run. This is the better guess for your own files. The runs used different commits of December 2026, and a later commit can change a number a little.
- **First published test, after repairs.** The first published version was measured on these files. Their errors were then used to repair the library, so these numbers show the repairs and are no test on new files.

Real documents are more varied than any test. Test with your own files before you rely on a rate. [Harder tests](#harder-tests) got lower rates.
All runs with a model used `gpt-6-luna` with high reasoning.

### Tables

"Right" means that the cell has the right value in the right column. A cell that is wrong but marked for review, or that stands in a row that was set aside, counts as not right. Columns where more than one answer can be right were not scored.

| Right | First published | The same files now | First run on new files |
|---|---|---|---|
| Cells of stock, store and price lists | 100% (3 files) | 100% | 96.0% (50 files, 10,725 rows) |
| Cells of bills of materials | 87% (12 files) | 96.6% | 98.9% (16 files, 755 rows) |
| Cells of PDF price lists | 95% and 83% (35 and 21 pages) | 99.2% | 100% (30 pages of 17 lists) |
| Column names of PDF price lists | 84% and 80% | 99.0% | 100% |

- For PDFs, each rate is the mean over the pages. The first published numbers are without a model, and the others use one (`readPages`). Without a model, the first published pages now get 98% of the cells and 93% of the column names, and the new pages got 96% and 85%.
- Each number for the new lists and bills is the mean of two runs, and nobody corrected the mapping.
- About half of the cells are blank in the right answer, and a blank that stays blank counts as right. Of the cells that hold a value, 97% were right in the lists and 99% in the bills.
- For the lists, the model saw five real values of each column and the layout of the sheet (`share: 'raw'`, `readSheets`). No wrong value was without a mark in 72,092 cells. With masked samples, which is the default, 90% of the cells were right (92% of those with a value). In one of the two masked runs, 91 cells were wrong and not marked. In the other run, none were.
- Earlier versions got 73%, 94%, 85%, 91%, 87%, 83% and 93% on seven other sets of new lists, the first six of them with masked samples. After each set, the causes were repaired, and the next set was new again.
- In the new bills, 1 of 5,011 cells was wrong and not marked. An earlier version got 96% on 16 other bills with 603 rows, and 17 of the 4,760 cells were wrong and not marked.

### Receipts

The checks were measured alone on real receipts from two public research sets, SROIE and WildReceipt. This measurement uses the text and the answers of the sets, without a model and without OCR.

| Right values that pass without a review | First published, SROIE and WildReceipt | The same receipts now | First run on 281 new receipts of SROIE |
|---|---|---|---|
| Date | 98% and 90% | 99.4% and 98.7% | 99.3% |
| Shop name | 95% and 89% | 96.7% and 95.2% | 98.6% |
| Total | 88% and 68% | 97.4% and 95.1% | 98.2% |

- The first published test has 1,182 receipts. They are the half of each set that was not used to make the rules. In the other half, the checks now pass 92.3% of the shop names and 94.9% of the totals of WildReceipt, and 97.7% or more of everything else.
- WildReceipt has no receipts left that nobody used, so it has no number for new files. The present version gets 99.3% of the dates, 98.2% of the shop names and 98.6% of the totals of the 281 new receipts.
- A wrong value reaches you only if the model picks it. To test this, every other printed value of the first published receipts was offered to the checks as if the model had picked it. They let 0 of 53 dates, 11 of 6,324 amounts and 79 of 5,323 other lines at the top of a receipt pass.

### Invoices

These documents are made up: invoices of vendors in the United States, in English, with four columns and with subtotal, shipping, sales tax and total. Each file has 100 pages with 2, 37 or 100 invoices, once as text and once as scans with noise. Some pages are in the wrong order or missing on purpose, and such an invoice must go to a person. So the best possible rate for "need no review" is about 98%.

| Invoices | First published | The same files now | First run on new files: 7 unknown page designs | First run on new files: the 7 designs of the first test |
|---|---|---|---|---|
| Found with the right pages, text | 100% (139 invoices) | 100% | 100% (139) | 100% (139) |
| Found with the right pages, scans | 100% (139) | 100% | 100% (139) | 100% (139) |
| Need no review, text | 98% | 98.6% | 98.6% | 98.6% |
| Need no review, scans | 84% | 97.5% | 97.8% | 98.6% |

- Each number for the present version is the mean of two runs. No money amount, date, vendor or invoice number was wrong or missing without a mark. In one of the two runs, the name of one customer on a scan had a wrong letter without a mark.
- Another AI model made the new files. It took the first test as the measure for the difficulty. Nobody who worked on the library opened the files before the runs.
- Invoices of other kinds, with other columns, taxes, languages and many more designs, got much lower rates. See [Harder tests](#harder-tests).

A 100-page PDF with text took 41 to 75 seconds and 90,000 to 204,000 tokens. A 100-page scan took 129 to 156 seconds and 691,000 to 819,000 tokens, with up to 620 MB of memory. This is one run of each file of the first published test on six processor cores.

### Harder tests

These tests are outside the first published test: the files are harder, or the test covers more steps. They set no target, and the chart does not show them. Each result is a first run on new files.

| Test | Result |
|---|---|
| Invoices in many unknown designs: four sets with 278 invoices each, 10 to 30 form designs in a set, from several countries and in several languages. Mean of two runs. | Text: 50%, 78%, 74% and 73% needed no review. Scans: 40%, 58%, 65% and 63%. Between 96% and 100% were found with the right pages. |
| Earlier invoices in unknown designs: 15 sets with 139 text invoices and 139 scans | Between 0% and 96% of the text invoices and between 0% and 91% of the scans needed no review. Rows of boxes were the worst design. |
| Receipts from the picture to the result, with OCR, model and checks together: 418 pictures from the United States, Portugal and Indonesia. Mean of two runs. | Date 96.8%, total 93.8% and shop name 89.6% right without a review. In each run, 3 totals and 5 shop names were wrong and not marked. |
| 100 receipts from Russia, from the picture to the result | Date 93%, total 98% and shop name 62%. Nothing was wrong and not marked. |
| Lists with one price column for each size or shop | 25% of the cells on the only such list. None of the 50 new lists above has this layout. |

In the tests with invoices, the application gave the century (`assume: { century: 2000 }`), because some vendors print years with two digits.

What to expect from this:

- **An invoice in a new design often goes to a person**, because the checks do not know its labels or its layout. That is the intended result.
- **Some wrong values were not marked.** In each run of a set of 278 invoices, up to 7 vendor names, subtotals or balances were wrong or missing without a mark. The usual cause was a misspelled vendor on a scan.
- After each set, its errors were used to repair the library. The four larger sets now get 91% to 98% of the text invoices and 81% to 97% of the scans right without a review. Such a repaired number says nothing about the next design.
- The bundled OCR reads English. Letters such as "ß" and "ç" and other alphabets are often misread on scans. Most of these values go to review.

### How to repeat the numbers

- **Invoices:** `uv run --with pillow --with reportlab eval/many.py --final` makes the files of the first published test. `--unseen` makes the new files with unknown page designs, and `--same` the new files with the designs of the first test. Then `OPENAI_API_KEY=... node eval/many.mjs final --show` reads and scores them, and `unseen` or `same` in the place of `final` does it for the new files. A model can give another answer in each run, so a number can differ by a few invoices.
- **Receipts:** `node eval/receipts.mjs <SROIE> <WildReceipt> held` needs no model. The head of the file names the sources of the two sets.
- **Lists, bills, PDF price lists and the harder tests** are not in this repository, so you cannot repeat those numbers from it. Most of those files belong to other people.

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

Every result has `usage`: the calls and the input, cached, output and reasoning tokens, for each model. To record each call when it ends, pass `onUsage`. See [Tokens and models](docs/api.md#tokens-and-models).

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
- The checks run in your process. A file of 100 pages can take about three seconds. See [SECURITY.md](SECURITY.md) before you accept uploads.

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
