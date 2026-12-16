#!/usr/bin/env python3
"""Charms for the pack: their models, their materials with what a pattern number does to them,
and where one hangs on each gun.

    python -I tools/charms.py [weapon ...]   # writes <pack>/kc/; weapons named: only where one hangs on them, the rest kept

A charm (`keychain_definitions` in items_game.txt) is a small model of its own: a chain of two
short links and a body, three bones in all. The 82 of them are 16 shapes; what tells most of
them apart is the material.

Where one hangs. An item stores an offset, and it is a place in the gun's own model, in inches
(x forward, y left, z up): read that way, 274 charms on real guns sit on the gun's surface to a
ten-thousandth of an inch at the median and 0.11 at the worst. A gun's model lists the faces a
charm may be put on (KeychainMarkup): four corners each, and the bone it rides on - a pump, a
slide - which the icon pose may have moved. An offset lies on one of them to a thousandth of an
inch, and the charm stands out from the gun the way that face does: the back of a Glock's slide
turns it to face backwards, as the game's own pictures of such crafts show. In its own frame a
charm's chain starts at the origin, stands out along +y, and its body hangs down -z.

What a pattern does. A charm's material carries small compiled expressions over
$KeychainSeed, the item's pattern over 100000 (real ones run from 96 to 99,831), each setting
one number of the shader's colour adjustment: mostly a turn of the hue, on some charms also
brightness, saturation, gloss, glitter. A hot pencil's is `lerp(0, 480, 0.6 * seed^2)` degrees.
They are written out here as the list of operations the game runs, with the seed as `s`, for
the renderer to run (SkinRenderer.charmParams).

How it swings. A charm's model says how the game moves it: as a piece of its cloth, a few weights
held in the shape of three hinges - the first link turns along the gun's side about the pin it
hangs from, and out from the gun; the body turns out from the link - each with the angles it may
reach, under a gravity of 360 inches a second squared and with no drag stated. `swing` reduces
the weights to what the motion depends on, for SkinRenderer's _kcSwing.

Written:
    index.json   shapes, materials, charms, mounts and each charm's own staging for its picture
    <shape>.bin  float32 positions (inches, the gun's axes), normals, UVs; u16 indices. A shape's `parts` are its
                 materials', each a list of runs of indices: [first, count, the bone they ride on]
    tex/*.png    the materials' pictures, as the game holds them

The models and materials are read from extracts beside the others:
    Source2Viewer-CLI -i pak01_dir.vpk --vpk_filepath weapons/keychains/ -e vmdl_c -o extract/charms/model -d --gltf_export_format gltf --gltf_export_animations
    Source2Viewer-CLI -i pak01_dir.vpk --vpk_filepath weapons/keychains/ -e vmat_c -o extract/charms/mat -d
    Source2Viewer-CLI -i pak01_dir.vpk --vpk_filepath weapons/keychains/ -e vtex_c -o extract/charms/raw -d      (and items/assets/keychains/, workshop/keychains/)
    Source2Viewer-CLI -i pak01_dir.vpk --vpk_filepath weapons/keychains/ -e vmdl_c -b PHYS > extract/charms/phys/all.txt
"""
import glob, json, os, re, shutil, struct, subprocess, sys
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import iconpose, iconrig, stattrak, vfxexpr  # noqa: E402
from stattrak import AXES, EXTRACT, INCH, PACK, RENDER, gltflib, trs  # noqa: E402
import vdf  # noqa: E402

BASE = os.path.join(EXTRACT, 'charms')
MODEL, MAT, RAW = (os.path.join(BASE, d) for d in ('model', 'mat', 'raw'))
OUT = os.path.join(PACK, 'kc')
# what a charm's material says that the shader reads for it, with the shader's own defaults
NUM = dict(g_fContrast=1, g_fBrightness=1, g_fHueShift=0, g_fSaturation=1, g_fTextureRoughnessContrast=1, g_fTextureRoughnessBrightness=1, g_flMetalnessTransitionBias=2,
           g_flPearlescentScale=0, g_fGlitterIntensity=0, g_fGlitterScale=10, g_fGlitterRainbowSpread=0, g_fGlitterRainbowBalance=0.25,
           g_flIridescentScale=2, g_flIridescentStrength=0.75, g_flIridescentHueShift=0.5, g_fDetailBlendFactor=1, g_flDetailTexCoordRotation=0, g_flUvScale1=1, g_flTexCoordRotation=0,
           g_nDetailBlendMode=0)
