#!/usr/bin/env python3
"""Which weapons does the game draw on two different bodies?

    python tools/model_check.py

A paint kit either carries use_legacy_model or it does not. Where a weapon was remodelled for
CS2, the two groups of finishes are drawn on different meshes, and their icons have different
outlines. So for every weapon: compare the outline of a legacy finish's icon with another
legacy finish's (the noise floor) and with finishes that lack the flag. Writes modelcheck.json:
    { weapon: { "floor": iou, "other": iou, "split": bool } }
`split` is true where the unflagged finishes sit on a visibly different body - the ones the
pack's single mesh cannot draw. Needs only Valve's icons, not our renderer.
"""
import json, os, subprocess, sys
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
RENDER = os.path.dirname(HERE)
REPO = os.path.abspath(os.path.join(RENDER, '..', '..', '..'))
PACK = os.path.join(RENDER, '..', 'pack')
REF = os.path.join(RENDER, 'data', 'ref')
CDN = 'https://community.steamstatic.com'


def icon(images, rid):
    dest = os.path.join(REF, rid + '.png')
    if not os.path.exists(dest):
        path = images[rid].split('/economy/image/')[1]
        r = subprocess.run(['curl', '-s', '-f', '--retry', '4', '--retry-all-errors', '-o', dest, f'{CDN}/economy/image/{path}/512fx384f'])
        if r.returncode:
            return None
    return Image.open(dest).convert('RGBA').resize((512, 384)).getchannel('A').point(lambda v: 255 if v > 127 else 0)


def iou(a, b):
    from PIL import ImageChops
    inter = sum(ImageChops.multiply(a, b).histogram()[255:])
    union = sum(ImageChops.lighter(a, b).histogram()[255:])
    return inter / union if union else 0.0


def main():
    cat = json.load(open(os.path.join(PACK, 'catalog.json')))
    images = json.load(open(os.path.join(REPO, 'skin-images.json')))
    legacy = set(json.load(open(os.path.join(HERE, 'legacy_kits.json'))))
    os.makedirs(REF, exist_ok=True)
    out = {}
    for key, w in sorted(cat['weapons'].items()):
        if w['cls'] == 'glove':
            continue
        have = [k for k in w.get('skins', []) if f"{w['defindex']}_{k}" in images and k in cat['kits']]
        old = [k for k in have if k in legacy][:3]
        new = [k for k in have if k not in legacy][:3]
        if not old or not new:
            out[key] = dict(floor=None, other=None, split=False, note='only one group of finishes')
            continue
        base = icon(images, f"{w['defindex']}_{old[0]}")
        floor = [iou(base, i) for i in (icon(images, f"{w['defindex']}_{k}") for k in old[1:]) if i]
        other = [iou(base, i) for i in (icon(images, f"{w['defindex']}_{k}") for k in new) if i]
        f = min(floor) if floor else None
        o = min(other) if other else None
        out[key] = dict(floor=f and round(f, 4), other=o and round(o, 4), split=bool(o is not None and o < min(f or 1.0, 0.995) - 0.01))
        print(f"{key:30s} {w['cls']:5s} legacy-vs-legacy {f if f is None else round(f, 4)}  legacy-vs-unflagged {o if o is None else round(o, 4)}  {'SPLIT' if out[key]['split'] else ''}")
    json.dump(out, open(os.path.join(RENDER, 'modelcheck.json'), 'w'), indent=1)
    print(sum(v['split'] for v in out.values()), 'of', len(out), 'weapons have two bodies')


if __name__ == '__main__':
    main()
