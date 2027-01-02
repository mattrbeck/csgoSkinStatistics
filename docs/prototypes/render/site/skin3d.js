/* The item page's stage in 3D. post.js imports this as an item is put on the stage. Until the
   stage's picture is in, all that is asked for is the item's list of files, so that the moment
   it is in every one of them can be asked for at once, and none before it: the picture is the
   page's largest paint and nothing here may hold it up. A worker (skin3d-worker.js) does all the
   decoding and drawing, and a canvas is laid over Steam's picture when the first frame arrives.
   Nothing here runs WebGL, and nothing here is needed for the page to be complete: on any
   failure the picture simply stays.

   see(card, info, img) is the item page's way in. browse(grid) is the inventory's: from the
   first time the pointer or the focus is in the grid it has ready what any item needs, and a
   card's own files from when it is hovered or pressed, before it is opened.

   What the visitor gets, and when, is the `how` below; on a developer's own machine
   ?3d=start:hover,hover:spin,... overrides it for trying the alternatives. */
const HOW = {
  start: 'auto',      // auto: as soon as the picture is in | hover: when the pointer reaches the stage | click: a button
  loading: 'bar',     // none | bar: a hairline under the stage | chip: a corner label
  hover: 'tilt',      // none | tilt: the item leans after the pointer | spin: it turns slowly while hovered
  show: 'hover',      // off | hover: the showcase light while hovered | drag: once dragged | toggle: a button
  sway: 'on',         // on: a charm swings as the item is turned, and hangs still again after | off
  wake: 'turn',       // how the switch to 3D is marked: none | edge: the stage's edge lights | turn: and the item turns out and back
  size: 2,            // the most device pixels per CSS pixel to draw at
};
/* The stage's own styles, added with the first mount so that a page that never draws in 3D
   never carries them. Two canvases lie over the picture, each larger than it by the room the
   worker draws round the item (place puts them), its shadow among it; there are two for the page,
   which go from item to item (sheets). .on is a layer whose frame
   is in; .show marks the showcase-light layer, which fades more slowly. .live is the stage once
   it answers to the pointer: from then it no longer cuts off what is in it, so an item turned out
   of its frame, or looked at from closer (.zoomed), runs on past the stage's edge and over what
   is next to it, but passes under the site's top bar. Close, the labels in the stage's corners
   (rarity, StatTrak) step aside rather than lie over what is being looked at; the chips stay
   above it, since they are the way back. .s3-edge is the moment the 3D frame took over: the stage's edge
   lights in the item's rarity colour (an element of its own - an animation put on the stage
   would restart the stage's own fade when it was taken off). The chip is the mark that stays:
   "3D", and once the item has been turned, the way back. Beside it, where the item has one,
   the hand: turn it to the way the game holds it in first person, and back. .s3-seat is the item for
   the keyboard and a screen reader, in place of the picture that is put away. Paper gets the picture. */
const CSS = `
.card-3d{position:absolute;left:0;top:0;opacity:0;transition:opacity .22s ease-out;pointer-events:none;animation:bob 6s ease-in-out infinite}
.card-3d.on{opacity:1}
.card-3d.show{transition-duration:.45s}
.card-image-frame.live{cursor:grab;touch-action:pan-y;overflow:visible;z-index:1;-webkit-user-select:none;user-select:none}
.card-image-frame.live::before{border-radius:inherit}
#site-header{z-index:2;background:var(--bg)}
.card-image-frame.live.held{cursor:grabbing}
.card-image-frame.live.zoomed{touch-action:none}
.zoomed .card-3d{animation-play-state:paused}
.live>:is(.card-tag,.card-rarity){transition:opacity .2s}
.zoomed>:is(.card-tag,.card-rarity){opacity:0}
#item-card-outer:has(.zoomed) :focus-visible:not(.card-image-frame *){position:relative;z-index:2}
.s3-under{cursor:grab}
.s3-under #item-card-outer :not(.card-image-frame,.card-image-frame *){pointer-events:none}
.s3-edge{position:absolute;inset:-1px;border:1px solid var(--rc,var(--pop));border-radius:inherit;box-shadow:0 0 30px -4px var(--rc,var(--pop)),inset 0 0 40px -14px var(--rc,var(--pop));opacity:0;pointer-events:none;animation:s3-wake 1.2s ease-out}
@keyframes s3-wake{20%{opacity:1}}
.s3-bar{position:absolute;left:0;bottom:0;height:2px;width:100%;background:var(--rc,currentColor);transform-origin:0 50%;transform:scaleX(0);transition:transform .5s ease-out,opacity .4s .2s;opacity:.9}
.s3-tools{position:absolute;right:12px;bottom:12px;display:flex;gap:6px}
.s3-chip{display:inline-flex;align-items:center;min-height:22px;padding:3px 8px;border:1px solid var(--line);border-radius:999px;font:600 11px/1.4 inherit;letter-spacing:.04em;color:var(--muted,currentColor);background:color-mix(in srgb,var(--stage) 70%,#0000);cursor:pointer;transition:opacity .3s,color .2s,border-color .2s}
.s3-chip[hidden]{display:none}
@media (hover:hover){.s3-chip:hover{color:var(--text,currentColor);border-color:currentColor}}
.s3-chip svg{display:none;width:13px;height:13px}
.s3-chip.back span{display:none}
.s3-chip.back svg{display:block}
.s3-chip:is([aria-pressed=true],[aria-expanded=true]){color:var(--text,currentColor);border-color:currentColor}
.s3-tools.acts{right:auto;left:12px}
.s3-chip{position:relative}
@media (pointer:coarse){.s3-chip{min-height:26px;padding:4px 11px}.s3-tools{gap:10px}.s3-chip::before{content:"";position:absolute;inset:-9px -5px}}
.s3-chip.i svg{display:block}
.card-image-frame.live.fp{overflow:hidden}
.fp .card-3d{animation:none}
.fp .s3-3d{visibility:hidden}
.card-image-frame.wide{touch-action:none;position:fixed;inset:0;box-sizing:border-box;width:auto;height:auto;max-width:none;max-height:none;margin:0;padding:0;border:0;border-radius:0;aspect-ratio:auto;background-color:var(--stage);color:inherit}
.wide .s3-3d{display:none}
.wide .s3-tools{bottom:max(12px,env(safe-area-inset-bottom))}
.wide>.s3-set{top:auto;bottom:calc(52px + env(safe-area-inset-bottom));left:max(12px,env(safe-area-inset-left));right:12px;max-width:min(640px,46vw);box-sizing:border-box;max-height:calc(100dvh - 96px);overflow-y:auto;overscroll-behavior:contain}
@media (orientation:portrait){.wide>.s3-set{top:calc(44px + env(safe-area-inset-top));bottom:auto;max-width:none}}
.away .card-3d{opacity:0!important;transition-duration:.15s!important}
.s3-back{position:absolute;inset:0;border-radius:inherit;background-repeat:repeat-x;opacity:0;transition:opacity .45s;pointer-events:none}
.s3-back.on{opacity:1}
.s3-back::after{content:"";position:absolute;inset:0;border-radius:inherit;background:linear-gradient(rgb(9 12 15/72%),rgb(9 12 15/50%) 34px,#0000 96px);box-shadow:inset 0 -3px var(--rc,#0000)}
.item-card:has(>.s3-set){position:relative}
.item-card>.s3-set{grid-area:media}
@starting-style{.s3-chip{opacity:0}}
.s3-chip[data-busy]::after{content:"";display:inline-block;width:8px;height:8px;margin-left:6px;border:1.5px solid currentColor;border-right-color:#0000;border-radius:50%;animation:s3-turn .8s linear infinite}
@keyframes s3-turn{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){.card-3d{transition:none;animation:none}}
.s3-seat{position:absolute;inset:0;border-radius:inherit;outline:0;pointer-events:none}
.s3-seat:focus-visible{outline:2px solid var(--pop);outline-offset:-2px}
@media print{.card-3d,.s3-tools,.s3-back{display:none}.card-image-frame.live .card-image{visibility:visible!important}}`;

