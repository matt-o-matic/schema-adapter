# Plan for the first version

This plan describes the public API, the schema format, the schema builder, the scope, and the proof for each item.
`scripts/rename.mjs` changes the name of the package everywhere, for a fork.

## Two paths

| | Tables | Documents |
|---|---|---|
| Files | Many rows of one kind: exports, rosters, price lists | One record with line items: receipts, quotes, invoices |
| Who reads the values | Code moves them. A model can only propose the column mapping. | A model finds them. Code checks each one against the document. |
| Reuse | One approved mapping for later files | None. Each file is read again. |
| Without a provider | Works | Stops with `PROVIDER_REQUIRED` |
| Functions | `suggestMapping`, `approveMapping`, `applyMapping` | `extractRecords` |

Support differs by content:

- **Tables** are a hard requirement in every supported file type, including images and scans.
- **Receipts, quotes and invoices** are named use cases with a measured bar.
- **Lists** (repeated "Label: value" blocks, steady bulleted or numbered lists) are best effort. They become tables, and every value is marked for review.
- **Prose** such as contracts and letters is not supported.

## What a developer does with tables

```ts
import {
  readDocument, proposeSchema, acceptProposal,
  suggestMapping, approveMapping, applyMapping
} from '@matt-o-matic/schema-adapter';

// 1. Propose a target schema from a workbook, SQL, JSON Schema, or this package's own format.
const proposal = await proposeSchema('members.xlsx');
//    Correct proposal.tables[0].columns, remove each settled entry from proposal.questions, then accept.
const [schema] = acceptProposal(proposal);

// 2. Read a file. A path, or { bytes, fileName } from an upload.
const { tables } = await readDocument({ bytes, fileName: 'march.csv' });

// 3. Suggest a mapping, let a person correct it, and approve it.
const mapping = await suggestMapping({ schema, table: tables[0] });
const approved = approveMapping({ schema, table: tables[0], mapping, reviewed: namesThePersonChecked });

// 4. Convert this file, and later files with the same columns.
const { rows, quarantine, ready } = await applyMapping({ schema, table: tables[0], approved });
```

Every step runs with local rules. Nothing uses the network until the caller passes a provider:

```ts
import { openai } from '@matt-o-matic/schema-adapter/openai';
const provider = openai({ apiKey });           // GPT-6 Luna

await suggestMapping({ schema, table, provider, share: 'masked' });
await proposeSchema('members.xlsx', { provider, share: 'masked' });
await readDocument('scan.png', { readImages: { provider, sendDocument: true } });
await readDocument('prices.pdf', { readPages: { provider, sendDocument: true } });
await readDocument('stock.xlsx', { readSheets: { provider, sendDocument: true } });
```

| `share` | What leaves the process |
|---|---|
| `'nothing'` | Nothing. The provider is not called. |
| `'masked'` (default with a provider) | The target schema (names, types, descriptions, aliases), source column names, column statistics, what a check of the values found (such as "reference designators"), and up to five samples per column. Samples and the schema's `values` have each letter and digit replaced (`A`, `a`, `9`), in every script. |
| `'raw'` | The same, with up to five real values per column. |

Column names can be sensitive. A caller who cannot share them uses `'nothing'`.
If the header row looks like data, `'masked'` also masks the source column names. A file with no header can still have its first record read as names, and the documentation says so.
`readDocument(file, { headerRows: { Members: 3, Notes: 'none' } })` corrects a header that was detected wrongly.

A provider is one function, so a caller can log, block, or replace it:

```ts
interface ModelProvider {
  name: string;
  complete(request: ModelRequest): Promise<{ output: unknown; usage?: TokenUsage; model?: string }>;
}
interface ModelRequest {
  task: 'mapping' | 'schema' | 'read-table' | 'split' | 'extract';
  instructions: string;
  input: string;
  images?: { mediaType: 'image/png'; data: Uint8Array }[];
  responseSchema: object;                               // JSON Schema, strict
  signal?: AbortSignal;
}
```

The library validates every response. A model can only choose from the closed set of operations.
A failed call throws `PROVIDER_FAILED`. The library does not retry and does not fall back in silence.

### Receipts, quotes and invoices

