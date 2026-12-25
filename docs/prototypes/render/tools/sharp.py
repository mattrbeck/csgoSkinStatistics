"""The finishes' own pictures at the size the game has them, for the page to draw a closer look from.

    cd docs/prototypes/render
    ~/code/cs2-depot/venv/bin/python -I -B tools/sharp.py make <work folder> [--jobs 2] [--kits 282,474]
    node <measure>                                   # writes <work folder>/gain.json: which of them show
    ~/code/cs2-depot/venv/bin/python -I -B tools/sharp.py keep <work folder>

The pack holds every finish's artwork 512 across, and the site sends that. The game's own is 1,024
to 4,096: at 512 the scales of an M4A4 Zubastick are a blur, and an artist's thin lines are gone.

`make` writes each candidate as the site would send it (AVIF, transparency apart) with an index:
    pattern  2,048, quality 40, colour at half size: kept 94% of the fine detail of the game's own
             2.5 times enlarged, where 1,024 at quality 60 (as many bytes) kept 85%
    normal   the finish's own relief, two directions in one grey picture
    ov       an overlay's picture, 2,048
    choice   a pattern that is no picture: its channels choose among the finish's colours. Quality 45
    masks, rmp, ao   1,024
`keep` copies the ones that show into pack/sharp/ and writes pack/sharp.json: {kit: {map: file}}.
build_site.py puts a finish's into one h/ file. Nothing in the pack is changed, only added to.
"""
import hashlib, io, json, os, shutil, sys
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np                 # noqa: E402
from PIL import Image              # noqa: E402
import cs2tex as T                 # noqa: E402

Image.MAX_IMAGE_PIXELS = None
# largest side, quality, and whether each channel is a map of its own: colour is then kept at full size.
# Half size blurs one channel into the next, and an Anolis came out further from the game's than at 512.
SPEC = dict(pattern=(2048, 40, 0), choice=(2048, 45, 1), normal=(2048, 30, 0), masks=(1024, 40, 1), rmp=(1024, 45, 1), ao=(1024, 45, 0), ov=(2048, 40, 0))
ALPHA = (1024, 45)                 # a pattern's transparency says how soon it wears: half the size is plenty


def fit(a, size): return T.area_resize(a, size) if max(a.shape[:2]) > size else a


def avif(im, q, full=0):
    b = io.BytesIO(); im.save(b, 'AVIF', quality=q, speed=7 if im.mode == 'L' else 6, subsampling='4:0:0' if im.mode == 'L' else '4:4:4' if full else '4:2:0'); return b.getvalue()


def make(job):
    kind, src, dst = job; size, q, full = SPEC[kind]
    if os.path.exists(dst): return dst, os.path.getsize(dst), os.path.getsize(dst + '.a') if os.path.exists(dst + '.a') else 0
    a = fit(np.asarray(Image.open(src).convert('RGBA')), size); tail = b''
    if kind == 'normal': im = Image.fromarray(np.vstack([a[..., 0], a[..., 1]]))
    elif kind == 'ao': im = Image.fromarray(a[..., 0].copy())
    else: im = Image.fromarray(a[..., :3].copy())
    if kind in ('pattern', 'choice', 'ov') and int(a[..., 3].max()) - int(a[..., 3].min()) > 3:
        tail = avif(Image.fromarray(fit(a[..., 3:].repeat(4, 2), ALPHA[0])[..., 0].copy()), ALPHA[1])
    b = avif(im, q, full)
    if tail: open(dst + '.a', 'wb').write(tail)
    open(dst + '.tmp', 'wb').write(b); os.replace(dst + '.tmp', dst)
    return dst, len(b), len(tail)


def wanted(cat, only):
    """(kit, map, source picture) wherever the game's is larger than the site's."""
    for kid, src, p in T.kit_params(cat):
        k = cat['kits'][kid]
        if only and kid not in only: continue
        on = lambda flag, name: T.png_of(p.get(name)) if p.get(flag) else None
        tpl = src == 'tpl'
        got = dict(pattern=T.png_of(p.get('g_tPattern') or p.get('TexturePattern')), masks=T.png_of(p.get('g_tPaintByNumberMasks') or p.get('TextureMasks')),
                   normal=on('g_bUseNormalMap', 'g_tNormal') if tpl else on('F_OVERRIDE_NORMAL', 'TextureNormal'),
                   ao=on('g_bOverrideAmbientOcclusion', 'g_tFinalAmbientOcclusion') if tpl else None, ov=T.png_of(p.get('g_tOverlay')))
        got['rmp'] = os.path.join(T.PACK, 'tex', k['rmp']) if k.get('rmp') else None      # three pictures in one, 1,024 in the pack already
        for m, f in got.items():
            if not f or not k.get(m): continue
            if m == 'pattern' and not Image.open(os.path.join(T.PACK, 'tex', k[m])).size[0] > 8: continue
            if max(Image.open(f).size) > (1024 if m == 'normal' else 512): yield kid, m, f


def main():
    what, work = sys.argv[1:3]; args = sys.argv[3:]; opt = lambda n, d=None: args[args.index(n) + 1] if n in args else d
    if what == 'make':
        os.makedirs(work, exist_ok=True); cat = json.load(open(os.path.join(T.PACK, 'catalog2.json'))); index, jobs = {}, {}
        for kid, m, f in wanted(cat, set(opt('--kits', '').split(',')) - {''}):
            kind = 'choice' if m == 'pattern' and cat['kits'][kid]['style'] < 7 else m      # below 7 a pattern's channels choose among the finish's colours (skinrender.js: pat)
            size, q, full = SPEC[kind]; name = '%s.%s.%d.%d%s' % (hashlib.sha1(os.path.relpath(f, os.path.expanduser('~')).encode()).hexdigest()[:16], m, size, q, 'c' * full)
            index.setdefault(kid, {})[m] = name; jobs[name] = (kind, f, os.path.join(work, name))
        print('%d finishes, %d pictures' % (len(index), len(jobs)), flush=True); size = {}
        with ProcessPoolExecutor(int(opt('--jobs', 2))) as ex:
            for i, (dst, a, b) in enumerate(ex.map(make, jobs.values(), chunksize=4)):
                size[os.path.basename(dst)] = [a, b]
                if i % 100 == 99: print(' ', i + 1, flush=True)
        json.dump(dict(kits=index, size=size), open(os.path.join(work, 'index.json'), 'w'))
    else:
        gain = json.load(open(os.path.join(work, 'gain.json'))); out = os.path.join(T.PACK, 'sharp'); os.makedirs(out, exist_ok=True)
        index = json.load(open(os.path.join(work, 'index.json')))['kits']; kept = {k: {m: index[k][m] for m in ms} for k, ms in gain.items() if ms}
        for name in {n for r in kept.values() for n in r.values()}:
            for f in (name, name + '.a'):
                if os.path.exists(os.path.join(work, f)) and not os.path.exists(os.path.join(out, f)): shutil.copyfile(os.path.join(work, f), os.path.join(out, f))
        json.dump(kept, open(os.path.join(T.PACK, 'sharp.json'), 'w'), separators=(',', ':'), sort_keys=True)
        print('%d finishes, %d pictures kept' % (len(kept), len({n for r in kept.values() for n in r.values()})))


if __name__ == '__main__':
    main()
