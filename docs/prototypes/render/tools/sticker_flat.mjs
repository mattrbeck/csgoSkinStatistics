/* Draw every sticker flat with the site's renderer and score it against Valve's picture of it.

     node tools/sticker_flat.mjs <playwright-core> <chromium> <site r/1 dir> <out dir> [key=value ...]

   <out dir>/manifest.json is tools/sticker_flat.py's (which stickers, their pictures, their
   staging entries); results.json is written beside it, one row a sticker. Options:
     ids=1,2,3    only these kits        every=20   every twentieth        kind=holo     set=aus2025
     cs2=1        only the stickers whose picture CS2 drew (cs2=0: only the older)
     keep=1       write our picture of each to <out dir>/png/<id>.png (png-slab/ with slab=1)
     name=results the results file's name (to keep a run beside another)
     levels=      with slab=1: the batches' light levels to draw under, [[hanger, rim, level]...], in place of
                  the fitted ones in stickerrig.json; levels=0 draws every batch under the file's staging as it is
     slab=1       score against the game's picture of the sticker in the slab charm, where it has one,
                  in place of the flat picture; name=slab keeps the two runs apart, and is the
                  file sticker_flat.py's `slab` and `page` read
     ss, wear, size, entry, shift=x,y, look={...json}: passed to the page (stickerflat.js)
     tests: mode=1|2|5 draws the sticker's colour, its normal, or its roughness and metalness
       in place of the lit picture; turn=90 turns the icon scene about its upright and flipz=1
       stands it on its head; fit=1|0 forces the game's colour fitting on or off whatever the
       sticker's material says; look={"envGain":0,"ambGain":0} leaves only the lights
   It serves the render directory, the site's files (r/) and the pictures (ref/) to its own
   browser on a port of its own, bound to this machine. */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const [pw, exe, site, out, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map(a => { const i = a.indexOf('='); return [a.slice(0, i), a.slice(i + 1)]; }));
const render = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const man = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
const roots = [['/r/', path.resolve(site)], ['/ref/', man.refs], ['/', render]];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.avif': 'image/avif', '.webp': 'image/webp', '.txt': 'text/plain', '.bin': 'application/octet-stream' };
const missing = new Set();   /* what the page asked for and was not there */
const server = http.createServer((q, s) => {
  const url = decodeURIComponent(q.url.split('?')[0]), [pre, root] = roots.find(([p]) => url.startsWith(p));
  const file = path.resolve(root, url.slice(pre.length));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { missing.add(url); s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); fs.createReadStream(file).pipe(s);
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const base = 'http://127.0.0.1:' + server.address().port + '/';

let kits = man.kits;
if (opt.ids) { const want = new Set(opt.ids.split(',').map(Number)); kits = kits.filter(k => want.has(k.id)); }
if (opt.cs2) kits = kits.filter(k => !!k.cs2 === (opt.cs2 === '1'));
if (opt.kind) kits = kits.filter(k => k.kind === opt.kind);
if (opt.set) kits = kits.filter(k => k.m.startsWith(opt.set + '/'));
if (opt.slab) kits = kits.filter(k => k.slab);
if (opt.every) kits = kits.filter((_, i) => i % +opt.every === 0);
const o = { keep: !!opt.keep, slab: !!opt.slab };
for (const k of ['ss', 'wear', 'size', 'rot', 'mode', 'turn', 'flipz', 'fit', 'ambz']) if (opt[k]) o[k] = +opt[k];
if (opt.entry) o.entry = opt.entry;
if (opt.shift) o.shift = opt.shift.split(',').map(Number);
if (opt.look) o.look = JSON.parse(opt.look);
if (opt.levels) o.levels = JSON.parse(opt.levels);   /* [[hanger, rim, level]...] in place of the rig's; 0 for none */

const { chromium } = createRequire(import.meta.url)(pw);
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const rows = [], errs = [], t0 = Date.now(), PER = 200;
const pngs = path.join(out, opt.slab ? 'png-slab' : 'png');
if (o.keep) fs.mkdirSync(pngs, { recursive: true });
for (let at = 0; at < kits.length; at += PER) {
  /* a page a batch: whatever a long run leaves behind goes with it */
  const page = await browser.newPage();
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 300)); });
  page.on('pageerror', e => errs.push(String(e).slice(0, 400)));
  await page.goto(base + 'stickerflat.html', { waitUntil: 'load' });
  await page.evaluate(() => window.flatInit());
  const got = await page.evaluate(([b, o]) => window.flatRun(b, o), [kits.slice(at, at + PER), o]);
  for (const r of got) {
    if (r.png) { fs.writeFileSync(path.join(pngs, r.id + '.png'), Buffer.from(r.png.split(',')[1], 'base64')); delete r.png; }
    rows.push(r);
  }
  await page.close();
  if (kits.length > PER) console.error(`${rows.length}/${kits.length}  ${Math.round((Date.now() - t0) / 1000)} s`);
}
await browser.close(); server.close();
fs.writeFileSync(path.join(out, (opt.name || 'results') + '.json'), JSON.stringify(rows));
const ok = rows.filter(r => r.colour != null), med = v => v.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : NaN;
console.log(JSON.stringify({ scored: ok.length, failed: rows.length - ok.length, colour: +med(ok.map(r => r.colour)).toFixed(2), px: +med(ok.map(r => r.px)).toFixed(2), overlap: opt.slab ? undefined : +med(ok.map(r => r.overlap)).toFixed(4), tone: +med(ok.map(r => r.tone)).toFixed(3), seconds: Math.round((Date.now() - t0) / 1000) }));
if (rows.some(r => r.error)) console.log('errors', JSON.stringify([...new Set(rows.filter(r => r.error).map(r => r.error))].slice(0, 6)));
if (errs.length) console.log('console', JSON.stringify([...new Set(errs)].slice(0, 6)));
if (missing.size) console.log('not found', JSON.stringify([...missing].slice(0, 6)));
