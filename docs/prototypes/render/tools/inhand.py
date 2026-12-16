#!/usr/bin/env python3
"""How the game holds each weapon in first person: the item page's in-hand view.

    python -I tools/inhand.py [weapon ...] [--peek <dir>]

The inventory icon shows a weapon side-on. In play it is seen from behind and above, at the
end of an arm, and a knife is held in its own grip (a Karambit blade-down, ring up). This
reads that orientation from the game instead of guessing it.

Where it comes from. Each weapon has a first-person animation graph
(animation/graphs/viewmodel/viewmodel_gun.vnmgraph+ak47, ..._knife.vnmgraph+m9,
viewmodel_knife_karambit, ...) whose resource list names its idle clip
(animation/anims/viewmodel/knife/knife_karambit/idle1_karambit.vnmclip). A clip poses the
first-person skeleton (animation/skeletons/characters/viewmodel.vnmskel: two arms and a `wpn`
bone) and, as a secondary animation, the weapon's own bones, which hang off `wpn`. The
skeleton's origin is the eye, looking down +x with z up. Source2Viewer-CLI decodes a clip
to glTF:

    Source2Viewer-CLI -i pak01_dir.vpk -o extract/vm_idle -d --vpk_filepath <clip>_c \
        --gltf_export_format gltf

So a weapon's body bone in the eye's frame is  wpn x (the weapon's own chain), first frame.
The pack's mesh is already in the icon pose (tools/iconpose.py), so the rigid move from the
packed mesh to the hand is that bone's in-hand skin matrix times the inverse of its icon one.
Parts the icon pose sets apart (an opened Butterfly Knife) stay as the icon has them: this is
one turn of the whole item, taken from the bone most of it hangs on.

Three kinds of item are not one rigid thing in the hand, and get more than a turn:

  The Dual Berettas and the Shadow Daggers. Their icons cross a pair that the two hands hold
  apart. Each model has a bone per hand (weapon_r, weapon_l) and the idle clip poses both, so
  each half gets its own placement: `groups`, the right hand's then the left's.

  Gloves. The icon lays the pair across each other, one showing its back and one its palm (the
  model's own `icon_pose`). In play they are on the hands. A glove model is skinned to the same
  arm bones the first-person clips pose, so its vertices are skinned again to the idle clip of
  the default knife - right hand closed round the grip, left hand open beside it - and the
  result is stored per vertex: `groups` for where each hand is, and a second set of positions
  and normals for the shape of the hand there (fingers curled, cuff turned with the wrist).
  The clips do not pose the forearm's twist bones (the game drives them: the model's
  CTiltTwistConstraint list, read here); the same rule is applied, so a cuff follows its wrist.

The game then shifts the weapon by the player's viewmodel offsets; this uses the default
preset (viewmodel_offset_x 1, _y 1, _z -1: an inch right, forward and down).

What is written, per weapon and body, into <pack>/inhand.json: `hand`, a 3 x 3 rotation
(columns, nine numbers) from the packed mesh's frame to the frame of a camera that stands at
the eye and looks at the middle of the weapon with the game's up: x right, y up, z toward the
viewer. The page turns the item to that; it keeps its own lens and distance, so the picture
has the game's orientation but not its wide first-person perspective (an eye 20 inches from a
rifle that is 35 long cannot be framed as a product shot). `at` is where the middle of the
weapon stands from the eye, in inches forward, left and up, for the record.

A pair or a glove has `groups` instead: for each hand `r` (the same kind of rotation), `t`
(where that half's packed origin lands in the camera's frame, in the mesh's units, the middle
of the whole pair at zero), `lo`, `hi` (that half's box in the packed frame) and `pts` (the
held half's outermost vertices in the camera's frame, for fitting the pair in a picture: the
ones furthest out in each of 26 directions). `half` is half the
pair's width and height as that camera sees it, `file` a file of <pack> that says
which half each vertex belongs to (a byte each, in the packed order) and, where `shape` is
given, the positions and normals of the held shape after it (16 bits a number, positions over
the box `shape` gives; in the packed frame, so that `r` and `t` place them like the icon's).
`st` is the half the StatTrak counter is on, `old` the groups for the body's earlier icon pose.
"""
import json, os, re, subprocess, sys, zlib
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
RENDER = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import iconpose
import build_pack2 as bp
import build_gloves
import stattrak