```ts
import { extractRecords } from '@matt-o-matic/schema-adapter';

const result = await extractRecords('invoices.pdf', {
  schema: invoice, provider, sendDocument: true,
  onProgress: ({ stage, done, total }) => {}, signal
});
const { records, pages, failed, ready } = result;
// A receipt gives a list of one record. A 100-page file can give 100.
// records[0].pages     [1, 2]
// records[0].data      { vendor: 'Corner Cafe', date: '2026-03-04', tax: 1.2, total: null }
// records[0].children  { lines: [{ description: 'Coffee', amount: 4.5 }] }
// records[0].sources   { vendor: { page: 1, line: 1, text: 'CORNER CAFE' }, 'lines[0].amount': {...} }
// records[0].review    [{ path: 'total', reason: 'not-found', message: '...', candidate: '14.70' }]
// records[0].checks    [{ equals: 'total', sum: ['subtotal', 'tax'], expected: 14.7, actual: null, ok: null }]
// records[0].ready     false
// pages                [{ page: 1, role: 'record', records: [0] }, { page: 3, role: 'blank', records: [] }, ...]
// failed               [{ pages: [63], stage: 'extract', code: 'PROVIDER_FAILED', message: '...' }]
```

`sendDocument: true` is required, because this path sends the text or the page images of the file to the provider.

How a value is accepted:

1. **Text pages.** Code gives each line of the text an id. The model returns the value **as printed** and the id of its line.
   **Image pages.** The model gets the image only, not the OCR text, so that the two readings are independent. It returns the value as printed and the page. Code looks for the value in the OCR lines of that page.
2. The model returns `null` if a value is not there. It does not convert, calculate or correct.
3. Code finds the printed value on the line, as a complete token with the same sign. Then code converts it with the same strict operations as the table path.
4. A value that fails becomes `null` in `data`, with an entry in `review` that holds the candidate. A guess is never put in `data`.

These cases also go to `review`:

- a required field that is missing;
- a day and month in either order, unless another date in the document settles it or the caller sets `assume.dateOrder`;
- a two-digit year, unless the caller sets `assume.century` (for example `2000`), and the order of the date is known. `assume.dateOrder` or another date can show the order. "8/17/25" shows it, but "14/08/26" does not, because it can start with the year;
- a number such as `1.234` that can be a thousand or a decimal, unless other amounts in the document settle it;
- `$` in a currency field, unless the caller sets `assume.dollar`;
- a label that names a different field, for example `Subtotal` for `total`. The label can be on the line, on the line above, or in the column header;
- a text value that is only part of the name on the line;
- the same label with a different value elsewhere in the document;
- two fields that cite the same printed value, for example vendor and customer;
- a vendor that is not labeled as one, and is either in a "bill to" block or not in the first lines of the document;
- line items whose source lines overlap or interleave, because an amount can then belong to another item;
- a line with an amount, inside the line item area, that no value cites;
- a line such as "Tax 0.80" that the model returns as an item;
- an amount due after a payment that the model returns as the total;
- a sign or a credit mark that stands apart from its amount;
- a positive total on a credit note, and a foreign currency if the schema has no currency column;
- a document number that differs from the one that the split stage found;
- a total that does not agree with its parts. The library reports the difference and does not correct it.

Two cases look like errors and are not:

- The amount at the foot of a page, or at the top of the next one, is the sum of the items before it. This sum that is carried to the next page is no missed item, in any words.
- The model gives the customer as the vendor and the vendor as the customer. If the labels show this, the two names change places, and both must then pass all checks.

If OCR is not installed or cannot read a line, the values from that image all go to `review`.

#### Second readings of a picture

One reading of a picture is not enough. OCR misses many words of a phone photo, and a model can misread a letter without a sign of doubt. So a value from a picture gets more evidence, and a value without evidence goes to a person.

