"""Generic CS:GO weapon-finish renderer.

Everything comes from the real game files: model from MDL/VVD/VTX, textures from
VTF, kit and paint_data parameters from items_game.txt. The pattern transform is
pattern.wiki's verified chain.
"""
import math, os, sys
import numpy as np
from PIL import Image

TMP = '/Users/matt/.claude/jobs/c379abe1/tmp'
sys.path.insert(0, TMP)
from valverand import visuals
import vtf as vtflib
import mdl as mdllib

RAW = f'{TMP}/raw'

# ---- asset tables -----------------------------------------------------------

WEAPONS = {
    'ak47': dict(model=f'{RAW}/sticker_preview_rif_ak47',
                 base=f'{RAW}/ak47.vtf', ao=f'{RAW}/rif_ak47_ao.vtf',
                 masks=f'{RAW}/rif_ak47_masks.vtf', uvscale=0.549, length=37.746201,
                 axes=(1, 2, 0), flip=(1, 1, 1)),
    'm9': dict(model=f'{RAW}/v_knife_m9_bay_inspect',
               base=f'{RAW}/knife_m9_bay.vtf', ao=f'{RAW}/knife_m9_bay_ao.vtf',
               masks=f'{RAW}/knife_m9_bay_masks.vtf', uvscale=0.506, length=15.3,
               axes=(2, 1, 0), flip=(1, -1, 1)),
}

KITS = {
    'aq_oiled': dict(pattern=f'{RAW}/oiled.vtf', style=8, pattern_scale=1.0,
                     col=[(120, 111, 101), (120, 111, 101), (102, 96, 89), (30, 34, 47)],
                     off_x=(0, 1), off_y=(0, 1), rot=(0, 360), wear_remap=(0.0, 1.0),
                     wear_default=0.0, kit_seed=29, phongexp=25, phongboost=80),
    'am_zebra': dict(pattern=f'{RAW}/zebra.vtf', style=5, pattern_scale=2.5,
                     col=[(94, 34, 35), (244, 253, 253), (57, 21, 22), (117, 153, 174)],
                     off_x=(0, 1), off_y=(0, 1), rot=(0, 0), wear_remap=(0.01, 0.26),
                     wear_default=0.05, kit_seed=0, phongexp=4, phongboost=50),
}

# Weapons extracted on demand by addweapons.py. Axis order is auto-detected from the
# bounding box (longest extent = length -> screen x, next = up -> screen y); the sign
# flips are per weapon and are set by eye once.
import json as _json
_extra_path = f'{TMP}/weapons_extra.json'
if os.path.exists(_extra_path):
    for _n, _w in _json.load(open(_extra_path)).items():
        WEAPONS.setdefault(_n, dict(
            model=_w['model'], base=_w['base'], ao=_w['ao'], masks=_w['masks'],
            uvscale=_w['uvscale'], length=_w['length'], axes=None, flip=(1, 1, 1)))

FLIPS = {}          # weapon -> (flip_x, flip_y) applied after auto axis detection

# ---- lighting profiles -------------------------------------------------------
# One place to tweak the look. `gun` and `knife` differ only in how much the bare
# (unpainted) surface is lifted: a gun is mostly unpainted body, a knife mostly blade.
LIGHT_PROFILES = {
    'knife': dict(amb=0.30, kd=1.2, kfill=0.5, ks=0.3, kenv=0.20,
                  bare_boost=1.0, bare_env=0.0, gain=1.4),
    # Guns read ~2x darker than pattern.wiki with the knife profile: their unpainted body
    # is most of the weapon and the CS:GO diffuse for it is very dark (sRGB ~0.12). Lift it
    # with the diffuse terms, not a white environment term - the latter desaturates the
    # AK's wood to grey.
    'gun':   dict(amb=0.50, kd=1.4, kfill=0.5, ks=0.3, kenv=0.20,
                  bare_boost=1.0, bare_env=0.0, gain=2.6),
    # CS2 re-graded the GUN albedos hard - mean base colour goes 29 -> 113 on the AK and
    # 22 -> 78 on the MAC-10 - so the CS:GO gun exposure blows them out. Fitted by
    # fitlight_cs2.py on pattern.wiki's luminance percentiles across AK / Five-SeveN /
    # MAC-10; mean error 3.2 levels.
    'gun_cs2': dict(amb=0.20, kd=1.4, kfill=0.5, ks=0.3, kenv=0.20,
                    bare_boost=1.0, bare_env=0.0, gain=0.75),
    # The KNIVES were barely re-graded by comparison (bayonet 99 -> 118, M9 58 -> 89), so
    # this profile is almost the CS:GO one: only the ambient comes down. Fitted against
    # our own CS:GO knife renders, not pattern.wiki - see fitknife_cs2.py for why their
    # knife images cannot carry a luminance statistic.
    'knife_cs2': dict(amb=0.25, kd=1.2, kfill=0.5, ks=0.3, kenv=0.20,
                      bare_boost=1.0, bare_env=0.0, gain=1.05),
}


def weapon_class(name):
    return 'knife' if ('knife' in name or name in ('m9', 'knife_karam')) else 'gun'


def light_for(name, **override):
    prof = WEAPONS.get(name, {}).get('light_profile') or weapon_class(name)
    p = dict(LIGHT_PROFILES[prof])
    # Per-weapon trim on top of the class profile. CS2 re-graded each weapon by its own
    # factor - the mean base colour rises 1.19x on the bayonet but 2.68x on the karambit -
    # and it changed contrast as well as level, so one exposure per CLASS cannot serve
    # them all: the best single knife gain still left a mean error of 24 luminance levels
    # against 3 for the guns. `gain` alone does not close it either, because the gap is in
    # the shadows (the CS2 karambit matches at p90 and renders half as bright at p20), so
    # the ambient term has to move too. Both are fitted per weapon, by measurement rather
    # than by eye - see fitknife_cs2.py.
    p['gain'] *= WEAPONS.get(name, {}).get('gain_scale', 1.0)
    p.update(WEAPONS.get(name, {}).get('light_override', {}))
    p.update({k: v for k, v in override.items() if v is not None})
    p['gain'] *= ICON_EXPOSURE
    return p

