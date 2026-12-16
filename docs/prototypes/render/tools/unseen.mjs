// Which triangles of each gun and knife nobody can ever see: the inside of a receiver, the far
// side of a screw. tools/build_site.py leaves them out of the shapes the site sends.
//
//   node tools/unseen.mjs <playwright-core dir> <chromium binary> <pack> [<defindex>.<body>,...]
//
// Writes <pack>/unseen.json: { "<weapon>|<body>": { nt, out: base64, a bit a triangle, 1 to leave out } }.
//
// Every triangle is drawn in a colour of its own, front and back alike, from 2,000 directions all
// round and 500 more within 12 degrees of each end of the body's longest side - the bottom of a
// barrel is seen from a few degrees of straight down it and nowhere else - the body filling the
// frame each time, and the colours are read back. One that turned up
// anywhere stays, and so does every triangle that shares a corner with one that did, so that what
// lies at the edge of sight, or is thinner than a pixel of this, is kept as well. A body with an
// earlier pose is looked at in both; one held as two halves (Dual Berettas, Shadow Daggers), each
// half alone. Nothing on a weapon is drawn see-through, so what is behind something is hidden.
// Gloves are left whole: they bend between two shapes, and hardly a triangle of theirs is hidden.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';
const [pw, exe, pack, only] = process.argv.slice(2), { chromium } = createRequire(import.meta.url)(pw);
const cat = JSON.parse(readFileSync(join(pack, 'catalog2.json'))), hands = JSON.parse(readFileSync(join(pack, 'inhand.json')));
const file = join(pack, 'unseen.json'), all = existsSync(file) && only ? JSON.parse(readFileSync(file)) : {};
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const pages = await Promise.all(Array.from({ length: 4 }, () => browser.newPage()));

for (const page of pages) await page.evaluate(() => {
  const S = 1536, gl = new OffscreenCanvas(S, S).getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
  const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return x; }, P = gl.createProgram();
  gl.attachShader(P, sh(gl.VERTEX_SHADER, '#version 300 es\nlayout(location=0) in vec3 p; uniform mat4 M; flat out uint id; void main(){ id=uint(gl_VertexID/3)+1u; gl_Position=M*vec4(p,1.); }'));
  gl.attachShader(P, sh(gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float; flat in uint id; out vec4 c; void main(){ c=vec4(float(id&255u),float((id>>8)&255u),float((id>>16)&255u),255.)/255.; }'));
  gl.linkProgram(P); gl.useProgram(P); gl.enable(gl.DEPTH_TEST); gl.viewport(0, 0, S, S); gl.clearColor(0, 0, 0, 0); gl.enableVertexAttribArray(0);
  const M = gl.getUniformLocation(P, 'M'), px = new Uint32Array(S * S), bytes = new Uint8Array(px.buffer), un = (s, T) => new T(Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer);
  /* p64: a corner's x, y, z, three corners a triangle -> a byte a triangle, 1 where it was seen */
  window.look = (p64, N) => {
    const p = un(p64, Float32Array), n = p.length / 9, seen = new Uint8Array(n + 1), b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, p, gl.STATIC_DRAW); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (let i = 0; i < p.length; i++) { lo[i % 3] = Math.min(lo[i % 3], p[i]); hi[i % 3] = Math.max(hi[i % 3], p[i]); }
    const mid = lo.map((v, i) => (v + hi[i]) / 2), dot = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2], cross = (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
    const size = lo.map((v, i) => hi[i] - v), long = size.indexOf(Math.max(...size)), E = N / 4, ways = [];
    for (let i = 0; i < N; i++) { const y = 1 - 2 * (i + 0.5) / N, r = Math.sqrt(1 - y * y), a = i * 2.399963; ways.push([r * Math.cos(a), y, r * Math.sin(a)]); }
    for (const end of [1, -1]) for (let i = 0; i < E; i++) { const y = 1 - (1 - Math.cos(Math.PI / 15)) * i / E, r = Math.sqrt(1 - y * y), a = i * 2.399963, F = []; F[long] = end * y; F[(long + 1) % 3] = r * Math.cos(a); F[(long + 2) % 3] = r * Math.sin(a); ways.push(F); }
    for (const F of ways) { const y = F[1];
      const x = cross(Math.abs(y) > 0.95 ? [1, 0, 0] : [0, 1, 0], F), l = Math.hypot(...x), X = x.map(v => v / l), Y = cross(F, X), e = [0, 0, 0];
      for (let j = 0; j < p.length; j += 3) { const q = [p[j] - mid[0], p[j + 1] - mid[1], p[j + 2] - mid[2]]; [X, Y, F].forEach((A, k) => { e[k] = Math.max(e[k], Math.abs(dot(q, A))); }); }
      const m = new Float32Array(16); [X, Y, F].forEach((A, k) => { for (let c = 0; c < 3; c++) m[c * 4 + k] = A[c] * 0.99 / e[k]; m[12 + k] = -dot(A, mid) * 0.99 / e[k]; }); m[15] = 1;
      gl.uniformMatrix4fv(M, false, m); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, n * 3); gl.readPixels(0, 0, S, S, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      for (let j = 0, was = 0; j < px.length; j++) { const v = px[j] & 0xffffff; if (v !== was) { seen[v] = 1; was = v; } }
    }
    gl.deleteBuffer(b); return Array.from(seen.subarray(1)).join('');
  };
});