- **Before OCR**, `scan-image.ts` takes out dark bands, punch holes, ruled lines, streaks and shadows, and enlarges small text.
- **A misread word is corrected** only if something else proves it: the sums of the document, the form of the number, or the same value in another place (`repair.ts`, `second-look.ts`).
- **A scanned page with open questions is read again**, as a page and in parts. A new reading counts only if fewer values need a review then. It must not lose the header of a table, a label, or an amount that no item uses, because a question can also disappear when OCR reads less (`second-look.ts`).
- **An invoice or a quote** gets a second question about each value that did not pass. The question does not show the first answer. If both answers agree, the known label or the correct word takes the place of the unknown or misread one, and all checks run again (`confirm.ts`). This also happens for documents with text, because their labels can be unknown.
- **Two equal answers do not prove a name alone.** The name also needs its own address, or it must stand in the document again. A label or a heading of the other party above it keeps it in the review.
- **A receipt** is read again as a complete picture, if OCR and the sums do not prove the first reading. The model copies every line and answers the fields from these lines. A third reading looks at single fields (`transcript.ts`, `agreement.ts`).
- **If the readings differ, a majority is not enough.** For a letter in the name of a shop, OCR or the web address on the receipt must show the same letter. For the open names of the practice receipts, the majority had the wrong letter in about one of three.
- **The sums can prove a total without a readable label:** a subtotal and its tax add up to the total, and cash less change is the total (`totals.ts`, `parts.ts`).

#### Several records in one file

One file returns a list of records. Finding the boundaries is a separate stage, before any value is extracted.

1. **Read** every page to lines, with text or OCR. One decoded page is in memory at a time. The compressed images of scanned pages stay in memory until the end, because the provider needs them.
   The hidden text of a scanned page is not used. OCR reads the page again.
2. **Split.** The model sees windows of a few pages, with the page before as context. For each page it returns segments: first line, role (`start`, `continues`, `blank`, `cover`, `terms`, `other`), and the document number as printed with its line.
   A page can hold several segments, so a record can start halfway down a page.
   If the answer for a page fits the page before it, the model has moved its answers by one page. Then each page from there on gets its own request.
3. **Join in code.** A segment continues the record before it only if the evidence agrees. Evidence is the document number, "page 2 of 3", and the role. When they disagree, code separates the records and marks both boundaries for review.
   - A `continues` segment needs positive evidence: the same number, the next "page n of m", or no total yet in the record before it. Without evidence the boundary goes to review.
   - A `continues` segment, or a page that fills a "page n of m" gap, joins the record with the same number even if it is not next to it, with `page-out-of-order`.
   - A gap in "page n of m" gives `page-missing`.
   - A second copy with the same number and the same content is listed as `duplicate`. A second `start` with the same number and different content gives two records, both marked. Pages without text are never duplicates.
   - A page that the model calls `blank` must have no text. A page of a PDF with text that holds no text, or only "this page is intentionally left blank", is always `blank`. A `cover`, `terms` or `other` segment that has an amount, a total or a document number label goes to review and makes `ready` false.
   - Two documents side by side on a page cannot be separated by lines. If a label repeats on one line, or the model reports it, the page and its records go to review.
4. **Check in code.** If the label that gave one record its number appears again in that record with another value, the record gets `several-documents`.
5. **Extract** each record in its own call, with only its own lines. A long record goes in parts of a few pages, and the parts run at the same time. Parts that disagree on a field send the field to review.

`pages` lists every segment of every page, as part of a record or as `blank`, `cover`, `terms`, `duplicate`, `unassigned` or `failed`. `unassigned` and `failed` pages make `ready` false.
A failed call does not lose the other records. The unit of failure is a complete record: if one part of a long record fails, the record is not returned, and `failed` lists all of its pages.
The caller runs `extractRecords` again with `pages: failed[0].pages`. If a split window fails, its pages are `failed` and the records next to it are marked for review.
`result.usage` gives the number of calls and the tokens, for each model. `readDocument`, `proposeSchema` and `suggestMapping` return the same. One meter around the provider counts every call, also a call that fails. `concurrency` sets the number of calls at one time (default 4).

### Applications with their own normalization

An application that has its own parser asks for the original cells:

```ts
const moved = await moveColumns({ schema, table, approved });
// moved.columns: [{ target, op, sources: ['Emp #'], order? }]
// moved.records: [{ row: 5, page: null, values: { employee_id: '00123', hours: 37.5 }, cells: ['00123', 37.5, 'x'] }]
// moved.sourceColumns, moved.sheet, moved.headerRow
```

`moveColumns` does not trim, parse, or reject. Numbers and booleans keep their type if the source file has types.
Excel dates arrive as ISO text. Only `name`, `join`, `sum`, `map` and `constant` change a value, because the file does not hold that value.
Each record also has `cells`, the complete original row, and `problem` if the row did not have the expected number of cells.
`errors` lists a target that an operation could not fill, such as a new code with no entry in a `map`.
`moved.columns` gives the approved date order, decimal mark and meaning of a percentage, because the cell itself does not show them.
This is the extension point. The application calls its own code with the records.

