#!/usr/bin/env python3
"""The first-person view: what firstperson.js needs to put an item in an agent's hands and move it.

    python -I -B tools/firstperson.py [weapons] [knives] [arms] [index]      (all four without a name)
        [--site <folder>]    where the site's copy goes (default wwwroot/r/1/f/)
    python -I -B tools/firstperson.py check [--truth <folder>]
        what should be true of the game's clips, in numbers; and, in a folder, every third frame of them as the game has
        it, for fpcheck.js to hold the renderer's to
    python -I -B tools/firstperson.py unseen --frames <folder>, then --seen <file>
        the triangles the site leaves out because nobody can see them in the icon's pose (tools/unseen.mjs), less those that
        come into view when a bolt is pulled or a magazine is out: pack/fp/unseen.json. The first writes every body and how
        its bones stand; fpcheck.js (window.unhidden) draws them and says which are seen; the second takes that
    --unseen <file>      the list the site's meshes were built with, under the pack (default fp/unseen.json, and unseen.json where there is none): it has to be the same one

Everything comes from the game's files, decoded beforehand with Source2Viewer-CLI:

    -f animation/anims/viewmodel/ -e vnmclip_c --gltf_export_format gltf --gltf_keep_all_keyframes    -> extract/fp/clips
    -f agents/models/ctm,agents/models/tm_ -e vmdl_c --gltf_export_format gltf --gltf_export_materials
        --gltf_mesh_list firstperson_sleeves,firstperson_default_gloves_arms                          -> extract/fp/arms
    --vpk_filepath animation/graphs/viewmodel/<graph>.vnmgraph_c -b DATA                              -> extract/fp/graph

How the game does it. A weapon has a first-person animation graph (tools/inhand.py: GRAPH). It
names the idle clip, one or two draws and up to three inspects with the odds of each, and how
long it takes to go from one to another. A clip poses two skeletons at 30 frames a second: the
arms (animation/skeletons/characters/viewmodel.vnmskel, whose origin is the eye, +x forward,
+y left, +z up) and the weapon's own bones, which hang from the arms' `wpn` bone.

What is written, in inches and in that frame:

  a/<item>.bin     one weapon's clips (a/<item>.<body>.bin where a body has its own). The arms'
                   bones as turns on their parents; the weapon's main bone as a place before the
                   eye; the weapon's other bones (a slide, a magazine, a knife's handles) as
                   places on the main one. And which bone each corner of the site's mesh hangs from.
  g/<glove>.bin    a pair of gloves and the bare arms in them, with skin weights.
  s/<sleeve>.bin   an agent's sleeves, the same way.
  t/<material>.*   their pictures.
  index.<hash>.json   who wears what, and the names of all these.
  bare.json        (the pack only) in how many frames an agent's skin is in view, from fpcheck.js: window.bare.
  unseen.json      (the pack only) see `unseen` above.
  now.json         {index: that one's name, held: the item definitions there is a view for}. For tools/setting.py, not for the page.

On the site every one of them but now.json is named by its own contents (12 hex digits of its sha256).
"""
import base64, glob, hashlib, io, json, os, re, struct, subprocess, sys, zlib
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import inhand as ih      # noqa: E402
import iconpose          # noqa: E402
import build_pack2 as bp      # noqa: E402
import build_site as bs       # noqa: E402

EXTRACT = iconpose.EXTRACT
FP = os.path.join(EXTRACT, 'fp')
CLIPS = os.path.join(FP, 'clips', 'animation', 'anims', 'viewmodel')
PACK = ih.PACK
OUT = os.path.join(PACK, 'fp')
INCH = 0.0254
UNSEEN = 'fp/unseen.json' if os.path.exists(os.path.join(OUT, 'unseen.json')) else 'unseen.json'      # --unseen; build_site.py takes the same one
RATE = 30

# ---- the graphs -------------------------------------------------------------------------------

TOKEN = re.compile(r'"""(.*?)"""|"((?:[^"\\]|\\.)*)"|(\w+:"[^"]*")|([\[\]{}=,])|([^\s\[\]{}=,"]+)', re.S)


def kv3(text):
    """A KV3 text block as Python values."""
    toks = [m.groups() for m in TOKEN.finditer(text)]; at = 0

    def value():
        nonlocal at
        tri, s, tag, punct, bare = toks[at]; at += 1
        if tri is not None: return tri
        if s is not None: return s
        if tag is not None: return tag.split('"')[1]
        if bare is not None:
            if bare in ('true', 'false', 'null'): return {'true': True, 'false': False, 'null': None}[bare]
            try: return float(bare) if re.search(r'[.eE]', bare) and not bare.startswith('0x') else int(bare, 0)
            except ValueError: return bare
        if punct == '[':
            out = []
            while toks[at][3] != ']':
                if toks[at][3] == ',': at += 1; continue
                out.append(value())
            at += 1; return out
        assert punct == '{', punct
        out = {}
        while toks[at][3] != '}':
            if toks[at][3] == ',': at += 1; continue
            k = toks[at]; at += 1; assert toks[at][3] == '=', (k, toks[at]); at += 1
            out[k[1] if k[1] is not None else k[4]] = value()
        at += 1; return out
    return value()


def graph(name):
    """One graph's nodes: [(path, [clips], [odds] or None)] for each choice of clips, and each clip played on its own."""
    text = open(os.path.join(FP, 'graph', name + '.vnmgraph_c.txt'), errors='replace').read()
    g = kv3(text[text.index('{', text.index('-->')):]); P, R, N = g['m_nodePaths'], g['m_resources'], g['m_nodes']

    def clip(i):
        k = N[i].get('m_nDataSlotIdx', -1)
        return R[k].replace('.vnmclip', '').split('viewmodel/')[1] if isinstance(k, int) and k >= 0 and R[k] else None
    out, used = [], set()
    for n in N:
        if 'Selector' in n['_class'] and n.get('m_optionNodeIndices'):
            o = n['m_optionNodeIndices']; used |= set(o); c = [clip(i) for i in o]; w = n.get('m_optionWeights') or [1] * len(o)
            if any(c): out.append((P[n['m_nNodeIdx']], [(a, b) for a, b in zip(c, w) if a and b]))
    for n in N:
        if n['_class'].startswith('CNmClipNode') and n['m_nNodeIdx'] not in used and clip(n['m_nNodeIdx']): out.append((P[n['m_nNodeIdx']], [(clip(n['m_nNodeIdx']), 1)]))
    return out


# a weapon's inspects are in the shared graph of inspects, in a variation of it named nearly as its own
INSPECT = {'gun+five_seven': 'five_seven', 'gun_cz75': 'cz75a', 'gun_elites': 'elite', 'gun_revolver': 'revolver'}


def choices(name):
    """{idle: clip, draw: [(clip, odds)], inspect: [(clip, odds)]} for one of inhand.py's graph names."""
    full = 'viewmodel_' + (name.replace('+', '.vnmgraph+') if '+' in name else name); own = graph(full)
    first = lambda G, test: next((c for p, c in G if test(p) and c), None)
    idle = first(own, lambda p: re.search(r'Idle/(SM/Idle/)?idle', p) and 'Breaker' not in p and 'from_activity' not in p and 'settle' not in p)
    draw = first(own, lambda p: 'Deploy' in p); look = first(own, lambda p: 'nspect' in p)
    if not look:
        i = INSPECT.get(name) or (name.split('+')[1] if name.startswith('gun') else 'knife_' + name.split('+')[1])
        look = first(graph('viewmodel_inspects.vnmgraph+' + i), lambda p: 'Default' in p or 'nspect' in p)
    return dict(idle=idle[0][0], draw=draw or [], inspect=look or [])


# ---- the clips --------------------------------------------------------------------------------

FINGERS = ['finger_thumb_0', 'finger_thumb_1', 'finger_thumb_2'] + ['finger_%s_%s' % (f, j) for f in ('index', 'middle', 'ring', 'pinky') for j in ('meta', '0', '1', '2')]
# the arms' bones a clip turns, one side; each is on the one before it unless said otherwise
SIDE = [('armUpperShoulder', None), ('arm_lower', 'armUpperShoulder'), ('armUpperStraighten_0', 'arm_lower'), ('hand', 'arm_lower')]
SIDE += [(f, 'hand' if re.search(r'meta|thumb_0', f) else FINGERS[FINGERS.index(f) - 1]) for f in FINGERS]
ARMS = [(b + s, p and p + s) for s in ('_L', '_R') for b, p in SIDE]
NAMES = [b for b, _ in ARMS]


