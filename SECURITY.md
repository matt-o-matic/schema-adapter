# Security

## Report a problem

Use "Report a vulnerability" on the Security tab of the repository. Do not open a public issue.
Include a small file or script that shows the problem, with invented data only.

## What the library does with untrusted files

- It checks the content against the file type, and refuses files with macros in a type that does not allow them.
- It reads files in worker threads with limits for time, heap memory, size, pages, rows, columns, cells and decompressed data. Every limit is an error and never a shortened result.
- Workers get no environment variables. The library does not follow links, load remote content or run formulas and macros.
- It treats the output of a model as untrusted. A model can only choose from a closed set of operations, and code validates every answer.

## What it does not protect against

- **A worker thread is not a sandbox.** A bug in a parser, or in the native image libraries (`sharp`, `@napi-rs/canvas`), runs with the rights of your process. If strangers can upload files, run the library in a separate process or container with few rights and its own memory limit.
- **The heap limit does not cover native memory**, such as decoded images and PDF pages.
- **The checks of `extractRecords` run in your process and not in a worker.** A file of 100 pages takes about three seconds, and one of 200 pages about six, with one long document or with many short ones. If strangers can upload files, set `limits.maxPages` and `limits.maxMarkdownBytes` lower, or use a separate process.
- **It does not scan for malware.** Do not serve an uploaded file again because this library could read it.
- **Values are data and not safe text.** Escape them for HTML and SQL, and take care with values that start with `=`, `+`, `-` or `@` in a new spreadsheet.
- **Text in a document can try to mislead a model.** The checks compare each value with the document, but a document can also lie. A person must review what matters.
- **It has no quotas.** Limit uploads, parallel calls and model costs in your application.

## What leaves your process

Nothing, until you pass a provider. Then:

- `share: 'masked'` sends the schema, column names, statistics, masked samples, and what a check of the values found, such as "reference designators" or "this column is the product of two others". Column names, and the names, descriptions and aliases in your schema, are not masked. If a header row looks like data, the column names are masked too.
- `share: 'raw'` also sends up to five real values for each column.
- `sendDocument: true` sends the text and the page images of the file. This applies to `extractRecords`, `readImages` and `readPages`. With `readSheets`, it sends the rows of each sheet with their real values, and 400 rows of a sheet that has more than 500.

The OpenAI provider sets `store: false`. The terms of your account decide what else the service keeps.

## The review page

`schema-adapter demo` listens on 127.0.0.1 only, for one person on their own computer. It has no login. Do not put it behind a proxy or on a server.
