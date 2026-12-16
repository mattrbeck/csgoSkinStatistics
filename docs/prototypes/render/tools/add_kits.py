#!/usr/bin/env python3
"""Add the finishes real items carry that the catalogue was built too early to have.

    python -I tools/add_kits.py <skin-images.json> <const.json>            # add them
    python -I tools/add_kits.py <skin-images.json> <const.json> --check    # test the writer
    python -I tools/add_kits.py --patterns                                  # correct patterns

The catalogue's finishes come from an August run of pipeline/allskins, which listed the
(weapon, finish) pairs the site's image table held then. The table has grown since. This
writes a record for every finish the table lists on a gun or knife of the pack, that the
catalogue lacks, and whose recipe sits on a workshop template (every finish added since
August does). It writes what pipeline/allskins/kits_all.py and pack_all.py wrote for such
a finish, from the same files:

  style, seed, wear    items_game (a missing wear bound is kit 0's, as catalog.py has it)
  scale, offset, turn  the recipe: the template's values under the finish's own loose
                       variables, and the bounds the recipe rolls offset and turn between
  pattern, masks       the textures the recipe names, 512 square, content-addressed into
                       ../pack/tex (the pattern with its alpha, which is data)
  label                const.json

The finish's occlusion map, overlay, normal map, roughness and the rest are cs2tex.py's.

Two fields are not the August pipeline's. col0-3 are CS2's own colours as written (August
pushed them back through a fit to CS:GO's shader, which only the pre-build-6 look reads;
the renderer shades from cs2paint.json). phongExponent and phongAlbedoBoost are the most
common pair among the catalogue's finishes of the same style, likewise unread by the
current look.

--check builds the record of every template finish the catalogue already has and reports
each field that differs from the catalogue's, writing nothing to the pack. Of 285 it leaves
two kinds of difference, neither of which draws differently:

  sprayBlend  15 finishes on the spray templates. August read the blend only where the
              recipe wrote it loose and fell back to 7; the template's own value is 1, and
              this writes that. The look clamps the blend at 1.
  pattern      1 finish (Gold Leaf) names a compile of its pattern the first extract did not
              hold; August matched it by the source image's name and took another folder's
              picture of that name (the spray paints' camo_wood, where the recipe names the
              gloves'), so the camouflage drew about three times too fine. --patterns puts
              that right.

--patterns gives every finish of the catalogue, old or new, the pattern its own material
names, wherever the catalogue holds another, and says which it changed. A picture the bulk
extract missed is read from <extract>/pattern_named, where one file can be put with

    Source2Viewer-CLI -i <depot>/game/csgo/pak01_dir.vpk --vpk_filepath <name>.vtex_c -o <extract>/pattern_named -d

Of 1,478 finishes it changes that one (1,286 already hold the picture they name, 97 name
none, and the 22 without a material of their own are add_twins.py's). After it, rebuild the
finish for the site (build_site.py --items) and its references (build_data.py local).

Run it after build_pack2.py; then cs2tex.py (overlay, normal, roughness: pass the new ids
to do only those), add_kit_masks.py, add_twins.py, cs2paint.py and build_data.py local.
Finishes on template-less recipes are the business of add_twins.py; gloves of build_gloves.py.
"""
import collections, glob, json, os, re, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import cs2tex as T   # noqa: E402

C = T.C
SIZE = 512      # the August pack's texture size for a finish's own pattern, masks and occlusion


def pattern_of(res):
    """A recipe's pattern on disk. The older patterns were exported beside their material, as
    <name>_Pattern.png, where the newer sit under the name the recipe gives."""
    p = T.png_of(res)
    if p or not isinstance(res, str) or not res.endswith('.vtex'):
        return p
    for q in (os.path.join(T.EXTRACT, 'vmats', res[:-5] + '_Pattern.png'), os.path.join(T.EXTRACT, 'pattern_named', res[:-5] + '.png')):
        if os.path.exists(q):
            return q
    return None


