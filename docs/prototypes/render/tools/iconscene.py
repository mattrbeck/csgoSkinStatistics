#!/usr/bin/env python3
"""The scene CS2 draws its inventory icons in, read from the game's own map.

    python -I iconscene.py <extract>/iconscene/maps/ui/icon_generation_basic <render dir>

The staging file (items/inventory_image_data.vdata -> iconrig.json) places a camera and four
lights per weapon. Those four lights are entities of maps/ui/icon_generation_basic, and the
map holds what the staging file leaves out:

  cubemaps/env_cubemap_array      what a surface mirrors. Source2Viewer unwraps it to a
                                  1024x512 lat-long HDR picture; this writes it as eight
                                  256x128 layers, each blurred for one roughness (0, 1/7 ..
                                  1) with the GGX lobe, into iconenv.png.
  lightmaps/env_light_probe_volume_atlas
                                  the ambient light: six 40^3 blocks, one per axis direction,
                                  the three plus ones first (+x +y +z -x -y -z: in that order
                                  the light leans as the map's own cube does, here and in the
                                  other maps, tools/mapscene.py), nearly even through the volume.
                                  The weapon shader takes it as three vec4s dotted with
                                  (N, 1); that is what this writes.
  lighting/postprocessing/ui/icon_generation_basic.vpost
                                  the tone curve. Its numbers make the curve a straight
                                  line: output = linear / 1.648926, nothing else.

iconenv.png is opaque so a browser hands its bytes back untouched: the top half holds each
texel's colour over its largest channel's power of two, the bottom half that power (+128).

Directions: the map is z-up; the lat-long picture's top row is +z and its column u looks
along (cos 2*pi*u, -sin 2*pi*u). That was fixed from the map's floor slab, whose four
corners show in the picture where that mapping puts them (the other handedness would
mirror the lettering on the walls).
"""
import glob
import json
import os
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from exr import read  # noqa: E402

LAYERS, W, H = 8, 256, 128
LUM = np.array([0.2125, 0.7154, 0.0721])   # the weights the weapon shader uses
WHITE = 1.648926                           # CToneMappingLayer.m_flWhitePoint


def sphere(w, h):
    u = (np.arange(w) + 0.5) / w
    th = (np.arange(h) + 0.5) / h * np.pi
    ph = -2 * np.pi * u
    st, ct = np.sin(th)[:, None], np.cos(th)[:, None]
    d = np.stack([st * np.cos(ph)[None], st * np.sin(ph)[None], ct * np.ones((1, w))], -1)
    dw = (st * (np.pi / h) * (2 * np.pi / w)) * np.ones((1, w))
    return d.reshape(-1, 3), dw.reshape(-1)


def rgb_of(path):
    img, names = read(path)
    return img[..., [names.index(c) for c in 'RGB']].astype(np.float64)


def shrink(img, f):
    """Box-average by f, weighting each source row by the solid angle of its texels."""
    h, w = img.shape[:2]
    st = np.sin((np.arange(h) + 0.5) / h * np.pi)[:, None, None]
    a = (img * st).reshape(h // f, f, w // f, f, 3).sum(axis=(1, 3))
    return a / (st * np.ones((1, w, 1))).reshape(h // f, f, w // f, f, 1).sum(axis=(1, 3))


def prefilter(src, rough):
    """Radiance through the GGX lobe of one roughness, seen along the mirror direction
    (N = V = R): weight D(n.h) * n.l over the hemisphere."""
    if rough <= 0:
        return src
    od, _ = sphere(W, H)
    sd, sw = sphere(W, H)
    flat = src.reshape(-1, 3)
    a2 = (rough * rough) ** 2
    out = np.zeros((W * H, 3))
    S = sd.T.astype(np.float64)
    for i in range(0, W * H, 2048):
        c = od[i:i + 2048] @ S
        x2 = (1 + c) * 0.5
        wgt = a2 / (x2 * (a2 - 1) + 1) ** 2 * np.clip(c, 0, None) * sw
        out[i:i + 2048] = (wgt @ flat) / wgt.sum(axis=1, keepdims=True)
    return out.reshape(H, W, 3)


def main(scene, out):
    cube = rgb_of(os.path.join(scene, 'cubemaps', 'env_cubemap_array.exr'))
    assert cube.shape == (512, 1024, 3), cube.shape
    src = shrink(cube, 4)
    layers = [prefilter(src, i / (LAYERS - 1)) for i in range(LAYERS)]
    stack = np.concatenate(layers, 0)
    e = np.ceil(np.log2(np.maximum(stack.max(axis=2), 1e-6)))
    man = np.clip(np.rint(stack / 2.0 ** e[..., None] * 255), 0, 255).astype(np.uint8)
    exp = np.repeat(np.clip(e + 128, 0, 255).astype(np.uint8)[..., None], 3, 2)
    Image.fromarray(np.concatenate([man, exp], 0)).save(os.path.join(out, 'iconenv.png'), optimize=True)

    # what the game divides the reflection by: the cube's own light on a face, to first order
    d, dw = sphere(1024, 512)
    lum = (cube.reshape(-1, 3) @ LUM) * dw
    norm = list((d * lum[:, None]).sum(0) / (2 * np.pi)) + [lum.sum() / (4 * np.pi)]

    z = sorted(glob.glob(os.path.join(scene, 'lightmaps', 'env_light_probe_volume_atlas_z*.exr')))
    assert len(z) == 240, len(z)
    vol = np.stack([rgb_of(f) for f in z]).reshape(6, 40, 40, 40, 3)
    c6 = vol[:, 19:21, 19:21, 19:21].mean(axis=(1, 2, 3))          # the probes about the origin
    amb = [[(c6[i, k] - c6[i + 3, k]) / 2 for i in range(3)] + [c6[:, k].mean()] for k in range(3)]

    r5 = lambda v: [round(float(x), 5) for x in v]
    doc = dict(
        source='maps/ui/icon_generation_basic',
        env=dict(file='iconenv.png', width=W, height=H, layers=LAYERS, norm=r5(norm), max=round(float(stack.max()), 3)),
        ambient=[r5(a) for a in amb],
        ambientCube=[r5(c) for c in c6],
        white=WHITE,
    )
    with open(os.path.join(out, 'iconscene.json'), 'w') as f:
        json.dump(doc, f, indent=1)
    print(json.dumps(doc))
    for i, l in enumerate(layers):
        print('layer', i, 'rough %.3f' % (i / (LAYERS - 1)), 'mean', np.round(l.mean(axis=(0, 1)), 4), 'max', round(float(l.max()), 3))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