# $exptexture per weapon: .r is the specular exponent, .g the phong albedo tint. The game
# uses these for the UNPAINTED surface; ignoring them is why bare metal and polymer render
# near-black here while pattern.wiki shows mid-grey.
_exp_path = f'{TMP}/exponents.json'
if os.path.exists(_exp_path):
    for _n, _p in _json.load(open(_exp_path)).items():
        _k = {'rif_ak47': 'ak47', 'knife_m9_bay': 'm9'}.get(_n, _n)
        if _k in WEAPONS:
            WEAPONS[_k]['exponent'] = _p

# One global exposure trim, fitted against CS2's own generated inventory icons.
#
# The class profiles were fitted before those icons were available - the guns against
# pattern.wiki's luminance percentiles, the knives against our own CS:GO renders. The icon
# is a better reference than either: it is the game's own composite of the exact item, and
# it is the picture Steam shows a player. Measured on 80 (weapon, kit) pairs, comparing the
# 25th/50th/75th luminance percentiles over the subject, our renders came out at
#     0.967 / 0.926 / 0.823
# of Valve's. Scaling the gain centres the median and nearly halves the total error:
#     x1.00  mean|log ratio| 0.102      x1.15  0.056
#     x1.10                  0.065      x1.20  0.056
# 1.175 sits at the flat bottom. Applied AFTER the per-weapon trims so those stay relative.
#
# What it does NOT fix: the 75th percentile stays about 12% short at any gain. Our
# highlights are compressed, which is the specular and environment model rather than the
# exposure, and pushing more gain at it would blow the midtones instead.
ICON_EXPOSURE = 1.175

AO_SRGB = True      # see the note where the AO map is sampled

# How object space is normalised for the spray styles. Fitted, not derived - see the note
# at the projection itself.
SPRAY_ORIGIN = 'min'
SPRAY_UNIT = 1.0
SPRAY_SHIFT = 0.0

_TEX = {}
def tex(path):
    if path not in _TEX:
        if path.lower().endswith('.png'):          # CS2 assets come out of VRF as PNG
            a = np.asarray(Image.open(path).convert('RGBA'))
        else:
            a = vtflib.read(path)
        _TEX[path] = a.astype(np.float32) / 255.0
    return _TEX[path]


_MESH = {}
def mesh(weapon):
    if weapon not in _MESH:
        w = WEAPONS[weapon]
        if w.get('gltf'):
            import gltf as gltflib
            pos, uv, tris, info = gltflib.load(
                w['model'], uv_set=w.get('uv_set', 'TEXCOORD_0'),
                mesh_filter=w.get('mesh_filter'), material_filter=w.get('material_filter'))
        else:
            pos, uv, tris, info = mdllib.load(w['model'])
        ax, fl = w['axes'], w['flip']
        if ax is None:
            ext = pos.max(0) - pos.min(0)
            order = list(np.argsort(-ext))            # longest first
            ax = (int(order[0]), int(order[1]), int(order[2]))
            fl = (1, 1, 1)
            w['axes'], w['flip'] = ax, fl
        p = np.stack([pos[:, ax[i]] * fl[i] for i in range(3)], axis=1)
        fx, fy = FLIPS.get(weapon, (1, 1))
        p[:, 0] *= fx
        p[:, 1] *= fy
        # Styles 3 and 6 project the pattern through OBJECT space, so the untransformed
        # positions have to survive the axis/flip remap - a rotation changes which
        # coordinate pair each of the three planar projections uses.
        info = dict(info, pos_object=pos.astype(np.float64))
        _MESH[weapon] = (p, uv, tris, info)
    return _MESH[weapon]


# ---- the seed -> pattern transform -----------------------------------------

def q2(x):
    return math.floor(x * 100 + 0.5) / 100


def spray_transform(v, kit, quant=True):
    """The pattern transform for the spray styles, in object space.

    Same 2x3 as the UV path, but `g_bIgnoreWeaponSizeScale` means it is NOT divided by the
    weapon's uvscale - the projection is in the model's own normalised space, so the scale
    is the kit's alone.
    """
    s_ = kit.get('pattern_scale', 1.0)
    ox, oy = kit.get('spray_offset', (0.0, 0.0))
    r = kit.get('spray_rot', 0.0)
    if quant:
        s_, ox, oy, r = q2(s_), q2(ox), q2(oy), q2(r)
    c, sn = math.cos(math.radians(r)), math.sin(math.radians(r))
    return np.array([[s_ * c, -s_ * sn], [s_ * sn, s_ * c]]), np.array([ox, oy])


def pattern_transform(seed, kit, uvscale, mode='pw', quant=True, scale=None, rot_delta=0.0):
    """patternUV = A @ uv + t, per pattern.wiki's documented chain."""
    v = visuals(seed, kit['off_x'], kit['off_y'], kit['rot'])
    offx, offy, rot = v['px'], v['py'], v['pr']
    # g_bIgnoreWeaponSizeScale. The template scale is normally pattern_scale * UVScale, so
    # a tiling camo gets the same physical size on a Dual Beretta as on an AWP. A kit that
    # sets this flag is a picture, not a tile: it is authored to fill the composite once,
    # and multiplying by a small weapon's UVScale (0.28 on the Berettas) tiles it several
    # times over instead.
    if scale is not None:
        s = scale
    elif kit.get('ignore_size'):
        s = kit['pattern_scale']
    else:
        s = kit['pattern_scale'] * uvscale
    if quant:
        offx, offy, rot, s = q2(offx), q2(offy), q2(rot), q2(s)
    rot += rot_delta                      # diagnostic only
    c, sn = math.cos(math.radians(rot)), math.sin(math.radians(rot))
    A = np.array([[s * c, -s * sn], [s * sn, s * c]])
    if mode == 'clean':
        t = np.array([offx, offy])
    else:
        i = 0.5 / s
        rr = -math.radians(rot)
        cr, sr = math.cos(rr), math.sin(rr)
        ex = i * cr - i * sr
        ey = (ex * sr + i * cr) if mode == 'pw' else (i * sr + i * cr)
        t = np.array([offx - 0.5, offy - 0.5]) + A @ np.array([ex, ey])
    return A, t, v