VEC = dict(g_vMetalnessRemapRange=[0, 1], g_vColorTint=[1, 1, 1], g_vDetailTexCoordOffset=[0, 0], g_vDetailTexCoordScale=[1, 1], g_vTexCoordOffset=[0, 0], g_vTexCoordScale=[1, 1])
BOOL = ['F_ENABLE_ADJUSTMENTS', 'F_TINT_MASK', 'F_ENABLE_SFX_MASK', 'F_GLITTER', 'F_IRIDESCENCE', 'F_DETAIL_TEXTURE', 'g_bMaskDetailTextureByTintMask', 'g_bMaskRoughnessAdjustmentsByTintMask']
# the liquid's shader's: what its materials say of each of these goes straight to liquid.fs.txt, which has them by the same names
LIQUID = ['g_flMaskMinimum', 'g_flMaskMaximum', 'g_flLiquidWobbleSpeed', 'g_flLiquidWobbleScale', 'g_flLiquidWobbleWavelength', 'g_flLiquidBrightness', 'g_flLiquidInnerGlow', 'g_flLiquidEmissiveStrength',
          'g_flSurfaceTension', 'g_flLiquidSharpness', 'g_flBrightenEmptyArea', 'g_flLiquidBackOffset', 'g_flLiquidBackCylinderOrSphere', 'g_flLiquidBackFade', 'g_flWaterLineStrength', 'g_flFresnelGlassThickness',
          'g_flLiquidSpecularStrength', 'g_flLiquidSurfaceSpecularStrength', 'g_flLiquidRoughness', 'g_flCubeRefractTransparency', 'g_flCubeRefractLiquidTransparency', 'g_flCubeRefractBrightness',
          'g_flRefractRoughnessMultiplier', 'g_flGlassRefraction', 'g_flLiquidRefraction', 'g_flLiquidSurfaceRefraction', 'g_flBubbleScale', 'g_flBubbleSpaceScale', 'g_flBubblesMinimum', 'g_flBubblesMaximum',
          'g_flBubbleDepthFalloff', 'g_flBubbleStrength', 'g_flBubbleSpeed', 'g_flBubbleOpacity']
SEED = '$KeychainSeed'
REST = {'$ent_weapon_shake': 0.0}     # what an expression reads besides the seed: the gun lying still


# ---------------------------------------------------------------- a material's expressions

def compiled():
    """From the compiled materials: {material: {parameter: the bytes of its expression}}, and {material: {texture: the file it names}}."""
    txt = os.path.join(BASE, 'materials.txt')
    if not os.path.exists(txt):
        out = ''
        for p in ('weapons/keychains/',):
            out += subprocess.run([stattrak.CLI, '-i', stattrak.VPK, '--vpk_filepath', p, '-e', 'vmat_c', '-b', 'DATA'], capture_output=True, text=True, check=True).stdout
        open(txt, 'w').write(out)
    res, tex = {}, {}
    for m in re.split(r'(?=\n\tm_materialName = )', open(txt).read())[1:]:
        name = re.search(r'm_materialName = "([^"]+)"', m).group(1)
        block = re.search(r'm_dynamicParams = \n?\s*\[(.*?)\n\t\]', m, re.S)
        res[name] = {k: bytes.fromhex(re.sub(r'\s', '', v)) for k, v in re.findall(r'm_name = "([^"]+)"\s*m_value =\s*#\[([0-9A-F\s]+)\]', block.group(1))} if block else {}
        tex[name] = dict(re.findall(r'm_name = "(g_t\w+)"\s*m_pValue = resource:"([^"]+)"', m))
    return res, tex


OPS = {'==': 'eq', '!=': 'ne', '>': 'gt', '>=': 'ge', '<': 'lt', '<=': 'le', '+': '+', '-': '-', '*': '*', '/': '/', '%': '%'}


def operations(b):
    """An expression as the list of stack operations it is: a number pushes itself, 's' the seed,
    ['=', i] / ['@', i] store and recall a local, and a name is an operation. None when it reads
    something else than the seed (then it is worked out here, for a gun at rest)."""
    tok, out, i = {vfxexpr.token(SEED): 's'}, [], 0
    f5 = lambda x: float('%.7g' % x)
    while i < len(b):
        op = b[i]
        if op == 0x00: break
        if op == 0x06:
            out.append(vfxexpr.FUNCS[b[i + 1]]); i += 3
        elif op == 0x07: out.append(f5(struct.unpack_from('<f', b, i + 1)[0])); i += 5
        elif op == 0x08: out.append(['=', b[i + 1]]); i += 2
        elif op == 0x09: out.append(['@', b[i + 1]]); i += 2
        elif op in vfxexpr.BIN: out.append(OPS[vfxexpr.BIN[op]]); i += 1
        elif op == 0x18: out.append('neg'); i += 1
        elif op in (0x19, 0x1d):
            t = tok.get(struct.unpack_from('<I', b, i + 1)[0])
            if not t: return None
            out.append(t); i += 5
        else: return None
    return out


