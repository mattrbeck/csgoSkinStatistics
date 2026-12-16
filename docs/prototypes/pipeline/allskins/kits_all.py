"""Turn every catalogued paint kit into a render3 KITS entry.

Where each number comes from, and why in that order:

  style            CS2's items_game. items_game is legacy data, so its `style` is in CS:GO
                   numbering - the same numbering customweapon_ps20b.fxc uses and the one
                   this renderer implements. The vmat's F_PAINT_STYLE is CS2's renumbering
                   (one lower for the styles they share) and is NOT interchangeable.
  colours          CS:GO's items_game where it has them (727 kits), because a colour table
                   only means anything next to the shader it was authored against and this
                   shader is CS:GO's. Otherwise CS2's g_vColor0..3 pushed back through the
                   power law fitted in colorfit.py.
  pattern          the vmat's g_tPattern for procedural kits; the paintkit albedo for the
                   bespoke style 7/9 skins, which ship art instead of a pattern.
  offset/rotation  CS:GO's pattern_offset_*/pattern_rotate_* where they exist, otherwise
                   the vcompmat's loose-variable bounds - which are the same thing, and
                   agree exactly on every kit that has both.
  wear             CS2's items_game (wear_remap_min/max bound the ITEM FLOAT, wear_default
                   is the SHADER's wear amount and bypasses the remap).
  phong            CS:GO's phongexponent/phongalbedoboost where they exist. CS2 replaced
                   them with g_flPaintRoughness, which is a constant for a specular model
                   we have not ported, so kits without a CS:GO table fall back to a
                   per-style default rather than to a converted roughness.
"""
import os, sys, glob, json
TMP = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TMP)
sys.path.insert(0, os.path.dirname(TMP))
import colorfit

VMATDIR = f'{TMP}/vmats/materials/models/weapons/customization/paints/vmats'
PK = f'{TMP}/pkassets'
# 20 pattern names occur in two different paint directories at once - `kimono_diamonds`
# is both a spray and a hydrographic - and VRF dumps a vmat's textures FLAT beside it, so
# in the bulk dump the second overwrote the first. These 41 files were re-extracted under
# their hashed names, which are unique, and take precedence.
PATDIR = f'{TMP}/patterns'

# phongexponent / phongalbedoboost when CS:GO never wrote one down. Median of the CS:GO
# kits of the same style, so a CS2-era kit at least sits where its neighbours do.
PHONG_DEFAULT = {}

_IDX = None


def index():
    """basename -> path, over the pattern art and the bespoke paintkit assets."""
    global _IDX
    if _IDX is None:
        _IDX = {}
        for root in (PATDIR, VMATDIR, PK):
            for dirpath, _, files in os.walk(root):
                for f in files:
                    if f.endswith('.png'):
                        _IDX.setdefault(os.path.splitext(f)[0], os.path.join(dirpath, f))
    return _IDX


def find_tex(vtex):
    if not vtex:
        return None
    return index().get(os.path.splitext(os.path.basename(vtex))[0])


def bespoke(name, kind):
    """The bespoke style 7/9 skins ship <kit>_albedo_texture_*, _material_mask_*,
    _normal_map_texture_* and _roughness_texture_* under items/assets/paintkits."""
    hits = sorted(glob.glob(f'{PK}/items/assets/paintkits/**/{name}_{kind}_*.png',
                            recursive=True))
    return hits[0] if hits else None


def _f(vcm, name, comp='X', dflt=0.0):
    v = (vcm.get(name) or {}).get('f', {}).get(comp)
    return dflt if v is None else v[0]


def cs2_params(k):
    """CS2's own numbers for a kit, from whichever file carries them.

    Roughly two thirds of the kits compile to materials/.../paints/vmats/<kit>.vmat. The
    other ~400 - the bespoke per-weapon skins - have no vmat at all: their vcompmat IS the
    material, holding the same variables under the same names, with colours as 0-255
    triples rather than 0-1 floats. Those also bring their OWN paint mask and ambient
    occlusion, replacing the weapon's.
    """
    c = k.get('cs2')
    if c:
        return dict(col=c['col'], pattern=c['pattern'], pattern_vtex=c['pattern_vtex'],
                    masks=None, ao=None, brightness=c['brightness'],
                    pattern_scale=c['pattern_scale'], pattern_rot=c['pattern_rot'],
                    pattern_off=c['pattern_off'], spray_blend=c['spray_blend'],
                    ignore_size=c['ignore_size'])
    vcm = k.get('vcm')
    if not vcm:
        return None
    tex = lambda n: (vcm.get(n) or {}).get('tex')
    return dict(
        col=[[x / 255.0 for x in (vcm.get('g_vColor%d' % i) or {}).get('color', [255, 255, 255])]
             for i in range(4)],
        pattern=(vcm.get('g_tPattern') or {}).get('tex_src'),
        pattern_vtex=tex('g_tPattern'),
        masks=tex('g_tPaintByNumberMasks'),
        ao=tex('g_tFinalAmbientOcclusion'),
        brightness=_f(vcm, 'g_flColorBrightness', dflt=1.0),
        pattern_scale=_f(vcm, 'g_flPatternTexCoordScale', dflt=1.0),
        pattern_rot=_f(vcm, 'g_flPatternTexCoordRotation'),
        pattern_off=[_f(vcm, 'g_vPatternTexCoordOffset', 'X'),
                     _f(vcm, 'g_vPatternTexCoordOffset', 'Y')],
        spray_blend=[_f(vcm, 'g_vSprayBlend', 'X', 7.0), _f(vcm, 'g_vSprayBlend', 'Y', 7.0)],
        ignore_size=int(bool((vcm.get('g_bIgnoreWeaponSizeScale') or {}).get('bool'))))


