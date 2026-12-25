/* A page to look at the first-person view with (fpcheck.html): any item the site draws, any agent and gloves, any clip, played or
   stopped anywhere. It runs the site's own loader over the site's own files (wwwroot/r/1), so what is right here is right there.
   Serve the root of the repository and open /docs/prototypes/render/fpcheck.html. */
import { SkinRenderer } from './skinrender.js';
import { FIRSTPERSON } from './firstperson.js';
import { SiteRenderer } from './site/siteloader.js';
Object.assign(SkinRenderer.prototype, FIRSTPERSON);

const Q = new URLSearchParams(location.search), base = Q.get('base') || '/wwwroot/r/1/', $ = id => document.getElementById(id), cv = $('c');
const R = window.R = new SiteRenderer(cv, base), S = window.S = { def: '7', paint: '600', seed: 0, wear: 0.02, agent: 'ctm_sas', gloves: null, now: 0, playing: true, at: null };
const say = m => { $('say').textContent = m; };
let busy = null;
/* load what S asks for: the item where it is another, then the hands */
window.load = async (o = {}) => {
  if (!R.fpIndexName) R.fpIndexName = (await (await fetch(base + 'f/now.json')).json()).index;
  Object.assign(S, o); const id = S.def + '_' + S.paint; busy = null;
  if (R.it !== id) { const ok = await R.open(S.def, S.paint, null, { stattrak: S.stattrak != null }); if (!ok) return false; R.it = id; if (S.stickers) await R.stickers(S.stickers); if (S.charms) await R.charms(S.charms); }
  const ok = await R.setHands({ agent: S.agent, gloves: S.gloves, hold: S.hold }); busy = ok; clips(); if (ok) R.fpPlay('draw', S.now); return ok;
};
window.shot = (view, more = {}) => R.draw(Object.assign({ seed: S.seed, wear: S.wear, stattrak: S.stattrak ?? null, look: S.look || {}, view: Object.assign({ mode: 'fp', fov: S.fov, offset: S.offset }, view) }, more));
function clips() {
  const list = R.fpClips() || []; $('clip').replaceChildren(...list.map((c, i) => Object.assign(document.createElement('option'), { value: i, textContent: c.k + ' ' + (list.slice(0, i).filter(x => x.k === c.k).length + 1) + ' (' + c.end.toFixed(2) + ' s)' })));
}
/* Hold every bone the renderer places against the game's own clips (firstperson.py check --truth <folder>, that folder's address here),
   for the item that is loaded: the worst difference of each clip in inches, and in degrees, over every third frame. */
window.check = async dir => {
  const F = R._fp, it = R.item, L = window.truths || (window.truths = await (await fetch(dir + '/list.json')).json()), d = it.w.defindex, rel = L['a/' + d + '.bin'] ? 'a/' + d + '.bin' : 'a/' + d + '.' + it.body + '.bin', T = L[rel];
  const B = new Float32Array(await (await fetch(dir + '/' + rel.slice(2))).arrayBuffer()), J = T.joints, nb = T.bones.length, n = F.X.bones.n, halves = F.clips.halves; let at = 0;
  if (F.clips.bones.join() !== T.bones.join() || J !== F.joints) throw new Error('other bones: ' + rel);
  return F.clips.clips.map((c, ci) => {
    let most = 0, turn = 0, where = '', bend = '';
    for (let f = 0; f < T.frames[ci]; f++) {
      const P = R._fpPose({ clip: ci, t: f * 3 / F.X.rate });
      for (let b = 0; b < J + nb; b++, at += 12) {
        if (b === J - 1 || b >= J && Math.abs(B[at + 9]) + Math.abs(B[at + 10]) + Math.abs(B[at + 11]) > 100) continue;   /* the arms' own `wpn` bone, which nothing hangs from here; a spent shell put far away */
        let W, o = 0;
        if (b < J) { W = F.W; o = b * 12; } else { const i = b - J; if (i < halves) W = F.hold[i]; else { if (P.hide.includes(i)) continue; W = after(F.hold[halves === 2 && T.bones[i].endsWith('_l') ? 1 : 0], place(P.q, (n + i) * 4, P.t, (n + i) * 3)); } }
        const e = Math.hypot(W[o + 9] - B[at + 9], W[o + 10] - B[at + 10], W[o + 11] - B[at + 11]); if (e > most) { most = e; where = (b < J ? 'joint ' + b : T.bones[b - J]) + ' at ' + f * 3; }
        let tr = 0, len = 0; for (let c = 0; c < 3; c++) { let s = 0, l = 0; for (let k = 0; k < 3; k++) { s += W[o + c * 3 + k] * B[at + c * 3 + k]; l += B[at + c * 3 + k] ** 2; } tr += s / Math.sqrt(l || 1); len += l; }
        if (len > 0.1) { const a = Math.acos(Math.min(1, Math.max(-1, (tr - 1) / 2))) * 180 / Math.PI; if (a > turn) { turn = a; bend = (b < J ? 'joint ' + b : T.bones[b - J]) + ' at ' + f * 3; } }
      }
    }
    return { k: c.k, inches: most, degrees: turn, where, bend };
  });
};
/* Which of the triangles the site leaves out can be seen from the eye (firstperson.py unseen --frames <folder>, its address here): every
   body whole, each triangle in a colour of its own, in the widest lens the game has. Seen: two pixels of it in any one frame. */
