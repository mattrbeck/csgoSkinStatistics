"""The eight glove models and every finish they wear.

Gloves do not go through the weapon composite at all. csgo_customglove.vfx colours the
glove from an EIGHT-ENTRY PALETTE (g_vColorTint1..8) selected per texel by the alpha of a
layer mask, and a pattern texture replaces whichever palette slot the kit nominates
(g_nPatternReplaceIndex), four-way-lerping between four more slots
(g_vPatternPaletteIndices). All of that is in the kit's own vmat under gloves/paints, along
with the mask, ambient occlusion and normal for the glove it belongs to.

The mesh needs posing. The world model is a bind pose - two disjoint hands about 45 units
apart along the palm normal - so from any camera that sees the back of one, the other is in
the way. Each hand is re-centred, one is turned around so both backs face the same way,
and they are set either side of centre.
"""
import os, sys, json, glob, re
TMP = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TMP); sys.path.insert(0, os.path.dirname(TMP))
import numpy as np
from PIL import Image
import vdf, gltf
from catalog import read_vcompmat

GAME = f'{TMP}/game'
PAINTS = f'{TMP}/gloves/gloves/paints'
GLOVETEX = f'{TMP}/glovetex'
_NUM = re.compile(r'-?\d+(?:\.\d+)?(?:e-?\d+)?', re.I)


def _vec(s):
    return [float(x) for x in _NUM.findall(s or '')]


def _find(vtex):
    """VRF writes a material's textures beside the material, under the hashed name."""
    if not vtex:
        return None
    stem = os.path.splitext(os.path.basename(vtex))[0]
    for root in (f'{TMP}/gloves', GAME):
        for dp, _, fs in os.walk(root):
            if stem + '.png' in fs:
                return os.path.join(dp, stem + '.png')
    return None


_INDEX = None


def index():
    global _INDEX
    if _INDEX is None:
        _INDEX = {}
        # GLOVETEX first: VRF dumps a material's textures FLAT beside it under their LOOSE
        # name, and loose names are not unique. `kimono_diamonds` exists both as a spray and
        # as a hydrographic pattern, so the flat dump beside the glove materials holds
        # whichever was written last - and Crimson Kimono, which wants the hydrographic one,
        # rendered the spray's zigzag instead. GLOVETEX holds the compiled textures each
        # glove material actually names, under their hashed and therefore unique names.
        for root in (GLOVETEX, f'{TMP}/gloves', GAME):
            for dp, _, fs in os.walk(root):
                for f in fs:
                    if f.endswith('.png'):
                        _INDEX.setdefault(f[:-4], os.path.join(dp, f))
    return _INDEX


def find(vtex):
    return index().get(os.path.splitext(os.path.basename(vtex))[0]) if vtex else None


def read_kit(path):
    d = vdf.parse(open(path, encoding='utf-8', errors='replace').read())['Layer0']
    ct = d.get('Compiled Textures', {})
    g = lambda k, dv=0.0: float(d[k]) if k in d else dv
    pal = [[round(c * 255) for c in _vec(d.get('g_vColorTint%d' % i, '[1 1 1 0]'))[:3]]
           for i in range(1, 9)]
    # 1-based in the material, 0-based in the shader
    idx = [int(x) - 1 for x in _vec(d.get('g_vPatternPaletteIndices', '[1 2 3 4]'))[:4]]
    # VRF dumps a material's textures FLAT beside it under their loose name, not their
    # hashed one, so try both.
    pick = lambda c, loose: find(ct.get(c)) or find(d.get(loose))
    # The glove shader spells these g_f*, not g_fl* as the weapon shader does. Reading the
    # weapon names silently defaults the scale to 1.0, and Crimson Kimono's is 2.3 - the
    # diamond lattice came out two and a third times too big and read as a zigzag.
    vc = read_vcompmat(path[:-5] + '.vcompmat') if os.path.exists(path[:-5] + '.vcompmat') else {}

    def rng(name, comp, dflt):
        v = (vc.get(name) or {}).get('f', {}).get(comp)
        if not v:
            return (dflt, dflt)
        val, lo, hi = v
        return (val if lo is None else lo, val if hi is None else hi)

    rot0 = g('g_fPatternTexCoordRotation', 0.0)
    off = _vec(d.get('g_fPatternTexCoordOffset', '[0 0 0 0]'))[:2] or [0.0, 0.0]
    return dict(
        palette=pal, patternColorIndices=idx,
        patternReplaceIndex=int(d.get('g_nPatternReplaceIndex', -1)) - 1,
        patternMode=int(d.get('g_nPatternMode', 0)),
        patternScale=g('g_fPatternTexCoordScale', 1.0) or 1.0,
        patternRot=rot0,
        # the seed varies these between the vcompmat's bounds, exactly as it does on weapons
        rot=list(rng('g_fPatternTexCoordRotation', 'X', rot0)),
        offX=list(rng('g_fPatternTexCoordOffset', 'X', off[0])),
        offY=list(rng('g_fPatternTexCoordOffset', 'Y', off[1])),
        wearProgress=g('g_fWearProgress', 0.0),
        pattern=pick('g_tPattern', 'TexturePattern'),
        mask=pick('g_tLayerMask', 'TextureLayerMask'),
        ao=pick('g_tSurface', 'TextureSurfaceProperties'),
        normal=pick('g_tNormal', 'TextureNormal'))


