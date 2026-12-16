#!/usr/bin/env python3
"""The compiled parameter expressions of a Source 2 shader, read and run.

A shader's parameters are not all plain material values: many are small compiled programs
("dynamic expressions") over the material's own values - a colour-adjust matrix built from a
contrast, a saturation, a brightness and a tint; a texture-coordinate transform from a scale,
an offset and a rotation. A decompiled shader shows only the finished uniform, so to drive a
port of one, those programs have to be run the way the engine runs them.

    python -I tools/vfxexpr.py <shader dump (Source2Viewer-CLI kv3 text)> [name ...]

prints every expression (or only the named parameters') in readable form.

The byte code and the function table follow ValveResourceFormat's reading of them
(ValveResourceFormat/Serialization/VfxEval, MIT licence); the colour matrices are that
project's VfxEvalFunctions, ported.
"""
import math, re, struct, sys
import numpy as np


def murmur2(data, seed=0x31415926):
    m, h = 0x5bd1e995, (seed ^ len(data)) & 0xffffffff
    n = len(data) // 4 * 4
    for i in range(0, n, 4):
        k = struct.unpack_from('<I', data, i)[0]
        k = (k * m) & 0xffffffff; k ^= k >> 24; k = (k * m) & 0xffffffff
        h = ((h * m) & 0xffffffff) ^ k
    t = data[n:]
    if len(t) == 3: h ^= t[2] << 16
    if len(t) >= 2: h ^= t[1] << 8
    if len(t) >= 1: h ^= t[0]; h = (h * m) & 0xffffffff
    h ^= h >> 13; h = (h * m) & 0xffffffff; h ^= h >> 15
    return h


def token(name):
    return murmur2(name.lower().encode())


FUNCS = ['sin', 'cos', 'tan', 'frac', 'floor', 'ceil', 'saturate', 'clamp', 'lerp', 'dot4', 'dot3', 'dot2', 'log', 'log2', 'log10', 'exp',
         'exp2', 'sqrt', 'rsqrt', 'sign', 'abs', 'pow', 'step', 'smoothstep', 'float4', 'float3', 'float2', 'time', 'min', 'max',
         'SrgbLinearToGamma', 'SrgbGammaToLinear', 'random', 'normalize', 'length', 'sqr', 'rotation2d', 'rotate2d', 'sincos',
         'TextureSize', 'TextureAverageColor', 'MatrixIdentity', 'MatrixScale', 'MatrixTranslate', 'MatrixAxisAngle', 'MatrixAxisToAxis',
         'MatrixMultiply', 'MatrixColorCorrect', 'MatrixColorCorrect2', 'MatrixColorTint', 'normalize_safe', 'Remap01ScaleOffset',
         'radians', 'degrees', 'MatrixColorTint2', 'MatrixColorTint3', 'RemapVal', 'RemapValClamped']
ARGS = [1, 1, 1, 1, 1, 1, 1, 3, 3, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 3, 4, 3, 2, 0, 2, 2, 1, 1, 2, 1, 1, 1, 1, 2, 1,
        1, 1, 0, 1, 1, 1, 2, 2, 1, 2, 1, 1, 1, 1, 1, 2, 3, 5, 5]
BIN = {0x0d: '==', 0x0e: '!=', 0x0f: '>', 0x10: '>=', 0x11: '<', 0x12: '<=', 0x13: '+', 0x14: '-', 0x15: '*', 0x16: '/', 0x17: '%'}


def swizzle(byte):
    """The components a swizzle byte picks, two bits each; a lone component repeats to the end."""
    return [(byte >> (2 * j)) & 3 for j in range(4)]


# ---------------------------------------------------------------- reading

