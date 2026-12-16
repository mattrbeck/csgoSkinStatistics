"""An experiment, not part of the pipeline: the pack's textures for the bench's test items,
re-encoded at a preset, as a pack of its own that dev.html can draw from beside the PNG one.
It answers one question - how few bytes can a finish's textures be before the render moves.

    python -I tools/altpack.py <pack> <render dir> <preset> [<preset> ...]

writes <render dir>/data/alt/<preset>/{catalog2.json, tex/*, mesh2 -> the pack's} and prints, per
preset, what one weapon item then costs. A preset is  name:colour,data,normal:body,pattern,wear
(three AVIF qualities, then three largest sides), e.g.  M:60,70,80:1024,512,2048
"""
import json, os, sys, statistics as st
from concurrent.futures import ProcessPoolExecutor
from PIL import Image

LOSSLESS = {'glitter', 'ramp', 'TintId'}          # read unfiltered, or a few texels of gradient
COLOUR = {'base', 'pattern', 'ov'}
NORMAL = {'normal', 'Normal', 'DetailNormal', 'DamageNormal', 'DetailNormal1', 'DamageNormal1'}


def roles(cat, paint, items):
    """file -> (role, side class) for every texture the listed items read (SkinRenderer.setItem)."""
    S, out, per = cat['shared'], {}, []
    for wk, kid in items:
        w, k = cat['weapons'][wk], cat['kits'][str(kid)]
        glove = w.get('cls') == 'glove'
        body = 'hd' if (k.get('legacy') is False and 'hd' in w['bodies']) else ('legacy' if 'legacy' in w['bodies'] else 'hd')
        recs, used = w['bodies'][body]['parts'], set()
        main = next((i for i, p in enumerate(recs) if p.get('paint')), 0)

        def add(name, role, cls):
            if not name: return
            f = name.split('#')[0]
            out.setdefault(f, (role, cls)); used.add(f)
        for i, p in enumerate(recs):
            T, own = p.get('tex') or {}, i == main
            if glove:
                for key, v in T.items():
                    if isinstance(v, str): add(v, key, 'body')
                continue
            for key in ('ao', 'base', 'exponent'): add(T.get(key), key, 'body')
            if not p.get('paint'):
                add(T.get('normal'), 'normal', 'body'); continue
            add((own and k.get('masks')) or T.get('masks'), 'masks', 'body')
            add((own and k.get('normal')) or T.get('normal'), 'normal', 'body')
            add((own and k.get('ao')) or T.get('occ'), 'occ', 'body')
        if glove:
            for g in ('glove2', 'glove3'):
                for key, v in (k.get(g) or {}).get('t', {}).items():
                    for n in (v if isinstance(v, list) else [v]): add(n, key, 'pattern')
            for key in ('ao', 'pattern', 'masks'): add(k.get(key), key, 'body')
        else:
            add(k.get('pattern'), 'pattern', 'pattern'); add(k.get('wear') or S['wear'], 'wear', 'wear')
            add(k.get('grunge2') or S['grunge2'], 'grunge2', 'pattern')
            for key in ('rmp', 'ov', 'ovMask'): add(k.get(key), key, 'pattern')
            add(k.get('ramp'), 'ramp', 'pattern')
            if (paint.get(str(kid)) or {}).get('glit'): add(S['glitter'], 'glitter', 'pattern')
        per.append((wk, str(kid), glove, used))
    return out, per


def shrink(im, side):
    if max(im.size) <= side: return im
    f = max(im.size) // side
    bands = [b.reduce(f) for b in im.split()]          # per channel: resizing RGBA as one premultiplies
    return bands[0] if len(bands) == 1 else Image.merge(im.mode, bands)


def encode(job):
    src, dst, role, side, q = job
    with Image.open(src) as im:
        im.load()
        if im.mode == 'P': im = im.convert('RGBA')
        im = shrink(im, side)
        if role in LOSSLESS or max(im.size) <= 8:
            im.save(dst + '.png', optimize=True); return os.path.basename(dst) + '.png', os.path.getsize(dst + '.png')
        im.save(dst + '.avif', 'AVIF', quality=q, speed=4, subsampling='4:0:0' if im.mode == 'L' else '4:4:4')
        return os.path.basename(dst) + '.avif', os.path.getsize(dst + '.avif')


def main():
    pack, render = sys.argv[1], sys.argv[2]
    cat = json.load(open(os.path.join(pack, 'catalog2.json')))
    paint = json.load(open(os.path.join(render, 'cs2paint.json')))['kits']
    items = [(i['weapon'], i['kit']) for i in json.load(open(os.path.join(render, 'data/items.json')))['items']]
    role, per = roles(cat, paint, items)
    png = {f: os.path.getsize(os.path.join(pack, 'tex', f)) for f in role}
    print('%d items, %d textures, %.1f MB as PNG' % (len(items), len(role), sum(png.values()) / 1e6))
    for spec in sys.argv[3:]:
        name, qs, sides = spec.split(':')
        qc, qd, qn = map(int, qs.split(',')); sb, sp, sw = map(int, sides.split(','))
        out = os.path.join(render, 'data/alt', name); os.makedirs(os.path.join(out, 'tex'), exist_ok=True)
        if not os.path.exists(os.path.join(out, 'mesh2')): os.symlink(os.path.join(pack, 'mesh2'), os.path.join(out, 'mesh2'))
        jobs = []
        for f, (r, cls) in role.items():
            q = qc if r in COLOUR else qn if r in NORMAL else qd
            jobs.append((os.path.join(pack, 'tex', f), os.path.join(out, 'tex', f[:-4]), r, {'body': sb, 'pattern': sp, 'wear': sw}[cls], q))
        with ProcessPoolExecutor() as ex: done = dict(zip(role, ex.map(encode, jobs, chunksize=4)))
        text = json.dumps(cat)
        for f, (g, _) in done.items(): text = text.replace(f, g)
        open(os.path.join(out, 'catalog2.json'), 'w').write(text)
        size = {f: n for f, (_, n) in done.items()}
        byrole = {}
        for f, (r, _) in role.items(): byrole.setdefault(r, []).append(size[f])
        for glove in (False, True):
            rows = [sum(size[f] for f in used) for _, _, g, used in per if g == glove]
            before = [sum(png[f] for f in used) for _, _, g, used in per if g == glove]
            if rows: print('  %-6s %-7s textures per item: median %5.0f KB (PNG %5.0f), largest %5.0f' % (name, 'gloves' if glove else 'weapons', st.median(rows) / 1e3, st.median(before) / 1e3, max(rows) / 1e3))
        print('         by role, median KB: ' + ' '.join('%s %.0f' % (r, st.median(v) / 1e3) for r, v in sorted(byrole.items(), key=lambda x: -st.median(x[1]))[:14]))


if __name__ == '__main__':
    main()
