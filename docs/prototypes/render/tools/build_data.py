#!/usr/bin/env python3
"""Build the bench's data/ directory.

    python tools/build_data.py refs      # reference icons: one per weapon + the test set
    python tools/build_data.py items     # the test set's list again, from the references already on disk
    python tools/build_data.py subset    # meshes, textures and a trimmed catalog for the test set
    python tools/build_data.py weapon weapon_knife_karambit   # every finish of one weapon
    python tools/build_data.py kit 38    # one finish on every weapon that carries it
    python tools/build_data.py all       # every pair the pack can draw: the audit's input
    python -I tools/build_data.py local <icons dir>   # the same list, each reference from the game's own icon files

`refs` fetches Valve's own icon for each item from the Steam economy CDN (the URLs the site
already uses, from skin-images.json). `subset` copies only what the test set needs out of
../pack, so the bench can be published as a self-contained page; the full pack is ~450 MB.
`local` fetches nothing. The picture Steam serves for an item is one of the three icons the
game ships for it (<weapon>_<finish>_<light|medium|heavy>_png.png, the level skinrender.js's
iconLevel names), pixel for pixel: of 1,987 fetched pictures, 1,959 are that file. The other 28
are where skin-images.json has the wrong picture: 23 knives shown with the icon of the
finish's other paint kit (tools/add_twins.py) and 5 shown as the plain weapon. So `local`
takes each reference from the icon files
(<extract>/icons/panorama/images/econ/default_generated), which also covers pairs the site's
table gets wrong and needs no network.
data/ is not committed: it is Valve's art.
"""
import json, os, shutil, subprocess, sys, base64

HERE = os.path.dirname(os.path.abspath(__file__))
RENDER = os.path.dirname(HERE)
REPO = os.path.abspath(os.path.join(RENDER, '..', '..', '..'))
PACK = os.path.join(RENDER, '..', 'pack')
DATA = os.path.join(RENDER, 'data')
CDN = 'https://community.steamstatic.com'

# (weapon key, paint index): a spread of weapon classes and paint styles
TEST = [
    ('weapon_ak47', '44'), ('weapon_ak47', '282'), ('weapon_ak47', '180'),
    ('weapon_awp', '344'), ('weapon_awp', '279'),
    ('weapon_m4a1', '309'), ('weapon_m4a1_silencer', '430'),
    ('weapon_deagle', '37'), ('weapon_glock', '38'), ('weapon_usp_silencer', '504'),
    ('weapon_fiveseven', '44'), ('weapon_p90', '359'), ('weapon_mac10', '44'),
    ('weapon_ssg08', '222'), ('weapon_mp9', '39'), ('weapon_nova', '62'),
    ('weapon_knife_karambit', '44'), ('weapon_knife_m9_bayonet', '413'), ('weapon_knife_butterfly', '59'),
    ('weapon_bayonet', '409'), ('weapon_knife_flip', '38'), ('weapon_knife_tactical', '12'),
    # finishes with their own roughness, metalness, pearlescence mask, normal map or masks (tools/cs2tex.py)
    ('weapon_awp', '1206'), ('weapon_usp_silencer', '1142'), ('weapon_ak47', '1171'), ('weapon_knife_karambit', '418'),    # the overlay layer, the case-hardening ramp (its values rolled from the seed), halftone spray (tools/cs2paint.py)
    ('weapon_ak47', '1397'), ('weapon_deagle', '1054'), ('weapon_m4a1', '1313'), ('weapon_ump45', '1387'),
    # the Dual Berettas in the pose most of their icons were drawn with, and in the game's current one (iconera.json)
    ('weapon_elite', '658'), ('weapon_elite', '1373'),
    # glitter and iridescence (csgo_weapon, build 13), and a roughness map that follows the pattern's placement
    ('weapon_mp9', '1211'), ('weapon_glock', '832'), ('weapon_ak47', '1449'), ('weapon_knife_m9_bayonet', '411'),
    # one finish of each glove, drawn by the game's own textile compositor (tools/build_gloves.py)
    ('sporty_gloves', '10018'), ('specialist_gloves', '10030'), ('motorcycle_gloves', '10024'), ('slick_gloves', '10013'),
    ('leather_handwraps', '10009'), ('studded_bloodhound_gloves', '10006'), ('studded_hydra_gloves', '10057'), ('studded_brokenfang_gloves', '10085'),
    # the newer glove finishes, composited by the game's own program (tools/build_gloves3.py): two of each glove -
    # art fixed to the glove, a pattern rolled from the seed, and one whose recipe mirrors the pattern on the other hand
    ('slick_gloves', '1399'), ('slick_gloves', '1400'), ('specialist_gloves', '1437'), ('specialist_gloves', '1414'),
    ('sporty_gloves', '1409'), ('sporty_gloves', '1405'),
]


