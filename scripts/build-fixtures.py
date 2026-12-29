"""Generates the synthetic sample and test files.

Needs Python 3.10+ with openpyxl, python-docx, reportlab and Pillow:
    python scripts/build-fixtures.py samples test/fixtures
"""
import csv
import datetime
import json
import sys
from pathlib import Path

from docx import Document
from openpyxl import Workbook
from openpyxl.styles import PatternFill
from PIL import Image, ImageDraw, ImageFont
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.pdfgen import canvas
from reportlab.platypus import LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle

samples = Path(sys.argv[1])
fixtures = Path(sys.argv[2])
samples.mkdir(parents=True, exist_ok=True)
fixtures.mkdir(parents=True, exist_ok=True)


def word_table(rows, cols):
    doc = Document()
    table = doc.add_table(rows=rows, cols=cols)
    table.style = "Table Grid"
    return doc, table


def fill(table, grid):
    for r, row in enumerate(grid):
        for c, value in enumerate(row):
            if value is not None:
                table.cell(r, c).text = value


def members():
    wb = Workbook()
    ws = wb.active
    ws.title = "Members"
    ws["A1"] = "Q3 Member Export"
    ws.merge_cells("A1:G1")
    for c, h in enumerate(["Region", "Member ID", "Full Name", "Join Date", "Status", "Balance", "Balance"], 1):
        ws.cell(row=3, column=c, value=h)
    rows = [
        ("East", "00123", "Smith, John", datetime.date(1984, 3, 7), "Y", 1200.5, 1100.0),
        (None, "00456", "Dr. Mary Ann O'Neil Jr.", datetime.date(1990, 12, 1), "yes", 99.0, 80.0),
        ("West", "10789", "Cher", datetime.date(2001, 1, 2), "N", 0, 25.0),
        ("West", "20111", "Pieter van der Berg", "13/45/2003", "no", 310.25, 300.0),
    ]
    for r, row in enumerate(rows, 4):
        for c, value in enumerate(row, 1):
            ws.cell(row=r, column=c, value=value)
        ws.cell(row=r, column=2).number_format = "@"
        ws.cell(row=r, column=4).number_format = "mm/dd/yyyy"
        ws.cell(row=r, column=6).number_format = '"$"#,##0.00'
        ws.cell(row=r, column=7).number_format = '"$"#,##0.00'
    ws.merge_cells("A4:A5")
    wb.create_sheet("Notes")["A1"] = "Balances exclude refunds"
    wb.save(samples / "members.xlsx")


def styled_blanks():
    wb = Workbook()
    ws = wb.active
    ws.title = "Orders"
    ws.append(["Order ID", "Coupon", "Qty", "Total"])
    shade = PatternFill("solid", fgColor="FFFF00")
    ws.append(["A1", None, 3, 30])
    ws["B2"].fill = shade
    ws.append(["A2", "SAVE5", 4, 35])
    wb.save(fixtures / "styled-blanks.xlsx")


