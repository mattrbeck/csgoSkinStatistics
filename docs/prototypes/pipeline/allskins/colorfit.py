"""Map CS2's g_vColor0..3 back into the colour space the transcribed CS:GO shader expects.

Why this is needed at all: our composite is a transcription of CS:GO's
customweapon_ps20b.fxc, and a colour table only means anything next to the shader math it
was authored against. CS:GO's items_game carries tables for 727 kits. The other ~750 kits
in CS2 never existed in CS:GO, so their only colours are CS2's, written for
csgo_customweapon.vfx. Dropping those in raw is what made Case Hardened look wrong
earlier (24.2 vs 5.1 luminance levels of error).

What the two tables actually say, measured over every kit that has both:

  * the HUE is the same. Median cosine between the CS:GO and CS2 colour directions is
    0.9991, 10th percentile 0.9702. Valve did not re-pick the colours.
  * the BRIGHTNESS is not. CS2's value is a scalar multiple of CS:GO's, and the multiple
    is not constant - median 2.25, quartiles 1.69 and 4.59 - and it is larger for darker
    colours, which is the signature of a fixed tone curve rather than a per-kit decision.

So fit a power law per paint style, A = k * B^p, and invert CS2's numbers through it. This
is an approximation of a shader we have not ported, not a derivation, and it is used ONLY
where no CS:GO table exists; a kit that has one uses it unchanged.
"""
import os, sys, json
import numpy as np

TMP = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TMP)
import vdf

# Style 4 (anodized) authors only color0 - CS:GO leaves 1..3 unset while CS2 leaves them at
# white, so those slots would compare as a 254-level disagreement that means nothing.
STYLE4_ONLY_FIRST = True


def samples(catalog):
    go = vdf.parse(open(f'{TMP}/../raw/items_game.txt',
                        encoding='utf-8', errors='replace').read())['items_game']
    pkg = {v['name']: v for v in go['paint_kits'].values() if 'name' in v}
    A, B, S = [], [], []
    for k in catalog['kits'].values():
        g = pkg.get(k['name'])
        if 'cs2' not in k or not g:
            continue
        for i in range(4):
            if f'color{i}' not in g or (STYLE4_ONLY_FIRST and k['style'] == 4 and i):
                continue
            A.append([int(x) for x in g[f'color{i}'].split()][:3])
            B.append([c * 255 for c in k['cs2']['col'][i]])
            S.append(k['style'])
    return np.array(A, float), np.array(B, float), np.array(S)


def fit(catalog, min_n=40):
    A, B, S = samples(catalog)
    # A colour pinned at either end carries no gradient information, and 255 in CS2 is
    # usually an unset slot rather than a white paint.
    m = (A > 3).all(1) & (B > 3).all(1) & (B < 254).all(1)
    out = {}

    def one(sel):
        x = np.log(B[sel] / 255).ravel()
        y = np.log(A[sel] / 255).ravel()
        p, q = np.polyfit(x, y, 1)
        pred = 255 * np.exp(q) * (B[sel] / 255) ** p
        e = np.abs(pred - A[sel])
        return dict(k=round(float(np.exp(q)), 5), p=round(float(p), 5), n=int(sel.sum()),
                    resid=round(float(np.median(e)), 1),
                    resid_p90=round(float(np.percentile(e, 90)), 1),
                    identity=round(float(np.median(np.abs(A[sel] - B[sel]))), 1))

    out['default'] = one(m)
    for s in sorted(set(S.tolist())):
        sel = m & (S == s)
        if sel.sum() >= min_n:
            out[str(s)] = one(sel)
    return out


def convert(col01, style, fitted):
    """CS2 colour (0-1 floats) -> CS:GO-space colour (0-255 ints).

    Applied per style, and only where it earns its place. Valve left some styles' tables
    alone when they ported them: for styles 2 and 3 the CS2 and CS:GO numbers agree to a
    median of 3 and 0 levels respectively, and pushing those through a curve fitted on the
    styles that DID move makes them five times worse. So a style whose fit does not beat
    doing nothing gets nothing done to it.
    """
    b = np.clip(np.asarray(col01, float), 0.0, 1.0)
    f = fitted.get(str(style)) or fitted['default']
    if f['resid'] >= f['identity']:
        return (b * 255).round().astype(int).tolist()
    return np.clip(255 * f['k'] * b ** f['p'], 0, 255).round().astype(int).tolist()


if __name__ == '__main__':
    cat = json.load(open(f'{TMP}/catalog.json'))
    f = fit(cat)
    json.dump(f, open(f'{TMP}/colorfit.json', 'w'), indent=1)
    print('%-9s %6s %8s %8s %8s %8s' % ('style', 'n', 'k', 'p', 'resid', 'identity'))
    for k, v in f.items():
        print('%-9s %6d %8.4f %8.3f %8.1f %8.1f' % (k, v['n'], v['k'], v['p'],
                                                    v['resid'], v['identity']))
