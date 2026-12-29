"""Draws small synthetic documents as a text PDF, a scanned PDF, a PNG scan or a phone photo.

A page is a list of lines. The forms are:
  "# text"          large bold              "^ text"        centered
  "* text"          bold                    "text >> text"  left and right edge
  "a || b"          two blocks              "---"           a rule
  "!cols 50L 400R"  table column positions  "| a | b |"     a table row    "|* a | b |"  bold row
  ""                a gap                   "!y 700"        moves down the page
"""
import io
import random

from PIL import Image, ImageDraw, ImageFilter, ImageFont
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

SANS = "/usr/share/fonts/truetype/liberation/LiberationSans-%s.ttf"
MONO = "/usr/share/fonts/truetype/liberation/LiberationMono-%s.ttf"


def layout(lines, size, margin, step=None):
    """Returns drawing operations with y measured from the top, and the height used."""
    width = size[0]
    y, cols, ops = margin, [], []
    step = step or 14
    for line in lines:
        bold = False
        if line == "":
            y += step * 0.7
            continue
        if line == "---":
            ops.append(("rule", margin, y - step * 0.55, width - margin, None, None, None))
            y += step * 0.5
            continue
        if line.startswith("!cols"):
            cols = [(float(c[:-1]), c[-1]) for c in line.split()[1:]]
            continue
        if line.startswith("!y"):
            y = float(line.split()[1])
            continue
        if line.startswith("# "):
            ops.append(("text", margin, y + 6, line[2:], 17, True, "L"))
            y += step * 1.8
            continue
        if line.startswith("^ "):
            ops.append(("text", width / 2, y, line[2:], 10, False, "C"))
            y += step
            continue
        if line.startswith("|"):
            bold = line.startswith("|*")
            cells = [c.strip() for c in line[2 if bold else 1:].rstrip("|").split("|")]
            for (x, align), cell in zip(cols, cells):
                if cell:
                    ops.append(("text", x, y, cell, 9.5, bold, align))
            y += step
            continue
        if line.startswith("* "):
            bold, line = True, line[2:]
        if " >> " in line:
            left, right = line.split(" >> ")
            if left.strip():
                ops.append(("text", margin, y, left.strip(), 10, bold, "L"))
            ops.append(("text", width - margin, y, right, 10, bold, "R"))
        elif "||" in line:
            left, right = line.split("||")
            if left.strip():
                ops.append(("text", margin, y, left.strip(), 10, bold, "L"))
            if right.strip():
                ops.append(("text", width * 0.55, y, right.strip(), 10, bold, "L"))
        else:
            ops.append(("text", margin, y, line, 10, bold, "L"))
        y += step
    return ops, y


def draw_pdf_page(c, ops, size, mono=False):
    names = ("Courier", "Courier-Bold") if mono else ("Helvetica", "Helvetica-Bold")
    for kind, x, y, value, points, bold, align in ops:
        if kind == "rule":
            c.line(x, size[1] - y, value, size[1] - y)
            continue
        c.setFont(names[bool(bold)], points)
        {"L": c.drawString, "R": c.drawRightString, "C": c.drawCentredString}[align](x, size[1] - y, value)


def raster(ops, size, mono=False, dpi=170):
    scale = dpi / 72
    image = Image.new("L", (int(size[0] * scale), int(size[1] * scale)), 255)
    pen = ImageDraw.Draw(image)
    for kind, x, y, value, points, bold, align in ops:
        if kind == "rule":
            pen.line((x * scale, y * scale, value * scale, y * scale), fill=60, width=2)
            continue
        font = ImageFont.truetype((MONO if mono else SANS) % ("Bold" if bold else "Regular"), int(points * scale))
        pen.text((x * scale, y * scale), value, font=font, fill=25, anchor={"L": "ls", "R": "rs", "C": "ms"}[align])
    return image


def scan(image, rng, angle=None):
    """A flatbed scan: a small skew, soft edges and speckles."""
    image = image.rotate(angle if angle is not None else rng.uniform(-0.8, 0.8), fillcolor=250, resample=Image.BICUBIC)
    image = image.filter(ImageFilter.GaussianBlur(0.6))
    pen = ImageDraw.Draw(image)
    for _ in range(120):
        pen.point((rng.randrange(image.width), rng.randrange(image.height)), fill=rng.randrange(60, 200))
    return image


def crumpled_photo(image, rng):
    """A phone photo: a perspective, a dark table, uneven light, creases and noise."""
    w, h = image.size
    shade = Image.linear_gradient("L").resize((w, h)).point(lambda v: 205 + v // 6)
    paper = Image.composite(image, Image.new("L", (w, h), 40), image.point(lambda v: 255 if v > 128 else 0))
    paper = Image.blend(paper, shade, 0.35)
    pen = ImageDraw.Draw(paper, "L")
    for _ in range(4):
        y = rng.randrange(h // 6, h * 5 // 6)
        pen.line((0, y, w, y + rng.randrange(-30, 30)), fill=165, width=2)
    table = Image.new("L", (int(w * 1.2), int(h * 1.1)), 70)
    table.paste(paper, (int(w * 0.1), int(h * 0.05)))
    W, H = table.size
    quad = (0, 0, int(W * 0.02), H, int(W * 0.985), int(H * 0.99), W, int(H * 0.01))
    table = table.transform((W, H), Image.QUAD, quad, resample=Image.BICUBIC, fillcolor=70)
    table = table.rotate(rng.uniform(1.0, 2.0), fillcolor=70, resample=Image.BICUBIC).filter(ImageFilter.GaussianBlur(0.9))
    noise = Image.effect_noise((W, H), 14)
    return Image.blend(table, noise, 0.06)


def write_text_pdf(path, pages, size, mono=False):
    c = canvas.Canvas(str(path), pagesize=size, invariant=1)
    for ops in pages:
        draw_pdf_page(c, ops, size, mono)
        c.showPage()
    c.save()


def write_scan_pdf(path, pages, size, seed, mono=False, dpi=170):
    rng = random.Random(seed)
    c = canvas.Canvas(str(path), pagesize=size, invariant=1)
    for ops in pages:
        buffer = io.BytesIO()
        scan(raster(ops, size, mono, dpi), rng).save(buffer, "JPEG", quality=62)
        buffer.seek(0)
        c.drawImage(ImageReader(buffer), 0, 0, *size)
        c.showPage()
    c.save()
