"""Generates long files with many invoices, and their answers, from one list of facts.

    uv run --with pillow --with reportlab eval/many.py            the files for development
    uv run --with pillow --with reportlab eval/many.py --held     the files that are not used for tuning
    uv run --with pillow --with reportlab eval/many.py --fresh    a second set. It found a wrong rule, so it is not held back any more
    uv run --with pillow --with reportlab eval/many.py --final    the last set, for the numbers in the README

The held files use other vendors, other layouts and other seeds.
"""
import datetime as dt
import json
import random
import sys
from pathlib import Path

from render import layout, write_scan_pdf, write_text_pdf

OUT = Path(__file__).parent / "generated"
LETTER = (612, 792)
CUSTOMERS = ["Birch Bakery", "Fern Dental", "Northgate School District", "Lakeside Builders LLC", "Juniper Theater Group", "Seaview Inn", "Elmwood Clinic", "Orchard Print Co-op", "Granite Peak Gym", "Tidewater Foods Inc."]
GOODS = ["Copy paper, letter", "Panel inspection", "Drain cleaning", "Shop towels, case", "Torque wrench, 1/2 in", "Garden hose 50 ft", "LED desk lamp", "Filter cartridge", "Safety gloves, pair", "Extension cord 25 ft",
         "Paint, eggshell white, gal", "Site visit", "Ticket stock, roll", "Bath towels", "Window film 3 x 10 ft", "Door closer, bronze", "Floor cleaner 5L", "Label rolls", "Steel shelf, 4 tier", "Toner, black"]


def money(cents, symbol=""):
    return f"{'-' if cents < 0 else ''}{symbol}{abs(cents) // 100:,}.{abs(cents) % 100:02d}"


def usd_date(d):
    return d.strftime("%m/%d/%Y")


def long_date(d):
    return f"{d:%B} {d.day}, {d.year}"


def iso(d):
    return d.isoformat()


class Vendor:
    def __init__(self, name, address, layout_name, prefix, first, dates):
        self.name, self.address, self.layout, self.prefix, self.next, self.dates = name, address, layout_name, prefix, first, dates


def dev_vendors():
    return [
        Vendor("Alder Electric", "18 Quarry Rd, Salem, OR 97301", "classic", "AE-", 1010, iso),
        Vendor("Moss & Sons Plumbing", "7 Canal St, Eugene, OR 97401", "boxes", "", 55090, long_date),
        Vendor("Ridgeline Tools Inc.", "410 Foundry Ave, Boise, ID 83702", "right", "RT-", 20418, usd_date),
        Vendor("Pemberton Paper Co.", "6 Mill Court, Yakima, WA 98901", "remit", "", 88213, long_date),
    ]


def held_vendors():
    return [
        Vendor("Quillfeather Textiles", "91 Loom Lane, Astoria, OR 97103", "letter", "QT/26/", 311, long_date),
        Vendor("Basalt Rental Group LLC", "2200 Highway 97, Bend, OR 97701", "stacked", "B", 700145, usd_date),
        Vendor("Osprey Marine Supply", "Pier 4, Newport, OR 97365", "classic", "OMS-", 4471, iso),
        Vendor("Dunlin & Hart Design", "5 Gallery Row, Portland, OR 97209", "plain", "DH", 9020, long_date),
        Vendor("Copperline HVAC Services", "14 Vent St, Medford, OR 97501", "boxes", "SV-", 30077, usd_date),
    ]


def fresh_vendors():
    return [
        Vendor("Thistledown Print Works", "77 Paper Row, Tacoma, WA 98402", "right", "TPW", 6120, long_date),
        Vendor("Granby & Oake Millwork", "3 Sawdust Alley, Bozeman, MT 59715", "letter", "GO-26-", 145, usd_date),
        Vendor("Marrow Creek Dairy LLC", "880 Pasture Rd, Tillamook, OR 97141", "remit", "MC", 51003, iso),
        Vendor("Vireo Lab Services", "12 Beaker St, Pullman, WA 99163", "stacked", "VLS/", 2208, long_date),
        Vendor("Hobnail Boots and Repair", "9 Cobbler Ct, Helena, MT 59601", "plain", "", 730418, usd_date),
        Vendor("Saltgrass Pump Company", "Dock 7, Coos Bay, OR 97420", "boxes", "SP-", 9907, iso),
    ]


