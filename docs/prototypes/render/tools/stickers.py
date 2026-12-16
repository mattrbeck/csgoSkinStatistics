#!/usr/bin/env python3
"""Where a sticker sits on each weapon body, and what each sticker is made of.

    python -I tools/stickers.py [weapon ...]   # -> <pack>/stk/index.json and what it names; weapons named: only their bodies, the rest kept

CS2 draws a sticker inside the weapon's own material (csgo_weapon, S_STICKERS), not as a decal.
Three things place it, and this collects all three per body:

  the second UV set   every body vertex carries one (glTF TEXCOORD_1). The side of the gun the
                      icon shows is unwrapped into x > -1; the far side sits in [-2, -1] and
                      takes no sticker. Written here per vertex in the pack's own vertex order.
  the homes           the model's StickerMarkup: per entry an Index, an Offset, a Scale and a
                      Rotation in turns. The shader's own lines (decompiled) are
                          p   = ((uv2 - 0.5) - Offset) * Scale
                          suv = rot(Rotation * 2 pi) p + 0.5        a sticker where 0 <= suv <= 1
                      so Offset is the sticker's middle in (uv2 - 0.5) and 1/Scale its width.
  the mask            g_tStickerWepInputs, read with the FIRST UV set: r says where the body
                      takes a sticker at all, g varies the wear across it.

One body (the AK-47's) also has a part whose material is `sticker_gaps`: a thin surface over the
slot in the handguard, see-through but for the sticker drawn across it. Kept beside the body
(.gap) in the pose the pack's body is in; nothing else draws it.

An item's sticker names its home by Index: its `slot` is the entry's Index, not its place in
a row of five. Checked against the stickers of real items (the site's own cache, 2026-12-10):
all 5,119 on guns had a slot that is an Index of their own body, slots ran from 0 to 7, and
several stickers of one item often share a slot - each then placed by its own offset. Entries
marked Deprecated are kept (flag d): real items still sit on them. They are a body's older
positions, re-issued under a new Index at the body's one size.

An item's own offset is added to its home's as it stands, in the same units: of 2,250 real
stickers moved by more than 0.02, that puts the middle of 99.3% on the near side of their
body, any other sign or order of the two 14% to 62%.

An item's rotation (degrees) is taken as added to its home's (turns) too. Not proven: the only
evidence is that of 866 real stickers turned off the square, 348 sit differently on the body
by the two signs, and adding keeps more of the sticker on the gun in 235 of them, subtracting
in 113. A picture from the game of one turned sticker would settle it.

A sticker's material is its own .vmat (csgo_weapon_sticker), found through the item schema's
sticker_kits, extracted with its pictures to <extract>/stickermat:

    Source2Viewer-CLI -i pak01_dir.vpk --vpk_filepath "stickers/" -e vmat_c -o stickermat -d

Only what is on disk is listed. All of it is, since 2026-12-10: the 564 kits of the schema
with no material are graffiti, which share the table and are not in the archives as stickers.

A self-lit sticker (g_bSelfIllumSticker0: Austin 2025's paper ones, a neon outline) keeps where
it glows in the fourth channel of its packed normal picture, and the extraction above decodes
that picture to x, y, z, roughness: the mask is gone. The same file left as it is stored has
it, one at a time into <extract>/stickerillum:

    Source2Viewer-CLI -i pak01_dir.vpk --vpk_filepath stickers/<set>/<name>.vtex_c -e vtex_c \\
        -o stickerillum -d --texture_decode_flags none

Here the two are put back together (<pack>/stk/illum), the mask where z was. A self-lit
sticker whose mask is not on disk is listed as an unlit one.
"""
import glob, hashlib, json, os, re, sys, zlib
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_pack2 as bp  # noqa: E402
from build_pack2 import EXTRACT, GAME, PACK, RENDER, gltflib, vdf  # noqa: E402