let worker = null, crew = null, live = null, styled = false, opens = 0, losses = 0;
/* A machine with no graphics card to draw on (the worker finds out: siteloader.js) is not asked again, nor sent the files, for as long as the tab is open. */
let barred = false; try { barred = sessionStorage.getItem('skin3d') === 'no'; } catch { /* no storage to ask */ }
const bar3d = () => { barred = true; try { sessionStorage.setItem('skin3d', 'no'); } catch { /* as above */ } };
const mine = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

const howOf = override => {
  const how = Object.assign({}, HOW, override, Object.fromEntries((mine && new URLSearchParams(location.search).get('3d') || '').split(',').filter(Boolean).map(p => p.split(':'))));
  if (how.start === 'auto' && navigator.connection && navigator.connection.saveData) how.start = 'click';
  return how;
};

/* The files. The page asks for them, not the worker, so that they come while the worker's own
   script does; each is handed to it as it arrives and is then its to keep (`sent`). One asked for
   ahead of its item waits in `held`. A list names its files with a hash of what is in them, so
   those are the browser's to cache for good. All are under one address, which the page names once
   (#skin3d-scene in index.html: the scene's own, the rest being beside it). */
const SCENE = (document.getElementById('skin3d-scene') || { href: new URL('r/1/', document.baseURI).href }).href, BASE = SCENE.slice(0, SCENE.lastIndexOf('/') + 1), lists = new Map(), held = new Map(), sent = new Set();
const fetched = (url, signal) => fetch(BASE + url, { priority: 'low', signal }).then(r => { if (!r.ok) throw new Error(url + ' ' + r.status); return r; });
/* Could it be drawn at all: it has a finish, or is a weapon or a knife without one (their numbers in the game). post.js asks the same before it asks for this. */
const has3d = ({ paintindex, defindex }) => Number(paintindex) > 0 || defindex < 70 || defindex >= 500 && defindex < 600;
/* An item's list, or a rejection: there is nothing to draw it from. */
function listOf(info) {
  const url = 'i/' + info.defindex + '_' + info.paintindex + '.json';
  if (!lists.has(url)) {
    const p = fetched(url).then(r => r.json()); lists.set(url, p);
    p.catch(e => { if (!/ 404$/.test(e.message)) lists.delete(url); });   /* a failed request may be tried again; a missing list stays missing */
  }
  return lists.get(url);
}
/* Could there be such an item? A link can carry an item in full, and so one that nobody ever had: twenty charms in the air round a
   Howl of wear 3. Only what the game could have made is drawn; anything else keeps its picture. The rules hold for each of 22,558 real
   items: a pattern number up to 1000, a wear its finish can have (the list's r), five stickers at most and one charm, neither on a knife
   or a glove (their lists have no x and no c), each sticker on the gun and worn 0 to 1. The worker has the last of them: that a charm
   is where the gun has a place for one (siteloader.js: hangs). */
export function real(info, list) {
  const num = v => Number(v ?? NaN), within = (v, lo, hi) => num(v) >= lo && num(v) <= hi, S = (info.stickers || []).filter(Boolean), C = (info.keychains || []).filter(Boolean), [lo, hi] = list.r || [0, 1], e = 1e-5;
  return Number.isInteger(num(info.paintseed)) && within(info.paintseed, 0, 1000) && within(info.paintwear_float, lo - e, hi + e)
    && (info.stattrak_kills == null || num(info.stattrak_kills) >= 0) && !(info.stattrak && (list.n === 'g' || info.souvenir))
    && S.length <= (list.x ? 5 : 0) && S.every(s => within(s.wear || 0, 0, 1) && within(s.offset_x || 0, -1, 1) && within(s.offset_y || 0, -1, 1) && Number.isFinite(num(s.rotation || 0)))
    && C.length <= (list.c ? 1 : 0) && C.every(c => [c.offset_x, c.offset_y, c.offset_z].every(v => Number.isFinite(num(v || 0))) && within(c.pattern || 0, 0, 1e5));
}
/* What the first frame is drawn from: the scene, the weapon and the finish, and for some the
   positions a spray goes by, an earlier pose, a glove's own compositor; t: a StatTrak item's counter. */
const needs = (list, info) => ['s', 'w', 'k', 'p', 'o', 'g'].concat(info.stattrak ? 't' : []).map(k => list[k]).filter(Boolean);
function keep(url, signal) {
  if (sent.has(url) || held.has(url)) return;
  const p = fetched(url, signal).then(r => r.arrayBuffer()); held.set(url, p);
  p.catch(() => { if (held.get(url) === p) held.delete(url); });
}
/* The worker: one for the page, kept from item to item, so a second item pays for no shader and no
   scene twice. Its script is fetched first, and at a script's usual priority: a browser may ask for
   a worker's after everything else, and while the files come in is when it has shaders to compile. */
const script = () => (document.getElementById('skin3d-worker') || { href: 'skin3d-worker.js' }).href;
function staff() {
  return crew || (crew = fetch(script()).then(r => r.arrayBuffer()).catch(() => {}).then(() => {
    const w = worker = new Worker(script(), { type: 'module' });
    w.postMessage({ t: 'start', base: BASE, cold: howOf().cold });   /* its shaders, while the item's picture is still coming up */
    w.onerror = () => dismiss(w, 'worker');
    w.onmessage = ({ data }) => { if (live) live.hear(data); else if (data.t === 'lost') dismiss(w); };   /* lost with nothing on the stage: the next item has a new one */
    return w;
  }));
}
/* For the server to count (wwwroot/tally.js, Services/UsageCounts.cs): why an item could not be drawn, as whoever looks at the
   picture instead has nothing to complain of, so nobody would ever say; that one was drawn, or there would be nothing to measure
   the others by, and how long that took; and that its light panel was opened, or it was taken in the hand. */
const tally = what => { if (self.__tally) self.__tally.add(what); };
/* When the item now on its way was put on the stage; 0 where the visitor was elsewhere meanwhile, as a page out of sight draws nothing. */
let since = 0;
document.addEventListener('visibilitychange', () => { since = 0; });
function report(why) {
  const as = /graphics card|WebGL2/.test(why) ? 'gpu' : why === 'worker' || why === 'lost' ? why : / \d{3}$|fetch|network|load failed/i.test(why) ? 'files' : 'draw';
  if (why !== 'not a real item') tally('3d.failed.' + as);
}
/* What drawing takes of a browser. One that has not got it is told from the rest by the count, and is asked for none of the files. */
const can = () => !!(self.OffscreenCanvas && self.Worker && self.createImageBitmap);
const able = () => { if (!can()) { barred = true; tally('3d.failed.browser'); } return !barred; };
/* It is of no more use. */
function dismiss(w, why) { if (worker !== w) return; w.terminate(); worker = crew = null; sent.clear(); if (live) live.fail(why); }
function give(url) {
  if (sent.has(url)) return;
  keep(url); const p = held.get(url), to = staff(); held.delete(url); sent.add(url);
  p.then(buf => to.then(w => w.postMessage({ t: 'file', url, buf }, [buf])), e => to.then(w => { if (worker === w) sent.delete(url); w.postMessage({ t: 'file', url, err: e.message }); }));
}

/* An item is on the stage and its picture on the way; or it is there again, after another. */
export function see(card, info, img) {
  if (barred || live && card.contains(live.stage)) return;
  const src = img.src, list = listOf(info), still = () => img.src === src && img.isConnected;
  since = document.hidden || howOf().start !== 'auto' ? 0 : performance.now();
  list.catch(() => {});
  const go = () => list.then(m => {
    if (!still() || !real(info, m) || !able()) return;
    if (howOf().start === 'auto') needs(m, info).forEach(give);
    requestAnimationFrame(() => setTimeout(() => still() && mount(card, info)));   /* the picture's own frame first */
  }).catch(e => { if (still() && !/ 404$/.test(e.message)) report(e.message); });   /* no list at all is an item there is nothing to draw from; one that would not come is a failure, and none says it later */
  if (img.complete) go(); else img.addEventListener('load', go, { once: true });
}

/* The inventory. Nothing is asked for until someone is in the grid, and then only with the page
   idle: the code, and the scene every item is lit by. A card's own files are asked for once the
   pointer has rested on it, or it is pressed; those of a card left again for another are stopped.
   Not at all where data is being saved or the connection is slow: there it would only make
   the item's picture wait. */
