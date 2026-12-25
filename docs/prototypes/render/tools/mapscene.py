#!/usr/bin/env python3
"""The light of CS2's maps, for the item view: one small file per spot.

    python -I mapscene.py [out dir] [scene id ...]      every scene (or the ones named) into wwwroot/r/1/m

A scene is what an item needs to be lit as it would be at one spot of a map: the surroundings it
mirrors (a lat-long picture blurred for eight roughnesses, as tools/iconscene.py makes them for the
icon scene), the ambient light as the three vec4s the game's weapon shader takes, the sun, the
exposure, and the map's own tone curve and colour table.

All of it is read out of the maps themselves (game/csgo/maps/<map>.vpk, 170 to 440 MB each). What is needed of one:

    Source2Viewer-CLI -i <map>.vpk -o extract/mapscene/full/<map> -d \
        -f "maps/<map>/entities/default_ents,maps/<map>/cubemaps,maps/<map>/lightmaps/env_light_probe_volume_atlas."
    Source2Viewer-CLI -i <map>.vpk -o extract/mapscene/dlshd/<map> -d -f "maps/<map>/lightmaps/env_light_probe_volume_atlas_dlshd"

  env_combined_light_probe_volume   a map is filled with these, 40 to 115 of them. Each has a picture of its surroundings, taken at
                                    its origin, and a grid of light probes. A scene is one volume, by its number, seen from its origin.
  light_environment                 the sun: its way, colour and strength
  post_processing_volume            the tone file (lighting/postprocessing/*.vpost, its curve and table) and the limits of the exposure
  env_cs_place                      what the game calls the place
  ..._atlas_dlshd                   for every probe, which of up to four lamps are hidden from it (a channel each, 1: in the shade). It says
                                    whether the sun reaches the item at a spot; where it does not, the scene has none
  info_map_parameters               whether it rains, how hard, and how wet that leaves a weapon under the sky (Train, and Ancient at night);
                                    the drops themselves are one picture, materials/dev/water_droplets, in pak01

What is not in them: the tone files, which are in the game's own packages (pak01_dir.vpk; Train's is in pak01_056.vpk, and a file that is
not on disk gives way to the game's plain one); and where between its two limits (0.8 and 1.2, or nearer) the exposure settles, which is worked out from how bright
the surroundings are. `from` in each scene says which is which. The sun's colour times its brightness is in the units of the probes. That was measured:
ground with a shadow's edge across it, right below 43 of the captures on eight maps, is as much brighter in the sun as the two say, to
within a tenth on five maps (Dust II 0.98, Anubis 1.00, Ancient 0.99, Mirage and Italy 0.95) and 1.3 to 1.4 times that on the other three
(Inferno, Cache, Overpass).

Directions: z is up; a lat-long picture's column u looks along (cos 2 pi u, -sin 2 pi u), so an
azimuth here is degrees clockwise seen from above, 360 u.
"""
import glob
import hashlib
import io
import json
import os
import re
import struct
import sys
import zlib

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter1d

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from exr import read  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
DEPOT = os.path.expanduser('~/code/cs2-depot')
SRC = os.path.join(DEPOT, 'extract', 'mapscene', 'src')
MAPS = os.path.join(DEPOT, 'extract', 'mapscene', 'full')
DROPS = os.path.join(DEPOT, 'extract', 'mapscene', 'rain', 'materials', 'dev', 'water_droplets.png')
SHADE = os.path.join(DEPOT, 'extract', 'mapscene', 'dlshd'); _shade = {}
SITE = os.path.normpath(os.path.join(HERE, '..', '..', '..', '..', 'wwwroot', 'r', '1', 'm'))
LUM = np.array([0.2125, 0.7154, 0.0721])
LAYERS = 8

