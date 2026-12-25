/* The map light check: items by scenes, drawn with the site's own renderer and files, beside the
   icon's light; and the numbers that go with it (tools/map_check.mjs runs this).

     grid({ scenes, items, shade, heading, back })   -> a sheet, as a data: address; back: 1 the blurred surroundings, 'strip' the page's own strip
     cost({ item, scene })                           ms a frame, both lights, and what a switch costs
     clips({ item, scene, at })                      how much of an item clips, by the way the viewer faces
     leaks(), builds()                               textures over many switches; programs compiled for them
     turns(), sunSpot()                              the sun, the reflections and the backdrop turn as one, looking up and down too; the sky is bright where the sun is said to be
     same()                                          the icon's light, before and after a map: not a byte apart */
import { SiteRenderer } from './site/siteloader.js';
import { readMapScene } from './mapscene.js';
import { MAP_TONE } from './skinrender.js';

const BACK_VS = `#version 300 es
out vec2 p; void main(){ p=vec2(gl_VertexID==1?3.0:-1.0,gl_VertexID==2?3.0:-1.0); gl_Position=vec4(p,1.0,1.0); }`;
const BACK_FS = `#version 300 es
precision highp float; precision highp sampler2DArray;
in vec2 p; uniform sampler2DArray tEnv; uniform mat3 uB; uniform vec4 uP; out vec4 frag;   /* uP: half the field across and up (tangents), the layer, the exposure */
vec3 l2s(vec3 c){ c=clamp(c,0.0,1.0); return mix(c*12.92,1.055*pow(c,vec3(1.0/2.4))-0.055,step(vec3(0.0031308),c)); }
${'MAP_TONE'}
void main(){
  vec3 d=normalize(uB*vec3(p*uP.xy,1.0)); vec2 uv=vec2(-atan(d.y,d.x)*0.15915494,acos(clamp(d.z,-1.0,1.0))*0.31830989); float l=floor(uP.z);
  vec3 c=mix(textureLod(tEnv,vec3(uv,l),0.0).rgb,textureLod(tEnv,vec3(uv,min(l+1.0,7.0)),0.0).rgb,uP.z-l)*uP.w;
  c=mapTone(c); float n=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(0.06711056,0.00583715))));
  frag=vec4(c+(n-0.5)/255.0,1.0);   /* a grain of half a level: so smooth a picture shows its steps */
}`;
/* The surroundings over the whole canvas, opaque and out of focus, for behind the item: draw it, take the picture, then draw the item on its own as ever.
   pitch: how far up it looks; fov: degrees from bottom to top; blur: 0 to 1, a roughness; ev: stops brighter. False where there is no map. */
Object.assign(SiteRenderer.prototype, { drawMapBackdrop({ heading = 0, pitch = 0, fov = 60, blur = 0.3, ev = 0 } = {}) {
  const gl = this.gl, m = this._ms; if (!m) return false;
  if (!this._mback) {
    const prog = this._mback = this._start(BACK_VS, BACK_FS.replace('MAP_TONE', MAP_TONE)); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('backdrop: ' + this._why(prog));
    this._mu = Object.fromEntries(['uB', 'uP', 'uTone', 'tEnv'].map(n => [n, gl.getUniformLocation(prog, n)])); this._mvao = gl.createVertexArray();
  }
  const { width: w, height: h } = this.canvas, V = this._mapView(heading, pitch), t = Math.tan(fov * Math.PI / 360);
  gl.useProgram(this._mback); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
  gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._map); gl.uniform1i(this._mu.tEnv, 10);
  gl.uniformMatrix3fv(this._mu.uB, false, [...V.right, ...V.up, ...V.fwd]); gl.uniform4f(this._mu.uP, t * w / h, t, blur * 7, m.exposure * 2 ** ev); gl.uniform4fv(this._mu.uTone, m.tone);
  gl.bindVertexArray(this._mvao); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(null);
  if (this._env) gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._env);
  gl.enable(gl.DEPTH_TEST); gl.activeTexture(gl.TEXTURE7); return true;
} });

