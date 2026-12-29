# Review record

This is the record of the reviews before the first public version. The commit hashes are from the repository before that version, and they are not in this one.

Reviewers for every round: `gpt-6.3-astra` (high, default tier) and `gemini-4-neon` (high), read-only. The owner chose these two.
Profile: `AGENTS.md`. Rubric: impact I0 to I3, likelihood L0 to L3.

## Point 1: the plan

Target: `docs/plan.md` at 1e3c88f.

| ID | Reviewer | Kind | Grade | Summary | Resolution | Action |
|---|---|---|---|---|---|---|
| P1 | Astra | security | I3 L3 | A masked request holds real values from the schema's `values` | Confirmed | Fixed: `values` are masked |
| P2 | Astra | security | I3 L3 | A data row joined to the header leaves as a column name | Confirmed | Fixed: stricter header rule, masked names when the header is suspect, `headerRows` override |
| P3 | Astra | security | I3 L3 | The mask keeps non-Latin letters | Confirmed | Fixed: masks by Unicode class |
| P4 | Astra | behavior | I2 L2 | Long JSON numbers change before mapping | Confirmed | Fixed: source text is kept |
| P5 | Astra | behavior | I2 L2 | A short CSV record shifts values | Confirmed | Fixed: the row goes to quarantine |
| P6 | Astra | behavior | I2 L2 | Joining PDF pages drops a repeated first record | Confirmed | Fixed: only header rows are skipped |
| P7 | Astra | behavior | I2 L3 | `moveColumns` loses whitespace, types and the source of transformed fields | Confirmed | Fixed: typed cells and the original row |
| P8 | Astra | behavior | I2 L3 | `moveColumns` has no image review status | Confirmed | Fixed: `review` |
| P9 | Astra | behavior | I2 L3 | Questions have two locations | Confirmed | Fixed: `proposal.questions` only |

Round 2, target: `docs/plan.md` at 4af844c, after the owner added receipts, quotes, invoices, many records in one file, and lists.

| ID | Reviewer | Kind | Grade | Summary | Resolution | Action |
|---|---|---|---|---|---|---|
| P10 | Astra | behavior | I2 L2 | An invoice page called `terms` disappears | Confirmed | Fixed: skipped pages with amounts go to review |
| P11 | Astra | behavior | I2 L2 | Two receipts side by side share lines | Confirmed | Fixed: detected and sent to review |
| P12 | Astra | behavior | I3 L2 | Swapped line amounts pass every check | Confirmed | Fixed: line items cannot overlap |
| P13 | Astra | behavior | I2 L2 | An unlabeled customer passes as the vendor | Confirmed | Fixed: position and block check |
| P14 | Astra | behavior | I2 L2 | OCR text sent to the model confirms its own error | Confirmed | Fixed: the model gets the image only |
| P15 | Astra | behavior | I2 L3 | A date order does not give a century | Confirmed | Fixed: `assume.century` |
| P16 | Astra | behavior | I2 L2 | A retry of one page loses its record | Confirmed | Fixed: a complete record is the unit of failure |
| P17 | Astra | behavior | I2 L3 | `moveColumns` text covers images only | Confirmed | Fixed: `table.review` for lists too |

Neon reviewed the same version. Its findings that repeat P10, P14, P15, P16 and P17 are not listed again.

