#!/usr/bin/env python3
"""Build the Jiv Browser app icons from the user's logo (build/logo-source.jpg).

Crops the teal rounded square (the 'Grok' watermark in the source's bottom-right corner lies outside the crop),
replaces the white background with transparency using an anti-aliased rounded-rectangle mask, and writes:
  build/icon.png (1024), build/icon.ico (16,24,32,48,64,128,256), build/icons/icon-<n>.png,
  build/icons/icon-shadow-512.png (optional soft-shadow variant), src/renderer/assets/logo.png (256) + favicon.png (32).
Run: python3 scripts/make_icons.py
"""
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'build', 'logo-source.jpg')
SIZES = [16, 24, 32, 48, 64, 128, 256]


def find_box(rgb):
    a = rgb.astype(int)
    sat = a.max(2) - a.min(2)
    ys, xs = np.where(sat > 60)  # the teal square; background is white/grey, watermark is grey
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


def rounded_mask(w, h, radius, inset=9, ss=4):
    m = Image.new('L', (w * ss, h * ss), 0)
    ImageDraw.Draw(m).rounded_rectangle([inset * ss, inset * ss, (w - inset) * ss - 1, (h - inset) * ss - 1], radius=radius * ss, fill=255)
    return m.resize((w, h), Image.LANCZOS)


def main():
    src = Image.open(SRC).convert('RGB')
    x0, y0, x1, y1 = find_box(np.asarray(src))
    w, h = x1 - x0, y1 - y0
    tile = src.crop((x0, y0, x1, y1)).convert('RGBA')
    tile.putalpha(rounded_mask(w, h, radius=int(min(w, h) * 0.215)))
    side = int(max(w, h) * 1.04)  # square canvas with a small transparent margin
    sq = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    sq.alpha_composite(tile, ((side - w) // 2, (side - h) // 2))
    big = sq.resize((1024, 1024), Image.LANCZOS)
    big.save(os.path.join(ROOT, 'build', 'icon.png'))
    os.makedirs(os.path.join(ROOT, 'build', 'icons'), exist_ok=True)
    for n in SIZES + [512]:
        im = big.resize((n, n), Image.LANCZOS)
        if n <= 32:  # small sizes: a touch of sharpening keeps the 'J' readable
            im = im.filter(ImageFilter.UnsharpMask(radius=0.6, percent=60, threshold=1))
        im.save(os.path.join(ROOT, 'build', 'icons', f'icon-{n}.png'))
    big.save(os.path.join(ROOT, 'build', 'icon.ico'), sizes=[(n, n) for n in SIZES])
    # optional soft-shadow variant (not used for the .ico: Windows draws its own shadows)
    pad = 512
    sh = Image.new('RGBA', (pad, pad), (0, 0, 0, 0))
    small = big.resize((420, 420), Image.LANCZOS)
    shadow = Image.new('RGBA', small.size, (0, 40, 50, 0)); shadow.putalpha(small.getchannel('A').point(lambda a: a * 0.35))
    sh.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(14)), (46, 62))
    sh.alpha_composite(small, (46, 40))
    sh.save(os.path.join(ROOT, 'build', 'icons', 'icon-shadow-512.png'))
    assets = os.path.join(ROOT, 'src', 'renderer', 'assets')
    os.makedirs(assets, exist_ok=True)
    big.resize((256, 256), Image.LANCZOS).save(os.path.join(assets, 'logo.png'))
    Image.open(os.path.join(ROOT, 'build', 'icons', 'icon-32.png')).save(os.path.join(assets, 'favicon.png'))
    print('crop box', (x0, y0, x1, y1), 'size', w, h, '-> build/icon.png, build/icon.ico', SIZES)


if __name__ == '__main__':
    main()
