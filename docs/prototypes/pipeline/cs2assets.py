"""Register CS2-extracted weapon assets with render3.

Three things have to be right per weapon, and none of them can be assumed:

1. WHICH BODY. A CS2 weapon model can hold more than one complete mesh - `body_legacy`
   (the CS:GO UV layout) and `body_hd` (a new 0-1 layout) - plus sticker-gap primitives
   drawn over the same vertices. Case Hardened and Slaughter are legacy-model finishes,
   so they composite against `body_legacy`. Loading everything at once renders two
   overlapping weapons; that is what made the first AK attempt unusable.

2. WHICH MATERIAL. The material name does NOT follow the body name. The AK's legacy body
   is material `ak47` while the MAC-10's is `smg_mac10_1`, and every knife's legacy body
   carries a `weapon_knife_*` name that looks like an HD name but is not.

3. WHICH TEXTURES. Each body has its own set, and the composite inputs the paint shader
   reads live somewhere else again - and in two different places depending on class:
       guns   materials/models/weapons/customization/<rif_ak47|pist_fiveseven|smg_mac10>/
       knives weapons/models/knife/<dir>/materials/composite_inputs/
   The model material's own `_ao` is NOT the composite AO: it matches CS:GO's only on the
   green channel, while the composite one matches on all three (see aopick.py).

Verified by measurement, not assumption:
  * every `body_legacy` really does carry the CS:GO UV layout (uvcmp.py: histogram cosine
    0.976-0.997, bboxes equal to 3 dp), so the paint_data uvscale/length we fitted on
    CS:GO models transfer unchanged;
  * the paint mask is `masks.r` on every legacy set, for both games (maskchan.py: r
    correlates 0.996-1.000 with CS:GO's masks.r, g and b do not).
"""
import sys, os, glob, math, json
sys.path.insert(0, '/Users/matt/.claude/jobs/c379abe1/tmp')
import numpy as np
from PIL import Image

TMP = '/Users/matt/.claude/jobs/c379abe1/tmp'
OUT = f'{TMP}/cs2tex'
MODELS = f'{TMP}/cs2out/weapons/models'
CUST = f'{TMP}/cs2out/materials/models/weapons/customization'
os.makedirs(OUT, exist_ok=True)
Image.MAX_IMAGE_PIXELS = None

# key -> (gltf, mesh, material, color, rough, composite ao, composite masks)
# Paths are globs because VRF appends a content hash to every texture name.
_K = f'{MODELS}/knife'
WEAPONS = {
 'ak47': (f'{MODELS}/ak47/weapon_rif_ak47.gltf', 'body_legacy', 'ak47',
          f'{MODELS}/ak47/ak47_color_psd_*.png', f'{MODELS}/ak47/ak47_rough_psd_*.png',
          f'{CUST}/rif_ak47/rif_ak47_ao_psd_*.png', f'{CUST}/rif_ak47/rif_ak47_masks_psd_*.png'),
 'pist_fiveseven': (f'{MODELS}/fiveseven/weapon_pist_fiveseven.gltf', 'body_legacy', 'fiveseven',
          f'{MODELS}/fiveseven/fiveseven_color_psd_*.png', f'{MODELS}/fiveseven/fiveseven_rough_psd_*.png',
          f'{CUST}/pist_fiveseven/pist_fiveseven_ao_psd_*.png', f'{CUST}/pist_fiveseven/pist_fiveseven_masks_psd_*.png'),
 'smg_mac10': (f'{MODELS}/mac10/weapon_smg_mac10.gltf', 'body_legacy', 'smg_mac10_1',
          f'{MODELS}/mac10/smg_mac10_1_color_psd_*.png', f'{MODELS}/mac10/smg_mac10_1_rough_psd_*.png',
          f'{CUST}/smg_mac10/smg_mac10_ao_psd_*.png', f'{CUST}/smg_mac10/smg_mac10_masks_psd_*.png'),
 'knife_bayonet': (f'{_K}/knife_bayonet/weapon_knife_bayonet.gltf', 'body_legacy', 'weapon_knife_bayonet',
          f'{_K}/knife_bayonet/knife_bayonet_color_psd_*.png', f'{_K}/knife_bayonet/knife_bayonet_rough_psd_*.png',
          f'{_K}/knife_bayonet/materials/composite_inputs/knife_bayonet_ao_psd_*.png',
          f'{_K}/knife_bayonet/materials/composite_inputs/knife_bayonet_masks_psd_*.png'),
 'knife_butterfly': (f'{_K}/knife_butterfly/weapon_knife_butterfly.gltf', 'body_legacy', 'weapon_knife_butterfly',
          f'{_K}/knife_butterfly/knife_butterfly_color_psd_*.png', f'{_K}/knife_butterfly/knife_butterfly_rough_psd_*.png',
          f'{_K}/knife_butterfly/materials/composite_inputs/knife_butterfly_ao_psd_*.png',
          f'{_K}/knife_butterfly/materials/composite_inputs/knife_butterfly_masks_psd_*.png'),
 'knife_flip': (f'{_K}/knife_flip/weapon_knife_flip.gltf', 'body_legacy', 'weapon_knife_flip',
          f'{_K}/knife_flip/knife_flip_color_psd_*.png', f'{_K}/knife_flip/knife_flip_rough_psd_*.png',
          f'{_K}/knife_flip/materials/composite_inputs/knife_flip_ao_psd_*.png',
          f'{_K}/knife_flip/materials/composite_inputs/knife_flip_masks_psd_*.png'),
 'knife_karam': (f'{_K}/knife_karambit/weapon_knife_karambit.gltf', 'body_legacy', 'weapon_knife_karambit',
          f'{_K}/knife_karambit/karam_color_psd_*.png', f'{_K}/knife_karambit/karam_rough_psd_*.png',
          f'{_K}/knife_karambit/materials/composite_inputs/knife_karam_ao_psd_*.png',
          f'{_K}/knife_karambit/materials/composite_inputs/knife_karam_masks_psd_*.png'),
 'm9': (f'{_K}/knife_m9/weapon_knife_m9.gltf', 'body_legacy', 'weapon_knife_m9',
          f'{_K}/knife_m9/knife_m9_bay_color_psd_*.png', f'{_K}/knife_m9/knife_m9_bay_rough_psd_*.png',
          f'{_K}/knife_m9/materials/composite_inputs/knife_m9_bay_ao_psd_*.png',
          f'{_K}/knife_m9/materials/composite_inputs/knife_m9_bay_masks_psd_*.png'),
}