def final_vendors():
    return [
        Vendor("Larkmead Piano Tuning", "40 Octave Way, Corvallis, OR 97330", "boxes", "LPT-", 1802, long_date),
        Vendor("Cinder & Flint Masonry LLC", "215 Kiln Rd, Walla Walla, WA 99362", "classic", "", 604417, usd_date),
        Vendor("Wexcombe Seed Growers", "Route 9, Moscow, ID 83843", "stacked", "WSG", 7093, iso),
        Vendor("Tarn Mountain Outfitters", "600 Summit Ave, Kalispell, MT 59901", "remit", "TM/", 33081, usd_date),
        Vendor("Pilcrow Editorial Group", "Suite 210, 8 Quill St, Salem, OR 97301", "plain", "PEG-", 512, long_date),
        Vendor("Ostrander Boiler Service", "19 Steam Ln, Yakima, WA 98902", "right", "OB", 88120, iso),
        Vendor("Fennimore Sign & Banner", "71 Easel Ct, Boise, ID 83706", "letter", "26-", 40119, long_date),
    ]


def make_invoice(rng, vendor, lines_count):
    lines = []
    for _ in range(lines_count):
        qty, price = rng.randint(1, 24), rng.randrange(150, 48000, 5)
        lines.append([rng.choice(GOODS), qty, price, qty * price])
    subtotal = sum(line[3] for line in lines)
    tax = round(subtotal * rng.choice([0, 0.06, 0.0825]))
    shipping = rng.choice([0, 0, 1250, 2400])
    issued = dt.date(2026, 1, 1) + dt.timedelta(days=rng.randrange(300))
    number = f"{vendor.prefix}{vendor.next}"
    vendor.next += rng.randint(1, 3)
    days = rng.choice([15, 30, 45])
    return dict(vendor=vendor, number=number, customer=rng.choice(CUSTOMERS), issued=issued, due=issued + dt.timedelta(days=days), days=days,
                po=f"PO-{rng.randint(1000, 9999)}" if rng.random() < 0.5 else None, lines=lines, subtotal=subtotal, tax=tax, shipping=shipping, total=subtotal + tax + shipping)


COLUMNS = {
    "classic": ("!cols 50L 360R 455R 562R", "|* Description | Qty | Unit Price | Amount |"),
    "boxes": ("!cols 50L 360R 455R 562R", "|* Item | Quantity | Rate | Total |"),
    "right": ("!cols 50L 360R 455R 562R", "|* Description | Hours/Qty | Price | Extended |"),
    "remit": ("!cols 50L 360R 455R 562R", "|* Item | Quantity | Price | Total |"),
    "letter": ("!cols 50L 95L 455R 562R", "|* Qty | Description | Each | Line Total |"),
    "stacked": ("!cols 50L 380R 465R 562R", "|* Service | Units | Unit Cost | Amount |"),
    "plain": ("!cols 50L 360R 455R 562R", "|* Details | Qty | Price | Amount |"),
}