# CS2's paint vmats set g_flWearTexCoordScale 1, rotation 0, offset (0,0), and the
# vcompmat exposes NO wear variables - so the wear map's placement is FIXED, not drawn from
# the seed the way the pattern's is. Ours randomises it. Switchable so the two can be
# compared; see the wear section of skin-3d-findings.md.
# CS2's paint vmats set the wear and grunge transforms to identity, and aq_oiled.vcompmat
# exposes no wear variables at all - so the scratch map's placement is FIXED, not drawn from
# the item's seed the way the pattern's is. Ours used to randomise it, which put scratches
# in the wrong places (rotation -124.6 degrees at seed 0, -161.9 at seed 661). Following the
# material does not change how MUCH wear there is - measured, 0.31x to 0.30x against Valve's
# icons, because the scratch map is broadband noise - only where it lands.
WEAR_FROM_SEED = False

# How items_game's wear_remap_min/max feed the shader's wear amount.
#
#   'remap'  the kit's range is the range of item FLOATS it can be generated in, and the
#            shader gets that float renormalised to 0-1 across it.  <-- what the game does
#   'bound'  the range caps the shader's wear amount directly.       <-- what we used to do
#
# The evidence is Valve's own generated icons. Under 'bound', Slaughter's wear amount never
# exceeds 0.26, the style-5 paint-removal gate needs 0.58, and so NO anodized skin with a
# narrow float range ever loses any paint at any float - while Valve's light/medium/heavy
# icons for the same skin plainly show it scratching through to bare metal. 'remap' also
# makes design sense: a Field-Tested Slaughter should look field-tested, and a kit that only
# exists FN-to-FT still needs its full visual range inside that band.
#
# The two readings are identical for any kit whose range is already 0-1, which is why Case
# Hardened was unaffected and this stayed hidden.
WEAR_REMAP_MODE = 'remap' 


def aux_transform(v, key, uvscale, quant=True):
    if key == 'w' and not WEAR_FROM_SEED:
        s = uvscale
        return np.array([[s, 0.0], [0.0, s]]), np.array([0.0, 0.0])
    return _aux_transform(v, key, uvscale, quant)


def _aux_transform(v, key, uvscale, quant=True):
    s = v[key + 's'] * uvscale
    ox, oy, r = v[key + 'x'], v[key + 'y'], v[key + 'r']
    if quant:
        s, ox, oy, r = q2(s), q2(ox), q2(oy), q2(r)
    c, sn = math.cos(math.radians(r)), math.sin(math.radians(r))
    return np.array([[s * c, -s * sn], [s * sn, s * c]]), np.array([ox, oy])


# ---- rasterisation ----------------------------------------------------------