def run_ops(ops, s):
    """The renderer's own reading of that list (SkinRenderer.charmParams), to hold against the game's bytes."""
    st, loc = [], {}
    fn = {'lerp': (3, lambda a, b, t: a + (b - a) * t), 'pow': (2, lambda a, b: a ** b), 'frac': (1, lambda a: a - np.floor(a)), 'abs': (1, abs), 'sin': (1, np.sin), 'cos': (1, np.cos),
          'clamp': (3, lambda a, lo, hi: min(max(a, lo), hi)), 'min': (2, min), 'max': (2, max), 'saturate': (1, lambda a: min(max(a, 0), 1)), 'sqrt': (1, np.sqrt), 'floor': (1, np.floor),
          'float2': (2, lambda a, b: [a, b]), 'neg': (1, lambda a: -a), '+': (2, lambda a, b: a + b), '-': (2, lambda a, b: a - b), '*': (2, lambda a, b: a * b), '/': (2, lambda a, b: a / b),
          'gt': (2, lambda a, b: float(a > b)), 'ge': (2, lambda a, b: float(a >= b)), 'lt': (2, lambda a, b: float(a < b)), 'le': (2, lambda a, b: float(a <= b)), 'eq': (2, lambda a, b: float(a == b)), 'ne': (2, lambda a, b: float(a != b))}
    for o in ops:
        if o == 's': st.append(s)
        elif isinstance(o, list): (loc.__setitem__(o[1], st.pop()) if o[0] == '=' else st.append(loc[o[1]]))
        elif isinstance(o, str):
            n, f = fn[o]; a = st[len(st) - n:]; del st[len(st) - n:]; st.append(f(*a))
        else: st.append(o)
    return st[-1]


# ---------------------------------------------------------------- materials

def picture(ref):
    """The raw picture behind a decompiled material's `<file>_<hash>_<Channel>.png`, or None for a constant."""
    if not ref or ref.startswith('['): return None
    stem = re.sub(r'_[A-Za-z0-9]+\.png$', '.png', ref)
    for root in (RAW, MAT):
        if os.path.exists(os.path.join(root, stem)): return os.path.join(root, stem)
    p = os.path.join(MAT, ref)
    return p if os.path.exists(p) else None


def keep(path, name):
    dst = os.path.join(OUT, 'tex', name)
    if not os.path.exists(dst): shutil.copyfile(path, dst)
    return name


def liquid(path, d, code):
    """A material with liquid in it (csgo_simple_liquid: the lighter's glass and its back). Its three pictures keep
    the glass's roughness in the normal's alpha and its metalness in the colour's; here those two and the liquid's mask
    are one picture. What its expressions read besides the seed is how the liquid's bone leans: upright, at rest. Its
    numbers go as they are (q): the liquid's middle, the levels it has empty, half full and full, how stirred it is."""
    num, vec = lambda k, z: float(d.get(k, z)), lambda k: [float(q) for q in d[k].strip('[]').split()][:3]
    one = dict(g_flLiquidBackCylinderOrSphere=0, g_flGlassRefraction=1.03, g_flLiquidRefraction=0.75, g_flLiquidSurfaceRefraction=0.8)   # the shader's own values for what the second one leaves unsaid
    c, n, k = (picture(d[t]) for t in ('TextureColorA', 'TextureNormalA', 'TextureLiquidMask'))
    stem = os.path.basename(c)[:-4]; names = [stem + '_rgb.png', os.path.basename(n)[:-4] + '_rgb.png', stem + '_rmo.png']
    if not all(os.path.exists(os.path.join(OUT, 'tex', q)) for q in names):
        C, N, K = (np.asarray(Image.open(q).convert('RGBA')) for q in (c, n, k))
        for q, a in zip(names, (C[..., :3], N[..., :3], np.dstack([N[..., 3], K[..., 0], C[..., 3]]))): Image.fromarray(a).save(os.path.join(OUT, 'tex', q))
    def at_rest(k):
        rest = {vfxexpr.token('$bone_upvector$liquid_surface'): [0, 0, 1, 0]}
        return vfxexpr.evaluate(code[k], lambda h: rest.get(h, 0.0), [], has=lambda h: True)
    f5 = lambda x: float('%.5g' % x)
    q = {t: f5(num(t, one.get(t, 0))) for t in LIQUID}
    assert abs(at_rest('g_vTestGravityDir')[2] / np.linalg.norm(at_rest('g_vTestGravityDir')[:3]) + 1) < 1e-6, path   # hanging still, it lies level
    m = dict(shader=d['shader'][:-4], t=dict(c=names[0], n=names[1], r=names[2]), on=[], p={}, x={},
             q=dict(bg=int(d.get('F_OPAQUE_REFRACT') == '1'), n=q, centre=vec('g_flLiquidCenterOffset'), levels=vec('g_vLiquidLevelUpwardsMinMidMax'), colour=vec('g_vLiquidColor'), bubble=[vec('g_vBubbleColorInner'), vec('g_vBubbleColorOuter')],
                    stir=f5(at_rest('g_flTestAgitation')[0]), height=num('g_flLiquidLevelHeight', 0), hue=num('g_flLiquidColorHueShift', 0)))
    for k, t in (('g_flLiquidColorHueShift', 'hue'), ('g_flLiquidLevelHeight', 'height')):
        if k in code: m['q'][t] = operations(code[k]); assert m['q'][t], (path, k)
    return m