def repattern():
    """Give each finish the pattern its own material names, where the catalogue holds another."""
    path = os.path.join(T.PACK, 'catalog2.json')
    cat = json.load(open(path)); n = collections.Counter(); changed = []
    for kid, src, p in T.kit_params(cat):
        k, res = cat['kits'][kid], p.get('g_tPattern') or p.get('TexturePattern')
        named = isinstance(res, str) and res and '/default/' not in res and not os.path.basename(res).startswith('default_')
        pat = pattern_of(res)
        if not pat:
            n['named, not on disk' if named else 'names none'] += 1
            if named:
                print('  not on disk: %s %s names %s' % (kid, k['label'], res))
            continue
        name = tex('rgba', pat)
        if name == k.get('pattern'):
            n['same'] += 1; continue
        changed.append((kid, k['label'], k.get('pattern'), name, res)); k['pattern'] = name
    for c in changed:
        print('  %s %s: %s -> %s (%s)' % c)
    print('%d finishes hold the pattern they name, %d name none, %d changed, %d name one that is not on disk' % (n['same'], n['names none'], len(changed), n['named, not on disk']))
    if changed:
        json.dump(cat, open(path, 'w'))


def tex(kind, src):
    name = T.job((kind, (src,), SIZE))[1]
    if name.startswith('ERR'):
        raise RuntimeError('%s: %s' % (src, name))
    return name


def record(kid, kit, zero, p, text, label, style_name, phong):
    bounds = lambda name: C.loose_bounds(text, name)
    off, turn = (p.get('g_vPatternTexCoordOffset') or [0.0, 0.0])[:2], float(p.get('g_flPatternTexCoordRotation', 0.0))
    ob, tb = bounds('g_vPatternTexCoordOffset'), bounds('g_flPatternTexCoordRotation')
    wear = lambda key, d: float(kit.get(key, zero.get(key, d)))
    style = int(kit.get('style', 0))
    rec = dict(label=label, name=kit['name'], paintindex=kid, style=style, styleName=style_name.get(style, '?'),
               patternScale=float(p.get('g_flPatternTexCoordScale', 1.0)),
               offX=ob[0] if ob else [off[0], off[0]], offY=ob[1] if ob and len(ob) > 1 else [off[1], off[1]],
               rot=tb[0] if tb else [turn, turn],
               wearRemap=[wear('wear_remap_min', 0.06), wear('wear_remap_max', 0.8)], wearDefault=wear('wear_default', 0.1),
               kitSeed=int(kit.get('seed', 0)), phongExponent=phong[style][0], phongAlbedoBoost=phong[style][1])
    for i in range(4):
        rec['col%d' % i] = [int(round(255 * float(x))) for x in (p.get('g_vColor%d' % i) or [1, 1, 1])[:3]]
    pat = pattern_of(p.get('g_tPattern'))
    rec.update(pattern=tex('rgba', pat) if pat else None, sprayRot=turn, sprayOffset=[float(off[0]), float(off[1])],
               sprayBlend=[float(x) for x in (p.get('g_vSprayBlend') or [7.0, 7.0])[:2]],
               ignoreSize=int(bool(p.get('g_bIgnoreWeaponSizeScale'))), patternWrap=[0, 0])
    masks = T.png_of(p.get('g_tPaintByNumberMasks'))
    if masks:
        rec['masks'] = tex('rgb', masks)
    rec['legacy'] = kit.get('use_legacy_model') == '1'
    return rec