def head(inv):
    v, date = inv["vendor"], inv["vendor"].dates
    po = inv["po"]
    if v.layout == "classic":
        return ["# " + v.name, v.address, "", "* INVOICE", f"Invoice #: {inv['number']} || Bill to: {inv['customer']}", f"Date: {date(inv['issued'])}", f"Due: {date(inv['due'])}", *([f"PO: {po}"] if po else []), ""]
    if v.layout == "boxes":
        return ["# " + v.name, v.address, "", "!cols 50L 200L 330L 460L", "|* Invoice No. | Invoice Date | Due Date | PO Number |", f"| {inv['number']} | {date(inv['issued'])} | {date(inv['due'])} | {po or ''} |", "", "Bill To", inv["customer"], ""]
    if v.layout == "right":
        return ["# " + v.name, v.address, "", "* INVOICE", f"Bill To: || Invoice Number: {inv['number']}", f"{inv['customer']} || Invoice Date: {date(inv['issued'])}", f" || Due Date: {date(inv['due'])}", f" || Terms: Net {inv['days']}", *([f" || PO Number: {po}"] if po else []), ""]
    if v.layout == "remit":
        return [f"* {inv['customer']}", "Accounts Payable", f"Invoice {inv['number']} >> {date(inv['issued'])}", "", "Sold to: || Remit to:", f"{inv['customer']} || {v.name}", f" || {v.address}", f"Payment due: {date(inv['due'])}", ""]
    if v.layout == "letter":
        return ["^ " + v.name.upper(), "^ " + v.address, "", f"{date(inv['issued'])} >> Invoice no. {inv['number']}", f"To: {inv['customer']}", *([f"Your order: {po}"] if po else []), f"Payable by {date(inv['due'])}", ""]
    if v.layout == "stacked":
        return ["* INVOICE", "# " + v.name, v.address, "Customer", inv["customer"], "", f"Invoice ID: {inv['number']}", f"Issue date: {date(inv['issued'])}", f"Payment due by: {date(inv['due'])}", *([f"Purchase order: {po}"] if po else []), ""]
    return [f"* {v.name} >> INVOICE {inv['number']}", f"{v.address} >> {date(inv['issued'])}", "", "Invoiced to:", inv["customer"], f"Due on {date(inv['due'])}", *([f"P.O. {po}"] if po else []), ""]


def rows(inv, lines):
    cols, header = COLUMNS[inv["vendor"].layout]
    out = [cols, header, "---"]
    for name, qty, price, amount in lines:
        out.append(f"| {qty} | {name} | {money(price)} | {money(amount)} |" if inv["vendor"].layout == "letter" else f"| {name} | {qty} | {money(price)} | {money(amount)} |")
    return out


def totals(inv):
    label = {"classic": "Total Due", "boxes": "Total", "right": "Invoice Total", "remit": "Invoice Total", "letter": "TOTAL", "stacked": "Amount due", "plain": "Total"}[inv["vendor"].layout]
    out = ["", f" >> Subtotal     {money(inv['subtotal'])}"]
    if inv["shipping"]:
        out.append(f" >> Shipping     {money(inv['shipping'])}")
    if inv["tax"]:
        out.append(f" >> Sales Tax     {money(inv['tax'])}")
    return out + [f"*  >> {label}     {money(inv['total'], '$')}"]


