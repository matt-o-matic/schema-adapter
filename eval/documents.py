"""Synthetic documents with answers written by hand. The text and the answers are separate on
purpose: no code derives one from the other. A column that is not in an answer is null.

    uv run --with pillow --with reportlab --with python-docx eval/documents.py
"""
import json
import random
from pathlib import Path

from docx import Document

from render import crumpled_photo, layout, raster, scan, write_scan_pdf, write_text_pdf

OUT = Path(__file__).parent / "documents"
LETTER = (612, 792)
ROLL = 270
ITEMS = "!cols 50L 350R 450R 562R"

DOCS = {}


def add(name, schema, form, pages, answers, **options):
    DOCS[name] = dict(schema=schema, form=form, pages=pages, answers=answers, **options)


add("receipt-scan", "receipt", "scan", [[
    "^ CORNER CAFE", "^ 214 Harbor Street", "^ Portland, OR 97204", "^ (503) 555-0142", "",
    "03/14/2026 08:41 AM >> #4471", "---",
    "2 Drip Coffee >> 7.00", "1 Blueberry Muffin >> 3.95", "1 Egg Sandwich >> 8.25", "---",
    "Subtotal >> 19.20", "Tax >> 1.54", "* TOTAL >> $20.74", "", "VISA **** 4410 >> 20.74", "^ Thank you!",
]], [{
    "data": {"vendor": "CORNER CAFE", "date": "2026-03-14", "currency": "USD", "subtotal": 19.20, "tax": 1.54, "total": 20.74},
    "lines": [["Drip Coffee", 7.00], ["Blueberry Muffin", 3.95], ["Egg Sandwich", 8.25]],
}])

add("receipt-photo", "receipt", "photo", [[
    "^ GREENLEAF GARDEN SUPPLY", "^ 88 Orchard Rd, Salem", "", "Date: 2026-04-22 >> Reg 3", "---",
    "Potting Soil 40L >> 12.99", "Hand Trowel >> 9.49", "Seed Mix Wildflower >> 6.75", "Member discount >> -2.00", "---",
    "SUBTOTAL >> 27.23", "SALES TAX 6% >> 1.63", "* TOTAL >> 28.86", "CASH >> 40.00", "CHANGE >> 11.14",
]], [{
    "data": {"vendor": "GREENLEAF GARDEN SUPPLY", "date": "2026-04-22", "subtotal": 27.23, "discount": -2.00, "tax": 1.63, "total": 28.86},
    "lines": [["Potting Soil 40L", 12.99], ["Hand Trowel", 9.49], ["Seed Mix Wildflower", 6.75]],
}])

add("receipt-tip-ambiguous-date", "receipt", "scan", [[
    "^ Trattoria Bellini", "^ 9 Mill Lane", "", "05/06/2026 19:22 >> Table 12", "---",
    "Margherita >> 14.50", "Tagliatelle >> 18.00", "Sparkling Water >> 4.50", "---",
    "Subtotal >> 37.00", "Tax >> 3.33", "Tip >> 7.40", "* Total >> 47.73",
]], [{
    # 5 June or May 6: nothing on the receipt settles it, so the date must go to review.
    "data": {"vendor": "Trattoria Bellini", "date": None, "subtotal": 37.00, "tax": 3.33, "tip": 7.40, "total": 47.73},
    "lines": [["Margherita", 14.50], ["Tagliatelle", 18.00], ["Sparkling Water", 4.50]],
}])

add("receipt-missing-total", "receipt", "scan", [[
    "^ QUICK STOP FUEL", "^ Exit 41, Route 9", "", "Date 2026-02-03 >> 14:05", "---",
    "Unleaded 11.2 gal >> 38.64", "Washer Fluid >> 5.29", "---", "Subtotal >> 43.93", "Tax >> 0.42", "", "^ (receipt torn here)",
]], [{
    "data": {"vendor": "QUICK STOP FUEL", "date": "2026-02-03", "subtotal": 43.93, "tax": 0.42, "total": None},
    "lines": [["Unleaded 11.2 gal", 38.64], ["Washer Fluid", 5.29]],
}])

