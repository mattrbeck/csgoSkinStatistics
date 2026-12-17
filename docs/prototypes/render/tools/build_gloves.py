#!/usr/bin/env python3
"""Glove meshes in the pose the game's icon generator gives them, and each glove finish's
paint material.

    python -I tools/build_gloves.py <pack-dir> [<extract>/glovepaint <extract>/glovemat]

A glove model (agents/models/shared/arms/glove_*/glove_*.vmdl) is a pair of skinned hands in
a bind pose, arms forward. It carries a one-frame animation named `icon_pose` - not the
weapons' `inventory_icon` - that lays the two gloves across each other the way the icon
shows them. The models are decompiled with it:

    Source2Viewer-CLI -i pak01_dir.vpk -o extract/game_icon -d -f agents/models/shared/arms/glove_ \
        -e vmdl_c --gltf_export_format gltf --gltf_animation_list icon_pose

This skins the world model's two glove meshes to that pose (the bare arm is left out) and
writes <pack>/mesh2/<glove>.hd.bin plus a `bodies.hd` record in catalog2.json, flagged
`posed`, so the renderer frames it with the staging file's camera like any weapon.

With the two extract folders it also carries over what paints a glove. A glove finish is a
material of the shader csgo_customglove ("multilayer textile compositing shader for
gloves"): four textile layers chosen per texel by a layer mask, each with a detail, a detail
normal, a damage normal and a grunge texture, an eight-colour palette picked by the mask's
alpha, and an optional pattern. The game runs that shader once per output into 2048-pixel
textures (gloves/paints/_shared_paint_generic.vcompmat) and lights the result with
csgo_character. The renderer does the same (skinrender.js, GLOVE_FS), so each finish gets
`glove2`: the shader's parameters as the material file gives them, and its textures.

    Source2Viewer-CLI -i pak01_dir.vpk -o extract/glovepaint -d -f gloves/paints/ -e vmat_c
    Source2Viewer-CLI -i pak01_dir.vpk -o extract/glovemat -d -f characters/models/shared/arms/glove_ -e vmat_c

Re-run after any rebuild of the pack: catalog2.json is written by other tools too.
"""
import hashlib, io, json, os, re, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_pack2 as bp  # noqa: E402
import iconpose  # noqa: E402

MODELS = {'sporty_gloves': 'glove_sporty', 'slick_gloves': 'glove_slick', 'leather_handwraps': 'glove_handwrap',
          'motorcycle_gloves': 'glove_motorcycle', 'specialist_gloves': 'glove_specialist',
          'studded_bloodhound_gloves': 'glove_bloodhound', 'studded_hydra_gloves': 'glove_hydra',
          'studded_brokenfang_gloves': 'glove_brokenfang'}


def vmat(path):
    """A decompiled material: {key: number | [numbers] | 'texture path'} and its attributes."""
    out, attrs, block = {}, {}, None
    for line in open(path, errors='replace'):
        m = re.match(r'\s*"([^"]+)"\s+"([^"]*)"\s*$', line)
        if not m:
            b = re.match(r'\s*"?(\w+)"?\s*$', line)
            if b and b.group(1) not in ('Layer0',):
                block = b.group(1)
            continue
        k, v = m.groups()
        if block == 'Attributes':
            attrs[k] = v
            continue
        if block == 'MaterialLayers':
            continue
        if v.startswith('['):
            out[k] = [float(x) for x in v.strip('[]').split()]
        else:
            try:
                out[k] = float(v)
            except ValueError:
                out[k] = v
    return out, attrs


