#!/usr/bin/env python3
"""The StatTrak counter for the pack: where it sits on each weapon, and the counter itself.

    python -I tools/stattrak.py [weapon ...]        # writes <pack>/stattrak/

A StatTrak gun carries a small module with a six-digit display; a StatTrak knife has the
count scratched into its blade. Neither is in a weapon's own mesh. The game keeps them as two
shared models (weapons/models/shared/stattrak) and hangs one on the weapon's `stattrak`
attachment - `stattrak_legacy` for the legacy body of a gun - which is in the compiled model
but not in the glTF Source2Viewer exports. So the models are dumped once more as text:

    Source2Viewer-CLI -i pak01_dir.vpk --vpk_filepath <model>.vmdl_c -b DATA,MDAT

and the attachment (a bone, an offset and a turn on it) is carried into the frame the pack's
meshes are in: glTF axes and metres, in the `inventory_icon` pose (tools/iconpose.py), and
again in the earlier pose where a weapon has one (tools/oldpose.py).

The digits are not six textures. The display is six quads whose UVs all show the first cell
of a 16-cell strip, and csgo_weapon's vertex shader (F_STATTRAK) slides each along it by the
digit it should show - read from the compiled shader:

    cell = (value / 10^(5 - k) != 0 or k == 5 ? 1 : 0) + (value / 10^(5 - k)) % 10

Cell 0 is the unlit digit, so leading zeros stay dark. A quad says which digit it is by the
whole part of its U (1 to 6) and that it is one at all by a negative V. Here each display
vertex carries its digit number instead, with its UV put back inside the first cell, and the
renderer does the sliding (SkinRenderer._stDigits).

Written:
    stattrak.json   mounts: {weapon: {body: 3x4, body + '.old': 3x4}}, the mesh's layout, the materials
    mesh.bin        float32 positions, normals, UVs; u8 digit numbers (255: not a digit); u16 indices
    *.png           the module's colour, roughness/metalness and occlusion; the two digit strips
"""
import json, os, re, subprocess, sys
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
RENDER = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(RENDER, '..', 'pipeline'))
import gltf as gltflib  # noqa: E402
sys.path.insert(0, HERE)
import iconpose  # noqa: E402

EXTRACT = iconpose.EXTRACT
DEPOT = os.path.dirname(EXTRACT)
CLI = os.path.join(DEPOT, 'bin', 'vrf', 'Source2Viewer-CLI')
VPK = os.path.join(DEPOT, 'depot', 'game', 'csgo', 'pak01_dir.vpk')
DUMPS = os.path.join(EXTRACT, 'vmdl_dump')
SHARED = os.path.join(EXTRACT, 'game', 'weapons', 'models', 'shared', 'stattrak')
PACK = os.path.realpath(os.path.join(RENDER, '..', 'pack'))
OUT = os.path.join(PACK, 'stattrak')
INCH = 0.0254
# Source (x forward, y left, z up) -> the glTF export's axes (x left, y up, z forward)
AXES = np.array([[0, 1, 0], [0, 0, 1], [1, 0, 0]], np.float64)
STRIP = 8     # the digit strips are the top eighth of their 512 x 512 atlases


def dump(model):
    """The model's DATA and MDAT blocks as text, kept beside the other extracts."""
    os.makedirs(DUMPS, exist_ok=True)
    out = os.path.join(DUMPS, os.path.basename(model).replace('.vmdl', '.txt'))
    if not os.path.exists(out) or os.path.getsize(out) < 100:
        r = subprocess.run([CLI, '-i', VPK, '--vpk_filepath', model + '_c', '-b', 'DATA,MDAT'], capture_output=True, text=True, check=True)
        open(out, 'w').write(r.stdout)
    return open(out).read()


def array(text, name, start=0):
    """The bracketed value that follows `name =` at or after `start`."""
    at = text.index(name + ' =', start)
    i = text.index('[', at)
    depth, j = 0, i
    while True:
        c = text[j]
        depth += c == '['; depth -= c == ']'
        j += 1
        if depth == 0:
            break
    return json.loads(re.sub(r',(\s*\])', r'\1', text[i:j]))