const ITEMS = {
  ak: ['AK-47 Case Hardened', 7, 44, 661, 0.12], m4: ['M4A1-S Printstream', 60, 984, 100, 0.02], awp: ['AWP Asiimov', 9, 279, 1, 0.2], doppler: ['Karambit Doppler', 507, 418, 200, 0.01],
  fade: ['Butterfly Knife Fade', 515, 38, 412, 0.01], deagle: ['Desert Eagle Blaze', 1, 37, 1, 0.01], gloves: ["Sport Gloves Pandora's Box", 5030, 10037, 1, 0.1],
  holo: ['AK-47 Redline, holo stickers, StatTrak', 7, 282, 1, 0.12, { stickers: [0, 1, 2, 3].map(slot => ({ slot, id: 76, wear: 0, rot: 0, x: 0, y: 0 })), stattrak: 1337, charms: [{ id: 1, at: null, seed: 50000 }] }],
};
const gl0 = WebGL2RenderingContext.prototype, live = new Set(); let programs = 0;
for (const [make, drop] of [['createTexture', 'deleteTexture']]) { const m = gl0[make], d = gl0[drop]; gl0[make] = function () { const t = m.call(this); live.add(t); return t; }; gl0[drop] = function (t) { live.delete(t); return d.call(this, t); }; }
{ const l = gl0.linkProgram; gl0.linkProgram = function (p) { programs++; return l.call(this, p); }; }

const cv = document.getElementById('c'), base = new URLSearchParams(location.search).get('r') || '/r/'; let R, on = null;
const scenes = new Map(), bytes = new Map();
const { scenes: index, strip } = await (await fetch(base + 'm/index.json')).json(), strips = new Map();
async function scene(id) { if (!scenes.has(id)) { bytes.set(id, await (await fetch(base + index.find(s => s.id === id).file)).arrayBuffer()); scenes.set(id, await readMapScene(bytes.get(id))); } return scenes.get(id); }
async function item(id) {
  if (!R) R = new SiteRenderer(cv, base);
  if (on === id) return ITEMS[id]; on = id;
  const [, def, kit, , , x = {}] = ITEMS[id]; await R.open(def, kit, null, { stattrak: x.stattrak != null });
  if (x.stickers) await R.stickers(x.stickers); if (x.charms) await R.charms(x.charms);
  return ITEMS[id];
}
const args = ([, , , seed, wear, x = {}], look = {}, more = {}) => Object.assign({ seed, wear, look, stattrak: x.stattrak }, more);
const size = (w, h) => { if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } };
const done = () => { const gl = R.gl; gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); };