| ID | Kind | Neon's grade → verified | Summary | Resolution | Action |
|---|---|---|---|---|---|
| P18 | integrity | I3 L3 → I2 L3 | Labels above a value, and cut names, are not checked | Confirmed. I2: the consumer is the system of record. | Fixed |
| P19 | integrity | I3 L3 → I2 L2 | Positive credit notes and an unrecorded currency | Confirmed | Fixed: review |
| P20 | integrity | I3 L2 → I2 L2 | A dropped first or last line item | Confirmed | Fixed: the whole line item area |
| P21 | integrity | I3 L2 → I2 L2 | Records without numbers can be merged | Confirmed | Fixed: `continues` needs evidence |
| P22 | security | I3 L2 | A product list read as a data dictionary leaves unmasked | Confirmed | Fixed: needs real data types; no titles or sheet names |
| P23 | behavior | I2 L2 | `moveColumns` hides the date order | Confirmed | Fixed: `order` |
| P24 | behavior | I2 L2 | `moveColumns` has no place for a failed `map` | Confirmed | Fixed: `errors` |
| P25 | behavior | I2 L3 | An unreadable cell looks blank | Confirmed | Fixed: the row goes to quarantine |
| P26 | behavior | I2 L3 | ISO times with a zone become midnight | Confirmed | Fixed: parsed or refused |
| P27 | behavior | I2 L2 | Two rules for one number on pages that are apart | Confirmed | Fixed |
| P28 | behavior | I3 L2 → I2 L2 | Rows from images are returned before review | Confirmed | Fixed: `REVIEW_REQUIRED` |
| P29 | integrity | I3 L2 → I1 | Merged cells against `fillDown` | The text was unclear; the design has no conflict | Text fixed |
| P30 | behavior | I2 L2 | Limits shorten results, and the child process gets all environment variables | Confirmed | Fixed |
| P31 | behavior | I2 L2 → I1 | `maxLength` is not defined | Confirmed | Text fixed. `values` on a string stays a hint, which a consumer needs. |
| P32 | behavior | I2 L2 | An alias change makes every mapping invalid | Confirmed | Fixed: narrower fingerprint |
| P33 | behavior | I2 L3 | The command line has no `extract` | Confirmed | Fixed |

The plan got no third round. The next review checks these points in the code.

## Point 2: the engine with AI mapping

Target: the code at 22cc33b. All findings are in `test/review.test.js` as a test with the number in the last column, unless the row says otherwise.
The change has consent and masking, which are security triggers. Both reviewers got a security pass. The skill's dedicated security reviewer was not used, because the owner chose two reviewers.

| ID | Reviewer | Grade | Summary | Action |
|---|---|---|---|---|
| E1 | Astra | I3 L3 | Excel rounds long amounts | Fixed, R1 |
| E2 | Both | I3 L3 | Cell references in single quotes move values to another column | Fixed, R2 |
| E3 | Astra | I3 L3 | JSON numbers are rounded to integers | Fixed, R3 |
| E4 | Both | I3 L3 | Different PDF tables of equal width are joined | Fixed, `test/files.test.js` |
| E5 | Both | I2 L3 | Damaged or empty Excel cells become a value | Fixed, R5 and R25 |
| E6 | Both | I2 L3 | A short or long CSV record passes if the last header or cell is blank | Fixed, R6 and R23 |
| E7 | Astra | I2 L3 | A header override drops a repeated first record | Fixed, `test/files.test.js` |
| E8 | Astra | I2 L3 | A generated column name can point to another column | Fixed, R8 |
| E9 | Astra | I2 L3 | Empty JSON records disappear, and two fields can get one path | Fixed, R9 and R10 |
| E10 | Astra | I2 L3 | A value map can change results after approval | Fixed, R11 |
| E11 | Both | I2 L3 | An invalid record decides the date order | Fixed, R12 |
| E12 | Both | I2 L3 | Invalid times, zones and Excel dates are accepted | Fixed, R13 |
| E13 | Astra | I2 L3 | Inline marks in HTML and Word split a value | Fixed, R14. HTML whitespace stays collapsed, as a browser shows it. |
| E14 | Both | I3 L3 | A merged or partly blank header takes a data row, which leaves unmasked | Fixed, R15 and R22 |
| E15 | Both | I2 L2 | A model can ignore the month, number and type rules | Fixed, R16 and R30 |
| E16 | Both | I2 L2 | Table limits do not apply to every file type, and large spans are cut | Fixed, R17 |
| E17 | Both | I2 L2 | Invalid worker options stop the caller | Fixed, R18 |
| E18 | Astra | I2 L2 | An unknown mapping property, enum length, and inconsistent errors | Fixed, R19 to R21 |
| E19 | Neon | I2 L2 | An HTML character code for `\|` splits a cell | Fixed, R24 |
| E20 | Neon | I2 L2 | Hostile text makes patterns take quadratic time | Fixed, R26 |
| E21 | Neon | I2 L2 | PDF column detection uses memory without a limit | Fixed: intervals and not pixels |
| E22 | Neon | I2 L2 | Names of built-in properties, such as `constructor`, do not work | Fixed, R27 |
| E23 | Neon | I2 L2 | `headerRows` ignores a title label and a wrong row number | Fixed, R28 |
| E24 | Neon | I2 L2 | Old Mac line ends, and a title above a semicolon file | Fixed, R29 |
| E25 | Neon | I1 L3 | The OCR worker inherits the environment variables | Fixed: `src/convert/ocrWorker.cjs` |
| E26 | Neon | I1 L1 | Very small numbers become 0 | Fixed |

