/* Built by docs/prototypes/render/tools/build_client.mjs: edit the sources there. */
export default ({ GLOVE3_LAYERS, GLOVE3_MAPS, GLOVE3_SRGB, GLOVE_VS, add, angleBasis, m3mulv, matchLook, scale }) => {
const all = {};
Object.assign(all, (() => {
/* The light of a spot in a CS2 map (tools/mapscene.py says where each number comes from). These are
   methods of SkinRenderer, kept in a file of their own; skinrender.js puts them on the class and
   calls them from its draw.

     const scene = await readMapScene(bytes)    one file of tools/mapscene.py, decoded; draws nothing, needs no renderer
     R.setMapScene(scene)                       this is the map now; null lets go of it
     R.draw({ look: { rig: 'map', heading, pitch, shade } })

   heading: which way the viewer faces, in degrees turned to the right of the way the scene has as its
   own (`face`, a direction with something to see in it). pitch: and how far up, degrees. shade: 1 with the sun blocked.

   A map is lit by the same program as the icon scene, and changing it changes one texture and a few
   numbers: nothing is compiled - but for the first map where it rains on the item, which takes a build of its own
   (warmRain; SPEC_WET in skinrender.js). R.rainTime, in seconds, is where the drops are in their turns: whoever wants them to come
   and go sets it before each draw. The texture is an array of nine 256x128 layers. Eight are the
   surroundings, blurred for eight roughnesses, just as the icon scene's are; the ninth is the map's
   colour table, 32 slices of 32x32, which has no texture unit of its own to go to (see mapTone). */


const W = 256, H = 128, N = 32;
const inflated = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
/* For each of n places over m texels: the first of the four it is drawn from, and how much of each (Catmull-Rom). */
const taps = (n, m) => Array.from({ length: n }, (_, i) => {
  const x = (i + 0.5) * m / n - 0.5, a = Math.floor(x), f = x - a;
  return [a - 1, ((-0.5 * f + 1) * f - 0.5) * f, (1.5 * f - 2.5) * f * f + 1, ((-1.5 * f + 2) * f + 0.5) * f, (0.5 * f - 0.5) * f * f];
});

/* The bytes of a scene's file -> what setMapScene takes. */
async function readMapScene(bytes) {
  const buf = bytes instanceof ArrayBuffer ? bytes : bytes.buffer, at = bytes.byteOffset || 0, n = new DataView(buf, at).getUint32(4, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, at + 8, n)));
  const file = name => { const [o, len] = head.files[name]; return new Uint8Array(buf, at + 8 + n + o, len); }, e = head.env;
  const bmp = await createImageBitmap(new Blob([file('env')], { type: head.files.env[2] }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const cx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d', { willReadFrequently: true }); cx.drawImage(bmp, 0, 0);
  const px = cx.getImageData(0, 0, bmp.width, bmp.height).data, wide = bmp.width; bmp.close();
  const light = Float32Array.from({ length: 256 }, (_, i) => Math.expm1(i / 255 * Math.log1p(e.knee * e.max)) / e.knee);
  const data = new Float32Array(W * H * 3 * (e.layers + 1));
  e.rects.forEach(([x0, y0, w, h], L) => {   /* each layer up to full size, across and then down; it goes round, so its left edge continues its right */
    const across = taps(W, w), down = taps(H, h), row = new Float32Array(W * h * 3), out = data.subarray(L * W * H * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
      const t = across[x]; let v = 0; for (let j = 0; j < 4; j++) v += light[px[((y0 + y) * wide + x0 + (t[0] + j + w) % w) * 4 + c]] * t[j + 1]; row[(y * W + x) * 3 + c] = v;
    }
    for (let y = 0; y < H; y++) for (let t = down[y], i = 0; i < W * 3; i++) {
      let v = 0; for (let j = 0; j < 4; j++) v += row[Math.min(Math.max(t[0] + j, 0), h - 1) * W * 3 + i] * t[j + 1]; out[y * W * 3 + i] = Math.max(v, 0);
    }
  });
  if (head.grid) {   /* the colour table: how far each of grid^3 colours moves, each value less the one before it */
    const g = head.grid, d = await inflated(file('lut')), q = new Int8Array(d.buffer), out = data.subarray(e.layers * W * H * 3), f = (N - 1) / (g - 1);
    for (let i = 0; i < d.length; i += g) for (let k = 1; k < g; k++) d[i + k] += d[i + k - 1];
    for (let b = 0; b < N; b++) for (let gr = 0; gr < N; gr++) for (let r = 0; r < N; r++) {
      const p = [b, gr, r], i = p.map(v => Math.min(Math.floor(v / f), g - 2)), u = p.map((v, k) => v / f - i[k]), o = (((b >> 3) * N + gr) * W + (b & 7) * N + r) * 3;
      for (let c = 0; c < 3; c++) {
        let v = 0; for (let k = 0; k < 8; k++) v += q[(((c * g + i[0] + (k >> 2)) * g + i[1] + (k >> 1 & 1)) * g) + i[2] + (k & 1)] * (k & 4 ? u[0] : 1 - u[0]) * (k & 2 ? u[1] : 1 - u[1]) * (k & 1 ? u[2] : 1 - u[2]);
        out[o + c] = Math.min(Math.max(p[2 - c] / (N - 1) + v / 255, 0), 1);
      }
    }
  }
  let drops = null;
  if (head.rain) {   /* the picture of the drops: its four channels side by side, two by two, as grey */
    const b = await createImageBitmap(new Blob([file('drops')], { type: head.files.drops[2] }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }), T = b.width, S = T / 2, c = new OffscreenCanvas(T, T).getContext('2d', { willReadFrequently: true });
    c.drawImage(b, 0, 0); b.close(); const all = c.getImageData(0, 0, T, T).data; drops = new Uint8Array(S * S * 4);
    for (let i = 0; i < S * S; i++) for (let k = 0; k < 4; k++) drops[i * 4 + k] = all[(((i / S | 0) + (k >> 1) * S) * T + i % S + (k & 1) * S) * 4];
  }
  const [A, B, C, D, E, F, white] = head.tone;
  return { id: head.id, data, env: { norm: e.norm, layers: e.layers }, ambient: head.ambient, exposure: head.exposure, face: head.face, sun: head.sun || null, rain: head.rain || null, drops, tone: [A, B, C * B, white, D * E, D * F, E / F, head.grid ? 1 : 0] };
}

const MAPS = {
  setMapScene(scene) {
    const gl = this.gl; this._ms = scene || null; this._envNow = null;
    if (!scene) { if (this._map) gl.deleteTexture(this._map); this._map = null; return; }
    gl.activeTexture(gl.TEXTURE10);
    if (!this._map) {   /* made once: another map's goes in its place */
      this._map = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._map);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGB9_E5, W, H, scene.env.layers + 1);
      for (const [k, v] of [['MIN_FILTER', 'LINEAR'], ['MAG_FILTER', 'LINEAR'], ['WRAP_S', 'REPEAT'], ['WRAP_T', 'CLAMP_TO_EDGE']]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl['TEXTURE_' + k], gl[v]);
    } else gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._map);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, W, H, scene.env.layers + 1, gl.RGB, gl.FLOAT, scene.data);
    if (this._env) gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._env);
    if (scene.drops && !this._drops) {   /* one picture for every map where it rains */
      const S = Math.sqrt(scene.drops.length / 4); gl.activeTexture(gl.TEXTURE12); this._drops = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this._drops);
      gl.texStorage2D(gl.TEXTURE_2D, Math.log2(S) + 1, gl.RGBA8, S, S); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, S, S, gl.RGBA, gl.UNSIGNED_BYTE, scene.drops);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.generateMipmap(gl.TEXTURE_2D);
      const x = gl.getExtension('EXT_texture_filter_anisotropic'); if (x) gl.texParameteri(gl.TEXTURE_2D, x.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    }
    gl.activeTexture(gl.TEXTURE7);
  },
  /* Whatever draws this item in the rain, compiled ahead of the first frame that does (see warm). */
  warmRain() { const it = this.item; return this.split ? this.warm([it && !it.glove && !(it.parts.every(p => p.rec.paint) && !it._mixed) ? 'mixed-wet' : 'light-wet', ...it && (it.stk || it.kc && it.kc.seal) ? ['sticker-wet'] : []]) : null; },
  /* What a look with rig 'map' draws with, where there is a map; the icon's own light where there is none. */
  _mapLook(L) {
    const m = this._ms; if (!m) { L.rig = 'cs2'; return null; }
    L.exposure = m.exposure * 2 ** (L.ev || 0);
    return m;
  },
  /* The viewer's right, up and forward in the map: level, facing `heading`. */
  _mapView(heading = 0, pitch = 0) { const B = angleBasis(-pitch, -(this._ms.face + heading), 0); return { right: B.left.map(x => -x), up: B.up, fwd: B.fwd }; },
  /* From the frame the model stands in to the map's, for the reflections and the ambient light: basis is the camera's right, up and forward in the model's frame. */
  _mapTurn(b, heading, pitch) { const V = this._mapView(heading, pitch), m = []; for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) m.push(V.right[k] * b.right[j] + V.up[k] * b.up[j] + V.fwd[k] * b.fwd[j]); return m; },
  /* The sun, in the model's frame. In the shade it still says where it stands, as iridescent paint goes by that, and gives no light. */
  mapLights(b, heading = 0, L = {}) {
    const s = this._ms && this._ms.sun; if (!s) return [];
    const V = this._mapView(heading, L.pitch), on = ['right', 'up', 'fwd'].map(n => V[n][0] * s.dir[0] + V[n][1] * s.dir[1] + V[n][2] * s.dir[2]);
    return [{ kind: 'dir', position: [0, 1, 2].map(k => -(b.right[k] * on[0] + b.up[k] * on[1] + b.fwd[k] * on[2])), color: L.shade ? [0, 0, 0] : s.color, soft: 0, shadow: !L.shade, sun: true }];
  },
};