PAINTS = f'{CUST}/paints'

# What CS2's own paint definitions say, and what we can actually use from them.
#
# weapons/paints/legacy/<kit>.vcompmat points every legacy-model finish at
# materials/models/weapons/customization/paints/vmats/<kit>.vmat. Reading those confirmed
# two things and warned us off a third.
#
# Confirmed, and adopted:
#   * the pattern textures. CS2 references oiled_psd_9f35e709 and zebra_psd_e70c663f, and
#     those are byte-identical to the files globbed below.
#   * g_flPatternTexCoordScale is 1.0 for Case Hardened and 2.5 for Slaughter, matching the
#     pattern_scale we had already fitted.
#
# Noted, not adopted - the colours. CS2 re-authored them:
#     Case Hardened  (120,111,101) -> (241,230,221),  (102,96,89) -> (192,177,161)
#     Slaughter      (94,34,35)    -> (175,84,88),    (57,21,22)  -> (132,58,64)
# with a new g_flColorBrightness of 1.8 / 1.5 on top. Slaughter's g_vColor1 is byte-equal
# to CS:GO's (244,253,253), which is what proves both tables are sRGB 0-255 and the rest of
# the moves are real. But dropping them into this renderer makes it markedly WORSE, not
# better: refitting exposure for each option over the AK, MAC-10, bayonet and karambit,
#     CS:GO colours        luminance err  5.1 levels, chroma err 0.0296
#     CS2 colours          luminance err 24.2 levels, chroma err 0.0279
#     CS2 colours x 1.8    luminance err 34.0 levels, chroma err 0.0251
# and every CS2 variant pins the exposure at the bottom of the search range while the
# painted areas still blow out and the bare body crushes.
#
# That is the expected result, not a puzzle. Our composite is a transcription of CS:GO's
# customweapon_ps20b.fxc. CS2 renders these with csgo_customweapon.vfx, which we have not
# transcribed and which renumbers the styles it shares (Case Hardened is F_PAINT_STYLE 7
# there and 8 in CS:GO; Slaughter is 4 and 5 - a consistent -1). A colour table is only
# meaningful next to the shader math it was authored against, so mixing CS2's constants
# into CS:GO's math is not more faithful, just differently wrong. Using CS2's colours
# properly means porting csgo_customweapon.vfx, which is its own job.
#
# So: CS2 geometry, CS2 textures, CS2 pattern art - CS:GO colour tables and CS:GO shader.
# g_flPaintRoughness (0.4 Case Hardened, 0.3 Slaughter) is CS2's replacement for
# $phongexponent on the painted surface. TRIED AND REVERTED. Inverted the same way as the
# per-texel roughness it gives exponents of 83 and 112 against CS:GO's 25 and 4, and that
# narrow a lobe kills the broad albedo-tinted highlight that carries most of a Case
# Hardened's brightness: the gun fit went from 2.6 to 4.9 luminance levels and three of the
# five knife trims ran to the edge of their range. Same lesson as the colour tables - it is
# a constant for CS2's specular model, not for the phong we transcribed from CS:GO, and
# using it means porting csgo_customweapon.vfx.
KITS = {
 'aq_oiled': dict(pattern=f'{PAINTS}/antiqued/oiled_psd_*.png'),
 'am_zebra': dict(pattern=f'{PAINTS}/anodized_multi/zebra_psd_*.png'),
 # Fade, to exercise the spray path. Its colours come from CS2's vmat because no CS:GO
 # table for it exists here - see the caveat in the findings; the projection is what this
 # entry is for, not the tone.
 'aa_fade': dict(pattern=f'{PAINTS}/anodized_air/fade_*.png', style=6,
                 pattern_scale=1.0, spray_rot=-55.0, spray_offset=(-0.7, -0.7),
                 spray_blend=(1.0, 1.0), wear_remap=(0.0, 0.08), wear_default=0.02,
                 kit_seed=0, phongexp=4, phongboost=50, off_x=(0, 0), off_y=(0, 0),
                 rot=(0, 0),
                 col=[(220, 211, 206), (252, 179, 101), (241, 86, 117), (111, 123, 218)]),
}

