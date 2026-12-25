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
import { SiteRenderer } from './siteloader.js';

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