return { readMapScene, MAPS }; })());
Object.assign(all, (() => {
/* The first-person view: the item in an agent's hands, as its owner sees it in the game, standing
   idle, being pulled out or looked over (tools/firstperson.py says where the clips, the hands and
   the rules come from). These are methods of SkinRenderer, kept in a file of their own:

     import { FIRSTPERSON } from './firstperson.js'; Object.assign(SkinRenderer.prototype, FIRSTPERSON);

     R.fpBase = 'f/'; R.fpIndexName = 'index.<hash>.json';      where the files are, under the renderer's own base, and which is the index
     await R.setHands({ agent, gloves, hold })          for the item that is set; again after another is, or to change any of the three
        agent    one of the index's agents by id ('ctm_sas') or by an item definition it is sold as (5601), or 'ct' or 't' for a side's plain one
        gloves   { defindex, paintindex, seed, wear }, or null for the agent's own; where the item is itself a pair of gloves, just its { seed, wear }
        hold     what a pair of gloves is shown with: 'ct' or 't', that side's own knife
     R.draw({ ..., view: { mode: 'fp', clip, t, from, blend, fov, offset } })
        clip     'idle', 'draw', 'inspect', or one of the clips by number (R.fpClips()); t: seconds into it
        from     { clip, t } and blend, 0 to 1: how far the hands have come from there to `clip`
        fov      viewmodel_fov, 60 as the game has it; offset: viewmodel_offset_x, _y, _z: 1, 1, -1
     R.fpPlay('inspect', now); R.draw({ view: R.fpAt(now) })      the game's own timing of all that, `now` in seconds

   What moves. The weapon's main bone is the view's own placement, so its paint, stickers, charm
   and StatTrak counter come along as they are. The few parts that move on it (a slide, a
   magazine, a knife's handles) have their corners moved here and written again, and so do the
   arms' skins: a few thousand corners, about a millisecond. The arms are then an item of their
   own, lit by the program that lights gloves, drawn over the frame the weapon is already in.

   The frame everything stands in is the eye's: inches, +x ahead, +y left, +z up. */


const INCH = 0.0254, DEG = Math.PI / 180, UNIT = [1 / INCH, 0, 0, 0, 1 / INCH, 0, 0, 0, 1 / INCH];
const FOV = 60, OFFSET = [1, 1, -1], NEAR = 1, FAR = 300;
/* From the animation graphs, the same in every weapon's: how long one clip takes to give way to the next, in seconds, and whether slowly at
   both ends. A clip starts to give way to the idle LAST seconds before its own end. A draw cuts in. */
const LAST = 0.1, WAY = { drawidle: [0.2, 0], idleinspect: [0.3, 1], inspectinspect: [0.3, 1], inspectidle: [0.3, 1], drawinspect: [0.65, 0] };
const GLOVE_RES = 1024;   /* the size a finish is made at for gloves on the hands: each hand is some 400 pixels of a picture */

const inflate = b => new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();

/* An arm's pictures come as two: its colour, and everything else as grey planes in one sheet, the relief's two one under the other and the rest
   half the size below them, two to a row. Laid out here as the three the glove program reads: colour and occlusion; the relief's two
   directions, roughness, metalness; cloth. uR: where a plane lies in the sheet; uK: what it is where there is none. In the order PLANES. */
const PLANES = 'xyrmof', JOIN_FS = `#version 300 es
precision highp float;
in vec2 vUV;uniform sampler2D tC,tS;uniform vec4 uR[6];uniform float uK[6];uniform vec2 uS;
layout(location=0)out vec4 o0;layout(location=1)out vec4 o1;layout(location=2)out vec4 o2;
float at(int i){vec4 r=uR[i];vec2 h=0.5/(uS*max(r.zw,1e-3));return r.z>0.0?texture(tS,r.xy+clamp(vUV,h,1.0-h)*r.zw).r:uK[i];}
void main(){o0=vec4(texture(tC,vUV).rgb,at(4));o1=vec4(at(0),at(1),at(2),at(3));o2=vec4(at(5));}`;

/* ---- a weapon's file (firstperson.py: weapon_file) ---- */
function readClips(buf, idx) {
  const dv = new DataView(buf), [lj, nf, nh] = [0, 4, 8].map(i => dv.getUint32(i, true)), J = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 16, lj)));
  const at = 16 + lj, F = new Float32Array(buf.slice(at, at + nf * 4)), H = new Int16Array(buf.slice(at + nf * 4, at + nf * 4 + nh * 2)), B = new Uint8Array(buf, at + nf * 4 + nh * 2), arms = idx.bones.n;
  let h = 0, b = 0;
  const cols = (n, list, stride, step, out) => { for (const c of list) { for (let i = 0, d = 0, v = 0; i < n; i++) { const z = B[b + i] | B[b + n + i] << 8; d = (d + ((z >>> 1) ^ -(z & 1))) << 16 >> 16; v = (v + d) << 16 >> 16; out[i * stride + c] = v / step; } b += 2 * n; } };
  for (const c of J.clips) {
    c.end = (c.n - 1) / idx.rate;
    c.tracks = [...c.c].map((ch, i) => {
      const code = ch.charCodeAt(0) - 97, k = (code & 7) - 1, T = {};
      if (k < 0) { T.q = Float32Array.from(H.subarray(h, h += 4), x => x / 16384); }
      else {
        const q = T.q = new Float32Array(c.n * 4); cols(c.n, [0, 1, 2, 3].filter(x => x !== k), 4, i >= arms || idx.bones.fine[i] ? idx.steps[0] : idx.steps[1], q);
        if (k < 4) for (let f = 0; f < c.n; f++) { const o = f * 4; q[o + k] = Math.sqrt(Math.max(1 - q[o] ** 2 - q[o + 1] ** 2 - q[o + 2] ** 2 - q[o + 3] ** 2, 0)); }
      }
      if (i >= arms || idx.bones.parent[i] < 0 || code & 16) {
        if (code & 8) cols(c.n, [0, 1, 2], 3, idx.steps[2], T.t = new Float32Array(c.n * 3)); else T.t = Float32Array.from(H.subarray(h, h += 3), x => x / idx.steps[2]);
      }
      return T;
    });
  }
  J.un = i => F.subarray(i * 12, i * 12 + 12); J.floats = F;
  for (const o of Object.values(J.bodies)) for (const k of ['at', 'old']) if (o[k] !== undefined) o[k] = o.b.map((_, i) => F.subarray(o[k] + i * 12, o[k] + i * 12 + 12));
  return J;
}