### Other functions

`rankTables(schema, tables)` picks a table. `previewMapping({ schema, table, mapping })` runs a draft.
`validateSchema(value)` and `validateMapping(mapping, schema, table)` return problems as data.
All errors are `AdapterError` with a stable `code`.

### Command line

```sh
schema-adapter tables march.csv
schema-adapter propose members.xlsx --out proposal.json
schema-adapter accept proposal.json --out schemas/
schema-adapter map march.csv --schema schemas/members.json --out draft.json
schema-adapter approve draft.json --file march.csv --schema schemas/members.json --out mapping.json
schema-adapter convert march.csv --schema schemas/members.json --mapping mapping.json --out rows.json
schema-adapter extract receipt.jpg --schema receipt.json --ai openai --send-document --out receipt.out.json
schema-adapter demo
```

`--ai openai --share masked|raw` turns on the provider. The key comes only from `OPENAI_API_KEY`.
Images need `--send-document`. For a PDF with text, `--ai openai --send-document` lets the model read the tables. `convert` needs `--values-reviewed` for a file that was read from an image or a list.
`demo` starts the local review page on 127.0.0.1. It refuses requests with another host name and requests that its own page did not send.

## Schema format

One table is one JSON object. Output rows are flat.

```json
{
  "name": "members",
  "description": "One row per member.",
  "columns": [
    { "name": "member_id", "type": "string", "required": true, "aliases": ["Member #"], "description": "Keep leading zeros." },
    { "name": "region", "type": "enum", "values": ["East", "West"] },
    { "name": "plan_code", "type": "string", "values": ["A1", "B2"], "maxLength": 4 },
    { "name": "birth_date", "type": "date" }
  ],
  "requireOneOf": [["member_id", "birth_date"]]
}
```

- Types: `string`, `integer`, `number`, `boolean`, `date`, `datetime`, `enum`.
- `values` on an `enum` is a rule: other values go to quarantine. On a `string` it is a list of known values, and other values stay.
- `maxLength` counts characters. A longer value goes to quarantine and is never cut.
- `requireOneOf` lists groups of columns. A row needs a value in at least one column of each group.
- `children` holds the repeating line items of a document. Each child is a table in the same format. A plain table has no `children`.
- `checks` lists totals. `-discount` means that the amount reduces the sum, however its sign is printed. Without `checks`, the library uses the usual names (`subtotal`, `tax`, `shipping`, `discount`, `total`).

```json
{
  "name": "invoices",
  "columns": [
    { "name": "invoice_number", "type": "string", "required": true },
    { "name": "vendor", "type": "string", "required": true, "description": "Who sent the invoice, not who pays it." },
    { "name": "subtotal", "type": "number" },
    { "name": "tax", "type": "number" },
    { "name": "total", "type": "number", "required": true }
  ],
  "children": [{
    "name": "lines",
    "link": { "column": "invoice_number", "references": "invoice_number" },
    "columns": [{ "name": "description", "type": "string", "required": true }, { "name": "amount", "type": "number" }]
  }],
  "checks": [
    { "equals": "subtotal", "sum": ["lines.amount"] },
    { "equals": "total", "sum": ["subtotal", "tax"] }
  ]
}
```

- `link` is the foreign key. If the parent column is in the schema, code copies its value into each child row. If the database generates it, the caller adds it after the parent insert.
- The schema is an argument of each call, so a caller can build it from the source headers.

## Mapping

One entry per target column. Operations: `text`, `number`, `integer`, `boolean`, `date`, `datetime`, `name`, `join`, `sum`, `map`, `constant`, `skip`.
`sum` adds two or more number columns with exact decimals. Its status is always `review`, because the file does not hold the value. A blank part sets the row aside, unless a person turns on `blankAsZero`.
`unusedColumns` lists the source columns that no target uses.
A model gets each mapping two times, the second time with the source columns in reverse order. If the two answers differ on a field, its status is `review` and its confidence is low. One answer alone was nearly as often right, but nothing showed where it was wrong.
There are no expressions and no code. An approved mapping holds no source rows, except constants and value maps that a person entered.
It records a fingerprint of the source columns and of the schema parts that change a result. New aliases and descriptions do not make it invalid. If either changes, `applyMapping` refuses it.

