/* The flat sticker check: draw a sticker the way Valve's inventory picture of it is drawn, with
   the site's own renderer and files, and score the two (tools/sticker_flat.py says where the
   picture, the model and the staging come from; tools/sticker_flat.mjs runs this).

   Nothing here shades anything. It is the site's renderer with two things swapped under it:
     the camera and lights  the staging entry of a sticker's picture, where a weapon's would be
     the surface            the game's flat square, drawn where the renderer draws the one
                            part of a weapon that shows only its sticker (the AK-47's
                            `sticker_gaps`), in place of that weapon
   So what is scored is the sticker pass as the item page runs it: the translated block, the
   pictures as the site serves them, the lighting. */
import { SiteRenderer } from './site/siteloader.js';
import { angleBasis, DEFAULT_LOOK } from './skinrender.js';
import { compare } from './score.js';

const W = 256, H = 192;                 /* Valve's picture */
const HOST = [7, 282];                  /* an item for the sticker pass to follow: any gun finish the site draws the game's way */
const RAW = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };

class Flat extends SiteRenderer {
  /* the square, in the scene's own inches: the item turned by its staged angle faces the camera
     with u running to the picture's right and v down it (the model's own axes say so) */
  _square(half) { return this._quad([0, 0, 0], [0, -2 * half, 0], [0, 0, -2 * half], [-1, 0, 0]); }
  /* a square anywhere in the scene: its centre, the edges u and v run along, the way it faces */
  _quad(c, eu, ev, n) {
    const gl = this.gl, rows = [];
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) rows.push(...c.map((x, i) => x + (u - 0.5) * eu[i] + (v - 0.5) * ev[i]), u, v, ...n, u, v);
    const vao = gl.createVertexArray(), vb = gl.createBuffer(), ib = gl.createBuffer(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(rows), gl.STATIC_DRAW);
    [[0, 3, 0], [1, 2, 12], [2, 3, 20], [4, 2, 32]].forEach(([loc, n, at]) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 40, at); });
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 2, 1, 3]), gl.STATIC_DRAW); gl.bindVertexArray(null);
    return { vao, count: 6 };
  }
  /* the staged camera, and the square where it already stands */
  iconView(key, aspect, o) {
    if (!this.flat) return super.iconView(key, aspect, o);
    const v = this.stageView(key, aspect, this.catalog.weapons[key].bodies[this.item.body], o);
    return Object.assign(v, { model: [1, 0, 0, 0, 1, 0, 0, 0, 1], trans: [0, 0, 0], groups: null });
  }
  _stkDraw(it, v, setPart, drawPart, putLit) {
    if (!this.flat) return super._stkDraw(it, v, setPart, drawPart, putLit);
    const gl = this.gl, blend = gl.blendFuncSeparate;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);   /* the weapon the pass was to follow */
    /* over a weapon the pass leaves the frame's alpha alone; here the sticker is all there is, and its alpha the picture's */
    gl.blendFuncSeparate = () => blend.call(gl, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (this.flat.mode) gl.uniform1i(this.U('uMode'), this.flat.mode);   /* the renderer's own debug views (albedo, normal, roughness and metalness) */
    if (this.flat.scene) gl.uniformMatrix3fv(this.U('uScene'), false, this.flat.scene);   /* a test: the icon scene turned about its upright, or stood on its head */
    const host = Object.assign(Object.create(it), { parts: it.parts.slice(0, 1), mesh: Object.assign(Object.create(it.mesh), { stkGap: this.flat.square }) });
    try { return super._stkDraw(host, v, setPart, () => {}, putLit); } finally { delete gl.blendFuncSeparate; }
  }
}

let R, RIG, cv;
const sleep = ms => new Promise(ok => setTimeout(ok, ms));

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

window.flatInit = async () => {
  cv = document.getElementById('c');
  RIG = await (await fetch('stickerrig.json')).json();
  R = new Flat(cv, new URL('r/', location.href).href);
  cv.width = W; cv.height = H;
  await R.open(HOST[0], HOST[1], () => {}, {});
  R.draw({ seed: 0, wear: 0.05 });
  R.square = R._square(RIG.half);
  if (RIG.slab) {
    /* the slab charm's face, stood where the game stands the charm for its picture: the staged item angle, then the fitted shift.
       The pictures come in two poses (the second 2.2% larger), so there are two; a kit's `slab` says which its picture is in. */
    const B = angleBasis(...RIG.entries[RIG.slab.entry].item.angle), turn = p => [0, 1, 2].map(i => B.fwd[i] * p[0] + B.left[i] * p[1] + B.up[i] * p[2]);
    R.slabSquares = RIG.slab.shifts.map(sh => R._quad(turn(RIG.slab.centre).map((x, i) => x + sh[i]), turn(RIG.slab.u), turn(RIG.slab.v), turn(RIG.slab.n)));
  }
  return { entries: Object.keys(RIG.entries).length };
};

