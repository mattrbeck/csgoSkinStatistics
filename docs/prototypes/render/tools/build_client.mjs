// The files the site serves for the 3D item view, from the bench's sources:
//
//   node tools/build_client.mjs <wwwroot> [--esbuild <path to an esbuild binary>]
//
//   skin3d-worker.js   skinrender.js (charms.js and its other parts within it) + site/siteloader.js + site/worker.js as one module, its
//                      shaders without their comments and indentation
//   skin3d-more.js     mapscene.js + firstperson.js + nametag.js: what the worker fetches the first time a map's light or the
//                      first-person view is asked for
//   skin3d.js          site/skin3d.js as it is
//   skin3d-setting.js  site/setting.js as it is: the panel of what an item is looked at in, asked for when it is opened
//
// With --esbuild the worker is minified as well. Prints what each costs to send.
import { readFileSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = join(dirname(fileURLToPath(import.meta.url)), '..'), out = process.argv[2];
const esbuild = process.argv.includes('--esbuild') ? process.argv[process.argv.indexOf('--esbuild') + 1] : null;
const br = b => brotliCompressSync(Buffer.from(b), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
const read = f => readFileSync(join(here, f), 'utf8');
// a shader keeps its lines (the preprocessor needs them) and loses comments, indentation and the spaces round punctuation
const glsl = s => s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map(l => l.replace(/\/\/.*$/, '').trim()).filter(Boolean)
  .map(l => l.startsWith('#') ? l : l.replace(/\s*([=+\-*\/<>,;(){}?:&|!])\s*/g, '$1')).join('\n');
const shaders = s => s.replace(/`(#version 300 es[\s\S]*?)`/g, (_, g) => '`' + glsl(g) + '`');
const module = f => read(f).replace(/^import .*$/gm, '').replace(/^export (?=(async )?(function|class|const))/gm, '');

// Each source keeps its own names: the parts mixed into the renderer (charms.js and the like), the loader and the worker's own code
// sit in a scope each. LATER are the parts no first frame needs: they go in a file of their own, which the worker fetches the first
// time one of them is asked for and hands the renderer's own functions to (KIT).
const LATER = ['mapscene.js', 'firstperson.js', 'nametag.js'], source = read('skinrender.js');
const given = [...source.matchAll(/^import \{ (\w+) \} from '\.\/(\w+\.js)';/gm)], names = f => [...read(f).matchAll(/^export (?:async )?(?:function|class|const) (\w+)/gm)].map(m => m[1]);
const scoped = f => `(() => {\n${module(f)}\nreturn { ${names(f).join(', ')} }; })()`;
let renderer = module('skinrender.js'), mixed = 0;
renderer = renderer.replace(/^Object\.assign\(SkinRenderer\.prototype, ([\w, ]+)\);$/gm, (_, list) => list.split(', ').map(name => {
  const [, , file] = given.find(g => g[1] === name) || []; if (!file) throw new Error('where is ' + name + ' from?');
  mixed++; return LATER.includes(file) ? '' : `Object.assign(SkinRenderer.prototype, ${scoped(file)}.${name});`;
}).join('\n'));
if (mixed !== given.length) throw new Error('skinrender.js no longer takes its parts where this expects it');
const kit = [...new Set(LATER.flatMap(f => [...read(f).matchAll(/^import \{ ([\w, ]+) \} from '\.\/skinrender\.js';/gm)].flatMap(m => m[1].split(', '))))].sort();
const made = '/* Built by docs/prototypes/render/tools/build_client.mjs: edit the sources there. */';
const more = [made, `export default ({ ${kit.join(', ')} }) => {`, 'const all = {};', ...LATER.map(f => `Object.assign(all, ${shaders(scoped(f))});`), 'return all;', '};'].join('\n');
const worker = [made, shaders(renderer), `const KIT = { ${kit.join(', ')} };`,
  'const SiteRenderer = (() => {', module('site/siteloader.js'), 'return SiteRenderer; })();', '(() => {', module('site/worker.js'), '})();'].join('\n');
writeFileSync(join(out, 'skin3d-worker.js'), worker);
writeFileSync(join(out, 'skin3d-more.js'), more);
writeFileSync(join(out, 'skin3d.js'), read('site/skin3d.js'));
writeFileSync(join(out, 'skin3d-setting.js'), read('site/setting.js'));
for (const f of ['skin3d-worker.js', 'skin3d-more.js', 'skin3d.js', 'skin3d-setting.js']) execFileSync(process.execPath, ['--input-type=module', '--check'], { input: readFileSync(join(out, f)) });   // each parses as the module it is served as
const rows = [['skinrender.js (bench source)', read('skinrender.js')], ['skin3d-worker.js', worker], ['skin3d-more.js', more], ['skin3d.js', read('site/skin3d.js')], ['skin3d-setting.js', read('site/setting.js')]];
if (esbuild) {
  const min = f => execFileSync(esbuild, [join(out, f), '--minify', '--format=esm', '--target=es2022', '--log-level=warning'], { maxBuffer: 1 << 26 }).toString();
  const w = min('skin3d-worker.js'), g = min('skin3d.js');
  writeFileSync(join(out, 'skin3d-worker.js'), w); writeFileSync(join(out, 'skin3d.js'), g);
  rows.push(['skin3d-worker.js minified', w], ['skin3d.js minified', g]);
}
for (const [name, text] of rows) console.log(name.padEnd(30), String(text.length).padStart(7), 'bytes', String(br(text)).padStart(6), 'Brotli');
