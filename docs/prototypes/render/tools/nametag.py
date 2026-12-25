#!/usr/bin/env python3
"""The name tag for the pack: the plate a renamed weapon wears, and where it sits on each one.

    python -I tools/nametag.py [weapon ...]        # writes <pack>/nametag/

A weapon given a name wears a small black plate with the name on it. The game keeps one shared
model for it (weapons/models/shared/nametag/nametag_module) and hangs it on the weapon's `nametag`
attachment - `nametag_legacy` for the legacy body of a gun. Every gun and every knife has one; the
counter's code (tools/stattrak.py) carries it into the frame the pack's meshes are in.

The name is not on the model. The game's recipe for the plate (nametag_default.vcompmat) copies the
plate's own colour picture and writes the name over it, in a texture 512 across: at 0.04, 0.038 of
its width and height, in grey 241, in Arial Narrow. The renderer does the same on a canvas
(nametag.js). The recipe names no size; what is used there is a guess, and says so.

Written:
    nametag.json    mounts: {weapon: {body: 3x4, body + '.old': 3x4}}, left: the bodies of a pair
                    of pistols whose plate rides on the left one, the mesh's layout, the recipe's text rule
    mesh.bin        float32 positions, normals, UVs; u16 indices
    nt.color.png    the plate's colour, the part of it that is used
    nt.rm.png       roughness in red, metalness in green
"""
import glob, json, os, re, sys
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import stattrak as S  # noqa: E402

SHARED = os.path.join(S.EXTRACT, 'game', 'weapons', 'models', 'shared', 'nametag')
OUT = os.path.join(S.PACK, 'nametag')
SIDE, USED = 512, 336      # the picture's size, and the rows of it the plate's UVs reach


def mounts(model, old):
    """{body: 3x4}, and the bodies whose plate is on the left one of a pair."""
    text = S.dump(model); bind = S.bind_pose(text); pose = S.iconpose.skin_matrices(S.iconpose.model_gltf(model)) or {}; out, left = {}, []
    for body, name in (('hd', 'nametag'), ('legacy', 'nametag_legacy')):
        a = S.attachment(text, name) or (S.attachment(text, 'nametag') if body == 'legacy' else None)
        if a is None: continue
        bone, local = a
        m = pose.get(bone, np.eye(4)) @ S.to_gltf(bind[bone] @ local); out[body] = m
        if bone.endswith('_l'): left.append(body)
        if old:
            g = next(g for g in old['groups'] if (g['suffix'] == '_l') == bone.endswith('_l')); out[body + '.old'] = np.array(g['matrix']) @ m
    return {b: [round(float(x), 6) for x in m[:3].reshape(-1)] for b, m in out.items()}, left


def text_rule():
    """Where and how the game's recipe writes the name."""
    t = open(glob.glob(os.path.join(SHARED, '*.vcompmat'))[0]).read()
    nums = lambda k: [float(x) for x in re.search(k + r' = \[([^\]]+)\]', t)[1].split(',')]
    return dict(at=nums('m_vecDrawText_Position'), color=[int(x) for x in nums('m_colDrawText_Color')], font=re.search(r'm_strDrawText_Font = "([^"]+)"', t)[1], res=int(re.search(r'm_nResolution = (\d+)', t)[1]))


def main():
    only = set(sys.argv[1:]); cat = json.load(open(os.path.join(S.PACK, 'catalog2.json'))); cams = json.load(open(os.path.join(S.RENDER, 'iconcams.json')))
    op = os.path.join(S.RENDER, 'iconpose_old.json'); olds = json.load(open(op)) if os.path.exists(op) else {}
    os.makedirs(OUT, exist_ok=True); jp = os.path.join(OUT, 'nametag.json'); prev = json.load(open(jp)) if only and os.path.exists(jp) else {}
    out, left, none = dict(prev.get('mounts', {})), dict(prev.get('left', {})), []
    for key, w in sorted(cat['weapons'].items()):
        if w['cls'] == 'glove' or not w.get('bodies') or (only and key not in only): continue
        m, lf = mounts(cams[key]['model'], olds.get(key)); m = {b: v for b, v in m.items() if b.split('.')[0] in w['bodies']}
        if not m: none.append(key); continue
        out[key] = m; lf = [b for b in lf if b in w['bodies']]
        if lf: left[key] = lf
        for b, v in m.items():
            a = np.array(v).reshape(3, 4); print('  %-28s %-10s at %s in' % (key, b, np.round(a[:, 3] / S.INCH, 2)))
    (mat, p, n, u, idx), = S.prims(os.path.join(SHARED, 'nametag_module.gltf'))
    u = u % 1.0 if u.max() > 1.5 else u.copy(); u[:, 1] *= SIDE / USED
    raw = p.astype('<f4').tobytes() + n.astype('<f4').tobytes() + u.astype('<f4').tobytes() + idx.reshape(-1).astype('<u2').tobytes()
    open(os.path.join(OUT, 'mesh.bin'), 'wb').write(raw)
    M = os.path.join(SHARED, 'materials'); rm = [Image.open(glob.glob(os.path.join(M, 'nametag_rough_*_%s.png' % k))[0]).convert('L') for k in ('Roughness', 'Metalness')]
    Image.open(glob.glob(os.path.join(M, 'nametag_color_*_Color.png'))[0]).convert('RGB').crop((0, 0, SIDE, USED)).save(os.path.join(OUT, 'nt.color.png'), optimize=True)
    Image.merge('RGB', rm + [Image.new('L', rm[0].size, 0)]).crop((0, 0, SIDE, USED)).resize((SIDE // 2, USED // 2), Image.BOX).save(os.path.join(OUT, 'nt.rm.png'), optimize=True)
    json.dump(dict(mounts=out, left=left, mesh=dict(nv=len(p), ni=int(idx.size)), text=text_rule(), tex=dict(color='nt.color.png', rm='nt.rm.png')), open(jp, 'w'), indent=1)
    print('%d weapons mounted, without: %s; mesh %d vertices, %d indices, %d bytes; u to %.3f, v to %.3f; left %s; text %s' % (len(out), none, len(p), idx.size, len(raw), u[:, 0].max(), u[:, 1].max(), left, text_rule()))


if __name__ == '__main__':
    main()
