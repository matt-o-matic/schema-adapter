# Changelog

This project follows [semantic versioning](https://semver.org). Before 1.0, a minor version can change the API.

## 0.1.0 (not released)

The first version.

- Reads tables from XLSX, XLSM, CSV, TSV, JSON, DOCX, PPTX, HTML, Markdown and PDF, and with a model from images and scanned PDFs.
- Reads PDF tables with and without drawn lines: tight columns, wrapped and merged cells, lists side by side, several items in one box, and section titles, which become a column.
- Reads sheets with a letterhead, titles between the rows, lists that go on in the next row, and two tables one below the other.
- Reads decimal commas, percentages and currency signs, with the format set for each column.
- Proposes a schema from SQL, JSON Schema, a data dictionary or sample data.
- Suggests a column mapping with local rules or with a model, and converts rows with an approved mapping.
- Adds number columns for a target such as `total_hours`, always with a review.
- Moves original cells for applications that have their own parser.
- Reads receipts, quotes and invoices, with many records in one file.
- Checks the total of a receipt with the amounts around it: tax, tip, rounding, cash and change.
- Reads steady lists in documents that have no table, as best effort.
- Has a command line and a local review page.