def phong_defaults(catalog):
    """Median phong per style over the kits CS:GO did write down."""
    import statistics
    by = {}
    for k in catalog['kits'].values():
        if 'csgo' in k:
            by.setdefault(k['style'], []).append((k['csgo']['phongexp'], k['csgo']['phongboost']))
    out = {}
    for s, v in by.items():
        out[s] = (statistics.median(x for x, _ in v), statistics.median(y for _, y in v))
    return out


def _range(kit, key, comps, fallback):
    """(start, end) for a seed-varied shader variable, from the vcompmat bounds."""
    r = ((kit.get('vcm') or {}).get(key) or {}).get('f')
    if not r:
        return fallback
    out = []
    for c in comps:
        v = r.get(c)
        if not v:
            return fallback
        val, lo, hi = v
        out.append((val if lo is None else lo, val if hi is None else hi))
    return out if len(out) > 1 else out[0]


def build(catalog, fits=None):
    fits = fits or colorfit.fit(catalog)
    ph = phong_defaults(catalog)
    kits, unrenderable = {}, {}
    for paintindex, k in catalog['kits'].items():
        name, style = k['name'], k['style']
        go = k.get('csgo')
        cs2 = cs2_params(k)
        pattern = masks = ao = None
        if cs2:
            pattern = find_tex(cs2['pattern_vtex']) or find_tex(cs2['pattern'])
            masks = find_tex(cs2['masks'])
            ao = find_tex(cs2['ao'])
        if not pattern:
            pattern = bespoke(name, 'albedo_texture')
            masks = masks or bespoke(name, 'material_mask')
            ao = ao or bespoke(name, 'ambient_occlusion')
        if style in (2, 3, 5, 6, 7, 8, 9) and not pattern:
            unrenderable[name] = 'style %s with no pattern' % style
            continue
        if go:
            col = go['col']
            pscale = go['pattern_scale']
            offx, offy, rot = go['off_x'], go['off_y'], go['rot']
            exp, boost = go['phongexp'], go['phongboost']
        else:
            if not cs2:
                unrenderable[name] = 'no CS:GO table and no CS2 vmat'
                continue
            col = [colorfit.convert(c, style, fits) for c in cs2['col']]
            pscale = cs2['pattern_scale']
            ox, oy = cs2['pattern_off']
            offx, offy = _range(k, 'g_vPatternTexCoordOffset', ('X', 'Y'),
                                [(ox, ox), (oy, oy)])
            rot = _range(k, 'g_flPatternTexCoordRotation', ('X',),
                         (cs2['pattern_rot'], cs2['pattern_rot']))
            exp, boost = ph.get(style, (4.0, 50.0))
        rec = dict(pattern=pattern, style=style, pattern_scale=pscale,
                   col=[list(map(int, c)) for c in col],
                   off_x=list(offx), off_y=list(offy), rot=list(rot),
                   wear_remap=k['wear_remap'], wear_default=k['wear_default'],
                   kit_seed=k['seed'], phongexp=exp, phongboost=boost,
                   display=k['display'], name=name, paintindex=paintindex,
                   legacy=k['legacy'])
        if ao:
            rec['ao'] = ao
        if masks:
            # The bespoke skins bring their own paint-by-number mask, which for gunsmith
            # is what splits the metal from the artwork.
            rec['masks'] = masks
        if k.get('cs2'):
            # g_nPatternTextureHorizontal/VerticalSampling: 0 repeats, otherwise clamp
            rec['pattern_wrap'] = k['cs2']['pattern_wrap']
        if cs2:
            rec['spray_blend'] = cs2['spray_blend']
            rec['spray_rot'] = cs2['pattern_rot']
            rec['spray_offset'] = cs2['pattern_off']
            rec['ignore_size'] = cs2['ignore_size']
        kits[paintindex] = rec
    return kits, unrenderable


if __name__ == '__main__':
    import collections
    cat = json.load(open(f'{TMP}/catalog.json'))
    kits, bad = build(cat)
    print('renderable kits %d / %d' % (len(kits), len(cat['kits'])))
    c = collections.Counter(v['style'] for v in kits.values())
    print('by style:', dict(sorted(c.items())))
    b = collections.Counter(v for v in bad.values())
    print('unrenderable:', dict(b))
    src = collections.Counter('csgo' if cat['kits'][p].get('csgo') else 'cs2' for p in kits)
    print('colour source:', dict(src))
    json.dump(kits, open(f'{TMP}/kits.json', 'w'))
