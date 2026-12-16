#!/usr/bin/env python3
"""Add to the pack the textures CS2's own shaders read that the pack did not carry.

    python -I tools/cs2tex.py        (needs numpy and pillow; run after build_pack2.py)
    python -I tools/cs2tex.py 1458 1475    only these finishes' own textures (after add_kits.py)
    python -I tools/cs2tex.py 292 weapon_taser    and only this weapon's occlusion maps

The pack was built for a transcription of CS:GO's paint shader. Shading the CS2 way
(csgo_customweapon composites, csgo_weapon lights) needs four more things, all read from the
extracted game files (CS2_EXTRACT, default ~/code/cs2-depot/extract):

  kit.rmpUV          which of a finish's roughness / metalness / pearlescence-mask textures follow the pattern's placement.
  shared.glitter     the glitter facet texture every weapon material names (normal in r,g; mask in a).
  shared.wear        CS2's wear map, one channel at its full 2048.
  shared.grunge2     CS2's grunge image. Not the CS:GO one: lighter, and with an alpha the
                     paint shader reads as how much worn paint roughens.
  part.tex.occ       per paintable part, the WEAPON material's own occlusion map. The game
                     lights with that; the composite inputs' AO only feeds the compositing.
  part.separate      the part's composite inputs are 'separate channels' (every remodelled
                     weapon): the paint shader then runs a different wear and patina curve.
  kit.rmp, kit.rmpHas  a finish's own roughness (R), metalness (G) and pearlescence mask (B)
                     textures in one image, with which of the three it really has.
  kit.normal         a finish's own normal map. It REPLACES the weapon's on the finished
                     material (the recipe copies g_tNormal across), it is not blended.
  kit.masks          set to an all-black image for the few finishes that override the
                     weapon's masks with the engine's black default.
  kit.ov, kit.ovMask a finish's overlay picture (colour, with its coverage in the alpha) and,
                     where the recipe switches one on, the mask that confines it (one channel,
                     on the weapon's own UVs). The values are in cs2paint.json (ov).
  kit.ramp           a finish's case-hardening colour ramp, 256 square (cs2paint.json: ch).
  kit.ao             for a finish on a workshop template: the occlusion map its recipe names,
                     when the recipe says it overrides the weapon's (g_bOverrideAmbientOcclusion).
                     The August pack took any image named like the finish instead, which gave
                     two finishes a map their recipes do not use and left five without theirs.
  kit.wear, kit.grunge2  for a finish on a workshop template whose recipe names a wear or grunge
                     picture other than the standard pair: the grunge at 512, the wear map as one
                     channel at its full size (the renderer composites over the material's
                     texture as the game does, and worn paint is that map cut at a threshold).
  kit.pattern        added for the three ramp finishes the item schema calls solid colours,
                     which the pack therefore built without the pattern the ramp is read by.

A finish's own occlusion (kit.ao, already in the pack) is likewise the finished material's
occlusion, for lighting - not a composite input, which is how the renderer used to bind it.

Rewrites ../pack/catalog2.json in place and is safe to run again.
"""
import glob, hashlib, io, json, os, re, sys
from multiprocessing import Pool
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from build_pack2 import EXTRACT, GAME, PACK, SIZE, area_resize, vdf   # noqa: E402
import cs2paint as C   # noqa: E402

GRUNGE = os.path.join(EXTRACT, 'vmats/materials/models/weapons/customization/shared/gun_grunge_psd_f3419fed_Grunge.png')
WEAR = os.path.join(EXTRACT, 'vmats/materials/models/weapons/customization/shared/paint_wear_psd_a2abffd8_Wear.png')
# csgo_weapon's glitter facets: two channels of a normal and a mask in the alpha, read unfiltered (the material is nomip)
GLITTER = os.path.join(EXTRACT, 'vmats/materials/default/stickers/squares_glitter_normal_tga_25145674_GlitterNormal.png')
# One overlay names a texture the depot plan did not fetch (MP9 Pine: rubber01_grunge_tga_b6cad2cd).
# The gloves' recipes carry the same source image under another compile, so that stands in.
STAND_INS = {'rubber01_grunge_tga_b6cad2cd': os.path.join(EXTRACT, 'vcompmat/gloves/textiles/rubber01_grunge_tga_8d88a24f_Grunge1.png')}


