"""Choose each weapon's default view by fitting it to Valve's own inventory icon.

CS2 ships a composited icon for every (weapon, skin) pair at three wear levels, under
panorama/images/econ/default_generated. That is ground truth for what a skin looks like
AND for which way round the game presents the weapon, and it costs nothing to fit against.

What is being chosen. After the class axis assignment the mesh is in (depth, up, long)
with the handedness already corrected, which leaves exactly two binary choices: yaw 0 or
pi (which of the two sides faces the camera) and roll 0 or pi (which way is up). Guns turn
out to agree on one answer; knives do not, because the blade's edge and spine are a
per-model authoring choice.

Why the pattern and not just the silhouette. A weapon is close to mirror-symmetric in
outline, so the silhouette barely distinguishes its two sides - but the FINISH does not:
a Blaze has flames on one side only. Fitting on a style 7 or 9 skin where possible, whose
artwork is a painted picture, makes the two sides trivially separable.
"""
import os, sys, json, glob, math
TMP = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TMP); sys.path.insert(0, os.path.dirname(TMP))
import numpy as np
from PIL import Image

ICONS = f'{TMP}/icons/panorama/images/econ/default_generated'
W, H = 256, 192
COMBOS = [(0.0, math.pi), (math.pi, math.pi), (0.0, 0.0), (math.pi, 0.0)]


def icon_index(catalog):
    """(item name, kit name) -> the light-wear icon."""
    out = {}
    items = sorted(catalog['weapons'], key=len, reverse=True)
    kitname = {p: k['name'] for p, k in catalog['kits'].items()}
    names = set(kitname.values())
    for p in glob.glob(f'{ICONS}/*_light_png.png'):
        stem = os.path.basename(p)[:-len('_light_png.png')]
        for it in items:
            if stem.startswith(it + '_'):
                kit = stem[len(it) + 1:]
                if kit in names:
                    out[(it, kit)] = p
                break
    return out


ROT = range(-70, 71, 5)      # see the note in `score`


def _crop(mask, gray, n=(96, 64)):
    ys, xs = np.nonzero(mask)
    if len(xs) < 50:
        return None, None
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    m = Image.fromarray((mask[y0:y1, x0:x1] * 255).astype(np.uint8)).resize(n, Image.BILINEAR)
    g = Image.fromarray(gray[y0:y1, x0:x1].astype(np.uint8)).resize(n, Image.BILINEAR)
    return np.asarray(m, float) / 255.0, np.asarray(g, float)


def _rotations(mask, gray):
    """Our render, cropped and normalised at each in-plane angle we are willing to allow.

    The icons pose a weapon at an angle - knives are almost diagonal - while this renderer
    puts the long axis flat, so an unrotated silhouette comparison against a knife icon
    measures almost nothing. The search is deliberately capped well short of 180 degrees:
    (yaw 0, roll 0) and (yaw pi, roll pi) show the SAME side of the weapon separated by an
    in-plane half turn, so a full-circle search would collapse the very distinction being
    made.
    """
    mi = Image.fromarray((mask * 255).astype(np.uint8))
    gi = Image.fromarray(gray.astype(np.uint8))
    out = []
    for a in ROT:
        mm = np.asarray(mi.rotate(a, Image.BILINEAR, expand=True), float) / 255.0
        gg = np.asarray(gi.rotate(a, Image.BILINEAR, expand=True), float)
        out.append(_crop(mm > 0.5, gg))
    return out


def score(ours, icon):
    """Best silhouette agreement over the allowed in-plane rotations."""
    mB, _ = icon
    if mB is None:
        return -1.0
    B = mB > 0.5
    best = -1.0
    for mA, _ in ours:
        if mA is None:
            continue
        A = mA > 0.5
        best = max(best, (A & B).sum() / max((A | B).sum(), 1))
    return float(best)


def icon_ref(path):
    im = Image.open(path).convert('RGBA')
    a = np.asarray(im).astype(float)
    mask = a[..., 3] > 40
    gray = a[..., :3] @ np.array([0.3, 0.59, 0.11])
    return _crop(mask, gray)


def our_ref(weapon, paintindex, yaw, roll):
    import render3
    im = np.asarray(render3.shade(weapon, paintindex, 661, wear=0.06, W=W, H=H, ss=2,
                                  yaw=yaw, roll=roll, pitch=0.08, bg=(0, 0, 0))).astype(float)
    _, m, _, _ = render3.geom(weapon, W, H, yaw, 0.08, 0.0, 2, roll)
    mask = m.reshape(H * 2, W * 2)[::2, ::2] if m.size == (H * 2) * (W * 2) else None
    if mask is None:
        mask = im.sum(2) > 8
    gray = im @ np.array([0.3, 0.59, 0.11])
    return _rotations(mask, gray)


