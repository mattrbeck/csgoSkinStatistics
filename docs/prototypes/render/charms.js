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
import { m3mul, m3mulv, add, sub, dot, norm, cross, GLOVE_VS } from './skinrender.js';

/* csgo_weapon's F_ENABLE_ADJUSTMENTS, transcribed from its compiled pixel shader: contrast about
   a half, brightness, the hue turned about the grey axis (less so the greyer the colour),
   saturation, all where the tint mask says; and the roughness picture's own contrast and
   brightness. Written out: the colour; roughness, metalness, no paint, the effects mask. */
const KC_FS = `#version 300 es
precision highp float;
in vec2 vUV; uniform sampler2D tC,tR,tT,tD;
uniform vec4 uA;   /* contrast, brightness, saturation, whether the material has adjustments */
uniform vec2 uH;   /* the hue turn's cosine and sine */
uniform vec4 uR;   /* roughness contrast and brightness, whether they keep to the mask, how much of the detail picture */
uniform vec2 uM;   /* what metalness 0 and 1 come out as */
uniform vec3 uT;   /* the material's tint, where the mask says */
uniform vec4 uDX; uniform vec4 uDO;   /* the detail picture's placement; its offset, whether it keeps to the mask, whether it replaces the colour */
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;
const vec3 LUMC=vec3(0.2125,0.7154,0.0721), AXC=vec3(0.57735);
void main(){
  float k=texture(tT,vUV).r; vec3 c=texture(tC,vUV).rgb; vec4 r=texture(tR,vUV);
  c=mix(c,c*uT,k);
  float ro=r.x, me=mix(uM.x,uM.y,r.y);
  if(uA.w>0.5){
    if(uR.w!=0.0){
      vec3 d=texture(tD,vec2(dot(uDX.xy,vUV),dot(uDX.zw,vUV))+uDO.xy).rgb;
      c=mix(c,uDO.w>0.5?d:c*d,uR.w*(uDO.z>0.5?k:1.0));
    }
    float rk=uR.z>0.5?k:1.0;
    ro=clamp(((ro-0.5)*mix(1.0,uR.x,rk)+0.5)*mix(1.0,uR.y,rk),0.0,1.0);
    vec3 a=clamp(mix(vec3(0.5),c,uA.x)*uA.y,0.0,1.0);
    float mx=max(a.r,max(a.g,a.b)), sat=mx>0.0?(mx-min(a.r,min(a.g,a.b)))/mx:0.0;
    vec3 h=mix(vec3(dot(a,LUMC)),a*uH.x+cross(AXC,a)*uH.y+AXC*dot(AXC,a)*(1.0-uH.x),pow(sat,0.125));
    c=mix(c,clamp(mix(vec3(dot(h,LUMC)),h,uA.z),0.0,1.0),k);
  }
  o0=vec4(c,1.0); o1=vec4(ro,me,0.0,r.z);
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
export function charmParams(mat, seed) {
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
export const charmSunk = (q, pose) => sunk(q, ...pose).d, charmFree = (q, pose) => clear(q, pose), charmRest = q => restOf(q.sh.swing, q.G);   /* for tools that check it */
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

export const CHARMS = {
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
