"""The pack as a page would be sent it: a few small files per item, instead of the bench's whole
catalogue and PNGs.

    python -I tools/build_site.py <pack> <render dir> <out dir> [--items 7_44,9_344 | --bench] [--keep] [--jobs N] [--cache <dir>]

It all goes in <out dir>/<FORMAT>/: raise FORMAT with any change that the site's script as it was could
not read, and leave the old folder where it is for the tabs that are still open.

What one item reads (site/siteloader.js is the other half of this):

    i/<defindex>_<paintindex>.json   which files
    scene.bin                        the icon scene's reflections, the wear and grime pictures: once per visitor
    w/<weapon>.<body>.bin            the body: mesh, its materials' textures, camera and lights
    w/<weapon>.<body>.pos.bin        the body's spray positions, for the finishes that project a pattern
    k/<paintindex>.bin               the finish: its record, paint values and textures
    h/<paintindex>.bin               its artwork at the size the game has it (tools/sharp.py), where that shows: for
                                     someone who looks closely, after the first frame (the list's h)
    i/<defindex>_0.json              the same with no finish: a vanilla knife, a stock gun (tools/bare.py), on the
                                     body's own files, and k/0.bin or, where the bare weapon has a colour
                                     picture of its own, k/0.<defindex>.bin
    st.bin                           the StatTrak counter (tools/stattrak.py): only a StatTrak item asks for it
    n/plate.bin                      the name tag (tools/nametag.py): only an item with a name asks for it; its
                                     address is in the item's list (l)
    c/<charm>.json, c/m/, c/t/       a charm's record, its shape and its pictures (tools/charms.py): only an item with one asks

A file has the hash of what is in it in its name, before its ending (w/7.hd.3fa9c1d0b2e4.bin), so whatever
serves it may call it good for ever. Those that others are found by cannot: the .json of an item, a
sticker and a charm, to be asked after each time, and scene.bin, which index.html names with a ?v=.
To put a new build up, send the .json last: they name the rest. Files an older build named may stay.
A whole build clears out the ones it has no use for; --keep leaves them.

A .bin is  'SKB1' | u32 length | JSON header | payload, the header naming each payload file
as [offset, length, mime]. A picture with transparency is two, its colour and then its
transparency as a grey picture of its own (two), because Safari gives no colour back where a
picture is transparent, and here that is data: a fifth entry gives the second one's length, and
a picture that is a file of its own has it in its address (?a=). Textures are AVIF at a size and quality chosen per kind of map
(ROLE below: measured against renders from the PNGs, see notes.json); the few maps that are
read unfiltered stay lossless. A mesh is quantised, less the triangles nobody can see
(tools/unseen.mjs), walked from each triangle to one beside it, and each corner stored as what
a guess from that neighbour leaves over (lay, guessed), in byte planes, deflated.

Encoded textures are kept by name and setting (--cache; <out dir>/.cache if not given), so a
second run encodes nothing.
"""
import base64, hashlib, io, json, os, shutil, struct, sys, zlib, statistics as st
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from PIL import Image

# kind of map -> (largest side, AVIF quality); None for lossless. 'xy': a normal map, sent as its two
# directions one over the other in a single channel, the third worked out again where it is read
# (siteloader.js: _fill). Colour-coding them as a picture costs twice the bytes for the same error.
ROLE = {
    'base': (512, 45), 'ao': (512, 58), 'exponent': (512, 50), 'masks': (512, 45), 'occ': (512, 45), 'normal': (1024, 54, 'xy'),
    'pattern': (512, 70), 'rmp': (512, 58), 'ov': (512, 60), 'ovMask': (512, 58), 'ramp': (256, 85), 'glitter': None,
    'wear': (1024, 40), 'grunge2': (256, 45),
    'nt.color': (512, 60), 'nt.rm': (256, 55),
    'st.color': (256, 55), 'st.rm': (256, 55), 'st.ao': (256, 58),
    'glove.map': (512, 62), 'glove.normal': (512, 76), 'glove.layer': (256, 58), 'glove.layernormal': (256, 74), 'glove.id': None,
}
POS_BITS, UV_BITS, NRM_BITS = 14, 13, 11
FORMAT = 1      # and in wwwroot/index.html (#skin3d-scene)
G_ID = {'TintId'}
G_NORMAL = {'Normal', 'SurfaceNormal', 'SubstrateNormal'}


def sha(b): return hashlib.sha256(b).hexdigest()


# ---- textures ---------------------------------------------------------------------------------

def shrink(im, side):
    if max(im.size) <= side: return im
    f = max(im.size) // side
    bands = [b.reduce(f) for b in im.split()]          # per channel: resizing RGBA as one premultiplies
    return bands[0] if len(bands) == 1 else Image.merge(im.mode, bands)


# a grey picture encoded to be exact, as the encoder does a transparency channel, and not to look right: twice the error otherwise
DATA = dict(subsampling='4:0:0', advanced=dict(tune='psnr'))


def two(im, path, how, grey=None):
    """Write `im` with PIL's settings `how`: one with transparency as two pictures, the second of them the
    transparency alone (settings `grey`), the second's length after them both (halves takes it off again)."""
    if im.mode == 'LA': im = im.convert('RGBA')
    a = im.getchannel('A') if im.mode == 'RGBA' else None; b = io.BytesIO(); c = io.BytesIO()
    (im if a is None else im.convert('RGB')).save(b, **how)
    if a is not None and a.getextrema()[0] < 255: a.save(c, **(grey or (dict(how, **DATA) if how['format'] == 'AVIF' else how)))
    with open(path, 'wb') as f: f.write(b.getvalue() + c.getvalue() + struct.pack('<I', len(c.getvalue())))


def halves(path):
    """-> (the picture's bytes, how many at their end are its transparency)"""
    b = open(path, 'rb').read(); return b[:-4], struct.unpack('<I', b[-4:])[0]