def nodes(path):
    """A decoded clip: {bone: (parent, t [n, 3] in inches, q [n, 4], s [n, 3])} for each of its skeletons, and how many frames it has."""
    g = json.load(open(path)); base = os.path.dirname(path); bufs = [open(os.path.join(base, b['uri']), 'rb').read() for b in g['buffers']]
    N = g['nodes']; par = {c: i for i, n in enumerate(N) for c in n.get('children', [])}
    ch, end = {}, 0.0
    for a in g.get('animations', []):
        for c in a['channels']:
            s = a['samplers'][c['sampler']]; t = iconpose._acc(g, bufs, s['input']).reshape(-1); end = max(end, float(t[-1]))
            ch[(c['target']['node'], c['target']['path'])] = (t, iconpose._acc(g, bufs, s['output']))
    n = int(round(end * RATE)) + 1; at = np.arange(n) / RATE

    def track(i, what, rest):
        if (i, what) not in ch: return np.tile(np.asarray(N[i].get(what, rest), np.float64), (n, 1))
        t, v = ch[(i, what)]; v = v.astype(np.float64)
        if what == 'rotation':      # the shorter way round, from each key to the next
            v = v * np.where(np.cumsum(np.r_[0, (v[1:] * v[:-1]).sum(1) < 0]) % 2, -1, 1)[:, None]
        o = np.stack([np.interp(at, t, v[:, k]) for k in range(v.shape[1])], 1)
        return o / np.linalg.norm(o, axis=1, keepdims=True) if what == 'rotation' else o

    def root(i):
        while i in par: i = par[i]
        return i
    out = {}
    for i, nd in enumerate(N):
        name = nd.get('name') or ''; r = N[root(i)].get('name') or ''
        if 'empty_mesh' in name or i not in par: continue
        p, t, q = par[i], track(i, 'translation', [0, 0, 0]) / INCH, track(i, 'rotation', [0, 0, 0, 1])
        if p not in par:      # the first bone carries the export's change of axes: taken off
            t, q = t @ ih.AXES, np.array([ih.qmul([0.5, 0.5, 0.5, 0.5], x) for x in q])
        out.setdefault(r, {})[name] = (N[p]['name'] if p in par else None, t, q, track(i, 'scale', [1, 1, 1]))
    return out, n


def mat(t, q):
    x, y, z, w = np.moveaxis(q, -1, 0); m = np.zeros(q.shape[:-1] + (4, 4)); m[..., 3, 3] = 1
    m[..., 0, 0], m[..., 0, 1], m[..., 0, 2] = 1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)
    m[..., 1, 0], m[..., 1, 1], m[..., 1, 2] = 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)
    m[..., 2, 0], m[..., 2, 1], m[..., 2, 2] = 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)
    m[..., :3, 3] = t; return m


def turns(m):
    """Rotation matrices [n, 3, 3] as quaternions (x, y, z, w), each the nearer of its two to the one before."""
    q = np.array([ih.quat(x) for x in m]); q /= np.linalg.norm(q, axis=1, keepdims=True)
    return q * np.where(np.cumsum(np.r_[0, (q[1:] * q[:-1]).sum(1) < 0]) % 2, -1, 1)[:, None]


def world(sk, b, memo):
    if b is None: return np.eye(4)
    if b not in memo:
        p, t, q, s = sk[b]; m = mat(t, q); m[..., :3, :3] *= s[:, None, :]; memo[b] = world(sk, p, memo) @ m
    return memo[b]


def deflate(b):
    c = zlib.compressobj(9, zlib.DEFLATED, -15); return c.compress(b) + c.flush()


# ---- which bone each corner of a weapon hangs from --------------------------------------------

def all_weapons():
    """[(weapon, body, graph)] for everything the pack draws in a hand."""
    cat = catalog(); out = []
    for k, w in sorted(cat['weapons'].items()):
        g = ih.PAIRS.get(k) or ih.GRAPH.get(k)
        if g and w.get('bodies'): out += [(k, b, ih.LEGACY.get(k, g) if b == 'legacy' else g) for b in w['bodies']]
    return out


_cat = None


def catalog():
    global _cat
    _cat = _cat or json.load(open(os.path.join(PACK, 'catalog2.json'))); return _cat


def source(model, bname, body):
    """The model's own corners for a packed body, in the pack's order: where each stands in the pose the model was made in
    and in the icon's (metres), the bones it hangs from and how much from each."""
    v = ih.weapon_verts(model, bname, body['parts']); icon = iconpose.skin_matrices(iconpose.model_gltf(model)) or {}
    posed = ih.skin(v, {n: icon.get(n, np.eye(4)) for n in v['names']})[0]; P, tri = ih.packed(PACK, body)
    if len(posed) != len(P):      # the Zeus: some of its triangles are cut before it is packed (build_pack2.py: lit)
        from scipy.spatial import cKDTree
        d, i = cKDTree(posed).query(P); assert d.max() < 1e-4, (model, bname, d.max())
        v = {k: (x[i] if isinstance(x, np.ndarray) else [x[j] for j in i] if k == 'dom' else x) for k, x in v.items()}; posed = posed[i]
    return v, icon, P, float(np.abs(posed - P).max())


def rig(key, bname, main=None):
    """-> dict(bones: the names of the bones it hangs from, the main one first; at: which each corner hangs from (packed order);
    main: the main bone where another body has settled it;
    un: per bone the 4 x 4 from the packed mesh (metres, the icon's pose) to the bone's own frame (inches); soft: corners on more than one)."""
    w = catalog()['weapons'][key]; body = w['bodies'][bname]; model = json.load(open(os.path.join(ih.RENDER, 'iconcams.json')))[key]['model']
    v, icon, P, off = source(model, bname, body); ibm, parent, rest, order, share = ih.model_bones(iconpose.model_gltf(model))
    names, at = np.unique(np.array(v['dom']), return_inverse=True); count = np.bincount(at)
    pair = key in ih.PAIRS; main = main or (['weapon_r', 'weapon_l'] if pair else [names[count.argmax()]])
    bones = main + [n for n in names[np.argsort(-count)] if n not in main]; at = np.array([bones.index(n) for n in names])[at]
    top = v['w'].max(1); un = []
    for b in bones:
        m = ibm[b] @ np.linalg.inv(icon.get(b, np.eye(4))); m[:3] /= INCH; un.append(m)
    return dict(bones=bones, at=at, un=un, soft=int((top < 0.98).sum()), least=float(top.min()), off=off, parent=parent, rest=rest, halves=len(main), P=P, model=model, body=body, count=np.bincount(at, minlength=len(bones)).tolist())


def part_world(sk, W, parent, rest, b, memo):
    """A weapon's bone before the eye, every frame [n, 4, 4]: as the clip has it, or, where the clip does not pose it, at rest on its parent."""
    if b in sk: return W @ world(sk, b, memo)
    up = parent.get(b); assert up in rest, b
    r = rest[b].copy(); r[:3, 3] /= INCH; return part_world(sk, W, parent, rest, up, memo) @ r


# ---- a weapon's clips, written small ----------------------------------------------------------
# A turn is kept as three of its four numbers: all but the one that stays furthest from nothing
# the whole clip through, which the other three give back; a bone that spins right round keeps
# all four. Whole numbers of a step, as what a straight line from the two frames before leaves over.
STEP_Q, STEP_F, STEP_T = 8192, 2048, 256      # steps to one: a turn's numbers, a finger's, and to the inch
STILL_Q, STILL_T = 4e-4, 4e-3                 # a bone that never strays further than this is said once (0.05 degrees; inches)


def lines(v):
    """Whole numbers [n frames, k] as what a straight line from the two before leaves over; low bytes, then high ones, column by column."""
    assert np.abs(v).max(initial=0) < 32768
    d = np.diff(v, axis=0, prepend=0); d[1:] = np.diff(d, axis=0); d = ((d + 32768) & 65535) - 32768; z = ((d << 1) ^ (d >> 63)) & 65535      # added up again modulo 2^16
    return b''.join((z[:, c] & 255).astype(np.uint8).tobytes() + (z[:, c] >> 8).astype(np.uint8).tobytes() for c in range(z.shape[1]))


