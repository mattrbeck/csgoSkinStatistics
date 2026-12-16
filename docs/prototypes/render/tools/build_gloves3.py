#!/usr/bin/env python3
"""The newer glove finishes (2025 on: gloves/paints/volatile_02), which the pack never carried.

    python -I tools/build_gloves3.py <pack-dir> <extract>

Their recipes (<extract>/vcompmat/gloves/paints/volatile_02/*.vcompmat) name a paint material
each (items/assets/paintkits/volatile_02/*.vmat) and one shared template material,
workshop/paintkits/templates/glove_compositor.vmat. The paint material's shader,
csgo_customglove_preview, is only what the workshop tool shows it with; the recipe copies its
values onto the template, whose shader is the compositor: csgo_customglove built with
S_BACKWARDS_COMPATIBILITY (tools/glove3_shader.py turns that program into WebGL). So a finish
here is: every uniform of that program as the engine would set it - the material's value, else
the template's, else the shader's default, run through the shader's own compiled expressions
(tools/vfxexpr.py) - plus its textures, and the bounds between which the recipe rolls, from
the item's seed, where each layer, the pattern, the damage and the grime sit.

Textures are read as the game stores them, undecoded: the program does its own unpacking (a
layer normal is in alpha and green, the glove's normal map is octahedral), and the
decompiler's default export undoes those encodings for viewing.

    Source2Viewer-CLI -i pak01_dir.vpk -o <extract>/pkassets_raw -d -e vtex_c \
        -f items/assets/paintkits/volatile_02/ --texture_decode_flags none      (and each texture outside that folder)

Writes, per finish, a kit in catalog2.json with `glove3` (and adds it to its glove's skins),
and its textures into <pack>/tex. Re-run after any rebuild of the pack.
"""
import hashlib, io, json, os, re, sys
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import vfxexpr as vx  # noqa: E402

LAYER = 512       # every layer texture, so the four of a kind stack into one array
KINDS = ('Surface', 'SurfaceNormal', 'SurfaceProperties', 'Substrate', 'SubstrateNormal', 'SubstrateProperties', 'Damage', 'Grime')
SINGLE = dict(LayerId=1024, TintId=None, ObjectProperties=1024, Normal=1024, Pattern=1024, PatternProperties=512)   # None: never resampled (an id)
SRGB = ('Surface', 'Substrate', 'Grime', 'Pattern')      # colour, read through an sRGB format
# the recipe rolls these, in this order, from the item's seed
ROLLED = [('g_vUvOffset1', 2), ('g_vUvOffset2', 2), ('g_vUvOffset3', 2), ('g_vUvOffset4', 2), ('g_fPatternTexCoordRotation', 1), ('g_vPatternTexCoordOffset', 2),
          ('g_fDamageTexCoordRotation', 1), ('g_vDamageTexCoordOffset', 2), ('g_fGrimeTexCoordRotation', 1), ('g_vGrimeTexCoordOffset', 2)]
RUNTIME = {'g_fWearProgress', 'g_nOutputMode'}            # set by the renderer per draw


def vmat(path):
    return dict(re.findall(r'^\s*"([^"]+)"\s+"([^"]*)"\s*$', open(path, errors='replace').read(), re.M))


def floats(text):
    return [float(x) for x in text.strip('[]').split()]