EXTRACT = iconpose.EXTRACT
DEPOT = os.path.dirname(EXTRACT)
CLI = os.path.join(DEPOT, 'bin', 'vrf', 'Source2Viewer-CLI')
VPK = os.path.join(DEPOT, 'depot', 'game', 'csgo', 'pak01_dir.vpk')
GRAPHS = os.path.join(EXTRACT, 'vm_graph')
CLIPS = os.path.join(EXTRACT, 'vm_idle')
PACK = os.path.realpath(os.path.join(RENDER, '..', 'pack'))
INCH = 0.0254
AXES = np.array([[0, 1, 0], [0, 0, 1], [1, 0, 0]], np.float64)    # Source (forward, left, up) -> the export's (x, y, z)
C4 = np.eye(4); C4[:3, :3] = AXES
OFFSET = np.array([1.0, -1.0, -1.0])     # the default viewmodel offsets, as forward, left, up inches

# weapon -> its first-person graph (a variation of the shared gun or knife graph, or its own)
GRAPH = {
    'weapon_ak47': 'gun+ak47', 'weapon_aug': 'gun+aug', 'weapon_awp': 'gun+awp', 'weapon_bizon': 'gun+bizon', 'weapon_deagle': 'gun+deagle',
    'weapon_famas': 'gun+famas', 'weapon_fiveseven': 'gun+five_seven', 'weapon_g3sg1': 'gun+g3sg1', 'weapon_galilar': 'gun+galil',
    'weapon_glock': 'gun+glock', 'weapon_hkp2000': 'gun+hkp2000', 'weapon_m249': 'gun+m249', 'weapon_m4a1_silencer': 'gun+m4a1s',
    'weapon_m4a1': 'gun+m4a4', 'weapon_mac10': 'gun+mac10', 'weapon_mag7': 'gun+mag7', 'weapon_mp5sd': 'gun+mp5sd', 'weapon_mp7': 'gun+mp7',
    'weapon_mp9': 'gun+mp9', 'weapon_negev': 'gun+negev', 'weapon_nova': 'gun+nova', 'weapon_p250': 'gun+p250', 'weapon_p90': 'gun+p90',
    'weapon_sawedoff': 'gun+sawedoff', 'weapon_scar20': 'gun+scar20', 'weapon_sg556': 'gun+sg556', 'weapon_ssg08': 'gun+ssg08',
    'weapon_taser': 'gun+taser', 'weapon_tec9': 'gun+tec9', 'weapon_ump45': 'gun+ump45', 'weapon_usp_silencer': 'gun+usp', 'weapon_xm1014': 'gun+xm1014',
    'weapon_cz75a': 'gun_cz75', 'weapon_revolver': 'gun_revolver',
    'weapon_bayonet': 'knife+bayonet', 'weapon_knife_survival_bowie': 'knife+bowie', 'weapon_knife_canis': 'knife+canis', 'weapon_knife_cord': 'knife+cord',
    'weapon_knife_css': 'knife+css', 'weapon_knife_falchion': 'knife+falchion', 'weapon_knife_flip': 'knife+flip', 'weapon_knife_gut': 'knife+gut',
    'weapon_knife_kukri': 'knife+kukri', 'weapon_knife_m9_bayonet': 'knife+m9', 'weapon_knife_gypsy_jackknife': 'knife+navajo',
    'weapon_knife_outdoor': 'knife+outdoor', 'weapon_knife_skeleton': 'knife+skeleton',
    'weapon_knife_stiletto': 'knife+stiletto', 'weapon_knife_tactical': 'knife+tactical', 'weapon_knife_ursus': 'knife+ursus',
    'weapon_knife_butterfly': 'knife_butterfly', 'weapon_knife_karambit': 'knife_karambit', 'weapon_knife_widowmaker': 'knife_talon',
}
LEGACY = {'weapon_ssg08': 'gun+ssg08_legacy'}    # a legacy body with a graph of its own
PAIRS = {'weapon_elite': 'gun_elites', 'weapon_knife_push': 'knife+push'}     # one in each hand: each half is placed on its own
GLOVE_POSE = 'knife+default_ct'       # gloves are shown as the hands stand with the default knife drawn


def run(args):
    return subprocess.run([CLI, '-i', VPK] + args, capture_output=True, text=True).stdout


def idle_clip(graph):
    """The idle clip a graph names: the plain one, not a slide-back, empty or transition clip."""
    name = 'viewmodel_' + (graph.replace('+', '.vnmgraph+') if '+' in graph else graph) + '.vnmgraph_c'
    path = os.path.join(GRAPHS, name + '.txt')
    if not os.path.exists(path):
        os.makedirs(GRAPHS, exist_ok=True)
        open(path, 'w').write(run(['--vpk_filepath', 'animation/graphs/viewmodel/' + name, '-b', 'RERL']))
    clips = set()
    for line in open(path):
        for word in line.split():
            if word.startswith('animation/anims/viewmodel/') and word.endswith('.vnmclip') and '/idle' in word:
                clips.add(word)
    plain = sorted(c for c in clips if not any(s in c for s in ('slide_back', 'empty', 'from_activity')))
    own = [c for c in plain if '/_default' not in c and 'rifle_m249' not in c or graph.endswith('m249')]
    return (own or plain)[0] if (own or plain) else None