BEHIND = 0.06          # what stands behind the slab's frosted glass, on average: a gun in the icon scene's light
def frosted(d, name):
    """The slab's window. The game blurs the frame behind it into the material's colour (D_USE_BGREFRACT), pulled seven
    tenths of the way to a flat grey on the way: that share of it hardly depends on what is behind, so it is worked out
    here once, for a gun's usual brightness, and written into the colour picture."""
    out = name[:-4] + '_window.png'; dst = os.path.join(OUT, 'tex', out)
    if not os.path.exists(dst):
        num = lambda k: float(d[k]); c = np.asarray(Image.open(os.path.join(OUT, 'tex', name)).convert('RGB')).astype(np.float64) / 255
        with Image.open(picture(d['TextureOpaqueRefractMask'])) as im: k = np.asarray(im.convert('RGB').resize(c.shape[1::-1], Image.BILINEAR))[..., :1] / 255.0 * num('g_flRefractOpacity')
        lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
        lin = lin * (1 - k) + (0.5 + (BEHIND - 0.5) * (1 + num('g_flRefractContrast'))) * num('g_flRefractBrightness') * k
        Image.fromarray(np.round(np.clip(np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.maximum(lin, 1e-9) ** (1 / 2.4) - 0.055), 0, 1) * 255).astype(np.uint8)).save(dst)
    return out


def material(path, code, files, notes):
    src = open(os.path.join(MAT, path), encoding='utf-8', errors='replace').read()
    d = dict(re.findall(r'^\t"([^"]+)"\s+"([^"]*)"', src, re.M))
    if d['shader'].startswith('csgo_simple_liquid'): return liquid(path, d, code)
    m = dict(shader=d['shader'][:-4]); p = {}
    on = [k for k in BOOL if d.get(k) == '1']
    for k, dflt in NUM.items(): p[k] = float(d.get(k, dflt))
    for k, dflt in VEC.items(): p[k] = [float(x) for x in d[k].strip('[]').split()][:len(dflt)] if k in d else dflt
    x = {}
    for k, b in code.items():
        ops = operations(b)
        if ops is None:
            try:
                v = vfxexpr.evaluate(b, lambda h: next((z for n, z in REST.items() if vfxexpr.token(n) == h), 0.0), [], has=lambda h: False)
            except Exception as e:
                notes.append('%s: %s not read (%s)' % (path, k, e)); continue
            if k in p: p[k] = [float(q) for q in v[:len(p[k])]] if isinstance(p[k], list) else float(v[0])
            else: notes.append('%s: %s, at rest %s, is not a number the renderer knows' % (path, k, v))
            continue
        if k not in p: notes.append('%s: a pattern sets %s, which the renderer does not know' % (path, k)); continue
        for s in (0, 1e-5, 0.1234, 0.5, 0.77, 1.0):          # the list, run as the renderer runs it, against the game's bytes
            want, got = vfxexpr.evaluate(b, lambda h: s, []), run_ops(ops, s)
            got = got if isinstance(got, list) else [got]
            assert np.allclose(want[:len(got)], got, atol=1e-4, rtol=1e-4), (path, k, s, want, got)
        x[k] = ops
    t = {}
    if d.get('F_STICKERS') == '1': m['seal'] = keep(picture(d['TextureStickerWepInputs']), os.path.basename(picture(d['TextureStickerWepInputs'])))   # it takes a sticker, at offset 0 and scale 1 of its second UV set
    for key, name in (('c', 'TextureColor'), ('r', 'TextureRoughness'), ('n', 'TextureNormal'), ('a', 'TextureAmbientOcclusion'), ('t', 'TextureTintMask'), ('d', 'TextureDetail'), ('g', 'TextureGlitterNormal')):
        if key == 't' and 'F_TINT_MASK' not in on or key == 'd' and 'F_DETAIL_TEXTURE' not in on and not ('default_detail' not in d.get(name, 'default_detail') and not d.get(name, '[').startswith('[')) or key == 'g' and 'F_GLITTER' not in on: continue
        ref = d.get(name, '')
        if key == 'd' and not ref: continue
        f = picture(ref)
        if f:
            with Image.open(f) as im:
                if im.size == (1, 1): t[key] = list(im.convert('RGBA').getpixel((0, 0))); continue
            t[key] = keep(f, os.path.basename(f))
        elif ref.startswith('['): t[key] = [round(float(q) * 255) for q in ref.strip('[]').split()]
        elif ref: notes.append('%s: no file for %s %s' % (path, name, ref))
    if d.get('F_OPAQUE_REFRACT') == '1': t['c'] = frosted(d, t['c'])
    # the decompiler writes a flat mask as the constant it was made from, and the default one, which is white, as nothing
    # at all: 0 0 0 0. Only the file the material names tells them apart. The yarn USP names the default and its colour
    # turns all over; the dog tags name a flat one of their own, at nought, and theirs never changes.
    if os.path.basename(files.get('g_tTintMask', '')).startswith('default_mask'): t.pop('t', None)
    if t.get('a') == [255, 255, 255, 255]: del t['a']
    if isinstance(t.get('r'), list): t['r'] = [t['r'][0], 0 if t['r'][1] == t['r'][0] else t['r'][1], 0, 255]   # a grey one is a one-channel picture read into all three: the file itself has no metalness (its stated average is 0.098, 0, 0)
    m.update(t=t, on=on, p={k: v for k, v in p.items() if v != NUM.get(k, VEC.get(k))}, x=x)
    return m


