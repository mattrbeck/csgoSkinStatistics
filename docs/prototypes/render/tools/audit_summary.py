#!/usr/bin/env python3
"""Boil two audit runs down to the table the bench shows.

    python tools/audit_summary.py <audit.json before> <audit.json after>

Writes audit/summary.json: per weapon class and paint style, how far Valve's icon lifts the paint
above its authored colour, how bright our match of it was and is, and the colour score. Plus
each knife's median colour score in the two runs, with the weapon's display name.
"""
import json, os, statistics as st, sys

RENDER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def table(rows):
    out = {}
    for cls in ('gun', 'knife'):
        for style in range(1, 10):
            r = [x for x in rows if x['cls'] == cls and (9 if x['style'] == 10 else x['style']) == style and x['paint'] and x['valve']['lum'] > 0.002]
            if len(r) < 3:
                continue
            lit = [x for x in r if x['paint']['lum'] > 0.002]
            out[f'{cls}{style}'] = dict(
                cls=cls, style=style, n=len(r),
                lift=round(st.median(x['valve']['lum'] / x['paint']['lum'] for x in lit), 2),
                ratio=round(st.median(x['match']['lum'] / x['valve']['lum'] for x in r), 2),
                colour=round(st.mean(x['colour'] for x in r), 1),
                darker=sum('darker than Valve' in x['flags'] for x in r),
                lighter=sum('lighter than Valve' in x['flags'] for x in r))
    return out


def main():
    before, after = (json.load(open(p)) for p in sys.argv[1:3])
    b, a = table(before), table(after)
    label = {r['weapon']: r['wlabel'] for r in after}
    med = lambda rows, w: round(st.median(r['colour'] for r in rows if r['weapon'] == w), 1)
    knives = sorted({r['weapon'] for r in after if r['cls'] == 'knife'})
    # a kind of paint the earlier run could not draw has no "was": show it unchanged
    was = lambda k: {f: (b.get(k) or a[k])[f] for f in ('ratio', 'colour', 'darker', 'lighter')}
    out = dict(styles=[dict(a[k], was=was(k)) for k in a],
               knives=sorted(([label.get(w, w), med(before, w), med(after, w)] for w in knives), key=lambda x: -x[1]),
               flags={f: [sum(f in r['flags'] for r in before), sum(f in r['flags'] for r in after)] for f in sorted({f for r in after for f in r['flags']})})
    json.dump(out, open(os.path.join(RENDER, 'audit', 'summary.json'), 'w'), indent=1)
    print(len(out['styles']), 'rows;', out['flags'])


if __name__ == '__main__':
    main()