const thin = () => { const c = navigator.connection; return !!c && (c.saveData || /2g|3g/.test(c.effectiveType || '')); };   /* not `downlink`: it is guessed from what has been sent so far, and says 1.5 Mbps of a fast line that has only fetched small files */
function picture(info) {
  if (info.image && self.steamImageAt) Object.assign(new Image(), { fetchPriority: 'high', src: steamImageAt(info.image, 512, 384) });   /* decals.js has it; post.js asks for the same */
}
export function browse(grid) {
  if (barred || grid._3d || thin() || !can()) return; grid._3d = true;
  let on = null, timer = 0, stop = null, now = '';   /* now: the item whose files are being asked for */
  (window.requestIdleCallback || setTimeout)(() => {
    if (!crew) fetch(script(), { priority: 'low' }).then(r => r.arrayBuffer()).catch(() => {});
    if (SCENE !== BASE) keep(SCENE.slice(BASE.length));   /* under the same hash an item's list gives it */
  }, { timeout: 2000 });
  /* the item's picture ahead of its files, at the very address the stage will ask for: it must not come later for having company */
  const bring = info => (picture(info), listOf(info)).then(m => {
    const want = needs(m, info), id = want.join(); if (barred) return;
    if (id !== now) {   /* and not for the press that opens the very card the pointer is on: its files go on coming */
      now = id; if (stop) stop.abort(); stop = new AbortController();   /* what is in already stays in the browser's cache */
      for (const url of [...held.keys()]) if (url !== m.s && !want.includes(url)) held.delete(url);
    }
    want.forEach(url => keep(url, url === m.s ? undefined : stop.signal));
  }).catch(() => {});
  const over = (el, wait, press) => {
    const card = el && el.closest && el.closest('inventory-item'), info = card && card.details;
    if (card === on && !press || barred) return;
    on = card; clearTimeout(timer); if (!info || !has3d(info)) return;
    listOf(info).catch(() => {});
    timer = setTimeout(() => { bring(info); if (press) staff(); }, wait);
  };
  const off = () => { clearTimeout(timer); on = null; };
  for (const [t, f] of [['pointerover', e => e.pointerType !== 'touch' && over(e.target, 80)], ['focusin', e => over(e.target, 80)],
    ['pointerdown', e => over(e.target, e.pointerType === 'touch' ? 60 : 0, true)],   /* a touch that turns out to be a scroll is taken back before then */
    ['pointercancel', off], ['pointerleave', off]]) grid.addEventListener(t, f, { passive: true });
  /* what brought this here came before it could listen */
  over(grid.querySelector('inventory-item:hover'), 80);
}

/* The item's stickers as the worker wants them: the slot, the sticker's id, its wear, and its own placement where it has one. */
const stickersOf = info => (info.stickers || []).filter(s => s && s.sticker_id != null).map(s => ({ slot: s.slot || 0, id: s.sticker_id, wear: Number(s.wear) || 0, rot: s.rotation || 0, x: s.offset_x || 0, y: s.offset_y || 0 }));
/* Its charm: which, where on it (inches, in the weapon's own frame), its pattern number, and for a slab the sticker sealed in it.
   One that does not say where it hangs, which a made-up link may not, has no `at`: the worker finds it a place. */
const charmsOf = info => (info.keychains || []).filter(c => c && c.sticker_id != null).map(c => ({ id: c.sticker_id, at: (c.offset_x ?? c.offset_y ?? c.offset_z) == null ? null : [c.offset_x || 0, c.offset_y || 0, c.offset_z || 0], seed: c.pattern || 0, seal: c.wrapped_sticker || 0 }));

/* What items are looked at in, as last chosen in the panel (setting.js) and kept for the next visit: the map whose light falls on them, and
   for the first-person view the gloves and the agent. One never chosen is not there. */
let chosen = {};
const recall = () => { try { const was = JSON.parse(localStorage.getItem('skin3d')); if (was && typeof was === 'object' && !Array.isArray(was)) chosen = was; } catch { /* no storage, or not ours */ } };
const choose = (what, id) => { recall(); chosen[what] = id; try { localStorage.setItem('skin3d', JSON.stringify(chosen)); } catch { /* for this page only */ } };   /* onto what another tab may have kept since */
recall();
/* The list of what there is to choose from, and with the panel's code. One that would not come is asked for anew the next time, and code
   by another name then: a browser may hold on to a module's failure. */
let had = null, set = null, tries = 0;
const listed = () => had || (had = fetched('set.json').then(r => r.json()).catch(e => { had = null; throw e; }));
const setting = () => set || (set = Promise.all([import((document.getElementById('skin3d-setting') || { href: new URL('skin3d-setting.js', document.baseURI).href }).href + (tries++ ? '#' + tries : '')), listed()])
  .then(([code, lists]) => ({ sheet: code.sheet, lists })).catch(e => { set = null; throw e; }));
/* The worker's own later part: a map's light, and the first-person view. */
const MORE = () => (document.getElementById('skin3d-more') || { href: new URL('skin3d-more.js', document.baseURI).href }).href;
/* Into the browser's cache, for the worker to find there: that part, and who and what the first-person view has. */
const ahead = new Set();
const store = url => { if (ahead.has(url)) return; ahead.add(url); fetch(url, { priority: 'low' }).then(r => { if (!r.ok) throw r; return r.arrayBuffer(); }).catch(() => ahead.delete(url)); };
const reach = bare => {   /* bare: the item is gloves, and none are chosen for it */
  store(MORE()); listed().then(l => l.hands && store(BASE + 'f/' + l.hands.index)).catch(() => {});
  if (!bare && typeof chosen.gloves === 'string' && /^\d+_\d+$/.test(chosen.gloves)) { const [defindex, paintindex] = chosen.gloves.split('_'); listOf({ defindex, paintindex }).then(m => store(BASE + m.k)).catch(() => {}); }   /* the largest of them */
};
/* The weapons only the terrorists are sold: held by one of theirs until the visitor says otherwise. */
const T_SIDE = [4, 7, 11, 13, 17, 29, 30, 39];
const ICON = d => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/* The two layers: 0: lit as the icon; 1: the showcase light, faded in over it. They are the page's, and go from one item's stage to
   the next: a canvas keeps the last frame it was given, some 8 MB, for as long as anything holds on to it, and an item looked at
   earlier is kept to be shown again. */
let sheets = null;
function layersOver(img) {
  sheets = sheets || [0, 1].map(() => { const c = document.createElement('canvas'); c.setAttribute('aria-hidden', 'true'); return { c, pen: c.getContext('bitmaprenderer') }; });
  wipe(); img.after(...sheets.map(s => s.c));
  return sheets;
}
/* Off the stage, with nothing on them. */
function wipe() { sheets.forEach(({ c, pen }, i) => { c.remove(); pen.transferFromImageBitmap(null); c.width = 4; c.height = 3; c._pad = null; c.className = i ? 'card-3d show' : 'card-3d'; c.removeAttribute('style'); }); }