The second round of this point is part of point 3, which reviewed the fixes together with the document path.

## Point 3: images, documents and the schema builder

Target: 2788340..d5d0088, with the fixes of point 2. Both reviewers got a security pass, because this part sends files to a provider.
Each finding has a test with its number in `test/review3.test.js`. All of them were reproduced on the reviewed version.

Astra, high, default tier:

| ID | Kind | Grade | Summary | Action |
|---|---|---|---|---|
| F1 | integrity | I3 L3 | A whole-dollar balance replaces the total | Fixed |
| F2 | integrity | I3 L3 | A minus sign or CR that stands apart is lost | Fixed |
| F3 | integrity | I3 L3 | A reversal or another receipt is taken for a copy | Fixed |
| F4 | integrity | I3 L3 | One item takes the amounts of two printed items | Fixed |
| F5 | integrity | I2 L3 | A wrong first line moves an item to the next record | Fixed |
| F6 | integrity | I2 L3 | Two receipts with one total are one record | Fixed |
| F7 | integrity | I2 L3 | A page with an amount passes as blank or as terms | Fixed |
| F8 | integrity | I2 L3 | A name passes against a labeled vendor | Fixed |
| F9 | integrity | I2 L3 | A number with a space is cut | Fixed |
| F10 | integrity | I2 L3 | A part number decides the date order | Fixed |
| F11 | integrity | I2 L3 | A printed time is lost | Fixed |
| F12 | integrity | I2 L3 | Dropped items with whole-dollar amounts | Fixed |
| F13 | behavior | I2 L3 | A difference of one cent passes | Fixed |
| F14 | behavior | I2 L3 | `requireOneOf` has no effect on records | Fixed |
| F15 | integrity | I2 L2 | A shortened preview is read as the whole file | Fixed |
| F16 | behavior | I2 L2 | Fields with the names of built-in properties fail | Fixed |
| F17 | security | I3 L3 | A list that is perhaps not a dictionary leaves unmasked | Fixed |
| F18 | behavior | I2 L3 | A required column that is empty in the data gets no question | Fixed |
| F19 | behavior | I2 L3 | A model makes an identifier a number | Fixed |
| F20 | behavior | I2 L2 | An X in a Nullable column is read as required | Fixed |
| F21 | behavior | I2 L2 | `REFERENCES parent` without a column finds no key | Fixed |
| F22 | behavior | I2 L2 | A read-only list becomes a child table | Fixed |
| F23 | behavior | I2 L2 | Definitions ignore the abort signal and the byte limit | Fixed |
| F24 | integrity | I2 L3 | The hidden text of a scan needs no review | Fixed |
| F25 | integrity | I2 L3 | An unreadable row disappears | Fixed |
| F26 | behavior | I2 L2 | `valuesReviewed: "false"` passes | Fixed |
| F27 | integrity | I2 L3 | The heading of a list replaces a real Title | Fixed |
| F28 | behavior | I2 L3 | A column of fractions maps to an integer without a question | Fixed |

Neon, high:

| ID | Grade | Summary | Action |
|---|---|---|---|
| N1 | I3 L2 | Repeats F17 | Already fixed |
| N2 | I3 L3 | A tax or tip line passes as an item | Fixed |
| N3 | I3 L2 | Scans of two receipts with different dates are copies | Already fixed with F3, test added |
| N4 | I3 L2 | A page with one amount, or a scan without OCR, passes as blank or other | Fixed: the first case with F7 |
| N5 | I3 L2 | The amount due after a payment becomes the total | Fixed |
| N6 | I3 L2 | `8.25 %` passes as the tax | Fixed |
| N7 | I3 L2 | `TAX CREDIT NOTE` with a positive total passes | Fixed |
| N8 | I2 L3 | A title, an address or a part of a name passes as the vendor | Fixed |
| N9 | I2 L2 | An address under `Bill To:` passes as a name | Fixed |
| N10 | I2 L2 | `Suite # 400` passes as the invoice number | Fixed |
| N11 | I2 L2 | `26/03/04` decides the date order | Fixed |
| N12 | I2 L2 | "Payable in ten days" gives the currency TEN | Fixed |
| N13 | I2 L2 | Long runs of spaces make three patterns slow | Fixed |
| N14 | I2 L2 | Nested `allOf` and `anyOf` use time without a limit | Fixed: a limit for levels and references |
| N15 | I2 L2 | Repeats F25 | Already fixed |
| N16 | I2 L3 | `inv-1001` and `INV 1001` always need a review | Fixed |
| N17 | I2 L2 | A dotted capital I in HTML moves the text after a table | Fixed |
| N18 | I1 L2 | Abort signal, names in another case, and `valuesReviewed` | Fixed, cheap |

The fixes were checked against the recorded model answers and against changed answers (`eval/mutate.mjs`). No critical value was silently wrong, and the number of records that are ready did not go down.

## Point 4: the release candidate

Target: f0d8df6. Part A is the second round of point 3 (d5d0088..f0d8df6). Part B is the first review of the command line, the page, the documentation and the package.
The tests are in `test/review4.test.js`. Each of them failed on the reviewed version.

Astra, high, default tier:

| ID | Grade | Summary | Action |
|---|---|---|---|
| A1 | I3 L3 | An amount due that equals the payment becomes the total | Fixed |
| A2 | I3 L3 | `Total 45.00`, with CR or a sign in the next segment, passes as positive | Fixed |
| A3 | I3 L3 | Two scans that differ only in CR are copies | Fixed |
| A4 | I3 L3 | A rate passes as the tax if its percent sign stands apart | Fixed |
| A5 | I3 L3 | Two items pass as one if the amounts have a currency code | Fixed |
| A6 | I3 L3 | A line that is wrong by one cent passes | Fixed |
| A7 | I2 L3 | `05:30 PST` and `05:30 Paid` are read as PM | Fixed |
| A8 | I2 L3 | `31-02-2026` decides the date order | Fixed |
| A9 | I2 L3 | `Currency: eur` gives no warning | Fixed |
| A10 | I2 L3 | An address under `Bill To:` passes as the customer | Fixed |
| A11 | I2 L3 | A page of terms with a long item or a tax line passes | Fixed |
| A12 | I2 L3 | A link has the parent column in another case | Fixed |
| A13 | I2 L2 | `readOnly` next to `$ref`, `allOf` or `anyOf` is ignored | Fixed |
| A14 | I2 L2 | A generated key is not recorded as the key | Fixed |
| A15 | I2 L2 | A list with Title and Heading loses a value | Fixed |
| A16 | I2 L2 | `2026 9` and `INV 1001 002` always need a review | Fixed |
| A17 | I2 L2 | A definition that is an object ignores the byte limit | Fixed |
| B1 | I2 L3 | The quick start fails when a reader copies it | Fixed: the package check runs the block unchanged |
| B2 | I2 L3 | File paths in three tests fail on Windows | Fixed: CI on Windows |
| B3 | I2 L2 | The compare screen shows only 100 rows and does not say so | Fixed: it shows all rows |
| B4 | I2 L2 | A second tab changes the file of the first tab | Already fixed in aa2d47c |
| B5 | I2 L2 | The page and the command line do not show the notes of a table | Fixed |
| B6 | I2 L2 | The rerun in the example adds a second copy and leaves out its tokens | Fixed |
| B7 | I2 L2 | The example loses all records if the rerun fails | Fixed |
| B8 | I2 L3 | The page has no choice for given names, prefix and suffix | Fixed |
| B9 | I2 L2 | A renamed column of the lines stays in the checks under its old name | Fixed |
| B10 | I2 L2 | The API reference says that aliases never change a result | Fixed |
| B11 | I1 L2 | `openai({ apiKey: '' })` throws an error without a code | Fixed, cheap |

