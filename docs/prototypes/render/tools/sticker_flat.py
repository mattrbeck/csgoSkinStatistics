#!/usr/bin/env python3
"""Valve's own picture of every sticker, and what it takes to draw the same picture.

    python -I tools/sticker_flat.py prep <out dir>       # -> stickerrig.json, <out dir>/manifest.json
    node tools/sticker_flat.mjs ...                       # draws and scores them (see that file)
    python -I tools/sticker_flat.py report <out dir>      # -> the numbers, <out dir>/sheet-*.png
    python -I tools/sticker_flat.py upright <out dir>     # -> which way up: each outline four ways round
    python -I tools/sticker_flat.py slab <out dir>        # -> the slab check's numbers beside the flat ones, <out dir>/sheet-slab.png
                                                          #    (`page` also reads, where they were made, the slab runs named slab-nolevels
                                                          #    (levels=0), slab-oldcap (look={"envCapA":0}) and slab-env175 (look={"envGain":1.75}))
    python -I tools/sticker_flat.py page <out dir> .      # -> audit/stickers.json and sheets, for index.html's sticker section

No picture of Valve's shows a sticker on a weapon. But the inventory shows every sticker on
its own, and that picture is drawn by the very code a weapon's sticker is: the game puts the
sticker on a flat test model whose material is the weapon shader with its sticker block on,
and photographs it in the icon scene. So the flat picture is a like-for-like reference for
everything about a sticker except where it sits on a gun and how it wears.

  the pictures   panorama/images/econ/stickers/<sticker_material>_png, one a sticker.
                 (<..>_1355_37_png beside them is the sticker inside a charm.) They come in two
                 sizes, and the size is the era: 512 x 384 from the first set issued after CS2
                 (Copenhagen 2024) on, 256 x 192 for everything before it. Only the larger are
                 CS2's own drawing; the smaller were drawn by CS:GO and kept, as the older
                 weapon icons were, and are scored apart (`cs2` in the manifest says which).
                     Source2Viewer-CLI -i pak01_dir.vpk --vpk_filepath "panorama/images/econ/stickers/" \\
                         -e vtex_c -o <extract>/stickerflat -d
  the model      models/inventory_items/sticker_inspect_2: a square, 6.667 in across, both UV
                 sets running 0..1 over it. Its material, stickers/dev/sticker_preview_mesh,
                 is csgo_weapon with F_STICKERS: one sticker, offset 0, rotation 0, the
                 sticker mask one colour (255, 128, 0) all over.
  the staging    items/inventory_image_data.vdata, entries `sticker...`: the item turned 90
                 degrees, a camera 12 in off looking straight at it through 30 degrees, and
                 the four lights every icon has. The three newest tournaments have entries
                 of their own per kind of sticker (paper, foil, holo, gold), with other lights.

Drawn from those three alone - the sticker across the whole square, as the material says -
the outline of ours lies on the outline of CS2's picture (median overlap 0.998): camera,
model, the sticker's placement and which way up its texture goes are all confirmed by that,
with nothing fitted. An older picture shows its sticker at 0.9 of that size (OLD_SIZE,
fitted by outline); those are CS:GO's and no reference for shading, only for the outline.

What the files do not say, and what the pictures say about it:
  - A sticker kit does not name its staging entry (the item definition says `sticker` for
    all of them). Here a kit of aus2025, cologne2026 or singapore2026 is given the entry
    named for its set and for the kind its material's name ends in; every other, `sticker`.
    The pictures confirm that for gold (its own entry scores 8-10, any other 13-27). They
    do not for paper and foil: Austin's paper scores 3.9 under the plain entry and 10.1
    under `_paper`, and foil scores better under `_gold` than under `_foil` in both sets
    that have it - but our metal is too dim throughout (below), which favours any brighter
    entry, so that is not evidence of which entry the game used. `entry=` on the runner
    scores a set under another entry.
  - The staging file is today's; a picture is as old as its sticker. Copenhagen 2024's are
    framed 4% tighter (SET_SIZE). Budapest 2025's come out 13% brighter than ours across
    every kind under the same entry that fits the 2024 sets to 1%: its pictures were drawn
    with the colour fitting on, which its materials now switch off (below).

What the check found, 2026-12-10 and -11 (colour: the weapon bench's measure; weapons score 2.1):
  - The 2024 sets and the community stickers, the ones whose staging is not in doubt:
    paper 2.3-2.6, holographic 2.4-4.4, glitter 2.9-5.9 - as close as the weapons. So the
    translated block's colour fitting, spectrum and glitter are right where they can be told.
  - Metal is not: gold comes out at 0.8 of Valve's brightness in Shanghai 2024 (6.4), and
    Copenhagen 2024's mirror-smooth gold at 0.3 (32): Valve's is evenly lit, ours nearly
    black. Chased on 2026-12-11; it is three things, none of them a fault found in the
    translated block. (The slab check below, 2026-12-14, reads the first two differently:
    the flat pictures of gold are what is out of date, and the shortfall in reflected
    light is real but smaller and is every set's, not Shanghai's.)
      * Copenhagen 2024's gold, and the four foils of the first 2024 community capsule
        (x0.37), were drawn by an earlier state of the game. The set's paper fits today's
        lights to 1%, so the lights were these; but a flat gold face returns about 1.8
        times its colour where today's shader returns 0.26, and what it mirrors does not
        follow today's normal maps (correlation -0.15 with ours, lights off). No file of
        today's draws that picture.
      * Shanghai 2024's gold is short of reflected light and nothing else. On flat pixels
        the shortfall is the sticker's own colour times (0.03 + 0.68 x roughness). The
        game's reflection line scales the cube by min(ambient / the cube's own light,
        max(roughness * A + B, 1)), A and B being two per-view numbers no file holds; in
        the icon scene the first term is 0.64, so the cap never bites. With the first term
        past the cap and A = 4.5, B = 1 (look {"envRatio":4,"envCapA":4.5}) Shanghai's gold
        scores 1.3, Budapest's 2.7 (from 7.6), and all 5,079 CS2-drawn stickers 5.8 (from
        7.2). But 194 weapon icons go from 2.4 to 4.7 under it, in every era of finish, and
        the rougher community foils from 3.0 to 5.6: so it is not what the game does to a
        weapon, and it is left off. What makes a gold sticker's picture that bright is open.
      * Budapest 2025's materials switch the colour fitting off, and its pictures were
        drawn with it on: paper scores 6.5 at x0.87 as the material says and 2.8 at x1.00
        with fit=1 (glitter 6.5 and 4.9, holographic 5.6 and 4.5). The switch is honoured elsewhere - the 25
        Copenhagen paper stickers that set it to 0 score 1.7 as written and 8.6 forced on -
        so most likely the materials were changed after the pictures were made. A sticker
        on a gun follows today's material; its flat picture is then no reference for colour.
    Ruled out on the way, each by a run of this check: which way round the scene's cube
    is (turn=, flipz=: 5.9-6.5 every way); the cube's own blur levels against ours (1-2%);
    the probe's position; a size for the lights, as a floor on roughness or added to it
    (best 3.2, and paper and foil get worse); the mesh (flat, 24 vertices); the surface
    under the sticker (white); metalness below 1 (0.7: 3.6, foil worse); the other icon
    maps' cubes; every setting gold and foil materials differ in (tint, wear bias and
    scratches do nothing at wear 0).
  - One fault of ours, found because every flat sticker's highlights sat wrong: the pass
    that draws a sticker over a gap in the body (_stkDraw's `gap`) left a white pixel bound
    as that part's normal map on the first frame after its textures were made, which leans
    the surface 55 degrees. Fixed in the renderer; foil went from 29 to 11, gold 22 to 8.

The slab check, 2026-12-14 (sticker_flat.mjs slab=1). The game has a second picture of a
sticker: sealed in the Sticker Slab charm, <material>_1355_37_png beside the flat one. It
is drawn by the same sticker block on the charm's own material, under the charm's staging
entry (two lights, no orbit lights, the face turned up at the camera), and every one was
drawn in late 2025 or after - so it is a reference from the game of today, also for the
6,712 stickers whose flat picture is CS:GO's. 11,948 exist and 11,898 belong to a sticker
here (all on disk since the last 13 archives, pak01_395-406 and 416, were fetched that
day). Our sticker is drawn on the charm's face where the second UV set runs 0..1 and
scored where it is solid; the charm's place in the picture is fitted from its outline
(SLAB_SHIFTS), and a pixel's shift either way doubles the per-pixel error, so the sticker
lies where the game's does.
  - The pictures were drawn in batches, and the charm itself tells them apart: its hanger
    and rim, which no sticker reaches, are the same to the last digit within a batch and
    differ between batches (slab_charm, batches). 9,636 pictures of everything issued
    before 2026; Cologne 2026's 1,371, brighter; Singapore 2026's 772, different again and
    with the charm 2.2% larger (a second pose, 0.136 in nearer the camera); 94 community
    stickers (jackass, auto_racing, fruits_veggies) and 24 of Budapest 2025's, darker than
    any. The staging file holds one set of lights, today's. Under it paper reads x1.00
    against Cologne's batch, x1.02 against Singapore's, x1.11 against the big one in every
    set, and x1.28 and x1.33 against the two small ones - within Budapest 2025 and within
    the community capsules the same materials read x1.11 in one batch and x1.3 in the
    other. So a batch has a light level (SLAB_LEVELS), a scale on the exposure fitted on
    its paper alone. The charm agrees: between Cologne's batch and the big one the hanger's
    linear brightness is 0.79, the fitted level 0.796. (levels=0 draws without them.)
  - With the levels: median colour 2.8 over all 11,898 (4.6 without). Paper 1.1 over the
    older sets' 2,190, 0.8 for Budapest, 1.3-1.9 for the 2024 sets, Austin and the
    community capsules, 2.6 and 3.1 for the two 2026 sets; holographic 1.5-4.3, glitter
    1.7-4.1. The weapons score 2.1. So the translated block's paper, colour fitting,
    spectrum and glitter are right in every era, and a batch's light is one number.
  - Budapest 2025's colour fitting: on the slab the material's switch (off) is honoured -
    paper 0.8 as authored, 4.6 forced on (fit=1). So its flat pictures were drawn before
    the materials were changed, and a Budapest sticker follows the material, as we draw it.
  - Flat pictures of gold are stale where they are bright: the game's slab picture of
    Copenhagen 2024's gold is dark (ours 3.7 at x0.86 against it; 32 at x0.31 against the
    flat one). The reflection fit the flat pictures asked for ({"envRatio": 4}) is dropped.
  - What the slab did correct: the game's reflection scale had been held to 1 here, and on
    a face turned up it is 1.4 (the cube is dim overhead). With the cap loosened to
    1 + 4.5 x roughness (DEFAULT_LOOK.envCapA, now the default) gold and foil went from
    5.3 to 3.7 on the slab (look {"envCapA":0} is the old state), and 237 weapon icons
    (2.38) and a tenth of the flat pictures (7.08), all of faces turned sideways where the
    scale is 0.6 to 0.9, did not move.
  - Open: metal is a tenth to a quarter dark, in every set. Gold x0.86 Copenhagen, x0.90
    Shanghai, x0.92 Austin, x0.82 the older sets' 1,772 (and their 1,368 foils), x0.82
    Cologne, x0.72 Singapore; only Budapest's gold (x1.01) and Singapore's foil (x0.97)
    are not. Before the batches were told apart the pre-2026 gold looked exact (their
    pictures are a fifth dimmer) and the 2026 sets a case of their own; it is one
    shortfall. A reflection 1.75 times brighter fits it (look {"envGain":1.75}: gold and
    foil 3.7 -> 1.9, all stickers 2.8 -> 1.85; Copenhagen 1.0, Shanghai 1.5, older 1.8,
    Austin 1.5, Cologne 3.5, Singapore 4.6) and paper does not move. Ruled out, each by a
    run: brighter highlights (specGain 1.5 or 2: worse in most sets); the cube turned or
    stood on its head (turn=, flipz=); more ambient light alone (ambGain: the game's scale
    does not take it); the charm's refraction (F_OPAQUE_REFRACT - decompiled with
    D_USE_BGREFRACT, extract/shaders/weapon_ps_stickers_bgrefract.txt: it replaces the
    albedo only where no sticker lies, and without that dynamic combo the shader is the
    plain sticker one). The scene's ambient leaned upward (ambz=0.75 with the cap out of
    the way: x1.75 on a face turned up, x1 sideways) fits the slab as the plain gain does,
    but 237 weapon icons go 2.38 -> 2.64 under it, and 2.57 / 2.83 under envGain 1.4 /
    1.75. So it belongs to this view - a face turned up at the camera, the sun 13 degrees
    off square - and is not found; nothing is changed for it. (Under the leaned ambient
    the cap 1 + 4.5 x roughness binds, 2.8 against 2.0: if that were the mechanism the
    game's cap is looser still.)
  - Pictures from outside the game's files agree as far as they go (third-party craft
    listings with a capture from the game and the item's inspect link): Copenhagen 2024
    gold on an SG 553 is dark with gold rims, Shanghai 2024 gold on an AK-47 is bright.
    Their scene is not the icon scene, so they say which way, not how much.
"""
import collections, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import iconrig  # noqa: E402
from build_pack2 import EXTRACT, PACK, RENDER, vdf  # noqa: E402