class Track:
    """What a clip says of one bone: `q` [n, 4], `t` [n, 3] or None."""
    def __init__(self, q, t=None, fine=True):
        self.step = STEP_Q if fine else STEP_F
        ref = q[len(q) // 2]; self.still = bool(np.abs(1 - np.abs(q @ ref)).max() < STILL_Q ** 2 / 2)
        self.q0, self.q, self.t = ref, q, None if t is None else np.clip(t, -120, 120)      # a spent shell is put away by moving it off sixteen feet
        t = self.t
        self.tstill = t is None or bool(np.ptp(t, axis=0).max() < STILL_T)

    odd = False

    def write(self, head, body):
        """head: whole numbers said once; body: the columns that move. -> the record's code."""
        code = 0
        if self.still: head += np.round(self.q0 * 16384).astype(int).tolist()
        else:
            least = np.abs(self.q).min(0); k = int(least.argmax())
            if least[k] < 0.12 or np.ptp(np.sign(self.q[:, k])): k = 4      # or steps over nothing from one frame to the next, as in a fast spin
            else: self.q = self.q * np.sign(self.q[0, k])
            cols = [c for c in range(4) if c != k]; body.append(lines(np.round(self.q[:, cols] * self.step).astype(np.int64))); code |= 1 + k
        if self.t is not None:
            if self.tstill: head += np.round(self.t[len(self.t) // 2] * STEP_T).astype(int).tolist()
            else: body.append(lines(np.round(self.t * STEP_T).astype(np.int64))); code |= 8
            if self.odd: code |= 16
        return code


def clip_tracks(path, wbones, parent, rest, halves=1):
    """A clip's tracks: the arms' bones (ARMS), the weapon's main bone or two, then its others on their main one."""
    sk, n = nodes(os.path.join(CLIPS, path + '.gltf')); arms = sk.pop('viewmodel'); out = []
    assert set(sk) and np.abs(world(arms, 'root_motion', {}) - np.eye(4)).max() < 1e-5
    lost = 0.0
    for b, p in ARMS:
        _, t, q, s = arms[b]; own = b.startswith('armUpperShoulder'); off = 0.0 if own or b.startswith('armUpper') else float(np.abs(t - LENGTH[b]).max())
        out.append(Track(q, t if own or off > 0.02 else None, 'finger' not in b)); out[-1].odd = not own and off > 0.02      # a few clips shift a finger's joint
        lost = max(lost, 0 if off > 0.02 else off)
    memo, W = {}, world(arms, 'wpn', {}); held = max(sk.values(), key=lambda v: sum(b in v for b in wbones)); pw = {}; full = []
    tiny = []
    for i, b in enumerate(wbones):
        m = part_world(held, W, parent, rest, b, memo); g = np.cbrt(np.linalg.det(m[:, :3, :3])); m = m.copy(); m[:, :3, :3] /= g[:, None, None]
        if g.max() < 0.05: tiny.append(i)      # a bone shrunk to nothing: the part is not there
        full.append(m)
        if i < halves: out.append(Track(turns(m[:, :3, :3]), m[:, :3, 3])); continue
        main = full[1 if halves == 2 and b.endswith('_l') else 0]; r = np.linalg.inv(main) @ m
        out.append(Track(turns(r[:, :3, :3]), r[:, :3, 3]))
    return out, n, tiny, lost, full


LENGTH = {}


def lengths():
    """How far each of the arms' bones stands from its parent, in inches: the same in every clip but for a finger or two by under a hundredth."""
    if not LENGTH:
        a = nodes(os.path.join(CLIPS, 'rifle/rifle_ak/idle_ak.gltf'))[0]['viewmodel']
        for b, _ in ARMS: LENGTH[b] = a[b][1][0]
    return LENGTH


def weapon_clips(key, bodies, name):
    """-> (the pieces of its file, what each clip holds, its bones, the bodies' rigs) for a weapon's idle, draws and inspects."""
    lengths(); R = [rig(key, bodies[0])]; halves = R[0]['halves']; R += [rig(key, b, R[0]['bones'][:halves]) for b in bodies[1:]]
    bones = R[0]['bones'][:halves] + sorted({b for r in R for b in r['bones'][halves:]})
    parent, rest = R[0]['parent'], R[0]['rest']; pick = choices(name); clips, head, body, info = [], [], [], []
    for kind, path, odds in [('idle', pick['idle'], 1)] + [('draw', p, o) for p, o in pick['draw']] + [('inspect', p, o) for p, o in pick['inspect']]:
        T, n, tiny, lost, full = clip_tracks(path, bones, parent, rest, halves)
        codes = [t.write(head, body) for t in T]
        clips.append(dict(k=kind, w=odds, n=n, c=''.join(chr(97 + c) for c in codes), **(dict(h=tiny) if tiny else {})))
        info.append(dict(clip=path, frames=n, moving=sum(c > 0 for c in codes), lost=lost, full=full, hidden=[bones[i] for i in tiny]))
    return (dict(bones=bones, halves=halves, clips=clips), [], head, body), info, bones, R


# ---- a weapon's file: its clips, and which bone each corner of the site's mesh hangs from ------

def site_order(key, bname):
    """The packed corner behind each corner of the site's mesh of this body (build_site.py: mesh, called as its main does)."""
    cat = catalog(); meta = dict(cat['weapons'][key]['bodies'][bname]); meta.pop('old', None)
    hb = _json('inhand.json').get(key, {}).get(bname) or {}; grp = None
    if hb.get('groups'): grp = np.frombuffer(zlib.decompress(open(os.path.join(PACK, hb['file']), 'rb').read()), np.uint8)[:meta['nv']]
    hid = _json(UNSEEN).get('%s|%s' % (key, bname)); skip = None
    if hid and hid['nt'] == meta['nt']: skip = np.unpackbits(np.frombuffer(base64.b64decode(hid['out']), np.uint8), bitorder='little')[:meta['nt']].astype(bool)
    return bs.mesh(PACK, meta, grp, skip)['inv']


_files = {}


def _json(name):
    if name not in _files: _files[name] = json.load(open(os.path.join(PACK, name)))
    return _files[name]


def flat(m):
    """A 4 x 4 as the twelve numbers the renderer keeps: its columns, then where it moves the origin."""
    return m[:3, :3].T.reshape(-1).tolist() + m[:3, 3].tolist()


def old_un(r, key, bname):
    """The same for the body's earlier icon pose (catalog: old), whose corners stand elsewhere: per bone the rigid move between the two."""
    b = r['body'];
    if not b.get('old'): return None
    Q, _ = ih.packed(PACK, dict(b, **b['old'])); un, worst = [], 0.0
    for i, u in enumerate(r['un']):
        k = r['at'] == i; Rm, t = ih.kabsch(Q[k], r['P'][k])[:2]; m = np.eye(4); m[:3, :3] = Rm; m[:3, 3] = t
        worst = max(worst, float(np.abs(Q[k] @ Rm.T + t - r['P'][k]).max())); un.append(u @ m)
    return un, worst


def weapon_file(key, bodies, name):
    """-> (bytes, info): <IIII: how long the words are, how many of the numbers, how many whole numbers, 0>, the words (JSON), the numbers
    (the `un` of each body's bones), the whole numbers said once, the columns that move. All of it deflated."""
    raw, info, bones, R = weapon_clips(key, bodies, name); j, floats, head, cols = raw; B = {}
    for b, r in zip(bodies, R):
        inv = site_order(key, b); at = r['at'][inv]; cut = np.flatnonzero(np.r_[True, at[1:] != at[:-1]]); runs = np.stack([at[cut], np.diff(np.r_[cut, len(at)])], 1)
        B[b] = dict(nv=len(inv), b=[bones.index(n) for n in r['bones']], r=runs.reshape(-1).tolist(), at=len(floats))
        for u in r['un']: floats += flat(u)
        o = old_un(r, key, b)
        if o: B[b]['old'] = len(floats); info[0]['old'] = o[1]; floats += sum((flat(u) for u in o[0]), [])
    j['bodies'] = B; h = np.array(head, np.int64); assert np.abs(h).max() < 32768
    j = json.dumps(j, separators=(',', ':')).encode(); j += b' ' * (-len(j) % 4)
    return deflate(struct.pack('<IIII', len(j), len(floats), len(h), 0) + j + np.array(floats, '<f4').tobytes() + h.astype('<i2').tobytes() + b''.join(cols)), info


# ---- the arms: gloves, bare arms, sleeves -----------------------------------------------------
# The bones a clip leaves alone and the arms' skin also hangs from. The game drives the two in the
# forearm from the hand's twist (the glove models' CTiltTwistConstraint, the same in all of them:
# tools/inhand.py: twists): half of it a third of the way down, all of it two thirds of the way.
# Those in the upper arm it drives as well, but nothing there is ever in view; they stay as they are.
EXTRA = [(b + s, p + s) for s in ('_L', '_R') for b, p in (('arm_upper', 'armUpperStraighten_0'), ('arm_upper~T0', 'arm_upper'), ('arm_upper~T1', 'arm_upper'), ('arm_lower~T0', 'arm_lower'), ('arm_lower~T1', 'arm_lower'))]
JOINTS = NAMES + [b for b, _ in EXTRA] + ['wpn']
TWIST = {'arm_lower~T0': 0.5, 'arm_lower~T1': 1.0}; TWIST_FROM = [0.685, -0.003, 0.036, 0.728]
ALIAS = {'attachHand': 'hand', 'arm_upper_TWIST1': 'arm_upper~T1', 'arm_upper_TWIST': 'arm_upper~T0', 'arm_lower_TWIST1': 'arm_lower~T1', 'arm_lower_TWIST': 'arm_lower~T0'}
GLOVES = {'glove_hardknuckle': None, 'glove_fullfinger': None, 'glove_fingerless': None, 'glove_sporty': 5030, 'glove_slick': 5031, 'glove_handwrap': 5032, 'glove_motorcycle': 5033,
          'glove_specialist': 5034, 'glove_hydra': 5035, 'glove_bloodhound': 5027, 'glove_brokenfang': 4725}      # the model of each kind of gloves: the agents' own, then the items
ARM_BITS = dict(pos=13, uv=12, nrm=9)


def joint(name):
    m = re.match(r'(.*?)_([LR])(_TWIST1?)?$', name)
    if not m: return name if name == 'wpn' else None
    k = m[1] + (m[3] or ''); k = ALIAS.get(k, k) + '_' + m[2]; return k if k in JOINTS else None


def skinned(path, want, of=lambda n: joint(n)):
    """The wanted meshes of a decoded model, end to end: positions (metres), normals, UVs, up to four joints and how much of each, triangles, and the parts by material."""
    g = json.load(open(path)); bufs = bp.gltflib._buffers(g, os.path.dirname(path)); acc = lambda i: bp.gltflib.accessor(g, bufs, i)
    sk = g['skins'][0]; names = [g['nodes'][j]['name'] for j in sk['joints']]; ibm = iconpose._acc(g, bufs, sk['inverseBindMatrices']).reshape(-1, 4, 4).transpose(0, 2, 1)
    lut = np.array([JOINTS.index(of(n)) if of(n) else -1 for n in names]); o = dict(p=[], n=[], uv=[], j=[], w=[], tri=[]); parts = []; un = {}; nv = nt = 0
    for i, n in enumerate(names):
        k = lut[i]
        if k < 0 or k in un: continue
        m = ibm[i].copy(); m[:3] /= INCH; un[int(k)] = m
    for mesh in g['meshes']:
        if not want(mesh.get('name') or ''): continue
        for q in mesh['primitives']:
            a = q['attributes']; raw = acc(a['WEIGHTS_0']); w = raw.astype(np.float64) / (np.iinfo(raw.dtype).max if raw.dtype.kind in 'ui' else 1.0); j = lut[acc(a['JOINTS_0']).astype(int)]
            lost = (w * (j < 0)).sum(1) > 0.2      # hung from the body, not the arm: a shirt's own front and back
            w = w * (j >= 0); w /= np.maximum(w.sum(1, keepdims=True), 1e-9); j = np.maximum(j, 0)
            t = acc(q['indices']).astype(np.int64).reshape(-1, 3); t = t[~lost[t].any(1)]
            for k, v in (('p', acc(a['POSITION'])), ('n', acc(a['NORMAL'])), ('uv', acc(a['TEXCOORD_0'])), ('j', j), ('w', w), ('tri', t + nv)): o[k].append(np.asarray(v, np.float64 if k in ('p', 'n', 'uv', 'w') else np.int64))
            parts.append(dict(mat=g['materials'][q['material']]['name'], first=nt * 3, count=len(t) * 3)); nv += len(j); nt += len(t)
    if not parts: return None
    return dict({k: np.concatenate(v) for k, v in o.items()}, parts=parts, un=un)


def joint_world(arms, n):
    """Every joint of JOINTS before the eye, every frame: [n, joints, 4, 4]. What firstperson.js works out at each frame."""
    memo, W = {}, np.zeros((n, len(JOINTS), 4, 4))
    for i, (b, p) in enumerate(ARMS): assert arms[b][0] == (p or 'root_motion'), b; W[:, i] = world(arms, b, memo)
    for k, (b, p) in enumerate(EXTRA):
        s = b[-1]; up = W[:, JOINTS.index(p)]; m = np.diag([-1.0, 1, -1, 1]) if p.startswith('armUpper') else np.eye(4); m[0, 3] = REST[b]      # the upper arm lies along the straightener the other way about
        if b[:-2] in TWIST:
            q = turns(np.einsum('nji,njk->nik', up[:, :3, :3], W[:, JOINTS.index('hand_' + s)][:, :3, :3]))
            f = np.array(TWIST_FROM) * [-1, -1, -1, 1]; q = np.array([ih.qmul(f, x) for x in q]); a = 2 * np.arctan2(q[:, 0], q[:, 3]); a = ((a + np.pi) % (2 * np.pi) - np.pi) * TWIST[b[:-2]]
            m = np.tile(m, (n, 1, 1)); m[:, 1, 1] = m[:, 2, 2] = np.cos(a); m[:, 2, 1] = np.sin(a); m[:, 1, 2] = -m[:, 2, 1]
        W[:, len(NAMES) + k] = up @ m
    W[:, -1] = world(arms, 'wpn', memo); return W


REST = {}


def rests():
    """How far along its parent each of EXTRA stands (inches along x; they stand nowhere else), from the default gloves' model."""
    if REST: return
    _, parent, rest, *_ = ih.model_bones(os.path.join(GAMEARMS, 'glove_hardknuckle', 'glove_hardknuckle.gltf')); back = {v: k for k, v in ALIAS.items() if v != 'hand'}
    for b, _ in EXTRA:
        k, s = b[:-2], b[-1]; n = back[k].replace('_TWIST', '_%s_TWIST' % s) if k in back else 'arm_lower_' + s; t = rest[n][:3, 3] / INCH      # the upper arm's length is how far off the forearm stands on it
        assert np.abs(t[1:]).max() < 0.02, (b, t); REST[b] = round(float(t[0]), 4)


GAMEARMS = os.path.join(EXTRACT, 'game', 'agents', 'models', 'shared', 'arms')
FARTHEST = dict(fov=68, aspect=2.4, slack=2.5)      # what may ever be in view: the game's widest lens, a very wide picture, and inches for a moved viewmodel


def poses(per=10):
    """The joints at some frames of every clip there is, once: [frames, joints, 4, 4]."""
    global _poses
    if _poses is None:
        rests(); out = []
        for name in sorted({ih.PAIRS.get(k) or g for k, _, g in all_weapons()} | {ih.GLOVE_POSE, 'knife+default_t'}):
            c = choices(name)
            for path in [c['idle']] + [p for p, _ in c['draw'] + c['inspect']]:
                sk, n = nodes(os.path.join(CLIPS, path + '.gltf')); k = np.unique(np.linspace(0, n - 1, min(n, per)).astype(int))
                a = {b: (p, t[k], q[k], s[k]) for b, (p, t, q, s) in sk['viewmodel'].items()}; out.append(joint_world(a, len(k)))
        _poses = np.concatenate(out)
    return _poses


_poses = None


def in_view(m):
    """Triangles of an arm that are before the eye at some frame of some clip."""
    W = poses(); hand = np.array(['arm_' not in JOINTS[i] and 'armUpper' not in JOINTS[i] for i in range(len(JOINTS))])
    sure = (m['w'] * hand[m['j']]).sum(1) > 0.5; seen = sure.copy(); left = np.flatnonzero(~sure)
    ty = np.tan(np.radians(FARTHEST['fov'] / 2)) * 0.75; tx = ty * FARTHEST['aspect']; sl = FARTHEST['slack']
    U = np.zeros((len(JOINTS), 4, 4))
    for k, u in m['un'].items(): U[k] = u
    S = (W @ U)[:, :, :3].astype(np.float32); off = ih.OFFSET.astype(np.float32); P = np.c_[m['p'], np.ones(len(m['p']))].astype(np.float32)[left]; J, w = m['j'][left], m['w'][left].astype(np.float32)
    for at in range(0, len(S), 200):
        s = S[at:at + 200]; x = np.zeros((len(s), len(left), 3), np.float32)
        for c in range(4): x += np.einsum('nvij,vj->nvi', s[:, J[:, c]], P * w[:, c:c + 1])
        x += off; ok = (x[..., 0] > 1 - sl) & (np.abs(x[..., 1]) < tx * np.maximum(x[..., 0], 0) + sl) & (np.abs(x[..., 2]) < ty * np.maximum(x[..., 0], 0) + sl); seen[left] |= ok.any(0)
    return seen[m['tri']].any(1)


def arm_mesh(m, uvbox):
    """-> (geometry, weights, meta) of one arm mesh in the site's own packing (build_site.py: mesh), for the reader the site already has.
    uvbox: {part index: (u0, v0, u1, v1)}, the piece of its material's pictures that is kept, which the UVs are then counted across."""
    keep = in_view(m); tri, runs, parts, at = [], [], [], 0
    for p in m['parts']:
        t = m['tri'][p['first'] // 3:(p['first'] + p['count']) // 3][keep[p['first'] // 3:(p['first'] + p['count']) // 3]]
        parts.append(dict(p, first=at * 3, count=len(t) * 3)); runs.append((at, len(t))); tri.append(t); at += len(t)
    uv = m['uv'].copy()
    for i, t in enumerate(tri):
        if uvbox.get(i): k = np.unique(t); u0, v0, u1, v1 = uvbox[i]; uv[k] = (uv[k] - [u0, v0]) / [u1 - u0, v1 - v0]
    tri = np.concatenate(tri); codes, how = bs.lay(bs.walk(tri, runs)); inv = how[:, 0]
    lo, hi = m['p'][inv].min(0), m['p'][inv].max(0); ulo, uhi = uv[inv].min(0), uv[inv].max(0); top = lambda b: (1 << b) - 1; full = lambda a, l, h, b: np.round((a - l) / np.maximum(h - l, 1e-9) * top(b)).astype(np.int64)
    pos = np.round((m['p'] - lo) / (hi - lo).max() * top(ARM_BITS['pos'])).astype(np.int64)
    geo = bs.guessed(pos, how) + bs.guessed(full(uv, ulo, uhi, ARM_BITS['uv']), how) + bs.guessed(bs.octenc(m['n'], ARM_BITS['nrm']), how) + codes
    # what each corner hangs from: four bones, the most first, and how much of the last three in 63rds (the first has the rest)
    o = np.argsort(-m['w'], 1); J, w = np.take_along_axis(m['j'], o, 1)[inv], np.take_along_axis(m['w'], o, 1)[inv]; q = np.round(w * 63).astype(int); q[:, 0] = 63 - q[:, 1:].sum(1)
    used = sorted(set(J[q > 0].tolist())); lut = np.zeros(len(JOINTS), int); lut[used] = np.arange(len(used)); J = np.where(q > 0, lut[J], 0)
    skin = b''.join(c.astype(np.uint8).tobytes() for c in list(J.T) + list(q.T[1:]))
    un = np.array([flat(m['un'][k]) for k in used], '<f4').tobytes()
    meta = dict(nv=len(inv), nt=len(tri), pmin=lo.tolist(), pmax=hi.tolist(), umin=ulo.tolist(), umax=uhi.tolist(), q=[ARM_BITS['pos'], ARM_BITS['uv'], ARM_BITS['nrm']], joints=used, parts=parts)
    return deflate(geo), deflate(un + skin), meta, keep


# ---- the arms' pictures -----------------------------------------------------------------------
MATS = os.path.join(FP, 'mats')
SIDE_MAX = {'glove': 1024, 'skin': 1024, 'sleeve': 1024}      # the most pixels a side
Q_COLOR, Q_REST = 45, 26      # a relief keeps its size and gives up quality: at 26 it is as many bytes as half the size at 52, and nearer the game's (3.6 degrees off for 4.6)
ROUGH_MEAN = 0.6


def vmat(name):
    """{setting: value} of one of the arms' materials, by its short name."""
    global _vmats
    if _vmats is None: _vmats = {os.path.basename(p)[:-5]: p for p in glob.glob(os.path.join(MATS, '**', '*.vmat'), recursive=True)}
    if name not in _vmats:      # one the decoder will not write, as a picture of it is not on this disk: its own text (-b DATA -> extract/fp/raw), its pictures decoded one by one
        t = open(os.path.join(FP, 'raw', name + '.txt')).read(); r = re.findall(r'm_name = "([^"]+)"\s+m_(?:n|fl|p)?[vV]alue = (.*)', t)
        return {re.sub('^g_t', 'Texture', k): v.strip().replace('resource:', '').strip('"').replace(',', '').replace('.vtex', '.png') for k, v in r}
    t = open(_vmats[name]).read(); return dict(re.findall(r'"(\w+)"\s+"([^"]*)"', t))


_vmats = None


def nums(s): return [float(x) for x in s.strip('[] ').split()]


def picture(v, role):
    """A material's picture as [h, w, 4] in 0..1, or None where it names a plain colour, one of the engine's defaults, or a file that is not on this disk."""
    f = v.get('Texture' + role) or ''
    if not f.endswith('.png') or '/default/' in f: return None
    p = os.path.join(MATS, f)
    if not os.path.exists(p): MISSING.add(f); return None
    return np.asarray(Image.open(p).convert('RGBA')).astype(np.float32) / 255


MISSING = set()
lin = lambda c: np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
enc = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.maximum(c, 0) ** (1 / 2.4) - 0.055)


def shrink(a, side):
    """Fewer pixels, each the mean of those it stands for."""
    h, w = a.shape[:2]; k = max(1, int(np.ceil(max(h, w) / side))); h2, w2 = h // k * k, w // k * k
    return a[:h2, :w2].reshape(h2 // k, k, w2 // k, k, -1).mean((1, 3))


def avif(a, q):
    a = np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8); grey = a.ndim == 2; im = Image.fromarray(a, 'L' if grey else 'RGB'); b = io.BytesIO()
    if grey: im.save(b, 'AVIF', quality=q, speed=4, subsampling='4:0:0', advanced=dict(tune='psnr'))
    else: im.save(b, 'AVIF', quality=q, speed=4, subsampling='4:2:0')
    return b.getvalue()


def material(name, box, side, props=None):
    """-> {c: the colour's AVIF; s: the rest, grey planes in one AVIF, x and y one under the other, then the others two to a row at half the size; p: which planes those are; k: the
    ones that are one value all over; sheen}. Planes: x, y (the relief's two directions), r roughness, m metalness, o occlusion, f cloth.
    csgo_character keeps roughness in the relief's fourth channel, metalness and cloth in the green and blue of its metalness picture."""
    v = props or vmat(name); col, nrm, met, ao = (picture(v, r) for r in ('Color', 'Normal', 'Metalness', 'AmbientOcclusion'))
    size = next(a.shape[:2] for a in (col, nrm) if a is not None)
    cut = lambda a: a if box is None else a[int(box[1] * a.shape[0]):int(np.ceil(box[3] * a.shape[0])), int(box[0] * a.shape[1]):int(np.ceil(box[2] * a.shape[1]))]
    small = lambda a, s: shrink(cut(a), s)
    tint = np.array(nums(v.get('g_vColorTint', '[1 1 1 0]'))[:3], np.float32)
    c = small(lin(col[..., :3]) * lin(tint), side) if col is not None else np.ones((8, 8, 3), np.float32) * lin(tint)
    b, k = nums(v['g_vRoughnessAdjustBrightnessContrast'])[:2] if 'g_vRoughnessAdjustBrightnessContrast' in v else (0.0, 1.0)
    rough = picture(v, 'Roughness'); P = {}
    if nrm is not None: P['x'], P['y'], r = nrm[..., 0], nrm[..., 1], nrm[..., 3] if rough is None else rough[..., 0]
    else: r = rough[..., 0] if rough is not None else None
    if r is not None: P['r'] = np.clip((r - 0.5) * k + 0.5 + b, 0, 1)
    if met is not None: P['m'] = met[..., 0] if rough is not None else met[..., 1]
    if met is not None and v.get('F_CLOTH_SHADING') == '1': P['f'] = met[..., 2]
    elif v.get('F_CLOTH_SHADING') == '1': P['f'] = np.full((8, 8), 0.6, np.float32)      # not on this disk: about what the other sleeves' come to
    if ao is not None: P['o'] = ao[..., 0]
    if 'r' not in P: P['r'] = np.full((8, 8), ROUGH_MEAN, np.float32)      # the picture is not on this disk
    P = {n: small(a, side)[..., 0] for n, a in P.items()}; flat_ = {n: round(float(a.mean()), 3) for n, a in P.items() if np.ptp(a) < 0.03}
    if 'x' in flat_ and 'y' in flat_: flat_.pop('x'); flat_.pop('y'); P.pop('x'); P.pop('y')
    else: flat_.pop('x', 0); flat_.pop('y', 0)
    names = [n for n in 'xyrmof' if n in P and n not in flat_]; H, W = (int(np.ceil(max(P[n].shape[i] for n in names) / 2)) * 2 for i in (0, 1))
    fit = lambda a, h, w: a if a.shape == (h, w) else shrink(a, max(h, w))[..., 0] if a.shape == (h * 2, w * 2) else np.asarray(Image.fromarray(a.astype(np.float32), 'F').resize((w, h), Image.BILINEAR))
    rows = [fit(P[n], H, W) for n in names if n in 'xy']; rest = [fit(P[n], H // 2, W // 2) for n in names if n not in 'xy']      # what is soft is kept half the size, two beside each other
    for i in range(0, len(rest), 2): rows.append(np.hstack([rest[i], rest[i + 1] if i + 1 < len(rest) else rest[i]]))
    return dict(c=avif(enc(c), Q_COLOR), s=avif(np.concatenate(rows), Q_REST), p=''.join(names), k=flat_, sheen=round(float(v.get('g_flSheenScale', 0)) if v.get('F_CLOTH_SHADING') == '1' else 0, 3), size=list(c.shape[1::-1]) + [W, H])


# ---- who wears what ---------------------------------------------------------------------------

def agents(every=False):
    """[(id, name, team, item definition, model)] of every agent the game's item file has, the two sides' plain ones first; every: once for each item it is sold as."""
    t = open(os.path.join(EXTRACT, 'cs2out/scripts/items/items_game.txt'), errors='replace').read()
    lang = open(os.path.join(EXTRACT, 'cs2out/resource/csgo_english.txt'), encoding='utf-8', errors='replace').read()
    say = {k.lower(): v for k, v in re.findall(r'"(CSGO_CustomPlayer_[^"]+)"\s+"((?:[^"\\]|\\.)*)"', lang, re.I)}; out = []
    for m in re.finditer(r'\n\t\t"(\d+)"\n\t\t\{\n(.*?)\n\t\t\}', t, re.S):
        b = m[2]; mp = re.search(r'"model_player"\s+"agents/models/((?:ctm|tm)_[^/]+)/([^"]+)\.vmdl"', b)
        if not mp: continue
        n = re.search(r'"item_name"\s+"#([^"]+)"', b); team = 'CT' if 'counter-terrorists' in b else 'T'
        out.append((mp[2], say.get(n[1].lower(), mp[2]) if n else mp[2], team, int(m[1]), mp[1] + '/' + mp[2]))
    out.sort(key=lambda a: (a[0] not in ('ctm_sas', 'tm_phoenix'), a[2], a[3])); seen = set(); return [a for a in out if every or not (a[0] in seen or seen.add(a[0]))]


# ---- putting it all down ----------------------------------------------------------------------

KNIVES = {'ct': ('knife_default_ct', 'knife+default_ct'), 't': ('knife_default_t', 'knife+default_t')}      # what bare hands, or a pair of gloves, are shown with


def write(rel, data):
    p = os.path.join(OUT, rel); os.makedirs(os.path.dirname(p), exist_ok=True); open(p, 'wb').write(data); return len(data)


def by_graph():
    """[(weapon, its graph, the bodies that go by it, item definition, the file's name)]"""
    by = {}; cat = catalog()['weapons']
    for k, b, g in all_weapons(): by.setdefault((k, g), []).append(b)
    return [(k, g, v, cat[k]['defindex'], 'a/%s%s.bin' % (cat[k]['defindex'], '' if len(v) == len(cat[k]['bodies']) else '.' + v[0])) for (k, g), v in by.items()]


def do_weapons():
    """a/: every weapon's clips. A body with a graph of its own (the SSG 08's older one) has a file of its own."""
    rests(); table = {}
    for k, g, bodies, d, rel in by_graph():
        z, info = weapon_file(k, bodies, g); n = write(rel, z)
        for b in bodies: table.setdefault(d, {})[b] = rel
        print('%-28s %-14s %6d B  %s%s' % (k, '+'.join(bodies), n, ' '.join('%s:%d' % (i['clip'].split('/')[-1], i['frames']) for i in info), '  old pose off by %.5f m' % info[0]['old'] if 'old' in info[0] else ''))
    return table


def do_knives():
    """The two sides' own knives, which no finish is painted on and the pack has no model of: clips, shape and pictures."""
    out = {}
    for side, (n, g) in KNIVES.items():
        path = os.path.join(FP, 'game/weapons/models/knife', n, 'weapon_%s.gltf' % n); ibm, parent, rest, order, share = ih.model_bones(path); main = order[0]; assert share.max() > 0.999, (n, share.max())
        lengths(); clips, head, body = [], [], []; pick = choices(g)
        for kind, p, odds in [('idle', pick['idle'], 1)] + [('draw', p, o) for p, o in pick['draw']] + [('inspect', p, o) for p, o in pick['inspect']]:
            T, nf, tiny, lost, _ = clip_tracks(p, [main], parent, rest, 1); clips.append(dict(k=kind, w=odds, n=nf, c=''.join(chr(97 + t.write(head, body)) for t in T)))
        j = json.dumps(dict(bones=[main], halves=1, clips=clips, bodies={}), separators=(',', ':')).encode(); j += b' ' * (-len(j) % 4)
        write('a/%s.bin' % n, deflate(struct.pack('<IIII', len(j), 0, len(head), 0) + j + np.array(head, '<i2').tobytes() + b''.join(body)))
        m = skinned(path, lambda x: 'physics' not in x, lambda n: 'wpn'); u = ibm[main].copy(); u[:3] /= INCH; m['un'] = {len(JOINTS) - 1: u}; m['j'][:] = len(JOINTS) - 1; m['w'][:] = [1, 0, 0, 0]
        geo, skin, meta, _ = arm_mesh(m, {}); mat = 'weapon_' + n; write('g/%s.bin' % n, bs.bundle(dict(m=meta), [('mesh', geo, 'application/octet-stream'), ('skin', skin, 'application/octet-stream')]))
        print(n, meta['nv'], 'corners'); out[side] = dict(a='a/%s.bin' % n, g='g/%s.bin' % n, m=mat)
    return out


def do_arms():
    """g/: gloves and the arms in them; s/: sleeves; t/: their pictures. -> the index's tables."""
    rests(); todo, who, sleeves = [], [], {}
    for n in GLOVES: todo.append(('g/' + n, skinned(os.path.join(GAMEARMS, n, n + '.gltf'), lambda x: x.endswith('.viewmodel'))))
    for aid, name, team, d, path in agents():
        p = os.path.join(FP, 'arms/agents/models', path + '.gltf')
        if not os.path.exists(p): print('no arms on disk for', aid); continue
        base = skinned(p, lambda x: 'default_gloves' in x); s = skinned(p, lambda x: 'sleeve' in x); rec = dict(id=aid, n=name, t=team, d=d)
        for q in base['parts']:
            if q['mat'].startswith('bare_arm'): rec['skin'] = q['mat']
            else: rec['g'] = q['mat'].replace('_black', '')
        if s and len(s['tri']):
            k = hashlib.sha256(s['p'].astype('<f4').tobytes() + s['tri'].tobytes()).hexdigest()
            if k not in sleeves: sleeves[k] = 's/' + aid; todo.append((sleeves[k], s))
            rec['s'] = sleeves[k]; rec['sm'] = [q['mat'] for q in s['parts']]
        who.append(rec)
    # what of each material's pictures any mesh uses, from the triangles that can be in view; materials that share a relief share the UVs
    part_mats = lambda rel, i, q: {r['sm'][i] for r in who if r.get('s') == rel} if rel[0] == 's' else ({r['skin'] for r in who} if q['mat'].startswith('bare_arm') else {q['mat']})
    group = lambda mat: vmat(mat).get('TextureNormal', mat) if '/default/' not in vmat(mat).get('TextureNormal', '/default/') else vmat(mat).get('TextureColor', mat)
    boxes = {}
    for rel, m in todo:
        keep = in_view(m)
        for i, q in enumerate(m['parts']):
            t = m['tri'][q['first'] // 3:(q['first'] + q['count']) // 3][keep[q['first'] // 3:(q['first'] + q['count']) // 3]]
            if not len(t) or GLOVES.get(rel[2:]) and not q['mat'].startswith('bare_arm'): continue      # an item's own finish is made for the whole of its picture
            uv = m['uv'][t].reshape(-1, 2); b = [*uv.min(0), *uv.max(0)]
            for mat in part_mats(rel, i, q): a = boxes.setdefault(group(mat), b); boxes[group(mat)] = [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])]
    for g, b in boxes.items():
        b = [np.floor(b[0] * 64 - 0.5) / 64, np.floor(b[1] * 64 - 0.5) / 64, np.ceil(b[2] * 64 + 0.5) / 64, np.ceil(b[3] * 64 + 0.5) / 64]
        b = [max(b[0], 0), max(b[1], 0), min(b[2], 1), min(b[3], 1)] if min(b[:2]) > -0.05 and max(b[2:]) < 1.05 else None; boxes[g] = b if b and (b[2] - b[0]) * (b[3] - b[1]) < 0.8 else None
    files, mats, need = {}, {}, {}
    for rel, m in todo:
        item = GLOVES.get(rel[2:]); box = {}
        for i, q in enumerate(m['parts']):
            ms = part_mats(rel, i, q); skin = q['mat'].startswith('bare_arm')
            if item and not skin: continue
            box[i] = boxes.get(group(next(iter(ms)))); need.update({x: (box[i], 'skin' if skin else 'glove' if rel[0] == 'g' else 'sleeve') for x in ms})
        geo, sk, meta, keep = arm_mesh(m, box)
        for i, q in enumerate(meta['parts']):
            mat = q.pop('mat'); q['m'] = 'skin' if mat.startswith('bare_arm') else mat if rel[0] == 'g' else i
            if item and q['m'] != 'skin':
                r = next(x for x in catalog()['weapons'][next(k for k, w in catalog()['weapons'].items() if w['defindex'] == str(item))]['bodies']['hd']['parts'] if x['mat'] == mat); q.update(left=r['left'], seedAlt=r['seedAlt'])
        n = write(rel + '.bin', bs.bundle(dict(m=meta), [('mesh', geo, 'application/octet-stream'), ('skin', sk, 'application/octet-stream')])); files[rel] = rel + '.bin'
        print('%-28s %5d of %5d triangles, %5d corners, %2d joints, %6d B' % (rel, meta['nt'], len(keep), meta['nv'], len(meta['joints']), n))
    for mat, (box, kind) in sorted(need.items()):
        z = material(mat, box, SIDE_MAX[kind]); c, s = z.pop('c'), z.pop('s'); size = z.pop('size'); kc, ks = 't/%s.avif' % sha12(c), 't/%s.avif' % sha12(s); write(kc, c); write(ks, s); mats[mat] = dict(z, c=kc, s=ks)
        print('%-34s colour %4dx%-4d %6d B, rest %4dx%-4d %-6s %6d B  %s' % (mat, *size[:2], len(c), *size[2:], z['p'], len(s), z['k']))
    return dict(files=files, mats=mats, agents=who)


def do_frames(folder, step=2):
    """Every body whole, corner by corner, and where each of its bones stands before the eye in every `step`th frame."""
    lengths(); os.makedirs(folder, exist_ok=True); L = {}; cat = catalog()['weapons']
    for k, g, bodies, d, rel in by_graph():
        pick = choices(g); C = []
        for p in [pick['idle']] + [p for p, _ in pick['draw'] + pick['inspect']]:
            sk, n = nodes(os.path.join(CLIPS, p + '.gltf')); arms = sk.pop('viewmodel'); C.append((sk, n, world(arms, 'wpn', {})))
        for b in bodies:
            hid, m = _json('unseen.json').get('%s|%s' % (k, b)), cat[k]['bodies'][b]
            if not hid or hid['nt'] != m['nt']: print('nothing is left out of', k, b); continue
            NV, NT = m['nv'], m['nt']; raw = zlib.decompress(open(os.path.join(PACK, m['mesh']), 'rb').read()); idx = np.frombuffer(raw, '<u4' if m.get('idx') == 32 else '<u2', NT * 3, NV * 22).astype(np.int64); r = rig(k, b); M = []
            for sk, n, W in C:
                held = max(sk.values(), key=lambda v: sum(x in v for x in r['bones'])); memo = {}; w = [np.broadcast_to(part_world(held, W, r['parent'], r['rest'], x, memo), (n, 4, 4)) for x in r['bones']]
                M += [[(w[i][f] @ r['un'][i])[:3].T for i in range(len(w))] for f in range(0, n, step)]
            e = os.path.join(folder, '%s.%s' % (d, b)); r['P'].reshape(-1, 3).astype('<f4')[idx].tofile(e + '.pos'); r['at'].astype('u1')[idx].tofile(e + '.at'); np.array(M).astype('<f4').tofile(e + '.m')
            np.unpackbits(np.frombuffer(base64.b64decode(hid['out']), np.uint8), bitorder='little')[:NT].astype('u1').tofile(e + '.out'); L['%s.%s' % (d, b)] = dict(key='%s|%s' % (k, b), nt=NT, bones=len(r['bones']), frames=len(M))
    json.dump(L, open(os.path.join(folder, 'list.json'), 'w'), separators=(',', ':')); print(len(L), 'bodies,', sum(x['frames'] for x in L.values()), 'frames')


def do_seen(path):
    """fp/unseen.json, from what fpcheck.js saw: {weapon|body: [triangles]}."""
    U = dict(_json('unseen.json')); seen = json.load(open(path)); n = 0
    for key, t in seen.items():
        bits = np.unpackbits(np.frombuffer(base64.b64decode(U[key]['out']), np.uint8), bitorder='little'); n += int(bits[t].sum()); bits[t] = 0
        U[key] = dict(U[key], out=base64.b64encode(np.packbits(bits, bitorder='little').tobytes()).decode())
    json.dump(U, open(os.path.join(OUT, 'unseen.json'), 'w'), separators=(',', ':')); print(n, 'triangles put back, in', sum(bool(t) for t in seen.values()), 'bodies')


def do_check(truth=None):
    """Is what the clips say what should be true of a hand that holds a weapon? In inches, over every frame of every clip."""
    lengths(); rests(); rows, listing = [], {}; hand = [JOINTS.index('hand_' + s) for s in 'LR']
    if truth: os.makedirs(truth, exist_ok=True)
    for k, g, bodies, d, rel in by_graph():
        R = [rig(k, bodies[0])]; halves = R[0]['halves']; R += [rig(k, b, R[0]['bones'][:halves]) for b in bodies[1:]]; bones = R[0]['bones'][:halves] + sorted({b for r in R for b in r['bones'][halves:]})
        pick = choices(g); out, frames, idle = [], [], None
        for kind, path in [('idle', pick['idle'])] + [('draw', p) for p, _ in pick['draw']] + [('inspect', p) for p, _ in pick['inspect']]:
            sk, n = nodes(os.path.join(CLIPS, path + '.gltf')); arms = sk.pop('viewmodel'); W = joint_world(arms, n); held = max(sk.values(), key=lambda v: sum(b in v for b in bones)); memo = {}
            B = np.stack([np.broadcast_to(part_world(held, W[:, -1], R[0]['parent'], R[0]['rest'], b, memo), (n, 4, 4)) for b in bones], 1)
            if idle is None: idle = W[0], B[0]
            far = lambda f: (np.linalg.norm(W[f][:, :3, 3] - idle[0][:, :3, 3], axis=1).max(), np.linalg.norm(B[f][:halves, :3, 3] - idle[1][:halves, :3, 3], axis=1).max())
            long = {b: float(np.linalg.norm(np.asarray(arms[b][1]) - LENGTH[b], axis=1).max()) for b, p in ARMS if p}; f = max((b for b in long if 'finger' in b), key=long.get)
            grip = [np.ptp(np.linalg.norm(W[:, h, :3, 3] - B[:, 1 if halves > 1 and s == 'L' else 0, :3, 3], axis=1)) for s, h in zip('LR', hand)]      # how much each hand's distance from what it holds changes
            rows.append(dict(rel=rel, kind=kind, clip=path.split('/')[-1], n=n, first=far(0), last=far(-1), arm=max(v for b, v in long.items() if 'finger' not in b and not b.startswith('armUpper')), finger=long[f], which=f, left=grip[0], right=grip[1]))
            at = np.arange(0, n, 3); frames.append(len(at)); out.append(np.concatenate([W[at], B[at]], 1)[:, :, :3].transpose(0, 1, 3, 2).astype('<f4').tobytes())
        if truth: listing[rel] = dict(frames=frames, joints=len(JOINTS), bones=bones); open(os.path.join(truth, rel[2:]), 'wb').write(b''.join(out))
    if truth: json.dump(listing, open(os.path.join(truth, 'list.json'), 'w'), separators=(',', ':'))
    of = lambda kind, f: np.array([f(r) for r in rows if r['kind'] == kind or not kind]); say = lambda what, v: print('  %-72s median %.3f  p90 %.3f  most %.3f' % (what, np.median(v), np.percentile(v, 90), v.max()))
    print(len(rows), 'clips,', sum(r['n'] for r in rows), 'frames, of', len({r['rel'] for r in rows}), 'files. Idles that move:', ' '.join(r['clip'] for r in rows if r['kind'] == 'idle' and r['n'] > 1) or 'none')
    say("inspect's first frame: the joint furthest from the idle", of('inspect', lambda r: r['first'][0])); say("inspect's last frame", of('inspect', lambda r: r['last'][0])); say("draw's last frame", of('draw', lambda r: r['last'][0]))
    say("the weapon itself, inspect's first frame", of('inspect', lambda r: r['first'][1])); say("the weapon itself, inspect's last frame", of('inspect', lambda r: r['last'][1])); say("the weapon itself, draw's last frame", of('draw', lambda r: r['last'][1]))
    say('forearm, wrist: off its own length, any frame', of('', lambda r: r['arm'])); say("a finger's joint: off its own place, any frame", of('', lambda r: r['finger'])); say("the right hand's distance from the weapon, how much it changes, inspects", of('inspect', lambda r: r['right']))
    for title, test in (('more than half an inch from the idle where it should meet it:', lambda r: r['kind'] != 'idle' and max(r['last'][0], r['first'][0] if r['kind'] == 'inspect' else 0) > 0.5), ("a finger's joint more than a tenth of an inch out of its place:", lambda r: r['finger'] > 0.1), ('the right hand lets go in an inspect (more than an inch):', lambda r: r['kind'] == 'inspect' and r['right'] > 1)):
        print(title)
        for r in rows:
            if test(r): print('   %-14s %-30s first %.2f  last %.2f  finger %.2f %s  right hand %.2f' % (r['rel'][2:-4], r['clip'], r['first'][0], r['last'][0], r['finger'], r['which'], r['right']))


def sha12(b): return hashlib.sha256(b).hexdigest()[:12]


def main():
    args = sys.argv[1:]
    took = lambda n: args[args.index(n) + 1] if n in args else None
    if args[:1] == ['check']: return do_check(took('--truth'))
    if args[:1] == ['unseen']: return do_frames(took('--frames')) if '--frames' in args else do_seen(took('--seen'))
    site = os.path.join(bs.HERE if hasattr(bs, 'HERE') else HERE, '..', '..', '..', '..', 'wwwroot', 'r', '1', 'f')
    global UNSEEN
    if '--unseen' in args: i = args.index('--unseen'); UNSEEN = args[i + 1]; del args[i:i + 2]
    if '--site' in args: i = args.index('--site'); site = args[i + 1]; del args[i:i + 2]
    what = args or ['weapons', 'knives', 'arms', 'index']; ip = os.path.join(OUT, 'parts.json'); P = json.load(open(ip)) if os.path.exists(ip) else {}
    new = {k: f() for k, f in (('weapons', do_weapons), ('knives', do_knives), ('arms', do_arms)) if k in what}
    if os.path.exists(ip): P = json.load(open(ip))      # another run may have done another part meanwhile
    P.update(new)
    if 'knives' in what or 'arms' in what:      # the knives' pictures: csgo_weapon keeps roughness and metalness in one picture
        for side, r in P['knives'].items():
            z = material(r['m'], None, 512); c, s = z.pop('c'), z.pop('s'); z.pop('size'); kc, ks = 't/%s.avif' % sha12(c), 't/%s.avif' % sha12(s); write(kc, c); write(ks, s); P.setdefault('knifemats', {})[r['m']] = dict(z, c=kc, s=ks)
    if MISSING: P['missing'] = sorted(set(P.get('missing', [])) | MISSING)
    os.makedirs(OUT, exist_ok=True); json.dump(P, open(ip, 'w'), separators=(',', ':'))
    if 'index' in what: do_index(P, os.path.abspath(site))


def do_index(P, site):
    """The site's copy: every file under a name that says what is in it, and now.json, which says which of them is the index."""
    lengths(); rests(); os.makedirs(site, exist_ok=True); names, total = {}, {}

    def put(rel):
        if rel not in names:
            b = open(os.path.join(OUT, rel), 'rb').read(); stem, end = rel.rsplit('.', 1); names[rel] = '%s.%s.%s' % (stem, sha12(b), end) if not stem.startswith('t/') else rel
            p = os.path.join(site, names[rel]); os.makedirs(os.path.dirname(p), exist_ok=True); open(p, 'wb').write(b); total.setdefault(rel[0], []).append(len(b))
        return names[rel]
    A = P['arms']; mats = {k: dict(m, c=put(m['c']), s=put(m['s'])) for k, m in {**A['mats'], **P['knifemats']}.items()}
    parent = [NAMES.index(p) if p else -1 for _, p in ARMS] + [JOINTS.index(p) for _, p in EXTRA]
    at = [None if p is None else np.round(LENGTH[b], 4).tolist() for b, p in ARMS] + [[REST[b], 0, 0] for b, _ in EXTRA]
    tw = [[JOINTS.index(b), JOINTS.index('hand_' + b[-1]), TWIST[b[:-2]]] for b, _ in EXTRA if b[:-2] in TWIST]
    idx = dict(v=1, rate=RATE, steps=[STEP_Q, STEP_F, STEP_T], bones=dict(n=len(NAMES), parent=parent, at=at, twist=tw, from_=TWIST_FROM, hands=[JOINTS.index('hand_L'), JOINTS.index('hand_R')], fine=[int('finger' not in b) for b in NAMES]),
               weapons={d: {b: put(f) for b, f in w.items()} for d, w in P['weapons'].items()}, knives={s: dict(a=put(r['a']), g=put(r['g']), m=r['m']) for s, r in P['knives'].items()},
               gloves={k[2:]: put(f) for k, f in A['files'].items() if k[0] == 'g'}, items={str(d): n for n, d in GLOVES.items() if d}, sleeves={k[2:]: put(f) for k, f in A['files'].items() if k[0] == 's'},
               mats=mats, agents=[dict(a, **({'s': a['s'][2:]} if 's' in a else {})) for a in A['agents']])
    bare = _json('fp/bare.json') if os.path.exists(os.path.join(OUT, 'bare.json')) else {}
    for a in idx['agents']:
        n, of = bare.get(a['g'] + ',' + a.get('s', ''), (1, 1))
        if n < of * 0.01: a['c'] = 1      # covered: his skin is in view for a moment of a draw or two (fpcheck.js: window.bare), and its pictures are not worth asking for
    defs = {}
    for a in agents(True): defs.setdefault(a[0], []).append(a[3])
    for a in idx['agents']: a.pop('d', None); a['defs'] = defs[a['id']]      # the items this agent is sold as
    b = json.dumps(idx, separators=(',', ':'), ensure_ascii=False).encode(); name = 'index.%s.json' % sha12(b); open(os.path.join(site, name), 'wb').write(b)
    held = sorted([int(d) for d in idx['weapons']] + [int(d) for d in idx['items']]); open(os.path.join(site, 'now.json'), 'w').write(json.dumps(dict(index=name, held=held), separators=(',', ':')))
    keep = {os.path.join(site, n) for n in names.values()} | {os.path.join(site, name), os.path.join(site, 'now.json')}
    for f in glob.glob(os.path.join(site, '**', '*'), recursive=True):
        if os.path.isfile(f) and f not in keep: os.remove(f)      # an earlier run's
    for k, v in sorted(total.items()): print(k, len(v), 'files,', sum(v), 'bytes, median', int(np.median(v)), 'most', max(v))
    if os.path.exists(os.path.join(site, '..', 'set.json')): subprocess.run([sys.executable, '-I', '-B', os.path.join(HERE, 'setting.py'), os.path.dirname(site), '--hands'], check=True)      # the page's own list names the index
    print(len(idx['agents']), 'agents;', len(held), 'items with a view:', *held)
    print('index', len(b), 'B,', len(zlib.compress(b, 9)), 'compressed;', 'not on disk:', P.get('missing'))


if __name__ == '__main__':
    main()
