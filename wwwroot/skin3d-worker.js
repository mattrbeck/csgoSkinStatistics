/* Built by docs/prototypes/render/tools/build_client.mjs: edit the sources there. */
/* skinrender.js - draw a CS2 item the way its inventory icon is drawn.

   One WebGL2 context, no dependencies. Given (weapon, paint kit, seed, wear) it composites
   the finish - the same maths as the game's composite shader, carried over from the earlier
   prototype in ../pipeline - and lights it from the camera and light rig the game itself
   uses for that weapon's icon (items_game.txt `inventory_image_data`, see iconcams.json).

   Spaces. The pack stores each mesh in its own packed frame, in metres. Everything to do
   with the camera and the lights happens in SOURCE model space - inches, x forward, y left,
   z up - because that is the space the icon rig is written in. `p2s` takes packed to Source. */





const DEG = Math.PI / 180;
const INCH = 0.0254;

/* ---------- Valve CUniformRandomStream (ran1) ---------- */
const IA = 16807, IM = 2147483647, IQ = 127773, IR = 2836, NTAB = 32, NDIV = 1 + ((IM - 1) / NTAB | 0);
const AM = 1.0 / IM, RNMX = 1.0 - 1.2e-7;
class ValveRandom {
  constructor(seed) { this.iv = new Int32Array(NTAB); this.idum = seed < 0 ? seed : -seed; this.iy = 0; }
  gen() {
    let j, k;
    if (this.idum <= 0 || !this.iy) {
      this.idum = -this.idum < 1 ? 1 : -this.idum;
      for (j = NTAB + 7; j >= 0; j--) {
        k = (this.idum / IQ) | 0;
        this.idum = IA * (this.idum - k * IQ) - IR * k;
        if (this.idum < 0) this.idum += IM;
        if (j < NTAB) this.iv[j] = this.idum;
      }
      this.iy = this.iv[0];
    }
    k = (this.idum / IQ) | 0;
    this.idum = IA * (this.idum - k * IQ) - IR * k;
    if (this.idum < 0) this.idum += IM;
    j = (this.iy / NDIV) | 0;
    this.iy = this.iv[j];
    this.iv[j] = this.idum;
    return this.iy;
  }
  float(lo, hi) {
    let fl = Math.fround(AM * this.gen());
    if (fl > RNMX) fl = Math.fround(RNMX);
    return Math.fround(Math.fround(fl * Math.fround(hi - lo)) + lo);
  }
}

const q2 = x => Math.round(x * 100) / 100;   /* the game formats these with %.2f */
const srgbToLinear = v => { const x = Math.min(Math.max(v / 255, 0), 1); return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
const linearToSrgb = x => x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;

/* seed -> the three texture placements, in the engine's own draw order. A recipe can roll more
   after them, over its own ranges: a case-hardening ramp's pattern influence and offset (which
   is what makes one seed blue and the next gold), then, for an overlay with a placement of its
   own (ov.uv 2), that placement - rotation, then offset. */
function visualsForSeed(seed, kit, uvscale, ov, ch) {
  const r = new ValveRandom(seed);
  const ox = r.float(kit.offX[0], kit.offX[1]), oy = r.float(kit.offY[0], kit.offY[1]);
  const rot = r.float(kit.rot[0], kit.rot[1]);
  const wrB = kit.wr || [0, 360], grB = kit.gr || [0, 360];   /* a workshop template's own bounds for the turn of its wear and grunge pictures (tools/cs2paint.py) */
  const ws = r.float(1.6, 1.8), wx = r.float(0, 1), wy = r.float(0, 1), wr = r.float(wrB[0], wrB[1]);
  const gs = r.float(1.6, 1.8), gx = r.float(0, 1), gy = r.float(0, 1), gr = r.float(grB[0], grB[1]);
  const ps = kit.ignoreSize ? kit.patternScale : kit.patternScale * uvscale;
  let overlay = null, ramp = null;
  if (ch && ch.patR) ramp = { pat: r.float(ch.patR[0], ch.patR[1]), off: r.float(ch.offR[0], ch.offR[1]) };
  if (ov && ov.uv === 2) {
    const or = r.float(ov.rot[0], ov.rot[1]), ovx = r.float(ov.offX[0], ov.offX[1]), ovy = r.float(ov.offY[0], ov.offY[1]);
    overlay = { s: q2(kit.ignoreSize ? ov.scale : ov.scale * uvscale), tx: q2(ovx), ty: q2(ovy), r: q2(or) };
  }
  return {
    overlay, ramp,
    pattern: { s: q2(ps), tx: q2(ox), ty: q2(oy), r: q2(rot) },
    wear: { s: q2(ws * uvscale), tx: q2(wx), ty: q2(wy), r: q2(wr) },
    grunge: { s: q2(gs * uvscale), tx: q2(gx), ty: q2(gy), r: q2(gr) },
  };
}
/* the template placement chain; the y term of the extra offset reuses the rotated x */
function xformVec(t) {
  const a = t.r * DEG, c = Math.cos(a), s = Math.sin(a);
  const m = [t.s * c, -t.s * s, t.s * s, t.s * c];
  const i = 0.5 / t.s, cr = Math.cos(-a), sr = Math.sin(-a);
  const ex = i * cr - i * sr, ey = ex * sr + i * cr;
  return [m[0], m[1], m[2], m[3], (t.tx - 0.5) + m[0] * ex + m[1] * ey, (t.ty - 0.5) + m[2] * ex + m[3] * ey];
}

/* ---------- the object-space frame of spray and airbrushed patterns ----------
   The game projects those patterns through a baked position map whose space is not recorded
   anywhere we can read. sprayfit.json holds what Valve's own Fade icon shows instead: on the
   weapon's flat painted faces the gradient coordinate is u = m0*Py + m1*Pz + d. Fade's placement
   at the icon seed is known (rotation FADE0.r, translate FADE0.tx), so that one measured row
   fixes a similarity - scale, a turn about the face normal, an offset along the gradient - from
   object position to the map. Columns of `a` are for mat3 upload. */
const FADE0 = (() => { const v = visualsForSeed(0, { offX: [-0.7, -0.7], offY: [-0.7, -0.7], rot: [-55, -65], patternScale: 1, ignoreSize: 1 }, 1).pattern; return { r: v.r * DEG, tx: xformVec(v)[4] }; })();
const IDENT_FRAME = { a: [1, 0, 0, 0, 1, 0, 0, 0, 1], o: [0, 0, 0] };
/* With the map's own values in hand (a body's mesh carries them), one number was left to measure:
   the pattern coordinate is the map's value times two. Fitting scale and offset freely against
   the icons gives 2.04 and the kit's own -0.30 for Blaze on the Desert Eagle, 1.96 and the
   seeded -1.23 for Fade on the Glock, and twice the kit's scale for Jungle Spray and Predator
   on the AK-47 - so everything else in the placement chain is the game's. */
const SPRAY_UNIT = 2;
function sprayFrame(f) {
  if (!f) return IDENT_FRAME;
  const e = [Math.cos(FADE0.r), -Math.sin(FADE0.r)], c = Math.hypot(f.m[0], f.m[1]);
  const psi = Math.atan2(e[1], e[0]) - Math.atan2(f.m[0], -f.m[1]), cs = c * Math.cos(psi), sn = c * Math.sin(psi), t = f.d - FADE0.tx;
  /* map x = -cs*Pz - sn*Py, map y = c*Px, map z = -sn*Pz + cs*Py: the flat faces (object x) become
     the map's y faces, which the shader projects with the (x, z) pair */
  return { a: [0, c, 0, -sn, 0, cs, -cs, 0, -sn], o: [t * e[0], 0, t * e[1]] };
}

/* ---------- small vector maths ---------- */
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/* 3x3 as nine numbers, column-major, like GL */
const m3mulv = (m, v) => [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
const m3mul = (a, b) => { const o = new Array(9); for (let c = 0; c < 3; c++) { const col = m3mulv(a, [b[c * 3], b[c * 3 + 1], b[c * 3 + 2]]); o[c * 3] = col[0]; o[c * 3 + 1] = col[1]; o[c * 3 + 2] = col[2]; } return o; };
const m4mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; };

/* Source's AngleMatrix: columns are forward, left, up */
function angleBasis(pitch, yaw, roll) {
  const sp = Math.sin(pitch * DEG), cp = Math.cos(pitch * DEG);
  const sy = Math.sin(yaw * DEG), cy = Math.cos(yaw * DEG);
  const sr = Math.sin(roll * DEG), cr = Math.cos(roll * DEG);
  return {
    fwd: [cp * cy, cp * sy, -sp],
    left: [sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, sr * cp],
    up: [cr * sp * cy + sr * sy, cr * sp * sy - sr * cy, cr * cp],
  };
}

/* rotation about Source x, then y, then z, in degrees; column-major 3x3 */
function eulerMatrix(rx, ry, rz) {
  const cx = Math.cos(rx * DEG), sx = Math.sin(rx * DEG), cy = Math.cos(ry * DEG), sy = Math.sin(ry * DEG), cz = Math.cos(rz * DEG), sz = Math.sin(rz * DEG);
  const X = [1, 0, 0, 0, cx, sx, 0, -sx, cx], Y = [cy, 0, -sy, 0, 1, 0, sy, 0, cy], Z = [cz, sz, 0, -sz, cz, 0, 0, 0, 1];
  return m3mul(Z, m3mul(Y, X));
}

/* ---------- shaders ---------- */
const VS = `#version 300 es
layout(location=0)in vec3 aPos;layout(location=1)in vec2 aUV;layout(location=2)in vec3 aNrm;layout(location=3)in vec3 aObj;
uniform mat4 uViewProj;
uniform mat3 uP2S;
uniform vec3 uTrans;
uniform vec3 uP2SScale;
uniform mat3 uObjMat;
uniform float uUseObj;
#ifdef SPEC_BAKE
const highp int uBake=SPEC_BAKE;
#else
uniform highp int uBake;
#endif
uniform vec2 uBakeTile;
out vec2 vUV;out vec3 vPos;out vec3 vNrm;out vec3 vObj;
invariant gl_Position;
#ifdef SPEC_STICKER
layout(location=4)in vec2 aUV2;out vec2 vUV2;
#endif
void main(){
vUV=aUV;
#ifdef SPEC_STICKER
vUV2=aUV2;
#endif
vPos=uP2S*aPos+uTrans;
vNrm=(uP2S*aNrm)*uP2SScale.x;
vObj=mix(uObjMat*aPos,aObj,uUseObj);
gl_Position=uBake==1?vec4((aUV-uBakeTile)*2.0-1.0,0.0,1.0):uViewProj*vec4(vPos,1.);
}`;

/* A map's own tone step, from exposed light to the screen (post_process.vcs; tools/mapscene.py: Tone): the filmic curve, sRGB, then
   the map's colour table, which lies in layer 8 of its surroundings' texture as 8 by 4 slices of 32 x 32, blue from slice to slice. */
const MAP_TONE = `uniform vec4 uTone[2];   /* A, B, C x B, the white scale (0: no map); D x E, D x F, E / F, whether there is a table */
vec3 mapSlice(vec2 p, float n){ return textureLod(tEnv,vec3(p+vec2(mod(n,8.0)*0.125,floor(n*0.125)*0.25),8.0),0.0).rgb; }
vec3 mapTone(vec3 c){
  c=max(c,0.0)*2.8;
  c=l2s(((c*(uTone[0].x*c+uTone[0].z)+uTone[1].x)/(c*(uTone[0].x*c+uTone[0].y)+uTone[1].y)-uTone[1].z)*uTone[0].w);
if(uTone[1].w<0.5) return c;
  c*=31.0; float n=min(floor(c.b),30.0); vec2 p=(c.rg+0.5)/vec2(256.0,128.0);
return mix(mapSlice(p,n),mapSlice(p,n+1.0),c.b-n);
}`;
const FS = `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec2 vUV;in vec3 vPos;in vec3 vNrm;in vec3 vObj;
#ifdef SPEC_STICKER
in vec2 vUV2;uniform vec3 uCamF,uCamU;
#endif
uniform sampler2D tAo,tBase,tPat,tWear,tGrg,tMask,tExp,tNrm;
uniform float uNoPaint,uNrmMap,uNrmFlip;
uniform vec4 uPatM;uniform vec2 uPatT;
uniform vec4 uWearM;uniform vec2 uWearT;
uniform vec4 uGrgM;uniform vec2 uGrgT;
uniform float uWearAmt;uniform vec3 uCam0,uCam1,uCam2,uCam3;
uniform int uMode;
uniform int uStyle;
uniform float uPhongExp,uPhongBoost,uKitRoughV,uCatchLight;
#if defined(SPEC_GLOVE)
const int uIsGlove=2;
#elif defined(SPEC_CS2)
const int uIsGlove=0;
#else
uniform int uIsGlove;
#endif
uniform float uGSheen,uClothOn,uGloveNrmFlip,uGRoughPow,uGAoPow,uGNrmMul,uGAoDirect;
uniform vec3 uObjMin;uniform float uObjSpan;
uniform vec2 uSprayBlend;uniform float uSprayPow;uniform vec4 uSprayM;uniform vec2 uSprayT;uniform mat3 uSprayA;uniform vec3 uSprayO;
uniform vec3 uPal[8];uniform int uPatIdx[4];uniform int uReplace;uniform float uIdLevels[8];
uniform vec3 uEye;
uniform int uNumLights;
uniform vec3 uLPos[6];uniform vec3 uLCol[6];uniform vec3 uLAim[6];uniform vec3 uLCone[6];
uniform vec3 uAmbient;
uniform float uExposure,uEnvGain,uSpecGain,uDiffGain,uPaintRough,uBareRoughBias,uFlatNormals,uToneShoulder,uAoDirect,uAmbGain,uSat,uContrast,uMetalDiff,uMetalEnv,uMetalSpec;
uniform float uPhongInt,uGeoGate,uMetalBoost,uAnoBoost,uAnoGain,uMetalMax,uKitRough,uSpecInt,uBareDiff,uBareSpec,uPatGloss,uKitBoost,uPhong,uPatR0,uPatR1,uSheen,uSheenMetal,uGlossK,uSheenFlat,uSheenFloor,uPaintGain,uLevelRef,uLevelAmt,uCatch,uGloss0,uBleach,uBleachTo;
#if defined(SPEC_CS2)||defined(SPEC_GLOVE)
const int uCs2=1;
#else
uniform int uCs2;
#endif
uniform int uCsStyle;
uniform float uPRough,uPMetal,uPearl,uBright,uAdj,uSoft,uRoughPer,uPearlMetal,uMetalBias,uEnvFlat,uSpecAA;
uniform vec4 uPMetalBy,uPRoughBy,uDur;
uniform vec3 uIrid,uSunDir;uniform vec4 uGlit;uniform sampler2D tGlit;
uniform sampler2D tOcc,tKit;
uniform float uHasOcc,uSep,uOldPaint;
uniform vec2 uSt;
#ifdef SPEC_BAKE
const highp int uBake=SPEC_BAKE;
#else
uniform highp int uBake;
#endif
uniform vec3 uKitHas,uKitUV;uniform vec3 uAmbDir;
uniform sampler2D tOv,tOvMask,tRamp;
uniform int uOvBlend,uOvMode;uniform vec4 uOvM;uniform vec2 uOvT;uniform vec4 uOvS;uniform vec3 uOvMat;
uniform float uChOn,uChTri;uniform vec3 uCh;uniform vec4 uChBy;
uniform float uAllMasks,uHt,uHtCav,uHtCut,uSprayBias;uniform vec4 uHtM[3];uniform vec2 uHtT[3];uniform vec3 uHtLv;uniform vec2 uHtTh;
uniform float uLMinR[6];
uniform sampler2DArray tEnv;uniform mat3 uScene;uniform float uEnvReal,uEnvNormOn;uniform vec4 uEnvNorm;uniform vec4 uAmbSH[3];uniform vec3 uEnvCap;
uniform highp sampler2DArrayShadow tShadow;uniform mat4 uShM[3];uniform float uShLayer[6];uniform vec4 uShP;uniform float uShR[3];
layout(location=0)out vec4 frag;layout(location=1)out vec4 frag1;
vec3 gShS[3];vec2 gShG[3];
void shadowPrep(vec3 Ng){
for(int li=0;li<3;li++){
vec4 q=uShM[li]*vec4(vPos+Ng*uShP.z,1.0);
vec3 sp=q.xyz/q.w*0.5+0.5,dx=dFdx(sp),dy=dFdy(sp);
float det=dx.x*dy.y-dx.y*dy.x;
gShS[li]=sp;
gShG[li]=abs(det)>1e-12?clamp(vec2(dy.y*dx.z-dx.y*dy.z,dx.x*dy.z-dy.x*dx.z)/det,-40.0,40.0):vec2(0.0);
}
}
float shadowOf(int i){
float layer=uShLayer[i];
if(uShP.x<0.5||layer<0.0)return 1.0;
int li=int(layer+0.5);
vec3 sp=gShS[li];vec2 g=gShG[li];
if(sp.x<0.0||sp.x>1.0||sp.y<0.0||sp.y>1.0||sp.z>1.0)return 1.0;
float rr=uShR[li],sum=0.0;
for(int k=0;k<24;k++){
float fk=float(k)+0.5,rad=sqrt(fk/24.0)*rr,th=fk*2.39996323;
vec2 o=vec2(cos(th),sin(th))*rad;
sum+=texture(tShadow,vec4(sp.xy+o,layer,sp.z+dot(g,o)-uShP.w));
}
return sum/24.0;
}
vec3 s2l(vec3 c){return mix(c/12.92,pow((c+0.055)/1.055,vec3(2.4)),step(vec3(0.04045),c));}
vec3 l2s(vec3 c){c=clamp(c,0.0,1.0);return mix(c*12.92,1.055*pow(c,vec3(1.0/2.4))-0.055,step(vec3(0.0031308),c));}
vec4 place(sampler2D t,vec4 m,vec2 off,vec2 buv,vec2 dx,vec2 dy){
vec2 uv=vec2(dot(buv,m.xy),dot(buv,m.zw))+off;
return textureGrad(t,uv,vec2(dot(dx,m.xy),dot(dx,m.zw)),vec2(dot(dy,m.xy),dot(dy,m.zw)));
}
vec3 studio(vec3 d,float rough){
float up=d.z*0.5+0.5;
vec3 keyDir=normalize(vec3(-0.45,0.45,0.77));
float k=max(dot(d,keyDir),0.0);
float soft=mix(pow(k,6.0),k*0.6+0.15,rough);
vec3 sky=mix(vec3(0.05,0.055,0.06),vec3(0.62,0.66,0.72),smoothstep(0.25,0.95,up));
vec3 c=sky+vec3(2.0,2.05,2.2)*soft;
return mix(c,vec3(0.42,0.44,0.48),rough*rough*0.85);
}
vec3 envCube(vec3 d,float r){
vec2 uv=vec2(-atan(d.y,d.x)*0.15915494,acos(clamp(d.z,-1.0,1.0))*0.31830989);
float l=clamp(r,0.0,1.0)*7.0,l0=floor(l);
return mix(texture(tEnv,vec3(uv,l0)).rgb,texture(tEnv,vec3(uv,min(l0+1.0,7.0))).rgb,l-l0);
}
${MAP_TONE}
float D_ggx(float nh,float a){float a2=a*a;float d=nh*nh*(a2-1.0)+1.0;return a2/(3.14159265*d*d+1e-6);}
float V_smith(float nl,float nv,float a){float k=a*0.5;return 0.25/((nl*(1.0-k)+k)*(nv*(1.0-k)+k)+1e-5);}
vec3 F_schlick(vec3 f0,float vh){return f0+(1.0-f0)*pow(1.0-vh,5.0);}
const vec3 LUM=vec3(0.2125,0.7154,0.0721);
const vec3 LV_PAINT=vec3(0.045,1.3219,1.0),LV_METAL=vec3(0.08,1.3219,1.0);
float max3(vec3 v){return max(v.x,max(v.y,v.z));}
float hstep(float e0,float e1,float x){float t=clamp((x-e0)/(e1-e0),0.0,1.0);return t*t*(3.0-2.0*t);}
float cutBand(float a){return smoothstep(0.5,0.6,a)*hstep(1.0,0.9,a);}
float chain(vec4 v,vec3 w){return mix(mix(mix(v.x,v.y,w.x),v.z,w.y),v.w,w.z);}
vec3 levelled(vec3 c2,float floorL,vec3 L){
vec3 d=normalize(max(vec3(0.0003),c2));
return d*mix(min(L.x,floorL),L.z,clamp(pow(max(max3(c2),0.0),L.y),0.0,1.0))/max3(d);
}
vec4 sprayTap(vec3 P,vec2 bl,vec4 m,vec2 t){
vec4 tX=texture(tPat,vec2(dot(P.yz,m.xy),dot(P.yz,m.zw))+t);
vec4 tY=texture(tPat,vec2(dot(P.xz,m.xy),dot(P.xz,m.zw))+t);
vec4 tZ=texture(tPat,vec2(dot(P.yx,m.xy),dot(P.yx,m.zw))+t);
return mix(mix(tX,tY,bl.x),tZ,bl.y);
}
vec3 sprayKit(vec3 P,vec2 bl,vec4 m,vec2 t){
vec3 tX=texture(tKit,vec2(dot(P.yz,m.xy),dot(P.yz,m.zw))+t).rgb;
vec3 tY=texture(tKit,vec2(dot(P.xz,m.xy),dot(P.xz,m.zw))+t).rgb;
vec3 tZ=texture(tKit,vec2(dot(P.yx,m.xy),dot(P.yx,m.zw))+t).rgb;
return mix(mix(tX,tY,bl.x),tZ,bl.y);
}
const vec3 LV_OV=vec3(0.045,0.737,0.85);
vec3 ovLevel(vec3 n,float top){
return max((n*LV_OV.x*1.732/length(n))/dot(n,LUM),n*mix(LV_OV.x,LV_OV.z,clamp(pow(max(top,0.0),LV_OV.y),0.0,1.0)));
}
vec3 ovBlend(vec3 c,vec4 o,int mode){
if(mode==1||mode==2){
vec3 p=c*o.rgb,n=normalize(max(vec3(0.0003),p))*1.06,g=(mode==1)?c:p;
return mix(c,mix(vec3(LV_OV.x),ovLevel(n,max3(g)),sqrt(smoothstep(0.0003,LV_OV.x,dot(clamp(g,0.0,1.0),LUM)))),o.a);
}
if(mode==3){
vec3 a=c+o.rgb,n=normalize(max(vec3(0.0003),a))*1.06;float l=dot(clamp(a*2.0,0.0,1.0),LUM);
vec3 t=ovLevel(n,max3(a)*2.0);
return mix(c,mix(vec3(LV_OV.x),mix(t,min(vec3(LV_OV.z),t+l*2.0),1.0/63.0),sqrt(smoothstep(0.0003,LV_OV.x,l))),o.a);
}
return mix(c,o.rgb,o.a);
}
vec2 envBRDF(float r,float nv){
vec4 t=r*vec4(-1.0,-0.0275,-0.572,0.022)+vec4(1.0,0.0425,1.04,-0.04);
float a=min(t.x*t.x,exp2(-9.28*nv))*t.x+t.y;
vec2 ab=vec2(-1.04,1.04)*a+t.zw;
return vec2(ab.y,ab.x+ab.y);
}
#pragma EXTRA_BLOCK
#ifdef SPEC_WET
uniform vec3 uRain;
#define tDrops tOvMask
#endif
void main(){
vec2 bUV=fract(vUV);
vec2 dUVx=dFdx(vUV),dUVy=dFdy(vUV);
#ifdef SPEC_WET
float wK,wDrop,wPhase;vec2 wN;
{
float per=length(cross(vec3(dUVx,0.0),vec3(dUVy,0.0)))/max(6.4516e-8,length(cross(dFdx(vPos),dFdy(vPos))));
vec4 d=texture(tDrops,vUV*(per<0.002*1550.0031?7.5:2.5));
wN=d.xy*2.0-1.0;wN.y=-wN.y;wPhase=d.z;
wK=clamp((uRain.z*0.25-fract(wPhase+uRain.x*0.1*uRain.y*uRain.y))*5.0/(uRain.z+0.001),0.0,1.0)*clamp(((uScene*normalize(vNrm)).z+0.75)*4.0,0.0,1.0);
wDrop=wK*d.w;
}
vec2 wetUV=vUV-wN*0.02*wDrop;
#define vUV wetUV
#endif
vec3 albedo;float paintMask;float rough;float metal;vec3 f0;float aoLight=1.0;float mGain=1.0;float phExp=16.0;float phK=0.0;float sheen=0.0;float lvl=1.0;vec3 dbg=vec3(0.0);float pearlM=0.0;float cloth=0.0;vec3 gloveTn=vec3(0.0,0.0,1.0);float cutA=1.0;
#ifdef SPEC_STICKER
float skA,skAo,skAoW,skRough,skMetal;vec3 skAlb,skNt,skGlit,skEmit;
if(vUV2.x<=-1.0)discard;
{vec2 q=((vUV2-0.5)-S_g_vSticker0Offset)*abs(S_g_vSticker0Scale.x);if(dot(q,q)>0.5)discard;}
{
vec3 sV=normalize(uEye-vPos),sG=cross(dFdx(vPos),dFdy(vPos)),sN=normalize(vNrm);
if(dot(sG,sV)<0.0)sG=-sG;
if(dot(sN,sG)<0.0)sN=-sN;
vec3 dp1=dFdx(vPos),dp2=dFdy(vPos);vec3 p2=cross(dp2,sN),p1=cross(sN,dp1);
vec3 sT=p2*dUVx.x+p1*dUVy.x,sB=p2*dUVx.y+p1*dUVy.y;
float im=inversesqrt(max(max(dot(sT,sT),dot(sB,sB)),1e-20));sT*=im;sB*=im*uNrmFlip;
vec3 sun=uSunDir;
if(uEnvReal>0.5){sT=uScene*sT;sB=uScene*sB;sN=uScene*sN;sV=uScene*sV;sun=uScene*sun;}
stickerMat(vUV,vUV2,texture(tOv,vUV),sT,sB,sN,sV,uEnvReal>0.5?uScene*uCamF:uCamF,uEnvReal>0.5?uScene*uCamU:uCamU,sun,skA,skAlb,skAo,skAoW,skNt,skRough,skMetal,skGlit,skEmit);
}
if(skA<=0.0)discard;
albedo=skAlb;rough=skRough;metal=skMetal;paintMask=0.0;pearlM=0.0;cutA=skA;f0=mix(vec3(0.04),albedo,metal);
aoLight=mix(uHasOcc>0.5?texture(tOcc,vUV).r:texture(tAo,vUV).g,skAo,skAoW);
#elif defined(SPEC_LIQUID)
vec3 lqA,lqE,lqF,lqN,lqTex,lqS;float lqR,lqK;vec3 lqTn=texture(tNrm,vUV).xyz*2.0-1.0;
albedo=texture(tWear,vUV).rgb;rough=0.5;metal=0.0;paintMask=0.0;f0=vec3(0.04);
#else
if(uIsGlove==2){
vec4 ga=texture(tAo,vUV),gb=texture(tBase,vUV);
albedo=s2l(ga.rgb);aoLight=pow(ga.a,uGAoPow);rough=pow(gb.b,uGRoughPow);metal=gb.a;cloth=texture(tPat,vUV).r*uClothOn;paintMask=1.0;f0=vec3(0.04);
vec2 gn=(gb.xy*2.0-1.0)*uGNrmMul;gloveTn=vec3(gn.x,gn.y*uGloveNrmFlip,sqrt(max(1.0-dot(gn,gn),0.0)));
dbg=vec3(rough,aoLight,cloth);
}else if(uIsGlove==1){
vec4 idm=texture(tMask,vUV);
float a=idm.a;int idx=0;float best=1e9;
for(int i=0;i<8;i++){float d=abs(a-uIdLevels[i]);if(d<best){best=d;idx=i;}}
vec3 base=uPal[0];
for(int i=0;i<8;i++){if(i==idx)base=uPal[i];}
vec3 pc=s2l(place(tPat,uPatM,uPatT,bUV,dUVx,dUVy).rgb);
vec3 cp=uPal[uPatIdx[0]];
cp=mix(cp,uPal[uPatIdx[1]],pc.r);cp=mix(cp,uPal[uPatIdx[2]],pc.g);cp=mix(cp,uPal[uPatIdx[3]],pc.b);
if(idx==uReplace)base=cp;
float gao=texture(tAo,vUV).g;
albedo=base;paintMask=1.0;rough=0.75;metal=0.0;f0=vec3(0.04);aoLight=mix(0.25,1.0,gao);
}else if(uCs2==1&&uBake==2){
vec4 b0=texture(tWear,vUV),b1=texture(tGrg,vUV);
albedo=b0.rgb;rough=b1.r;metal=b1.g;paintMask=b1.b;pearlM=b1.a;cutA=b0.a;
aoLight=uHasOcc>0.5?texture(tOcc,vUV).r:texture(tAo,vUV).g;
f0=mix(vec3(0.02),albedo,metal);
dbg=vec3(rough,metal,paintMask);
}else if(uCs2==1){
vec4 aoRaw=texture(tAo,vUV);vec3 aoL=s2l(aoRaw.rgb);
bool bSep=uSep>0.5;
float cav15=pow(aoL.r,1.5);
float cav=bSep?cav15*0.96:aoL.r,ao2=aoL.g,wearBias=aoRaw.a;
vec3 cBase=s2l(texture(tBase,vUV).rgb);
vec3 masks=texture(tMask,vUV).rgb;
vec2 rmB=texture(tExp,vUV).rg;
float wearT=place(tWear,uWearM,uWearT,bUV,dUVx,dUVy).r;
vec4 gT=place(tGrg,uGrgM,uGrgT,bUV,dUVx,dUVy);vec4 grg=vec4(s2l(gT.rgb),gT.a);
float W=uWearAmt;
vec4 gmix=mix(vec4(1.0),grg,pow(1.0-cav,4.0)*0.25+0.75*W);
int cs=uCsStyle>=0?uCsStyle:((uStyle==10)?9:uStyle)-1;
float cavW=cav;
if(bSep)cavW=(cs==2)?mix(smoothstep(0.0,0.68,pow(cav,1.1)),smoothstep(0.0,0.51,pow(cav,0.8)),pow(W,0.3))
:mix(smoothstep(0.0,0.72,pow(cav,1.3)),smoothstep(0.0,0.4,cav),pow(W,1.2));
float wearX=(wearBias+wearT*cavW)*(W*6.0+1.0);
float eA=bSep?0.56:0.58,eB=bSep?0.74:0.68;
vec3 kitT=texture(tKit,vUV).rgb;
if(uKitUV.x+uKitUV.y+uKitUV.z>0.5)kitT=mix(kitT,place(tKit,uPatM,uPatT,bUV,dUVx,dUVy).rgb,step(0.5,uKitUV));
float kRough=mix(uPRough,kitT.r,uKitHas.x),kMetal=mix(uPMetal,kitT.g,uKitHas.y);
vec4 pat=vec4(0.0,0.0,0.0,1.0);
bool hasOv=uOvMode>=0,hasCh=uChOn>0.5,chTri=hasCh&&uChTri>0.5;
if(cs==2||cs==5||chTri){
vec3 P=uSprayA*((vObj-uObjMin)/uObjSpan)+uSprayO;
vec3 ON=normalize(uSprayA*cross(dFdx(vObj),dFdy(vObj)));
if(uBake==1&&!gl_FrontFacing)ON=-ON;
bool ht=cs==2&&uHt>0.5;
if(ht)P.z=-P.z;
if(uSprayBias>0.5)ON=normalize(l2s(ON*0.5+0.5)*2.0-1.0);
float pw=uSprayPow<0.0?7.0:uSprayPow;
vec2 bl=vec2(pow(abs(ON.y),pw)*min(uSprayBlend.x,1.0),pow(abs(ON.z),pw)*min(uSprayBlend.y,1.0));
pat=sprayTap(P,bl,uSprayM,uSprayT);
if(cs==2&&uKitUV.x+uKitUV.z>0.5){kitT=mix(kitT,sprayKit(P,bl,uSprayM,uSprayT),step(0.5,uKitUV)*vec3(1.0,0.0,1.0));kRough=mix(uPRough,kitT.r,uKitHas.x);}
if(ht){
float lev=hstep(uHtLv.x,uHtLv.z,pow(max(min(cav,uHtCut)*ao2*2.0,0.0),uHtLv.y));
float k=((uHtCav>0.5)==(uHtTh.x>uHtTh.y))?lev:1.0-lev;
vec3 v=pat.rgb*k*vec3(sprayTap(P,bl,uHtM[0],uHtT[0]).a,sprayTap(P,bl,uHtM[1],uHtT[1]).a,sprayTap(P,bl,uHtM[2],uHtT[2]).a);
pat.rgb=vec3(hstep(uHtTh.x,uHtTh.y,v.r),hstep(uHtTh.x,uHtTh.y,v.g),hstep(uHtTh.x,uHtTh.y,v.b));
}
}else if((cs!=0&&cs!=3)||hasCh){
vec4 pr=place(tPat,uPatM,uPatT,bUV,dUVx,dUVy);pat=(cs>=6)?vec4(s2l(pr.rgb),pr.a):pr;
}
vec4 rampC=vec4(0.0);
if(hasCh){
if(chTri&&cs>=6)pat=vec4(s2l(pat.rgb),pat.a);
vec4 nT=texture(tNrm,vUV);vec2 nq=min(nT.xy,1.0-nT.xy);
float cg=mix(0.5,pow(cav,0.85),uCh.x)*mix(1.0,ao2*min(hstep(0.85,0.2,nq.x),hstep(0.85,0.2,nq.y))*2.0,uCh.x);
float cv=max(pat.g*uCh.y,(1.0-ao2)*0.2*uCh.x)+uCh.z;
vec4 r0=textureLod(tRamp,vec2(mix(cg*2.0,cg+pat.r,uCh.y),cv),0.0);
if(cs!=7&&!chTri){
const float d=0.00048828;
for(int i=0;i<4;i++){
vec2 o=vec2((i==0||i==3)?d:-d,(i<2)?((i==0)?d:-d):((i==2)?d:-d));
float pr=place(tPat,uPatM,uPatT+o,bUV,dUVx,dUVy).r;if(cs>=6)pr=s2l(vec3(pr)).r;
r0+=textureLod(tRamp,vec2(mix(cg*2.0,cg+pr,uCh.y),cv),0.0);
}
r0*=0.2;
}
rampC=vec4(s2l(r0.rgb),r0.a);
if(cs==7)pat=vec4(rampC.rgb,pat.a);
else if(cs==8)pat=mix(pat,rampC,masks.g);
else pat=vec4(0.0,0.0,0.0,1.0);
}
float chMetal=hasCh?((cs==7)?rampC.a:((cs==8)?mix(1.0,pat.a,masks.g):1.0)):1.0;
float chRough=hasCh&&cs>=7?mix(1.0,1.0-0.25*dot(pat.rgb,LUM),(cs==7)?1.0:masks.g):1.0;
vec4 ovT=vec4(0.0);float ovA=0.0;
if(hasOv){
vec4 t=place(tOv,uOvM,uOvT,bUV,dUVx,dUVy);ovT=vec4(s2l(t.rgb),t.a);ovA=t.a;
vec3 m=masks,q=pat.rgb;float mgb=max(m.g,m.b);
if(cs==0){
if(uOvMode==1)ovA*=1.0-max3(m);else if(uOvMode==2)ovA*=m.r*(1.0-mgb);
else if(uOvMode==3)ovA*=m.g*(1.0-m.b);else if(uOvMode==4)ovA*=m.b;else if(uOvMode==5)ovA*=max3(m);
}else if(cs==1||uAllMasks>0.5){
if(uOvMode==1)ovA*=(1.0-max3(q))*(1.0-mgb);else if(uOvMode==2)ovA*=q.r*(1.0-max(q.g,q.b))*(1.0-mgb);
else if(uOvMode==3)ovA*=max(q.g*(1.0-q.b),m.g)*(1.0-m.b);else if(uOvMode==4)ovA*=max(q.b*(1.0-m.g),m.b);
else if(uOvMode==5)ovA*=max(max3(q),mgb);else if(uOvMode==7)ovA*=1.0-mgb;
}else if(cs==2){
if(uOvMode==1)ovA*=1.0-max3(q);else if(uOvMode==2)ovA*=q.r*(1.0-max(q.g,q.b));
else if(uOvMode==3)ovA*=q.g*(1.0-q.b);else if(uOvMode==4)ovA*=q.b;else if(uOvMode==5)ovA*=max3(q);
}else if(uOvMode==8)ovA*=texture(tOvMask,vUV).r;
}
float ovDur=hasOv?mix(1.0,uOvS.z,ovA):1.0,ovW=0.0,ovK=0.0;
vec4 ovC=vec4(ovT.rgb*uOvS.y,ovA*uOvS.x);
float bnd=cutBand(pat.a),worn=0.0;
vec3 paint=vec3(0.0);
float patina,oil;
if(bSep){
patina=smoothstep(0.2,0.6,(wearT*ao2)*(wearT*smoothstep(0.2,0.3,cav))*W);
float rub=W>0.0?hstep(0.5*W,0.0,clamp(cav15*11.52*ao2-W*clamp(grg.r*grg.g*grg.b,0.0,1.0)*2.0,0.0,1.0))*W:0.0;
oil=1.0-rub;
if(cs>=7)gmix=max(gmix,vec4(clamp(patina*2.0,0.0,1.0)));
}else{
patina=smoothstep(0.1,0.2,wearT*ao2*cav*cav*W);
oil=smoothstep(0.0,0.15,clamp(cav*ao2-W*0.1,0.0,1.0)-clamp(grg.r*grg.g*grg.b,0.0,1.0)*0.23+0.08);
}
float gl=dot(gmix.rgb,LUM);
if(cs<=2){
vec3 w=masks;float x=wearX,pM,pR,broke=0.0;
float soft;
if(cs==0){
float dur=chain(uDur,w);soft=uSoft*dur;worn=smoothstep(eA-soft,eB+soft,x*ovDur*dur);
}else{
if(cs==1){
float mgb=clamp(masks.g+masks.b,0.0,1.0),gate=smoothstep(0.0,0.5,pat.a);
if(!hasOv||uOvMode==0)gate=max(mgb,gate);
gate*=ovDur;if(hasOv&&uOvMode>0)gate=max(mgb,gate);
x=(wearX+bnd)*gate;
}else x*=ovDur;
float dur=chain(uDur,pat.rgb);if(cs==1||uAllMasks>0.5)dur=mix(mix(dur,uDur.z,masks.g),uDur.w,masks.b);
x*=dur;soft=uSoft*dur;
float e1=0.56-0.06*W,e2=0.54-0.12*W,e3=0.52-0.18*W;
w=pat.rgb*vec3(hstep(0.58+soft,e1-soft,x),hstep(e1+soft,e2-soft,x),hstep(e2+soft,e3-soft,x));
worn=smoothstep(eA-soft,eB+soft,x);
broke=bSep?smoothstep(0.53-soft,0.72+soft,x):smoothstep(0.0,0.01,worn);
}
if(hasOv){
float ow=smoothstep(eA-soft,eB+soft,wearT*cavW*(W*6.0+1.0)*uOvS.z);
if(uOvMode==0)worn=max(0.0,mix(worn,min(worn,ow),ovC.a));
if(uOvBlend==4)ovC.a*=clamp(1.0-ow,0.0,1.0);
ovK=(1.0-ow)*ovC.a*uOvS.w;ovW=worn;
}
pM=mix(chain(uPMetalBy,w),kitT.g,uKitHas.y);pR=mix(kRough,chain(uPRoughBy,w),uRoughPer);
vec3 c=mix(mix(mix(uCam0,uCam1,w.x),uCam2,w.y),uCam3,w.z);
if(cs==0&&hasCh)c=mix(mix(mix(mix(uCam0,rampC.rgb,uChBy.x),mix(uCam1,rampC.rgb,uChBy.y),w.x),mix(uCam2,rampC.rgb,uChBy.z),w.y),mix(uCam3,rampC.rgb,uChBy.w),w.z);
if(cs==1||uAllMasks>0.5){
pM=mix(mix(mix(pM,uPMetalBy.z,masks.g),uPMetalBy.w,masks.b),kitT.g,uKitHas.y);
pR=mix(pR,mix(mix(pR,uPRoughBy.z,masks.g),uPRoughBy.w,masks.b),uRoughPer);
c=mix(mix(c,uCam2,masks.g),uCam3,masks.b);
}
if(hasOv)c=ovBlend((cs==0)?c:mix(c,cBase,worn),ovC,uOvBlend);
if(cs>=1)c=clamp(c*mix(uBright,1.0,broke*(1.0-bnd)),0.0,1.0);
vec3 c2=c*gmix.rgb;
paint=mix(c2,levelled(c2,dot(c,LUM),mix(LV_PAINT,LV_METAL,pM)),W);
albedo=mix(paint,cBase,worn);
rough=mix(min(1.0,mix(pR,uOvMat.y,ovK)+(1.0-gmix.a)*W*W*0.5),rmB.x,worn);metal=mix(mix(pM,uOvMat.x,ovK),rmB.y,worn);paintMask=1.0-worn;
}else if(cs<=5){
float px=masks.r;
float dur=(cs==3)?1.0:mix(mix(chain(uDur,pat.rgb),uDur.z,masks.g),uDur.w,masks.b),soft=uSoft*dur;
float b=(cs==3)?0.0:bnd;
float xw=((cs==4)?(wearX+bnd):wearX)*dur;
float wr=smoothstep(eA-soft,eB+soft,xw);
worn=max(1.0-px,wr);
float scratch=(bSep?smoothstep(0.53-soft,0.72+soft,xw):smoothstep(0.0,0.01,wr))*(1.0-b)*px;
vec3 c=uCam0;
if(cs==4)c=mix(mix(mix(mix(mix(uCam0,uCam1,pat.r*px),uCam2,pat.g*px),uCam3,pat.b*px),uCam2,masks.g),uCam3,masks.b);
if(cs==5)c=mix(mix(mix(mix(mix(uCam0,uCam1,pat.r),uCam2,pat.g),uCam3,pat.b),uCam2,masks.g),uCam3,masks.b);
float br=mix(uBright,1.0,scratch);
c=mix(mix(cBase,c,px),vec3(0.38,0.37,0.35),scratch);
c=clamp(clamp(c*br,0.0,1.0)*br,0.0,1.0);
vec3 c2=c*mix(gmix.rgb,vec3(1.0),scratch);
paint=mix(c2,levelled(c2,dot(c,LUM),LV_METAL),W);
albedo=mix(paint,cBase,worn);
float pr=kRough;
if(cs==4){float g=1.0-min(1.0,pat.a*2.0);pr=mix((pat.a>=0.5)?kRough:g*g*0.85+0.15,uPRough,max(max(masks.g,masks.b),worn));}
pr=min(1.0,mix(pr,0.35,scratch)+(1.0-gl)*0.2);
rough=mix(rmB.x,pr,max(0.0,1.0-worn));metal=mix(px,rmB.y,worn);paintMask=1.0-worn;
}else if(cs==6){
float gate=smoothstep(0.0,0.5,pat.a)*ovDur,soft=uSoft*gate;
worn=smoothstep(eA-soft,eB+soft,(wearX+bnd)*gate);
vec3 c=clamp(pat.rgb*uBright,0.0,1.0);
if(hasOv){
float ow=smoothstep(eA-soft,eB+soft,wearT*cavW*(W*6.0+1.0)*uOvS.z);
if(uOvMode==0)worn=max(0.0,mix(worn,min(worn,ow),ovC.a));
if(uOvBlend==4)ovC.a*=clamp(1.0-ow,0.0,1.0);
ovK=(1.0-ow)*ovC.a*uOvS.w;ovW=worn;
c=ovBlend(mix(c,cBase,worn),ovC,uOvBlend);
}
vec3 c2=c*gmix.rgb;
paint=mix(c2,levelled(c2,dot(c,LUM),mix(LV_PAINT,LV_METAL,kMetal)),W);
albedo=mix(paint,cBase,worn);
rough=mix(min(1.0,mix(kRough,uOvMat.y,ovK)+(1.0-gmix.a)*W*W*0.5),rmB.x,worn);metal=mix(mix(kMetal,uOvMat.x,ovK),rmB.y,worn);paintMask=1.0-worn;
}else{
float mx=masks.r;
float t=(1.0-gmix.a)*W;
float metalP=mix(chMetal*mix(1.0,sqrt(max(oil*gmix.a*gl,0.0)),W*(1.0-uOldPaint)),1.0,patina);
vec3 p2=mix(pat.rgb,pat.rgb*uBright,max(mx,uAdj));
vec3 pc=mix(mix(mix(uCam1,uCam3,sqrt(W)),mix(uCam1,uCam2,W),oil)*p2,uCam0*dot(p2,LUM),patina);
if(cs==7){
float r=clamp(kRough*chRough*mix(1.0,0.9,patina)+(1.0-gl)*W*0.05+(1.0-oil)*0.15*W+t*0.15,0.0,1.0);
vec3 c2=pc*gmix.rgb;
paint=mix(c2,levelled(c2,dot(p2*uCam1,LUM),mix(LV_PAINT,LV_METAL,chMetal)),W);
worn=1.0-mx;albedo=mix(paint,cBase,worn);
rough=mix(rmB.x,mix(min(1.0,r+t*W*0.5),r,mx),step(wearBias,0.996)*mx);
metal=mix(rmB.y,metalP,mx);paintMask=1.0-wearBias;
}else{
float inv=1.0-mx,gate=smoothstep(0.0,0.5,pat.a)*ovDur,soft=uSoft*gate;
float x=((min(wearBias,inv)+wearT*cavW)*(W*6.0+1.0)+bnd)*gate;
bool full=mx>0.99;
float wv=clamp(full?x:smoothstep(0.58-soft,0.68+soft,x),0.0,1.0);
float g=1.0-min(1.0,pat.a*2.0),rB=uPRough*chRough;
float r0=uKitHas.x>0.5?kitT.r:mix(rB,(pat.a>=0.5)?rB:g*g*0.85+0.15,mx);
float r=clamp(r0*mix(1.0,0.9,patina)+(1.0-gl)*W*0.05+(1.0-oil)*0.15*W+t*0.15,0.0,1.0);
vec3 cu=p2,cm=pc;
if(hasOv){
float ow=smoothstep(eA-soft,eB+soft,wearT*cavW*(W*6.0+1.0)*uOvS.z);
if(uOvMode==0)wv=max(0.0,mix(wv,min(wv,ow),ovC.a));
if(uOvBlend==4)ovC.a*=clamp(1.0-ow,0.0,1.0);
ovK=(1.0-ow)*ovC.a*uOvS.w;ovW=wv;
cm=ovBlend(pc,vec4(ovC.rgb,(1.0-ow)*ovC.a),uOvBlend);
cu=ovBlend(mix(clamp(p2,0.0,1.0),cBase,wv),ovC,uOvBlend);
}
vec3 c2=mix(cu,cm,mx)*gmix.rgb;
paint=mix(c2,levelled(c2,dot(mix(cu,cu*uCam1,mx),LUM),mix(LV_PAINT,LV_METAL,mix(kMetal,chMetal,mx))),W);
worn=wv*inv;albedo=mix(paint,cBase,worn);
rough=mix(mix(rmB.x,mix(min(1.0,r+t*W*0.5),r,mx),full?1.0:max(0.0,1.0-wv)),uOvMat.y,ovK);
metal=mix(mix(mix(kMetal,rmB.y,wv),metalP,mx),uOvMat.x,ovK);
paintMask=(1.0-wv)*mix(1.0,mx,uPearlMetal);
}
}
pearlM=paintMask;if(uKitHas.z>0.5){float pm=paintMask*kitT.b;pearlM=uKitUV.z>0.5||uCsStyle==0?pm:pm*pm;}
if(hasOv)pearlM=max(0.0,mix(pearlM,uOvMat.z-ovW,ovK));
if(uNoPaint>0.5){albedo=cBase;rough=rmB.x;metal=rmB.y;paintMask=0.0;pearlM=0.0;}
rough=clamp(rough,0.0,1.0);metal=clamp(metal,0.0,1.0);
aoLight=uHasOcc>0.5?texture(tOcc,vUV).r:aoRaw.g;
f0=mix(vec3(0.02),albedo,metal);
dbg=vec3(rough,metal,paintMask);
if(uBake==1){frag=vec4(albedo,1.0);frag1=vec4(rough,metal,paintMask,pearlM);return;}
}else{
vec4 aoRaw=texture(tAo,vUV);
vec4 aoSrc=vec4(s2l(aoRaw.rgb),aoRaw.a);
float cavity=aoSrc.r,ao=aoSrc.g;
vec3 cBase=s2l(texture(tBase,vUV).rgb);
vec3 masks=texture(tMask,vUV).rgb;
float masksR=masks.r;
float paintWear=place(tWear,uWearM,uWearT,bUV,dUVx,dUVy).g;
vec4 patRaw=place(tPat,uPatM,uPatT,bUV,dUVx,dUVy);
vec4 pat=(uStyle>=7)?vec4(s2l(patRaw.rgb),patRaw.a):patRaw;
vec3 grgTex=s2l(place(tGrg,uGrgM,uGrgT,bUV,dUVx,dUVy).rgb);
int st=(uStyle==10)?9:uStyle;
float flGrunge=grgTex.r*grgTex.g*grgTex.b;
vec3 cGrunge=mix(vec3(1.0),grgTex,(pow(1.0-cavity,4.0)*0.25+0.75*uWearAmt));
vec3 cPaint=vec3(0.0);
float paintBlendOut=0.0;
float pb=(st==8)?aoSrc.a:(aoSrc.a+paintWear*cavity)*(uWearAmt*6.0+1.0);
float patA=pat.a;
if(st==2||st==5||st==7||st==9){
float cuttable=(st==2||st==5)?1.0-clamp(masks.g+masks.b,0.0,1.0):1.0;
pb+=smoothstep(0.5,0.6,patA)*smoothstep(1.0,0.9,patA);
if(st==5){patA=clamp(patA*2.0,0.0,1.0);}
else{pb*=max(1.0-cuttable,smoothstep(0.0,0.5,patA));if(st==9)patA=mix(patA,clamp(patA*2.0,0.0,1.0),masksR);}
}
if(st!=8&&st!=9)pb=smoothstep(0.58,0.68,pb);
else if(st==9)pb=mix(smoothstep(0.58,0.68,pb),pb,masksR);
float paintEdges=smoothstep(0.0,0.01,pb);
if(st==8||st==9){
float patinaBlend=smoothstep(0.1,0.2,paintWear*ao*cavity*cavity*uWearAmt);
float oilRub=clamp(cavity*ao-uWearAmt*0.1,0.0,1.0)-flGrunge;
oilRub=smoothstep(0.0,0.15,oilRub+0.08);
vec3 cPatina=mix(uCam1,uCam2,uWearAmt);
vec3 cOilRub=mix(uCam1,uCam3,pow(uWearAmt,0.5));
cPatina=mix(cOilRub,cPatina,oilRub)*pat.rgb;
float patLum=dot(pat.rgb,vec3(0.3,0.59,0.11));
cPatina=mix(cPatina,uCam0*patLum,patinaBlend);
if(st==8){cPaint=cPatina;paintBlendOut=1.0-masksR;}
else{cPaint=mix(pat.rgb,cPatina,masksR);paintBlendOut=pb*(1.0-masksR);}
}else if(st==3||st==6){
vec3 P=uSprayA*((vObj-uObjMin)/uObjSpan)+uSprayO;
vec3 ON=normalize(uSprayA*cross(dFdx(vObj),dFdy(vObj)));
vec3 tX=texture(tPat,vec2(dot(P.yz,uSprayM.xy),dot(P.yz,uSprayM.zw))+uSprayT).rgb;
vec3 tY=texture(tPat,vec2(dot(P.xz,uSprayM.xy),dot(P.xz,uSprayM.zw))+uSprayT).rgb;
vec3 tZ=texture(tPat,vec2(dot(P.yx,uSprayM.xy),dot(P.yx,uSprayM.zw))+uSprayT).rgb;
float yB=uSprayPow<0.0?pow(abs(ON.y),uSprayBlend.x):pow(abs(ON.y),uSprayPow)*uSprayBlend.x;
float zB=uSprayPow<0.0?pow(abs(ON.z),uSprayBlend.y):pow(abs(ON.z),uSprayPow)*uSprayBlend.y;
vec3 pm=mix(mix(tX,tY,yB),tZ,zB);
cPaint=mix(mix(mix(uCam0,uCam1,pm.r),uCam2,pm.g),uCam3,pm.b);
if(st==6){cPaint=mix(cPaint,uCam2,masks.g);cPaint=mix(cPaint,uCam3,masks.b);}
paintBlendOut=pb;
}else if(st==7){cPaint=pat.rgb;paintBlendOut=pb;}
else if(st==1){cPaint=mix(mix(mix(uCam0,uCam1,masksR),uCam2,masks.g),uCam3,masks.b);paintBlendOut=pb;}
else if(st==4){cPaint=uCam0;}
else{
cPaint=mix(mix(mix(uCam0,uCam1,pat.r),uCam2,pat.g),uCam3,pat.b);
cPaint=mix(cPaint,uCam2,masks.g);cPaint=mix(cPaint,uCam3,masks.b);
if(st==2)paintBlendOut=pb;
}
if(st==4||st==5||st==6){
cPaint=mix(cPaint,vec3(0.05),paintEdges);
cGrunge=mix(cGrunge,vec3(1.0),paintEdges);
paintBlendOut=clamp(1.0+pb-masksR,0.0,1.0);
}
vec3 cMod=vec3(aoSrc.b);
cPaint*=cGrunge;
float modLum=1.0-smoothstep(0.08,0.15,dot(cPaint,vec3(0.3,0.59,0.11)));
bool picture=(st==1||st==2||st==3||st==7);
float modScale=picture?0.03:(st==9)?mix(0.03,0.005,masksR):0.005;
float modMul=picture?0.5:(st==9)?mix(0.5,2.0,masksR):2.0;
cMod=cMod*(cPaint+modLum*modScale)*modMul;
cPaint=clamp(cPaint+cMod,0.0,1.0);
cPaint*=ao;
paintBlendOut=mix(paintBlendOut,1.0,uNoPaint);
albedo=mix(cPaint,cBase,paintBlendOut);
paintMask=1.0-paintBlendOut;
aoLight=ao;
vec2 rm=texture(tExp,vUV).rg;
bool metallicPaint=(st==4||st==5||st==6||st==8||st==9);
float expo=uPhongExp;
if(st==5)expo=patA*255.0;else if(st==9)expo=mix(uPhongExp,patA*255.0,masksR);
float kitRough=uKitRoughV>=0.0?uKitRoughV:clamp(sqrt(sqrt(2.0/(max(expo,1.0)+2.0))),0.08,1.0);
float pRough=mix(uPaintRough,kitRough,uKitRough);
float patW=(st==5)?uPatGloss:(st==9)?uPatGloss*masksR:0.0;
pRough=mix(pRough,clamp(mix(uPatR0,uPatR1,patA),0.04,1.0),patW);
float pMetal=metallicPaint?((st==9)?masksR:1.0):0.0;
rough=clamp(mix(clamp(rm.r+uBareRoughBias,0.04,1.0),pRough,paintMask),0.04,1.0);
metal=mix(rm.g,pMetal,paintMask);
float boost=((st==8||st==9)?uMetalBoost:uAnoBoost)*mix(1.0,uPhongBoost/50.0,uKitBoost);
mGain=mix(1.0,(st==4||st==5||st==6)?uAnoGain:1.0,paintMask);
if(metallicPaint)lvl=mix(1.0,pow(uLevelRef/max(dot(albedo,vec3(0.2126,0.7152,0.0722)),2e-3),uLevelAmt),paintMask*pMetal);
float ct=metallicPaint?mix(1.0,uCatch,paintMask*pMetal):1.0;
vec3 metalF0=mix(albedo,min(albedo*boost*lvl*mix(ct,1.0,uCatchLight),vec3(uMetalMax)),paintMask*(metallicPaint?1.0:0.0));
lvl*=ct;mGain*=mix(1.0,ct,uCatchLight);
f0=mix(vec3(0.04),metalF0,metal);
phExp=max(expo,1.0);phK=metallicPaint?paintMask*uPhong:0.0;
float gloss=(st==5)?patA:(st==9)?mix(uPhongExp/255.0,patA,masksR):uPhongExp/255.0;
float sheenAmt=(st==8||st==9)?uSheenMetal:(st==5)?uSheen:uSheenFlat;
sheen=metallicPaint?paintMask*sheenAmt*mix(1.0,uPhongBoost/50.0,uKitBoost)*mix(exp(-uGlossK*max(gloss-uGloss0,0.0)),1.0,uSheenFloor):0.0;
dbg=vec3(gloss,masksR,ao);if(uMode==10)dbg=vec3(rm.r,rm.g,paintMask);
}
#endif
#ifdef SPEC_WET
float wGlob=clamp(uRain.z,0.0,1.0),wDull=clamp((rough-0.75)*4.0,0.0,1.0);
#ifdef SPEC_STICKER
wDull=0.0;
#endif
float wDamp=(clamp(wDrop+wGlob*0.5,0.0,1.0)*(wDull*0.75+0.25))*wGlob;
wK*=1.0-wDull;float wBead=wDrop*(1.0-wDull);
#ifndef SPEC_STICKER
albedo=mix(albedo,pow(max(albedo,0.0),vec3(1.6))*0.6,wDamp);
rough=mix(rough,0.1,aoLight*clamp(wBead*4.0+(cos((wPhase+uRain.x*0.2)*6.2831853)*0.5+0.5)*wGlob*0.2+uRain.z*0.4,0.0,1.0));
#endif
#endif
vec3 Ng=normalize(cross(dFdx(vPos),dFdy(vPos)));
vec3 V=normalize(uEye-vPos);
if(dot(Ng,V)<0.0)Ng=-Ng;
if(uShP.x>0.5)shadowPrep(Ng);
vec3 N=normalize(vNrm);
if(dot(N,Ng)<0.0)N=-N;
N=normalize(mix(N,Ng,uFlatNormals));
vec3 N0=N,Nvx=N,Nc=N,glR=vec3(0.0);float glZ=1.0,glW=0.0;
float gI=uCs2==1&&uIsGlove==0?pearlM*min(1.0,uGlit.x):0.0;
if(uNrmMap>0.0){
vec3 tn=texture(tNrm,vUV).xyz*2.0-1.0;tn.y*=uNrmFlip;
if(uIsGlove==2)tn=gloveTn;
#ifdef SPEC_STICKER
tn=vec3(skNt.x,skNt.y*uNrmFlip,skNt.z);
#endif
vec3 dp1=dFdx(vPos),dp2=dFdy(vPos);vec2 du1=dUVx,du2=dUVy;
vec3 p2=cross(dp2,N),p1=cross(N,dp1);
vec3 T=p2*du1.x+p1*du2.x,B=p2*du1.y+p1*du2.y;
float im=inversesqrt(max(max(dot(T,T),dot(B,B)),1e-20));
mat3 TBN=mat3(T*im,B*im,N);vec3 tm=mix(vec3(0.0,0.0,1.0),tn,uNrmMap);
N0=normalize(TBN*tm);
if(gI!=0.0){
vec2 guv=vUV*uGlit.y,gd=max(dFdx(guv),dFdy(guv));
vec4 g=texture(tGlit,guv);
float ga=g.x+g.y-1.00392163,gb=g.x-g.y;
vec3 gn=normalize(vec3(ga,gb,1.0-abs(ga)-abs(gb)));
vec3 g4=gn*gn.z;g4.y*=uNrmFlip;
glR=reflect(V,normalize(TBN*(g4+tm)));if(uEnvReal>0.5)glR=uScene*glR;
glZ=gn.z*gn.z;glW=g.w;
tm+=g4*(0.04*gI*clamp(1.0-min(gd.x,gd.y)*40.0,0.0,1.0));
}
#ifdef SPEC_WET
float wz=sqrt(1.0-clamp(dot(wN,wN),0.0,1.0));vec3 wn=vec3(wN.x,wN.y*uNrmFlip,wz),wB=N0;
#ifdef SPEC_STICKER
vec3 wt=texture(tNrm,vUV).xyz*2.0-1.0;wt.y*=uNrmFlip;wB=normalize(TBN*wt);
#endif
Nc=mix(normalize(mix(N,wB,1.0+wDamp*1.5)),normalize(TBN*wn),wK);
tm=mix(tm,wn*vec3(-1.0,-1.0,1.0),wK*0.25);
#endif
N=normalize(TBN*tm);
#ifndef SPEC_WET
Nc=N;
#endif
}
if(uMode==1){frag=vec4(l2s(albedo),1.0);return;}
if(uMode==2){frag=vec4(N*0.5+0.5,1.0);return;}
if(uMode==3){frag=vec4(1.0);return;}
if(uMode==4){frag=vec4(vec3(paintMask),1.0);return;}
if(uMode==5){frag=vec4(rough,metal,0.0,1.0);return;}
if(uMode==6){frag=vec4(clamp((vObj-uObjMin)/uObjSpan,0.0,1.0),1.0);return;}
if(uMode==7){frag=vec4(abs(normalize(cross(dFdx(vObj),dFdy(vObj)))),1.0);return;}
if(uMode==8||uMode==10){frag=vec4(dbg,1.0);return;}
if(uMode==9){frag=vec4(vec3(max(dot(N,V),0.0)),1.0);return;}
#ifdef SPEC_LIQUID
{vec3 sc=vec3(0.0);for(int i=0;i<6;i++)if(i<uNumLights&&uLCone[i].z<0.5)sc=uLCol[i];
liquidMat(vUV,vPos,N,lqTn,V,uSunDir,sc,lqA,lqE,lqF,rough,lqN,lqR,lqTex,lqK,lqS);albedo=lqA;}
#endif
if(uCs2==1){
float nvr=dot(Nc,V),nv2=max(nvr,0.0);
vec3 alb=albedo;
if(uPearl!=0.0){
float ang=uPearl*(1.0-dot(N0,V))*pearlM,cc=cos(ang),mxc=max3(alb);
float sat=mxc>0.0?(mxc-min(alb.r,min(alb.g,alb.b)))/mxc:0.0;
vec3 k=vec3(0.57735);
alb=mix(vec3(dot(alb,LUM)),alb*cc+cross(k,alb)*sin(ang)+k*dot(k,alb)*(1.0-cc),pow(sat,0.125));
}
vec3 glAdd=vec3(0.0);
if(gI!=0.0){
float sp=uGlit.z,bal=uGlit.w;
vec3 sg=sin(glR*mix(12.0,5.6,sp)),ng=-sg;
float gt=mix(0.99,0.8,sp),gk=1.0/(1.0-gt);
vec3 a7=max(vec3(0.0),sg-gt)*gk;
vec3 spark=vec3(pow(dot(clamp(ng,0.0,1.0),LUM),4.0))+vec3(dot(clamp(vec3(0.15)-sg,0.0,1.0),LUM)*max(0.0,bal))
+(a7+pow(a7.yzx+max(vec3(0.0),ng-gt)*gk*max(0.0,-bal),vec3(4.0-3.5*max(0.0,sp))))*4.0*max(0.0,1.0-bal);
float gp=gI*glW*abs(1.0-glZ);
glAdd=(spark*0.05+spark*normalize(max(vec3(0.0003),alb))*1.06*0.95)*glW*dot(V,N0)*uGlit.x*pearlM;
rough*=1.0-gp*0.25;
alb*=mix(1.0+gp*2.5,1.0,smoothstep(0.0,0.8,dot(alb,LUM)));
metal=max(metal,gp*0.5*gI);
}
alb*=mix(1.0,uPaintGain,paintMask);
vec3 Cd=alb*pow(1.0-metal,uMetalBias);
vec3 F0=mix(uIsGlove==2?mix(vec3(0.04),clamp(sqrt(alb)*uGSheen,0.0,1.0),cloth):vec3(0.02),alb,metal);
#ifdef SPEC_STICKER
F0=mix(vec3(0.04),alb,metal);
glAdd=skGlit;
#endif
#ifdef SPEC_LIQUID
F0=lqF;vec3 sAcc2=vec3(0.0);float lqr=max(lqR,uSpecAA*pow(clamp(max(dot(dFdx(vNrm),dFdx(vNrm)),dot(dFdy(vNrm),dFdy(vNrm))),0.0,1.0),0.333)),lnv=max(dot(lqN,V),0.0);
#endif
if(uIrid.y!=0.0&&uIsGlove==0){
float h=fract((dot(V,Nvx)+dot(V,uSunDir))*uIrid.x+uIrid.z)*6.0,hi=floor(h),hf=h-hi,hq=1.0-hf;
vec3 hc=hi==0.0?vec3(1.0,hf,0.0):hi==1.0?vec3(hq,1.0,0.0):hi==2.0?vec3(0.0,1.0,hf):hi==3.0?vec3(0.0,hq,1.0):hi==4.0?vec3(hf,0.0,1.0):vec3(1.0,0.0,hq);
float fl=dot(F0,LUM);vec3 hn=normalize(max(hc,vec3(0.001)));
F0=clamp(mix(F0,hn*min(fl/dot(hn,LUM),3.0*fl*max3(hc)),uIrid.y*pearlM),0.0,1.0);
}
vec3 Nv=normalize(vNrm),ndx=dFdx(Nv),ndy=dFdy(Nv);
float r=max(rough,uSpecAA*pow(clamp(max(dot(ndx,ndx),dot(ndy,ndy)),0.0,1.0),0.333));
vec3 dAcc=vec3(0.0),sAcc=vec3(0.0);
for(int i=0;i<6;i++){
if(i>=uNumLights)break;
vec3 L;float att=1.0;
if(uLCone[i].z<0.5){L=normalize(-uLPos[i]);}
else{
vec3 dl=uLPos[i]-vPos;L=normalize(dl);
if(uLCone[i].z>1.5){float cd=dot(-L,uLAim[i]);att=smoothstep(uLCone[i].y,uLCone[i].x,cd);}
else if(uLCone[i].y>0.0)att=uLCone[i].y/max(dot(dl,dl),1.0);
}
float nl=max(dot(N,L),0.0);
#ifdef SPEC_LIQUID
{float ln=max(dot(lqN,L),0.0);if(ln>0.0&&att>0.0){vec3 H=normalize(L+V);float ri=max(lqr,uLMinR[i]),al=ri*ri,kk=(ri+1.0)*(ri+1.0)*0.125,nh=dot(lqN,H),d=al/(nh*nh*(al*al-1.0)+1.0);
sAcc2+=(F0+(1.0-F0)*pow(max(1e-6,1.0-max(0.0,dot(L,H))),5.0))*(d*d/(4.0*(ln*(1.0-kk)+kk)*(lnv*(1.0-kk)+kk)))*ln*uLCol[i]*att*shadowOf(i);}}
#endif
nl*=mix(1.0,smoothstep(-0.05,0.15,dot(Ng,L)),uGeoGate);
if(nl<=0.0||att<=0.0)continue;
att*=shadowOf(i);if(att<=0.0)continue;
vec3 H=normalize(L+V);
float ri=max(r,uLMinR[i]),al=ri*ri;float kk=(ri+1.0)*(ri+1.0)*0.125;
float nh=dot(Nc,H),d=al/(nh*nh*(al*al-1.0)+1.0);
vec3 F=F0+(1.0-F0)*pow(max(1e-6,1.0-max(0.0,dot(L,H))),5.0);
vec3 lc=uLCol[i]*att;
#ifdef SPEC_WET
float wb=clamp(wBead*2.0,0.0,1.0),we=dot(Nc,L);
dAcc+=mix(nl,((0.5+nl*0.5)+pow(1.0-clamp(we,0.0,1.0),4.0))*clamp((we+0.2)*4.0,0.0,1.0)*clamp(mix(dot(mix(N,Nc,10.0),L),1.0,wb),0.0,1.0),wb)*lc;
#else
dAcc+=nl*lc;
#endif
float sp=d*d/(4.0*(nl*(1.0-kk)+kk)*(nv2*(1.0-kk)+kk));
if(cloth>0.0){float ac=max(ri*ri,1e-5),nvc=clamp(nv2+0.001,0.0,1.0);sp=mix(sp,(((2.0+1.0/ac)*pow(max(1.0-nh*nh,0.0),0.5/ac))/((nl+nvc)-(nl*nvc)))*0.125*nl,cloth);}
sAcc+=F*sp*nl*lc;
}
vec2 lut=envBRDF(r,nv2);
vec3 sw=mix(vec3(lut.x),vec3(lut.y),F0);
if(cloth>0.0){float ac=max(r*r,1e-5),nhv=dot(normalize(N+V),N);sw=mix(sw,F0*(((2.0+1.0/ac)*pow(max(1.0-nhv*nhv,0.0),0.5/ac))*0.125),cloth);}
float ems=1.0-lut.y;
vec3 favg=F0+(1.0-F0)*0.047619;
vec3 ms=sw*favg/(1.0-favg*ems)*ems;
vec3 amb0=uAmbient*uAmbGain;
vec3 amb=amb0*max(1.0+dot(N,uAmbDir),0.0);
vec4 Ns=vec4(uScene*N,1.0);
vec3 ambS=max(vec3(dot(uAmbSH[0],Ns),dot(uAmbSH[1],Ns),dot(uAmbSH[2],Ns)),0.0);
if(uEnvReal>0.5)amb=ambS*uAmbGain;
vec3 dlt=dAcc*uDiffGain*mix(1.0,aoLight,uGAoDirect)+amb*mix(vec3(1.0),1.0-(sw+ms),1.0-cloth)*aoLight;
vec3 col=dlt*(Cd+glAdd);
float ct=mix(1.0,uCatch,paintMask*metal);
col+=sAcc*uSpecGain*mix(1.0+F0*(2.0*r*r*r*r)*nv2,vec3(1.0),cloth)*aoLight*ct;
float r2=r*r,sm=clamp(1.0-r2,0.0,1.0);
vec3 Rr=normalize(mix(Nc,reflect(-V,Nc),sm*(sqrt(sm)+r2)));
vec3 env=mix(studio(Rr,r),amb0*max(1.0+dot(Rr,uAmbDir),0.0),uEnvFlat);
if(uEnvReal>0.5)env=envCube(uScene*Rr,r)*mix(1.0,min(uEnvCap.z*dot(ambS,vec3(0.2125,0.7154,0.0721))/max(dot(uEnvNorm,vec4(uScene*Nc,1.0)),1e-4),max(r*uEnvCap.x+uEnvCap.y,1.0)),uEnvNormOn);
col+=env*uEnvGain*(sw+ms)*aoLight*ct;
col+=albedo*uSt.x;
#ifdef SPEC_STICKER
col+=skEmit;
#endif
#ifdef SPEC_LIQUID
col+=lqE+lqS;
{vec2 l2=envBRDF(lqr,lnv);float q2=lqr*lqr,s2=clamp(1.0-q2,0.0,1.0),e2=1.0-l2.y;vec3 w2=mix(vec3(l2.x),vec3(l2.y),F0),R2=uScene*normalize(mix(lqN,reflect(-V,lqN),s2*(sqrt(s2)+q2)));vec4 n2=vec4(uScene*lqN,1.0);
w2+=w2*favg/(1.0-favg*e2)*e2;
float a2=dot(max(vec3(dot(uAmbSH[0],n2),dot(uAmbSH[1],n2),dot(uAmbSH[2],n2)),0.0),vec3(0.2125,0.7154,0.0721));
vec3 again=sAcc2*(1.0+F0*(2.0*q2*q2)*lnv)*uSpecGain+envCube(R2,lqr)*min(uEnvCap.z*a2/max(dot(uEnvNorm,n2),1e-4),max(lqr*uEnvCap.x+uEnvCap.y,1.0))*uEnvGain*w2;
col+=again*mix(lqTex,col,0.5)*lqK;}
#endif
col*=uExposure;
col=max(mix(vec3(dot(col,vec3(0.2126,0.7152,0.0722))),col,uSat),0.0);
col=pow(col,vec3(uContrast));
float mx=max(col.r,max(col.g,col.b));col=mix(col,vec3(mx),uBleach*smoothstep(1.0,uBleachTo,mx));
col=mix(col,col/(1.0+col)*(1.0+uToneShoulder),step(1e-4,uToneShoulder)*0.999);
if(uToneShoulder<0.0){float k=-uToneShoulder;col=mix(col,k+(1.0-k)*(1.0-exp(-(col-k)/(1.0-k))),step(vec3(k),col));}
frag=vec4(uTone[0].w>0.0?mapTone(col):l2s(col),uSt.y>0.0?clamp((cutA-uSt.y)/max(fwidth(cutA),1e-4)+0.5,0.0,1.0):1.0);
#ifdef SPEC_STICKER
frag.a=skA;
#endif
return;
}
float nv=max(dot(N,V),1e-3);
float a=rough*rough;
vec3 diffC=albedo*lvl*mix(1.0,uMetalDiff,metal)*(1.0+sheen)*mix(1.0,uPaintGain,paintMask);
float specK=mix(mix(uBareSpec,mix(1.0,uPhongInt*4.0,uSpecInt),paintMask),uMetalSpec*mGain,metal);
float bareD=mix(uBareDiff,1.0,paintMask);
vec3 col=vec3(0.0);
vec3 Rv=reflect(-V,N);
for(int i=0;i<6;i++){
if(i>=uNumLights)break;
vec3 L;float att=1.0;
if(uLCone[i].z<0.5){L=normalize(-uLPos[i]);}
else{
L=normalize(uLPos[i]-vPos);
if(uLCone[i].z>1.5){
float cd=dot(-L,uLAim[i]);
att=smoothstep(uLCone[i].y,uLCone[i].x,cd);
}
}
float nl=max(dot(N,L),0.0);
nl*=mix(1.0,smoothstep(-0.05,0.15,dot(Ng,L)),uGeoGate);
if(nl<=0.0||att<=0.0)continue;
att*=shadowOf(i);if(att<=0.0)continue;
vec3 H=normalize(L+V);
float nh=max(dot(N,H),0.0),vh=max(dot(V,H),0.0);
vec3 spec=D_ggx(nh,a)*V_smith(nl,nv,a)*F_schlick(f0,vh);
spec=mix(spec,f0*pow(max(dot(Rv,L),0.0),phExp),phK);
col+=(diffC*uDiffGain*bareD+spec*uSpecGain*specK)*uLCol[i]*(nl*att)*mix(1.0,aoLight,uAoDirect);
}
vec3 R=reflect(-V,N);
vec3 Fenv=f0+(max(vec3(1.0-rough),f0)-f0)*pow(1.0-nv,5.0);
col+=diffC*bareD*uAmbient*uAmbGain*aoLight;
col+=studio(R,rough)*Fenv*uEnvGain*mix(1.0,uMetalEnv*mGain,metal)*aoLight;
col*=uExposure;
col=max(mix(vec3(dot(col,vec3(0.2126,0.7152,0.0722))),col,uSat),0.0);
col=pow(col,vec3(uContrast));
float mx=max(col.r,max(col.g,col.b));col=mix(col,vec3(mx),uBleach*smoothstep(1.0,uBleachTo,mx));
col=mix(col,col/(1.0+col)*(1.0+uToneShoulder),step(1e-4,uToneShoulder)*0.999);
if(uToneShoulder<0.0){float k=-uToneShoulder;col=mix(col,k+(1.0-k)*(1.0-exp(-(col-k)/(1.0-k))),step(vec3(k),col));}
frag=vec4(uTone[0].w>0.0?mapTone(col):l2s(col),1.0);
}`;

/* The depth-only pass a shadow map is drawn with, and the matrix a light sees the item through:
   the sun from far off with parallel rays, an orbit light from where it stands. Either frames
   the sphere (c, r) that holds the whole item. */
const SVS = `#version 300 es
layout(location=0)in vec3 aPos;uniform mat4 uLightVP;uniform mat3 uP2S;uniform vec3 uTrans;
void main(){gl_Position=uLightVP*vec4(uP2S*aPos+uTrans,1.);}`;
const SFS = `#version 300 es
precision highp float;void main(){}`;

/* ---------- Gloves: the game's textile compositor ----------
   A glove finish is a material of csgo_customglove, "multilayer textile compositing shader
   for gloves". The game does not light with it: it runs it over a 2048-pixel square once per
   output (colour, normal, metalness, occlusion, roughness) and hands the five textures to the
   glove model's own csgo_character material (gloves/paints/_shared_paint_generic.vcompmat).
   This is that pixel shader, transcribed from the compiled file's default variant
   (~/code/cs2-depot/extract/shaders/customglove_ps_0.txt), writing all the outputs in one pass:
     0  colour (sRGB-encoded, as the game's target is), occlusion in alpha
     1  tangent normal xy, roughness, metalness
     2  cloth: how much of the highlight is the cloth lobe
   What a texel is made of: the layer mask's rgb pick among four textiles (L4 / A4 below walk
   the same mix chain the shader does), its alpha picks one of eight tints, blurred over nine
   point taps; the surface map carries curvature, occlusion, a bleaching mask and paint
   durability; a pattern replaces one tint. Wear eats through where curvature x durability x
   grunge is high. The normal maps arrive already unpacked from the game's two-channel form
   (VRF does that on export), so they are read as plain xyz. */
const GLOVE_LAYER = { DetailBlackPoint: 0.047, DetailScale: 4, DetailRoughnessContrast: 0, DetailRoughnessBrightness: 1, DetailMetalness: 0, DetailCloth: 0,
  DetailNormalContrast: 1, DamageRoughnessContrast: 0, DamageRoughnessBrightness: 1, DamageSaturation: 0, DamageBrightness: 0, DamageMetalness: 0, DamageCloth: 0,
  DamageBleaching: 0, CurvaturePower: 1, CurvatureWearBoost: 0, DamageNormalEdgeWidth: 1, DamageEdgeRoughness: 0.8, DamageEdgeMetalness: 0, DetailGrunge: 0,
  GrungeMax: 1, GrungeRoughnessBrightness: 0.8, WearBleaching: 0.25, GrimeSaturation: 0, GrimeBrightness: 0 };
const GLOVE_TINT = [[0.15, 0.11, 0.08], [0.23, 0.16, 0.26], [0.16, 0.16, 0.28], [0.2, 0.3, 0.3], [0.09, 0.16, 0.1], [0.29, 0.26, 0.11], [0.32, 0.22, 0.12], [0.21, 0.12, 0.09]];
const GLOVE_VS = `#version 300 es
out vec2 vUV;
void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));vUV=p;gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`;

/* The newer glove finishes (2025 on) are composited by another build of the same shader file:
   tools/glove3_shader.py turns the game's own compiled program into WebGL (glove3.*.fs.txt),
   and tools/build_gloves3.py works out every uniform it reads. This is its vertex stage, by
   hand - it is ten lines: the layers' own tilings, and where the seed put the pattern, the
   damage and the grime. */
const GLOVE3_VS = `#version 300 es
precision highp float;
uniform vec4 uPX0,uPX1,uDX0,uDX1,uGX0,uGX1;uniform vec2 uS[4],uO[4],uPatN;uniform float uFlipX;
out vec4 input_0,input_1,input_2,input_3,input_4;out vec3 input_5;out vec4 input_6;
void main(){
vec2 uv=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2)),f=vec2(uv.x*uFlipX,uv.y);
input_0=uv.xyxy;
input_1=vec4(dot(f,uPX0.xy)+uPX0.w,dot(f,uPX1.xy)+uPX1.w,uPatN);
input_2=vec4(uv*uS[0]+uO[0],uv*uS[1]+uO[1]);input_3=vec4(uv*uS[2]+uO[2],uv*uS[3]+uO[3]);
input_4=vec4(dot(uv,uDX0.xy)+uDX0.w,dot(uv,uDX1.xy)+uDX1.w,dot(uv,uGX0.xy)+uGX0.w,dot(uv,uGX1.xy)+uGX1.w);
input_5=vec3(0.0,0.0,1.0);input_6=vec4(1.0,0.0,0.0,1.0);
gl_Position=vec4(uv*2.0-1.0,0.0,1.0);
}`;
const GLOVE3_MAPS = ['LayerId', 'TintId', 'ObjectProperties', 'Normal', 'Pattern', 'PatternProperties'];
const GLOVE3_LAYERS = ['Surface', 'SurfaceNormal', 'SurfaceProperties', 'Substrate', 'SubstrateNormal', 'SubstrateProperties', 'Damage', 'Grime'];
const GLOVE3_SRGB = ['Surface', 'Substrate', 'Grime', 'Pattern'];   /* colour: the game reads these through an sRGB format */

/* Fills the texels of a baked composite that no triangle covered from the covered ones around
   them, uStep texels away: run a few times with a growing step, each UV island grows a margin. */
const FILL_FS = `#version 300 es
precision highp float;
uniform sampler2D t0,t1;uniform float uStep;
layout(location=0)out vec4 o0;layout(location=1)out vec4 o1;
void main(){
ivec2 p=ivec2(gl_FragCoord.xy),sz=textureSize(t0,0);int st=int(uStep);
vec4 a=texelFetch(t0,p,0);
if(a.a>0.5){o0=a;o1=texelFetch(t1,p,0);return;}
vec4 sa=vec4(0.0),sb=vec4(0.0);float n=0.0;
for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
ivec2 q=p+ivec2(i,j)*st;q=(q%sz+sz)%sz;
vec4 x=texelFetch(t0,q,0);
if(x.a>0.5){sa+=x;sb+=texelFetch(t1,q,0);n+=1.0;}
}
if(n>0.0){o0=vec4(sa.rgb/n,1.0);o1=sb/n;}else{o0=vec4(0.0);o1=vec4(0.0);}
}`;
const GLOVE_FS = `#version 300 es
precision highp float;precision highp sampler2DArray;
in vec2 vUV;
layout(location=0)out vec4 o0;layout(location=1)out vec4 o1;layout(location=2)out vec4 o2;
uniform sampler2D tMask,tSurface,tNoise,tNormal,tPattern;
uniform sampler2DArray tDetail,tDetailN,tDamageN,tGrunge;
${Object.keys(GLOVE_LAYER).map(n=>'uniform vec4 u'+n+';').join(' ')}
uniform vec4 uDamageLo,uDamageHi;
uniform float uWear,uBlur,uFlip,uPatRoughB,uPatMetal,uThick,uDurability,uShadowPow,uPatDetail;
uniform int uPattern,uPatMode,uReplace;uniform ivec4 uPalIdx;
uniform vec3 uTint[8];
uniform vec4 uPatX0,uPatX1,uGrX0,uGrX1;uniform vec2 uPatR0,uPatR1,uGrR0,uGrR1;
const vec3 LUMW=vec3(0.2125,0.7154,0.0721);
const vec3 TEX_LV=vec3(0.045,1.3219,1.0),MET_LV=vec3(0.08,1.3219,0.92);
const float PX=0.0009765625;
const vec2 K4[4]=vec2[](vec2(-1.0),vec2(-1.0,1.0),vec2(1.0),vec2(1.0,-1.0));
const vec3 K9[9]=vec3[](vec3(0.0,0.0,0.3197279),vec3(-1.0,-1.0,0.0510204),vec3(-1.0,0.0,0.1190476),vec3(-1.0,1.0,0.0510204),vec3(0.0,-1.0,0.1190476),vec3(0.0,1.0,0.1190476),vec3(1.0,-1.0,0.0510204),vec3(1.0,0.0,0.1190476),vec3(1.0,1.0,0.0510204));
float sat(float x){return clamp(x,0.0,1.0);}vec3 sat(vec3 x){return clamp(x,0.0,1.0);}
float max3(vec3 v){return max(v.x,max(v.y,v.z));}
vec3 nz(vec3 v){return v*inversesqrt(max(dot(v,v),1e-20));}
vec3 s2l(vec3 c){return mix(c*0.0773993805,pow(c*0.9478673339+0.0521327034,vec3(2.4)),step(vec3(0.04045),c));}
vec3 l2s(vec3 c){c=clamp(c,0.0,1.0);return mix(c*12.92,1.055*pow(c,vec3(1.0/2.4))-0.055,step(vec3(0.0031308),c));}
float L4(vec4 v,vec3 m){return mix(mix(mix(v.x,v.y,m.x),v.z,m.y),v.w,m.z);}
vec4 A4(sampler2DArray t,vec2 uv,vec3 m){return mix(mix(mix(texture(t,vec3(uv,0.0)),texture(t,vec3(uv,1.0)),m.x),texture(t,vec3(uv,2.0)),m.y),texture(t,vec3(uv,3.0)),m.z);}
vec3 hueTo(vec3 src,vec3 hueOf,float lum,float amt){
if(amt>0.0){
vec3 q=nz(hueOf*dot(hueOf,LUMW))-vec3(0.577);
vec3 h=sat(nz(q)*2.0+vec3(1.0));vec3 hw=h*LUMW;
return mix(src,h*(lum/max(hw.x+hw.y+hw.z,1e-6)),sat(amt*pow(abs(dot(q,vec3(0.577))),0.2)));
}
return mix(src,vec3(dot(src,LUMW)),-amt);
}
void main(){
vec2 uv=vUV;
vec3 m=texture(tMask,uv).rgb;
float detMetal=L4(uDetailMetalness,m);
vec2 dmgLv=vec2(L4(uDamageLo,m),L4(uDamageHi,m));
float dmgSat=L4(uDamageSaturation,m),edgeW=L4(uDamageNormalEdgeWidth,m),detGrunge=L4(uDetailGrunge,m),grimeSat=L4(uGrimeSaturation,m);
vec2 puv0=vec2(uv.x*uFlip,uv.y);
vec4 sf=texture(tSurface,uv);
float curv=pow(sf.x,L4(uCurvaturePower,m));
vec2 duv=uv*L4(uDetailScale,m);
vec4 bp=uDetailBlackPoint;
vec4 d1=texture(tDetail,vec3(duv,0.0)),d2=texture(tDetail,vec3(duv,1.0)),d3=texture(tDetail,vec3(duv,2.0)),d4=texture(tDetail,vec3(duv,3.0));
d1.xy=bp.x+d1.xy*(1.0-bp.x);d2.xy=bp.y+d2.xy*(1.0-bp.y);d3.xy=bp.z+d3.xy*(1.0-bp.z);d4.xy=bp.w+d4.xy*(1.0-bp.w);
vec4 det=mix(mix(mix(d1,d2,m.x),d3,m.y),d4,m.z);
vec2 dd=bp.x+det.xy*(1.0-bp.x);
float detZ=det.z;
vec2 puv=vec2(dot(puv0,uPatX0.xy)+uPatX0.w,dot(puv0,uPatX1.xy)+uPatX1.w)+vec2(((dd.y*2.0-1.0)*PX)*uPatDetail);
float ia=1.0-det.w;
float detRough=sat((L4(uDetailRoughnessContrast,m)*((ia*ia)*0.85-0.35)+0.5)*L4(uDetailRoughnessBrightness,m));
float idx=1.0-dd.x;
vec2 guv=vec2(dot(uv,uGrX0.xy)+uGrX0.w,dot(uv,uGrX1.xy)+uGrX1.w);
vec4 gr=A4(tGrunge,guv,m);vec3 grc=gr.rgb;float grL=dot(grc,LUMW);
vec4 noise=texture(tNoise,uv*2.0);
vec3 nb=nz(texture(tNormal,uv).xyz*2.0-1.0);
vec3 nd=nz(A4(tDetailN,duv,m).xyz*2.0-1.0);
vec3 ng=nz(A4(tDamageN,duv,m).xyz*2.0-1.0);
float pw[8]=float[](0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0);
ivec2 ms=textureSize(tMask,0);
for(int i=0;i<9;i++){
vec2 q=uv+(K9[i].xy*PX)*uBlur;
float a=texelFetch(tMask,ivec2(mod(floor(q*vec2(ms)),vec2(ms))),0).a;
int b=int(floor(a*8.0));
for(int j=0;j<8;j++)if(j==b)pw[j]+=K9[i].z;
}
bool pat=uPattern!=0;
vec3 patCol=vec3(0.0),nDet=nd;float metalP=detMetal,durab=sf.w,detY=dd.y,patW=1.0,thick=1.0,shadow=1.0,roughP=detRough;
if(pat){
float sel=(uPatMode==1||uPatMode==3)?1.0:pw[uReplace];
vec4 pt=texture(tPattern,puv);
if(uPatMode<2){
float sum=pt.x+pt.y+pt.z;
if(uThick>0.0){
vec4 pb=texture(tPattern,puv,0.5+0.1*uThick);
shadow=pow(mix(1.0,(mix(pow(1.0-pb.x,uShadowPow),1.0,pt.x)*mix(pow(1.0-pb.y,uShadowPow),1.0,pt.y))*mix(pow(1.0-pb.z,uShadowPow),1.0,pt.z),sel),0.2);
}
float cov=(sat(sum)*sel)*sat(uThick-(detZ*pow(uWear,4.0)));
float covT=cov*min(1.0,uThick);
durab=sf.w-covT*uDurability;
detY=mix(dd.y,0.5,cov);
nDet=mix(nd,vec3(0.0,0.0,1.0),covT);
thick=sum*uThick;
patCol=mix(mix(mix(uTint[uPalIdx.x-1],uTint[uPalIdx.y-1],pt.x),uTint[uPalIdx.z-1],pt.y),uTint[uPalIdx.w-1],pt.z);
roughP=detRough*mix(1.0,uPatRoughB,covT);
}else patCol=pt.xyz;
metalP=mix(detMetal,uPatMetal,sel);
patW=sel;
}
vec3 base=vec3(0.0);for(int j=0;j<8;j++)base+=uTint[j]*pw[j];
vec3 baseL=s2l(base),patL=s2l(patCol);
float cw=curv*durab,cboost=L4(uCurvatureWearBoost,m)*curv;
float wmask=sat(cw*gr.w+cboost);
float dmg=smoothstep(dmgLv.x,dmgLv.y,wmask*uWear);
float nd1=1.0-dmg;
float dmg2=sat(dmg+(sat(smoothstep(dmgLv.x,dmgLv.y,wmask*(uWear*4.0)))*nd1)*detZ);
vec3 col=pat?mix(baseL,mix(patL,baseL,dmg2),patW):baseL;
float colL=dot(col,LUMW);
float a1=detY*curv,ax=dFdx(a1),ay=dFdy(a1);
float b1=dd.x*curv,bx=dFdx(b1),by=dFdy(b1);
float s3=sf.x+sf.y+sf.z,sx=dFdx(s3),sy=dFdy(s3);
vec3 colB=max(col,col*(1.0+curv*0.5));
float lvl=min(1.0,mix(detY,dd.x,dmg2)+((mix(((1.0-abs(ax))*(1.0-abs(ay)))*sat(abs(ax)+abs(ay)),((1.0-abs(bx))*(1.0-abs(by)))*sat(abs(bx)+abs(by)),dmg)*(1.0-sat(abs(sx))))*(1.0-sat(abs(sy)))));
vec3 cn=nz(max(colB,vec3(0.001)));
vec3 c1=sat(cn*min(lvl/dot(cn,LUMW),(3.0*lvl)*max3(colB)));
float bleach=mix(((uWear*sf.z)*L4(uWearBleaching,m))*mix(detZ,0.0,sat(thick-1.0)),L4(uDamageBleaching,m),dmg);
vec3 grime=hueTo(grc,grc*grL,grL,grimeSat);
vec3 c1g=(c1*grc)*2.0;
vec3 c2=mix(mix(c1,c1g,(detGrunge*(1.0+uWear*detGrunge))*nd1),(grime*(1.0+L4(uGrimeBrightness,m)))*lvl,bleach);
vec3 c3=mix(c2,hueTo(c2,col,dot(c2,LUMW),dmgSat)*(1.0+L4(uDamageBrightness,m)),dmg);
vec3 c4=mix(c3,grc*c3,(smoothstep(0.45,0.75,(1.0-((sf.x*sf.y)*sf.y))*uWear)*(1.0-(colL*0.5)))*L4(uGrungeMax,m));
float half4=dot(c4,LUMW)*0.5;
vec3 hA=vec3(0.6,1.0,0.0),hB=vec3(0.2,0.6,1.0);
if(c4.x>c4.y&&c4.x>c4.z){hA+=c4.zxy;hB+=c4.zyx;}
else if(c4.y>c4.x&&c4.y>c4.z){hA+=c4.zxy;hB+=c4.yzx;}
float amt=(pow(max(1.0-colL,0.0),3.5)*0.3)+((length(c4-vec3(half4))*0.15)+0.05);
float ao8=pow(sf.y,8.0);
vec3 c5=sat(mix(mix(hueTo(c4,hB,half4,amt),hueTo(c4,hA,half4,amt),sat(ao8*noise.x)),c4,sat(noise.z*(0.5+ao8*0.5))));
vec2 eacc=vec2(0.0);float esum=0.0;
for(int i=0;i<4;i++){
vec2 o=guv+((K4[i]*PX)*edgeW)*(1.0+thick);
float e=dmg-smoothstep(dmgLv.x,dmgLv.y,sat(A4(tGrunge,o,m).w*cw+cboost)*uWear);
eacc-=K4[i]*e;esum+=abs(e);
}
float edge=esum*0.25;vec2 eN=eacc*(edgeW*0.25);
vec2 pN=vec2(0.0);
if(pat&&uPatMode<2){
float st=(PX*uThick)*(1.0-edge);vec2 acc=vec2(0.0);
for(int i=0;i<4;i++){
vec4 p=texture(tPattern,puv+(K4[i]*st)*2.0);
acc-=(((K4[i]*(thick-((p.x+p.y+p.z)*uThick)))*(sat(nd1)*patW))*(1.0-min(min(p.x,p.z-min(p.x,p.y)),p.y-p.x)))*0.5;
}
pN=vec2(-dot(acc,uPatR0)*uFlip,dot(acc,uPatR1));
}
vec3 nMix=mix(nDet,ng,dmg);
vec2 nxy=nMix.xy*L4(uDetailNormalContrast,m);
vec3 nOut=nz(vec3(((nb.xy+nxy)-vec2(-dot(eN,uGrR0),dot(eN,uGrR1)))+pN,nb.z));
float metal=mix(mix(metalP,L4(uDamageMetalness,m),dmg),L4(uDamageEdgeMetalness,m),edge);
float cloth=mix(L4(uDetailCloth,m),L4(uDamageCloth,m),max(dmg2,edge))*(1.0-metal);
float rough=mix(mix(mix(min(1.0,roughP),(1.0-grL)+L4(uGrungeRoughnessBrightness,m),bleach),sat((L4(uDamageRoughnessContrast,m)*((idx*idx)*0.85-0.35)+0.5)*L4(uDamageRoughnessBrightness,m)),dmg),L4(uDamageEdgeRoughness,m),edge);
vec3 c5n=nz(max(vec3(0.0003),c5));
vec3 lv=mix(TEX_LV,MET_LV,metal);
float ao=((sf.y*pow(max(nMix.z,0.0),0.2))*(1.0-(esum*0.05)))*mix(shadow,1.0,dmg);
vec3 alb=mix(c5,(c5n*mix(min(lv.x,dot(mix(c1,c1g,detGrunge),LUMW)),lv.z,sat(pow(max3(c5),lv.y))))/max3(c5n),uWear);
o0=vec4(l2s(alb),sat(ao));
o1=vec4(nOut.xy*0.5+0.5,sat(rough),sat(metal));
o2=vec4(sat(cloth),0.0,0.0,1.0);
}`;
const SHADOW_SIZE = 2048;
function lightMatrix(l, c, r) {
  const dir = l.kind === 'dir', eye = dir ? sub(c, scale(norm(l.position), 2 * r)) : l.position, f = norm(sub(c, eye));
  const right = norm(cross(f, Math.abs(f[2]) > 0.95 ? [1, 0, 0] : [0, 0, 1])), up = cross(right, f);
  const view = new Float32Array([right[0], up[0], -f[0], 0, right[1], up[1], -f[1], 0, right[2], up[2], -f[2], 0, -dot(right, eye), -dot(up, eye), dot(f, eye), 1]);
  let proj;
  if (dir) { const n = r, fa = 3 * r; proj = new Float32Array([1 / r, 0, 0, 0, 0, 1 / r, 0, 0, 0, 0, -2 / (fa - n), 0, 0, 0, -(fa + n) / (fa - n), 1]); }
  else { const d = Math.hypot(...sub(c, eye)), t = r / Math.sqrt(Math.max(d * d - r * r, 1e-6)), n = Math.max(d - r, 0.5), fa = d + r; proj = new Float32Array([1 / t, 0, 0, 0, 0, 1 / t, 0, 0, 0, 0, (fa + n) / (n - fa), -1, 0, 0, 2 * fa * n / (n - fa), 0]); }
  return m4mul(proj, view);
}

/* The way the lights were set up in, for a viewer who has since turned `heading` degrees to the right and `pitch` up (the first-person
   view): the camera's own basis is where they look now, and the lights stay where they were. */
function faced(b, { heading = 0, pitch = 0 }) {
  if (!heading && !pitch) return b;
  const [h, p] = [heading, pitch].map(x => x * Math.PI / 180), mix = (u, x, v, y) => u.map((c, i) => c * x + v[i] * y);
  const level = mix(b.fwd, Math.cos(p), b.up, -Math.sin(p));
  return { right: mix(b.right, Math.cos(h), level, Math.sin(h)), up: mix(b.up, Math.cos(p), b.fwd, Math.sin(p)), fwd: mix(level, Math.cos(h), b.right, -Math.sin(h)) };
}
/* The showcase rig: three directional lights fixed to the CAMERA, so the weapon is lit the
   same way from any angle - a broad key from upper left, a weak fill from the right, and a
   cool light from behind that edges the outline. Each is [right, up, toward-camera]. */
function showRig(b, L) {
  const from = (x, y, z, col, gain) => {
    const d = norm([b.right[0] * x + b.up[0] * y - b.fwd[0] * z, b.right[1] * x + b.up[1] * y - b.fwd[1] * z, b.right[2] * x + b.up[2] * y - b.fwd[2] * z]);
    return { kind: 'dir', position: d.map(v => -v), color: col.map(c => c * gain) };
  };
  return [from(-0.55, 0.65, 0.55, [1.0, 0.98, 0.95], L.keyGain), from(0.8, -0.15, 0.6, [0.85, 0.92, 1.0], L.fillGain), from(0.25, 0.55, -0.8, [0.8, 0.9, 1.0], L.rimGain)];
}

/* ---------- geometry helpers ---------- */
/* Smooth normals for a mesh that ships none. Vertices are split along UV seams, so the
   accumulation is over everything at the same POSITION, gated by a crease angle. */
function computeNormals(pos, idx, creaseDeg = 55) {
  const nv = pos.length / 3, own = new Float32Array(nv * 3);
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < nv; i++) { cx += pos[i * 3]; cy += pos[i * 3 + 1]; cz += pos[i * 3 + 2]; }
  cx /= nv; cy /= nv; cz /= nv;
  let outward = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const e1 = [pos[b * 3] - ax, pos[b * 3 + 1] - ay, pos[b * 3 + 2] - az];
    const e2 = [pos[c * 3] - ax, pos[c * 3 + 1] - ay, pos[c * 3 + 2] - az];
    const n = cross(e1, e2);
    for (const v of [a, b, c]) { own[v * 3] += n[0]; own[v * 3 + 1] += n[1]; own[v * 3 + 2] += n[2]; }
    outward += n[0] * (ax - cx) + n[1] * (ay - cy) + n[2] * (az - cz);
  }
  const sign = outward < 0 ? -1 : 1;
  for (let i = 0; i < nv; i++) {
    const l = Math.hypot(own[i * 3], own[i * 3 + 1], own[i * 3 + 2]) || 1;
    own[i * 3] *= sign / l; own[i * 3 + 1] *= sign / l; own[i * 3 + 2] *= sign / l;
  }
  const groups = new Map(), q = 1 / 2e-5;
  for (let i = 0; i < nv; i++) {
    const key = Math.round(pos[i * 3] * q) + ',' + Math.round(pos[i * 3 + 1] * q) + ',' + Math.round(pos[i * 3 + 2] * q);
    const g = groups.get(key); if (g) g.push(i); else groups.set(key, [i]);
  }
  const out = new Float32Array(nv * 3), cc = Math.cos(creaseDeg * DEG);
  for (const g of groups.values()) {
    for (const v of g) {
      let x = 0, y = 0, z = 0;
      for (const u of g) {
        const d = own[u * 3] * own[v * 3] + own[u * 3 + 1] * own[v * 3 + 1] + own[u * 3 + 2] * own[v * 3 + 2];
        if (d >= cc) { x += own[u * 3]; y += own[u * 3 + 1]; z += own[u * 3 + 2]; }
      }
      const l = Math.hypot(x, y, z) || 1;
      out[v * 3] = x / l; out[v * 3 + 1] = y / l; out[v * 3 + 2] = z / l;
    }
  }
  return out;
}

async function inflate(bytes) {
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
}

/* packed -> Source. The pack records the 3x3 that takes its packed frame back to the
   model's own (glTF) frame; the exporter's glTF frame is (left, up, forward) in metres. */
function packedToSource(meta, variant) {
  const om = meta.obj ? meta.obj.mat : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  /* object (x,y,z) -> Source (z, x, y), in inches */
  let o2s = [0, 1 / INCH, 0, 0, 0, 1 / INCH, 1 / INCH, 0, 0];
  if (variant) o2s = m3mul(variant, o2s);
  return m3mul(o2s, om);
}

/* ---------- the renderer ---------- */
/* The seed Valve's own inventory icons are drawn with. Not the paint kit's `seed` key: over
   all 1,001 seeds, seed 0 is the best match to the Case Hardened icon on the AK-47, Five-SeveN,
   MAC-10 and Karambit (rank 1 each, 3 to 5 sigma clear), and the kit's seed 29 is unremarkable. */
const ICON_SEED = 0;
/* How the staging file's camera fields are read (stageView). Settled against the icons. */
const STAGE = { nudge: 1, nudgeSign: 1, roll: 1, fov: 'max' };
/* The wear Steam's picture of a finish is drawn at.
   The game ships three icons of every finish - light, medium and heavy - and draws them at
   0, 0.25 and 0.65: fixed amounts, whatever floats the finish can really have (measured
   against all three icons of 413 items; the pooled error has its minimum on exactly those).
   Steam shows the light one unless the finish cannot be that clean: of 1,987 pictures, the
   1,932 whose finish starts under 0.15 are the light icon and the 29 that start at 0.15-0.40
   are the medium one. No finish starts higher, so heavy from 0.45 is a guess.
   The wear the shader takes IS the item's float. wear_remap_min/max only bound the floats a
   finish is made with, and wear_default is not used for any of this - builds 1-9 drew the icon
   at wear_default and spread a float over the finish's own range, which wore a 0.07 Fade
   (0.00-0.08) nearly to the metal. */
const ICON_WEAR = { light: 0, medium: 0.25, heavy: 0.65 };
const iconLevel = k => k.wearRemap[0] >= 0.45 ? 'heavy' : k.wearRemap[0] >= 0.15 ? 'medium' : 'light';
const iconWear = k => ICON_WEAR[iconLevel(k)];
/* The look: what is left to fit once the shading AND the scene are the game's own.
   Paint is composited the way csgo_customweapon does it and lit the way csgo_weapon does (both
   transcribed from the game's compiled shaders, see FS), from CS2's own paint values
   (cs2paint.json), under the four lights the staging file gives each item (rig 'cs2',
   iconrig.json), inside the map those lights live in (scene, iconscene.json): its reflection
   cube, its ambient probe and its tone curve - a straight line, 1 / 1.648926, so exposure is
   that and contrast and sat are 1. ambGain and envGain are 1: the probe and the cube as they
   are. None of that is fitted, and each of those sits where the score is best: moved either
   way (exposure 0.55 or 0.66, envGain 0.8 or 1.2, contrast 1.05, the cube's normalisation off)
   every one scores worse.
   What IS fitted, on 78 gun and 60 knife icons over every paint style, is two numbers: how
   bright the sun and the two orbit lights are against the staging file's own brightness. The
   sun comes out at 2.4x and the orbit lights at 1.95x. (They were fitted under the older fitted
   camera. Under the staging file's own, build 9, they still hold: refitted on 181 icons the sun
   lands at 2.5x for a gain of 0.04 in 4.16, so both are left alone.) The files give a brightness per light,
   not how it becomes light on the item. The fill is left as written (1x): fitted freely it
   lands at 0.93 for no gain. Guns alone and knives alone fit the same numbers, and one look
   serves both.
   rigLinear: the file's light colours are picked on screen, so they are linearised.
   rigCentre: what the two orbit lights circle. 0 the item, 1 the camera's target (no
   different: they are inches apart), 2 the scene's origin (far worse).
   rigFalloff: the orbit lights fall off with the square of distance, as the game's barn light
   does. rigOrbitEV (brightness as stops) and rigOrbitSoft (a size for the orbit lights) were
   tested against the icons and both score worse.
   normalFlip: the sign of a normal map's green. The pack's maps are glTF's, whose green points
   up the image (toward smaller v), while the shader's bitangent runs down it - so -1. Until
   build 10 this was +1, which turned every bump inside out top to bottom: the AWP's lens, a
   flat disc domed by its normal map, was a saddle and caught its two highlights on the wrong
   sides. With +1 the maps scored no better than none at all (4.33 on 181 icons); -1 scores 4.19.
   Everything below the pbr line is the older fitted shading, used only where a finish has no
   CS2 material of its own to read and for gloves (LEGACY_LOOK), and by the showcase look. */
const DEFAULT_LOOK = {
  /* The lights' brightness. The staging file's orbit lights are light_barn entities whose
     brightness is in stops: the icon map's own two carry brightness 2.61328 beside
     brightness_legacy 6.11719, and 2^2.61328 = 6.11719 (rigOrbitEV). What is left is one scale
     per kind of light, fitted on 181 icons with shadows on: 2.918, against 3.151 for the best
     linear reading. Refitting after the wear fix moved none of them. */
  rig: 'cs2', rigOrbit: 0.795, rigSun: 2.73, rigFill: 1.0, rigPoint: 1, rigCentre: 0, lightGain: 1.0, lightsFollow: 0, keyGain: 1.7, fillGain: 0.5, rimGain: 1.1,
  exposure: 1 / 1.648926, diffGain: 1.0, ambient: [0.15, 0.15, 0.15], ambGain: 1.0, aoDirect: 0.3, envGain: 1.0,
  specGain: 1.0, specInt: 0.0, paintRough: 0.226, kitRough: 1.0,
  metalDiff: 0.057, metalEnv: 0.542, metalSpec: 1.315, metalBoost: 1.0, anoBoost: 1.0, anoGain: 1.0, metalMax: 1.0,
  cs2: 1, cs2Bright: 1, cs2Rough: 1, catchLight: 1, weaponCatch: 0,
  /* envCapA, envCapB, envRatio: the game's cap on how far the reflection is scaled up,
     max(roughness * A + B, 1), and a multiplier on the scale itself (see uEnvCap). The cap
     as it stands, 1 + 4.5 x roughness, is loose enough never to bind in the icon scene, and
     that is all that is known of it: with the scale held to 1 (envCapA 0), as it was until
     2026-12-14, a face turned up reflects too little. The game's pictures of stickers in the
     slab charm, which faces up, say so (tools/sticker_flat.py, slab=1): gold of Copenhagen
     2024 2.3 to 1.2, of Shanghai 2024 2.2 to 2.1, of the older sets 2.8 to 2.6, of Austin
     4.6 to 3.8, of Cologne 2026 7.2 to 5.9, of Singapore 2026 10.7 to 8.7; 237 weapon icons
     and the flat sticker pictures, all of faces turned sideways, do not move (2.38, 7.08).
     envRatio stays 1: the flat check's old fit, { envRatio: 4 }, was a fit to pictures that
     the slab's show to be out of date, and weapon icons of every age reject it. */
  pbr: 1, pearl: 1, kitUV: 1, kitPos: 1, irid: 1, iridOff: 0, iridSun: 1, glitter: 1, glitterView: 1.75, overlay: 1, ramp: 1, rampRoll: 1, allMasks: 1, halftone: 1, sprayBias: 1, metalBias: 2, envFlat: 1, specAA: 1, ambUp: 0, scene: 1, envNorm: 1, envCapA: 4.5, envCapB: 1, envRatio: 1, rigLinear: 1, rigFalloff: 1, rigOrbitEV: 1, rigOrbitSoft: 0, rigSunSoft: 0, rigFillSoft: 0, rigHead: 0, rigHeadSoft: 0,
  patGloss: 0.0, kitBoost: 0.0, phong: 0.0, patR0: 0.6, patR1: 0.2, sheen: 0.0, sheenMetal: 0.0, sheenFlat: 0.0, glossK: 5.0, sheenFloor: 0.0, paintGain: 1.0, levelRef: 0.05, levelAmt: 0.0, gloss0: 0.0, bleach: 0.0, bleachTo: 2.5,
  normalMap: 1, normalFlip: -1, sprayPow: 7,
  /* gloves: draw the game's composite (0: the first pack's flat palette); the side of the square it is baked at (the game's is 2048);
     what the hand that rolls with the item's second seed adds to the seed; the sign of the baked normal's green (the same turn the
     weapons' maps need, normalFlip: 24 gloves score 7.1 with +1 and 6.2 with -1); the cloth lobe on or off */
  charmRes: 1024,   /* the size of the texture a charm's colours are worked out over (charms.js: _kcBake); its pictures are 1024 or 512 across */
  bake: 2048,   /* the size of the texture a weapon's finish is composited over before it is lit, as the game does it (_bake); 0 composites per screen pixel */
  glove2: 1, gloveRes: 2048, glove3NrmY: 1, glove3Roll: 'all', gloveAltSeed: 0, gloveNormalFlip: -1, cloth: 1, gloveRoughPow: 1, gloveAoPow: 1, gloveNrmMul: 1, gloveOwnLights: 0, gloveAoDirect: 0, gloveWearExp: 1,
  /* Shadows from the sun and both orbit lights, as in the icon scene (castshadows 1; the fill
     has 0). shadowSoft is the blur's width in inches, shadowBias a step along the normal and
     shadowGap a depth below which nothing shades, both in inches. Pool of 181: off 4.19, on
     3.42 before any refit; a blur wider than 0.1 or a gap over 0.1 only loses. */
  shadows: 1, shadowSoft: 0.05, shadowBias: 0.05, shadowDepthBias: 0.0012, shadowGap: 0,
  bareDiff: 0.895, bareSpec: 1.032, bareRoughBias: 0.0,
  contrast: 1.0, sat: 1.0, toneShoulder: 0.0, geoGate: 1.0, flatNormals: 0.0,
};
/* build 6's fitted scene, which the older fitted shading was tuned under: no cube, a flat
   ambient, a fitted grade. Applied where that shading still draws (see DEFAULT_LOOK). */
const LEGACY_LOOK = { rigOrbitEV: 0, shadows: 0, normalFlip: 1, scene: 0, rigLinear: 0, rigFalloff: 0, rigOrbit: 0.82, rigSun: 1.875, rigFill: 0.54, exposure: 0.893, ambGain: 1.441, envGain: 0.587, contrast: 1.115, sat: 1.022 };
/* build 5's fitted shading, for A/B in dev.html: scorePool(OLD_LOOK) */
const OLD_LOOK = { rigOrbitEV: 0, shadows: 0, normalFlip: 1, pbr: 0, scene: 0, rigLinear: 0, rigFalloff: 0, rigOrbit: 1.149, rigSun: 2.031, rigFill: 0.529, exposure: 0.948, diffGain: 0.854, ambGain: 1.445, envGain: 0.0, specGain: 1.287, envFlat: 0, contrast: 1.043, sat: 0.925 };

/* Per weapon class, on top of DEFAULT_LOOK. Knives need nothing of their own: build 6 gave them
   a separate look and a measured gain per knife (metalfit.json) because it read ONE staging
   entry for all of them. The staging file has an entry per knife - its own camera, pose, and
   where its two orbit lights stand - and with those and the scene, the knife icons' broad
   glare is simply there (60 knife icons: 9.0 with build 6's look and table, 4.3 now).
   The staged pose mattered as much as the lights: nine knives had been placed by silhouette
   at the mirror-image roll about the blade, which outlines cannot tell apart and lighting can
   (iconfit.json now starts each knife from the staging file's own item angle).
   Gloves keep the older fitted shading: their paint is another shader (csgo_customglove). */
const CLASS_LOOK = {
  gun: {},
  knife: {},
  glove: {},      /* drawn from the game's compositor and lit like the rest; a glove finish without one falls back to LEGACY_LOOK in draw() */
};
/* Per paint style within a class, on top of the two above. Empty: with CS2's colours no kind of
   paint needs a correction of its own (see the note on DEFAULT_LOOK). */
const STYLE_LOOK = { gun: {}, knife: {}, glove: {} };
const matchLook = (cls, style) => Object.assign({}, DEFAULT_LOOK, CLASS_LOOK[cls], (STYLE_LOOK[cls] || {})[style === 10 ? 9 : style]);

/* The showcase look. Not Valve's icon: ours, lit to read the weapon's shape and the finish's
   pattern, the same for every class. SHOW_STYLE adjusts it for what matters in each kind of
   paint - see showLook(). */
const SHOW_LOOK = {
  rig: 'show', keyGain: 2.0, fillGain: 0.8, rimGain: 1.2, lightsFollow: 0, cs2: 1, catchLight: 0,
  /* the game's shading (pbr), under the showcase's three lights and a pictured studio to
     mirror (envFlat 0) - a blade needs something to reflect to read as metal */
  pbr: 1, envFlat: 0, weaponCatch: 0,
  exposure: 0.9, diffGain: 1.0, ambGain: 1.6, specGain: 1.0, envGain: 0.6, contrast: 1.05, sat: 1.1, toneShoulder: -0.75, geoGate: 1, flatNormals: 0, bleach: 0,
  /* toneShoulder -0.75: a knee at 0.75, so the middle of the range keeps its contrast and only what is brighter bends toward white.
     The earlier soft shoulder (0.5) bent everything and took wear and pattern down with the glare (2026-12-17: over 33 items and
     three poses, pattern 1.13x the icon's light -> 1.20x, wear 1.00x -> 1.07x, clipped pixels about 1% either way). */
  /* below: only read by the older fitted shading (a finish with no CS2 material, gloves) */
  aoDirect: 0.4, specInt: 0.5, paintRough: 0.45, kitRough: 0.35,
  metalDiff: 0.55, metalEnv: 1.0, metalSpec: 0.8, metalBoost: 1.0, anoBoost: 1.0, anoGain: 1.0, metalMax: 1.0,
  patGloss: 1, kitBoost: 1, sheen: 60, sheenMetal: 1.3, sheenFlat: 4, glossK: 8, sheenFloor: 0.015, phong: 0, levelAmt: 0, gloss0: 0,
  bareDiff: 1.0, bareSpec: 1.4, bareRoughBias: 0,
};
/* What each kind of paint needs shown. Under the game's shading a finish's sheen, its gloss
   contrast (Tiger Tooth's stripes, Doppler's smoke) and its metal are the paint's own, so
   little is left to say per kind:
   7 custom paint: artwork, so less glare over it
   8 patina: which colour sits where (blue against gold on Case Hardened) - a little more colour */
const SHOW_STYLE = {
  7: { specGain: 0.7 },
  8: { sat: 1.25 },
  /* gloves (their finishes carry style 99): two rounded hands, not a flat-sided gun. The weapon
     preset's broad ambient leaves them shapeless, so less of it, a stronger key and rim, and
     occlusion on the direct light to keep the creases. Chosen by eye on four gloves; with the knee (2026-12-17) a little more
     ambient and exposure brings pattern and wear back to the icon light's (0.90x / 0.88x -> 1.02x / 0.97x on six gloves). */
  99: { ambGain: 0.8, keyGain: 3.2, fillGain: 0.2, rimGain: 2.4, exposure: 0.95, contrast: 1.15, envGain: 1.0, aoDirect: 0.8 },
};
/* How far the showcase may lift or lower a paint's own exposure (see showcaseLook), and where
   its bright end should land, 0..255. Under the game's shading CS2's own colours are already
   near right, so the range is narrow: a metallic paint is nudged toward a common brightness,
   and a painted colour is only ever turned down, to stop a white from clipping - black paint
   must stay black. Metallic up to 2.2 (was 1.6, when a wider range turned a Doppler's dark smoke
   into a grey veil under the soft shoulder; with the knee it does not, and a dark metallic finish
   reaches its target: Doppler, Marble Fade, Case Hardened and gunsmith finishes show more pattern). */
const SHOW_GAIN = { metallic: { lo: 0.6, hi: 2.2, target: 206 }, painted: { lo: 0.7, hi: 1, target: 232 } };
const showLook = style => Object.assign({}, SHOW_LOOK, SHOW_STYLE[style === 10 ? 9 : style]);

/* Gloves sit in the staging file's frame like weapons, in the pose of their model's `icon_pose`
   animation - but all eight come out the same distance too far and too high. Fitted against
   their icons (outline overlap 0.44-0.51 -> 0.98): the camera 2.67 in nearer along its axis and
   the frame 1.64 in down, 0.06 in left. Why the game's differs is not in the files read so far. */
const GLOVE_STAGE = { dolly: 2.67, shift: [-0.06, -1.64] };

/* the builds of the program that light a weapon, its stickers or what hangs on it (see _link) */
const WETS = ['light', 'mixed', 'sticker'];

class SkinRenderer {
  constructor(canvas, packUrl, catalog, cams, fits, opts = {}) {
    this.canvas = canvas; this.packUrl = packUrl; this.catalog = catalog; this.cams = cams; this.fits = fits || {}; this.era = {};
    const gl = this.gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: !opts.handOver });   /* handOver: each frame is handed on as soon as it is drawn, so the canvas need not keep it */
    if (!gl) throw new Error('WebGL2 is not available');
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    /* split: draw with narrow builds of the program where they can (see _use); a page's choice, the bench keeps the one */
    this.split = !!opts.split; this._progs = {};
    if (!this.split) this._use('full');
    this.meshes = new Map(); this.textures = new Map(); this._blobs = new Map(); this.phong = {}; this.spray = {}; this.catch = {}; this.paint = {}; this.rig2 = {}; this._show = new Map();
    this.item = null;
    const one = rgba => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba)); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); return t; };
    this._white = one([255, 255, 255, 255]); this._flat = one([128, 128, 255, 255]);   /* for a part with no such map */
    this._solid = one;
    /* shadow maps: three layers of depth on unit 14, compared in hardware */
    const sp = this.sprog = gl.createProgram();
    gl.attachShader(sp, sh(gl.VERTEX_SHADER, SVS)); gl.attachShader(sp, sh(gl.FRAGMENT_SHADER, SFS)); gl.linkProgram(sp);
    if (!gl.getProgramParameter(sp, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(sp));
    this._su = { vp: gl.getUniformLocation(sp, 'uLightVP'), p2s: gl.getUniformLocation(sp, 'uP2S'), trans: gl.getUniformLocation(sp, 'uTrans') };
    const st = this._shadow = gl.createTexture(); gl.activeTexture(gl.TEXTURE14); gl.bindTexture(gl.TEXTURE_2D_ARRAY, st);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE, 3);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    this._sfbo = gl.createFramebuffer(); gl.activeTexture(gl.TEXTURE7);
  }
  static async create(canvas, packUrl, { camsUrl, fitsUrl, phongUrl, sprayUrl, metalUrl, paintUrl, rigUrl, sceneUrl, eraUrl, catalogName = 'catalog.json' } = {}) {
    const j = async u => { const r = await fetch(u); if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); };
    const opt = u => u ? j(u).catch(() => ({})) : {};
    const [catalog, cams, fits, phong, spray, metal, paint, rig2, era] = await Promise.all([j(packUrl + catalogName), j(camsUrl), opt(fitsUrl), opt(phongUrl), opt(sprayUrl), opt(metalUrl), opt(paintUrl), opt(rigUrl), opt(eraUrl)]);
    const R = new SkinRenderer(canvas, packUrl, catalog, cams, fits); R.phong = phong; R.spray = spray.weapons || {}; R.catch = metal.weapons || {}; R.paint = paint.kits || {}; R.rig2 = rig2; if (paint.bias) for (const w of Object.values(catalog.weapons)) for (const b of Object.values(w.bodies || {})) for (const p of b.parts) if (paint.bias[p.mat]) p.mb = paint.bias[p.mat]; R.era = era;
    /* a finish's second kit (tools/add_twins.py) paints as the first: it takes that kit's entries where it has none of its own */
    for (const [id, k] of Object.entries(catalog.kits)) if (k.twin) for (const t of [R.phong, R.paint]) if (t && t[k.twin] && !t[id]) t[id] = t[k.twin];
    if (sceneUrl) await R._scene(sceneUrl).catch(e => console.warn('icon scene', e));
    return R;
  }
  /* The icon scene (tools/iconscene.py): the reflection picture's layers into a float texture
     array. The PNG is opaque - colour over a power of two on top, the powers below. */
  async _scene(url) {
    const gl = this.gl, r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status);
    const sc = await r.json(), e = sc.env, n = e.width * e.height * e.layers;
    const ir = await fetch(new URL(e.file, new URL(url, location.href))); if (!ir.ok) throw new Error(e.file + ' ' + ir.status);
    const bmp = await createImageBitmap(await ir.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const cv = new OffscreenCanvas(bmp.width, bmp.height), cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bmp, 0, 0);
    const px = cx.getImageData(0, 0, bmp.width, bmp.height).data, f = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { const k = Math.pow(2, px[(n + i) * 4] - 128) / 255; f[i * 4] = px[i * 4] * k; f[i * 4 + 1] = px[i * 4 + 1] * k; f[i * 4 + 2] = px[i * 4 + 2] * k; f[i * 4 + 3] = 1; }
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA16F, e.width, e.height, e.layers, 0, gl.RGBA, gl.FLOAT, f);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE7);
    this.scene = sc; this._env = t;
  }
  U(n) { return this._u[n] !== undefined ? this._u[n] : (this._u[n] = this.gl.getUniformLocation(this.prog, n)); }
  /* The shading program, or a narrow build of it. The one program composites a finish and lights
     it, the CS:GO way or CS2's, a weapon or a glove, and a driver meeting it for the first time
     compiles all of that for every kind of target it is drawn into: about 0.8 s on the machine
     this was measured on, in which the graphics process draws nothing else - not the page either.
     A narrow build is the same source with its switches made constants, so what they rule out
     is never compiled:
       bake    only composites a weapon's finish into its texture
       light   only lights what was composited (every part of the weapon is painted)
       mixed   lights it, and composites the unpainted parts per pixel
       full    everything: gloves, the CS:GO shading, the bench's other views
     and those that light, once more with -wet after the name: the same, in the rain */
  _link(name) {
    const gl = this.gl, wet = name.endsWith('-wet'), kind = wet ? name.slice(0, -4) : name, def = (wet ? '#define SPEC_WET\n' : '') + { full: '', bake: '#define SPEC_CS2\n#define SPEC_BAKE 1\n', light: '#define SPEC_CS2\n#define SPEC_BAKE 2\n', mixed: '#define SPEC_CS2\n', glove: '#define SPEC_GLOVE\n#define SPEC_BAKE 0\n',
      sticker: '#define SPEC_CS2\n#define SPEC_BAKE 2\n#define SPEC_STICKER\n', liquid: '#define SPEC_CS2\n#define SPEC_BAKE 2\n#define SPEC_LIQUID\n' }[kind];
    const prog = gl.createProgram(), sh = [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]].map(([type, src]) => {
      const x = gl.createShader(type); gl.shaderSource(x, src.replace('#pragma EXTRA_BLOCK', kind === 'sticker' ? this._stkSrc : kind === 'liquid' ? this._lqSrc : '').replace('\n', '\n' + def)); gl.compileShader(x); gl.attachShader(prog, x); return x; });
    gl.linkProgram(prog);   /* neither asked how it went: with KHR_parallel_shader_compile that is what lets the driver work off the graphics thread */
    return { prog, sh, u: null };
  }
  _use(kind) {
    const gl = this.gl, wet = this._wet = this._rains && WETS.includes(kind), name = wet ? kind + '-wet' : kind, P = this._progs[name] || (this._progs[name] = this._link(name));
    if (!P.u) {
      if (!gl.getProgramParameter(P.prog, gl.LINK_STATUS)) throw new Error(kind + ': ' + (P.sh.map(x => gl.getShaderInfoLog(x)).join('') || gl.getProgramInfoLog(P.prog)));
      gl.useProgram(P.prog); P.u = {};
      ['tAo', 'tBase', 'tPat', 'tWear', 'tGrg', 'tMask', 'tExp', 'tNrm', 'tOcc', 'tKit', 'tEnv', 'tOv', 'tOvMask', 'tRamp'].forEach((n, i) => gl.uniform1i(gl.getUniformLocation(P.prog, n), i));
      gl.uniform1i(gl.getUniformLocation(P.prog, 'tShadow'), 14); gl.uniform1i(gl.getUniformLocation(P.prog, 'tGlit'), 15);
    }
    this.prog = P.prog; this._u = P.u; this.kind = kind;
  }
  /* Start these builds compiling (and see to `more`, programs already started) and come back when the driver has them, without waiting on it. */
  async warm(kinds, more = []) {
    const gl = this.gl, ext = gl.getExtension('KHR_parallel_shader_compile'), Ps = kinds.map(k => this._progs[k] || (this._progs[k] = this._link(k))).concat(more.map(prog => ({ prog })));
    if (ext) while (!Ps.every(P => P.u || gl.getProgramParameter(P.prog, ext.COMPLETION_STATUS_KHR))) await new Promise(r => setTimeout(r, 4));
  }
  /* A program started and not asked after, which is what lets the driver build it off the graphics thread (see _link). */
  _start(vs, fs) {
    const gl = this.gl, prog = gl.createProgram();
    prog._sh = [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].map(([type, src]) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x); gl.attachShader(prog, x); return x; });
    gl.linkProgram(prog); return prog;
  }
  _why(prog) { const gl = this.gl; return prog._sh.map(x => gl.getShaderInfoLog(x)).join('') || gl.getProgramInfoLog(prog) || 'a program did not link'; }
  /* A glove finish's compositor - the game's own, by its name and source, or ours for the older
     finishes - started compiling, and come back when the driver has it (see warm). */
  async warmGlove(fs, src) {
    const gl = this.gl, ext = gl.getExtension('KHR_parallel_shader_compile');
    let prog;
    if (fs) { if (this._g3 && this._g3[fs]) return; const pre = this._g3pre || (this._g3pre = {}); prog = pre[fs] || (pre[fs] = this._start(GLOVE3_VS, src)); }
    else { if (this._gready) return; prog = this._gprog || (this._gprog = this._start(GLOVE_VS, GLOVE_FS)); }
    if (ext) while (!gl.getProgramParameter(prog, ext.COMPLETION_STATUS_KHR)) await new Promise(r => setTimeout(r, 4));
  }
  /* Which build draws the current item (see _use). */
  _kind(it, look, mode) {
    if (this._over) return this._over === 'hands' ? 'glove' : this._over;   /* a pass over the frame before it: its stickers, a charm's liquid, or the hands that hold it (firstperson.js) */
    if (!this.split || it._wide) return 'full';
    if (it.glove) return (it.g2tex || it.g3) && look.glove2 !== 0 ? 'glove' : 'full';   /* a glove lit from the game's own composite: none of the weapon paint */
    if (!this.paint[it.kitId] || !(look.pbr ?? 1) || !(look.bake ?? 1)) return 'full';
    return this._baking ? 'bake' : it.parts.every(p => p.rec.paint) && !it._mixed ? 'light' : 'mixed';
  }
  /* What of a look the composite may depend on. The bench tries looks that change it, so there it is all of it. */
  _paintOf(look) { return look; }
  _bakeFresh(it, key) { const T = this._bt || []; return it._bk === key && it.parts.every((p, pi) => !T[pi] || !T[pi].live || T[pi].owner === it); }

  /* Remember what is on its way, for as long as it may still come: one that failed is asked for anew the next time. */
  _keep(map, key, pr) { map.set(key, pr); pr.catch(() => { if (map.get(key) === pr) map.delete(key); }); return pr; }

  /* One body of a weapon. A catalogue with `bodies` (build_pack2.py) stores positions in the
     model's own frame with real normals and a list of parts; the older single mesh has
     neither, so its normals are rebuilt from the triangles. */
  async _mesh(key, body, old) {
    const id = key + '|' + (body || '') + (old ? '|old' : '');
    if (this.meshes.has(id)) return this.meshes.get(id);
    const pr = (async () => {
      const gl = this.gl, w = this.catalog.weapons[key], meta = body ? (old ? Object.assign({}, w.bodies[body], w.bodies[body].old) : w.bodies[body]) : w.meta;
      const { pos, uv, nrm, obj, idx, wide } = await this._meshArrays(key, body, meta, old);
      const NT = meta.nt;
      const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
      const buf = (loc, data, n) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 0, 0); return b; };
      const bufs = [buf(0, pos, 3), buf(1, uv, 2), buf(2, nrm, 3)];
      if (obj) buf(3, obj, 3);
      const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      /* rest: a body with a second shape (meta.held.url, a glove on the hand) keeps its first to blend from (_shape) */
      return { vao, bufs, ib, count: NT * 3, meta, indexType: wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, indexSize: wide ? 4 : 2, pos, uv, idx, rest: meta.held && meta.held.url ? { p: pos, n: nrm } : null };
    })();
    return this._keep(this.meshes, id, pr);
  }
  /* A file of the pack, as bytes. The site's loader (site/siteloader.js) answers from a bundle instead. */
  async _bin(path) {
    const asJson = this.catalog.meshFormat === 'json', r = await fetch(this.packUrl + (asJson ? path.replace(/\.bin$/, '.json') : path));
    if (!r.ok) throw new Error(path + ' ' + r.status);
    return asJson ? Uint8Array.from(atob((await r.json()).z), c => c.charCodeAt(0)) : new Uint8Array(await r.arrayBuffer());
  }
  /* A body's vertices and triangles, out of the pack's own packing: 16-bit positions, UVs,
     normals and position-map values over their bounding boxes, then the indices, deflated. */
  async _meshArrays(key, body, meta, old) {
    const raw = await inflate(await this._bin(body ? meta.mesh : 'mesh/' + key + '.bin')), NV = meta.nv, NT = meta.nt;
    const u16 = new Uint16Array(raw, 0, NV * (body ? 11 : 5)), pq = u16.subarray(0, NV * 3), uq = u16.subarray(NV * 3, NV * 5);
    const wide = !!body && meta.idx === 32, at = NV * (body ? 22 : 10);
    const idx = wide ? new Uint32Array(raw.slice(at, at + NT * 12)) : new Uint16Array(raw.slice(at, at + NT * 6));
    const pos = new Float32Array(NV * 3), uv = new Float32Array(NV * 2);
    for (let i = 0; i < NV; i++) {
      for (let k = 0; k < 3; k++) pos[i * 3 + k] = meta.pmin[k] + (meta.pmax[k] - meta.pmin[k]) * pq[i * 3 + k] / 65535;
      for (let k = 0; k < 2; k++) uv[i * 2 + k] = meta.umin[k] + (meta.umax[k] - meta.umin[k]) * uq[i * 2 + k] / 65535;
    }
    let nrm, obj = null;
    if (body) {
      const nq = new Int16Array(raw, NV * 10, NV * 3); nrm = new Float32Array(NV * 3); for (let i = 0; i < NV * 3; i++) nrm[i] = nq[i] / 32767;
      const oq = u16.subarray(NV * 8, NV * 11); obj = new Float32Array(NV * 3);
      for (let i = 0; i < NV; i++) for (let k = 0; k < 3; k++) obj[i * 3 + k] = meta.omin[k] + (meta.omax[k] - meta.omin[k]) * oq[i * 3 + k] / 65535;
    } else nrm = computeNormals(pos, idx);
    return { pos, uv, nrm, obj, idx, wide };
  }
  /* A finish can bring its own position map for the pattern's projection (M4A1-S Solitude:
     tools/kit_posmap.py). It travels as that map's value at each vertex of the body, and is
     drawn as the same mesh with the one attribute swapped. */
  async _posArray(mesh, pm) {
    const oq = new Uint16Array(await inflate(await this._bin(pm.file))), NV = mesh.meta.nv, obj = new Float32Array(NV * 3);
    if (oq.length !== NV * 3) throw new Error('position map ' + pm.file + ' is not for this mesh');
    for (let i = 0; i < NV; i++) for (let k = 0; k < 3; k++) obj[i * 3 + k] = pm.omin[k] + (pm.omax[k] - pm.omin[k]) * oq[i * 3 + k] / 65535;
    return obj;
  }
  async _posVao(mesh, pm) {
    const id = 'pos|' + pm.file;
    if (this.meshes.has(id)) return this.meshes.get(id);
    const pr = (async () => {
      const gl = this.gl, obj = await this._posArray(mesh, pm);
      const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
      [3, 2, 3].forEach((n, loc) => { gl.bindBuffer(gl.ARRAY_BUFFER, mesh.bufs[loc]); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 0, 0); });
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, obj, gl.STATIC_DRAW); gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ib);
      gl.bindVertexArray(null);
      return vao;
    })();
    return this._keep(this.meshes, id, pr);
  }
  /* A texture's pixels. No premultiply, no colour management: half of these are data, not pictures.
     A name may point into a strip of square tiles stacked top to bottom, "file.png#index:size"
     (tools/build_data.py packs a glove's many small layers that way, to keep the file count down). */
  async _bitmap(name) {
    const O = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }, [file, cut] = name.split('#');
    let pr = this._blobs.get(file);
    if (!pr) {
      pr = fetch(this.packUrl + 'tex/' + file).then(r => { if (!r.ok) throw new Error('texture ' + file + ' ' + r.status); return r.blob(); });
      if (cut) this._blobs.set(file, pr);
    }
    const blob = await pr;
    if (!cut) return createImageBitmap(blob, O);
    const [i, S] = cut.split(':').map(Number);
    return createImageBitmap(blob, 0, i * S, S, S, O);
  }
  async _tex(name, { nearest = false, wrap = null, srgb = false } = {}) {
    const key = name + (nearest ? '|n' : '') + (srgb ? '|s' : '') + (wrap ? '|' + wrap.join('') : '');
    if (this.textures.has(key)) return this.textures.get(key);
    const pr = (async () => {
      const gl = this.gl;
      const bmp = await this._bitmap(name);
      const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      this._fill(t, name, bmp, srgb); bmp.close(); t._key = key;
      if (nearest) { gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); }
      else {
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        const ext = gl.getExtension('EXT_texture_filter_anisotropic'); if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      }
      const wm = w => w ? gl.CLAMP_TO_EDGE : gl.REPEAT;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wm(wrap && wrap[0])); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wm(wrap && wrap[1]));
      return t;
    })();
    return this._keep(this.textures, key, pr);
  }

  /* A picture's pixels into the texture bound for it. */
  _fill(t, name, bmp, srgb) { const gl = this.gl; gl.texImage2D(gl.TEXTURE_2D, 0, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp); }

  _fillLayer(t, bmp, i) { const gl = this.gl; gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, bmp.width, bmp.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, bmp); }

  /* Four same-sized images as the layers of one array texture: a glove's four textiles. */
  async _texArray(names, srgb = false) {
    const key = (srgb ? 'arrs|' : 'arr|') + names.join('|');
    if (this.textures.has(key)) return this.textures.get(key);
    const pr = (async () => {
      const gl = this.gl;
      const bmps = await Promise.all(names.map(n => this._bitmap(n)));
      const S = bmps[0].width;
      if (bmps.some(b => b.width !== S || b.height !== S)) throw new Error('array layers differ in size: ' + names.join(' '));
      const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(S)) + 1, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, S, S, bmps.length);
      bmps.forEach((b, i) => this._fillLayer(t, b, i)); bmps.forEach(b => b.close()); t._key = key;
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      return t;
    })();
    return this._keep(this.textures, key, pr);
  }

  /* Run the game's glove compositor for one hand (GLOVE_FS) into that hand's three textures,
     unless they already hold this finish at this seed and wear. Which hand a part is, and
     which of the item's two seeds it rolls its placement with, are attributes of the model's
     material (build_gloves.py): the left hand takes the finish's flip the other way round,
     so a pattern with lettering reads the right way on both. */
  /* the three textures one glove part's composite is written into: colour and occlusion; normal, roughness and metalness; cloth */
  _gloveTgt(pi, res) {
    const gl = this.gl;
    this._gb = this._gb || [];
    const tgt = this._gb[pi] || (this._gb[pi] = {});
    if (tgt.res !== res) {
      const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
      (tgt.tex || []).forEach(t => gl.deleteTexture(t));
      tgt.tex = [gl.RGBA8, gl.RGBA8, gl.R8].map(f => {
        const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(res)) + 1, f, res, res);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
        return t;
      });
      tgt.res = res; tgt.key = null;
    }
    return tgt;
  }
  /* A newer glove finish, composited by the game's own program (GLOVE3_VS). */
  _gloveBake3(it, pi, seed, wear, L) {
    const gl = this.gl, g = it.k.glove3, rec = it.parts[pi].rec, res = L.gloveRes;
    const key = ['g3', it.kitId, pi, seed, wear, res, L.gloveAltSeed, L.glove3NrmY, L.glove3Roll, JSON.stringify([L.glove3Set || 0, L.glove3Place || 0, L.glove3Flip ?? 0, L.glove3PatScale || 0])].join('|');
    const tgt = this._gloveTgt(pi, res);
    if (tgt.key === key) return tgt;
    this._g3 = this._g3 || {};
    let pg = this._g3[g.fs];
    if (!pg) {
      const prog = (this._g3pre && this._g3pre[g.fs]) || this._start(GLOVE3_VS, it.g3.src);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(this._why(prog));
      pg = this._g3[g.fs] = { prog, loc: {}, set: [] };
      /* every setting the program reads, with how to set it */
      for (let i = 0, n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS); i < n; i++) {
        const a = gl.getActiveUniform(prog, i), name = a.name.replace(/\[0\]$/, '');
        if (name.startsWith('_Globals_.')) pg.set.push({ name: name.slice(10), type: a.type, loc: gl.getUniformLocation(prog, a.name) });
      }
      gl.useProgram(prog);
      GLOVE3_MAPS.forEach((n, i) => gl.uniform1i(gl.getUniformLocation(prog, 'g_t' + n), i));
      GLOVE3_LAYERS.forEach((n, i) => gl.uniform1i(gl.getUniformLocation(prog, 'g_a' + n), GLOVE3_MAPS.length + i));
    }
    if (!this._gfbo) { this._gfbo = gl.createFramebuffer(); this._gvao = gl.createVertexArray(); this._gu = {}; }
    const G = n => pg.loc[n] ?? (pg.loc[n] = gl.getUniformLocation(pg.prog, n));
    gl.useProgram(pg.prog);
    const U3 = Object.assign({}, g.u, { g_fWearProgress: linearToSrgb(Math.min(Math.max(wear, 0), 1)) }, L.glove3Set);   /* the wear, as the shader's own expression passes it on */
    for (const s of pg.set) {
      const v = U3[s.name];
      if (v === undefined) continue;
      if (s.type === gl.FLOAT) gl.uniform1f(s.loc, v); else if (s.type === gl.INT || s.type === gl.BOOL) gl.uniform1i(s.loc, v);
      else if (s.type === gl.FLOAT_VEC2) gl.uniform2fv(s.loc, v); else if (s.type === gl.FLOAT_VEC3) gl.uniform3fv(s.loc, v.slice(0, 3));
      else if (s.type === gl.FLOAT_VEC4) gl.uniform4fv(s.loc, v); else if (s.type === gl.FLOAT_MAT4) gl.uniformMatrix4fv(s.loc, false, v);
    }
    /* The recipe's own roll instructions (build_gloves3.py roll_plan): each starts a fresh
       stream from one of the item's two seeds and rolls, in its own order and between the
       recipe's bounds, some of: each layer's offset, the pattern's turn and offset, the
       damage's, the grime's. Which run depends on the glove (the one whose material carries
       seed_offset rolls from the second seed); a value no instruction rolls keeps the
       recipe's own. Half the recipes roll the pattern first, half the layers. */
    const v = g.unrolled.slice(), V = g.vs, hand = rec.seedAlt ? 1 : 0;
    if (L.glove3Roll !== 'none') for (const ro of g.rolls) {
      if (ro.hand != null && ro.hand !== hand) continue;
      const r = new ValveRandom(ro.alt ? seed + L.gloveAltSeed : seed);
      for (const i of ro.seq) { if (i < 0) r.float(0, 1); else v[i] = q2(r.float(g.roll[i][0], g.roll[i][1])); }
    }
    if (L.glove3Place) for (const i in L.glove3Place) v[i] = L.glove3Place[i];   /* test only: place by hand */
    const flip = L.glove3Flip != null ? !!(Array.isArray(L.glove3Flip) ? L.glove3Flip[pi] : L.glove3Flip) : !!(rec.left ? V.flipLeft : V.flip);   /* the paint material's own flag, which the recipe overwrites for the glove marked `left` (glove3Flip, glove3PatScale: tests) */
    const pm = L.glove3PatScale || [1, 1];
    const xf = (deg, sx, sy, cx, cy, ox, oy) => {
      const a = deg * 3.14159 / 180, c = Math.cos(a), sn = Math.sin(a);
      return [[c * sx, -sn * sy, 0, cx + ox + sn * cy - c * cx], [sn * sx, c * sy, 0, cy + oy - (sn * cx + c * cy)]];
    };
    const px = xf(v[8], V.patScale[0] * pm[0], V.patScale[1] * pm[1], V.patCenter[0], V.patCenter[1], v[9], v[10]);
    const dx = xf(v[11], 1, 1, 0.5, 0.5, v[12], v[13]), gx = xf(v[14], 1, 1, 0.5, 0.5, v[15], v[16]);
    gl.uniform4fv(G('uPX0'), px[0]); gl.uniform4fv(G('uPX1'), px[1]); gl.uniform4fv(G('uDX0'), dx[0]); gl.uniform4fv(G('uDX1'), dx[1]);
    gl.uniform4fv(G('uGX0'), gx[0]); gl.uniform4fv(G('uGX1'), gx[1]);
    gl.uniform2fv(G('uS'), V.uvScale.flat()); gl.uniform2fv(G('uO'), v.slice(0, 8));
    gl.uniform2f(G('uPatN'), V.patDistortion * V.patScale[0], V.patDistortion * V.patScale[1]);
    gl.uniform1f(G('uFlipX'), flip ? -1 : 1); gl.uniform1f(G('uNrmY'), L.glove3NrmY);
    it.g3.tex.forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(i < GLOVE3_MAPS.length ? gl.TEXTURE_2D : gl.TEXTURE_2D_ARRAY, t); });
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._gfbo);
    tgt.tex.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
    gl.viewport(0, 0, res, res); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.bindVertexArray(this._gvao); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.enable(gl.DEPTH_TEST);
    for (let i = 0; i < it.g3.tex.length; i++) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(i < GLOVE3_MAPS.length ? gl.TEXTURE_2D : gl.TEXTURE_2D_ARRAY, null); }
    if (this._env) { gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._envNow || this._env); }   /* this program reads fourteen textures: give the scene's own back its unit */
    tgt.tex.forEach(t => { gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, t); gl.generateMipmap(gl.TEXTURE_2D); });
    tgt.key = key; tgt.placed = { layers: v.slice(0, 8), pattern: [v[9], v[10], v[8]], damage: [v[12], v[13], v[11]], grime: [v[15], v[16], v[14]], flip };
    return tgt;
  }
  _gloveBake(it, pi, seed, wear, L) {
    if (it.g3) return this._gloveBake3(it, pi, seed, wear, L);
    const gl = this.gl, k = it.k, g = k.glove2, P = g.p, rec = it.parts[pi].rec, res = L.gloveRes;
    const ov = L.glovePlace && (L.glovePlace[pi] || L.glovePlace.all);   /* test only: place the pattern by hand */
    const key = [it.kitId, pi, seed, wear, res, L.gloveAltSeed, L.gloveWearExp, ov ? JSON.stringify(ov) : ''].join('|');
    const tgt = this._gloveTgt(pi, res);
    if (tgt.key === key) return tgt;
    if (!this._gready) {
      const gp = this._gprog || (this._gprog = this._start(GLOVE_VS, GLOVE_FS));
      if (!gl.getProgramParameter(gp, gl.LINK_STATUS)) throw new Error(this._why(gp));
      this._gready = true; gl.useProgram(gp);
      ['tMask', 'tSurface', 'tNoise', 'tNormal', 'tPattern', 'tDetail', 'tDetailN', 'tDamageN', 'tGrunge'].forEach((n, i) => gl.uniform1i(gl.getUniformLocation(gp, n), i));
      this._gfbo = this._gfbo || gl.createFramebuffer(); this._gvao = this._gvao || gl.createVertexArray(); this._gu = {};
    }
    const gp = this._gprog, G = n => this._gu[n] ?? (this._gu[n] = gl.getUniformLocation(gp, n));
    gl.useProgram(gp);
    for (const n of Object.keys(GLOVE_LAYER)) gl.uniform4fv(G('u' + n), [1, 2, 3, 4].map(i => P['g_f' + n + i] ?? GLOVE_LAYER[n]));
    const dl = [1, 2, 3, 4].map(i => P['g_vDamageLevels' + i] || [0, 1]);
    gl.uniform4fv(G('uDamageLo'), dl.map(v => v[0])); gl.uniform4fv(G('uDamageHi'), dl.map(v => v[1]));
    gl.uniform3fv(G('uTint'), GLOVE_TINT.flatMap((d, i) => (P['g_vColorTint' + (i + 1)] || d).slice(0, 3)));
    const thick = P.g_fPaintThickness ?? 1, flip = ov && ov.flip != null ? !!ov.flip : rec.left ? !P.g_bFlipFixup : !!P.g_bFlipFixup;
    gl.uniform1f(G('uWear'), Math.pow(Math.min(Math.max(wear, 0), 1), L.gloveWearExp ? P.g_fWearExponent ?? 1 : 1));
    gl.uniform1f(G('uBlur'), P.g_fColorMaskBlur ?? 2); gl.uniform1f(G('uFlip'), flip ? -1 : 1);
    gl.uniform1f(G('uPatRoughB'), P.g_fPatternRoughnessBrightness ?? 1); gl.uniform1f(G('uPatMetal'), P.g_fPatternMetalness ?? 0);
    gl.uniform1f(G('uThick'), thick); gl.uniform1f(G('uDurability'), P.g_fPaintDurability ?? 0.5); gl.uniform1f(G('uShadowPow'), Math.max(0.01, thick * 0.15));
    gl.uniform1f(G('uPatDetail'), P.g_fPatternDetailInfluence ?? 0);
    gl.uniform1i(G('uPattern'), g.pattern ? 1 : 0); gl.uniform1i(G('uPatMode'), P.g_nPatternMode ?? 0); gl.uniform1i(G('uReplace'), Math.min(Math.max((P.g_nPatternReplaceIndex ?? 1) - 1, 0), 7));
    gl.uniform4iv(G('uPalIdx'), (P.g_vPatternPaletteIndices || [1, 2, 3, 4]).map(x => Math.min(Math.max(Math.round(x), 1), 8)));
    /* the recipe rolls, in this order, the pattern's offset and rotation over the finish's ranges and the grunge's over all of theirs */
    const r = new ValveRandom(rec.seedAlt ? seed + L.gloveAltSeed : seed);
    const B = g.roll;   /* the recipe's bounds, narrowed by the finish's own (build_gloves.py) */
    let pox = q2(r.float(B[0][0], B[0][1])), poy = q2(r.float(B[1][0], B[1][1])), prot = q2(r.float(B[2][0], B[2][1]));
    if (ov) { pox = ov.ox ?? pox; poy = ov.oy ?? poy; prot = ov.rot ?? prot; }
    const gox = q2(r.float(B[3][0], B[3][1])), goy = q2(r.float(B[4][0], B[4][1])), grot = q2(r.float(B[5][0], B[5][1]));
    const px = xformVec({ s: (ov && ov.scale) || (P.g_fPatternTexCoordScale ?? 2.5), tx: pox, ty: poy, r: flip ? -prot : prot });
    const gx = xformVec({ s: P.g_fGrungeTexCoordScale ?? 2.5, tx: gox, ty: goy, r: grot });
    const rot2 = (deg, a, b) => { const c = Math.cos(deg * DEG), sn = Math.sin(deg * DEG); gl.uniform2f(G(a), c, -sn); gl.uniform2f(G(b), sn, c); };
    gl.uniform4f(G('uPatX0'), px[0], px[1], 0, px[4]); gl.uniform4f(G('uPatX1'), px[2], px[3], 0, px[5]);
    gl.uniform4f(G('uGrX0'), gx[0], gx[1], 0, gx[4]); gl.uniform4f(G('uGrX1'), gx[2], gx[3], 0, gx[5]);
    rot2(flip ? prot : -prot, 'uPatR0', 'uPatR1'); rot2(-grot, 'uGrR0', 'uGrR1');
    it.g2tex.forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(i < 5 ? gl.TEXTURE_2D : gl.TEXTURE_2D_ARRAY, t); });
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._gfbo);
    tgt.tex.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
    gl.viewport(0, 0, res, res); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.bindVertexArray(this._gvao); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.enable(gl.DEPTH_TEST);
    for (let i = 5; i < 9; i++) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D_ARRAY, null); }
    tgt.tex.forEach(t => { gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, t); gl.generateMipmap(gl.TEXTURE_2D); });
    tgt.key = key; tgt.placed = { pattern: [pox, poy, prot], grunge: [gox, goy, grot], flip };
    return tgt;
  }

  /* The UV squares a part's triangles fall in: older models lay mirrored halves a whole
     square apart. null when it tiles further than a composite would be drawn for. */
  _tiles(mesh, rec) {
    const first = rec.first || 0, n = rec.count ?? mesh.count, key = first + ':' + n, memo = mesh.tiles || (mesh.tiles = {});
    if (key in memo) return memo[key];
    const { uv, idx } = mesh, set = new Set();
    for (let i = first; i < first + n; i += 3) {
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (let j = 0; j < 3; j++) { const q = idx[i + j] * 2; u0 = Math.min(u0, uv[q]); u1 = Math.max(u1, uv[q]); v0 = Math.min(v0, uv[q + 1]); v1 = Math.max(v1, uv[q + 1]); }
      for (let x = Math.floor(u0); x <= Math.floor(u1 - 1e-6); x++) for (let y = Math.floor(v0); y <= Math.floor(v1 - 1e-6); y++) set.add(x + ',' + y);
      if (set.size > 12) return (memo[key] = null);
    }
    return (memo[key] = [...set].map(t => t.split(',').map(Number)));
  }

  /* The game does not composite a finish per screen pixel. csgo_customweapon runs once over
     the material's texture, and csgo_weapon lights the result, shrunk to the screen. The order
     shows wherever the composite thresholds something fine: worn paint keeps the wear picture's
     specks and cracks, which filtering first would have smoothed away before the cut.
     Each painted part is drawn into a res x res pair of textures (colour; roughness, metalness,
     paint left, pearlescence mask) through its own UVs, the gaps between UV islands are filled
     outward from their edges so that shrinking does not pull in empty texels, and the mips are
     built. Returns, per part, the pair to light with, or null for a part drawn directly. */
  _bake(it, res, key, setPart, vao) {
    const gl = this.gl, U = n => this.U(n), mesh = it.mesh;
    const T = this._bt || (this._bt = []);
    if (this._bakeFresh(it, key)) return it.parts.map((p, pi) => T[pi] && T[pi].owner === it && T[pi].live ? T[pi].out : null);
    if (!this._bprog) {
      const sh = (type, src) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
      const bp = this._bprog = gl.createProgram();
      gl.attachShader(bp, sh(gl.VERTEX_SHADER, GLOVE_VS)); gl.attachShader(bp, sh(gl.FRAGMENT_SHADER, FILL_FS)); gl.linkProgram(bp);
      if (!gl.getProgramParameter(bp, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(bp));
      gl.useProgram(bp); gl.uniform1i(gl.getUniformLocation(bp, 't0'), 0); gl.uniform1i(gl.getUniformLocation(bp, 't1'), 1);
      this._bstep = gl.getUniformLocation(bp, 'uStep'); this._bfbo = gl.createFramebuffer(); this._bvao = gl.createVertexArray();
    }
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    const pair = levels => [gl.SRGB8_ALPHA8, gl.RGBA8].map(f => {
      const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, levels, f, res, res);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      return t;
    });
    /* the gaps are filled back and forth between a part's own pair and this one, which every part shares */
    if (!this._bs || this._bs.res !== res) { if (this._bs) this._bs.t.forEach(t => gl.deleteTexture(t)); this._bs = { res, t: pair(1) }; }
    const into = p => { p.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0)); gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]); };
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._bfbo); gl.viewport(0, 0, res, res); gl.disable(gl.DEPTH_TEST); gl.clearColor(0, 0, 0, 0);
    const out = it.parts.map((part, pi) => {
      const tiles = part.rec.paint ? this._tiles(mesh, part.rec) : null, tgt = T[pi] || (T[pi] = {});
      tgt.live = false; if (!tiles) return null;
      if (tgt.res !== res) { (tgt.out || []).forEach(t => gl.deleteTexture(t)); tgt.out = pair(Math.floor(Math.log2(res)) + 1); tgt.res = res; }
      gl.useProgram(this.prog); gl.bindVertexArray(vao); setPart(pi, part); gl.uniform1i(U('uBake'), 1);
      into(tgt.out); gl.clear(gl.COLOR_BUFFER_BIT);
      /* Where a weapon's two sides share texels, the half laid out the right way round is drawn
         last and so kept: a spray is projected from position, and the game's position map is that half's. */
      gl.enable(gl.CULL_FACE);
      for (const face of [gl.FRONT, gl.BACK]) { gl.cullFace(face);
        for (const t of tiles) { gl.uniform2f(U('uBakeTile'), t[0], t[1]); gl.drawElements(gl.TRIANGLES, part.rec.count ?? mesh.count, mesh.indexType, (part.rec.first || 0) * mesh.indexSize); } }
      gl.disable(gl.CULL_FACE); gl.cullFace(gl.BACK);
      gl.uniform1i(U('uBake'), 0);
      gl.useProgram(this._bprog); gl.bindVertexArray(this._bvao);
      let src = tgt.out, dst = this._bs.t;
      for (const step of [1, 1, 2, 4, 8, 16]) {   /* an even number, so it ends in the part's own pair */
        into(dst); src.forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
        gl.uniform1f(this._bstep, step); gl.drawArrays(gl.TRIANGLES, 0, 3); [src, dst] = [dst, src];
      }
      tgt.out.forEach(t => { gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, t); gl.generateMipmap(gl.TEXTURE_2D); });
      tgt.owner = it; tgt.live = true;
      return tgt.out;
    });
    gl.bindVertexArray(null); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.enable(gl.DEPTH_TEST);
    it._bk = key;
    return out;
  }

  /* Drop every cached texture the current item does not use. A batch that walks the whole
     pack would otherwise hold some 1,400 pattern textures on the GPU. */
  async trim() {
    const stk = this.item && this.item.stk, kc = this.item && this.item.kc, keep = new Set((this.item ? this.item.tex : []).concat(kc ? kc.flatMap(q => q.mats.flatMap(p => p.tex)) : [], this._st ? Object.values(this._st.tex) : [],   /* the StatTrak counter's are every item's */
      stk ? [stk.scratch, ...stk.masks, ...stk.list.flatMap(s => s.tex)] : []));   /* ... and its stickers' are this item's */
    for (const [key, pr] of [...this.textures]) { const t = await Promise.resolve(pr).catch(() => null);   /* a one-pixel texture (_px) is kept as itself, not as a promise */ if (!keep.has(t)) { if (t) this.gl.deleteTexture(t); this.textures.delete(key); } }
  }

  /* Which body the game draws a finish on: the legacy one for a kit flagged use_legacy_model,
     the remodelled one otherwise. Knives have one. */
  bodyFor(w, k) {
    if (!w.bodies) return null;
    if (this.forceBody && w.bodies[this.forceBody]) return this.forceBody;   /* dev: draw a finish on the other body */
    return k.legacy === false && w.bodies.hd ? 'hd' : (w.bodies.legacy ? 'legacy' : 'hd');
  }
  /* The same goes for the paint. A kit flagged use_legacy_model had its icons drawn before the
     remodelled bodies came, by an earlier csgo_customweapon than the one in the game files: on
     patina and gunsmith finishes that one left a worn metal's metalness alone, where today's
     dulls it. Six knife finishes show it directly - each is two kits with one material, the
     first flagged and the second (added later) not, and on one knife the two heavy-wear icons
     differ in just this way, the later one being what the shader files produce. That earlier
     shader is not in the files: this one difference is fitted against its icons. `today`
     draws every item as the game stands now, pose and paint, instead of as its icon was drawn. */
  drawnEarlier(k) { return !this.today && k.legacy !== false; }
  /* An icon is a picture the game drew once and kept. Most were drawn by the game as it stands
     today, and the staging file reproduces them. Some were drawn earlier and never redrawn: the
     Dual Berettas' older icons cross the pistols differently, the Shadow Daggers' sit a little
     to one side. iconera.json says, per weapon, what the earlier drawing differed by (`old`: a
     second mesh in the earlier pose, or a small move of the frame - both fitted against those
     icons, since the game no longer holds either) and which finishes' icons are current. */
  eraFor(weaponKey, body, kitId) {
    const e = this.era[weaponKey + '.' + body] || this.era[weaponKey];
    return e && !(e.current || []).includes(String(kitId)) ? e.old : null;
  }
  /* the game's compositing program for the newer gloves, with or without a tint map: fetched when first needed */
  _glove3Src(fs) {
    this._g3src = this._g3src || {};
    return this._g3src[fs] || (this._g3src[fs] = fetch(new URL('glove3.' + fs + '.fs.txt', import.meta.url)).then(r => { if (!r.ok) throw new Error('glove3 ' + fs + ' ' + r.status); return r.text(); }));
  }
  /* ---- The StatTrak counter (tools/stattrak.py). A gun wears a module with a lit six-digit
     display; a knife has the count scratched into its blade. The game hangs one of two shared
     models on the weapon's `stattrak` attachment; here that mount point comes with the body
     (meta.st: a 3x4 into the body's own frame) and the two models are one small mesh.
     draw({ stattrak }) is the count, or true for a StatTrak item whose count is not known. ---- */
  /* What every StatTrak item shares. src: { mesh: ArrayBuffer, layout: { nv, ni, parts }, materials, tex: names for _tex } */
  async setStatTrak(src) {
    if (this._st) return this._st;
    const { nv, ni, parts } = src.layout, m = src.mesh, at = nv * 33 + (nv & 1), T = src.tex, M = src.materials;
    const [color, rm, ao, lcd, knife, knifen] = await Promise.all([this._tex(T.color, { srgb: true }), this._tex(T.rm), this._tex(T.ao),
      this._tex(T.lcd, { srgb: true, wrap: [1, 1] }), this._tex(T.knife, { srgb: true, wrap: [1, 1] }), this._tex(T.knifen, { wrap: [1, 1] })]);
    const flat = v => this._solid([Math.round(v.rough * 255), Math.round(v.metal * 255), 0, 0]);   /* roughness, metalness, no paint on it */
    return this._st = { nv, parts, mat: M, pos: new Float32Array(m, 0, nv * 3), nrm: new Float32Array(m, nv * 12, nv * 3), uv: new Float32Array(m, nv * 24, nv * 2),
      dig: new Uint8Array(m, nv * 32, nv), idx: new Uint16Array(m, at, ni), tex: { color, rm, ao, lcd, knife, knifen, lcdRm: flat(M.lcd), knifeRm: flat(M.knife) } };
  }
  /* The counter moved onto the current item's mount point, as a mesh in the body's own frame: the
     weapon's placement, lights and shadows then hold for it as they stand. */
  _stFor(it) {
    const S = this._st, m = it.mesh.meta.st;
    if (!S || !m || it.glove) return null;
    if (it._st) return it._st;
    const gl = this.gl, n = S.nv, pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i += 3) for (let r = 0; r < 3; r++) {
      const a = m[r * 4], b = m[r * 4 + 1], c = m[r * 4 + 2];
      pos[i + r] = a * S.pos[i] + b * S.pos[i + 1] + c * S.pos[i + 2] + m[r * 4 + 3]; nrm[i + r] = a * S.nrm[i] + b * S.nrm[i + 1] + c * S.nrm[i + 2];
    }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const buf = (loc, data, k, how) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, how); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, k, gl.FLOAT, false, 0, 0); return b; };
    const uv = new Float32Array(S.uv), bufs = [buf(0, pos, 3, gl.STATIC_DRAW), buf(1, uv, 2, gl.DYNAMIC_DRAW), buf(2, nrm, 3, gl.STATIC_DRAW)];
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, S.idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return it._st = { vao, bufs, ib, uv, shown: -2 };
  }
  _stDrop(it) { const st = it && it._st, gl = this.gl; if (!st) return; gl.deleteVertexArray(st.vao); st.bufs.forEach(b => gl.deleteBuffer(b)); gl.deleteBuffer(st.ib); it._st = null; }
  /* The digits. Every display quad shows the first cell of a sixteen-cell strip; the game's
     vertex shader slides each along it by what it should show (csgo_weapon, F_STATTRAK): cell 0
     is the unlit digit, cells 1 to 10 are 0 to 9, and a zero ahead of the number stays unlit.
     The same rule, on the mesh's own UVs, when the count changes. n < 0: nothing lit. */
  _stDigits(st, n) {
    if (st.shown === n) return;
    const S = this._st, gl = this.gl, uv = st.uv; uv.set(S.uv);
    for (let i = 0; i < S.nv; i++) {
      const k = S.dig[i]; if (k > 5) continue;
      const q = n < 0 ? 0 : Math.floor(n / 10 ** (5 - k));
      uv[i * 2] += ((n >= 0 && (q || k === 5) ? 1 : 0) + q % 10) / 16;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, st.bufs[1]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, uv); st.shown = n;
  }
  /* Drawn after the weapon, by the build that just lit it, as finished materials: colour in one
     texture, roughness and metalness in another - what the weapon's own composite leaves (uBake 2).
     The display gives off its colour times its mask and brightness (materials.lcd.emit); a
     knife's digits are bare metal cut out by the strip's alpha and bumped by its normal map,
     laid a hair over the blade. */
  _stDraw(it, st, L) {
    const gl = this.gl, U = n => this.U(n), S = this._st, T = S.tex;
    gl.bindVertexArray(st.vao);
    gl.uniform1i(U('uBake'), 2); gl.uniform1f(U('uHasOcc'), 1); gl.uniform4f(U('uGlit'), 0, 0, 0, 0); gl.uniform3f(U('uIrid'), 0, 0, 0); gl.uniform1f(U('uPearl'), 0); gl.uniform1f(U('uMetalBias'), L.metalBias);
    const part = (name, col, rm, ao, nrm, bump, emit, cut) => {
      [[3, col], [4, rm], [8, ao], [7, nrm]].forEach(([u, t]) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, t); });
      gl.uniform1f(U('uNrmMap'), bump); gl.uniform2f(U('uSt'), emit, cut);
      gl.drawElements(gl.TRIANGLES, S.parts[name][1], gl.UNSIGNED_SHORT, S.parts[name][0] * 2);
    };
    if (it.w.cls === 'knife') {
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); gl.depthMask(false); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-2, -8);
      part('knife', T.knife, T.knifeRm, this._white, T.knifen, L.normalMap, 0, S.mat.knife.alphaRef);
      gl.disable(gl.BLEND); gl.depthMask(true); gl.disable(gl.POLYGON_OFFSET_FILL);
    } else {
      part('body', T.color, T.rm, T.ao, this._flat, 0, 0, 0);
      part('lcd', T.lcd, T.lcdRm, this._white, this._flat, 0, S.mat.lcd.emit, 0);
    }
    gl.uniform2f(U('uSt'), 0, 0); gl.bindVertexArray(null);
  }

  /* Load everything one (weapon, kit) needs. Resolves when it can be drawn. */
  /* again: the item that is on already, from other pictures (siteloader.js: sharpen). It stays itself, with all it wears. */
  async setItem(weaponKey, kitId, again) {
    const w = this.catalog.weapons[weaponKey], k = this.catalog.kits[kitId];
    if (!w) throw new Error('no weapon ' + weaponKey); if (!k) throw new Error('no kit ' + kitId);
    const glove = w.cls === 'glove', S = this.catalog.shared, body = this.bodyFor(w, k);
    const all = body ? w.bodies[body].parts : [{ first: 0, paint: true, uvscale: w.uvscale, length: w.length, tex: w.tex }];
    /* no finish at all (a vanilla knife, a stock gun: tools/bare.py): every part is the model's own material, as a scope or a lens always is */
    const recs = k.bare ? all.map(p => p.paint ? Object.assign({}, p, { paint: false, tex: Object.assign({}, p.tex, { ao: p.tex.occ, base: p.bare || p.tex.base }) }) : p) : all;
    const main = recs.findIndex(p => p.paint);
    const opts = [{}, {}, { wrap: k.patternWrap || null }, {}, {}, glove ? { nearest: true } : {}, {}, {}, {}, {} /* the game reads these three repeating, whatever the pattern does */, {}, {}, { wrap: [1, 1] }];
    /* an overlay on the pattern's placement or its own covers every painted part; one on the weapon's UVs is drawn for the main material */
    const cp = this.paint[kitId] || {}, ovAll = cp.ov && cp.ov.uv;
    const load = (names) => Promise.all(names.map((n, i) => n ? this._tex(n, opts[i]) : (i === 7 ? this._flat : this._white)));
    const era = body && !this.today ? this.eraFor(weaponKey, body, kitId) : null;
    const [mesh, ...texs] = await Promise.all([this._mesh(weaponKey, body, era && era.pose && w.bodies[body].old), ...recs.map((p, i) => {
      const T = p.tex || {}, own = i === main;   /* a bespoke kit's own AO and masks belong to the main material */
      if (glove) return load([k.ao || T.ao, k.ao || T.ao, k.pattern || k.masks || T.id, S.wear, S.grunge, k.masks || T.id, k.ao || T.ao, null]);
      if (!p.paint) return load([T.ao, T.base, S.wear, S.wear, S.grunge, null, T.exponent, T.normal]);
      /* Slots 8 and 9 are what CS2's shaders read besides: the finished material's occlusion
         (the finish's own, else the weapon's) and the finish's roughness / metalness /
         pearlescence mask. A finish's own normal map replaces the weapon's outright, and its
         own occlusion is for lighting - it is not a composite input. */
      /* Slots 10 to 12 are the overlay, its mask and the case-hardening ramp. A ramp finish
         without a pattern of its own reads the engine's default colour texture, taken as white. */
      return load([T.ao, T.base, k.pattern || (cp.ch ? null : S.wear) /* solid styles have none; never sampled */, k.wear || S.wear /* a recipe may name its own wear picture: every painted part wears by it */, S.grunge, (own && k.masks) || T.masks, T.exponent, (own && k.normal) || T.normal,
        (own && k.ao) || T.occ || null, (own && k.rmp) || null, ((own || ovAll) && k.ov) || null, (own && k.ovMask) || null, k.ramp || null]);
    })]);
    const parts = recs.map((rec, i) => ({ rec, tex: texs[i] }));
    /* CS2's own grunge image, for shading the CS2 way: not the CS:GO one, and with an alpha */
    const grunge2 = S.grunge2 && !glove ? await this._tex(k.grunge2 || S.grunge2) : null;   /* ... or the finish's own */
    /* a glove's composite reads nine textures: five maps and four four-layer arrays (one layer per textile) */
    const gt = glove && body && k.glove2 ? k.glove2.t : null;
    const g2tex = gt ? await Promise.all([this._tex(gt.LayerMask), this._tex(gt.Surface), this._tex(gt.Noise), this._tex(gt.Normal), this._tex(gt.Pattern),
      this._texArray(gt.Detail), this._texArray(gt.DetailNormal), this._texArray(gt.DamageNormal), this._texArray(gt.Grunge)]) : null;
    /* a newer glove finish reads six maps and eight four-layer arrays, through the game's own program for it */
    const g3k = glove && body && k.glove3 ? k.glove3 : null;
    const g3 = g3k ? { src: await this._glove3Src(g3k.fs), tex: await Promise.all([
      ...GLOVE3_MAPS.map(n => g3k.t[n] ? this._tex(g3k.t[n], { nearest: n === 'TintId', srgb: GLOVE3_SRGB.includes(n) }) : this._white),
      ...GLOVE3_LAYERS.map(n => this._texArray(g3k.t[n], GLOVE3_SRGB.includes(n)))]) } : null;
    /* the glitter facets, for the finishes that have any: unfiltered, as the game reads them */
    const glit = S.glitter && cp.glit && !glove ? await this._tex(S.glitter, { nearest: true }) : null;
    const pm = k.posmap && k.posmap[weaponKey], posVao = pm && pm.body === body && !(era && era.pose) ? await this._posVao(mesh, pm) : null;
    if (!again) { this._stDrop(this.item); this._kcDrop(this.item); if (this.item && this.item.nt) this._ntDrop(this.item); }   /* nametag.js */
    this.item = Object.assign(again || {}, { weaponKey, kitId, w, k, mesh, posVao, glove, body, era, parts, main, grunge2, g2tex, g3, glit, tex: texs.flat().concat(grunge2 || [], g2tex || [], g3 ? g3.tex : [], glit || []) });
    return this.item;
  }

  /* The rig for a weapon. Six of the newer knives carry an all-zero camera in items_game -
     the game poses those some other way - so they borrow the M9's, which every older knife
     shares to within a few degrees, and the fit absorbs the difference. */
  rig(weaponKey) {
    const cam = this.cams[weaponKey];
    const zero = c => c && c.angles.every(v => v === 0) && c.offset.every(v => v === 0);
    if (cam && !zero(cam)) return cam;
    const cls = this.catalog.weapons[weaponKey].cls;
    return Object.assign({}, this.cams[cls === 'knife' ? 'weapon_knife_m9_bayonet' : 'weapon_ak47'], { borrowed: true });
  }
  /* The icon camera, as the game computes it: look at the model's bounding sphere from
     `angles`, back off by radius/sin(fov/2), then apply the offset in the camera's frame.

     The rig - camera and lights - is exact. What items_game does not say is how the icon's
     display model sits in it: that model is not the mesh the pack carries, and it is posed
     differently. So each weapon has a fitted placement: a rotation `rot` about the box
     centre and a shift `dc`, in Source inches (see fit.js). */
  iconView(weaponKey, aspect, override) {
    const w = this.catalog.weapons[weaponKey];
    const b = w.bodies && (w.bodies[this.item && this.item.weaponKey === weaponKey ? this.item.body : 'legacy'] || w.bodies.legacy || w.bodies.hd);
    if (!(b && b.posed && this.rig2[weaponKey])) return this.fitView(weaponKey, aspect, override);
    const era = this.item && this.item.weaponKey === weaponKey ? this.item.era : null;
    return this.stageView(weaponKey, aspect, b, era || w.cls === 'glove' ? Object.assign({}, w.cls === 'glove' ? GLOVE_STAGE : null, era, override) : override);
  }
  /* The icon camera as CS2 stages it (items/inventory_image_data.vdata, read into
     iconrig.json). Nothing here is fitted. The model is already in its `inventory_icon` pose
     (tools/iconpose.py; build_pack2.py bakes it into the mesh), which is what centres a gun on
     its own origin, turns a knife over and crosses the Dual Berettas. It stands at the entry's
     item position, turned by its item angle. The camera looks at a target from an orbit: an
     angle and a distance. The entry gives two fields of view, one for the frame's height and
     one for its width; the frame shows at least both, so a long rifle is framed by its length
     and a pistol by its height. */
  stageView(weaponKey, aspect, body, o) {
    o = Object.assign({}, STAGE, o || {});
    const r = this.rig2[weaponKey], c = r.camera, cam = this.rig(weaponKey);
    const p2s = packedToSource(body);
    const it = o.itemTurn || [0, 0, 0];   /* degrees added to the staged item angle: a bench knob */
    const I = angleBasis(r.item.angle[0] + it[0], r.item.angle[1] + it[1], r.item.angle[2] + it[2]), Rm = [...I.fwd, ...I.left, ...I.up];
    /* packRot: degrees about the posed mesh's own x, y, z (y is a knife's length). A bench knob, like itemTurn:
       nothing sets either. They are for asking whether a pose is a degree or two out (the Gut Knife, build 13). */
    let p2r = p2s;
    if (o.packRot) { const [ax, ay, az] = o.packRot.map(d => d * DEG), cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay), cz = Math.cos(az), sz = Math.sin(az);
      p2r = m3mul(p2s, m3mul([cz, sz, 0, -sz, cz, 0, 0, 0, 1], m3mul([cy, 0, -sy, 0, 1, 0, sy, 0, cy], [1, 0, 0, 0, cx, sx, 0, -sx, cx]))); }
    const model = m3mul(Rm, p2r), trans = r.item.position.slice();
    const B = angleBasis(c.angle[0] + (o.dPitch || 0), c.angle[1] + (o.dYaw || 0), c.angle[2] * o.roll + (o.dRoll || 0)), right = scale(B.left, -1);
    const n3 = c.nudge || [0, 0, 0];
    const nudge = o.nudge === 1 ? n3 : o.nudge === 2 ? add(add(scale(B.fwd, n3[0]), scale(B.left, n3[1])), scale(B.up, n3[2]))
      : o.nudge === 3 ? add(add(scale(right, n3[0]), scale(B.up, n3[1])), scale(B.fwd, n3[2])) : o.nudge === 4 ? add(add(scale(right, n3[1]), scale(B.up, n3[2])), scale(B.fwd, n3[0])) : [0, 0, 0];
    /* shift, zoom and dRoll move the frame (inches across and up, a scale, degrees): how an older icon's staging differed (iconera.json) */
    const sh = o.shift || [0, 0];
    const target = add(add(c.target, scale(nudge, o.nudgeSign)), add(scale(right, sh[0]), scale(B.up, sh[1]))), eye = sub(target, scale(B.fwd, c.distance - (o.dolly || 0)));   /* dolly: inches nearer */
    const view = new Float32Array([right[0], B.up[0], -B.fwd[0], 0, right[1], B.up[1], -B.fwd[1], 0, right[2], B.up[2], -B.fwd[2], 0,
      -dot(right, eye), -dot(B.up, eye), dot(B.fwd, eye), 1]);
    const tv = Math.tan(c.fovV * DEG / 2), th = c.fovH ? Math.tan(c.fovH * DEG / 2) / aspect : tv;
    const ty = (o.fov === 'v' ? tv : o.fov === 'h' ? th : o.fov === 'min' ? Math.min(tv, th) : Math.max(tv, th)) * (o.zoom || 1), tx = ty * aspect, n = 1, f = 1000;
    const proj = new Float32Array([1 / tx, 0, 0, 0, 0, 1 / ty, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0]);
    return { viewProj: m4mul(proj, view), eye, model, trans, rm: Rm, center: target, lightCenter: trans, radius: c.distance * ty, dist: c.distance, ty, staged: true, cam, basis: { right, up: B.up, fwd: B.fwd } };
  }
  /* Before build 9 (gloves until build 11), and still for a body the pack has not posed: the
     CS:GO-era camera in items_game with a placement fitted against the silhouette. */
  fitView(weaponKey, aspect, override) {
    const w = this.catalog.weapons[weaponKey], cam = this.rig(weaponKey);
    /* A gun's two bodies share the model's frame but not always Valve's pose: the remodelled
       AWP, MAG-7 and Dual Berettas sit differently in their icons. So a body can have its own
       placement (`<weapon>.hd`), and falls back on the weapon's. Both turn about the centre of
       `box`, the first pack's mesh in Source inches. */
    const body = this.item && this.item.weaponKey === weaponKey ? this.item.body : null;
    const fit = Object.assign({}, (body && this.fits[weaponKey + '.' + body]) || this.fits[weaponKey] || {}, override || {});
    const meta = w.bodies ? (w.bodies.legacy || w.bodies.hd) : w.meta;
    const p2s = packedToSource(meta, fit.variant);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let c = 0; c < 8; c++) {
      const pick = (a, b) => [c & 1 ? b[0] : a[0], c & 2 ? b[1] : a[1], c & 4 ? b[2] : a[2]];
      const p = w.box ? (fit.variant ? m3mulv(fit.variant, pick(w.box[0], w.box[1])) : pick(w.box[0], w.box[1])) : m3mulv(p2s, pick(meta.pmin, meta.pmax));
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
    }
    const boxC = scale(add(lo, hi), 0.5), boxR = Math.hypot(...sub(hi, boxC));
    const rot = fit.rot || [0, 0, 0], Rm = eulerMatrix(rot[0], rot[1], rot[2]);
    /* x' = Rm (x - boxC) + boxC + dc */
    const model = m3mul(Rm, p2s), trans = add(sub(boxC, m3mulv(Rm, boxC)), fit.dc || [0, 0, 0]);
    const center = boxC, radius = Math.min(Math.max(fit.r || boxR, 6), 20);
    const angles = fit.angles || cam.angles, offset = fit.offset || cam.offset, fov = fit.fov || cam.fov;
    const B = angleBasis(angles[0], angles[1], angles[2]);
    const d = radius / Math.sin(fov * DEG / 2);
    const local = [offset[0] - d, offset[1], offset[2]];
    const eye = add(center, add(scale(B.fwd, local[0]), add(scale(B.left, local[1]), scale(B.up, local[2]))));
    const right = scale(B.left, -1);
    const view = new Float32Array([right[0], B.up[0], -B.fwd[0], 0, right[1], B.up[1], -B.fwd[1], 0, right[2], B.up[2], -B.fwd[2], 0,
      -dot(right, eye), -dot(B.up, eye), dot(B.fwd, eye), 1]);
    const tx = Math.tan(fov * DEG / 2), ty = tx / aspect, n = 1, f = 1000;
    const proj = new Float32Array([1 / tx, 0, 0, 0, 0, 1 / ty, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0]);
    return { viewProj: m4mul(proj, view), eye, model, trans, rm: Rm, center: add(boxC, fit.dc || [0, 0, 0]), radius, boxC, boxR, cam, basis: { right, up: B.up, fwd: B.fwd } };
  }
  /* CS2's own icon lights (items/inventory_image_data.vdata, read into iconrig.json): two
     lights that orbit the item at 100 inches, a sun and a fill, each with its own angle and
     brightness per weapon. They are given in that file's scene, whose camera is not the one
     this renderer places the model under - but both draw the same picture, so a direction is
     carried across in CAMERA space: taken against the file's camera, laid out against ours. */
  cs2Carry(weaponKey, iv, d) {
    const Bv = angleBasis(...this.rig2[weaponKey].camera.angle), b = iv.basis;
    return add(add(scale(b.right, -dot(d, Bv.left)), scale(b.up, dot(d, Bv.up))), scale(b.fwd, dot(d, Bv.fwd)));
  }
  cs2Lights(weaponKey, iv, L, own = false) {
    const r = this.rig2[weaponKey], carry = d => this.cs2Carry(weaponKey, iv, d);
    /* rigHead: a light the staging file does not list, shining along the camera's own line of
       sight - a test of whether something bright sits behind the camera in the icon scene */
    const head = L.rigHead > 0 ? [{ kind: 'dir', position: iv.basis.fwd, color: [L.rigHead, L.rigHead, L.rigHead], soft: L.rigHeadSoft }] : [];
    /* A glove whose own entry changes the lights: the older finishes' icons were drawn before it
       did, with the shared glove entry's (iconrig.py); the newer finishes' icons with its own
       (20 of them: colour difference 8.4 under the shared lights, 4.6 under their own).
       gloveOwnLights: 1 forces the entry's own, -1 the shared ones. */
    const ownLights = L.gloveOwnLights === 1 || (own && L.gloveOwnLights !== -1);
    return head.concat((!ownLights && r.baseLights || r.lights).map(l => {
      const orbit = l.orbit_distance != null; let f = carry(angleBasis(l.angle[0], l.angle[1], 0).fwd);
      /* test only: turn a light about the view's up and right axes (degrees) - T.all for every light, T.<name> for one */
      const T = L.rigTurn; if (T) for (const t of [T.all, T[l.name]]) if (t) {
        const rot = (v, ax, deg) => { const c = Math.cos(deg * DEG), sn = Math.sin(deg * DEG), d = dot(v, ax), x = [ax[1] * v[2] - ax[2] * v[1], ax[2] * v[0] - ax[0] * v[2], ax[0] * v[1] - ax[1] * v[0]]; return v.map((q, i) => q * c + x[i] * sn + ax[i] * d * (1 - c)); };
        f = rot(rot(f, iv.basis.up, t[0] || 0), iv.basis.right, t[1] || 0); }
      const gB = L.rigGain && L.rigGain[l.name] != null ? L.rigGain[l.name] : 1;
      const g = (orbit && L.rigOrbitEV ? Math.pow(2, l.brightness) : l.brightness) * (orbit ? L.rigOrbit : l.name === 'lightsun' ? L.rigSun : L.rigFill);
      /* the file's colours are picked on screen (the map's own lights give the same ones as 0-255) */
      const col = l.color.map(c => (L.rigLinear ? (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)) : c) * g * gB);
      const soft = orbit ? L.rigOrbitSoft : l.name === 'lightsun' ? L.rigSunSoft : L.rigFillSoft;
      const shadow = orbit || l.name === 'lightsun';   /* the map's own castshadows: both barn lights and the sun, not the fill */
      return orbit && L.rigPoint ? { kind: 'point', position: add(L.rigCentre === 1 ? iv.center : L.rigCentre === 2 ? [0, 0, 0] : iv.lightCenter || iv.center, scale(f, -l.orbit_distance)), color: col, soft, shadow, ref: L.rigFalloff ? l.orbit_distance * l.orbit_distance : 0 }
        : { kind: 'dir', position: f, color: col, soft, shadow, sun: l.name === 'lightsun' };
    }));
  }
  /* A free orbit about the same centre, keeping the icon's distance and lights. */
  orbitView(weaponKey, aspect, yaw, pitch, zoom) {
    const base = this.iconView(weaponKey, aspect);
    const cam = base.cam, B = angleBasis(pitch, yaw, 0);
    const d = base.staged ? base.dist * (zoom || 1) : base.radius / Math.sin(cam.fov * DEG / 2) * (zoom || 1) * 0.62;
    const eye = add(base.center, scale(B.fwd, -d));
    const right = scale(B.left, -1);
    const view = new Float32Array([right[0], B.up[0], -B.fwd[0], 0, right[1], B.up[1], -B.fwd[1], 0, right[2], B.up[2], -B.fwd[2], 0,
      -dot(right, eye), -dot(B.up, eye), dot(B.fwd, eye), 1]);
    const tx = base.staged ? base.ty * aspect : Math.tan(cam.fov * DEG / 2), ty = tx / aspect, n = 1, f = 1000;
    const proj = new Float32Array([1 / tx, 0, 0, 0, 0, 1 / ty, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0]);
    return Object.assign(base, { viewProj: m4mul(proj, view), eye, basis: { right, up: B.up, fwd: B.fwd } });
  }

  /* turn: [yaw, pitch, hold]. Yaw and pitch, in radians: the item turned where it stands, about
     the camera's up and right through the middle of its box; camera and lights stay as staged,
     so a highlight moves across it as it would in the hand. Not part of the paint: nothing is
     composited again. hold, 0 to 1: how far it is first turned from its icon's pose to the way
     the game holds it in first person - the body's `hand` (tools/inhand.py), a rotation from
     the mesh's frame to that of a camera at the eye. The item keeps the stage's lens and
     distance: it is the game's angle, not its wide first-person perspective.
     A pair the two hands hold apart, and a pair of gloves, have `held` instead: a rotation and a
     place for each half (g: r, t, and its box lo, hi), in that same camera's frame with the
     middle of the pair at the middle of the item's box. Each half goes its own way there - its
     turn about its own middle, its middle along a straight line - and the view comes back with
     `groups`, a placement per half (see draw). The hands are not the same distance from the eye,
     and the stage's camera is near enough for that to show, as it does in play: the nearer half
     is larger and further out. So where the held pair stands is settled against what this camera
     makes of it (g.pts: each held half's outermost points in the eye camera's frame): moved across the
     picture until what is seen is in the middle of the frame, and drawn smaller if it is wider
     or taller than the frame. */
  _turn(v, turn, mesh) {
    if (!(turn && (turn[0] || turn[1] || turn[2]) && v.basis && mesh.meta.pmin)) return v;
    const b = v.basis, axis = (a, t) => { const c = Math.cos(t), s = Math.sin(t), k = 1 - c, [x, y, z] = a; return [c + x * x * k, y * x * k + z * s, z * x * k - y * s, x * y * k - z * s, c + y * y * k, z * y * k + x * s, x * z * k + y * s, y * z * k - x * s, c + z * z * k]; };   /* columns, as m3mul reads them */
    const drag = m3mul(axis(b.right, turn[1]), axis(b.up, turn[0]));
    const mm = mesh.meta, u = turn[2] || 0, m = v.model, s = Math.cbrt(m[0] * (m[4] * m[8] - m[7] * m[5]) - m[3] * (m[1] * m[8] - m[7] * m[2]) + m[6] * (m[1] * m[5] - m[4] * m[2]));
    const cam = [...b.right, ...b.up, ...scale(b.fwd, -1)], back = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]].map(x => x / s);
    /* the whole turn from icon to hand, in the stage: the camera's axes x hand x the staged model undone; then that much of it, about its one axis */
    const part = hd => {
      const Q = m3mul(cam, m3mul(hd, back)), th = Math.acos(Math.max(-1, Math.min(1, (Q[0] + Q[4] + Q[8] - 1) / 2)));
      let a = [Q[5] - Q[7], Q[6] - Q[2], Q[1] - Q[3]], n = Math.hypot(...a);
      if (n < 1e-4 && th > 1) {   /* half a turn: the axis is in the diagonal */
        const d = [Q[0], Q[4], Q[8]], i = d.indexOf(Math.max(...d)), j = (i + 1) % 3, k = (i + 2) % 3, x = Math.sqrt(Math.max((d[i] + 1) / 2, 0));
        a = [0, 0, 0]; a[i] = x; a[j] = (Q[i * 3 + j] + Q[j * 3 + i]) / (4 * x); a[k] = (Q[i * 3 + k] + Q[k * 3 + i]) / (4 * x); n = Math.hypot(...a);
      }
      return n > 1e-6 ? axis(a.map(x => x / n), th * u) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    };
    const c = add(m3mulv(m, [0, 1, 2].map(i => (mm.pmin[i] + mm.pmax[i]) / 2)), v.trans), H = u ? mm.held : null;
    if (H) {
      const P = v.viewProj, key = P[0] + ' ' + P[5];
      let F = mesh._fit;
      if (!F || F.key !== key) {
        F = mesh._fit = { key, k: 1, at: c };
        for (let pass = 0; pass < 8; pass++) {   /* made smaller, the nearer half also stands further back: a few rounds settle it */
          const bb = [1e9, 1e9, -1e9, -1e9];
          for (const g of H.g) for (const pt of g.pts) {
            const p = add(F.at, scale(m3mulv(cam, pt), F.k * s)), w = Math.max(P[3] * p[0] + P[7] * p[1] + P[11] * p[2] + P[15], 1e-3);
            for (let i = 0; i < 2; i++) { const x = (P[i] * p[0] + P[4 + i] * p[1] + P[8 + i] * p[2] + P[12 + i]) / w; bb[i] = Math.min(bb[i], x); bb[i + 2] = Math.max(bb[i + 2], x); }
          }
          const w = Math.max(P[3] * F.at[0] + P[7] * F.at[1] + P[11] * F.at[2] + P[15], 1e-3);
          for (let i = 0; i < 2; i++) {   /* across and up: as far as puts the middle of what is seen on the frame's */
            const ax = [cam[i * 3], cam[i * 3 + 1], cam[i * 3 + 2]], per = (P[i] * ax[0] + P[4 + i] * ax[1] + P[8 + i] * ax[2]) / w;
            F.at = add(F.at, scale(ax, -(bb[i] + bb[i + 2]) / 2 / per));
          }
          F.k = Math.min(1, F.k * Math.min(1.8 / (bb[2] - bb[0]), 1.8 / (bb[3] - bb[1])));   /* nine tenths of the frame, each way, at most; never larger than life */
        }
      }
      const fit = F.k, k = 1 + (fit - 1) * u;
      v.groups = H.g.map(g => {
        const mid = [0, 1, 2].map(i => (g.lo[i] + g.hi[i]) / 2), from = add(m3mulv(m, mid), v.trans), to = add(F.at, scale(m3mulv(cam, add(m3mulv(g.r, mid), g.t)), fit * s));
        const R = m3mul(part(g.r), m).map(x => x * k), at = add(from, scale(sub(to, from), u));
        return { model: m3mul(drag, R), trans: add(c, m3mulv(drag, sub(sub(at, m3mulv(R, mid)), c))), lo: g.lo, hi: g.hi };
      });
      v.model = v.groups[0].model; v.trans = v.groups[0].trans;
      return v;
    }
    const Rt = u && mm.hand ? m3mul(drag, part(mm.hand)) : drag;
    v.trans = add(c, m3mulv(Rt, sub(v.trans, c))); v.model = m3mul(Rt, v.model);
    return v;
  }
  /* A glove on the hand has another shape than in its icon - fingers closed, the cuff turned
     with the wrist: a second set of positions and normals in the same frame (mesh.shape, which
     the site's loader fills from meta.held.url). u of the way from the one to the other; the two
     buffers are written again only when u changes. */
  _shape(mesh, u) {
    const S = mesh.shape, R = mesh.rest;
    if (!S || !R || S.at === u) return;
    const gl = this.gl, n = R.p.length, p = S.p || (S.p = new Float32Array(n)), nr = S.nr || (S.nr = new Float32Array(n));
    for (let i = 0; i < n; i++) { p[i] = R.p[i] + (S.q[i] - R.p[i]) * u; nr[i] = R.n[i] + (S.n[i] - R.n[i]) * u; }
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.bufs[0]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, p);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.bufs[2]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, nr);
    S.at = u;
  }
  /* Where the item's box lands in the icon's frame once it is turned: [left, bottom, right, top],
     the frame itself being -1 to 1 each way. What a canvas has to cover, past the frame, to
     hold the whole of the item as it stands (draw's `pad`). */
  span(aspect, turn) {
    const it = this.item, mm = it.mesh.meta, b = [1e9, 1e9, -1e9, -1e9];
    if (!mm.pmin) return [-1, -1, 1, 1];
    const v = this._turn(this.iconView(it.weaponKey, aspect), turn, it.mesh), P = v.viewProj;
    const at = [];
    for (const g of v.groups || [{ model: v.model, trans: v.trans, lo: mm.pmin, hi: mm.pmax }]) for (let q = 0; q < 8; q++) at.push(add(m3mulv(g.model, [q & 1 ? g.hi[0] : g.lo[0], q & 2 ? g.hi[1] : g.lo[1], q & 4 ? g.hi[2] : g.lo[2]]), g.trans));
    if (it.kc) { this._kcPlace(v); at.push(...this._kcCorners()); }
    for (const p of at) {
      const w = Math.max(P[3] * p[0] + P[7] * p[1] + P[11] * p[2] + P[15], 1e-3);
      for (let i = 0; i < 2; i++) { const x = (P[i] * p[0] + P[4 + i] * p[1] + P[8 + i] * p[2] + P[12 + i]) / w; b[i] = Math.min(b[i], x); b[i + 2] = Math.max(b[i + 2], x); }
    }
    return b;
  }

  /* ---- Stickers. CS2 has no sticker decal: csgo_weapon turns the weapon's own material into
     the sticker's wherever one lies, placed through the body's second UV set (the rule is in
     tools/stickers.py, the material in tools/sticker_shader.py). Here a sticker is one more
     pass over the finished weapon with the 'sticker' build: the same lighting, the game's own
     sticker block as the material, blended by the sticker's alpha. What that loses against
     the game is the blend of the two materials before lighting, which differs only along a
     sticker's soft edge.
       S.src: sticker.fs.txt. S.uv2: the body's second UV set per vertex. S.homes: the body's
       slots. S.masks: the body's sticker masks, S.pm: which of them each part reads. S.shared: { flags, scratch, glit }.
       S.list: [{ slot, wear, rot, x, y, kit }], kit a record of tools/stickers.py.
     Resolves to how many of them have a home on this body and a material on the site. ---- */
  async setStickers(S) {
    const it = this.item, gl = this.gl, mesh = it.mesh, T = n => this._tex(n), list = []; this._stkText(S.src);
    for (const s of S.list) {
      const home = S.homes.find(h => h.i === s.slot);
      if (home && s.kit) list.push(await this._stkLook(S.shared, s.kit, home, s));
    }
    if (!list.length) { it.stk = null; return 0; }
    /* the scratches are read by a worn sticker only */
    const [scratch, ...masks] = await Promise.all([S.list.some(s => s.wear > 0) ? T(S.shared.scratch) : this._px([0, 0, 0, 255]), ...S.masks.map(n => T(n))]);
    await this.warm(['sticker']);
    if (this.item !== it) return 0;
    if (!mesh.stkVao) {
      const vao = mesh.stkVao = gl.createVertexArray(); gl.bindVertexArray(vao);
      [3, 2, 3].forEach((n, loc) => { gl.bindBuffer(gl.ARRAY_BUFFER, mesh.bufs[loc]); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 0, 0); });
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, S.uv2, gl.STATIC_DRAW); gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ib); gl.bindVertexArray(null);
      if (S.gap) {   /* the game's `sticker_gaps` part: a surface over a gap in the body, seen only where a sticker lies across it */
        const vao = gl.createVertexArray(), vb = gl.createBuffer(), ib = gl.createBuffer(); gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, S.gap.rows, gl.STATIC_DRAW);
        [[0, 3, 0], [2, 3, 12], [4, 2, 24]].forEach(([loc, n, at]) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 32, at); });
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, S.gap.idx, gl.STATIC_DRAW); gl.bindVertexArray(null);
        mesh.stkGap = { vao, count: S.gap.idx.length };
      }
    }
    it.stk = { list, masks: S.pm.map(i => masks[i]), scratch };
    return list.length;
  }
  /* The game's sticker block, as sticker.fs.txt carries it: its first line says what it wants set. */
  _stkText(src) { if (!this._stkSrc) { const nl = src.indexOf('\n'); this._stkTypes = JSON.parse(src.slice(2, nl)).u; this._stkSrc = src.slice(nl + 1); } }
  /* What one sticker sets and reads, at the home { o, s, r } it is put to. */
  async _stkLook(shared, k, home, s) {
    const T = (n, o) => this._tex(n, o), glitter = shared.flags.indexOf('g_bGlitterSticker0'), u = {}; shared.flags.forEach((n, i) => { u[n] = k.f >> i & 1; });
    Object.assign(u, { g_vColorTintSticker0: k.tint || [1, 1, 1], g_flTintSaturateSticker0: k.sat || 0, g_flColorBoostSticker0: k.boost ?? 1, g_flSfxColorBoostSticker0: k.sfx ?? 1,
      g_flGlitterScaleSticker0: k.gs ?? 1, g_vWearBiasSticker0: k.wb || [1, 1], g_fWearScratchesSticker0: k.ws ?? 1, g_flSticker0Wear: Math.min(Math.max(s.wear || 0, 0), 1),
      /* an item's own offset is added to its home's (checked against real items: tools/stickers.py); its rotation, in degrees, is taken as added the same way, unchecked */
      g_vSticker0Offset: [home.o[0] + (s.x || 0), home.o[1] + (s.y || 0)], g_vSticker0Scale: [home.s, home.s], g_flSticker0Rotation: home.r + (s.rot || 0) / 360 });
    /* colour (its alpha is the sticker's shape, twelve times over), relief with roughness in alpha, the
       effects mask, the holographic spectrum (around in u, held in v), the glitter's facets (a glitter one's only) */
    return { u, tex: await Promise.all([T(k.c, { srgb: true, wrap: [1, 1] }), k.n ? T(k.n, { wrap: [1, 1] }) : this._px(k.nk || [127, 128, 255, 25]), k.x ? T(k.x, { wrap: [1, 1] }) : this._px(k.xk || [0, 0, 0, 255]),
      k.h ? T(k.h, { srgb: true, wrap: [0, 1] }) : this._px(k.hk || [0, 0, 0, 0]), k.g || k.f >> glitter & 1 ? T(k.g || shared.glit) : this._px([128, 128, 255, 255])]) };
  }
  _px(c) {
    const key = 'px|' + c.join(',');
    if (!this.textures.has(key)) {
      const gl = this.gl, t = gl.createTexture(); gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(c));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.textures.set(key, t);
    }
    return this.textures.get(key);
  }
  /* The sticker pass (draw calls it with everything a draw sets already set on the sticker build). */
  _stkDraw(it, v, setPart, drawPart, putLit) {
    const gl = this.gl, U = n => this.U(n), S = it.stk, P = v.viewProj, ty = this._stkTypes;
    /* the camera's forward and up, out of its matrix: the w row is forward; the y row is up, less what a padded frame adds of forward */
    const f = norm([P[3], P[7], P[11]]), y = [P[1], P[5], P[9]], up = norm(sub(y, scale(f, dot(y, f))));
    gl.uniform3fv(U('uCamF'), f); gl.uniform3fv(U('uCamU'), up);
    gl.uniform2f(U('uSt'), 0, 0); gl.uniform4f(U('uGlit'), 0, 0, 0, 0); gl.uniform3f(U('uIrid'), 0, 0, 0); gl.uniform1f(U('uPearl'), 0);
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); gl.depthMask(false); gl.depthFunc(gl.LEQUAL);
    const bind = (u, t) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, t); };
    const each = (go, list = S.list, scratch = S.scratch) => {
      gl.uniform1f(U('uNrmMap'), 1); bind(9, scratch);   /* tKit, and tOv below: see sticker_shader.py's SAMPLER for which stands in for what */
      for (const s of list) {
        [1, 2, 5, 6, 15].forEach((u, i) => bind(u, s.tex[i]));
        for (const n in s.u) {
          const x = s.u[n], at = U('S_' + n);
          if (ty[n] === 'int') gl.uniform1i(at, x); else if (ty[n] === 'float') gl.uniform1f(at, x); else if (ty[n] === 'vec2') gl.uniform2fv(at, x); else if (ty[n] === 'vec3') gl.uniform3fv(at, x);
        }
        go();
      }
    };
    if (S) { gl.bindVertexArray(it.mesh.stkVao); for (const [pi, part] of it.parts.entries()) { setPart(pi, part); bind(11, S.masks[pi] || S.masks[0]); each(() => drawPart(part.rec, putLit)); } }
    const gap = S && it.mesh.stkGap;
    if (gap) {   /* its material in the game is all defaults: a sticker anywhere, flat, unshaded. It has no first UV set to speak of. */
      setPart(0, it.parts[0]); gl.bindVertexArray(gap.vao); gl.vertexAttrib2f(1, 0.5, 0.5);
      /* all three in hand before any is bound: making one binds it to unit 7 (_px), and the white one, made last, was left there as the
         part's normal map - a surface leaning 55 degrees - on the first frame after every clean-up */
      const px = [[255, 128, 0, 255], [128, 128, 255, 255], [255, 255, 255, 255]].map(c => this._px(c));
      bind(11, px[0]); bind(7, px[1]); bind(8, px[2]); gl.uniform1f(U('uHasOcc'), 1);
      each(() => gl.drawElements(gl.TRIANGLES, gap.count, gl.UNSIGNED_SHORT, 0));
    }
    if (it.kc) this._kcSeal(putLit, bind, each);
    gl.bindVertexArray(null); gl.disable(gl.BLEND); gl.depthMask(true); gl.depthFunc(gl.LESS);
    return true;
  }

  /* One material's triangles, under the placement already set, or for a pair each half's under its own (v.groups). */
  _part(mesh, halves, rec, put) {
    const gl = this.gl, f = rec.first || 0, n = rec.count ?? mesh.count;
    if (!halves) return gl.drawElements(gl.TRIANGLES, n, mesh.indexType, f * mesh.indexSize);
    const cut = Math.min(rec.cut ?? n, n);
    [[f, cut], [f + cut, n - cut]].forEach(([at, k], g) => { if (k) { put(halves[g]); gl.drawElements(gl.TRIANGLES, k, mesh.indexType, at * mesh.indexSize); } });
  }
  /* The whole item, as depth alone, through the matrix already set (_su.vp): what a shadow of it
     is made from. st: its StatTrak module, and charms: whether its charms, are there to cast one. */
  _cast(v, st, charms) {
    const gl = this.gl, it = this.item, mesh = it.mesh, put = g => { gl.uniformMatrix3fv(this._su.p2s, false, g.model); gl.uniform3fv(this._su.trans, g.trans); };
    put(v); gl.bindVertexArray(mesh.vao);
    for (const part of it.parts) this._part(mesh, v.groups, part.rec, put);
    if (st && it.w.cls !== 'knife') { const b = this._st.parts.body; if (v.groups) put(v.groups[mesh.meta.held.st || 0]); gl.bindVertexArray(st.vao); gl.drawElements(gl.TRIANGLES, b[1], gl.UNSIGNED_SHORT, b[0] * 2); }
    if (it.kc && charms) this._kcCast(put);
    if (v.hands) v.hands(put);
  }
  draw(o = {}) {
    const { seed = 0, wear = 0, view = { mode: 'icon' }, look = {}, mode = 0, fit = null, spray = null, turn = null, pad = null, stattrak = null, shade = null } = o;
    const it = this.item; if (!it) return false;
    if (view.mode === 'fp') { if (!this._fp || !this._fp.on) return !!this._fpDraw && this._fpDraw(o); } else if (this._fp) this._fpRest();   /* firstperson.js */
    /* a StatTrak item's counter: the count, or true where it is not known (nothing lit) */
    const st = stattrak != null && stattrak !== false && mode === 0 ? this._stFor(it) : null;
    const gl = this.gl, U = n => this.U(n), { w, k, mesh } = it;
    this._rains = look.rig === 'map' && mode === 0 && this._ms && this._ms.rain && this._drops;
    this._use(this._kind(it, look, mode)); if (this._wet) gl.uniform3f(U('uRain'), this.rainTime || 0, ...this._ms.rain);
    const narrow = this.kind !== 'full';
    const W = this.canvas.width, H = this.canvas.height;
    /* pad: [x, y, dx, dy]. The icon's own frame is only part of the canvas - x of its width and y
       of its height, its middle dx and dy off the canvas's (in half-canvases, right and up) -
       and the rest is room round it, for an item turned out of that frame (see span). The frame
       is drawn exactly as it would be drawn alone. */
    const aspect = pad ? (W * pad[0]) / (H * pad[1]) : W / H; this._zoom = pad ? pad[1] : 1;
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0); gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
    if (!this._over) gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);   /* a pass over a frame draws on what it follows */
    gl.useProgram(this.prog);
    const v = view.mode === 'fp' ? this._fpView(aspect, view) : view.mode === 'orbit' ? this.orbitView(it.weaponKey, aspect, view.yaw, view.pitch, view.zoom) : this.iconView(it.weaponKey, aspect, fit);
    this.lastView = v;
    this._turn(v, turn, mesh);
    this._kcPlace(v);
    this._shape(mesh, turn && mesh.meta.held ? turn[2] || 0 : 0);
    /* A pair held apart is two placements (v.groups). Each part's triangles come the right
       hand's first (rec.cut indices of them, build_site.py), so a part is two draws, each under
       its half's placement; anything else is one, under the placement already set. */
    const halves = v.groups, drawPart = (rec, put) => this._part(mesh, halves, rec, put);
    const putLit = g => { gl.uniformMatrix3fv(U('uP2S'), false, g.model); gl.uniform3fv(U('uTrans'), g.trans); };
    const stHalf = halves ? halves[mesh.meta.held.st || 0] : null;   /* the half the StatTrak counter rides on */
    if (pad) { const P = v.viewProj = v.viewProj.slice(), [sx, sy, ox = 0, oy = 0] = pad; for (let c = 0; c < 16; c += 4) { P[c] = P[c] * sx + P[c + 3] * ox; P[c + 1] = P[c + 1] * sy + P[c + 3] * oy; } }
    gl.uniformMatrix4fv(U('uViewProj'), false, v.viewProj);
    gl.uniformMatrix3fv(U('uP2S'), false, v.model); gl.uniform3fv(U('uTrans'), v.trans);
    gl.uniform3f(U('uP2SScale'), INCH, INCH, INCH);
    gl.uniform3fv(U('uEye'), v.eye);
    /* The spray styles project through the game's position map. A body's mesh carries that
       map's own value at every vertex (build_pack2.py); the first pack's single mesh has only
       its bounding box, and a per-weapon correction fitted to the icons. */
    const om = mesh.meta.obj;
    gl.uniformMatrix3fv(U('uObjMat'), false, om ? om.mat : [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    gl.uniform3fv(U('uObjMin'), om ? om.min : [0, 0, 0]); gl.uniform1f(U('uObjSpan'), om ? om.span : 1 / SPRAY_UNIT);
    gl.uniform1f(U('uUseObj'), it.body ? 1 : 0);

    gl.uniform1f(U('uWearAmt'), Math.min(Math.max(wear, 0), 1));   /* the float itself: see iconWear */
    gl.uniform1i(U('uStyle'), k.style);
    gl.uniform2fv(U('uSprayBlend'), k.sprayBlend || (it.body ? [1, 1] : [7, 7]));
    const frame = spray || it.body ? IDENT_FRAME : sprayFrame(this.spray[it.weaponKey]);
    gl.uniformMatrix3fv(U('uSprayA'), false, frame.a); gl.uniform3fv(U('uSprayO'), frame.o);
    /* Each paintable material has its own UV scale and length, so the pattern, wear and grunge
       placements are per part. Spray and airbrushed kits go through the same placement chain as
       the rest, at the seed's own rotation and offset; only the size rule differs (weapon length
       over a yard). */
    const cpk = this.paint[it.kitId] || {};
    const kr = cpk.roll ? Object.assign({}, k, cpk.roll) : k;   /* the recipe's own bounds for the seed's offset and turn, where it has them (tools/cs2paint.py) */
    const placePart = P => {
      const vis = visualsForSeed(seed, kr, P.uvscale ?? 1, cpk.ov, cpk.ch);
      if (fit && fit.pat) Object.assign(vis.pattern, fit.pat);   /* bench: ask where a pattern would have to sit to match an icon */
      for (const [key, mu, tu] of [['pattern', 'uPatM', 'uPatT'], ['wear', 'uWearM', 'uWearT'], ['grunge', 'uGrgM', 'uGrgT']]) {
        const m = xformVec(vis[key]); gl.uniform4f(U(mu), m[0], m[1], m[2], m[3]); gl.uniform2f(U(tu), m[4], m[5]);
      }
      const sx = xformVec(Object.assign({}, vis.pattern, { s: fit && fit.pat && fit.pat.s != null ? fit.pat.s : q2(k.patternScale * (k.ignoreSize ? 1 : (P.length ?? 36) / 36)) }));
      /* a finish of another style that asks for the projection (g_bTrilinearProjection: M4A1-S Solitude) keeps its own style's size rule */
      const px = cpk.ch && cpk.ch.tri && cpk.style !== 2 && cpk.style !== 5 ? xformVec(vis.pattern) : sx;
      gl.uniform4fv(U('uSprayM'), spray ? spray.m : px.slice(0, 4));
      gl.uniform2fv(U('uSprayT'), spray ? spray.t : px.slice(4));
      if (cpk.ht) {   /* the halftone screen: the pattern's placement again, turned by each of the three offsets */
        const hm = [], hT = [];
        for (const d of cpk.ht.rot) {
          const h = xformVec(Object.assign({}, vis.pattern, { s: q2(k.patternScale * (k.ignoreSize ? 1 : (P.length ?? 36) / 36)), r: q2(vis.pattern.r + d) }));
          hm.push(...h.slice(0, 4)); hT.push(...h.slice(4));
        }
        gl.uniform4fv(U('uHtM'), hm); gl.uniform2fv(U('uHtT'), hT);
      }
      /* the overlay: on the weapon's own UVs, on the pattern's placement (a spray's is the projection's), or on its own */
      const ouv = cpk.ov ? cpk.ov.uv || 0 : 0, om = ouv === 2 ? xformVec(vis.overlay) : ouv === 1 ? (cpk.style === 2 || cpk.style === 5 ? sx : xformVec(vis.pattern)) : [1, 0, 0, 1, 0, 0];
      gl.uniform4f(U('uOvM'), om[0], om[1], om[2], om[3]); gl.uniform2f(U('uOvT'), om[4], om[5]);
      gl.uniform1f(U('uNoPaint'), P.paint ? 0 : 1);
    };
    if (it.glove) {
      const g = k.glove || {}, flat = [];
      (g.palette || []).forEach(c => flat.push(srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])));
      while (flat.length < 24) flat.push(0);
      gl.uniform3fv(U('uPal'), flat);
      gl.uniform1iv(U('uPatIdx'), g.patternColorIndices || [0, 1, 2, 3]);
      gl.uniform1i(U('uReplace'), g.patternReplaceIndex === undefined ? -1 : g.patternReplaceIndex);
      gl.uniform1fv(U('uIdLevels'), w.idLevels || [0, 0.14, 0.29, 0.43, 0.57, 0.71, 0.86, 1]);
    }
    /* gloss: CS:GO's own numbers for the kit where it wrote them down, else the pack's */
    const ph = this.phong[it.kitId] || [];
    gl.uniform1f(U('uPhongExp'), ph[0] ?? k.phongExponent); gl.uniform1f(U('uPhongBoost'), ph[2] ?? k.phongAlbedoBoost);
    gl.uniform1f(U('uPhongInt'), Math.min((ph[1] ?? 30) / 255, 1));

    /* lights, straight from the icon rig */
    const g2 = it.glove && (it.g2tex || it.g3) && look.glove2 !== 0;   /* the game's own glove composite, lit the way the game lights weapons */
    const L = Object.assign(matchLook(w.cls, k.style), this.paint[it.kitId] || g2 ? null : LEGACY_LOOK, look);
    const map = L.rig === 'map' ? this._mapLook(L) : null;   /* a map's light (mapscene.js) */
    gl.uniform1i(U('uIsGlove'), g2 ? 2 : it.glove ? 1 : 0);
    gl.uniform1f(U('uGSheen'), g2 ? (k.glove3 ? k.glove3.sheen : k.glove2.p.g_flSheenScale ?? 0.667) : 0); gl.uniform1f(U('uClothOn'), g2 && (k.glove3 || k.glove2).cloth ? L.cloth : 0); gl.uniform1f(U('uGloveNrmFlip'), L.gloveNormalFlip); gl.uniform1f(U('uGRoughPow'), L.gloveRoughPow); gl.uniform1f(U('uGAoPow'), L.gloveAoPow); gl.uniform1f(U('uGNrmMul'), L.gloveNrmMul); gl.uniform1f(U('uGAoDirect'), g2 ? L.gloveAoDirect : 0);
    /* The paint's colours. CS2 shades from its own material for the finish (cs2paint.json), not
       from the CS:GO schema's numbers the pack carries: brighter, by a different amount per
       finish, and with a brightness of its own on top. */
    const cp = L.cs2 ? this.paint[it.kitId] : null, cols = cp && cp.c ? cp.c : [k.col0, k.col1, k.col2, k.col3], bright = cp ? Math.pow(cp.bright ?? 1, L.cs2Bright) : 1;
    /* shading the CS2 way, the brightness goes in where the game's shader puts it: not at all
       on solid paint, once on most, twice on the anodized styles */
    const pbr = g2 ? 1 : L.pbr && cp ? 1 : 0, cq = cp || {};
    /* six finishes are another kind of paint in CS2 than the item schema says (AK-47 Midnight Laminate: hydrographic there, custom paint here) */
    gl.uniform1i(U('uCsStyle'), pbr && Number.isInteger(cq.style) ? cq.style : -1);
    cols.forEach((c, i) => gl.uniform3fv(U('uCam' + i), c.map(x => srgbToLinear(x) * (pbr ? 1 : bright))));
    gl.uniform1i(U('uCs2'), pbr);
    if (pbr) {
      const ano = cq.style >= 3 && cq.style <= 5;
      gl.uniform1f(U('uPRough'), cq.rough ?? (ano ? 0.2 : 0.6)); gl.uniform1f(U('uPMetal'), cq.metal ?? 0);
      gl.uniform1f(U('uPearl'), (cq.pearl ?? 0) * L.pearl); gl.uniform1f(U('uBright'), cq.bright ?? 1); gl.uniform1f(U('uAdj'), cq.adj ? 1 : 0);
      gl.uniform1f(U('uSoft'), cq.soft ?? 0); gl.uniform1f(U('uPearlMetal'), cq.pearlMetal ? 1 : 0);
      gl.uniform1f(U('uRoughPer'), cq.roughBy ? 1 : 0); gl.uniform4fv(U('uPRoughBy'), cq.roughBy || [0.6, 0.6, 0.6, 0.6]);
      gl.uniform4fv(U('uPMetalBy'), cq.metalBy || [0, 0, 0, 0]); gl.uniform4fv(U('uDur'), (cq.dur || [0, 0, 0, 0]).map(x => 1 - x));
      gl.uniform1f(U('uMetalBias'), g2 ? 1 : L.metalBias);   /* csgo_character: albedo x (1 - metalness) */ gl.uniform1f(U('uEnvFlat'), L.envFlat); gl.uniform1f(U('uSpecAA'), L.specAA);
    }
    /* the overlay layer and the case-hardening ramp, where the finish has them and the pack their textures */
    const ov = pbr && L.overlay && cq.ov && k.ov ? cq.ov : null, ch = pbr && L.ramp && cq.ch && k.ramp ? cq.ch : null;
    if (ov) { gl.uniform1i(U('uOvBlend'), ov.blend); gl.uniform4fv(U('uOvS'), ov.s); gl.uniform3fv(U('uOvMat'), ov.m); }
    const ht = pbr && L.halftone && cq.style === 2 && cq.ht ? cq.ht : null;
    gl.uniform1f(U('uAllMasks'), pbr && L.allMasks && cq.style === 2 && cq.all ? 1 : 0);
    gl.uniform1f(U('uSprayBias'), pbr && L.sprayBias && cq.bias && it.body ? 1 : 0);
    gl.uniform1f(U('uHt'), ht ? 1 : 0);
    if (ht) { gl.uniform1f(U('uHtCav'), ht.cav); gl.uniform1f(U('uHtCut'), ht.cut || 1); gl.uniform3fv(U('uHtLv'), ht.lv); gl.uniform2fv(U('uHtTh'), ht.th); }
    const chv0 = ch && L.rampRoll ? visualsForSeed(seed, k, 1, null, ch).ramp : null, chv = chv0 && fit && fit.ramp ? Object.assign(chv0, fit.ramp) : chv0;   /* the seed's own ramp values, where the recipe rolls them */
    if (ch) { gl.uniform3f(U('uCh'), ch.geo, chv ? chv.pat : ch.pat, chv ? chv.off : ch.off); gl.uniform4fv(U('uChBy'), ch.by || [0, 0, 0, 0]); gl.uniform1f(U('uChTri'), ch.tri ? 1 : 0); }
    gl.uniform1f(U('uKitRoughV'), cp && cp.rough != null && L.cs2Rough ? cp.rough : -1);
    gl.uniform1f(U('uCatchLight'), L.catchLight);
    const rigged = L.rig === 'cs2' && this.rig2[it.weaponKey], iv = rigged && view.mode === 'orbit' ? this.iconView(it.weaponKey, aspect, fit) : v;
    const lights = map ? this.mapLights(v.basis, L.heading, L) : L.rig === 'show' ? showRig(faced(v.basis, L), L) : rigged ? this.cs2Lights(it.weaponKey, iv, L, !!it.g3 || !!this.today) : (v.cam.lights || []).slice(0, 4);
    /* which way is up in the scene the lights came from: the ambient light leans that way */
    gl.uniform3fv(U('uAmbDir'), scale(rigged ? this.cs2Carry(it.weaponKey, iv, [0, 0, 1]) : faced(v.basis, L).up, L.ambUp));
    const lp = [], lc = [], la = [], ln = [], lr = []; let sun = [0, 0, 0];
    /* lightsFollow: carry the rig round with the fitted placement, as if the camera rather
       than the model were what differs from the schema */
    const carry = p => L.lightsFollow && v.rm ? add(m3mulv(v.rm, p), v.trans) : p;
    for (const l of lights) {
      const pos = carry(l.position);
      lp.push(...pos); lc.push(...l.color.map(x => x * L.lightGain)); lr.push(l.soft || 0);
      if (l.sun) sun = norm(scale(pos, -1));   /* the scene's one directional light: iridescence reads where it stands */
      if (l.kind === 'spot') { la.push(...norm(sub(carry(l.lookat), pos))); ln.push(Math.cos(l.inner), Math.cos(l.outer), 2); }
      else { la.push(0, 0, 1); ln.push(1, l.ref || 0, l.kind === 'point' ? 1 : 0); }
    }
    while (lp.length < 18) { lp.push(0, 0, 0); lc.push(0, 0, 0); la.push(0, 0, 1); ln.push(1, 0, 0); lr.push(0); }
    /* the shadow maps: the item as each shadowing light sees it */
    const shOn = mode === 0 && L.shadows > 0 && (rigged || map) ? 1 : 0, shLayer = [], shM = new Float32Array(48), shR = [0, 0, 0]; let shGap = 0;
    if (shOn) {
      const mm = mesh.meta, lo = mm.pmin, hi = mm.pmax, cs = [];
      for (let q = 0; q < 8; q++) cs.push(add(m3mulv(v.model, [q & 1 ? hi[0] : lo[0], q & 2 ? hi[1] : lo[1], q & 4 ? hi[2] : lo[2]]), v.trans));
      let c = scale(add(cs[0], cs[7]), 0.5), r = Math.hypot(...sub(cs[7], cs[0])) / 2 * 1.02;
      if (halves || it.kc) {   /* what the two halves, and any charm, reach between them, wherever each now stands */
        const a = [1e9, 1e9, 1e9], z = [-1e9, -1e9, -1e9], reach = p => p.forEach((x, i) => { a[i] = Math.min(a[i], x); z[i] = Math.max(z[i], x); });
        for (const g of halves || []) for (let q = 0; q < 8; q++) reach(add(m3mulv(g.model, [q & 1 ? g.hi[0] : g.lo[0], q & 2 ? g.hi[1] : g.lo[1], q & 4 ? g.hi[2] : g.lo[2]]), g.trans));
        if (!halves) cs.forEach(reach);
        this._kcCorners().forEach(reach);
        c = scale(add(a, z), 0.5); r = Math.hypot(...sub(z, a)) / 2 * 1.02;
      }
      if (v.ball) [c, r] = v.ball;   /* a view that knows what it shows */
      shGap = L.shadowGap / (2 * r);
      const cast = !this._over;   /* a pass over a frame reads the maps the frame drew */
      if (cast) {
        gl.useProgram(this.sprog); gl.bindFramebuffer(gl.FRAMEBUFFER, this._sfbo); gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
        gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 3);
      }
      let n = 0;
      for (const l of lights) {
        if (!l.shadow || n >= 3) { shLayer.push(-1); continue; }
        const m = lightMatrix(Object.assign({}, l, { position: carry(l.position) }), c, r); shM.set(m, n * 16); shR[n] = L.shadowSoft / (2 * r);
        if (!cast) { shLayer.push(n++); continue; }
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, this._shadow, 0, n); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.uniformMatrix4fv(this._su.vp, false, m); this._cast(v, pbr ? st : null, pbr);
        shLayer.push(n++);
      }
      if (cast) { gl.disable(gl.POLYGON_OFFSET_FILL); gl.bindVertexArray(null); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.useProgram(this.prog); }
    }
    while (shLayer.length < 6) shLayer.push(-1);
    gl.uniform1fv(U('uShLayer'), shLayer.slice(0, 6)); gl.uniformMatrix4fv(U('uShM'), false, shM); gl.uniform1fv(U('uShR'), shR);
    gl.uniform4f(U('uShP'), shOn, 0, L.shadowBias, L.shadowDepthBias + shGap);
    gl.uniform1fv(U('uLMinR'), lr.slice(0, 6));
    gl.uniform1i(U('uNumLights'), lights.length);
    gl.uniform3fv(U('uLPos'), lp); gl.uniform3fv(U('uLCol'), lc); gl.uniform3fv(U('uLAim'), la); gl.uniform3fv(U('uLCone'), ln);
    gl.uniform3fv(U('uAmbient'), L.ambient); gl.uniform3fv(U('uSunDir'), scale(sun, L.iridSun));
    /* iridescence and glitter (cs2paint.json). The glitter texture repeats 1.75 x its scale x the
       part's UV scale across the weapon (2.5 x in the first-person view, which no icon is) */
    const ir = pbr && !g2 && L.irid && cq.irid ? cq.irid : null, gt = pbr && !g2 && L.glitter && cq.glit && it.glit ? cq.glit : null;
    gl.uniform3fv(U('uIrid'), ir ? [ir[0], ir[1] * L.irid, ir[2] + L.iridOff * ir[0]] : [0, 0, 0]);   /* iridOff, iridSun: test only */
    gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, it.glit || this._white);
    /* the icon scene: only under the game's own rig, whose frame it shares */
    const real = map || L.scene && rigged && this.scene && this._env ? 1 : 0, sc = map || this.scene; this._envNow = map ? this._map : null;
    gl.uniform4fv(U('uTone'), map ? map.tone : [0, 0, 0, 0, 0, 0, 0, 0]);
    gl.uniform1f(U('uEnvReal'), real); gl.uniform1f(U('uEnvNormOn'), L.envNorm); gl.uniform3f(U('uEnvCap'), L.envCapA, L.envCapB, L.envRatio);
    if (real) {
      const Bv = map ? null : angleBasis(...this.rig2[it.weaponKey].camera.angle), b = iv.basis, m = map ? this._mapTurn(v.basis, L.heading, L.pitch) : [];
      if (Bv) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) m.push(-Bv.left[k] * b.right[j] + Bv.up[k] * b.up[j] + Bv.fwd[k] * b.fwd[j]);
      gl.uniformMatrix3fv(U('uScene'), false, m);
      gl.uniform4fv(U('uEnvNorm'), sc.env.norm); gl.uniform4fv(U('uAmbSH'), sc.ambient.flat());
      gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._envNow || this._env);
    }
    gl.uniform1f(U('uExposure'), L.exposure); gl.uniform1f(U('uEnvGain'), L.envGain); gl.uniform1f(U('uSpecGain'), L.specGain);
    gl.uniform1f(U('uDiffGain'), L.diffGain); gl.uniform1f(U('uPaintRough'), L.paintRough); gl.uniform1f(U('uBareRoughBias'), L.bareRoughBias);
    gl.uniform1f(U('uFlatNormals'), L.flatNormals); gl.uniform1f(U('uToneShoulder'), L.toneShoulder);
    gl.uniform1f(U('uAoDirect'), L.aoDirect); gl.uniform1f(U('uAmbGain'), L.ambGain); gl.uniform1f(U('uSat'), L.sat);
    gl.uniform1f(U('uContrast'), L.contrast); gl.uniform1f(U('uMetalDiff'), L.metalDiff); gl.uniform1f(U('uMetalEnv'), L.metalEnv); gl.uniform1f(U('uMetalSpec'), L.metalSpec);
    gl.uniform1f(U('uGeoGate'), L.geoGate); gl.uniform1f(U('uMetalBoost'), L.metalBoost); gl.uniform1f(U('uAnoBoost'), L.anoBoost); gl.uniform1f(U('uAnoGain'), L.anoGain); gl.uniform1f(U('uMetalMax'), L.metalMax); gl.uniform1f(U('uPatGloss'), L.patGloss); gl.uniform1f(U('uKitBoost'), L.kitBoost); gl.uniform1f(U('uPhong'), L.phong); gl.uniform1f(U('uPatR0'), L.patR0); gl.uniform1f(U('uPatR1'), L.patR1); gl.uniform1f(U('uSheen'), L.sheen); gl.uniform1f(U('uSheenMetal'), L.sheenMetal); gl.uniform1f(U('uSheenFlat'), L.sheenFlat); gl.uniform1f(U('uSheenFloor'), L.sheenFloor); gl.uniform1f(U('uPaintGain'), L.paintGain); gl.uniform1f(U('uLevelRef'), L.levelRef); gl.uniform1f(U('uLevelAmt'), L.levelAmt); gl.uniform1f(U('uGloss0'), L.gloss0); gl.uniform1f(U('uBleach'), L.bleach); gl.uniform1f(U('uBleachTo'), L.bleachTo); gl.uniform1f(U('uCatch'), Math.pow(this.catch[it.weaponKey] ?? 1, L.weaponCatch)); gl.uniform1f(U('uGlossK'), L.glossK);
    gl.uniform1f(U('uKitRough'), L.kitRough); gl.uniform1f(U('uSpecInt'), L.specInt); gl.uniform1f(U('uBareDiff'), L.bareDiff); gl.uniform1f(U('uBareSpec'), L.bareSpec);
    gl.uniform1i(U('uMode'), mode);

    gl.uniform1f(U('uSprayPow'), it.body ? L.sprayPow : -1);
    gl.uniform1f(U('uNrmMap'), it.body ? L.normalMap : 0); gl.uniform1f(U('uNrmFlip'), L.normalFlip);
    const baked = g2 ? it.parts.map((p, pi) => p.out ? { tex: p.out } : this._gloveBake(it, pi, seed, wear, L)) : null;   /* out: a part that comes ready made, an arm */
    if (baked) { gl.useProgram(this.prog); gl.viewport(0, 0, W, H); }
    const vao = it.posVao && L.kitPos ? it.posVao : mesh.vao;
    const setPart = (pi, part) => {
      placePart(part.rec);
      const own = pi === it.main && part.rec.paint, T = part.rec.tex || {};
    gl.uniform1f(U('uOldPaint'), (L.oldPaint ?? this.drawnEarlier(k)) ? 1 : 0);
      gl.uniform1f(U('uSep'), (L.sep ?? cq.sep ?? part.rec.separate) ? 1 : 0);   /* a template finish brings its own switch (cs2paint.json: sep); any other takes the weapon's. look.sep: a bench override */
      gl.uniform4f(U('uGlit'), gt ? gt[0] * L.glitter : 0, gt ? L.glitterView * gt[1] * (part.rec.uvscale ?? 1) : 0, gt ? gt[2] : 0, gt ? gt[3] : 0);
      if (pbr && !g2) gl.uniform1f(U('uMetalBias'), part.rec.mb ?? L.metalBias);   /* the weapon's own material says how fast its colour goes over from dull to metal */
      gl.uniform1f(U('uHasOcc'), part.rec.paint && ((own && k.ao) || T.occ) ? 1 : 0); if (part.out) this._fpPart(part);
      gl.uniform3fv(U('uKitHas'), own && k.rmp ? (L.kitHas ? k.rmpHas.map((v, i) => v * L.kitHas[i]) : k.rmpHas) : [0, 0, 0]);   /* look.kitHas: a bench switch per map */ /* a solid colour's shader has no pattern placement for the roughness and the mask: always the weapon's own UVs */ gl.uniform3fv(U('uKitUV'), own && k.rmp && L.kitUV ? (cq.style === 0 && pbr ? [0, (k.rmpUV || [0, 0, 0])[1], 0] : k.rmpUV || [0, 0, 0]) : [0, 0, 0]);
      gl.uniform1i(U('uOvMode'), ov && part.rec.paint && (own || ov.uv) ? ov.mask : -1); gl.uniform1f(U('uChOn'), ch && part.rec.paint ? 1 : 0);
      /* unit 10 is the scene's reflection cube, so slots 10 to 12 sit one unit up */
      for (let i = 0; i < 13; i++) { const t = i === 11 && this._wet ? this._drops : part.tex[i] || this._white; gl.activeTexture(gl.TEXTURE0 + (i < 10 ? i : i + 1)); gl.bindTexture(gl.TEXTURE_2D, baked && i < 3 ? baked[pi].tex[i] : i === 4 && pbr && it.grunge2 ? it.grunge2 : t); }
    };
    /* look.bake: the size of the texture the composite is run over first, as the game does; 0 composites per screen pixel instead */
    const bkey = pbr && !it.glove && L.bake && !k.bare ? JSON.stringify([seed, wear, L.bake, this._paintOf(look), fit, spray, !!this.today]) : null;
    if (narrow && this.kind !== 'glove' && !k.bare) {   /* with no finish there is nothing to composite */
      /* a narrow build only draws what it was built for: anything else, and this item goes back to the whole program */
      if (!bkey) { it._wide = true; return this.draw(o); }
      /* the composite is another build's work: run this draw as far as here with that one, then again from the top with this */
      if (!this._baking && !this._bakeFresh(it, bkey)) { this._baking = true; try { this.draw(o); } finally { this._baking = false; } return this.draw(o); }
    }
    const bk = bkey ? this._bake(it, L.bake, bkey, setPart, vao) : null;
    if (this._baking) return true;
    if (this.kind === 'light' && bk.some(b => !b)) { it._mixed = true; return this.draw(o); }
    if (bk) { gl.useProgram(this.prog); gl.viewport(0, 0, W, H); }
    if (this._over && this._over !== 'hands') return this._over === 'liquid' ? this._lqDraw(L, v, putLit) : this._stkDraw(it, v, setPart, drawPart, putLit);
    /* the soft shadow under the item (SiteRenderer): its blur is worked out before the canvas is drawn in, as leaving it half drawn makes a tiled graphics card put all of it away and fetch it back */
    if (shade) { this.shadeMap(shade, v, pbr ? st : null, pbr); gl.useProgram(this.prog); gl.viewport(0, 0, W, H); gl.enable(gl.DEPTH_TEST); }
    gl.bindVertexArray(vao);
    for (const [pi, part] of it.parts.entries()) {
      setPart(pi, part);
      const b = bk && bk[pi];
      gl.uniform1i(U('uBake'), b ? 2 : 0);
      if (b) b.forEach((t, i) => { gl.activeTexture(gl.TEXTURE3 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
      drawPart(part.rec, putLit);
    }
    gl.bindVertexArray(null);
    if (st && pbr && stHalf) putLit(stHalf);
    if (st && pbr) { this._stDigits(st, stattrak === true ? -1 : Math.min(Math.max(Math.floor(+stattrak) || 0, 0), 999999)); this._stDraw(it, st, L); }
    if (it.nt && pbr && mode === 0) { if (halves) putLit(halves[it.nt.half]); this._ntDraw(it, L); }   /* its name tag: nametag.js */
    if (it.kc && pbr && mode === 0 && L.charms !== 0) this._kcDraw(L, putLit);
    /* its stickers, over the finished frame: this draw once more as far as the parts, with the sticker build */
    const again = kind => { this._over = kind; try { this.draw(o); } finally { this._over = null; } };
    if ((it.stk || it.kc && it.kc.seal) && pbr && narrow && this.kind !== 'glove' && mode === 0 && L.stickers !== 0) again('sticker');
    if (it.kc && it.kc.lq && pbr && mode === 0 && L.charms !== 0) again('liquid');
    if (shade) this.shadeLay(shade);
    return true;
  }

  /* RGBA rows top to bottom, straight (un-premultiplied) alpha */
  /* The showcase look for the current item: the style's preset, then the paint's exposure
     solved against this very weapon and finish, so its brightest tenth lands just under white
     whatever the finish - a near-black Doppler and a chrome Stained both fill the range.
     Solved once per weapon and finish at the icon camera, then reused from any angle.
     `own`: what the item is drawn with under any light (the size its paint is composited at). */
  showcaseLook({ seed = 0, wear = 0, own = {} } = {}) {
    const it = this.item; if (!it) return showLook(0);
    const key = it.weaponKey + '|' + it.kitId, hit = this._show.get(key); if (hit) return hit;
    const base = showLook(it.k.style), lim = SHOW_GAIN[[4, 5, 6, 8, 9].includes(it.k.style) ? 'metallic' : 'painted'];
    this.draw({ seed, wear, mode: it.k.bare ? 3 : 4, look: own }); const pm = this.read().data;
    let g = 1;
    for (let pass = 0; pass < 3; pass++) {
      this.draw({ seed, wear, look: Object.assign({}, base, own, { paintGain: g }) }); const px = this.read().data, hist = new Uint32Array(256); let n = 0;
      for (let i = 0; i < px.length; i += 4) if (pm[i] > 200 && pm[i + 3] > 250) { hist[Math.max(px[i], px[i + 1], px[i + 2])]++; n++; }
      if (n < 200) break;
      let acc = 0, p90 = 255; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= 0.9 * n) { p90 = v; break; } }
      const next = Math.min(Math.max(g * Math.pow(lim.target / Math.max(p90, 4), 2.2), lim.lo), lim.hi);
      if (Math.abs(next - g) < 0.03 * g) { g = next; break; } g = next;
    }
    const look = Object.assign({}, base, { paintGain: +g.toFixed(3) }); this._show.set(key, look); return look;
  }
  read() {
    const gl = this.gl, W = this.canvas.width, H = this.canvas.height;
    const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const out = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) out.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
    for (let i = 0; i < out.length; i += 4) { const a = out[i + 3]; if (a > 0 && a < 255) { out[i] = out[i] * 255 / a; out[i + 1] = out[i + 1] * 255 / a; out[i + 2] = out[i + 2] * 255 / a; } }
    return { data: out, width: W, height: H };
  }
}

Object.assign(SkinRenderer.prototype, (() => {
/* Charms: the small model that hangs from a gun (tools/charms.py says where the models, the
   materials and the rules come from). These are methods of SkinRenderer, kept in a file of
   their own; skinrender.js puts them on the class and calls them from its draw.

   A charm's colour depends on its pattern number. Its material carries a few expressions over
   that number, each setting one value of the shader's colour adjustment - most often how far
   the hue is turned. charmParams runs them; _kcBake runs the adjustment itself over the
   material's textures, once per pattern, the way the game's shader does per pixel; and then a
   charm is lit like everything else here, as a finished material, by the build that lit the gun
   (uBake 2, as the StatTrak counter is).

   setCharms({ list }) with list: [{ at, seed, hang, shape: { nv, ni, parts, at, mesh }, mats }]
     at      the item's offset: inches in the gun's own model (x forward, y left, z up)
     seed    its pattern number, 0 to 100000
     hang    the gun's `hang` record for the body drawn (tools/charms.py: mounts): the faces a charm may be
             on, and from that model to the mesh's frame
     mats    a record per part, of tools/charms.py's
     shape   its model; `swing` in it is how the game lets it move (tools/charms.py: swing)
     seal    for a sticker slab, the sticker in it: { kit, src, shared }, as setStickers takes them
   and, where one holds liquid (a material with a `q`), liquid: liquid.fs.txt, its block of the light program;
   counter: whether the gun wears a StatTrak module, which a charm then keeps clear of too. */


/* csgo_weapon's F_ENABLE_ADJUSTMENTS, transcribed from its compiled pixel shader: contrast about
   a half, brightness, the hue turned about the grey axis (less so the greyer the colour),
   saturation, all where the tint mask says; and the roughness picture's own contrast and
   brightness. Written out: the colour; roughness, metalness, no paint, the effects mask. */
const KC_FS = `#version 300 es
precision highp float;
in vec2 vUV;uniform sampler2D tC,tR,tT,tD;
uniform vec4 uA;
uniform vec2 uH;
uniform vec4 uR;
uniform vec2 uM;
uniform vec3 uT;
uniform vec4 uDX;uniform vec4 uDO;
layout(location=0)out vec4 o0;layout(location=1)out vec4 o1;
const vec3 LUMC=vec3(0.2125,0.7154,0.0721),AXC=vec3(0.57735);
void main(){
float k=texture(tT,vUV).r;vec3 c=texture(tC,vUV).rgb;vec4 r=texture(tR,vUV);
c=mix(c,c*uT,k);
float ro=r.x,me=mix(uM.x,uM.y,r.y);
if(uA.w>0.5){
if(uR.w!=0.0){
vec3 d=texture(tD,vec2(dot(uDX.xy,vUV),dot(uDX.zw,vUV))+uDO.xy).rgb;
c=mix(c,uDO.w>0.5?d:c*d,uR.w*(uDO.z>0.5?k:1.0));
}
float rk=uR.z>0.5?k:1.0;
ro=clamp(((ro-0.5)*mix(1.0,uR.x,rk)+0.5)*mix(1.0,uR.y,rk),0.0,1.0);
vec3 a=clamp(mix(vec3(0.5),c,uA.x)*uA.y,0.0,1.0);
float mx=max(a.r,max(a.g,a.b)),sat=mx>0.0?(mx-min(a.r,min(a.g,a.b)))/mx:0.0;
vec3 h=mix(vec3(dot(a,LUMC)),a*uH.x+cross(AXC,a)*uH.y+AXC*dot(AXC,a)*(1.0-uH.x),pow(sat,0.125));
c=mix(c,clamp(mix(vec3(dot(h,LUMC)),h,uA.z),0.0,1.0),k);
}
o0=vec4(c,1.0);o1=vec4(ro,me,0.0,r.z);
}`;
/* The face a spot is on (its corners are given top left, top right, bottom left, bottom right): how far it is off a face's plane and past its edges, the least of them. -> the frame the face
   goes by, and the turn that stands a charm out from it (its +y along the face's own direction, its z up). */
function faceOf({ f, q }, at) {
  let best = { d: Infinity };
  for (const r of q) {
    const P = [1, 4, 10, 7].map(i => r.slice(i, i + 3)), n = norm(cross(sub(P[1], P[0]), sub(P[3], P[0])));
    const past = Math.max(0, ...P.map((a, i) => dot(sub(at, a), norm(cross(sub(P[(i + 1) % 4], a), n))))), d = Math.hypot(dot(sub(at, P[0]), n), past);
    if (d < best.d) best = { d, n, i: r[0] };
  }
  const { n, i } = best, x = norm(cross(n, Math.abs(n[2]) > 0.999 ? [-1, 0, 0] : [0, 0, 1]));
  return Object.assign({ turn: [...x, ...n, ...cross(x, n)], d: best.d }, f[i]);
}

const DEFAULTS = { g_fContrast: 1, g_fBrightness: 1, g_fHueShift: 0, g_fSaturation: 1, g_fTextureRoughnessContrast: 1, g_fTextureRoughnessBrightness: 1, g_flMetalnessTransitionBias: 2,
  g_flPearlescentScale: 0, g_fGlitterIntensity: 0, g_fGlitterScale: 10, g_fGlitterRainbowSpread: 0, g_fGlitterRainbowBalance: 0.25, g_flIridescentScale: 2, g_flIridescentStrength: 0.75,
  g_flIridescentHueShift: 0.5, g_fDetailBlendFactor: 1, g_flDetailTexCoordRotation: 0, g_flUvScale1: 1, g_nDetailBlendMode: 0,
  g_vMetalnessRemapRange: [0, 1], g_vColorTint: [1, 1, 1], g_vDetailTexCoordOffset: [0, 0], g_vDetailTexCoordScale: [1, 1] };
const OP = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b, neg: a => -a,
  gt: (a, b) => +(a > b), ge: (a, b) => +(a >= b), lt: (a, b) => +(a < b), le: (a, b) => +(a <= b), eq: (a, b) => +(a === b), ne: (a, b) => +(a !== b),
  lerp: (a, b, t) => a + (b - a) * t, pow: (a, b) => a ** b, clamp: (a, l, h) => Math.min(Math.max(a, l), h), min: (a, b) => Math.min(a, b), max: (a, b) => Math.max(a, b), float2: (a, b) => [a, b],
  frac: a => a - Math.floor(a), floor: a => Math.floor(a), abs: a => Math.abs(a), sin: a => Math.sin(a), cos: a => Math.cos(a), sqrt: a => Math.sqrt(a), saturate: a => Math.min(Math.max(a, 0), 1) };

/* A charm material's values at one pattern number: what it states, with what its expressions make of the seed.
   An expression is the list of stack operations the game itself runs (tools/charms.py: operations). */
function charmParams(mat, seed) {
  const P = Object.assign({}, DEFAULTS, mat.p);
  for (const name in mat.x || {}) { const v = runOps(mat.x[name], seed); P[name] = Array.isArray(DEFAULTS[name]) && !Array.isArray(v) ? DEFAULTS[name].map(() => v) : v; }
  return P;
}
function runOps(ops, seed) {
  const st = [], loc = [];
  for (const o of ops) {
    if (o === 's') st.push(seed / 100000);
    else if (typeof o === 'number') st.push(o);
    else if (Array.isArray(o)) { if (o[0] === '=') loc[o[1]] = st.pop(); else st.push(loc[o[1]]); }
    else st.push(OP[o](...st.splice(st.length - OP[o].length)));
  }
  return st.pop();
}
/* The liquid in one, at its pattern number: the level it stands at above the liquid's middle, in inches, and its hue's turn. */
function liquidAt({ levels: [lo, mid, hi], height, hue }, seed) {
  const n = x => Array.isArray(x) ? runOps(x, seed) : x, k = n(height), sat = x => Math.min(Math.max(x, 0), 1), a = lo + (mid - lo) * sat(k * 2);
  return { level: a + (hi - a) * sat((k - 0.5) * 2), hue: n(hue) * Math.PI / 180 };
}

const turnAbout = (a, t) => { const c = Math.cos(t), s = Math.sin(t), k = 1 - c, [x, y, z] = a; return [c + x * x * k, y * x * k + z * s, z * x * k - y * s, x * y * k - z * s, c + y * y * k, z * y * k + x * s, x * z * k + y * s, y * z * k - x * s, c + z * z * k]; };
const RARE = { 1: 'b0c3d9', 3: '4b69ff', 4: '8847ff', 5: 'd32ce6', 6: 'eb4b4b', 7: 'e4ae39' };   /* the item schema's colour of each rarity a sticker has */
/* How a charm hangs and swings. The game has three hinges: the link turns along the gun's side (p[0], about the
   pin) and out from it (p[1]), and the body turns out from the link (p[2], measured like the link's). Both lean the
   same way along the side; neither can go past its hinge, nor into the gun. */
const GRAV = 360;       /* inches a second squared: the models' own */
const FADE = 0.33;      /* seconds for a moving charm to lose two thirds of its speed. The models state no drag: what stops theirs is what a solver like
                           the game's loses by its steps, and this comes to as much as one loses at 60 steps a second, whatever the screen's own rate */
const RUB = 0.9;        /* of its speed a charm keeps, a step, while it lies against the gun */
const LONG = 4;         /* seconds after the gun last moved, at which a charm is taken to hang still whatever it does */
const lean = (p, t, r) => [-Math.sin(p) * Math.cos(t) * r, Math.sin(t) * r, -Math.cos(p) * Math.cos(t) * r], clamp = (x, a, b) => Math.max(a, Math.min(b, x)), RAD = Math.PI / 180;
/* The gun beside a charm: how far it stands out, inches along the charm's own y, over a square of CELL-inch cells round the
   pin, whose x and z the charm hangs in. The game's charms know only the flat face they are pinned to and sink into whatever
   else is there, a trigger guard or the swell of a grip; ours lie against it. Every edge is given a SLOPE, so that a charm
   swinging over one rides up it and does not jump; and what stands further out than a charm could swing clear of (CLEAR, the
   tangent of how far out that is), the gun's own body behind a sight, say, or a sling loop beside the pin, is left out: that
   it goes through, as it does in the game. soups: [{ pos, idx, from, to }], in the gun's mesh frame; F, Ft: the charm's. */
const charmSunk = (q, pose) => sunk(q, ...pose).d, charmFree = (q, pose) => clear(q, pose), charmRest = q => restOf(q.sh.swing, q.G);   /* for tools that check it */
const CELL = 0.06, SLOPE = 4, NONE = -9, CLEAR = 1.2;
function reliefOf(soups, F, Ft, R, pin, all) {
  const n = 2 * Math.ceil(R / CELL) + 1, h = new Float32Array(n * n).fill(NONE), s = 1 / (F[0] * F[0] + F[1] * F[1] + F[2] * F[2]), mid = (n - 1) / 2;
  for (const { pos, idx, from, to } of soups) {
    const at = new Float32Array(pos.length);
    for (let i = 0; i < pos.length; i += 3) {
      const x = (pos[i] - Ft[0]) * s, y = (pos[i + 1] - Ft[1]) * s, z = (pos[i + 2] - Ft[2]) * s;
      at[i] = (F[0] * x + F[1] * y + F[2] * z) / CELL + mid; at[i + 1] = F[3] * x + F[4] * y + F[5] * z; at[i + 2] = (F[6] * x + F[7] * y + F[8] * z) / CELL + mid;
    }
    for (let t = from; t < to; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3, ax = at[a], az = at[a + 2], bx = at[b], bz = at[b + 2], cx = at[c], cz = at[c + 2], top = Math.max(at[a + 1], at[b + 1], at[c + 1]);
      if (top < -0.1) continue;   /* behind the face it hangs on */
      const x0 = Math.max(Math.round(Math.min(ax, bx, cx)), 0), x1 = Math.min(Math.round(Math.max(ax, bx, cx)), n - 1), z0 = Math.max(Math.round(Math.min(az, bz, cz)), 0), z1 = Math.min(Math.round(Math.max(az, bz, cz)), n - 1);
      if (x0 > x1 || z0 > z1) continue;
      const D = (bx - ax) * (cz - az) - (cx - ax) * (bz - az), flat = Math.abs(D) < 1e-6, low = Math.min(at[a + 1], at[b + 1], at[c + 1]);
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        let y = top;
        if (!flat) {   /* half a cell of grace, or a thin triangle would slip between the cells' middles */
          const v = ((x - ax) * (cz - az) - (cx - ax) * (z - az)) / D, w = ((bx - ax) * (z - az) - (x - ax) * (bz - az)) / D, e = (Math.abs(cz - az) + Math.abs(cx - ax) + Math.abs(bx - ax) + Math.abs(bz - az)) / Math.abs(D) / 4;
          if (v < -e || w < -e || v + w > 1 + e) continue;
          y = Math.min(top, Math.max(low, at[a + 1] + v * (at[b + 1] - at[a + 1]) + w * (at[c + 1] - at[a + 1])));
        }
        if (y > h[z * n + x]) h[z * n + x] = y;
      }
    }
  }
  if (!all) for (let k = 0; k < n * n; k++) if (h[k] > 0.15 + CLEAR * CELL * Math.hypot(k % n - mid - pin[0] / CELL, Math.floor(k / n) - mid - pin[2] / CELL)) h[k] = NONE;
  const step = SLOPE * CELL, put = (i, j, k) => { if (h[j] - k > h[i]) h[i] = h[j] - k; };
  for (const back of [false, true]) for (let k = 0; k < n * n; k++) {
    const i = back ? n * n - 1 - k : k, x = i % n, o = back ? 1 : -1, zo = i + o * n, in_ = zo >= 0 && zo < n * n;
    if (x + o >= 0 && x + o < n) put(i, i + o, step);
    if (in_) { put(i, zo, step); if (x > 0) put(i, zo - 1, step * Math.SQRT2); if (x < n - 1) put(i, zo + 1, step * Math.SQRT2); }
  }
  return { n, mid, h };
}
/* The back of a charm's body: the inmost point over each cell of a coarser square, from the joint it turns about. */
const BACK = 0.12;
function backOf(sh, mesh) {
  if (sh.back) return sh.back;
  const at = sh.uv2 ? 40 : 32, P = new Float32Array(mesh, 0, sh.nv * 3), I = new Uint16Array(mesh, sh.nv * at, sh.ni), j = sh.at[2], got = new Map();
  for (const runs of sh.parts) for (const [first, n, bone] of runs) if (bone > 1) for (let t = first; t < first + n; t += 3) {
    const [a, b, c] = [0, 1, 2].map(k => [0, 1, 2].map(o => P[I[t + k] * 3 + o] - j[o])), m = Math.max(1, Math.ceil(Math.max(Math.hypot(...sub(b, a)), Math.hypot(...sub(c, a)), Math.hypot(...sub(c, b))) / BACK));
    for (let u = 0; u <= m; u++) for (let v = 0; v <= m - u; v++) {
      const p = a.map((x, o) => x + (b[o] - x) * u / m + (c[o] - x) * v / m), key = Math.round(p[0] / BACK) + ',' + Math.round(p[2] / BACK), was = got.get(key);
      if (!was || p[1] < was[1]) got.set(key, p);
    }
  }
  return sh.back = new Float32Array([...got.values()].flat());
}
/* How far a charm standing at [p, a, b] is into the gun, at its worst point, and what turning the link (la) and the body (lb) would do about it there. */
function sunk(q, p, a, b) {
  const { n, mid, h } = q.relief, B = q.back, [, p1, p2] = q.sh.at, e = sub(p2, p1), [ca, sa, cb, sb, cp, sp] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(p), Math.sin(p)];
  const jy = p1[1] + e[1] * ca - e[2] * sa, jz = e[1] * sa + e[2] * ca; let d = 0, lb = 0;
  for (let i = 0; i < B.length; i += 3) {
    const y = B[i + 1] * cb - B[i + 2] * sb, z = jz + B[i + 1] * sb + B[i + 2] * cb, X = (p1[0] + (e[0] + B[i]) * cp + z * sp) / CELL + mid, Z = (p1[2] - (e[0] + B[i]) * sp + z * cp) / CELL + mid, x0 = Math.floor(X), z0 = Math.floor(Z);
    if (x0 < 0 || z0 < 0 || x0 > n - 2 || z0 > n - 2) continue;
    const k = z0 * n + x0, u = X - x0, w = Z - z0, g = (h[k] * (1 - u) + h[k + 1] * u) * (1 - w) + (h[k + n] * (1 - u) + h[k + n + 1] * u) * w - jy - y;
    if (g > d) { d = g; lb = -B[i + 1] * sb - B[i + 2] * cb; }
  }
  return { d, la: -e[1] * sa - e[2] * ca, lb };
}
/* The same pose, turned out from the gun until it only touches it: each joint by its share, as gravity would have it, and no further than it goes, nor than lying nearly flat out from the gun. */
const TOUCH = 0.03, FLAT = [65 * RAD, 80 * RAD];
function clear(q, [p, a, b]) {
  if (!q.relief) return [p, a, b];
  const [L, m, , , out, fold, rise] = q.sh.swing, am = Math.max(a, Math.min(out * RAD, FLAT[0])), bm = Math.max(b, FLAT[1]), wa = 1 / Math.abs(q.sh.at[2][2] - q.sh.at[1][2]), wb = 1 / (m * L);
  for (let i = 0; i < 16; i++) {
    const s = sunk(q, p, a, b), d = s.d - TOUCH; if (d < 1e-5) break;
    const la = a < am ? Math.max(s.la, 0) : 0, lb = Math.max(s.lb, 0.05), k = d / (la * la * wa + lb * lb * wb);
    const a1 = Math.min(a + Math.min(k * la * wa, 0.3), am), b1 = clamp(b + Math.min(k * lb * wb, 0.3), Math.max(a1 - fold * RAD, 0), Math.min(a1 + rise * RAD, bm));
    if (a1 === a && b1 === b) break; a = a1; b = b1;
  }
  return [p, a, b];
}
/* At rest: pointing down, as far as its hinges let it, and the gun. G: the charm's frame in the stage, whose z is up. */
function restAt(q, G) { return clear(q, restOf(q.sh.swing, G)); }
function restOf([, , , side, out, , rise], G) {
  const [x, y, z] = norm([-G[2], -G[5], -G[8]]), h = x * x + z * z, p = clamp(Math.atan2(-x, -z) * Math.min(h * 50, 1), -side * RAD, side * RAD);   /* lying on its side a gun gives no way along it to hang */
  const t = y > 0 ? Math.atan2(y, -x * Math.sin(p) - z * Math.cos(p)) : 0, a = Math.min(t, out * RAD);
  return [p, a, Math.min(t, a + rise * RAD)];
}
/* The charm's motion over dt seconds, in which its frame on the gun went from where it last was to G, its pin to W.
   Three points carry its weight: the link's end (A), one below it in the body (B), and one out along the link's
   width (C, kept from the pin), which only weighs on turning along the side. A step lets them fly free, then finds the
   angles that keep the links whole and come nearest to where they flew, as the game's own solver does. Gives whether
   it is still moving; s.on says it is to be drawn at s.p and not at rest. */
function swing(q, G, W, dt, rest) {
  const [L, m, k, side, out, fold, rise] = q.sh.swing, d = q.sh.at[1][2] - q.sh.at[2][2], s = q.sw || (q.sw = { G, W, p: rest, on: false, still: 0 });
  const spots = (G, W, [p, a, b]) => { const A = add(W, m3mulv(G, lean(p, a, d))); return [A, add(A, m3mulv(G, lean(p, b, L))), m3mulv(G, [Math.cos(p), 0, -Math.sin(p)])]; };
  if (!s.on) {
    if (Math.max(...G.map((v, i) => Math.abs(v - s.G[i])), ...W.map((v, i) => Math.abs(v - s.W[i]))) < 1e-7) return false;
    if (!s.held) s.p = restAt(q, s.G); s.on = true; s.still = 0; s.x = spots(s.G, s.W, s.p); s.v = s.x.map(() => [0, 0, 0]);
  }
  const n = Math.ceil(dt * 240), h = dt / n, G0 = s.G, W0 = s.W, mix = (a, b, u) => a.map((v, i) => v + (b[i] - v) * u), keep = Math.exp(-h / FADE); let fast = 0;
  for (let i = 1; i <= n; i++) {
    const g = mix(G0, G, i / n), w = mix(W0, W, i / n), z2 = g[0] * g[0] + g[1] * g[1] + g[2] * g[2], z = Math.sqrt(z2), was = s.p;
    const [A, B, C] = s.x.map((x, j) => {
      const v = s.v[j], f = [0, 1, 2].map(c => x[c] + (v[c] * keep - (c === 2 && j < 2 ? GRAV * z * h : 0)) * h - (j < 2 ? w[c] : 0));
      return [0, 3, 6].map(c => (g[c] * f[0] + g[c + 1] * f[1] + g[c + 2] * f[2]) / z2);   /* in the charm's frame, from the pin */
    });
    const ra = (1 - m) * d * Math.cos(was[1]), rb = m * (d * Math.cos(was[1]) + L * Math.cos(was[2]));
    const p = clamp(Math.atan2(-ra * A[0] - rb * B[0] - k * C[2], -ra * A[2] - rb * B[2] + k * C[0]), -side * RAD, side * RAD), flat = v => [-v[0] * Math.sin(p) - v[2] * Math.cos(p), v[1]];
    let a = flat(A), b = flat(B);
    for (let r = 0; r < 4; r++) {
      const l = d / Math.hypot(...a); a = [a[0] * l, a[1] * l];
      const e = [b[0] - a[0], b[1] - a[1]], c = 1 - L / Math.hypot(...e); a = [a[0] + e[0] * c * m, a[1] + e[1] * c * m]; b = [b[0] - e[0] * c * (1 - m), b[1] - e[1] * c * (1 - m)];
    }
    const ta = clamp(Math.atan2(a[1], a[0]), 0, out * RAD), tb = clamp(Math.atan2(b[1] - d * Math.sin(ta), b[0] - d * Math.cos(ta)), Math.max(ta - fold * RAD, 0), ta + rise * RAD);
    s.p = clear(q, [p, ta, tb]);
    if (s.p[1] !== ta || s.p[2] !== tb) {   /* leaning on the gun it stays as it was, unless there is a way down: or, between two edges, it would shake */
      const down = ([p, a, b]) => { const u = lean(p, a, d), w = lean(p, b, L * m); return -g[2] * (u[0] + w[0]) - g[5] * (u[1] + w[1]) - g[8] * (u[2] + w[2]); }, as = [p, was[1], was[2]];
      if (down(as) >= down(s.p) && sunk(q, ...as).d <= TOUCH * 1.1) s.p = as;
    }
    const x = spots(g, w, s.p); let v = x.map((v, j) => v.map((c, o) => (c - s.x[j][o]) / h));
    s.leans = s.p[1] !== ta || s.p[2] !== tb;
    if (s.leans) {   /* against the gun: that takes speed from it, and gives it none but the gun's own */
      const by = spots(g, w, was), len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      v = v.map((u, j) => { const had = Math.hypot(s.v[j][0] * keep, s.v[j][1] * keep, s.v[j][2] * keep - (j < 2 ? GRAV * z * h : 0)) + len(by[j], s.x[j]) / h, now = Math.hypot(...u), f = RUB * Math.min(1, had / (now || 1)); return u.map(c => c * f); });
    }
    s.v = v; s.x = x;
    fast = Math.max(...s.p.map((v, j) => Math.abs(v - was[j]))) / h;
  }
  s.G = G; s.W = W;
  /* Done once it is where it rests, to less than can be seen; or has kept still somewhere else its hinges hold it. */
  const off = Math.max(...s.p.map((v, j) => Math.abs(v - rest[j])));
  if (!s.ref || Math.max(...s.p.map((v, j) => Math.abs(v - s.ref[j]))) > (s.leans ? 0.012 : 0.004)) { s.ref = s.p; s.still = 0; } else s.still += dt;
  s.alone = Math.max(...G.map((v, i) => Math.abs(v - G0[i]))) < 1e-7 ? (s.alone || 0) + dt : 0; s.held = off > 0.004;
  if (fast < 0.05 && !s.held || s.still > 0.25 || s.alone > LONG) s.on = false;
  return s.on;
}
const IDENT = [1, 0, 0, 0, 1, 0, 0, 0, 1], s2l1 = x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;

const CHARMS = {
  /* How far off the nearest of a body's faces a spot is, in inches. */
  _kcOff(hang, at) { return faceOf(hang, at).d; },
  async setCharms(S) {
    const it = this.item, gl = this.gl, list = [];
    for (const c of S.list) {
      const sh = c.shape, mesh = c.mesh || sh.mesh;
      const T = (t, o, none) => !t ? none : Array.isArray(t) ? this._px(t) : this._tex(t, o);
      const mats = await Promise.all(c.mats.map(async m => ({ m, P: charmParams(m, c.seed), tex: await Promise.all([T(m.t.c, { srgb: true }, this._white), T(m.t.r, {}, this._px([128, 0, 0, 0])), T(m.t.t, {}, this._white),
        T(m.t.d, { srgb: true }, this._white), T(m.t.n, {}, this._flat), T(m.t.a, {}, this._white), T(m.t.g, { nearest: true }, this._white)]) })));
      let seal = null;
      if (c.seal) {
        const at = c.mats.findIndex(m => m.seal), hex = RARE[c.seal.kit.ry];
        if (hex) mats[at].P.g_vColorTint = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);   /* its label takes the colour of the sticker's rarity */
        this._stkText(c.seal.src); seal = { at, mask: await this._tex(c.mats[at].seal), look: await this._stkLook(c.seal.shared, c.seal.kit, { o: [0, 0], s: 1, r: 0 }, {}) };
      }
      const { m, l, turn } = faceOf(c.hang, c.at), G = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]], F = m3mul(G, turn), Ft = add(m3mulv(G, c.at), [m[3], m[7], m[11]]);
      const q = { c, sh, mats, mesh, F, Ft, seal, half: l ? 1 : 0 };
      if (sh.swing && !c.pose && it.mesh.pos) this._kcRelief(it, q, S.counter);
      list.push(q);
      if (this.item !== it) return 0;
    }
    if (this.item !== it) return 0;
    if (S.liquid) this._lqSrc = S.liquid;
    if (list.length) await this.warm([...(list.some(q => q.seal) ? ['sticker'] : []), ...(S.liquid ? ['liquid'] : [])], [this._kcp || (this._kcp = this._start(GLOVE_VS, KC_FS))]);
    if (this.item !== it) return 0;
    this._kcDrop(it);
    for (const q of list) {
      const n = q.sh.nv, vao = gl.createVertexArray(), bufs = []; gl.bindVertexArray(vao);
      [[0, 0, 3], [2, n * 12, 3], [1, n * 24, 2], ...(q.sh.uv2 ? [[4, n * 32, 2]] : [])].forEach(([loc, at, k]) => { const b = gl.createBuffer(); bufs.push(b); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(q.mesh, at, n * k), gl.STATIC_DRAW); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, k, gl.FLOAT, false, 0, 0); });
      const ib = gl.createBuffer(); bufs.push(ib); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(q.mesh, n * (q.sh.uv2 ? 40 : 32), q.sh.ni), gl.STATIC_DRAW);
      gl.bindVertexArray(null); q.vao = vao; q.bufs = bufs;
    }
    it.kc = list.length ? list : null;
    if (it.kc) Object.assign(it.kc, { lq: !!this._lqSrc && list.some(q => q.mats.some(p => p.m.q)), seal: list.some(q => q.seal) });
    return list.length;
  },
  /* What a charm hangs against (reliefOf): the half of the gun it is on, and the StatTrak module if that is on it. Kept only
     where lying against it frees the charm as it hangs at rest; where it would not, better as the game has it than half in and askew. */
  _kcRelief(it, q, counter, all) {
    const { pos, idx, count, meta } = it.mesh, sh = q.sh, held = meta.held && meta.held.g, B = q.back = backOf(sh, q.mesh), soups = it.parts.map(p => {
      const f = p.rec.first || 0, n = p.rec.count ?? count, cut = held ? Math.min(p.rec.cut ?? n, n) : n;
      return { pos, idx, from: q.half ? f + cut : f, to: q.half ? f + n : f + cut };
    });
    const st = counter && this._st, m = meta.st;
    if (st && m && ((held && meta.held.st) || 0) === q.half) {
      const to = new Float32Array(st.nv * 3), [f, n] = st.parts.body; for (let i = 0; i < to.length; i += 3) for (let r = 0; r < 3; r++) to[i + r] = m[r * 4] * st.pos[i] + m[r * 4 + 1] * st.pos[i + 1] + m[r * 4 + 2] * st.pos[i + 2] + m[r * 4 + 3];
      soups.push({ pos: to, idx: st.idx, from: f, to: f + n });
    }
    let far = 0; for (let i = 0; i < B.length; i += 3) far = Math.max(far, Math.hypot(B[i], B[i + 2]));
    const of = all => reliefOf(soups, q.F, q.Ft, Math.hypot(sh.at[2][0], sh.at[2][2]) + far + CELL, sh.at[1], all);
    q.relief = of(true); if (all) return;
    const was = sunk(q, 0, 0, 0).d; if (was <= TOUCH) { q.relief = of(); return; }
    const whole = q.relief; q.relief = of(); const pose = clear(q, [0, 0, 0]); const part = q.relief; q.relief = whole;
    q.relief = sunk(q, ...pose).d > Math.max(2 * TOUCH, was / 4) ? null : part;
  },
  _kcDrop(it) {
    const gl = this.gl; if (!it || !it.kc) return;
    for (const q of it.kc) { gl.deleteVertexArray(q.vao); q.bufs.forEach(b => gl.deleteBuffer(b)); for (const p of q.mats) if (p.out) p.out.forEach(t => gl.deleteTexture(t)); }
    it.kc = null;
  },
  /* Each part's finished pair of textures, at its pattern number (see KC_FS). */
  _kcBake(q, res) {
    const gl = this.gl;
    for (const p of q.mats) {
      if (p.m.q || p.out && p.res === res) continue;
      if (!this._kcu) {
        const prog = this._kcp;
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(this._why(prog));
        gl.useProgram(prog); ['tC', 'tR', 'tT', 'tD'].forEach((n, i) => gl.uniform1i(gl.getUniformLocation(prog, n), i));
        this._kcu = {}; this._kcf = gl.createFramebuffer(); this._kcv = gl.createVertexArray();
      }
      const U = n => this._kcu[n] || (this._kcu[n] = gl.getUniformLocation(this._kcp, n)), P = p.P, on = k => p.m.on.includes(k), aniso = gl.getExtension('EXT_texture_filter_anisotropic');
      if (p.out) p.out.forEach(t => gl.deleteTexture(t));
      p.res = res; p.out = [gl.SRGB8_ALPHA8, gl.RGBA8].map(f => {
        const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(res)) + 1, f, res, res);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
        return t;
      });
      gl.useProgram(this._kcp); gl.bindFramebuffer(gl.FRAMEBUFFER, this._kcf);
      p.out.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0)); gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      for (let i = 0; i < 4; i++) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, p.tex[i]); }
      const h = P.g_fHueShift * Math.PI / 180, d = P.g_flDetailTexCoordRotation * Math.PI / 180, c = Math.cos(d), s = Math.sin(d), [sx, sy] = P.g_vDetailTexCoordScale, [ox, oy] = P.g_vDetailTexCoordOffset;
      gl.uniform4f(U('uA'), P.g_fContrast, P.g_fBrightness, P.g_fSaturation, on('F_ENABLE_ADJUSTMENTS') ? 1 : 0); gl.uniform2f(U('uH'), Math.cos(h), Math.sin(h));
      gl.uniform4f(U('uR'), P.g_fTextureRoughnessContrast, P.g_fTextureRoughnessBrightness, on('g_bMaskRoughnessAdjustmentsByTintMask') ? 1 : 0, p.m.t.d ? P.g_fDetailBlendFactor : 0);
      gl.uniform2fv(U('uM'), P.g_vMetalnessRemapRange); gl.uniform3fv(U('uT'), P.g_vColorTint.map(s2l1));
      gl.uniform4f(U('uDX'), sx * c, -sx * s, sy * s, sy * c); gl.uniform4f(U('uDO'), -0.5 * sx * (c - s) + ox + 0.5, -0.5 * sy * (s + c) + oy + 0.5, on('g_bMaskDetailTextureByTintMask') ? 1 : 0, P.g_nDetailBlendMode === 1 ? 1 : 0);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.viewport(0, 0, res, res); gl.bindVertexArray(this._kcv); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.enable(gl.DEPTH_TEST);
      p.out.forEach(t => { gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, t); gl.generateMipmap(gl.TEXTURE_2D); });
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
  },
  /* Let the charms swing for dt seconds when they are next placed; `swinging` says whether one is still at it.
     Never asked, a charm is always drawn at rest. */
  swing(dt) { this._kcBy = dt; },
  /* Where each bone of each charm stands under this view: [{ model, trans }] per bone, in the stage. */
  _kcPlace(v) {
    const it = this.item, dt = this._kcBy; this._kcBy = 0; if (dt) this.swinging = false;
    if (!it.kc) return;
    for (const q of it.kc) {
      const g = v.groups ? v.groups[q.half] : v, G = m3mul(g.model, q.F), Gt = add(m3mulv(g.model, q.Ft), g.trans), P = q.sh.at, put = (R, t) => ({ model: m3mul(G, R), trans: add(m3mulv(G, t), Gt) });
      if (q.c.pose) { q.at = P.map((_, i) => { const m = q.c.pose[i]; return put([m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]], [m[3], m[7], m[11]]); }); continue; }   /* a held pose instead: the charm alone, as its picture is taken */
      const p1 = P[1], p2 = P[2], rest = restAt(q, G); q.G = G;
      if (dt) this.swinging = swing(q, G, add(m3mulv(G, p1), Gt), dt, rest) || this.swinging;
      const [p, a, b] = q.sw && (q.sw.on || q.sw.held) ? q.sw.p : rest, [R1, R2] = [a, b].map(t => m3mul(turnAbout([0, 1, 0], p), turnAbout([1, 0, 0], t)));
      const t1 = sub(p1, m3mulv(R1, p1)), j = add(m3mulv(R1, p2), t1), t2 = sub(j, m3mulv(R2, p2));
      q.at = P.map((_, i) => i === 0 ? put(IDENT, [0, 0, 0]) : i === 1 ? put(R1, t1) : put(R2, t2));
    }
  },
  /* The corners of every charm as it stands (after _kcPlace): what the shadow maps and the canvas have to reach. */
  _kcCorners() {
    const out = [];
    for (const q of this.item.kc || []) { const b = q.at[2]; for (let i = 0; i < 8; i++) out.push(add(m3mulv(b.model, [0, 1, 2].map(k => i >> k & 1 ? q.sh.hi[k] : q.sh.lo[k])), b.trans)); }
    return out;
  },
  _kcRuns(q, put, each) {
    const gl = this.gl; gl.bindVertexArray(q.vao);
    q.sh.parts.forEach((runs, pi) => { if (each && each(q.mats[pi]) === false) return; for (const [first, n, bone] of runs) { put(q.at[bone]); gl.drawElements(gl.TRIANGLES, n, gl.UNSIGNED_SHORT, first * 2); } });
    gl.bindVertexArray(null);
  },
  _kcCast(putShadow) { for (const q of this.item.kc) this._kcRuns(q, putShadow); },
  _kcDraw(L, putLit) {
    const gl = this.gl, U = n => this.U(n), it = this.item;
    for (const q of it.kc) this._kcBake(q, L.charmRes);
    gl.useProgram(this.prog);
    gl.uniform1i(U('uBake'), 2); gl.uniform1f(U('uHasOcc'), 1); gl.uniform2f(U('uSt'), 0, 0); gl.uniform3f(U('uP2SScale'), 1, 1, 1); gl.uniform1f(U('uNrmMap'), L.normalMap);
    for (const q of it.kc) this._kcRuns(q, putLit, p => {
      if (p.m.q) return false;   /* drawn by _lqDraw */
      const P = p.P, on = k => p.m.on.includes(k);
      [[3, p.out[0]], [4, p.out[1]], [7, p.tex[4]], [8, p.tex[5]], [15, p.tex[6]]].forEach(([u, t]) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, t); });
      gl.uniform1f(U('uPearl'), P.g_flPearlescentScale); gl.uniform1f(U('uMetalBias'), P.g_flMetalnessTransitionBias);
      if (on('F_GLITTER')) gl.uniform4f(U('uGlit'), P.g_fGlitterIntensity * L.glitter, L.glitterView * P.g_fGlitterScale * P.g_flUvScale1, P.g_fGlitterRainbowSpread, P.g_fGlitterRainbowBalance); else gl.uniform4f(U('uGlit'), 0, 0, 0, 0);
      if (on('F_IRIDESCENCE')) gl.uniform3f(U('uIrid'), P.g_flIridescentScale, P.g_flIridescentStrength * L.irid, P.g_flIridescentHueShift); else gl.uniform3f(U('uIrid'), 0, 0, 0);
    });
  },
  /* The stickers sealed in slabs, as part of the sticker pass (SkinRenderer._stkDraw). */
  _kcSeal(putLit, bind, each) {
    const gl = this.gl, U = n => this.U(n); gl.uniform3f(U('uP2SScale'), 1, 1, 1); gl.uniform1f(U('uHasOcc'), 1);
    for (const q of this.item.kc) if (q.seal) {
      const p = q.mats[q.seal.at]; bind(7, p.tex[4]); bind(8, p.tex[5]); bind(11, q.seal.mask);
      each(() => this._kcRuns(q, putLit, o => o === p), [q.seal.look], this._px([0, 0, 0, 255]));
    }
  },
  /* The glass parts and the liquid in them, over the finished frame with a build of their own (liquid.fs.txt). At rest on a
     gun it lies level and barely stirred, and so it does in Valve's picture of it. */
  _lqDraw(L, v, putLit) {
    const gl = this.gl, U = n => this.U(n), P = v.viewProj, f0 = [P[3], P[7], P[11]], f = norm(f0), y = [P[1], P[5], P[9]], up = norm(sub(y, f.map(x => x * dot(y, f))));
    gl.uniform3fv(U('uCamF'), f); gl.uniform3fv(U('uCamU'), up);
    gl.uniform2f(U('uSt'), 0, 0); gl.uniform4f(U('uGlit'), 0, 0, 0, 0); gl.uniform3f(U('uIrid'), 0, 0, 0); gl.uniform1f(U('uPearl'), 0); gl.uniform1f(U('uMetalBias'), 0);
    gl.uniform3f(U('uP2SScale'), 1, 1, 1); gl.uniform1f(U('uNrmMap'), L.normalMap); gl.uniform1f(U('uHasOcc'), 0);
    const W = this.canvas.width, H = this.canvas.height;
    for (const bg of [0, 1]) for (const q of this.item.kc) this._kcRuns(q, putLit, p => {
      const Q = p.m.q, b = q.at[2]; if (!Q || Q.bg !== bg) return false;
      const { level, hue } = liquidAt(Q, q.c.seed), still = q.c.still || {};   /* bench: how stirred, and when */
      /* The game bends what is behind by 160 pixels of its own frame a unit, so how much of the
         ball that is goes by the player's screen and how near the camera stands. Set by distance,
         then, so that it looks one way from any camera of ours: as Valve's close picture of the
         lighter fits, and, on a gun, as a capture of one in the game does (craft 16182: the strap
         inside fills the glass). 0.03, for what stands behind an empty spot, is the picture's too. */
      const px = (q.c.pose ? 0.26 : 1.2) * (still.bend ?? 1) * (this._zoom || 1) / (dot(f0, b.trans) + P[15]);
      gl.uniform1f(U('uLqTime'), still.time ?? 1); gl.uniform4f(U('uLqBg'), 1 / W, 1 / H, bg, still.bg ?? 0.03); gl.uniform2f(U('uLqBend'), px * H / W, px);
      if (bg) {   /* what is behind this glass: the frame as it stands, what the glass holds included */
        gl.activeTexture(gl.TEXTURE1);
        if (!this._lqT || this._lqT.w !== W || this._lqT.h !== H) {
          if (this._lqT) gl.deleteTexture(this._lqT.t);
          const t = gl.createTexture(); this._lqT = { t, w: W, h: H }; gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, W, H);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        } else gl.bindTexture(gl.TEXTURE_2D, this._lqT.t);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, W, H);
      }
      [[3, p.tex[0]], [4, p.tex[1]], [7, p.tex[4]]].forEach(([u, t]) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, t); });
      gl.uniform3fv(U('uLqC'), add(m3mulv(b.model, Q.centre), b.trans)); gl.uniform3fv(U('uLqUp'), q.c.pose ? norm(b.model.slice(6)) : [0, 0, 1]);
      gl.uniform1f(U('uLqLevel'), level); gl.uniform1f(U('uLqHue'), hue); gl.uniform3fv(U('uLqCol'), Q.colour.map(s2l1)); gl.uniform3fv(U('uLqIn'), Q.bubble[0]); gl.uniform3fv(U('uLqOut'), Q.bubble[1]);
      for (const n in Q.n) gl.uniform1f(U('Q_' + n), Q.n[n]);
      gl.uniform1f(U('Q_g_flTestAgitation'), still.stir ? still.stir[bg ? 0 : 1] : Q.stir);
    });
    return true;
  },
};

return { charmParams, charmSunk, CHARMS }; })().CHARMS);


const KIT = { GLOVE3_LAYERS, GLOVE3_MAPS, GLOVE3_SRGB, GLOVE_VS, add, angleBasis, m3mulv, matchLook, scale };
const SiteRenderer = (() => {
/* The renderer as a page loads it: one item at a time, from the bundles tools/build_site.py
   writes, instead of the bench's whole catalogue. It is SkinRenderer with its three ways of
   reading the pack answered from those bundles; nothing about the drawing differs.

     const R = new SiteRenderer(canvas, '/r/1/');
     await R.open(7, 44);            // defindex, paint index: fetches what that item needs
     R.draw({ seed: 661, wear: 0.03 });

   A bundle is 'SKB1' | u32 length | JSON header | payload; the header's `files` gives each
   payload file as [offset, length, mime, 1 for a normal map sent as its two directions, the
   length of its transparency: a picture with any is sent as two, its colour and, straight after
   it, its transparency in grey. Safari gives no colour back where a picture is transparent,
   whatever it is asked (premultiplyAlpha below), and most of these are not looked at but read]. */


const RAW = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
const picture = (buf, at, len, type, two, alpha) => Object.assign(new Blob([new Uint8Array(buf, at, len)], { type }), { two, alpha: alpha ? new Blob([new Uint8Array(buf, at + len, alpha)], { type }) : null });
const inflateRaw = bytes => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();

/* A column of numbers stored as differences, zigzagged, low bytes then high bytes (build_site.py: planes). */
function column(b, at, n) {
  const out = new Int32Array(n);
  for (let i = 0, acc = 0; i < n; i++) { const z = b[at + i] | b[at + n + i] << 8; acc += (z >>> 1) ^ -(z & 1); out[i] = acc; }
  return out;
}
function columns(b, at, n, count, lo, hi, bits, read = column, how) {
  const out = new Float32Array(n * count), top = (1 << bits) - 1;
  for (let c = 0; c < count; c++) { const col = read(b, at + c * 2 * n, n, how), k = (hi[c] - lo[c]) / top; for (let i = 0; i < n; i++) out[i * count + c] = lo[c] + col[i] * k; }
  return out;
}
/* Normals stored as two columns, octahedral (build_site.py: octenc). */
function normals(b, at, n, bits, read = column, how) {
  const ox = read(b, at, n, how), oy = read(b, at + 2 * n, n, how), nrm = new Float32Array(n * 3), m = (1 << (bits - 1)) - 1;
  for (let i = 0; i < n; i++) {
    let x = ox[i] / m, y = oy[i] / m; const z = 1 - Math.abs(x) - Math.abs(y), t = Math.max(-z, 0);
    x += x >= 0 ? -t : t; y += y >= 0 ? -t : t; const l = Math.hypot(x, y, z);
    nrm[i * 3] = x / l; nrm[i * 3 + 1] = y / l; nrm[i * 3 + 2] = z / l;
  }
  return nrm;
}

/* Triangles: an index is either the next new vertex (0) or how far back from it. */
function triangles(b, at, idx) {
  for (let i = 0, next = 0; i < idx.length; i++) {
    let x = 0, s = 0, c; do { c = b[at++]; x |= (c & 127) << s; s += 7; } while (c & 128);
    idx[i] = x ? next - x : next++;
  }
}

/* What each corner is guessed from, worked out from the triangles alone (build_site.py: lay):
   a new one that closes a triangle on an edge (a, b) of one of the last few, whose third corner
   is o, from a + b - o; without one, from the middle of that edge; else from a, or the one before. */
const BACK = 16;
function guesses(idx, n) {
  const how = new Int32Array(n * 3).fill(-1);
  for (let i = 0, next = 0; i < idx.length; i += 3) for (let j = 0; j < 3; j++) {
    if (idx[i + j] !== next) continue;
    const at = next++ * 3; if (!j) continue;
    const a = how[at] = idx[i]; if (j === 1) continue;
    const b = how[at + 1] = idx[i + 1];
    for (let t = i - 3, end = Math.max(0, i - 3 * BACK); t >= end; t -= 3) {
      const x = idx[t], y = idx[t + 1], z = idx[t + 2], o = x === a ? (y === b ? z : z === b ? y : -1) : y === a ? (x === b ? z : z === b ? x : -1) : z === a ? (x === b ? y : y === b ? x : -1) : -1;
      if (o >= 0) { how[at + 2] = o; break; }
    }
  }
  return how;
}
/* A column stored as what those guesses leave over (build_site.py: guessed). */
function unguess(b, at, n, how) {
  const v = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const z = b[at + i] | b[at + n + i] << 8, p = how[i * 3], q = how[i * 3 + 1], o = how[i * 3 + 2];
    v[i] = ((i ? p < 0 ? v[i - 1] : q < 0 ? v[p] : o < 0 ? (v[p] + v[q]) >> 1 : v[p] + v[q] - v[o] : 0) + ((z >>> 1) ^ -(z & 1))) << 16 >> 16;
  }
  return v;
}
/* Positions on one step for all three axes, the longest side of the box having all the bits (build_site.py: even). */
function spread(b, at, n, how, lo, hi, bits) {
  const out = new Float32Array(n * 3), k = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / ((1 << bits) - 1);
  for (let c = 0; c < 3; c++) { const col = unguess(b, at + c * 2 * n, n, how); for (let i = 0; i < n; i++) out[i * 3 + c] = lo[c] + col[i] * k; }
  return out;
}

/* The one program of shadeMap and shadeLay: along a row and then down a column, a Gaussian over how much of the item is
   there (the first reads depths: anything nearer than the far plane is the item), and last the
   shadow itself, drawn back up to the canvas's size and shifted down. */
const SHADE_VS = `#version 300 es
void main(){ gl_Position=vec4(vec2(gl_VertexID==1?3.0:-1.0,gl_VertexID==2?3.0:-1.0),0.0,1.0); }`;
const SHADE_FS = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D t; uniform ivec2 uStep; uniform float uSoft, uDark; uniform vec4 uDown; out vec4 c;
void main(){
if(uDark>0.0){ c=vec4(0.0,0.0,0.0,texture(t,(gl_FragCoord.xy+uDown.zw)*uDown.xy).r*uDark); return; }
  ivec2 p=ivec2(gl_FragCoord.xy), m=textureSize(t,0)-1; float a=0.0, s=0.0;
  for(int i=-14;i<=14;i++){ ivec2 q=p+uStep*i; float w=exp(-0.5*float(i*i)/(uSoft*uSoft)); s+=w; if(q!=clamp(q,ivec2(0),m)) continue; float v=texelFetch(t,q,0).r; a+=w*(uStep.x>0?(v<1.0?1.0:0.0):v); }
  c=vec4(a/s);
}`;

const KEEP = 8;   /* items: see _sweep */
const NEAR = 0.25;   /* inches: see hangs */

class SiteRenderer extends SkinRenderer {
  constructor(canvas, base) {
    super(canvas, base, { weapons: {}, kits: {}, shared: {} }, {}, {}, { split: true, handOver: true });
    /* WebGL worked out by the processor is a dozen frames a second, and the page stands still for a second at a time meanwhile. A browser
       does not own up to it when asked for a context without one (failIfMajorPerformanceCaveat), but the name says. */
    const plain = String(this.gl.getParameter(this.gl.RENDERER)), dbg = /^WebKit/.test(plain) && this.gl.getExtension('WEBGL_debug_renderer_info');
    if (/swiftshader|llvmpipe|softpipe|software|basic render/i.test(dbg ? this.gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : plain)) throw new Error('no graphics card');
    this._uses = new Set(); this._recent = [this._uses];
    this.base = base; this.files = new Map(); this.bytes = 0; this._got = new Map(); this._urls = {}; this.paint = {}; this.rig2 = {}; this.era = {};
    /* what puts a normal map, or a picture sent as two, back together (_put): started now, to be ready by the time the first one is in */
    const gl = this.gl;
    const p = this._join = gl.createProgram(); this._joinFb = gl.createFramebuffer();
    for (const [type, src] of [[gl.VERTEX_SHADER, `#version 300 es
void main(){ gl_Position=vec4(vec2(gl_VertexID==1?3.0:-1.0,gl_VertexID==2?3.0:-1.0),0.0,1.0); }`], [gl.FRAGMENT_SHADER, `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D t; uniform int alpha; uniform vec2 size; out vec4 c;
void main(){ ivec2 p=ivec2(gl_FragCoord.xy); if(alpha>0){ float a=texture(t,gl_FragCoord.xy/size).r; if(alpha>1) a=a<3.5/255.0?0.0:a>251.5/255.0?1.0:a; c=vec4(a); return; } vec2 n=vec2(texelFetch(t,p,0).r,texelFetch(t,p+ivec2(0,textureSize(t,0).y/2),0).r), d=n*2.0-1.0; c=vec4(n,sqrt(max(0.0,1.0-dot(d,d)))*0.5+0.5,1.0); }`]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
    gl.linkProgram(p);
    this._shd = this._start(SHADE_VS, SHADE_FS);   /* the shadow under the item (shadeMap): ready long before it is asked for */
  }
  /* The soft shadow the item casts on the stage, laid under it: what CSS would draw as
     drop-shadow(0 <down> <soft> rgb(0 0 0 / <dark>)), in device pixels. A browser works that filter
     out again over the whole canvas at every refresh, moving or not; this is worked out once a
     frame, from the item's outline at a small size, and from as much of it past the canvas's edges
     as still casts a shadow within them. draw calls both halves, given `shade`. */
  shadeMap({ soft, down }, v, st, charms) {
    const gl = this.gl, k = Math.max(soft / 5, 1), W = this.canvas.width, H = this.canvas.height, e = Math.ceil(2.6 * soft + down), w = Math.ceil((W + 2 * e) / k), h = Math.ceil((H + 2 * e) / k), P = v.viewProj.slice();
    for (let c = 0; c < 16; c += 4) { P[c] *= W / (W + 2 * e); P[c + 1] *= H / (H + 2 * e); }
    let S = this._shade;
    if (!S || S.w !== w || S.h !== h) {
      if (S) { S.t.forEach(t => gl.deleteTexture(t)); S.fb.forEach(f => gl.deleteFramebuffer(f)); }
      S = this._shade = { w, h, t: [], fb: [] }; gl.activeTexture(gl.TEXTURE7);
      for (const [fmt, at, how] of [[gl.DEPTH_COMPONENT16, gl.DEPTH_ATTACHMENT, gl.NEAREST], [gl.R8, gl.COLOR_ATTACHMENT0, gl.NEAREST], [gl.R8, gl.COLOR_ATTACHMENT0, gl.LINEAR]]) {
        const t = gl.createTexture(), f = gl.createFramebuffer(); S.t.push(t); S.fb.push(f); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
        for (const [n, x] of [[gl.TEXTURE_MIN_FILTER, how], [gl.TEXTURE_MAG_FILTER, how], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, n, x);
        gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, at, gl.TEXTURE_2D, t, 0);
      }
    }
    gl.viewport(0, 0, w, h); gl.bindFramebuffer(gl.FRAMEBUFFER, S.fb[0]); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    S.down = [1 / (W + 2 * e), 1 / (H + 2 * e), e, e + down];
    gl.useProgram(this.sprog); gl.uniformMatrix4fv(this._su.vp, false, P); this._cast(v, st, charms);
    this._shadeRun(0, 1, soft / k, 1, 0); this._shadeRun(1, 2, soft / k, 0, 1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  shadeLay({ dark }) {
    const gl = this.gl; gl.enable(gl.BLEND); gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);   /* under what is there */
    this._shadeRun(2, 0, 0, 0, 0, dark); gl.disable(gl.BLEND);
  }
  _shadeRun(from, to, soft, x, y, dark = 0) {
    const gl = this.gl, S = this._shade, p = this._shd, U = p.u || (p.u = Object.fromEntries(['t', 'uStep', 'uSoft', 'uDown', 'uDark'].map(n => [n, gl.getUniformLocation(p, n)])));
    gl.useProgram(p); gl.bindVertexArray(null); gl.disable(gl.DEPTH_TEST); gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, S.t[from]); if (to) gl.bindFramebuffer(gl.FRAMEBUFFER, S.fb[to]);
    gl.uniform1i(U.t, 7); gl.uniform2i(U.uStep, x, y); gl.uniform1f(U.uSoft, soft); gl.uniform1f(U.uDark, dark); gl.uniform4fv(U.uDown, S.down || [0, 0, 0, 0]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  /* From the item's own frame to the icon's, at this turn: the four rows of a matrix over x, y, z, 1, for a pair held apart one matrix a half. */
  _rows(aspect, turn) {
    const it = this.item, v = this._turn(this.iconView(it.weaponKey, aspect), turn, it.mesh), P = v.viewProj;
    return (v.groups || [v]).map(({ model: M, trans: T }) => [0, 1, 2, 3].map(r => [0, 3, 6].map(c => P[r] * M[c] + P[4 + r] * M[c + 1] + P[8 + r] * M[c + 2]).concat(P[r] * T[0] + P[4 + r] * T[1] + P[8 + r] * T[2] + P[12 + r])));
  }
  /* The point of the item that is seen at (x, y) of the icon's frame, or where nothing is, the one nearest to there: its place in the
     item's own frame, and which half of a pair it is on. Some 20,000 triangles, a millisecond or two. */
  pick(aspect, turn, [x, y]) {
    const it = this.item, m = it.mesh, R = this._rows(aspect, turn); if (!m.pos) return null;
    const p = m.shape && m.shape.at ? m.shape.p : m.pos, n = p.length / 3, ix = m.idx, X = new Float32Array(n), Y = new Float32Array(n), W = new Float32Array(n), side = new Uint8Array(n);
    if (R[1]) for (const { rec } of it.parts) { const f = rec.first || 0, c = rec.count ?? m.count; for (let t = f + Math.min(rec.cut ?? c, c); t < f + c; t++) side[ix[t]] = 1; }
    for (let i = 0; i < n; i++) {
      const [a, b, , c] = R[side[i]], u = p[i * 3], v = p[i * 3 + 1], z = p[i * 3 + 2], w = W[i] = c[0] * u + c[1] * v + c[2] * z + c[3];
      X[i] = (a[0] * u + a[1] * v + a[2] * z + a[3]) / w - x; Y[i] = (b[0] * u + b[1] * v + b[2] * z + b[3]) / w - y;
    }
    let deep = Infinity, far = Infinity, got = null;   /* far: how far off the nearest edge is, until something is found at the spot itself */
    const edge = (i, j) => {
      const u = X[j] - X[i], v = Y[j] - Y[i], t = Math.min(Math.max(-(X[i] * u + Y[i] * v) / (u * u + v * v || 1), 0), 1), d = Math.hypot(X[i] + u * t, Y[i] + v * t);
      if (d < far) { far = d; got = [[i, 1 - t], [j, t]]; }
    };
    for (let t = 0; t < ix.length; t += 3) {
      const i = ix[t], j = ix[t + 1], k = ix[t + 2];
      if (X[i] > far && X[j] > far && X[k] > far || X[i] < -far && X[j] < -far && X[k] < -far || Y[i] > far && Y[j] > far && Y[k] > far || Y[i] < -far && Y[j] < -far && Y[k] < -far) continue;
      const a = X[j] * Y[k] - X[k] * Y[j], b = X[k] * Y[i] - X[i] * Y[k], c = X[i] * Y[j] - X[j] * Y[i];
      if ((a < 0 || b < 0 || c < 0) && (a > 0 || b > 0 || c > 0) || !(a + b + c)) { if (far) { edge(i, j); edge(j, k); edge(k, i); } continue; }
      const w = (a + b + c) / (a / W[i] + b / W[j] + c / W[k]); far = 0;
      if (w < deep) { deep = w; got = [[i, a], [j, b], [k, c]]; }
    }
    if (!got) return null;
    const sum = got.reduce((o, [i, a]) => o + a / W[i], 0);
    return { g: side[got[0][0]], at: [0, 1, 2].map(o => got.reduce((v, [i, a]) => v + a / W[i] * p[i * 3 + o], 0) / sum) };
  }
  /* Where such a point is in the icon's frame at another turn. */
  seen(aspect, turn, { g, at: q }) { const R = this._rows(aspect, turn), [x, y, , w] = (R[g] || R[0]).map(r => r[0] * q[0] + r[1] * q[1] + r[2] * q[2] + r[3]); return [x / w, y / w]; }
  /* priority low: these never compete with what the page itself is waiting for */
  _get(url, as) {
    this._uses.add(url); const p = this._got.get(url); if (p) return p;
    return this._keep(this._got, url, fetch(this.base + url, { priority: 'low' }).then(r => { if (!r.ok) throw new Error(url + ' ' + r.status); return as === 'json' ? r.json() : as === 'text' ? r.text() : r.arrayBuffer(); })
        .then(v => { this.bytes += v.byteLength || 0; return v; }));
  }
  _have(name) { this._uses.add(name); return this.files.has(name); }
  _mesh(key, body, old) { this._uses.add('mesh ' + key + '|' + (body || '') + (old ? '|old' : '')); return super._mesh(key, body, old); }
  _posVao(mesh, pm) { this._uses.add('mesh pos|' + pm.file); return super._posVao(mesh, pm); }
  /* What the last few items were drawn from is kept, compressed as it came, and their shapes on the graphics card, so that going back
     and forth between them costs nothing. Anything only older ones used goes: the browser's own cache has the files. */
  _sweep() {
    while (this._recent.length > KEEP) this._recent.shift();
    const keep = new Set(this._recent.flatMap(s => [...s]));
    for (const m of [this._got, this.files]) for (const k of m.keys()) if (!keep.has(k)) m.delete(k);
    for (const k of this.meshes.keys()) if (!keep.has('mesh ' + k)) this._lose(k);
  }
  async _lose(id) {
    const gl = this.gl, p = this.meshes.get(id); this.meshes.delete(id); const m = await Promise.resolve(p).catch(() => null); if (!m) return;
    if (!m.vao) return gl.deleteVertexArray(m);
    for (const v of [m.vao, m.stkVao, m.stkGap && m.stkGap.vao]) if (v) gl.deleteVertexArray(v);
    for (const b of [...m.bufs, m.ib]) gl.deleteBuffer(b);
  }
  async _bundle(url) {
    const buf = await this._get(url), n = new DataView(buf).getUint32(4, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n)));
    /* a texture goes by its own name, the same in every bundle that carries it; a bundle's mesh or scene picture is that bundle's */
    for (const [name, [at, len, type, two, alpha]] of Object.entries(head.files)) {
      const id = name.includes('.') ? name : url + '#' + name;
      if (!this._have(id)) this.files.set(id, picture(buf, 8 + n + at, len, type, two, alpha));
    }
    return head;
  }
  /* Fetch what one item needs and make it the current item. `on` hears 'files' when the last byte is in.
     want.stattrak: the item is StatTrak, so its counter (one bundle for every weapon) comes too.
     One asked for after this one takes its place, however late this one's files are: then nothing is set, and this comes to false.
     Files come side by side, but items are set one after the other, or an earlier one's could end up the one drawn. */
  async open(defindex, paintindex, on, want = {}) {
    const mine = this._asked = (this._asked || 0) + 1, gone = () => mine !== this._asked;
    this._recent.push(this._uses = new Set());
    const m = await this._get('i/' + defindex + '_' + paintindex + '.json', 'json');
    if (on) on('list');
    /* the builds of the program this item is drawn with (b, l, m, f: see SkinRenderer._use) start compiling while its files come in */
    const warm = [this.warm([...(m.n || 'f')].map(c => ({ b: 'bake', l: 'light', m: 'mixed', f: 'full', g: 'glove' })[c]))];
    if (m.n === 'g' && !m.g) warm.push(this.warmGlove());   /* an older glove finish: our own compositor, the one program for them all */
    const st = want.stattrak && m.t && !this._st ? this._bundle(m.t).catch(() => null) : null;   /* the item is drawn without it if it does not come */
    const [s, w, k] = await Promise.all([this._bundle(m.s), this._bundle(m.w), this._bundle(m.k), m.p ? this._get(m.p) : null, m.o ? this._bundle(m.o) : null, m.g ? this._get(m.g, 'text') : null, st]);
    if (on) on('files');
    const before = this._setting; let done; this._setting = new Promise(r => { done = r; });
    try { await before; if (gone()) return false; await this._set({ m, s, w, k, st, want, warm }); } finally { done(); }
    if (gone()) return false;
    this._sweep(); await Promise.all(warm); return !gone();
  }
  async _set({ m, s, w, k, st, want, warm }) {
    const key = w.key, C = this.catalog;
    /* a body first drawn under a finish that projects nothing was built without its spray positions: build it again with them */
    const id = key + '|' + w.body, had = this._urls[id];
    if (m.p && had && !had.p && this.meshes.has(id)) await this._lose(id);
    this._urls[id] = had && had.p && !m.p ? Object.assign({}, m, { p: had.p }) : m;
    this._scenePic = m.s + '#env';
    C.weapons[key] = Object.assign({}, w.weapon, { bodies: Object.assign({}, C.weapons[key] && C.weapons[key].bodies, w.weapon.bodies) });
    if (m.o) { const o = await this._bundle(m.o); C.weapons[key].bodies[w.body].old = Object.assign({ site: m.o }, o.old); }
    C.kits[k.id] = k.kit;
    /* a glove is drawn from its finish's own compositor textures alone: the older palette maps are not sent */
    if (w.weapon.cls === 'glove') { C.weapons[key].bodies[w.body].parts.forEach(p => { p.tex = {}; }); C.kits[k.id] = Object.assign({}, k.kit, { ao: null, pattern: null, masks: null }); }
    C.shared = Object.assign({}, s.shared, { grunge: null });   /* CS:GO's grime picture: read by nothing the game's own shading draws */
    if (k.paint) this.paint[k.id] = k.paint; if (w.rig) this.rig2[key] = w.rig; if (w.cams) this.cams[key] = w.cams; if (w.fits) this.fits[key] = w.fits;
    Object.assign(this.era, w.era);
    if (m.g) {   /* a newer glove finish: the game's own compositor, started compiling the moment its source is in */
      const fs = k.kit.glove3.fs, src = this._get(m.g, 'text');
      this._g3src = Object.assign(this._g3src || {}, { [fs]: src }); warm.push(src.then(t => this.warmGlove(fs, t)));
    }
    if (!this._env) await this._sceneFrom(s.scene);
    await this.setItem(key, String(k.id)); this.item.counter = !!want.stattrak;
    /* a weapon's composite is drawn over the weapon's before it, and a glove's over the glove's; the other kind's goes before this one's is made */
    const other = this.item.glove ? '_bt' : '_gb'; (this[other] || []).forEach(t => t && (t.out || t.tex || []).forEach(x => this.gl.deleteTexture(x))); this[other] = null;
    const sh = st && await st;
    if (sh) await this.setStatTrak({ mesh: await this.files.get(m.t + '#mesh').arrayBuffer(), layout: sh.mesh, materials: sh.materials, tex: sh.tex });
  }
  async _bitmap(name) {
    const [file, cut] = name.split('#'), blob = this.files.get(file);
    if (!blob) throw new Error('texture ' + file + ' is in no bundle');
    const [i, S] = (cut || '').split(':').map(Number), read = b => cut ? createImageBitmap(b, 0, i * S, S, S, RAW) : createImageBitmap(b, RAW);
    const [bmp, alpha] = await Promise.all([read(blob), blob.alpha && read(blob.alpha)]);
    if (alpha) alpha.ends = blob.ends;
    return Object.assign(bmp, { alpha });
  }
  /* A normal map comes as its two directions, one over the other in a single channel: drawn into
     the texture as the picture it stands for, the third direction worked out from the two. */
  _fill(t, name, bmp, srgb) {
    const gl = this.gl, blob = this.files.get(name);
    if (!blob || !blob.two) { super._fill(t, name, bmp, srgb); if (bmp.alpha) this._put(t, bmp.alpha, undefined, bmp); return; }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, bmp.width, bmp.height >> 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); this._put(t, bmp, -1);
  }
  _fillLayer(t, bmp, i) { super._fillLayer(t, bmp, i); if (bmp.alpha) this._put(t, bmp.alpha, i); }
  /* Draw what a grey picture stands for into a texture: its transparency, into that channel alone
     (the colour, already there, stays to the bit), where it says `ends` with the all but clear and the all but
     solid made quite so, as a sticker's shape has to be; or, layer -1, a normal map's two directions.
     layer: which of an array's, where it is one. */
  _put(t, grey, layer, { width: W, height: H } = grey) {   /* W, H: the texture's own size, where its transparency came smaller */
    const gl = this.gl, p = this._join, two = layer === -1, flat = two || layer === undefined, kind = flat ? gl.TEXTURE_2D : gl.TEXTURE_2D_ARRAY, raw = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, raw);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, grey);
    const how = W === grey.width ? gl.NEAREST : gl.LINEAR; gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, how); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, how);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    const at = x => flat ? gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, x, 0) : gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, x, 0, layer);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._joinFb); at(t);
    gl.viewport(0, 0, W, two ? H >> 1 : H); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.bindVertexArray(null);
    gl.useProgram(p); gl.uniform1i(gl.getUniformLocation(p, 't'), 7); gl.uniform1i(gl.getUniformLocation(p, 'alpha'), two ? 0 : grey.ends ? 2 : 1); gl.uniform2f(gl.getUniformLocation(p, 'size'), W, H);
    gl.colorMask(two, two, two, true); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.colorMask(true, true, true, true);
    at(null);   /* or it would live on here after its item has let go of it */
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteTexture(raw); gl.bindTexture(kind, t); if (!two) grey.close();
  }
  /* A body as build_site.py packs it: its corners in the order the triangles first name them, so
     an index is either "the next new corner" (0) or how far back from it, and each corner what
     the guess from a triangle next to it leaves over. */
  async _meshArrays(key, body, meta, old) {
    const m2 = this._urls[key + '|' + body], blob = this.files.get((old ? meta.site : m2.w) + '#mesh');
    const b = new Uint8Array(await inflateRaw(await blob.arrayBuffer())), NV = meta.nv, NI = meta.nt * 3, [pb, ub, nb] = meta.q;
    const idx = NV > 65535 ? new Uint32Array(NI) : new Uint16Array(NI); triangles(b, NV * 14, idx);
    const how = guesses(idx, NV);
    const pos = spread(b, 0, NV, how, meta.pmin, meta.pmax, pb), uv = columns(b, NV * 6, NV, 2, meta.umin, meta.umax, ub, unguess, how), nrm = normals(b, NV * 10, NV, nb, unguess, how);
    let obj = null;   /* the positions a spray is projected from are the bind pose's: an earlier pose of the same body shares them */
    if (m2.p) obj = spread(new Uint8Array(await inflateRaw(await this._get(m2.p))), 0, NV, how, meta.omin, meta.omax, pb);
    return { pos, uv, nrm, obj, idx, wide: NV > 65535 };
  }
  /* Here a look only ever changes the light: the paint is composited once and lit by both. */
  _paintOf() { return null; }
  _bake(it, ...a) {
    if (it.spent && !this._bakeFresh(it, a[1])) throw new Error('the paint was asked for again after its pictures were let go');
    return super._bake(it, ...a);
  }
  /* Let go of every picture that only the paint was made from. An item here is drawn at its one
     seed and wear, so once its paint is composited (_bake, _gloveBake, a charm's _kcBake) the
     pattern, wear, grime and masks are never read again, and they are most of what an item holds
     on the graphics card. What still lights it stays: a part's own relief and occlusion, and all
     that an unpainted part is made of; and all that a painted part is made of where it cannot be
     composited ahead (the Negev, whose finishes _bake hands back). The files stay too, compressed
     as they came, for the next item to decode again. Not while a sticker or a charm is on its way: one may share a picture. */
  spend() {
    if (this.item.busy) { this.item.busy = 2; return; }   /* its pictures are being read again (sharpen), which lets go of them after */
    const it = this.item, gl = this.gl, none = [this._white, this._flat], T = this._bt || [], had = new Set(it.tex), drop = t => { gl.deleteTexture(t); if (t._key) this.textures.delete(t._key); };
    let raw = false;
    it.parts.forEach((p, i) => {
      const done = T[i] && T[i].live && T[i].owner === it, reads = it.glove ? [] : done ? [p.tex[8] === this._white ? 0 : 8, 7] : [0, 1, 6, 7];
      if (!it.glove && p.rec.paint && !done) { raw = true; return; }
      p.tex = p.tex.map((t, n) => reads.includes(n) || none.includes(t) ? t : this._white);
    });
    if (!raw) it.grunge2 = null;
    if (it.g2tex) it.g2tex = []; if (it.g3) it.g3.tex = [];
    for (const p of (it.kc || []).flatMap(q => q.mats)) if (p.out) p.tex = p.tex.map((t, n) => { if (n > 3) return t; had.add(t); return this._white; });
    it.tex = it.parts.flatMap(p => p.tex).concat(it.grunge2 || [], it.glit || []);
    const keep = new Set(none.concat(it.tex, (it.kc || []).flatMap(q => q.mats.flatMap(p => p.tex).concat(q.seal ? [q.seal.mask, ...q.seal.look.tex] : [])), it.stk ? [it.stk.scratch, ...it.stk.masks, ...it.stk.list.flatMap(s => s.tex)] : [], this._st ? Object.values(this._st.tex) : []));
    for (const t of had) if (t && !keep.has(t) && !String(t._key || 'px|').startsWith('px|')) drop(t);
    /* and what the composite was worked out in, or was left in by an item of more parts */
    if (this._bs) { this._bs.t.forEach(drop); this._bs = null; }
    this._bt = T.map(t => { if (t && t.owner === it && t.live) return t; if (t && t.out) t.out.forEach(drop); return undefined; });
    it.spent = true;
  }
  /* The current item's own artwork at the size the game has it (build_site.py: h/), which the first frame is not made to wait for.
     buf: that file, or its promise. The paint is composited again from it in one go, at the size it last was, and everything the item
     wears stays on; until then the item is drawn as it was. Comes to true if the next frame will look different: an item asked for
     meanwhile, or one that was sharpened before, is left alone. */
  async sharpen(buf) {
    const mine = this._asked, it = this.item; if (!it || it.sharp || it.glove || !it.drew) return false;
    it.sharp = true; const file = await Promise.resolve(buf).catch(e => { it.sharp = false; throw e; }), before = this._setting; let done, owed = false; this._setting = new Promise(r => { done = r; });
    try {
      await before; if (mine !== this._asked || this.item !== it) return false;
      const url = 'h/' + it.kitId; this._got.set(url, Promise.resolve(file)); const h = await this._bundle(url), kits = this.catalog.kits, plain = kits[it.kitId], old = it.tex; owed = it.spent; it.busy = true;
      kits[it.kitId] = Object.assign({}, plain, h.kit);
      try { await this.setItem(it.weaponKey, it.kitId, it); } finally { kits[it.kitId] = plain; }
      it.tex = it.tex.concat(old); it.spent = false; it._bk = null;
      this._baking = true; try { this.draw(it.drew); } finally { this._baking = false; }
      return true;
    } catch (e) { it.sharp = false; throw e; } finally { owed = owed || it.busy === 2; it.busy = false; if (owed && !it.spent && this.item === it) this.spend(); done(); }
  }
  draw(o) { if (this.item) this.item.drew = o; return super.draw(o); }   /* its seed, wear and look, for sharpen */
  /* The current item's shape on the hand, where it has one (a glove: SkinRenderer._shape): its
     own small file, asked for once the item is on screen and before the view can be. */
  held() {
    const mesh = this.item && this.item.mesh, h = mesh && mesh.meta.held;
    if (!h || !h.url || !mesh.rest || mesh.shape) return Promise.resolve();
    return mesh._held || (mesh._held = this._get(h.url).then(inflateRaw).then(buf => {
      const b = new Uint8Array(buf), NV = mesh.meta.nv, [pb, , nb] = mesh.meta.q;
      mesh.shape = { q: columns(b, 0, NV, 3, h.min, h.max, pb), n: normals(b, NV * 6, NV, nb), at: 0 };
    }).catch(e => { mesh._held = null; throw e; }));
  }
  /* The current item's stickers (SkinRenderer.setStickers): its body's slots, second UV set and
     mask, what every sticker shares (the game's sticker block among it) and each sticker's own
     pictures - asked for once the item is on screen, by an item that wears one.
     list: [{ slot, id, wear, rot, x, y }]. A sticker whose material is not on the site is left
     out. Resolves to how many are drawn. */
  async stickers(list) {
    const it = this.item, m = it && this._urls[it.weaponKey + '|' + it.body];
    if (!m || !m.x || !list || !list.length) return 0;
    const bu = m.x[0], [b, { src, shared, kits }] = await Promise.all([this._bundle(bu), this._kits(m.x, list)]);
    if (this.item !== it) return 0;
    const mesh = it.mesh;
    if (!mesh._uv2) mesh._uv2 = columns(new Uint8Array(await inflateRaw(await this.files.get(bu + '#uv2').arrayBuffer())), 0, mesh.meta.nv, 2, [b.lo, b.lo], [b.hi, b.hi], b.bits);
    if (b.gap && !mesh._gap) { const raw = await inflateRaw(await this.files.get(bu + '#gap').arrayBuffer()), [nv, nt] = b.gap; mesh._gap = { rows: new Float32Array(raw, 0, nv * 8), idx: new Uint16Array(raw, nv * 32, nt * 3) }; }
    if (this.item !== it) return 0;
    return this.setStickers({ src, uv2: mesh._uv2, gap: mesh._gap, homes: b.homes, masks: b.mask, pm: b.pm, shared, list: list.map((s, i) => Object.assign({ kit: kits[i] }, s)) });
  }
  /* These stickers' records, the game's sticker block, and what it reads for them: -> { src, shared, kits }, a kit null where there is none. */
  async _kits([, fu, ver], list) {
    const [src, kits] = await Promise.all([this._get(fu, 'text'), Promise.all(list.map(s => this._get('s/' + s.id + '.json?v=' + ver, 'json').catch(() => null)))]);
    /* a sticker's pictures are files of their own: its variants (foil, holo, gold) mostly share them */
    /* the game's sticker block: its first line says what it wants set, and names the two pictures any sticker may need */
    const shared = JSON.parse(src.slice(2, src.indexOf('\n'))), glitter = shared.flags.indexOf('g_bGlitterSticker0'), names = new Set();
    kits.forEach((k, i) => {
      if (!k) return;
      for (const f of 'cnxhg') if (k[f]) names.add(k[f]);
      if (!k.g && k.f >> glitter & 1) names.add(shared.glit);
      if (list[i].wear > 0) names.add(shared.scratch);
    });
    await Promise.all([...names].filter(n => !this._have(n)).map(async n => {
      const buf = await this._get('s/t/' + n), a = +(/[?&]a=(\d+)/.exec(n) || [0, 0])[1];
      this.files.set(n, Object.assign(picture(buf, 0, buf.byteLength - a, 'image/' + n.split('?')[0].split('.').pop(), 0, a), { ends: n.includes('.c.') }));
    }));
    return { src, shared, kits };
  }
  /* Could these charms hang where they are said to? The game puts one on a face of the gun, and has a list of those (c/w/): a real one is
     within a tenth of an inch of one (274 of them: the furthest 0.08). list: the item's own, not yet open. No answer is no objection. */
  async hangs(list, charms) {
    if (!charms.length) return true; if (!list.c) return false;
    const faces = await this._get(list.c[0], 'json').catch(() => null);
    return !faces || charms.every(c => !c.at || Object.values(faces).some(b => this._kcOff(b, c.at) <= NEAR));
  }
  /* The current item's charms (charms.js): each one's record, shape and pictures, asked for once the item is on screen.
     list: [{ id, at: [x, y, z] or null, seed, seal: for a sticker slab, the sticker in it }]. One that is not on the site is left out. Resolves to how many hang. */
  async charms(list) {
    const it = this.item, m = it && this._urls[it.weaponKey + '|' + it.body], body = it && it.mesh.meta.kc;
    if (!m || !m.c || !body || !list || !list.length) return 0;
    const hang = this._get(m.c[0], 'json');   /* where one may hang on this gun; read below, with the first charm */
    const got = await Promise.all(list.map(async c => {
      const r = await this._get('c/' + c.id + '.json?v=' + m.c[1], 'json').catch(() => null); if (!r) return null;
      const fs = r.fs && this._get(r.fs, 'text'), seal = c.seal && m.x && this._kits(m.x, [{ id: c.seal }]);   /* a lighter's liquid; a slab's sticker */
      const [h] = await Promise.all([this._bundle(r.m), ...r.mats.flatMap(q => [...Object.values(q.t), q.seal]).filter(t => typeof t === 'string' && !this._have(t))
        .map(async t => this.files.set(t, new Blob([await this._get('c/t/' + t)], { type: 'image/' + t.split('?')[0].split('.').pop() })))]);
      const b = new Uint8Array(await inflateRaw(await this.files.get(r.m + '#mesh').arrayBuffer())), n = h.nv, [pb, ub, nb] = h.q, at = h.uv2 ? 40 : 32, out = new ArrayBuffer(n * at + h.ni * 2);
      new Float32Array(out, 0, n * 3).set(columns(b, 0, n, 3, h.pmin, h.pmax, pb)); new Float32Array(out, n * 12, n * 3).set(normals(b, n * 10, n, nb)); new Float32Array(out, n * 24, n * 2).set(columns(b, n * 6, n, 2, h.umin, h.umax, ub));
      if (h.uv2) new Float32Array(out, n * 32, n * 2).set(columns(b, n * 14, n, 2, h.uv2[0], h.uv2[1], ub));
      triangles(b, n * (h.uv2 ? 18 : 14), new Uint16Array(out, n * at, h.ni));
      const S = await seal, on = (await hang)[body], q = on.q[0];   /* said to be nowhere: the middle of the first face, which on every gun is on the side its icon shows */
      return { at: c.at || [1, 2, 3].map(i => (q[i] + q[i + 3] + q[i + 6] + q[i + 9]) / 4), seed: c.seed || 0, hang: on, shape: h, mesh: out, mats: r.mats, liquid: await fs, seal: S && S.kits[0] ? { src: S.src, shared: S.shared, kit: S.kits[0] } : null };
    })), hung = got.filter(Boolean), wet = hung.find(q => q.liquid);
    return this.item === it ? this.setCharms({ list: hung, liquid: wet && wet.liquid, counter: it.counter }) : 0;
  }
  async _posArray(mesh, pm) {
    const b = new Uint8Array(await inflateRaw(await this.files.get(pm.file).arrayBuffer()));
    return spread(b, 0, mesh.meta.nv, guesses(mesh.idx, mesh.meta.nv), pm.omin, pm.omax, mesh.meta.q[0]);
  }
  /* The scene's reflections: eight layers, each kept at the smallest size that gives it back,
     square-root encoded. Drawn back up to full size and into the float array the shader reads. */
  async _sceneFrom(sc) {
    const gl = this.gl, e = sc.env, bmp = await createImageBitmap(this.files.get(this._scenePic), RAW), n = e.width * e.height;
    const cv = new OffscreenCanvas(e.width, e.height), cx = cv.getContext('2d', { willReadFrequently: true }), f = new Float32Array(n * e.layers * 4);
    cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
    e.rects.forEach(([x, y, w, h], L) => {
      cx.drawImage(bmp, x, y, w, h, 0, 0, e.width, e.height);
      const px = cx.getImageData(0, 0, e.width, e.height).data, at = L * n * 4;
      for (let i = 0; i < n * 4; i += 4) { for (let c = 0; c < 3; c++) { const v = px[i + c] / 255; f[at + i + c] = v * v * e.max; } f[at + i + 3] = 1; }
    });
    bmp.close();
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA16F, e.width, e.height, e.layers, 0, gl.RGBA, gl.FLOAT, f);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE7);
    this.scene = sc; this._env = t;
  }
}

return SiteRenderer; })();
(() => {
/* The item view's renderer, off the page's thread. The page owns nothing but a canvas or two
   and a pointer; this worker fetches, decodes, compiles and draws, and hands each finished
   frame back as a bitmap. The page's own thread never runs WebGL.

   in   { t: 'start', base }                      get ready: an item is coming
        { t: 'file', url, buf | err }              one of an item's files: the page asks for them all at once, while this script is still on its way (skin3d.js)
        { t: 'open', id, list, files, base, defindex, paintindex, seed, wear, w, h, k, room, bake, today, stattrak, sway }   stattrak: the count, or true where it is not known; sway: false for a charm that does not swing
        { t: 'size', w, h, k, room }              the picture's frame in device pixels, k of them to a CSS pixel, and how far past it there is to draw on: left, right, top, bottom
        { t: 'aim', goal: { yaw, pitch, show, spin, hand, held }, home, snap, at }   where the item should turn to, and under which light; hand: 1 to hold it as the game does in first person; held: the pointer has hold of it, at this point of the frame
        { t: 'zoom', z, from, to, ease }          how many times its size to draw it at; the point of it that is at `from` in the frame goes to `to`. Points of the frame are -1 to 1 each way, y up
        { t: 'place', map, url, more, shade }           the map whose light the showcase layer is lit by, from the file at `url`; no url: the showcase light again. more: where skin3d-more.js is; shade: the sun is off it
        { t: 'face', heading, pitch, held }       which way the viewer faces in that light, radians to the right of the way it opens on, and up; held: by the pointer, and so not eased
        { t: 'hands', agent, gloves, hold, index, more }   whose hands hold the item, in which gloves (firstperson.js: setHands), and where the list of them is
        { t: 'hold', on, draw }                   into the first-person view, with those hands, and back out of it; draw: it is pulled out
        { t: 'act', kind }                        in that view: 'draw' or 'inspect'
        { t: 'sharp', url }                       its artwork at the size the game has it, in that file: someone is looking closely (SiteRenderer.sharpen)
        { t: 'seen', on }                         whether the stage is on the screen: idle hands never quite rest, and off it nothing is drawn
        { t: 'lit' }                              from here the frame casts the item's shadow on the stage as well
        { t: 'nod' }                              the one turn out and back that says the item is now in 3D
   out  { t: 'miss', what, err }                  a map or the sharp artwork could not be had, and the item is drawn as before
        { t: 'stage', s, id }                     'files' when the last byte is in
        { t: 'ready', ms, bytes, hold }           the first frame follows; hold: 1 where the item has an in-hand pose
        { t: 'frame', layer, bmp, pad, lit }   layer 0: lit as its icon; 1: the showcase light; lit: it has the shadow in it
        { t: 'place', map, ms }                   that map's light is in the frames from the next one on
        { t: 'sharp', ms, bytes }                 drawn from it, from the next frame on
        { t: 'hands', ok, ms, err }               those hands are ready to be shown, or there are none to hold it
        { t: 'hold', on }                         the frames from the next one on are of that view, or no longer
        { t: 'extra', what, n, of }          its stickers, or its charms, are in: n of them there was something to draw for
        { t: 'lost' }                             the browser has taken the graphics card back: nothing more will come
        { t: 'error', message, id }

   A frame can be larger than the picture it stands in for: the picture's own frame, and `pad`
   device pixels of room to its left, right, top and bottom, so that an item turned out of its
   frame is not cut off at the picture's edge, nor the shadow under it. Until it casts one, a
   frame at rest in its icon's pose is the picture's size exactly, but for a charm that hangs past it.
   Looked at from closer, an item is drawn larger and not its picture stretched, and it runs out
   over the page just as a turned one does: nothing but the window and the top bar cuts it off.

   What is held is not eased: it turns by just as much as the pointer has moved, in a frame drawn
   the moment the page says so, not at the next refresh. Everything else - a lean after the
   pointer, the way home - is eased, and drawn at each refresh until it is done. */


let R = null, cv = null, item = null, raf = 0, last = 0, showLook = null, serial = 0, fadeUntil = 0;
let frames = 0, drawMs = 0;
let base = null, room = [0, 0, 0, 0], pivot = null, roam = 0, pads = [0, 0, 0, 0], turn = [0, 0, 0], view = null, nodAt = 0, nod = 0, warmAsk = false;
const NOD = 1100;   /* ms: the arrival turn, out and back */
const HOLD = 800;   /* ms: the turn between the icon's pose and the hand's */
const SHADOW = { down: 22, soft: 14, dark: 0.45 };   /* CSS pixels: what styles.css gives Steam's own picture (.card-image) */
let lit = false, moved = false, calm = true;   /* moved: the goal has changed since the last frame; calm: that frame left nothing to ease */
let paced = -99, beat = 16, beatAt = 0;   /* when a move of the pointer last had its frame drawn, and how long the screen takes between two refreshes, ms */
let late = 0, fine = 1; const flight = [];   /* frames asked of the graphics card and not yet drawn by it; how often it has been behind; and how finely it is asked to draw a moving item for that */
let spend = false;   /* everything the item wears is in: after the next frame, let go of what its paint was made from (SiteRenderer.spend) */
/* A map's light and the first-person view (mapscene.js, firstperson.js): in a file of their own, fetched when either is first asked for.
   KIT: the renderer's functions they are written with (build_client.mjs). */
let more = null; const extra = url => more || (more = import(url).then(m => { const x = m.default(KIT); Object.assign(SkinRenderer.prototype, x.MAPS, x.FIRSTPERSON); return x; }).catch(e => { more = null; throw e; }));
let places = 0, map = null, lies = '', rain = false;   /* map: { shade, rain }, with its light in the renderer, from the file `lies`; a map stays from item to item */
let dressing = 0, fp = false, act = null, seen = true;   /* fp: in the first-person view; act: the moment of it being drawn (firstperson.js: fpAt) */
const DEG = 180 / Math.PI, face = { heading: 0, pitch: 0 }, facing = { heading: 0, pitch: 0, held: 0 };   /* face: as drawn; facing: as asked for */
let aims = 0, snaps = false;   /* see 'aim' */
let handFrom = 0, handAt = 0, sways = true;   /* sways: its charm swings as it is turned; not where no motion is asked for */
const REST = { yaw: 0, pitch: 0, hand: 0, z: 1, x: 0, y: 0 };   /* z, x, y: how many times its size it is drawn at, and how far from the middle of the frame, in halves of it */
const cur = { ...REST }, goal = { ...REST, show: 0, spin: 0, held: 0 };
/* No further to the side than leaves some of the item in view; and at its own size, in the middle. */
const within = o => { const m = (o.z - 1) * 1.3; o.x = Math.min(Math.max(o.x, -m), m); o.y = Math.min(Math.max(o.y, -m), m); };
/* Nor so far that the stage is empty: the part of the item nearest to its middle comes no further out than half way. */
function hold(o) {
  if (o.z === 1) return;
  const f = base.w / base.h, q = R.pick(f, turn, [-o.x / o.z, -o.y / o.z]); if (!q) return;
  const s = R.seen(f, turn, q), out = v => v - Math.min(Math.max(v, -0.5), 0.5); o.x -= out(s[0] * o.z + o.x); o.y -= out(s[1] * o.z + o.y);
}
/* What the page has asked for, by its address: here already, or on its way. One that failed may be asked for again. It hands each over once (`taken`):
   a later item that needs one the renderer has let go of since (SiteRenderer._sweep) has it from the browser's cache. */
const files = new Map(), file = url => {
  let f = files.get(url);
  if (!f) { f = {}; f.p = new Promise((yes, no) => { f.yes = yes; f.no = no; }); f.p.catch(() => {}); files.set(url, f); }
  return f;
};
const taken = new Set();
const say = (m, tr) => postMessage(m, tr || []);
const later = self.requestAnimationFrame ? f => self.requestAnimationFrame(f) : f => setTimeout(() => f(performance.now()), 16);

/* When the graphics process has really done everything asked of it so far (finish() only sends it on its way). */
const settled = gl => new Promise(done => {
  const s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
  const poll = () => { if (gl.clientWaitSync(s, 0, 0) === gl.TIMEOUT_EXPIRED) setTimeout(poll, 4); else { gl.deleteSync(s); done(); } };
  setTimeout(poll, 0);
});
function paint(layer, shade) {
  if (layer && !map && !showLook) {   /* the showcase light's exposure is solved once per item, on a small frame */
    const [w, h] = [cv.width, cv.height]; cv.width = 256; cv.height = 192;
    showLook = Object.assign(R.showcaseLook({ seed: item.seed, wear: item.wear, own: item.look }), item.look); cv.width = w; cv.height = h;
  }
  let look = !layer ? item.look : map ? { ...item.look, rig: 'map', shade: map.shade } : showLook; if (layer && (map || fp)) look = { ...look, heading: face.heading * DEG, pitch: face.pitch * DEG };
  if (map && map.rain) R.rainTime = sways ? performance.now() / 1000 : 4;
  R.draw({ seed: item.seed, wear: item.wear, look, stattrak: item.stattrak, ...fp ? { view: act } : { turn, pad: view, shade } });
}
/* The canvas for the item as it now stands: the picture's frame, and past it as far as the
   item's turned box reaches (span) and its shadow after it, in steps of 32 pixels and no further
   than the page has room for. While the item is moving the canvas only grows; once it is still it
   is cut back to what that pose needs. Gives draw's `pad`. */
let grain = 1;   /* of the canvas's pixels to the picture's: less than 1 while an item moves on a graphics card that cannot keep up, and for one so close on so large a screen that it would be more than MOST of them */
const MOST = 8e6;
function shape(settle) {
  if (fp) return whole();
  let g = settle ? 1 : fine, p = reach(g, settle); const size = () => (Math.round(base.w * g) + p[0] + p[1]) * (Math.round(base.h * g) + p[2] + p[3]);
  if (size() > MOST) { g = Math.max(Math.floor(g * Math.sqrt(MOST / size()) * 16), 4) / 16; p = reach(g, settle); }   /* in sixteenths, for a canvas that keeps its size from frame to frame */
  grain = g; pads = p;
  const fw = Math.round(base.w * g), fh = Math.round(base.h * g), w = fw + p[0] + p[1], h = fh + p[2] + p[3];
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  view = [fw / w * cur.z, fh / h * cur.z, (p[0] - p[1] + cur.x * fw) / w, (p[3] - p[2] + cur.y * fh) / h];
}
/* In the first-person view the canvas is the stage's own size, whatever is in it: the arms come in from its edges. */
function whole() {
  let g = fine; const full = [base.w + base.edge[0] + base.edge[1], base.h + base.edge[2] + base.edge[3]]; if (full[0] * full[1] * g * g > MOST / 2) g = Math.sqrt(MOST / 2 / full[0] / full[1]);
  grain = g; pads = base.edge.map(v => Math.round(v * g)); view = null;
  const w = Math.round(base.w * g) + pads[0] + pads[1], h = Math.round(base.h * g) + pads[2] + pads[3]; if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
}
/* How far past the picture's frame, at that grain: left, right, top, bottom. */
function reach(g, settle) {
  if (!(lit || cur.z > 1 || turn[0] || turn[1] || turn[2] || R.item && R.item.kc)) return [0, 0, 0, 0];   /* a charm can hang out of the icon's frame with the item at rest in it */
  const w2 = Math.round(base.w * g) / 2, h2 = Math.round(base.h * g) / 2, s = lit ? (base.k || 1) * g * Math.min(cur.z, 2) : 0, e = 2.6 * SHADOW.soft * s, d = SHADOW.down * s;
  const b = R.span(base.w / base.h, turn).map((v, i) => v * cur.z + (i % 2 ? cur.y : cur.x));
  return [(-1 - b[0]) * w2 + e, (b[2] - 1) * w2 + e, (b[3] - 1) * h2 + Math.max(e - d, 0), (-1 - b[1]) * h2 + e + d]
    .map((v, i) => Math.min(Math.max(Math.ceil(Math.max(v + 2, 0) / 32) * 32, settle || g !== grain ? 0 : pads[i]), Math.floor(room[i] * g)));
}
/* cast: the one layer of the two that casts the shadow, where both are drawn */
function frame(layer, cast = true) {
  const t = performance.now(), s = (base.k || 1) * grain * Math.min(cur.z, 2); cast = cast && lit && !fp;
  paint(layer, cast ? { down: SHADOW.down * s, soft: SHADOW.soft * s, dark: SHADOW.dark } : null);
  drawMs += performance.now() - t; frames++;
  const bmp = cv.transferToImageBitmap();
  say({ t: 'frame', layer, bmp, id: item.id, pad: pads, lit: cast || fp }, [bmp]);
}
/* Is the graphics card two frames behind? Then another would only have to wait its turn, and
   everything on the screen with it. One that is often behind is asked for fewer pixels while the
   item moves; at rest it is drawn in full again. */
function behind(both) {
  const gl = R.gl; while (flight.length && gl.clientWaitSync(flight[0], 0, 0) !== gl.TIMEOUT_EXPIRED) gl.deleteSync(flight.shift());
  if (flight.length < 2) { late = Math.max(0, late - 0.03); return false; }
  if (!both && ++late > 4 && fine > 0.5) { fine = Math.max(0.5, fine * 0.75); late = 0; }
  return true;
}
function tick(now) {
  raf = 0; if (!item || !seen) return;
  if (now - beatAt > 4 && now - beatAt < 20) beat += (now - beatAt - beat) / 4; beatAt = now;
  if (goal.held) {
    if (calm && !moved) return;   /* held still */
    if (performance.now() - paced < 1.5 * beat) return kick();   /* moves are coming, and each brings its own frame (pace): one drawn here as well would only make the next wait */
  }
  step(now);
}
/* The item is in the hand and the hand has moved: a frame now, but no more than the screen can show. */
function pace() { const t = performance.now(); if (t - paced < 0.7 * beat) kick(); else { paced = t; step(t); } }
function step(now) {
  if (behind(now < fadeUntil)) return kick();
  moved = false;
  if (roam) { hold(goal); if (roam > 1) { cur.x = goal.x; cur.y = goal.y; } roam = 0; }
  const dt = Math.min(Math.max(now - last, 0), 50); last = now;
  let looked = false; for (const n of ['heading', 'pitch']) { const d = facing[n] - face[n]; if (Math.abs(d) < 5e-4 || facing.held) face[n] = facing[n]; else { face[n] += d * (1 - Math.exp(-dt / 90)); looked = true; } }
  if (fp) {
    act = R.fpAt(now / 1000, !sways); whole(); const both = now < fadeUntil;
    if (both) { frame(0); frame(1); } else frame(goal.show ? 1 : 0);
    flight.push(R.gl.fenceSync(R.gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
    calm = act.still && !looked && !both; if (!calm) kick(); else drops(); return;
  }
  if (goal.spin) goal.yaw += goal.spin * dt / 1000;
  const k = 1 - Math.exp(-dt / 90);   /* ease toward the pointer: most of the way in a fifth of a second */
  for (const n of ['yaw', 'pitch', 'z', 'x', 'y']) cur[n] += (goal[n] - cur[n]) * k;   /* size and place at one rate, so that what is under the pointer stays there */
  /* into the hand and back out of it: one eased turn, slow at both ends */
  if (handAt) { const u = Math.min((now - handAt) / HOLD, 1); cur.hand = handFrom + (goal.hand - handFrom) * u * u * (3 - 2 * u); if (u >= 1) { cur.hand = goal.hand; handAt = 0; } }
  /* the arrival turn rides on top of wherever the pointer has it: out quickly, back slowly, at rest at both ends */
  const n = nodAt ? (now - nodAt) / NOD : 1;
  if (n < 1) nod = Math.sin(Math.PI * (1 - (1 - Math.max(n, 0)) ** 1.7)) ** 2; else { nod = 0; nodAt = 0; }
  const still = ['yaw', 'pitch', 'z', 'x', 'y'].every(n => Math.abs(goal[n] - cur[n]) < 2e-4) && !goal.spin && !nodAt && !handAt;
  if (still) for (const n of ['yaw', 'pitch', 'z', 'x', 'y']) cur[n] = goal[n];
  const both = now < fadeUntil;   /* one light is fading over the other: draw both */
  /* a charm goes on swinging after the item has stopped: frames until it hangs still, and the one after, which is the pose's own */
  const swung = R.swinging; if (sways) R.swing(dt / 1000);
  turn = [cur.yaw + 0.42 * nod, cur.pitch - 0.1 * nod, cur.hand];
  if (pivot && goal.held) {   /* close up, the item turns about the spot it was taken hold of by, or the nearest to it, or that would be gone from view at once */
    const n = R.seen(base.w / base.h, turn, pivot.q); cur.x = pivot.at[0] - n[0] * cur.z; cur.y = pivot.at[1] - n[1] * cur.z; within(cur); goal.x = cur.x; goal.y = cur.y;
  }
  shape(still && !swung && !goal.held);
  if (both) { frame(0); frame(1, false); } else frame(goal.show ? 1 : 0);
  flight.push(R.gl.fenceSync(R.gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
  if (spend) { spend = false; R.spend(); }
  calm = still && !both && !swung && !R.swinging && !looked;
  if (!calm || goal.held) kick(); else if (warmAsk) setTimeout(warmShow, 0); else drops();
}
/* The showcase light, made ready before it is asked for: the pointer is over the page and
   nothing else is being drawn. Asked for while the item is still moving (its arrival turn),
   it waits for it to come to rest. */
async function warmShow() {
  if (!warmAsk || raf || !item) return;
  warmAsk = false;
  if (showLook) return;
  const t = performance.now(), it = item; paint(1); await settled(R.gl);
  if (item === it) say({ t: 'warm', ms: Math.round(performance.now() - t), id: it.id });
}
function kick() { if (!raf) { raf = 1; later(tick); } }
/* Where it rains on the item, its drops come and go with everything else at rest: 20 frames a second, which is plenty for a drop
   that takes two and a half to dry. Not where no motion is asked for: there it is one still moment of it. */
let drip = 0;
function drops() { if (!drip && map && map.rain && sways && (goal.show || fp) && item && seen) drip = setTimeout(() => { drip = 0; if (item && !raf) { moved = true; kick(); } }, 50); }

/* The renderer itself: its context, and the shaders every item needs. Begun as this script is in, while the page is still showing the
   item's picture: on a phone it is most of a second that the first frame would otherwise wait for. A graphics card that will not do says
   so again when an item is asked for. */
function start(base, cold) {
  if (cold) {   /* measuring only: every shader made one the driver has never compiled, by a constant that changes nothing it draws */
    const P = WebGL2RenderingContext.prototype, put = P.shaderSource, k = ((parseInt(cold, 36) % 9973 + 1) / 9973).toFixed(6);
    P.shaderSource = function (sh, src) {
      const fs = this.getShaderParameter(sh, this.SHADER_TYPE) === this.FRAGMENT_SHADER, at = src.lastIndexOf('}'), nl = src.indexOf('\n') + 1;
      return put.call(this, sh, src.slice(0, nl) + 'uniform highp float uCold;\n' + src.slice(nl, at) + (fs ? 'if(uCold*' + k + '>1.0)discard;' : 'gl_Position.z+=uCold*' + k + ';') + src.slice(at));
    };
  }
  cv = new OffscreenCanvas(64, 48); R = new SiteRenderer(cv, base);
  cv.addEventListener('webglcontextlost', () => { item = null; say({ t: 'lost' }); });   /* a browser may take the graphics card back at any time, most often from a tab in the background; the page starts over with a new worker */
}

self.onmessage = async ({ data: m }) => {
  try {
    if (m.t === 'file') {
      const f = file(m.url); if (!m.err) f.yes(m.buf); else { f.no(new Error(m.err)); files.delete(m.url); taken.delete(m.url); if (R) R._got.delete(m.url); }
    } else if (m.t === 'start') { if (!R) try { start(m.base, m.cold); } catch { R = cv = null; }
    } else if (m.t === 'open') {
      const id = serial = m.id, t0 = performance.now(), ms = {};
      item = null; showLook = null; fp = false; seen = true; dressing++; Object.assign(facing, { heading: 0, pitch: 0, held: 0 }); Object.assign(face, facing); fadeUntil = 0; nodAt = 0; nod = 0; warmAsk = false; spend = false; handAt = 0; lit = false; late = 0; fine = 1; pivot = null; roam = 0; Object.assign(cur, REST); Object.assign(goal, REST, { show: 0, spin: 0, held: 0 });
      if (!R) { start(m.base, m.cold); ms.compile = Math.round(performance.now() - t0); }
      cv.width = m.w; cv.height = m.h;
      R._got.set('i/' + m.defindex + '_' + m.paintindex + '.json', Promise.resolve(m.list));
      for (const url of m.files) if (!R._got.has(url) && !taken.has(url)) { taken.add(url); R._got.set(url, file(url).p.then(b => { files.delete(url); R.bytes += b.byteLength; return url === m.list.g ? new TextDecoder().decode(b) : b; })); }
      const real = R.hangs(m.list, m.charms || []);
      R.today = !!m.today; sways = m.sway !== false; R.swinging = false; if (m.wide) R.split = false;   /* measuring only: the one whole program for everything */
      await R.open(m.defindex, m.paintindex, s => { ms[s] = Math.round(performance.now() - t0); if (id === serial) say({ t: 'stage', s, id }); }, { stattrak: m.stattrak != null });
      if (id !== serial) return;   /* another item was asked for meanwhile */
      if (!await real) throw new Error('not a real item');
      await R.trim(); if (id !== serial) return;
      base = { w: m.w, h: m.h, k: m.k, edge: m.edge }; room = m.room || room; turn = [0, 0, 0]; shape(true);
      item = { id, seed: m.seed, wear: m.wear, stattrak: m.stattrak, look: m.bake ? { bake: m.bake, gloveRes: m.bake } : {} };
      /* The first draw is where a driver that has not met these shaders builds them for real, and
         while it does the graphics process draws nothing else, the page included. So it is taken in
         two steps - the paint composite, then the lit frame - each waited out before the next is
         asked for, and the page gets a frame in between. */
      const o = { seed: m.seed, wear: m.wear, look: item.look, pad: view, stattrak: m.stattrak }, at = () => Math.round(performance.now() - t0);
      ms.set = at(); await settled(R.gl); ms.linked = at();
      R._baking = true; try { R.draw(o); } finally { R._baking = false; }
      await settled(R.gl); ms.baked = at();
      if (id !== serial) return;
      R.draw(o); await settled(R.gl); ms.ready = at();
      if (id !== serial) return;
      say({ t: 'ready', ms, bytes: R.bytes, id, n: [R.item.mesh.meta.nv, R.item.mesh.meta.nt, R.item.parts.length, R.kind], hold: R.item.mesh.meta.hand || R.item.mesh.meta.held ? 1 : 0 });
      frame(0);
      R.held().catch(() => {});   /* a glove's shape on the hand: on its way before the view can be asked for */
      /* its stickers and its charm: asked for only now, with the item already on screen, and drawn from the next frame they are ready for */
      const extras = ['stickers', 'charms'].map(t => {
        const list = m[t], t1 = performance.now(); if (!list || !list.length) return null;
        return R[t](list).then(n => { if (item && item.id === id) { say({ t: 'extra', what: t, n, of: list.length, ms: Math.round(performance.now() - t1), bytes: R.bytes, id }); if (n) kick(); } })
          .catch(e => say({ t: 'extra', what: t, n: 0, of: list.length, err: String(e && e.message || e), id }));
      });
      /* with the last of them in, and drawn once (a charm is coloured as it is first drawn), what only the paint was made from can go */
      Promise.all(extras).then(() => { if (!item || item.id !== id) return; if (raf) spend = true; else R.spend(); }).catch(e => say({ t: 'error', message: String(e && e.message || e) }));
    } else if (m.t === 'size') {
      if (cv && item) { base = { w: m.w, h: m.h, k: m.k, edge: m.edge }; pads = [0, 0, 0, 0]; moved = true; room = m.room || room; kick(); }
    } else if (m.t === 'count') { say({ t: 'count', frames, drawMs }); frames = 0; drawMs = 0;
    } else if (m.t === 'warm') { warmAsk = true; await warmShow();
    } else if (m.t === 'place') {
      const n = ++places, t0 = performance.now();
      if (m.url && m.url === lies && R) {   /* its light is in the renderer still: from the item before, or under the sun and off it */
        map = { shade: +!!m.shade, rain }; moved = true; say({ t: 'place', map: m.map, ms: 0 }); if (item) kick(); return;
      }
      const scene = m.url ? await Promise.all([extra(m.more), file(m.url).p]).then(([x, buf]) => x.readMapScene(buf)) : null; if (n !== places || !R) return;   /* the file stays where it is, a few KB: the map may be asked for again */
      if (scene && scene.rain) { await R.warmRain(); if (n !== places || !R) return; }
      if (scene) R.setMapScene(scene);   /* and the last one stays in the renderer under the showcase light: its layer is still fading out */
      if (scene) { lies = m.url; rain = !!scene.rain; }
      map = scene && { shade: +!!m.shade, rain }; moved = true; say({ t: 'place', map: m.map, ms: Math.round(performance.now() - t0) }); if (item) kick();
    } else if (m.t === 'face') {
      Object.assign(facing, { heading: m.heading, pitch: m.pitch, held: +!!m.held }); moved = true; if (!raf) last = Math.max(last, performance.now() - 17);
      if (item) { if (m.held && calm) pace(); else kick(); }
    } else if (m.t === 'hands') {
      const n = ++dressing, it = item, t0 = performance.now(); let ok = false, err;
      try {
        if (!it) return;
        await extra(m.more); R.fpIndexName = m.index; if (n !== dressing) return;
        ok = await R.setHands(R.item && R.item.glove ? { ...m, gloves: { seed: it.seed, wear: it.wear } } : m);   /* gloves are themselves on the hands, whatever is chosen for others */
        if (n !== dressing || item !== it) return;
        if (ok && !fp) {   /* once, out of sight, for the shaders and the paint of the gloves */
          const [w, h] = [cv.width, cv.height]; cv.width = 64; cv.height = 48; R.draw({ seed: it.seed, wear: it.wear, look: it.look, stattrak: it.stattrak, view: { mode: 'fp', clip: 'idle', t: 0 } }); cv.width = w; cv.height = h; await settled(R.gl);
        }
      } catch (e) { ok = false; err = String(e && e.message || e); }
      if (n !== dressing || item !== it) return;
      if (fp && ok) { R.fpPlay('idle', performance.now() / 1000); moved = true; kick(); }
      say({ t: 'hands', ok, err, ms: Math.round(performance.now() - t0), id: it.id });
    } else if (m.t === 'hold') {
      if (!item) return;
      fp = !!m.on; Object.assign(facing, { heading: 0, pitch: 0, held: 0 }); Object.assign(face, facing); pads = [0, 0, 0, 0]; Object.assign(cur, REST); Object.assign(goal, REST, { held: 0 }); handAt = 0; nodAt = 0; pivot = null; turn = [0, 0, 0];
      if (fp) R.fpPlay(m.draw ? 'draw' : 'idle', performance.now() / 1000);
      say({ t: 'hold', on: +fp, id: item.id }); last = performance.now(); moved = true; kick();
    } else if (m.t === 'act') { if (item && fp) { say({ t: 'act', kind: m.kind, end: R.fpPlay(m.kind, performance.now() / 1000), id: item.id }); moved = true; kick(); }
    } else if (m.t === 'sharp') {
      const it = item, t0 = performance.now(), f = file(m.url).p.then(b => { files.delete(m.url); R.bytes += b.byteLength; return b; });
      if (it && await R.sharpen(f) && item === it) { moved = true; kick(); say({ t: 'sharp', ms: Math.round(performance.now() - t0), bytes: R.bytes, id: it.id }); }
    } else if (m.t === 'seen') { seen = !!m.on; if (seen && item) kick();
    } else if (m.t === 'lit') { if (item) { lit = moved = true; kick(); }
    } else if (m.t === 'nod') {
      if (item) { nodAt = performance.now(); moved = true; if (!raf) last = nodAt; kick(); }
    } else if (m.t === 'zoom') {
      if (!item) return;
      goal.x = m.to[0] - (m.from[0] - goal.x) * m.z / goal.z; goal.y = m.to[1] - (m.from[1] - goal.y) * m.z / goal.z; goal.z = m.z; within(goal); pivot = null; moved = true; roam = m.ease ? 1 : 2;
      if (!m.ease) { cur.z = goal.z; cur.x = goal.x; cur.y = goal.y; } else if (!raf) last = Math.max(last, performance.now() - 17);
      if (goal.held) pace(); else kick();
    } else if (m.t === 'aim') {
      if (m.home) cur.yaw = Math.atan2(Math.sin(cur.yaw), Math.cos(cur.yaw));   /* back by the short way round, however many times it was turned */
      if (!!m.goal.show !== !!goal.show) fadeUntil = performance.now() + 600;
      const h = +!!m.goal.hand, n = ++aims;
      if (h && item && R.item.mesh.meta.held && !R.item.mesh.shape) {   /* the hand's shape first, if it is still coming; the last thing asked for meanwhile is what is done, and all at once if any of it was to be */
        const it = item; snaps = snaps || !!m.snap; await R.held().catch(() => {}); if (item !== it || n !== aims) return;
      }
      const snap = snaps || m.snap; snaps = false;
      if (h !== goal.hand) { handFrom = cur.hand; handAt = performance.now(); }
      if (goal.held && m.goal.held) { cur.yaw += m.goal.yaw - goal.yaw; cur.pitch += m.goal.pitch - goal.pitch; }   /* with the hand; what was left to ease when it took hold still is */
      if (!m.goal.held) pivot = null;
      else if (!goal.held && m.at && item && cur.z > 1.05) {
        cur.z = goal.z; cur.x = goal.x; cur.y = goal.y;
        const f = base.w / base.h, q = R.pick(f, turn, [(m.at[0] - cur.x) / cur.z, (m.at[1] - cur.y) / cur.z]), s = q && R.seen(f, turn, q);
        pivot = s && { q, at: [s[0] * cur.z + cur.x, s[1] * cur.z + cur.y] };
      }
      Object.assign(goal, m.goal, { hand: h, held: +!!m.goal.held }); moved = true;
      if (snap) { handAt = 0; cur.hand = h; cur.yaw = goal.yaw; cur.pitch = goal.pitch; }   /* no motion asked for: there at once */
      const t = performance.now(); if (!raf) last = Math.max(last, t - 17);   /* from rest; else it is moving already, by a clock that is not this message's to set */
      if (item) { if (goal.held) pace(); else kick(); }
    }
  } catch (e) {
    if (m.t === 'place' || m.t === 'sharp') return say({ t: 'miss', what: m.t, err: String(e && e.message || e) });   /* the item does without */
    if (m.t !== 'open' || m.id === serial) say({ t: 'error', message: String(e && e.message || e), id: m.id });
  }
};

})();