MAT = os.path.join(EXTRACT, 'stickermat')
ILLUM = os.path.join(EXTRACT, 'stickerillum')
LO, HI = -2.5, 1.5            # the second UV set is stored in 16 bits across this range
OUT = os.path.join(PACK, 'stk')
# csgo_weapon's own defaults for what a sticker material leaves out (the shader's parameter block)
DEFAULT = dict(g_bAutomaticPBRColorFittingSticker0=1, g_bLegacyTintMultiplySticker0=0, g_bMetallicSticker0=0, g_bHolographicSticker0=0,
               g_bPaperBackingSticker0=0, g_bGlitterSticker0=0, g_bFoilUsingGlitterMaskSticker0=0, g_bClampSpectrumVSticker0=1,
               g_bSelfIllumSticker0=0, g_bPreserveRoughnessSticker0=0)
FLAGS = ['g_bAutomaticPBRColorFittingSticker0', 'g_bLegacyTintMultiplySticker0', 'g_bMetallicSticker0', 'g_bHolographicSticker0', 'g_bPaperBackingSticker0',
         'g_bGlitterSticker0', 'g_bFoilUsingGlitterMaskSticker0', 'g_bClampSpectrumVSticker0', 'g_bSelfIllumSticker0', 'g_bPreserveRoughnessSticker0']


def markup(text):
    """The model's StickerMarkup entries: {mesh: [{i, o, s, r, d?, sp?}]}"""
    i = text.find('StickerMarkup')
    if i < 0: return {}
    j = text.index('[', i); depth, k = 0, j
    while True:
        depth += text[k] == '['; depth -= text[k] == ']'
        if depth == 0: break
        k += 1
    blk, out = text[j:k + 1], {}
    starts = [m.start() for m in re.finditer(r'\bIndex = \d+', blk)]
    for a, b in zip(starts, starts[1:] + [len(blk)]):
        seg = blk[a:b]
        g = lambda key, d=None: (re.search(r'(?<![A-Za-z])' + key + r' = ([^\n]*)', seg) or [None, d])[1]
        e = dict(i=int(g('Index')), o=[round(float(x), 5) for x in g('Offset').strip(' []').split(',')], s=round(float(g('Scale')), 4), r=round(float(g('Rotation')), 5))
        if g('Deprecated') == 'true': e['d'] = 1
        if g('SpecialIdentifier'): e['sp'] = g('SpecialIdentifier').strip('"')
        out.setdefault(g('Mesh').strip('"'), []).append(e)
    return out


def sticker_materials():
    """weapon material name -> its sticker mask picture (the materials that take stickers)."""
    out = {}
    for path in glob.glob(os.path.join(GAME, 'materials', '**', '*.vmat'), recursive=True) + glob.glob(os.path.join(GAME, 'weapons', '**', '*.vmat'), recursive=True):
        t = open(path, encoding='utf-8', errors='replace').read()
        m = re.search(r'"TextureStickerWepInputs"\s+"([^"]+)"', t)
        if m and re.search(r'"F_STICKERS"\s+"1"', t):
            out[os.path.splitext(os.path.basename(path))[0]] = os.path.join(GAME, m[1])
    return out


def body_uv2(path, body, cls, inputs, takes):
    """The second UV set per vertex, in the order build_pack2.read_body leaves the vertices, with
    the first UV set beside it (to check the order against the pack) and the mask the body reads."""
    g = json.load(open(path)); bufs = gltflib._buffers(g, os.path.dirname(path)); parts = []
    for mesh in g.get('meshes', []):
        if not (mesh.get('name') or '').endswith('body_' + body): continue
        for prim in mesh['primitives']:
            at = prim['attributes']; mat = g['materials'][prim['material']]['name'] if 'material' in prim else None
            if mat in bp.SKIP_MATERIALS or 'POSITION' not in at or 'TEXCOORD_0' not in at: continue
            u0, tri = gltflib.accessor(g, bufs, at['TEXCOORD_0']).astype(np.float64), gltflib.accessor(g, bufs, prim['indices']).reshape(-1, 3).astype(np.int64)
            if mat in bp.METERS: u0, tri = bp.lit(u0, tri, bp.material_textures(g, os.path.dirname(path), prim['material'])['base'], bp.METERS[mat])
            used = np.unique(tri); u0 = u0[used]
            on = mat in takes and 'TEXCOORD_1' in at
            u2 = gltflib.accessor(g, bufs, at['TEXCOORD_1']).astype(np.float64)[used] if on else np.full((len(used), 2), LO)
            ci = inputs.get(mat)
            parts.append(dict(paint=bool(ci) and (cls == 'knife' or ci['gen'] == body), u0=u0, u2=u2, mask=takes.get(mat) if on else None))
    parts.sort(key=lambda q: not q['paint'])
    return parts