def clip_gltf(clip):
    out = os.path.join(CLIPS, clip.replace('.vnmclip', '.gltf'))
    if not os.path.exists(out):
        os.makedirs(CLIPS, exist_ok=True)
        run(['-o', CLIPS, '-d', '--vpk_filepath', clip + '_c', '--gltf_export_format', 'gltf'])
    return out


def first_frame(path):
    """{node name: world 4x4} at the clip's first key, per scene root (the arms; the weapon)."""
    g = json.load(open(path))
    base = os.path.dirname(path)
    bufs = [open(os.path.join(base, b['uri']), 'rb').read() for b in g['buffers']]
    nodes = g['nodes']
    pose = {i: dict(t=n.get('translation', [0, 0, 0]), q=n.get('rotation', [0, 0, 0, 1]), s=n.get('scale', [1, 1, 1])) for i, n in enumerate(nodes)}
    for a in g.get('animations', []):
        for c in a['channels']:
            key = {'translation': 't', 'rotation': 'q', 'scale': 's'}.get(c['target']['path'])
            if key:
                pose[c['target']['node']][key] = iconpose._acc(g, bufs, a['samplers'][c['sampler']]['output'])[0].tolist()
    parent = {c: i for i, n in enumerate(nodes) for c in n.get('children', [])}

    def world(i):
        m = iconpose._trs(pose[i]['t'], pose[i]['q'], pose[i]['s'])
        return world(parent[i]) @ m if i in parent else m

    def root(i):
        return root(parent[i]) if i in parent else i
    out = {}
    for i, n in enumerate(nodes):
        out.setdefault(nodes[root(i)].get('name'), {})[n.get('name')] = world(i)
    return out


def model_bones(path):
    """A weapon model's inverse bind matrices by bone name, each bone's parent, its rest local,
    and the bone most of the mesh is weighted to."""
    g = json.load(open(path))
    base = os.path.dirname(path)
    bufs = [open(os.path.join(base, b['uri']), 'rb').read() for b in g['buffers']]
    nodes, skin = g['nodes'], g['skins'][0]
    ibm = iconpose._acc(g, bufs, skin['inverseBindMatrices']).reshape(-1, 4, 4).transpose(0, 2, 1)
    names = [nodes[j].get('name') for j in skin['joints']]
    weight = np.zeros(len(names))
    for m in g['meshes']:
        for p in m['primitives']:
            a = p['attributes']
            if 'JOINTS_0' in a:
                j, w = iconpose._acc(g, bufs, a['JOINTS_0']).astype(int), iconpose._acc(g, bufs, a['WEIGHTS_0'])
                np.add.at(weight, j.reshape(-1), w.reshape(-1))
    parent = {nodes[c].get('name'): n.get('name') for n in nodes for c in n.get('children', [])}
    rest = {n.get('name'): iconpose._trs(n.get('translation', [0, 0, 0]), n.get('rotation', [0, 0, 0, 1]), n.get('scale', [1, 1, 1])) for n in nodes}
    return dict(zip(names, ibm)), parent, rest, [names[i] for i in np.argsort(-weight)], weight / max(weight.sum(), 1e-9)


def hold(key, model, body, graph):
    clip = idle_clip(graph)
    frames = first_frame(clip_gltf(clip))
    arms = frames['viewmodel']
    held = [v for k, v in frames.items() if k != 'viewmodel' and 'empty_mesh' not in (k or '') and len(v) > 1]
    ibm, parent, rest, order, share = model_bones(iconpose.model_gltf(model))
    icon = iconpose.skin_matrices(iconpose.model_gltf(model)) or {}
    bone = order[0]

    def in_hand(b):
        """A bone of the weapon in the eye's frame: the clip's own pose of it if it has one, else its parent's and the model's rest."""
        for sec in held:
            if b in sec:
                return arms['wpn'] @ np.linalg.inv(C4) @ sec[b]
        if b not in parent or parent[b] not in rest:
            return None
        up = in_hand(parent[b])
        return None if up is None else up @ rest[b]
    w = in_hand(bone)
    if w is None:
        return None
    move = w @ ibm[bone] @ np.linalg.inv(icon.get(bone, np.eye(4)))     # packed mesh -> the eye's frame, in the export's axes and metres
    mid = (np.array(body['pmin']) + np.array(body['pmax'])) / 2
    at = AXES.T @ (move[:3, :3] @ mid + move[:3, 3]) / INCH + OFFSET       # forward, left, up from the eye
    d = AXES @ (at / np.linalg.norm(at))
    right = np.cross(d, [0, 1, 0]); right /= np.linalg.norm(right)
    up = np.cross(right, d)
    rot = move[:3, :3] / np.cbrt(np.linalg.det(move[:3, :3]))
    hand = np.array([right, up, -d]) @ rot
    return dict(hand=hand, at=at, clip=clip, bone=bone, share=share[list(ibm).index(bone)] if bone in ibm else 0, fwd=AXES.T @ (w @ ibm[bone])[:3, :3] @ AXES @ [1, 0, 0])


