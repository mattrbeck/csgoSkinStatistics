"""Build the asset pack the viewer streams from.

The old demo was one self-contained HTML file with eight weapons and four finishes base64'd
into it, at 12 MB. Sixty-two weapons and twelve hundred finishes cannot go in a file - the
patterns alone are several hundred megabytes - so the viewer now fetches what the two
dropdowns actually select, and this builds what it fetches:

    pack/catalog.json     weapons, kits and which kits each weapon can wear
    pack/mesh/<key>.bin   quantised positions/UVs/indices, zlib'd (as before, just not b64)
    pack/tex/<sha1>.png   every texture, content-addressed so shared art is stored once

Content addressing matters more than it looks: 1218 kits reference only ~800 distinct
pattern files, and the bespoke skins share default masks and AO between them.
"""
import os, sys, json, zlib, hashlib, io, math, shutil
from multiprocessing import Pool
TMP = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TMP); sys.path.insert(0, os.path.dirname(TMP))
import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
OUT = '/Users/matt/code/csgoSkinStatistics/docs/prototypes/pack'
TEXSIZE = 512
PATSIZE = 512


def area_resize(a, n):
    """Per-channel area average. NEVER PIL's RGBA resize: it premultiplies, and on these
    data textures alpha is a mask that is zero over most of the sheet, so the colour comes
    back as saturated speckle wherever alpha is low."""
    h, w = a.shape[:2]
    if h == n and w == n:
        return a
    if h < n or w < n:
        im = Image.fromarray(a).resize((n, n), Image.BILINEAR)
        return np.asarray(im)
    while h > n and h % 2 == 0 and w % 2 == 0 and h // 2 >= n:
        a = a.astype(np.float64).reshape(h // 2, 2, w // 2, 2, -1).mean(axis=(1, 3))
        a = a.round().clip(0, 255).astype(np.uint8)
        h, w = a.shape[:2]
    if (h, w) != (n, n):
        a = np.asarray(Image.fromarray(a).resize((n, n), Image.BILINEAR))
    return a


def put_tex(src, size, mode, cache):
    """Downsample `src` and store it under the hash of its bytes. Returns the file name."""
    key = (src, size, mode)
    if key in cache:
        return cache[key]
    a = np.asarray(Image.open(src).convert('RGBA'))
    a = area_resize(a, size)
    im = Image.fromarray(a).convert(mode)
    buf = io.BytesIO()
    im.save(buf, 'PNG', optimize=True)
    data = buf.getvalue()
    name = hashlib.sha1(data).hexdigest()[:16] + '.png'
    path = f'{OUT}/tex/{name}'
    if not os.path.exists(path):
        open(path, 'wb').write(data)
    cache[key] = name
    return name


def _tex_job(args):
    src, size, mode = args
    try:
        a = np.asarray(Image.open(src).convert('RGBA'))
        a = area_resize(a, size)
        im = Image.fromarray(a).convert(mode)
        buf = io.BytesIO()
        im.save(buf, 'PNG', optimize=True)
        data = buf.getvalue()
        name = hashlib.sha1(data).hexdigest()[:16] + '.png'
        return args, name, data
    except Exception as e:
        return args, None, str(e).encode()


CACHE = f'{OUT}/.texcache.json'


def put_many(jobs, procs=6):
    """Convert a batch of textures in parallel. Returns {(src,size,mode): filename}.

    Conversion is the slow half of a build - 1500-odd PNGs, most of them 2048 square - so
    the source file's identity (path, size, mtime) is remembered against the name its
    output landed under. Rebuilding after a catalogue change then costs nothing.
    """
    out = {}
    jobs = sorted({j for j in set(jobs) if j[0]})
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    todo = []
    for j in jobs:
        try:
            st = os.stat(j[0])
        except OSError:
            continue
        key = '%s|%d|%d|%d|%s' % (j[0], st.st_size, int(st.st_mtime), j[1], j[2])
        hit = cache.get(key)
        if hit and os.path.exists(f'{OUT}/tex/{hit}'):
            out[j] = hit
        else:
            todo.append((j, key))
    print('  %d cached, %d to convert' % (len(out), len(todo)), flush=True)
    jobs = [j for j, _ in todo]
    keyof = dict(todo)
    with Pool(procs) as p:
        for args, name, data in p.imap_unordered(_tex_job, jobs, chunksize=4):
            if name is None:
                print('  texture failed: %s (%s)' % (args[0], data[:120].decode('utf8', 'replace')))
                continue
            path = f'{OUT}/tex/{name}'
            if not os.path.exists(path):
                open(path, 'wb').write(data)
            out[args] = name
            cache[keyof[args]] = name
    json.dump(cache, open(CACHE, 'w'))
    return out


def pack_mesh(key):
    """Positions, UVs and indices in the demo's basis, quantised to 16 bits."""
    import render3
    pos, uv, tris, info = render3.mesh(key)
    p = np.stack([pos[:, 2], -pos[:, 1], pos[:, 0]], axis=1)
    obj = info.get('pos_object')
    om = None
    if obj is not None:
        # The spray styles project through OBJECT space, which this basis has rotated away.
        # Rather than ship a second position per vertex, ship the rotation that undoes it:
        # the whole chain is linear, so one 3x3 recovers the model's own frame in the
        # vertex shader. Solved rather than composed, because the chain is assembled in
        # three different places.
        m, *_ = np.linalg.lstsq(p, obj, rcond=None)
        resid = float(np.abs(p @ m - obj).max())
        lo, hi = obj.min(0), obj.max(0)
        om = dict(mat=[round(float(x), 6) for x in m.T.reshape(-1)],
                  min=[round(float(x), 5) for x in lo],
                  span=round(float(np.max(hi - lo)), 5), resid=round(resid, 5))
    nv, nt = len(p), len(tris)
    if nv >= 65536:
        raise ValueError('%s has %d verts, too many for 16-bit indices' % (key, nv))
    pmin, pmax = p.min(0), p.max(0)
    umin, umax = uv.min(0), uv.max(0)
    span_p = np.where(pmax > pmin, pmax - pmin, 1.0)
    span_u = np.where(umax > umin, umax - umin, 1.0)
    pq = np.round((p - pmin) / span_p * 65535).astype('<u2')
    uq = np.round((uv - umin) / span_u * 65535).astype('<u2')
    raw = pq.tobytes() + uq.tobytes() + tris.astype('<u2').tobytes()
    meta = dict(nv=nv, nt=nt, pmin=pmin.tolist(), pmax=pmax.tolist(),
                umin=umin.tolist(), umax=umax.tolist())
    if om:
        meta['obj'] = om
    return zlib.compress(raw, 9), meta


STYLE_NAMES = {1: 'Solid', 2: 'Hydrographic', 3: 'Spray-Paint', 4: 'Anodized',
               5: 'Anodized Multicolored', 6: 'Anodized Airbrushed', 7: 'Custom Paint',
               8: 'Patina', 9: 'Gunsmith', 10: 'Gunsmith (CS2)'}


def pack_glove_mesh(gpath, prefix):
    import gloves_all, zlib as _z
    p, uv, tris = gloves_all.pose(gpath, prefix)
    nv, nt = len(p), len(tris)
    if nv >= 65536:
        raise ValueError('%s has %d verts' % (prefix, nv))
    pmin, pmax = p.min(0), p.max(0)
    umin, umax = uv.min(0), uv.max(0)
    span_p = np.where(pmax > pmin, pmax - pmin, 1.0)
    span_u = np.where(umax > umin, umax - umin, 1.0)
    pq = np.round((p - pmin) / span_p * 65535).astype('<u2')
    uq = np.round((uv - umin) / span_u * 65535).astype('<u2')
    raw = pq.tobytes() + uq.tobytes() + tris.astype('<u2').tobytes()
    meta = dict(nv=nv, nt=nt, pmin=pmin.tolist(), pmax=pmax.tolist(),
                umin=umin.tolist(), umax=umax.tolist())
    return _z.compress(raw, 9), meta


def build(only_weapons=None, procs=6):
    import register, orient_icons, render3
    os.makedirs(f'{OUT}/tex', exist_ok=True)
    os.makedirs(f'{OUT}/mesh', exist_ok=True)
    catalog = json.load(open(f'{TMP}/catalog.json'))
    weapons, kits = register.register(catalog)
    orient = orient_icons.resolve(catalog, weapons, kits)

    # ---- textures, in one parallel batch -----------------------------------------
    jobs = []
    for key, w in weapons.items():
        if w['cls'] == 'glove' or (only_weapons and key not in only_weapons):
            continue
        wp = render3.WEAPONS[key]
        jobs += [(wp['base'], TEXSIZE, 'RGB'), (wp['ao'], TEXSIZE, 'RGBA'),
                 (wp['masks'], TEXSIZE, 'RGB'), (wp['exponent'], TEXSIZE, 'RGB')]
    for k in kits.values():
        # The pattern's ALPHA is data, not transparency: it carries the cut-through for
        # styles 2/5/7/9 and doubles as the paint exponent. It has to survive as RGBA.
        jobs.append((k['pattern'], PATSIZE, 'RGBA'))
        if k.get('masks'):
            jobs.append((k['masks'], TEXSIZE, 'RGB'))
        if k.get('ao'):
            jobs.append((k['ao'], TEXSIZE, 'RGBA'))
    import gloves_all
    gmodels, gkits = gloves_all.discover(catalog)
    for k in gkits.values():
        # The ID mask's alpha is a palette INDEX. Averaging neighbouring texels - which any
        # ordinary downsample does - lands between two bands and so names a third palette
        # entry belonging to neither, which is what turned the gloves uniformly grey the
        # first time. It ships at full size and is sampled NEAREST.
        jobs.append((k['mask'], TEXSIZE, 'RGBA'))
        jobs.append((k['ao'], TEXSIZE, 'RGBA'))
        if k.get('pattern'):
            jobs.append((k['pattern'], PATSIZE, 'RGBA'))
    shared = {'wear': (f'{TMP}/../raw/paint_wear.png', 512, 'RGB'),
              'grunge': (f'{TMP}/../raw/gun_grunge.png', 512, 'RGB')}
    jobs += [v for v in shared.values() if os.path.exists(v[0])]
    print('converting %d distinct textures...' % len(set(jobs)), flush=True)
    tex = put_many(jobs, procs)

    # ---- meshes -------------------------------------------------------------------
    out_weapons, skipped = {}, {}
    for key, w in sorted(weapons.items()):
        if w['cls'] == 'glove' or (only_weapons and key not in only_weapons):
            continue
        wp = render3.WEAPONS[key]
        try:
            blob, meta = pack_mesh(key)
        except Exception as e:
            skipped[key] = '%s: %s' % (type(e).__name__, e)
            continue
        open(f'{OUT}/mesh/{key}.bin', 'wb').write(blob)
        o = orient.get(key, dict(yaw=0.0, roll=math.pi, pitch=0.08))
        out_weapons[key] = dict(
            label=w['display'], defindex=w['defindex'], cls=w['cls'],
            uvscale=wp['uvscale'], length=wp['length'], meta=meta,
            tex=dict(base=tex.get((wp['base'], TEXSIZE, 'RGB')),
                     ao=tex.get((wp['ao'], TEXSIZE, 'RGBA')),
                     masks=tex.get((wp['masks'], TEXSIZE, 'RGB')),
                     exponent=tex.get((wp['exponent'], TEXSIZE, 'RGB'))),
            light=wp.get('light_override') or {},
            playside=dict(yaw=round(o['yaw'], 4), pitch=o['pitch'], roll=round(o['roll'], 4)),
            skins=[p for p in w['skins'] if p in kits])
        print('  %-26s %5d tris  %4d kB mesh' % (key, meta['nt'], len(blob) // 1024), flush=True)

    # ---- gloves -------------------------------------------------------------------
    # A different shader entirely (csgo_customglove.vfx): an eight-entry palette chosen by
    # the alpha of a layer mask, with a pattern replacing one slot. The mask and AO belong
    # to the GLOVE but are named by the KIT's material, so they ride with the kit.
    for key, g in sorted(gmodels.items()):
        if only_weapons and key not in only_weapons:
            continue
        try:
            blob, meta = pack_glove_mesh(g['gltf'], g['prefix'])
        except Exception as e:
            skipped[key] = '%s: %s' % (type(e).__name__, e)
            continue
        open(f'{OUT}/mesh/{key}.bin', 'wb').write(blob)
        first = gkits[g['skins'][0]]
        out_weapons[key] = dict(
            label=g['display'], defindex=g['defindex'], cls='glove',
            uvscale=1.0, length=1.0, meta=meta,
            tex=dict(id=tex.get((first['mask'], TEXSIZE, 'RGBA')),
                     ao=tex.get((first['ao'], TEXSIZE, 'RGBA'))),
            idLevels=gloves_all.id_levels(first['mask']),
            light={}, playside=dict(yaw=math.pi, pitch=0.08, roll=0.0),
            skins=list(g['skins']))
        print('  %-26s %5d tris  %4d kB mesh  %d finishes'
              % (key, meta['nt'], len(blob) // 1024, len(g['skins'])), flush=True)

    # ---- kits ---------------------------------------------------------------------
    out_kits = {}
    used = {p for w in out_weapons.values() for p in w['skins']}
    for pi, k in gkits.items():
        if pi not in used:
            continue
        out_kits[pi] = dict(
            label=k['display'], name=k['name'], paintindex=pi, style=99,
            styleName='Custom Character', patternScale=k['patternScale'],
            offX=k['offX'], offY=k['offY'], rot=k['rot'],
            wearRemap=k['wear_remap'], wearDefault=k['wear_default'], kitSeed=0,
            phongExponent=4, phongAlbedoBoost=20,
            col0=[0, 0, 0], col1=[0, 0, 0], col2=[0, 0, 0], col3=[0, 0, 0],
            pattern=tex.get((k['pattern'], PATSIZE, 'RGBA')) if k.get('pattern') else None,
            masks=tex.get((k['mask'], TEXSIZE, 'RGBA')),
            ao=tex.get((k['ao'], TEXSIZE, 'RGBA')),
            sprayRot=0.0, sprayOffset=[0, 0], sprayBlend=[7, 7], ignoreSize=1,
            glove=dict(palette=k['palette'],
                       patternColorIndices=k['patternColorIndices'],
                       patternReplaceIndex=k['patternReplaceIndex'],
                       patternMode=k['patternMode']))
    for pi, k in kits.items():
        if pi not in used:
            continue
        rec = dict(label=k['display'], name=k['name'], paintindex=pi, style=k['style'],
                   styleName=STYLE_NAMES.get(k['style'], '?'),
                   patternScale=k['pattern_scale'], offX=k['off_x'], offY=k['off_y'],
                   rot=k['rot'], wearRemap=k['wear_remap'], wearDefault=k['wear_default'],
                   kitSeed=k['kit_seed'], phongExponent=k['phongexp'],
                   phongAlbedoBoost=k['phongboost'],
                   col0=k['col'][0], col1=k['col'][1], col2=k['col'][2], col3=k['col'][3],
                   pattern=tex.get((k['pattern'], PATSIZE, 'RGBA')),
                   sprayRot=k.get('spray_rot', 0.0),
                   sprayOffset=k.get('spray_offset', [0, 0]),
                   sprayBlend=k.get('spray_blend', [7, 7]),
                   ignoreSize=k.get('ignore_size', 0),
                   patternWrap=k.get('pattern_wrap', [0, 0]))
        if k.get('masks'):
            rec['masks'] = tex.get((k['masks'], TEXSIZE, 'RGB'))
        if k.get('ao'):
            rec['ao'] = tex.get((k['ao'], TEXSIZE, 'RGBA'))
        out_kits[pi] = rec

    cat = dict(weapons=out_weapons, kits=out_kits,
               shared={n: tex.get(v) for n, v in shared.items()},
               texsize=TEXSIZE, patsize=PATSIZE)
    json.dump(cat, open(f'{OUT}/catalog.json', 'w'))
    n_tex = len(os.listdir(f'{OUT}/tex'))
    size = sum(os.path.getsize(os.path.join(dp, f))
               for dp, _, fs in os.walk(OUT) for f in fs)
    print('\\nweapons %d   kits %d   pairs %d   textures %d   pack %.0f MB'
          % (len(out_weapons), len(out_kits),
             sum(len(w['skins']) for w in out_weapons.values()), n_tex, size / 1e6))
    for k, v in skipped.items():
        print('  SKIPPED %s %s' % (k, v))
    return cat


if __name__ == '__main__':
    only = set(sys.argv[1:]) or None
    build(only)
