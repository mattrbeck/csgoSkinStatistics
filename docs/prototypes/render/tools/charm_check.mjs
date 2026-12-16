/* Draw every charm alone with the site's renderer and score it against Valve's picture of it.

     node tools/charm_check.mjs <playwright-core> <chromium> <site r/1 dir> <pack> <pictures> <out dir> [key=value ...]

   <pack>/kc is tools/charms.py's; <pictures> holds the game's own pictures
   (panorama/images/econ/keychains, extracted). results.json is written to <out dir>, one row a
   charm and seed. Options:
     ids=1,2,3     only these charms
     seeds=a,b,c   the pattern numbers to draw each at; without it the one the item schema says
                   the picture was drawn at (display_seed), or a sweep of 0 to 100000 by 5000
     fit=1         then close in on the pattern number that comes nearest the picture
     keep=1        write our picture of each to <out dir>/png/<id>.png (with several seeds, the best)
     every=1       with keep: write each pattern's, as <id>_<pattern>.png
     seal=1,2      the sticker slab instead, with each of these stickers sealed in it, against the game's picture of that
                   (<sealed>/<material>_1355_37_png.png): seal=<sticker>:<material>,... sealed=<that directory>
     name=results  the results file's name
     ss, mode, shift=x,y, hang=1, look={...json}, rig={...json}, still={...json}: passed to the page (charmcheck.js) */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const [pw, exe, site, pack, refs, out, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map(a => { const i = a.indexOf('='); return [a.slice(0, i), a.slice(i + 1)]; }));
const render = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const roots = [['/seal/', path.resolve(opt.sealed || '.')], ['/r/', path.resolve(site)], ['/kc/', path.resolve(pack, 'kc')], ['/ref/', path.resolve(refs)], ['/', render]];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.avif': 'image/avif', '.webp': 'image/webp', '.txt': 'text/plain' };
const server = http.createServer((q, s) => {
  const url = decodeURIComponent(q.url.split('?')[0]), [pre, root] = roots.find(([p]) => url.startsWith(p));
  const file = path.resolve(root, url.slice(pre.length));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); fs.createReadStream(file).pipe(s);
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const base = 'http://127.0.0.1:' + server.address().port + '/';

const D = JSON.parse(fs.readFileSync(path.join(pack, 'kc', 'index.json'), 'utf8'));
let ids = Object.keys(D.charms).filter(i => !D.charms[i].as);
if (opt.ids) ids = opt.ids.split(',');
const o = { keep: !!opt.keep, hang: !!opt.hang };
for (const k of ['ss', 'mode']) if (opt[k]) o[k] = +opt[k];
if (opt.shift) o.shift = opt.shift.split(',').map(Number);
for (const k of ['look', 'rig', 'still']) if (opt[k]) o[k] = JSON.parse(opt[k]);
const sweep = Array.from({ length: 21 }, (_, i) => i * 5000);

const { chromium } = createRequire(import.meta.url)(pw);
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage(), errs = [];
page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 600)); });
page.on('pageerror', e => errs.push(String(e).slice(0, 600)));
await page.goto(base + 'charmcheck.html', { waitUntil: 'load' });
await page.waitForFunction(() => window.charmInit);
await page.evaluate(() => window.charmInit());
const run = (b, oo) => page.evaluate(([b, o]) => window.charmRun(b, o), [b, oo]);
const rows = [];
fs.mkdirSync(path.join(out, 'png'), { recursive: true });
const sealed = (opt.seal || '').split(',').filter(Boolean).map(s => s.split(':'));
if (sealed.length) { ids = []; for (const [sid, m] of sealed) for (const r of await run([{ id: '37', seeds: [0], seal: sid, ref: 'seal/' + m + '_1355_37_png.png' }], o)) {
  r.seal = sid; if (r.png) { fs.writeFileSync(path.join(out, 'png', 'seal_' + sid + '.png'), Buffer.from(r.png.split(',')[1], 'base64')); delete r.png; }
  rows.push(r); console.log(sid.padStart(6), m.padEnd(48), r.error || `colour ${r.colour.toFixed(2)}  overlap ${(r.overlap * 100).toFixed(1)}  bias ${r.bias}`);
} }
for (const id of ids) {
  const c = D.charms[id], moves = c.mats.some(m => Object.keys(D.materials[m].x).length);
  const seeds = opt.seeds ? opt.seeds.split(',').map(Number) : c.shown ? [c.shown] : moves ? sweep : [0];
  let got = await run([{ id, seeds }], Object.assign({}, o, { keep: o.keep && (seeds.length === 1 || !!opt.every) }));
  if (seeds.length > 1 && !got[0].error) {
    const best = () => got.reduce((a, b) => b.colour < a.colour ? b : a);
    if (opt.fit) for (const step of [2500, 1250, 600, 300]) { const s = best().seed; got = got.concat(await run([{ id, seeds: [s - step, s + step].filter(x => x >= 0 && x <= 100000) }], Object.assign({}, o, { keep: false }))); }
    if (opt.keep && !opt.every) { const b = best(), k = (await run([{ id, seeds: [b.seed] }], o))[0]; b.png = k.png; }
  }
  for (const r of got) {
    if (r.png) { fs.writeFileSync(path.join(out, 'png', r.id + (opt.every ? '_' + r.seed : '') + '.png'), Buffer.from(r.png.split(',')[1], 'base64')); delete r.png; }
    rows.push(r);
  }
}
await browser.close(); server.close();
fs.writeFileSync(path.join(out, (opt.name || 'results') + '.json'), JSON.stringify(rows));
const by = {}; for (const r of rows) if (!r.error && (!by[r.id] || r.colour < by[r.id].colour)) by[r.id] = r;
const med = a => { a = a.slice().sort((x, y) => x - y); return a.length ? a[a.length >> 1] : NaN; };
for (const id of ids) { const b = by[id], e = rows.find(r => r.id === id && r.error); console.log(id.padStart(3), (D.charms[id].name || '').padEnd(32), b ? `colour ${b.colour.toFixed(2).padStart(6)}  overlap ${(b.overlap * 100).toFixed(1)}  seed ${String(b.seed).padStart(6)}  bias ${b.bias.join(' ')}` : 'error ' + (e && e.error)); }
console.log(Object.keys(by).length + ' charms, median colour', med(Object.values(by).map(r => r.colour)).toFixed(2), 'median overlap', (med(Object.values(by).map(r => r.overlap)) * 100).toFixed(1));
if (errs.length) console.log('page errors:', [...new Set(errs)].slice(0, 5).join('\n'));
