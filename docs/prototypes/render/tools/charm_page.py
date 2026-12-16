"""The bench page's charm section: audit/charms.json and audit/charms.jpg, from what the two charm checks left behind.

    python -I tools/charm_page.py <pack> <the game's charm pictures> <its slab pictures> <charm_check.mjs's output dir> <measured.txt> <stickers.json> <render dir>

Against the game's own picture of each charm (charm_check.mjs: runs named `final`, all 82; `sweep`, some at nine pattern
numbers; `sealed`, slabs with a sticker in them), and against captures of crafts from the game (charm_place.mjs and
charm_measure.js, whose columns are K below). Every figure on the page is worked out here from those; nothing is left out
of a figure without the page saying which crafts it is over."""
import json, math, os, statistics as st, sys
from PIL import Image, ImageDraw

K = 'id def charm pattern ncc dx dy gx gy gncc turn size tall changes own min best mean max gain'.split()
WHAT = {'g_fHueShift': 'hue', 'g_fSaturation': 'saturation', 'g_fContrast': 'contrast', 'g_fBrightness': 'brightness', 'g_fTextureRoughnessBrightness': 'shine', 'g_fTextureRoughnessContrast': 'shine',
        'g_vDetailTexCoordOffset': 'where its pattern lies', 'g_vDetailTexCoordScale': 'how large its pattern is', 'g_flDetailTexCoordRotation': 'how its pattern is turned', 'g_vColorTint': 'tint', 'g_fDetailBlendFactor': 'how strong its pattern is', 'g_vMetalnessRemapRange': 'metalness',
        'g_fGlitterRainbowBalance': 'glitter', 'g_fGlitterScale': 'glitter', 'g_fGlitterIntensity': 'glitter', 'g_flPearlescentScale': 'pearl', 'g_flIridescentHueShift': 'sheen', 'g_flIridescentStrength': 'sheen'}
TAGS = {'36': 'Austin 2025 tag', '83': 'Budapest 2025 tag', '84': 'Cologne 2026 tag', '37': 'Sticker Slab, empty'}   # what the site has no name for


