"""Read the directory of a Valve pak file (pak01_dir.vpk): which archive holds each file, and how big it is."""
import struct


def _text(b, o):
    e = b.index(b'\x00', o)
    return b[o:e].decode('utf-8', 'replace'), e + 1


def parse_dir(path):
    """{'weapons/models/ak47/….vmdl_c': {'archive': 123, 'length': bytes}}; archive 0x7fff is the directory file itself."""
    b = open(path, 'rb').read()
    sig, version, tree = struct.unpack_from('<III', b, 0)
    assert sig == 0x55aa1234, '%s is not a pak directory' % path
    o = 12 if version == 1 else 28
    end, entries = o + tree, {}
    while o < end:
        ext, o = _text(b, o)
        if not ext:
            break
        while True:
            folder, o = _text(b, o)
            if not folder:
                break
            while True:
                name, o = _text(b, o)
                if not name:
                    break
                _, preload, archive, _, length, _ = struct.unpack_from('<IHHIIH', b, o)
                o += 18 + preload
                entries[('' if folder == ' ' else folder + '/') .lower() + (name + '.' + ext).lower()] = dict(archive=archive, length=length)
    return entries