REFS = os.path.join(EXTRACT, 'stickerflat', 'panorama', 'images', 'econ', 'stickers')
MODEL = os.path.join(EXTRACT, 'stickerinspect', 'models', 'inventory_items', 'sticker_inspect_2.gltf')
# The slab charm (keychain `kc_sticker_display_case`): the game's picture of a sticker sealed in it, <material>_1355_37_png beside
# the flat one, staged by the entry of the same name. Extracted from the archives on disk:
#     Source2Viewer-CLI -i pak01_dir.vpk -f "weapons/keychains/sticker_display_case/" -o <extract>/slab -d --gltf_export_format gltf --gltf_export_materials
SLAB = os.path.join(EXTRACT, 'slab', 'weapons', 'keychains', 'sticker_display_case', 'kc_sticker_display_case.gltf')
SLAB_ENTRY, SLAB_SUFFIX = 'sticker_display_case', '_1355_37_png.png'
# Where the game stands the charm for its picture is in no file: staged from the model's own origin (the hanger's top) the card
# comes out 1.4 in too low. This is the shift, in the staging's inches, that lays the card's outline on the picture's - fitted,
# 2026-12-14, on the outline alone (the hanger left out: it hangs posed): 0.24% of the card's pixels then disagree, and letting
# the three staged angles go as well moves none of them half a degree.
#     The pictures are not all of one pose, though. Singapore 2026's (and one map coin's) show the charm 2.2% larger: the same
# fit on one of them moves the charm 0.136 in nearer the camera and nothing else. Every other picture shares the first pose.
# So there are two shifts, and `prep` reads from each picture's outline which it was drawn in (a kit's `slab`: 1 or 2).
SLAB_SHIFTS = [[-0.0131, 1.4017, -0.214], [-0.0137, 1.4031, -0.078]]
# The pictures are not all of one light either. The charm's own hanger and rim, which no sticker reaches, come out the same to
# the last digit in every picture of a batch and differ between batches (`slab_charm`, `batches`): 9,636 pictures of everything
# issued before 2026 in one, Cologne 2026's 1,371 in a brighter one, Singapore 2026's 772 in another, and two small ones (94
# community stickers of 2026 capsules, 24 of Budapest 2025's) darker than any. The staging file holds one set of lights - today's -
# so each batch is drawn at its own level, a plain scale on the exposure: [hanger, rim, level]. A level is fitted on that batch's
# paper stickers alone (2026-12-14) until their brightness matches; holographic, glitter, gold and foil are then predictions. One
# number a batch is all it takes: under them paper scores 1.2 over every batch and era (5.5 without), and within Budapest 2025
# and the community capsules the same materials read x1.11 in one batch and x1.3 in the other until the level is set.
SLAB_LEVELS = [[541, 543, 0.796], [602, 678, 1.0], [578, 625, 0.96], [484, 571, 0.609], [483, 484, 0.536]]


