"""Give every finish of the pack the wear the game lets it have.

    python -I tools/kit_wear.py <pack dir> <extract dir>

`wearRemap` is the lowest and highest float an item of the finish can have, `wearDefault` the
game's default. A finish whose record in items_game leaves one out has that of kit 0, "default"
(0.06 to 0.8). The August base took 0 to 1 for them, 204 finishes and every older glove among them,
and the newer gloves' records are copied from those. The site asks these bounds whether an item
can be real, and the renderer which of the three icons shows a finish at its best.

Run after the last step that adds finishes (build_gloves3.py).
"""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'pipeline', 'allskins'))
import vdf   # noqa: E402


def main():
    pack, extract = sys.argv[1:3]
    path = os.path.join(pack, 'catalog2.json')
    cat = json.load(open(path))
    game = vdf.parse(open(os.path.join(extract, 'cs2out', 'scripts', 'items', 'items_game.txt'), encoding='utf-8', errors='replace').read())['items_game']['paint_kits']
    changed = 0
    for kid, k in cat['kits'].items():
        own = lambda field: float(game[kid].get(field, game['0'][field]))
        new = dict(wearRemap=[own('wear_remap_min'), own('wear_remap_max')], wearDefault=own('wear_default'))
        changed += any(k[f] != v for f, v in new.items())
        k.update(new)
    json.dump(cat, open(path, 'w'), separators=(',', ':'))
    print('%d finishes, the wear of %d put right' % (len(cat['kits']), changed))


main()
