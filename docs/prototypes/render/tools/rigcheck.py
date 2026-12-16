#!/usr/bin/env python3
"""Does CS2's icon staging (iconrig.json) reproduce Valve's icon outlines?

    python tools/rigcheck.py [weapon ...]

Projects the pack's mesh through the camera iconrig.json gives for the weapon and compares the
outline with the icon's alpha. No fitting by default: the point is to find the convention under
which the game's own numbers land on the icon. `--free` lets distance, field of view and an
image-plane shift go, to show what the icon wants where the numbers do not.
"""
import json, os, sys, zlib
import numpy as np
from PIL import Image, ImageDraw
from scipy.optimize import minimize

HERE = os.path.dirname(os.path.abspath(__file__))
RENDER = os.path.dirname(HERE)
PACK = os.path.join(RENDER, '..', 'pack')
W, H = 256, 192
INCH = 0.0254


def load_mesh(cat, key):
    """Vertices in the model's own Source frame (x forward, y left, z up), inches."""
    meta = cat['weapons'][key]['meta']
    raw = np.frombuffer(zlib.decompress(open(os.path.join(PACK, 'mesh', key + '.bin'), 'rb').read()), '<u2')
    nv, nt = meta['nv'], meta['nt']
    pq = raw[:nv * 3].reshape(nv, 3).astype(np.float64) / 65535
    p = np.array(meta['pmin']) + (np.array(meta['pmax']) - np.array(meta['pmin'])) * pq
    tris = raw[nv * 5:nv * 5 + nt * 3].reshape(nt, 3).astype(np.int64)
    om = np.array(meta['obj']['mat']).reshape(3, 3).T if 'obj' in meta else np.eye(3)   # column-major
    obj = p @ om.T
    return np.stack([obj[:, 2], obj[:, 0], obj[:, 1]], axis=1) / INCH, tris


def angle_vectors(pitch, yaw, roll):
    """Source's AngleVectors: forward, right, up."""
    p, y, r = np.radians([pitch, yaw, roll])
    sp, cp, sy, cy, sr, cr = np.sin(p), np.cos(p), np.sin(y), np.cos(y), np.sin(r), np.cos(r)
    fwd = np.array([cp * cy, cp * sy, -sp])
    right = np.array([-sr * sp * cy + cr * sy, -sr * sp * sy - cr * cy, -sr * cp])
    up = np.array([cr * sp * cy + sr * sy, cr * sp * sy - sr * cy, cr * cp])
    return fwd, right, up


def angle_matrix(pitch, yaw, roll):
    """Source's AngleMatrix: rotates a model-space vector into the world."""
    fwd, right, up = angle_vectors(pitch, yaw, roll)
    return np.stack([fwd, -right, up], axis=1)


def project(verts, rig, conv, free=None):
    cam, item = rig['camera'], rig['item']
    world = verts @ angle_matrix(*item['angle']).T + np.array(item['position'])
    fwd, right, up = angle_vectors(*cam['angle'])
    target = np.array(cam['target'], float)
    nudge = np.array(cam['nudge'], float)
    dist, fov = cam['distance'], cam['fovV']
    if free is not None:
        dist, fov = dist * np.exp(free[0]), fov * np.exp(free[1])
    if conv.get('nudge') == 'world':
        target = target + nudge
    elif conv.get('nudge') == 'view':        # forward, right, up
        target = target + fwd * nudge[0] + right * nudge[1] + up * nudge[2]
    elif conv.get('nudge') == 'view2':       # right, forward, up
        target = target + right * nudge[0] + fwd * nudge[1] + up * nudge[2]
    eye = target - fwd * dist * conv.get('side', 1)
    look = fwd * conv.get('side', 1)
    r_, u_ = (right, up) if conv.get('side', 1) == 1 else (-right, up)
    d = world - eye
    z = d @ look
    t = np.tan(np.radians(fov) / 2)
    if conv.get('fov') == 'h':
        tx, ty = t, t * H / W
    else:
        ty, tx = t, t * W / H
    x = (d @ r_) / z / tx
    y = (d @ u_) / z / ty
    if free is not None:
        x, y = x + free[2], y + free[3]
    return np.stack([(x * 0.5 + 0.5) * W, (0.5 - y * 0.5) * H], axis=1), z


def silhouette(xy, tris):
    im = Image.new('L', (W, H), 0)
    dr = ImageDraw.Draw(im)
    pts = xy[tris]
    for t in pts:
        dr.polygon([tuple(t[0]), tuple(t[1]), tuple(t[2])], fill=255)
    return np.asarray(im) > 127


def iou(a, b):
    u = (a | b).sum()
    return (a & b).sum() / u if u else 0.0


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    free = '--free' in sys.argv
    cat = json.load(open(os.path.join(PACK, 'catalog.json')))
    rigs = json.load(open(os.path.join(RENDER, 'iconrig.json')))
    per = json.load(open(os.path.join(RENDER, 'data', 'items.json')))['perWeapon']
    keys = args or ['weapon_ak47', 'weapon_awp', 'weapon_deagle', 'weapon_glock', 'weapon_fiveseven', 'weapon_knife_karambit', 'weapon_knife_m9_bayonet']
    convs = {f'{n}/{s}/{f}': dict(nudge=n, side=s, fov=f)
             for n in ('none', 'world', 'view', 'view2') for s in (1, -1) for f in ('v', 'h')}
    for key in keys:
        verts, tris = load_mesh(cat, key)
        ref = Image.open(os.path.join(RENDER, 'data', 'ref', f"{cat['weapons'][key]['defindex']}_{per[key]}.png")).convert('RGBA').resize((W, H))
        ref = np.asarray(ref.getchannel('A')) > 127
        rig = rigs[key]
        rows = []
        for name, conv in convs.items():
            xy, z = project(verts, rig, conv)
            s = iou(silhouette(xy, tris), ref) if (z > 0).all() else 0.0
            rows.append((s, name))
        rows.sort(reverse=True)
        print(key, 'ref', per[key], ' '.join('%s %.3f' % (n, s) for s, n in rows[:4]))
        if free:
            for s0, name in rows[:2]:
                conv = convs[name]
                f = lambda v: -iou(silhouette(project(verts, rig, conv, v)[0], tris), ref)
                best = min((minimize(f, x0, method='Nelder-Mead', options=dict(xatol=1e-3, fatol=1e-4, maxiter=400))
                            for x0 in ([0, 0, 0, 0], [0.5, 0, 0, 0], [0, 0.5, 0, 0])), key=lambda r: r.fun)
                v = best.x
                print('   %-16s free: iou %.3f  distance x%.3f  fov x%.3f  shift %.3f %.3f' % (name, -best.fun, np.exp(v[0]), np.exp(v[1]), v[2], v[3]))


if __name__ == '__main__':
    main()
