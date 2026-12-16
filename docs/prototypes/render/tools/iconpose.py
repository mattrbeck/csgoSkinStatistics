#!/usr/bin/env python3
"""The pose a weapon model takes for its inventory icon.

    python -I tools/iconpose.py [weapon ...]        # a summary of every pose

Every CS2 weapon model carries an `inventory_icon` animation: one held pose, which the icon
generator plays before it takes the picture. For most guns it only turns and shifts the whole
weapon a little; for some it moves parts (the Dual Berettas are two pistols a hand's span
apart in the model, and the pose crosses them; a Butterfly Knife is opened).

The models are decompiled a second time with that animation:

    Source2Viewer-CLI -i pak01_dir.vpk -o extract/game_icon -d -f weapons/models/ -e vmdl_c \
        --gltf_export_format gltf --gltf_animation_list inventory_icon

`skin_matrices(path)` gives, per bone name, the matrix that carries a bind-pose vertex to the
posed one (posed global transform x inverse bind), in the glTF's own frame and units.
tools/build_pack2.py bakes it into the mesh.
"""
import json, os, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
RENDER = os.path.dirname(HERE)
EXTRACT = os.environ.get('CS2_EXTRACT', os.path.expanduser('~/code/cs2-depot/extract'))
ICON = os.path.join(EXTRACT, 'game_icon')
POSE = 'inventory_icon'

CT = {5120: 'i1', 5121: 'u1', 5122: '<i2', 5123: '<u2', 5125: '<u4', 5126: '<f4'}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}


def _acc(g, bufs, i):
    a = g['accessors'][i]
    bv = g['bufferViews'][a['bufferView']]
    dt, n = np.dtype(CT[a['componentType']]), NC[a['type']]
    off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    stride = bv.get('byteStride') or dt.itemsize * n
    if stride == dt.itemsize * n:
        return np.frombuffer(bufs[bv['buffer']], dt, a['count'] * n, off).reshape(a['count'], n).astype(np.float64)
    raw = np.frombuffer(bufs[bv['buffer']], np.uint8, stride * a['count'], off).reshape(a['count'], stride)[:, :dt.itemsize * n]
    return np.ascontiguousarray(raw).view(dt).reshape(a['count'], n).astype(np.float64)


def _trs(t, q, s):
    x, y, z, w = q
    r = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    m = np.eye(4)
    m[:3, :3] = r * np.asarray(s)[None, :]
    m[:3, 3] = t
    return m


def skin_matrices(path, pose=POSE):
    """{bone name: 4x4}, or None when the model has no such animation."""
    g = json.load(open(path))
    base = os.path.dirname(path)
    bufs = [open(os.path.join(base, b['uri']), 'rb').read() for b in g['buffers']]
    anim = next((a for a in g.get('animations', []) if a.get('name') == pose), None)
    if anim is None or not g.get('skins'):
        return None
    nodes = g['nodes']
    local = {i: dict(t=n.get('translation', [0, 0, 0]), q=n.get('rotation', [0, 0, 0, 1]), s=n.get('scale', [1, 1, 1])) for i, n in enumerate(nodes)}
    posed = {i: dict(v) for i, v in local.items()}
    for c in anim['channels']:
        v = _acc(g, bufs, anim['samplers'][c['sampler']]['output'])[0]      # one held pose: its first key
        key = {'translation': 't', 'rotation': 'q', 'scale': 's'}.get(c['target']['path'])
        if key:
            posed[c['target']['node']][key] = v.tolist()
    parent = {c: i for i, n in enumerate(nodes) for c in n.get('children', [])}

    def world(i, src):
        m = _trs(src[i]['t'], src[i]['q'], src[i]['s'])
        return world(parent[i], src) @ m if i in parent else m
    skin = g['skins'][0]
    ibm = _acc(g, bufs, skin['inverseBindMatrices']).reshape(-1, 4, 4).transpose(0, 2, 1)   # stored column-major
    return {nodes[j].get('name'): world(j, posed) @ ibm[k] for k, j in enumerate(skin['joints'])}


def model_gltf(model):
    """Where the posed copy of a model (`weapons/models/x/y.vmdl`) was decompiled."""
    return os.path.join(ICON, model.replace('.vmdl', '.gltf'))


def describe(m):
    r, t = m[:3, :3], m[:3, 3]
    ang = np.degrees(np.arccos(np.clip((np.trace(r) - 1) / 2, -1, 1)))
    return ang, t / 0.0254


def main():
    cams = json.load(open(os.path.join(RENDER, 'iconcams.json')))
    cat = json.load(open(os.path.join(RENDER, '..', 'pack', 'catalog2.json')))
    only = set(sys.argv[1:])
    for key, w in sorted(cat['weapons'].items(), key=lambda kv: (kv[1]['cls'], kv[0])):
        if w['cls'] == 'glove' or (only and key not in only):
            continue
        path = model_gltf(cams[key]['model'])
        if not os.path.exists(path):
            print('%-28s no posed model' % key)
            continue
        m = skin_matrices(path)
        if m is None:
            print('%-28s no %s animation' % (key, POSE))
            continue
        root = 'weapon' if 'weapon' in m else next(iter(m))
        ang, t = describe(m[root])
        moved = []
        for name, mat in m.items():
            rel = np.linalg.inv(m[root]) @ mat
            a, tt = describe(rel)
            if a > 0.5 or np.abs(tt).max() > 0.05:
                moved.append('%s %.0f deg %.1f in' % (name, a, np.linalg.norm(tt)))
        print('%-28s whole weapon turned %5.1f deg, moved [%6.2f %6.2f %6.2f] in; %d bones; parts posed: %s' % (
            key, ang, t[0], t[1], t[2], len(m), ', '.join(moved[:8]) or 'none'))


if __name__ == '__main__':
    main()