Neon, high:

| ID | Grade | Summary | Action |
|---|---|---|---|
| F1 | I2 L2 | Repeats A7 | Fixed |
| F2 | I2 L2 | `Invoice # INV 1001` always needs a review | Fixed with A16 |
| F3 | I3 L2 | Repeats A5 | Fixed |
| F4 | I2 L3 | Repeats B2 | Fixed |
| F5 | I1 L2 | `propose` prints names with control characters | Fixed, cheap |

A live run on new files also found a silent merge: a second complete page with the same number joined the record before it. aa2d47c opens a new record for it.

### Point 4, second round

Target: f0d8df6..d4cb8d5. This is the third round of the document path.
The tests are in `test/review5.test.js`. Each of them failed on the version before the fixes (2d7e801).
Many findings were new layouts of earlier defects. `test/layouts*.test.js` now print one fact in every combination of label, sign, currency and column breaks, and fail if a wrong value has no review entry.

Astra, high, default tier:

| ID | Grade | Summary | Action |
|---|---|---|---|
| R1 | I3 L3 | Two scans that differ only in the currency are copies | Fixed: words that differ must be misread letters |
| R2 | I3 L3 | `45.00`, with `USD CR`, `(CR)` or a sign before the currency, passes as positive | Fixed |
| R3 | I3 L3 | `Amount Paid`, `USD` and `45` in three columns are not seen as a payment | Fixed |
| R4 | I3 L3 | Two items pass as one with SGD, BRL or ZAR amounts | Fixed |
| R5 | I3 L3 | `Currency: All prices in EUR` gives the currency ALL | Fixed |
| R6 | I2 L3 | `Invoice #` and `INV 1001` in two columns lose the letters | Fixed |
| R7 | I2 L3 | `05:30 P.O. 123` is read as PM | Fixed |
| R8 | I2 L2 | `SKU: 21-06-1234` decides the date order | Fixed |
| R9 | I2 L3 | A long item line at the end of a page of terms passes | Fixed |
| R10 | I2 L2 | A second invoice with the same number and "Page 1 of 1" joins the first one | Fixed |
| R11 | I2 L2 | The example does not report a page that a rerun leaves out | Fixed |
| R12 | I2 L2 | The rerun of the example drops or repeats a record on a shared page | Fixed: no rerun there, and the part stays in `failed` |
| R13 | I2 L3 | The page offers no name part for the targets prefix, given and suffix | Fixed |

Neon, high:

| ID | Grade | Summary | Action |
|---|---|---|---|
| N1 | I3 L2 | Repeats R2 | Fixed |
| N2 | I2 L2 | Repeats R7 | Fixed |
| N3 | I2 L2 | `AUTH`, `STORE` or `TOTAL` after a time is read as a time zone | Fixed |
| N4 | I2 L2 | An item column with the name Total splits an invoice of several pages | Fixed |
| N5 | I2 L2 | Repeats R6, and `Invoice No.: INV 1001` | Fixed |
| N6 | I2 L2 | Repeats R8 | Fixed |

### Point 4, third round

Target: d4cb8d5..d8af64a. This is the fourth round of the document path.
The tests are in `test/review6.test.js` and `test/layouts*.test.js`. Each test for a finding failed on the version before its fix.
Seven of these findings came from the fixes of the round before. The cause was the same: a check refused only the layouts that it knew.
These checks now work the other way. An unknown word next to a total, an unknown time zone, and a date without a label go to review.

Astra, high, default tier:

