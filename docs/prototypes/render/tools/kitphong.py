#!/usr/bin/env python3
"""Per-finish gloss settings from the CS:GO-era item schema.

    python3 tools/kitphong.py <csgo items_game.txt> > kitphong.json

CS2's items_game no longer lists them, and the August pack kept them only for the kits that
also had a colour table, so every Custom Paint finish fell back to one default. The last
CS:GO items_game still has phongexponent / phongintensity / phongalbedoboost for ~970 kits
(SteamDatabase/GameTracking-CS2 history, csgo/scripts/items/items_game.txt).

Output: { "<paint index>": [exponent, intensity, albedoBoost] }, null where CS:GO gave none.
"""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'pipeline', 'allskins'))
import vdf

go = vdf.parse(open(sys.argv[1], encoding='utf-8', errors='replace').read())['items_game']
kits = go['paint_kits']
if isinstance(kits, list):
    merged = {}
    for block in kits:
        merged.update(block)
    kits = merged
num = lambda v: None if v is None else float(v)
out = {}
for kid, k in kits.items():
    if not isinstance(k, dict):
        continue
    row = [num(k.get('phongexponent')), num(k.get('phongintensity')), num(k.get('phongalbedoboost'))]
    if any(v is not None for v in row):
        out[kid] = row
json.dump(out, sys.stdout, separators=(',', ':'))