def png_of(res):
    """A texture a material names (a .vtex resource or VRF's exported .png) -> the file on disk."""
    if not isinstance(res, str) or not res or '/default/' in res or os.path.basename(res).startswith('default_'):
        return None
    base = res[:-5] if res.endswith('.vtex') else res[:-4] if res.endswith('.png') else res
    for root in ('pkassets', 'vmats', 'game'):
        p = os.path.join(EXTRACT, root, base + '.png')
        if os.path.exists(p):
            return p
    alt = STAND_INS.get(os.path.basename(base))
    return alt if alt and os.path.exists(alt) else None


def stem(res):
    """A texture's source name without its compile hash: paint_wear_2_psd_de1520a7.vtex -> paint_wear_2."""
    return re.sub(r'_(psd|tga)_[0-9a-f]{8}$', '', os.path.splitext(os.path.basename(str(res)))[0])


def chan(path, size):
    return area_resize(np.asarray(Image.open(path).convert('RGBA')), size)[..., 0] if path else None


def job(j):
    kind, srcs, size = j
    try:
        if kind == 'rgba' or kind == 'rgb':
            a = area_resize(np.asarray(Image.open(srcs[0]).convert('RGBA')), size)
            im = Image.fromarray(a if kind == 'rgba' else a[..., :3].copy())
        elif kind == 'fit':     # a picture with its alpha, never enlarged: one overlay is 4 pixels across
            a = np.asarray(Image.open(srcs[0]).convert('RGBA'))
            im = Image.fromarray(area_resize(a, size) if max(a.shape[:2]) > size else a)
        elif kind == 'l':
            im = Image.fromarray(chan(srcs[0], size))
        elif kind == 'lfit':    # one channel, at its own size up to `size`: a wear map is cut at a threshold, so its grain is kept
            a = np.asarray(Image.open(srcs[0]).convert('RGBA'))
            im = Image.fromarray((area_resize(a, size) if max(a.shape[:2]) > size else a)[..., 0].copy())
        elif kind == 'black':
            im = Image.new('RGB', (size, size), (0, 0, 0))
        else:   # 'rmp': roughness, metalness, pearlescence mask; a missing one is filled with its neutral
            ch = [chan(p, size) for p in srcs]
            fill = (255, 0, 255)
            im = Image.fromarray(np.dstack([c if c is not None else np.full((size, size), f, np.uint8) for c, f in zip(ch, fill)]))
        buf = io.BytesIO(); im.save(buf, 'PNG', optimize=True)
        data = buf.getvalue(); name = hashlib.sha1(data).hexdigest()[:16] + '.png'
        path = os.path.join(PACK, 'tex', name)
        if not os.path.exists(path):
            open(path, 'wb').write(data)
        return j, name
    except Exception as e:      # noqa: BLE001 - one bad texture is one finish; say so and go on
        return j, 'ERR ' + str(e)[:120]


def weapon_occlusion():
    """material name -> (the weapon material's own occlusion map, are its inputs separate channels)."""
    out = {}
    for path in glob.glob(os.path.join(GAME, '**', '*_composite_inputs.vmat'), recursive=True):
        d = vdf.parse(open(path, encoding='utf-8', errors='replace').read())['Layer0']
        ref = (d.get('MaterialLayers') or {}).get('MaterialLayerReference_1')
        if not ref:
            continue
        mat = os.path.splitext(os.path.basename(ref.replace('\\', '/')))[0]
        occ, wp = None, os.path.join(GAME, ref.replace('\\', '/'))
        if os.path.exists(wp):
            w = vdf.parse(open(wp, encoding='utf-8', errors='replace').read())['Layer0']
            p = os.path.join(GAME, w['TextureAmbientOcclusion']) if w.get('TextureAmbientOcclusion') else None
            occ = p if p and os.path.exists(p) and '/default/' not in p else None
        out.setdefault(mat, (occ, d.get('F_SEPARATE_CHANNEL_INPUTS') == '1'))
    return out