def slab_charm(path):
    """How the charm itself is drawn in one slab picture -> (pose, [hanger, left rim]): which of SLAB_SHIFTS its outline fits,
    and the brightness of two parts of the charm no sticker reaches, in thousandths. Those two numbers are the same in every
    picture drawn in one batch and differ between batches (see `batches`): the charm was lit, or made, differently each time."""
    import numpy as np
    from PIL import Image
    im = Image.open(path).convert('RGBA'); box = im.getchannel('A').point(lambda a: 255 * (a > 127)).getbbox()
    lum = lambda b: int(round(float((np.asarray(im.crop(b), dtype=np.float32)[..., :3] @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)).mean()) / 255 * 1000))
    return (2 if box[2] - box[0] > 242 else 1), [lum((247, 14, 265, 65)), lum((135, 100, 139, 341))]


def batches(kits):
    """The slab pictures by batch: kits whose charm is drawn alike (both of `slab_charm`'s numbers within 0.012). -> [[key, kits]], largest first."""
    out = []
    for k in kits:
        if not k.get('sc'): continue
        for key, ks in out:
            if abs(key[0] - k['sc'][0]) <= 12 and abs(key[1] - k['sc'][1]) <= 12: ks.append(k); break
        else: out.append([k['sc'], [k]])
    return sorted(out, key=lambda b: -len(b[1]))
OLD_SIZE = 0.9      # of the square's width, in a picture CS:GO drew: see above
# A set whose pictures were drawn under an earlier staging than the file's: fitted by outline, as the older weapon icons'
# framing is (iconera.json). Copenhagen 2024, the first set CS2 drew: 0.96 (overlap 0.998 there; 0.967 at 0.95, 0.964 at 0.97,
# 0.877 at 1) - which is tan(15 deg) / tan(15.5 deg) to a hair: a camera of 31 degrees, as two later entries still have.
SET_SIZE = {'cph2024': 0.96}
INCH = 0.0254
KINDS = ('foil', 'holo', 'gold')
KIND_ORDER = ('paper', 'holo', 'glitter', 'gold', 'foil')


def rig(root, name):
    r = iconrig.resolve(root, name); cam = r['camera']
    return dict(camera=dict(angle=cam.get('angle', [0, 0, 0]), fovV=cam['fov_v'], fovH=cam.get('fov_h'), znear=cam.get('znear'), distance=cam['orbit_distance'],
                            target=cam['target'], nudge=cam.get('target_nudge', [0, 0, 0])), item=r['item'], lights=iconrig.lights(r))


def slab_face():
    """Where a sticker lies on the slab charm, in the model's own inches (x forward, y left, z up):
    a point of the sticker's square is centre + (u - 0.5) * u-edge + (v - 0.5) * v-edge; written out
    as the square's centre, the two edges u and v run along, and the way it faces. The model has no sticker markup:
    its material takes one sticker at offset 0 and scale 1, so the square is where the mesh's
    second UV set runs 0..1 - the card's front face."""
    import numpy as np
    g = json.load(open(SLAB)); buf = open(os.path.join(os.path.dirname(SLAB), g['buffers'][0]['uri']), 'rb').read()
    def acc(i, dt, n):
        a = g['accessors'][i]; v = g['bufferViews'][a['bufferView']]; size = np.dtype(dt).itemsize * n
        stride = v.get('byteStride') or size; off = v.get('byteOffset', 0) + a.get('byteOffset', 0)
        raw = np.frombuffer(buf, np.uint8, stride * (a['count'] - 1) + size, off)
        return np.lib.stride_tricks.as_strided(raw, (a['count'], size), (stride, 1)).copy().view(dt).reshape(a['count'], n)
    prim = next(p for m in g['meshes'] for p in m['primitives'] if g['materials'][p['material']]['name'] == 'kc_sticker_display_case')
    at = prim['attributes']; P, U, N = acc(at['POSITION'], '<f4', 3), acc(at['TEXCOORD_1'], '<f4', 2), acc(at['NORMAL'], '<f4', 3)
    ia = g['accessors'][prim['indices']]; I = acc(prim['indices'], {5123: '<u2', 5125: '<u4'}[ia['componentType']], 1).reshape(-1, 3)
    near = np.all((U > -0.5) & (U < 1.5), axis=1); vs = np.unique(I[np.all(near[I], axis=1)])
    M, *_ = np.linalg.lstsq(np.c_[U[vs], np.ones(len(vs))], P[vs].astype(np.float64), rcond=None)
    assert np.abs(np.c_[U[vs], np.ones(len(vs))] @ M - P[vs]).max() < 3e-4      # one flat face
    src = lambda v: [round(float(c) / INCH, 4) for c in (v[2], v[0], v[1])]       # the glTF's metres (x, y, z) are the game's (y, z, x)
    n = N[vs].mean(0); n = [round(float(c), 4) for c in (n[2], n[0], n[1]) / np.linalg.norm(n)]
    return dict(entry=SLAB_ENTRY, suffix=SLAB_SUFFIX, centre=src(M[2] + (M[0] + M[1]) / 2), u=src(M[0]), v=src(M[1]), n=n, shifts=SLAB_SHIFTS, levels=SLAB_LEVELS)