def main(pack, pics, sealed, run, measured, names, dest):
    D = json.load(open(os.path.join(pack, 'kc', 'index.json'))); name = {k: v['name'] for k, v in json.load(open(names))['keychains'].items()} | TAGS; stk = {k: v['name'] for k, v in json.load(open(names))['stickers'].items()}
    load = lambda n: [r for r in json.load(open(os.path.join(run, n + '.json'))) if 'colour' in r]
    best = {}
    for r in load('final'):
        if r['id'] not in best or r['colour'] < best[r['id']]['colour']: best[r['id']] = r
    rows = []
    for k, r in sorted(best.items(), key=lambda x: -x[1]['colour']):
        mats = [D['materials'][m] for m in D['charms'][k]['mats']]; does = sorted({WHAT.get(x, x) for m in mats for x in m['x']} | ({'liquid level', 'liquid hue'} if any('q' in m for m in mats) else set()))
        rows.append(dict(id=int(k), name=name.get(k, r['name']), colour=round(r['colour'], 2), overlap=round(r['overlap'] * 100, 1), does=does))
    slabs = load('sealed'); med = st.median
    R = [dict(zip(K, map(float, l.split()))) for l in open(measured) if l.strip()]; off = lambda r: math.hypot(r['dx'] - r['gx'], r['dy'] - r['gy'])
    clean = [r for r in R if r['id'] > 15000 and r['ncc'] > .55 and r['gncc'] >= .3 and abs(r['gx']) < 9 and abs(r['gy']) < 9 and r['charm'] != 81]
    tell = [r for r in R if r['charm'] != 81 and r['mean'] - r['min'] > 8 and r['changes'] >= .05]; gap = [abs(r['best'] - r['pattern']) for r in tell]
    near = sum(g <= 6000 for g in gap); hard = [r for r in rows if r['colour'] > 5]
    strip = [[str(len(rows)), 'charms drawn, each against the game\'s own picture of it'], ['%.2f' % med([r['colour'] for r in rows]), 'median colour difference, 0 to 100 (a weapon\'s is about 2)'], ['%.1f%%' % med([r['overlap'] for r in rows]), 'median outline overlap'],
             ['%.1f px · %.0f°' % (med(map(off, R)), med(abs(r['turn']) for r in R)), 'median distance and turn from where the game hangs it, on %d crafts' % len(R)],
             ['%d of %d' % (near, len(tell)), 'crafts whose own pattern number, or one within 6,000 of it, matches the capture\'s colour best']]
    notes = ['<b>The pencil changes only its eraser.</b> Lil\' No. 2\'s body is the same orange at every number. Its eraser runs red at 0, orange at 25,000, yellow-green at 50,000, green at 62,500, then on through cyan, blue and magenta by 100,000: green to red is a stretch of a longer run.',
             '<b>%d of the %d change with their pattern number.</b> Each by a rule in its own material, read from the game\'s files and worked out at the item\'s own number: usually hue, sometimes shine, or where a pattern lies.' % (sum(bool(r['does']) for r in rows), len(rows)),
             '<b>The numbers hold in captures.</b> On the %d crafts where the number changes enough to tell, our charm at the item\'s own number is %.0f from the capture\'s colour, against %.0f at an average number. The number that matches best is a median %s from the real one. Three miss badly (crafts 16336, 16094 and 14586), and why was not found.' % (len(tell), med(r['own'] for r in tell), med(r['mean'] for r in tell), format(round(med(gap), -2), ',.0f')),
             '<b>They hang where the game hangs them.</b> Over all %d crafts the median is %.1f px off, %.0f%% of the charm\'s height, and turned %.1f°; that includes crafts where the charm or the gun could not be matched well. Over the %d later ones where both were, %.1f px and %.1f°. In the game a charm swings; ours hangs still.' % (len(R), med(map(off, R)), 100 * med(off(r) / r['tall'] for r in R), med(abs(r['turn']) for r in R), len(clean), med(map(off, clean)), med(abs(r['turn']) for r in clean)),
             '<b>The lighter\'s liquid follows its number too:</b> how full it is, and its hue. It matches its picture at %.2f. How far the glass bends what is behind it was fitted to that picture and to one capture, since the game\'s rule depends on the player\'s screen.' % best['81']['colour'],
             '<b>A slab shows the sticker sealed in it,</b> with its label in the sticker\'s rarity colour. %d stickers of one tournament, picked at random, score %.1f to %.1f against the game\'s pictures of them in a slab. The %.1f in the table is the empty slab, whose picture looks to be of an earlier version of it.' % (len(slabs), min(r['colour'] for r in slabs), max(r['colour'] for r in slabs), best['37']['colour']),
             '<b>Still off: the three dog tags</b> (%s). Flat metal turned up at the light, the same fault the metal stickers have in the slab check.' % ', '.join('%s %.1f' % (r['name'], r['colour']) for r in hard if r['id'] != 37)]
    # the sheet: a row for each swept charm, the slabs, then every charm beside its picture
    cw, ch, bgc = 200, 150, (38, 40, 46); cols = 5; W = cols * (2 * cw + 8)
    at = lambda p, size=(cw, ch): Image.open(p).convert('RGBA').resize(size, Image.LANCZOS)
    sweep = {}
    for r in load('sweep'): sweep.setdefault(r['id'], []).append(r['seed'])
    n = max(map(len, sweep.values())); sw, sh = W // n, 190; S = Image.new('RGB', (W, 24 + len(sweep) * (sh + 18) + 24 + math.ceil(len(slabs) / cols) * (ch + 18) + 24 + math.ceil(len(rows) / cols) * (ch + 18)), bgc); d = ImageDraw.Draw(S); y = 0
    head = lambda t: d.text((8, y + 6), t, fill=(240, 240, 240))
    head('Pattern numbers: ours, the same charm from 0 to 100,000'); y += 24
    for k, seeds in sweep.items():
        for c, s in enumerate(sorted(seeds)):
            q = Image.open(os.path.join(run, 'png', '%s_%d.png' % (k, s))).convert('RGBA'); q = q.crop((128 - 100, 0, 228, 192)).resize((round(200 * sh / 192), sh), Image.LANCZOS); S.paste(q, (c * sw + (sw - q.width) // 2, y + 16), q)
            d.text((c * sw + 8, y + 3), (name[k].encode('ascii', 'replace').decode() + '  ' if not c else '') + format(s, ','), fill=(200, 203, 210))
        y += sh + 18
    head('Slabs with a sticker in them: the game\'s picture, ours'); y += 24
    def pairs(items):
        nonlocal y
        for i, (label, a, b) in enumerate(items):
            x = i % cols * (2 * cw + 8)
            for j, p in enumerate((a, b)): im = at(p); S.paste(im, (x + j * cw, y + 16), im)
            d.text((x + 8, y + 3), label.encode('ascii', 'replace').decode(), fill=(200, 203, 210))
            if i % cols == cols - 1 or i == len(items) - 1: y += ch + 18
    kits = json.load(open(os.path.join(run, 'sealed_names.json')))
    pairs([('%s  %.1f' % (stk.get(r['seal'], r['seal']), r['colour']), os.path.join(sealed, kits[r['seal']] + '_1355_37_png.png'), os.path.join(run, 'png', 'seal_%s.png' % r['seal'])) for r in slabs])
    head('Every charm: the game\'s picture, ours, and how far apart (worst first)'); y += 24
    pairs([('%s  %.2f' % (r['name'], r['colour']), os.path.join(pics, D['charms'][str(r['id'])]['picture'].replace('econ/keychains/', '') + '_png.png'), os.path.join(run, 'png', '%d.png' % r['id'])) for r in rows])
    S.save(os.path.join(dest, 'audit', 'charms.jpg'), quality=86, optimize=True)
    json.dump(dict(strip=strip, notes=notes, rows=rows, sheet=dict(file='audit/charms.jpg', w=S.width, h=S.height)), open(os.path.join(dest, 'audit', 'charms.json'), 'w'), indent=1, ensure_ascii=False)
    print(S.size, strip, *notes, sep='\n')


if __name__ == '__main__': main(*sys.argv[1:])
