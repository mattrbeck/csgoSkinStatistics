import numpy as np, struct
IA=16807; IM=2147483647; IQ=127773; IR=2836; NTAB=32
NDIV=1+((IM-1)//NTAB); AM=1.0/IM; RNMX=1.0-1.2e-7
def f32(x): return float(np.float32(x))
class VR:
    def __init__(s, seed):
        s.iv=[0]*NTAB
        s.idum = seed if seed<0 else -seed
        s.iy=0
    def gen(s):
        if s.idum<=0 or not s.iy:
            s.idum = 1 if -s.idum<1 else -s.idum
            for j in range(NTAB+7,-1,-1):
                k=int(s.idum/IQ)
                s.idum=IA*(s.idum-k*IQ)-IR*k
                if s.idum<0: s.idum+=IM
                if j<NTAB: s.iv[j]=s.idum
            s.iy=s.iv[0]
        k=int(s.idum/IQ)
        s.idum=IA*(s.idum-k*IQ)-IR*k
        if s.idum<0: s.idum+=IM
        j=int(s.iy/NDIV)
        s.iy=s.iv[j]; s.iv[j]=s.idum
        return s.iy
    def rf(s, lo, hi):
        fl=f32(AM*s.gen())
        if fl>RNMX: fl=f32(RNMX)
        return f32(f32(fl*f32(hi-lo))+lo)
def visuals(seed, offx=(0,1), offy=(0,1), rot=(0,360)):
    r=VR(seed)
    return dict(px=r.rf(*offx), py=r.rf(*offy), pr=r.rf(*rot),
                ws=r.rf(1.6,1.8), wx=r.rf(0,1), wy=r.rf(0,1), wr=r.rf(0,360),
                gs=r.rf(1.6,1.8), gx=r.rf(0,1), gy=r.rf(0,1), gr=r.rf(0,360))