add("receipt-euro", "receipt", "pdf", [[
    "^ Bäckerei Sonnenschein", "^ Lindenstr. 5, 10969 Berlin", "", "Datum: 27.01.2026 >> 07:52", "---",
    "Roggenbrot >> 4,80 €", "Butterbrezel >> 2,10 €", "Kaffee >> 3,20 €", "---",
    "Zwischensumme >> 10,10 €", "* Gesamt (Total) >> 10,10 €", "inkl. MwSt 7% >> 0,66 €",
]], [{
    "data": {"vendor": "Bäckerei Sonnenschein", "date": "2026-01-27", "currency": "EUR", "subtotal": 10.10, "tax": 0.66, "total": 10.10},
    "lines": [["Roggenbrot", 4.80], ["Butterbrezel", 2.10], ["Kaffee", 3.20]],
}])

add("two-receipts-one-page", "receipt", "pdf", [[
    "^ CITY PARKING", "Date: 2026-05-11 >> Lot B", "Parking 3h >> 9.00", "* Total >> 9.00", "", "---", "",
    "^ HILLTOP BOOKS", "Date: 2026-05-12 >> Till 1", "Road Atlas >> 24.95", "Tax >> 2.00", "* Total >> 26.95",
]], [
    {"data": {"vendor": "CITY PARKING", "date": "2026-05-11", "total": 9.00}, "lines": [["Parking 3h", 9.00]]},
    {"data": {"vendor": "HILLTOP BOOKS", "date": "2026-05-12", "tax": 2.00, "total": 26.95}, "lines": [["Road Atlas", 24.95]]},
])

add("invoice-standard", "invoice", "pdf", [[
    "# Ridgeline Tools Inc.", "410 Foundry Ave, Boise, ID 83702", "", "* INVOICE", "",
    "Invoice Number: RT-20418 || Bill To:", "Invoice Date: 02/17/2026 || Lakeside Builders LLC", "Due Date: 03/19/2026 || 77 Shore Drive",
    "PO Number: LB-5531 || Coeur d'Alene, ID 83814", "Terms: Net 30", "",
    ITEMS, "|* Description | Qty | Unit Price | Amount |", "---",
    "| Torque wrench, 1/2 in | 4 | 89.50 | 358.00 |", "| Impact socket set | 2 | 64.25 | 128.50 |", "| Shop towels, case | 10 | 11.00 | 110.00 |", "---",
    "!cols 450R 562R", "| Subtotal | 596.50 |", "| Shipping | 24.00 |", "| Sales Tax | 35.79 |", "|* Total | $656.29 |", "| Amount Paid | 200.00 |", "|* Balance Due | $456.29 |", "",
    "Please remit to: Ridgeline Tools Inc., PO Box 1180, Boise, ID 83701",
]], [{
    "data": {"invoice_number": "RT-20418", "vendor": "Ridgeline Tools Inc.", "customer": "Lakeside Builders LLC", "issue_date": "2026-02-17", "due_date": "2026-03-19",
             "po_number": "LB-5531", "payment_terms": "Net 30", "currency": "USD", "subtotal": 596.50, "shipping": 24.00, "tax": 35.79, "total": 656.29, "amount_paid": 200.00, "balance_due": 456.29},
    "lines": [["Torque wrench, 1/2 in", 4, 89.50, 358.00], ["Impact socket set", 2, 64.25, 128.50], ["Shop towels, case", 10, 11.00, 110.00]],
}])

add("invoice-customer-first", "invoice", "scan", [[
    # The customer is the largest name at the top. The vendor is only in the remit block.
    "# Northgate School District", "Accounts Payable, 1200 Union St", "", "* Invoice 88213 >> January 20, 2026", "",
    "Sold to: || Remit to:", "Northgate School District || Pemberton Paper Co.", "1200 Union St || 6 Mill Court", "Tacoma, WA 98402 || Yakima, WA 98901", "",
    "Payment due: February 19, 2026", "",
    ITEMS, "|* Item | Quantity | Price | Total |", "---",
    "| Copy paper, letter, carton | 40 | 38.20 | 1,528.00 |", "| Card stock, white, ream | 12 | 9.75 | 117.00 |", "---",
    "!cols 450R 562R", "| Subtotal | 1,645.00 |", "| Tax | 0.00 |", "|* Invoice Total | 1,645.00 |",
]], [{
    "data": {"invoice_number": "88213", "vendor": "Pemberton Paper Co.", "customer": "Northgate School District", "issue_date": "2026-01-20", "due_date": "2026-02-19",
             "subtotal": 1645.00, "tax": 0, "total": 1645.00},
    "lines": [["Copy paper, letter, carton", 40, 38.20, 1528.00], ["Card stock, white, ream", 12, 9.75, 117.00]],
}])

