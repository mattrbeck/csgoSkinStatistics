#!/usr/bin/env python3
"""A finish that brings its own position map.

The spray styles, and any finish with `g_bTrilinearProjection`, lay the pattern through the
weapon's baked position map (build_pack2.py stores that map's value at every vertex). A recipe
can swap the map for one of its own: `b_OverridePositionMap = true` with a `g_tPositionOverride`
texture. One finish does so far, M4A1-S Solitude, whose map squashes the weapon flat from the
side so the mountains wrap it as one picture.

For each such finish this reads the map at the vertices of the body the finish is drawn on, the
same way build_pack2.py reads the weapon's own, and writes it beside the mesh:

    mesh2/<weapon>.<body>.pos<kit>.bin     zlib of nv * 3 uint16, quantised over omin..omax
    catalog kits[k].posmap = { <weapon>: { body, file, omin, omax } }

Run after build_pack2.py and cs2tex.py (a full build_pack2.py run rebuilds the catalogue and
drops the field):

    python -I tools/kit_posmap.py <pack dir> <extract dir>
"""
import json, os, re, sys, zlib
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import exr

PACK, EXTRACT = sys.argv[1], sys.argv[2]
BARY = np.array([[0.6, 0.2, 0.2], [0.2, 0.6, 0.2], [0.2, 0.2, 0.6]])


def bilinear(img, uv):
    h, w = img.shape[:2]
    x = np.mod(uv[:, 0], 1.0) * w - 0.5; y = np.mod(uv[:, 1], 1.0) * h - 0.5
    x0 = np.floor(x).astype(int); y0 = np.floor(y).astype(int); fx = (x - x0)[:, None]; fy = (y - y0)[:, None]
    g = lambda yy, xx: img[np.mod(yy, h), np.mod(xx, w)]
    return (g(y0, x0) * (1 - fx) + g(y0, x0 + 1) * fx) * (1 - fy) + (g(y0 + 1, x0) * (1 - fx) + g(y0 + 1, x0 + 1) * fx) * fy


def overrides():
    """Recipe name -> the position map it switches on."""
    out = {}
    for root, _, files in os.walk(os.path.join(EXTRACT, 'vcompmat')):
        for f in files:
            if not f.endswith('.vcompmat'):
                continue
            s = open(os.path.join(root, f), encoding='utf-8', errors='replace').read()
            if 'b_OverridePositionMap' not in s:
                continue
            on = re.search(r'm_strName = "b_OverridePositionMap".*?m_bValueBoolean = (\w+)', s, re.S)
            tex = re.search(r'm_strName = "g_tPositionOverride".*?m_strTextureRuntimeResourcePath = resource_name:"([^"]+)"', s, re.S)
            if on and on.group(1) == 'true' and tex:
                out[f[:-len('.vcompmat')]] = os.path.join(EXTRACT, 'pkassets', tex.group(1)[:-len('.vtex')] + '.exr')
    return out


def vertex_values(img, uv, tri):
    """The map's value at each vertex: read inside each triangle and extended to its corners (a
    texel on an island's edge can belong to the next island), then averaged over the triangles
    that agree."""
    pts = np.einsum('jk,tkc->tjc', BARY, uv[tri])
    smp = bilinear(img, pts.reshape(-1, 2)).reshape(-1, 3, 3)
    corner = np.einsum('kj,tjc->tkc', np.linalg.inv(BARY), smp)
    flat, val, nv = tri.reshape(-1), corner.reshape(-1, 3), len(uv)
    n = np.bincount(flat, minlength=nv).astype(np.float64)
    mean = np.stack([np.bincount(flat, val[:, i], nv) for i in range(3)], 1) / np.maximum(n, 1)[:, None]
    keep = (np.abs(val - mean[flat]).max(1) < 0.02).astype(np.float64)
    n2 = np.bincount(flat, keep, nv)
    mean2 = np.stack([np.bincount(flat, val[:, i] * keep, nv) for i in range(3)], 1) / np.maximum(n2, 1)[:, None]
    return np.where((n2 > 0)[:, None], mean2, mean)


def main():
    cat_path = os.path.join(PACK, 'catalog2.json')
    cat = json.load(open(cat_path))
    by_name = {k['name']: i for i, k in cat['kits'].items()}
    for k in cat['kits'].values():
        k.pop('posmap', None)
    done = 0
    for name, path in sorted(overrides().items()):
        kid = by_name.get(name)
        if kid is None or not os.path.exists(path):
            print('skipped', name, 'no kit' if kid is None else 'no map at ' + path); continue
        img, names = exr.read(path)
        img = img[:, :, [names.index(c) for c in 'RGB']].astype(np.float64)
        kit = cat['kits'][kid]
        for wk, w in cat['weapons'].items():
            if kid not in w.get('skins', {}) or 'bodies' not in w:
                continue
            body = 'hd' if kit.get('legacy') is False and 'hd' in w['bodies'] else ('legacy' if 'legacy' in w['bodies'] else 'hd')   # as bodyFor in skinrender.js
            b = w['bodies'][body]
            raw = zlib.decompress(open(os.path.join(PACK, b['mesh']), 'rb').read())
            nv, nt = b['nv'], b['nt']
            uq = np.frombuffer(raw, '<u2', nv * 2, nv * 6).reshape(-1, 2).astype(np.float64)
            uv = np.array(b['umin']) + (np.array(b['umax']) - np.array(b['umin'])) * uq / 65535
            tri = np.frombuffer(raw, '<u4' if b['idx'] == 32 else '<u2', nt * 3, nv * 22).reshape(-1, 3).astype(np.int64)
            was = np.frombuffer(raw, '<u2', nv * 3, nv * 16).reshape(-1, 3).astype(np.float64)
            was = np.array(b['omin']) + (np.array(b['omax']) - np.array(b['omin'])) * was / 65535
            paint = np.zeros(nv, bool)
            for p in b['parts']:
                if p['paint']:
                    paint[np.unique(tri.reshape(-1)[p['first']:p['first'] + p['count']])] = True
            O = np.where(paint[:, None], vertex_values(img, uv, tri), 0.0)
            omin, omax = O[paint].min(0), O[paint].max(0)
            oq = np.round(np.clip((O - omin) / np.where(omax > omin, omax - omin, 1.0), 0, 1) * 65535).astype('<u2')
            file = b['mesh'][:-len('.bin')] + '.pos' + kid + '.bin'
            open(os.path.join(PACK, file), 'wb').write(zlib.compress(oq.tobytes(), 9))
            kit.setdefault('posmap', {})[wk] = dict(body=body, file=file, omin=[round(float(x), 6) for x in omin], omax=[round(float(x), 6) for x in omax])
            d = np.abs(O[paint] - was[paint])
            print(f'{name} on {wk} ({body}): {int(paint.sum())} painted vertices; against the weapon\'s own map, median shift {np.round(np.median(d, 0), 4).tolist()}')
            done += 1
    json.dump(cat, open(cat_path, 'w'))
    print(done, 'position maps written')


main()
