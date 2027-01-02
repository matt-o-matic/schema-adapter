# API reference

Import everything from `@matt-o-matic/schema-adapter`, except the OpenAI provider, which is in `@matt-o-matic/schema-adapter/openai`.
The package has TypeScript types for every function, option and result.

A file is a path, or `{ bytes, fileName, contentType? }` with `bytes` as a `Uint8Array`. The name gives the file type, and the content must agree with it.

## Schema

```json
{
  "name": "invoices",
  "columns": [
    { "name": "invoice_number", "type": "string", "required": true },
    { "name": "status", "type": "enum", "values": ["Open", "Paid"] },
    { "name": "total", "type": "number", "required": true, "aliases": ["Amount due"], "description": "With tax." }
  ],
  "requireOneOf": [["invoice_number", "status"]],
  "children": [{ "name": "lines", "link": { "column": "invoice_number", "references": "invoice_number" }, "columns": [{ "name": "amount", "type": "number" }] }],
  "checks": [{ "equals": "total", "sum": ["lines.amount"] }]
}
```

| Property | Meaning |
|---|---|
| `type` | `string`, `integer`, `number`, `boolean`, `date` (`2026-03-04`), `datetime` (`2026-03-04T10:30:00`) or `enum` |
| `required` | A row without a value is set aside |
| `values` | For an `enum`, the only values allowed. For a `string`, known values that are not enforced. |
| `maxLength` | The longest text, in characters. A longer value is set aside and never cut. |
| `aliases`, `description` | They help the suggestion. They do not change the result of an approved mapping. `extractRecords` also uses the aliases to find the meaning of a field. |
| `requireOneOf` | Groups of columns. A row needs a value in at least one column of each group. |
| `children` | The line items of a document. Only `extractRecords` uses them. |
| `checks` | Totals that must agree. `-discount` reduces the sum. Without `checks`, the library uses the usual names: `subtotal`, `tax`, `shipping`, `discount`, `total`. A trip charge or a fuel surcharge counts as shipping if the document has no other amount for it. Only `extractRecords` uses them. |

`validateSchema(value)` returns a list of problems, `{ path, message }[]`. `COLUMN_TYPES` lists the types.

## Propose a schema

### `proposeSchema(source, options?)`

`source` is a file (a workbook, a data file, `.sql`, or a `.json` schema), `{ sql }` or `{ definition }`.

