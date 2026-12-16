#!/usr/bin/env python3
"""Recover the Dual Berettas' earlier icon pose from the icons drawn with it.

    python -I tools/oldpose.py            # fits, prints the overlap, writes iconpose_old.json

The game's current `inventory_icon` pose crosses the two pistols symmetrically, and the two
newest finishes' icons match it to 99%. Every older icon was drawn before that pose changed:
one pistol leans further across the other. The game files no longer hold that pose, so it is
fitted: each pistol is given a rigid move on top of the current pose (three turns, three
shifts), scored by silhouette overlap against an old icon under the staging file's own camera.

Written as, per weapon, which bones move together and the 4x4 (glTF frame, metres) applied
after the current pose. tools/build_pack2.py bakes a second mesh from it.
"""
import json, math, os, sys
import numpy as np
from PIL import Image, ImageDraw
from scipy.optimize import minimize

HERE = os.path.dirname(os.path.abspath(__file__))
RENDER = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(RENDER, '..', 'pipeline'))
import gltf as gltflib  # noqa: E402
import iconpose  # noqa: E402

EXTRACT = iconpose.EXTRACT
INCH = 0.0254
W, H = 512, 384
WEAPON, MODEL = 'weapon_elite', 'weapons/models/elite/weapon_pist_elite.vmdl'
# (body, the old icon scored against): one finish on each body
REFS = [('legacy', '2_43'), ('hd', '2_112')]


def basis(pitch, yaw, roll):
    sp, cp = math.sin(math.radians(pitch)), math.cos(math.radians(pitch))
    sy, cy = math.sin(math.radians(yaw)), math.cos(math.radians(yaw))
    sr, cr = math.sin(math.radians(roll)), math.cos(math.radians(roll))
    return (np.array([cp * cy, cp * sy, -sp]), np.array([sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, sr * cp]),
            np.array([cr * sp * cy + sr * sy, cr * sp * sy - sr * cy, cr * cp]))


class Stage:
    """The staging file's camera for one item, as skinrender.js stageView reads it."""
    def __init__(self, rig):
        c = rig['camera']
        self.fwd, left, self.up = basis(*c['angle'])
        self.right = -left
        self.target = np.array(c['target']) + np.array(c['nudge'])
        self.eye = self.target - self.fwd * c['distance']
        tv = math.tan(math.radians(c['fovV']) / 2)
        th = math.tan(math.radians(c['fovH']) / 2) / (W / H) if c.get('fovH') else tv
        self.ty = max(tv, th)
        self.tx = self.ty * W / H
        self.item = np.array(rig['item']['position'])

    def world(self, p):
        """glTF metres (x lateral, y up, z forward) -> the scene, in inches."""
        return np.stack([p[:, 2], p[:, 0], p[:, 1]], 1) / INCH + self.item

    def pixels(self, world):
        d = world - self.eye
        z = d @ self.fwd
        return np.stack([(d @ self.right / (z * self.tx) * 0.5 + 0.5) * W, (0.5 - d @ self.up / (z * self.ty) * 0.5) * H], 1)


def mask(px, tri):
    im = Image.new('L', (W, H), 0)
    dr = ImageDraw.Draw(im)
    for a, b, c in px[tri].reshape(-1, 6).reshape(-1, 3, 2).tolist():
        dr.polygon([tuple(a), tuple(b), tuple(c)], fill=255)
    return np.asarray(im) > 0


def load_body(body, pose):
    path = os.path.join(EXTRACT, 'game', MODEL.replace('.vmdl', '.gltf'))
    g = json.load(open(path))
    bufs = gltflib._buffers(g, os.path.dirname(path))
    names = [g['nodes'][j].get('name') for j in g['skins'][0]['joints']]
    mats = np.stack([pose[k] for k in names])
    P, T, G, off = [], [], [], 0
    for mesh in g['meshes']:
        if not (mesh.get('name') or '').endswith('body_' + body):
            continue
        for prim in mesh['primitives']:
            at = prim['attributes']
            p = gltflib.accessor(g, bufs, at['POSITION']).astype(np.float64)
            j = gltflib.accessor(g, bufs, at['JOINTS_0']).astype(np.int64)
            raw = gltflib.accessor(g, bufs, at['WEIGHTS_0'])
            w = raw.astype(np.float64) / (np.iinfo(raw.dtype).max if raw.dtype.kind in 'ui' else 1.0)
            w /= np.maximum(w.sum(1, keepdims=True), 1e-9)
            b = np.einsum('vk,vkij->vij', w, mats[j])
            P.append(np.einsum('vij,vj->vi', b[:, :3, :3], p) + b[:, :3, 3])
            dom = j[np.arange(len(j)), w.argmax(1)]
            G.append(np.array([names[d].endswith('_l') for d in dom]))
            T.append(gltflib.accessor(g, bufs, prim['indices']).reshape(-1, 3).astype(np.int64) + off)
            off += len(p)
    return np.concatenate(P), np.concatenate(T), np.concatenate(G)