# ---- pairs and gloves: more than one rigid thing in the hand -----------------------------------

def clip_pose(graph):
    """(clip, the arms' bones, the held item's own skeletons) at a graph's idle: {bone: world 4x4}."""
    clip = idle_clip(graph)
    frames = first_frame(clip_gltf(clip))
    return clip, frames['viewmodel'], [v for k, v in frames.items() if k != 'viewmodel' and 'empty_mesh' not in (k or '') and len(v) > 1]


def packed(pack, body):
    """A packed body's positions and triangles, as build_pack2 wrote them."""
    raw = zlib.decompress(open(os.path.join(pack, body['mesh']), 'rb').read())
    nv, lo, hi = body['nv'], np.array(body['pmin']), np.array(body['pmax'])
    tri = np.frombuffer(raw, '<u4' if body.get('idx') == 32 else '<u2', body['nt'] * 3, nv * 22).astype(np.int64).reshape(-1, 3)
    return lo + (hi - lo) * np.frombuffer(raw, '<u2', nv * 3).reshape(-1, 3) / 65535, tri


def verts(g, bufs, prims):
    """Bind positions and normals, joints and weights of a list of primitives, each cut down to
    the vertices its triangles use and laid end to end: the order build_pack2 packs a body in."""
    out = dict(p=[], n=[], j=[], w=[])
    for prim in prims:
        at = prim['attributes']
        used = np.unique(bp.gltflib.accessor(g, bufs, prim['indices']))
        raw = bp.gltflib.accessor(g, bufs, at['WEIGHTS_0'])
        w = raw.astype(np.float64) / (np.iinfo(raw.dtype).max if raw.dtype.kind in 'ui' else 1.0)
        out['w'].append((w / np.maximum(w.sum(1, keepdims=True), 1e-9))[used])
        out['j'].append(bp.gltflib.accessor(g, bufs, at['JOINTS_0']).astype(np.int64)[used])
        out['p'].append(bp.gltflib.accessor(g, bufs, at['POSITION']).astype(np.float64)[used])
        out['n'].append(bp.gltflib.accessor(g, bufs, at['NORMAL']).astype(np.float64)[used])
    v = {k: np.concatenate(x) for k, x in out.items()}
    v['names'] = [g['nodes'][j].get('name') for j in g['skins'][0]['joints']]
    v['dom'] = [v['names'][k] for k in v['j'][np.arange(len(v['j'])), v['w'].argmax(1)]]
    return v


def weapon_verts(model, bname, recs):
    """A weapon body's vertices in the pack's order (build_pack2.read_body: painted parts first)."""
    path = os.path.join(bp.GAME, model.replace('.vmdl', '.gltf'))
    g = json.load(open(path))
    painted = {r['mat'] for r in recs if r['paint']}
    prims = []
    for mesh in g.get('meshes', []):
        if not (mesh.get('name') or '').endswith('body_' + bname):
            continue
        for prim in mesh['primitives']:
            at = prim['attributes']
            mat = g['materials'][prim['material']]['name'] if 'material' in prim else None
            if mat in bp.SKIP_MATERIALS or 'POSITION' not in at or 'TEXCOORD_0' not in at:
                continue
            prims.append((mat, prim))
    prims.sort(key=lambda q: q[0] not in painted)
    return verts(g, bp.gltflib._buffers(g, os.path.dirname(path)), [q for _, q in prims])


def glove_verts(mdir):
    """A glove pair's vertices in the pack's order (build_gloves.main: the world model's gloves, no bare hand)."""
    path = os.path.join(iconpose.ICON, 'agents/models/shared/arms', mdir, mdir + '.gltf')
    g = json.load(open(path))
    gm = json.load(open(os.path.join(iconpose.EXTRACT, 'game/agents/models/shared/arms', mdir, mdir + '.gltf')))
    names = [gm['materials'][q['material']]['name'] for m in gm['meshes'] if (m.get('name') or '').endswith('.worldmodel') for q in m['primitives']]
    prims, seen = [], 0
    for mesh in g['meshes']:
        if not (mesh.get('name') or '').endswith('.worldmodel'):
            continue
        for prim in mesh['primitives']:
            seen += 1
            if names[seen - 1].startswith('glove_'):
                prims.append(prim)
    return path, verts(g, bp.gltflib._buffers(g, os.path.dirname(path)), prims)