def load():
    two = os.path.join(PACK, 'catalog2.json')      # both bodies of each gun: tools/build_pack2.py
    cat = json.load(open(two if os.path.exists(two) else os.path.join(PACK, 'catalog.json')))
    images = json.load(open(os.path.join(REPO, 'skin-images.json')))
    return cat, images


def drawable(cat, weapon, kit, legacy):
    """Can the pack draw this pair on the body the game uses? The first pack held only legacy
    bodies; a gun's other finishes need its remodelled one."""
    w = cat['weapons'][weapon]
    if w['cls'] != 'gun' or kit in legacy:
        return True
    return 'hd' in w.get('bodies', {})


def ref_id(cat, weapon, kit):
    return f"{cat['weapons'][weapon]['defindex']}_{kit}"


def refs():
    cat, images = load()
    os.makedirs(os.path.join(DATA, 'ref'), exist_ok=True)
    # The pack carries only each weapon's LEGACY body. A kit without use_legacy_model is drawn
    # by the game on the newer model, whose silhouette differs - so fit against a legacy one.
    legacy = set(json.load(open(os.path.join(HERE, 'legacy_kits.json'))))
    per_weapon = {}
    for key, w in cat['weapons'].items():
        usable = [k for k in w.get('skins', []) if f"{w['defindex']}_{k}" in images and k in cat['kits']]
        usable.sort(key=lambda k: k not in legacy)
        if usable:
            per_weapon[key] = usable[0]
    want = [(k, v) for k, v in per_weapon.items()] + [t for t in TEST if t[1] in cat['kits']]
    got = 0
    for weapon, kit in want:
        rid = ref_id(cat, weapon, kit)
        dest = os.path.join(DATA, 'ref', rid + '.png')
        url = images.get(rid)
        if not url:
            print('no image for', weapon, kit)
            continue
        if not os.path.exists(dest):
            path = url.split('/economy/image/')[1]
            subprocess.run(['curl', '-s', '-f', '--retry', '4', '--retry-all-errors', '-o', dest, f'{CDN}/economy/image/{path}/512fx384f'], check=True)
            got += 1
    items = write_items(cat, legacy, per_weapon)
    print(f'{got} fetched, {len(items)} test items, {len(per_weapon)} weapons with a reference')


def write_items(cat, legacy, per_weapon):
    items = []
    for weapon, kit in TEST:
        if kit not in cat['kits'] or kit not in cat['weapons'][weapon].get('skins', []):
            print('not in pack:', weapon, kit)
            continue
        k, w = cat['kits'][kit], cat['weapons'][weapon]
        if not os.path.exists(os.path.join(DATA, 'ref', ref_id(cat, weapon, kit) + '.png')):
            print('no reference on disk:', weapon, kit)
            continue
        items.append(dict(weapon=weapon, kit=kit, ref=ref_id(cat, weapon, kit), label=f"{w['label']} | {k['label']}",
                          style=k['style'], styleName='Glove' if w['cls'] == 'glove' else k.get('styleName', ''), legacy=kit in legacy or w['cls'] != 'gun'))   # only guns have a second body: tools/model_check.py
    json.dump(dict(items=items, perWeapon=per_weapon), open(os.path.join(DATA, 'items.json'), 'w'), indent=1)
    return items


def items_only():
    """Rewrite data/items.json from TEST with the references already on disk: nothing is fetched.
    Given the game's icon folder as a second argument, a test item with no reference on disk
    gets its icon file copied in first."""
    cat, _ = load()
    if len(sys.argv) > 2:
        for weapon, kit in TEST:
            if kit in cat['kits'] and kit in cat['weapons'][weapon].get('skins', []):
                k, dest = cat['kits'][kit], os.path.join(DATA, 'ref', ref_id(cat, weapon, kit) + '.png')
                src = os.path.join(sys.argv[2], '%s_%s_%s_png.png' % (weapon, k['name'], icon_level(k)))
                if not os.path.exists(dest) and os.path.isfile(src):
                    shutil.copyfile(src, dest)
    legacy = set(json.load(open(os.path.join(HERE, 'legacy_kits.json'))))
    print(len(write_items(cat, legacy, json.load(open(os.path.join(DATA, 'items.json')))['perWeapon'])), 'test items')


