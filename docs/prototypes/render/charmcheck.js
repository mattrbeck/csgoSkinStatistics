/* The charm check: draw a charm the way Valve's inventory picture of it is drawn, with the
   site's own renderer, and score the two (tools/charms.py says where the models, the materials
   and the staging come from; tools/charm_check.mjs runs this).

   Nothing here shades anything. The charm is drawn by the same code that hangs it on a gun
   (charms.js), only there is no gun: an item with no parts and one charm, under the charm's own
   staging entry where a gun's would be, in the pose the model brings for its picture. */
import { SiteRenderer } from './site/siteloader.js';
import { DEFAULT_LOOK } from './skinrender.js';
import { charmParams } from './charms.js';
import { compare } from './score.js';

const W = 256, H = 192;                 /* what everything is scored at; Valve's pictures are twice that each way */
const HOST = [7, 282];                  /* any item the site draws the game's way: it brings the scene and its reflections */
const RAW = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }, INCH = 0.0254;

class Solo extends SiteRenderer {
  /* a charm's pictures come from the pack here, at their full size */
  async _bitmap(name) {
    if (!name.startsWith('kc/')) return super._bitmap(name);
    const r = await fetch(name.replace('kc/', 'kc/tex/')); if (!r.ok) throw new Error(name + ' ' + r.status);
    return createImageBitmap(await r.blob(), RAW);
  }
  /* charms on the current gun, from the pack's own index */
  async hung(D, charms, meshes) {
    const key = this.item.weaponKey.split('/')[0], on = D.hang[key] || Object.entries(D.hang).find(([k]) => key.endsWith(k))[1], hang = on[this.item.body] || on.hd;
    return Promise.all(charms.map(async c => {
      let d = D.charms[c.id]; if (d.as) d = D.charms[d.as];
      const mesh = meshes[d.shape] || (meshes[d.shape] = await (await fetch('kc/' + d.shape + '.bin')).arrayBuffer());
      return { at: c.at, seed: c.seed || 0, hang, mesh, shape: D.shapes[d.shape], mats: d.mats.map(m => this.named(D.materials[m])) };
    }));
  }
  named(m) { return Object.assign({}, m, m.seal ? { seal: 'kc/' + m.seal } : {}, { t: Object.fromEntries(Object.entries(m.t).map(([a, b]) => [a, typeof b === 'string' ? 'kc/' + b : b])) }); }
  /* the one charm, as the current item */
  async solo(shape, mesh, mats, seed, rig, o = {}) {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], k = INCH, F = [0, k, 0, 0, 0, 0, k, 0, k, 0, 0, 0];   /* the gun's axes in inches to the pack's: x left, y up, z forward, in metres */
    const P = shape.inspect || [], at = P[2] || [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    for (let i = 0; i < 8; i++) { const c = [0, 1, 2].map(j => (i >> j & 1 ? shape.hi : shape.lo)[j]); [1, 2, 0].forEach((r, j) => { const v = (at[r * 4] * c[0] + at[r * 4 + 1] * c[1] + at[r * 4 + 2] * c[2] + at[r * 4 + 3]) * k; lo[j] = Math.min(lo[j], v); hi[j] = Math.max(hi[j], v); }); }
    const host = this.host, body = { parts: [], pmin: lo, pmax: hi, posed: true };
    this.catalog.weapons.solo = { cls: 'gun', bodies: { hd: body } }; this.rig2.solo = rig;
    this._kcDrop(this.item);
    this.item = { weaponKey: 'solo', kitId: host.kitId, w: this.catalog.weapons.solo, k: host.k, mesh: { meta: body, vao: host.mesh.vao }, body: 'hd', parts: [], tex: host.tex };
    let seal = null;
    if (o.seal) {   /* a sticker from the site, sealed in the slab */
      const { src, shared, kits: [kit] } = await this._kits((await this._get('i/' + HOST.join('_') + '.json', 'json')).x, [{ id: o.seal }]);
      seal = { src, shared, kit };
    }
    await this.setCharms({ liquid: D.liquid, list: [{ seal, at: [0, 0, 0], seed, hang: { f: [{ m: F }], q: [[0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 1, 0, -1]] }, mesh, mats: mats.map(this.named), shape, pose: o.hang ? null : shape.inspect, still: o.still }] });
  }
}

let R, D, cv; const meshes = {}, refs = {};
/* A picture's pixels, straight alpha, at the size everything is scored at: the pictures CS2 itself drew are
   twice that size each way and are averaged down (alpha-weighted), the older ones are that size already. */
