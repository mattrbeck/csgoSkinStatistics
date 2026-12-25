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
import { angleBasis } from './skinrender.js';

const W = 256, H = 128, N = 32;
const inflated = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
/* For each of n places over m texels: the first of the four it is drawn from, and how much of each (Catmull-Rom). */
const taps = (n, m) => Array.from({ length: n }, (_, i) => {
  const x = (i + 0.5) * m / n - 0.5, a = Math.floor(x), f = x - a;
  return [a - 1, ((-0.5 * f + 1) * f - 0.5) * f, (1.5 * f - 2.5) * f * f + 1, ((-1.5 * f + 2) * f + 0.5) * f, (0.5 * f - 0.5) * f * f];
});

/* The bytes of a scene's file -> what setMapScene takes. */
export async function readMapScene(bytes) {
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

export const MAPS = {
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
