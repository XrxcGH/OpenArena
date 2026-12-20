#!/usr/bin/env python3
"""Writes the Windows installer art into apps/desktop/build:

  installerSidebar.bmp   164 x 314, the welcome and finish pages, laid out as
                         Kinetic's: a plain Graphite field, "OpenArena" in
                         Archivo 800 Paper at the top, and at the foot the
                         Groundwork mark in Paper at 24 px over "A GROUNDWORK" and
                         "ROBOTICS PROJECT" (two lines) in Spline Sans Mono 500
                         caps at 0.15em, #b3ada4.
  uninstallerSidebar.bmp the same picture for the uninstaller.
  installerHeader.bmp    150 x 57, the inner pages: the beta icon's "O" on Paper.

It reads the bundled fonts (surfaces/shared/brand/fonts, SIL OFL 1.1), so the
art matches the app. Needs Python 3 with Pillow, fontTools, and brotli:
  pip install pillow fonttools brotli
Run it again only when the art changes; the BMPs are committed.
"""
import io
import os
import sys

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
FONTS = os.path.join(ROOT, 'surfaces', 'shared', 'brand', 'fonts')
OUT = os.path.join(ROOT, 'apps', 'desktop', 'build')

GRAPHITE = (0x1C, 0x21, 0x26)
PAPER = (0xF7, 0xF4, 0xEF)
MUTED = (0xB3, 0xAD, 0xA4)
IRIS_DEEP = (0x4E, 0x35, 0x6E)


def font(name, size, weight=None):
    """Loads a bundled WOFF2 font through fontTools (Pillow does not read WOFF2),
    pinning a variable font's weight axis when one is given."""
    tt = TTFont(os.path.join(FONTS, name))
    if weight is not None and 'fvar' in tt:
        from fontTools.varLib import instancer
        tt = instancer.instantiateVariableFont(tt, {'wght': weight})
    tt.flavor = None
    buf = io.BytesIO()
    tt.save(buf)
    buf.seek(0)
    return ImageFont.truetype(buf, size)


def mark(draw, x, y, size, color):
    """The Groundwork mark on its 100-unit grid: a stem and three bars, square ends."""
    s = size / 100
    w = max(1, round(10 * s))
    def bar(x1, y1, x2, y2):
        if x1 == x2:
            draw.rectangle([x + (x1 * s) - w / 2, y + y1 * s, x + (x1 * s) + w / 2 - 1, y + y2 * s - 1], fill=color)
        else:
            draw.rectangle([x + x1 * s, y + (y1 * s) - w / 2, x + x2 * s - 1, y + (y1 * s) + w / 2 - 1], fill=color)
    bar(50, 18, 50, 46)
    bar(5, 46, 95, 46)
    bar(20, 64, 80, 64)
    bar(35, 82, 65, 82)


def tracked(img, x, y, text, name, size, color, em=0.15, scale=8, weight=None):
    """Draws text with letter spacing (em of the font size). Pillow has no
    tracking, so each character is placed by hand on an 8x mask, which is then
    scaled down, so the spacing stays even at small sizes."""
    big = font(name, size * scale, weight)
    step = em * size * scale
    width = int(sum(big.getlength(ch) + step for ch in text)) + scale
    height = int(size * scale * 1.6)
    mask = Image.new('L', (width, height), 0)
    md = ImageDraw.Draw(mask)
    cx = 0.0
    for ch in text:
        md.text((cx, 0), ch, font=big, fill=255)
        cx += big.getlength(ch) + step
    small = mask.resize((-(-width // scale), -(-height // scale)), Image.LANCZOS)
    img.paste(Image.new('RGB', small.size, color), (x, y), small)


def sidebar():
    w, h = 164, 314
    img = Image.new('RGB', (w, h), GRAPHITE)
    d = ImageDraw.Draw(img)
    x = 16
    # The wordmark at the top, at Kinetic's 30 px or the largest size that fits
    # inside the 16 px margins, tracked at -0.02em.
    size = 30
    while size > 12 and font('archivo-800-latin.woff2', size, 800).getlength('OpenArena') * 0.98 > w - 2 * x:
        size -= 1
    tracked(img, x, 28, 'OpenArena', 'archivo-800-latin.woff2', size, PAPER, em=-0.02, weight=800)
    # The endorsement at the foot, 16 px up: the mark, an 8 px gap, then the
    # line on two 14 px lines in mono caps.
    tracked(img, x, h - 16 - 14 + 2, 'ROBOTICS PROJECT', 'spline-sans-mono-400-latin.woff2', 10, MUTED, weight=500)
    tracked(img, x, h - 16 - 28 + 2, 'A GROUNDWORK', 'spline-sans-mono-400-latin.woff2', 10, MUTED, weight=500)
    mark(d, x, h - 16 - 28 - 8 - 24, 24, PAPER)
    return img


def header():
    w, h = 150, 57
    img = Image.new('RGB', (w, h), PAPER)
    d = ImageDraw.Draw(img)
    # The beta icon: an Iris Deep square with the "O" from square blocks (scripts/make-icon.mjs).
    size, x0, y0 = 40, w - 40 - 10, (h - 40) // 2
    d.rectangle([x0, y0, x0 + size - 1, y0 + size - 1], fill=IRIS_DEEP)
    u = size / 16
    for rx, ry, rw, rh in [(4, 3, 3, 10), (9, 3, 3, 10), (4, 3, 8, 3), (4, 10, 8, 3)]:
        d.rectangle([x0 + rx * u, y0 + ry * u, x0 + (rx + rw) * u - 1, y0 + (ry + rh) * u - 1], fill=PAPER)
    return img


def main():
    os.makedirs(OUT, exist_ok=True)
    side = sidebar()
    side.save(os.path.join(OUT, 'installerSidebar.bmp'))
    side.save(os.path.join(OUT, 'uninstallerSidebar.bmp'))
    header().save(os.path.join(OUT, 'installerHeader.bmp'))
    print('Wrote installerSidebar.bmp, uninstallerSidebar.bmp, and installerHeader.bmp in apps/desktop/build.')


if __name__ == '__main__':
    sys.exit(main())