def main():
    if '--patterns' in sys.argv:
        return repattern()
    images, const = (json.load(open(a)) for a in sys.argv[1:3])
    check = '--check' in sys.argv
    path = os.path.join(T.PACK, 'catalog2.json')
    cat = json.load(open(path))
    ig = T.vdf.parse(open(os.path.join(C.EX, 'cs2out', 'scripts', 'items', 'items_game.txt'), encoding='utf-8', errors='replace').read())['items_game']
    kits = {k: v for k, v in ig['paint_kits'].items() if isinstance(v, dict)}
    recipes = {os.path.basename(f)[:-9].lower(): f for f in glob.glob(os.path.join(C.EX, 'vcompmat/weapons/paints/**/*.vcompmat'), recursive=True)}
    style_name = {k['style']: k['styleName'] for k in cat['kits'].values() if not k.get('glove')}
    by_style = collections.defaultdict(collections.Counter)
    for k in cat['kits'].values():
        if not k.get('glove'):
            by_style[k['style']][(k['phongExponent'], k['phongAlbedoBoost'])] += 1
    phong = collections.defaultdict(lambda: (4.0, 50.0), {s: c.most_common(1)[0][0] for s, c in by_style.items()})
    by_def = {str(w['defindex']): key for key, w in cat['weapons'].items() if w['cls'] != 'glove'}
    text_of = lambda name: open(recipes[name.lower()]).read() if name.lower() in recipes else ''

    if check:
        T.PACK = tempfile.mkdtemp(); os.makedirs(os.path.join(T.PACK, 'tex'))
        have = {k: v for k, v in cat['kits'].items() if not v.get('glove') and not v.get('twin')}
        bad, n = collections.defaultdict(list), 0
        for kid, src, p in T.kit_params({'kits': have}):
            if src != 'tpl':
                continue
            k = have[kid]; n += 1
            r = record(kid, kits[kid], kits['0'], p, text_of(k['name']), k['label'], style_name, phong)
            for f in r:
                if f in ('col0', 'col1', 'col2', 'col3', 'phongExponent', 'phongAlbedoBoost'):
                    continue
                a, b = r[f], k.get(f)
                same = a == b or (isinstance(a, (int, float)) and isinstance(b, (int, float)) and abs(a - b) < 1e-4) or \
                    (isinstance(a, list) and isinstance(b, list) and len(a) == len(b) and all(abs(x - y) < 1e-3 for x, y in zip(a, b)))
                if not same:
                    bad[f].append((k['name'], b, a))
            # masks the catalogue has and this does not: the all-black override, which cs2tex.py writes
            if k.get('masks') and 'masks' not in r and 'default_black_mask' not in str(p.get('g_tPaintByNumberMasks')):
                bad['masks'].append((k['name'], k['masks'], None))
        print(n, 'template finishes rebuilt;', 'all fields agree' if not bad else 'fields that differ:')
        for f, v in bad.items():
            print('  %-12s %4d   e.g. %s' % (f, len(v), '; '.join('%s: catalogue %s, here %s' % x for x in v[:2])[:230]))
        return

    want = collections.defaultdict(list)       # finish -> the weapons the site lists it on
    for key in images:
        d, _, kid = key.partition('_')
        if d in by_def and kid not in cat['kits'] and kid in kits and kid != '0':
            want[kid].append(by_def[d])
    todo = {kid: {'name': kits[kid]['name']} for kid in want}
    added, skipped = [], []
    for kid, src, p in T.kit_params({'kits': todo}):
        name = kits[kid]['name']
        if src != 'tpl':
            skipped.append(name); continue
        cat['kits'][kid] = record(kid, kits[kid], kits['0'], p, text_of(name), const['skins'].get(kid, name), style_name, phong)
        for w in want[kid]:
            if kid not in cat['weapons'][w]['skins']:
                cat['weapons'][w]['skins'].append(kid)
        added.append(kid)
    skipped += [kits[k]['name'] for k in want if k not in added and kits[k]['name'] not in skipped]
    json.dump(cat, open(path, 'w'))
    print('%d finishes added: %s' % (len(added), ' '.join(sorted(added, key=int))))
    print('%d left out (no template recipe): %s' % (len(skipped), ' '.join(sorted(skipped))))


if __name__ == '__main__':
    main()