def body_gap(path, body, pose):
    """The body's `sticker_gaps` part, if it has one -> (float32 rows of position, normal and second
    UV, uint16 triangles), in the icon pose the pack's body is drawn in."""
    g = json.load(open(path))
    if not any(m.get('name') == 'sticker_gaps' for m in g.get('materials', [])): return None
    bufs = gltflib._buffers(g, os.path.dirname(path)); rows, tris, off = [], [], 0
    for mesh in g.get('meshes', []):
        if not (mesh.get('name') or '').endswith('body_' + body): continue
        for prim in mesh['primitives']:
            at = prim['attributes']
            if 'material' not in prim or g['materials'][prim['material']]['name'] != 'sticker_gaps' or 'TEXCOORD_1' not in at: continue
            p, n = (gltflib.accessor(g, bufs, at[k]).astype(np.float64) for k in ('POSITION', 'NORMAL'))
            tri = gltflib.accessor(g, bufs, prim['indices']).reshape(-1, 3).astype(np.int64)
            pp, nn, _, _ = bp.icon_pose(g, bufs, at, p, n, pose)
            used = np.unique(tri); remap = np.zeros(len(p), np.int64); remap[used] = np.arange(len(used))
            nn = nn[used] / np.maximum(np.linalg.norm(nn[used], axis=1, keepdims=True), 1e-9)
            rows.append(np.hstack([pp[used], nn, gltflib.accessor(g, bufs, at['TEXCOORD_1']).astype(np.float64)[used]])); tris.append(remap[tri] + off); off += len(used)
    return (np.concatenate(rows).astype('<f4'), np.concatenate(tris).astype('<u2')) if rows else None


def kv(path):
    return dict(re.findall(r'"([^"]+)"\s+"([^"]*)"', open(path, encoding='utf-8', errors='replace').read()))


def srgb_to_linear(c): return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def kit(d, const):
    """One sticker material as the renderer wants it. f: the flags, in FLAGS order, as bits."""
    num = lambda key, dflt: float(d.get(key, dflt))
    vec = lambda key, dflt: [float(x) for x in d[key].strip('[]').split()] if key in d else dflt
    flag = lambda key: int(float(d.get(key, DEFAULT[key])))
    tex = lambda key: d.get(key, '')
    own = lambda p: p and not p.startswith('[') and os.path.exists(os.path.join(MAT, p)) and p not in const
    r = dict(f=sum(flag(k) << i for i, k in enumerate(FLAGS)), c=tex('TextureSticker0'))
    if not own(r['c']): return None
    for key, name in (('n', 'TextureNormalRoughnessSticker0'), ('x', 'TextureSfxMaskSticker0'), ('h', 'TextureHoloSpectrumSticker0')):
        p = tex(name)
        if own(p): r[key] = p
        elif p in const and const[p] != DEFAULT_PIXEL[key]: r[key + 'k'] = const[p]
    if 'glitter_starmoon' in tex('TextureGlitterNormalSticker0'): r['g'] = 1
    if flag('g_bSelfIllumSticker0'):
        raw = os.path.join(ILLUM, tex('TextureNormalRoughnessSticker0').replace('_NormalRoughnessSticker0.png', '.png'))
        if 'n' in r and os.path.exists(raw):
            dst = os.path.join(OUT, 'illum', os.path.basename(raw))
            if not os.path.exists(dst):
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                x, y, _, rough = Image.open(os.path.join(MAT, r['n'])).convert('RGBA').split()
                Image.merge('RGBA', (x, y, Image.open(raw).convert('RGBA').getchannel('A'), rough)).save(dst)
            r['n'] = dst        # a whole path: the site build joins it to the root, which leaves it be
        else: r['f'] &= ~(1 << FLAGS.index('g_bSelfIllumSticker0'))
    tint = [srgb_to_linear(c) for c in vec('g_vColorTintSticker0', [1, 1, 1])[:3]]      # the shader's own expression: SrgbGammaToLinear
    for key, v, dflt in (('tint', [round(c, 5) for c in tint], [1, 1, 1]), ('sat', round(1 - num('g_flTintSaturateSticker0', 1), 5), 0),   # ... and 1 - saturate
                         ('boost', num('g_flColorBoostSticker0', 1), 1), ('sfx', num('g_flSfxColorBoostSticker0', 1), 1), ('gs', num('g_flGlitterScaleSticker0', 1), 1),
                         ('wb', vec('g_vWearBiasSticker0', [1, 1])[:2], [1, 1]), ('ws', num('g_fWearScratchesSticker0', 1), 1)):
        if v != dflt: r[key] = v
    return r