def sample(t, u, v_, clamp=(False, False)):
    """Bilinear fetch. `clamp` is the material's g_nPatternTextureHorizontal/VerticalSampling:
    0 repeats, anything else clamps to the edge.

    It matters far more than it looks. Fade sets 2 on both axes and Blaze sets 2 on the
    horizontal, and their pattern is a single left-to-right gradient meant to run the length
    of the weapon once. Their transform puts most of the weapon at a NEGATIVE coordinate -
    Fade's offset is -0.7 - so with repeat the gradient wraps round and comes back reversed,
    which is why a Fade rendered as jumbled bands of red and blue instead of a fade."""
    h, w = t.shape[:2]
    if clamp[0]:
        u = np.clip(u, 0.5 / w, 1.0 - 0.5 / w)
    if clamp[1]:
        v_ = np.clip(v_, 0.5 / h, 1.0 - 0.5 / h)
    x = u * w - 0.5; y = v_ * h - 0.5
    x0 = np.floor(x).astype(np.int64); y0 = np.floor(y).astype(np.int64)
    fx = (x - x0)[:, None]; fy = (y - y0)[:, None]
    a = t[y0 % h, x0 % w]; b = t[y0 % h, (x0 + 1) % w]
    c = t[(y0 + 1) % h, x0 % w]; d = t[(y0 + 1) % h, (x0 + 1) % w]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def rasterize(weapon, W, H, yaw=0.0, pitch=0.0, fov=0.0, ss=2, roll=0.0,
              want_object=False):
    """Orthographic (fov=0) or perspective view; supersampled by `ss`."""
    pos, uv, tris, _ = mesh(weapon)
    W2, H2 = W * ss, H * ss
    cy, sy = math.cos(yaw), math.sin(yaw)
    cp, sp = math.cos(pitch), math.sin(pitch)
    ctr = (pos.min(0) + pos.max(0)) / 2
    p = pos - ctr
    p = np.stack([p[:, 0] * cy + p[:, 2] * sy, p[:, 1], -p[:, 0] * sy + p[:, 2] * cy], 1)
    p = np.stack([p[:, 0], p[:, 1] * cp - p[:, 2] * sp, p[:, 1] * sp + p[:, 2] * cp], 1)
    if roll:
        cr, sr = math.cos(roll), math.sin(roll)
        # spin about the weapon's own long axis (screen-horizontal): picks the face
        p = np.stack([p[:, 0], p[:, 1] * cr - p[:, 2] * sr, p[:, 1] * sr + p[:, 2] * cr], 1)
    span = (pos.max(0) - pos.min(0)).max()
    sx, sy_, depth = p[:, 0], -p[:, 1], p[:, 2]
    if fov:
        d = span * 1.9
        z = depth + d
        f = (H2 * 0.9) / (2 * math.tan(fov / 2))
        X = sx / z * f + W2 / 2
        Y = sy_ / z * f + H2 / 2
    else:
        # fit BOTH axes, not just the longest: pistols and SMGs are much taller
        # relative to their length than a rifle and were overflowing the frame.
        ex = max(sx.max() - sx.min(), 1e-6)
        ey = max(sy_.max() - sy_.min(), 1e-6)
        k = min((W2 - 4) / (ex * 1.06), (H2 - 4) / (ey * 1.12))
        X = (sx - (sx.max() + sx.min()) / 2) * k + W2 / 2
        Y = (sy_ - (sy_.max() + sy_.min()) / 2) * k + H2 / 2

    zbuf = np.full((H2, W2), 1e30)
    uvb = np.zeros((H2, W2, 2)); nb = np.zeros((H2, W2, 3))
    po = _MESH[weapon][3].get('pos_object') if want_object else None
    ob = np.zeros((H2, W2, 3)) if po is not None else None
    P = po[tris] if po is not None else None
    # Object-space face normal, for the tri-planar blend. Unlike the shading normal this
    # one must NOT be flipped toward the viewer - the blend uses |n . axis|, and the sign
    # convention has to stay in the model's own frame.
    on = (np.cross(po[tris[:, 1]] - po[tris[:, 0]], po[tris[:, 2]] - po[tris[:, 0]])
          if po is not None else None)
    if on is not None:
        on /= (np.linalg.norm(on, axis=1, keepdims=True) + 1e-9)
    onb = np.zeros((H2, W2, 3)) if po is not None else None
    # Per-face tangent frame from the UV derivatives, for normal mapping. Flat per face,
    # which matches the flat face normals this rasteriser already produces.
    if want_object:
        e1 = p[tris[:, 1]] - p[tris[:, 0]]
        e2 = p[tris[:, 2]] - p[tris[:, 0]]
        du1 = uv[tris[:, 1]] - uv[tris[:, 0]]
        du2 = uv[tris[:, 2]] - uv[tris[:, 0]]
        det = du1[:, 0] * du2[:, 1] - du2[:, 0] * du1[:, 1]
        det = np.where(np.abs(det) < 1e-12, 1e-12, det)[:, None]
        tan = (e1 * du2[:, 1:2] - e2 * du1[:, 1:2]) / det
        tan /= (np.linalg.norm(tan, axis=1, keepdims=True) + 1e-9)
        tb = np.zeros((H2, W2, 3))
    else:
        tan = tb = None
    msk = np.zeros((H2, W2), bool)
    x = X[tris]; y = Y[tris]; z = depth[tris]
    n = np.cross(p[tris[:, 1]] - p[tris[:, 0]], p[tris[:, 2]] - p[tris[:, 0]])
    n /= (np.linalg.norm(n, axis=1, keepdims=True) + 1e-9)
    # Point every normal at the viewer. The normal here comes from the triangle's winding,
    # and winding is not something we can rely on: negating an axis to correct a model's
    # handedness reverses it, so the CS2 meshes came out lit from behind (mean N.L on the
    # bare surface of 0.011 against 0.627 for the CS:GO ones) and every knife rendered as
    # flat ambient. There is no culling here and the z-buffer keeps the nearest fragment,
    # so whatever is visible is a front face and its outward normal faces the camera at
    # -z. Deriving the sign that way rather than trusting the winding makes the whole
    # class of bug impossible.
    n[n[:, 2] > 0] *= -1.0
    U = uv[tris]
    xmin = np.floor(x.min(1)).astype(int); xmax = np.ceil(x.max(1)).astype(int)
    ymin = np.floor(y.min(1)).astype(int); ymax = np.ceil(y.max(1)).astype(int)
    area = (x[:, 1] - x[:, 0]) * (y[:, 2] - y[:, 0]) - (x[:, 2] - x[:, 0]) * (y[:, 1] - y[:, 0])
    for i in range(len(tris)):
        if abs(area[i]) < 1e-12:
            continue
        x0, x1 = max(0, xmin[i]), min(W2, xmax[i] + 1)
        y0, y1 = max(0, ymin[i]), min(H2, ymax[i] + 1)
        if x0 >= x1 or y0 >= y1:
            continue
        gx, gy = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        w0 = ((x[i, 1] - gx) * (y[i, 2] - gy) - (x[i, 2] - gx) * (y[i, 1] - gy)) / area[i]
        w1 = ((x[i, 2] - gx) * (y[i, 0] - gy) - (x[i, 0] - gx) * (y[i, 2] - gy)) / area[i]
        w2 = 1 - w0 - w1
        ins = (w0 >= -1e-9) & (w1 >= -1e-9) & (w2 >= -1e-9)
        if not ins.any():
            continue
        zz = w0 * z[i, 0] + w1 * z[i, 1] + w2 * z[i, 2]
        sub = zbuf[y0:y1, x0:x1]
        hit = ins & (zz < sub)
        if not hit.any():
            continue
        sub[hit] = zz[hit]
        blk = uvb[y0:y1, x0:x1]
        blk[hit, 0] = (w0 * U[i, 0, 0] + w1 * U[i, 1, 0] + w2 * U[i, 2, 0])[hit]
        blk[hit, 1] = (w0 * U[i, 0, 1] + w1 * U[i, 1, 1] + w2 * U[i, 2, 1])[hit]
        if tan is not None:
            # The tangent frame is available whenever object buffers were asked for; the
            # object POSITION additionally needs the mesh to have carried its untransformed
            # vertices, which meshes built by hand (the glove) do not.
            tb[y0:y1, x0:x1][hit] = tan[i]
        if ob is not None:
            oblk = ob[y0:y1, x0:x1]
            for k in range(3):
                oblk[hit, k] = (w0 * P[i, 0, k] + w1 * P[i, 1, k] + w2 * P[i, 2, k])[hit]
            onb[y0:y1, x0:x1][hit] = on[i]
        nb[y0:y1, x0:x1][hit] = n[i]
        msk[y0:y1, x0:x1] |= hit
    return (uvb, msk, nb, ss, ob, onb, tb) if want_object else (uvb, msk, nb, ss)