| ID | Grade | Summary | Action |
|---|---|---|---|
| S1 | I3 L3 | `Total 45.00 CREDIT` passes as positive if a page or reference number follows | Fixed: a credit word anywhere on the line counts |
| S2 | I3 L3 | Only the first currency that a line declares counts | Fixed |
| S3 | I3 L3 | Two invoices join if the first ends with a summary under `Tax` and `Total` | Fixed: only a header above items is an item header |
| S4 | I3 L3 | A minus sign on its own OCR line is noise, so a reversal is a copy | Fixed |
| S5 | I3 L3 | `Currency: eur (Euro)` gives no currency warning | Fixed: names of currencies count too |
| S6 | I3 L3 | `Paid by Visa 30.00` is not seen as a payment | Fixed |
| S7 | I3 L3 | `30` under `Amount Paid` is not seen as a payment | Fixed |
| S8 | I2 L3 | A part number under `SKU` decides the date order | Fixed: only a labeled date, or the date at the top, decides |
| S9 | I2 L3 | `Invoice #`, `SI` and `1001` in three columns lose the letters | Fixed |
| S10 | I2 L3 | `05:30 HST` loses the time zone | Fixed |
| S11 | I2 L3 | `05:30` and `PM` in two columns lose the PM | Fixed |
| S12 | I2 L1 | The example reports a part as failed after the rerun recovered it | Fixed, cheap |

Neon, high:

| ID | Grade | Summary | Action |
|---|---|---|---|
| T1 | I3 L2 | Repeats S3, and an invoice with a `Tax`, `Total` box loses its tax and total | Fixed |
| T2 | I2 L3 | `INV 1001` under the headers `Date` and `Invoice No`, or as `Inv 1001`, loses its letters | Fixed |
| T3 | I3 L3 | `Total Credit 45.00`, `(-` and `45.00)` in two columns, and `(R$ 45.00)` pass as positive | Fixed |
| T4 | I3 L3 | Repeats S6 and S7, and a card or cash amount above the amount due | Fixed |
| T5 | I2 L2 | Repeats S8, also for order and account numbers | Fixed with S8 |
| T6 | I3 L2 | Two scans that differ only in `US$` and `CA$` are copies | Fixed with S4 |
| T7 | I2 L2 | Repeats S10 | Fixed with S10 |
| T8 | I2 L2 | Repeats S11 | Fixed with S11 |

The new generator tests also found three silent gaps that no reviewer reported: a currency such as `EUR` on its own line or in a header, a currency that is only a name, and `Invoice # SI` with `1001` in the next column. All three are fixed.

After this round, about 200 usual phrases were tried next to each value that must never be wrong in silence. The same gap was there for other values: `Total to date`, `Total 45.00 plus VAT`, `Tax exempt 45.00`, `Next invoice date`, `Deposit due`, `Replaces invoice K-77`, `Patient: ...` as the vendor, and a customer at the top of a page with `Remit to: ...`. All of these now go to review. The phrases are in `test/phrases.test.js` and `test/review6.test.js`. The phrases cost no ready record on the recorded answers. The stricter date order of S8 cost two: one file of 100 invoices has 94 ready, and not 96.

### Point 4, fourth round

Target: d8af64a..31868c4. This is the fifth round of the document path.
Both reviewers found new fix-now findings in the lines that the last fixes changed. The rules send the next round to the judge.
The cause was the same for most findings: a check looked at the cell of the value or the label, but not at the cells beside, above and below them.
One function (`labelAt`) now returns the label and all words that belong to the value. Every word in the cells of the label and the value must be known. In the cells next to them, a list of words counts.
The tests are in `test/review7.test.js`. Each of its 11 tests fails on 31868c4.

Astra, high, default tier:

| ID | Grade | Summary | Action |
|---|---|---|---|
| U1 | I3 L3 | `Credit Total` or `YTD Total` as a column header above the amount passes as the total | Fixed |
| U2 | I3 L3 | A column between the label and the amount, such as `in thousands` or `exempt`, is not read | Fixed |
| U3 | I3 L3 | `Total 45.00 + 10% VAT` passes, also with the words in the next column or line | Fixed |
| U4 | I3 L3 | `Cash 30.00` beside `Amount Due 45.00` is not seen as a payment | Fixed |
| U5 | I3 L3 | `Total Now Due` after a payment passes as the total | Fixed |
| U6 | I3 L3 | `Yen`, `Won` and `TBD` pass as currency codes | Fixed: names become codes, and unknown codes go to review |
| U7 | I3 L3 | `Total (EUR) 45.00` gives no currency warning if the target has no currency column | Fixed |
| U8 | I3 L3 | Two scans that differ only in `₩` and `₱` are copies | Fixed |
| U9 | I2 L3 | A print date passes if the invoice date has an unknown label | Fixed |
| U10 | I2 L3 | The date of a discount in several columns passes as the due date | Fixed |
| U11 | I2 L3 | `05:30 UTC-05:00` loses the time zone | Fixed |
| U12 | I2 L3 | `North Ridge` and `South Ridge` count as one vendor | Fixed: only a company suffix can differ |
| U13 | I2 L3 | `Send to:` counts as the label of a vendor | Fixed |
| U14 | I2 L3 | `Copper Mill` passes for `The Copper Mill` | Fixed: only known words can stand in front of a name |
| U15 | I2 L3 | A number in two columns, and `Replaces` beside `Invoice #`, pass | Fixed |
| U16 | I2 L3 | `Sale total` and `Merchandise subtotal` are refused | Fixed |
| U17 | I2 L2 | `Payment Terms: Net 30` is seen as a payment | Fixed |
| U18 | I2 L2 | `VAT Invoice Date` and `Date (YYYY-MM-DD)` are refused | Fixed |

Neon, high. All 14 were reproduced, except the silent join of F7, which already went to review:

| ID | Grade | Summary | Action |
|---|---|---|---|
| F1 | I3 L3 | Repeats U1 and U2 | Fixed |
| F2 | I3 L2 | `Total 45.00 carried forward`, `(net amount)` and `Total lines: 12` pass | Fixed |
| F3 | I3 L3 → I2 L3 | `Total (incl. 20% VAT)` is read as a tax and refused | Fixed |
| F4 | I3 L2 | `CREDIT 45.00` and `(45.00 kr)` in an item pass as positive | Fixed |
| F5 | I3 L2 | A currency on the line below `Currency`, in lower case or as a name is not seen | Fixed |
| F6 | I3 L2 | Repeats U8 | Fixed. Two starts with one number that are joined go to review |
| F7 | I3 L2 → I2 L2 | A box with `Items`, `Tax` and `Total` is read as an item table | Fixed |
| F8 | I2 L3 | `Printed:` beside or above a date, `Exp. date` and `Start` pass | Fixed |
| F9 | I2 L3 | `UTC-5` and `est` are not time zones, and a number beside a date is a time | Fixed |
| F10 | I2 L3 | A name under `Account Name:` passes as the vendor. `Remit to: Accounts Receivable` is refused | Fixed |
| F11 | I2 L3 | `Original Inv #` passes. A number below `Status` and `Invoice #` is refused | Fixed |
| F12 | I2 L3 | `Currency` and `Total` headers, `All amounts in Euros` with `€`, and `CAD Design` are refused | Fixed |
| F13 | I2 L3 | A payment address is seen as a payment | Fixed |
| F14 | I2 L3 | `Inv Date` and `Date (MM/DD/YYYY)` are refused | Fixed |

The phrases in `test/phrases.test.js` now run in three layouts: the label in front of the value, in the cell beside it, and in the line above it. This found four more silent gaps, all fixed: `Bill of lading no.` and `Invoice line #` beside a number, `Dated check` above a date, and `c/o` beside a name.

After the fixes, the recorded files gave the same number of ready records as before, with no silent critical value. 1,900 mistakes in the answers of the model gave none too.

## Judge ruling

Judge: `claude-fable-5-2`, high, default tier, fast mode off, round 6. Target: f8037a5.
No finding is fix now. The ruling ends the loop. The judge tried the cheap items in a scratch copy, and they passed the tests there.

