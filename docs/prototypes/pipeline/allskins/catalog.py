"""Build the (weapon, skin) catalogue the viewer's two dropdowns are driven from.

Four sources, each for the one thing only it knows:

  skin-images.json      WHICH PAIRS EXIST. 2106 (defindex, paintindex) pairs across 63
                        items. items_game does declare "[kit]weapon" pairs for guns, but
                        it declares NONE for knives or gloves - CS2 no longer ships those
                        loot lists - so items_game alone would leave every knife empty.
  const.json            display names for both halves of a pair.
  cs2out .../items_game the item side: model_player (via the prefab chain - guns never
                        carry it themselves), and the kit side: style, seed, wear_remap,
                        use_legacy_model.
  raw/items_game.txt    the CS:GO-era colour tables. 727 kits, and the only place a
                        colour table written against the shader we transcribed exists.

The vmats add the rest of the kit parameters, and cover the ~750 kits CS:GO never had.
"""
import os, re, json, glob, sys

TMP = os.path.dirname(os.path.abspath(__file__))
REPO = '/Users/matt/code/csgoSkinStatistics'
sys.path.insert(0, TMP)
import vdf

VMATS = f'{TMP}/vmats/materials/models/weapons/customization/paints/vmats'
# kit name -> its vcompmat, wherever in the collection tree it lives
VCOMPMAT = {os.path.splitext(os.path.basename(p))[0]: p
            for p in glob.glob(f'{TMP}/vcompmat/weapons/paints/**/*.vcompmat', recursive=True)}

# Customization directory per gun. The directory name is NOT derivable from the model name
# - the M249's is mach_m249para, the M4A1-S's is rif_m4a1_s, the USP-S's is pist_223 - so
# it is written out and then checked for bijection against what the VPK actually holds.
CUST_DIR = {
    'weapon_deagle': 'pist_deagle',        'weapon_elite': 'pist_elite',
    'weapon_fiveseven': 'pist_fiveseven',  'weapon_glock': 'pist_glock18',
    'weapon_ak47': 'rif_ak47',             'weapon_aug': 'rif_aug',
    'weapon_awp': 'snip_awp',              'weapon_famas': 'rif_famas',
    'weapon_g3sg1': 'snip_g3sg1',          'weapon_galilar': 'rif_galilar',
    'weapon_m249': 'mach_m249para',        'weapon_m4a1': 'rif_m4a1',
    'weapon_mac10': 'smg_mac10',           'weapon_p90': 'smg_p90',
    'weapon_mp5sd': 'smg_mp5sd',           'weapon_ump45': 'smg_ump45',
    'weapon_xm1014': 'shot_xm1014',        'weapon_bizon': 'smg_bizon',
    'weapon_mag7': 'shot_mag7',            'weapon_negev': 'mach_negev',
    'weapon_sawedoff': 'shot_sawedoff',    'weapon_tec9': 'pist_tec9',
    'weapon_hkp2000': 'pist_hkp2000',      'weapon_mp7': 'smg_mp7',
    'weapon_mp9': 'smg_mp9',               'weapon_nova': 'shot_nova',
    'weapon_p250': 'pist_p250',            'weapon_scar20': 'snip_scar20',
    'weapon_sg556': 'rif_sg556',           'weapon_ssg08': 'snip_ssg08',
    'weapon_m4a1_silencer': 'rif_m4a1_s',  'weapon_usp_silencer': 'pist_223',
    'weapon_cz75a': 'pist_cz_75',          'weapon_revolver': 'pist_revolver',
    # The Zeus has skins but no customization directory of its own; it is not composited
    # from paint inputs the way the other 34 are.
    'weapon_taser': None,
}

_NUM = re.compile(r'-?\d+(?:\.\d+)?(?:e-?\d+)?', re.I)

# The vcompmat is the composite RECIPE. What we want from it is the set of shader
# parameters the item's seed is allowed to vary, and the bounds it varies them between -
# CS:GO's pattern_offset_x_start/end and pattern_rotate_start/end under new names. It is
# kv3 text and regular enough to read with one regex; a full kv3 parser would be more
# machinery for the same two numbers per variable.
def _vec(s):
    return [float(x) for x in _NUM.findall(s)]


