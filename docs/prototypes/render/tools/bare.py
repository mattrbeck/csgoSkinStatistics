"""What a weapon with no finish on it is drawn from: a vanilla knife, a stock gun.

    python -I tools/bare.py <pack>

The game draws one with the model's own material (csgo_weapon) and composites nothing. The pack
already carries that material's roughness, metalness, normals and occlusion for every body, but
under a finish the bare metal that shows is the composite inputs' own colour picture, and for ten
weapons that is another one than the material's (the Bowie's handle is olive on the plain knife
and black under any finish). This writes the material's own beside the rest, and

    <pack>/bare.json    base: { "<weapon>|<body>": [ the colour picture of each painted part, or null where it is the pack's ] }
                        kit, paint: the record that stands for "no finish" (paint index 0) beside the real ones

Only adds files: catalog2.json and everything it names stay as they are.
"""
import json, os, sys

# What the renderer takes for a finish that is none (SkinRenderer.setItem: k.bare).
KIT = dict(label='', name='default', bare=True, style=1, legacy=False, patternScale=1, offX=[0, 0], offY=[0, 0], rot=[0, 0], wearRemap=[0, 1], col0=[0, 0, 0], col1=[0, 0, 0], col2=[0, 0, 0], col3=[0, 0, 0])

HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import build_pack2 as bp  # noqa: E402


def main():
    pack = os.path.realpath(sys.argv[1]); cat = json.load(open(os.path.join(pack, 'catalog2.json'))); cams = json.load(open(os.path.join(bp.RENDER, 'iconcams.json')))
    inputs, out, n = bp.composite_inputs(), {}, 0
    for key, w in sorted(cat['weapons'].items()):
        if w['cls'] == 'glove': continue
        path = os.path.join(bp.GAME, cams[key]['model'].replace('.vmdl', '.gltf')); g = json.load(open(path))
        own = {m['name']: bp.material_textures(g, os.path.dirname(path), i)['base'] for i, m in enumerate(g['materials'])}
        for body, b in w['bodies'].items():
            row = []
            for p in b['parts']:
                src = own.get(p['mat']) if p['paint'] and inputs[p['mat']].get('color') else None; name = None
                if src:
                    _, name, data = bp.tex_job((src, bp.SIZE, 'RGB')); assert name, data
                    if name == p['tex'].get('base'): name = None
                    else:
                        n += 1; f = os.path.join(pack, 'tex', name)
                        if not os.path.exists(f): open(f, 'wb').write(data)
                        print('  %-26s %-6s %s' % (key, body, p['mat']))
                row.append(name)
            out['%s|%s' % (key, body)] = row
    json.dump(dict(kit=KIT, paint=dict(style=0), base=out), open(os.path.join(pack, 'bare.json'), 'w'), separators=(',', ':'))
    print('%d bodies, %d parts with a colour of their own' % (len(out), n))


if __name__ == '__main__':
    main()
