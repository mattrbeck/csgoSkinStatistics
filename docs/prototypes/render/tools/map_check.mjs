/* Run the map light check (mapcheck.html) in a headless browser.

     node tools/map_check.mjs <playwright-core> <chromium> <site r/1 dir> <out dir> <what> [json]

   what: grid | stage | backs (a sheet, written to <out dir>/<name>.jpg: name in the json) or cost | leaks | builds | turns | sunSpot | same | levels
   (printed). The json is passed to it: '{"scenes":["de_dust2"],"items":["ak"],"heading":0}'. Several may follow one another. */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const [pw, exe, site, out, ...jobs] = process.argv.slice(2), render = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const maps = process.env.MAPS ? path.resolve(process.env.MAPS) : path.resolve(site, 'm');   /* MAPS: scenes of another run than the site's */
const roots = [['/r/m/', maps], ['/r/', path.resolve(site)], ['/', render]];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.avif': 'image/avif', '.txt': 'text/plain' };
const server = http.createServer((q, s) => {
  const url = decodeURIComponent(q.url.split('?')[0]), [pre, root] = roots.find(([p]) => url.startsWith(p)), file = path.resolve(root, url.slice(pre.length));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); fs.createReadStream(file).pipe(s);
});
await new Promise(ok => server.listen(+(process.env.PORT || 0), '127.0.0.1', ok));
const { chromium } = createRequire(import.meta.url)(pw), browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage(); page.setDefaultTimeout(600000); page.on('pageerror', e => console.error('page:', String(e).slice(0, 1500))); page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.error('page:', m.text().slice(0, 1500)); });
await page.goto('http://127.0.0.1:' + server.address().port + '/mapcheck.html', { waitUntil: 'load' }); await page.waitForFunction(() => window.ready);
console.error(await page.evaluate(() => window.gpu())); fs.mkdirSync(out, { recursive: true });
for (let i = 0; i < jobs.length; i++) {
  const what = jobs[i], o = (jobs[i + 1] || '').startsWith('{') ? JSON.parse(jobs[++i]) : {};
  const r = await page.evaluate(([w, a]) => window[w](a), [what, o]);
  if (typeof r === 'string' && r.startsWith('data:')) { const f = path.join(out, (o.name || what) + '.jpg'); fs.writeFileSync(f, Buffer.from(r.split(',')[1], 'base64')); console.log(what, f); } else console.log(what, JSON.stringify(r));
}
await browser.close(); server.close();