def encode(job):
    src, dst, spec = job
    if os.path.exists(dst): return
    with Image.open(src) as im:
        im.load()
        if im.mode == 'P': im = im.convert('RGBA')
        tmp = dst + '.tmp'
        if spec is None or max(im.size) <= 8:
            two(im, tmp, dict(format='PNG', optimize=True))
        else:
            im = shrink(im, spec[0])
            if spec[2:]: x, y = im.split()[:2]; im = Image.new('L', (im.width, im.height * 2)); im.paste(x, (0, 0)); im.paste(y, (0, x.height))
            two(im, tmp, dict(format='AVIF', quality=spec[1], speed=5, subsampling='4:0:0' if im.mode == 'L' else '4:4:4'))
        os.replace(tmp, dst)


EXACT = dict(format='WEBP', lossless=True, method=6)


def encode_sticker(job):
    """A sticker's pictures. c: its colour, whose alpha is its shape. That half was more than the
    colour until it was lossy too; what is nearly clear or nearly solid in it is taken for quite so
    where it is read (siteloader.js: ends), or a ghost of the picture's corners shows. n: its relief with
    roughness in alpha. x: its effects mask. h: its spectrum (no alpha: it is empty in the
    game's file, and an encoder may drop the colour under it). s: the wear's scratches, one
    channel, and noise: small, a sticker is a few dozen pixels across. g: the glitter's facets,
    read texel by texel, so lossless."""
    src, dst, kind = job
    with Image.open(src) as im:
        im.load(); tmp = dst + '.tmp'; avif = lambda q, s='4:4:4': dict(format='AVIF', quality=q, speed=5, subsampling=s)
        if kind == 'c': two(shrink(im.convert('RGBA'), 512), tmp, avif(45, '4:2:0'), dict(avif(85), **DATA))
        elif kind == 'n': two(shrink(im.convert('RGBA'), 256), tmp, avif(70))
        elif kind == 'x': two(shrink(im.convert('RGBA'), 256), tmp, avif(60))
        elif kind == 'h': two(im.convert('RGB'), tmp, avif(80))
        elif kind == 's': two(shrink(im.convert('RGBA').split()[0], 256), tmp, avif(60, '4:0:0'))
        else: two(im.convert('RGBA'), tmp, EXACT, EXACT)
        os.replace(tmp, dst)


# a charm's pictures: c its colour, r its roughness, metalness and effects mask, n its normals (two channels), a its
# occlusion, t where its pattern colours it, d a pattern laid over it, w what the slab tells the sticker in it; g the glitter's facets, read texel by texel
CHARM = dict(w=(512, 70), c=(512, 62), r=(512, 60), n=(512, 78), a=(512, 55), t=(512, 60), d=(512, 62), g=None)


def encode_charm(job):
    src, dst, kind = job
    with Image.open(src) as im:
        im.load(); tmp = dst + '.tmp'
        if kind == 'g': im.convert('RGB').save(tmp, 'WEBP', lossless=True, method=6)
        else:
            im = im.convert('RGBA').split()[0] if kind in 'at' else im.convert('RGB')          # no alpha: none of them has a use for it, and some have it empty
            shrink(im, CHARM[kind][0]).save(tmp, 'AVIF', quality=CHARM[kind][1], speed=5, subsampling='4:0:0' if kind in 'at' else '4:4:4')
        os.replace(tmp, dst)


def charm_shape(raw, sh):
    """A charm's shape (tools/charms.py: floats in inches) as the weapons' meshes are kept: -> (bytes, what is needed to read them)."""
    n, ni = sh['nv'], sh['ni']; two = bool(sh.get('uv2')); f = np.frombuffer(raw, '<f4', n * (10 if two else 8)); idx = np.frombuffer(raw, '<u2', ni, n * (40 if two else 32))
    pos, nrm, uv, uv2 = f[:n * 3].reshape(n, 3), f[n * 3:n * 6].reshape(n, 3), f[n * 6:n * 8].reshape(n, 2), f[n * 8:].reshape(-1, 2)
    order = np.full(n, -1, np.int64); seen = 0; codes = bytearray()
    for v in idx.tolist():
        if order[v] < 0: order[v] = seen; seen += 1; codes.append(0)
        else:
            x = seen - order[v]
            while x >= 128: codes.append((x & 127) | 128); x >>= 7
            codes.append(x)
    assert seen == n, 'a vertex no triangle names'
    inv = np.argsort(order); lo, hi, ulo, uhi = pos.min(0), pos.max(0), uv.min(0), uv.max(0)
    q = lambda a, a0, a1, bits: np.round((a.astype(np.float64) - a0) / np.maximum(a1 - a0, 1e-9) * ((1 << bits) - 1)).astype(np.int64)
    geo = planes(q(pos[inv], lo, hi, POS_BITS)) + planes(q(uv[inv], ulo, uhi, UV_BITS)) + planes(octenc(nrm[inv], NRM_BITS)) + (planes(q(uv2[inv], uv2.min(0), uv2.max(0), UV_BITS)) if two else b'') + bytes(codes)
    num = lambda a: [round(float(v), 5) for v in a]
    return deflate(geo), dict(q=[POS_BITS, UV_BITS, NRM_BITS], pmin=num(lo), pmax=num(hi), umin=num(ulo), umax=num(uhi), **(dict(uv2=[num(uv2.min(0)), num(uv2.max(0))]) if two else {}))


class Textures:
    def __init__(self, pack, cache):
        self.pack, self.cache, self.jobs, self.where = pack, cache, [], {}

    def want(self, name, role):
        """Register pack texture `name` for `role`; returns the key its bytes are filed under."""
        f = name.split('#')[0]
        if f in self.where: return f
        spec = ROLE[role]
        tag = 'x' if spec is None else '.'.join(map(str, spec))
        dst = os.path.join(self.cache, '%s.%s' % (f[:-4], tag))
        self.where[f] = (dst, spec)
        self.jobs.append((os.path.join(self.pack, 'tex', f), dst, spec))
        return f

    def run(self, workers):
        todo = [j for j in self.jobs if not os.path.exists(j[1])]
        if todo:
            print('encoding %d textures (%d cached)' % (len(todo), len(self.jobs) - len(todo)), flush=True)
            with ProcessPoolExecutor(workers) as ex: list(ex.map(encode, todo, chunksize=8))

    def blob(self, f):
        dst, spec = self.where[f]
        return kept(dst, 1 if spec and spec[2:] else 0)