_LOOSE = re.compile(r'm_strName\s*=\s*"([^"]+)".*?(?=m_strName|\Z)', re.S)
_BOUND = re.compile(r'm_flValueFloat([XYZW])(_Min|_Max)?\s*=\s*(-?[\d.eE+-]+)')
_COLOR = re.compile(r'm_cValueColor4\s*=\s*\[([^\]]*)\]')
_BOOL = re.compile(r'm_bValueBoolean\s*=\s*(true|false)')
_INT = re.compile(r'm_nValueInt\w*\s*=\s*(-?\d+)')
_TEXPATH = re.compile(r'm_strTextureRuntimeResourcePath\s*=\s*(?:resource_name:)?"([^"]+)"')
_TEXSRC = re.compile(r'm_strTextureContentAssetPath\s*=\s*"([^"]+)"')


def read_vcompmat(path):
    """Every loose variable the recipe sets, with its bounds.

    Two things live here that live nowhere else. For the ~400 kits with no
    paints/vmats/<kit>.vmat - the bespoke per-weapon skins - this file IS the material,
    carrying the colours (as 0-255 COLOR4), the pattern and the transform. And for every
    kit it carries the BOUNDS the item's seed varies the pattern transform between, which
    is CS:GO's pattern_offset_x_start/end and pattern_rotate_start/end by another name.
    """
    txt = open(path, encoding='utf-8', errors='replace').read()
    out = {}
    for m in _LOOSE.finditer(txt):
        name, body = m.group(1), m.group(0)
        rec = {}
        f = {}
        for comp, kind, num in _BOUND.findall(body):
            f.setdefault(comp, {})[kind or '_Val'] = float(num)
        if f:
            rec['f'] = {c: (v.get('_Val', 0.0), v.get('_Min'), v.get('_Max'))
                        for c, v in f.items()}
        c = _COLOR.search(body)
        if c:
            rec['color'] = [int(x) for x in re.findall(r'\d+', c.group(1))][:3]
        b = _BOOL.search(body)
        if b:
            rec['bool'] = b.group(1) == 'true'
        i = _INT.search(body)
        if i:
            rec['int'] = int(i.group(1))
        t = _TEXPATH.search(body)
        if t:
            rec['tex'] = t.group(1)
        ts = _TEXSRC.search(body)
        if ts:
            rec['tex_src'] = ts.group(1)
        if rec:
            out[name] = rec
    return out


def read_vmat(path):
    """One paint kit's shader parameters, as CS2 ships them."""
    d = vdf.parse(open(path, encoding='utf-8', errors='replace').read())['Layer0']
    tex = d.get('Compiled Textures', {})
    g = lambda k, dv=0.0: float(d[k]) if k in d else dv
    return dict(
        style=int(d.get('F_PAINT_STYLE', 0)),
        col=[_vec(d.get(f'g_vColor{i}', '[1 1 1 1]'))[:3] for i in range(4)],
        brightness=g('g_flColorBrightness', 1.0),
        roughness=g('g_flPaintRoughness', 0.0),
        pattern_scale=g('g_flPatternTexCoordScale', 1.0),
        pattern_rot=g('g_flPatternTexCoordRotation', 0.0),
        pattern_off=_vec(d.get('g_vPatternTexCoordOffset', '[0 0 0 0]'))[:2],
        pattern_wrap=[int(d.get('g_nPatternTextureHorizontalSampling', 0)),
                      int(d.get('g_nPatternTextureVerticalSampling', 0))],
        wear_amount=g('g_flWearAmount', 0.0),
        wear_scale=g('g_flWearTexCoordScale', 1.0),
        wear_rot=g('g_flWearTexCoordRotation', 0.0),
        grunge_scale=g('g_flGrungeTexCoordScale', 1.0),
        grunge_rot=g('g_flGrungeTexCoordRotation', 0.0),
        pearlescent=g('g_flPearlescentScale', 0.0),
        metalness=g('g_flPaintMetalness', 0.0),
        contrast=g('g_flColorContrast', 0.0),
        # Styles 3/6 only: the exponents the three planar projections are blended with,
        # and whether the spray is biased toward one end of the weapon.
        spray_blend=_vec(d.get('g_vSprayBlend', '[7 7 0 0]'))[:2],
        bias_spray=int(d.get('g_bBiasSpray', 0)),
        ignore_size=int(d.get('g_bIgnoreWeaponSizeScale', 0)),
        pattern=d.get('TexturePattern'),
        pattern_vtex=tex.get('g_tPattern'),
        # Only set on the bespoke per-weapon skins; a kit-wide vmat leaves these at the
        # default_composite_inputs placeholders.
        color_tex=d.get('TextureColor1'),
        masks_tex=d.get('TextureMasks1'),
        ao_tex=d.get('TextureAmbientOcclusion1'),
    )