/* batch: [{ id, m, rig }]. o: { ss: supersampling (4), keep: return our picture too, look: bench overrides, wear, size, entry: one staging entry for all, shift: [x, y] of the picture's pixels,
   slab: score against the game's picture of the sticker in the slab charm instead (the sticker on the charm's face, under the charm's staging) }
   -> one row a sticker: the bench's three numbers, the per-pixel difference, the bias per channel. In the slab's picture the charm is
   around the sticker, so only where our sticker is solid is scored and `overlap` says nothing. */
window.flatRun = async (batch, o = {}) => {
  const ss = o.ss || 4, out = [], key = R.item.weaponKey;
  if (cv.width !== W * ss) { cv.width = W * ss; cv.height = H * ss; }
  for (const s of batch) {
    const row = { id: s.id };
    try {
      const slab = o.slab && RIG.slab, entry = RIG.entries[o.entry || (slab ? slab.entry : s.rig)]; if (!entry) throw new Error('no staging entry ' + (o.entry || s.rig));
      R.flat = null; R.rig2[key] = R._hostRig || (R._hostRig = R.rig2[key]);   /* the pictures come in under the host's own rig: nothing is drawn meanwhile */
      const [ref, n] = await Promise.all([pixels('ref/' + s.m + (slab ? slab.suffix : '_png.png')), R.stickers([{ slot: 0, id: s.id, wear: o.wear || 0 }])]);
      if (!n) throw new Error('not on the site');
      const size = o.size || (slab ? 1 : s.size || (s.cs2 ? RIG.size : RIG.oldSize));
      for (const t of R.item.stk.list) Object.assign(t.u, { g_vSticker0Offset: [0, 0], g_vSticker0Scale: [1 / size, 1 / size], g_flSticker0Rotation: o.rot || 0 });
      if (o.fit != null) for (const t of R.item.stk.list) t.u.g_bAutomaticPBRColorFittingSticker0 = o.fit;   /* a test: the colour fitting forced on or off, whatever the sticker's material says */
      const tn = (o.turn || 0) * Math.PI / 180, fz = o.flipz ? -1 : 1;
      R.flat = { square: slab ? R.slabSquares[(s.slab || 1) - 1] : R.square, mode: o.mode || 0, scene: o.turn || o.flipz ? [Math.cos(tn), Math.sin(tn), 0, -Math.sin(tn), Math.cos(tn), 0, 0, 0, fz] : null }; R.rig2[key] = entry;
      const sh = o.shift || [0, 0];
      const look = Object.assign({ shadows: 0 }, o.look);
      /* a test: more ambient light from above and less from below - the scene's ambient probe leaned along +z by this much of its even part */
      if (o.ambz != null) { R._amb0 = R._amb0 || R.scene.ambient.map(r => r.slice()); R.scene.ambient = R._amb0.map(r => [r[0], r[1], r[2] + o.ambz * r[3], r[3]]); }
      /* a batch of slab pictures has its own light level (see sticker_flat.py, SLAB_LEVELS): the kit's `sc` says which batch */
      const lv = slab && o.levels !== 0 && s.sc && (o.levels || slab.levels || []).find(l => Math.abs(l[0] - s.sc[0]) <= 12 && Math.abs(l[1] - s.sc[1]) <= 12);
      if (lv) look.exposure = (look.exposure || DEFAULT_LOOK.exposure) * lv[2];
      R.draw({ seed: 0, wear: 0.05, look, pad: [1, 1, 2 * sh[0] / W, -2 * sh[1] / H] });
      const err = R.gl.getError(); if (err) throw new Error('GL error ' + err);
      const mine = frame(ss);
      Object.assign(row, compare(ref, mine), detail(ref, mine));
      for (const k of ['overlap', 'colour', 'tone']) row[k] = +row[k].toFixed(4);
      if (slab) delete row.overlap;
      if (o.keep) row.png = await png(mine);
    } catch (e) { row.error = String(e && e.message || e).slice(0, 200); }
    out.push(row);
    /* a sticker's pictures are its own: let go of them, or twelve thousand stickers do not fit */
    R.flat = null; R.item.stk = null;
    for (const k of [...R._got.keys()]) if (k.startsWith('s/') && !k.endsWith('.txt')) R._got.delete(k);
    for (const k of [...R.files.keys()]) if (k.startsWith('stk.')) R.files.delete(k);
    await R.trim();
    if (out.length % 25 === 0) await sleep(0);
  }
  R.rig2[key] = R._hostRig;
  return out;
};