def id_levels(mask_path, n=8):
    """The eight alpha bands actually present in this glove's layer mask.

    The shader picks a palette entry with floor(alpha * 8), but the compiled texture's
    alpha does not sit on clean eighths - it is authored at one set of values and
    compressed at another - so the bands are measured and the viewer snaps to the nearest,
    rather than trusting the arithmetic.
    """
    a = np.asarray(Image.open(mask_path).convert('RGBA'))[..., 3].ravel()
    hist = np.bincount(a, minlength=256).astype(float)
    peaks = []
    for _ in range(n):
        i = int(np.argmax(hist))
        if hist[i] <= 0:
            break
        peaks.append(i)
        hist[max(0, i - 6):i + 7] = 0
    peaks = sorted(peaks)
    while len(peaks) < n:
        peaks.append(255)
    return [round(p / 255.0, 4) for p in peaks[:n]]


def _drop_strays(p, uv, tris):
    """Drop pieces of a primitive that are nowhere near the rest of it.

    The left glove's primitive carries a scrap of geometry a whole hand-width away - it
    spans 1.23 along the palm normal against the right glove's 0.13 - which drags the
    bounding box out, throws the side-by-side spacing off and leaves a sliver floating
    beside the pair. Keeping only the LARGEST connected piece is not the fix: a glove is
    dozens of shells (each finger, each strap), and that would keep one of them. Judge
    each piece by where it sits instead.
    """
    n = len(p)
    parent = np.arange(n)

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for tri in tris:
        r = find(tri[0])
        for v in tri[1:]:
            s2 = find(v)
            if s2 != r:
                parent[s2] = r
    roots = np.array([find(i) for i in range(n)])
    med = np.median(p, axis=0)
    mad = np.median(np.abs(p - med), axis=0) + 1e-9
    keep = np.ones(n, bool)
    for r in np.unique(roots):
        m = roots == r
        c = p[m].mean(axis=0)
        if np.any(np.abs(c - med) > 12.0 * mad):
            keep[m] = False
    if keep.all():
        return p, uv, tris
    remap = -np.ones(n, np.int64)
    remap[keep] = np.arange(keep.sum())
    tris = tris[keep[tris].all(axis=1)]
    return p[keep], uv[keep], remap[tris]