def box(a, n):
    """Area-average an array down to n by n (sizes are powers of two), or repeat it up; each axis on its own."""
    for ax in (0, 1):
        s = a.shape[ax]
        if s > n:
            sh = list(a.shape); sh[ax:ax + 1] = [n, s // n]
            a = a.reshape(sh).mean(axis=ax + 1)
        elif s < n:
            a = np.repeat(a, n // s, axis=ax)
    return a


_done = {}


def texture(raw_root, value, slot_name, size, tex_dir, exact=False):
    """One texture slot into the pack: (file name, average colour). A slot may hold a constant instead of a file."""
    key = (value, size, exact)
    if key in _done:
        return _done[key]
    if value.startswith('['):
        c = np.clip(np.array(floats(value) + [0, 0, 0, 0])[:4], 0, 1)
        a = np.tile((c * 255 + 0.5).astype(np.uint8), (4, 4, 1))
    else:
        src = re.sub(r'_%s\.png$' % re.escape(slot_name), '.png', value)
        a = np.asarray(Image.open(os.path.join(raw_root, src)).convert('RGBA'))
    n = size if exact else min(size, max(a.shape[:2])) if size else 0     # a layer goes to exactly `size`; a map is only ever made smaller; an id is left alone
    if n and (a.shape[0] != n or a.shape[1] != n):
        a = np.clip(box(a.astype(np.float64), n) + 0.5, 0, 255).astype(np.uint8)
    buf = io.BytesIO(); Image.fromarray(a, 'RGBA').save(buf, 'PNG', optimize=True)
    name = hashlib.sha1(a.tobytes() + str(a.shape).encode()).hexdigest()[:16] + '.png'
    p = os.path.join(tex_dir, name)
    if not os.path.exists(p):
        open(p, 'wb').write(buf.getvalue())
    f = a.reshape(-1, 4) / 255.0
    _done[key] = (name, f.mean(0), np.append(vx.s2l(f[:, :3]).mean(0), f[:, 3].mean()))
    return _done[key]


def recipe(path):
    """(paint material path, {rolled variable: [[lo, hi] per component]}) of a finish's recipe."""
    s = open(path, errors='replace').read()
    mat = re.search(r'm_strResourceMaterial = resource_name:"([^"]+)"', s).group(1)
    head = s[:s.index('m_vecPropertyMutators')] if 'm_vecPropertyMutators' in s else s
    bounds, defaults = {}, {}
    for m in re.finditer(r'm_strName = "(g_[fv]\w+)"(.*?)(?=m_strName = "|\Z)', head, re.S):
        b, comp = m.group(2), []
        for c in 'XY':
            v = re.search(r'm_flValueFloat%s = ([-\d.e]+)' % c, b)
            lo, hi = re.search(r'm_flValueFloat%s_Min = ([-\d.e]+)' % c, b), re.search(r'm_flValueFloat%s_Max = ([-\d.e]+)' % c, b)
            if lo and hi and 'm_bHasFloatBounds = true' in b:
                comp.append([float(lo.group(1)), float(hi.group(1))])
            elif v:
                comp.append([float(v.group(1))] * 2)
        if comp and m.group(1) not in bounds:
            bounds[m.group(1)] = comp
        dv = [float(x) for x in re.findall(r'm_flValueFloat[XY] = ([-\d.e]+)', b)]
        if dv and m.group(1) not in defaults:
            defaults[m.group(1)] = dv
    # The recipe overwrites the paint material's mirror flag for one glove of the pair: the one
    # whose material is marked `left`, or - in two recipes, whose condition is reversed - the other.
    left = re.search(r'm_strName = "g_bFlipFixup"\s*m_nVariableType = "LOOSE_VARIABLE_TYPE_BOOLEAN"\s*(?:m_bValueBoolean = (\w+))?\s*\}\s*m_vecConditions\s*=\s*\[(.*?)\]', s, re.S)
    assert left and '"handedness"' in left.group(2) and '"left"' in left.group(2), path
    return mat, bounds, (int(left.group(1) == 'true'), 'm_bPassWhenTrue = false' not in left.group(2)), defaults


def roll_plan(path):
    """The recipe's roll instructions that can run, in order: [{alt, hand, seq}].

    Each instruction starts a fresh stream from one of the item's two seeds (alt: the second)
    and rolls its variables in its own order; seq holds, per number drawn, the index of the
    value it sets (see ROLLED) or -1 where the name is not one of the program's settings (the
    recipes use such names to draw numbers and discard them, and two of them misname the damage
    and grime offsets). hand: 0 runs for the glove whose material has seed_offset != 1, 1 for
    the one that has it, None for both. A condition on one of the recipe's own switches is
    settled here from the switch's declared value; one on a name the recipe never declares
    (instance_params.seed_offset) cannot hold."""
    s = open(path, errors='replace').read()
    head, body = s[:s.index('m_vecPropertyMutators')], s[s.index('m_vecPropertyMutators'):]
    index, i = {}, 0
    for var, n in ROLLED:
        for c in 'xy'[:n]:
            index[var + '.' + c] = i
            i += 1
    declared = {m.group(1): m.group(2) or 'false' for m in re.finditer(r'm_strName = "(\w+)"(?:(?!m_strName).)*?LOOSE_VARIABLE_TYPE_BOOLEAN"\s*(?:m_bValueBoolean = (\w+))?', head, re.S)}
    plan = []
    for part in re.split(r'(?=m_nMutatorCommandType = )', body)[1:]:
        q = re.sub(r'\s+', ' ', part)
        if 'RANDOM_ROLL' not in q[:140]:
            continue
        seed = re.search(r'SeedInputVar = "([^"]+)"', q).group(1)
        names = re.findall(r'"([^"]+)"', re.search(r'InputVarsToRoll = \[(.*?)\]', q).group(1))
        hand, runs = None, True
        for c in re.finditer(r'ContainerName = "([^"]+)" m_strMutatorConditionContainerVarName = "([^"]+)" m_strMutatorConditionContainerVarValue = "([^"]+)"(.*?)\}', q):
            box, var, val, want = c.group(1), c.group(2), c.group(3), 'm_bPassWhenTrue = false' not in c.group(4)
            if box == 'material_seed' and var == 'seed_offset' and val == '1':
                hand = 1 if want else 0
            elif box == 'instance_params' and var in declared:
                runs = runs and ((('1' if declared[var] == 'true' else '0') == val) == want)
            else:
                runs = runs and not want        # an undeclared name equals nothing
        if not runs:
            continue
        seq = []
        for nm in names:
            base, _, sw = nm.replace('instance_params.', '').rpartition('.')
            seq += [index.get(base + '.' + c, -1) for c in sw]
        plan.append(dict(alt=int(seed.endswith('Alt')), hand=hand, seq=seq))
    return plan


def members(shader_text):
    return re.findall(r'^\s+(\w+) (g_\w+);', shader_text[shader_text.index('struct'):shader_text.index('};')], re.M)


def main():
    pack, ex = sys.argv[1], sys.argv[2]
    tex_dir, raw = os.path.join(pack, 'tex'), os.path.join(ex, 'pkassets_raw')
    cat = json.load(open(os.path.join(pack, 'catalog2.json')))
    P = vx.Params(os.path.join(ex, 'shaders/customglove_features.txt'))
    tok = {vx.token(n): n for n in P.p}
    render = os.path.dirname(HERE)
    need = {v: members(open(os.path.join(render, 'glove3.%s.fs.txt' % v)).read()) for v in ('tint', 'plain')}
    template = vmat(os.path.join(ex, 'templates/workshop/paintkits/templates/glove_compositor.vmat'))
    game = open(os.path.join(ex, 'cs2out/scripts/items/items_game.txt'), errors='replace').read()
    english = open(os.path.join(ex, 'cs2out/resource/csgo_english.txt'), errors='replace').read()
    icons = os.listdir(os.path.join(ex, 'icons/panorama/images/econ/default_generated'))
    gloves = {k: w for k, w in cat['weapons'].items() if w['cls'] == 'glove'}

    done, skipped = [], []
    for m in re.finditer(r'"(\d+)"\s*\{([^{}]*"composite_material_path"\s+"gloves/paints/volatile_02/[^{}]*)\}', game):
        kid, kv = m.group(1), dict(re.findall(r'"(\w+)"\s+"([^"]*)"', m.group(2)))
        name, tag, comp = kv['name'], kv.get('description_tag', '').lstrip('#'), kv['composite_material_path']
        wkey = next((w for w in gloves if '%s_%s_light_png.png' % (w, name) in icons), None)
        mat_path, bounds, flip_left, defaults = recipe(os.path.join(ex, 'vcompmat', comp))
        mp = os.path.join(ex, 'pkassets', mat_path)
        if not wkey or not os.path.exists(mp):
            skipped.append('%s (%s)' % (name, 'no icon' if not wkey else 'material not on disk'))
            continue
        M = vmat(mp)
        lab = re.search(r'"%s"\s+"([^"]*)"' % re.escape(tag), english, re.I)
        tint = int(M.get('F_TINT_ID', 0))
        combos = [1, 1, 1, int(M.get('F_PATTERN', 0)), int(M.get('F_PATTERN_PAINT', 0)), int(M.get('F_PUFFY_PAINT', 0)), tint, 0]

        t, avg = {}, {}
        for slot, size in SINGLE.items():
            if slot == 'TintId' and not tint: continue
            v = M.get('Texture' + slot) or template['Texture' + slot]
            t[slot], _, avg['g_t' + slot] = texture(raw, v, slot, size or 0, tex_dir)
        for kind in KINDS:
            t[kind] = []
            for i in '1234':
                v = M.get('Texture' + kind + i) or template.get('Texture' + kind + i) or '[0.5 0.5 1.0 0.5]'
                n, g, lin = texture(raw, v, kind + i, LAYER, tex_dir, exact=True)
                t[kind].append(n); avg['g_t' + kind + i] = lin if kind in SRGB else g

        def get(h):
            n = tok.get(h)
            if n is None: raise KeyError('token %08x' % h)
            if n in avg: return avg[n]
            if n in M: return floats(M[n])
            if n in template: return floats(template[n])
            d = P.p[n]
            return d['fdef'] if d['fdef'] is not None else [float(x) for x in (d['idef'] or [0])]

        u = {}
        for ty, n in need['tint' if tint else 'plain']:
            if n in RUNTIME: continue
            r = P.p[n]
            # three names carry two expressions, the older program's first; the newer's are the renderer's (skinrender.js _gloveBake3)
            val = vx.evaluate(r['expr'], get, combos) if r['expr'] else np.asarray(vx._v(get(vx.token(n))))
            if ty == 'mat4':
                assert val.shape == (4, 4), n
                u[n] = [round(float(x), 6) for x in val.flatten()]      # rows, for a column vector: uploaded as is, the program multiplies the vector on the left
            elif ty in ('int', 'float'):
                u[n] = int(round(val[0])) if ty == 'int' else round(float(val[0]), 6)
            else:
                u[n] = [round(float(x), 6) for x in val[:int(ty[-1])]]
        vs = dict(uvScale=[(floats(M.get('g_vUvScale' + i) or template.get('g_vUvScale' + i) or '1 1') + [1, 1])[:2] for i in '1234'],
                  patScale=(get(vx.token('g_vPatternTexCoordScale')) + [1, 1])[:2], patCenter=(get(vx.token('g_vPatternTexCoordCenter')) + [0, 0])[:2],
                  patDistortion=float(get(vx.token('g_fPatternNormalDistortion'))[0]) * 0.1, flip=flip_left[0] if not flip_left[1] else int(float(M.get('g_bFlipFixup', 0))), flipLeft=flip_left[0] if flip_left[1] else int(float(M.get('g_bFlipFixup', 0))))
        roll, unrolled = [], []
        for var, n in ROLLED:
            own = bounds.get(var) or [[v, v] for v in (get(vx.token(var)) + [0, 0])[:n]]
            roll += (own + [own[-1]])[:n]
            unrolled += ((defaults.get(var) or []) + [0, 0])[:n]      # what the recipe passes on where it does not roll

        w = cat['weapons'][wkey]
        like = cat['kits'][str(w['skins'][0])] if str(kid) not in cat['kits'] else cat['kits'][str(kid)]
        k = {f: like[f] for f in ('style', 'styleName', 'patternScale', 'offX', 'offY', 'rot', 'wearRemap', 'wearDefault', 'kitSeed', 'phongExponent',
                                  'phongAlbedoBoost', 'col0', 'col1', 'col2', 'col3', 'sprayRot', 'sprayOffset', 'sprayBlend', 'ignoreSize') if f in like}
        k.update(label=lab.group(1) if lab else name, name=name, paintindex=kid, legacy=False,
                 glove3=dict(fs='tint' if tint else 'plain', u=u, vs=vs, t=t, roll=roll, unrolled=unrolled, rolls=roll_plan(os.path.join(ex, 'vcompmat', comp)), cloth=1, sheen=float(M.get('g_flSheenScale', 0.667))))
        cat['kits'][str(kid)] = k
        if kid not in [str(x) for x in w['skins']]:
            w['skins'].append(type(w['skins'][0])(kid))
        done.append(name)
    json.dump(cat, open(os.path.join(pack, 'catalog2.json'), 'w'), separators=(',', ':'))
    print('%d newer glove finishes, %d textures; skipped %d: %s' % (len(done), len({v[0] for v in _done.values()}), len(skipped), '; '.join(skipped)))


if __name__ == '__main__':
    main()