_G = {}
def geom(weapon, W, H, yaw=0.0, pitch=0.0, fov=0.0, ss=2, roll=0.0, want_object=False):
    if want_object:
        # Not cached: only the spray styles need these, and they would double the size of
        # every geometry cache entry for the finishes that do not.
        return rasterize(weapon, W, H, yaw, pitch, fov, ss, roll, want_object=True)
    key = (weapon, W, H, round(yaw, 4), round(pitch, 4), round(fov, 4), ss, round(roll, 4))
    if key in _G:
        return _G[key]
    fn = f'{TMP}/g3_{weapon}_{W}x{H}_{key[3]}_{key[4]}_{key[5]}_{ss}_{key[7]}.npz'
    if os.path.exists(fn):
        z = np.load(fn)
        _G[key] = (z['uv'], z['m'], z['n'], ss)
    else:
        r = rasterize(weapon, W, H, yaw, pitch, fov, ss, roll)
        np.savez_compressed(fn, uv=r[0], m=r[1], n=r[2])
        _G[key] = r
    return _G[key]


def s2l(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.04045, c / 12.92, np.power((c + 0.055) / 1.055, 2.4))


def l2s(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def shade(weapon, kitname, seed, wear=None, W=640, H=480, yaw=0.0, pitch=0.0,
          fov=0.0, ss=2, roll=0.0, mode='pw', quant=True, scale=None, wrap_uv=True,
          debug=None, gain=None, bg=(0, 0, 0), amb=None, kd=None, ks=None, kenv=None,
          kfill=None, bare_boost=None, bare_env=None, rot_delta=0.0):
    wp, kit = WEAPONS[weapon], KITS[kitname]
    _L = light_for(weapon, gain=gain, amb=amb, kd=kd, ks=ks, kenv=kenv, kfill=kfill,
                   bare_boost=bare_boost, bare_env=bare_env)
    gain, amb, kd, ks = _L['gain'], _L['amb'], _L['kd'], _L['ks']
    kenv, kfill, bare_boost, bare_env = _L['kenv'], _L['kfill'], _L['bare_boost'], _L['bare_env']
    _spray = kit['style'] in (3, 6)
    if _spray:
        uvb, m, nb, ss, objp, objn, _tan = geom(weapon, W, H, yaw, pitch, fov, ss, roll,
                                                want_object=True)
    else:
        uvb, m, nb, ss = geom(weapon, W, H, yaw, pitch, fov, ss, roll)
        objp = objn = None
    U = uvb[m]
    Utex = U                       # texture lookups wrap anyway
    Upat = U % 1.0 if wrap_uv else U   # the composite is baked in [0,1]

    A, t, v = pattern_transform(seed, kit, wp['uvscale'], mode, quant, scale, rot_delta)
    puv = Upat @ A.T + t
    Aw, tw = aux_transform(v, 'w', wp['uvscale'], quant); wuv = Upat @ Aw.T + tw
    Ag, tg = aux_transform(v, 'g', wp['uvscale'], quant); guv = Upat @ Ag.T + tg

    # The bespoke per-weapon skins (styles 7, 9 and 10) ship their OWN paint-by-number
    # mask and ambient occlusion in place of the weapon's, which for gunsmith is what
    # decides which parts are metal and which are artwork. Fall back to the weapon's.
    ao_path = kit.get('ao') or wp['ao']
    masks_path = kit.get('masks') or wp['masks']
    aoRaw = sample(tex(ao_path), Utex[:, 0], Utex[:, 1])
    # SAMPLER0 is bound TEXTURE_BINDFLAGS_SRGBREAD in customweapon_dx9_helper.cpp, so the
    # rgb is gamma-decoded and only the alpha (the paint-blend base) is read raw. Switchable
    # because the decode more than halves `cavity`, and cavity is what drives how much paint
    # wear removes - see AO_SRGB below.
    aoS = (np.concatenate([s2l(aoRaw[:, :3]), aoRaw[:, 3:]], axis=1) if AO_SRGB
           else aoRaw.copy())
    cBase = s2l(sample(tex(wp['base']), Utex[:, 0], Utex[:, 1])[:, :3])  # s3 SRGBREAD
    mk = sample(tex(masks_path), Utex[:, 0], Utex[:, 1])               # s4 linear
    cexp = (sample(tex(wp['exponent']), Utex[:, 0], Utex[:, 1])
            if wp.get('exponent') else None)                           # s2 linear
    # Styles 1 (solid) and 4 (anodized) build their colour from the masks alone and ship
    # no pattern at all, so stand in a white one rather than making every later read
    # conditional - white is the identity for every term that touches it.
    _clamp = tuple(bool(x) for x in kit.get('pattern_wrap', (0, 0)))
    if kit.get('pattern'):
        patRaw = sample(tex(kit['pattern']), puv[:, 0], puv[:, 1], _clamp)
    else:
        patRaw = np.ones((len(Upat), 4))
    # s8 is bound SRGBREAD only for styles 7/8/9, where the pattern carries colour;
    # style 5 uses it as a mask and binds it linear.
    pat = (np.concatenate([s2l(patRaw[:, :3]), patRaw[:, 3:]], axis=1)
           if kit['style'] in (7, 8, 9) else patRaw)
    wearT = sample(tex(f'{RAW}/paint_wear.vtf'), wuv[:, 0], wuv[:, 1])[:, 1]
    grg = s2l(sample(tex(f'{RAW}/gun_grunge.vtf'), guv[:, 0], guv[:, 1])[:, :3])  # s5

    cavity, ao, modu = aoS[:, 0], aoS[:, 1], aoS[:, 2]
    # The painted-area mask is masks.r, in BOTH games, on every legacy composite input
    # (maskchan.py: r correlates 0.996-1.000 with CS:GO's masks.r across all eight
    # weapons, g and b do not). It is masks.g only on CS2's separate HD inputs, which
    # legacy-model finishes like Case Hardened never touch.
    _mc = wp.get('mask_channel', 0)
    masksR = mk[:, _mc]
    masksG, masksB = mk[:, 1], mk[:, 2]
    # g_flColorBrightness in CS2's paint vmat. Every style is linear in c0..c3, so
    # scaling all four here is the same as scaling the paint - and, unlike raising the
    # exposure, it leaves the UNPAINTED body alone, which is the whole point of it.
    _cb = kit.get('color_brightness', 1.0)
    c0, c1, c2, c3 = (s2l(np.array(c) / 255.0) * _cb for c in kit['col'])
    # Two different spaces, and they are easy to conflate.
    #   wear_remap_min/max bound the item FLOAT a kit can be generated in.
    #   wear_default is already the SHADER's wear amount, so it bypasses the remap.
    # Six of the 44 kits carrying all three fields put their default outside their own float
    # range - Fade's is 0.20 against a range of 0.00-0.08 - which only makes sense that way.
    lo, hi = kit['wear_remap']
    if wear is None:
        w = float(kit['wear_default'])
    elif WEAR_REMAP_MODE == 'remap':
        # the item's float, renormalised across the kit's range, so a kit that only exists
        # FN-to-FT still reaches full visual wear inside that band
        w = 0.0 if hi <= lo else min(max((wear - lo) / (hi - lo), 0.0), 1.0)
    else:
        w = lo + (hi - lo) * wear

    flG = grg[:, 0] * grg[:, 1] * grg[:, 2]
    cGr = 1.0 + (grg - 1.0) * (np.power(1 - cavity, 4) * 0.25 + 0.75 * w)[:, None]
    style = kit['style']
    # Style 10 is CS2's own; CS:GO's shader has no branch for it. All four kits that use it
    # are bespoke case-hardened variants shipping their own paint-by-number mask, which is
    # exactly what gunsmith consumes, so render them as gunsmith and say so.
    if style == 10:
        style = 9

    # ---- paint coverage -------------------------------------------------------------
    # flPaintBlend in the fxc. It starts as the AO map's alpha - how much BASE shows
    # through - and every style but the patina adds wear to it before the styles diverge.
    if style == 8:
        pb = aoS[:, 3]
    else:
        pb = (aoS[:, 3] + wearT * cavity) * (w * 6.0 + 1.0)
    pat_a = pat[:, 3]
    if style in (2, 5, 7, 9):
        # "Paint patterns and durability": the pattern's ALPHA decides where the finish is
        # cut through. Only the hydrographic pair reads masks.g/.b as an uncuttable area.
        cuttable = (1.0 - np.clip(masksG + masksB, 0, 1)) if style in (2, 5) else 1.0
        pb = pb + smoothstep(0.5, 0.6, pat_a) * smoothstep(1.0, 0.9, pat_a)
        if style == 5:
            # rescaled to read as an exponent in 0-255; style 5 alone skips the multiply
            pat_a = np.clip(pat_a * 2.0, 0, 1)
        else:
            pb = pb * np.maximum(1.0 - cuttable, smoothstep(0.0, 0.5, pat_a))
            if style == 9:
                pat_a = pat_a + (np.clip(pat_a * 2.0, 0, 1) - pat_a) * masksR
    if style not in (8, 9):
        pb = smoothstep(0.58, 0.68, pb)
    elif style == 9:
        _sm = smoothstep(0.58, 0.68, pb)
        pb = _sm + (pb - _sm) * masksR
    # chipped edges of anodized dye - computed from the SMOOTHSTEPPED blend, not before it
    edges = smoothstep(0.0, 0.01, pb) if style in (4, 5, 6) else None

    # ---- the paint itself -----------------------------------------------------------
    if style in (8, 9):                                       # patina / gunsmith
        patina = smoothstep(0.1, 0.2, wearT * ao * cavity * cavity * w)
        oil = smoothstep(0.0, 0.15, np.clip(cavity * ao - w * 0.1, 0, 1) - flG + 0.08)
        cOil = c1 + (c3 - c1) * math.sqrt(w)
        cPat = c1 + (c2 - c1) * w
        cP = (cOil + (cPat - cOil) * oil[:, None]) * pat[:, :3]
        lum = pat[:, :3] @ np.array([0.3, 0.59, 0.11])
        cP = cP + (c0[None, :] * lum[:, None] - cP) * patina[:, None]
        if style == 8:
            blend_out = 1.0 - masksR
        else:
            # Gunsmith is the patina and the artwork side by side, chosen by masks.r: the
            # metal parts get Case Hardened's math, the rest is a painted texture.
            cP = pat[:, :3] + (cP - pat[:, :3]) * masksR[:, None]
            blend_out = pb * (1.0 - masksR)
    elif style in (3, 6):                                     # spray / airbrushed
        # The pattern is projected through OBJECT space, not UV: three planar projections
        # on the coordinate pairs (y,z), (x,z) and (y,x), blended by how far the surface
        # normal leans toward each axis. The game reads position from a baked `_pos` map
        # because it composites in UV space with no geometry to hand; we rasterise the mesh,
        # so the real interpolated positions are already available and the map is not needed.
        Pp = objp[m]
        Pn = objn[m]
        lo3, hi3 = Pp.min(axis=0), Pp.max(axis=0)
        span3 = float(np.max(hi3 - lo3)) or 1.0
        # Where the object-space origin sits and what the unit is. The game reads position
        # from a baked map whose encoding we cannot open (VRF exports it as OpenEXR), so
        # this is fitted against Valve's own icons rather than derived - see
        # pipeline/allskins/fit_spray.py.
        if SPRAY_ORIGIN == 'min':
            Pn3 = (Pp - lo3) / span3
        elif SPRAY_ORIGIN == 'centre':
            Pn3 = (Pp - (lo3 + hi3) / 2.0) / span3
        else:                                    # 'model' - the model's own origin
            Pn3 = Pp / span3
        Pn3 = Pn3 * SPRAY_UNIT + SPRAY_SHIFT
        Aspr, tspr = spray_transform(v, kit, quant)
        proj = lambda a, b: sample(tex(kit['pattern']),
                                   *( (np.stack([a, b], 1) @ Aspr.T + tspr).T ),
                                   clamp=_clamp)[:, :3]
        fvX = proj(Pn3[:, 1], Pn3[:, 2])
        fvY = proj(Pn3[:, 0], Pn3[:, 2])
        fvZ = proj(Pn3[:, 1], Pn3[:, 0])
        py, pz = kit.get('spray_blend', (7.0, 7.0))
        yb = np.power(np.abs(Pn[:, 1]), py)[:, None]
        zb = np.power(np.abs(Pn[:, 2]), pz)[:, None]
        pmask = fvX + (fvY - fvX) * yb
        pmask = pmask + (fvZ - pmask) * zb
        cP = c0[None, :] + (c1 - c0)[None, :] * pmask[:, 0:1]
        cP = cP + (c2[None, :] - cP) * pmask[:, 1:2]
        cP = cP + (c3[None, :] - cP) * pmask[:, 2:3]
        if style == 6:
            cP = cP + (c2[None, :] - cP) * masksG[:, None]
            cP = cP + (c3[None, :] - cP) * masksB[:, None]
    elif style == 7:                                          # custom painted
        # The "pattern" is the finished artwork, laid straight onto the composite UVs.
        cP = pat[:, :3].copy()
        blend_out = pb
    elif style == 1:                                          # solid
        cP = c0[None, :] + (c1 - c0)[None, :] * masksR[:, None]
        cP = cP + (c2[None, :] - cP) * masksG[:, None]
        cP = cP + (c3[None, :] - cP) * masksB[:, None]
        blend_out = pb
    elif style == 4:                                          # anodized, single colour
        cP = np.repeat(c0[None, :], len(pb), axis=0)
    else:                                                     # 2 hydrographic, 5 anodized multi
        # cPaint = lerp(lerp(lerp(c0,c1,pat.r), c2, pat.g), c3, pat.b)
        cP = c0[None, :] + (c1 - c0)[None, :] * pat[:, 0:1]
        cP = cP + (c2[None, :] - cP) * pat[:, 1:2]
        cP = cP + (c3[None, :] - cP) * pat[:, 2:3]
        cP = cP + (c2[None, :] - cP) * masksG[:, None]
        cP = cP + (c3[None, :] - cP) * masksB[:, None]
        if style == 2:
            blend_out = pb

    if style in (4, 5, 6):
        # anodized dye chips off down to a near-black base coat, and only inside masks.r
        cP = cP + (0.05 - cP) * edges[:, None]
        cGr = cGr + (1.0 - cGr) * edges[:, None]
        blend_out = np.clip(1.0 + pb - masksR, 0, 1)
    elif style == 3:
        blend_out = pb

    cP = cP * cGr
    # Modulation. The styles that paint a picture (1, 2, 3, 7) get a quarter of the
    # strength the metallic ones do, and gunsmith slides between the two by masks.r
    # because it is both at once.
    _lum = 1 - smoothstep(0.08, 0.15, cP @ np.array([0.3, 0.59, 0.11]))
    if style in (1, 2, 3, 7):
        modLum, modMul = _lum * 0.03, np.full(len(cP), 0.5)
    elif style == 9:
        modLum = _lum * (0.03 + (0.005 - 0.03) * masksR)
        modMul = 0.5 + 1.5 * masksR
    else:
        modLum, modMul = _lum * 0.005, np.full(len(cP), 2.0)
    cP = np.clip(cP + modu[:, None] * (cP + modLum[:, None]) * modMul[:, None], 0, 1) * ao[:, None]
    albedo = cP + (cBase - cP) * blend_out[:, None]

    if debug == 'pattern':
        albedo = (patRaw[:, :3] * masksR[:, None]
                  + l2s(cBase) * (1 - masksR)[:, None]) * (0.35 + 0.65 * ao)[:, None]
    elif debug == 'patmask':
        albedo = np.stack([patRaw[:, 1]] * 3, 1) * masksR[:, None]
    elif debug == 'base':
        albedo = cBase
    elif debug == 'mask':
        albedo = np.stack([masksR] * 3, 1)
    elif debug == 'cavity':
        albedo = np.stack([cavity] * 3, 1)
    elif debug == 'wearmap':
        albedo = np.stack([wearT] * 3, 1)
    elif debug == 'blend':
        # red where the finish has been removed and bare surface shows through
        albedo = np.stack([blend_out, 1.0 - blend_out, np.zeros_like(blend_out)], 1)

    col = albedo
    if debug is None:
        # The finish's visible brightness comes mostly from the albedo-tinted specular:
        # specularLighting *= lerp(phongBoost, phongAlbedoBoost * cOut.rgb, cPaintExp.g)
        # A map preset overrides the key direction and tints the two terms; with no preset
        # these are white and the fixed rig, so every fitted profile is unaffected.
        L = np.array(_L.get('sun_dir') or [0.3, 0.7, -0.65], dtype=float)
        L /= np.linalg.norm(L)
        sun_rgb = np.array(_L.get('sun_rgb') or [1.0, 1.0, 1.0], dtype=float)
        amb_rgb = np.array(_L.get('amb_rgb') or [1.0, 1.0, 1.0], dtype=float)
        V = np.array([0.0, 0.0, -1.0])
        Hv = L + V; Hv /= np.linalg.norm(Hv)
        N = nb[m]
        ndl = np.clip(N @ L, 0, 1)
        ndh = np.clip(N @ Hv, 0, 1)
        ndv = np.clip(np.abs(N @ V), 0, 1)
        fres = np.power(1.0 - ndv, 2.0) * 0.8 + 0.2
        boost = kit.get('phongboost', 50)          # $phongalbedoboost, used raw
        # cPaintExp.r = lerp(kit exponent, cExp.r, paintBlend)
        # cPaintExp.g = lerp(1, cExp.g, paintBlend)      (paintBlend = 1 where unpainted)
        kexp = kit.get('phongexp', 25)
        if cexp is not None:
            if wp.get('pbr'):
                # CS2 is PBR: .r is ROUGHNESS, the inverse of a phong exponent.
                e_tex = np.clip((1.0 - cexp[:, 0]) ** 2 * 220.0 + 4.0, 1.0, 255.0)
            else:
                e_tex = cexp[:, 0] * 255.0
            t_tex = cexp[:, 1]
            expo = kexp + (e_tex - kexp) * blend_out
            tint = 1.0 + (t_tex - 1.0) * blend_out
        else:
            expo = np.full(len(albedo), float(kexp))
            tint = 1.0 - blend_out
        spec = np.power(ndh[:, None], np.clip(expo, 1.0, 255.0)[:, None])[:, 0]
        # $phongalbedoboost is a PAINT KIT property, so it scales the painted surface only.
        #
        # On CS:GO assets the bare surface comes out white-ish anyway, because cExp.g there
        # is $phongalbedotint and those values are small (0.03-0.34). CS2 puts METALNESS in
        # that channel, and metalness is large - 0.77 on the Flip Knife, 0.81 on the AK - so
        # routing it through the same lerp multiplied the bare metal's highlight by up to
        # 38x its albedo and the knife rendered as a light source. The Flip was worst simply
        # because its map is the most metallic of the eight; nothing about Slaughter caused
        # it. So for PBR assets the bare surface takes the metalness lerp between a
        # dielectric white and its own albedo, with no kit boost anywhere near it.
        # The albedo-tinted, boosted highlight is an ANODIZED/METALLIC thing, not a
        # universal one. The fxc guards it:
        #     #if ( PREVIEWPHONGALBEDOTINT || PAINTSTYLE == 4|5|6|8|9 )
        #         specularLighting *= lerp( phongBoost, phongAlbedoBoost * cOut.rgb, ... )
        #     #else
        #         specularLighting *= phongBoost
        # Applying it everywhere multiplied a painted picture's highlight by fifty times
        # its own albedo, which washed every style 1, 2, 3 and 7 skin out to pale grey -
        # AK-47 Redline came out white with red edges. That is 807 of the 1366 kits.
        anodized = style in (4, 5, 6, 8, 9)
        paint_spec = albedo * boost if anodized else np.full_like(albedo, bare_boost)
        if wp.get('pbr'):
            bare_spec = (1 - t_tex)[:, None] * bare_boost + t_tex[:, None] * albedo
            specCol = paint_spec * (1 - blend_out)[:, None] + bare_spec * blend_out[:, None]
        else:
            specCol = (1 - tint)[:, None] * bare_boost + tint[:, None] * paint_spec
        specCol = np.clip(specCol, 0, 50)
        specMask = ao * (1 - 0.5 * w)
        # The weapon VMTs set $PREVIEWENVMAP 1: besides the point-light lobe there is a
        # broad environment reflection. For a boost-80 finish like Case Hardened that is
        # where most of the visible brightness lives, and it is proportional to albedo, so
        # it lifts the paint without flattening the pattern. On bare metal and polymer it
        # is instead a white lift of strength `bare_env`: guns need that (their unpainted
        # body is most of the weapon and the CS:GO diffuse for it is very dark), knives do
        # not, or their handles wash out.
        #
        # Which surface is which comes from the paint mask, not from `tint`. On CS:GO
        # assets the two agree closely, because tint there is a small $phongalbedotint. On
        # CS2 assets tint is metalness and does not agree at all - it put the paint's
        # boosted reflection onto bare metal, the same misrouting as the specular above.
        paint_frac = (1 - blend_out) if wp.get('pbr') else tint
        paint_env = albedo * boost if anodized else np.full_like(albedo, bare_env)
        envCol = paint_frac[:, None] * paint_env + (1 - paint_frac)[:, None] * bare_env
        env = (kenv * fres * specMask)[:, None] * envCol
        # A key light plus a flat ambient leaves geometry facing away from the key far
        # darker than any real rig; a weak fill from the opposite side lifts exactly those
        # areas (most of a gun's body) without washing out flat blades already facing the key.
        L2 = np.array([-0.55, -0.25, -0.5]); L2 /= np.linalg.norm(L2)
        ndl2 = np.clip(N @ L2, 0, 1)
        col = albedo * (amb * amb_rgb[None, :]
                        + kd * ndl[:, None] * sun_rgb[None, :]
                        + kfill * ndl2[:, None] * amb_rgb[None, :]) \
            + (ks * spec * fres * specMask)[:, None] * specCol + env
    H2, W2 = m.shape
    out = np.zeros((H2, W2, 3)); out[:] = np.array(bg) / 255.0
    v = np.clip(col * gain, 0, 1)
    out[m] = l2s(v) if debug is None else v       # SRGBWrite (debug modes stay as-is)
    img = (out * 255).astype(np.uint8)
    if ss > 1:
        img = np.asarray(Image.fromarray(img).resize((W2 // ss, H2 // ss), Image.LANCZOS))
    return Image.fromarray(img)