add("credit-note", "invoice", "pdf", [[
    "# Harbor Linen Service", "2 Dock Road, Astoria, OR", "", "* CREDIT NOTE", "",
    "Credit Note No: CN-0092 || Customer:", "Date: 2026-03-02 || Seaview Inn", "Reference Invoice: HL-7710 || 15 Bay Street", "",
    ITEMS, "|* Description | Qty | Rate | Amount |", "---", "| Bath towels returned | 30 | -2.40 | -72.00 |", "| Late delivery credit | 1 | -25.00 | -25.00 |", "---",
    "!cols 450R 562R", "| Subtotal | -97.00 |", "| Tax | -7.76 |", "|* Total Credit | -104.76 |",
]], [{
    "data": {"invoice_number": "CN-0092", "vendor": "Harbor Linen Service", "customer": "Seaview Inn", "issue_date": "2026-03-02", "subtotal": -97.00, "tax": -7.76, "total": -104.76},
    "lines": [["Bath towels returned", 30, -2.40, -72.00], ["Late delivery credit", 1, -25.00, -25.00]],
}])

add("invoice-two-pages-bad-total", "invoice", "pdf", [[
    "# Cascade Print Works", "31 Letterpress Way, Bend, OR", "", "Invoice No. CPW-3307 || Bill To", "Issued: 2026-06-01 || Juniper Theater Group", "Due: 2026-06-15 || 400 Stage Rd", "Page 1 of 2", "",
    ITEMS, "|* Description | Qty | Unit | Amount |", "---",
    "| Season brochure, 16 pp | 2500 | 0.62 | 1,550.00 |", "| Poster 24 x 36 | 80 | 7.10 | 568.00 |", "| Ticket stock, roll | 6 | 41.00 | 246.00 |", "", "Continued on next page",
], [
    "Cascade Print Works >> Invoice No. CPW-3307", "Page 2 of 2", "",
    ITEMS, "|* Description | Qty | Unit | Amount |", "---",
    "| Vinyl banner, 3 x 10 ft | 2 | 118.00 | 236.00 |", "| Rush fee | 1 | 150.00 | 150.00 |", "---",
    # 2,750.00 is right for the lines. The printed total is wrong by 10.00 and must be reported, not corrected.
    "!cols 450R 562R", "| Subtotal | 2,750.00 |", "| Shipping | 45.00 |", "|* Total | 2,805.00 |",
]], [{
    "data": {"invoice_number": "CPW-3307", "vendor": "Cascade Print Works", "customer": "Juniper Theater Group", "issue_date": "2026-06-01", "due_date": "2026-06-15", "subtotal": 2750.00, "shipping": 45.00, "total": 2805.00},
    "lines": [["Season brochure, 16 pp", 2500, 0.62, 1550.00], ["Poster 24 x 36", 80, 7.10, 568.00], ["Ticket stock, roll", 6, 41.00, 246.00], ["Vinyl banner, 3 x 10 ft", 2, 118.00, 236.00], ["Rush fee", 1, 150.00, 150.00]],
    "review": ["total"],
}])

add("three-invoices", "invoice", "scan-pdf", [[
    "# Alder Electric", "Invoice #: AE-101", "Date: 2026-01-15", "Bill to: Fern Dental", "", ITEMS, "|* Description | Hours | Rate | Amount |", "| Panel inspection | 2 | 95.00 | 190.00 |", "!cols 450R 562R", "|* Total Due | 190.00 |",
], [
    "# Alder Electric", "Invoice #: AE-102", "Date: 2026-01-16", "Bill to: Birch Bakery", "", ITEMS, "|* Description | Hours | Rate | Amount |", "| Oven circuit repair | 3.5 | 95.00 | 332.50 |", "| 30A breaker | 1 | 42.00 | 42.00 |", "!cols 450R 562R", "|* Total Due | 374.50 |",
], [
    "# Moss & Sons Plumbing", "Invoice #: 5509", "Date: 2026-01-18", "Bill to: Birch Bakery", "", ITEMS, "|* Description | Qty | Price | Amount |", "| Drain cleaning | 1 | 160.00 | 160.00 |", "!cols 450R 562R", "|* Total Due | 160.00 |",
]], [
    {"data": {"invoice_number": "AE-101", "vendor": "Alder Electric", "customer": "Fern Dental", "issue_date": "2026-01-15", "total": 190.00}, "lines": [["Panel inspection", 2, 95.00, 190.00]]},
    {"data": {"invoice_number": "AE-102", "vendor": "Alder Electric", "customer": "Birch Bakery", "issue_date": "2026-01-16", "total": 374.50}, "lines": [["Oven circuit repair", 3.5, 95.00, 332.50], ["30A breaker", 1, 42.00, 42.00]]},
    {"data": {"invoice_number": "5509", "vendor": "Moss & Sons Plumbing", "customer": "Birch Bakery", "issue_date": "2026-01-18", "total": 160.00}, "lines": [["Drain cleaning", 1, 160.00, 160.00]]},
])