# CS2's values, kept on record so the comparison above can be re-run without re-deriving
# them. Feeding these to render3 requires csgo_customweapon.vfx, not our CS:GO shader.
CS2_PAINT = {
 'aq_oiled': dict(style=7, color_brightness=1.8, paint_roughness=0.4, pattern_scale=1.0,
                  col=[(241, 230, 221), (193, 187, 178), (192, 177, 161), (27, 27, 29)]),
 'am_zebra': dict(style=4, color_brightness=1.5, paint_roughness=0.3, pattern_scale=2.5,
                  col=[(175, 84, 88), (244, 253, 253), (132, 58, 64), (142, 185, 211)]),
}

def one(pattern):
    hits = sorted(glob.glob(pattern))
    if not hits:
        raise FileNotFoundError(pattern)
    return hits[0]


def prep(src, dst, size=1024, mode='RGBA'):
    """Downsample to a workable size. Area-average by hand: PIL's RGBA resize premultiplies
    and bleeds alpha into RGB, which speckles the paint mask."""
    out = f'{OUT}/{dst}.png'
    if os.path.exists(out):
        return out
    a = np.asarray(Image.open(src).convert(mode))
    while a.shape[0] > size:
        h, w = a.shape[:2]
        a = a.astype(np.float64).reshape(h // 2, 2, w // 2, 2, -1).mean(axis=(1, 3))
        a = a.round().clip(0, 255).astype(np.uint8)
    Image.fromarray(a).save(out)
    return out


EVEN_PERMS = {(0, 1, 2), (1, 2, 0), (2, 0, 1)}


def _handedness(key):
    """Sign of the model -> screen basis render3 built for this weapon.

    axes=None orders the model's axes by extent and never checks the permutation's parity,
    so an odd one produces a LEFT-handed screen basis and renders the weapon mirrored. On
    a Case Hardened that is not cosmetic: it mirrors the pattern, so a seed renders as its
    own reflection.
    """
    import render3
    render3.mesh(key)                       # axes/flip are resolved lazily, on first load
    w = render3.WEAPONS[key]
    return (1 if tuple(w['axes']) in EVEN_PERMS else -1) * int(np.prod(w['flip']))


# The parity that renders honestly, calibrated without reading anything off a texture.
#
# If a render is honest, two independent external references have to agree: the face the
# community's blue-gem seed calls the play side, and the orientation whose silhouette
# matches pattern.wiki. A mirrored render puts them in conflict, because mirroring moves the
# pattern to the other side and leaves the silhouette where it was. Measured both ways:
#
#     TRUE_PARITY = +1   face and silhouette agree on 2 of 8 weapons
#     TRUE_PARITY = -1   face and silhouette agree on 8 of 8
#
# So -1 it is. Reading the etched lettering points the same way but is not reliable enough
# to calibrate on - at render resolution "018 of 1000" and its mirror are hard to tell apart.
TRUE_PARITY = -1


def unmirror(key):
    """Render `key` the right way round.

    axes=None orders a model's axes by extent and never checks the permutation's parity, and
    an odd permutation is a MIRROR - the render comes out reversed, lettering reads
    backwards, and because the PATTERN is mirrored with it the blue of a blue gem lands on
    the wrong side of the weapon. Guns and knives land on opposite parities, so before this
    only one of the two classes was honest.

    The correction is to mirror the IMAGE back, not the model: negate screen x through
    render3.FLIPS. Negating a model axis - what this used to do - is itself a mirror and so
    could never remove one; it only moved the error into the pose, which the orientation
    search then hid by adding a roll that swapped the face.
    """
    import render3
    # mesh() caches, and returns early without re-resolving axes - so if a re-registration
    # reset axes to None the cached mesh has to go first or _handedness reads None.
    if render3.WEAPONS[key].get('axes') is None:
        render3._MESH.pop(key, None)
    _handedness(key)                                  # resolve axes/flip
    if _handedness(key) == TRUE_PARITY:
        return False
    fx, fy = render3.FLIPS.get(key, (1, 1))
    render3.FLIPS[key] = (-fx, fy)
    render3._MESH.pop(key, None)
    render3._G.clear()
    for f in glob.glob(f'{TMP}/g3_{key}_*.npz'):
        # another process may be clearing the same cache
        try:
            os.remove(f)
        except FileNotFoundError:
            pass
    return True


def match_handedness(key, new):
    """Kept for callers; un-mirroring both entries is what actually makes them agree."""
    return unmirror(new)


# Per-weapon lighting trims fitted by fitknife_cs2.py / fitlight_cs2.py. Kept in a file
# rather than inline so the numbers and the script that produced them cannot drift apart.
_LIGHT = json.load(open(f'{TMP}/light_cs2.json')) if os.path.exists(f'{TMP}/light_cs2.json') else {}


def register(key, suffix='_cs2'):
    """Add <key>_cs2 to render3.WEAPONS, inheriting placement numbers from the CS:GO entry."""
    import render3
    gltf, mesh_f, mat_f, color, rough, ao, masks = WEAPONS[key]
    src = render3.WEAPONS[key]          # uvscale / length are UV-layout properties, and the
    new = key + suffix                  # legacy body keeps CS:GO's layout - see uvcmp.py
    render3.WEAPONS[new] = dict(
        model=gltf, gltf=True, mesh_filter=mesh_f, material_filter=mat_f,
        axes=None, flip=(1, 1, 1),
        base=prep(one(color), new + '_color'),
        ao=prep(one(ao), new + '_ao'),
        masks=prep(one(masks), new + '_masks'),
        exponent=prep(one(rough), new + '_rough'),
        uvscale=src['uvscale'], length=src['length'],
        mask_channel=0, pbr=True,
        light_profile='knife_cs2' if render3.weapon_class(key) == 'knife' else 'gun_cs2',
        light_override=dict(_LIGHT.get('light_override', {}).get(new, {})))
    return render3.WEAPONS[new]


def register_kits(suffix='_cs2'):
    """Add <kit>_cs2 kits rather than editing the CS:GO ones in place.

    Editing in place is a trap: a comparison sheet renders both asset sets in one process,
    so overwriting KITS['aq_oiled']['pattern'] silently gives the CS:GO column CS2's
    re-graded pattern and the two columns stop being a comparison at all.
    """
    import render3
    for kit, over in KITS.items():
        k = dict(render3.KITS.get(kit, render3.KITS['am_zebra']))
        k.update(over)
        k['pattern'] = prep(one(over['pattern']), kit + suffix + '_pattern', 1024, 'RGB')
        render3.KITS[kit + suffix] = k
    return [k + suffix for k in KITS]


def register_all(suffix='_cs2'):
    for k in WEAPONS:
        register(k, suffix)
        unmirror(k)                       # the CS:GO entries need it too - their knives
        unmirror(k + suffix)              # are the mirrored ones
    register_kits(suffix)
    return [k + suffix for k in WEAPONS]


register_ak47 = lambda: register('ak47')       # kept: earlier scripts import this name


if __name__ == '__main__':
    import render3
    for k in register_all():
        w = render3.WEAPONS[k]
        print('%-22s %-14s %-24s uvscale %.3f len %7.3f' % (
            k, w['mesh_filter'], w['material_filter'], w['uvscale'], w['length']))
    for kit in KITS:
        k = render3.KITS[kit + '_cs2']
        print('%-22s pattern %-26s style %d  col0 %s' % (
            kit + '_cs2', k['pattern'].split('/')[-1], k['style'], k['col'][0]))