def word_files():
    doc = Document()
    doc.add_heading("Sales by region", 1)
    t = doc.add_table(rows=5, cols=4)
    t.style = "Table Grid"
    t.cell(0, 0).merge(t.cell(1, 0)).text = "Region"
    t.cell(0, 1).merge(t.cell(1, 1)).text = "Product"
    t.cell(0, 2).merge(t.cell(0, 3)).text = "Q1"
    t.cell(1, 2).text = "Units"
    t.cell(1, 3).text = "Revenue"
    t.cell(2, 0).merge(t.cell(3, 0)).text = "East"
    t.cell(2, 1).text = "Widget A|B"
    t.cell(2, 2).text = "10"
    t.cell(2, 3).text = "1,000"
    c = t.cell(3, 1)
    c.text = "Gadget"
    c.add_paragraph("second line of the cell")
    t.cell(3, 2).text = "20"
    t.cell(3, 3).text = "2,000"
    t.cell(4, 0).text = "West"
    t.cell(4, 1).text = "Widget"
    t.cell(4, 3).text = "3,000"
    doc.save(samples / "sales.docx")

    doc, t = word_table(3, 3)
    fill(t, [["Product", "Units", "Revenue"], ["Widget", "10", "1,000"], ["Gadget", "20", "2,000"]])
    doc.save(fixtures / "plain.docx")

    doc, t = word_table(4, 5)
    t.cell(0, 1).merge(t.cell(0, 2)).text = "Q1"
    t.cell(0, 3).merge(t.cell(0, 4)).text = "Q2"
    fill(t, [["Product", None, None, None, None], [None, "Units", "Revenue", "Units", "Revenue"],
             ["Widget", "10", "1,000", "15", "1,500"], ["Gadget", "20", "2,000", "25", "2,500"]])
    doc.save(samples / "quarters.docx")

    doc, t = word_table(4, 3)
    t.cell(1, 0).merge(t.cell(2, 0)).text = "East"
    fill(t, [["Region", "Product", "Revenue"], [None, "Widget", "1,000"], [None, "Gadget", "2,000"], ["West", "Widget", "3,000"]])
    doc.save(samples / "region.docx")


def invoices():
    style = getSampleStyleSheet()["BodyText"]
    data = [["Invoice", "Customer", "Q1", "", "Notes"], ["", "", "Units", "Revenue", ""]]
    for i in range(1, 71):
        customer = Paragraph("Smith, John and Associates Holdings International LLC" if i % 7 == 0 else f"Customer {i}", style)
        data.append([f"INV-{i:04d}", customer, "" if i % 5 == 0 else str(i * 3), f"{i * 100:,}", "Late" if i % 3 == 0 else ""])
    table = LongTable(data, repeatRows=2, colWidths=[70, 150, 60, 70, 100])
    table.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.5, colors.black), ("SPAN", (2, 0), (3, 0)), ("SPAN", (0, 0), (0, 1)),
                               ("SPAN", (1, 0), (1, 1)), ("SPAN", (4, 0), (4, 1))]))
    SimpleDocTemplate(str(samples / "invoices.pdf"), pagesize=letter).build([table])


def statement():
    c = canvas.Canvas(str(samples / "statement.pdf"), pagesize=letter)
    c.setFont("Helvetica-Bold", 14)
    c.drawString(72, 730, "Northwind Credit Union")
    c.setFont("Helvetica", 10)
    c.drawString(72, 712, "Statement for account ending 4417. This statement covers the period shown below.")
    columns = [(72, "Date"), (140, "Description")]
    y = 680
    c.setFont("Helvetica-Bold", 10)
    for x, label in columns:
        c.drawString(x, y, label)
    for x, label in [(400, "Debit"), (470, "Credit"), (540, "Balance")]:
        c.drawRightString(x, y, label)
    c.setFont("Helvetica", 10)
    rows = [
        ("03/02/2026", "Opening balance", "", "", "4,210.55"),
        ("03/04/2026", "Payroll deposit", "", "2,850.00", "7,060.55"),
        ("03/06/2026", "City water utility", "84.12", "", "6,976.43"),
        ("03/09/2026", "Grocery market", "212.48", "", "6,763.95"),
        ("03/15/2026", "Transfer to savings", "500.00", "", "6,263.95"),
        ("03/18/2026", "Refund from outfitter", "", "45.00", "6,308.95"),
        ("03/25/2026", "Rent", "1,650.00", "", "4,658.95"),
    ]
    for row in rows:
        y -= 18
        c.drawString(72, y, row[0])
        c.drawString(140, y, row[1])
        for x, value in zip((400, 470, 540), row[2:]):
            if value:
                c.drawRightString(x, y, value)
    c.drawString(72, y - 40, "Questions about this statement? Call the number on the back of your card.")
    c.save()


