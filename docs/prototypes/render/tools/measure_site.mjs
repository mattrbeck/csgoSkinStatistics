// What the 3D item view costs the page, measured: the item page loaded with it and without it,
// several times each, in a headless Chromium on this machine's GPU.
//
//   node tools/measure_site.mjs <playwright-core dir> <chromium binary> <origin> <item code>[,<code>...] [runs]
//
// "without" takes away the one <link> post.js looks for, so the page is exactly today's.
// Each figure is the middle one of the runs; "worst" is the worst of any run.
// "cold" gives every shader a constant the driver has not seen, so nothing is cached: a first visit.
// CPU x4 is DevTools' own throttle, on the page's thread (the worker is not slowed).
import { createRequire } from 'node:module';
const [pw, exe, origin, codes, runs = '5'] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)(pw);

const PROBE = () => {
  const M = window.__m = { lcp: null, long: [], gaps: [], loaf: 0, s3: null };
  const q = new URLSearchParams(location.search), off = q.get('probe') === 'off';
  new PerformanceObserver(l => { for (const e of l.getEntries()) M.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver(l => { for (const e of l.getEntries()) M.long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
  try { new PerformanceObserver(l => { M.loaf += l.getEntries().length; }).observe({ type: 'long-animation-frame', buffered: true }); } catch (e) { /* older engine */ }
  let last = performance.now();
  const loop = t => { M.gaps.push([last, t - last]); last = t; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  document.addEventListener('skin3d', e => { M.s3 = e.detail; });
  if (off) new MutationObserver(() => { const l = document.getElementById('skin3d'); if (l) l.remove(); }).observe(document, { childList: true, subtree: true });
  window.__report = async () => {
    for (let i = 0; i < 200 && !M.s3 && !off; i++) await new Promise(r => setTimeout(r, 100));
    await new Promise(r => setTimeout(r, 1500));
    const s = M.s3 || {}, from = s.t0 || 0, to = from + (s.shown || 0) + 1200, during = M.gaps.filter(g => g[0] >= from && g[0] <= to).map(g => g[1]), all = M.gaps.slice(3).map(g => g[1]);
    const gl = document.createElement('canvas').getContext('webgl2'), dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return { lcp: M.lcp, tbt: M.long.reduce((a, [, d]) => a + Math.max(0, d - 50), 0), long: M.long.length, loaf: M.loaf, maxGap: Math.max(0, ...all), over30: all.filter(x => x > 30).length, maxGap3d: off ? null : Math.max(0, ...during), over30in3d: off ? null : during.filter(x => x > 30).length,
      mounted: s.t0 ?? null, shown: s.shown ?? null, shownAt: s.t0 != null && s.shown != null ? s.t0 + s.shown : null, files: s.files ?? null, linked: s.linked ?? null, baked: s.baked ?? null, ready: s.ready ?? null, warm: s.warm ?? null, bytes: s.bytes ?? null, kind: s.mesh ? s.mesh[3] : null, failed: s.failed || null,
      gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null };
  };
};
const med = v => { v = v.filter(x => x != null).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : null; };
const max = v => { v = v.filter(x => x != null); return v.length ? Math.max(...v) : null; };
const r0 = x => x == null ? '   -' : String(Math.round(x)).padStart(4);

const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const out = [];
let nonce = Date.now() % 100000;
const MODES = ['without', 'with', 'cold'];
for (const code of codes.split(',')) for (const cpu of [1, 4]) {
  // The three kinds of load take turns, run by run, so that a machine that speeds up or slows
  // down over the minutes does so for all three alike.
  const rows = { without: [], with: [], cold: [] };
  for (let i = 0; i < +runs + 1; i++) for (const mode of MODES) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }), page = await ctx.newPage();
    await page.addInitScript(PROBE);
    const cdp = await ctx.newCDPSession(page);
    if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    const extra = mode === 'without' ? '&probe=off' : mode === 'cold' ? '&3d=cold:' + (nonce++).toString(36) : '';
    await page.goto(origin + '/?q=' + code + extra, { waitUntil: 'load' });
    const r = await page.evaluate(() => window.__report());
    if (i) rows[mode].push(r);   // the first round warms the server and is left out
    await ctx.close();
  }
  for (const mode of MODES) {
    const R = rows[mode], row = { code: code.slice(0, 12), cpu, mode, n: R.length, gpu: R[0].gpu, kind: R[0].kind, failed: R.find(r => r.failed)?.failed || null, lcps: R.map(r => Math.round(r.lcp)) };
    for (const k of ['lcp', 'tbt', 'shown', 'shownAt', 'files', 'linked', 'baked', 'ready', 'warm', 'bytes', 'maxGap', 'maxGap3d']) row[k] = med(R.map(r => r[k]));
    for (const k of ['long', 'loaf', 'maxGap', 'over30', 'maxGap3d', 'over30in3d', 'tbt']) row[k + 'Max'] = max(R.map(r => r[k]));
    out.push(row);
    console.log(`${row.code} cpu x${cpu} ${mode.padEnd(7)} LCP ${r0(row.lcp)}  TBT ${r0(row.tbtMax)}  long tasks ${row.longMax}  long frames ${row.loafMax}  frame gap ${r0(row.maxGap)} typical, ${r0(row.maxGapMax)} worst` +
      (mode === 'without' ? '' : `  | 3D: shown ${r0(row.shown)} ms after it starts, at ${r0(row.shownAt)}; files ${r0(row.files)} linked ${r0(row.linked)} baked ${r0(row.baked)} ready ${r0(row.ready)}; showcase ${r0(row.warm)}; gap while loading ${r0(row.maxGap3d)} typical, ${r0(row.maxGap3dMax)} worst (${row.over30in3dMax} over 30); ${row.kind}; ${Math.round(row.bytes / 1000)} KB` + (row.failed ? '; FAILED ' + row.failed : '')));
  }
}
console.log('GPU:', out[0].gpu);
console.log(JSON.stringify(out));
await browser.close();