Operations do not guess. These cases go to quarantine: an impossible date, a two-digit year (the table path has no century option), a day and month that can be either order when no order is set,
a number with a decimal comma when the field does not set `decimal`, a percentage when the field does not set `percent`, a number with more digits than a JavaScript number holds, an Excel error value,
and a row that has fewer or more cells than the header.
Numbers keep the text of the source file until an operation parses them, so a long identifier in JSON or Excel does not change.

A column in which each number has exactly three digits behind its only mark, such as 8.099, does not prove its decimal mark. For a suggestion, the mark counts as a thousands mark for money and whole numbers, unless other amounts of the file prove a decimal point. A person checks it, unless the mark is a comma and another column proves the decimal point.
An approved mapping is used for later files, which nobody checks. So if its field does not set `decimal`, and a later file has such a column with points, those rows go to quarantine.

Rules for suggestions:

- If a target name has a number or a month, the source header must have the same one.
- `readDocument` repeats the value of a merged cell on each row that the merge covers. Other blank cells stay blank unless `fillDown` is on. A person turns it on, or the suggestion turns it on for a product name, for review.
- Repeated rows are never merged or dropped. Only an exact repeat of the header is skipped.
- Before a suggestion is returned, code converts all rows with each field. An optional field that fails in half of its cells or more is left out, because it would set aside most rows. A field that fails in a few cells stays. Both go to review, with the number of cells.
- `null`, `(null)`, `\N` and `NaN` are the empty words of a database. In a number, date or yes/no field they count as blank. "N/A" and "sold out" do not. The suggestion can list such texts in `noValue`, and a person approves the list. Without the list, the row is set aside.
- If a field reads a column that is blank in rows in which another column of the same kind has a value, the field goes to review. The reason names the other column and the number of rows.
- If the model leaves all prices or all quantities empty, code offers the closest column, for review.
- A third request about the empty targets was measured and left out. On lists that were new for it, it filled no column rightly and one wrongly.

## Schema builder

1. **Read.** SQL `CREATE TABLE` (`{ sql }`), JSON Schema and this package's format (`{ definition }`) have parsers. Any other file goes through `readDocument`.
2. **Classify each table.** A header with a field-name column and a column of real data types is a data dictionary. A field-name column with only descriptions is a possible dictionary: it gets a question and is never sent in a masked request. Anything else is sample data. A masked request has no sheet names or titles.
3. **Propose.**
   - Dictionary: one column per row, grouped by the table-name column if there is one, otherwise by sheet.
   - Sample data: type, required and values come from all rows. Digits with leading zeros, or under a name such as "ID", "zip" or "phone", stay text.
   - A dictionary and a data sheet that share most field names make one table. A conflict between them becomes a question.
4. **Improve, if there is a provider.** The model can rename a column, describe it, pick a type from the list, and ask questions. It cannot add a column that has no evidence. If the data contradicts its type, the local type stays and the conflict becomes a question.
5. **Return** for each column: `evidence` (sheet and cells, or the definition) and `confidence`. All open questions are in `proposal.questions`, each with an `id`, a `table`, a `column` if it has one, and `text`.
6. **Accept.** A person edits the proposal, which is plain JSON, and removes each settled question from `proposal.questions`. `acceptProposal` refuses open questions unless the caller passes `acceptOpenQuestions: true`.

7. **Parent and child.** A foreign key, or a key column that two sheets share, is recorded as a link. A lines table (`invoice_lines`, `quote_items`) is proposed as a child of its parent, with a question. Other linked tables stay separate, so a plain table import does not change.
   Columns that the database generates are left out and listed in `leftOut`.

## Tables in sheets and CSV files

`src/tables.ts` finds the header and turns the rows into a table.

