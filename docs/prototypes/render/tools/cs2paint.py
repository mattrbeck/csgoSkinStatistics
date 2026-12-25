#!/usr/bin/env python3
"""Collect CS2's own paint values for every finish in the pack.

    python3 -I tools/cs2paint.py

The pack's colours and gloss are the CS:GO schema's (items_game). CS2 does not shade from those:
every finish has a composite recipe, weapons/paints/**/<name>.vcompmat, which either points at a
material authored for CS2 (materials/.../paints/vmats/<name>.vmat, the 1,075 older finishes) or
carries its values as loose variables over a workshop template (the 285 newer ones). Those hold
the colours, a brightness, a roughness and a pearlescence, and they are not the CS:GO numbers:
Tiger Tooth is (66, 40, 5) in items_game and (198, 136, 55) here.

Reads ~/code/cs2-depot/extract (CS2_EXTRACT): vcompmat/, vmats/, and templates/data/*.kv3 - the
DATA block of each workshop/paintkits/templates/*_template.vmat_c, printed with the VRF CLI
(-b DATA; they do not decompile without archives the depot plan leaves out).
Writes cs2paint.json beside the renderer: { bias: { <weapon material>: n }, kits: { <id>: { src, style, c, bright, rough, ... } } }
with colours as sRGB 0-255, the encoding both sources and items_game use.
"""
import glob, json, math, os, re, sys

RENDER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EX = os.environ.get('CS2_EXTRACT', os.path.expanduser('~/code/cs2-depot/extract'))
VMATS = os.path.join(EX, 'vmats/materials/models/weapons/customization/paints/vmats')


def num(s):
    f = float(s)
    return int(f) if f == int(f) else round(f, 4)


def vec(s):
    return [float(x) for x in re.split(r'[\s,]+', s.strip('[] ')) if x]


def read_vmat(path):
    """VRF's text for a compiled material: "key" "value" lines."""
    out = {}
    for k, v in re.findall(r'^\s*"?([A-Za-z_0-9]+)"?\s+"([^"]*)"', open(path, encoding='utf-8', errors='replace').read(), re.M):
        if v.startswith('['):
            out[k] = vec(v)
        else:
            try:
                out[k] = num(v)
            except ValueError:
                out[k] = v
    return out


def read_template(path):
    """A compiled material's DATA block as KV3: int, float, vector and texture parameter lists."""
    s = open(path).read()
    out = {k: int(v) for k, v in re.findall(r'm_name = "([^"]+)"\s+m_nValue = (-?\d+)', s)}
    out.update({k: num(v) for k, v in re.findall(r'm_name = "([^"]+)"\s+m_flValue = (-?[\d.eE+-]+)', s)})
    out.update({k: vec(v) for k, v in re.findall(r'm_name = "([^"]+)"\s+m_value = \[([^\]]+)\]', s)})
    out.update({k: v for k, v in re.findall(r'm_name = "([^"]+)"\s+m_pValue = resource_name:"([^"]*)"', s)})
    return out


def read_loose(text):
    """Every loose variable of a composite recipe, last one wins. Colours come as 0-255.
    Only what stands before the recipe's mutators: those SET values too, each under a condition
    (a roughness per colour only where "Use Roughness By Color" is ticked), and read as if they
    always held they gave 45 finishes the recipe's four untouched defaults for their one
    roughness. The switches they test are loose variables themselves, and record() asks those."""
    out = {}; text = text.split('m_vecPropertyMutators', 1)[0]
    for blk in re.split(r'\n\s*\{\s*\n\s*m_strName = ', text)[1:]:
        name = re.match(r'"([^"]+)"', blk)
        typ = re.search(r'm_nVariableType = "LOOSE_VARIABLE_TYPE_([A-Z0-9_]+)"', blk)
        if not name or not typ:
            continue
        name, typ = name.group(1), typ.group(1)
        body = blk[:blk.find('\n\t\t\t\t\t\t\t\t}')] if '\n\t\t\t\t\t\t\t\t}' in blk else blk
        g = lambda key: re.search(key + r' = ([^\n]+)', body)
        if typ == 'COLOR4':
            m = re.search(r'm_cValueColor4 = \[([^\]]+)\]', body)
            if m:
                out[name] = [x / 255 for x in vec(m.group(1))[:3]]
        elif typ.startswith('FLOAT'):
            v = [float(m.group(1)) for m in (g('m_flValueFloat' + a) for a in 'XYZW') if m]
            if v:
                out[name] = v[0] if typ == 'FLOAT1' else v
        elif typ.startswith('INTEGER'):
            m = g('m_nValueIntX')
            if m:
                out[name] = int(m.group(1))
        elif typ == 'BOOLEAN':
            m = g('m_bValueBoolean')
            out[name] = 1 if m and m.group(1).strip() == 'true' else 0
        elif typ == 'RESOURCE_TEXTURE':
            m = re.search(r'm_strTextureRuntimeResourcePath = (?:resource_name:)?"([^"]*)"', body)
            if m:
                out[name] = m.group(1)
    return out


