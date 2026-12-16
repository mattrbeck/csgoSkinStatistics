"""Put every discovered weapon and kit into render3's tables.

render3 is the offline renderer everything else is checked against; the demo's GLSL is a
transcription of it. Registering here rather than in the packer means the two can never
disagree about what a kit is.
"""
import os, sys, json, glob
TMP = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TMP)
sys.path.insert(0, os.path.dirname(TMP))
import assets_all, kits_all, colorfit

RAW = os.path.dirname(TMP) + '/raw'


def register(catalog=None, kits=None, weapons=None):
    import render3, cs2assets
    catalog = catalog or json.load(open(f'{TMP}/catalog.json'))
    weapons = weapons if weapons is not None else assets_all.discover(catalog)[0]
    kits = kits if kits is not None else kits_all.build(catalog)[0]

    light = json.load(open(f'{TMP}/../light_cs2.json')) if os.path.exists(f'{TMP}/../light_cs2.json') else {}
    # The eight weapons that were fitted individually keep their trims; the trim is keyed
    # by the old short name, so map the new full item names onto it.
    OLD = {'weapon_ak47': 'ak47', 'weapon_fiveseven': 'pist_fiveseven',
           'weapon_mac10': 'smg_mac10', 'weapon_bayonet': 'knife_bayonet',
           'weapon_knife_butterfly': 'knife_butterfly', 'weapon_knife_flip': 'knife_flip',
           'weapon_knife_karambit': 'knife_karam', 'weapon_knife_m9_bayonet': 'm9'}

    for key, w in weapons.items():
        if w['cls'] == 'glove':
            continue
        trim = light.get('light_override', {}).get(OLD.get(key, key) + '_cs2', {})
        # Axis assignment by CLASS, not by extent. render3's axes=None orders a model's
        # axes by how far it spans them, which happens to give (2,1,0) for every one of the
        # 35 guns and (1,2,0) for every one of the 19 knives - except the Dual Berettas,
        # where the two pistols lie side by side and make the model 0.54 wide against 0.26
        # long, so extent ordering lays them down and the viewer looks at them end-on.
        # Both permutations keep the parity the handedness calibration was made against
        # ((2,1,0) odd, (1,2,0) even), so nothing else moves.
        render3.WEAPONS[key] = dict(
            model=w['model'], gltf=True, mesh_filter='body_legacy',
            material_filter=w['material'],
            axes=(2, 1, 0) if w['cls'] == 'gun' else (1, 2, 0), flip=(1, 1, 1),
            base=w['color'], ao=w['ao'], masks=w['masks'], exponent=w['rough'],
            uvscale=w['uvscale'], length=w['length'],
            mask_channel=0, pbr=True,
            light_profile='knife_cs2' if w['cls'] == 'knife' else 'gun_cs2',
            light_override=dict(trim))
        # axes=None orders a model's axes by extent and never checks the permutation's
        # parity; an odd one is a MIRROR. cs2assets calibrated which parity renders
        # honestly, and un-mirrors by negating screen x rather than a model axis.
        cs2assets.unmirror(key)

    for paintindex, k in kits.items():
        render3.KITS[paintindex] = dict(
            pattern=k['pattern'], style=k['style'], pattern_scale=k['pattern_scale'],
            col=k['col'], off_x=tuple(k['off_x']), off_y=tuple(k['off_y']),
            rot=tuple(k['rot']), wear_remap=tuple(k['wear_remap']),
            wear_default=k['wear_default'], kit_seed=k['kit_seed'],
            phongexp=k['phongexp'], phongboost=k['phongboost'],
            spray_blend=tuple(k.get('spray_blend', (7.0, 7.0))),
            spray_rot=k.get('spray_rot', 0.0),
            spray_offset=tuple(k.get('spray_offset', (0.0, 0.0))),
            # present only on the bespoke skins, which bring their own composite inputs
            masks=k.get('masks'), ao=k.get('ao'),
            ignore_size=k.get('ignore_size', 0),
            pattern_wrap=tuple(k.get('pattern_wrap', (0, 0))))
    return weapons, kits


if __name__ == '__main__':
    import numpy as np
    from PIL import Image
    import render3
    weapons, kits = register()
    print('registered %d weapons, %d kits' % (len(weapons), len(kits)))
    # One render per style, to prove each branch runs end to end.
    seen = {}
    for pi, k in kits.items():
        seen.setdefault(k['style'], pi)
    wk = 'weapon_ak47'
    for style in sorted(seen):
        pi = seen[style]
        try:
            im = render3.shade(wk, pi, 661, wear=0.05, W=160, H=120, ss=1)
            a = np.asarray(im)
            print('  style %-2d %-28s mean %s' % (style, kits[pi]['name'], a.mean(axis=(0, 1)).round(1)))
        except Exception as e:
            print('  style %-2d %-28s FAILED %s: %s' % (style, kits[pi]['name'], type(e).__name__, e))