/* The strip behind the item, as the page lays it: w x h pixels showing `deg` degrees of its height. */
async function onStrip(x, id, heading, at, w, h, deg = 47) {
  const s = index.find(q => q.id === id); if (!strips.has(id)) strips.set(id, await createImageBitmap(await (await fetch(base + s.back)).blob()));
  const sh = strip.height * deg / (strip.up + strip.down), sw = sh * w / h, sx = (((s.face + heading) / 360 % 1 + 1) % 1) * strip.width - sw / 2;
  x.save(); x.beginPath(); x.rect(...at, w, h); x.clip(); const W = Math.round(strip.width * w / sw), X = Math.round(sx * w / sw); for (const k of [-1, 0, 1]) x.drawImage(strips.get(id), at[0] + k * W - X, at[1] + (sh - strip.height) / 2 * h / sh, W, strip.height * h / sh); x.restore();   /* whole pixels: no line where it meets itself */
}
window.ids = () => index.map(s => s.id);
window.grid = async ({ scenes: ss = window.ids(), items = Object.keys(ITEMS), shade = 0, heading = 0, back = 1, w = 320, h = 240, turn, fov = 60, blur = 0.3, both = 0 } = {}) => {
  const cols = [['icon', 0], ...ss.flatMap(s => both && index.find(x => x.id === s).states[0] === 'sun' ? [[s, 0], [s, 1]] : [[s, shade]])];
  const out = new OffscreenCanvas(cols.length * w, items.length * h + 18), x = out.getContext('2d'); x.fillStyle = '#26282e'; x.fillRect(0, 0, out.width, out.height); x.font = '12px sans-serif';
  const backs = [];
  for (const [i, id] of items.entries()) {
    const it = await item(id);
    for (const [j, [s, dark]] of cols.entries()) {
      const at = [j * w, i * h + 18], map = s !== 'icon';
      if (map) {
        R.setMapScene(await scene(s));
        if (back === 'strip') await onStrip(x, s, heading, at, w, h); else if (back) { if (!backs[j]) { size(w, h); R.drawMapBackdrop({ heading, fov, blur }); backs[j] = await createImageBitmap(cv); } x.drawImage(backs[j], ...at); }
      }
      size(w * 2, h * 2); R.draw(args(it, map ? { rig: 'map', heading, shade: dark } : {}, { turn })); x.drawImage(cv, ...at, w, h);
    }
  }
  x.fillStyle = '#fff'; cols.forEach(([s, dark], j) => x.fillText(s + (dark ? ' shade' : ''), j * w + 4, 13));
  const f = new FileReader(); f.readAsDataURL(await out.convertToBlob({ type: 'image/jpeg', quality: 0.9 })); await new Promise(k => { f.onload = k; }); return f.result;
};
/* One item in every scene, over the strip, as the page has it at first. */
window.stage = async ({ item: id = 'm4', scenes: ss = window.ids(), headings = [0], shade = 0, cols = 5, w = 400, h = 300 } = {}) => {
  const all = ss.flatMap(s => headings.map(q => [s, q])), out = new OffscreenCanvas(cols * w, Math.ceil(all.length / cols) * h), x = out.getContext('2d'), it = await item(id); x.font = '13px sans-serif';
  for (const [i, [s, heading]] of all.entries()) {
    const at = [i % cols * w, Math.floor(i / cols) * h]; await onStrip(x, s, heading, at, w, h); R.setMapScene(await scene(s)); size(w * 2, h * 2); R.draw(args(it, { rig: 'map', heading, shade })); x.drawImage(cv, ...at, w, h);
    x.fillStyle = '#000a'; x.fillRect(...at, 210, 18); x.fillStyle = '#fff'; x.fillText(s + (heading ? '  turned ' + heading : ''), at[0] + 5, at[1] + 13);
  }
  const f = new FileReader(); f.readAsDataURL(await out.convertToBlob({ type: 'image/jpeg', quality: 0.9 })); await new Promise(k => { f.onload = k; }); return f.result;
};
window.backs = async ({ scenes: ss = window.ids(), heading = 0, w = 480, h = 270, fov = 60, blur = 0.3, cols = 4 } = {}) => {
  if (!R) R = new SiteRenderer(cv, base); const out = new OffscreenCanvas(cols * w, Math.ceil(ss.length / cols) * h), x = out.getContext('2d'); x.font = '12px sans-serif'; x.fillStyle = '#f33';
  for (const [i, s] of ss.entries()) { size(w, h); R.setMapScene(await scene(s)); R.drawMapBackdrop({ heading, fov, blur }); x.drawImage(cv, i % cols * w, Math.floor(i / cols) * h); x.fillText(s, i % cols * w + 4, Math.floor(i / cols) * h + 13); }
  const f = new FileReader(); f.readAsDataURL(await out.convertToBlob({ type: 'image/jpeg', quality: 0.9 })); await new Promise(k => { f.onload = k; }); return f.result;
};
window.cost = async ({ item: id = 'ak', scene: s = 'de_dust2', n = 60, w = 1280, h = 960 } = {}) => {
  const it = await item(id), sc = await scene(s); size(w, h); R.setMapScene(sc);
  const run = look => { const o = args(it, look); R.draw(o); done(); const one = () => { const t = performance.now(); for (let i = 0; i < n; i++) R.draw(o); done(); return (performance.now() - t) / n; }; return [one(), one(), one()].sort((a, b) => a - b)[0]; };
  const icon = run({}), sun = run({ rig: 'map' }), shade = run({ rig: 'map', shade: 1 }), icon2 = run({});
  let t = performance.now(); for (let i = 0; i < 10; i++) await readMapScene(bytes.get(s)); const read = (performance.now() - t) / 10;
  t = performance.now(); for (let i = 0; i < 10; i++) R.setMapScene(sc); done(); const set = (performance.now() - t) / 10;
  size(480, 270); R.drawMapBackdrop({}); done(); t = performance.now(); for (let i = 0; i < 20; i++) R.drawMapBackdrop({ heading: i }); done(); const back = (performance.now() - t) / 20;
  const r = v => +v.toFixed(2); return { item: it[0], size: w + 'x' + h, kind: R.kind, icon: r(icon), icon2: r(icon2), sun: r(sun), shade: r(shade), read: r(read), set: r(set), backdrop: r(back) };
};
window.leaks = async ({ item: id = 'holo', n = 20 } = {}) => {
  const it = await item(id); size(512, 384); R.setMapScene(null); R.draw(args(it)); const before = live.size, p0 = programs, seen = [];
  for (let i = 0; i < n; i++) { const s = index[i % index.length].id; R.setMapScene(await scene(s)); R.draw(args(it, { rig: 'map', heading: i * 20 })); R.drawMapBackdrop({}); seen.push(live.size); }
  const kinds = Object.keys(R._progs); R.setMapScene(null); R.draw(args(it)); return { before, during: [Math.min(...seen), Math.max(...seen)], after: live.size, programs: programs - p0, kinds, error: R.gl.getError() };
};
window.builds = async () => {   /* every kind of item, icon's light first and then a map's: does a map ask for a program the item did not have? */
  const rows = {}; for (const id of Object.keys(ITEMS)) { const it = await item(id); size(512, 384); R.draw(args(it)); const a = Object.keys(R._progs).join(), p = programs; R.setMapScene(await scene('de_dust2')); R.draw(args(it, { rig: 'map' })); rows[id] = { kind: R.kind, more: programs - p, same: a === Object.keys(R._progs).join() }; } return rows;
};
window.turns = async () => {
  const rows = []; const it = await item('ak'); const v3 = (m, v) => [0, 1, 2].map(k => m[k] * v[0] + m[3 + k] * v[1] + m[6 + k] * v[2]), off = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
  for (const s of index.filter(x => x.states[0] === 'sun')) {
    const sc = await scene(s.id); R.setMapScene(sc);
    for (const heading of [0, 70, 200]) for (const pitch of [0, 40, -40]) {
      size(512, 384); let got; const keep = R.mapLights; R.mapLights = function (b, h, L) { const l = keep.call(this, b, h, L); got = { b, l }; return l; }; R.draw(args(it, { rig: 'map', heading, pitch }, { turn: [30, 10, 0] })); delete R.mapLights;
      const gl = R.gl, m = [...gl.getUniform(R.prog, R.U('uScene'))], to = v3(m, got.l[0].position.map(x => -x)), det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[3] * (m[1] * m[8] - m[2] * m[7]) + m[6] * (m[1] * m[5] - m[2] * m[4]);
      R.drawMapBackdrop({ heading, pitch }); const B = [...gl.getUniform(R._mback, R._mu.uB)];   /* what the item mirrors along a line of sight, and what the backdrop shows along it */
      const apart = Math.max(...[[0, 0, 1], [0.5, 0.2, 0.8], [-0.6, -0.5, 0.6]].map(q => off(v3(m, [0, 1, 2].map(k => got.b.right[k] * q[0] + got.b.up[k] * q[1] + got.b.fwd[k] * q[2])), v3(B, q))));
      rows.push([s.id, off(to, sc.sun.dir), det, apart]);
    }
  }
  const w = i => Math.max(...rows.map(r => r[i])).toFixed(6); return { sunOff: w(1), backdropOff: w(3), det: [Math.min(...rows.map(r => r[2])).toFixed(4), w(2)], n: rows.length };
};
/* All round at the sun's own height: is the sky brightest where the scene says the sun is, and not on the mirrored side?
   -> [how many degrees off the brightest direction is, how bright it is towards the sun, and towards its mirror image across north] */