def show(b, names):
    """The expression as text: (statements, result)."""
    def run(at, end, st, out):
        i = at
        while i < (len(b) if end is None else end):
            op = b[i]
            if op == 0x00: break
            if op == 0x02: i = struct.unpack_from('<H', b, i + 1)[0]; continue
            if op == 0x04:
                t, f = struct.unpack_from('<HH', b, i + 1); c = st.pop()
                j = f - 3; join = struct.unpack_from('<H', b, j + 1)[0] if b[j] == 0x02 else None
                s1, o1 = run(t, j if join else f, list(st), [])
                s2, o2 = run(f, join, list(st), []) if join else (list(st), [])
                if o1 or o2: out.append('if (%s) { %s } else { %s }' % (c, '; '.join(o1), '; '.join(o2)))
                if len(s1) > len(st): st.append('(%s ? %s : %s)' % (c, s1[-1], s2[-1] if len(s2) > len(st) else '?'))
                if join is None: break
                i = join; continue
            if op == 0x06:
                f = b[i + 1]
                if f >= len(ARGS): st.append('<func %d>' % f); break
                n = ARGS[f]; a = st[len(st) - n:] if n else []; del st[len(st) - n:]
                st.append('%s(%s)' % (FUNCS[f], ', '.join(a))); i += 3; continue
            if op == 0x1a: st.append('combo%d' % b[i + 1]); i += 2; continue
            if op == 0x07: st.append('%g' % struct.unpack_from('<f', b, i + 1)[0]); i += 5; continue
            if op == 0x08: out.append('v%d = %s' % (b[i + 1], st.pop())); i += 2; continue
            if op == 0x09: st.append('v%d' % b[i + 1]); i += 2; continue
            if op == 0x0c: st.append('!' + st.pop()); i += 1; continue
            if op in BIN: r = st.pop(); l = st.pop(); st.append('(%s %s %s)' % (l, BIN[op], r)); i += 1; continue
            if op == 0x18: st.append('-' + st.pop()); i += 1; continue
            if op in (0x19, 0x1d): h = struct.unpack_from('<I', b, i + 1)[0]; st.append(names.get(h, 'var_%08x' % h)); i += 5; continue
            if op == 0x1e:
                c = swizzle(b[i + 1]); k = 4
                while k > 1 and c[k - 1] == c[k - 2]: k -= 1
                st.append(st.pop() + '.' + ''.join('xyzw'[x] for x in c[:k])); i += 2; continue
            if op == 0x1f: h = struct.unpack_from('<I', b, i + 1)[0]; st.append('exists(%s)' % names.get(h, 'var_%08x' % h)); i += 5; continue
            st.append('<op %02x @%d>' % (op, i)); break
        return st, out
    st, out = run(0, None, [], [])
    return out, st[-1] if st else '?'


# ---------------------------------------------------------------- running

LUM = np.array([0.2125, 0.7154, 0.0721])   # the weights the shaders themselves use for luminance


def _v(x):
    """A value on the stack: four floats (a scalar fills all four), or a 4x4 matrix."""
    if isinstance(x, np.ndarray) and x.shape == (4, 4):
        return x
    a = np.atleast_1d(np.asarray(x, dtype=float)).ravel()
    if a.size == 1:
        return np.repeat(a, 4)
    return np.concatenate([a, np.zeros(4 - a.size)]) if a.size < 4 else a[:4]


def s2l(c):
    c = np.asarray(c, dtype=float)
    return np.where(c <= 0.04045, c / 12.92, ((np.maximum(c, 0) + 0.055) / 1.055) ** 2.4)


def l2s(c):
    c = np.asarray(c, dtype=float)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.maximum(c, 0) ** (1 / 2.4) - 0.055)


def _scale(v):
    m = np.eye(4); m[0, 0], m[1, 1], m[2, 2] = v; return m


def _translate(v):   # row-vector convention, as System.Numerics has it: p' = p . M
    m = np.eye(4); m[3, :3] = v; return m