window.unhidden = async (dir, W = 1600, H = 800, least = 2) => {
  const g = new OffscreenCanvas(W, H).getContext('webgl2', { antialias: false, alpha: false }), p = g.createProgram(), out = {}, px = new Uint8Array(W * H * 4), ty = Math.tan(34 * Math.PI / 180) * 0.75;
  for (const [t, src] of [[g.VERTEX_SHADER, `layout(location=0) in vec3 p; layout(location=1) in float b; uniform sampler2D M; uniform vec2 T; flat out uint id;
    vec3 m(int c){ return texelFetch(M,ivec2(c,int(b)),0).xyz; } void main(){ vec3 w=m(0)*p.x+m(1)*p.y+m(2)*p.z+m(3)+vec3(1,-1,-1); gl_Position=vec4(-w.y/T.x,w.z/T.y,(201.0*w.x-400.0)/199.0,w.x); id=uint(gl_VertexID/3+1); }`],
    [g.FRAGMENT_SHADER, `flat in uint id; out vec4 o; void main(){ o=vec4(id&255u,(id>>8)&255u,(id>>16)&255u,255)/255.0; }`]]) { const x = g.createShader(t); g.shaderSource(x, '#version 300 es\nprecision highp float;\n' + src); g.compileShader(x); g.attachShader(p, x); }
  g.linkProgram(p); if (!g.getProgramParameter(p, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(p)); g.useProgram(p); g.enable(g.DEPTH_TEST); g.viewport(0, 0, W, H); g.uniform2f(g.getUniformLocation(p, 'T'), ty * W / H, ty);
  g.bindTexture(g.TEXTURE_2D, g.createTexture()); for (const f of [g.TEXTURE_MIN_FILTER, g.TEXTURE_MAG_FILTER]) g.texParameteri(g.TEXTURE_2D, f, g.NEAREST);
  const get = async (n, T) => new T(await (await fetch(dir + '/' + n)).arrayBuffer()), bufs = [g.createBuffer(), g.createBuffer()];
  for (const [k, r] of Object.entries(await (await fetch(dir + '/list.json')).json())) {
    const M = await get(k + '.m', Float32Array), hid = await get(k + '.out', Uint8Array), now = new Uint32Array(r.nt), seen = new Set(), m = new Float32Array(r.bones * 16);
    [[await get(k + '.pos', Float32Array), 3, g.FLOAT], [await get(k + '.at', Uint8Array), 1, g.UNSIGNED_BYTE]].forEach(([d, n, t], i) => { g.bindBuffer(g.ARRAY_BUFFER, bufs[i]); g.bufferData(g.ARRAY_BUFFER, d, g.STATIC_DRAW); g.enableVertexAttribArray(i); g.vertexAttribPointer(i, n, t, false, 0, 0); });
    for (let f = 0; f < r.frames; f++) {
      for (let b = 0; b < r.bones; b++) for (let c = 0; c < 4; c++) for (let q = 0; q < 3; q++) m[b * 16 + c * 4 + q] = M[(f * r.bones + b) * 12 + c * 3 + q];
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA32F, 4, r.bones, 0, g.RGBA, g.FLOAT, m); g.clearColor(0, 0, 0, 0); g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT); g.drawArrays(g.TRIANGLES, 0, r.nt * 3); g.readPixels(0, 0, W, H, g.RGBA, g.UNSIGNED_BYTE, px); now.fill(0);
      for (let i = 0; i < px.length; i += 4) { const id = px[i] | px[i + 1] << 8 | px[i + 2] << 16; if (id && hid[id - 1] && ++now[id - 1] === least) seen.add(id - 1); }
    }
    out[r.key] = [...seen].sort((a, b) => a - b);
  }
  return out;
};
/* In how many frames is an agent's skin in view, in the gloves and sleeves he comes in? Every 4th frame of every clip; defs: [[item, a paint
   of it]] of all that is held. -> { 'gloves,sleeves': [seen, of] }, for pack/fp/bare.json: firstperson.py leaves the skin's pictures to those it is seen of. */