def vmat_raw(path, tex_root):
    """The same from `Source2Viewer-CLI -i x.vmat_c -b DATA`, for a material VRF would not
    decompile because one of its textures sits in an archive that is not downloaded. Textures
    are looked for in tex_root, where they were decompiled one by one; a missing one is None."""
    out, name = {}, None
    for line in open(path, errors='replace'):
        m = re.match(r'\s*m_name = "([^"]+)"', line)
        if m:
            name = m.group(1)
            continue
        m = re.match(r'\s*(m_nValue|m_flValue|m_value|m_pValue) = (.*)$', line)
        if not m or name is None:
            continue
        kind, v = m.groups()
        if kind == 'm_pValue':
            r = re.search(r'resource:"([^"]+)\.vtex"', v)
            f = r and r.group(1) + '.png'
            out['Texture' + name[3:]] = f if f and os.path.exists(os.path.join(tex_root, f)) else None
            if r and out['Texture' + name[3:]] is None:
                out.setdefault('_missing', []).append(name[3:])
        elif kind == 'm_value':
            if v.strip().startswith('['):      # the rest are names of textile materials
                out[name] = [float(x) for x in v.strip('[] \n').split(',')]
        else:
            out[name] = float(v)
        name = None
    return out


# what an unset texture slot is taken as (only ever a layer no texel selects)
FLAT = dict(Detail=(128, 128, 128, 255), DetailNormal=(128, 128, 255, 255), DamageNormal=(128, 128, 255, 255), Grunge=(255, 255, 255, 0),
            Pattern=(0, 0, 0, 255), Noise=(128, 128, 128, 255), Normal=(128, 128, 255, 255), Surface=(128, 255, 0, 128), LayerMask=(0, 0, 0, 0))
# slot -> (largest side kept, channels the shader reads)
SLOTS = dict(LayerMask=(1024, 'RGBA'), Surface=(1024, 'RGBA'), Normal=(1024, 'RGB'), Pattern=(1024, 'RGB'), Noise=(256, 'RGB'),
             Detail=(512, 'RGBA'), DetailNormal=(512, 'RGB'), DamageNormal=(512, 'RGB'), Grunge=(512, 'RGBA'))
_done = {}


def texture(root, value, slot, tex_dir, alt=None):
    """One texture slot into <pack>/tex, named by content; a constant becomes a 4-pixel image."""
    from PIL import Image
    side, mode = SLOTS[slot]
    key = (json.dumps(value), slot)
    if key in _done:
        return _done[key]
    if isinstance(value, str):
        im = Image.open(os.path.join(alt if alt and not os.path.exists(os.path.join(root, value)) else root, value)).convert('RGBA')
        if slot in ('Detail', 'DetailNormal', 'DamageNormal', 'Grunge'):      # one array per kind in the renderer: one size
            im = im.resize((side, side), Image.LANCZOS) if im.size != (side, side) else im
        elif max(im.size) > side:
            # the mask's alpha is an index, not a quantity: never blend it
            im = im.resize((side, side), Image.NEAREST if slot == 'LayerMask' else Image.LANCZOS)
    else:
        c = FLAT[slot] if value is None else tuple(int(round(min(max(x, 0), 1) * 255)) for x in (list(value) + [1, 1, 1, 1])[:4])
        im = Image.new('RGBA', (4, 4) if slot not in ('Detail', 'DetailNormal', 'DamageNormal', 'Grunge') else (side, side), c)
    buf = io.BytesIO()
    im.convert(mode).save(buf, 'PNG', optimize=True)
    name = hashlib.sha1(buf.getvalue()).hexdigest()[:16] + '.png'
    out = os.path.join(tex_dir, name)
    if not os.path.exists(out):
        open(out, 'wb').write(buf.getvalue())
    _done[key] = name
    return name


# (paint kit id, internal name, display name) of finishes real items carry that the catalogue lacks
EXTRA = {'sporty_gloves': [('10076', 'sporty_jaguar', 'Nocts')]}


def roll_bounds(path):
    """{variable: [[min, max] per component]} for the placement variables a recipe declares with bounds."""
    if not os.path.exists(path):
        return {}
    out, s = {}, open(path, errors='replace').read()
    for m in re.finditer(r'm_strName = "(g_f(?:Pattern|Grunge)TexCoord(?:Offset|Rotation))"(.*?)\}', s, re.S):
        if 'm_bHasFloatBounds = true' not in m.group(2):
            continue
        comp = []
        for c in 'XY':
            lo, hi = re.search(r'm_flValueFloat%s_Min = ([-\d.e]+)' % c, m.group(2)), re.search(r'm_flValueFloat%s_Max = ([-\d.e]+)' % c, m.group(2))
            if lo and hi:
                comp.append([float(lo.group(1)), float(hi.group(1))])
        if comp:
            out[m.group(1)] = comp
    return out