def rigid(x, centre):
    """A 4x4 in the glTF frame: turn by the rotation vector x[:3] (degrees) about `centre`, then shift by x[3:] (inches)."""
    r = np.radians(np.asarray(x[:3], float))
    a = np.linalg.norm(r)
    k = r / a if a > 1e-12 else np.array([1.0, 0, 0])
    K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    Rm = np.eye(3) + math.sin(a) * K + (1 - math.cos(a)) * K @ K
    m = np.eye(4)
    m[:3, :3] = Rm
    m[:3, 3] = centre - Rm @ centre + np.asarray(x[3:], float) * INCH
    return m


def main():
    rig = json.load(open(os.path.join(RENDER, 'iconrig.json')))[WEAPON]
    st = Stage(rig)
    pose = iconpose.skin_matrices(iconpose.model_gltf(MODEL))
    bodies = {}
    for body, ref in REFS:
        P, T, G = load_body(body, pose)
        icon = np.asarray(Image.open(os.path.join(RENDER, 'data', 'ref', ref + '.png')).convert('RGBA').resize((W, H), Image.LANCZOS))[:, :, 3] > 127
        left = G[T].all(1)
        bodies[body] = dict(P=P, tl=T[left], tr=T[~left], G=G, icon=icon, cl=P[G].mean(0), cr=P[~G].mean(0))

    def score(x, which=('legacy', 'hd')):
        tot = 0.0
        for body in which:
            b = bodies[body]
            P = b['P'].copy()
            ml, mr = rigid(x[:6], b['cl']), rigid(x[6:], b['cr'])
            P[b['G']] = P[b['G']] @ ml[:3, :3].T + ml[:3, 3]
            P[~b['G']] = P[~b['G']] @ mr[:3, :3].T + mr[:3, 3]
            px = st.pixels(st.world(P))
            m = mask(px, b['tl']) | mask(px, b['tr'])
            tot += (m & b['icon']).sum() / max((m | b['icon']).sum(), 1)
        return tot / len(which)

    x = np.zeros(12)
    print('current pose against the old icons: %.4f (legacy %.4f, hd %.4f)' % (score(x), score(x, ('legacy',)), score(x, ('hd',))))
    # one pistol at a time on the lighter body, then both together on both bodies
    for rnd, (lo, hi) in enumerate(((0, 6), (6, 12), (0, 12))):
        f = lambda v: -score(np.concatenate([x[:lo], v, x[hi:]]), ('legacy',) if rnd < 2 else ('legacy', 'hd'))
        r = minimize(f, x[lo:hi], method='Powell', options=dict(xtol=0.02, ftol=1e-5, maxfev=900 if rnd < 2 else 1500,
                     direc=np.diag(([4.0] * 3 + [0.4] * 3) * ((hi - lo) // 6))))
        x[lo:hi] = r.x
        print('round %d: %.4f after %d renders;' % (rnd, -r.fun, r.nfev), np.round(x, 3).tolist(), flush=True)
    print('fitted pose against the old icons: %.4f (legacy %.4f, hd %.4f)' % (score(x), score(x, ('legacy',)), score(x, ('hd',))))
    b = bodies['hd']
    out = {WEAPON: dict(
        note='the pose the icons were drawn with before the current inventory_icon animation; fitted by tools/oldpose.py',
        overlap=round(score(x), 4), x=[round(float(v), 4) for v in x],
        groups=[dict(suffix='_l', matrix=rigid(x[:6], b['cl']).tolist()), dict(suffix='', matrix=rigid(x[6:], b['cr']).tolist())])}
    json.dump(out, open(os.path.join(RENDER, 'iconpose_old.json'), 'w'), indent=1)


if __name__ == '__main__':
    main()