# ---- the scenes ---------------------------------------------------------------------------------
# id:    a map's first spot goes by the map's own name: it is the one that shows an item best, found with tools/mapspots.py: the sun behind the
#        viewer's left shoulder, where it lights the side of a gun one sees, and a part of the map one plays in (a capture can hang well
#        over the heads there). The others are there for another light.
# at:    the number of the light volume that is the spot (array_index); a night map's are not its day map's.
# face:  the azimuth the viewer looks along at heading 0.
# open:  the sky is overhead, so where the map has rain it falls on the item.
PLAIN = 'basepostprocess'     # the game's plain tone file
NAMES = dict(de_dust2='Dust II', de_mirage='Mirage', de_inferno='Inferno', de_nuke='Nuke', de_overpass='Overpass', de_vertigo='Vertigo', de_anubis='Anubis', de_ancient='Ancient',
             de_ancient_night='Ancient at night', de_train='Train', de_cache='Cache', cs_italy='Italy', cs_office='Office', de_cbble='Cobblestone')
SCENES = [
    dict(id='de_dust2', map='de_dust2', spot='Long doors', at=5, face=303),
    dict(id='de_dust2_tunnel', map='de_dust2', spot='Upper tunnel', at=20, face=0),
    dict(id='de_mirage', map='de_mirage', spot='Middle', at=29, face=342),
    dict(id='de_mirage_palace', map='de_mirage', spot='Palace', at=26, face=90),
    dict(id='de_inferno', map='de_inferno', spot='Bombsite A', at=58, face=128),
    dict(id='de_nuke', map='de_nuke', spot='Outside', at=78, face=274),
    dict(id='de_nuke_a', map='de_nuke', spot='Bombsite A', at=24, face=300),
    dict(id='de_nuke_b', map='de_nuke', spot='Bombsite B', at=86, face=210),
    dict(id='de_ancient', map='de_ancient', spot='Middle', at=20, face=257),
    dict(id='de_ancient_night', map='de_ancient_night', spot='Middle', at=21, face=297, open=1),
    dict(id='de_anubis', map='de_anubis', spot='Bridge', at=40, face=260),
    dict(id='de_anubis_lake', map='de_anubis', spot='CT side', at=16, face=225),
    dict(id='de_overpass', map='de_overpass', spot='Bombsite A', at=41, face=250),
    dict(id='de_overpass_tunnel', map='de_overpass', spot='Connector', at=77, face=75),
    dict(id='de_vertigo', map='de_vertigo', spot='Bombsite B', at=48, face=246),
    dict(id='de_train', map='de_train', spot='Bombsite A', at=71, face=15, open=1),
    dict(id='de_cache', map='de_cache', spot='Bombsite A', at=6, face=184),
    dict(id='cs_italy', map='cs_italy', spot='Market', at=53, face=106),
    dict(id='cs_office', map='cs_office', spot='Office', at=46, face=345),
    dict(id='cs_office_court', map='cs_office', spot='Front courtyard', at=7, face=100),
    dict(id='cs_office_garage', map='cs_office', spot='Garage', at=0, face=150),
    dict(id='de_cbble', map='de_cbble', spot='Courtyard', at=0, face=311),
    dict(id='de_cbble_hall', map='de_cbble', spot='Halls', at=13, face=120),
]


# ---- the game's tone step -----------------------------------------------------------------------

def lin(c): return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def enc(c):
    c = np.clip(c, 0, 1); return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