def kept(path, xy=0):
    """An encoded texture as a bundle takes it."""
    b, a = halves(path); png = b[:4] == b'\x89PNG'
    return (b, 'image/png' if png else 'image/avif') + ((0, a) if a else (1,) if xy and not png else ())


# ---- meshes -----------------------------------------------------------------------------------

def zig(a):
    a = a.astype(np.int64)
    return ((a << 1) ^ (a >> 63)).astype(np.uint16)


def planes(a):
    """Differences down each column, zigzagged, as a low-byte plane then a high-byte plane per column."""
    d = zig(np.diff(a.astype(np.int64), axis=0, prepend=0))
    return b''.join((d[:, c] & 255).astype(np.uint8).tobytes() + (d[:, c] >> 8).astype(np.uint8).tobytes() for c in range(d.shape[1]))


def deflate(b):
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    return c.compress(b) + c.flush()


def octenc(n, bits):
    n = n.astype(np.float64); n /= np.maximum(np.abs(n).sum(1, keepdims=True), 1e-9)
    x, y, neg = n[:, 0].copy(), n[:, 1].copy(), n[:, 2] < 0
    ox = (1 - np.abs(y)) * np.where(x >= 0, 1, -1); oy = (1 - np.abs(x)) * np.where(y >= 0, 1, -1)
    x[neg], y[neg] = ox[neg], oy[neg]
    m = (1 << (bits - 1)) - 1
    return np.stack([np.round(x * m), np.round(y * m)], 1).astype(np.int64)


def requant(a, bits): return np.round(a.astype(np.float64) / 65535 * ((1 << bits) - 1)).astype(np.int64)


def walk(tri, runs):
    """The triangles of each run (first, count) in an order where each, where it can, touches one just before it."""
    out = []
    for first, n in runs:
        t = tri[first:first + n].tolist(); at = {}; done = bytearray(n)
        for i, (x, y, z) in enumerate(t):
            for e in ((x, y), (y, z), (z, x)): at.setdefault((min(e), max(e)), []).append(i)
        for s in range(n):
            stack = [s]
            while stack:
                i = stack.pop()
                if done[i]: continue
                done[i] = 1; x, y, z = t[i]; out.append(t[i])
                for e in ((z, x), (y, z), (x, y)): stack += [k for k in at[(min(e), max(e))] if not done[k]]
    return out


BACK = 16     # how many triangles back siteloader.js looks for the one next door


def lay(tri):
    """Triangles -> (codes, the old number of each corner in its new order, what each is guessed from).
    A corner's code is 0 for the next new one, else how far back from it. A new one that closes a
    triangle on an edge (a, b) of one of the last few is guessed at a + b - that one's third corner
    (o): the parallelogram, which on a smooth surface is close. Without one, at the middle of the
    edge; the second of a triangle at the first; the first of all at the corner before it. The
    reader works all that out again from the codes, so nothing about it is sent."""
    new, codes, how, last = {}, bytearray(), [], []
    for t in tri:
        old = [v in new for v in t]
        if sum(old) == 2: r = old.index(False); t = t[r + 1:] + t[:r + 1]      # the same way round, its new corner last
        for j, v in enumerate(t):
            if v in new:
                x = len(new) - new[v]
                while x >= 128: codes.append((x & 127) | 128); x >>= 7
                codes.append(x); continue
            a, b, o = (t[0], -1, -1) if j else (-1, -1, -1)
            if j == 2:
                b = t[1]; n = next((n for n in reversed(last) if a in n and b in n), None)
                if n: o = next(x for x in n if x != a and x != b)
            codes.append(0); how.append((v, a, b, o)); new[v] = len(new)
        last = last[1 - BACK:] + [t]
    return bytes(codes), np.array(how)


def guessed(a, how):
    """Columns of whole numbers below 2^15, as what their guess leaves over (mod 2^16, zigzagged; a low-byte plane then a high-byte plane each)."""
    a = a.astype(np.int64); v, p, q, o = how.T; before = np.concatenate([v[:1], v[:-1]])
    g = np.where((p < 0)[:, None], a[before], np.where((q < 0)[:, None], a[p], np.where((o < 0)[:, None], (a[p] + a[q]) >> 1, a[p] + a[q] - a[o]))); g[0] = 0
    d = ((a[v] - g + 32768) & 65535) - 32768; z = zig(d) & 65535
    return b''.join((z[:, c] & 255).astype(np.uint8).tobytes() + (z[:, c] >> 8).astype(np.uint8).tobytes() for c in range(z.shape[1]))


def even(a, lo, hi):
    """Positions over a box -> whole numbers of one step on all three axes, the longest side having POS_BITS of them (siteloader.js: spread)."""
    ext = np.asarray(hi, float) - np.asarray(lo, float)
    return np.round(a.astype(np.float64) / 65535 * ext / max(ext.max(), 1e-9) * ((1 << POS_BITS) - 1)).astype(np.int64)


def mesh(pack, meta, grp=None, out=None):
    """-> dict(geo, pos: the spray's positions, how, inv: the old number of each corner in its new
    order, cuts, parts, nv, nt) for one body of the pack.
    grp: for a body that is held as two halves (tools/inhand.py), which half each corner is of.
    Each part's triangles are then put the right hand's first, and `cuts` says how many indices
    of each part those are, so the renderer can place the halves apart with two draws a part.
    out: the triangles to leave out (tools/unseen.mjs), True for each."""
    raw = zlib.decompress(open(os.path.join(pack, meta['mesh']), 'rb').read()); NV, NT = meta['nv'], meta['nt']
    u16 = np.frombuffer(raw, '<u2', NV * 11)
    pos, uv, obj = u16[:NV * 3].reshape(NV, 3), u16[NV * 3:NV * 5].reshape(NV, 2), u16[NV * 8:NV * 11].reshape(NV, 3)
    nrm = np.frombuffer(raw, '<i2', NV * 3, NV * 10).reshape(NV, 3)
    idx = np.frombuffer(raw, '<u4' if meta.get('idx') == 32 else '<u2', NT * 3, NV * 22).astype(np.int64).reshape(-1, 3)
    keep = np.ones(NT, bool) if out is None else ~out
    tri, runs, parts, cuts, at = [], [], [], None if grp is None else [], 0
    for p in meta['parts']:
        a, n = p.get('first', 0) // 3, p.get('count', NT * 3) // 3; t = idx[a:a + n][keep[a:a + n]]; g = None if grp is None else grp[t[:, 0]]
        halves = [t] if g is None else [t[g == 0], t[g != 0]]
        if g is not None: cuts.append(len(halves[0]) * 3)
        parts.append(dict(p, first=at * 3, count=len(t) * 3))
        for h in halves: runs.append((at, len(h))); tri.append(h); at += len(h)
    tri = np.concatenate(tri); codes, how = lay(walk(tri, runs)); inv = how[:, 0]
    geo = guessed(even(pos, meta['pmin'], meta['pmax']), how) + guessed(requant(uv, UV_BITS), how) + guessed(octenc(nrm / 32767.0, NRM_BITS), how) + codes
    return dict(geo=deflate(geo), pos=deflate(guessed(even(obj, meta['omin'], meta['omax']), how)), how=how, inv=inv, cuts=cuts, parts=parts, nv=len(inv), nt=at)


