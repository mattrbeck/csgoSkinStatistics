#!/usr/bin/env python3
"""Add both bodies of every gun, real normals and every drawn part to the pack.

    python tools/build_pack2.py [weapon ...]

The August pack carried one mesh per weapon: the legacy body's one paintable material, with
positions and UVs only. CS2 draws a finish on one of two bodies (`body_legacy` for kits flagged
use_legacy_model, `body_hd` for the rest), and a body is more than its paintable material: the
SSG 08's scope, the AUG's, lenses and shells are separate materials.

This reads the models decompiled by pipeline/allskins/extract_depot.sh and writes, beside the
old pack's files (which it leaves alone):

    pack/catalog2.json            the old catalogue plus, per gun and knife, `bodies` and `box`
    pack/mesh2/<key>.<body>.bin   zlib of: positions u16x3, UVs u16x2, normals i16x3, position-map
                                  values u16x3 (all per vertex), then indices (u16, or u32 past
                                  65535 vertices)
    pack/tex/<sha1>.png           the bodies' own textures, content-addressed like the rest

A body is a list of parts, paintable ones first. A paintable part carries its composite inputs
(AO/cavity/paint-blend, masks, UV scale, weapon length) exactly as the old pack's single mesh
did; the others are drawn as the bare material. `box` is the old mesh's bounding box in Source
inches: the icon placements in iconfit.json were fitted against its centre, and both bodies
share the model's frame, so they share the placement.

A weapon the August catalogue does not have (LATER: the Zeus x27, which only took finishes
since) starts from a record made here, with no finishes yet: run add_kits.py for those.

Run tools/cs2tex.py afterwards, also after rebuilding only some weapons: this rewrites every
kit and every rebuilt part from the old catalogue, which drops what cs2tex.py adds to them
(each finish's roughness and normal maps, each body's occlusion map).
"""
import glob, hashlib, io, json, os, sys, zlib
from multiprocessing import Pool
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
RENDER = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(RENDER, '..', 'pipeline', 'allskins'))
sys.path.insert(0, os.path.join(RENDER, '..', 'pipeline'))
import vdf  # noqa: E402
import gltf as gltflib  # noqa: E402
sys.path.insert(0, HERE)
import exr  # noqa: E402
import iconpose  # noqa: E402

Image.MAX_IMAGE_PIXELS = None
EXTRACT = os.environ.get('CS2_EXTRACT', os.path.expanduser('~/code/cs2-depot/extract'))
GAME = os.path.join(EXTRACT, 'game')
PACK = os.path.realpath(os.path.join(RENDER, '..', 'pack'))
SIZE = 1024
INCH = 0.0254
SKIP_MATERIALS = {'sticker_gaps'}
LATER = ['weapon_taser']      # guns that the old catalogue does not know
# A counter whose digits are cut out by its picture's transparency, a column of it per reading: how far along that column is.
# The Zeus's charge meter, as its material has it while the gun is loaded (g_vTexCoordOffset: $ent_ammo ? .9): 100, in green.
METERS = {'weapon_pist_taser_chargemeter': 0.9}


# ---- textures --------------------------------------------------------------------------

