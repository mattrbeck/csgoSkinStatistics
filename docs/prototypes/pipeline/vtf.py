"""Minimal VTF reader: header parse + DXT1/DXT5/uncompressed decode of the top mip."""
import struct
import numpy as np

FMT = {0: 'RGBA8888', 1: 'ABGR8888', 2: 'RGB888', 3: 'BGR888', 4: 'RGB565', 5: 'I8',
       6: 'IA88', 7: 'P8', 8: 'A8', 11: 'ARGB8888', 12: 'BGRA8888', 13: 'DXT1',
       14: 'DXT3', 15: 'DXT5', 16: 'BGRX8888', 17: 'BGR565', 24: 'RGBA16161616F',
       25: 'RGBA16161616', -1: 'NONE'}

BPP = {'RGBA8888': 4, 'ABGR8888': 4, 'ARGB8888': 4, 'BGRA8888': 4, 'BGRX8888': 4,
       'RGB888': 3, 'BGR888': 3, 'RGB565': 2, 'BGR565': 2, 'IA88': 2,
       'I8': 1, 'A8': 1, 'P8': 1, 'RGBA16161616': 8, 'RGBA16161616F': 8}


def header(b):
    sig, vmaj, vmin, hsize = struct.unpack_from('<4sIII', b, 0)
    assert sig == b'VTF\x00', sig
    (w, h, flags, frames, first) = struct.unpack_from('<HHIHH', b, 16)
    fmt, = struct.unpack_from('<i', b, 52)
    mips, = struct.unpack_from('<B', b, 56)
    lowfmt, = struct.unpack_from('<i', b, 57)
    loww, lowh = struct.unpack_from('<BB', b, 61)
    depth = 1
    if (vmaj, vmin) >= (7, 2):
        depth, = struct.unpack_from('<H', b, 63)
    nres = 0
    if (vmaj, vmin) >= (7, 3):
        nres, = struct.unpack_from('<I', b, 68)
    return dict(ver=(vmaj, vmin), hsize=hsize, w=w, h=h, flags=flags, frames=frames,
                fmt=FMT.get(fmt, fmt), rawfmt=fmt, mips=mips,
                lowfmt=FMT.get(lowfmt, lowfmt), loww=loww, lowh=lowh,
                depth=depth, nres=nres)


def mip_size(fmt, w, h):
    w = max(w, 1); h = max(h, 1)
    if fmt in ('DXT1',):
        return max(w, 4) // 4 * (max(h, 4) // 4) * 8
    if fmt in ('DXT3', 'DXT5'):
        return max(w, 4) // 4 * (max(h, 4) // 4) * 16
    return w * h * BPP[fmt]


def image_offset(b, hd):
    """Byte offset of the high-res image block."""
    if hd['ver'] >= (7, 3):
        o = 80
        for i in range(hd['nres']):
            tag = b[o:o + 3]
            flag = b[o + 3]
            data, = struct.unpack_from('<I', b, o + 4)
            o += 8
            if tag == b'\x30\x00\x00':
                return data
        raise RuntimeError('no high-res resource entry')
    off = hd['hsize']
    if hd['lowfmt'] != 'NONE' and hd['loww']:
        off += mip_size(hd['lowfmt'], hd['loww'], hd['lowh'])
    return off


def _dxt_colors(blk):
    c0, c1 = np.frombuffer(blk[:, :2].tobytes(), dtype='<u2').reshape(-1, 1), None
    return None