- A row of words over columns of numbers is good evidence for a header. With such a row, the names are trusted, also if some names repeat or if an order form stands above the table.
- Titles and a letterhead above the header go to `titles`. If most columns have no name, `headerSuspect` is true, because the first row is often a letterhead or a form.
- Titles between the rows become the added column `Section`. A mapping can use it like any other column. If every title reads like "Category: Bolts", the column gets the name `Category` and keeps only the value.
- A line with text in one cell can be a title or a record that has only a name. In a workbook, the format decides this if the titles are bold and the records look different.
- The name of that column comes from the rows, so it can hold a value such as a customer. A masked request shows it only if its words are common column words or stand in the schema or the header. Otherwise it shows `Section`.
- The same header again is skipped, also if it leaves out a name.
- A cell such as "R1, R2," goes on in the next row if that row has nothing but the rest of the list.
- Lists that stand side by side on one sheet become tables of their own.
- If the names change in the middle of a sheet, another table starts there.
- If several tables on one sheet each have a title directly above their names, the title becomes the `Section` of each row.
- Rows of a CSV file can leave out the empty cells at the end. If all short rows have the same number of cells, they are kept, and the table has a note. Other short rows are set aside.
- A row that holds only another picture of the product above is set aside.
- A second table below the first one gets its own names. A row of names after a blank row or a title is not enough: it needs evidence, such as names of the first header in other columns, common column words that no other row has, or columns that change from text to numbers. Without evidence the table stays whole, and a note names the row.

These rules were checked on 1,082 public workbooks and CSV files. The files stay out of the repository.

### The layout of a sheet with a model

Rules cannot know every layout. For a difficult sheet, `readSheets` asks a model what each row and column is. `src/sheet-tables.ts` makes the request, checks the answer and builds the tables. `src/sheet-reader.ts` compares the readings.

1. The model gets the rows with their addresses, and signs for bold text, fills, currency formats, formulas and merged cells. Of a sheet with more than 500 rows, it gets 400: rows of every kind that the sheet has.
2. It answers with addresses only: the names, the records, the titles, the totals and the remarks. It writes no value. It can propose a name for a column that has none, and that column goes to a person.
3. Code checks the answer: every address exists, no cell has two roles, and no row with a value is left out. If something does not fit, the model gets its answer back with the places.
4. If the answer agrees with the tables of the rules, one reading is enough. If not, there are up to three readings, and two must agree.
5. A row on which the readings differ, or of a kind that the model did not see, has a `problem`. If only the title above a row is not certain, the row has a `titleProblem`, and only a mapping that reads the title sets it aside.
6. If no answer fits, the tables of the rules stay, with `review` and the reason `read-by-rules`.

`test/sheet-reader.test.js` has a test for each of these steps, with invented sheets and a provider that gives fixed answers.

## Tables in PDFs with text

A PDF holds no tables, only text and lines at places on the page. `src/pdf-rules.ts` collects the drawn lines and finds grids. `src/pdf-tables.ts` puts the text into cells.

- Drawn lines decide the cells where there are any. Without lines, the columns come from gaps that hold on most rows, and the borders of a drawn header also divide the list below it.
- A line of text that fills one cell belongs to the row next to it. Text in the middle of a merged cell goes to each row that the cell covers.
- Lists that stand side by side are read one after the other.
- Titles between the rows become an added column, as in a sheet.
- If no row holds names, the columns get names such as "Column 1", and the first record stays a record.
- Text and lines outside the page are ignored.

`test/pdf-tables.test.js` draws small price lists for each of these cases. Real price lists stay out of the repository.

### With a model

Some pages have no lines, and only their meaning shows which name belongs to which column. For these, `readPages` asks a model. `src/page-tables.ts` makes the request and checks the answer. `src/page-reader.ts` compares the readings.

1. Each piece of text on the page gets a number. The model gets the pieces and the picture of the page. It returns tables of piece numbers, so it can only place text that the file holds. It cannot write a value.
2. Code checks the answer against the page: every number exists, no piece is used two times, the cells of a column stand below each other, and no line with values is left out. If something does not fit, the model gets its answer back with a list of the places, up to two times.
3. Code compares the answer with the tables that the rules read. If they are equal, the page is done. If not, the page is read again, up to three times, until two readings agree.
4. A row on which the readings do not agree has a `problem`, so a mapping sets it aside. A table gets `review` with the reason `two-readings` if the readings do not agree on the whole table.
5. If no answer fits the page, the tables of the rules stay, with `review` and the reason `read-by-rules`.

`test/page-reader.test.js` has a test for each of these steps, with invented pages and a provider that gives fixed answers.

### Measured
The reader is measured on public price lists that were not used to adjust it. The right values are written down before the first run, and only the first run counts as unseen.