DEFAULT_PIXEL = dict(n=[127, 128, 255, 25], x=[0, 0, 0, 255], h=[0, 0, 0, 0])   # what the three default pictures hold: one pixel each


def main():
    os.makedirs(OUT, exist_ok=True)
    only = set(sys.argv[1:])
    cat = json.load(open(os.path.join(PACK, 'catalog2.json')))
    cams = json.load(open(os.path.join(RENDER, 'iconcams.json')))
    inputs, takes = bp.composite_inputs(), sticker_materials()
    prev = json.load(open(os.path.join(OUT, 'index.json'))) if only else None
    bodies, straddle = dict(prev['bodies']) if prev else {}, 0
    for key, w in sorted(cat['weapons'].items()):
        if w['cls'] == 'glove' or not w.get('bodies') or (only and key not in only): continue
        model = cams[key]['model']
        dump = os.path.join(EXTRACT, 'vmdl_dump', os.path.splitext(os.path.basename(model))[0] + '.txt')
        homes = markup(open(dump, errors='replace').read()) if os.path.exists(dump) else {}
        for body, meta in w['bodies'].items():
            hs = homes.get('body_' + body)
            if not hs: continue
            parts = body_uv2(os.path.join(GAME, model.replace('.vmdl', '.gltf')), body, w['cls'], inputs, takes)
            u0, u2 = np.concatenate([q['u0'] for q in parts]), np.concatenate([q['u2'] for q in parts])
            masks = list(dict.fromkeys(q['mask'] for q in parts if q['mask']))      # the painted part's first
            if not masks or len(u2) != meta['nv']:
                print('  %s %s: %s' % (key, body, 'no part takes stickers' if not masks else 'vertex count %d, the pack has %d' % (len(u2), meta['nv']))); continue
            # the order must be the pack's: its own first UV set, vertex for vertex
            raw = zlib.decompress(open(os.path.join(PACK, meta['mesh']), 'rb').read()); NV = meta['nv']
            pu = np.frombuffer(raw, '<u2', NV * 2, NV * 6).reshape(NV, 2) / 65535 * (np.array(meta['umax']) - meta['umin']) + meta['umin']
            off = np.abs(pu - u0).max()
            if off > 2e-4 * max(1.0, np.ptp(u0)): print('  %s %s: vertex order differs from the pack (first UV set off by %.4f)' % (key, body, off)); continue
            # the far side of the gun (x <= -1) takes no sticker and is thrown away as it is drawn: a vertex only
            # far-side triangles use need not keep its place there, and a run of one value packs to nothing
            idx = np.frombuffer(raw, '<u4' if meta.get('idx') == 32 else '<u2', meta['nt'] * 3, NV * 22).astype(np.int64).reshape(-1, 3)
            far = (u2[:, 0] <= -1)[idx]; near = np.zeros(NV, bool); near[idx[~far.all(1)].ravel()] = True
            straddle += int((far.any(1) & ~far.all(1)).sum()); u2 = np.where(near[:, None], u2, LO)
            name = 'stk/%s.%s.uv2' % (key, body)
            q = np.round((np.clip(u2, LO, HI) - LO) / (HI - LO) * 65535).astype('<u2')
            open(os.path.join(PACK, name), 'wb').write(zlib.compress(q.tobytes(), 9))
            # the mask: r where a sticker may lie, g the wear's variation. Small: it is smooth. Each part reads its
            # own material's (a legacy body's unpainted part is the current model's material, with that one's mask)
            mnames, side = [], 256
            for i, src in enumerate(masks):
                im = Image.open(src).convert('RGB')
                if max(im.size) > side: im = Image.merge('RGB', [b.reduce(max(im.size) // side) for b in im.split()])
                mnames.append('stk/%s.%s.mask%s.png' % (key, body, i or '')); im.save(os.path.join(PACK, mnames[-1]), optimize=True)
            pm = [masks.index(q['mask']) if q['mask'] else 0 for q in parts]
            vis = u2[:, 0] > -1
            gap = body_gap(os.path.join(GAME, model.replace('.vmdl', '.gltf')), body, bp.iconpose.skin_matrices(bp.iconpose.model_gltf(model)))
            if gap: open(os.path.join(PACK, 'stk/%s.%s.gap' % (key, body)), 'wb').write(zlib.compress(gap[0].tobytes() + gap[1].tobytes(), 9))
            bodies['%s|%s' % (key, body)] = dict(**(dict(gap=['stk/%s.%s.gap' % (key, body), len(gap[0]), len(gap[1])]) if gap else {}), uv2=name, mask=mnames, pm=pm, lo=LO, hi=HI, homes=sorted(hs, key=lambda e: e['i']),
                                                 box=[round(float(x), 4) for x in (u2[vis, 0].min(), u2[vis, 1].min(), u2[vis, 0].max(), u2[vis, 1].max())] if vis.any() else None)

    if prev:
        json.dump(dict(prev, bodies=dict(sorted(bodies.items()))), open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))
        print('%d bodies with sticker homes; the stickers themselves left as they were' % len(bodies)); return
    ig = vdf.parse(open(os.path.join(EXTRACT, 'cs2out', 'scripts', 'items', 'items_game.txt'), encoding='utf-8', errors='replace').read())['items_game']
    const = {}     # one-pixel pictures: what they hold
    for p in glob.glob(os.path.join(MAT, 'materials', '**', '*.png'), recursive=True):
        with Image.open(p) as im:
            if im.size == (1, 1): const[os.path.relpath(p, MAT)] = list(im.convert('RGBA').getpixel((0, 0)))
    kits, missing, tex = {}, 0, set()
    for sid, k in ig['sticker_kits'].items():
        mat = isinstance(k, dict) and k.get('sticker_material')
        if not mat: continue
        path = os.path.join(MAT, 'stickers', mat + '.vmat')
        r = kit(kv(path), const) if os.path.exists(path) else None
        if r is None: missing += 1; continue
        r['ry'] = int(ig['rarities'][k.get('item_rarity') or 'rare']['value'])          # its rarity, whose colour the slab charm's label takes
        kits[sid] = r; tex |= {r[key] for key in ('c', 'n', 'x', 'h') if key in r}
    shared = {}
    for key, pat in (('glit0', 'materials/default/stickers/squares_glitter_normal_*_GlitterNormalSticker0.png'), ('glit1', 'materials/stickers/glitter_pattern/glitter_starmoon_normal_*_GlitterNormalSticker0.png'),
                     ('scratch', 'materials/default/stickers/sticker_default_scratches_*_StickerScratches.png'), ('warp', 'materials/default/stickers/holowarp_default_*_HoloSpectrumSticker0.png')):
        found = sorted(glob.glob(os.path.join(MAT, pat)))
        if found: shared[key] = os.path.relpath(found[0], MAT)
    json.dump(dict(root=MAT, bodies=bodies, kits=kits, shared=shared, flags=FLAGS), open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))
    print('%d bodies with sticker homes (%d triangles reach from the near side to the far); %d sticker materials on disk of %d in the item schema (%d pictures)'
          % (len(bodies), straddle, len(kits), len(kits) + missing, len(tex)))


if __name__ == '__main__':
    main()