# ---------------------------------------------------------------- models

def read_model(path, uv2=False):
    """(raw mesh bytes, its record): positions in inches on the gun's axes, at the bind pose."""
    g = json.load(open(path)); bufs = gltflib._buffers(g, os.path.dirname(path))
    back = lambda a: a @ AXES          # the export's axes -> the gun's (AXES is a rotation, rows are the export's)
    P, N, U, U2, J, I, parts, off, ni = [], [], [], [], [], [], [], 0, 0
    skin = g['skins'][0]; names = [g['nodes'][j]['name'] for j in skin['joints']]
    for mesh in g['meshes']:
        for prim in mesh['primitives']:
            at = prim['attributes']; idx = gltflib.accessor(g, bufs, prim['indices']).astype(np.int64).ravel()
            used = np.unique(idx); new = np.zeros(int(idx.max()) + 1, np.int64); new[used] = np.arange(len(used))
            j = gltflib.accessor(g, bufs, at['JOINTS_0']).astype(np.int64)[used]; w = gltflib.accessor(g, bufs, at['WEIGHTS_0']).astype(np.float64)[used]
            assert (w.max(1) > 0.999).all(), path + ': a vertex on two bones'
            P.append(back(gltflib.accessor(g, bufs, at['POSITION']).astype(np.float64)[used]) / INCH); N.append(back(gltflib.accessor(g, bufs, at['NORMAL']).astype(np.float64)[used]))
            U.append(gltflib.accessor(g, bufs, at['TEXCOORD_0']).astype(np.float64)[used]); U2.append(gltflib.accessor(g, bufs, at['TEXCOORD_1']).astype(np.float64)[used] if uv2 else np.zeros((len(used), 2))); J.append(j[np.arange(len(used)), w.argmax(1)])
            # each part's triangles by the bone they ride on, so a bone is a run of indices with a placement of its own
            tri = new[idx].reshape(-1, 3); bone = J[-1][tri]
            split = int((bone != bone[:, :1]).any(1).sum())
            if split: print('  %s: %d of %d triangles reach across two bones; they go with the lower one' % (os.path.basename(path), split, len(tri)))
            bone = np.repeat(bone.max(1)[:, None], 3, 1)
            runs = []
            for b in np.unique(bone[:, 0]):
                t = tri[bone[:, 0] == b]; I.append(t.ravel() + off); runs.append([ni, int(t.size), int(b)]); ni += int(t.size)
            parts.append(runs); off += len(used)
    P, N, U, U2, J, I = (np.concatenate(a) for a in (P, N, U, U2, J, I))
    # the bones: where each stands at rest, and the one held pose the model brings (`inspect`)
    inv = iconpose._acc(g, bufs, skin['inverseBindMatrices']).reshape(-1, 4, 4).transpose(0, 2, 1)
    T = np.eye(4); T[:3, :3] = AXES.T / INCH; Ti = np.linalg.inv(T)
    rest = [(T @ np.linalg.inv(m) @ Ti)[:3, 3] for m in inv]
    sk = iconpose.skin_matrices(path, 'inspect')
    pose = [[round(float(q), 6) for q in (T @ sk[n] @ Ti)[:3].ravel()] for n in names] if sk else None
    raw = P.astype('<f4').tobytes() + N.astype('<f4').tobytes() + U.astype('<f4').tobytes() + (U2.astype('<f4').tobytes() if uv2 else b'') + I.astype('<u2').tobytes()
    return raw, dict(**(dict(uv2=1) if uv2 else {}), nv=len(P), ni=len(I), parts=parts, bones=names, at=[[round(float(q), 4) for q in r] for r in rest], inspect=pose,
                     lo=[round(float(q), 4) for q in P.min(0)], hi=[round(float(q), 4) for q in P.max(0)])