# ---- the scene's reflections ------------------------------------------------------------------

def env_pyramid(render, scene):
    """The reflection picture's eight layers, each at the smallest size that still gives it back
    to within half a percent of the range, square-root encoded in 8 bits, stacked in one picture."""
    e = scene['env']; W, H, Ln = e['width'], e['height'], e['layers']
    a = np.asarray(Image.open(os.path.join(render, e['file'])).convert('RGB')).astype(np.float64)
    n = H * Ln; col, ex = a[:n], a[n:2 * n, :, 0]
    lin = col * (2.0 ** (ex - 128) / 255)[..., None]
    top = float(lin.max()); rects, rows, y = [], [], 0
    for L in range(Ln):
        layer = lin[L * H:(L + 1) * H]; enc = np.sqrt(layer / top)
        pick = None
        for f in (16, 8, 4, 2, 1):
            w, h = W // f, H // f
            small = np.asarray(Image.fromarray((enc * 255 + 0.5).astype(np.uint8)).resize((w, h), Image.BOX)) if f > 1 else (enc * 255 + 0.5).astype(np.uint8)
            back = np.asarray(Image.fromarray(small).resize((W, H), Image.BILINEAR)).astype(np.float64) / 255
            err = np.sqrt((((back ** 2) * top - layer) ** 2).mean()) / top
            if err < 0.005 or f == 1: pick = (small, w, h, err); break
        small, w, h, err = pick
        rects.append([0, y, w, h]); rows.append(small); y += h
    sheet = np.zeros((y, W, 3), np.uint8)
    for (x0, y0, w, h), img in zip(rects, rows): sheet[y0:y0 + h, :w] = img
    b = io.BytesIO(); Image.fromarray(sheet).save(b, 'AVIF', quality=90, speed=4, subsampling='4:4:4')      # 8 KB for lossless WebP's 33; the glossiest knife moves by a tenth of a level
    return b.getvalue(), dict(width=W, height=H, layers=Ln, norm=e['norm'], max=top, rects=rects)


# ---- bundles ----------------------------------------------------------------------------------

def bundle(header, files):
    """files: [(name, bytes, mime, 1 for a normal map sent as 'xy', how many bytes at the end are its transparency)] -> the .bin"""
    at, table, payload = 0, {}, []
    for name, b, *what in files:
        table[name] = [at, len(b) - (what[2] if what[2:] else 0)] + what; at += len(b); payload.append(b)
    h = json.dumps(dict(header, files=table), separators=(',', ':')).encode()
    return b'SKB1' + struct.pack('<I', len(h)) + h + b''.join(payload)


