#!/usr/bin/env python3
"""v0.13: paste each captured jiv:// page into its window-chrome capture (see src/main/captureUi.js).
usage: python3 scripts/compose-shots.py <shots dir> <prefix>  → <prefix>-<page>.png"""
import json, os, sys
from PIL import Image
d, prefix = sys.argv[1], sys.argv[2]
meta = json.load(open(os.path.join(d, f'{prefix}-meta.json')))
by = {s['name']: s for s in meta['shots'] if 'file' in s}
for name in list(by):
    if not name.endswith('-content'): continue
    page = name[:-8]; chrome = by.get(page + '-chrome')
    if not chrome: continue
    a = Image.open(chrome['file']).convert('RGBA'); c = Image.open(by[name]['file']).convert('RGBA'); b = by[name]['bounds']
    sx = a.width / chrome['size']['width']; c = c.resize((round(b['width'] * sx), round(b['height'] * sx)))
    a.paste(c, (round(b['x'] * sx), round(b['y'] * sx)))
    out = os.path.join(d, f'{prefix}-{page}.png'); a.convert('RGB').save(out); print(out)