def prose_pdfs():
    style = getSampleStyleSheet()["BodyText"]
    text = ("The committee met on Tuesday and reviewed the proposed changes to the membership rules. "
            "Several people raised concerns about the timeline, and the chair agreed to circulate a revised draft. ") * 8
    SimpleDocTemplate(str(fixtures / "prose.pdf"), pagesize=letter).build([Paragraph(text, style), Spacer(1, 12), Paragraph(text, style)])

    c = canvas.Canvas(str(fixtures / "two-columns.pdf"), pagesize=letter)
    c.setFont("Helvetica", 10)
    left = ["The first column of this article runs down the page.", "It carries a full sentence of ordinary prose here.",
            "Readers follow it to the bottom before moving over.", "Nothing in this layout is a table of any kind at all.",
            "The lines are long and hold no aligned numeric data.", "A table detector should leave this page as plain text."]
    right = ["The second column continues the same long article.", "It also carries full sentences of ordinary prose.",
             "Line lengths are similar to the first column here.", "That makes the gutter look like a column boundary.",
             "The cell text is too long to be tabular data though.", "So the page should stay as ordinary reading text."]
    y = 700
    for a, b in zip(left, right):
        c.drawString(50, y, a)
        c.drawString(320, y, b)
        y -= 14
    c.save()


def scanned():
    image = Image.new("RGB", (1400, 500), "white")
    draw = ImageDraw.Draw(image)
    try:
        font = ImageFont.truetype("arial.ttf", 44)
    except OSError:
        font = ImageFont.load_default()
    for i, line in enumerate(["Scanned attendance sheet", "Avery Jones present", "Morgan Lee absent"]):
        draw.text((60, 60 + i * 120), line, fill="black", font=font)
    path = fixtures / "scanned-page.png"
    image.save(path)
    c = canvas.Canvas(str(fixtures / "scanned.pdf"), pagesize=letter)
    c.drawImage(str(path), 36, 400, width=540, height=193)
    c.save()


def delimited():
    rows = [["Order ID", "Customer", "Order Date", "Qty", "Unit Price", "Paid"],
            ["1001", "Avery Jones", "2026-03-01", "3", "$12.50", "yes"],
            ["1002", "Morgan Lee", "2026-03-02", "1", "$1,200.00", "no"],
            ["1003", "Riley Chen", "2026-13-40", "two", "$8.00", "yes"],
            ["1004", "Sam Ortiz", "2026-03-05", "7", "", "maybe"]]
    with open(samples / "orders.csv", "w", newline="", encoding="utf-8") as handle:
        csv.writer(handle).writerows(rows)
    with open(samples / "orders-semicolon.csv", "w", newline="", encoding="cp1252") as handle:
        csv.writer(handle, delimiter=";").writerows([["Order ID", "Customer"], ["1", "Renée Müller"], ["2", "José Peña"]])
    with open(samples / "cryptic-headers.csv", "w", newline="", encoding="utf-8") as handle:
        csv.writer(handle).writerows([
            ["Acct#", "Cust Nm", "Rgn", "Bal Due", "Mbr Since", "Stat", "Tel"],
            ["00417", "Jones, Avery", "E", "$120.50", "25/12/2021", "Y", "555-0100"],
            ["00982", "Morgan Lee", "W", "$1,040.00", "03/02/2020", "N", "555-0101"],
            ["01233", "Riley Chen", "E", "$0.00", "14/07/2019", "Y", "555-0102"],
        ])
    contacts = {"contacts": [
        {"id": 1, "person": {"name": "Avery Jones", "email": "AVERY@EXAMPLE.COM"}, "active": True},
        {"id": 2, "person": {"name": "Morgan Lee", "email": "morgan@example.com"}, "active": False},
    ]}
    (samples / "contacts.json").write_text(json.dumps(contacts, indent=2), encoding="utf-8")


members()
styled_blanks()
word_files()
invoices()
statement()
prose_pdfs()
scanned()
delimited()
print("built")

one_row = [["Name", "City", "Code"]] + [[f"Person {i}", "Akron", f"{100 + i}"] for i in range(35)]
SimpleDocTemplate(str(fixtures / "one-row-last-page.pdf"), pagesize=letter, invariant=1).build([LongTable(one_row, repeatRows=1)])