def area_resize(a, n):
    """Per-channel area average; never PIL's RGBA resize, which premultiplies by an alpha that
    is data here (pack_all.py has the long version of why)."""
    h, w = a.shape[:2]
    while h > n and h % 2 == 0 and w % 2 == 0 and h // 2 >= n:
        a = a.astype(np.float64).reshape(h // 2, 2, w // 2, 2, -1).mean(axis=(1, 3)).round().clip(0, 255).astype(np.uint8)
        h, w = a.shape[:2]
    if (h, w) != (n, n):
        a = np.asarray(Image.fromarray(a).resize((n, n), Image.BILINEAR))
    return a


def tex_job(job):
    src, size, mode = job
    try:
        a = np.asarray(Image.open(src).convert('RGBA'))
        if max(a.shape[:2]) > size:
            a = area_resize(a, size)
        buf = io.BytesIO()
        Image.fromarray(a).convert(mode).save(buf, 'PNG', optimize=True)
        data = buf.getvalue()
        return job, hashlib.sha1(data).hexdigest()[:16] + '.png', data
    except Exception as e:      # noqa: BLE001 - report and carry on; one bad texture is one part
        return job, None, str(e).encode()


def convert(jobs):
    cache_path = os.path.join(PACK, '.texcache2.json')
    cache = json.load(open(cache_path)) if os.path.exists(cache_path) else {}
    out, todo = {}, []
    for j in sorted(set(jobs)):
        st = os.stat(j[0])
        key = '%s|%d|%d|%d|%s' % (j[0], st.st_size, int(st.st_mtime), j[1], j[2])
        hit = cache.get(key)
        if hit and os.path.exists(os.path.join(PACK, 'tex', hit)):
            out[j] = hit
        else:
            todo.append((j, key))
    print('textures: %d cached, %d to convert' % (len(out), len(todo)), flush=True)
    keyof = dict(todo)
    with Pool(8) as pool:
        for job, name, data in pool.imap_unordered(tex_job, [j for j, _ in todo], chunksize=2):
            if name is None:
                print('  texture failed:', job[0], data[:100])
                continue
            path = os.path.join(PACK, 'tex', name)
            if not os.path.exists(path):
                open(path, 'wb').write(data)
            out[job] = name
            cache[keyof[job]] = name
    json.dump(cache, open(cache_path, 'w'))
    return out


# ---- what the game files say ------------------------------------------------------------

def composite_inputs():
    """material name -> its composite inputs, for both generations."""
    out = {}
    for path in glob.glob(os.path.join(GAME, '**', '*_composite_inputs.vmat'), recursive=True):
        d = vdf.parse(open(path, encoding='utf-8', errors='replace').read())['Layer0']
        ref = (d.get('MaterialLayers') or {}).get('MaterialLayerReference_1')
        if not ref:
            continue
        mat = os.path.splitext(os.path.basename(ref.replace('\\', '/')))[0]
        rel = os.path.relpath(path, GAME)
        rec = dict(uvscale=float(d.get('g_flUvScale1', 1.0)), length=float(d.get('g_flWeaponLength1', 1.0)),
                   gen='legacy' if rel.startswith('materials/models/weapons/customization') else 'hd',
                   separate=d.get('F_SEPARATE_CHANNEL_INPUTS') == '1', vmat=rel)
        for k, name in (('ao', 'TextureAmbientOcclusion'), ('masks', 'TextureMasks'), ('pos', 'TexturePosition'), ('surface', 'TextureSurface'), ('color', 'TextureColor')):
            p = os.path.join(GAME, d[name]) if d.get(name) else None
            rec[k] = p if p and os.path.exists(p) else None
        out.setdefault(mat, rec)      # the SSG 08 ships its new inputs twice, identically
    return out


def material_textures(g, base, mat_index):
    m = g['materials'][mat_index]
    pbr = m.get('pbrMetallicRoughness', {})

    def img(t):
        if not t:
            return None
        p = os.path.join(base, g['images'][g['textures'][t['index']]['source']]['uri'])
        return p if os.path.exists(p) else None
    return dict(base=img(pbr.get('baseColorTexture')), exponent=img(pbr.get('metallicRoughnessTexture')),
                normal=img(m.get('normalTexture')), occ=img(m.get('occlusionTexture')))


def lit(u, tri, src, shift):
    """A meter's corners moved to its reading's column, and of its segments (each lies on one texel) those that are on."""
    a = np.asarray(Image.open(src).convert('RGBA'))[..., 3]; h, w = a.shape
    u = u + [shift, 0.0]; at = u[tri[:, 0]]
    return u, tri[a[(at[:, 1] * h).astype(int) % h, (at[:, 0] * w).astype(int) % w] > 127]


def flat(rgb):
    """A picture of one colour, in the pack."""
    buf = io.BytesIO(); Image.new('RGB', (4, 4), rgb).save(buf, 'PNG', optimize=True)
    name = hashlib.sha1(buf.getvalue()).hexdigest()[:16] + '.png'; path = os.path.join(PACK, 'tex', name)
    if not os.path.exists(path):
        open(path, 'wb').write(buf.getvalue())
    return name


def icon_pose(g, bufs, at, p, n, pose, old=None):
    """Positions and normals in the model's `inventory_icon` pose (tools/iconpose.py), and, where
    the weapon has one, in the earlier pose most of its icons were drawn with (tools/oldpose.py:
    a rigid move of each group of bones on top of the current pose)."""
    if not pose:
        return p, n, None, None
    dom = None
    if 'JOINTS_0' in at and g.get('skins'):
        names = [g['nodes'][j].get('name') for j in g['skins'][0]['joints']]
        mats = np.stack([pose[k] for k in names])
        j = gltflib.accessor(g, bufs, at['JOINTS_0']).astype(np.int64)
        raw = gltflib.accessor(g, bufs, at['WEIGHTS_0'])
        w = raw.astype(np.float64) / (np.iinfo(raw.dtype).max if raw.dtype.kind in 'ui' else 1.0)
        w /= np.maximum(w.sum(1, keepdims=True), 1e-9)
        b = np.einsum('vk,vkij->vij', w, mats[j])
        dom = [names[k] for k in j[np.arange(len(j)), w.argmax(1)]]
    else:
        b = np.broadcast_to(pose.get('weapon', np.eye(4)), (len(p), 4, 4))
    pp, nn = np.einsum('vij,vj->vi', b[:, :3, :3], p) + b[:, :3, 3], np.einsum('vij,vj->vi', b[:, :3, :3], n)
    if not old:
        return pp, nn, None, None
    po, no = pp.copy(), nn.copy()
    left = np.array([d.endswith('_l') for d in dom]) if dom is not None else np.zeros(len(p), bool)
    for grp in old['groups']:
        m, sel = np.array(grp['matrix']), (left if grp['suffix'] == '_l' else ~left)
        po[sel] = pp[sel] @ m[:3, :3].T + m[:3, 3]
        no[sel] = nn[sel] @ m[:3, :3].T
    return pp, nn, po, no


def read_body(path, body, cls, inputs, pose=None, old=None):
    """One body: its parts in draw order (paintable first), compacted and concatenated."""
    g = json.load(open(path))
    base = os.path.dirname(path)
    bufs = gltflib._buffers(g, base)
    parts = []
    for mesh in g.get('meshes', []):
        if not (mesh.get('name') or '').endswith('body_' + body):
            continue
        for prim in mesh['primitives']:
            at = prim['attributes']
            mat = g['materials'][prim['material']]['name'] if 'material' in prim else None
            if mat in SKIP_MATERIALS or 'POSITION' not in at or 'TEXCOORD_0' not in at:
                continue
            p = gltflib.accessor(g, bufs, at['POSITION']).astype(np.float64)
            u = gltflib.accessor(g, bufs, at['TEXCOORD_0']).astype(np.float64)
            n = gltflib.accessor(g, bufs, at['NORMAL']).astype(np.float64) if 'NORMAL' in at else np.zeros_like(p)
            tri = gltflib.accessor(g, bufs, prim['indices']).reshape(-1, 3).astype(np.int64)
            t = material_textures(g, base, prim['material'])
            if mat in METERS:
                u, tri = lit(u, tri, t['base'], METERS[mat])
            pp, n, po, no = icon_pose(g, bufs, at, p, n, pose, old)
            used = np.unique(tri)
            remap = np.zeros(len(p), np.int64)
            remap[used] = np.arange(len(used))
            ci = inputs.get(mat)
            paint = bool(ci) and (cls == 'knife' or ci['gen'] == body)
            parts.append(dict(mat=mat, p=p[used], pp=pp[used], u=u[used], n=n[used], tri=remap[tri], paint=paint,
                              po=None if po is None else po[used], no=None if no is None else no[used],
                              ci=ci if paint else None, tex=t))
    parts.sort(key=lambda q: not q['paint'])
    return parts


# The game's baked position map, which the spray and airbrush styles project the pattern
# through, holds 0.5 + M (p - c) / L per texel: p the model-space position, L the material's
# g_flWeaponLength1, c the model's centre, and M the axes (lateral, backward, up). Measured on
# every weapon: with glTF axes (x lateral, y up, z forward) that is (x, -z, y).
POS_AXES = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float64)