async function pixels(url) {
  const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status);
  const bmp = await createImageBitmap(await r.blob(), RAW), c = new OffscreenCanvas(bmp.width, bmp.height), x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(bmp, 0, 0); const im = x.getImageData(0, 0, bmp.width, bmp.height), k = bmp.width / W;
  if (k === 1 && bmp.height === H) return im;
  if (!Number.isInteger(k) || bmp.height !== H * k) throw new Error('a picture of ' + bmp.width + ' x ' + bmp.height);
  const d = im.data, out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let px = 0; px < W; px++) {
    let rr = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) { const q = ((y * k + j) * bmp.width + px * k + i) * 4, al = d[q + 3]; rr += d[q] * al; g += d[q + 1] * al; b += d[q + 2] * al; a += al; }
    const o = (y * W + px) * 4;
    if (a > 0) { out[o] = rr / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a / (k * k); }
  }
  return { data: out, width: W, height: H };
}
/* The frame, averaged down by `ss` (alpha-weighted, as a picture is resized), rows top to bottom, straight alpha. */
function frame(ss) {
  const gl = R.gl, w = W * ss, h = H * ss, px = new Uint8Array(w * h * 4), out = new Uint8ClampedArray(W * H * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);   /* premultiplied: colour x alpha over nothing */
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) { const k = (((H - 1 - y) * ss + j) * w + x * ss + i) * 4; r += px[k]; g += px[k + 1]; b += px[k + 2]; a += px[k + 3]; }
    const o = (y * W + x) * 4;
    if (a > 0) { out[o] = r * 255 / a; out[o + 1] = g * 255 / a; out[o + 2] = b * 255 / a; out[o + 3] = a / (ss * ss); }
  }
  return { data: out, width: W, height: H };
}
/* What score.js does not say: the difference pixel by pixel (no averaging over blocks), and which way each channel is off. */
function detail(ref, mine) {
  const a = ref.data, b = mine.data; let n = 0, mad = 0; const bias = [0, 0, 0], ma = [0, 0, 0];
  for (let i = 0; i < W * H * 4; i += 4) if (a[i + 3] > 127 && b[i + 3] > 127) { n++; for (let c = 0; c < 3; c++) { const d = b[i + c] - a[i + c]; mad += Math.abs(d); bias[c] += d; ma[c] += a[i + c]; } }
  return n ? { px: +(mad / (3 * n) / 255 * 100).toFixed(3), bias: bias.map(x => +(x / n).toFixed(2)), theirs: ma.map(x => +(x / n).toFixed(1)) } : { px: 100, bias: [0, 0, 0], theirs: [0, 0, 0] };
}
function png(img) { const c = new OffscreenCanvas(W, H), x = c.getContext('2d'); x.putImageData(new ImageData(img.data, W, H), 0, 0); return c.convertToBlob({ type: 'image/png' }).then(b => new Promise(ok => { const f = new FileReader(); f.onload = () => ok(f.result); f.readAsDataURL(b); })); }

window.charmInit = async () => {
  cv = document.getElementById('c');
  D = await (await fetch('kc/index.json')).json(); D.liquid = await (await fetch('liquid.fs.txt')).text();
  R = new Solo(cv, new URL('r/', location.href).href);
  cv.width = W; cv.height = H;
  await R.open(HOST[0], HOST[1], () => {}, {});
  R.draw({ seed: 0, wear: 0.05 }); R.host = R.item;
  return Object.keys(D.charms).length;
};
/* batch: [{ id, seeds: [...], seal: for the slab, the sticker in it, ref: another picture than its own }]. o: { ss, keep, look, stage: overrides for the staging, shift: [x, y] picture pixels, hang: as it hangs rather than as it is posed } */
window.charmRun = async (batch, o = {}) => {
  const ss = o.ss || 4, out = [];
  if (cv.width !== W * ss) { cv.width = W * ss; cv.height = H * ss; }
  for (const b of batch) {
    const c = D.charms[b.id];
    try {
      const sh = D.shapes[c.shape], mesh = meshes[c.shape] || (meshes[c.shape] = await (await fetch('kc/' + c.shape + '.bin')).arrayBuffer());
      const pic = b.ref || 'ref/' + c.picture.replace('econ/keychains/', '') + '_png.png', ref = refs[pic] || (refs[pic] = await pixels(pic));
      const rig = JSON.parse(JSON.stringify(D.rigs[c.stage])); if (o.rig) { Object.assign(rig.camera, o.rig.camera); Object.assign(rig.item, o.rig.item); if (o.rig.lights) for (const l of rig.lights) Object.assign(l, o.rig.lights[l.name]); }
      for (const seed of b.seeds) {
        const row = { id: b.id, name: c.name, seed };
        await R.solo(sh, mesh, c.mats.map(m => D.materials[m]), seed, rig, Object.assign({ seal: b.seal }, o));
        const s = o.shift || [0, 0], look = Object.assign({}, o.look);
        R.draw({ seed: 0, wear: 0.05, look, mode: o.mode || 0, pad: [1, 1, 2 * s[0] / W, -2 * s[1] / H] });
        const err = R.gl.getError(); if (err) throw new Error('GL error ' + err);
        const mine = frame(ss);
        Object.assign(row, compare(ref, mine), detail(ref, mine));
        for (const k of ['overlap', 'colour', 'tone']) row[k] = +row[k].toFixed(4);
        if (o.keep) row.png = await png(mine);
        out.push(row);
      }
    } catch (e) { out.push({ id: b.id, name: c && c.name, error: String(e && e.stack || e).slice(0, 400) }); }
    await R.trim();
  }
  return out;
};
/* The same charms where they belong, on guns. items: [{ w, k, seed, wear, charms: [{ id, at: [x, y, z], seed }] }];
   turns: the ways to turn each (SkinRenderer's turn, null the icon's own). Returns a picture a turn. */
window.charmHang = async (items, turns, o = {}) => {
  const ss = o.ss || 3, out = []; cv.width = W * ss; cv.height = H * ss;
  for (const t of items) try {
    await R.open(t.w, t.k, () => {}, {});
    await R.setCharms({ liquid: D.liquid, list: await R.hung(D, t.charms, meshes) });
    for (const turn of turns) { R.draw({ seed: t.seed, wear: t.wear, turn, look: o.look || {}, pad: o.pad || null }); const err = R.gl.getError(); if (err) throw new Error('GL error ' + err); out.push({ png: await png(frame(ss)), span: R.span(W / H, turn) }); }
  } catch (e) { out.push({ error: String(e && e.stack || e).slice(0, 400) }); }
  return out;
};
window.charmParams = (id, seed) => D.charms[id].mats.map(m => charmParams(D.materials[m], seed));