def _lum_rotation(w):
    """The rotation taking the unit luminance axis onto +Z (row-vector convention)."""
    axis = np.cross(w, [0, 0, 1.0]); s = np.linalg.norm(axis); c = w[2]
    x, y, z = axis / s; t = 1 - c
    r = np.array([[t * x * x + c, t * x * y + s * z, t * x * z - s * y],
                  [t * x * y - s * z, t * y * y + c, t * y * z + s * x],
                  [t * x * z + s * y, t * y * z - s * x, t * z * z + c]])
    m = np.eye(4); m[:3, :3] = r; return m


def matrix_color_correct2(csb, pivot, lum=LUM):
    """Contrast about a pivot colour, then brightness, then saturation about luminance: a
    matrix M for column vectors, colour' = (M . [colour, 1]).rgb."""
    w = lum / np.linalg.norm(lum); r = _lum_rotation(w)
    m = _translate(-np.asarray(pivot[:3])) @ _scale([csb[0]] * 3) @ _translate(pivot[:3])
    m = m @ _scale([csb[2]] * 3) @ _scale(w) @ r @ _scale([csb[1], csb[1], 1]) @ r.T @ _scale(1 / w)
    return m.T


def matrix_color_tint2(rgb, strength, lum=LUM):
    """Tint toward a colour, holding luminance."""
    rgb = np.asarray(rgb[:3], dtype=float)
    mx, mn = rgb.max(), rgb.min(); sat = 0.0 if mx == 0 else (mx - mn) / mx
    w = lum / np.linalg.norm(lum); r = _lum_rotation(w); ls = _scale(w)
    gray = (np.append(rgb, 1) @ (ls @ r))[:3]
    desat, f = 1 - sat, 1 - sat * sat * strength
    m = ls @ r @ _translate([-gray[0], -gray[1], 0]) @ _scale([desat, desat, f]) @ _translate([gray[0], gray[1], (1 - f) * gray[2]])
    m = m @ r.T @ _scale(1 / w)
    return m.T