def subset():
    cat, _ = load()
    items = json.load(open(os.path.join(DATA, 'items.json')))['items']
    weapons = sorted({i['weapon'] for i in items}); kits = sorted({i['kit'] for i in items})
    out = {k: v for k, v in cat.items() if k not in ('weapons', 'kits')}
    out.update(weapons={}, kits={k: cat['kits'][k] for k in kits}, meshFormat='json')
    tex, meshes = set(cat['shared'].values()), []
    for w in weapons:
        W = dict(cat['weapons'][w], skins=[k for k in cat['weapons'][w]['skins'] if k in kits])
        if 'bodies' in W:
            # only the bodies the test set draws: a kit's legacy flag picks one
            used = {'legacy' if cat['kits'][k].get('legacy', True) or 'hd' not in W['bodies'] else 'hd' for k in W['skins']}
            W['bodies'] = {b: v for b, v in W['bodies'].items() if b in used}
            for v in W['bodies'].values():
                meshes.append(v['mesh'])
                if 'old' in v:
                    meshes.append(v['old']['mesh'])
                for p in v['parts']:
                    tex.update(t for t in p['tex'].values() if t)
        else:
            meshes.append('mesh/' + w + '.bin')
            tex.update(v for v in W['tex'].values() if v)
        out['weapons'][w] = W
    index = set()      # a glove's layer mask: its alpha is an index into eight tints, never to be averaged
    layers = set()     # a glove's four textiles, each tiled four or so times across the glove: a quarter of the size is plenty here
    gtex = set()       # everything a glove's compositor reads; packed into strips below
    for k in kits:
        tex.update(cat['kits'][k][f] for f in ('pattern', 'masks', 'ao', 'rmp', 'normal', 'ov', 'ovMask', 'ramp', 'wear', 'grunge2') if cat['kits'][k].get(f))   # rmp and after: tools/cs2tex.py
        g2 = cat['kits'][k].get('glove2')
        if g2 and any(cat['weapons'][w]['cls'] == 'glove' for w in weapons if k in cat['weapons'][w]['skins']):     # tools/build_gloves.py
            index.add(g2['t']['LayerMask'])
            for v in g2['t'].values():
                gtex.update(v if isinstance(v, list) else [v])
                layers.update(v if isinstance(v, list) else [])
    # A newer glove finish's textures (tools/build_gloves3.py): name -> the edge it travels at.
    # Its four materials tile across the glove, so a quarter of the size is plenty; its maps go
    # at half size like every other body texture; the tint index is never resampled.
    g3tex = {}
    for k in kits:
        for slot, v in (cat['kits'][k].get('glove3') or {}).get('t', {}).items():
            for t in (v if isinstance(v, list) else [v]):
                g3tex[t] = None if slot == 'TintId' or g3tex.get(t, 0) is None else max(g3tex.get(t, 0), 256 if isinstance(v, list) else 512)
    # a finish's own position map, baked per vertex for the body it is drawn on (tools/kit_posmap.py)
    for k in kits:
        for w, pm in (cat['kits'][k].get('posmap') or {}).items():
            if w in out['weapons'] and pm['body'] in out['weapons'][w].get('bodies', {}):
                meshes.append(pm['file'])
    plain = set(tex)
    tex |= gtex
    for d in ('mesh', 'mesh2', 'tex'):
        shutil.rmtree(os.path.join(DATA, d), ignore_errors=True)
        os.makedirs(os.path.join(DATA, d))
    # the artifact host serves no .bin, so each mesh travels as JSON: the same zlib stream, base64
    for m in meshes:
        z = open(os.path.join(PACK, m), 'rb').read()
        json.dump({'z': base64.b64encode(z).decode()}, open(os.path.join(DATA, m[:-4] + '.json'), 'w'))
    # The bodies' textures are 1024 square in the pack; the bench draws at 512x384, and a
    # published page has a size limit, so they travel at half size. Channel by channel: the
    # alpha of these is data, and PIL's own RGBA resize would premultiply by it.
    # Not the wear maps: worn paint is that map cut at a threshold, over the material's own
    # texture (skinrender.js _bake), and a halved map wears in blobs where the game wears in grain.
    from PIL import Image
    total = 0
    whole = {cat['shared']['wear']} | {cat['kits'][k]['wear'] for k in kits if cat['kits'][k].get('wear')}
    for t in sorted(tex):
        src, dst = os.path.join(PACK, 'tex', t), os.path.join(DATA, 'tex', t)
        im = Image.open(src)
        if t not in whole and max(im.size) > (256 if t in layers else 512):
            f = max(im.size) // (256 if t in layers else 512)
            if t in index:
                im.resize((im.width // f, im.height // f), Image.NEAREST).save(dst, optimize=True)
                total += os.path.getsize(dst)
                continue
            Image.merge(im.mode, [c.reduce(f) for c in im.split()]).save(dst, optimize=True)
        else:
            shutil.copy(src, dst)
        total += os.path.getsize(dst)
    # A published page may hold 512 files, and each glove brings some twenty small textures. Those
    # travel stacked top to bottom, one strip per slot and size, and the catalog names a tile as
    # "strip.png#index:size" (skinrender.js _bitmap cuts it back out). Pasted, never blended: a
    # layer mask's alpha is an index.
    groups = {}
    for k in kits:
        for slot, v in (out['kits'][k].get('glove2') or {}).get('t', {}).items():
            for t in (v if isinstance(v, list) else [v]):
                if t in gtex:
                    w, h = Image.open(os.path.join(DATA, 'tex', t)).size
                    if w == h and t not in groups.setdefault((slot, w), []):
                        groups[slot, w].append(t)
    where = {}
    for (slot, S), names in sorted(groups.items()):
        if len(names) < 2:
            continue
        ims = [Image.open(os.path.join(DATA, 'tex', t)) for t in names]
        mode = 'RGBA' if any(im.mode in ('RGBA', 'LA') or 'transparency' in im.info for im in ims) else 'RGB'
        strip = Image.new(mode, (S, S * len(ims)))
        for i, (t, im) in enumerate(zip(names, ims)):
            strip.paste(im.convert(mode), (0, i * S))
            where[slot, t] = f'glove_{slot.lower()}_{S}.png#{i}:{S}'
        strip.save(os.path.join(DATA, 'tex', f'glove_{slot.lower()}_{S}.png'), optimize=True)
    for k in kits:
        g2 = out['kits'][k].get('glove2')
        if g2 and any(t in gtex for v in g2['t'].values() for t in (v if isinstance(v, list) else [v])):
            out['kits'][k] = dict(out['kits'][k], glove2=dict(g2, t={
                slot: [where.get((slot, t), t) for t in v] if isinstance(v, list) else where.get((slot, v), v) for slot, v in g2['t'].items()}))
    for t in {t for _, t in where} - plain:
        if not any(n == t for k in kits for v in (out['kits'][k].get('glove2') or {}).get('t', {}).values() for n in (v if isinstance(v, list) else [v])):
            os.remove(os.path.join(DATA, 'tex', t))
    # The newer gloves' textures travel only in strips, one per tile size and at most 8192
    # pixels tall: every tile RGBA, pasted as it is (half of them are data, not pictures).
    tiles, where3 = {}, {}
    for t, edge in sorted(g3tex.items()):
        im = Image.open(os.path.join(PACK, 'tex', t)).convert('RGBA')
        if edge and max(im.size) > edge:
            f = max(im.size) // edge
            im = Image.merge('RGBA', [c.reduce(f) for c in im.split()])
        assert im.width == im.height, t
        tiles.setdefault(im.width, []).append((t, im))
    for S, lst in sorted(tiles.items()):
        per = max(1, 8192 // S)
        for n in range(0, len(lst), per):
            chunk, name = lst[n:n + per], f'glove3_{S}_{n // per}.png'
            strip = Image.new('RGBA', (S, S * len(chunk)))
            for i, (t, im) in enumerate(chunk):
                strip.paste(im, (0, i * S))
                where3[t] = f'{name}#{i}:{S}'
            strip.save(os.path.join(DATA, 'tex', name), optimize=True)
    for k in kits:
        g3 = out['kits'][k].get('glove3')
        if g3:
            out['kits'][k] = dict(out['kits'][k], glove3=dict(g3, t={
                slot: [where3[t] for t in v] if isinstance(v, list) else where3[v] for slot, v in g3['t'].items()}))
    files = os.listdir(os.path.join(DATA, 'tex'))
    total = sum(os.path.getsize(os.path.join(DATA, 'tex', f)) for f in files)
    json.dump(out, open(os.path.join(DATA, 'catalog.json'), 'w'), separators=(',', ':'))
    print(f'{len(weapons)} weapons, {len(meshes)} meshes, {len(kits)} kits, {len(tex)} textures in {len(files)} files, {total / 1e6:.1f} MB of textures')


def weapon_refs():
    """Every finish of one weapon that the pack's mesh can carry (for a gun, the legacy ones;
    for a knife, all of them): the same mesh and pose under many materials.
    Writes data/study_<weapon>.json with what the pack knows about each finish."""
    from PIL import Image
    cat, images = load()
    weapon = sys.argv[2]
    w = cat['weapons'][weapon]
    legacy = set(json.load(open(os.path.join(HERE, 'legacy_kits.json'))))
    os.makedirs(os.path.join(DATA, 'ref'), exist_ok=True)
    rows = []
    for kit in w['skins']:
        rid = ref_id(cat, weapon, kit)
        if not drawable(cat, weapon, kit, legacy) or kit not in cat['kits'] or rid not in images:
            continue
        dest = os.path.join(DATA, 'ref', rid + '.png')
        if not os.path.exists(dest):
            path = images[rid].split('/economy/image/')[1]
            r = subprocess.run(['curl', '-s', '-f', '--retry', '4', '--retry-all-errors', '-o', dest, f'{CDN}/economy/image/{path}/512fx384f'])
            if r.returncode:
                continue
        k = cat['kits'][kit]
        alpha = None
        if k.get('pattern'):
            im = Image.open(os.path.join(PACK, 'tex', k['pattern']))
            if im.mode == 'RGBA':
                h = im.getchannel('A').histogram(); n = sum(h)
                alpha = [round(sum(i * c for i, c in enumerate(h)) / n / 255, 3), round(sum(h[230:]) / n, 3), round(sum(h[:128]) / n, 3)]
        rows.append(dict(weapon=weapon, kit=kit, ref=rid, label=k['label'], style=k['style'], exp=k.get('phongExponent'),
                         boost=k.get('phongAlbedoBoost'), alpha=alpha, wearRemap=k['wearRemap']))
    json.dump(rows, open(os.path.join(DATA, f'study_{weapon}.json'), 'w'), indent=1)
    print(len(rows), 'finishes')


def kit_refs():
    """One finish on every weapon whose pack mesh can carry it: the same material on many
    shapes. Writes data/study_kit_<paint index>.json."""
    cat, images = load()
    kit = sys.argv[2]
    legacy = set(json.load(open(os.path.join(HERE, 'legacy_kits.json'))))
    os.makedirs(os.path.join(DATA, 'ref'), exist_ok=True)
    k, rows = cat['kits'][kit], []
    for weapon, w in sorted(cat['weapons'].items()):
        rid = ref_id(cat, weapon, kit)
        if kit not in w.get('skins', []) or rid not in images or w['cls'] == 'glove' or not drawable(cat, weapon, kit, legacy):
            continue
        dest = os.path.join(DATA, 'ref', rid + '.png')
        if not os.path.exists(dest):
            path = images[rid].split('/economy/image/')[1]
            if subprocess.run(['curl', '-s', '-f', '--retry', '4', '--retry-all-errors', '-o', dest, f'{CDN}/economy/image/{path}/512fx384f']).returncode:
                continue
        rows.append(dict(weapon=weapon, kit=kit, ref=rid, label=k['label'], wlabel=w['label'], style=k['style']))
    json.dump(rows, open(os.path.join(DATA, f'study_kit_{kit}.json'), 'w'), indent=1)
    print(len(rows), 'weapons')


# skin-images.json's picture for these five is the weapon with no finish on it, in the plain
# weapon's own framing. The audit still draws them, marked, and leaves them out of its figures.
BAD_REFS = {('weapon_elite', '307'), ('weapon_mac10', '310'), ('weapon_p90', '311'), ('weapon_usp_silencer', '313'), ('weapon_cz75a', '315')}


def audit_rows(cat, images, legacy):
    """Every (weapon, finish) the pack's meshes can carry and the site has a picture for."""
    rows = []
    for weapon, w in sorted(cat['weapons'].items()):
        if w['cls'] == 'glove':
            continue
        for kit in w.get('skins', []):
            rid = ref_id(cat, weapon, kit)
            if kit not in cat['kits'] or rid not in images or not drawable(cat, weapon, kit, legacy):
                continue
            k = cat['kits'][kit]
            rows.append(dict(weapon=weapon, kit=kit, ref=rid, label=k['label'], wlabel=w['label'], style=k['style'],
                             body='legacy' if w['cls'] != 'gun' or kit in legacy else 'hd'))
            if (weapon, kit) in BAD_REFS:
                rows[-1]['badref'] = True
    return rows


def icon_level(kit):
    """Which of the game's three icons Steam serves as the picture (skinrender.js, iconLevel)."""
    at = kit['wearRemap'][0]
    return 'heavy' if at >= 0.45 else 'medium' if at >= 0.15 else 'light'


def same_picture(a, b):
    """Two image files showing one picture: the CDN re-encodes, so bytes differ where pixels do not."""
    if open(a, 'rb').read() == open(b, 'rb').read():
        return True
    from PIL import Image, ImageChops, ImageStat
    def flat(path):
        im = Image.open(path).convert('RGBA')
        bg = Image.new('RGB', im.size)
        bg.paste(im, mask=im.getchannel('A'))
        return bg
    x, y = flat(a), flat(b)
    return x.size == y.size and max(ImageStat.Stat(ImageChops.difference(x, y)).mean) < 0.5


def local_refs():
    """The audit's input with every reference taken from the game's own icon files: no
    fetching. A reference already on disk that is not the icon file is replaced and counted
    (the site's table has the wrong picture for it); a pair with no icon file keeps whatever
    is on disk, and is dropped if nothing is."""
    icons = sys.argv[2]
    cat, images = load()
    legacy = set(json.load(open(os.path.join(HERE, 'legacy_kits.json'))))
    os.makedirs(os.path.join(DATA, 'ref'), exist_ok=True)
    rows, new, fixed, kept = [], 0, [], []
    for r in audit_rows(cat, images, legacy):
        k = cat['kits'][r['kit']]
        src = os.path.join(icons, '%s_%s_%s_png.png' % (r['weapon'], k['name'], icon_level(k)))
        dest = os.path.join(DATA, 'ref', r['ref'] + '.png')
        have = os.path.exists(dest) and os.path.getsize(dest) > 0
        if not os.path.isfile(src):
            if have:
                kept.append(r['ref'])
                rows.append(r)
            continue
        if not (have and same_picture(src, dest)):
            if have:
                fixed.append(r['ref'])
            else:
                new += 1
            shutil.copyfile(src, dest)
        r.pop('badref', None)       # the icon file is the finish, whatever the site's table shows
        rows.append(r)
    json.dump(rows, open(os.path.join(DATA, 'audit_all.json'), 'w'), indent=1)
    json.dump(dict(replaced=fixed, kept=kept), open(os.path.join(DATA, 'local_refs.json'), 'w'), indent=1)
    print(len(rows), 'pairs;', new, 'new references;', len(fixed), 'replaced (the site shows another picture):', ' '.join(fixed))
    print(len(kept), 'kept as fetched, no icon file:', ' '.join(kept))


def all_refs():
    """Every (weapon, finish) the pack's meshes can carry, with Valve's icon for each: the
    audit's input. Writes data/audit_all.json. About 1,450 icons, fetched eight at a time."""
    from concurrent.futures import ThreadPoolExecutor
    cat, images = load()
    legacy = set(json.load(open(os.path.join(HERE, 'legacy_kits.json'))))
    os.makedirs(os.path.join(DATA, 'ref'), exist_ok=True)
    rows = audit_rows(cat, images, legacy)

    def fetch(r):
        dest = os.path.join(DATA, 'ref', r['ref'] + '.png')
        if os.path.exists(dest) and os.path.getsize(dest) > 0:
            return True
        path = images[r['ref']].split('/economy/image/')[1]
        return subprocess.run(['curl', '-s', '-f', '--retry', '4', '--retry-all-errors', '-o', dest, f'{CDN}/economy/image/{path}/512fx384f']).returncode == 0

    with ThreadPoolExecutor(8) as pool:
        ok = list(pool.map(fetch, rows))
    rows = [r for r, good in zip(rows, ok) if good]
    json.dump(rows, open(os.path.join(DATA, 'audit_all.json'), 'w'), indent=1)
    print(len(rows), 'pairs,', ok.count(False), 'icons missing')


if __name__ == '__main__':
    {'refs': refs, 'items': items_only, 'subset': subset, 'weapon': weapon_refs, 'kit': kit_refs, 'all': all_refs, 'local': local_refs}[sys.argv[1]]()