def bilinear(img, uv):
    h, w = img.shape[:2]
    x = np.mod(uv[:, 0], 1.0) * w - 0.5; y = np.mod(uv[:, 1], 1.0) * h - 0.5
    x0 = np.floor(x).astype(int); y0 = np.floor(y).astype(int); fx = (x - x0)[:, None]; fy = (y - y0)[:, None]
    g = lambda yy, xx: img[np.mod(yy, h), np.mod(xx, w)]
    return (g(y0, x0) * (1 - fx) + g(y0, x0 + 1) * fx) * (1 - fy) + (g(y0 + 1, x0) * (1 - fx) + g(y0 + 1, x0 + 1) * fx) * fy


BARY = np.array([[0.6, 0.2, 0.2], [0.2, 0.6, 0.2], [0.2, 0.2, 0.6]])


def pos_frame(q):
    """What the game's position map holds for this part, per vertex, and the frame the rule
    predicts. Most weapons follow the rule to four decimal places, but not all: a Butterfly
    Knife's map was baked in another pose than the model's, and several knives share an input
    material whose length is not theirs. So the mesh carries the map's own value at each vertex,
    which is exactly what the game samples - read inside each triangle and extended to its
    corners, because a texel on an island's edge can belong to the neighbouring island."""
    L = q['ci']['length'] * INCH
    mp = q['p'] @ POS_AXES.T
    centre = (mp.min(0) + mp.max(0)) / 2
    rule = mp / L + (0.5 - centre / L)
    resid, obj = [None, None, None], rule
    if q['ci']['pos']:
        img, names = exr.read(q['ci']['pos'])
        img = img[:, :, [names.index(c) for c in 'RGB']].astype(np.float64)
        tri, uv = q['tri'], q['u']
        pts = np.einsum('jk,tkc->tjc', BARY, uv[tri])                       # three points inside each triangle
        smp = bilinear(img, pts.reshape(-1, 2)).reshape(-1, 3, 3)
        corner = np.einsum('kj,tjc->tkc', np.linalg.inv(BARY), smp)        # the map is linear across a triangle
        flat, val = tri.reshape(-1), corner.reshape(-1, 3)
        n = np.bincount(flat, minlength=len(mp)).astype(np.float64)
        mean = np.stack([np.bincount(flat, val[:, i], len(mp)) for i in range(3)], 1) / np.maximum(n, 1)[:, None]
        keep = (np.abs(val - mean[flat]).max(1) < 0.02).astype(np.float64)   # drop a triangle that disagrees with the rest
        n2 = np.bincount(flat, keep, len(mp))
        mean2 = np.stack([np.bincount(flat, val[:, i] * keep, len(mp)) for i in range(3)], 1) / np.maximum(n2, 1)[:, None]
        obj = np.where((n2 > 0)[:, None], mean2, np.where((n > 0)[:, None], mean, rule))
        r = obj - mp / L
        off = np.median(r, 0)
        resid = [round(float(x), 4) for x in np.median(np.abs(r - off), 0)]
    return obj, dict(length=round(L, 6), resid=resid)


