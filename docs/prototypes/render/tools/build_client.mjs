// The two files the site serves for the 3D item view, from the bench's sources:
//
//   node tools/build_client.mjs <wwwroot> [--esbuild <path to an esbuild binary>]
//
//   skin3d-worker.js   skinrender.js (charms.js within it) + site/siteloader.js + site/worker.js as one module, its
//                      shaders without their comments and indentation
//   skin3d.js          site/skin3d.js as it is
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

// each source keeps its own names: the loader and the worker's own code sit in a scope each
const CH = 'Object.assign(SkinRenderer.prototype, CHARMS);', renderer = module('skinrender.js');
if (renderer.split(CH).length !== 2) throw new Error('skinrender.js no longer takes its charms where this expects it');
const worker = ['/* Built by docs/prototypes/render/tools/build_client.mjs: edit the sources there. */',
  shaders(renderer.replace(CH, () => 'Object.assign(SkinRenderer.prototype, (() => {\n' + module('charms.js') + '\nreturn CHARMS; })());')),
  'const SiteRenderer = (() => {', module('site/siteloader.js'), 'return SiteRenderer; })();', '(() => {', module('site/worker.js'), '})();'].join('\n');
writeFileSync(join(out, 'skin3d-worker.js'), worker);
execFileSync(process.execPath, ['--input-type=module', '--check'], { input: worker });   // it parses as the module it is served as
writeFileSync(join(out, 'skin3d.js'), read('site/skin3d.js'));
const rows = [['skinrender.js (bench source)', read('skinrender.js')], ['skin3d-worker.js', worker], ['skin3d.js', read('site/skin3d.js')]];
if (esbuild) {
  const min = f => execFileSync(esbuild, [join(out, f), '--minify', '--format=esm', '--target=es2022', '--log-level=warning'], { maxBuffer: 1 << 26 }).toString();
  const w = min('skin3d-worker.js'), g = min('skin3d.js');
  writeFileSync(join(out, 'skin3d-worker.js'), w); writeFileSync(join(out, 'skin3d.js'), g);
  rows.push(['skin3d-worker.js minified', w], ['skin3d.js minified', g]);
}
for (const [name, text] of rows) console.log(name.padEnd(30), String(text.length).padStart(7), 'bytes', String(br(text)).padStart(6), 'Brotli');
