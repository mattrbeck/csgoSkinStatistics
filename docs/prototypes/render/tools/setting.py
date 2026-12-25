#!/usr/bin/env python3
"""The pictures and names the item view's settings panel is made of (site/setting.js): the maps an
item can be lit by, the gloves and the agents it can be held by.

  ~/code/cs2-depot/venv/bin/python -I -B tools/setting.py <out dir, as build_site.py's> [--extract ~/code/cs2-depot/extract]

Writes v/<name>.<hash>.avif, each 128 by 96 at most and 1 to 3 KB, and set.json, which names them:
  place   [{ title, all: [{ id, name, pic, file, back, face, sun }] }]    one group a map, one of `all` for each spot in it that
          mapscene.py made the light of: file, its light; back, the strip of what lies around it; face, which way that is looked at
          to begin with (degrees along the strip); sun: 1 where the sun reaches it
  gloves  one group a kind, ids <item definition>_<paint kit>
  agent   one group a side, ids the agent's item definition
  hands   { index, held }: firstperson.py's list of its files, and the item definitions there is a first-person view of
Run it after mapscene.py and firstperson.py, whose files (m/, f/) it lists; what is not there is not offered.
All from the game's own files: each spot as mapscene.py found it, the gloves' and the agents' icons.
"""
import hashlib, io, json, os, re, sys
from concurrent.futures import ThreadPoolExecutor
from PIL import Image

args = sys.argv[1:]
EXT = os.path.expanduser(args[args.index('--extract') + 1] if '--extract' in args else '~/code/cs2-depot/extract')
OUT = args[0]
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', '..')
W, H = 128, 96

# the maps in the order of the game's own list, the ones played for rank first; any other after them
MAPS = ['de_dust2', 'de_mirage', 'de_inferno', 'de_nuke', 'de_overpass', 'de_ancient', 'de_ancient_night', 'de_anubis', 'de_train', 'de_vertigo', 'de_cache', 'cs_office', 'cs_italy', 'de_cbble']

def save(im, name, quality):
    b = io.BytesIO(); im.save(b, 'AVIF', quality=quality, speed=3); b = b.getvalue()
    f = 'v/%s.%s.avif' % (name, hashlib.sha256(b).hexdigest()[:12])
    with open(os.path.join(OUT, f), 'wb') as h: h.write(b)
    return f


def fill(im):      # the middle of it, filling the frame
    s = max(W / im.width, H / im.height); im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
    x, y = (im.width - W) // 2, (im.height - H) // 2; return im.crop((x, y, x + W, y + H))


def within(im):    # all of it, on nothing
    im = im.convert('RGBA'); im = im.crop(im.getbbox()); im.thumbnail((W, H), Image.LANCZOS); return im


def items_game():
    """item definition -> its internal name, icon and side, for the agents"""
    t = open(os.path.join(EXT, 'cs2out/scripts/items/items_game.txt'), encoding='utf-8', errors='replace').read(); out = {}
    for m in re.finditer(r'\n\t\t"(\d+)"\s*\{(.*?)\n\t\t\}', t, re.S):
        icon = re.search(r'"image_inventory"\s*"(econ/characters/[^"]+)"', m[2])
        if icon and 'customplayertradable' in m[2]: out[m[1]] = (icon[1], 3 if '"counter-terrorists"' in m[2] else 2)
    return out


def write(out):
    hands = os.path.join(OUT, 'f', 'now.json')
    if os.path.exists(hands): h = json.load(open(hands)); out['hands'] = {'index': h['index'], 'held': h['held']}
    with open(os.path.join(OUT, 'set.json'), 'w') as f: json.dump(out, f, separators=(',', ':'), ensure_ascii=False)

def main():
    if '--hands' in args: return write(json.load(open(os.path.join(OUT, 'set.json'))))      # firstperson.py ran again, and no picture is another
    os.makedirs(os.path.join(OUT, 'v'), exist_ok=True)
    for f in os.listdir(os.path.join(OUT, 'v')): os.remove(os.path.join(OUT, 'v', f))      # this tool's own, made again below
    const = json.load(open(os.path.join(ROOT, 'const.json'))); names, skins = const['items'], const['skins']
    jobs = []
    index = os.path.join(OUT, 'm', 'index.json')
    scenes = json.load(open(index))['scenes'] if os.path.exists(index) else []; more = {s['id']: dict(file=s['file'], back=s['back'], face=s['face'], sun=int('sun' in s['states'])) for s in scenes}
    for s in sorted(scenes, key=lambda s: MAPS.index(s['map']) if s['map'] in MAPS else 99):      # its spots stay in mapscene.py's order
        jobs.append(('place', s['name'], s['id'], s['name'] + ', ' + s['spot'], os.path.join(OUT, s['thumb']), fill, 45))
    kits = json.load(open(os.path.join(ROOT, 'docs/prototypes/pack/catalog2.json')))
    gloves = os.path.join(EXT, 'icons/panorama/images/econ/default_generated')
    byname = {f[:-len('_light_png.png')]: os.path.join(gloves, f) for f in os.listdir(gloves) if f.endswith('_light_png.png')}
    lists = os.path.join(OUT, 'i')
    pairs = sorted((int(d), int(k)) for f in os.listdir(lists) for d, k in [f[:-5].split('_')] if json.load(open(os.path.join(lists, f))).get('n') == 'g')
    for d, k in pairs:
        kit = kits['kits'].get(str(k), {}); hit = [p for n, p in byname.items() if n.endswith('_' + str(kit.get('name')))]
        if not hit: print('no icon for', d, k, kit.get('name')); continue
        jobs.append(('gloves', names[str(d)], '%d_%d' % (d, k), skins[str(k)], sorted(hit, key=len)[0], within, 50))
    for d, (icon, side) in sorted(items_game().items(), key=lambda x: (-x[1][1], names.get(x[0], ''))):
        p = os.path.join(EXT, 'setting/panorama/images', icon + '_square_png.png')
        if not os.path.exists(p): p = p.replace('_square', '')
        if d in names and os.path.exists(p): jobs.append(('agent', 'Counter-Terrorists' if side == 3 else 'Terrorists', d, names[d].replace(' | ', ', '), p, within, 50))
        else: print('agent without a picture or a name', d, icon)

    def one(j):
        with Image.open(j[4]) as im: im = im.convert('RGB') if j[5] is fill else im; return save(j[5](im), j[2], j[6])
    with ThreadPoolExecutor(3) as ex: pics = list(ex.map(one, jobs))
    out = {'place': [], 'gloves': [], 'agent': []}
    for (what, group, i, name, *_), pic in zip(jobs, pics):
        g = out.setdefault(what, []); at = next((x for x in g if x['title'] == group), None)
        if not at: at = {'title': group, 'all': []}; g.append(at)
        at['all'].append({'id': i, 'name': name, 'pic': pic, **(more[i] if what == 'place' else {})})
    write(out)
    for what, g in out.items():
        if what != 'hands': print(what, sum(len(x['all']) for x in g), 'pictures,', sum(os.path.getsize(os.path.join(OUT, y['pic'])) for x in g for y in x['all']), 'bytes')
    print('set.json', os.path.getsize(os.path.join(OUT, 'set.json')))


if __name__ == '__main__': main()