def decode_dxt(data, w, h, five):
    """Decode DXT1 (five=False) / DXT5 (five=True) to HxWx4 uint8."""
    bw, bh = max(w, 4) // 4, max(h, 4) // 4
    stride = 16 if five else 8
    a = np.frombuffer(data[:bw * bh * stride], dtype=np.uint8).reshape(bh, bw, stride)
    coff = 8 if five else 0
    c01 = a[:, :, coff:coff + 4].view(np.uint16).reshape(bh, bw, 2)
    c0, c1 = c01[..., 0].astype(np.int32), c01[..., 1].astype(np.int32)

    def rgb(c):
        r = ((c >> 11) & 31) * 255 // 31
        g = ((c >> 5) & 63) * 255 // 63
        bl = (c & 31) * 255 // 31
        return np.stack([r, g, bl], -1).astype(np.int32)

    p0, p1 = rgb(c0), rgb(c1)
    # DXT3/DXT5 colour blocks are ALWAYS 4-colour; only DXT1 has the c0<=c1
    # 3-colour + transparent-black mode.
    gt = np.ones_like(c0, bool)[..., None] if five else (c0 > c1)[..., None]
    p2 = np.where(gt, (2 * p0 + p1) // 3, (p0 + p1) // 2)
    p3 = np.where(gt, (p0 + 2 * p1) // 3, 0)
    pal = np.stack([p0, p1, p2, p3], axis=2)                       # bh,bw,4,3
    bits = a[:, :, coff + 4:coff + 8].view(np.uint32).reshape(bh, bw)
    sh = (np.arange(16) * 2).reshape(4, 4)
    idx = (bits[..., None, None] >> sh) & 3                        # bh,bw,4,4
    px = np.take_along_axis(pal[:, :, None, None, :, :],
                            idx[..., None, None].transpose(0, 1, 2, 3, 4, 5), axis=4)
    # simpler: gather manually
    out = np.zeros((bh, bw, 4, 4, 4), np.uint8)
    for k in range(4):
        m = (idx == k)
        for ch in range(3):
            out[..., ch][m] = np.broadcast_to(pal[:, :, k, ch][:, :, None, None], idx.shape)[m]
    out[..., 3] = 255
    if five:
        a0 = a[:, :, 0].astype(np.int32); a1 = a[:, :, 1].astype(np.int32)
        abits = (a[:, :, 2:8].astype(np.uint64)
                 .dot(np.array([1, 1 << 8, 1 << 16, 1 << 24, 1 << 32, 1 << 40], dtype=np.uint64)))
        ash = (np.arange(16) * 3).reshape(4, 4).astype(np.uint64)
        aidx = ((abits[..., None, None] >> ash) & np.uint64(7)).astype(np.int32)
        apal = np.zeros((bh, bw, 8), np.int32)
        apal[..., 0] = a0; apal[..., 1] = a1
        big = a0 > a1
        for k in range(1, 7):
            v6 = ((6 - k) * a0 + k * a1) // 7
            v4 = ((4 - k) * a0 + k * a1) // 5 if k <= 4 else None
            apal[..., 1 + k] = np.where(big, v6, v4 if v4 is not None else 0)
        apal[..., 6] = np.where(big, apal[..., 6], 0)
        apal[..., 7] = np.where(big, apal[..., 7], 255)
        for k in range(8):
            m = (aidx == k)
            out[..., 3][m] = np.broadcast_to(apal[:, :, k][:, :, None, None], aidx.shape)[m]
    img = out.transpose(0, 2, 1, 3, 4).reshape(bh * 4, bw * 4, 4)
    return img[:h, :w]


def decode_raw(data, w, h, fmt):
    n = w * h
    if fmt in ('BGRA8888', 'BGRX8888'):
        a = np.frombuffer(data[:n * 4], np.uint8).reshape(h, w, 4)[..., [2, 1, 0, 3]].copy()
        if fmt == 'BGRX8888':
            a[..., 3] = 255
        return a
    if fmt == 'RGBA8888':
        return np.frombuffer(data[:n * 4], np.uint8).reshape(h, w, 4).copy()
    if fmt == 'ABGR8888':
        return np.frombuffer(data[:n * 4], np.uint8).reshape(h, w, 4)[..., [3, 2, 1, 0]].copy()
    if fmt == 'ARGB8888':
        return np.frombuffer(data[:n * 4], np.uint8).reshape(h, w, 4)[..., [1, 2, 3, 0]].copy()
    if fmt == 'BGR888':
        a = np.frombuffer(data[:n * 3], np.uint8).reshape(h, w, 3)[..., ::-1]
        return np.dstack([a, np.full((h, w, 1), 255, np.uint8)])
    if fmt == 'RGB888':
        a = np.frombuffer(data[:n * 3], np.uint8).reshape(h, w, 3)
        return np.dstack([a, np.full((h, w, 1), 255, np.uint8)])
    if fmt in ('I8', 'A8', 'P8'):
        a = np.frombuffer(data[:n], np.uint8).reshape(h, w)
        return np.dstack([a, a, a, np.full((h, w), 255, np.uint8)])
    if fmt == 'IA88':
        a = np.frombuffer(data[:n * 2], np.uint8).reshape(h, w, 2)
        return np.dstack([a[..., 0], a[..., 0], a[..., 0], a[..., 1]])
    raise NotImplementedError(fmt)


def read(path, frame=0):
    b = open(path, 'rb').read()
    hd = header(b)
    off = image_offset(b, hd)
    fmt, w, h, mips = hd['fmt'], hd['w'], hd['h'], hd['mips']
    faces = 1
    if hd['flags'] & 0x4000:      # ENVMAP
        faces = 7 if hd['ver'] < (7, 5) else 6
    # mips are stored smallest -> largest; skip to the last
    o = off
    for m in range(mips - 1, 0, -1):
        mw, mh = max(w >> m, 1), max(h >> m, 1)
        o += mip_size(fmt, mw, mh) * hd['frames'] * faces * hd['depth']
    o += mip_size(fmt, w, h) * frame * faces * hd['depth']
    data = b[o:]
    if fmt == 'DXT1':
        return decode_dxt(data, w, h, False)
    if fmt == 'DXT5':
        return decode_dxt(data, w, h, True)
    return decode_raw(data, w, h, fmt)


if __name__ == '__main__':
    import sys
    from PIL import Image
    for p in sys.argv[1:]:
        b = open(p, 'rb').read()
        hd = header(b)
        print(p.split('/')[-1], hd['ver'], hd['w'], 'x', hd['h'], hd['fmt'],
              'mips', hd['mips'], 'frames', hd['frames'], 'flags', hex(hd['flags']))
        img = read(p)
        Image.fromarray(img).save(p.rsplit('.', 1)[0] + '.png')
        print('   -> ', img.shape, img[..., :3].mean(axis=(0, 1)).round(1))
