"""A small OpenEXR reader: scanline files, uncompressed or ZIP/ZIPS, half or float channels.

    from exr import read
    img, names = read(path)        # float32 array (height, width, channels), channel names

That is all the game's baked position maps need (1024x1024, RGBA half, ZIP), and it saves
installing an EXR library for one file type.
"""
import struct, zlib
import numpy as np

LINES = {0: 1, 2: 1, 3: 16}      # none, ZIPS, ZIP
DTYPE = {1: '<f2', 2: '<f4', 0: '<u4'}


def _header(b):
    if struct.unpack_from('<I', b, 0)[0] != 20000630:
        raise ValueError('not an OpenEXR file')
    flags = struct.unpack_from('<I', b, 4)[0]
    if flags & 0x1E00:
        raise ValueError('tiled, deep or multi-part EXR is not handled')
    at, attrs = 8, {}
    while b[at]:
        e = b.index(0, at); name = b[at:e].decode(); at = e + 1
        e = b.index(0, at); kind = b[at:e].decode(); at = e + 1
        size = struct.unpack_from('<i', b, at)[0]; at += 4
        attrs[name] = (kind, b[at:at + size]); at += size
    return attrs, at + 1


def read(path):
    b = open(path, 'rb').read()
    attrs, at = _header(b)
    chans, raw, i = [], attrs['channels'][1], 0
    while raw[i]:
        e = raw.index(0, i); name = raw[i:e].decode(); i = e + 1
        kind, _, _, xs, ys = struct.unpack_from('<iB3sii', raw, i); i += 16
        if xs != 1 or ys != 1:
            raise ValueError('subsampled channel ' + name)
        chans.append((name, kind))
    comp = attrs['compression'][1][0]
    if comp not in LINES:
        raise ValueError('compression %d is not handled' % comp)
    x0, y0, x1, y1 = struct.unpack('<4i', attrs['dataWindow'][1])
    w, h = x1 - x0 + 1, y1 - y0 + 1
    per = LINES[comp]
    nchunk = (h + per - 1) // per
    offsets = struct.unpack_from('<%dQ' % nchunk, b, at)
    sizes = [np.dtype(DTYPE[k]).itemsize for _, k in chans]
    line = w * sum(sizes)
    out = np.zeros((h, w, len(chans)), np.float32)
    for off in offsets:
        y, n = struct.unpack_from('<ii', b, off)
        rows = min(per, y1 - y + 1)
        data = b[off + 8:off + 8 + n]
        if comp and n < rows * line:
            d = np.frombuffer(zlib.decompress(data), np.uint8).astype(np.int64)
            d = (np.cumsum(d - np.concatenate([[0], np.full(len(d) - 1, 128)])) & 255).astype(np.uint8)   # the byte predictor
            half = (len(d) + 1) // 2
            t = np.empty(len(d), np.uint8); t[0::2] = d[:half]; t[1::2] = d[half:]                           # and the interleave
            data = t.tobytes()
        for r in range(rows):
            p = r * line
            for c, (_, kind) in enumerate(chans):
                out[y - y0 + r, :, c] = np.frombuffer(data, DTYPE[kind], w, p)
                p += w * sizes[c]
    return out, [n for n, _ in chans]