def paints(cat, pack, paint_root, mat_root):
    tex_dir, ex = os.path.join(pack, 'tex'), os.path.dirname(mat_root)
    done, missing, standin = 0, [], []
    generic = roll_bounds(os.path.join(ex, 'vcompmat/gloves/paints/_shared_paint_generic.vcompmat'))
    assert len(generic) == 4, generic
    for key, model in MODELS.items():
        w = cat['weapons'][key]
        # which hand a part is, and which of the item's two seeds it rolls with, are attributes of the model's own material
        for rec in w['bodies']['hd']['parts']:
            mp = os.path.join(mat_root, 'characters/models/shared/arms', model, 'materials', rec['mat'] + '.vmat')
            if os.path.exists(mp):
                _, at = vmat(mp)
            else:   # not decompiled (it names a texture in an archive that is not downloaded): read the dump of its data block
                raw = open(os.path.join(ex, 'glovemat_raw', rec['mat'] + '.txt'), errors='replace').read()
                at = {a: int(b) for a, b in re.findall(r'm_name = "(left|seed_offset)"\s*m_nValue = (\d+)', raw)}
            rec['left'], rec['seedAlt'] = int(at.get('left', 0)), int(at.get('seed_offset', 0))
        # A finish the August catalogue lacks: its entry is a copy of another finish of the same
        # glove (the fields the first pack's flat palette reads are the donor's and unused here).
        for kid, name, label in EXTRA.get(key, []):
            if kid not in cat['kits']:
                donor = next(cat['kits'][str(x)] for x in w['skins'] if 'glove3' not in cat['kits'][str(x)])
                cat['kits'][kid] = dict({f: v for f, v in donor.items() if f != 'glove2'}, name=name, label=label, paintindex=int(kid))
                w['skins'].append(kid)
        for kid in w['skins']:
            k = cat['kits'][str(kid)]
            if 'glove3' in k:      # the newer program's finishes: tools/build_gloves3.py
                continue
            path, raw = os.path.join(paint_root, 'gloves/paints', k['name'] + '.vmat'), os.path.join(ex, 'glovepaint_raw', k['name'] + '.txt')
            if not os.path.exists(path):      # one recipe (sporty_jaguar) names its material among the textiles
                alt = os.path.join(paint_root, 'gloves/textiles', k['name'] + '.vmat')
                path = alt if os.path.exists(alt) else path
            if os.path.exists(path):
                m, _ = vmat(path)
            elif os.path.exists(raw):
                m = vmat_raw(raw, os.path.join(ex, 'glovetex'))
            else:
                missing.append(k['name'])
                k.pop('glove2', None)
                continue
            p = {a: b for a, b in m.items() if a.startswith('g_') and b is not None and not isinstance(b, str)}
            t = {}
            for slot in ('LayerMask', 'Surface', 'Normal', 'Pattern', 'Noise'):
                t[slot] = texture(paint_root, m.get('Texture' + slot), slot, tex_dir, os.path.join(ex, 'glovetex'))
            for slot in ('Detail', 'DetailNormal', 'DamageNormal', 'Grunge'):
                t[slot] = [texture(paint_root, m.get('Texture%s%d' % (slot, i)), slot, tex_dir, os.path.join(ex, 'glovetex')) for i in (1, 2, 3, 4)]
            k['glove2'] = dict(p=p, t=t, pattern=int(m.get('F_PATTERN', 0)), cloth=int(m.get('F_CLOTH_SHADING', 0)), aniso=int(m.get('F_ANISOTROPIC_GLOSS', 0)))
            # Where the seed may put the pattern and the grunge. The shared recipe rolls four
            # variables between bounds (offsets 0-1, rotations 0-360); a finish's own recipe
            # narrows the ones it lists, and the ones it does not list keep the shared bounds -
            # the material's own offset and rotation are overwritten either way. (The first
            # pack fell back to the material's value for an unlisted one: Guerrilla's camouflage
            # sat at offset 0, 0 where its icon has it at 0.42, 0.09, seed 0's roll.)
            own = roll_bounds(os.path.join(ex, 'vcompmat/gloves/paints', k['name'] + '.vcompmat'))
            b = {n: own.get(n, generic[n]) for n in generic}
            k['glove2']['roll'] = [b['g_fPatternTexCoordOffset'][0], b['g_fPatternTexCoordOffset'][1], b['g_fPatternTexCoordRotation'][0],
                                   b['g_fGrungeTexCoordOffset'][0], b['g_fGrungeTexCoordOffset'][1], b['g_fGrungeTexCoordRotation'][0]]
            if m.get('_missing'):      # drawn with a flat stand-in until the archive is there
                k['glove2']['standin'] = m['_missing']
                standin.append('%s (%s)' % (k['name'], ', '.join(m['_missing'])))
            done += 1
    print('%d glove finishes with their paint material, %d textures; %d without one: %s' % (done, len(set(_done.values())), len(missing), ', '.join(missing)))
    print('%d of them with a stand-in for a texture in an archive that is not downloaded: %s' % (len(standin), '; '.join(standin)))


