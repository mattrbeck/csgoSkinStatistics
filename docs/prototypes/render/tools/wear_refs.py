#!/usr/bin/env python3
"""Copy the game's light, medium and heavy icon of every test item into data/refw/.

    python -I tools/wear_refs.py <extract>/icons/panorama/images/econ/default_generated

The game ships three icons per finish, drawn at wear 0, 0.25 and 0.65 (skinrender.js,
ICON_WEAR). Steam serves one of them as the item's picture; the bench shows all three so the
wear the renderer draws can be checked at each. The level Steam's own picture shows
(skinrender.js, iconLevel) is left out: the bench uses data/ref/<ref>.png for that one. The
other two land in ONE file, data/refw/<ref>.png, the lighter above the heavier (index.html
loadRef cuts the half it wants): a published page has a limit on its number of files.
"""
import json, os, sys
from PIL import Image

RENDER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = sys.argv[1]
items = json.load(open(os.path.join(RENDER, 'data', 'items.json')))
items = items['items'] if isinstance(items, dict) else items
cat = json.load(open(os.path.join(RENDER, 'data', 'catalog.json')))
out = os.path.join(RENDER, 'data', 'refw')
os.makedirs(out, exist_ok=True)
for f in os.listdir(out):
    os.remove(os.path.join(out, f))
n = 0
for it in items:
    kit = cat['kits'][str(it['kit'])]
    name, at = kit['name'], kit['wearRemap'][0]
    own = 'heavy' if at >= 0.45 else 'medium' if at >= 0.15 else 'light'
    pair = Image.new('RGBA', (512, 768))
    for i, lev in enumerate(l for l in ('light', 'medium', 'heavy') if l != own):
        f = os.path.join(src, '%s_%s_%s_png.png' % (it['weapon'], name, lev))
        if os.path.isfile(f):
            im = Image.open(f).convert('RGBA')
            assert im.size == (512, 384), f
            pair.paste(im, (0, 384 * i))
            n += 1
        else:
            print('missing', os.path.basename(f))
    pair.save(os.path.join(out, it['ref'] + '.png'), optimize=True)
print(n, 'icons for', len(items), 'items')