def pages_of(inv, count):
    """Splits the lines over the pages. The header repeats in short form."""
    if count == 1:
        return [head(inv) + rows(inv, inv["lines"]) + totals(inv)]
    size = -(-len(inv["lines"]) // count)
    out = []
    for index in range(count):
        part = inv["lines"][index * size:(index + 1) * size]
        first = head(inv) if index == 0 else [f"{inv['vendor'].name} >> Invoice {inv['number']}", ""]
        page = first + [f"Page {index + 1} of {count}"] + rows(inv, part)
        out.append(page + (totals(inv) if index == count - 1 else ["", "Continued on next page"]))
    return out


TERMS = ["* Terms and Conditions", "", *[f"{n}. Goods stay the property of the seller until payment is complete. Claims must arrive in writing" if n % 2 else f"{n}. A late charge can apply to overdue accounts. The law of the State of Oregon applies to every sale" for n in range(1, 16)]]


def build(name, seed, invoices, pages, scan, held, extras=True):
    rng = random.Random(seed)
    vendors = {False: dev_vendors, True: held_vendors, "fresh": fresh_vendors, "final": final_vendors}[held]()
    special = {"blank": 0, "terms": 0, "duplicate": 0}
    if extras and invoices < pages:
        room = pages - invoices
        special = {"blank": min(3, room // 6), "terms": min(3, room // 6), "duplicate": 1 if room > 5 else 0}
    left = pages - sum(special.values())
    counts = [left // invoices + (1 if index < left % invoices else 0) for index in range(invoices)]
    if invoices > 4 and left > invoices:  # uneven sizes
        for _ in range(invoices):
            a, b = rng.sample(range(invoices), 2)
            if counts[a] > 1:
                counts[a] -= 1
                counts[b] += 1
    blocks = []
    vendor = rng.choice(vendors)
    for count in counts:
        if rng.random() < 0.45:
            vendor = rng.choice(vendors)
        inv = make_invoice(rng, vendor, rng.randint(1, 6) if count == 1 else count * rng.randint(4, 9))
        blocks.append([dict(kind="record", inv=inv, n=n + 1, of=count, ops=page) for n, page in enumerate(pages_of(inv, count))])
    singles = [block for block in blocks if len(block) == 1]
    if special["duplicate"]:
        source = rng.choice(singles or blocks[:1])
        if len(source) == 1:
            blocks.insert(rng.randrange(blocks.index(source) + 1, len(blocks) + 1), [dict(source[0], kind="duplicate")])
        else:
            special["blank"] += 1
    for kind in ("blank", "terms"):
        for _ in range(special[kind]):
            blocks.insert(rng.randrange(1, len(blocks) + 1), [dict(kind=kind, ops=[] if kind == "blank" else TERMS)])
    flat = [page for block in blocks for page in block]
    marked = set()
    if extras:
        twos = [block for block in blocks if len(block) in (2, 3) and block[0]["kind"] == "record"]
        if twos:  # one invoice has its last two pages in the wrong order
            block = rng.choice(twos)
            at = flat.index(block[-2])
            flat[at], flat[at + 1] = flat[at + 1], flat[at]
            marked.add(block[0]["inv"]["number"])
            twos.remove(block)
        if twos and pages >= 20:  # one invoice has a page that is not in the file
            block = rng.choice(twos)
            flat.remove(block[0])
            flat.append(dict(kind="blank", ops=[]))
            marked.add(block[0]["inv"]["number"])
    assert len(flat) == pages, (name, len(flat))
    answers, roles, seen = [], [], {}
    for index, page in enumerate(flat, 1):
        roles.append(page["kind"])
        if page["kind"] != "record":
            continue
        inv = page["inv"]
        if inv["number"] in seen:
            seen[inv["number"]]["pages"].append(index)
            continue
        answer = {
            "pages": [index], "marked": inv["number"] in marked,
            "data": {"invoice_number": inv["number"], "vendor": inv["vendor"].name, "customer": inv["customer"], "issue_date": iso(inv["issued"]), "due_date": iso(inv["due"]), "po_number": None if inv["vendor"].layout == "remit" else inv["po"],  # that layout does not print it
                     
                     "payment_terms": f"Net {inv['days']}" if inv["vendor"].layout == "right" else None, "currency": "USD", "subtotal": inv["subtotal"] / 100, "tax": inv["tax"] / 100 or None, "shipping": inv["shipping"] / 100 or None, "total": inv["total"] / 100},
            "lines": [[line[0], line[1], line[2] / 100, line[3] / 100] for line in inv["lines"]],
        }
        seen[inv["number"]] = answer
        answers.append(answer)
    ops = [layout(page["ops"], LETTER, 50)[0] for page in flat]
    path = OUT / f"{name}.pdf"
    (write_scan_pdf(path, ops, LETTER, seed) if scan else write_text_pdf(path, ops, LETTER))
    (OUT / f"{name}.json").write_text(json.dumps({"roles": roles, "answers": answers}))
    print(name, len(flat), "pages", len(answers), "invoices", path.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    kind, base = next(((name, seed) for name, seed in (("held", 900), ("fresh", 2600), ("final", 7400)) if f"--{name}" in sys.argv), (None, 0))
    if kind:
        for scan in (False, True):
            form = "scan" if scan else "text"
            for count, seed in ((2, 1), (37, 2), (100, 3)):
                build(f"{kind}-{count}-{form}", base + seed + 50 * scan, count, 100, scan, True if kind == "held" else kind)
    else:
        for scan in (False, True):
            form = "scan" if scan else "text"
            for count, seed in ((2, 11), (4, 12), (10, 13)):
                build(f"dev-{count}-{form}", seed + 50 * scan, count, 10, scan, False)
        build("dev-mix-text", 21, 11, 24, False, False)
        build("dev-mix-scan", 22, 11, 24, True, False)
