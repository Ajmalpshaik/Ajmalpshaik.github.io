#!/usr/bin/env python3
"""
Site AR: writes one printable QR sheet per QR point in a Site AR manifest.

Each sheet holds the QR code that opens the Site AR page for that point, with
tick marks at the middle of each side, so the centre of the code can be set
exactly on the setting-out mark, and the position of the second mark.

Run:   python3 tools/make_site_ar_qr.py site-ar/sample [--base https://ajmalps.com/site-ar/]
Needs: pip install "qrcode[pil]"

Print at 100% (no "fit to page"). The code is 120 mm wide on an A4 sheet.
"""

import json
import os
import sys
from urllib.parse import urlencode

import qrcode
from PIL import Image, ImageDraw, ImageFont

args = sys.argv[1:]
base = "https://ajmalps.com/site-ar/"
if "--base" in args:
    i = args.index("--base")
    base = args[i + 1]
    del args[i:i + 2]
if len(args) != 1:
    sys.exit("Usage: python3 tools/make_site_ar_qr.py <folder with manifest.json> [--base URL]")
folder = args[0]
with open(os.path.join(folder, "manifest.json"), encoding="utf-8") as fh:
    manifest = json.load(fh)

DPI = 200
MM = DPI / 25.4
W, H = round(210 * MM), round(297 * MM)          # A4 portrait
QR_MM = 120


def font(size):
    for name in ("DejaVuSans-Bold.ttf", "DejaVuSans.ttf", "Arial.ttf"):
        for d in ("/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/TTF", "C:/Windows/Fonts", ""):
            try:
                return ImageFont.truetype(os.path.join(d, name), size)
            except OSError:
                pass
    return ImageFont.load_default()


# the page reads the manifest next to it unless the link names another one
default_manifest = os.path.normpath(folder).replace("\\", "/") == "site-ar/sample"
for key, a in manifest["anchors"].items():
    q = {"a": key}
    if not default_manifest:
        q["m"] = "/" + os.path.normpath(folder).replace("\\", "/") + "/manifest.json"
    url = base + "?" + urlencode(q, safe="/")

    code = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, border=2)
    code.add_data(url)
    code.make(fit=True)
    size = round(QR_MM * MM)
    img = code.make_image(fill_color="black", back_color="white").convert("RGB").resize((size, size), Image.NEAREST)

    page = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(page)
    x0, y0 = (W - size) // 2, round(50 * MM)
    page.paste(img, (x0, y0))
    # ticks at the middle of each side: the centre of the code is where they meet
    cx, cy, t = x0 + size // 2, y0 + size // 2, round(12 * MM)
    for x1, y1, x2, y2 in ((cx, y0 - t, cx, y0 - 2), (cx, y0 + size + 2, cx, y0 + size + t),
                           (x0 - t, cy, x0 - 2, cy), (x0 + size + 2, cy, x0 + size + t, cy)):
        d.line((x1, y1, x2, y2), fill="black", width=4)

    big, mid, small = font(round(9 * MM)), font(round(5 * MM)), font(round(3.6 * MM))
    d.text((W // 2, round(14 * MM)), f"Site AR  ·  {key}", font=big, fill="black", anchor="ma")
    d.text((W // 2, round(27 * MM)), a["label"], font=mid, fill="black", anchor="ma")
    i1, i2 = a["ifc1"], a["ifc2"]
    lines = [
        "Point 1: stick the CENTRE of this code (where the ticks meet) on the",
        f"setting-out mark at model X {i1[0]:g}, Y {i1[1]:g}, Z {i1[2]:g} m.",
        f"Point 2: mark the floor at model X {i2[0]:g}, Y {i2[1]:g}, Z {i2[2]:g} m,",
        f"{a['apart']:.2f} m away. Keep the sheet flat on the floor.",
        "",
        "Scan with the phone camera, open in Chrome (Android), tap Start AR.",
        "Print at 100%. The code must be 120 mm wide.",
    ]
    y = y0 + size + round(22 * MM)
    for line in lines:
        d.text((round(18 * MM), y), line, font=small, fill="black")
        y += round(6.2 * MM)
    d.text((W // 2, H - round(12 * MM)), url, font=small, fill="#555555", anchor="ma")

    out = os.path.join(folder, f"qr-{key}.png")
    page.save(out, dpi=(DPI, DPI))
    print(f"{out}: {url}")