/* ---- placements: twelve numbers, a 3 x 3's columns and where it moves the origin ---- */
function place(o, at, q, i, t, j) {
  const x = q[i], y = q[i + 1], z = q[i + 2], w = q[i + 3], s = 2 / (x * x + y * y + z * z + w * w);
  o[at] = 1 - s * (y * y + z * z); o[at + 1] = s * (x * y + z * w); o[at + 2] = s * (x * z - y * w);
  o[at + 3] = s * (x * y - z * w); o[at + 4] = 1 - s * (x * x + z * z); o[at + 5] = s * (y * z + x * w);
  o[at + 6] = s * (x * z + y * w); o[at + 7] = s * (y * z - x * w); o[at + 8] = 1 - s * (x * x + y * y);
  o[at + 9] = t[j]; o[at + 10] = t[j + 1]; o[at + 11] = t[j + 2];
}
/* o = a after b */
function after(o, at, a, i, b, j) {
  const A = i => a[i], x = [];
  for (let c = 0; c < 4; c++) { const u = b[j + c * 3], v = b[j + c * 3 + 1], w = b[j + c * 3 + 2]; for (let r = 0; r < 3; r++) x.push(A(i + r) * u + A(i + 3 + r) * v + A(i + 6 + r) * w + (c === 3 ? A(i + 9 + r) : 0)); }
  for (let k = 0; k < 12; k++) o[at + k] = x[k];
}
/* back from where a turn and an even stretch put things */
function undo(a) {
  const s = 1 / (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]), r = [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]].map(x => x * s);
  return [...r, ...scale(m3mulv(r, [a[9], a[10], a[11]]), -1)];
}

/* One moment of a clip, or a mix of two: every track's turn (4 numbers) and, where it has one, place (3). */
function pose(P, clip, t, rate) {
  const f = Math.min(Math.max(t, 0), clip.end) * rate, a = Math.min(Math.floor(f), clip.n - 1), b = Math.min(a + 1, clip.n - 1), u = f - a;
  clip.tracks.forEach((T, i) => {
    const q = T.q, m = q.length > 4, i4 = i * 4, A = m ? a * 4 : 0, B = m ? b * 4 : 0; let l = 0;
    for (let k = 0; k < 4; k++) { const v = q[A + k] + (q[B + k] - q[A + k]) * u; P.q[i4 + k] = v; l += v * v; }
    l = 1 / Math.sqrt(l); for (let k = 0; k < 4; k++) P.q[i4 + k] *= l;
    const p = T.t; P.has[i] = p ? 1 : 0; if (p) { const n = p.length > 3, A3 = n ? a * 3 : 0, B3 = n ? b * 3 : 0; for (let k = 0; k < 3; k++) P.t[i * 3 + k] = p[A3 + k] + (p[B3 + k] - p[A3 + k]) * u; }
  });
  P.hide = clip.h || []; return P;
}
function mix(P, O, u, at) {   /* O: the pose it comes from */
  for (let i = 0; i < P.has.length; i++) {
    const q = i * 4; let d = 0; for (let k = 0; k < 4; k++) d += P.q[q + k] * O.q[q + k];
    const s = d < 0 ? -(1 - u) : 1 - u; for (let k = 0; k < 4; k++) P.q[q + k] = P.q[q + k] * u + O.q[q + k] * s;
    if (!P.has[i] && !O.has[i]) continue;
    for (let k = 0; k < 3; k++) P.t[i * 3 + k] = (P.has[i] ? P.t[i * 3 + k] : at[i][k]) * u + (O.has[i] ? O.t[i * 3 + k] : at[i][k]) * (1 - u);
    P.has[i] = 1;
  }
  if (u < 0.5) P.hide = O.hide;
}
const blank = n => ({ q: new Float32Array(n * 4), t: new Float32Array(n * 3), has: new Uint8Array(n), hide: [] });

