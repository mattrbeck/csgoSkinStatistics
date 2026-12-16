#!/usr/bin/env python3
"""Read each item's icon camera and light rig out of items_game.txt.

The game renders every inventory icon from `inventory_image_data`: camera angles, a camera
offset, a field of view and up to three lights, per item, inherited through prefabs. This
writes them out as iconcams.json, keyed the way the pack keys its weapons.

    python tools/iconcams.py /path/to/items_game.txt > iconcams.json
"""
import json, os, sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'pipeline', 'allskins'))
import vdf  # noqa: E402


def resolve(defn, prefabs):
    """Flatten an item through its prefab chain; nearer definitions win, dicts merge one level."""
    out = {}
    for name in str(defn.get('prefab', '')).split():
        if name in prefabs:
            out.update(resolve(prefabs[name], prefabs))
    for k, v in defn.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            merged = dict(out[k])
            merged.update(v)
            out[k] = merged
        else:
            out[k] = v
    return out


def vec(s):
    return [float(x) for x in str(s).split()]


def main(path):
    ig = vdf.parse(open(path, encoding='utf-8', errors='replace').read())['items_game']
    prefabs, out = ig['prefabs'], {}
    for defindex, item in ig['items'].items():
        if not isinstance(item, dict):
            continue
        r = resolve(item, prefabs)
        name, iid = r.get('name', ''), r.get('inventory_image_data')
        if not iid or not (name.startswith('weapon_') or 'glove' in name or 'handwrap' in name):
            continue
        lights = []
        for k, v in iid.items():
            if not isinstance(v, dict):
                continue
            kind = 'spot' if k.startswith('spot_light') else 'point' if k.startswith('point_light') else 'dir'
            light = dict(name=k, kind=kind, color=vec(v.get('color', '1 1 1')),
                         position=vec(v.get('direction' if kind == 'dir' else 'position', '0 0 0')))
            if kind == 'spot':
                light.update(lookat=vec(v.get('lookat', '0 0 0')),
                             inner=float(v.get('inner_cone', 1.0)), outer=float(v.get('outer_cone', 8.0)))
            lights.append(light)
        out[name] = dict(defindex=int(defindex), model=r.get('model_player'),
                         angles=vec(iid.get('camera_angles', '0 -150 0')),
                         offset=vec(iid.get('camera_offset', '0 1 -1')),
                         fov=float(iid.get('camera_fov', 20)),
                         overrideDefaultLight=str(iid.get('override_default_light', '0')) == '1',
                         lights=lights)
    json.dump(out, sys.stdout, indent=1, sort_keys=True)


if __name__ == '__main__':
    main(sys.argv[1])