class Tone:
    """post_process.vcs: x = colour * exposure * 2^bias * 2.8, the filmic curve below over its value at 2.8 x the
    white point, sRGB, then the 32^3 colour table on the encoded colour. The 2.8 is the shader's; that the bias is
    in stops and what the white scale is are inferred, and the icon scene (out = c / 1.648926) and the skies agree."""
    KEYS = dict(bias='ExposureBias', A='ShoulderStrength', B='LinearStrength', C='LinearAngle', D='ToeStrength', E='ToeNum', F='ToeDenom', W='WhitePoint')
    PLAIN = dict(bias=0., A=.15, B=.5, C=.1, D=.2, E=.02, F=.3, W=4.)       # the engine's own defaults, for a file that states none

    def __init__(self, file, root=None):
        self.file = file; base = os.path.join(root or os.path.join(SRC, 'lighting', 'postprocessing'), file); text = open(base + '.vpost').read()
        for k, n in self.KEYS.items():
            m = re.search(r'm_fl' + n + r' = (\S+)', text); setattr(self, k, float(m[1]) if m else self.PLAIN[k])
        self.white = float(1 / self.curve(np.float64(2.8 * self.W)))
        self.lut = np.fromfile(base + '.raw', np.uint8).reshape(32, 32, 32, 3) / 255. if os.path.exists(base + '.raw') else None     # [blue][green][red]

    def curve(self, x): return (x * (self.A * x + self.C * self.B) + self.D * self.E) / (x * (self.A * x + self.B) + self.D * self.F) - self.E / self.F

    def grade(self, c):
        if self.lut is None: return c
        x = np.clip(c, 0, 1) * 31; i = np.minimum(x.astype(int), 30); f = x - i; o = 0
        for a in (0, 1):
            for b in (0, 1):
                for d in (0, 1):
                    w = (f[..., 2] if a else 1 - f[..., 2]) * (f[..., 1] if b else 1 - f[..., 1]) * (f[..., 0] if d else 1 - f[..., 0])
                    o = o + w[..., None] * self.lut[i[..., 2] + a, i[..., 1] + b, i[..., 0] + d]
        return o

    def out(self, c): return self.grade(enc(self.curve(2.8 * 2 ** self.bias * np.maximum(c, 0)) * self.white))


# ---- pictures -----------------------------------------------------------------------------------

def rgb_of(path):
    img, names = read(path); return img[..., [names.index(c) for c in 'RGB']].astype(np.float64)


def wider(a, W):
    """A lat-long picture enlarged, round the seam."""
    k = W // a.shape[1]; b = np.concatenate([a[:, -1:], a, a[:, :1]], 1); return np.stack([np.asarray(Image.fromarray(b[..., i].astype(np.float32)).resize((W + 2 * k, W // 2), Image.BILINEAR))[:, k:-k] for i in range(3)], -1).astype(np.float64)


def sphere(w, h):
    ph = -2 * np.pi * (np.arange(w) + 0.5) / w; th = (np.arange(h) + 0.5) / h * np.pi; st = np.sin(th)[:, None]
    d = np.stack([st * np.cos(ph)[None], st * np.sin(ph)[None], np.cos(th)[:, None] * np.ones((1, w))], -1)
    return d, st * (np.pi / h) * (2 * np.pi / w) * np.ones((1, w))


def shrink(a, w, h):
    """Averaged down, each row by the solid angle of its texels."""
    H, W = a.shape[:2]; st = np.sin((np.arange(H) + 0.5) / H * np.pi)[:, None, None] * np.ones((1, W, 1)); fy, fx = H // h, W // w
    return (a * st).reshape(h, fy, w, fx, 3).sum((1, 3)) / st.reshape(h, fy, w, fx, 1).sum((1, 3))


# ---- what the renderer takes ---------------------------------------------------------------------

def prefilter(src, rough, w, h):
    """Light through the game's GGX lobe of one roughness, seen along the mirror direction, as tools/iconscene.py has it."""
    od, _ = sphere(w, h); H, W = src.shape[:2]; sd, sw = sphere(W, H); od, S, sw, flat = od.reshape(-1, 3), sd.reshape(-1, 3).T, sw.reshape(-1), src.reshape(-1, 3)
    a2 = (rough * rough) ** 2; out = np.zeros((w * h, 3))
    for i in range(0, w * h, 1024):
        c = od[i:i + 1024] @ S; g = a2 / ((1 + c) * 0.5 * (a2 - 1) + 1) ** 2 * np.clip(c, 0, None) * sw; out[i:i + 1024] = (g @ flat) / g.sum(1, keepdims=True)
    return out.reshape(h, w, 3)


def ambient_of(a):
    """The light a face takes from the surroundings, over pi, to first order: three vec4s, dotted with (N, 1)."""
    d, dw = sphere(a.shape[1], a.shape[0]); return [[float(v) for v in (d * (a[..., k] * dw)[..., None]).sum((0, 1)) / (2 * np.pi)] + [float((a[..., k] * dw).sum() / (4 * np.pi))] for k in range(3)]