def evaluate(b, get, combos, has=lambda h: True, average=None, multiply_order='ab'):
    """Run one expression. `get(token)` gives a material value (floats; for a texture, whatever
    `average` turns into a colour), `combos[i]` the i-th feature's value."""
    st, loc, i = [], {}, 0
    fn = {
        'sin': np.sin, 'cos': np.cos, 'tan': np.tan, 'frac': lambda a: a - np.floor(a), 'floor': np.floor, 'ceil': np.ceil,
        'saturate': lambda a: np.clip(a, 0, 1), 'clamp': lambda a, lo, hi: np.minimum(np.maximum(a, lo), hi),
        'lerp': lambda a, c, t: a + (c - a) * t, 'sqrt': np.sqrt, 'abs': np.abs, 'pow': lambda a, c: np.power(a, c),
        'float4': lambda a, c, d, e: np.array([a[0], c[0], d[0], e[0]]), 'float3': lambda a, c, d: np.array([a[0], c[0], d[0], 0.0]),
        'float2': lambda a, c: np.array([a[0], c[0], 0.0, 0.0]), 'min': np.minimum, 'max': np.maximum,
        'SrgbLinearToGamma': lambda a: np.append(l2s(a[:3]), a[3]), 'SrgbGammaToLinear': lambda a: np.append(s2l(a[:3]), a[3]),   # a colour's alpha is not a colour 'sqr': lambda a: a * a, 'radians': np.radians, 'degrees': np.degrees,
        'step': lambda e, x: (x >= e).astype(float), 'sign': np.sign,
        'MatrixIdentity': lambda: np.eye(4),
        'MatrixColorCorrect2': lambda csb, p: matrix_color_correct2(csb, p), 'MatrixColorTint2': lambda rgb, s: matrix_color_tint2(rgb, s[0]),
        'MatrixMultiply': (lambda a, c: a @ c) if multiply_order == 'ab' else (lambda a, c: c @ a),
        'TextureAverageColor': lambda t: t,
    }
    while i < len(b):
        op = b[i]
        if op == 0x00: break
        if op == 0x02: i = struct.unpack_from('<H', b, i + 1)[0]; continue
        if op == 0x04:
            t, f = struct.unpack_from('<HH', b, i + 1); i = t if st.pop()[0] != 0 else f; continue
        if op == 0x06:
            name = FUNCS[b[i + 1]]; n = ARGS[b[i + 1]]
            a = st[len(st) - n:] if n else []; del st[len(st) - n:]
            if name not in fn: raise NotImplementedError(name)
            st.append(_v(fn[name](*a))); i += 3; continue
        if op == 0x1a: st.append(_v(float(combos[b[i + 1]]))); i += 2; continue
        if op == 0x07: st.append(_v(struct.unpack_from('<f', b, i + 1)[0])); i += 5; continue
        if op == 0x08: loc[b[i + 1]] = st.pop(); i += 2; continue
        if op == 0x09: st.append(loc[b[i + 1]]); i += 2; continue
        if op == 0x0c: st.append(_v(float(st.pop()[0] == 0))); i += 1; continue
        if op in BIN:
            r = st.pop(); l = st.pop(); o = BIN[op]
            st.append(_v({'==': lambda: (l == r) * 1.0, '!=': lambda: (l != r) * 1.0, '>': lambda: (l > r) * 1.0, '>=': lambda: (l >= r) * 1.0,
                          '<': lambda: (l < r) * 1.0, '<=': lambda: (l <= r) * 1.0, '+': lambda: l + r, '-': lambda: l - r, '*': lambda: l * r,
                          '/': lambda: l / r, '%': lambda: np.fmod(l, r)}[o]())); i += 1; continue
        if op == 0x18: st.append(-st.pop()); i += 1; continue
        if op in (0x19, 0x1d): st.append(_v(get(struct.unpack_from('<I', b, i + 1)[0]))); i += 5; continue
        if op == 0x1e: st.append(st.pop()[swizzle(b[i + 1])]); i += 2; continue
        if op == 0x1f: st.append(_v(float(has(struct.unpack_from('<I', b, i + 1)[0])))); i += 5; continue
        raise NotImplementedError('op %02x' % op)
    return st[-1]


# ---------------------------------------------------------------- a shader dump

class Params:
    """Every parameter of a shader dump: its expression's bytes (if any), default and type."""
    def __init__(self, *paths):
        self.p, self.order = {}, []
        for path in paths:
            for chunk in open(path, errors='replace').read().split('m_szName = "')[1:]:
                name = chunk[:chunk.index('"')]
                m = re.search(r'm_pCompiledExpression = \s*#\[(.*?)\]', chunk, re.S)
                d = re.search(r'm_flDefault = \[(.*?)\]', chunk); iv = re.search(r'm_nDefault = \[(.*?)\]', chunk)
                ty = re.search(r'm_type = (\d+)', chunk)
                rec = dict(expr=bytes(int(x, 16) for x in m.group(1).split()) if m and m.group(1).split() else None,
                           fdef=[float(x) for x in d.group(1).split(',')] if d and d.group(1).strip() else None,
                           idef=[int(x) for x in iv.group(1).split(',')] if iv and iv.group(1).strip() else None,
                           type=int(ty.group(1)) if ty else None)
                if name not in self.p:
                    self.order.append(name); self.p[name] = rec
                elif rec['expr'] and not self.p[name]['expr']:
                    self.p[name] = rec
        self.names = {token(n): n for n in self.p}

    def text(self, name):
        r = self.p[name]
        if not r['expr']:
            return 'default %s' % (r['fdef'] if r['fdef'] is not None else r['idef'])
        out, res = show(r['expr'], self.names)
        return '; '.join(out + ['return ' + res])


if __name__ == '__main__':
    P = Params(sys.argv[1])
    want = sys.argv[2:]
    for n in (want or P.order):
        if want or P.p[n]['expr']:
            print('%s: %s' % (n, P.text(n)))