def skin(v, mats):
    m = np.stack([mats[k] for k in v['names']])
    b = np.einsum('vk,vkij->vij', v['w'], m[v['j']])
    return np.einsum('vij,vj->vi', b[:, :3, :3], v['p']) + b[:, :3, 3], np.einsum('vij,vj->vi', b[:, :3, :3], v['n'])


def quat(m):
    """A rotation matrix as (x, y, z, w)."""
    m = m / np.cbrt(np.linalg.det(m))
    w = np.sqrt(max(0.0, 1 + m[0, 0] + m[1, 1] + m[2, 2])) / 2
    if w > 1e-4:
        return np.array([(m[2, 1] - m[1, 2]) / (4 * w), (m[0, 2] - m[2, 0]) / (4 * w), (m[1, 0] - m[0, 1]) / (4 * w), w])
    i = int(np.argmax(np.diag(m))); j, k = (i + 1) % 3, (i + 2) % 3
    r = np.sqrt(max(0.0, 1 + m[i, i] - m[j, j] - m[k, k])) * 2
    q = np.zeros(4)
    q[i], q[j], q[k], q[3] = r / 4, (m[j, i] + m[i, j]) / r, (m[k, i] + m[i, k]) / r, (m[k, j] - m[j, k]) / r
    return q


def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array([aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz])


def murmur2(data, seed=0x31415926):
    m, h, i = 0x5bd1e995, (seed ^ len(data)) & 0xffffffff, 0
    while len(data) - i >= 4:
        k = (int.from_bytes(data[i:i + 4], 'little') * m) & 0xffffffff
        k = ((k ^ (k >> 24)) * m) & 0xffffffff
        h = ((h * m) & 0xffffffff) ^ k
        i += 4
    for n in range(len(data) - i - 1, -1, -1):
        h ^= data[i + n] << (8 * n)
    if len(data) - i:
        h = (h * m) & 0xffffffff
    h = ((h ^ (h >> 13)) * m) & 0xffffffff
    return h ^ (h >> 15)


def twists(mdir, names):
    """{twist bone: (the bone whose twist it takes, how much of it, the turn it is counted from)}:
    the model's CTiltTwistConstraint list, about the bones' x axis. Bones are named there by hash
    (MurmurHash2 of the lower-cased name, seed 0x31415926)."""
    text = stattrak.dump('agents/models/shared/arms/%s/%s.vmdl' % (mdir, mdir))
    at = text.find('BoneConstraintList')
    by, out = {murmur2(n.lower().encode()): n for n in names}, {}
    for b in (re.split(r'_class = ', text[at:])[1:] if at >= 0 else []):
        if not b.startswith('"CTiltTwistConstraint"') or 'm_slaves' not in b or 'm_targets' not in b:
            continue
        sl, tg = b[b.index('m_slaves'):b.index('m_targets')], b[b.index('m_targets'):]
        axes = re.search(r'm_nTargetAxis = (\d+)\s+m_nSlaveAxis = (\d+)', tg)
        slave, target = by.get(int(re.search(r'm_nBoneHash = (\d+)', sl).group(1))), by.get(int(re.search(r'm_nBoneHash = (\d+)', tg).group(1)))
        if slave and target and axes and axes.groups() == ('0', '0'):
            out[slave] = (target, float(re.search(r'm_flWeight = ([-\d.e]+)', sl).group(1)), np.array([float(x) for x in re.search(r'm_qOffset = \[([^\]]+)\]', tg).group(1).split(',')]))
    return out


def arm_pose(arms, names, parent, rest, tw, sign=1.0):
    """Every bone of a glove model at the clip's pose: the clip's own where it poses the bone;
    for a forearm's twist bone the game's rule (its parent's frame, turned about x by its share
    of the hand's twist); else the bone's rest on its parent."""
    memo = {}

    def world(b):
        if b in memo:
            return memo[b]
        up = parent.get(b)
        if b in arms:
            m = arms[b]
        elif b in tw and up in arms and tw[b][0] in arms and parent.get(tw[b][0]) == up:     # a twist bone beside the bone it follows
            target, weight, off = tw[b]
            q = qmul(off * [-1, -1, -1, 1], quat((np.linalg.inv(arms[up]) @ arms[target])[:3, :3]))
            a = 2 * np.arctan2(q[0], q[3])
            a = ((a + np.pi) % (2 * np.pi) - np.pi) * weight * sign
            m = np.eye(4)
            m[1:3, 1:3] = [[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]]
            m[:3, 3] = rest[b][:3, 3]
            m = arms[up] @ m
        else:
            m = (world(up) if up in rest else np.eye(4)) @ rest[b]
        memo[b] = m
        return m
    return {b: world(b) for b in names}