SIZES = [(256, 128), (128, 64), (64, 32), (32, 16), (32, 16), (16, 8), (16, 8), (16, 8)]      # how big each layer is kept: the blur leaves no more to see
SPOTS = [(0, 0), (0, 128), (128, 128), (192, 128), (224, 128), (128, 160), (160, 160), (192, 160)]   # and where it lies in the picture
KNEE = 24.0                                                                                    # the 8-bit code: log(1 + KNEE c), about 2.5% a step however bright


def pyramid(a):
    """The eight layers side by side in one opaque picture, encoded; and how far each comes back from what it was, as a share of its mean."""
    s256, s128 = shrink(a, 256, 128), shrink(a, 128, 64); layers = [s256] + [prefilter(s256 if i < 3 else s128, i / 7, *SIZES[i]) for i in range(1, LAYERS)]
    top = float(max(l.max() for l in layers)); sheet = np.zeros((192, 256, 3), np.uint8); rects = []
    for l, (w, h), (x, y) in zip(layers, SIZES, SPOTS):
        c = np.rint(np.log1p(KNEE * l) / np.log1p(KNEE * top) * 255); rects.append([x, y, w, h])
        if y >= 128 and w <= 32: sheet[y:y + 32, x:x + 32] = np.pad(c, ((0, 32 - h), (0, 32 - w), (0, 0)), 'edge')      # its own block, filled out with its edge, so that a neighbour does not bleed into it
        sheet[y:y + h, x:x + w] = c
    b = io.BytesIO(); Image.fromarray(sheet).save(b, 'AVIF', quality=90, speed=2, subsampling='4:4:4', advanced=dict(tune='psnr'))
    back = np.expm1(np.asarray(Image.open(io.BytesIO(b.getvalue())).convert('RGB')) / 255. * np.log1p(KNEE * top)) / KNEE
    err = [float(np.abs(back[y0:y0 + h, x0:x0 + w] - l).mean() / l.mean()) for (x0, y0, w, h), l in zip(rects, layers)]
    return b.getvalue(), dict(width=256, height=128, layers=LAYERS, max=top, knee=KNEE, rects=rects), err


GRID = 17


def table(tone):
    """The colour table as how far it moves each of 17^3 colours, deflated: the curves in it are smooth, and it comes back to within a level or so."""
    if tone.lut is None: return None, (0, 0)
    g = np.arange(GRID) / (GRID - 1); c = np.stack(np.meshgrid(g, g, g, indexing='ij'), -1)[..., ::-1]; v = tone.grade(c)
    q = np.rint((v - c) * 255).clip(-127, 127); raw = (q.astype(np.int16) & 255).astype(np.uint8)
    pack = np.moveaxis(raw, -1, 0); step = np.diff(pack, axis=3, prepend=0).astype(np.uint8)      # each colour by itself, each value less the one before it
    z = zlib.compressobj(9, zlib.DEFLATED, -15); b = z.compress(step.tobytes()) + z.flush()
    t = Tone.__new__(Tone); x = np.stack(np.meshgrid(*[np.arange(32) / 31.] * 3, indexing='ij'), -1)[..., ::-1]; f = x * (GRID - 1); i = np.minimum(f.astype(int), GRID - 2); f = f - i; o = 0
    for a in (0, 1):
        for k in (0, 1):
            for d in (0, 1):
                w = (f[..., 2] if a else 1 - f[..., 2]) * (f[..., 1] if k else 1 - f[..., 1]) * (f[..., 0] if d else 1 - f[..., 0]); o = o + w[..., None] * q[i[..., 2] + a, i[..., 1] + k, i[..., 0] + d]
    e = np.abs(o + x * 255 - tone.lut * 255); return b, (float(e.mean()), float(np.quantile(e, 0.99)))


def bundle(head, files):
    """tools/build_site.py's own container: 'SKB1', the length of the json, the json, the files."""
    at, tab = 0, {}
    for n, b, t in files: tab[n] = [at, len(b), t]; at += len(b)
    h = json.dumps(dict(head, files=tab), separators=(',', ':')).encode(); return b'SKB1' + struct.pack('<I', len(h)) + h + b''.join(b for _, b, _ in files)