const FIRSTPERSON = {
  /* One of the files, by its name in the index; kept as what `as` makes of it, for as long as the renderer is. */
  _fpGet(rel, as) {
    const K = this._fpKept || (this._fpKept = new Map());
    if (!K.has(rel)) {
      const url = (this.base ?? this.packUrl ?? '') + (this.fpBase ?? 'f/') + rel;
      const p = fetch(url).then(r => { if (!r.ok) throw new Error(url + ' ' + r.status); return rel.endsWith('.json') ? r.json() : r.arrayBuffer(); }).then(b => { if (this.bytes !== undefined && b.byteLength) this.bytes += b.byteLength; return as ? as(b) : b; });
      K.set(rel, p); p.catch(() => K.delete(rel));
    }
    return K.get(rel);
  },
  /* Who and what there is to choose from. */
  fpIndex() { return this._fpGet(this.fpIndexName); },
  /* The clips of what is held: [{ k: its kind, w: how often the game picks it among those of its kind, end: how long it is }]. */
  fpClips() { return this._fp && this._fp.clips.clips; },

  async setHands({ agent = 'ct', gloves = null, hold = null } = {}) {
    const mine = this._fpAsked = (this._fpAsked || 0) + 1, it = this.item; if (!it) return false;
    if (gloves && !it.glove && this._bundle) this._get('i/' + gloves.defindex + '_' + gloves.paintindex + '.json', 'json').then(l => this._bundle(l.k)).catch(() => {});   /* the largest file of all: not after the list of the others */
    const X = await this.fpIndex(), who = X.agents.find(a => a.id === agent || a.defs.includes(+agent)) || X.agents.find(a => a.t === String(agent).toUpperCase()) || X.agents[0];
    const knife = it.glove ? X.knives[hold || who.t.toLowerCase()] : null, files = knife ? { it: knife.a } : X.weapons[it.w.defindex];
    if (!files) return false;   /* nothing in the hands of the game holds this */
    const own = it.glove ? Object.assign({}, gloves, { item: it }) : gloves, model = own ? X.items[own.item ? it.w.defindex : own.defindex] : null;
    const shape = rel => this._fpGet(rel, b => this._fpShape(b)), mat = name => this._fpMat(name, X.mats[name]);
    const [clips, hand, sleeve, prop, skin, bare, cuffs, made] = await Promise.all([
      this._fpGet(knife ? files.it : files[it.body] || Object.values(files)[0], b => inflate(b).then(r => readClips(r, X))),
      shape(X.gloves[model || who.g]), who.s ? shape(X.sleeves[who.s]) : null, knife ? shape(knife.g) : null,
      who.c && !model ? null : mat(who.skin), model ? null : mat(X.mats[who.g] ? who.g : who.g + '_black'), who.s ? Promise.all(who.sm.map(mat)) : [], own ? this._fpGloves(own, model) : null]);
    const kniveMat = knife ? await mat(knife.m) : null;
    if (mine !== this._fpAsked || this.item !== it) { if (made) for (const o of [made.left, made.right]) o.tex.forEach(t => this.gl.deleteTexture(t)); return false; }   /* asked for again since, or another item is in */
    const flesh = skin || cuffs[0];   /* all covered but for a sliver now and then: that takes the sleeve's cloth */
    const looks = [...hand.m.parts.map(p => p.m === 'skin' ? flesh : made ? made[p.left ? 'left' : 'right'] : bare), ...(sleeve ? sleeve.m.parts.map(p => p.m === 'skin' ? flesh : cuffs[p.m]) : []), ...(prop ? [kniveMat] : [])];
    const F = this._fp || (this._fp = {}), key = [model || who.g, who.s || '', knife ? knife.g : ''].join();
    this._fpRest(); Object.assign(F, { X, of: it, who, clips, joints: X.bones.n + 11, W: new Float32Array((X.bones.n + 11) * 12) });
    if (F.key !== key) { this._fpDrop(); F.mesh = this._fpMesh([hand, sleeve, prop].filter(Boolean)); F.key = key; }
    if (F.made && F.made !== made) for (const o of [F.made.left, F.made.right]) o.tex.forEach(t => this.gl.deleteTexture(t));
    F.made = made; F.P = blank(clips.clips[0].tracks.length); F.O = blank(clips.clips[0].tracks.length); F.body = null;
    const parts = F.mesh.parts.map((rec, i) => Object.assign({ rec, tex: [] }, looks[i]));
    F.item = { weaponKey: it.weaponKey, kitId: '_hands', glove: true, g2tex: [], body: 'hd', parts, main: 0, mesh: F.mesh, tex: [], w: { cls: it.w.cls },
      k: { style: 99, patternScale: 1, offX: [0, 0], offY: [0, 0], rot: [0, 0], ignoreSize: 1, phongExponent: 4, phongAlbedoBoost: 20, col0: [0, 0, 0], col1: [0, 0, 0], col2: [0, 0, 0], col3: [0, 0, 0], legacy: false, glove2: { p: {}, cloth: 1 } } };
    if (!it.glove) this._fpBody(it);
    /* let go of what the last ones wore: a cloth's three pictures are some 13 MB of the graphics card's */
    const K = this._fpMats; for (const [name, p] of K) p.then(l => { if (mine === this._fpAsked && K.get(name) === p && !looks.some(x => x.out === l.out)) { K.delete(name); l.out.forEach(t => this.gl.deleteTexture(t)); } }, () => {});
    F.act = null; return true;
  },

  /* A shape of the arms out of its bundle: the site's own mesh packing (siteloader.js: _meshArrays), and what each corner hangs from. */
  async _fpShape(buf) {
    const n = new DataView(buf).getUint32(4, true), { m, files } = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n))), part = k => new Uint8Array(buf, 8 + n + files[k][0], files[k][1]);
    /* the site's own reader takes a mesh out of the files it holds: lend it this one */
    const id = 'fp' + (this._fpLent = (this._fpLent || 0) + 1); this._urls['fp|' + id] = { w: id }; this.files.set(id + '#mesh', new Blob([part('mesh')]));
    const [A, S] = await Promise.all([this._meshArrays('fp', id, m), inflate(part('skin'))]); this.files.delete(id + '#mesh'); delete this._urls['fp|' + id];
    const nj = m.joints.length, U = new Float32Array(S, 0, nj * 12), b = new Uint8Array(S, nj * 48), NV = m.nv;
    return Object.assign(A, { m, U, j: b.subarray(0, NV * 4), w: b.subarray(NV * 4, NV * 7) });
  },
  /* The arms as one mesh: every shape's corners end to end. */
  _fpMesh(shapes) {
    const gl = this.gl, NV = shapes.reduce((n, s) => n + s.m.nv, 0), NI = shapes.reduce((n, s) => n + s.idx.length, 0), M = { pos: new Float32Array(NV * 3), nrm: new Float32Array(NV * 3), uv: new Float32Array(NV * 2), idx: new Uint16Array(NI), slot: new Uint8Array(NV * 4), w: new Float32Array(NV * 4), joints: [], U: [], parts: [], count: NI };
    let v = 0, i = 0;
    for (const s of shapes) {
      const n = s.m.nv, base = M.joints.length; M.pos.set(s.pos, v * 3); M.nrm.set(s.nrm, v * 3); M.uv.set(s.uv, v * 2); s.idx.forEach((x, k) => { M.idx[i + k] = x + v; });
      for (let k = 0; k < n; k++) { let left = 63; for (let c = 1; c < 4; c++) { const w = s.w[(c - 1) * n + k]; left -= w; M.w[(v + k) * 4 + c] = w / 63; M.slot[(v + k) * 4 + c] = base + s.j[c * n + k]; } M.w[(v + k) * 4] = left / 63; M.slot[(v + k) * 4] = base + s.j[k]; }
      s.m.joints.forEach((j, k) => { M.joints.push(j); M.U.push(s.U.subarray(k * 12, k * 12 + 12)); });
      for (const p of s.m.parts) M.parts.push({ first: i + p.first, count: p.count, paint: true, uvscale: 1, length: 36 });
      v += n; i += s.idx.length;
    }
    M.S = new Float32Array(M.joints.length * 12); M.p = new Float32Array(NV * 3); M.n = new Float32Array(NV * 3);
    const vao = M.vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    M.bufs = [[M.p, 3, gl.DYNAMIC_DRAW], [M.uv, 2, gl.STATIC_DRAW], [M.n, 3, gl.DYNAMIC_DRAW]].map(([d, n, use], loc) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, d, use); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 0, 0); return b; });
    M.ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, M.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, M.idx, gl.STATIC_DRAW); gl.bindVertexArray(null);
    return Object.assign(M, { indexType: gl.UNSIGNED_SHORT, indexSize: 2, meta: { pmin: [0, 0, 0], pmax: [0, 0, 0] } });
  },
  _fpDrop() { const F = this._fp, M = F && F.mesh, gl = this.gl; if (!M) return; gl.deleteVertexArray(M.vao); for (const b of [...M.bufs, M.ib]) gl.deleteBuffer(b); F.mesh = F.key = null; },

  /* A target for one arm's three pictures. */
  _fpTargets(w, h) {
    const gl = this.gl, aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    return [gl.RGBA8, gl.RGBA8, gl.R8].map(f => {
      const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(w, h))) + 1, f, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8); return t;
    });
  },
  _fpMat(name, m) {
    const K = this._fpMats || (this._fpMats = new Map()); if (K.has(name)) return K.get(name);
    const O = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }, pic = rel => this._fpGet(rel).then(b => createImageBitmap(new Blob([b], { type: 'image/avif' }), O));   /* opened for each: two cloths may share a sheet, and the first done with it closes it */
    const p = Promise.all([pic(m.c), pic(m.s)]).then(bmp => {
      const gl = this.gl; let J = this._fpJoin;
      if (!J) { J = this._fpJoin = { prog: this._start(GLOVE_VS, JOIN_FS), fbo: gl.createFramebuffer(), vao: gl.createVertexArray() }; if (!gl.getProgramParameter(J.prog, gl.LINK_STATUS)) throw new Error(this._why(J.prog)); }
      const raw = bmp.map((b, i) => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, i ? gl.R8 : gl.RGBA8, i ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, b); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; });
      const w = bmp[0].width, h = bmp[0].height, tex = this._fpTargets(w, h), U = n => gl.getUniformLocation(J.prog, n), n = m.p[0] === 'x' ? 2 : 0, rows = n + Math.ceil((m.p.length - n) / 2) / 2;
      gl.useProgram(J.prog); gl.uniform1i(U('tC'), 0); gl.uniform1i(U('tS'), 1); gl.uniform2f(U('uS'), bmp[1].width, bmp[1].height);
      gl.uniform4fv(U('uR'), [...PLANES].flatMap(c => { const i = m.p.indexOf(c), j = i - n; return i < 0 ? [0, 0, 0, 0] : j < 0 ? [0, i / rows, 1, 1 / rows] : [(j & 1) / 2, (n + (j >> 1) / 2) / rows, 0.5, 0.5 / rows]; }));
      gl.uniform1fv(U('uK'), [...PLANES].map((c, i) => m.k[c] ?? [0.5, 0.5, 0.6, 0, 1, 0][i]));
      gl.bindFramebuffer(gl.FRAMEBUFFER, J.fbo); tex.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0)); gl.drawBuffers([0, 1, 2].map(i => gl.COLOR_ATTACHMENT0 + i));
      gl.viewport(0, 0, w, h); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.bindVertexArray(J.vao); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(null);
      tex.forEach((_, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, null, 0)); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      raw.forEach(t => gl.deleteTexture(t)); bmp.forEach(b => b.close());
      tex.forEach(t => { gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, t); gl.generateMipmap(gl.TEXTURE_2D); });
      return { out: tex, sheen: m.sheen, cloth: m.sheen ? 1 : 0 };
    });
    K.set(name, p); p.catch(() => K.delete(name)); return p;
  },
  /* A pair of gloves' finish, made as the renderer makes one for the gloves' own page but smaller, and kept apart from it: { left, right }.
     own: { item }, the gloves that are the item themselves, else which ones, by definition, paint, seed and wear. */
  async _fpGloves(own, model) {
    let it = own.item; const { seed = 0, wear = 0 } = own;
    if (!it) {
      let k = this.catalog.kits[own.paintindex];
      if (this._bundle) {   /* the site: the finish's own bundle */
        const m = await this._get('i/' + own.defindex + '_' + own.paintindex + '.json', 'json'), b = await this._bundle(m.k); k = b.kit;
        if (m.g) this._g3src = Object.assign(this._g3src || {}, { [k.glove3.fs]: this._get(m.g, 'text') });
      }
      it = { k, kitId: String(own.paintindex) }; Object.assign(it, await this._gloveTex(k));
    } else if (it.spent || !(it.g2tex || it.g3)) Object.assign(it = { k: it.k, kitId: it.kitId }, await this._gloveTex(it.k));
    const L = Object.assign(matchLook('glove', 99), { gloveRes: GLOVE_RES }), rec = [{ left: 1, seedAlt: 0 }, { left: 0, seedAlt: 1 }], X = await this.fpIndex(), shape = await this._fpGet(X.gloves[model], b => this._fpShape(b));
    for (const p of shape.m.parts) if (p.m !== 'skin') rec[p.left ? 0 : 1] = p;
    const fake = Object.assign({}, it, { parts: [] }), c = it.k.glove3 || it.k.glove2, P = it.k.glove2 && it.k.glove2.p, out = rec.map((r, i) => {
      fake.parts[8 + i] = { rec: r }; const tgt = this._gloveBake(fake, 8 + i, seed, wear, L); this._gb[8 + i] = undefined;   /* not the renderer's own to write over */
      return { out: tgt.tex, tex: tgt.tex, sheen: it.k.glove3 ? c.sheen : P.g_flSheenScale ?? 0.667, cloth: c.cloth ? 1 : 0 };
    });
    if (!own.item || it !== own.item) { const gl = this.gl, used = new Set(this.item.tex); for (const t of [...(it.g2tex || []), ...(it.g3 ? it.g3.tex : [])]) if (t !== this._white && t !== this._flat && !used.has(t)) { gl.deleteTexture(t); if (t._key) this.textures.delete(t._key); } }
    return { left: out[0], right: out[1] };
  },

  /* What a finish of gloves is made from, as SkinRenderer.setItem loads it. */
  async _gloveTex(k) {
    const t = k.glove2 && k.glove2.t, g = k.glove3;
    if (g) return { g3: { src: await this._glove3Src(g.fs), tex: await Promise.all([...GLOVE3_MAPS.map(n => g.t[n] ? this._tex(g.t[n], { nearest: n === 'TintId', srgb: GLOVE3_SRGB.includes(n) }) : this._white), ...GLOVE3_LAYERS.map(n => this._texArray(g.t[n], GLOVE3_SRGB.includes(n)))]) } };
    return { g2tex: await Promise.all([...['LayerMask', 'Surface', 'Noise', 'Normal', 'Pattern'].map(n => this._tex(t[n])), ...['Detail', 'DetailNormal', 'DamageNormal', 'Grunge'].map(n => this._texArray(t[n]))]) };
  },

  /* ---- the weapon's moving parts ---- */
  /* What is needed to move a body's parts: its corners as they came, and which hang from which bone. */
  _fpBody(it) {
    const F = this._fp, B = F.clips.bodies[it.body], mesh = it.mesh, gl = this.gl;
    if (!B || B.nv !== mesh.meta.nv) throw new Error('first person: the file for ' + it.weaponKey + ' ' + it.body + ' is not for this mesh');
    if (!mesh.fpN) { mesh.fpN = new Float32Array(B.nv * 3); gl.bindBuffer(gl.ARRAY_BUFFER, mesh.bufs[2]); gl.getBufferSubData(gl.ARRAY_BUFFER, 0, mesh.fpN); gl.bindBuffer(gl.ARRAY_BUFFER, null); }
    const old = it.era && it.era.pose && it.w.bodies[it.body].old, un = old && B.old ? B.old : B.at, halves = F.clips.halves, back = un.slice(0, halves).map(undo), at = B.b.map(() => []); let v = 0;
    for (let i = 0; i < B.r.length; i += 2) { at[B.r[i]].push([v, v + B.r[i + 1]]); v += B.r[i + 1]; }
    const lo = Array.from({ length: halves }, () => [1e9, 1e9, 1e9]), hi = lo.map(() => [-1e9, -1e9, -1e9]), name = i => F.clips.bones[B.b[i]], side = i => i < halves ? i : halves === 2 && name(i).endsWith('_l') ? 1 : 0;
    at.forEach((runs, i) => { for (const [a, b] of runs) for (let k = a * 3; k < b * 3; k++) { const s = side(i), x = mesh.pos[k], c = k % 3; if (x < lo[s][c]) lo[s][c] = x; if (x > hi[s][c]) hi[s][c] = x; } });
    F.body = { mesh, un, back, lo, hi, parts: at.map((runs, i) => ({ bone: B.b[i], runs, side: side(i), un: un[i], last: null })).slice(halves).filter(p => p.runs.length), p: null, n: null };
  },
  /* Put the item's corners back as they came. Any other view, and anything that reads them, wants them so. */
  _fpRest() {
    const F = this._fp, b = F && F.body, gl = this.gl; if (!b || !b.moved) return;
    b.moved = false; for (const p of b.parts) p.last = null; if (!gl.isBuffer(b.mesh.bufs[0])) return;   /* let go of since */
    gl.bindBuffer(gl.ARRAY_BUFFER, b.mesh.bufs[0]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.mesh.pos); gl.bindBuffer(gl.ARRAY_BUFFER, b.mesh.bufs[2]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.mesh.fpN);
  },
  /* The parts that hang from another bone than the main one, moved in the mesh's own frame, so that the main bone's placement brings them along. */
  _fpParts(P) {
    const b = this._fp.body, gl = this.gl, arms = this._fp.X.bones.n, m = new Float32Array(12); let from = Infinity, to = 0;
    for (const p of b.parts) {
      const i = arms + p.bone, gone = P.hide.includes(p.bone);
      place(m, 0, P.q, i * 4, P.t, i * 3); after(m, 0, m, 0, p.un, 0); after(m, 0, b.back[p.side], 0, m, 0);
      if (gone) for (let k = 0; k < 9; k++) m[k] = 0;   /* a part the clip has put away */
      if (p.last && m.every((x, k) => Math.abs(x - p.last[k]) < 1e-6)) continue;
      p.last = m.slice(); if (!b.p) { b.p = b.mesh.pos.slice(); b.n = b.mesh.fpN.slice(); }
      const S = b.mesh.pos, N = b.mesh.fpN, O = b.p, Q = b.n, [a, c, d, e, f, g, h, j, k, x, y, z] = m;
      for (const [s, t] of p.runs) {
        from = Math.min(from, s); to = Math.max(to, t);
        for (let v = s * 3, end = t * 3; v < end; v += 3) {
          const px = S[v], py = S[v + 1], pz = S[v + 2], nx = N[v], ny = N[v + 1], nz = N[v + 2];
          O[v] = a * px + e * py + h * pz + x; O[v + 1] = c * px + f * py + j * pz + y; O[v + 2] = d * px + g * py + k * pz + z;
          Q[v] = a * nx + e * ny + h * nz; Q[v + 1] = c * nx + f * ny + j * nz; Q[v + 2] = d * nx + g * ny + k * nz;
        }
      }
    }
    if (to <= from) return;
    b.moved = true;
    [[0, b.p], [2, b.n]].forEach(([i, d]) => { gl.bindBuffer(gl.ARRAY_BUFFER, b.mesh.bufs[i]); gl.bufferSubData(gl.ARRAY_BUFFER, from * 12, d, from * 3, (to - from) * 3); });
  },

  /* ---- the arms ---- */
  _fpArms(P) {
    const F = this._fp, X = F.X.bones, W = F.W, n = X.n, M = F.mesh, at = X.at, L = new Float32Array(12), J = F.joints;
    for (let i = 0; i < n; i++) { const p = X.parent[i]; if (P.has[i]) place(L, 0, P.q, i * 4, P.t, i * 3); else place(L, 0, P.q, i * 4, at[i], 0); if (p < 0) W.set(L, i * 12); else after(W, i * 12, W, p * 12, L, 0); }
    for (let i = n; i < J - 1; i++) {   /* the bones no clip turns: the forearm's two take their share of the hand's twist */
      const p = X.parent[i], tw = X.twist.find(t => t[0] === i), up = p < n; let c = 1, s = 0;
      if (tw) { const h = tw[1] * 4, [ax, ay, az, aw] = [-X.from_[0], -X.from_[1], -X.from_[2], X.from_[3]], [bx, by, bz, bw] = [P.q[h], P.q[h + 1], P.q[h + 2], P.q[h + 3]];
        let a = 2 * Math.atan2(aw * bx + ax * bw + ay * bz - az * by, aw * bw - ax * bx - ay * by - az * bz); a = (((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - Math.PI; c = Math.cos(a * tw[2]); s = Math.sin(a * tw[2]); }
      const flip = !tw && up ? -1 : 1;   /* the upper arm lies along the bone it hangs from the other way about */
      L.set([flip, 0, 0, 0, c, s, 0, -s, c * flip, ...at[i]]); after(W, i * 12, W, p * 12, L, 0);
    }
    W.set(F.hold[0], (J - 1) * 12);   /* a default knife rides on the weapon's own bone */
    const S = M.S; M.joints.forEach((j, k) => { after(S, k * 12, W, j * 12, M.U[k], 0); }); for (let i = 0; i < S.length; i++) S[i] *= INCH;
    const { pos, nrm, slot, w, p, n: o } = M;
    for (let v = 0, k = 0, end = pos.length; v < end; v += 3, k += 4) {
      const px = pos[v], py = pos[v + 1], pz = pos[v + 2], nx = nrm[v], ny = nrm[v + 1], nz = nrm[v + 2]; let x = 0, y = 0, z = 0, a = 0, b = 0, c = 0;
      for (let i = 0; i < 4; i++) {
        const u = w[k + i]; if (!u) break;
        const s = slot[k + i] * 12, A = S[s], B = S[s + 1], C = S[s + 2], D = S[s + 3], E = S[s + 4], G = S[s + 5], H = S[s + 6], I = S[s + 7], K = S[s + 8];
        x += u * (A * px + D * py + H * pz + S[s + 9]); y += u * (B * px + E * py + I * pz + S[s + 10]); z += u * (C * px + G * py + K * pz + S[s + 11]);
        a += u * (A * nx + D * ny + H * nz); b += u * (B * nx + E * ny + I * nz); c += u * (C * nx + G * ny + K * nz);
      }
      p[v] = x; p[v + 1] = y; p[v + 2] = z; o[v] = a; o[v + 1] = b; o[v + 2] = c;
    }
    const gl = this.gl; [[0, p], [2, o]].forEach(([i, d]) => { gl.bindBuffer(gl.ARRAY_BUFFER, M.bufs[i]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, d); });
  },

  /* ---- the view ---- */
  _fpClip(c) { const C = this._fp.clips.clips; return C[typeof c === 'number' ? c : Math.max(C.findIndex(x => x.k === c), 0)] || C[0]; },
  _fpPose(V) {
    const F = this._fp, rate = F.X.rate, P = pose(F.P, this._fpClip(V.clip), V.t || 0, rate), u = V.blend ?? 1;
    if (V.from && u < 1) mix(P, pose(F.O, this._fpClip(V.from.clip), V.from.t || 0, rate), u, F.X.bones.at);
    F.hold = Array.from({ length: F.clips.halves }, (_, i) => { const m = new Float32Array(12), k = F.X.bones.n + i; place(m, 0, P.q, k * 4, P.t, k * 3); return m; });
    if (F.body) this._fpParts(P);
    this._fpArms(P);
    /* what a shadow has to reach: the weapon's box and a hand's breadth round each hand */
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], off = F.off, reach = (p, r) => p.forEach((x, i) => { lo[i] = Math.min(lo[i], x + off[i] - r); hi[i] = Math.max(hi[i], x + off[i] + r); });
    if (F.body) F.hold.forEach((h, s) => { const m = new Float32Array(12); after(m, 0, h, 0, F.body.un[s], 0); for (let q = 0; q < 8; q++) reach(add(m3mulv(m, [0, 1, 2].map(i => (q >> i & 1 ? F.body.hi : F.body.lo)[s][i])), [m[9], m[10], m[11]]), 0); });
    else reach([F.hold[0][9], F.hold[0][10], F.hold[0][11]], 8);
    for (const h of F.X.bones.hands) reach([F.W[h * 12 + 9], F.W[h * 12 + 10], F.W[h * 12 + 11]], 5);
    lo[0] = Math.max(lo[0], 0);
    F.ball = [scale(add(lo, hi), 0.5), Math.hypot(...lo.map((x, i) => hi[i] - x)) / 2]; return P;
  },
  /* The game's camera. Its viewmodel_fov is an angle across a 4:3 picture whatever the screen's own shape: a wider one shows more at the sides
     and the same from top to bottom (Source's ScaleFOVByWidthRatio). A narrower one here keeps the whole of the 4:3 picture's width instead,
     with that picture at its foot: below it the arms come to an end. */
  _fpView(aspect, V) {
    const F = this._fp, it = this.item, hands = it === F.item, tx4 = Math.tan((V.fov || FOV) * DEG / 2), ty = aspect < 4 / 3 ? tx4 / aspect : tx4 * 0.75, tx = ty * aspect;
    const a = (FAR + NEAR) / (NEAR - FAR), b = 2 * FAR * NEAR / (NEAR - FAR);
    /* the eye is the origin, right is -y, up is +z: the two matrices multiplied out */
    const viewProj = new Float32Array([0, Math.min(0, aspect * 0.75 - 1), -a, 1, -1 / tx, 0, 0, 0, 0, 1 / ty, 0, 0, 0, 0, b, 0]);
    const v = { viewProj, eye: [0, 0, 0], basis: { right: [0, -1, 0], up: [0, 0, 1], fwd: [1, 0, 0] }, center: F.mid, lightCenter: F.mid, radius: 20, dist: F.mid[0], ty, cam: this.rig(it.weaponKey), ball: F.ball };
    if (hands) return Object.assign(v, { model: UNIT, trans: F.off });
    const put = s => { const m = new Float32Array(12); after(m, 0, F.hold[s], 0, F.body.un[s], 0); return { model: Array.from(m.subarray(0, 9)), trans: add([m[9], m[10], m[11]], F.off), lo: F.body.lo[s], hi: F.body.hi[s] }; };
    if (F.hold.length > 1) v.groups = [put(0), put(1)];
    Object.assign(v, F.hold.length > 1 ? { model: v.groups[0].model, trans: v.groups[0].trans } : put(0));
    v.hands = p => { p({ model: UNIT, trans: F.off }); this.gl.bindVertexArray(F.mesh.vao); this.gl.drawElements(this.gl.TRIANGLES, F.mesh.count, F.mesh.indexType, 0); };   /* the arms, as one of the things that cast a shadow (SkinRenderer._cast) */
    return v;
  },
  /* draw() with a first-person view comes here: the weapon as any item is drawn, then the hands over it. */
  _fpDraw(o) {
    const F = this._fp, it = this.item, V = o.view; if (!F || F.of !== it) return false;
    const [x, y, z] = V.offset || OFFSET; F.off = [y, -x, z];
    /* what the lights stand about: where the item's middle is when it is held still, so that they do not follow it */
    const rest = F.clips.clips[0].tracks[F.X.bones.n].t; F.mid = add([rest[0], rest[1], rest[2]], F.off);
    o = Object.assign({}, o, { turn: null, shade: null }); this._fpPose(V); F.on = true;
    try {
      if (!it.glove) this.draw(o);
      this.item = F.item; this._over = it.glove ? null : 'hands';
      this.draw(Object.assign({}, o, { seed: 0, wear: 0, stattrak: null, look: Object.assign({}, o.look, { paintGain: 1 }) }));   /* the showcase's exposure of a paint is that paint's own */
    } finally { this.item = it; this._over = null; F.on = false; }
    return true;
  },
  /* A part of the arms brings its own cloth. */
  _fpPart(part) { this.gl.uniform1f(this.U('uGSheen'), part.sheen); this.gl.uniform1f(this.U('uClothOn'), part.cloth); },

  /* ---- the game's timing ---- */
  /* Start 'draw', 'inspect' or 'idle' at `now` (seconds). which: one of the clips of that kind by its place among them; else one at random, by the game's odds. */
  fpPlay(kind, now, which) {
    const F = this._fp, C = F.clips.clips, L = C.map((c, i) => i).filter(i => C[i].k === kind); let i = L[which ?? 0];
    if (which == null && L.length > 1) { let r = Math.random() * L.reduce((s, x) => s + C[x].w, 0); i = L.find(x => (r -= C[x].w) < 0) ?? L[0]; }
    const was = F.act && this.fpAt(now), k = was && C[F.act.clip].k, w = was && WAY[k + kind];
    F.act = { clip: i, t0: now, from: w ? { clip: F.act.clip, t0: F.act.t0 } : null, way: w };
    return C[i].end;
  },
  /* The view at `now`: what draw() takes, with `still`: whether the next frame would be the same. rest: the idle is one moment of it, for whoever
     asked for no motion: what they ask to see played is. */
  fpAt(now, rest) {
    const F = this._fp, C = F.clips.clips; if (!F.act) F.act = { clip: 0, t0: now, from: null };
    let A = F.act; const c = C[A.clip];
    if (c.k !== 'idle' && now - A.t0 >= c.end - LAST) A = F.act = { clip: 0, t0: A.t0 + c.end - LAST, from: { clip: A.clip, t0: A.t0 }, way: WAY[c.k + 'idle'] };
    const t = now - A.t0, end = rest && C[A.clip].k === 'idle' ? 0 : C[A.clip].end, V = { mode: 'fp', clip: A.clip, t: C[A.clip].k === 'idle' ? (end > 0 ? t % end : 0) : t };
    if (A.from) { let u = t / A.way[0]; if (u >= 1) A.from = null; else { V.blend = A.way[1] ? u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) ** 2 : u; const f = C[A.from.clip]; V.from = { clip: A.from.clip, t: f.k === 'idle' ? (rest || !(f.end > 0) ? 0 : (now - A.from.t0) % f.end) : now - A.from.t0 }; } }
    V.still = !A.from && !(end > 0); return V;
  },
};