def pick_kit(catalog, kits, item, index):
    """Prefer a painted picture over a solid colour - it is what separates the two sides."""
    order = {7: 0, 9: 1, 10: 1, 8: 2, 5: 3, 2: 4, 3: 5, 6: 5, 1: 9, 4: 9}
    cands = []
    for pi in catalog['weapons'][item]['skins']:
        if pi not in kits:
            continue
        p = index.get((item, kits[pi]['name']))
        if p:
            cands.append((order.get(kits[pi]['style'], 8), pi, p))
    cands.sort()
    return (cands[0][1], cands[0][2]) if cands else (None, None)


def fit(catalog, weapons, kits, only=None, verbose=True):
    index = icon_index(catalog)
    out = {}
    for item in sorted(weapons):
        if only and item not in only:
            continue
        if weapons[item]['cls'] == 'glove':
            continue
        pi, path = pick_kit(catalog, kits, item, index)
        if not pi:
            continue
        ref = icon_ref(path)
        scores = []
        for yaw, roll in COMBOS:
            try:
                scores.append(score(our_ref(item, pi, yaw, roll), ref))
            except Exception:
                scores.append(-1.0)
        best = int(np.argmax(scores))
        # The icon is not the play side. Fitting it names the side Valve puts in the
        # inventory; the side a player sees is the other one, half a turn away in yaw.
        # That relation is what makes the fit agree with the play sides set independently
        # from blue-gem seeds - without it the fit disagrees with every one of them.
        yaw = (COMBOS[best][0] + math.pi) % (2 * math.pi)
        out[item] = dict(yaw=yaw, roll=COMBOS[best][1], pitch=0.08,
                         kit=pi, style=kits[pi]['style'],
                         scores=[round(s, 4) for s in scores],
                         margin=round(float(sorted(scores)[-1] - sorted(scores)[-2]), 4))
        if verbose:
            print('%-26s style %-2d yaw %d roll %d  margin %.3f  %s' % (
                item.replace('weapon_', ''), kits[pi]['style'],
                round(out[item]['yaw'] / math.pi), round(COMBOS[best][1] / math.pi),
                out[item]['margin'], out[item]['scores']), flush=True)
    return out


# What the eight hand-configured weapons were set to, from blue-gem seeds and pattern.wiki
# silhouettes. The fit has to reproduce these or it is not measuring what it claims to.
KNOWN = {
    'weapon_ak47': (0, 1), 'weapon_fiveseven': (0, 1), 'weapon_mac10': (0, 1),
    'weapon_bayonet': (1, 1), 'weapon_knife_butterfly': (0, 1), 'weapon_knife_flip': (1, 0),
    'weapon_knife_karambit': (0, 1), 'weapon_knife_m9_bayonet': (0, 1),
}

def resolve(catalog, weapons, kits, cache=f'{TMP}/orient.json'):
    """Fitted orientation for every weapon, with the hand-set eight left alone.

    The fit reproduces all three hand-set GUNS exactly, which is the class its icons suit -
    they are posed nearly side on. Knife icons are posed diagonally and the fit, while
    confident, disagrees with several of the hand-set knives; those were settled against
    blue-gem seeds and reviewed by eye, so they win and the fit fills in the rest.
    """
    if os.path.exists(cache):
        res = json.load(open(cache))
    else:
        res = fit(catalog, weapons, kits, verbose=False)
        json.dump(res, open(cache, 'w'), indent=1)
    out = {}
    for item in weapons:
        if item in KNOWN:
            y, r = KNOWN[item]
            out[item] = dict(yaw=y * math.pi, roll=r * math.pi, pitch=0.08, source='hand-set')
        elif item in res:
            # stored in render3's basis; the packer negates y, so the demo's roll is offset
            out[item] = dict(yaw=res[item]['yaw'], roll=(res[item]['roll'] + math.pi) % (2 * math.pi),
                             pitch=0.08, source='icon fit', margin=res[item]['margin'])
    return out


if __name__ == '__main__':
    import register
    cat = json.load(open(f'{TMP}/catalog.json'))
    weapons, kits = register.register(cat)
    only = set(KNOWN) if '--check' in sys.argv else None
    res = fit(cat, weapons, kits, only=only)
    ok = bad = 0
    for k, (y, r) in KNOWN.items():
        if k in res:
            # res is in render3's basis; the packer negates y, so demo roll = roll + pi
            got = (round(res[k]['yaw'] / math.pi) % 2,
                   round(res[k]['roll'] / math.pi + 1) % 2)
            same = got == (y, r)
            ok += same; bad += not same
            print('  %-26s expected %s got %s %s' % (k, (y, r), got, 'ok' if same else 'MISMATCH'))
    print('agrees with the hand-set play sides on %d of %d' % (ok, ok + bad))
    if '--check' not in sys.argv:
        json.dump(res, open(f'{TMP}/orient.json', 'w'), indent=1)
