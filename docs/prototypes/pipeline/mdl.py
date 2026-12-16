"""Minimal Source MDL/VVD/VTX reader: LOD0 positions, UVs and a triangle list."""
import struct
import numpy as np


def read_vvd(path, lod=0):
    b = open(path, 'rb').read()
    ident, ver, checksum, numLODs = struct.unpack_from('<4siii', b, 0)
    assert ident == b'IDSV', ident
    numLODVerts = struct.unpack_from('<8i', b, 16)
    numFixups, fixupStart, vertStart, tangentStart = struct.unpack_from('<4i', b, 48)
    n = numLODVerts[0]
    raw = np.frombuffer(b, dtype=np.uint8, count=n * 48, offset=vertStart).reshape(n, 48)
    pos = raw[:, 16:28].copy().view(np.float32).reshape(n, 3)
    nrm = raw[:, 28:40].copy().view(np.float32).reshape(n, 3)
    uv = raw[:, 40:48].copy().view(np.float32).reshape(n, 2)
    if numFixups:
        fx = np.frombuffer(b, dtype='<i4', count=numFixups * 3, offset=fixupStart).reshape(-1, 3)
        keep = fx[fx[:, 0] >= lod]
        pi, ni, ui = [], [], []
        for l, src, cnt in keep:
            pi.append(pos[src:src + cnt]); ni.append(nrm[src:src + cnt]); ui.append(uv[src:src + cnt])
        pos = np.concatenate(pi); nrm = np.concatenate(ni); uv = np.concatenate(ui)
    return dict(pos=pos.astype(np.float64), nrm=nrm.astype(np.float64),
                uv=uv.astype(np.float64), numLODVerts=numLODVerts, numFixups=numFixups)


def read_vtx(path, lod=0, extra=None):
    b = open(path, 'rb').read()
    (ver, vertCache, maxBS, maxBT, maxBV, checksum, numLODs,
     matRepOff, numBodyParts, bodyPartOff) = struct.unpack_from('<iiHHiiiiii', b, 0)
    variants = [extra] if extra is not None else [0, 8]
    for ex in variants:
        try:
            tris = _walk(b, bodyPartOff, numBodyParts, lod, ex)
        except Exception:
            continue
        if len(tris):
            return np.array(tris, np.int64), ver, ex
    raise RuntimeError('could not parse VTX (ver %d, bodyparts %d)' % (ver, numBodyParts))


def _walk(b, bodyPartOff, numBodyParts, lod, ex):
    tris = []
    vbase = 0
    for bp in range(numBodyParts):
        o_bp = bodyPartOff + bp * 8
        numModels, modelOff = struct.unpack_from('<ii', b, o_bp)
        for md in range(numModels):
            o_md = o_bp + modelOff + md * 8
            numLODs, lodOff = struct.unpack_from('<ii', b, o_md)
            if lod >= numLODs:
                continue
            o_lod = o_md + lodOff + lod * 12
            numMeshes, meshOff, switchPoint = struct.unpack_from('<iif', b, o_lod)
            for me in range(numMeshes):
                o_me = o_lod + meshOff + me * 9
                numSG, sgOff = struct.unpack_from('<ii', b, o_me)
                mesh_verts = 0
                for sg in range(numSG):
                    o_sg = o_me + sgOff + sg * (25 + ex)
                    (nv, vOff, ni, iOff, ns, sOff) = struct.unpack_from('<6i', b, o_sg)
                    if nv <= 0 or ni <= 0 or ni % 3:
                        raise ValueError('bad strip group')
                    vt = np.frombuffer(b, np.uint8, nv * 9, o_sg + vOff).reshape(nv, 9)
                    orig = vt[:, 4:6].copy().view(np.uint16).reshape(nv).astype(np.int64)
                    idx = np.frombuffer(b, '<u2', ni, o_sg + iOff).astype(np.int64)
                    if idx.max() >= nv:
                        raise ValueError('index out of range')
                    tris.append((orig[idx] + vbase).reshape(-1, 3))
                    mesh_verts += nv
                # origMeshVertID is relative to its own mesh; meshes are laid out
                # consecutively in the VVD, so carry a running offset. Single-mesh
                # models (every weapon here) are unaffected.
                vbase += mesh_verts
    if not tris:
        return []
    return np.concatenate(tris)


def load(basepath, lod=0):
    """basepath without extension, e.g. .../v_knife_m9_bay_inspect"""
    v = read_vvd(basepath + '.vvd', lod)
    tris, ver, ex = read_vtx(basepath + '.dx90.vtx', lod)
    return v['pos'], v['uv'], tris, dict(vtx_version=ver, vtx_extra=ex,
                                         nverts=len(v['pos']), ntris=len(tris),
                                         numFixups=v['numFixups'])


if __name__ == '__main__':
    import sys
    p = sys.argv[1]
    pos, uv, tris, info = load(p)
    print(info)
    print('pos min', pos.min(0).round(3), 'max', pos.max(0).round(3))
    print('uv  u [%.4f, %.4f] v [%.4f, %.4f]' % (uv[:, 0].min(), uv[:, 0].max(),
                                                 uv[:, 1].min(), uv[:, 1].max()))
    print('tri index max', tris.max(), 'of', len(pos))