def swing(text):
    """What a charm's motion depends on, from its model's PHYS block (the game's cloth: weights, and hinges between
    them): [L, m, k, side, out, in, out]. The body hangs from the link's end as one weight L inches below it, m of
    the charm's weight, and the rest at the link's end: the two points a rigid body swings the same as. k is what the
    wide link adds to the weight to be turned along the gun's side, in the charm's weight by square inches. Then, in
    degrees, how far from how it hangs at rest: the link along the gun's side either way, the link out from the gun (the
    gun itself stops it the other way), the body in and out from the link's line."""
    def block(name):
        i = text.index('\t' + name + ' = '); j = k = text.index('[', i); d = 0
        while True:
            d += (text[k] == '[') - (text[k] == ']'); k += 1
            if not d: return text[j:k]
    nums = lambda t: [float(x) for x in re.findall(r'-?\d+\.?\d*(?:e-?\d+)?', t)]
    names = re.findall(r'"([^"]*)"', block('m_CtrlName')); P = np.array(nums(block('m_InitPose'))).reshape(-1, 8)[:, :3]
    inv = np.array(nums(block('m_NodeInvMasses'))); m = np.where(inv > 0, 1 / np.where(inv > 0, inv, 1), 0)
    falls = {float(x) for x in re.findall(r'flGravity = (\S+)', block('m_NodeIntegrator'))}
    assert 360.0 in falls and 'flDefaultVelAirDrag = 0.0' in text and 'flDefaultExpAirDrag = 0.0' in text, falls
    p2 = P[names.index('joint3')]; d1 = P[names.index('joint2')][2] - p2[2]
    for n in ('joint2', 'joint3'): m[names.index(n)] = 0        # the bones follow the weights; they are none
    body = [i for i, n in enumerate(names) if m[i] and not n.startswith('$ccjoint2')]
    M, r = m[body].sum(), P[body] - p2; S = -(m[body] * r[:, 2]).sum(); L = (m[body] * (r[:, 1] ** 2 + r[:, 2] ** 2)).sum() / S
    mb = S / L; k = (m * (P[:, 0] ** 2 + P[:, 2] ** 2)).sum() - (M - mb) * d1 ** 2 - mb * (d1 + L) ** 2
    node = lambda a: {names.index(a + '0'), names.index(a + '1')}
    pin, link, end, low = node('$ccjoint1_'), node('$ccjoint2_'), {names.index('$ccjoint3_0'), names.index('$ccjoint3_1')}, {names.index('$ccjoint3_2'), names.index('$ccjoint3_3')}
    reach = {}
    for h in re.finditer(r'nNode =\s*\[([^\]]*)\].*?flAngleCenter = (\S+)\s*flAngleExtents = (\S+)', block('m_HingeLimits'), re.S):
        a, b, f, g, f2, g2 = (int(x) for x in re.findall(r'\d+', h[1])); e = (P[b] - P[a]) / np.linalg.norm(P[b] - P[a])
        key = (frozenset((a, b)), frozenset((g, g2)))
        def angle(turn):        # between the two flaps, the second turned about the hinge by `turn`
            u, w = ((P[x] + P[y]) / 2 - P[a] for x, y in ((f, f2), (g, g2))); w = w - e * (w @ e); u = u - e * (u @ e)
            w = w * np.cos(turn) + np.cross(e, w) * np.sin(turn); return np.arctan2(np.cross(u, w) @ e, u @ w)
        rest = (angle(0) - float(h[2]) + np.pi) % (2 * np.pi) - np.pi; lo, hi = -float(h[3]) - rest, float(h[3]) - rest      # how far about +e it may turn from rest
        if key[0] == frozenset(pin) and key[1] <= link: reach.setdefault('side', []).extend((-lo, hi))
        elif key in ((frozenset(link), frozenset(end)), (frozenset(end), frozenset(low))): reach['link' if key[0] == frozenset(link) else 'body'] = (-lo, hi) if np.cross(e, [0, 0, -1])[1] > 0 else (hi, -lo)
    deg = lambda x: int(round(np.degrees(x))); side = {deg(x) for x in reach['side']}
    assert len(side) == 1 and k > 0, (reach, k)
    return [round(float(L), 4), round(float(mb / M), 4), round(float(k / M), 4), side.pop(), deg(reach['link'][1]), *map(deg, reach['body'])]