def look_out(a, az, el, tone, w=640, h=360, fov=74):
    """A plain picture out of the surroundings, through the map's tone: for a thumbnail."""
    y, x = np.mgrid[0:h, 0:w]; f = h / 2 / np.tan(np.radians(fov / 2)); r, u = (x + 0.5 - w / 2) / f, (h / 2 - y - 0.5) / f; t = np.radians(el)
    fw, up = np.cos(t) - u * np.sin(t), np.sin(t) + u * np.cos(t); A = np.radians(az) + np.arctan2(r, fw); E = np.arctan2(up, np.hypot(r, fw))
    H, W = a.shape[:2]; i, j = (A / (2 * np.pi) % 1 * W).astype(int) % W, np.clip(((0.5 - E / np.pi) * H).astype(int), 0, H - 1); return tone.out(a[j, i])


STRIP = (2048, 512, 45)      # the backdrop's strip: its size, and how far up and down it reaches, degrees
SOFT = 0.2                   # how far out of focus it is, degrees: enough to stand behind the item, and no more, or nobody can tell the place


def strip(a, tone):
    """The surroundings through the map's tone, out of focus: for a page to put behind the item with no more than CSS. Column 0 looks along azimuth 0."""
    w, h, up = STRIP; a = wider(a, w) if a.shape[1] < w else a; H, W = a.shape[:2]; top = int(H * (0.5 - up / 180)); s = SOFT * W / 360
    b = np.stack([gaussian_filter1d(gaussian_filter1d(a[..., i], s, axis=1, mode='wrap'), s, axis=0, mode='nearest') for i in range(3)], -1)[top:top + h]
    pic = Image.fromarray(np.rint(np.clip(tone.out(b), 0, 1) * 255).astype(np.uint8))
    for q in (50, 42, 35, 28):
        io_ = io.BytesIO(); pic.save(io_, 'AVIF', quality=q, speed=2)
        if io_.tell() < 28 << 10: break
    return io_.getvalue()


def r5(v): return [round(float(x), 5) for x in v]


def hashed(b, stem, ext): return '%s.%s.%s' % (stem, hashlib.sha256(b).hexdigest()[:12], ext)


def drops():
    """The drops' picture as four grey ones, two by two: slope across and down, turn, height. They have nothing to do with each other, so as one picture's colours they would only spoil each other."""
    a = np.asarray(Image.open(DROPS).convert('RGBA')).astype(np.float64); wet = np.clip(a[..., 3:] / 8, 0, 1); a[..., :2] = 128 + (a[..., :2] - 128) * wet      # level where there is no drop
    t = io.BytesIO(); Image.fromarray((np.vstack([np.hstack([a[..., 0], a[..., 1]]), np.hstack([a[..., 2], a[..., 3]])]) + 0.5).astype(np.uint8)).save(t, 'AVIF', quality=50, subsampling='4:0:0', speed=2); return t.getvalue()