| Test | Pages | Lists | Cells right | Column names right |
|---|---|---|---|---|
| First set, before this work | 35 | 20 | 56.8% | 43.0% |
| First set, first run | 35 | 20 | 95.2% | 84.3% |
| Second set, first run | 21 | 11 | 83.0% | 79.9% |
| Second set, after the causes were fixed | 21 | 11 | 98.0% | 97.9% |
| Third set, first run, without a model | 30 | 17 | 95.8% | 85.1% |
| Third set, first run, with `readPages` | 30 | 17 | 100.0% | 100.0% |
| First set, now, with `readPages` | 35 | 20 | 99.7% | 98.4% |
| Second set, now, with `readPages` | 21 | 11 | 98.5% | 100.0% |

Each rate is the mean over the pages. For the names, only the pages that show column names count.
The fourth line and the last two lines are no tests on unseen pages, because the fixes came from those pages. One list of the second set has a publisher whose other list was used before. In the second set, 17 of the 21 pages gave 90% or more of the cells in the first run. The other four gave 0% to 38%: a page of boxes with several items in each box, columns without borders beside drawn columns, and titles in another font between the rows.
A page without a price list can still give a small table, for example from a block of bank details.

## Tables in images and scanned PDFs

`readImages` needs a provider and `sendDocument: true`. Without both, an image gives OCR text and no rows, as today.
The model returns cells as text, and `null` for a cell that it cannot read. A row with an unreadable cell goes to quarantine, so it is not mistaken for a blank.
The hidden text layer of a scanned PDF is OCR text too, so a table from it needs the same review.
The table has `review: { reason: 'read-from-image' }` and every mapped column has status `review`.
`applyMapping` and `moveColumns` refuse such a table with `REVIEW_REQUIRED` until the caller passes `valuesReviewed: true` for that file. `previewMapping` shows the values for the review.

## Lists

`readDocument` looks for lists only when a document has no table. A pattern needs at least three records that have the same labels or the same separators.
The result is a normal table with `review: { reason: 'read-from-list' }`, so the same gate applies as for images.
If the pattern is not steady, `tables` is empty and `noRecordsReason` says why.

## Untrusted input

Files are parsed in worker threads with time, memory, size, cell, row, column and archive limits. Workers get no environment variables.
Every limit is an option. A limit is an error and never a shortened result. A worker is not a security sandbox, and `SECURITY.md` says so.

## Not in this version

Prose documents such as contracts and letters, filling or building forms, paying, approving or matching invoices, a hosted service, accounts, a plugin marketplace, database writers, `.doc`, `.xls`, `.ppt`, nested output,
turning month columns into rows, uniqueness checks across rows, tables in pictures inside Word and PowerPoint files, OCR languages other than English.

## Build order and proof

| Slice | Proof |
|---|---|
| Engine and API | The ported conversion tests pass. `test/engine.test.js` runs file to rows for each format through the package's own exports. A 100,000 row file converts within the default limits. |
| AI mapping | A fake provider test shows the exact request for each `share` value and that no raw value is in a masked request. Hostile responses cannot add an operation. One live Luna run on synthetic files. |
| Images | Fake provider tests for consent, malformed tables and review flags. One live run on a synthetic PNG and a scanned PDF. |
| Receipts, quotes, invoices | `eval/` holds synthetic documents with answers written by hand: a skewed scan, a photo, a multi-page quote, tax and discount lines, a foreign currency, a missing total, credit notes, several invoices in one PDF, and customer against vendor. Main number: wrong values that were not marked for review. The bar is zero for money, dates, vendor name and invoice number. Generated 100-page files with 2, 37 and 100 invoices, as text and as scans, have an answer file. Some are held back from tuning. They count missing, merged and split records and lines under the wrong record that were not marked, also with a bar of zero. The report has time and tokens, over more than one run. Offline tests replay hostile and wrong answers. |
| Lists | Tests for steady and unsteady patterns. |
| Schema builder | Tests for SQL dialects, JSON Schema, a data workbook, a dictionary workbook, both together, and several sheets. A proposal goes through edit, accept, map and convert. |
| Release | `npm pack`, then install in an empty project on Node 22 and 24 and run the README commands. CI on Linux, Windows and macOS. A fresh agent session with only the README. The page in a headless browser. A license check and a private-terms check in CI. |

Reviews happen at four points: this plan, the engine with AI mapping, the schema builder with images and documents, and the release candidate.