def loose_bounds(text, name):
    """The ranges a recipe rolls one loose variable over with the seed: [[min, max] per component]."""
    for blk in re.split(r'\n\s*\{\s*\n\s*m_strName = ', text)[1:]:
        if not blk.startswith('"%s"' % name):
            continue
        out = []
        for a in 'XYZW':
            lo, hi = (re.search(r'm_flValueFloat%s_%s = ([^\n]+)' % (a, e), blk) for e in ('Min', 'Max'))
            if lo and hi:
                out.append([round(float(lo.group(1)), 4), round(float(hi.group(1)), 4)])
        if out:
            return out
    return None


def overlay(p, text):
    """The overlay layer of a workshop template: a second picture laid over the paint, with its
    own gloss and its own wear. Switched on by g_bUseOverlay (the template's F_OVERLAY_TEXTURE is
    cleared by a mutator when that is off)."""
    if not p.get('g_bUseOverlay') or not isinstance(p.get('g_tOverlay'), str):
        return None
    f = lambda k, d: round(float(p.get(k, d)), 4)
    # Which part of the paint it covers. The solid, hydrographic and spray templates expose a
    # list (0 none, 1 base, 2 red, 3 green, 4 blue, 5 rgb, 6 paint, 7 pattern); the gunsmith ones
    # have a switch for a mask TEXTURE instead, which is mode 8, and clear the mode without it.
    mask = (8 if p.get('g_bUseOverlayMask') else 0) if 'g_bUseOverlayMask' in p else int(p.get('F_OVERLAY_MASK', 0))
    o = dict(blend=int(p.get('F_OVERLAY_BLEND_MODE', 0)), mask=mask,
             # strength, brightness, durability (the shader's is one minus the material's), how far its gloss replaces the paint's
             s=[f('g_fOverlayStrength', 1), f('g_fOverlayBrightness', 1), round(1 - f('g_fOverlayDurability', 0), 4), f('g_fOverlayMaterialStrength', 1)],
             # its metalness, roughness, and what the pearlescence mask becomes under it
             m=[f('g_fOverlayMetalness', 0), f('g_fOverlayRoughness', 0.6), f('g_fOverlayPearlescentMask', 0)])
    # where it is sampled: the weapon's own UVs, the pattern's placement, or a placement of its
    # own - rolled from the seed after the pattern's, wear's and grunge's, over the recipe's ranges
    if p.get('g_bOverlayUsesPatternUVs'):
        o['uv'] = 1
        if p.get('g_bOverlayUsesUniqueUVs'):
            assert rolled(text)[-2:] == ['g_flOverlayTexCoordRotation', 'g_vOverlayTexCoordOffset'], rolled(text)
            rot, off = loose_bounds(text, 'g_flOverlayTexCoordRotation'), loose_bounds(text, 'g_vOverlayTexCoordOffset')
            o.update(uv=2, scale=f('g_flOverlayTexCoordScale', 1), rot=rot[0] if rot else [0, 0],
                     offX=off[0] if off else [0, 0], offY=off[1] if off and len(off) > 1 else [0, 0])
    return o


def copied(text, sources):
    """What a recipe copies onto the weapon's own material, by its COPY_PROPERTY mutators:
    property -> value. sources: container name -> its values (exposed_params: the recipe's own
    loose variables; paint: the template material)."""
    out = {}
    for src, prop, target in re.findall(r'm_nMutatorCommandType = "COMP_MAT_PROPERTY_MUTATOR_COPY_PROPERTY"\s+m_strCopyProperty_InputContainerSrc = "([^"]+)"\s+'
                                        r'(?:m_strCopyProperty_InputContainerProperty = "([^"]*)"\s+)?m_strCopyProperty_TargetProperty = "([^"]+)"', text):
        v = sources.get(src, {}).get(prop or target)
        if isinstance(v, (int, float)):
            out[target] = v
    return out