def entry_for(material, entries):
    """The staging entry a sticker's picture is taken as drawn under."""
    folder, name = material.split('/', 1)
    base = 'sticker_major_' + folder
    if base not in entries: return 'sticker'
    kind = next((k for k in KINDS if re.search(r'_%s(_|$)' % k, name)), 'paper')
    return base + '_' + kind if base + '_' + kind in entries else base


def kind_of(k, material, flags):
    f = lambda n: k['f'] >> flags.index(n) & 1
    if f('g_bGlitterSticker0'): return 'glitter'
    if f('g_bHolographicSticker0'): return 'holo'
    if f('g_bMetallicSticker0'): return 'gold' if re.search(r'_gold(_|$)', material) else 'foil'
    return 'foil' if re.search(r'_foil(_|$)', material) else 'paper'      # Singapore 2026's foil is no metal: a sheen over a paper sticker


def prep(out):
    import struct
    root = iconrig.kv3(open(os.path.join(EXTRACT, 'cs2out', 'items', 'inventory_image_data.vdata'), encoding='utf-8').read())
    entries = {k: rig(root, k) for k, e in root.items() if isinstance(e, dict) and (k == 'sticker' or k.startswith('sticker_major'))}
    slab = os.path.exists(SLAB) and slab_face()
    if slab: entries[SLAB_ENTRY] = rig(root, SLAB_ENTRY)
    g = json.load(open(MODEL)); b = open(os.path.join(os.path.dirname(MODEL), g['buffers'][0]['uri']), 'rb').read()
    a = g['accessors'][g['meshes'][0]['primitives'][0]['attributes']['POSITION']]; v = g['bufferViews'][a['bufferView']]
    stride = v.get('byteStride') or 12
    pos = [struct.unpack_from('<3f', b, v.get('byteOffset', 0) + a.get('byteOffset', 0) + i * stride) for i in range(a['count'])]
    half = max(abs(c) for p in pos for c in p) / INCH
    json.dump(dict(note='tools/sticker_flat.py: the game\'s own staging of a sticker\'s inventory picture, and the flat model it is drawn on',
                   half=round(half, 4), size=1, oldSize=OLD_SIZE, mask=[255, 128, 0, 255], slab=slab or None, entries=entries), open(os.path.join(RENDER, 'stickerrig.json'), 'w'), indent=1)
    ig = vdf.parse(open(os.path.join(EXTRACT, 'cs2out', 'scripts', 'items', 'items_game.txt'), encoding='utf-8', errors='replace').read())['items_game']
    idx = json.load(open(os.path.join(PACK, 'stk', 'index.json')))
    rows, lack = [], collections.Counter()
    for sid, k in ig['sticker_kits'].items():
        m = isinstance(k, dict) and k.get('sticker_material')
        if not m or sid not in idx['kits']: continue
        if not os.path.exists(os.path.join(REFS, m + '_png.png')): lack[m.split('/')[0]] += 1; continue
        with open(os.path.join(REFS, m + '_png.png'), 'rb') as f: wide = struct.unpack('>I', f.read(24)[16:20])[0]      # the PNG header's width
        rows.append(dict(id=int(sid), m=m, rig=entry_for(m, entries), kind=kind_of(idx['kits'][sid], m, idx['flags']), cs2=int(wide >= 512)))
        if m.split('/')[0] in SET_SIZE: rows[-1]['size'] = SET_SIZE[m.split('/')[0]]
        if slab and os.path.exists(os.path.join(REFS, m + SLAB_SUFFIX)): rows[-1]['slab'] = 1
    if slab:
        from concurrent.futures import ThreadPoolExecutor
        have = [r for r in rows if r.get('slab')]
        with ThreadPoolExecutor(8) as ex:
            for r, (pose, sc) in zip(have, ex.map(lambda r: slab_charm(os.path.join(REFS, r['m'] + SLAB_SUFFIX)), have)): r['slab'], r['sc'] = pose, sc
    os.makedirs(out, exist_ok=True)
    json.dump(dict(refs=REFS, kits=rows), open(os.path.join(out, 'manifest.json'), 'w'), separators=(',', ':'))
    new = [r for r in rows if r['cs2']]
    print('%d staging entries; the square is %.3f in across; %d stickers with a picture, %d of them drawn by CS2 (%s); %d without one (%s)'
          % (len(entries), 2 * half, len(rows), len(new), ', '.join('%s %d' % kv for kv in sorted(collections.Counter(r['kind'] for r in new).items())),
             sum(lack.values()), ', '.join('%s %d' % kv for kv in lack.items()) or 'none'))
    if slab:
        print('  the slab charm: a square %.3f in across at %s; %d stickers have a picture in it, %d of them in the nearer pose' % (sum(c * c for c in slab['u']) ** 0.5, slab['centre'], sum(1 for r in rows if r.get('slab')), sum(1 for r in rows if r.get('slab') == 2)))
        for key, ks in batches(rows): print('    charm drawn %d/%d: %5d  (%s)' % (key[0], key[1], len(ks), ', '.join('%s %d' % kv for kv in collections.Counter(r['m'].split('/')[0] if r['cs2'] else 'older' for r in ks).most_common(6))))
    print('  sets with CS2-drawn pictures: ' + ', '.join('%s %d' % kv for kv in collections.Counter(r['m'].split('/')[0] for r in new).items()))
    mixed = [s for s in {r['m'].split('/')[0] for r in rows} if len({r['cs2'] for r in rows if r['m'].split('/')[0] == s}) > 1]
    if mixed: print('  sets with pictures of both eras: ' + ', '.join(sorted(mixed)))