def pack_body(parts, pk='pp', nk='n'):
    P = np.concatenate([q[pk] for q in parts])       # drawn in the icon pose; the position map was baked in the bind pose
    U = np.concatenate([q['u'] for q in parts])
    N = np.concatenate([q[nk] for q in parts])
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)
    tris, first, off, recs, objs = [], 0, 0, [], []
    for q in parts:
        tris.append(q['tri'] + off)
        recs.append(dict(mat=q['mat'], first=first, count=int(q['tri'].size), paint=q['paint']))
        if q['paint']:
            o, recs[-1]['posmap'] = pos_frame(q)
        else:
            o = np.zeros_like(q['p'])
        objs.append(o)
        first += int(q['tri'].size)
        off += len(q['p'])
    T = np.concatenate(tris)
    nv = len(P)
    pmin, pmax, umin, umax = P.min(0), P.max(0), U.min(0), U.max(0)
    pq = np.round((P - pmin) / np.where(pmax > pmin, pmax - pmin, 1.0) * 65535).astype('<u2')
    uq = np.round((U - umin) / np.where(umax > umin, umax - umin, 1.0) * 65535).astype('<u2')
    nq = np.round(N * 32767).astype('<i2')
    O = np.concatenate(objs)
    omin, omax = O.min(0), O.max(0)
    oq = np.round((O - omin) / np.where(omax > omin, omax - omin, 1.0) * 65535).astype('<u2')
    wide = nv > 65535
    raw = pq.tobytes() + uq.tobytes() + nq.tobytes() + oq.tobytes() + T.astype('<u4' if wide else '<u2').tobytes()
    meta = dict(nv=nv, nt=len(T), idx=32 if wide else 16, pmin=pmin.tolist(), pmax=pmax.tolist(),
                umin=umin.tolist(), umax=umax.tolist(),
                # the position map's value at each vertex travels with the mesh, quantised over this box
                omin=[round(float(x), 6) for x in omin], omax=[round(float(x), 6) for x in omax])
    return zlib.compress(raw, 9), meta, recs