| Option | Meaning |
|---|---|
| `name` | The table name if the source has none |
| `provider`, `share` | Lets a model improve names, types and descriptions. See [Providers](#providers). |
| `readImages`, `readPages`, `readSheets`, `headerRows`, `limits`, `onUsage`, `signal` | As in `readDocument` |

The result is plain JSON, so you can store it and show it to a person:

- `tables`: schemas with `evidence` and `confidence` (0 to 1) for each column. A lines table can be a child of its parent.
- `questions`: `{ id, table, column?, text }[]`. A person settles each one and removes it.
- `leftOut`: columns that are not in the proposal, with the reason, such as a column that the database generates.
- `source`, `engine`, `warnings`, and `usage`, the calls and [tokens](#tokens-and-models).

### `acceptProposal(proposal, { acceptOpenQuestions? })`

Returns the schemas without the evidence. It throws `OPEN_QUESTIONS` if `questions` is not empty, unless `acceptOpenQuestions` is true.

## Read a file

### `readDocument(file, options?)`

| Option | Meaning |
|---|---|
| `headerRows` | Corrects a header: `{ Members: 3, Notes: 'none' }`, by table label or id |
| `readImages` | `{ provider, sendDocument: true, concurrency? }` reads tables from images and scanned pages |
| `readPages` | `{ provider, sendDocument: true, concurrency? }` reads the tables of PDF pages that have text. The model sees the picture and the text of each page and says where each value stands. The values come from the text of the file. A row on which the readings do not agree has a `problem`. `markdown` does not change. |
| `readSheets` | `{ provider, sendDocument: true, concurrency? }` reads the layout of XLSX, XLSM, CSV and TSV sheets. See [Sheets with a difficult layout](#sheets-with-a-difficult-layout). |
| `ocr` | Reads the text of images and scanned pages on this computer. It gives text and not tables. |
| `onUsage` | Gets the tokens of each provider call. See [Tokens and models](#tokens-and-models). |
| `limits`, `signal` | See [Limits](#limits) |

The result has `tables`, `skipped` (tables that were left out, with the reason), `markdown` (the text), `warnings`, `fileName`, `format`, `usage` (the calls and [tokens](#tokens-and-models)), and `noRecordsReason`, which says why `tables` is empty.

A table has `id`, `label`, `columns`, `rows` (`{ row, page, cells, problem?, titleProblem? }`), `titles`, `notes`, and the fields below. Two tables can have the same `label`, such as two lists with the same title. The `id` is different for each table of a file.

- `headerSuspect`: true if the first row can be data, or if most columns have no name. Ask a person, and correct it with `headerRows`.
- `review`: set if a person must compare the values with the original. The `reason` is `read-from-image`, `read-from-list`, `two-readings` (the model read the page more than one time, and the readings do not agree on this table) or `read-by-rules` (the model gave no answer that fits the page, so the rows come from the rules).
- `proposedNames`: the columns that have no name in the file and got one from a provider. `suggestMapping` marks each field that reads one of them for review.
- `sectionColumn`: the name of a column that the reader added, if titles stand between the rows of the table. It repeats the title above each row. Its entry in `columnIndexes` is -1.
  The name is usually `Section`. If every title reads like "Category: Bolts", the name is `Category` and the value is "Bolts".

Cells keep the value of the file. Blank cells are `null`. Excel dates are ISO text.

If two tables stand one below the other in a sheet or a CSV file, each one becomes a table. The label of the second one is `Stock, part 2`, or its title in a CSV file. If the reader is not sure that a second table starts, the table stays whole and `notes` names the row.

### Sheets with a difficult layout

```js
const { tables, warnings } = await readDocument('stock.xlsx', { readSheets: { provider, sendDocument: true } });
```

The rules read a sheet with one row of names well. Use `readSheets` for lists side by side, titles between the rows, names on two rows, or one price column for each size.

The model sees the rows of the sheet with their addresses. It answers with addresses only: which cells are names, titles, records, totals and remarks. The library takes every value from the file and checks the answer. If the answer does not agree with the rules, the library asks again, up to three readings.

- The content of the sheet goes to the provider, so `sendDocument: true` is required.
- Of a sheet with more than 500 rows, the model sees 400, so the request does not grow with the file. Rows of a kind that it did not see are set aside, and a warning names them.
- A row on which the readings do not agree has a `problem`, so a mapping sets it aside.
- `titleProblem` says that the title above a row is not certain. Only a mapping that reads the section column sets such a row aside.
- A price column for each size becomes one row for each price, only if two readings agree. The row number stays that of the file. This is the weakest layout: many of these lists keep their columns, or have rows set aside.
- If no answer fits the sheet, the tables come from the rules, with the review reason `read-by-rules`.
- `headerRows` for a sheet turns the model off for this sheet. Hidden sheets are left out.

A simple sheet needs one answer and a few seconds, with 50 rows or with 100,000. A difficult sheet took 1 to 6 minutes, and a workbook with 28 tables took 11 minutes.

### `rankTables(schema, tables, options?)`

Returns `{ table, score }[]`, with the best match first.

## Map a table

### `suggestMapping({ schema, table, provider?, share?, onUsage?, ... })`

Returns a draft: `fields` has one operation for each target column, with `confidence`, `status` (`ok` or `review`) and `why`. `unusedColumns` lists source columns with data that no field uses. `usage` has the calls and [tokens](#tokens-and-models).
With a provider, each call sends two requests with the columns in a different order. A field on which the two answers differ gets the status `review`.

| Operation | Properties |
|---|---|
| `text`, `boolean` | `source`, `fillDown?`, `noValue?` |
| `number`, `integer` | `source`, `decimal?` (`.` or `,`), `percent?` (`number` reads 56% as 56, `fraction` reads it as 0.56), `fillDown?`, `noValue?` |
| `date`, `datetime` | `source`, `order?` (`MDY` or `DMY`), `fillDown?`, `noValue?` |
| `name` | `source`, `part` (`given`, `first`, `middle`, `last`, `prefix`, `suffix`), `fillDown?` |
| `join` | `sources` (a list), `separator?` |
| `sum` | `sources` (two or more number columns), `decimal?`, `percent?`, `blankAsZero?` |
| `map` | `source`, `values` (an object from each code to its value), `default?`, `fillDown?` |
| `constant` | `value` |
| `skip` | |

`fillDown` repeats the value above in a blank cell. A suggested mapping can turn it on for a product name, always with the status `review`. In all other cases a person sets it.
`noValue` is a list of texts that mean "no value", such as `['sold out', 'Call for price']`. A cell with one of them counts as blank. Letter case is ignored. A suggestion fills this list only for an optional field, with texts that have no digit, always with the status `review`. A text that is not in the list sets its row aside.
A number can have a unit for one piece: "$100 ea", "5.00/each" and "12 pcs" are read. "12 kg" and "$5.00 / 100" are set aside.
`sum` adds columns, such as regular and overtime hours for a target `total_hours`. A suggested sum always has the status `review`. A row with only some of the parts is set aside. If a blank means 0, set `blankAsZero`, which is also never on unless a person sets it. If all parts are blank, the result is blank.
`validateMapping(mapping, schema, table)` returns problems as `{ path, message }[]`.

### `previewMapping({ schema, table, mapping, ... })`

Runs a draft. The result has the form of `applyMapping`, but `ready` is always false.

### `approveMapping({ schema, table, mapping, reviewed })`

`reviewed` lists every schema column that a person checked. Returns an approved mapping, which is plain JSON to store and use again. It holds no source rows.

### `applyMapping({ schema, table, approved, valuesReviewed?, ... })`

Returns `rows`, `rowSources` (`{ row, page }` for each row), `quarantine` (`{ row, page, errors: { column, value, reason }[] }[]`), `stats`, and `ready`. `ready` is true if no row was set aside.

It refuses a mapping if the source columns, the types or the rules of the schema changed after approval.
If `table.review` is set, it needs `valuesReviewed: true`: a person compared the values of this file with the original.

These cases are set aside: a sum of different currencies or with a blank part, an impossible date, a two-digit year, a day and month in either order without `order`, a number that does not fit the `decimal` of its field, a number such as 8.099 if the field does not set `decimal` and no other number of the column shows what the point is, a percentage in a field without `percent`, a number with more digits than JavaScript holds, an Excel error value, and a row that does not line up with the header.

### `moveColumns({ schema, table, approved, valuesReviewed?, ... })`

For an application with its own parser. It moves the original cells to the target columns and converts nothing. Returns `columns` (with the approved `order`, `decimal` and `percent` of each one), `records` (`{ row, page, values, cells, problem?, errors }[]`), `sourceColumns`, `sheet` and `headerRow`.
See `examples/your-own-rules.mjs`.

These functions also take `timeoutMs`, `maxMemoryMb` and `signal`, except `approveMapping`.

## Receipts, quotes and invoices

### `extractRecords(file, options)`

| Option | Meaning |
|---|---|
| `schema` | The parent table, with the line items in `children` |
| `provider` | Required |
| `sendDocument` | Must be `true`. The text and the page images go to the provider. |
| `assume` | `dateOrder` (`MDY` or `DMY`), `century` (such as `2000`, for two-digit years) and `dollar` (the currency of `$`, such as `USD`). Without them, values that can have two meanings go to review. Without `century`, each two-digit year goes to review. The dollar that a document names counts before `dollar`. |
| `pages` | Reads only these pages |
| `concurrency` | Provider calls at the same time. The default is 4. |
| `onProgress` | Gets `{ stage: 'read' \| 'split' \| 'extract', done, total }` |
| `onUsage` | Gets the tokens of each provider call. See [Tokens and models](#tokens-and-models). |
| `limits`, `signal` | See [Limits](#limits) |

| Result | Meaning |
|---|---|
| `records[].data` | One value for each schema column. A value that did not pass the checks is null. |
| `records[].children` | The line items, by child name |
| `records[].sources` | Where each value is printed: `{ page, line, text }` by path, such as `lines[0].amount` |
| `records[].review` | What a person must check: `{ path, reason, message, candidate? }`. `path` is null for the complete record. |
| `records[].checks` | The totals: `{ equals, sum, expected, actual, ok }` |
| `records[].pages`, `records[].ready` | The pages of the record, and true if nothing needs a review |
| `pages` | The use of each page: `record`, `blank`, `cover`, `terms`, `other`, `duplicate`, `unassigned` or `failed` |
| `failed` | Parts that gave no result: `{ pages, stage, code, message }` |
| `ready`, `usage`, `warnings` | True if every page and record is ready, the calls and [tokens](#tokens-and-models), and notes |

A value in `data` can still have an entry in `review`, for example if a total does not agree with its lines.
Use a record without a person only if `ready` is true.

| Review reason | Meaning |
|---|---|
| `missing`, `maybe-missed` | A required value is not there, or the document seems to have a value that the model did not return |
| `not-found`, `not-readable`, `partial-text` | The value is not printed like this, its line cannot be read, or it is only a part of the text |
| `label-mismatch`, `no-label`, `same-source` | The label names a different field, there is no label, or two fields use the same printed value |
| `ambiguous`, `invalid-value`, `conflict` | The value has two meanings, does not fit its type, or the document shows it with different values |
| `uncited-amount`, `line-math`, `total-mismatch`, `too-few-rows` | An amount that no line uses, a line or a total that does not add up, or missing lines |
| `credit-sign`, `currency`, `number-differs` | A positive total on a credit note, a currency to check, or a different document number |
| `uncertain-boundary`, `page-out-of-order`, `page-missing`, `same-number`, `several-documents`, `side-by-side`, `next-to-failed-page` | The pages of the record need a check |

## Providers

```ts
interface ModelProvider {
  name: string;
  complete(request: ModelRequest): Promise<{ output: unknown; usage?: TokenUsage; model?: string }>;
}
interface TokenUsage { inputTokens: number; cachedInputTokens?: number; cacheWriteTokens?: number; outputTokens: number; reasoningTokens?: number }
```

A request has `task`, `instructions`, `input`, `images?` (`{ mediaType: 'image/png', data }[]`), `responseSchema` (JSON Schema) and `signal?`. `output` is the parsed JSON. The library validates it.
The tasks for documents are `split` (where each record starts), `extract` (the values), `look` (a closer look at a value that did not pass) and `label` (the meaning of a label that the library does not know). The last two cause calls only if they are needed.
The library does not retry. Put retries, logs and spending limits in your provider.

### Tokens and models

`readDocument`, `proposeSchema`, `suggestMapping` and `extractRecords` return `usage`:

| Property | Meaning |
|---|---|
| `calls` | The provider calls that ended, also those that failed or whose answer could not be used |
| `inputTokens` | All input tokens. `cachedInputTokens` (read from the cache of the service) and `cacheWriteTokens` (written to it) are separate parts of this number. |
| `outputTokens` | All output tokens. `reasoningTokens` is a part of this number. |
| `unreported` | The calls for which the provider gave no number of tokens, such as a request that failed. If it is not 0, the real number of tokens can be higher. |
| `models` | The same numbers for each `model`, because models have different prices |

The input at the full price is `inputTokens - cachedInputTokens - cacheWriteTokens`. All numbers are 0 if no model was called. A part that the provider does not report is 0.
`model` is the name that the service reports. It can be more exact than the name in the request. Without it, `model` is the `name` of the provider.

These functions also take `onUsage`. It gets `{ task, provider, model, tokens }` when a call ends, and `tokens` is null if the provider gave no number. Use it to record the tokens of work that fails or is canceled: the function then throws, and there is no result with `usage`. `onUsage` must not throw, and the library does not wait for it.

```js
const { tables, usage: read } = await readDocument(file, { readSheets: { provider, sendDocument: true }, onUsage: call => log(tenant, call) });
const { usage: mapped } = await suggestMapping({ schema, table: tables[0], provider, onUsage: call => log(tenant, call) });
const total = sumUsage(read, mapped);
```

`sumUsage(...parts)` adds results, or the calls that `onUsage` got, and keeps the numbers of each model apart. The `usage` of `proposeSchema` already has the calls that read the file.

In your own provider, count the cached tokens as a part of `inputTokens`. Some services report them next to the input, so add them. If a call fails after the model did its work, put `usage` and `model` on the error that you throw. If your provider tries again, return the sum of all tries.

### `openai({ apiKey, model?, baseUrl?, timeoutMs?, reasoningEffort?, fetch? })`

From `@matt-o-matic/schema-adapter/openai`. It uses the Responses API with `store: false`. It never reads a key from the environment.
`reasoningEffort` is `'high'` by default, because a right answer matters more than a fast one. Pass `''` for a model that does not take this setting. `timeoutMs` is 10 minutes for one request.

`share` is `'nothing'`, `'masked'` (the default) or `'raw'`. It applies to `suggestMapping` and `proposeSchema`.
With `'raw'`, a request has up to five real values of each column, so the model makes fewer mistakes. If a mapping with `'masked'` has many fields in review, the reason of one field says so.

## Limits

Pass `limits` to `readDocument`, `proposeSchema` and `extractRecords`. `DEFAULT_LIMITS` has the defaults.

| Limit | Default |
|---|---|
| `maxInputBytes` | 26,214,400 (25 MB) |
| `maxMarkdownBytes` | 4,194,304 (4 MB of text) |
| `maxPages` | 200 pages or slides |
| `maxCells` | 5,000,000 |
| `maxRows` | 200,000 |
| `maxColumns` | 512 |
| `maxArchiveEntries` | 4,096 files in an Office file |
| `maxExpandedBytes` | 536,870,912 (512 MB) after decompression |
| `maxXmlBytes` | 419,430,400 (400 MB) |
| `maxMemoryMb` | 2,048 for each worker |
| `timeoutMs` | 60,000 for each worker task. Provider calls have their own time limit. |

## Error codes

Every error is an `AdapterError` with `code`, `message` and `problems` (`{ path, message }[]`). `ERROR_CODES` has the same list. Codes are stable. Messages can change.

| Code | Meaning |
|---|---|
| `INVALID_INPUT` | An argument is missing or has the wrong type. |
| `INVALID_LIMIT` | A limit is unknown or is not a positive whole number. |
| `EMPTY_FILE` | The file has no bytes. |
| `FILE_TOO_LARGE` | The file is over limits.maxInputBytes. |
| `UNSUPPORTED_FILE` | The file type is not supported. |
| `SIGNATURE_MISMATCH` | The content does not match the file extension. |
| `INVALID_FILE` | The file is malformed. |
| `ENCRYPTED_FILE` | The file is encrypted. |
| `ACTIVE_CONTENT` | The file has macros in a type that does not allow them. |
| `LIMIT_EXCEEDED` | The file is over a limit. Raise the limit or split the file. |
| `TIMEOUT` | The work did not finish within limits.timeoutMs. |
| `NO_READABLE_TEXT` | The file has no text. Use OCR or a provider that reads images. |
| `OCR_NOT_INSTALLED` | OCR needs the optional packages tesseract.js and @tesseract.js-data/eng. |
| `OCR_FAILED` | OCR could not read the image. |
| `WORKER_FAILED` | A worker stopped before it returned a result. |
| `ABORTED` | The caller canceled the work. |
| `INVALID_SCHEMA` | The target schema has errors. |
| `INVALID_TABLE` | The table does not have the expected shape. |
| `INVALID_MAPPING` | The mapping has errors. |
| `REVIEW_REQUIRED` | A person has not reviewed every column. |
| `REQUIRED_NOT_MAPPED` | A required column is skipped. |
| `MAPPING_CHANGED` | The approved mapping was edited after approval. |
| `SCHEMA_CHANGED` | The schema changed after approval. |
| `SOURCE_CHANGED` | The source columns changed after approval. |
| `INVALID_DEFINITION` | The table definition cannot be read. |
| `OPEN_QUESTIONS` | The proposal still has open questions. |
| `PROVIDER_REQUIRED` | This function needs a provider. |
| `CONSENT_REQUIRED` | The caller must agree to send the document to the provider. |
| `PROVIDER_FAILED` | The provider call failed. |
| `PROVIDER_INVALID_RESPONSE` | The provider returned something that does not match the request. |