window.bare = async defs => {
  await load({}); const X = await R.fpIndex(), W = cv.width = 960, H = cv.height = 540, g = R.gl, pairs = new Map(X.agents.map(a => [a.g + ',' + (a.s || ''), a.id])), seen = {}, P = g.createProgram();
  for (const [t, src] of [[g.VERTEX_SHADER, 'layout(location=0) in vec3 p; uniform mat4 V; uniform vec3 T; void main(){ gl_Position=V*vec4(p/0.0254+T,1); }'], [g.FRAGMENT_SHADER, 'precision mediump float; out vec4 o; void main(){ o=vec4(1); }']]) { const x = g.createShader(t); g.shaderSource(x, '#version 300 es\n' + src); g.compileShader(x); g.attachShader(P, x); }
  g.linkProgram(P); const uV = g.getUniformLocation(P, 'V'), uT = g.getUniformLocation(P, 'T'); for (const k of pairs.keys()) seen[k] = [0, 0];
  for (const [d, p] of defs) for (const [k, id] of pairs) {
    if (!await load({ def: '' + d, paint: '' + p, agent: id, gloves: null })) continue;
    const F = R._fp, M = F.mesh, a = F.who, kinds = [...(await R._fpGet(X.gloves[a.g])).m.parts, ...(a.s ? (await R._fpGet(X.sleeves[a.s])).m.parts : [])], q = []; F.off = [1, -1, -1]; F.mid = [15, -5, -3];
    const put = skin => kinds.forEach((x, i) => { if ((x.m === 'skin') === skin) g.drawElements(g.TRIANGLES, M.parts[i].count, M.indexType, M.parts[i].first * M.indexSize); });
    F.clips.clips.forEach((c, ci) => { for (let f = 0; f < c.n; f += 4) {
      R._fpPose({ clip: ci, t: f / F.X.rate }); g.bindFramebuffer(g.FRAMEBUFFER, null); g.viewport(0, 0, W, H); g.useProgram(P); g.uniformMatrix4fv(uV, false, R._fpView(W / H, { fov: 68 }).viewProj); g.uniform3fv(uT, F.off);
      g.enable(g.DEPTH_TEST); g.depthFunc(g.LESS); g.depthMask(true); g.disable(g.CULL_FACE); g.clear(g.DEPTH_BUFFER_BIT); g.bindVertexArray(M.vao); put(false); const Q = g.createQuery(); g.beginQuery(g.ANY_SAMPLES_PASSED, Q); put(true); g.endQuery(g.ANY_SAMPLES_PASSED); q.push(Q);
    } });
    g.flush(); while (!g.getQueryParameter(q[q.length - 1], g.QUERY_RESULT_AVAILABLE)) await new Promise(r => setTimeout(r, 1));
    for (const Q of q) { seen[k][1]++; if (g.getQueryParameter(Q, g.QUERY_RESULT)) seen[k][0]++; g.deleteQuery(Q); }
  }
  return seen;
};
const place = (q, i, t, j) => { const [x, y, z, w] = [q[i], q[i + 1], q[i + 2], q[i + 3]]; return [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), t[j], t[j + 1], t[j + 2]]; };
const after = (a, b) => { const o = []; for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) o.push(a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2] + (c === 3 ? a[9 + r] : 0)); return o; };
let last = 0; const ms = [];
function tick(t) {
  requestAnimationFrame(tick); if (!busy) return;
  const dt = Math.min((t - last) / 1000, 0.05); last = t; if (S.playing) S.now += dt; R.swing(dt);
  const v = S.at != null ? { clip: +$('clip').value, t: S.at } : R.fpAt(S.now), a = performance.now(); if (!shot(v)) return; ms.push(performance.now() - a); if (ms.length > 60) ms.shift();
  say(`${v.clip} ${v.t.toFixed(2)} s   ${(ms.reduce((x, y) => x + y, 0) / ms.length).toFixed(2)} ms a frame here, before the graphics card`);
}
const fail = e => say(String(e && e.message || e));
if (!Q.has('still')) {
  (async () => {
    await load(); const X = await R.fpIndex(); $('agent').replaceChildren(...X.agents.map(a => Object.assign(document.createElement('option'), { value: a.id, textContent: a.t + '  ' + a.n })));
    $('agent').value = S.agent; requestAnimationFrame(tick);
  })().catch(fail);
  $('go').onclick = () => { const g = $('gloves').value.trim().split(/[ _,]+/); load({ def: $('def').value.trim(), paint: $('paint').value.trim(), seed: +$('seed').value, wear: +$('wear').value, agent: $('agent').value, gloves: g.length > 1 ? { defindex: g[0], paintindex: g[1], seed: +g[2] || 0, wear: +g[3] || 0.1 } : null }).catch(fail); };
  $('agent').onchange = () => $('go').click();
  for (const k of ['draw', 'inspect']) $(k).onclick = () => { S.at = null; S.playing = true; R.fpPlay(k, S.now); };
  $('at').oninput = () => { S.at = +$('at').value * (R.fpClips()[+$('clip').value].end); }; $('clip').onchange = () => $('at').oninput();
  $('fov').oninput = () => { S.fov = +$('fov').value; };
}