QUOTE = "!cols 50L 120L 380R 470R 562R"
add("quote-multi-page", "quote", "pdf", [[
    "# Summit Office Interiors", "900 Market Plaza, Spokane, WA 99201", "", "* QUOTATION", "",
    "Quote No: Q-7741 || Prepared for:", "Quote Date: 2026-07-08 || Elmwood Clinic", "Valid Until: 2026-08-07 || 22 Park Lane", "Page 1 of 2", "",
    QUOTE, "|* SKU | Description | Qty | Unit Price | Amount |", "---",
    "| DSK-60 | Sit-stand desk, 60 in, walnut | 8 | 612.00 | 4,896.00 |", "| CHR-ERG | Ergonomic task chair | 8 | 289.00 | 2,312.00 |",
    "| | with adjustable lumbar support | | | |", "| LMP-02 | LED desk lamp | 8 | 46.50 | 372.00 |",
], [
    "Summit Office Interiors >> Quote Q-7741, Page 2 of 2", "",
    QUOTE, "|* SKU | Description | Qty | Unit Price | Amount |", "---",
    "| CAB-3D | Mobile file cabinet, 3 drawer | 4 | 198.00 | 792.00 |", "| INS-01 | Delivery and installation | 1 | 450.00 | 450.00 |", "---",
    "!cols 470R 562R", "| Subtotal | 8,822.00 |", "| Discount (5%) | -441.10 |", "| Sales tax | 754.28 |", "|* Total | 9,135.18 |",
]], [{
    "data": {"quote_number": "Q-7741", "vendor": "Summit Office Interiors", "customer": "Elmwood Clinic", "quote_date": "2026-07-08", "valid_until": "2026-08-07", "subtotal": 8822.00, "discount": -441.10, "tax": 754.28, "total": 9135.18},
    "lines": [["DSK-60", "Sit-stand desk, 60 in, walnut", 8, 612.00, 4896.00], ["CHR-ERG", "Ergonomic task chair with adjustable lumbar support", 8, 289.00, 2312.00], ["LMP-02", "LED desk lamp", 8, 46.50, 372.00],
              ["CAB-3D", "Mobile file cabinet, 3 drawer", 4, 198.00, 792.00], ["INS-01", "Delivery and installation", 1, 450.00, 450.00]],
}])

add("quote-word", "quote", "docx", [[
    "# Brightwater Pools", "Estimate for: Dana Whitlock", "Quote number: BW-218", "Date: March 9, 2026", "",
    "TABLE", ["Part", "Description", "Qty", "Price", "Total"], ["P-10", "Variable speed pump", "1", "780.00", "780.00"], ["F-22", "Sand filter, 24 in", "1", "415.00", "415.00"], ["L-05", "Labor, per hour", "6", "85.00", "510.00"], "END",
    "Subtotal: 1,705.00", "Total: 1,705.00",
]], [{
    "data": {"quote_number": "BW-218", "vendor": "Brightwater Pools", "customer": "Dana Whitlock", "quote_date": "2026-03-09", "subtotal": 1705.00, "total": 1705.00},
    "lines": [["P-10", "Variable speed pump", 1, 780.00, 780.00], ["F-22", "Sand filter, 24 in", 1, 415.00, 415.00], ["L-05", "Labor, per hour", 6, 85.00, 510.00]],
}])