def old_box(meta):
    """The old mesh's bounding box in Source inches (x forward, y left, z up)."""
    om = np.array(meta['obj']['mat']).reshape(3, 3).T if 'obj' in meta else np.eye(3)
    c = np.array([[meta['pmin'][0] if not i & 1 else meta['pmax'][0], meta['pmin'][1] if not i & 2 else meta['pmax'][1],
                   meta['pmin'][2] if not i & 4 else meta['pmax'][2]] for i in range(8)])
    obj = c @ om.T
    s = np.stack([obj[:, 2], obj[:, 0], obj[:, 1]], axis=1) / INCH
    return [[round(float(x), 4) for x in s.min(0)], [round(float(x), 4) for x in s.max(0)]]


def later(cam, names, inputs):
    """The catalogue's record for a gun it lacks: a name, the old mesh's bounding box (here the
    body's own, in the bind pose) and the paintable material's scale and length."""
    parts = read_body(os.path.join(GAME, cam['model'].replace('.vmdl', '.gltf')), 'hd', 'gun', inputs)
    p = np.concatenate([q['p'] for q in parts])
    ci = parts[0]['ci']
    return dict(label=names[str(cam['defindex'])], defindex=str(cam['defindex']), cls='gun', skins=[], uvscale=ci['uvscale'], length=ci['length'],
                meta=dict(pmin=p.min(0).tolist(), pmax=p.max(0).tolist()))