def rolled(text):
    """The variables a recipe rolls from the seed, in order (the placements of pattern, wear and
    grunge first, then whatever else it lists)."""
    m = re.search(r'm_vecRandomRollInputVars_InputVarsToRoll =\s*\[([^\]]*)\]', text)
    return [x.split('.')[1] for x in re.findall(r'"([^"]+)"', m.group(1))] if m else []


def hardening(p, text):
    """The case-hardening colour ramp (F_CASE_HARDENING, set by the template itself): colours
    looked up in a ramp texture by the pattern and by the weapon's cavities. Most recipes roll
    the pattern influence and the ramp offset from the seed, after the three placements: that
    is what makes one seed blue and the next gold. patR / offR are the ranges; pat / off the
    values the recipe was saved with."""
    if not p.get('F_CASE_HARDENING') or not isinstance(p.get('g_tCaseHardeningColorRamp'), str):
        return None
    f = lambda k, d: round(float(p.get(k, d)), 4)
    h = dict(geo=f('g_flCaseHardeningGeometricInfluence', 1), pat=f('g_flCaseHardeningPatternInfluence', 1), off=f('g_flCaseHardeningRampOffset', 0))
    if isinstance(p.get('g_vCaseHardening'), list):      # solid colour: which of the four colours the ramp replaces
        h['by'] = [round(x, 3) for x in p['g_vCaseHardening'][:4]]
    if p.get('g_bTrilinearProjection'):                  # the pattern is projected like a spray's
        h['tri'] = 1
    roll = rolled(text)
    if 'g_flCaseHardeningPatternInfluence' in roll and 'g_flCaseHardeningRampOffset' in roll:
        assert roll.index('g_flCaseHardeningRampOffset') == roll.index('g_flCaseHardeningPatternInfluence') + 1 == 9, roll
        a, b = loose_bounds(text, 'g_flCaseHardeningPatternInfluence'), loose_bounds(text, 'g_flCaseHardeningRampOffset')
        h['patR'], h['offR'] = (a[0] if a else [h['pat']] * 2), (b[0] if b else [h['off']] * 2)
    return h


def spray(p, tpl):
    """What the newer spray templates add. all: the weapon's own masks give the third and fourth
    colours as well as the pattern (F_USE_ALL_MASKS, on in the template and switched off by the
    recipe when "use paint by number masks" is unticked). ht: the halftone screen
    (F_SPRAYPAINT_HALFTONE, set by the sp_halftone recipes) - the pattern's alpha sampled three
    more times at the pattern's rotation plus an offset each, weighed by the cavity and cut at
    two thresholds; cut is where the cavity stops counting as open, read only when the screen sits
    in the cavities; the levels are stored the way the shader's expression turns them
    (-x, -log2(1 - y), 2 - z)."""
    out = {}
    if p.get('g_bUsePaintByNumberMasks'):
        out['all'] = 1
    if tpl == 'sp_halftone_template':
        lv = (p.get('g_vHalftonePatternLevels') or [0, 0.5, 1])[:3]
        th = (p.get('g_vHalftoneThresholds') or [0, 1])[:2]
        out['ht'] = dict(cav=1 if p.get('g_bHalftoneInCavity') else 0,
                         cut=round(float(p.get('g_fHalftoneCavityCutoff', 1)), 4) if p.get('g_bHalftoneInCavity') else 1,
                         lv=[round(-lv[0], 4), round(-math.log2(max(1e-4, 1 - lv[1])), 4), round(2 - lv[2], 4)],
                         th=[round(x, 4) for x in th],
                         rot=[round(float(p.get('g_flHalftoneRotationOffset' + a, 0)), 2) for a in 'ABC'])
    return out