def write(out, s, tone, a, exposure, ambient, sun, frm, thumb, st, rain=None):
    """a, ambient: the scene's own light, before the exposure; st: its strip. -> its line in the index"""
    os.makedirs(out, exist_ok=True); pic, env, err = pyramid(a); lut, lerr = table(tone)
    d = np.asarray(ambient); env['norm'] = r5(LUM @ d)
    head = dict(v=1, id=s['id'], env=env, ambient=[r5(x) for x in ambient], exposure=round(exposure * 2 ** tone.bias, 5), face=s['face'],
                tone=[round(float(x), 6) for x in (tone.A, tone.B, tone.C, tone.D, tone.E, tone.F, tone.white)], grid=GRID if lut else 0)
    if sun: head['sun'] = sun
    files = [('env', pic, 'image/avif')] + ([('lut', lut, 'application/octet-stream')] if lut else [])
    if rain: head['rain'] = rain; files.append(('drops', drops(), 'image/avif'))
    b = bundle(head, files); name = hashed(b, s['id'], 'bin')
    t = io.BytesIO(); Image.fromarray((np.clip(thumb, 0, 1) * 255 + 0.5).astype(np.uint8)).resize((192, 108), Image.LANCZOS).save(t, 'AVIF', quality=55, speed=2); tn = hashed(t.getvalue(), s['id'], 'avif')
    sn = hashed(st, s['id'] + '.back', 'avif')
    for old in glob.glob(os.path.join(out, s['id'] + '.*')): os.remove(old)
    open(os.path.join(out, name), 'wb').write(b); open(os.path.join(out, tn), 'wb').write(t.getvalue()); open(os.path.join(out, sn), 'wb').write(st)
    dv, dw = sphere(a.shape[1], a.shape[0]); mean = lambda m: '#%02x%02x%02x' % tuple(int(round(v * 255)) for v in np.clip(tone.out(((a * (m * dw)[..., None]).sum((0, 1)) / (m * dw).sum() * exposure)[None])[0], 0, 1))
    col = [mean(dv[..., 2] > 0.35), mean(np.abs(dv[..., 2]) < 0.2), mean(dv[..., 2] < -0.35)]
    print('%-16s %5.1f KB (surroundings %.1f, table %.1f)  layers off by %s  table off by %.2f, 99%% under %.1f  thumb %.1f, strip %.1f KB' % (s['id'], len(b) / 1024, len(pic) / 1024, len(lut or b'') / 1024, ' '.join('%.1f%%' % (e * 100) for e in err), *lerr, len(t.getvalue()) / 1024, len(st) / 1024), flush=True)
    return dict(id=s['id'], map=s['map'], name=NAMES.get(s['map'], s['map']), spot=s['spot'], file='m/' + name, size=len(b), thumb='m/' + tn, back='m/' + sn, backSize=len(st), face=s['face'], colors=col, states=['sun', 'shade'] if sun else ['shade'], **{'from': frm})


# ---- a map --------------------------------------------------------------------------------------

def entities(path):
    """The blocks of a decompiled entity lump, each as {key: value}."""
    out = []
    for block in open(path).read().split('====')[2::2]:
        e = {}
        for line in block.splitlines():
            m = re.match(r'(\S+)\s+(.*)', line)
            if m: v = m[2].strip(); e[m[1].lower()] = [float(x) for x in v[1:-1].split(',')] if v.startswith('[ ') else v.strip('"')
        out.append(e)
    return out


def nums(v): return v if isinstance(v, list) else [float(x) for x in str(v).split()]


def sunlit(name, v, channel):
    """How much of the sun gets to the place a light volume's picture was taken from: the map's own table of its shadow at every light probe, one channel to a lamp, 1 in the shade."""
    import scipy.ndimage
    if name not in _shade: _shade[name] = np.stack([np.asarray(Image.open(f)) for f in sorted(glob.glob(os.path.join(SHADE, name, 'maps', name, 'lightmaps', '*_dlshd_z*.png')), key=lambda f: int(re.search(r'_z(\d+)\.png$', f)[1]))]) / 255.
    at, n, o = (np.asarray(x, float) for x in (nums(v['origin']), [int(v['light_probe_size_' + c]) for c in 'xyz'], [int(v['light_probe_atlas_' + c]) for c in 'xyz'])); lo, hi = (at + nums(v[k]) for k in ('box_mins', 'box_maxs'))
    p = np.clip((at - lo) / (hi - lo) * n - 0.5, 0, n - 1) + o; return 1 - float(scipy.ndimage.map_coordinates(_shade[name][..., channel], [[p[2]], [p[1]], [p[0]]], order=1)[0])