def model_materials(model):
    """The materials of a model's parts, in the order the export lists them (the export names none)."""
    txt = stattrak.dump(model)
    return re.findall(r'm_material = resource(?:_name)?:"([^"]+)"', txt)


# ---------------------------------------------------------------- where one hangs

def faces(text):
    """The model's KeychainMarkup: [(legacy, bone, 4 corners: top left, top right, bottom left, bottom right)]."""
    i = text.find('KeychainMarkup')
    if i < 0: return []
    out, blk = [], text[i:]
    for m in re.finditer(r'\{\s*(LegacyModel = true\s*)?(?:[A-Za-z]+ = [^\n]+\s*)*?BoneName = "([^"]+)"\s*Corners =\s*\[([^\]]+)\]', blk):
        c = [float(x) for x in m[3].replace('\n', ' ').split(',') if x.strip()]
        if len(c) == 12: out.append((bool(m[1]), m[2], np.array(c).reshape(4, 3)))
    return out


def mounts(key, model, old):
    """{body: {f: [frame...], q: [[which frame, 12 numbers]...]}}: 3x4s from the gun's own frame in inches to the
    pack's mesh of that body, one per bone that stands differently in the icon pose; and the faces, four corners
    each, with the frame each goes by. `l`: a frame on the left hand's gun of a pair."""
    text = stattrak.dump(model); pose = iconpose.skin_matrices(iconpose.model_gltf(model)) or {}
    S = np.eye(4); S[:3, :3] = AXES * INCH
    fs, out = faces(text), {}
    for body, legacy in (('hd', False), ('legacy', True)):
        mine = [f for f in fs if f[0] == legacy]
        if not mine: continue
        count = {}
        for _, b, c in mine: count.setdefault(b, []).append(c)
        order = sorted(count, key=lambda b: (b != 'weapon_offset', -len(count[b])))
        rows, quads = [], []
        for b in order:
            m = pose.get(b, np.eye(4)) @ S
            at = next((i for i, r in enumerate(rows) if np.allclose(r[0], m, atol=2e-5) and r[1].endswith('_l') == b.endswith('_l')), None)
            if at is None: at = len(rows); rows.append([m, b])
            quads += [[at] + [round(float(x), 3) for x in c.ravel()] for c in count[b]]
        for tag, g in [('', None)] + ([('.old', old)] if old else []):
            rs = []
            for m, b in rows:
                if g:
                    grp = next(q for q in g['groups'] if (q['suffix'] == '_l') == b.endswith('_l')); m = np.array(grp['matrix']) @ m
                rs.append(dict(m=[round(float(x), 7) for x in m[:3].ravel()], **(dict(l=1) if b.endswith('_l') else {})))
            out[body + tag] = dict(f=rs, q=quads)
    return out, fs


# ---------------------------------------------------------------- all of it

def rig(root, name):
    r = iconrig.resolve(root, name); cam = r['camera']
    return dict(entry=name, camera=dict(angle=cam.get('angle', [0, 0, 0]), fovV=cam['fov_v'], fovH=cam.get('fov_h'), distance=cam['orbit_distance'], target=cam['target'],
                                        nudge=cam.get('target_nudge', [0, 0, 0])), item=r['item'], lights=iconrig.lights(r))


def hangs(only=()):
    """{gun: its mounts}, and what there is to say about the guns with none."""
    cat = json.load(open(os.path.join(PACK, 'catalog2.json'))); cams = json.load(open(os.path.join(RENDER, 'iconcams.json')))
    old_path = os.path.join(RENDER, 'iconpose_old.json'); olds = json.load(open(old_path)) if os.path.exists(old_path) else {}
    hang, notes = {}, []
    for key, w in sorted(cat['weapons'].items()):
        if w['cls'] in ('glove', 'knife') or not w.get('bodies') or (only and key not in only): continue
        m, fs = mounts(key, cams[key]['model'], olds.get(key))
        m = {b: v for b, v in m.items() if b.split('.')[0] in w['bodies']}
        if not m: notes.append('%s: no face to hang a charm from' % key); continue
        hang[key] = m
        if any(len(v['f']) > 1 for v in m.values()): print('  %-22s %s' % (key, {b: len(v['f']) for b, v in m.items()}))
    return hang, notes


