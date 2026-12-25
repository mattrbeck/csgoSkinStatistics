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
import { SkinRenderer } from '../skinrender.js';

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

export class SiteRenderer extends SkinRenderer {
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
