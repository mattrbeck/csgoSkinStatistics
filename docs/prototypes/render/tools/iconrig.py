#!/usr/bin/env python3
"""Read CS2's own icon staging for every paintable item.

    python tools/iconrig.py ~/code/cs2-depot/extract/cs2out > iconrig.json

CS2 stages its inventory icons from items/inventory_image_data.vdata (CInventoryImageData):
for each item prefab an orbit camera (target, angle, distance, vertical field of view), where
the item sits and how it is turned, two orbit lights, a sun and a fill. Entries inherit
through `_base`. items_game.txt still carries the CS:GO-era block of the same name (camera
angles, a 35 degree field of view, two spot lights); that is what iconcams.json was read from,
and it is not what the current icons are drawn with.

An item finds its entry by its defindex (the entry then carries the item's `name`), and
failing that through its own prefab chain in items_game: the nearest prefab the vdata names.
Written keyed the way the pack keys its weapons.
"""
import json, os, re, sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'pipeline', 'allskins'))
import vdf  # noqa: E402

_TOK = re.compile(r'\s*(?:(//[^\n]*|<!--.*?-->)|([{}\[\]=,])|"((?:[^"\\]|\\.)*)"|([^\s{}\[\]=,"]+))', re.S)


def kv3(txt):
    """KeyValues3 text, as far as this file uses it: objects, arrays, numbers, strings."""
    toks, pos = [], 0
    while pos < len(txt):
        m = _TOK.match(txt, pos)
        if not m:
            break
        pos = m.end()
        if m.group(2):
            toks.append(('p', m.group(2)))
        elif m.group(3) is not None:
            toks.append(('s', m.group(3)))
        elif m.group(4):
            toks.append(('a', m.group(4)))
    i = 0

    def val():
        nonlocal i
        kind, v = toks[i]
        if (kind, v) == ('p', '{'):
            i += 1
            d = {}
            while toks[i] != ('p', '}'):
                key = toks[i][1]
                i += 2          # the key and its '='
                d[key] = val()
            i += 1
            return d
        if (kind, v) == ('p', '['):
            i += 1
            a = []
            while toks[i] != ('p', ']'):
                if toks[i] == ('p', ','):
                    i += 1
                    continue
                a.append(val())
            i += 1
            return a
        i += 1
        if kind == 's':
            return v
        try:
            return float(v)
        except ValueError:
            return {'true': True, 'false': False}.get(v, v)

    return val()


def resolve(root, name, seen=()):
    """One entry with everything it inherits; a nearer block overrides field by field."""
    entry, out = root[name], {}
    base = entry.get('_base')
    if base in root and base not in seen:
        out = resolve(root, base, seen + (name,))
    for k, v in (entry.get('inventory_image_data') or {}).items():
        out[k] = dict(out.get(k, {}), **v) if isinstance(v, dict) else v
    return out


def lights(r):
    return [dict(name=n, **{k: r[n][k] for k in ('color', 'angle', 'brightness', 'orbit_distance') if k in r[n]})
            for n in ('light0', 'light1', 'lightsun', 'lightfill') if n in r]


def main(cs2out):
    root = kv3(open(os.path.join(cs2out, 'items', 'inventory_image_data.vdata'), encoding='utf-8').read())
    ig = vdf.parse(open(os.path.join(cs2out, 'scripts', 'items', 'items_game.txt'), encoding='utf-8', errors='replace').read())['items_game']
    prefabs = ig['prefabs']

    # an item's OWN entry is keyed by its defindex and carries the item's name; every knife
    # has one (its own camera, pose and orbit lights), and so do most guns
    named = {e['name']: k for k, e in root.items() if isinstance(e, dict) and isinstance(e.get('name'), str)}

    def entry_for(item, defindex):
        if root.get(defindex, {}).get('name') == item.get('name'):
            return defindex
        if item.get('name') in named:
            return named[item['name']]
        if item.get('name') in root:
            return item['name']
        todo, seen = str(item.get('prefab', '')).split(), set()
        while todo:
            p = todo.pop(0)
            if p in seen:
                continue
            seen.add(p)
            if p in root:
                return p
            todo += str(prefabs.get(p, {}).get('prefab', '')).split()
        return None

    out = {}
    for defindex, item in ig['items'].items():
        if not isinstance(item, dict) or 'name' not in item:
            continue
        name = item['name']
        if not (name.startswith('weapon_') or 'glove' in name or name.startswith('leather_handwraps')):
            continue
        e = entry_for(item, defindex)
        if not e:
            continue
        r = resolve(root, e)
        cam = r['camera']
        out[name] = dict(
            entry=e, defindex=int(defindex),
            camera=dict(angle=cam.get("angle", [0, 0, 0]), fovV=cam["fov_v"], fovH=cam.get("fov_h"), znear=cam.get("znear"), distance=cam['orbit_distance'],
                        target=cam['target'], nudge=cam.get('target_nudge', [0, 0, 0])),
            item=r['item'],
            lights=lights(r))
        # Four gloves' own entries carry lights of their own (dimmer orbit lights, the sun turned
        # 37 degrees), and their icons do not show them: drawn with the shared glove entry's
        # lights instead, those icons' colour difference falls from 7-9 to 4-5 (three finishes
        # each, 2026-12-09). The entry's are kept; the renderer draws icons with baseLights.
        base = root[e].get('_base')
        if base == 'hands_paintable' and lights(resolve(root, base)) != out[name]['lights']:
            out[name]['baseLights'] = lights(resolve(root, base))
    json.dump(out, sys.stdout, indent=1)
    print(len(out), 'items,', len({v['entry'] for v in out.values()}), 'distinct rigs', file=sys.stderr)


if __name__ == '__main__':
    main(sys.argv[1])