def kit_params(cat):
    """kit id -> the parameters of its paint material, template and loose variables merged."""
    recipes = {os.path.basename(f)[:-9].lower(): f for f in glob.glob(os.path.join(C.EX, 'vcompmat/weapons/paints/**/*.vcompmat'), recursive=True)}
    vmats = {f[:-5].lower(): os.path.join(C.VMATS, f) for f in os.listdir(C.VMATS) if f.endswith('.vmat')}
    templates = {os.path.basename(f)[:-4]: C.read_template(f) for f in glob.glob(os.path.join(C.EX, 'templates/data/*.kv3'))}
    for kid, k in cat['kits'].items():
        if k.get('glove'):
            continue
        name = k['name'].lower()
        text = open(recipes[name]).read() if name in recipes else ''
        mats = re.findall(r'm_strSpecificContainerMaterial = (?:resource_name:)?"([^"]+)"', text)
        tpl = next((os.path.basename(m)[:-5] for m in mats if '/templates/' in m), None)
        if tpl and tpl in templates:
            p = dict(templates[tpl]); p.update(C.read_loose(text)); yield kid, 'tpl', p
        elif name in vmats:
            yield kid, 'vmat', C.read_vmat(vmats[name])


def main():
    path = os.path.join(PACK, 'catalog2.json')
    cat = json.load(open(path))
    jobs, want = {}, []          # job -> None, then its texture name; (where to put it, job)

    def ask(kind, srcs, size, put):
        j = (kind, tuple(srcs), size); jobs[j] = None; want.append((put, j))

    only = set(sys.argv[1:])     # finish ids and weapons: do just those, and leave the shared textures alone
    if not only:
        ask('rgba', [GRUNGE], 512, lambda n: cat['shared'].__setitem__('grunge2', n))
        ask('lfit', [WEAR], 2048, lambda n: cat['shared'].__setitem__('wear', n))
        ask('fit', [GLITTER], 512, lambda n: cat['shared'].__setitem__('glitter', n))

    occ = weapon_occlusion() if not only or only & set(cat['weapons']) else {}; n_occ = n_sep = 0
    for key, w in cat['weapons'].items():
        if only and key not in only:
            continue
        for body in (w.get('bodies') or {}).values():
            for part in body['parts']:
                if not part.get('paint') or part['mat'] not in occ:
                    continue
                src, sep = occ[part['mat']]
                part['separate'] = bool(sep); n_sep += sep
                if src:
                    n_occ += 1; ask('l', [src], SIZE // 2, lambda n, t=part['tex']: t.__setitem__('occ', n))

    n = dict(rough=0, metal=0, pearl=0, normal=0, patuv=0, blank=0, ov=0, ovmask=0, ramp=0, pattern=0, ao=0, wear=0, grunge2=0)
    for kid, src, p in kit_params(cat):
        if only and kid not in only:
            continue
        k = cat['kits'][kid]
        for key in ('rmp', 'rmpHas', 'normal', 'rmpPatternUV', 'rmpUV', 'ov', 'ovMask', 'ramp'):
            k.pop(key, None)
        if src == 'tpl':
            k.pop('ao', None)
            fa = png_of(p.get('g_tFinalAmbientOcclusion')) if p.get('g_bOverrideAmbientOcclusion') else None
            if fa:      # 512 with its alpha, as the pack's other finish occlusion maps are
                n['ao'] += 1; ask('rgba', [fa], 512, lambda name, k=k: k.__setitem__('ao', name))
            # A recipe names its wear and grunge pictures. Most name the standard pair (under one
            # compile or another), a third do not: a coarser wear map, an 'extreme' one that
            # strips far more, a smoother grunge, a couple drawn for the one finish.
            k.pop('wear', None); k.pop('grunge2', None)
            for key, tex, std, kind in (('wear', 'g_tWear', 'paint_wear', 'l'), ('grunge2', 'g_tGrunge', 'gun_grunge', 'rgba')):
                if p.get(tex) and stem(p[tex]) not in (std, 'default_' + std):
                    f = png_of(p[tex])
                    if f:
                        n[key] += 1; ask('lfit' if key == 'wear' else kind, [f], 2048 if key == 'wear' else 512, lambda name, k=k, key=key: k.__setitem__(key, name))
                    else:
                        print('  no %s texture for' % key, k['name'], os.path.basename(str(p[tex])))
            on = lambda flag, tex: png_of(p.get(tex)) if p.get(flag) else None
            r, m, pm, nm = on('g_bUseRoughness', 'g_tPaintRoughness'), on('g_bUseMetalness', 'g_tPaintMetalness'), on('g_bUsePearlescenceMask', 'g_tPearlescenceMask'), on('g_bUseNormalMap', 'g_tNormal')
            # A finish may override the weapon's masks with the engine's all-black default: 'none
            # of this weapon is a second or third colour'. That is an override too, not an absence.
            if p.get('g_bOverrideDefaultMasks') and 'default_black_mask' in str(p.get('g_tPaintByNumberMasks')):
                n['blank'] += 1; ask('black', ['black'], 8, lambda name, k=k: k.__setitem__('masks', name))
            # the overlay layer and the case-hardening ramp (their values: cs2paint.py)
            if p.get('g_bUseOverlay'):
                o = png_of(p.get('g_tOverlay'))
                if o:
                    n['ov'] += 1; ask('fit', [o], SIZE, lambda name, k=k: k.__setitem__('ov', name))
                else:
                    print('  no overlay texture for', k['name'], p.get('g_tOverlay'))
                om = png_of(p.get('g_tOverlayMask')) if p.get('g_bUseOverlayMask') else None
                if om:
                    n['ovmask'] += 1; ask('l', [om], SIZE, lambda name, k=k: k.__setitem__('ovMask', name))
            if p.get('F_CASE_HARDENING'):
                rp = png_of(p.get('g_tCaseHardeningColorRamp'))
                if rp:
                    n['ramp'] += 1; ask('fit', [rp], 256, lambda name, k=k: k.__setitem__('ramp', name))
                else:
                    print('  no ramp texture for', k['name'], p.get('g_tCaseHardeningColorRamp'))
                if not k.get('pattern') and png_of(p.get('g_tPattern')):
                    n['pattern'] += 1; ask('fit', [png_of(p.get('g_tPattern'))], SIZE, lambda name, k=k: k.__setitem__('pattern', name))
        else:
            r = png_of(p.get('TexturePaintRoughness')) if p.get('F_ROUGHNESS_TEXTURE') else None
            m = png_of(p.get('TexturePaintMetalness')) if p.get('F_METALNESS_TEXTURE') else None
            pm = png_of(p.get('TexturePearlescenceMask')) if p.get('F_PEARLESCENCE_MASK') else None
            nm = png_of(p.get('TextureNormal')) if p.get('F_OVERRIDE_NORMAL') else None
        if r or m or pm:
            k['rmpHas'] = [int(bool(r)), int(bool(m)), int(bool(pm))]
            # Each of the three is sampled with the pattern's placement or the weapon's own UVs,
            # by a switch of its own. A material that does not write a switch down has the
            # shader's default, and those differ: roughness and the pearlescence mask follow
            # the pattern, metalness does not. (Until build 13 this was one flag, set only when
            # written down - which left every older finish's roughness on the weapon's UVs.)
            uv = [int(bool(p.get(f, d))) for f, d in (('g_bRoughnessUsesPatternUVs', 1), ('g_bMetalnessUsesPatternUVs', 0), ('g_bPearlescenceMaskUsesPatternUVs', 1))]
            k['rmpUV'] = [a & b for a, b in zip(uv, k['rmpHas'])]; n['patuv'] += any(k['rmpUV'])
            for key, v in (('rough', r), ('metal', m), ('pearl', pm)):
                n[key] += bool(v)
            ask('rmp', [r, m, pm], SIZE, lambda name, k=k: k.__setitem__('rmp', name))
        if nm:
            n['normal'] += 1; ask('rgb', [nm], SIZE, lambda name, k=k: k.__setitem__('normal', name))

    print('%d textures to write' % len(jobs), flush=True)
    with Pool(8) as pool:
        for i, (j, name) in enumerate(pool.imap_unordered(job, list(jobs), chunksize=2)):
            jobs[j] = name
            if name.startswith('ERR'):
                print('  failed:', j[1], name)
            if i % 100 == 99:
                print('  %d' % (i + 1), flush=True)
    for put, j in want:
        if jobs[j] and not jobs[j].startswith('ERR'):
            put(jobs[j])
    json.dump(cat, open(path, 'w'))
    print('grunge2 %s; %d weapon occlusion maps, %d parts on separate channels; finishes with their own roughness %d, metalness %d, pearlescence mask %d, normal map %d (%d on pattern UVs); %d that blank the masks' % (
        cat['shared'].get('grunge2'), n_occ, n_sep, n['rough'], n['metal'], n['pearl'], n['normal'], n['patuv'], n['blank']))
    print('overlays %d (%d with a mask texture), case-hardening ramps %d, patterns added for them %d, own occlusion maps on template finishes %d, own wear pictures %d, own grunge %d' % (n['ov'], n['ovmask'], n['ramp'], n['pattern'], n['ao'], n['wear'], n['grunge2']))


if __name__ == '__main__':
    main()
