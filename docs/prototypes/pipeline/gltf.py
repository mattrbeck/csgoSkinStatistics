"""Minimal glTF reader: positions, UV0 and triangle indices from a .gltf + .bin pair."""
import json, os, base64
import numpy as np

CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16,
      5125: np.uint32, 5126: np.float32}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}


def _buffers(g, base):
    out = []
    for b in g['buffers']:
        uri = b.get('uri', '')
        if uri.startswith('data:'):
            out.append(base64.b64decode(uri.split(',', 1)[1]))
        else:
            out.append(open(os.path.join(base, uri), 'rb').read())
    return out


def accessor(g, bufs, i):
    a = g['accessors'][i]
    bv = g['bufferViews'][a['bufferView']]
    buf = bufs[bv['buffer']]
    off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    dt = CT[a['componentType']]
    n = NC[a['type']]
    count = a['count']
    stride = bv.get('byteStride') or (np.dtype(dt).itemsize * n)
    itemsize = np.dtype(dt).itemsize
    if stride == itemsize * n:
        arr = np.frombuffer(buf, dtype=dt, count=count * n, offset=off).reshape(count, n)
    else:                                   # interleaved
        raw = np.frombuffer(buf, dtype=np.uint8, count=stride * count, offset=off)
        raw = raw.reshape(count, stride)[:, :itemsize * n]
        arr = raw.copy().view(dt).reshape(count, n)
    return arr


def load(path, uv_set='TEXCOORD_0', mesh_filter=None, material_filter=None):
    """Concatenate primitives into one (pos, uv, tris).

    CS2 weapon models ship SEVERAL bodies in one file - e.g. the AK has `body_legacy`
    (the CS:GO UV layout, used by legacy-model skins like Case Hardened) and `body_hd`
    (a new 0-1 layout) - plus tiny `sticker_gaps` primitives. Loading them all at once
    renders two overlapping weapons, so callers must pick.
    """
    g = json.load(open(path))
    base = os.path.dirname(path)
    bufs = _buffers(g, base)
    P, U, T = [], [], []
    voff = 0
    for mesh in g.get('meshes', []):
        if mesh_filter and mesh_filter not in (mesh.get('name') or ''):
            continue
        for prim in mesh.get('primitives', []):
            at = prim['attributes']
            if 'POSITION' not in at or uv_set not in at:
                continue
            if material_filter is not None:
                mat = g['materials'][prim['material']].get('name') if 'material' in prim else None
                if mat != material_filter:
                    continue
            p = accessor(g, bufs, at['POSITION']).astype(np.float64)
            u = accessor(g, bufs, at[uv_set]).astype(np.float64)
            if 'indices' in prim:
                idx = accessor(g, bufs, prim['indices']).reshape(-1).astype(np.int64)
            else:
                idx = np.arange(len(p), dtype=np.int64)
            # Compact to the vertices this primitive's own triangles reference. CS2 packs
            # several bodies into one vertex buffer, so a body_legacy primitive can index
            # a fraction of it - the SSG 08's is 41459 vertices for 6851 triangles - and
            # the strays would otherwise widen the packed bounding box and the object-space
            # box the spray styles project through.
            tri = idx.reshape(-1, 3)
            used = np.unique(tri)
            if len(used) < len(p):
                remap = np.zeros(len(p), np.int64)
                remap[used] = np.arange(len(used))
                p, u, tri = p[used], u[used], remap[tri]
            P.append(p); U.append(u); T.append(tri + voff)
            voff += len(p)
    if not P:
        raise RuntimeError('no usable primitives in ' + path)
    return (np.concatenate(P), np.concatenate(U), np.concatenate(T),
            dict(nverts=voff, ntris=sum(len(t) for t in T),
                 meshes=len(g.get('meshes', [])), prims=len(T)))


def load_by_material(path, uv_set='TEXCOORD_0', mesh_filter=None):
    """Like load(), but returns {material: (pos, uv, tris)} with each group compacted.

    CS2's glove worldmodel puts the left and right hands in one vertex buffer and separates
    them only by which primitive indexes them, so splitting the pair by a coordinate
    threshold does not work - it cuts through both hands and drags the wrist geometry into
    a spike. Compact each primitive to the vertices its own triangles actually reference.
    """
    g = json.load(open(path))
    base = os.path.dirname(path)
    bufs = _buffers(g, base)
    out = {}
    for mesh in g.get('meshes', []):
        if mesh_filter and mesh_filter not in (mesh.get('name') or ''):
            continue
        for prim in mesh.get('primitives', []):
            at = prim['attributes']
            if 'POSITION' not in at or uv_set not in at or 'indices' not in prim:
                continue
            mat = g['materials'][prim['material']].get('name') if 'material' in prim else None
            p = accessor(g, bufs, at['POSITION']).astype(np.float64)
            u = accessor(g, bufs, at[uv_set]).astype(np.float64)
            idx = accessor(g, bufs, prim['indices']).reshape(-1).astype(np.int64)
            used = np.unique(idx)
            remap = -np.ones(len(p), np.int64)
            remap[used] = np.arange(len(used))
            out[mat] = (p[used], u[used], remap[idx].reshape(-1, 3))
    return out


if __name__ == '__main__':
    import sys
    p, u, t, info = load(sys.argv[1])
    print(info)
    print('pos min', p.min(0).round(3), 'max', p.max(0).round(3))
    print('uv  u [%.4f, %.4f]  v [%.4f, %.4f]' % (u[:, 0].min(), u[:, 0].max(),
                                                  u[:, 1].min(), u[:, 1].max()))
    print('uv in [0,1]: u %.1f%%  v %.1f%%' % (
        100 * np.mean((u[:, 0] >= -0.01) & (u[:, 0] <= 1.01)),
        100 * np.mean((u[:, 1] >= -0.01) & (u[:, 1] <= 1.01))))