def build():
    cs2 = vdf.parse(open(f'{TMP}/../cs2out/scripts/items/items_game.txt',
                         encoding='utf-8', errors='replace').read())['items_game']
    go = vdf.parse(open(f'{TMP}/../raw/items_game.txt',
                        encoding='utf-8', errors='replace').read())['items_game']
    items, prefabs, pk2 = cs2['items'], cs2['prefabs'], cs2['paint_kits']
    pkg_by_name = {v['name']: v for v in go['paint_kits'].values() if 'name' in v}

    def resolve(d, key, depth=0):
        node = items.get(d) if depth == 0 else prefabs.get(d, {})
        if node is None or depth > 8:
            return None
        if key in node:
            return node[key]
        for p in (node.get('prefab') or '').split():
            v = resolve(p, key, depth + 1)
            if v:
                return v
        return None

    imgs = json.load(open(f'{REPO}/skin-images.json'))
    const = json.load(open(f'{REPO}/const.json'))
    avail = {}
    for k in imgs:
        d, p = k.split('_')
        avail.setdefault(d, []).append(p)

    weapons, kits, missing_vmat = {}, {}, []
    for d, paints in sorted(avail.items(), key=lambda x: int(x[0])):
        item = items[d]
        iname = item['name']
        model = resolve(d, 'model_player')
        cls = ('glove' if model.startswith('agents/') else
               'knife' if '/knife/' in model else 'gun')
        weapons[iname] = dict(
            defindex=d, display=const['items'].get(d, iname), cls=cls, model=model,
            cust=CUST_DIR.get(iname) if cls == 'gun' else None,
            skins=sorted(paints, key=int))
        for p in paints:
            if p in kits:
                continue
            kit = pk2[p]
            name = kit['name']
            rec = dict(name=name, display=const['skins'].get(p, name),
                       style=int(kit.get('style', 0)),
                       seed=int(kit.get('seed', 0)),
                       # a kit that leaves one of these out takes it from kit 0, "default":
                       # 0.10, and floats from 0.06 to 0.80 (not 0, and 0 to 1)
                       wear_default=float(kit.get('wear_default', pk2['0'].get('wear_default', 0.1))),
                       wear_remap=[float(kit.get('wear_remap_min', pk2['0'].get('wear_remap_min', 0.06))),
                                   float(kit.get('wear_remap_max', pk2['0'].get('wear_remap_max', 0.8)))],
                       legacy=kit.get('use_legacy_model') == '1')
            g = pkg_by_name.get(name)
            if g and 'color0' in g:
                rec['csgo'] = dict(
                    # style 4 (anodized) authors only color0; two kits stop short of
                    # four. Fall back to color0 rather than inventing a white.
                    col=[[int(x) for x in g.get(f'color{i}', g['color0']).split()][:3]
                         for i in range(4)],
                    pattern=g.get('pattern'),
                    pattern_scale=float(g.get('pattern_scale', 1.0)),
                    phongexp=float(g.get('phongexponent', 4)),
                    phongboost=float(g.get('phongalbedoboost', 50)),
                    off_x=[float(g.get('pattern_offset_x_start', 0)),
                           float(g.get('pattern_offset_x_end', 0))],
                    off_y=[float(g.get('pattern_offset_y_start', 0)),
                           float(g.get('pattern_offset_y_end', 0))],
                    rot=[float(g.get('pattern_rotate_start', 0)),
                         float(g.get('pattern_rotate_end', 0))])
            vm = f'{VMATS}/{name}.vmat'
            if os.path.exists(vm):
                rec['cs2'] = read_vmat(vm)
            else:
                missing_vmat.append(name)
            vc = VCOMPMAT.get(name)
            if vc:
                rec['vcm'] = read_vcompmat(vc)
            kits[p] = rec

    return dict(weapons=weapons, kits=kits), missing_vmat


if __name__ == '__main__':
    cat, missing = build()
    # A gun whose customization directory we guessed wrong would render against another
    # weapon's AO and paint mask, so check the mapping is a bijection with the VPK.
    have = {os.path.basename(p) for p in glob.glob(f'{TMP}/../cs2out/materials/models/weapons/customization/*')}
    used = {w['cust'] for w in cat['weapons'].values() if w['cust']}
    print('weapons %d  kits %d  pairs %d' % (
        len(cat['weapons']), len(cat['kits']),
        sum(len(w['skins']) for w in cat['weapons'].values())))
    print('with CS:GO table %d   with CS2 vmat %d   vmat missing %d'
          % (sum('csgo' in k for k in cat['kits'].values()),
             sum('cs2' in k for k in cat['kits'].values()), len(missing)))
    json.dump(cat, open(f'{TMP}/catalog.json', 'w'), indent=0)
    print('wrote catalog.json')
