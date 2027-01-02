# Changelog

This project follows [semantic versioning](https://semver.org). Before 1.0, a minor version can change the API.

## 0.1.0 (not released)

The first version.

- Reads tables from XLSX, XLSM, CSV, TSV, JSON, DOCX, PPTX, HTML, Markdown and PDF, and with a model from images and scanned PDFs.
- Reads PDF tables with and without drawn lines: tight columns, wrapped and merged cells, turned text, names on colored boxes, lists side by side, several items in one box, and section titles, which become a column.
- Can use a model for the tables of a PDF with text (`readPages`). The model only says where each value stands. The values come from the text of the file. A row on which the readings differ is set aside for a person.
- Can use a model for the layout of a sheet in an XLSX, XLSM, CSV or TSV file (`readSheets`). The model answers with addresses only, and code checks the answer against the sheet. The values come from the file. A column without a name in the file gets one from the model, for review.
- Reads sheets with a letterhead, titles between the rows, lists that go on in the next row, and several tables on one sheet, one below the other or side by side. It finds the column names below a letterhead, a form, a legend, a total or a row of group names. A first row of data is not taken for the names.
- Uses the bold titles of a workbook to tell a title between the rows from a record that has only a name.
- Reads a workbook with a missing sheet or with extra bytes at the end of the file, and a text file with a few damaged characters. Each missing sheet and each damaged text gives a warning.
- Empty cells at the right side of a sheet do not count for the limit of columns. A row that repeats the same cells up to the last column of the sheet keeps one copy, with a note.
- Reads the product exports of web shops. A variant without a name takes the name above it, for review, and a row that holds only another picture is set aside.
- Keeps the rows of a CSV file that leave out the empty cells at the end, with a note.
- Reads dates with a time behind them, such as "2019 Jul 29 12:00:00 AM", and month names in several languages. Reads the empty words of a database, such as `NULL` and `\N`, as blank.
- Leaves out an optional field that most rows cannot fill, for review, so that it does not set aside those rows.
- Keeps all digits of a long serial number in a spreadsheet.
- Keeps the first record of a scanned page without column names if the model gives a blank name for each column.
- Keeps a number in one cell if a PDF breaks it at its hyphen or slash, such as "555-" over "0100". The row stays one row.
- Reads codes of one digit and one capital letter, such as 1A and 2F, as codes and not as one ampere or two farads. In a table that is not about goods, values like those of a parts list send an answer of the model to a person and no longer remove it.
- Matches more short forms in column names without a model, such as "Empl", "Hrs", "Reg", "OT", "Orig" and "Begin".
- Reads words that mean "no value", such as "sold out" or "Call for price", as blank in an optional field. The suggestion lists the words in `noValue`, for review. Each other text still sets its row aside.
- Reads a number with a unit for one piece, such as "$100 ea", "5.00/each" and "12 pcs", and a number with spaces between the thousands, such as "1 886".
- Marks a field for review if its column is blank in rows in which another price, quantity, name or section title has a value.
- If the model finds no price or no quantity at all, offers the closest column, for review.
- Marks a column with numbers such as 8.099 and 12.990 for review, because the point can stand for thousands or for decimals. An approved mapping does not read such a column in a later file, unless it sets `decimal`.
- Finds the character set of a text file that is not UTF-8, such as Windows, Mac, DOS, Cyrillic or UTF-16, and names it in a warning.
- Marks a field for review if a title between the rows was lost, or if many rows have no name.
- Reads decimal commas, percentages, currency signs of about 40 countries, and Indian digit groups with a rupee sign, with the format set for each column.
- Proposes a schema from SQL, JSON Schema, a data dictionary or sample data.
- Suggests a column mapping with local rules or with a model, and converts rows with an approved mapping.
- Asks a model two times for each mapping, with the columns in another order. Each difference between the two answers is marked for review.
- Tells the model what a check of all values of a column found, such as reference designators, part numbers, or a price that is the product of two other columns.
- Adds number columns for a target such as `total_hours`, always with a review.
- Moves original cells for applications that have their own parser.
- Reads receipts, quotes and invoices, with many records in one file.
- Returns the tokens of every provider call for each model: input, cached input, cache writes, output and reasoning. `readDocument`, `proposeSchema`, `suggestMapping` and `extractRecords` return `usage` and take `onUsage`. Calls that fail count too. `sumUsage` adds results. The command line prints the numbers, and the review page shows them. `usage` of `extractRecords` now has a list, `models`, so add two of them with `sumUsage`.
- Checks the total of a receipt with the amounts around it: tax, tip, rounding, cash and change. The sums can also prove a total with a damaged label.
- Reads the picture of a receipt up to three times. A value on which the readings differ goes to review.
- Reads invoices from scans: cleans a page with a shadow, streaks, dark bands, punch holes or dot leaders before OCR, and reads each block alone again if OCR was not sure of a word in it. Labels, column names, page numbers and amounts that OCR damaged are read by their form and place, and the sums or a second look must prove them.
- Reads forms with rows of boxes, a narrow panel beside the table, headers on several lines, and pages in the wrong order. The shipped quantity counts, and not the ordered one.
- Checks sums with several taxes, tax inside the total, an earlier balance, fees, rounding and groups of items.
- Knows about 1,900 usual names of labels in English, and the usual ones of invoices in 14 other languages of Europe. For another label or column name, it asks the model for the meaning and does not show the value.
- Asks the model a second time about a value that did not pass the checks, and marks a record if the model left out items, a customer or a charge.
- Finds the vendor and the customer by the place of the names and their addresses if the headings are unknown, and by headings such as "Account holder" or "Commissioned by".
- Takes a trip charge or a fuel surcharge as the shipping if the document has no other amount for it, and the sums prove it.
- Finds a second scan of a document, also with a stamp such as COPY, and lists it as a duplicate.
- Reads years with two digits if the application gives the century and the document proves the order of the date.
- Reads steady lists in documents that have no table, as best effort.
- Has a command line and a local review page.