window.sunSpot = async () => {
  const rows = {}; if (!R) R = new SiteRenderer(cv, base);
  for (const s of index.filter(x => x.states[0] === 'sun')) {
    const sc = await scene(s.id), [x, y, z] = sc.sun.dir, az = (Math.atan2(-y, x) * 180 / Math.PI + 360) % 360, el = Math.asin(z) * 180 / Math.PI; size(16, 16); R.setMapScene(sc);
    const at = a => { R.drawMapBackdrop({ heading: a - sc.face, pitch: el, fov: 8, blur: 0.25, ev: -2 }); const p = R.read().data; let n = 0; for (let i = 0; i < p.length; i += 4) n += p[i] + p[i + 1] + p[i + 2]; return n / 768; };
    let best = [-1]; for (let d = -175; d <= 180; d += 5) { const l = at(az + d); if (l > best[0]) best = [l, d]; } rows[s.id] = [best[1], Math.round(at(az)), Math.round(at(-az))];
  }
  return rows;
};
window.same = async () => {
  const rows = {}; const px = () => R.read().data.slice();
  for (const id of Object.keys(ITEMS)) { const it = await item(id); size(512, 384); R.setMapScene(null); R.draw(args(it)); const a = px(); R.setMapScene(await scene('de_ancient_night')); R.draw(args(it, { rig: 'map' })); R.drawMapBackdrop({}); R.draw(args(it)); const b = px(); let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i])); rows[id] = d; }
  return rows;
};
/* what the picture says: how bright the item is, how much of it is clipped */
window.levels = async ({ scenes: ss = window.ids(), items = Object.keys(ITEMS) } = {}) => {
  const rows = [];
  for (const id of items) for (const [s, shade] of [['icon', 0], ...ss.flatMap(s => index.find(x => x.id === s).states[0] === 'sun' ? [[s, 0], [s, 1]] : [[s, 0]])]) {
    const it = await item(id); size(512, 384); if (s !== 'icon') R.setMapScene(await scene(s)); R.draw(args(it, s === 'icon' ? {} : { rig: 'map', shade })); const p = R.read().data; let n = 0, sum = 0, clip = 0, hi = [];
    for (let i = 0; i < p.length; i += 4) if (p[i + 3] > 250) { const l = 0.2125 * p[i] + 0.7154 * p[i + 1] + 0.0721 * p[i + 2]; n++; sum += l; hi.push(l); if (Math.max(p[i], p[i + 1], p[i + 2]) > 253) clip++; }
    hi.sort((a, b) => a - b); rows.push([id, s + (shade ? ' shade' : ''), Math.round(sum / n), Math.round(hi[Math.floor(n * 0.9)]), +(clip / n * 100).toFixed(1)]);
  }
  return rows;
};
/* How much of an item clips, by the way the viewer faces (azimuths): [mean, 90th percentile, % with a channel at the top, % with all three] */
window.clips = async ({ item: id = 'm4', scene: s = 'de_dust2', at = [0, 45, 90, 135, 180, 225, 270, 315], shade = 0 } = {}) => {
  const it = await item(id), sc = await scene(s), rows = {}; R.setMapScene(sc); size(512, 384);
  for (const a of at) { R.draw(args(it, { rig: 'map', heading: a - sc.face, shade })); const p = R.read().data, l = []; let any = 0, all = 0; for (let i = 0; i < p.length; i += 4) if (p[i + 3] > 250) { l.push(0.2125 * p[i] + 0.7154 * p[i + 1] + 0.0721 * p[i + 2]); any += Math.max(p[i], p[i + 1], p[i + 2]) > 253; all += Math.min(p[i], p[i + 1], p[i + 2]) > 253; } l.sort((x, y) => x - y); rows[a] = [Math.round(l.reduce((x, y) => x + y, 0) / l.length), Math.round(l[Math.floor(l.length * 0.9)]), +(any / l.length * 100).toFixed(1), +(all / l.length * 100).toFixed(1)]; }
  return rows;
};
window.gpu = () => { if (!R) R = new SiteRenderer(cv, base); const gl = R.gl, d = gl.getExtension('WEBGL_debug_renderer_info'); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); };
window.ready = true;