def make(s, out):
    """One spot: everything read, nothing worked out but where the exposure stands between its two limits. -> its line in the index"""
    folder = os.path.join(MAPS, s['map'], 'maps', s['map']); ents = [e for f in glob.glob(os.path.join(folder, 'entities', '*.vents')) for e in entities(f)]
    kind = lambda c: [e for e in ents if e.get('classname') == c]
    v = next(e for e in kind('env_combined_light_probe_volume') if int(e['array_index']) == s['at']); at = np.asarray(nums(v['origin']))
    a = rgb_of(next(f for f in glob.glob(os.path.join(folder, 'cubemaps', 'env_cubemap_array_f*.exr')) if int(re.search(r'_f(\d+)\.exr$', f)[1]) == s['at']))
    z = sorted(glob.glob(os.path.join(folder, 'lightmaps', 'env_light_probe_volume_atlas_z*.exr')), key=lambda f: int(re.search(r'_z(\d+)\.exr$', f)[1])); size = [int(v['light_probe_size_' + c]) for c in 'xyz']; org = [int(v['light_probe_atlas_' + c]) for c in 'xyz']; deep = len(z) // 6
    o = np.add(nums(v['origin']), nums(v['box_mins'])); full = np.subtract(nums(v['box_maxs']), nums(v['box_mins'])); p = [org[i] + min(int((at[i] - o[i]) / full[i] * size[i]), size[i] - 1) for i in range(3)]
    c6 = np.asarray([rgb_of(z[f * deep + p[2]])[p[1], p[0]] for f in range(6)])                     # +x +y +z -x -y -z: read so, the light's slopes come out within 0.003 of what the cube itself gives, in all three captured rooms
    amb = [[float((c6[i, k] - c6[i + 3, k]) / 2) for i in range(3)] + [float(c6[:, k].mean())] for k in range(3)]
    sun = None; lamps = [e for e in kind('light_environment') if e.get('castshadows') == '1' and e.get('enabled', 'true') == 'true' and float(e['brightness']) > 0]
    if lamps and sunlit(s['map'], v, int(float(lamps[0].get('bakedshadowindex', 0) or 0))) > 0.5:
        e = lamps[0]; pi, ya = (np.radians(x) for x in nums(e['angles'])[:2]); d = [-np.cos(pi) * np.cos(ya), -np.cos(pi) * np.sin(ya), np.sin(pi)]
        sun = dict(dir=r5(d), color=r5(lin(np.asarray(e['color'][:3]) / 255.) * float(e['brightness'])))
    post = [e for e in kind('post_processing_volume') if e.get('startdisabled') != 'true' and 'pet_post' not in e.get('targetname', '')]; post = ([e for e in post if e.get('master') == 'true'] or post or [{}])[0]
    lo, hi = float(post.get('minexposure', 1)), float(post.get('maxexposure', 1)); band = a[int(a.shape[0] * .27):int(a.shape[0] * .73)] @ LUM
    E = float(np.clip(0.4 / np.exp(np.log(band + 1e-3).mean()), lo, hi))        # the limits are read; where the eye settles between them is the brightness the game's own pictures of its maps have
    file = re.search(r'lighting/postprocessing/([\w/. -]+)\.vpost', post.get('postprocessing', '').replace('\\', '/')); file = file[1] if file else PLAIN
    try: tone = Tone(file); sure = 'read from the map'
    except FileNotFoundError: tone = Tone(PLAIN); sure = file + ' is not on disk'
    wet = (kind('info_map_parameters') or [{}])[0]; rain = [float(wet['envrainstrength']), float(wet['envwetnesscoverage'])] if s.get('open') and wet.get('raintracetoskyenabled') == 'true' else None
    frm = dict(surroundings='game', sun='game' if sun else None, exposure='game' if lo == hi else 'derived', tone='game' if tone.file == file else 'derived', toneFile=tone.file, toneSure=sure)
    return write(out, s, tone, a, E, amb, sun, frm, look_out(a * E, s['face'], 0, tone), strip(a * E, tone), rain)


def main(args):
    out = args[0] if args else SITE; only = args[1:]; path = os.path.join(out, 'index.json'); had = {r['id']: r for r in json.load(open(path))['scenes']} if os.path.exists(path) else {}
    rows = {r: had[r] for r in had}
    for s in SCENES:
        if only and s['id'] not in only: continue
        rows[s['id']] = make(s, out)
    order = [s['id'] for s in SCENES]; rows = sorted((r for r in rows.values() if r['id'] in order), key=lambda r: order.index(r['id']))
    json.dump(dict(v=1, strip=dict(width=STRIP[0], height=STRIP[1], up=STRIP[2], down=STRIP[2]), scenes=rows), open(path, 'w'), separators=(',', ':')); print('index', os.path.getsize(path), 'bytes;', len(rows), 'scenes,', round(sum(r['size'] for r in rows) / 1024), 'KB')


if __name__ == '__main__':
    main(sys.argv[1:])