def record(src, p, style, fx=None):
    """The values the renderer shades from. p: parameter name -> value, colours 0-1 sRGB."""
    col = lambda k: [round(x * 255, 1) for x in p[k][:3]] if isinstance(p.get(k), list) else None
    r = dict(src=src, style=p.get('F_PAINT_STYLE', style))
    c = [col('g_vColor%d' % i) for i in range(4)]
    if c[0]:
        r['c'] = [x or c[0] for x in c]
    for key, name, dflt in (('bright', 'g_flColorBrightness', 1), ('rough', 'g_flPaintRoughness', None), ('metal', 'g_flPaintMetalness', None),
                            ('pearl', 'g_flPearlescentScale', 0), ('adj', 'g_nColorAdjustmentMode', 0), ('contrast', 'g_flColorContrast', 1)):
        v = p.get(name, dflt)
        if v is not None and v != dflt or key in ('rough', 'metal') and v is not None:
            r[key] = round(v, 4) if isinstance(v, float) else v
    if p.get('F_ROUGHNESS_PER_COLOR') or p.get('g_bUseRoughnessByColor'):
        if isinstance(p.get('g_vPaintRoughness'), list):
            r['roughBy'] = [round(x, 3) for x in p['g_vPaintRoughness'][:4]]
    # what csgo_customweapon reads besides: a metalness per colour (solid, hydrographic and spray
    # paint; no switch), how soft the worn edge is, a durability per colour (the shader's value
    # is one minus the material's), and whether pearlescence stays off the non-metallic part
    for key, name in (('metalBy', 'g_vPaintMetalness'), ('dur', 'g_vPaintDurability')):
        if isinstance(p.get(name), list) and any(p[name][:4]):
            r[key] = [round(x, 3) for x in p[name][:4]]
    # Which compile of the shader a template finish runs is the TEMPLATE's own switch
    # (F_SEPARATE_CHANNEL_INPUTS), not the weapon's: five templates set it, fourteen do not,
    # and a finish on one of those wears along the older curve even on a remodelled weapon.
    # Measured over all 303 against the game's own icons at three wear levels: every template
    # without the switch scores better on the older curve (hydrographic 4.2 -> 3.0 at heavy
    # wear, halftone 4.3 -> 2.6 at light), every one with it worse bar the four gs_extended.
    # A finish with a material of its own (src vmat) carries no such switch: there the weapon's
    # decides, and the same test says so (0 of 133 better on the older curve, 114 worse).
    if src.startswith('tpl:'):
        r['sep'] = 1 if p.get('F_SEPARATE_CHANNEL_INPUTS') else 0
    for key, name in (('soft', 'g_fWearSoftness'), ('pearlMetal', 'g_bPearlescentOnMetallicOnly'), ('bias', 'g_bBiasSpray')):
        if p.get(name):
            r[key] = round(p[name], 4) if isinstance(p[name], float) else p[name]
    if p.get('F_PEARLESCENCE_MASK') and p.get('g_bUsePearlescenceMask', 1) and isinstance(p.get('TexturePearlescenceMask', p.get('g_tPearlescenceMask')), str) and 'default' not in p.get('TexturePearlescenceMask', p.get('g_tPearlescenceMask')):
        r['pearlTex'] = 1
    # a texture of its own for roughness or metalness: the scalar is then not the whole story
    tex = lambda flag, name: bool(p.get(flag)) and isinstance(p.get(name), str) and 'default' not in p[name]
    if tex('g_bUseRoughness', 'g_tPaintRoughness') or (src == 'vmat' and p.get('F_ROUGHNESS_TEXTURE') and 'TexturePaintRoughness' in p):
        r['roughTex'] = 1
    if tex('g_bUseMetalness', 'g_tPaintMetalness'):
        r['metalTex'] = 1
    # what csgo_weapon (the lighting shader) is handed on top: iridescence - a hue that follows
    # the view and the sun, put on the specular colour - and glitter, a field of tiny facets.
    # The recipe switches each on (F_IRIDESCENCE, F_GLITTER) when its strength is not zero. A
    # value only reaches the weapon's material if the recipe copies it there (fx, from
    # copied()); what it does not copy stays at the shader's default, whatever the template
    # says - most recipes copy the glitter's scale and intensity and leave its rainbow alone.
    if fx:
        f = lambda k, d: round(float(fx.get(k, d)), 4)
        if f('g_flIridescentStrength', 0):
            r['irid'] = [f('g_flIridescentScale', 2), f('g_flIridescentStrength', 0), f('g_flIridescentHueShift', 0.5)]
        if f('g_fGlitterIntensity', 0):
            r['glit'] = [f('g_fGlitterIntensity', 0), f('g_fGlitterScale', 10), f('g_fGlitterRainbowSpread', 0), f('g_fGlitterRainbowBalance', 0.25)]
    return r