def kabsch(a, b):
    """The rotation and shift that lay points a on points b as well as a rigid move can."""
    ca, cb = a.mean(0), b.mean(0)
    u, _, vt = np.linalg.svd((a - ca).T @ (b - cb))
    r = vt.T @ np.diag([1, 1, np.sign(np.linalg.det(vt.T @ u.T))]) @ u.T
    return r, cb - r @ ca


REACH = np.array([[x, y, z] for x in (-1, 0, 1) for y in (-1, 0, 1) for z in (-1, 0, 1) if x or y or z], np.float64)
REACH /= np.linalg.norm(REACH, axis=1, keepdims=True)


def held_frame(P, grp, X, NX=None, rigid=None, palm=None):
    """The held pair as the camera at the eye sees it, split into what the renderer needs.
    P: packed positions (the icon's pose). grp: 0 the right hand's, 1 the left's, per vertex.
    X: held positions in the eye's frame (the export's axes, metres). rigid: each half's 4x4
    from P to X where it is one; else each half's best rigid move is fitted over `palm` and what
    is left over is the held shape, kept in the packed frame."""
    Xo = X + AXES @ OFFSET * INCH
    mid = (Xo.min(0) + Xo.max(0)) / 2
    d = mid / np.linalg.norm(mid)
    right = np.cross(d, [0, 1, 0]); right /= np.linalg.norm(right)
    cam = np.array([right, np.cross(right, d), -d])
    Xc = Xo @ cam.T
    cen = (Xc.min(0) + Xc.max(0)) / 2
    Xc -= cen
    Q, NQ, groups = P.copy(), None if NX is None else np.zeros_like(P), []
    for g in (0, 1):
        sel = grp == g
        if rigid:
            r = cam @ (rigid[g][:3, :3] / np.cbrt(np.linalg.det(rigid[g][:3, :3])))
            t = cam @ (rigid[g][:3, 3] + AXES @ OFFSET * INCH) - cen
        else:
            fit = sel & palm if (sel & palm).sum() > 20 else sel
            r, t = kabsch(P[fit], Xc[fit])
            Q[sel] = (Xc[sel] - t) @ r
            NQ[sel] = (NX[sel] @ cam.T) @ r
        both = np.concatenate([P[sel], Q[sel]])
        far = np.unique((Xc[sel] @ REACH.T).argmax(0))        # the vertices furthest out each way: enough to say what a camera sees of it
        groups.append(dict(r=r, t=t, lo=both.min(0), hi=both.max(0), pts=Xc[sel][far]))
    return dict(groups=groups, half=np.abs(Xc[:, :2]).max(0), at=AXES.T @ mid / INCH, Q=Q, NQ=NQ, Xc=Xc,
                resid=float(np.abs(Q - P).max()))


def pair(pack, key, model, bname, body, graph, old):
    """A pair, each half on its own hand: both rigid, so no second shape."""
    clip, arms, held = clip_pose(graph)
    ibm, parent, rest, _, _ = model_bones(iconpose.model_gltf(model))
    icon = iconpose.skin_matrices(iconpose.model_gltf(model)) or {}
    v = weapon_verts(model, bname, body['parts'])
    P, tri = packed(pack, body)
    check = np.abs(skin(v, icon)[0] - P).max() if len(v['p']) == len(P) else 9
    grp = np.array([d.endswith('_l') for d in v['dom']], np.uint8)
    moves = []
    for bone in ('weapon_r', 'weapon_l'):
        w = next((arms['wpn'] @ np.linalg.inv(C4) @ sec[bone] for sec in held if bone in sec), None)
        if w is None:
            return None
        moves.append(w @ ibm[bone] @ np.linalg.inv(icon.get(bone, np.eye(4))))
    X = np.where(grp[:, None] == 0, P @ moves[0][:3, :3].T + moves[0][:3, 3], P @ moves[1][:3, :3].T + moves[1][:3, 3])
    h = held_frame(P, grp, X, rigid=moves)
    h.update(clip=clip, grp=grp, check=check, mixed=int((grp[tri].min(1) != grp[tri].max(1)).sum()), shape=False)
    if old and body.get('old'):       # the earlier icon pose is this one with each half moved rigidly: undo that first
        h['old'] = []
        for g, rec in enumerate(h['groups']):
            m = np.array(next(x for x in old['groups'] if (x['suffix'] == '_l') == (g == 1))['matrix'])
            r = rec['r'] @ m[:3, :3].T
            po = P[grp == g] @ m[:3, :3].T + m[:3, 3]
            h['old'].append(dict(r=r, t=rec['t'] - r @ m[:3, 3], lo=po.min(0), hi=po.max(0), pts=rec['pts']))
    a = stattrak.attachment(stattrak.dump(model), 'stattrak' if bname == 'hd' else 'stattrak_legacy') or stattrak.attachment(stattrak.dump(model), 'stattrak')
    h['st'] = int(bool(a) and a[0].endswith('_l'))
    return h