def main():
    pack, render, out = sys.argv[1:4]; args = sys.argv[4:]
    workers = int(args[args.index('--jobs') + 1]) if '--jobs' in args else None
    cat = json.load(open(os.path.join(pack, 'catalog2.json')))
    J = lambda n: json.load(open(os.path.join(render, n)))
    paint, rig, era, cams, fits, scene = J('cs2paint.json')['kits'], J('iconrig.json'), J('iconera.json'), J('iconcams.json'), J('iconfit.json'), J('iconscene.json')
    # how each weapon's own material goes over from dull to metal, where not as most do (cs2paint.json: bias)
    bias = J('cs2paint.json').get('bias') or {}
    for w in cat['weapons'].values():
        for b in (w.get('bodies') or {}).values():
            for p in b['parts']:
                if bias.get(p['mat']): p['mb'] = bias[p['mat']]
    S = cat['shared']
    pairs = [(wk, str(k)) for wk, w in cat['weapons'].items() for k in w.get('skins', []) if str(k) in cat['kits'] and w.get('bodies')]
    # paint index 0: every gun and knife with no finish on it
    bp = os.path.join(pack, 'bare.json'); bare = json.load(open(bp)) if os.path.exists(bp) else None
    if bare:
        cat['kits']['0'] = bare['kit']; paint['0'] = bare['paint']
        for wb, row in bare['base'].items():
            wk, b = wb.split('|')
            for p, name in zip(cat['weapons'][wk]['bodies'][b]['parts'], row):
                if name: p['bare'] = name
        pairs += [(wk, '0') for wk, w in cat['weapons'].items() if w.get('cls') != 'glove' and w.get('bodies')]
    whole = len(pairs)
    if '--items' in args:
        keep = set(args[args.index('--items') + 1].split(','))
        pairs = [(wk, k) for wk, k in pairs if '%s_%s' % (cat['weapons'][wk]['defindex'], k) in keep]
    elif '--bench' in args:
        keep = {(i['weapon'], i['kit']) for i in J('data/items.json')['items']}
        pairs = [p for p in pairs if p in keep]
    cache = args[args.index('--cache') + 1] if '--cache' in args else os.path.join(out, '.cache'); os.makedirs(cache, exist_ok=True)
    out = os.path.join(out, str(FORMAT))
    for d in ('w', 'k', 'i'): os.makedirs(os.path.join(out, d), exist_ok=True)
    T = Textures(pack, cache)
    cq = lambda kid: paint.get(kid) or paint.get(cat['kits'][kid].get('twin', ''))
    body_of = lambda w, k: 'hd' if (k.get('legacy') is False and 'hd' in w['bodies']) else ('legacy' if 'legacy' in w['bodies'] else 'hd')

    # what each body and each finish reads (SkinRenderer.setItem); a finish's own masks, normal
    # and occlusion stand in for its weapon's on the main material
    own = lambda wk, kid, b: '0.%s' % cat['weapons'][wk]['defindex'] if kid == '0' and any(p.get('bare') for p in cat['weapons'][wk]['bodies'][b]['parts']) else kid      # which file of k/
    bodies, kits = {}, {}
    for wk, kid in pairs:
        w, k = cat['weapons'][wk], cat['kits'][kid]; glove = w.get('cls') == 'glove'; b = body_of(w, k)
        bt = bodies.setdefault((wk, b), set()); kt = kits.setdefault(own(wk, kid, b), set())
        if glove:
            for g in ('glove2', 'glove3'):
                for key, v in (k.get(g) or {}).get('t', {}).items():
                    lay = isinstance(v, list); nm = key in G_NORMAL or 'Normal' in key
                    role = 'glove.id' if key in G_ID else ('glove.layernormal' if nm else 'glove.layer') if lay else ('glove.normal' if nm else 'glove.map')
                    for n in (v if lay else [v]):
                        if n: kt.add(T.want(n, role))
            continue
        recs = w['bodies'][b]['parts']; main_i = next((i for i, p in enumerate(recs) if p.get('paint')), 0)
        for i, p in enumerate(recs):
            X = p.get('tex') or {}
            for key in ('ao', 'base', 'exponent', 'normal', 'masks') if p.get('paint') else ('ao', 'base', 'exponent', 'normal'):
                if X.get(key): bt.add(T.want(X[key], key))
            if p.get('paint') and X.get('occ'): bt.add(T.want(X['occ'], 'occ'))
            if kid == '0' and p.get('bare'): kt.add(T.want(p['bare'], 'base'))
        for key, role in (('pattern', 'pattern'), ('masks', 'masks'), ('normal', 'normal'), ('ao', 'occ'), ('rmp', 'rmp'), ('ov', 'ov'), ('ovMask', 'ovMask'), ('ramp', 'ramp'), ('wear', 'wear'), ('grunge2', 'grunge2')):
            if k.get(key): kt.add(T.want(k[key], role))
        if (cq(kid) or {}).get('glit'): kt.add(T.want(S['glitter'], 'glitter'))
    shared = [T.want(S['wear'], 'wear'), T.want(S['grunge2'], 'grunge2')]
    T.run(workers)

    written = {}
    def put(rel, data, named=True):      # named: by its contents
        h = sha(data)[:12]
        if named: stem, end = rel.rsplit('.', 1); rel = '%s.%s.%s' % (stem, h, end)
        p = os.path.join(out, rel)
        if not (os.path.exists(p) and os.path.getsize(p) == len(data) and open(p, 'rb').read() == data): open(p, 'wb').write(data)
        written[rel] = len(data); return rel if named else '%s?v=%s' % (rel, h)
    tex = lambda names: [(f,) + T.blob(f) for f in sorted(names)]

    envb, env = env_pyramid(render, scene)
    scene_url = put('scene.bin', bundle(dict(scene=dict(env=env, ambient=scene['ambient'], white=scene['white']), shared=dict(wear=S['wear'], grunge2=S['grunge2'], glitter=S['glitter'])),
                                        [('env', envb, 'image/avif')] + tex(shared)), named=False)
    g3 = {}
    for fs in ('tint', 'plain'):
        g3[fs] = put('glove3.%s.fs.txt' % fs, open(os.path.join(render, 'glove3.%s.fs.txt' % fs), 'rb').read())

    # the StatTrak counter: one small bundle for every weapon, and each body's mount point in that body's own header
    stp = os.path.join(pack, 'stattrak', 'stattrak.json'); stk = json.load(open(stp)) if os.path.exists(stp) else None; st_url = None
    if stk:
        sd, files = os.path.dirname(stp), [('mesh', open(os.path.join(os.path.dirname(stp), 'mesh.bin'), 'rb').read(), 'application/octet-stream')]
        for key, name in stk['tex'].items():
            spec = ROLE.get('st.' + key); dst = os.path.join(cache, name[:-4] + ('.x' if spec is None else '.%d.%d' % spec))
            encode((os.path.join(sd, name), dst, spec)); files.append((name,) + kept(dst))
        st_url = put('st.bin', bundle(dict(mesh=stk['mesh'], materials=stk['materials'], tex=stk['tex']), files))
    # the name tag: one small bundle for every weapon, each one's mount points with it, as few items have a name
    ntp, plate, nt = os.path.join(pack, 'nametag', 'nametag.json'), None, dict(mounts={})
    if os.path.exists(ntp):
        nt, nd = json.load(open(ntp)), os.path.dirname(ntp); os.makedirs(os.path.join(out, 'n'), exist_ok=True); files = [('mesh', open(os.path.join(nd, 'mesh.bin'), 'rb').read(), 'application/octet-stream')]
        for key, name in nt['tex'].items():
            spec = ROLE['nt.' + key]; dst = os.path.join(cache, name[:-4] + '.%d.%d' % spec); encode((os.path.join(nd, name), dst, spec)); files.append((name,) + kept(dst))
        plate = put('n/plate.bin', bundle(dict(layout=nt['mesh'], mounts=nt['mounts'], left=nt['left'], text=nt['text'], tex=nt['tex']), files))
    mount = lambda wk, b: ((stk or {}).get('mounts', {}).get(wk) or {}).get(b)
    ihp = os.path.join(pack, 'inhand.json'); held = json.load(open(ihp)) if os.path.exists(ihp) else {}     # tools/inhand.py: how the game holds each body

    # ---- stickers (tools/stickers.py; drawn by SkinRenderer._stkDraw). A sticker is a short record under its own
    # id (s/<id>.json) naming its pictures (s/t/...: many stickers share one, so each is its own file), asked for
    # only by an item that wears it; what they all share is the game's sticker block, a text file whose first line
    # also names the wear's scratches and the glitter's facets (asked for by a worn or a glitter sticker only);
    # and each body's slots, second UV set and mask ride with the body (below). An item's list names the last
    # two and a version for the records (x): a record cannot be asked for under its own, nothing that knows a
    # sticker's id knows that, so it is small and checked each time, like the item's list itself.
    skp = os.path.join(pack, 'stk', 'index.json'); SK = json.load(open(skp)) if os.path.exists(skp) and '--no-stickers' not in args else None; sk_x = None
    if SK:
        os.makedirs(os.path.join(out, 's'), exist_ok=True); sc = os.path.join(cache, 'stk'); os.makedirs(sc, exist_ok=True); root = SK['root']
        EXT = dict(c='avif', n='avif', x='avif', h='avif', s='avif', g='webp')
        key = lambda rel, kind: 'stk.%s.%s.%s' % (hashlib.sha1(rel.encode()).hexdigest()[:14], kind, EXT[kind])
        jobs = {}
        for r in SK['kits'].values():
            for kind in 'cnxh':
                if kind in r: jobs[key(r[kind], kind)] = (os.path.join(root, r[kind]), os.path.join(sc, key(r[kind], kind)), kind)
        for kind, rel in (('s', SK['shared']['scratch']), ('g', SK['shared']['glit0']), ('g', SK['shared']['glit1'])):
            jobs[key(rel, kind)] = (os.path.join(root, rel), os.path.join(sc, key(rel, kind)), kind)
        todo = [j for j in jobs.values() if not os.path.exists(j[1])]
        if todo:
            print('encoding %d sticker pictures (%d cached)' % (len(todo), len(jobs) - len(todo)), flush=True)
            with ProcessPoolExecutor(workers) as ex: list(ex.map(encode_sticker, todo, chunksize=8))
        glit = [key(SK['shared']['glit%d' % i], 'g') for i in (0, 1)]
        os.makedirs(os.path.join(out, 's', 't'), exist_ok=True); sent = {}
        def pic(name):      # a picture is named with where its transparency starts
            if name not in sent: b, a = halves(jobs[name][1]); sent[name] = put('s/t/' + name, b)[len('s/t/'):] + ('?a=%d' % a if a else '')
            return sent[name]
        recs = []
        for sid, r in sorted(SK['kits'].items()):
            head = {k: (pic(key(v, k)) if k in ('c', 'n', 'x', 'h') else v) for k, v in r.items() if k != 'g'}
            if r.get('g'): head['g'] = pic(glit[1])          # the other glitter: asked for by the few stickers that use it
            recs.append(json.dumps(head, separators=(',', ':')).encode()); put('s/%s.json' % sid, recs[-1], named=False)
        fs = open(os.path.join(render, 'sticker.fs.txt'), 'rb').read(); scr = key(SK['shared']['scratch'], 's')
        nl = fs.index(b'\n'); head = json.loads(fs[2:nl]); head.update(flags=SK['flags'], scratch=pic(scr), glit=pic(glit[0]))
        fs = b'//' + json.dumps(head, separators=(',', ':')).encode() + fs[nl:]
        ver = sha(b''.join(recs) + fs)[:10]
        sk_x = [put('s/sticker.fs.txt', fs), ver]

    # ---- charms (tools/charms.py; drawn by charms.js). As the stickers are: a small record under the charm's own id, naming
    # its shape and its pictures, which several charms may share; asked for only by an item that wears one, as the gun's
    # own list of the faces one may hang from is (c/w/<defindex>.json). An item's list carries that and the records' version (c).
    kcp = os.path.join(pack, 'kc', 'index.json'); KC = json.load(open(kcp)) if os.path.exists(kcp) and '--no-charms' not in args else None; kc_v = None
    if KC:
        for d in ('c', 'c/m', 'c/t', 'c/w'): os.makedirs(os.path.join(out, d), exist_ok=True)
        cc = os.path.join(cache, 'kc'); os.makedirs(cc, exist_ok=True); jobs, sent, shape = {}, {}, {}
        used = {m for c in KC['charms'].values() if 'as' not in c for m in c['mats']}
        for n in used:
            for kind, v in [*KC['materials'][n]['t'].items(), *([('w', KC['materials'][n]['seal'])] if 'seal' in KC['materials'][n] else [])]:
                if isinstance(v, str):
                    tag = 'x' if CHARM[kind] is None else '%d.%d' % CHARM[kind]
                    jobs[(v, kind)] = (os.path.join(pack, 'kc', 'tex', v), os.path.join(cc, '%s.%s.%s.%s' % (v[:-4], kind, tag, 'webp' if kind == 'g' else 'avif')), kind)
        todo = [j for j in jobs.values() if not os.path.exists(j[1])]
        if todo:
            print('encoding %d charm pictures (%d cached)' % (len(todo), len(jobs) - len(todo)), flush=True)
            with ProcessPoolExecutor(workers) as ex: list(ex.map(encode_charm, todo, chunksize=2))
        def kcpic(v, kind):
            if (v, kind) not in sent: sent[(v, kind)] = put('c/t/%s.%s.%s' % (v[:-4], kind, 'webp' if kind == 'g' else 'avif'), open(jobs[(v, kind)][1], 'rb').read())[len('c/t/'):]
            return sent[(v, kind)]
        for n in {c['shape'] for c in KC['charms'].values() if 'as' not in c}:
            sh = KC['shapes'][n]; geo, how = charm_shape(open(os.path.join(pack, 'kc', n + '.bin'), 'rb').read(), sh)
            shape[n] = put('c/m/%s.bin' % n, bundle(dict({k: v for k, v in sh.items() if k not in ('inspect', 'bones')}, **how), [('mesh', geo, 'application/octet-stream')]))
        recs = {}
        for cid, c in KC['charms'].items():
            d = KC['charms'][c['as']] if 'as' in c else c
            mats = [dict(KC['materials'][n], t={k: kcpic(v, k) if isinstance(v, str) else v for k, v in KC['materials'][n]['t'].items()}) for n in d['mats']]
            for m in mats:
                if 'seal' in m: m['seal'] = kcpic(m['seal'], 'w')
            recs[cid] = json.dumps(dict(m=shape[d['shape']], mats=mats), separators=(',', ':')).encode()
        lq = put('c/liquid.fs.txt', open(os.path.join(render, 'liquid.fs.txt'), 'rb').read())      # the light program's block for a charm with liquid in it; its record names it
        for cid, b in recs.items():
            if b'"q":{' in b: recs[cid] = b[:-1] + b',"fs":' + json.dumps(lq).encode() + b'}'
        kc_v = sha(b''.join(recs[k] for k in sorted(recs)))[:10]
        for cid, b in recs.items(): put('c/%s.json' % cid, b, named=False)
        kc_w = {wk: put('c/w/%s.json' % cat['weapons'][wk]['defindex'], json.dumps(v, separators=(',', ':')).encode()) for wk, v in KC['hang'].items()}
    hang = lambda wk, b: b if b in ((KC or {}).get('hang', {}).get(wk) or {}) else None      # which of the gun's lists is this body's

    unp = next((p for p in (os.path.join(pack, 'fp', 'unseen.json'), os.path.join(pack, 'unseen.json')) if os.path.exists(p)), None)
    hidden = json.load(open(unp)) if unp else {}      # tools/unseen.mjs, less what a pulled bolt shows (tools/firstperson.py unseen)
    wurl, order = {}, {}
    for (wk, b), names in sorted(bodies.items()):
        w = cat['weapons'][wk]; meta = dict(w['bodies'][b]); old = meta.pop('old', None)
        hb = held.get(wk, {}).get(b) or {}; two = None; NV = meta['nv']
        if hb.get('groups'):      # held as two halves, each on its own hand
            two = np.frombuffer(zlib.decompress(open(os.path.join(pack, hb['file']), 'rb').read()), np.uint8)
        hid = hidden.get('%s|%s' % (wk, b)); skip = None
        if hid and hid['nt'] == meta['nt']: skip = np.unpackbits(np.frombuffer(base64.b64decode(hid['out']), np.uint8), bitorder='little')[:meta['nt']].astype(bool)
        M = mesh(pack, meta, None if two is None else two[:NV], skip); geo, pos, cuts, order[(wk, b)] = M['geo'], M['pos'], M['cuts'], M['how']
        meta.update(mesh='mesh', q=[POS_BITS, UV_BITS, NRM_BITS], parts=M['parts'], nv=M['nv'], nt=M['nt'])
        if mount(wk, b): meta['st'] = mount(wk, b)
        if hang(wk, b): meta['kc'] = hang(wk, b)
        if hb.get('hand'): meta['hand'] = hb['hand']
        stem = 'w/%s.%s' % (w['defindex'], b)
        if two is not None:
            meta['parts'] = [dict(p, cut=c) for p, c in zip(meta['parts'], cuts)]
            meta['held'] = dict(g=hb['groups'], st=hb.get('st', 0))
            if hb.get('shape'):   # a glove's shape on the hand: positions and normals again, fetched when the view is first asked for
                inv = M['inv']
                q = np.frombuffer(two, '<u2', NV * 3, NV).reshape(NV, 3); nq = np.frombuffer(two, '<i2', NV * 3, NV * 7).reshape(NV, 3)
                meta['held'].update(hb['shape'], url=put(stem + '.held.bin', deflate(planes(requant(q[inv], POS_BITS)) + planes(octenc(nq[inv] / 32767.0, NRM_BITS)))))
        head = dict(key=wk, body=b, weapon=dict({k: v for k, v in w.items() if k not in ('skins', 'bodies', 'tex', 'meta')}, bodies={b: meta}),
                    rig=rig.get(wk), cams=cams.get(wk), fits=fits.get(wk), era={k: v for k, v in era.items() if k in (wk, wk + '.' + b)})
        u = dict(w=put(stem + '.bin', bundle(head, [('mesh', geo, 'application/octet-stream')] + tex(names))), p=put(stem + '.pos.bin', pos))
        if old:
            om = dict(w['bodies'][b], **old); O = mesh(pack, om, None if two is None else two[:NV], skip); og = O['geo']; assert (O['inv'] == M['inv']).all()
            oh = dict({k: v for k, v in old.items() if k != 'mesh'}, q=[POS_BITS, UV_BITS, NRM_BITS], nv=O['nv'], nt=O['nt'])
            if mount(wk, b + '.old'): oh['st'] = mount(wk, b + '.old')
            if hang(wk, b + '.old'): oh['kc'] = hang(wk, b + '.old')
            if two is not None and hb.get('old'): oh['held'] = dict(meta['held'], g=hb['old'])
            u['o'] = put(stem + '.old.bin', bundle(dict(old=oh), [('mesh', og, 'application/octet-stream')]))
        sb = SK and SK['bodies'].get('%s|%s' % (wk, b))
        if sb:      # where stickers sit on this body: the second UV set in the mesh's own vertex order (15 bits: planes() keeps differences in 16)
            q2 = np.frombuffer(zlib.decompress(open(os.path.join(pack, sb['uv2']), 'rb').read()), '<u2').reshape(-1, 2)[M['inv']]
            masks = []                 # one a material: `pm` says which each part reads
            for i, src in enumerate(sb['mask']):
                mname = 'stk.%s.%s.mask%s' % (w['defindex'], b, i or ''); md = os.path.join(cache, 'stk', '%s.%s.256.60' % (mname, hashlib.sha1(open(os.path.join(pack, src), 'rb').read()).hexdigest()[:10]))
                encode((os.path.join(pack, src), md, (256, 60))); masks.append((mname,) + kept(md))
            gap = sb.get('gap')        # a surface over a gap in the body, for a sticker to lie across: rows of position, normal, second UV; then triangles
            u['x'] = [put(stem + '.stk.bin', bundle(dict(homes=sb['homes'], lo=sb['lo'], hi=sb['hi'], bits=15, mask=[m[0] for m in masks], pm=sb['pm'], **(dict(gap=gap[1:]) if gap else {})),
                                                    [('uv2', deflate(planes(requant(q2, 15))), 'application/octet-stream')] + masks
                                                    + ([('gap', deflate(zlib.decompress(open(os.path.join(pack, gap[0]), 'rb').read())), 'application/octet-stream')] if gap else [])))] + sk_x
        wurl[(wk, b)] = u

    kurl = {}
    for kid, names in sorted(kits.items()):
        name, kid = kid, kid.split('.')[0]; k = dict(cat['kits'][kid]); files = tex(names)
        for wk, pm in (k.get('posmap') or {}).items():      # a finish's own position map, per vertex of one body, in that body's new order
            if (wk, pm['body']) in order:
                oq = np.frombuffer(zlib.decompress(open(os.path.join(pack, pm['file']), 'rb').read()), '<u2').reshape(-1, 3)
                files.append((pm['file'], deflate(guessed(even(oq, pm['omin'], pm['omax']), order[(wk, pm['body'])])), 'application/octet-stream'))
        kurl[name] = put('k/%s.bin' % name, bundle(dict(id=kid, kit=k, paint=cq(kid)), files))

    # ---- a finish's own pictures at the size the game has them (tools/sharp.py), where the difference shows: a file of its own,
    # asked for by someone who looks closely (siteloader.js: sharpen). `kit` is what of the finish's record it stands in for.
    shp = os.path.join(pack, 'sharp.json'); SH = json.load(open(shp)) if os.path.exists(shp) else {}; hurl, hsize = {}, []
    if SH: os.makedirs(os.path.join(out, 'h'), exist_ok=True)
    for kid in sorted({k for _, k in pairs} & set(SH)):
        files, stands = [], {}
        for m, f in sorted(SH[kid].items()):
            b = open(os.path.join(pack, 'sharp', f), 'rb').read(); a = os.path.join(pack, 'sharp', f + '.a'); a = open(a, 'rb').read() if os.path.exists(a) else b''
            stands[m] = f + '.avif'; files.append((stands[m], b + a, 'image/avif', int(m == 'normal'), len(a)))
        hurl[kid] = put('h/%s.bin' % kid, bundle(dict(id=kid, kit=stands), files)); hsize.append(written[hurl[kid]])

    sizes = []
    for wk, kid in pairs:
        w, k = cat['weapons'][wk], cat['kits'][kid]; b = body_of(w, k); c = cq(kid) or {}; u = wurl[(wk, b)]
        m = dict(s=scene_url, w=u['w'], k=kurl[own(wk, kid, b)], r=k['wearRemap'])      # r: the wear it can have (skin3d.js: real)
        if c.get('style') in (2, 5) or (c.get('ch') or {}).get('tri') or (k.get('posmap') or {}).get(wk): m['p'] = u['p']
        e = era.get(wk + '.' + b) or era.get(wk)
        if 'o' in u and e and kid not in (e.get('current') or []) and (e.get('old') or {}).get('pose'): m['o'] = u['o']
        if k.get('glove3'): m['g'] = g3[k['glove3']['fs']]
        if st_url and mount(wk, b): m['t'] = st_url
        if plate and wk in nt['mounts']: m['l'] = plate
        if 'x' in u: m['x'] = u['x']
        if kid in hurl: m['h'] = hurl[kid]
        if kc_v and hang(wk, b): m['c'] = [kc_w[wk], kc_v]
        # which builds of the shading program draw it (SkinRenderer._use): compiled while the files come in
        m['n'] = 'g' if w.get('cls') == 'glove' else 'm' if kid == '0' else 'f' if not c else 'bl' if all(p.get('paint') for p in w['bodies'][b]['parts']) else 'bm'
        put('i/%s_%s.json' % (w['defindex'], kid), json.dumps(m, separators=(',', ':')).encode(), named=False)
        n = lambda url: written[url.split('?')[0]]
        sizes.append((w.get('cls') == 'glove', n(m['w']) + (n(m['p']) if 'p' in m else 0) + (n(m['o']) if 'o' in m else 0), n(m['k']), '%s_%s' % (w['defindex'], kid)))
    if len(pairs) == whole and '--keep' not in args:      # what an earlier build left that this one has no use for; the folders other tools fill (m, f, v, set.json) are not this one's to clear
        for d, sub, fl in os.walk(out):
            if d == out: sub[:] = [n for n in sub if n in ('w', 'k', 'h', 'i', 's', 'c', 'n')]
            for f in fl:
                if d == out and f.split('.')[0] not in ('scene', 'st', 'glove3', 'sizes'): continue
                if os.path.relpath(os.path.join(d, f), out) not in written: os.remove(os.path.join(d, f))
    print('for View3d:Scene in appsettings.json, after the address they are served from: %d/%s' % (FORMAT, scene_url))
    json.dump(dict(scene=written['scene.bin'], items={i: [a, b] for _, a, b, i in sizes}), open(os.path.join(out, 'sizes.json'), 'w'))

    kb = lambda v: '%4.0f' % (v / 1e3)
    print('%d items: %d bodies, %d finishes; %.1f MB on disk without the cache' % (len(pairs), len(bodies), len(kits), sum(written.values()) / 1e6))
    print('scene.bin %s KB (reflections %s KB)' % (kb(written['scene.bin']), kb(len(envb))))
    if hsize: print('%d finishes sharper: %.1f MB, median %s KB (p90 %s), largest %s KB' % (len(hsize), sum(hsize) / 1e6, kb(st.median(hsize)), kb(sorted(hsize)[len(hsize) * 9 // 10]), kb(max(hsize))))
    for glove in (False, True):
        rows = [r for r in sizes if r[0] == glove]
        if not rows: continue
        bw, bk = [r[1] for r in rows], [r[2] for r in rows]
        print('%-7s body median %s KB (p90 %s), finish median %s KB (p90 %s), both median %s KB, largest %s KB' % (
            'gloves' if glove else 'weapons', kb(st.median(bw)), kb(sorted(bw)[len(bw) * 9 // 10]), kb(st.median(bk)), kb(sorted(bk)[len(bk) * 9 // 10]),
            kb(st.median([a + b for a, b in zip(bw, bk)])), kb(max(a + b for a, b in zip(bw, bk)))))


if __name__ == '__main__':
    main()