def main():
    cat = json.load(open(os.path.join(RENDER, '..', 'pack', 'catalog2.json')))
    recipes = {os.path.basename(f)[:-9].lower(): f for f in glob.glob(os.path.join(EX, 'vcompmat/weapons/paints/**/*.vcompmat'), recursive=True)}
    vmats = {f[:-5].lower(): os.path.join(VMATS, f) for f in os.listdir(VMATS) if f.endswith('.vmat')}
    templates = {os.path.basename(f)[:-4]: read_template(f) for f in glob.glob(os.path.join(EX, 'templates/data/*.kv3'))}
    out, miss, kinds = {}, [], {}
    for kid, k in cat['kits'].items():
        if k.get('glove'):
            continue
        name = k['name'].lower()
        text = open(recipes[name]).read() if name in recipes else ''
        mats = re.findall(r'm_strSpecificContainerMaterial = (?:resource_name:)?"([^"]+)"', text)
        tpl = next((os.path.basename(m)[:-5] for m in mats if '/templates/' in m), None)
        if tpl and tpl in templates:
            # A template that does not set F_PAINT_STYLE is compiled as style 0, solid colour - the
            # item schema's style says otherwise for sixteen of them (Rose Nacre is 'custom paint' there).
            loose = read_loose(text); p = dict(templates[tpl]); p.update(loose)
            r = record('tpl:' + tpl.replace('_template', ''), p, 0, copied(text, dict(exposed_params=loose, paint=templates[tpl])))
            for key, v in (('ov', overlay(p, text)), ('ch', hardening(p, text))):
                if v:
                    r[key] = v
            if tpl.startswith('sp_'):
                r.update(spray(p, tpl))
        elif name in vmats:
            r = record('vmat', read_vmat(vmats[name]), k['style'] - 1)
        else:
            miss.append(k['name']); continue
        # The recipe's own bounds for the seed's pattern offset and turn, where they are not the
        # item schema's (Galil AR CAUTION!: offset y 1.01-1.03 where the catalogue has 1.09-1.11).
        if text:
            o, t = loose_bounds(text, 'g_vPatternTexCoordOffset'), loose_bounds(text, 'g_flPatternTexCoordRotation')
            got = dict(offX=o[0] if o else None, offY=o[1] if o and len(o) > 1 else None, rot=t[0] if t else None)
            roll = {f: v for f, v in got.items() if v and max(abs(v[0] - k[f][0]), abs(v[1] - k[f][1])) > 0.006}
            # ...and for the turn of its wear and grunge pictures, where they are not the 0-360 every
            # older finish rolls: half the workshop templates roll -180 to 180 (the same picture,
            # upside down), a few fix the wear at one angle. wr, gr.
            for f, name2 in (('wr', 'g_flWearTexCoordRotation'), ('gr', 'g_flGrungeTexCoordRotation')):
                v = loose_bounds(text, name2)
                if v and (abs(v[0][0]) > 0.006 or abs(v[0][1] - 360) > 0.006):
                    roll[f] = v[0]
            if roll:
                r['roll'] = roll
        out[kid] = r; kinds[r['src']] = kinds.get(r['src'], 0) + 1
    # How a weapon's own material splits its colour between dull and metal: colour x (1 - metalness)
    # to this power. Two for nearly all; the finish's composite keeps the weapon's.
    bias, mats = {}, {p['mat'] for w in cat['weapons'].values() if w['cls'] != 'glove' for b in w['bodies'].values() for p in b['parts']}
    for f in glob.glob(os.path.join(EX, 'game/**/*.vmat'), recursive=True):
        n = os.path.basename(f)[:-5]; m = n in mats and 'composite' not in f and re.search(r'g_flMetalnessTransitionBias"?\s+"([\d.]+)"', open(f, errors='replace').read())
        if m and float(m[1]) != 2:
            bias[n] = float(m[1])
    json.dump(dict(note='CS2 paint values per finish, from tools/cs2paint.py. Colours are sRGB 0-255. style is CS2\'s F_PAINT_STYLE (the CS:GO style less one). bias: the metalness bias of the weapon materials whose own is not 2.', bias=dict(sorted(bias.items())), kits=out),
              open(os.path.join(RENDER, 'cs2paint.json'), 'w'), separators=(',', ':'))
    print('metalness bias:', bias)
    print(len(out), 'finishes;', kinds, '; missing', miss)
    print(sum('roll' in r for r in out.values()), 'with their own roll bounds:', [k for k, r in out.items() if 'roll' in r])
    print(sum('ov' in r for r in out.values()), 'with an overlay,', sum('ch' in r for r in out.values()), 'with a case-hardening ramp,',
          sum('irid' in r for r in out.values()), 'iridescent,', sum('glit' in r for r in out.values()), 'with glitter')


if __name__ == '__main__':
    main()