def report(out, worst=30):
    import numpy as np
    from PIL import Image, ImageDraw
    man = json.load(open(os.path.join(out, 'manifest.json'))); res = json.load(open(os.path.join(out, 'results.json')))
    by = {r['id']: r for r in man['kits']}; rows = [dict(by[r['id']], **r) for r in res if r['id'] in by and 'colour' in r]
    order = list(dict.fromkeys(r['m'].split('/')[0] for r in man['kits']))      # the sets, in the order the game lists them
    for r in rows: r['set'] = r['m'].split('/')[0]
    new, old = [r for r in rows if r['cs2']], [r for r in rows if not r['cs2']]
    q = lambda v, p: float(np.percentile(v, p)) if len(v) else float('nan')
    def line(name, rs):
        c = [r['colour'] for r in rs]; o = [r['overlap'] for r in rs]; t = [r['tone'] for r in rs]
        print('  %-34s %5d   colour median %5.2f  mean %5.2f  90th %5.2f   outline %.3f   brightness x%.2f' % (name, len(rs), q(c, 50), float(np.mean(c)) if c else float('nan'), q(c, 90), q(o, 50), q(t, 50)))
    failed = [r for r in res if 'colour' not in r]
    print('%d stickers scored of %d%s' % (len(rows), len(man['kits']), '; %d failed (%s)' % (len(failed), ', '.join(sorted({r.get('error', '?') for r in failed})[:3])) if failed else ''))
    print('\nPictures CS2 drew (%d): the reference for how a sticker is shaded. colour is the weapon bench\'s measure, 0-100.' % len(new))
    line('all', new)
    for k in KIND_ORDER: line(k, [r for r in new if r['kind'] == k])
    print(' by set and kind:')
    for s in order:
        for k in KIND_ORDER:
            rs = [r for r in new if r['set'] == s and r['kind'] == k]
            if rs: line('%s %s%s' % (s, k, '' if rs[0]['rig'] == 'sticker' else '  [' + '/'.join(sorted({r['rig'].replace('sticker_major_' + s, '') or 'set' for r in rs})) + ']'), rs)
    print('\nPictures CS:GO drew (%d): the same sticker, so the outline says whether ours is the right picture the right way up; the shading is another renderer\'s.' % len(old))
    if old:
        o = [r['overlap'] for r in old]
        print('  outline overlap: median %.3f, 5th percentile %.3f, least %.3f; %d of %d under 0.9   (colour, for the record: median %.2f)' % (q(o, 50), q(o, 5), min(o), sum(x < 0.9 for x in o), len(o), q([r['colour'] for r in old], 50)))
    low = sorted(rows, key=lambda r: r['overlap'])[:15]
    print('\nLeast outline overlap, either era:')
    for r in low: print('  %6d %-46s %-7s overlap %.3f' % (r['id'], r['m'], r['kind'], r['overlap']))
    json.dump(sorted(rows, key=lambda r: -r['colour']), open(os.path.join(out, 'scored.json'), 'w'), separators=(',', ':'))
    # sheets: Valve's picture beside ours, for whatever was kept as a picture
    kept = [r for r in rows if os.path.exists(os.path.join(out, 'png', '%d.png' % r['id']))]
    if not kept: return
    W, H = 256, 192
    def pair(im, x, y, r):
        for j, p in enumerate((os.path.join(man['refs'], r['m'] + '_png.png'), os.path.join(out, 'png', '%d.png' % r['id']))):
            a = Image.open(p).convert('RGBA')
            if a.size != (W, H): a = a.resize((W, H), Image.BOX)
            bg = Image.new('RGBA', a.size, (38, 40, 46, 255)); bg.alpha_composite(a); im.paste(bg.convert('RGB'), (x + j * W, y))
    def sheet(name, rs, per=3):
        n = len(rs); im = Image.new('RGB', (per * (2 * W + 12), ((n + per - 1) // per) * (H + 18)), (38, 40, 46)); d = ImageDraw.Draw(im)
        for i, r in enumerate(rs):
            x, y = (i % per) * (2 * W + 12), (i // per) * (H + 18); pair(im, x, y, r)
            d.text((x + 4, y + H + 3), '%d %s  %s  colour %.1f  outline %.2f  x%.2f' % (r['id'], r['m'], r['kind'], r['colour'], r['overlap'], r['tone']), fill=(205, 205, 210))
        im.save(os.path.join(out, name)); print('  wrote', os.path.join(out, name), '(%d: Valve\'s on the left, ours on the right)' % n)
    print()
    knew = sorted((r for r in kept if r['cs2']), key=lambda r: -r['colour'])
    if knew:
        sheet('sheet-worst.png', knew[:worst])
        for k in KIND_ORDER:
            rs = sorted((r for r in knew if r['kind'] == k), key=lambda r: r['colour'])
            if rs: sheet('sheet-%s.png' % k, [rs[int(i * (len(rs) - 1) / 8)] for i in range(9)] if len(rs) > 9 else rs)
        # the overview: a set a row, a kind a column, each cell the sticker at that group's median score
        sets = [s for s in order if any(r['set'] == s for r in knew)]
        im = Image.new('RGB', (len(KIND_ORDER) * (2 * W + 12), len(sets) * (H + 18) + 18), (38, 40, 46)); d = ImageDraw.Draw(im)
        for j, k in enumerate(KIND_ORDER): d.text((j * (2 * W + 12) + 4, 3), '%s    (Valve\'s on the left, ours on the right; the sticker at its group\'s median score)' % k, fill=(235, 235, 240))
        for i, s in enumerate(sets):
            for j, k in enumerate(KIND_ORDER):
                rs = sorted((r for r in knew if r['set'] == s and r['kind'] == k), key=lambda r: r['colour'])
                if not rs: continue
                r = rs[len(rs) // 2]; x, y = j * (2 * W + 12), 18 + i * (H + 18); pair(im, x, y, r)
                d.text((x + 4, y + H + 3), '%s %s: median colour %.1f over %d, brightness x%.2f' % (s, k, r['colour'], len(rs), q([t['tone'] for t in rs], 50)), fill=(205, 205, 210))
        im.save(os.path.join(out, 'sheet-sets.png')); print('  wrote', os.path.join(out, 'sheet-sets.png'))
    kold = sorted((r for r in kept if not r['cs2']), key=lambda r: r['overlap'])
    if kold: sheet('sheet-outline.png', kold[:18])


def slab(out):
    """The slab check's numbers, set by set and kind by kind, beside the flat check's for the same stickers; and a sheet of
    pairs - the game's picture of the sticker in the charm, ours over the same charm - one at each group's median."""
    import numpy as np
    from PIL import Image, ImageDraw
    man = json.load(open(os.path.join(out, 'manifest.json'))); by = {r['id']: r for r in man['kits']}
    got = {r['id']: r for r in json.load(open(os.path.join(out, 'slab.json'))) if 'colour' in r}
    flat = {r['id']: r for r in json.load(open(os.path.join(out, 'results.json'))) if 'colour' in r}
    order = list(dict.fromkeys(r['m'].split('/')[0] for r in man['kits'])); groups = collections.defaultdict(list)
    for i in got: groups[(by[i]['m'].split('/')[0] if by[i]['cs2'] else '', by[i]['kind'])].append(i)
    med = lambda v: float(np.median(v)) if len(v) else float('nan')
    print('%-30s %5s | flat colour, tone | slab colour, tone' % ('set and kind', 'n'))
    keys = sorted(groups, key=lambda k: (k[0] == '', order.index(k[0]) if k[0] else 0, KIND_ORDER.index(k[1])))
    for s, kd in keys:
        ids = groups[(s, kd)]; f = [flat[i] for i in ids if i in flat]
        print('%-30s %5d | %5.2f x%4.2f      | %5.2f x%4.2f' % ((SETS.get(s, s) if s else 'older sets') + ' ' + kd, len(ids), med([x['colour'] for x in f]), med([x['tone'] for x in f]),
                                                          med([got[i]['colour'] for i in ids]), med([got[i]['tone'] for i in ids])))
    for era, sel in (('CS2-drawn sets', [i for i in got if by[i]['cs2']]), ('older sets', [i for i in got if not by[i]['cs2']])):
        print('%-30s %5d | %5.2f            | %5.2f' % (era, len(sel), med([flat[i]['colour'] for i in sel if i in flat]), med([got[i]['colour'] for i in sel])))
    print('by batch of pictures (how the charm itself is drawn: hanger/rim), each at its level:')
    for key, ks in batches(man['kits']):
        lv = next((l[2] for l in SLAB_LEVELS if abs(l[0] - key[0]) <= 12 and abs(l[1] - key[1]) <= 12), 1.0)
        cells = ['%s %5.2f x%4.2f' % (kd, med([got[k['id']]['colour'] for k in ks if k['kind'] == kd and k['id'] in got]), med([got[k['id']]['tone'] for k in ks if k['kind'] == kd and k['id'] in got]))
                 for kd in KIND_ORDER if any(k['kind'] == kd and k['id'] in got for k in ks)]
        print('  %d/%d %5d  level %.3f | %s' % (key[0], key[1], len(ks), lv, ' | '.join(cells)))
    pngs = os.path.join(out, 'png-slab')
    if not os.path.isdir(pngs): return
    box, tw, th, per = (130, 4, 382, 380), 252, 376, 4      # the charm, of the picture's 512 x 384
    picks = [(k, sorted(groups[k], key=lambda i: got[i]['colour'])[len(groups[k]) // 2]) for k in keys]
    picks = [(k, i) for k, i in picks if os.path.exists(os.path.join(pngs, '%d.png' % i))]
    W = per * (2 * tw + 16); sheet = Image.new('RGB', (W, -(-len(picks) // per) * (th + 30)), (34, 36, 44)); d = ImageDraw.Draw(sheet)
    for n, ((s, kd), i) in enumerate(picks):
        ref = Image.open(os.path.join(man['refs'], by[i]['m'] + SLAB_SUFFIX)).convert('RGBA')
        ours = ref.copy(); ours.alpha_composite(Image.open(os.path.join(pngs, '%d.png' % i)).convert('RGBA').resize(ref.size, Image.LANCZOS))
        x, y = (n % per) * (2 * tw + 16), (n // per) * (th + 30)
        for j, im in enumerate((ref, ours)):
            bg = Image.new('RGBA', ref.size, (58, 60, 72, 255)); bg.alpha_composite(im); sheet.paste(bg.convert('RGB').crop(box), (x + j * tw, y + 26))
        d.text((x + 4, y + 7), '%s %s   %.1f  x%.2f' % ((SETS.get(s, s) if s else 'older sets'), kd, got[i]['colour'], got[i]['tone']), fill=(235, 235, 240))
    sheet.save(os.path.join(out, 'sheet-slab.png')); print('wrote sheet-slab.png, %d pairs' % len(picks))


def _iou(a, b):
    u = (a | b).sum(); return float((a & b).sum()) / u if u else 0.0


def upright(out):
    """Which way up: Valve's outline against ours as drawn, mirrored, upside down and turned half round. -> <out>/upright.json"""
    import numpy as np
    from PIL import Image
    man = json.load(open(os.path.join(out, 'manifest.json'))); W, H = 256, 192
    def mask(p):
        a = Image.open(p).convert('RGBA')
        return np.asarray((a if a.size == (W, H) else a.resize((W, H), Image.BOX)).getchannel('A')) > 127
    res = []
    for r in man['kits']:
        p = os.path.join(out, 'png', '%d.png' % r['id'])
        if not os.path.exists(p): continue
        th, o = mask(os.path.join(man['refs'], r['m'] + '_png.png')), mask(p)
        res.append(dict(id=r['id'], m=r['m'], cs2=r['cs2'], v=[round(_iou(th, x), 4) for x in (o, o[:, ::-1], o[::-1], o[::-1, ::-1])]))
    json.dump(res, open(os.path.join(out, 'upright.json'), 'w'), separators=(',', ':'))
    for era, name in ((1, 'pictures CS2 drew'), (0, 'older pictures')):
        rs = [x for x in res if x['cs2'] == era]; other = [x for x in rs if max(x['v'][1:]) > x['v'][0]]
        print('%s: %d; as we draw it fits best of the four for %d; another way round fits better for %d, by at most %.3f'
              % (name, len(rs), len(rs) - len(other), len(other), max([max(x['v'][1:]) - x['v'][0] for x in other] or [0])))


SETS = {'cph2024': 'Copenhagen 2024', 'sha2024': 'Shanghai 2024', 'community': 'Community capsules', 'aus2025': 'Austin 2025', 'bud2025': 'Budapest 2025',
        'cologne2026': 'Cologne 2026', 'singapore2026': 'Singapore 2026', 'tournament_assets': 'Map coins'}
SURE = ('cph2024', 'sha2024', 'community')       # sets whose pictures can only have been lit by the plain `sticker` entry
SHEETS = (('sets', 'One sticker from each set and kind, the one at its group\'s median score'), ('slab', 'In the slab charm: one sticker from each set and kind, at its group\'s median score'), ('worst', 'The thirty furthest off'), ('paper', 'Paper, closest to furthest'),
          ('holo', 'Holographic, closest to furthest'), ('glitter', 'Glitter, closest to furthest'), ('gold', 'Gold, closest to furthest'), ('foil', 'Foil, closest to furthest'),
          ('outline', 'Older pictures whose outline agrees least with ours'))


# What the page says of the metal shortfall beyond its own numbers: runs made 2026-12-14, each batch at its level (see the docstring).
SLAB_METAL_NOTE = ('Brighter highlights do not do it (most sets get worse), nor the reflected scene turned or stood on its head, nor the charm\'s own refraction, which the game\'s shader applies only where no sticker lies. '
                   'And it is not something to give a weapon: with reflections 1.4 times brighter 237 weapon icons go from 2.38 to 2.57 (153 of them worse), with 1.75 to 2.83, and with the scene\'s ambient light leaned upward instead, which fits the slab as well, to 2.64. '
                   'A weapon\'s faces are turned sideways in its icon; the slab\'s is turned up at the camera with a light almost square on. So what is missing belongs to that view, and it is not found. Nothing was changed for it.')
SLAB_BUD_FIT = '4.6'      # Budapest 2025's paper on the slab with the colour fitting forced on (fit=1)


def page(out, dest):
    """The results for the bench's page: <dest>/audit/stickers.json and the sheets beside it as JPEG (index.html's sticker section reads them)."""
    import numpy as np
    from PIL import Image
    man = json.load(open(os.path.join(out, 'manifest.json'))); res = json.load(open(os.path.join(out, 'results.json')))
    by = {r['id']: r for r in man['kits']}; rows = [dict(by[r['id']], **r) for r in res if r['id'] in by and 'colour' in r]
    order = list(dict.fromkeys(r['m'].split('/')[0] for r in man['kits']))
    for r in rows: r['set'] = r['m'].split('/')[0]
    new, old = [r for r in rows if r['cs2']], [r for r in rows if not r['cs2']]
    med = lambda rs, k: round(float(np.median([r[k] for r in rs])), 3) if rs else None
    soft = lambda rs: [r for r in rs if r['kind'] in ('paper', 'holo', 'glitter')]
    num = lambda n: format(n, ',')
    strip = [[num(len(rows)), 'stickers drawn flat and scored against the game\'s own picture'],
             ['%.3f' % med(new, 'overlap'), 'median outline overlap, the %s pictures CS2 drew' % num(len(new))],
             ['%.3f' % med(old, 'overlap'), 'median outline overlap, the %s older pictures' % num(len(old))],
             ['%.1f' % med(soft([r for r in new if r['set'] in SURE]), 'colour'), 'median colour difference: paper, holographic and glitter where the lighting is known'],
             ['%.1f' % med(soft([r for r in new if r['set'] not in SURE]), 'colour'), 'the same kinds in the 2025 and 2026 sets'],
             ['%.1f' % med([r for r in new if r['kind'] in ('gold', 'foil')], 'colour'), 'gold and foil, every set']]
    sets = []
    for s in order:
        rs = [r for r in new if r['set'] == s]
        if not rs: continue
        cells = {k: [med(g, 'colour'), med(g, 'tone'), len(g)] for k in KIND_ORDER for g in [[r for r in rs if r['kind'] == k]] if g}
        sets.append(dict(name=SETS.get(s, s), n=len(rs), own=int(any(r['rig'] != 'sticker' for r in rs)), cells=cells))
    def other(name):
        """Another slab run's rows, if it was made: <out>/<name>.json"""
        f = os.path.join(out, name + '.json')
        if not os.path.exists(f): return None
        rs = [dict(by[r['id']], **r) for r in json.load(open(f)) if r['id'] in by and 'colour' in r]
        for r in rs: r['set'] = r['m'].split('/')[0] if r['cs2'] else ''
        return rs
    pick = lambda rs, s, *kinds: [r for r in rs if (s is None or r['set'] == s) and r['kind'] in kinds]
    cs = lambda rs, s, *kinds: '%.1f' % med(pick(rs, s, *kinds), 'colour')
    ts = lambda rs, s, *kinds: '&times;%.2f' % med(pick(rs, s, *kinds), 'tone')
    slab, got = None, other('slab')
    if got:
        slab = []
        for s in order + ['']:
            rs = [r for r in got if r['set'] == s]
            if rs: slab.append(dict(name=SETS.get(s, s) if s else 'Older sets, 2014 to 2023', n=len(rs), own=0, cells={k: [med(g, 'colour'), med(g, 'tone'), len(g)] for k in KIND_ORDER for g in [[r for r in rs if r['kind'] == k]] if g}))
        strip += [[num(len(got)), 'of them also scored against the game\'s newer picture, in the slab charm'],
                  [cs(got, None, 'paper'), 'median colour difference there: paper, every set and era (holographic %s, glitter %s)' % (cs(got, None, 'holo'), cs(got, None, 'glitter'))],
                  [cs(got, None, 'gold', 'foil'), 'gold and foil there, at %s of the game\'s brightness' % ts(got, None, 'gold', 'foil')]]
    notes = []
    up = os.path.join(out, 'upright.json')
    if os.path.exists(up):
        u = json.load(open(up)); other_way = [x for x in u if max(x['v'][1:]) > x['v'][0]]
        notes.append('<b>Outlines agree, and every sticker is the right way up.</b> Each outline was also tried mirrored, upside down and turned half round: the way we draw it fits best for %s of %s, and the other %d are near-symmetric shapes where two ways differ by %.3f at most. That settles which picture a sticker shows, how large, and which way up. The model, camera and material are the game\'s own; only the framing of Copenhagen 2024\'s pictures (4%% tighter) and of the older ones was fitted.'
                     % (num(len(u) - len(other_way)), num(len(u)), len(other_way), max([max(x['v'][1:]) - x['v'][0] for x in other_way] or [0])))
    c = lambda s, k: next(x['cells'][k] for x in sets if x['name'] == SETS[s])
    rng = lambda k: '%.1f to %.1f' % (min(c(s, k)[0] for s in SURE), max(c(s, k)[0] for s in SURE))
    notes.append('<b>Paper, holographic and glitter stickers match their flat pictures where the lighting is known.</b> In the 2024 sets and the community capsules, whose pictures can only have been lit one way, paper scores %s, holographic %s and glitter %s. The weapons score 2.1.' % (rng('paper'), rng('holo'), rng('glitter')))
    if got:
        flat_ = lambda s, k: '%.1f at &times;%.2f' % tuple(c(s, k)[:2])
        notes.append('<b>Flat pictures of metal are out of date; the slab charm\'s are the ones to go by.</b> Against its flat picture gold comes out dark: Copenhagen 2024 scores %s, Shanghai 2024 %s, Austin\'s foil %s. '
                     'The game has a second picture of a sticker, sealed in the Sticker Slab charm, drawn in late 2025 or after by today\'s shader, also for the older sets whose flat pictures are CS:GO\'s: %s stickers have one. '
                     'Drawn the same way - the sticker on the charm\'s face, under the charm\'s two lights - Copenhagen\'s gold scores %s at %s, Shanghai\'s %s and Austin\'s foil %s. The game\'s own slab picture of Copenhagen\'s gold is dark, where its flat picture is bright. '
                     'Pictures found outside the files agree as far as they go: on third-party craft listings, which show a capture from the game beside the item\'s inspect link, Copenhagen gold on an SG 553 is dark with gold rims and Shanghai gold on an AK-47 is bright.'
                     % (flat_('cph2024', 'gold'), flat_('sha2024', 'gold'), flat_('aus2025', 'foil'), num(len(got)), cs(got, 'cph2024', 'gold'), ts(got, 'cph2024', 'gold'), cs(got, 'sha2024', 'gold'), cs(got, 'aus2025', 'foil')))
        raw, bs = other('slab-nolevels'), batches(man['kits'])
        level = lambda key: next((l[2] for l in SLAB_LEVELS if abs(l[0] - key[0]) <= 12 and abs(l[1] - key[1]) <= 12), 1.0)
        if raw and len(bs) >= 5:
            ids = [set(k['id'] for k in ks) for _, ks in bs]; t = lambda i: '&times;%.2f' % med([r for r in raw if r['id'] in ids[i] and r['kind'] == 'paper'], 'tone')
            notes.append('<b>The slab pictures were drawn in batches, each under its own light.</b> The charm\'s own hanger and rim, which no sticker reaches, come out the same to the last digit in all %s pictures of everything issued before 2026, brighter in Cologne 2026\'s %s, different again in Singapore 2026\'s %d (which also show the charm 2.2%% larger: they are scored in that pose), and darker than any in two small batches, %d community stickers and %d of Budapest 2025\'s. '
                         'The files hold one set of lights, today\'s. Under it paper reads %s against Cologne\'s batch and %s against Singapore\'s, but %s against the earlier one in every set, and %s and %s against the two small ones - the same materials as their sets\' other stickers. '
                         'So each batch is drawn at a light level of its own, one number fitted on that batch\'s paper alone (%s of today\'s for the pictures before 2026); the other kinds are then predictions. With that, paper scores %s over all %s paper stickers of every set and era, holographic %s and glitter %s. The weapons score 2.1.'
                         % (num(len(bs[0][1])), num(len(bs[1][1])), len(bs[2][1]), len(bs[3][1]), len(bs[4][1]), t(1), t(2), t(0), t(3), t(4), '%.2f' % level(bs[0][0]),
                            cs(got, None, 'paper'), num(len(pick(got, None, 'paper'))), cs(got, None, 'holo'), cs(got, None, 'glitter')))
        old = other('slab-oldcap')
        if old:
            notes.append('<b>One thing the slab did correct.</b> The game scales a reflection by the ambient light on a face over the reflected scene\'s own light on it, up to a cap that rises with roughness. We had held that scale to 1. In the icon scene it is 0.6 to 0.9 on a face turned sideways, as a weapon\'s are in its icon, and 1.4 on one turned up, as the slab\'s is. '
                         'With the cap loosened (1 + 4.5 &times; roughness, now the default) gold and foil together went from %s to %s on the slab (Shanghai\'s gold %s to %s, Cologne\'s %s to %s, Singapore\'s %s to %s), while 237 weapon icons (2.38) and a tenth of the flat pictures (7.08) did not move.'
                         % (cs(old, None, 'gold', 'foil'), cs(got, None, 'gold', 'foil'), cs(old, 'sha2024', 'gold'), cs(got, 'sha2024', 'gold'), cs(old, 'cologne2026', 'gold'), cs(got, 'cologne2026', 'gold'), cs(old, 'singapore2026', 'gold'), cs(got, 'singapore2026', 'gold')))
        g = lambda s, k='gold': '%s (%s)' % (ts(got, s, k), cs(got, s, k))
        metal = ('<b>Metal is still a tenth to a quarter dark, in every set.</b> With each batch at its own level gold reads %s for Copenhagen, %s for Shanghai, %s for the older sets\' %s golds and %s for their foils, %s for Austin, %s for Budapest, %s for Cologne and %s for Singapore. '
                 'Before the batches were told apart the earlier sets\' gold looked exact, because their pictures are a fifth dimmer overall, and the two 2026 sets looked like a case of their own. They are not: it is one shortfall. '
                 % (g('cph2024'), g('sha2024'), g(''), num(len(pick(got, '', 'gold'))), g('', 'foil'), g('aus2025'), g('bud2025'), g('cologne2026'), g('singapore2026')))
        more = other('slab-env175')
        if more:
            metal += ('What it wants is more reflected light on a face turned up at the camera: with reflections 1.75 times brighter, gold and foil together score %s (from %s) - Copenhagen %s, Shanghai %s, the older sets %s, Cologne %s, Singapore %s - and paper does not move. '
                      % (cs(more, None, 'gold', 'foil'), cs(got, None, 'gold', 'foil'), cs(more, 'cph2024', 'gold'), cs(more, 'sha2024', 'gold'), cs(more, '', 'gold'), cs(more, 'cologne2026', 'gold'), cs(more, 'singapore2026', 'gold')))
        notes.append(metal + SLAB_METAL_NOTE)
    notes.append('<b>The 2025 and 2026 sets\' flat pictures are lit by something the files do not say.</b> Austin, Cologne and Singapore have lighting entries per kind of sticker, and no file says which sticker uses which; here each takes the entry its name suggests. Gold plainly belongs to its own (8 to 10 under it, 11 to 27 under any other), but Austin\'s paper scores 3.9 under the plain lighting and %.1f under the entry named for it. Budapest 2025 has no entry of its own and comes out a tenth or more darker than its flat pictures in every kind: its materials switch the game\'s colour fitting off, and those pictures were drawn with it on (paper %.1f at &times;%.2f as the material says, 2.8 at &times;1.00 with the fitting forced on).' % (c('aus2025', 'paper')[0], c('bud2025', 'paper')[0], c('bud2025', 'paper')[1])
                 + ((' The slab pictures settle which a sticker follows today: there Budapest\'s paper scores %s as the material says and ' + SLAB_BUD_FIT + ' with the fitting forced on. So the materials were changed after the flat pictures were made, and we draw what the game draws now.') % cs(got, 'bud2025', 'paper') if got else ''))
    notes += [
        '<b>One fault of ours, found by this check and fixed.</b> The pass that draws a sticker over a gap in a weapon\'s body left the wrong texture bound as that surface\'s normal map on its first frame, which leaned the surface over. Every flat sticker\'s highlights were wrong until then (foil scored 29, now 11; gold 22, now 8); on the site it touched the AK-47\'s handguard slot.',
        '<b>Not covered here:</b> where a sticker sits on a weapon and how it is turned there - the section below checks those against captures of real items - and how it wears, which nothing checks yet.']
    os.makedirs(os.path.join(dest, 'audit'), exist_ok=True); sheets = []
    for name, label in SHEETS:
        src = os.path.join(out, 'sheet-%s.png' % name)
        if not os.path.exists(src): continue
        im = Image.open(src).convert('RGB'); im.save(os.path.join(dest, 'audit', 'stickers_%s.jpg' % name), quality=88, optimize=True)
        sheets.append(dict(file='audit/stickers_%s.jpg' % name, label=label, w=im.width, h=im.height))
    json.dump(dict(strip=strip, kinds=KIND_ORDER, sets=sets, slab=slab, notes=notes, sheets=sheets), open(os.path.join(dest, 'audit', 'stickers.json'), 'w'), indent=1)
    print('wrote', os.path.join(dest, 'audit', 'stickers.json'), 'and %d sheets' % len(sheets))


if __name__ == '__main__':
    {'prep': prep, 'report': report, 'upright': upright, 'slab': slab, 'page': page}[sys.argv[1]](*sys.argv[2:])