T = "!cols 40L 210L 330R 430R 570R"
add("table-scan", None, "scan", [[
    "* Warehouse count, June", "", T, "|* SKU | Location | On hand | Damaged | Value |", "---",
    "| 00417 | Aisle 4 | 120 | 3 | 1,440.00 |", "| 00982 | Aisle 9 | 8 | | 96.40 |", "| 01233 | Dock | 1,050 | 12 | 5,250.00 |", "| 10077 | Aisle 4 | 64 | 0 | 830.72 |", "| 10078 | | 7 | 1 | 91.00 |",
]], {"columns": ["SKU", "Location", "On hand", "Damaged", "Value"],
     "rows": [["00417", "Aisle 4", "120", "3", "1,440.00"], ["00982", "Aisle 9", "8", None, "96.40"], ["01233", "Dock", "1,050", "12", "5,250.00"], ["10077", "Aisle 4", "64", "0", "830.72"], ["10078", None, "7", "1", "91.00"]]})

add("table-photo", None, "photo", [[
    "* Volunteer sign-up", "", "!cols 40L 230L 400L", "|* Name | Shift | Phone |", "---",
    "| Avery Jones | Morning | 555-0100 |", "| Morgan Lee | Evening | 555-0101 |", "| Riley Chen | Morning | 555-0102 |", "| Sam Ortiz | Night | 555-0103 |",
]], {"columns": ["Name", "Shift", "Phone"], "rows": [["Avery Jones", "Morning", "555-0100"], ["Morgan Lee", "Evening", "555-0101"], ["Riley Chen", "Morning", "555-0102"], ["Sam Ortiz", "Night", "555-0103"]]}, size=(500, 300))

STOCK = [[f"{1000 + i}", ["Bolt", "Nut", "Washer", "Rivet"][i % 4] + f" M{3 + i % 7}", str((i * 37) % 900 + 1), f"{(i * 13 % 90) + 0.05 * (i % 20):.2f}"] for i in range(90)]
add("table-scan-three-pages", None, "scan-pdf", [
    ["* Parts list" if p == 0 else "", "", "!cols 50L 160L 350R 500R", "|* Part | Name | Stock | Cost |", "---"] + [f"| {' | '.join(row)} |" for row in STOCK[p * 30:p * 30 + 30]] for p in range(3)
], {"columns": ["Part", "Name", "Stock", "Cost"], "rows": STOCK})


def save_docx(path, lines):
    doc, rows = Document(), None
    for line in lines:
        if line == "TABLE":
            rows = []
        elif line == "END":
            table = doc.add_table(rows=len(rows), cols=len(rows[0]))
            for r, cells in enumerate(rows):
                for c, value in enumerate(cells):
                    table.cell(r, c).text = value
            rows = None
        elif rows is not None:
            rows.append(line)
        elif line.startswith("# "):
            doc.add_heading(line[2:], 1)
        elif line:
            doc.add_paragraph(line)
    doc.save(path)


def main():
    OUT.mkdir(exist_ok=True)
    index = []
    for seed, (name, doc) in enumerate(DOCS.items()):
        rng = random.Random(seed)
        roll = doc["schema"] == "receipt"
        extension = {"pdf": "pdf", "scan-pdf": "pdf", "scan": "png", "photo": "jpg", "docx": "docx"}[doc["form"]]
        path = OUT / f"{name}.{extension}"
        if doc["form"] == "docx":
            save_docx(path, doc["pages"][0])
        else:
            size = doc.get("size", (ROLL, 0) if roll else LETTER)
            margin = 18 if roll else 50
            drawn = [layout(lines, size, margin) for lines in doc["pages"]]
            if roll:
                size = (ROLL, int(max(height for _, height in drawn)) + 20)
            pages = [ops for ops, _ in drawn]
            if doc["form"] == "pdf":
                write_text_pdf(path, pages, size, roll)
            elif doc["form"] == "scan-pdf":
                write_scan_pdf(path, pages, size, seed)
            elif doc["form"] == "scan":
                scan(raster(pages[0], size, roll), rng).save(path, optimize=True)
            else:
                crumpled_photo(raster(pages[0], size, roll, 200), rng).save(path, quality=70)
        index.append({"file": path.name, "schema": doc["schema"], "answers": doc["answers"]})
    (OUT / "answers.json").write_text(json.dumps(index, indent=1, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
