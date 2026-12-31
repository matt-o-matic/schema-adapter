"""Generates long files with many invoices, and their answers, from one list of facts.

    uv run --with pillow --with reportlab eval/many.py            the files for development
    uv run --with pillow --with reportlab eval/many.py --held     the files that are not used for tuning
    uv run --with pillow --with reportlab eval/many.py --fresh    a second set. It found a wrong rule, so it is not held back any more
    uv run --with pillow --with reportlab eval/many.py --final    the first published test in the README
    uv run --with pillow --with reportlab eval/many.py --same     new vendors, customers and goods in the seven designs of --final
    uv run --with pillow --with reportlab eval/many.py --unseen   seven new designs, with their own vendors, customers and goods

The held files use other vendors, other layouts and other seeds.
Another AI model wrote --same and --unseen, with this file as the measure for the difficulty. The README has the first run on them.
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

# The facts of the two new sets, --same and --unseen.
SAME_CUSTOMERS = ["Oatbrook Guest House", "Driftspoke Hotel", "Lavender Ridge Deli", "Lakebutton Inn", "Saltroot Brewing Co.", "Fernpike Retreat", "Brindlegrain Bakery", "Woolberry Events LLC",
                  "Cressfield Coffee Bar", "Rushcombe Bistro"]
SAME_GOODS = ["Steel mixing bowl", "Linen napkins, dozen", "Cereal bowls, set of 4", "Coffee mugs, white", "Cutting board, maple", "Pastry brush", "Oven mitts, pair", "Dinner forks, box", "Glass pitcher, 2 qt",
              "Serving tongs", "Wire whisk, 12 in", "Baking sheet", "Paper cups, case", "Serving platter", "Tea strainer", "Measuring spoons", "Kitchen scale", "Wooden salad servers", "Tablecloth, 60 x 90 in",
              "Water glasses, set of 6"]
UNSEEN_CUSTOMERS = ["Ivywheel Books", "Caraway Arch Inn", "Flaxgate Medical Group", "Dewpoint Row Fitness", "Hillrook Design LLC", "Firbend Arts Center", "Trellis Pond Library", "Acorn Cask Foods", "Ironwing Cafe",
                    "Longneedle Millworks"]
UNSEEN_GOODS = ["Shipping cartons, small", "Bubble wrap, 50 ft", "Packing tape, clear", "Folding cart", "Clipboard, legal size", "Shop broom, 18 in", "Rubber floor mat", "Storage bin with lid", "Brass padlock",
                "Dust masks, box", "Safety glasses", "Cotton twine, spool", "Packing paper, bundle", "Utility knife", "Blade refills, pack of 10", "Canvas tool bag", "Wall hooks, pair", "Magnetic parts tray",
                "Cable ties, 8 in", "Tape dispenser"]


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


def same_vendors(offset):
    return [
        Vendor("Mintspool Provisions", "8 Sagebutton Ct, Eugene, OR 97401", "boxes", "MP", 6023 + offset, iso),
        Vendor("Dovewick Market Supply", "101 Cornbrook Row, Austin, TX 78701", "classic", "DM-", 48175 + offset, long_date),
        Vendor("Northglen Table Goods", "34 Thistlebraid St, Bend, OR 97701", "stacked", "NT/", 7320 + offset, usd_date),
        Vendor("Mariglen Wholesale LLC", "71 Silverpith Ln, Topeka, KS 66603", "remit", "MW-", 31512 + offset, iso),
        Vendor("Figwood & Larch", "801 Junewell Dr, Mesa, AZ 85201", "plain", "FL", 54219 + offset, usd_date),
        Vendor("Brookspice Trading", "6 Amberhollow Way, Concord, NH 03301", "right", "", 601582 + offset, long_date),
        Vendor("Cloverhull Kitchenware", "542 Willowtide Pl, Spokane, WA 99201", "letter", "CK-", 2918 + offset, usd_date),
    ]


def unseen_vendors(offset):
    return [
        Vendor("Frostvale Supply Co.", "73 Mossfern Dr, Spokane, WA 99201", "crossbar", "FS-", 18426 + offset, usd_date),
        Vendor("Plover Bend Trading", "182 Brookglass Ct, Eugene, OR 97401", "center", "PB", 73141 + offset, long_date),
        Vendor("Suncrest Dock Goods", "49 Glintwater Rd, Duluth, MN 55802", "ledger", "", 540873 + offset, iso),
        Vendor("Harborwick Warehouse LLC", "1620 Gullbend St, Erie, PA 16501", "open", "HW/", 4508 + offset, long_date),
        Vendor("Timbercoil Wholesale", "22 Wrenbank Pl, Salem, OR 97301", "paired", "TC-", 9615 + offset, iso),
        Vendor("Copperjay Distributors", "38 Sparrowmint Way, Helena, MT 59601", "band", "CJ", 35011 + offset, usd_date),
        Vendor("Stonebriar & Finch", "782 Meadowquill Ave, Ames, IA 50010", "split", "SF-", 2601 + offset, long_date),
    ]


def make_invoice(rng, vendor, lines_count, customers, goods):
    lines = []
    for _ in range(lines_count):
        qty, price = rng.randint(1, 24), rng.randrange(150, 48000, 5)
        lines.append([rng.choice(goods), qty, price, qty * price])
    subtotal = sum(line[3] for line in lines)
    tax = round(subtotal * rng.choice([0, 0.06, 0.0825]))
    shipping = rng.choice([0, 0, 1250, 2400])
    issued = dt.date(2026, 1, 1) + dt.timedelta(days=rng.randrange(300))
    number = f"{vendor.prefix}{vendor.next}"
    vendor.next += rng.randint(1, 3)
    days = rng.choice([15, 30, 45])
    return dict(vendor=vendor, number=number, customer=rng.choice(customers), issued=issued, due=issued + dt.timedelta(days=days), days=days,
                po=f"PO-{rng.randint(1000, 9999)}" if rng.random() < 0.5 else None, lines=lines, subtotal=subtotal, tax=tax, shipping=shipping, total=subtotal + tax + shipping)


COLUMNS = {
    "classic": ("!cols 50L 360R 455R 562R", "|* Description | Qty | Unit Price | Amount |"),
    "boxes": ("!cols 50L 360R 455R 562R", "|* Item | Quantity | Rate | Total |"),
    "right": ("!cols 50L 360R 455R 562R", "|* Description | Hours/Qty | Price | Extended |"),
    "remit": ("!cols 50L 360R 455R 562R", "|* Item | Quantity | Price | Total |"),
    "letter": ("!cols 50L 95L 455R 562R", "|* Qty | Description | Each | Line Total |"),
    "stacked": ("!cols 50L 380R 465R 562R", "|* Service | Units | Unit Cost | Amount |"),
    "plain": ("!cols 50L 360R 455R 562R", "|* Details | Qty | Price | Amount |"),
    # The designs of the set --unseen.
    "crossbar": ("!cols 50L 326R 447R 562R", "|* Product | Quantity | Unit price | Line total |"),
    "center": ("!cols 50L 358R 460R 562R", "|* Item description | Qty. | Cost each | Amount |"),
    "ledger": ("!cols 83R 108L 447R 562R", "|* Units | Item | Price per unit | Total |"),
    "open": ("!cols 50L 312R 436R 562R", "|* Description | Qty | Price each | Extension |"),
    "paired": ("!cols 50L 345R 435R 562R", "|* Merchandise | Unit Price | Qty | Amount |"),
    "band": ("!cols 50L 337R 455R 562R", "|* Item | Qty. | Each | Line Amount |"),
    "split": ("!cols 50L 370R 458R 562R", "|* Product Description | Units | Price | Total Price |"),
}


def head(inv):
    v, date = inv["vendor"], inv["vendor"].dates
    po = inv["po"]
    if v.layout in UNSEEN_TOTALS:
        return unseen_head(inv)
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


def unseen_head(inv):
    v, number, client, po = inv["vendor"], inv["number"], inv["customer"], inv["po"]
    issued, due = v.dates(inv["issued"]), v.dates(inv["due"])
    if v.layout == "crossbar":
        return [f"* INVOICE NO. {number} >> Invoice date: {issued}", "---",
                "# " + v.name, v.address, "", "* Bill to", f"{client} >> Due date: {due}",
                *([f" >> PO no. {po}"] if po else []), ""]
    if v.layout == "center":
        return [f"^ INVOICE {number}", "---", "", f"* {v.name} >> Billed to", f"{v.address} >> {client}",
                "", f"Date issued: {issued}", f"Please pay by: {due}", ""]
    if v.layout == "ledger":
        return ["# " + v.name, v.address, "", f"* Invoice # {number} || Sold to",
                f"Date: {issued} || {client}", f"Due on: {due}",
                *([f" || Customer PO: {po}"] if po else []), ""]
    if v.layout == "open":
        return ["* Bill To || From", f"{client} || {v.name}", f" || {v.address}", "",
                f"* Invoice Number: {number}", f"Invoice Date: {issued} >> Payment Due: {due}",
                *([f"Order Number: {po}"] if po else []), ""]
    if v.layout == "paired":
        return [f"* {v.name} >> SALES INVOICE", v.address, "", f"Customer: {client}",
                *([f"Purchase order: {po}"] if po else []), "",
                "!cols 50L 194L 340L 482L", "|* Invoice No. | Date | Terms | Due Date |",
                f"| {number} | {issued} | Net {inv['days']} | {due} |", ""]
    if v.layout == "band":
        return ["# Sales Invoice", f"Invoice ID: {number} >> Date of issue: {issued}",
                "", f"* {v.name}", v.address, "", f"Invoice to: {client} || Due: {due}",
                *([f" || PO #: {po}"] if po else []), ""]
    return [f"* {v.name} >> Date: {issued}", f"{v.address} >> Due by: {due}", "",
            f"^ Invoice No. {number}", "", "* Billed to", client, *([f"Your PO: {po}"] if po else []), ""]


def short_head(inv):
    """The head of the second page and the later ones."""
    v, n = inv["vendor"], inv["number"]
    if v.layout not in UNSEEN_TOTALS:
        return [f"{v.name} >> Invoice {n}", ""]
    return [{
        "crossbar": f"* INVOICE NO. {n} >> {v.name}",
        "center": f"^ INVOICE {n}",
        "ledger": f"* {v.name} || Invoice # {n}",
        "open": f"Invoice Number: {n} || {v.name}",
        "paired": f"{v.name} >> Invoice No. {n}",
        "band": f"* Invoice ID: {n} >> {v.name}",
        "split": f"^ {v.name}     Invoice No. {n}",
    }[v.layout], *([f"^ {v.name}"] if v.layout == "center" else []), ""]


def rows(inv, lines):
    style = inv["vendor"].layout
    cols, header = COLUMNS[style]
    out = [cols, header, "---"]
    for name, qty, price, amount in lines:
        if style in ("letter", "ledger"):
            out.append(f"| {qty} | {name} | {money(price)} | {money(amount)} |")
        elif style == "paired":
            out.append(f"| {name} | {money(price)} | {qty} | {money(amount)} |")
        else:
            out.append(f"| {name} | {qty} | {money(price)} | {money(amount)} |")
    return out


UNSEEN_TOTALS = {
    "crossbar": (411, "Subtotal", "Shipping", "Sales tax", "Total due"),
    "center": (396, "Item total", "Shipping", "Tax", "Invoice total"),
    "ledger": (389, "Subtotal", "Freight", "Sales Tax", "TOTAL"),
    "open": (404, "Sub-total", "Shipping", "Tax", "Amount Due"),
    "paired": (379, "Merchandise total", "Shipping", "Sales Tax", "Total Due"),
    "band": (417, "Subtotal", "Freight", "Sales tax", "Total"),
    "split": (401, "Subtotal", "Shipping", "Tax", "Total amount"),
}


def totals(inv):
    if inv["vendor"].layout in UNSEEN_TOTALS:
        return unseen_totals(inv)
    label = {"classic": "Total Due", "boxes": "Total", "right": "Invoice Total", "remit": "Invoice Total", "letter": "TOTAL", "stacked": "Amount due", "plain": "Total"}[inv["vendor"].layout]
    out = ["", f" >> Subtotal     {money(inv['subtotal'])}"]
    if inv["shipping"]:
        out.append(f" >> Shipping     {money(inv['shipping'])}")
    if inv["tax"]:
        out.append(f" >> Sales Tax     {money(inv['tax'])}")
    return out + [f"*  >> {label}     {money(inv['total'], '$')}"]


def unseen_totals(inv):
    x, sub, ship, tax, total = UNSEEN_TOTALS[inv["vendor"].layout]
    out = ["", f"!cols {x}L 562R", f"| {sub} | {money(inv['subtotal'])} |"]
    if inv["shipping"]:
        out.append(f"| {ship} | {money(inv['shipping'])} |")
    if inv["tax"]:
        out.append(f"| {tax} | {money(inv['tax'])} |")
    return out + [f"|* {total} | {money(inv['total'], '$')} |"]


def pages_of(inv, count):
    """Splits the lines over the pages. The header repeats in short form."""
    if count == 1:
        return [head(inv) + rows(inv, inv["lines"]) + totals(inv)]
    size = -(-len(inv["lines"]) // count)
    out = []
    for index in range(count):
        part = inv["lines"][index * size:(index + 1) * size]
        first = head(inv) if index == 0 else short_head(inv)
        page = first + [f"Page {index + 1} of {count}"] + rows(inv, part)
        out.append(page + (totals(inv) if index == count - 1 else ["", "Continued on next page"]))
    return out


TERMS = ["* Terms and Conditions", "", *[f"{n}. Goods stay the property of the seller until payment is complete. Claims must arrive in writing" if n % 2 else f"{n}. A late charge can apply to overdue accounts. The law of the State of Oregon applies to every sale" for n in range(1, 16)]]


def build(name, seed, invoices, pages, scan, vendors, customers=CUSTOMERS, goods=GOODS, extras=True):
    rng = random.Random(seed)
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
        inv = make_invoice(rng, vendor, rng.randint(1, 6) if count == 1 else count * rng.randint(4, 9), customers, goods)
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
            "data": {"invoice_number": inv["number"], "vendor": inv["vendor"].name, "customer": inv["customer"], "issue_date": iso(inv["issued"]), "due_date": iso(inv["due"]), "po_number": None if inv["vendor"].layout in ("remit", "center") else inv["po"],  # these layouts do not print it
                     
                     "payment_terms": f"Net {inv['days']}" if inv["vendor"].layout in ("right", "paired") else None, "currency": "USD", "subtotal": inv["subtotal"] / 100, "tax": inv["tax"] / 100 or None, "shipping": inv["shipping"] / 100 or None, "total": inv["total"] / 100},
            "lines": [[line[0], line[1], line[2] / 100, line[3] / 100] for line in inv["lines"]],
        }
        seen[inv["number"]] = answer
        answers.append(answer)
    ops = [layout(page["ops"], LETTER, 50)[0] for page in flat]
    path = OUT / f"{name}.pdf"
    (write_scan_pdf(path, ops, LETTER, seed) if scan else write_text_pdf(path, ops, LETTER))
    (OUT / f"{name}.json").write_text(json.dumps({"roles": roles, "answers": answers}))
    print(name, len(flat), "pages", len(answers), "invoices", path.stat().st_size // 1024, "KB")


SETS = {"held": (900, held_vendors), "fresh": (2600, fresh_vendors), "final": (7400, final_vendors), "same": (45600, same_vendors), "unseen": (18200, unseen_vendors)}


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    kind = next((name for name in SETS if f"--{name}" in sys.argv), None)
    if kind:
        base, vendors = SETS[kind]
        facts = {"same": (SAME_CUSTOMERS, SAME_GOODS), "unseen": (UNSEEN_CUSTOMERS, UNSEEN_GOODS)}.get(kind, (CUSTOMERS, GOODS))
        for index, (form, count, seed) in enumerate((form, count, seed) for form in ("text", "scan") for count, seed in ((2, 1), (37, 2), (100, 3))):
            # In the two new sets, no number of an invoice comes again in another file.
            own = vendors(300 * index) if kind in ("same", "unseen") else vendors()
            build(f"{kind}-{count}-{form}", base + seed + 50 * (form == "scan"), count, 100, form == "scan", own, *facts)
    else:
        for scan in (False, True):
            form = "scan" if scan else "text"
            for count, seed in ((2, 11), (4, 12), (10, 13)):
                build(f"dev-{count}-{form}", seed + 50 * scan, count, 10, scan, dev_vendors())
        build("dev-mix-text", 21, 11, 24, False, dev_vendors())
        build("dev-mix-scan", 22, 11, 24, True, dev_vendors())