export function mount(card, info, override) {
  const stage = card.querySelector('.card-image-frame'), img = stage && stage.querySelector('.card-image');
  if (live) live.end();
  if (barred || !img || !img.src || !has3d(info) || !able()) return null;
  const how = howOf(override);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches, saving = !!(navigator.connection && navigator.connection.saveData);
  if (!styled) { styled = true; document.head.append(Object.assign(document.createElement('style'), { textContent: CSS })); }

  const both = layersOver(img), layers = both.map(s => s.c), pens = both.map(s => s.pen);
  const made = [], add = (tag, cls, at) => { const e = Object.assign(document.createElement(tag), { className: cls }); at.after(e); made.push(e); return e; };
  const until = new AbortController(), { signal } = until;   /* what this listens to past its own elements, until it ends */
  const bar = how.loading === 'bar' ? add('i', 's3-bar', layers[1]) : null;
  /* the chip: asked for before the item is drawn only where that is how it starts or how its loading shows */
  const tools = add('div', 's3-tools', layers[1]), button = cls => { const e = Object.assign(document.createElement('button'), { className: cls, type: 'button' }); tools.append(e); return e; };
  const grip = button('s3-chip i s3-hand'), chip = button('s3-chip s3-3d');
  /* in the other corner, what it is looked at in; and in the hand, what the hand can do */
  const acts = add('div', 's3-tools acts', layers[1]), act = (name, title, icon) => { const e = Object.assign(document.createElement('button'), { className: 's3-chip i', type: 'button', title, hidden: true, innerHTML: ICON(icon) }); e.setAttribute('aria-label', name); acts.append(e); return e; };
  const GEAR = [['Light', 'M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z'], ['Light, gloves and agent', 'M4 7h9M17 7h3M13 7a2 2 0 1 0 4 0 2 2 0 0 0-4 0M4 17h3M11 17h9M7 17a2 2 0 1 0 4 0 2 2 0 0 0-4 0']];
  const gear = act(GEAR[0][0], GEAR[0][0], GEAR[0][1]);
  const spin = act('Inspect', 'Inspect it, as F does in the game', 'M4 12a8 4.5 0 0 1 14.5-2.7M20 12a8 4.5 0 0 1-14.5 2.7M18.8 5.5v4h-4M5.2 18.5v-4h4');
  const pull = act('Draw', 'Put it away and draw it again', 'M12 20V7M7 12l5-5 5 5M5 3.5h14');
  const wide = act('Fill the window', 'Fill the window', 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5');
  gear.setAttribute('aria-expanded', 'false');
  grip.hidden = true; grip.setAttribute('aria-label', 'In-hand view'); grip.setAttribute('aria-pressed', 'false');
  grip.innerHTML = ICON('M8 12V5.5M11.5 11V3.5M15 11V4.5M18.5 12.5V7.5M8 12v2.2l-2.2-2.4a1.6 1.6 0 0 0-2.4 2.1l3.6 4.7A6.4 6.4 0 0 0 12 21h1a5.5 5.5 0 0 0 5.5-5.5v-3');
  chip.title = 'Draw this exact item: its own pattern and wear';
  chip.innerHTML = '<span>3D</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v5h5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  chip.hidden = !(how.loading === 'chip' || how.start === 'click');
  const t0 = performance.now(), stats = stage._3d = { how, t0: Math.round(t0) };
  let id = 0, ready = false, started = false, over = false, hot = false, held = null, pinned = false, box = null, yaw = 0, pitch = 0, show = 0, ended = false;
  let due = false, sized = '', zoom = 1, turned = false, pinch = null, slide = null, rolling = 0, rolls = false; const fingers = new Map();   /* due: to be begun once the stage is on the screen; sized: the size the worker was last told; zoom: how many times its size it is asked for at; turned: by the visitor, and not only looked at from closer */
  /* The artwork at the size the game has it, some hundred KB that the item as it first stands would not show: for whoever looks closer. */
  let sharp = false; const closer = () => { if (sharp || saving) return; sharp = true; const n = id; listOf(info).then(m => { if (ended || n !== id || !m.h) return; sent.delete(m.h); give(m.h); worker.postMessage({ t: 'sharp', url: m.h }); }).catch(() => {}); };
  let inView = true;
  let fp = false, going = 0, dressed = '', ways = [0, 0];   /* fp: in the first-person view; going: the turn of the way into it or out; dressed: the hands last asked for; ways: how far the viewer has turned there, to the right and up, radians */
  let hold = 0, hand = 0;   /* hold: the worker's word that the item has an in-hand pose (a gun or a knife; not gloves, nor the Dual Berettas); hand: whether it is in the hand now */

  /* Where the picture itself is on the stage: the image's box, less what fitting a 4:3 picture
     into it leaves empty. In layout pixels, so the image's own bob and arrival do not move it. */
  const spot = () => { const w = img.offsetWidth, h = img.offsetHeight, cw = Math.min(w, h * 4 / 3), ch = cw * 3 / 4; return { x: img.offsetLeft + (w - cw) / 2, y: img.offsetTop + (h - ch) / 2, w: cw, h: ch }; };
  /* A layer's frame is the picture's own frame with `pad` device pixels of room to its left,
     right, top and bottom (the worker's choice, and none while the item is in its icon's pose):
     lay the canvas so that the frame inside it is exactly over the picture. */
  const place = c => {
    const s = spot(), [l, r, t, b] = c._pad || [0, 0, 0, 0], kx = s.w / (c.width - l - r), ky = s.h / (c.height - t - b);
    Object.assign(c.style, { left: s.x - l * kx + 'px', top: s.y - t * ky + 'px', width: c.width * kx + 'px', height: c.height * ky + 'px' });
  };
  /* What to draw at: the picture's frame in device pixels, and how far past it on each side
     there is page to draw on - to the window's sides, up to the site's top bar, down to the
     page's end - so that an item turned out of its frame never covers the bar and never makes
     the page any wider or longer. */
  const size = () => {
    const s = spot(), k = Math.min(devicePixelRatio || 1, +how.size), w = Math.max(Math.min(Math.round(s.w * k), 1600), 64), d = document.documentElement, b = stage.getBoundingClientRect();
    const x = b.left + stage.clientLeft + s.x + scrollX, y = b.top + stage.clientTop + s.y + scrollY, f = s.w ? w / s.w : 0, bar = document.getElementById('site-header');
    const edge = [s.x, stage.clientWidth - s.x - s.w, s.y, stage.clientHeight - s.y - s.h].map(v => Math.max(0, Math.round(v * f)));   /* from the frame to the stage's own edges: the first-person view fills it */
    return { w, h: Math.max(Math.round(w * 3 / 4), 48), k: f, edge, room: [x, d.clientWidth - x - s.w, y - (bar ? bar.getBoundingClientRect().bottom + scrollY : 0), d.scrollHeight - y - s.h].map(v => Math.max(0, Math.floor(v * f))) };
  };
  const aim = (home, snap, at) => worker.postMessage({ t: 'aim', home, snap, at, goal: { yaw, pitch, show, hand, held: +!!(held || pinch || slide), spin: over && !held && !pinned && how.hover === 'spin' && !calm ? 0.6 : 0 } });
  /* which light, from where the pointer is and whether the item has been turned by hand */
  const light = () => { if (map || fp) show = 1; else if (how.show === 'hover') show = +(hot || pinned); else if (how.show === 'drag') show = +(pinned || !!held); else if (how.show === 'off') show = 0; };
  /* A map's light, once its file is in: the item is lit by it and by no other, wherever the pointer is, and what is seen of the map
     lies behind it, turned as the view is. An earlier choice whose file comes later than the next one's is dropped. */
  let map = '', back = null;
  const placeOf = async id => id && (await listed()).place.flatMap(g => g.all).find(m => m.id === id);
  async function setPlace(id) {
    const at = await placeOf(id); if (ended || (chosen.place || '') !== (id || '')) return;
    if (at) { give(at.file); scenery(at); }
    spots.set(at ? id : '', at); worker.postMessage({ t: 'place', map: at ? id : '', url: at && at.file, more: MORE(), shade: +!!chosen.shade });
  }
  /* What lies behind the item, fetched along with the light and not after it. */
  const scenery = at => { at.seen = at.seen || Object.assign(new Image(), { src: BASE + at.back }); };
  /* The map chosen on an earlier visit, or for an earlier item: its files are asked for as the last of the item's own come in, while the item is made
     ready, so that it stands in that light as soon as it is there. */
  const early = () => { if (chosen.place && !saving) { store(MORE()); placeOf(chosen.place).then(at => { if (at && !ended) { give(at.file); scenery(at); } }).catch(() => {}); } };
  /* The worker has it: from its next frame the item is lit so, and what lies behind it changes with it. */
  const spots = new Map();
  function placed(id) {
    const at = spots.get(id); map = id; light(); aim(false, false);
    if (at && !back) { back = document.createElement('i'); back.className = 's3-back'; img.before(back); made.push(back); }
    if (back) { if (at) { back.style.backgroundImage = `url("${BASE + at.back}")`; facing(); } const up = () => map === id && back.classList.toggle('on', !!at); if (at && !at.seen.complete) for (const t of ['load', 'error']) at.seen.addEventListener(t, up, { once: true, signal }); else up(); }
  }
  /* The strip goes once round in its width, and from 45 degrees below the level to 45 above it in its height, a quarter of that; the
     view is 47 high (the game's own, firstperson.js). */
  const level = up => Math.max(-0.37, Math.min(0.37, up));   /* and no further than the strip goes */
  const facing = () => {
    const at = spots.get(map); if (!back || !at) return;
    const w = stage.clientWidth, h = stage.clientHeight, high = h * 90 / 47, round = high * 4, to = a => a * 180 / Math.PI;
    Object.assign(back.style, { backgroundSize: `${round}px ${high}px`, backgroundPosition: `${(w / 2 - ((at.face + to(ways[0])) / 360 % 1) * round).toFixed(1)}px ${((h - high) / 2 + to(ways[1]) / 90 * high).toFixed(1)}px` });
  };
  /* Into the hands of an agent, as the game shows it to whoever holds it, and back. The hands are fetched first, with the item still as it was
     and the button saying so; then it goes out of sight and is pulled out. What the game has no such view of, and a visitor who is saving
     data, gets the plain in-hand pose. */
  const side = T_SIDE.includes(+info.defindex) ? 't' : 'ct';
  async function dress() {
    const bare = (await listOf(info)).n === 'g'; reach(bare); const lists = await listed(), known = !bare && chosen.gloves && lists.gloves.some(g => g.all.some(x => x.id === chosen.gloves)), gloves = known && chosen.gloves.split('_'), own = known && mineOf(chosen.gloves);
    if (!lists.hands || !lists.hands.held.includes(+info.defindex)) throw new Error('no view of it');
    const want = { agent: +chosen.agent || side, hold: side, index: lists.hands.index, more: MORE(), gloves: gloves ? { defindex: +gloves[0], paintindex: +gloves[1], seed: own ? Number(own.paintseed) || 0 : 0, wear: own ? Number(own.paintwear_float) || 0 : 0.1 } : null };
    wants = { gloves: known ? chosen.gloves : '', agent: chosen.agent || '' };
    if (JSON.stringify(want) === dressed) return hear({ data: { t: 'hands', ok: true } });
    dressed = JSON.stringify(want); worker.postMessage({ t: 'hands', ...want });
  }
  let wants = {}, worn = {}, dressing = 0;   /* the gloves and the agent asked for, and those last seen; dressing: the wait before they are, for whoever runs along a row */
  const redress = () => { clearTimeout(dressing); if (panel) panel.busy(true); dressing = setTimeout(() => { if (!ended && fp) dress().catch(() => handed(false)); }, 150); };
  function enterHands() { const n = ++going; grip.dataset.busy = '1'; dress().catch(() => { if (n === going) plain(); }); }
  /* The hands are here, or will not be. */
  function handed(ok) {
    delete grip.dataset.busy; if (ok) worn = wants; else dressed = '';
    if (panel) { panel.busy(false); if (!ok && fp) { panel.mark('gloves', worn.gloves); panel.mark('agent', worn.agent); } }   /* what the hands still have, and so the other can be pressed again */
    if (fp || !going) return;
    if (!ok) return plain(); cross(true);
  }
  function cross(on) {
    const n = ++going, go = () => { if (ended || n !== going) return; if (on) look(1, [0, 0], [0, 0]); fp = on; stage.classList.toggle('fp', on); light(); aim(false, true); worker.postMessage({ t: 'hold', on, draw: !calm }); };
    if (calm) go(); else { stage.classList.add('away'); setTimeout(go, 160); }
  }
  function crossed(on) {
    if (on) closer(); going = 0; stage.classList.remove('away'); spin.hidden = pull.hidden = !on; wide.hidden = !on || !stage.showPopover; ways = [0, 0]; facing(); hand = +on; pinned = turned = !!on; yaw = pitch = 0; tell(); light();
    const [name, icon] = GEAR[+!!on]; gear.title = name; gear.setAttribute('aria-label', name); gear.innerHTML = ICON(icon);
    if (panel) { shut(); onGear(); }   /* there is more to choose now, or less */
  }
  const leaveHands = () => { fill(false); cross(false); };
  /* The whole window for it, and on a phone held sideways that is the game's own picture. The stage goes over the page where it is
     (a popover: nothing round it is moved or can cut it off) and the page is as it was when it comes back. */
  let full = false, from = 0;
  function fill(on, gone) {   /* gone: the page has moved on, and is where it should be */
    if (on === full || !stage.showPopover) return;
    if (panel) shut(); full = on; wide.setAttribute('aria-pressed', String(on)); if (on) from = scrollY;
    if (on) { stage.popover = 'manual'; stage.showPopover(); } else { stage.hidePopover(); stage.removeAttribute('popover'); }
    stage.classList.toggle('wide', on); document.documentElement.style.overflow = on ? 'hidden' : ''; if (!on && !gone) scrollTo(0, from); fit(); facing();
  }
  const face = held => { facing(); worker.postMessage({ t: 'face', heading: ways[0], pitch: ways[1], held: !!held }); };
  const plays = kind => { if (fp && !going) worker.postMessage({ t: 'act', kind }); };
  /* The panel (setting.js), under the stage. */
  let panel = null, opening = 0;
  const mineOf = id => id ? [...document.querySelectorAll('inventory-item')].map(c => c.details).find(d => d && d.defindex + '_' + d.paintindex === id) : null;
  const owned = () => {   /* the gloves and the agents of the inventory the item was opened from: a visitor's own go first */
    const mine = [...document.querySelectorAll('inventory-item')].map(c => c.details).filter(Boolean);
    return lists => { const from = what => { const seen = new Set(), all = new Map(lists[what].flatMap(g => g.all).map(x => [x.id, x]));
      for (const d of mine) { const x = all.get(what === 'agent' ? String(d.defindex) : d.defindex + '_' + d.paintindex); if (x) seen.add(x); } return [...seen]; };
      const none = { place: 'Studio', gloves: 'The agent’s own', agent: 'The side’s default' }, out = {};
      for (const what of ['place', 'gloves', 'agent']) { const own = what === 'place' ? [] : from(what); out[what] = [{ title: '', all: [{ id: '', name: none[what] }] }, { title: 'In this inventory', all: own }, ...lists[what]]
        .map(g => ({ title: g.title, all: g.all.map(x => x.pic ? { ...x, pic: BASE + x.pic } : x) })); }
      return out; };
  };
  const shut = back => { opening++; if (panel) { panel.close(); panel = null; } gear.setAttribute('aria-expanded', 'false'); if (back) gear.focus(); };
  async function onGear() {
    if (panel) return shut();
    tally('3d.light'); const n = ++opening; gear.dataset.busy = '1';
    try {
      const [{ sheet, lists }, { n: kind }] = await Promise.all([setting(), listOf(info)]); if (ended || n !== opening) return; recall();
      panel = sheet(stage, { within: full, lists: owned()(lists), chosen, hand, bare: kind === 'g', pick: (what, id) => { choose(what, id); if (what === 'place') tally('light.' + (id || 'icon')); if (what === 'place' || what === 'shade') setPlace(chosen.place).catch(() => panel && panel.mark('place', map)); else if (fp) redress(); } });
      gear.setAttribute('aria-expanded', 'true');
    } catch { /* it may be pressed again */ } finally { delete gear.dataset.busy; }
  }
  /* A press anywhere but on it and on the stage, and Escape, put it away: the item can be turned while it is open. */
  document.addEventListener('pointerdown', e => { if (panel && !panel.el.contains(e.target) && !stage.contains(e.target)) shut(); }, { signal, capture: true });
  document.addEventListener('keydown', e => { if (panel && e.key === 'Escape') { shut(panel.el.contains(document.activeElement)); e.stopPropagation(); } }, { signal, capture: true });
  /* Back, or on, from here: the window is the page's again. */
  addEventListener('popstate', () => { fill(false, true); if (panel) shut(); }, { signal });
  const progress = f => { if (bar) bar.style.transform = `scaleX(${f})`; };

  /* Ask the worker for this item, at the size the picture is shown. Its files are on their way
     already where `see` came first; the worker waits for what it has not been handed. */
  function begin() {
    if (started || ended) return;
    if (!img.offsetWidth) { due = true; return; }   /* the page has gone back to the inventory: not before there is a size to draw it at */
    started = true; const s = size(); sized = JSON.stringify(s); stats.px = s;
    id = ++opens;
    Promise.all([listOf(info), staff()]).then(([list, w]) => {
      if (ended) return;
      if (!real(info, list)) return fail('not a real item');
      w.postMessage(Object.assign({ t: 'open', id, list, files: needs(list, info), base: BASE, defindex: info.defindex, paintindex: info.paintindex, seed: Number(info.paintseed) || 0, wear: Number(info.paintwear_float) || 0, stattrak: info.stattrak ? info.stattrak_kills ?? true : undefined, stickers: stickersOf(info), charms: charmsOf(info), sway: how.sway === 'on' && !calm, today: how.today === '1', cold: how.cold, wide: how.wide === '1', bake: +how.bake || (s.w <= 640 || navigator.deviceMemory <= 4 ? 1024 : 0) }, s));   /* the paint is composited at half size where the screen or the memory is small */
      needs(list, info).forEach(give);
    }).catch(e => fail(e.message));
    chip.dataset.busy = '1';
    stats.asked = Math.round(performance.now() - t0);
  }
  /* What the worker says back: how far it has got, then frames. Anything about an item that is
     no longer the one on the stage (its id) is dropped. */
  function hear({ data: m }) {
    if (ended || m.id && m.id !== id) return;
    if (m.t === 'lost') {   /* the picture again, and then this anew once someone is looking; a browser that keeps at it is let be */
      const src = img.src, again = () => { if (document.hidden) document.addEventListener('visibilitychange', again, { once: true }); else if (!live && img.src === src && img.isConnected) mount(card, info, override); };
      dismiss(worker, 'lost'); if (++losses < 4) again();
    } else if (m.t === 'stage') { progress(m.s === 'list' ? 0.3 : 0.7); if (m.s === 'files') early(); }   /* nothing shows for an item there is no 3D data for */
    else if (m.t === 'ready') { hold = m.hold || 0; Object.assign(stats, m.ms, { bytes: m.bytes, mesh: m.n, hold }); }
    else if (m.t === 'warm') stats.warm = m.ms;
    else if (m.t === 'hands') { stats.hands = m.ms; if (m.err) stats.handsErr = m.err; handed(m.ok); }
    else if (m.t === 'hold') crossed(m.on);
    else if (m.t === 'miss') { stats.missed = m.what + ': ' + m.err; if (m.what === 'sharp') sharp = false; else if (panel) panel.mark('place', map); }
    else if (m.t === 'sharp') stats.sharp = { ms: m.ms, bytes: m.bytes };
    else if (m.t === 'place') { stats.place = m.ms; placed(m.map); }
    else if (m.t === 'extra') stats[m.what] = { n: m.n, of: m.of, ms: m.ms, bytes: m.bytes, err: m.err };
    else if (m.t === 'count') stats.count = m;
    else if (m.t === 'frame') {
      const c = layers[m.layer];   /* a bitmap is shown at the canvas's own size, so that follows the frame's */
      if (c.width !== m.bmp.width || c.height !== m.bmp.height || String(c._pad) !== String(m.pad)) { c.width = m.bmp.width; c.height = m.bmp.height; c._pad = stats.pad = m.pad; place(c); }
      pens[m.layer].transferFromImageBitmap(m.bmp);
      if (!ready) first();
      if (m.lit && !woke) wake();
      /* the worker draws both lights while one fades over the other, so neither is ever a stale pose */
      if (m.layer === 1 && show) { layers[1].classList.add('on'); if (m.lit) layers[0].style.visibility = 'hidden'; }   /* the fade is over: the showcase layer has the shadow, and the other, no longer drawn, is under it */
      else if (m.layer === 0 && !show && layers[1].classList.contains('on')) { layers[0].style.visibility = ''; layers[1].classList.remove('on'); }
    } else if (m.t === 'error') fail(m.message);
  }
  /* The first frame is the same item in the same pose under the same light, so it is laid over
     Steam's picture and faded in; when it is fully in, the worker is asked for a frame with the
     item's shadow in it, and as that one comes the picture under it is put away. Nothing flashes,
     so the switch is marked on purpose (how.wake): the stage's edge lights, the item turns out
     and back once, and the chip that says 3D comes in and stays. */
  let woke = false;
  function wake() {
    woke = true; img.style.visibility = 'hidden'; stage.classList.add('live');
    const seat = add('div', 's3-seat', layers[1]); seat.tabIndex = 0; seat.addEventListener('keydown', onKey);
    for (const [k, v] of [['role', 'application'], ['aria-roledescription', '3D view'], ['aria-label', img.alt || 'The item'], ['aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown + - Escape']]) seat.setAttribute(k, v);
    if (how.wake !== 'none') { const edge = add('i', 's3-edge', layers[1]); setTimeout(() => edge.remove(), 1300); }
    if (how.wake === 'turn' && !calm && !held && !pinned) worker.postMessage({ t: 'nod' });
  }
  function first() {
    ready = true; stats.shown = Math.round(performance.now() - t0); fit(); progress(1); if (bar) bar.style.opacity = 0;
    const bob = img.getAnimations().find(a => a.animationName === 'bob');
    layers.forEach(c => { const a = c.getAnimations().find(x => x.animationName === 'bob'); if (a && bob && bob.startTime != null) a.startTime = bob.startTime + (bob.effect.getTiming().delay || 0); });   /* the picture's starts a little after it, this one's does not */
    let asked = false; const settle = () => { if (!ended && !asked) { asked = true; worker.postMessage({ t: 'lit' }); } };
    layers[0].classList.add('on');
    if (calm) settle(); else { layers[0].addEventListener('transitionend', settle, { once: true, signal }); setTimeout(settle, 500); }   /* a fade the browser skipped still ends */
    delete chip.dataset.busy; chip.hidden = false; grip.hidden = saving && !hold; gear.hidden = saving; tell(); worker.postMessage({ t: 'seen', on: inView });
    stage.dispatchEvent(new CustomEvent('skin3d', { bubbles: true, detail: stats })); tally('3d.drawn'); if (since) tally('3d.in ' + (performance.now() - since)); since = 0;
    if (chosen.place && !saving) setPlace(chosen.place).catch(() => {});
    if (over) enter();
    /* with a pointer that can hover, have the showcase light ready before it is asked for */
    else if (how.show !== 'off' && matchMedia('(hover: hover)').matches && !saving) setTimeout(() => { if (!ended && !show && worker) worker.postMessage({ t: 'warm' }); }, 400);
  }
  function fail(why) {
    if (ended) return; stats.failed = why; report(why); stage.dispatchEvent(new CustomEvent('skin3d', { bubbles: true, detail: stats })); end();
    if (/graphics card|WebGL2/.test(why)) { bar3d(); dismiss(worker); }
  }

  /* The pointer. Hovering leans the item a little toward it. A drag turns it freely, and where
     it is let go it stays: from then it is the visitor's to look at, so it no longer leans after
     the pointer, and it keeps the showcase light, which lights it the same from any side. The
     chip, or a double click, puts it back in the pose its icon was drawn in. */
  const tell = () => {
    chip.classList.toggle('back', pinned);
    chip.title = pinned ? 'Put it back as its icon shows it' : how.show === 'toggle' ? 'Drag to turn it. Click for the showcase light.' : 'This exact item in 3D: its own pattern and wear. Drag to turn it, scroll or pinch to zoom, then middle-drag to pan.';
    chip.setAttribute('aria-label', pinned ? 'Put it back' : '3D');
    grip.setAttribute('aria-pressed', hand ? 'true' : 'false'); grip.title = hand ? 'Back to how its icon shows it' : 'As it is held in the game';
  };
  const enter = () => { if (!ready) return; light(); aim(); };
  const onEnter = e => { over = true; box = stage.getBoundingClientRect(); fit(); if (how.start === 'hover') begin(); if (e.pointerType !== 'touch') { hot = true; enter(); } };
  const onMove = e => {
    if (!ready || !box) return;
    if ((held || slide) && e.pointerType !== 'touch' && !e.buttons) onUp(e);   /* let go of where the page could not hear it */
    if (pinch) {
      if (!fingers.has(e.pointerId)) return;
      fingers.set(e.pointerId, e); const p = spread(); look(zoom * p.d / pinch.d, pinch.at, p.at); pinch = p; return;
    }
    if (slide) { const to = spotAt(e); look(zoom, slide, to); slide = to; return; }
    if (held && e.pointerType === 'touch' && !mine) {   /* beside the item: up or down is the page's, and the way it sets out is the way it counts */
      const x = Math.abs(e.clientX - held.x), y = Math.abs(e.clientY - held.y); if (Math.max(x, y) < 3) return;
      if (y > x) return onUp(e); mine = true;
    }
    if (held && fp) {   /* it stays in the hands, and whoever holds it looks about; the sun and what lies around go by */
      ways = [held.ways[0] - (e.clientX - held.x) * 0.006, level(held.ways[1] + (e.clientY - held.y) * 0.004)]; return face(true);
    }
    if (held) {
      if (!pinned && Math.hypot(e.clientX - held.x, e.clientY - held.y) < 3) return;   /* a click is not a turn */
      turned = true; if (!pinned) { pinned = true; tell(); light(); }
      const k = 0.01 * zoom ** -0.75;   /* from closer the same turn goes further across the screen */
      yaw = held.yaw + (e.clientX - held.x) * k; pitch = Math.max(-1.2, Math.min(1.2, held.pitch + (e.clientY - held.y) * k)); aim();
    } else if (!pinned && how.hover === 'tilt' && !calm && e.pointerType !== 'touch') { yaw = ((e.clientX - box.left) / box.width - 0.5) * 0.7; pitch = ((e.clientY - box.top) / box.height - 0.5) * 0.4; aim(); }
  };
  const inTools = t => tools.contains(t) || acts.contains(t) || !!panel && panel.el.contains(t);
  const onDown = e => {
    if (!ready || inTools(e.target)) return;
    const push = zoom > 1 && (e.button === 1 || e.button === 2 || !e.button && e.shiftKey); if (e.button && !push) return;
    box = stage.getBoundingClientRect(); stage.setPointerCapture(e.pointerId); stage.classList.add('held');
    if (e.pointerType === 'touch') { fingers.set(e.pointerId, e); if (fingers.size === 2 && !fp) { held = null; pinch = spread(); return aim(); } if (fingers.size > 2) return; }
    if (push) slide = spotAt(e); else held = { x: e.clientX, y: e.clientY, yaw, pitch, ways };
    if (fp) return; light(); aim(false, false, spotAt(e));
  };
  const onUp = e => {
    fingers.delete(e.pointerId);
    if (pinch) {   /* one finger of two is up: the other turns the item, from here */
      if (fingers.size > 1) { pinch = spread(); return; }
      const [f] = fingers.values(); pinch = null; if (zoom < 1.06) look(1, [0, 0], [0, 0], !calm);
      if (f) { held = { x: f.clientX, y: f.clientY, yaw, pitch }; aim(); return aim(false, false, spotAt(f)); }
    } else if (!held && !slide) return;
    if (fp && held && e.type === 'pointercancel') ways = held.ways;   /* it was the page's */
    held = slide = null; stage.classList.remove('held'); if (fp) return face(); if (!over && !pinned) rest(); else { light(); aim(); }
  };
  /* Looking closer. Two fingers: apart and together for the size, and to the side with both. The wheel, or a pinch on a
     trackpad, where the pointer is; then the middle button, the right one or Shift to push it aside, or on a trackpad two fingers. A double
     click on an item as it came goes in on that spot, and any other puts it back. spotAt: where that is in the picture's frame, -1 to 1
     each way, y up. look: so many times its size, with what is at `from` taken to `to`. At its own size and never turned, it leans after the pointer again. */
  const CLOSE = 5;
  const spotAt = e => { const s = spot(), b = stage.getBoundingClientRect(); return [(e.clientX - b.left - stage.clientLeft - s.x) / s.w * 2 - 1, 1 - (e.clientY - b.top - stage.clientTop - s.y) / s.h * 2]; };
  const spread = () => { const [a, b] = fingers.values(); return { d: Math.max(Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), 24), at: spotAt({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 }) }; };
  const look = (z, from, to, ease) => {
    z = Math.min(Math.max(z, 1), CLOSE); if (z === 1 && zoom === 1) return;
    closer(); const was = zoom; zoom = z; if (z > 1 !== was > 1) beyond();
    stage.classList.toggle('zoomed', z > 1); worker.postMessage({ t: 'zoom', z, from, to, ease });
    const keeps = z > 1 || turned || !!hand; if (keeps !== pinned) { pinned = keeps; tell(); light(); aim(); }
  };
  /* The wheel is the page's wherever the page can use it. One roll of it goes to whichever had its start: to the item if that is
     close already, or if it is to come closer and the page is at its top. A pinch on a trackpad comes as a wheel with Ctrl down, in
     small steps: after one, the wheel is two fingers moving, which is to push and not to zoom. */
  let pad = false;
  const onWheel = e => {
    if (!ready || !woke || fp) return;
    const t = performance.now(); if (e.ctrlKey) { rolls = true; pad = pad || Math.abs(e.deltaY) < 40 && !e.deltaMode; } else if (t - rolling > 200) rolls = zoom > 1 || !pad && e.deltaY < 0 && scrollY <= 0;
    rolling = t; if (!rolls) return;
    if (pad && !e.ctrlKey) { e.preventDefault(); const s = spot(), at = spotAt(e); return look(zoom, at, [at[0] - e.deltaX / s.w * 2, at[1] + e.deltaY / s.h * 2]); }
    e.preventDefault(); const by = Math.max(-120, Math.min(120, e.deltaY * (e.deltaMode ? 16 : 1))), at = spotAt(e); look(zoom * Math.exp(-by * (e.ctrlKey ? 0.01 : 0.003)), at, at, !calm && !e.ctrlKey);
  };
  /* Safari says a trackpad's pinch its own way, and on a phone would enlarge the page by one as well. */
  let was = 1; const onPinch = e => { if (!ready || fp) return; e.preventDefault(); if (fingers.size) return; pad = true; if (e.type === 'gesturestart') was = zoom; else { const at = spotAt(e); look(was * e.scale, at, at); } };
  /* Is a finger the item's, or does it scroll the page? The item's if it came down on it, or within a fingertip of it, and anywhere on
     the stage once the item has been turned or brought closer; and two always are. The browser would go by the way a finger moves
     alone (touch-action), and take any that goes up or down, a turn that had set out sideways among them. */
  let mine = false;
  const onTouch = e => {
    if (!ready || inTools(e.target) || fp && !full) return;   /* in the hands, sideways is to look round and up and down is the page's, until it fills the window */
    if (e.type === 'touchstart') mine = pinned || full || e.touches.length > 1 || onItem(e.touches[0]);
    if ((e.touches.length > 1 || mine && e.type === 'touchmove') && e.cancelable) e.preventDefault();
  };
  const onItem = ({ clientX: x, clientY: y }, r = 20) => {
    const c = layers[+layers[1].classList.contains('on')], b = c.getBoundingClientRect(), k = c.width / b.width, n = 16;
    const g = new OffscreenCanvas(n, n).getContext('2d', { willReadFrequently: true }); g.drawImage(c, (x - r - b.left) * k, (y - r - b.top) * k, 2 * r * k, 2 * r * k, 0, 0, n, n);
    return g.getImageData(0, 0, n, n).data.some((v, i) => i % 4 === 3 && v > 160);   /* its shadow is no more than half there */
  };
  /* From close, much of the item lies past the stage, over the rest of the page; and what is done to it there is done to it, not to
     what it covers. Whether the pointer is on it is looked up as a press or a roll of the wheel begins (theirs: it was), which takes
     some milliseconds, and the page is listened to only while the item is close, and until the roll that put it back is over: one that
     may be kept from scrolling scrolls less well. */
  let theirs = false, quiet = 0;
  /* What it covers takes no pointer while the pointer is on it there: no hand to click with, no button lit, nothing under it hinted
     (s3-under). Looked up once the mouse has rested 50 ms; a control it covers still shows its ring when reached by the keyboard. */
  let peek = 0, last = null;
  const under = () => { peek = 0; const t = last.target; document.body.classList.toggle('s3-under', zoom > 1 && !stage.contains(t) && !(t.closest && t.closest('#site-header')) && onItem(last, 2)); };
  const onPage = e => {
    if (e.type === 'pointermove') { if (e.pointerType === 'mouse' && !e.buttons) { last = e; peek = peek || setTimeout(under, 50); } return; }
    if (stage.contains(e.target) || e.target.closest && e.target.closest('#site-header,.s3-set')) { if (e.type === 'pointerdown' || e.type === 'wheel') theirs = e.type === 'wheel'; return; }
    const roll = e.type === 'wheel', way = e.type.startsWith('gesture'); if (zoom === 1) { if (roll || way) beyond(); else if (e.type !== 'click' && e.type !== 'dblclick') return; }
    if (e.type === 'pointerdown' || e.type === 'gesturestart' || roll && performance.now() - rolling > 200) theirs = onItem(e, e.pointerType === 'touch' ? 20 : 2);
    if (!theirs) { if (roll) rolling = performance.now(); return; }
    if (roll) { rolls = true; return onWheel(e); }
    if (way) return onPinch(e);
    if (e.type === 'pointerdown') return onDown(e);
    if (e.cancelable) e.preventDefault();
    if (e.type === 'click') e.stopPropagation(); else if (e.type === 'dblclick') onTwice(e);
  };
  const ears = to => { if (to[0] === 'r') { clearTimeout(peek); peek = 0; document.body.classList.remove('s3-under'); } for (const t of ['pointermove', 'pointerdown', 'mousedown', 'touchstart', 'touchmove', 'click', 'dblclick', 'contextmenu', 'wheel', 'gesturestart', 'gesturechange']) document[to](t, onPage, { capture: true, passive: false }); };
  const beyond = () => { clearTimeout(quiet); if (zoom > 1) ears('addEventListener'); else { document.body.classList.remove('s3-under'); quiet = setTimeout(ears, 400, 'removeEventListener'); } };
  const onTwice = e => { if (fp) { if (!inTools(e.target)) plays('inspect'); return; } if (ready && woke && !pinned && !inTools(e.target)) { const at = spotAt(e); look(2.5, at, at, !calm); } else home(); };
  const onMenu = e => { if (zoom > 1 && !inTools(e.target)) e.preventDefault(); };
  const onPress = e => { if (e.button === 1) onMenu(e); };   /* or the middle button would set the page scrolling by itself */
  /* The keyboard: the arrows turn it, with Shift they push it aside; + and - for the size; Escape puts it back. */
  const onKey = e => {
    if (!ready || e.altKey || e.ctrlKey || e.metaKey) return;
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], near = { '+': 1.25, '=': 1.25, '-': 0.8, _: 0.8 }[e.key];
    if (fp) {
      if (way) { ways = [ways[0] + way[0] * 0.25, level(ways[1] - way[1] * 0.2)]; face(calm); } else return;
    } else if (way && e.shiftKey && zoom > 1) look(zoom, [0, 0], [way[0] * 0.2, -way[1] * 0.2], !calm);
    else if (way) { if (!turned) { turned = true; if (!pinned) { yaw = pitch = 0; pinned = true; } tell(); light(); } yaw += way[0] * 0.2; pitch = Math.max(-1.2, Math.min(1.2, pitch + way[1] * 0.2)); aim(false, calm); }
    else if (near) look(zoom * near, [0, 0], [0, 0], !calm);
    else if (e.key === 'Escape' && pinned) home(); else return;
    e.preventDefault();
  };
  const rest = () => { yaw = 0; pitch = 0; light(); if (ready) aim(); };
  const onLeave = () => { over = false; hot = false; if (!held && !pinned) rest(); };
  /* back to the icon's pose, by the short way round; under the pointer it leans again from its next move */
  const home = () => { if (!ready || !pinned) return; if (fp) return leaveHands(); look(1, [0, 0], [0, 0], !calm); pinned = turned = false; hand = 0; tell(); yaw = 0; pitch = 0; light(); aim(true, calm); };
  /* Into the hand: the item turns from its icon's pose to the way the game holds it in first
     person, and is then the visitor's to turn from there, like any pose they dragged it to. */
  const onGrip = () => {
    if (!ready || going) return; if (hand) return home(); tally('3d.hand'); look(1, [0, 0], [0, 0], !calm); if (saving) plain(); else enterHands();
  };
  const plain = () => { going = 0; delete grip.dataset.busy; if (!hold) { grip.hidden = true; return; } look(1, [0, 0], [0, 0], !calm); hand = 1; pinned = turned = true; tell(); yaw = 0; pitch = 0; light(); aim(true, calm); };
  const onChip = () => { if (!started) begin(); else if (!ready) return; else if (pinned) home(); else if (how.show === 'toggle') { show = show ? 0 : 1; aim(); } else if (!calm) worker.postMessage({ t: 'nod' }); };
  const on = (t, f, o) => stage.addEventListener(t, f, o || { passive: true });
  const hears = [['pointerenter', onEnter], ['pointermove', onMove], ['pointerdown', onDown], ['pointerup', onUp], ['pointercancel', onUp], ['pointerleave', onLeave], ['dblclick', onTwice],
    ...[['wheel', onWheel], ['gesturestart', onPinch], ['gesturechange', onPinch], ['touchstart', onTouch], ['touchmove', onTouch], ['contextmenu', onMenu], ['mousedown', onPress]].map(h => [...h, { passive: false }])];
  hears.forEach(h => on(...h));
  chip.addEventListener('click', onChip); grip.addEventListener('click', onGrip); gear.addEventListener('click', onGear);
  spin.addEventListener('click', () => plays('inspect')); pull.addEventListener('click', () => plays('draw')); wide.addEventListener('click', () => fill(!full)); wide.hidden = true; spin.setAttribute('aria-keyshortcuts', 'F');
  /* In the hands: F as in the game, and Escape for one step back; wherever the focus is but where something is being written, for a press on the
     stage leaves it nowhere. */
  document.addEventListener('keydown', e => {
    if (!fp || !img.offsetWidth || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.repeat || e.target.closest && e.target.closest('input:not([type=radio],[type=checkbox]),textarea,select,[contenteditable]')) return;
    if (e.key.toLowerCase() === 'f') plays('inspect'); else if (e.key !== 'Escape') return; else if (full) fill(false); else leaveHands();
    e.preventDefault();
  }, { signal });
  /* Hands are never quite still, so off the screen they are not drawn: scrolled away, or the page back at the inventory. */
  const eye = new IntersectionObserver(seen => { inView = seen[seen.length - 1].isIntersecting; if (ready && worker) worker.postMessage({ t: 'seen', on: inView }); }); eye.observe(stage);
  if (!saving) for (const [b, f] of [[gear, setting], [grip, async () => reach((await listOf(info)).n === 'g')]]) for (const t of ['pointerenter', 'pointerdown', 'focus']) b.addEventListener(t, () => f().catch(() => {}), { once: true });
  const fit = () => {
    if (!img.offsetWidth) return; if (due) { due = false; return begin(); }
    layers.forEach(place); facing(); if (!ready || !worker) return;
    const s = size(), as = JSON.stringify(s); if (as !== sized) { sized = as; worker.postMessage(Object.assign({ t: 'size' }, s)); }
  };
  /* The window, for the room there is round the stage; and how many pixels to a CSS pixel, which the browser's zoom changes, and another screen, without the stage's size changing for it (and looked at again as the pointer comes: onEnter). */
  addEventListener('resize', fit, { signal });
  const grain = () => matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`).addEventListener('change', () => { fit(); grain(); }, { once: true, signal }); grain();
  const watch = new ResizeObserver(fit);   /* no width: the page has gone back to the inventory, and the item waits as it is */
  watch.observe(img);

  /* Take back everything this added. The picture was never removed, only hidden, so the stage
     is exactly as post.js left it: this is also what any failure falls back to. */
  function end() {
    if (ended) return; fill(false); ended = true; watch.disconnect(); eye.disconnect(); clearTimeout(quiet); clearTimeout(dressing); ears('removeEventListener'); until.abort(); if (layers[0].parentNode === stage) wipe(); delete stage._3dLive;
    for (const [t, f] of hears) stage.removeEventListener(t, f);
    if (panel) shut(); made.forEach(e => e.remove()); img.style.visibility = ''; stage.classList.remove('live', 'held', 'zoomed', 'fp', 'away', 'wide');
    if (live && live.end === end) live = null;
  }
  live = { stage, end, fail, hear: data => hear({ data }), stats, begin, count: () => worker && worker.postMessage({ t: 'count' }) };
  stage._3d = stats; stage._3dLive = live;
  if (how.start === 'auto') begin();
  return live;
}