| ID | Grade | Summary | Ruling |
|---|---|---|---|
| J1 | I3 L1 | A capitalized note in the cell behind a total passes: `Ex. VAT`, `Hours` | Cheap, fixed |
| J2 | I2 L2 | A table with one item under `Qty`, `Item` and `Total` is read as a summary box | Cheap, fixed |
| J3 | I3 L1 | `Sales total 40.00` passes beside `Amount Due 45.00` | Cheap, fixed: without a payment, the two must agree |
| J4 | I2 L2 | `Reference` and `Invoice #` as headers send the number to review | Cheap, fixed |
| J5 | I2 L2 | `Remit to: Tidewater Foods, 12 Main St` gives a vendor conflict | Cheap, fixed in another way: the patch of the judge cut `St. Mary Supply` to `St` |
| J6 | I2 L2 | `Net 30` below a total sends it to review | Cheap, fixed |
| J7 | I2 L2 | A date below `Thank you for your visit` goes to review | Cheap, fixed |
| J8 | I2 L2 | The time to join the pages of one long document grows with the square of its pages | `SECURITY.md` corrected. Code: fast follow, because the fix keeps a value for each record **Fixed later in bf411de.** |
| J9 | I2 L2 | `PAID` or `Pickup` above `Date:` sends the date to review | Fast follow: only positions could tell them apart from `Printed` **Fixed later with real documents, see below.** |
| J10 | I2 L1 | Short lines next to a total, such as `Past Due`, send it to review | Fast follow: real documents must choose the words **Fixed later with real documents, see below.** |
| J11 | I2 L1 | `Guest Check` or `Work Order` above the vendor sends the name to review | Fast follow: the list of titles is open **Fixed later with real documents, see below.** |
| J12 | I2 L2 | `Invoice Amount`, or `Balance Due` as the only total, goes to review | Fast follow, older than this change **Fixed later with real documents, see below.** |
| J13 | I2 L1 | `Ref. Invoice #`, `Vendor Invoice #`, `Contract`, `Date` in two cells and `E.S.T.` pass | Fast follow, older than this change **Fixed later with real documents, see below.** |
| O1 | I3 L1 | `Labor` beside `Total 45.00` passes if the real total has no known label | Partly fixed with J3. The rest: fast follow, because section names are an open class **Fixed later for a document that shows a larger amount below, see below.** |
| O2 | I2 L1 | `Original Invoice Date` goes to review | Won't fix: the label names two possible dates |
| O3 | I1 L2 | `payment_terms` can be any printed sentence | Won't fix: a check of the meaning of text is a product choice |
| O4 | I2 L2 | Time of the checks for a very long text | Fast follow with J8 **Fixed later in bf411de.** |
| O5 | I2 L1 | Two documents with the same number, date and total are marked and not separated | Won't fix: rules cannot separate them |
| O6 | I2 L2 | No operation adds number columns | Fast follow, the owner decides **Added later in 2b16937.** |

The tests for J1 to J7 are in `test/review7.test.js`. They fail on f8037a5.
On 501 ordinary documents that the judge wrote, 474 records are ready, up from 455. On the recorded files, the number of ready records did not change.

The judge's opinion of the release: the design is ready for a first public release under this profile. It cannot prove zero silent wrong values, because it compares values with lists of English words. The README states these limits. The next useful evidence is real documents.

## After the review: real documents

J9 to J13 and O1 were fixed with the text of 1,504 real receipts and forms. Another 1,502 were scored only at the end. The tests are in `test/real-words.test.js`. All of them fail on bf411de.

- J9: `PAID`, `DELIVERY`, `Pickup` and `Payment` at `Date:` pass if the document has no other date and nothing about the event is near. None of the 1,504 documents had such a cell, so this rule has synthetic tests only.
- J10: the same is true for `Past Due`, `Unpaid`, `Not a tax invoice` and `Credit terms`.
- J11: the list of titles now comes from real receipts. A brand can stand above the registered name of its company.
- J12: the checks add up the amounts around a total: tax, tip, rounding, cash and change.
- J13: a number with one unknown word in front of `Invoice #` goes to review, and so does a time zone with dots or on the next line.
- O1: a total goes to review if a larger amount without a known label is below it. This also stopped 4 wrong totals in the real receipts, and it sends 4 right ones to review.

## Unfixed I3 findings

- O1: a section total with the name of the section in another cell, in a document that shows no larger amount below it. I3 L1.

## Not reviewed

- Real invoices with many pages. Real receipts are measured in the README.
- A dedicated security review. The owner chose two reviewers, and both also looked at security.
