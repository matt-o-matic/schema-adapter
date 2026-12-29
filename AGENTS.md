# Agent guide

A TypeScript library for Node, with a command line and a local demo page. Read `docs/plan.md` for the design.

- Trunk is `main`. Commit and push there.
- This repository is public. Do not add client names, names of private systems, internal paths, private email addresses, or real data. Test data is synthetic.
- Do not publish to npm without a request from the owner. The license is Apache-2.0.
- `src/convert` is the document converter. New code is TypeScript in `src`.

## Commands

- `npm run check`: build, type check, tests, and the private-terms and license checks. This is the proof command.
- `npm test`: build and run the tests.
- `node scripts/check-private.mjs`: private terms in the files, in all old versions of the files, and in the commit messages. The list of terms is in the ignored file `.private-terms`, and in the secret `PRIVATE_TERMS` for CI.

## Review profile

The owner can correct this profile.

### Library

- Surface: library
- Exposure: runs inside a consumer's backend that takes uploads from the internet
- Users: the consumer's customers, multi-tenant. The library keeps no tenant state.
- Untrusted input: uploaded files, table definitions, workbooks, and model responses
- Concurrency: workers that the library starts, several calls at once
- Data: regenerable. The consumer is the system of record, and a person reviews a mapping before first use.
- Scale: files up to about 100,000 rows, to be corrected from measurements
- Budgets: none
- Out of scope: hostile local administrator, hardware faults

### Command line and demo page

- Surface: command line and demo page
- Exposure: local only, bound to 127.0.0.1
- Users: single user
- Untrusted input: files that the user opens
- Concurrency: one process
- Data: regenerable
- Scale: one file at a time
- Budgets: none
- Out of scope: hostile local administrator, hardware faults