def glove(pack, key, mdir, body, twist=1.0):
    """A glove pair on the hands of the first-person idle with the default knife drawn."""
    path, v = glove_verts(mdir)
    P, tri = packed(pack, body)
    check = np.abs(skin(v, iconpose.skin_matrices(path, pose='icon_pose'))[0] - P).max() if len(v['p']) == len(P) else 9
    clip, arms, _ = clip_pose(GLOVE_POSE)
    ibm, parent, rest, _, _ = model_bones(path)
    tw = twists(mdir, v['names'])
    pose = arm_pose(arms, v['names'], parent, rest, tw, twist)
    X, NX = skin(v, {b: pose[b] @ ibm[b] for b in v['names']})
    grp = np.array([bool(re.search(r'_L(_|$)', d)) for d in v['dom']], np.uint8)
    palm = np.array([bool(re.match(r'hand_|finger_\w+_meta_', d)) for d in v['dom']])
    h = held_frame(P, grp, X, NX, palm=palm)
    e = np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]])
    stretch = np.linalg.norm(X[e[:, 0]] - X[e[:, 1]], axis=1) / np.maximum(np.linalg.norm(v['p'][e[:, 0]] - v['p'][e[:, 1]], axis=1), 1e-9)
    h.update(clip=clip, grp=grp, check=check, mixed=int((grp[tri].min(1) != grp[tri].max(1)).sum()), shape=True, st=0,
             stretch=np.percentile(stretch, [50, 99, 100]), twisted=sorted(b for b in tw if b not in arms and parent.get(b) in arms and parent.get(tw[b][0]) == parent.get(b)))
    return h


def write_held(pack, key, bname, h):
    """-> the record for inhand.json; the per-vertex part goes in <pack>/inhand/<key>.<body>.bin"""
    r5 = lambda a: [round(float(x), 5) for x in np.asarray(a).reshape(-1)]
    grp = lambda g: dict(r=r5(g['r'].T), t=r5(g['t']), lo=r5(g['lo']), hi=r5(g['hi']), pts=[[round(float(x), 4) for x in q] for q in g['pts']])
    rec = dict(clip=h['clip'], at=[round(float(x), 2) for x in h['at']], groups=[grp(g) for g in h['groups']], half=r5(h['half']), st=h['st'],
               file='inhand/%s.%s.bin' % (key, bname))
    raw = h['grp'].tobytes()
    if h['shape']:
        lo, hi = h['Q'].min(0), h['Q'].max(0)
        n = h['NQ'] / np.maximum(np.linalg.norm(h['NQ'], axis=1, keepdims=True), 1e-9)
        raw += np.round((h['Q'] - lo) / (hi - lo) * 65535).astype('<u2').tobytes() + np.round(n * 32767).astype('<i2').tobytes()
        rec['shape'] = dict(min=r5(lo), max=r5(hi))
    if h.get('old'):
        rec['old'] = [grp(g) for g in h['old']]
    os.makedirs(os.path.join(pack, 'inhand'), exist_ok=True)
    open(os.path.join(pack, rec['file']), 'wb').write(zlib.compress(raw, 9))
    return rec


def peek_held(h, path):
    """A flat silhouette of the held pair as its camera sees it: the right hand's half lighter."""
    from PIL import Image
    p = h['Xc']
    s = 230 / np.abs(p[:, :2]).max()
    im = np.zeros((480, 480), np.uint8)
    order = np.argsort(p[:, 2])
    x, y = (240 + p[order, 0] * s).astype(int), (240 - p[order, 1] * s).astype(int)
    z = p[order, 2]
    im[y.clip(0, 479), x.clip(0, 479)] = (70 + 120 * (z - z.min()) / max(np.ptp(z), 1e-9) + 60 * (h['grp'][order] == 0)).astype(np.uint8)
    Image.fromarray(im).save(path)