def main():
    only = set(sys.argv[1:])
    cat = json.load(open(os.path.join(PACK, 'catalog.json')))
    cams = json.load(open(os.path.join(RENDER, 'iconcams.json')))
    ig = vdf.parse(open(os.path.join(EXTRACT, 'cs2out', 'scripts', 'items', 'items_game.txt'), encoding='utf-8', errors='replace').read())['items_game']
    legacy = {k for k, v in ig['paint_kits'].items() if isinstance(v, dict) and v.get('use_legacy_model') == '1'}
    inputs = composite_inputs()
    olds = json.load(open(os.path.join(RENDER, 'iconpose_old.json'))) if os.path.exists(os.path.join(RENDER, 'iconpose_old.json')) else {}
    os.makedirs(os.path.join(PACK, 'mesh2'), exist_ok=True)

    prev = json.load(open(os.path.join(PACK, 'catalog2.json'))) if only and os.path.exists(os.path.join(PACK, 'catalog2.json')) else None
    names = json.load(open(os.path.join(RENDER, '..', '..', '..', 'const.json')))['items']
    for key in LATER:
        if key not in cat['weapons']:
            had = prev and prev['weapons'].get(key)
            cat['weapons'][key] = dict(later(cams[key], names, inputs), skins=had['skins'] if had else [])
    weapons, bodies_raw, jobs = {}, {}, []
    for key, w in sorted(cat['weapons'].items()):
        if w['cls'] == 'glove' or (only and key not in only):
            weapons[key] = prev['weapons'][key] if prev and key in prev['weapons'] else w
            continue
        path = os.path.join(GAME, cams[key]['model'].replace('.vmdl', '.gltf'))
        pose = iconpose.skin_matrices(iconpose.model_gltf(cams[key]['model']))
        if pose is None:
            print('  %s: no icon pose' % key)
        for body in ('legacy', 'hd'):
            parts = read_body(path, body, w['cls'], inputs, pose, olds.get(key))
            if not parts:
                continue
            if not parts[0]['paint']:
                print('  %s %s: no paintable part (%s)' % (key, body, [q['mat'] for q in parts]))
            bodies_raw[(key, body)] = parts
            for q in parts:
                t = q['tex']
                # What shows under and around the paint is the composite inputs' own colour
                # texture. For most weapons it is the bare material's; ten name another (the
                # Bowie's handle is olive on the plain knife and black under any finish).
                if q['paint'] and q['ci'].get('color'):
                    t['base'] = q['ci']['color']
                jobs += [(t[k], SIZE, 'RGB') for k in ('base', 'exponent', 'normal') if t[k]]
                if q['paint']:
                    jobs += [(q['ci']['ao'], SIZE, 'RGBA'), (q['ci']['masks'], SIZE, 'RGB')]
                elif t['occ']:
                    jobs.append((t['occ'], SIZE // 2, 'RGB'))
    tex = convert(jobs)

    for (key, body), parts in bodies_raw.items():
        w = cat['weapons'][key]
        blob, meta, recs = pack_body(parts)
        name = f'mesh2/{key}.{body}.bin'
        open(os.path.join(PACK, name), 'wb').write(blob)
        for rec, q in zip(recs, parts):
            t = q['tex']
            rec['tex'] = {k: tex.get((t[k], SIZE, 'RGB')) for k in ('base', 'exponent', 'normal') if t[k]}
            if q['paint']:
                rec.update(uvscale=q['ci']['uvscale'], length=q['ci']['length'])
                rec['tex'].update(ao=tex.get((q['ci']['ao'], SIZE, 'RGBA')), masks=tex.get((q['ci']['masks'], SIZE, 'RGB')))
            elif t['occ']:
                rec['tex']['ao'] = tex.get((t['occ'], SIZE // 2, 'RGB'))
            if q['mat'] in METERS:
                rec['tex']['exponent'] = flat((255, 0, 0))      # its material has no light on it at all; the nearest here is plain, rough and no metal
        was = prev['weapons'].get(key, {}).get('bodies', {}).get(body) if prev else None
        for rec, o in zip(recs, was['parts'] if was else []):       # a partial rebuild keeps what tools/cs2tex.py added to a part
            if o.get('mat') == rec['mat']:
                rec['tex'] = dict(o.get('tex', {}), **rec['tex'])
                for k, v in o.items():
                    rec.setdefault(k, v)
        out = weapons.setdefault(key, dict(w, box=old_box(w['meta']), bodies={}))
        out['bodies'][body] = dict(mesh=name, parts=recs, posed=True, **meta)
        if parts[0].get('po') is not None:       # the same body in the pose its older icons were drawn with
            blob2, meta2, _ = pack_body(parts, 'po', 'no')
            open(os.path.join(PACK, f'mesh2/{key}.{body}.old.bin'), 'wb').write(blob2)
            out['bodies'][body]['old'] = dict(mesh=f'mesh2/{key}.{body}.old.bin', **meta2)
        print('  %-26s %-6s %6d verts %6d tris %5d kB  %s' % (key, body, meta['nv'], meta['nt'] // 1, len(blob) // 1024,
              ' '.join(('*' if r['paint'] else '') + r['mat'] for r in recs)), flush=True)

    # a partial rebuild keeps the finishes as they stand (tools/cs2tex.py adds textures to them afterwards)
    kits = prev['kits'] if prev else {k: dict(v, legacy=k in legacy) for k, v in cat['kits'].items()}
    # ... and the shared textures it added (CS2's own grunge image)
    json.dump(dict(cat, version=2, weapons=weapons, kits=kits, texsize2=SIZE, shared=dict(cat['shared'], **(prev['shared'] if prev else {}))),
              open(os.path.join(PACK, 'catalog2.json'), 'w'))
    guns = [w for w in weapons.values() if w.get('bodies') and w['cls'] == 'gun']
    pairs = sum(len(w['skins']) for w in weapons.values() if w['cls'] != 'glove')
    hd = sum(1 for w in guns for k in w['skins'] if k in kits and not kits[k]['legacy'] and 'hd' in w['bodies'])
    print('%d guns with bodies (%d with both), %d knife/gun pairs, %d of them on the remodelled body' % (
        len(guns), sum('hd' in w['bodies'] and 'legacy' in w['bodies'] for w in guns), pairs, hd))


if __name__ == '__main__':
    main()