const b64 = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64'), shares = [];
const jobs = Object.entries(cat.weapons).flatMap(([wk, w]) => w.cls === 'glove' ? [] : Object.entries(w.bodies || {}).filter(([body]) => !only || only.split(',').includes(w.defindex + '.' + body)).map(([body, meta]) => [wk, body, meta]));
await Promise.all(pages.map(async page => { for (let job; (job = jobs.shift());) {
  const [wk, body, meta] = job;
  const NV = meta.nv, NT = meta.nt, raws = [meta, meta.old].filter(Boolean).map(m => { const b = inflateSync(readFileSync(join(pack, m.mesh))); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); });
  const idx = meta.idx === 32 ? new Uint32Array(raws[0].slice(NV * 22, NV * 22 + NT * 12)) : new Uint16Array(raws[0].slice(NV * 22, NV * 22 + NT * 6));
  const h = hands[wk] && hands[wk][body], half = h && h.groups ? inflateSync(readFileSync(join(pack, h.file))).subarray(0, NV) : null, seen = new Uint8Array(NT);
  for (const [k, raw] of raws.entries()) for (const g of half ? [0, 1] : [null]) {
    const m = k ? meta.old : meta, q = new Uint16Array(raw, 0, NV * 3), t = []; for (let i = 0; i < NT; i++) if (g == null || half[idx[i * 3]] === g) t.push(i);
    const p = new Float32Array(t.length * 9); t.forEach((i, j) => { for (let c = 0; c < 9; c++) { const a = c % 3; p[j * 9 + c] = m.pmin[a] + (m.pmax[a] - m.pmin[a]) * q[idx[i * 3 + (c / 3 | 0)] * 3 + a] / 65535; } });
    const s = await page.evaluate(([a, n]) => look(a, n), [b64(p), 2000]); t.forEach((i, j) => { if (s[j] === '1') seen[i] = 1; });
  }
  /* the ring: whatever has a corner where a seen triangle has one */
  const q = new Uint16Array(raws[0], 0, NV * 3), at = v => q[v * 3] + ',' + q[v * 3 + 1] + ',' + q[v * 3 + 2], hot = new Set(), bits = new Uint8Array(Math.ceil(NT / 8)); let out = 0;
  for (let i = 0; i < NT; i++) if (seen[i]) for (let c = 0; c < 3; c++) hot.add(at(idx[i * 3 + c]));
  for (let i = 0; i < NT; i++) if (![0, 1, 2].some(c => hot.has(at(idx[i * 3 + c])))) { bits[i >> 3] |= 1 << (i & 7); out++; }
  all[wk + '|' + body] = { nt: NT, out: b64(bits) }; shares.push([100 * out / NT, wk + ' ' + body, NT, out]);
  if (only) console.log(wk, body, NT, 'triangles,', out, 'to leave out');
} }));
writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(all).sort(([a], [b]) => a < b ? -1 : 1)))); await browser.close();
shares.sort((a, b) => a[0] - b[0]); const n = shares.length;
console.log(n, 'bodies; left out:', shares.reduce((a, s) => a + s[3], 0), 'of', shares.reduce((a, s) => a + s[2], 0), 'triangles; middle', shares[n >> 1][0].toFixed(1) + '%, most', shares[n - 1][0].toFixed(1) + '%', shares[n - 1][1]);
