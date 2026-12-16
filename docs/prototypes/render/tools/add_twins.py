#!/usr/bin/env python3
"""Add the second paint kit of a finish that has two.

    python -I tools/add_twins.py <pack dir> <extract dir> <skin-images.json>

Six knife finishes exist as two paint kits: the one every weapon shares (42 aq_blued, flagged
use_legacy_model) and a knife-only one added later (1480 aq_blued_knife, not flagged).
items_game ties the two with same_name_family_aggregate. Their material files are the same
byte for byte and their recipes differ only in the material's name, so they paint alike; but
real knives carry either, and each has its own icons - drawn at different times, which is
why the two pictures of one knife and finish are not the same picture. The August catalogue
predates the second kits and lists only the first.

For each such pair with one kit in catalog2.json and the other not, this copies the kit's
record under the other id (with its own name and legacy flag, and `twin` naming the kit it
was copied from) and lists it on every weapon skin-images.json has a picture for.

Run it after build_pack2.py, cs2tex.py, add_kit_masks.py and kit_posmap.py: the copy takes
what they added, and build_pack2.py rewrites the kits from the old catalogue. Run
cs2paint.py after it, which then writes the new kit's entry from its own recipe.
"""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', '..', 'pipeline', 'allskins'))
import vdf  # noqa: E402

VMATS = 'vmats/materials/models/weapons/customization/paints/vmats'


def ids(spec):
    """'42,1480' or '415-421,617-619' -> the ids it names."""
    out = []
    for part in filter(None, spec.split(',')):
        a, _, b = part.partition('-')
        out += [str(i) for i in range(int(a), int(b or a) + 1)]
    return out


def main():
    pack, extract, images = sys.argv[1:4]
    path = os.path.join(pack, 'catalog2.json')
    cat = json.load(open(path))
    site = json.load(open(images))
    ig = vdf.parse(open(os.path.join(extract, 'cs2out', 'scripts', 'items', 'items_game.txt'), encoding='utf-8', errors='replace').read())['items_game']
    kits = {k: v for k, v in ig['paint_kits'].items() if isinstance(v, dict)}
    by_def = {str(w['defindex']): key for key, w in cat['weapons'].items()}
    vmat = lambda name: open(os.path.join(extract, VMATS, name + '.vmat'), 'rb').read()
    added = pairs = 0
    for kid, v in sorted(kits.items(), key=lambda kv: int(kv[0])):
        if kid in cat['kits'] and not cat['kits'][kid].get('twin'):
            continue
        family = [i for i in ids(v.get('same_name_family_aggregate', '')) if i != kid and i in cat['kits'] and not cat['kits'][i].get('twin')]
        if len(family) != 1:
            continue
        src = family[0]
        try:
            same = vmat(v['name']) == vmat(kits[src]['name'])
        except OSError:
            same = False
        if not same:
            print('  %s %s: its material is not %s\'s, left out' % (kid, v['name'], kits[src]['name']))
            continue
        rec = dict(cat['kits'][src], name=v['name'], legacy=v.get('use_legacy_model') == '1', twin=src)
        added += kid not in cat['kits']
        cat['kits'][kid] = rec
        for key in site:
            d, _, k = key.partition('_')
            if k == kid and d in by_def:
                skins = cat['weapons'][by_def[d]]['skins']
                if kid not in skins:
                    skins.append(kid)
                    pairs += 1
    json.dump(cat, open(path, 'w'))
    print('%d kits added, on %d more weapon and finish pairs' % (added, pairs))


main()