def peek(pack, body, hand, path):
    """A flat silhouette of the packed mesh as the in-hand camera sees it."""
    import zlib
    from PIL import Image
    raw = zlib.decompress(open(os.path.join(pack, body['mesh']), 'rb').read())
    q = np.frombuffer(raw, '<u2', body['nv'] * 3).reshape(-1, 3)
    lo, hi = np.array(body['pmin']), np.array(body['pmax'])
    p = (lo + (hi - lo) * q / 65535) @ hand.T
    p -= (p.min(0) + p.max(0)) / 2
    s = 230 / np.abs(p[:, :2]).max()
    im = np.zeros((480, 480), np.uint8)
    order = np.argsort(p[:, 2])
    x, y = (240 + p[order, 0] * s).astype(int), (240 - p[order, 1] * s).astype(int)
    z = p[order, 2]
    im[y.clip(0, 479), x.clip(0, 479)] = (90 + 165 * (z - z.min()) / max(np.ptp(z), 1e-9)).astype(np.uint8)
    Image.fromarray(im).save(path)


def main():
    args = sys.argv[1:]
    shots = args[args.index('--peek') + 1] if '--peek' in args else None
    only = set(a for a in args if not a.startswith('--') and a != shots)
    cat = json.load(open(os.path.join(PACK, 'catalog2.json')))
    cams = json.load(open(os.path.join(RENDER, 'iconcams.json')))
    olds = json.load(open(os.path.join(RENDER, 'iconpose_old.json'))) if os.path.exists(os.path.join(RENDER, 'iconpose_old.json')) else {}
    dest = os.path.join(PACK, 'inhand.json')
    out = json.load(open(dest)) if only and os.path.exists(dest) else {}
    if shots:
        os.makedirs(shots, exist_ok=True)
    for key, w in sorted(cat['weapons'].items()):
        if key not in GRAPH or not w.get('bodies') or (only and key not in only):
            continue
        out[key] = {}
        for b, body in w['bodies'].items():
            h = hold(key, cams[key]['model'], body, LEGACY.get(key, GRAPH[key]) if b == 'legacy' else GRAPH[key])
            if h is None:
                print('  %-30s %-7s no pose' % (key, b))
                continue
            rec = dict(hand=[round(float(x), 5) for x in h['hand'].T.reshape(-1)], at=[round(float(x), 2) for x in h['at']], clip=h['clip'])
            out[key][b] = rec
            print('  %-30s %-7s %-44s on %-14s (%2.0f%%) %5.1f fwd %5.1f left %5.1f up; points %s' % (
                key, b, h['clip'].split('viewmodel/')[1], h['bone'], h['share'] * 100, h['at'][0], h['at'][1], h['at'][2], np.round(h['fwd'], 2)))
            if shots:
                peek(PACK, body, h['hand'], os.path.join(shots, '%s.%s.png' % (key, b)))
    two = [(k, lambda b, body, k=k: pair(PACK, k, cams[k]['model'], b, body, PAIRS[k], olds.get(k))) for k in PAIRS]
    two += [(k, lambda b, body, k=k: glove(PACK, k, build_gloves.MODELS[k], body)) for k in build_gloves.MODELS]
    for key, make in two:
        w = cat['weapons'].get(key)
        if not w or not w.get('bodies') or (only and key not in only):
            continue
        out[key] = {}
        for b, body in w['bodies'].items():
            h = make(b, body)
            if h is None or h['check'] > 2e-5 * max(1.0, float(np.ptp(np.array([body['pmin'], body['pmax']]), axis=0).max()) / 0.3) or h['mixed']:
                print('  %-30s %-7s not held: %s' % (key, b, 'no pose' if h is None else 'vertices %.2g m off the pack\'s, %d triangles across both halves' % (h['check'], h['mixed'])))
                continue
            out[key][b] = write_held(PACK, key, b, h)
            sep = h['groups'][1]['t'] + h['groups'][1]['r'] @ ((h['groups'][1]['lo'] + h['groups'][1]['hi']) / 2) - h['groups'][0]['t'] - h['groups'][0]['r'] @ ((h['groups'][0]['lo'] + h['groups'][0]['hi']) / 2)
            print('  %-30s %-7s %-40s %5.1f fwd %5.1f left %5.1f up; %4.1f x %4.1f in as seen; left half %s in from the right; shape moves %.2f in%s%s' % (
                key, b, h['clip'].split('viewmodel/')[1], h['at'][0], h['at'][1], h['at'][2], 2 * h['half'][0] / INCH, 2 * h['half'][1] / INCH, np.round(sep / INCH, 1),
                h['resid'] / INCH, '; edges x%.2f median, x%.2f at most; twist on %s' % (h['stretch'][0], h['stretch'][2], ','.join(h['twisted'])) if 'stretch' in h else '', '; counter on the left' if h['st'] else ''))
            if shots:
                peek_held(h, os.path.join(shots, '%s.%s.png' % (key, b)))
    json.dump(out, open(dest, 'w'), indent=1)
    print('%d items held; wrote %s' % (len(out), dest))


if __name__ == '__main__':
    main()