def main():
    pack = sys.argv[1]
    cp = os.path.join(pack, 'catalog2.json')
    cat = json.load(open(cp))
    for key, model in MODELS.items():
        path = os.path.join(iconpose.ICON, 'agents/models/shared/arms', model, model + '.gltf')
        g = json.load(open(path))
        bufs = bp.gltflib._buffers(g, os.path.dirname(path))
        pose = iconpose.skin_matrices(path, pose='icon_pose')
        # material names come from the plain decompile (extract/game); this one carries none
        gm = json.load(open(os.path.join(iconpose.EXTRACT, 'game/agents/models/shared/arms', model, model + '.gltf')))
        names = [gm['materials'][q['material']]['name'] for m in gm['meshes'] if (m.get('name') or '').endswith('.worldmodel') for q in m['primitives']]
        parts, seen = [], 0
        for mesh in g['meshes']:
            if not (mesh.get('name') or '').endswith('.worldmodel'):
                continue
            for prim in mesh['primitives']:
                at, mat = prim['attributes'], names[seen]
                seen += 1
                if not mat.startswith('glove_'):      # the bare hand inside a fingerless glove: the icon has none
                    continue
                p = bp.gltflib.accessor(g, bufs, at['POSITION']).astype(np.float64)
                u = bp.gltflib.accessor(g, bufs, at['TEXCOORD_0']).astype(np.float64)
                n = bp.gltflib.accessor(g, bufs, at['NORMAL']).astype(np.float64)
                tri = bp.gltflib.accessor(g, bufs, prim['indices']).reshape(-1, 3).astype(np.int64)
                pp, nn, _, _ = bp.icon_pose(g, bufs, at, p, n, pose)
                used = np.unique(tri)
                remap = np.zeros(len(p), np.int64)
                remap[used] = np.arange(len(used))
                parts.append(dict(mat=mat, p=p[used], pp=pp[used], u=u[used], n=nn[used], tri=remap[tri], paint=False))
        z, meta, recs = bp.pack_body(parts)
        w = cat['weapons'][key]
        for r in recs:
            r.update(paint=True, tex=dict(w['tex']))
        rel = 'mesh2/%s.hd.bin' % key
        open(os.path.join(pack, rel), 'wb').write(z)
        w['bodies'] = dict(hd=dict(mesh=rel, parts=recs, posed=True, **meta))
        span = np.array(meta['pmax']) - np.array(meta['pmin'])
        print('%-28s %-18s %5d verts  parts %s  box %s in' % (key, model, meta['nv'], [r['mat'] for r in recs], np.round(span / 0.0254, 1).tolist()))
    if len(sys.argv) > 3:
        paints(cat, pack, sys.argv[2], sys.argv[3])
    json.dump(cat, open(cp, 'w'), separators=(',', ':'))


if __name__ == '__main__':
    main()
