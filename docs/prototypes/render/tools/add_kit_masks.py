#!/usr/bin/env python3
"""Give the pack the masks texture a finish brings itself.

    python -I tools/add_kit_masks.py <extract>/vmats <extract>/vcompmat <pack-dir>

A finish's composite material can switch on g_bOverrideMasks, and then its own TextureMasks
replaces the weapon's: the red channel says where a gunsmith finish is bare patina metal and
where it is the painted picture. 34 finishes do (all but one gunsmith) and the first pack
builders never read the flag, so those were split by the WEAPON's masks - Black Laminate's
wooden grips came out as dark metal. This adds the texture to <pack>/tex and `masks` to the
finish's record in catalog2.json; build_pack2.py's partial rebuilds keep kit fields.
"""
import hashlib, io, json, os, re, sys
import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_pack2 import area_resize, SIZE  # noqa: E402

vm, vc, pack = sys.argv[1:4]
cp = os.path.join(pack, 'catalog2.json')
cat = json.load(open(cp))
added = []
for kid, k in cat['kits'].items():
    p = os.path.join(vm, 'materials/models/weapons/customization/paints/vmats', k['name'] + '.vmat')
    if not os.path.exists(p):
        continue
    tex = dict(re.findall(r'"(Texture\w+)"\s+"([^"]+)"', open(p, errors='replace').read()))
    src = tex.get('TextureMasks')
    if not src or '/default/' in src:
        continue
    flag = False
    for sub in ('legacy', 'workshop', ''):
        q = os.path.join(vc, 'weapons/paints', sub, k['name'] + '.vcompmat')
        if os.path.exists(q):
            flag = bool(re.search(r'm_strName = "g_bOverridemasks"\s+m_nVariableType = "\w+"\s+m_bValueBoolean = true', open(q, errors='replace').read(), re.I))
            break
    f = os.path.join(vm, src)
    if not flag or not os.path.exists(f):
        continue
    a = np.asarray(Image.open(f).convert('RGBA'))
    if max(a.shape[:2]) > SIZE:
        a = area_resize(a, SIZE)
    buf = io.BytesIO()
    Image.fromarray(a).convert('RGB').save(buf, 'PNG', optimize=True)
    name = hashlib.sha1(buf.getvalue()).hexdigest()[:16] + '.png'
    out = os.path.join(pack, 'tex', name)
    if not os.path.exists(out):
        open(out, 'wb').write(buf.getvalue())
    k['masks'] = name
    added.append((kid, k['name'], name))
json.dump(cat, open(cp, 'w'), separators=(',', ':'))
print(len(added), 'finishes given their own masks')
for a in added:
    print(' ', *a)
