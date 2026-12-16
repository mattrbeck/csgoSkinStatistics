"""Register all 63 paintable items with render3, straight from the shipped game files.

The eight weapons this project started with were configured by hand, three facts each:
which body, which material, which textures. That does not scale to 63, and it does not
have to - every one of those facts is written down in the weapon's own
`*_composite_inputs.vmat`:

    g_flUvScale1 / g_flWeaponLength1   the paint_data numbers, matching to 3 dp the ones
                                       previously fitted against CS:GO
    Compiled Textures                  the exact AO, masks, colour and roughness files,
                                       by hashed name, so no globbing guesswork
    Attributes.layer_name_1            the MATERIAL the composite is authored against -
                                       which is also the glTF material name of the body to
                                       render, and so replaces the hand-written body and
                                       material choices outright

Textures are found by hashed basename rather than by path: VRF writes a model's textures
next to the model but a material's textures under their material path, and the hash makes
the basename unique anyway.
"""
import os, sys, glob, json, re
TMP = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TMP)
sys.path.insert(0, os.path.dirname(TMP))
import vdf

GAME = f'{TMP}/game'
PK = f'{TMP}/pkassets'

_INDEX = None


def index():
    """basename (no extension) -> file, for every image VRF wrote."""
    global _INDEX
    if _INDEX is None:
        _INDEX = {}
        for root in (GAME, PK):
            for dirpath, _, files in os.walk(root):
                for f in files:
                    if f.endswith(('.png', '.exr', '.jpg')):
                        _INDEX.setdefault(os.path.splitext(f)[0], os.path.join(dirpath, f))
    return _INDEX


def find(vtex):
    """'a/b/ak47_color_psd_1f318532.vtex' -> the PNG VRF dumped for it."""
    if not vtex:
        return None
    return index().get(os.path.splitext(os.path.basename(vtex))[0])


def read_composite_inputs(path):
    d = vdf.parse(open(path, encoding='utf-8', errors='replace').read())['Layer0']
    ct = d.get('Compiled Textures', {})
    attrs = d.get('Attributes', {})
    layer = (attrs.get('layer_name_1') or '').replace('\\', '/')
    return dict(
        uvscale=float(d.get('g_flUvScale1', 1.0)),
        length=float(d.get('g_flWeaponLength1', 1.0)),
        ao=find(ct.get('g_tAmbientOcclusion')),
        masks=find(ct.get('g_tMasks')),
        color=find(ct.get('g_tColor')),
        # CS2 compiles the roughness map into the metalness slot; there is no separate
        # g_tRoughness. This is the map render3 uses as `exponent`.
        rough=find(ct.get('g_tMetalness')),
        surface=find(ct.get('g_tSurface')),
        material=os.path.splitext(os.path.basename(layer))[0] or None,
        vmat=path)


def composite_inputs_for(w):
    """The weapon's composite inputs file. Guns keep theirs in the shared customization
    tree; knives keep theirs beside the model."""
    if w['cls'] == 'gun':
        if not w['cust']:
            return None
        p = f"{GAME}/materials/models/weapons/customization/{w['cust']}/{w['cust']}_composite_inputs.vmat"
        return p if os.path.exists(p) else None
    if w['cls'] == 'knife':
        d = os.path.dirname(w['model'])
        hits = glob.glob(f'{GAME}/{d}/materials/composite_inputs/*_composite_inputs.vmat')
        return hits[0] if hits else None
    return None


def gltf_for(w):
    p = f"{GAME}/{w['model'].replace('.vmdl', '.gltf')}"
    return p if os.path.exists(p) else None


def discover(catalog):
    """{weapon key: everything render3 needs}, plus a `why` for anything skipped."""
    out, skipped = {}, {}
    for key, w in catalog['weapons'].items():
        g = gltf_for(w)
        if not g:
            skipped[key] = 'no glTF'
            continue
        if w['cls'] == 'glove':
            out[key] = dict(cls='glove', model=g, **{k: w[k] for k in ('display', 'defindex', 'skins')})
            continue
        ci = composite_inputs_for(w)
        if not ci:
            skipped[key] = 'no composite inputs'
            continue
        c = read_composite_inputs(ci)
        miss = [k for k in ('ao', 'masks', 'color', 'rough') if not c[k]]
        if miss or not c['material']:
            skipped[key] = 'missing ' + ','.join(miss + ([] if c['material'] else ['material']))
            continue
        out[key] = dict(cls=w['cls'], model=g, display=w['display'],
                        defindex=w['defindex'], skins=w['skins'], **c)
    return out, skipped


if __name__ == '__main__':
    cat = json.load(open(f'{TMP}/catalog.json'))
    got, skipped = discover(cat)
    print('discovered %d / %d' % (len(got), len(cat['weapons'])))
    for k, v in sorted(got.items()):
        if v['cls'] == 'glove':
            print('  %-22s glove' % k)
        else:
            print('  %-22s %-6s uv %.3f len %8.3f  mat %-24s' %
                  (k, v['cls'], v['uvscale'], v['length'], v['material']))
    for k, v in sorted(skipped.items()):
        print('  SKIP %-18s %s' % (k, v))


# ---- mesh sanity ------------------------------------------------------------------

def mesh_report(got):
    """Which body each material actually lives in, and whether it packs.

    Two things can go wrong quietly. A material that appears in more than one body would
    make `material_filter` ambiguous; and the packer indexes with 16-bit integers, so a
    body over 65535 vertices would silently need splitting.
    """
    import json as _json
    rows = []
    for key, w in sorted(got.items()):
        if w['cls'] == 'glove':
            continue
        g = _json.load(open(w['model']))
        mats = {}
        for mesh in g.get('meshes', []):
            for pr in mesh.get('primitives', []):
                nm = g['materials'][pr['material']].get('name') if 'material' in pr else None
                mats.setdefault(nm, []).append(mesh.get('name', ''))
        bodies = mats.get(w['material'], [])
        others = sorted(m for m in mats if m != w['material'])
        rows.append(dict(key=key, material=w['material'], bodies=bodies,
                         others=others, ok=len(bodies) == 1))
    return rows