def main():
    if sys.argv[1:]:
        dest = os.path.join(OUT, 'index.json'); prev = json.load(open(dest)); hang, notes = hangs(sys.argv[1:])
        prev['hang'] = dict(sorted({**prev['hang'], **hang}.items())); json.dump(prev, open(dest, 'w'), indent=1)
        print('%s written, %d guns in all; the charms themselves left as they were' % (', '.join(hang) or 'nothing', len(prev['hang'])), *notes, sep='\n  note: '); return
    os.makedirs(os.path.join(OUT, 'tex'), exist_ok=True)
    ig = vdf.parse(open(os.path.join(EXTRACT, 'cs2out', 'scripts', 'items', 'items_game.txt'), encoding='utf-8', errors='replace').read())['items_game']
    stages = iconrig.kv3(open(os.path.join(EXTRACT, 'cs2out', 'items', 'inventory_image_data.vdata'), encoding='utf-8').read())
    defs, (code, files), notes = ig['keychain_definitions'], compiled(), []
    shapes, mats, charms, seen = {}, {}, {}, {}
    moves = {t[:t.index('\n')].strip()[:-2]: t for t in re.split(r'\[\d+/\d+\] ', open(os.path.join(BASE, 'phys', 'all.txt')).read())[1:]}

    def mat(path):
        name = os.path.splitext(os.path.basename(path))[0]
        if name not in mats: mats[name] = material(path, code.get(path, {}), files.get(path, {}), notes)
        return name

    for kid, k in defs.items():
        if not isinstance(k, dict): continue
        base = k
        if k.get('base'):          # a match highlight: the event's one charm, with a clip of its own
            base = next((q for q in defs.values() if isinstance(q, dict) and q.get('name') == k['base']), None)
            if base is None: notes.append('%s: no charm %s' % (kid, k['base'])); continue
            charms[kid] = dict(name=k['name'], as_=next(i for i, q in defs.items() if q is base)); continue
        model = base.get('pedestal_display_model')
        if not model: notes.append('%s %s: no model' % (kid, k.get('name'))); continue
        path = os.path.join(MODEL, model.replace('.vmdl', '.gltf'))
        if not os.path.exists(path): notes.append('%s: %s is not extracted' % (kid, model)); continue
        raw, rec = read_model(path, k['name'] == 'kc_sticker_display_case'); key = (raw, json.dumps(rec, sort_keys=True))
        if key not in seen:
            name = os.path.splitext(os.path.basename(model))[0].replace('kc_', '')
            seen[key] = name; shapes[name] = dict(rec, swing=swing(moves[model])); open(os.path.join(OUT, name + '.bin'), 'wb').write(raw)
        ms = model_materials(model)
        if len(ms) != len(rec['parts']): notes.append('%s: %d parts, %d materials (%s)' % (model, len(rec['parts']), len(ms), ms))
        if k.get('keychain_material'): ms = [k['keychain_material']] * len(rec['parts'])
        r = dict(name=k['name'], shape=seen[key], mats=[mat(x) for x in ms[:len(rec['parts'])]], picture=k.get('image_inventory'))
        r['shown'] = int(k.get('display_seed', 50000))     # the pattern its picture was drawn at; unstated, half way (39 of them come nearest there)
        # its staging entry: the family's, the one named after it, or the one the event's charms share
        stage = next((e for e in (k.get('icon_base'), k['name'], k['name'].replace('kc_', '')) if e in stages), None)
        r['stage'] = stage or ('major_highlight_charm' if r['shape'][-4:].isdigit() else 'keychain')
        charms[kid] = r
    for c in charms.values():
        if 'as_' in c: c['as'] = c.pop('as_')

    hang, more = hangs(); notes += more
    rigs = {s: rig(stages, s) for s in sorted({c['stage'] for c in charms.values() if 'stage' in c})}
    json.dump(dict(shapes=shapes, materials=mats, charms=charms, hang=hang, rigs=rigs), open(os.path.join(OUT, 'index.json'), 'w'), indent=1)
    tex = glob.glob(os.path.join(OUT, 'tex', '*.png'))
    print('%d charms (%d of them match highlights), %d shapes, %d materials, %d pictures (%.0f MB); %d guns'
          % (len(charms), sum('as' in c for c in charms.values()), len(shapes), len(mats), len(tex), sum(map(os.path.getsize, tex)) / 1e6, len(hang)))
    for n in notes: print('  note:', n)


if __name__ == '__main__':
    main()