return { FIRSTPERSON }; })());
Object.assign(all, (() => {
/* The name tag: the small black plate a renamed gun or knife wears, with its name on it.
   The game has one plate for all of them, hung on the weapon's `nametag` attachment, and writes
   the name into a copy of the plate's picture (tools/nametag.py: where each weapon's plate sits,
   and the game's own rule for the text). Mixed into SkinRenderer as the charms are.

     await R.setNameTag({ mesh, layout, mounts, left, text, tex })   once: the plate itself
     R.setName('Fluffy')                                            after setItem; null takes it off

   A page has both in one (SiteRenderer): `list` is the item's own (i/<item>.json), whose `l` names the plate's file.

     await R.nameTag(list, 'Fluffy')                                after open, as its stickers are

   Read from the game: the plate, its picture and material, its place on every body, the text's
   corner (0.04, 0.038 of the picture), its grey (241) and its font (Arial Narrow).
   A guess: the size of the letters. The recipe names none. At 40 of the picture's 512 the
   capitals sit in the middle of the black field, and the twenty capitals a name can have just
   fill it, so that is what is used; a wider name is drawn smaller. */
const SIZE = 40, ASCENT = 0.905, NARROW = 0.82;   /* the letters; Arial's height above the line; how wide Arial Narrow is beside Arial */

/* A name as it is written on the plate: one line, no control characters, and no longer than the plate could hold. */
const plateName = s => [...String(s ?? '').normalize('NFC').replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, 40).join('');

const NAMETAG = {
  async setNameTag(src) {
    if (this._nt) return this._nt;
    const { nv, ni } = src.layout, m = src.mesh, [plate, rm] = await Promise.all([this._bitmap(src.tex.color), this._bitmap(src.tex.rm)]);
    /* the plate is every item's: its pictures stay out of the store that is emptied between items */
    return this._nt = { nv, ni, plate, rm: this._ntUp(rm, this.gl.RGBA8), mounts: src.mounts, left: src.left || {}, text: src.text,
      pos: new Float32Array(m, 0, nv * 3), nrm: new Float32Array(m, nv * 12, nv * 3), uv: new Float32Array(m, nv * 24, nv * 2), idx: new Uint16Array(m, nv * 32, ni) };
  },
  async nameTag(list, name) {
    const it = this.item; if (!list.l || !plateName(name)) return 0;
    if (!this._nt) { const b = await this._bundle(list.l); await this.setNameTag(Object.assign({}, b, { mesh: await this.files.get(list.l + '#mesh').arrayBuffer() })); }
    return this.item === it && this.setName(name) ? 1 : 0;
  },
  /* The current item's name. False if there is no plate for it, or nothing to write. */
  setName(name) {
    const it = this.item, S = this._nt, s = plateName(name); if (!it) return false;
    if (!S || !s || it.glove) { this._ntDrop(it); return false; }
    if (it.nt && it.nt.name === s) return true;
    /* an earlier pose of a body is a mesh of its own, with the plate where that pose has it */
    const old = it.era && it.era.pose && it.w.bodies[it.body].old, M = S.mounts[it.weaponKey] || {}, at = M[it.body + (old ? '.old' : '')]; this._ntDrop(it); if (!at) return false;
    const gl = this.gl, n = S.nv * 3, pos = new Float32Array(n), nrm = new Float32Array(n);
    for (let i = 0; i < n; i += 3) for (let r = 0; r < 3; r++) {
      const a = at[r * 4], b = at[r * 4 + 1], c = at[r * 4 + 2];
      pos[i + r] = a * S.pos[i] + b * S.pos[i + 1] + c * S.pos[i + 2] + at[r * 4 + 3]; nrm[i + r] = a * S.nrm[i] + b * S.nrm[i + 1] + c * S.nrm[i + 2];
    }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const bufs = [[0, pos, 3], [1, S.uv, 2], [2, nrm, 3]].map(([loc, data, k]) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, k, gl.FLOAT, false, 0, 0); return b; });
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, S.idx, gl.STATIC_DRAW); bufs.push(ib);
    gl.bindVertexArray(null);
    it.nt = { name: s, vao, bufs, tex: this._ntWrite(s), half: (S.left[it.weaponKey] || []).includes(it.body) ? 1 : 0 };
    return true;
  },
  _ntDrop(it) { const t = it && it.nt, gl = this.gl; if (!t) return; gl.deleteVertexArray(t.vao); t.bufs.forEach(b => gl.deleteBuffer(b)); gl.deleteTexture(t.tex); it.nt = null; },
  /* The plate's picture with the name over it. Arial Narrow where the machine has it, else Arial
     (or whatever stands in for it) drawn as narrow; the browser finds letters neither has. */
  _ntWrite(s) {
    const gl = this.gl, { plate, text } = this._nt, w = plate.width, h = plate.height, k = w / 512, c = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }), x = c.getContext('2d');
    x.drawImage(plate, 0, 0);
    const wide = f => { x.font = '40px ' + f; return x.measureText('Name tag 0').width; }, has = wide('"' + text.font + '",monospace') !== wide('monospace');
    const font = has ? '"' + text.font + '",Arial,sans-serif' : 'Arial,Helvetica,sans-serif', thin = has ? 1 : NARROW, left = text.at[0] * w, room = w - 2 * left;
    x.direction = 'ltr'; x.textBaseline = 'alphabetic'; x.fillStyle = 'rgb(' + text.color + ')';
    x.font = SIZE * k + 'px ' + font; const fit = Math.min(1, room / (x.measureText(s).width * thin || 1));
    /* a name that had to be made smaller keeps to the middle of the line a full-sized one stands on */
    x.translate(left, text.at[1] * w + SIZE * k * (ASCENT - 0.358 * (1 - fit))); x.scale(thin * fit, fit); x.fillText(s, 0, 0);
    return this._ntUp(c, gl.SRGB8_ALPHA8);
  },
  _ntUp(pic, kind) {
    const gl = this.gl, t = gl.createTexture(), an = gl.getExtension('EXT_texture_filter_anisotropic'); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, kind, gl.RGBA, gl.UNSIGNED_BYTE, pic); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    return t;
  },
  /* Drawn after the weapon by the build that just lit it, as a finished material: its picture, and its roughness and metalness. */
  _ntDraw(it, L) {
    const gl = this.gl, U = n => this.U(n), t = it.nt; gl.bindVertexArray(t.vao);
    gl.uniform1i(U('uBake'), 2); gl.uniform1f(U('uHasOcc'), 1); gl.uniform4f(U('uGlit'), 0, 0, 0, 0); gl.uniform3f(U('uIrid'), 0, 0, 0); gl.uniform1f(U('uPearl'), 0); gl.uniform1f(U('uMetalBias'), L.metalBias); gl.uniform1f(U('uNrmMap'), 0);
    [[3, t.tex], [4, this._nt.rm], [8, this._white], [7, this._flat]].forEach(([u, x]) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, x); });
    gl.drawElements(gl.TRIANGLES, this._nt.ni, gl.UNSIGNED_SHORT, 0); gl.bindVertexArray(null);
  },
};

return { plateName, NAMETAG }; })());
return all;
};