def trs(t, q):
    x, y, z, w = q
    m = np.eye(4)
    m[:3, :3] = [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                 [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                 [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]
    m[:3, 3] = t
    return m


def bind_pose(text):
    """{bone: its 4x4 in the model's frame (Source inches)}, from the model's skeleton."""
    at = text.index('m_modelSkeleton')
    names, parent = array(text, 'm_boneName', at), array(text, 'm_nParent', at)
    pos, rot = array(text, 'm_bonePosParent', at), array(text, 'm_boneRotParent', at)
    world = {}
    for i, n in enumerate(names):            # parents come first
        m = trs(pos[i], rot[i])
        world[n] = world[names[parent[i]]] @ m if parent[i] >= 0 else m
    return world


def attachment(text, key):
    """(bone, 4x4 on that bone) of a mesh attachment, or None."""
    at = text.find('key = "%s"' % key)
    if at < 0:
        return None
    names = array(text, 'm_influenceNames', at)
    return names[0], trs(array(text, 'm_vInfluenceOffsets', at)[0], array(text, 'm_vInfluenceRotations', at)[0])


def to_gltf(m):
    """A transform in Source inches as the same transform in the export's axes and metres."""
    out = np.eye(4)
    out[:3, :3] = AXES @ m[:3, :3] @ AXES.T
    out[:3, 3] = AXES @ m[:3, 3] * INCH
    return out


def mounts(key, model, old):
    text = dump(model)
    bind = bind_pose(text)
    pose = iconpose.skin_matrices(iconpose.model_gltf(model)) or {}
    out = {}
    for body, name in (('hd', 'stattrak'), ('legacy', 'stattrak_legacy')):
        a = attachment(text, name) or (attachment(text, 'stattrak') if body == 'legacy' else None)
        if a is None:
            continue
        bone, local = a
        m = pose.get(bone, np.eye(4)) @ to_gltf(bind[bone] @ local)
        out[body] = m
        if old:                              # the earlier pose moves each pistol of a pair rigidly on top of this one
            g = next(g for g in old['groups'] if (g['suffix'] == '_l') == bone.endswith('_l'))
            out[body + '.old'] = np.array(g['matrix']) @ m
    return {b: [round(float(x), 6) for x in m[:3].reshape(-1)] for b, m in out.items()}


def prims(path):
    g = json.load(open(path))
    bufs = gltflib._buffers(g, os.path.dirname(path))
    for mesh in g['meshes']:
        for p in mesh['primitives']:
            at = p['attributes']
            yield (g['materials'][p['material']]['name'], gltflib.accessor(g, bufs, at['POSITION']).astype(np.float64),
                   gltflib.accessor(g, bufs, at['NORMAL']).astype(np.float64), gltflib.accessor(g, bufs, at['TEXCOORD_0']).astype(np.float64),
                   gltflib.accessor(g, bufs, p['indices']).astype(np.int64))


def counter():
    """The three things drawn - module, its display, a knife's digits - as one mesh."""
    P, N, U, D, I, parts, off = [], [], [], [], [], {}, 0
    for path in ('stattrak_module.gltf', 'stattrak_module_knife.gltf'):
        for mat, p, n, u, idx in prims(os.path.join(SHARED, path)):
            name = {'stattrak_module': 'body', 'stattrak_module_display': 'lcd', 'stattrak_module_display_knife': 'knife'}[mat]
            dig = np.full(len(p), 255, np.int64)
            if name != 'body':
                assert (u[:, 1] < 0).all(), 'a display vertex that is not a digit'
                dig = np.floor(u[:, 0]).astype(np.int64) - 1
                u = np.stack([u[:, 0] - dig * 0.0625 - (dig + 1), (u[:, 1] + 1) * STRIP], 1)   # inside the first cell of the cropped strip
                assert dig.min() == 0 and dig.max() == 5 and u.min() > -0.005 and u[:, 0].max() < 0.0625 and u[:, 1].max() < 1   # a knife's quads start a texel early
            parts[name] = [len(np.concatenate(I)) if I else 0, int(idx.size)]
            P.append(p); N.append(n); U.append(u); D.append(dig); I.append(idx.reshape(-1) + off)
            off += len(p)
    P, N, U, D, I = (np.concatenate(x) for x in (P, N, U, D, I))
    raw = P.astype('<f4').tobytes() + N.astype('<f4').tobytes() + U.astype('<f4').tobytes() + D.astype(np.uint8).tobytes()
    raw += b'\0' * (-len(raw) % 2) + I.astype('<u2').tobytes()
    return raw, dict(nv=len(P), ni=len(I), parts=parts)


def textures():
    """The module's own maps at the size it is ever seen at, and the two digit strips."""
    rgb = lambda n: Image.open(os.path.join(SHARED, n)).convert('RGB')
    side = 256
    rgb('stattrak_module_color_tga_a44d35b2.png').resize((side, side), Image.BOX).save(os.path.join(OUT, 'st.color.png'))
    # roughness in red, metalness in green: what the weapons' own `exponent` maps hold
    rough = Image.open(os.path.join(SHARED, 'materials', 'stattrak_module_rough_tga_9f02384d_Roughness.png')).convert('L')
    metal = Image.open(os.path.join(SHARED, 'materials', 'stattrak_module_rough_tga_9f02384d_Metalness.png')).convert('L')
    Image.merge('RGB', [rough, metal, Image.new('L', rough.size, 0)]).resize((side, side), Image.BOX).save(os.path.join(OUT, 'st.rm.png'))
    Image.open(os.path.join(SHARED, 'materials', 'stattrak_module_ao_tga_abf699bb_AmbientOcclusion.png')).convert('L').resize((side, side), Image.BOX).save(os.path.join(OUT, 'st.ao.png'))
    top = lambda n: Image.open(os.path.join(SHARED, n)).crop((0, 0, 512, 512 // STRIP))
    top('stattrak_digit_atlas_psd_bf07cc9c.png').convert('RGB').save(os.path.join(OUT, 'st.lcd.png'), optimize=True)
    top('stattrak_digit_atlas_knife_color_psd_966841ca.png').convert('RGBA').save(os.path.join(OUT, 'st.knife.png'), optimize=True)
    top('stattrak_digit_atlas_knife_normal_psd_d84e91d2.png').convert('RGB').save(os.path.join(OUT, 'st.knifen.png'), optimize=True)


def main():
    only = set(sys.argv[1:])
    cat = json.load(open(os.path.join(PACK, 'catalog2.json')))
    cams = json.load(open(os.path.join(RENDER, 'iconcams.json')))
    olds = json.load(open(os.path.join(RENDER, 'iconpose_old.json'))) if os.path.exists(os.path.join(RENDER, 'iconpose_old.json')) else {}
    os.makedirs(OUT, exist_ok=True)
    prev = json.load(open(os.path.join(OUT, 'stattrak.json')))['mounts'] if only and os.path.exists(os.path.join(OUT, 'stattrak.json')) else {}
    out = dict(prev)
    for key, w in sorted(cat['weapons'].items()):
        if w['cls'] == 'glove' or not w.get('bodies') or (only and key not in only):
            continue
        m = mounts(key, cams[key]['model'], olds.get(key))
        m = {b: v for b, v in m.items() if b.split('.')[0] in w['bodies']}
        if not m:
            print('  %-28s no stattrak attachment' % key)
            continue
        out[key] = m
        for b, v in m.items():
            a = np.array(v).reshape(3, 4)
            lo, hi = np.array(w['bodies'][b.split('.')[0]]['pmin']), np.array(w['bodies'][b.split('.')[0]]['pmax'])
            print('  %-28s %-10s at %s in, facing %s; body spans %s to %s' % (key, b, np.round(a[:, 3] / INCH, 2), np.round(a[:, 0], 2), np.round(lo / INCH, 1), np.round(hi / INCH, 1)))
    raw, layout = counter()
    open(os.path.join(OUT, 'mesh.bin'), 'wb').write(raw)
    textures()
    # csgo_weapon's own values for the three materials. The display gives off its colour times
    # its mask (0.9) times 2^g_flSelfIllumBrightness (1.2): g_vSelfIllumTintScaled's expression.
    mats = dict(lcd=dict(rough=0.156863, metal=0.0, emit=round(0.9 * 2 ** 1.2, 4)), knife=dict(rough=0.501961, metal=1.0, alphaRef=0.667))
    json.dump(dict(mounts=out, mesh=layout, materials=mats, tex=dict(color='st.color.png', rm='st.rm.png', ao='st.ao.png', lcd='st.lcd.png', knife='st.knife.png', knifen='st.knifen.png')),
              open(os.path.join(OUT, 'stattrak.json'), 'w'), indent=1)
    print('%d weapons mounted; mesh %d vertices, %d indices, %d bytes' % (len(out), layout['nv'], layout['ni'], len(raw)))


if __name__ == '__main__':
    main()