def pose(gltf_path, prefix, gap=1.10, out_yaw=0.35, flip_left=True, mirror=False):
    """Both hands, backs to the camera, fingers up, laid side by side.

    Model frame: axis 1 runs along the fingers, axis 2 across the hand, axis 0 is the palm
    normal. Returned in the demo's basis - x depth, y up, z the long axis.
    """
    d = gltf.load_by_material(gltf_path, mesh_filter='worldmodel')
    parts = []
    for side, mat in ((+1, prefix + '_right'), (-1, prefix + '_left')):
        if mat not in d:
            continue
        p, uv, tris = _drop_strays(*d[mat])
        q = p.astype(np.float64) - p.mean(axis=0)
        span = q[:, 2].max() - q[:, 2].min()
        if side < 0 and flip_left:          # turn one hand around so both backs face out
            q[:, 0] *= -1
            q[:, 2] *= -1
        if out_yaw:
            # swing each hand outward about its own finger axis, so the thumb - which
            # otherwise hides behind the palm edge - comes into view
            a = out_yaw * side
            c, s = np.cos(a), np.sin(a)
            x, z = q[:, 0].copy(), q[:, 2].copy()
            q[:, 0], q[:, 2] = c * x - s * z, s * x + c * z
        parts.append((side, q, uv, tris, span))
    if not parts:
        raise RuntimeError('no glove primitives in ' + gltf_path)
    # measured BEFORE the outward yaw, which rotates the palm normal into the across axis
    # and would otherwise inflate the spacing by most of a hand
    width = max(pp[4] for pp in parts)
    P, U, T, off = [], [], [], 0
    for side, q, uv, tris, _ in parts:
        q = q.copy()
        if mirror:
            # Mirror each hand about ITS OWN centre, not the pair about the middle.
            # Mirroring the pair is a no-op here: the two hands are a mirrored pair, so it
            # just exchanges them and the render comes back identical (measured: mean pixel
            # difference 3.8 of 255) with the branding still reading backwards. Weapons get
            # this correction inside render3, via the screen-x flip cs2assets.unmirror sets;
            # gloves never go through render3, so they need it here.
            q[:, 2] *= -1
        q[:, 2] += side * gap * width / 2
        P.append(q); U.append(uv); T.append(tris + off)
        off += len(q)
    p = np.concatenate(P)
    uv = np.concatenate(U)
    tris = np.concatenate(T)
    # model (palm normal, fingers, across) -> demo (depth, up, long axis), with the across
    # axis negated. Without that negation the pair comes out MIRRORED: the branding on the
    # back of the hand reads backwards, and the pattern lands on the wrong panels. Winding
    # does not matter here - the glove branch takes its normal's sign from the view, not
    # from the triangle.
    out = np.stack([p[:, 0], p[:, 1], p[:, 2]], axis=1)
    return out, uv, tris


def discover(catalog):
    """paintindex -> kit record, and glove key -> model/mask/ao."""
    kits, models = {}, {}
    # Most glove kits compile to gloves/paints/<kit>.vmat; the newer ones live with the
    # bespoke weapon art under items/assets/paintkits instead.
    byname = {}
    for pat in (f'{PAINTS}/**/*.vmat', f'{TMP}/pkassets/items/assets/paintkits/**/*.vmat'):
        for p in glob.glob(pat, recursive=True):
            byname.setdefault(os.path.basename(p)[:-5], p)
    for key, w in catalog['weapons'].items():
        if not w['model'].startswith('agents/'):
            continue
        gpath = f"{GAME}/{w['model'].replace('.vmdl', '.gltf')}"
        if not os.path.exists(gpath):
            continue
        prefix = os.path.basename(w['model']).replace('.vmdl', '')
        models[key] = dict(gltf=gpath, prefix=prefix, display=w['display'],
                           defindex=w['defindex'], skins=[])
        for pi in w['skins']:
            name = catalog['kits'][pi]['name']
            path = byname.get(name)
            if not path:
                continue
            rec = read_kit(path)
            if not rec['mask'] or not rec['ao']:
                continue
            rec.update(display=catalog['kits'][pi]['display'], name=name, paintindex=pi,
                       wear_remap=catalog['kits'][pi]['wear_remap'],
                       wear_default=catalog['kits'][pi]['wear_default'])
            kits[pi] = rec
            models[key]['skins'].append(pi)
    return {k: v for k, v in models.items() if v['skins']}, kits


if __name__ == '__main__':
    cat = json.load(open(f'{TMP}/catalog.json'))
    models, kits = discover(cat)
    print('gloves %d   kits %d' % (len(models), len(kits)))
    for k, v in sorted(models.items()):
        print('  %-28s %2d finishes' % (v['display'], len(v['skins'])))
    miss = [cat['kits'][p]['name'] for w in cat['weapons'].values()
            if w['model'].startswith('agents/') for p in w['skins'] if p not in kits]
    print('  kits with no usable material: %d %s' % (len(miss), miss[:6]))
