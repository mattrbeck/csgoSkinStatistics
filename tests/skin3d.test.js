/**
 * Tests for skin3d.js - the page's half of the 3D view: what it asks for and when, what it tells
 * the worker, and what it does to the stage. The worker itself (the drawing) is stood in for by a
 * recorder; it needs a graphics card and is checked against renders instead (docs/prototypes/render).
 */

const INFO = {
  defindex: 7, paintindex: 44, paintseed: 661, paintwear_float: '0.0312',
  stickers: [{ slot: 2, sticker_id: 55, wear: 0.1, rotation: 12 }, { slot: 3 }],
  keychains: [{ sticker_id: 9, offset_x: 1.5, pattern: 4021 }],
};
const LIST = { h: 'h/44.10.bin', s: 'scene.bin?v=1', w: 'w/7.hd.2.bin', k: 'k/44.3.bin', t: 'st.4.bin', r: [0, 0.5], x: ['w/7.hd.stk.5.bin'], c: ['c/w/7.6.json'], n: 'bl' };
/* What there is to look at an item in: one map, one pair of gloves, one agent, and hands for the AK-47 and nothing else. */
const SET = {
  place: [{ title: '', all: [{ id: 'de_dust2', name: 'Dust II', pic: 'v/d.avif', file: 'm/dust2.7.bin', back: 'm/dust2.8.avif' }] }],
  gloves: [{ title: 'Sport', all: [{ id: '5030_10037', name: "Pandora's Box", pic: 'v/g.avif' }] }],
  agent: [{ title: 'T', all: [{ id: '4726', name: 'Sir Bloody', pic: 'v/a.avif' }] }],
  hands: { index: 'index.9.json', held: [7] },
};
const PICTURE = 'https://cdn.example/ak.png';

/* What was told, without how long it took. */
const said = () => told.filter((name) => !name.startsWith('3d.in '));
let skin3d, workers, asked, stopped, missing, settings, frames, told, density, touched, seen, panel;

class FakeWorker {
  constructor(url) { this.url = url; this.said = []; workers.push(this); }
  postMessage(message) { this.said.push(message); }
  terminate() { this.ended = true; }
  of(type) { return this.said.filter((m) => m.t === type); }
  get aim() { return this.of('aim').at(-1); }
}

const settle = async (ms = 0) => { for (let i = 0; i < 8; i++) await jest.advanceTimersByTimeAsync(i ? 0 : ms); };
const paths = () => asked.map((url) => url.replace('http://localhost/', ''));

beforeEach(() => {
  jest.useFakeTimers();
  workers = []; asked = []; stopped = []; missing = new Set(); settings = {}; frames = []; told = []; density = [];
  global.fetch = jest.fn((url, { signal } = {}) => {
    asked.push(url);
    if (settings.down instanceof Error) return Promise.reject(settings.down);
    const status = settings.down || (missing.has(url.replace('http://localhost/', '')) ? 404 : 200);
    return new Promise((yes, no) => {
      signal?.addEventListener('abort', () => { stopped.push(url.replace('http://localhost/', '')); no(new Error('aborted')); });
      yes({ ok: status === 200, status, json: async () => (url.endsWith('set.json') ? SET : LIST), arrayBuffer: async () => new ArrayBuffer(8) });
    });
  });
  window.Worker = FakeWorker;
  window.OffscreenCanvas = class {};
  window.createImageBitmap = () => {};
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.IntersectionObserver = class { constructor(f) { seen = f; } observe() {} disconnect() {} };
  window.matchMedia = (query) => ({ matches: !!settings[query], addEventListener: (type, f) => /resolution/.test(query) && density.push(f) });
  window.__tally = { add: (name) => told.includes(name) || told.push(name) };
  sessionStorage.clear(); localStorage.clear();
  window.requestIdleCallback = (f) => setTimeout(f, 0);
  jest.spyOn(document.head, 'append').mockImplementation(() => {});   // the stage's styles: jsdom cannot read them, and says so at length
  Element.prototype.getAnimations = () => [];
  Element.prototype.setPointerCapture = () => {};
  HTMLCanvasElement.prototype.getContext = function () { return { transferFromImageBitmap: (bmp) => frames.push([this, bmp]) }; };
  window.OffscreenCanvas = class { getContext() { return { drawImage: (...a) => { touched = a; }, getImageData: () => ({ data: new Uint8ClampedArray(16 * 16 * 4).fill(settings.item ? 255 : 110) }) }; } };
  for (const [name, value] of [['offsetWidth', 512], ['offsetHeight', 384]]) {
    Object.defineProperty(HTMLImageElement.prototype, name, { configurable: true, get: () => value });
  }
  Object.defineProperty(navigator, 'connection', { configurable: true, value: undefined });
  document.head.innerHTML = '<link id="skin3d-scene" href="r/scene.bin?v=1"><link id="skin3d-worker" href="skin3d-worker.js?v=9">';
  window.history.replaceState(null, '', '/');
  jest.resetModules();
  panel = null;
  jest.doMock('http://localhost/skin3d-setting.js', () => ({ sheet: jest.fn((at, of) => (panel = { of, el: document.createElement('div'), close: jest.fn(), mark: jest.fn(), busy: jest.fn() })) }), { virtual: true });
  skin3d = require('../wwwroot/skin3d.js');
});
let shown = null;   /* the item a test left on its stage: while close it listens to the whole page */
afterEach(() => { if (shown) shown.end(); shown = null; jest.restoreAllMocks(); jest.useRealTimers(); delete window.steamImageAt; });

function card() {
  document.body.innerHTML = `<div id="card"><div class="card-image-frame"><img class="card-image" src="${PICTURE}"></div></div>`;
  const el = document.getElementById('card'), stage = el.firstElementChild, img = stage.firstElementChild;
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 560, height: 420, right: 560, bottom: 420 });
  return { el, stage, img };
}
function point(target, type, x = 0, y = 0, more = {}) {
  const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointermove' ? 1 : 0 });
  target.dispatchEvent(Object.assign(e, { pointerId: 1, pointerType: 'mouse', ...more }));
}
/* An item on the stage, its worker at work on it. */
async function opened(info = INFO, override) {
  const c = card(), view = shown = skin3d.mount(c.el, info, override);
  await settle();
  const worker = workers.at(-1), open = worker && worker.of('open').at(-1);
  const hear = (m) => worker.onmessage({ data: { id: open.id, ...m } });
  const frame = (layer = 0, more = {}) => hear({ t: 'frame', layer, pad: [0, 0, 0, 0], bmp: { width: 1024, height: 768 }, ...more });
  return { ...c, view, worker, open, hear, frame, layers: [...c.stage.querySelectorAll('canvas')] };
}
/* ... and drawn, its first frame faded in and the arrival over. */
async function drawn(info, override) {
  const v = await opened(info, override);
  v.hear({ t: 'ready', hold: 1, ms: {} });
  v.frame(); await settle(600); v.frame(0, { lit: true });
  return v;
}

describe('putting an item on the stage', () => {
  test('asks for nothing but the list until the picture is in, then for what the first frame needs', async () => {
    const { el, img } = card();
    Object.defineProperty(img, 'complete', { configurable: true, value: false });
    skin3d.see(el, INFO, img);
    await settle(100);
    expect(paths()).toEqual(['r/i/7_44.json']);
    expect(workers).toHaveLength(0);

    img.dispatchEvent(new Event('load'));
    await settle(100);
    expect(paths()).toEqual(['r/i/7_44.json', 'r/scene.bin?v=1', 'skin3d-worker.js?v=9', 'r/w/7.hd.2.bin', 'r/k/44.3.bin']);
    expect(workers).toHaveLength(1);
    expect(workers[0].of('file').map((m) => m.url)).toEqual([LIST.s, LIST.w, LIST.k]);
  });

  test('tells the worker which item it is, with its stickers and its charm', async () => {
    const { open } = await opened();
    expect(open).toMatchObject({ defindex: 7, paintindex: 44, seed: 661, wear: 0.0312, stattrak: undefined, w: 512, h: 384, k: 1 });
    expect(open.stickers).toEqual([{ slot: 2, id: 55, wear: 0.1, rot: 12, x: 0, y: 0 }]);
    expect(open.charms).toEqual([{ id: 9, at: [1.5, 0, 0], seed: 4021, seal: 0 }]);
  });

  test('asks for the counter only for a StatTrak item', async () => {
    const { open, worker } = await opened({ ...INFO, stattrak: true, stattrak_kills: 1337 });
    expect(open.stattrak).toBe(1337);
    expect(worker.of('file').map((m) => m.url)).toContain(LIST.t);
  });

  test('leaves the picture alone when there are no files for the item', async () => {
    missing.add('r/i/7_44.json');
    const { el, stage, img } = card();
    Object.defineProperty(img, 'complete', { configurable: true, value: true });
    skin3d.see(el, INFO, img);
    await settle(100);
    expect(workers).toHaveLength(0);
    expect(stage.children).toHaveLength(1);
  });

  test('leaves an item with no paint, or a browser that cannot draw it, alone', () => {
    const { el } = card();
    expect(skin3d.mount(el, { ...INFO, defindex: 4001, paintindex: 0 })).toBeNull();   // a case
    expect(said()).toEqual([]);
    delete window.OffscreenCanvas;
    expect(skin3d.mount(el, INFO)).toBeNull();
  });

  test('says once of a browser that cannot draw that it cannot, and asks it for none of the files', async () => {
    delete window.OffscreenCanvas;
    for (let i = 0; i < 2; i++) {
      const { el, img, stage } = card();
      Object.defineProperty(img, 'complete', { configurable: true, value: true });
      skin3d.see(el, INFO, img); await settle(100);
      expect(stage.children).toHaveLength(1);
    }
    expect(said()).toEqual(['3d.failed.browser']);
    expect(paths()).toEqual(['r/i/7_44.json']);
    expect(workers).toHaveLength(0);
  });

  test('asks for all of it beside the scene, wherever the page says that is', async () => {
    document.getElementById('skin3d-scene').href = 'https://files.example/1/scene.bin?v=1';
    jest.resetModules(); skin3d = require('../wwwroot/skin3d.js');
    const { open } = await opened();
    expect(open.base).toBe('https://files.example/1/');
    expect(asked).toEqual(expect.arrayContaining(['https://files.example/1/i/7_44.json', 'https://files.example/1/scene.bin?v=1', 'https://files.example/1/k/44.3.bin']));
  });

  test('does not begin on a stage that is not on the screen, but when it is again', async () => {
    let width = 0, seen;
    Object.defineProperty(HTMLImageElement.prototype, 'offsetWidth', { configurable: true, get: () => width });
    window.ResizeObserver = class { constructor(f) { seen = f; } observe() {} disconnect() {} };
    await opened();
    expect(workers).toHaveLength(0);
    width = 512; seen(); await settle();
    expect(workers[0].of('open')[0]).toMatchObject({ w: 512 });
  });

  test('waits to be asked where data is being saved', async () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
    const { stage } = await opened();
    expect(workers).toHaveLength(0);
    stage.querySelector('.s3-3d').click();
    await settle();
    expect(workers[0].of('open')).toHaveLength(1);
  });
});

describe('an item nobody could have', () => {
  const shown = async (more, list = {}) => {
    global.fetch.mockImplementationOnce(async (url) => { asked.push(url); return { ok: true, status: 200, json: async () => ({ ...LIST, ...list }) }; });
    const { el, img } = card();
    Object.defineProperty(img, 'complete', { configurable: true, value: true });
    skin3d.see(el, { ...INFO, ...more }, img);
    await settle(100);
    return workers.length > 0;
  };
  const sticker = (more) => ({ slot: 0, sticker_id: 1, ...more }), charm = INFO.keychains[0];

  test.each([
    ['a pattern number past the last', { paintseed: 1001 }],
    ['a pattern number that is none', { paintseed: 2.5 }],
    ['more wear than its finish can have', { paintwear_float: '0.7' }],
    ['no wear at all', { paintwear_float: undefined }],
    ['a sixth sticker', { stickers: Array(6).fill(sticker()) }],
    ['a sticker off the gun', { stickers: [sticker({ offset_x: 3 })] }],
    ['a sticker worn past nothing', { stickers: [sticker({ wear: 2 })] }],
    ['a second charm', { keychains: [charm, charm] }],
    ['a charm that is nowhere', { keychains: [{ ...charm, offset_z: 'NaN' }] }],
    ['StatTrak on a souvenir', { stattrak: true, souvenir: true }],
  ])('keeps its picture, and its files are not asked for: %s', async (_, more) => {
    expect(await shown(more)).toBe(false);
    expect(paths()).toEqual(['r/i/7_44.json']);
    expect(said()).toEqual([]);
  });

  test('a knife takes no stickers and no charm, and a glove counts nothing', async () => {
    const knife = { x: undefined, c: undefined };
    expect(await shown({}, knife)).toBe(false);
    expect(skin3d.real({ ...INFO, stickers: [], keychains: [] }, { ...LIST, ...knife })).toBe(true);
    expect(skin3d.real({ ...INFO, stickers: [], keychains: [], stattrak: true }, { ...LIST, ...knife })).toBe(true);
    expect(skin3d.real({ ...INFO, stickers: [], keychains: [], stattrak: true }, { ...LIST, ...knife, n: 'g' })).toBe(false);
  });

  test('what the game does make is drawn: the ends of each range, and two stickers from one place', async () => {
    const five = [0, 0, 1, 3, 4].map((slot) => sticker({ slot, wear: 1, rotation: -180, offset_x: -0.78, offset_y: 0.56 }));
    expect(await shown({ paintseed: 1000, paintwear_float: '0.5', stickers: five, stattrak: true, stattrak_kills: 0 })).toBe(true);
    expect(skin3d.real({ ...INFO, paintseed: 0, paintwear_float: '0.05999999865889549' }, { ...LIST, r: [0.06, 0.8] })).toBe(true);
  });

  test('a charm that does not say where it hangs is drawn, and the worker finds it a place', async () => {
    expect(await shown({ keychains: [{ slot: 0, sticker_id: 1, pattern: 4242, offset_x: null, offset_y: null, offset_z: null }] })).toBe(true);
    expect(workers[0].of('open')[0].charms).toEqual([{ id: 1, at: null, seed: 4242, seal: 0 }]);
  });

  test('the worker\'s word is taken too, and is nobody\'s fault', async () => {
    const v = await opened();
    v.hear({ t: 'error', message: 'not a real item' });
    expect(v.stage.children).toHaveLength(1);
    expect(said()).toEqual([]);
  });
});

describe('the switch from the picture', () => {
  test('keeps the picture, and its shadow, until a frame that casts its own is in', async () => {
    const { frame, worker, img, stage, layers } = await opened();
    frame();
    expect(layers[0].classList.contains('on')).toBe(true);
    expect(img.style.visibility).toBe('');
    expect(worker.of('lit')).toHaveLength(0);

    await settle(600);
    expect(worker.of('lit')).toHaveLength(1);
    expect(img.style.visibility).toBe('');
    frame(0, { lit: true });
    expect(img.style.visibility).toBe('hidden');
    expect(stage.classList.contains('live')).toBe(true);
    expect(worker.of('nod')).toHaveLength(1);
  });

  test('does not turn the item where no motion is asked for', async () => {
    settings['(prefers-reduced-motion: reduce)'] = true;
    const { worker, open, stage } = await drawn();
    expect(stage.classList.contains('live')).toBe(true);
    expect(worker.of('nod')).toHaveLength(0);
    expect(open.sway).toBe(false);
  });

  test('lays a frame with room round it so that the item is still over the picture', async () => {
    const { frame, layers } = await drawn();
    frame(0, { lit: true, pad: [64, 32, 0, 128], bmp: { width: 1120, height: 896 } });
    expect(layers[0].style).toMatchObject({ left: '-32px', top: '0px', width: '560px', height: '448px' });
    expect([layers[0].width, layers[0].height]).toEqual([1120, 896]);
  });

  test('ignores frames of an item that is no longer there', async () => {
    const { hear } = await drawn(), count = frames.length;
    hear({ t: 'frame', id: 999, layer: 0, pad: [0, 0, 0, 0], bmp: { width: 4, height: 3 } });
    expect(frames).toHaveLength(count);
  });

  test.each([['the worker says so', (v) => v.hear({ t: 'error', message: 'lost' })], ['the worker is lost', (v) => v.worker.onerror()]])('puts the picture back when %s', async (_, fail) => {
    const v = await drawn();
    fail(v);
    expect(v.stage.children).toHaveLength(1);
    expect(v.img.style.visibility).toBe('');
    expect(v.stage.className).toBe('card-image-frame');
  });

  test('starts over when the browser takes the graphics card back, once someone is looking', async () => {
    const v = await drawn();
    let hidden = true;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    v.hear({ t: 'lost' }); await settle();
    expect(v.worker.ended).toBe(true);
    expect(v.img.style.visibility).toBe('');
    expect(workers).toHaveLength(1);

    hidden = false; document.dispatchEvent(new Event('visibilitychange')); await settle();
    expect(workers).toHaveLength(2);
    expect(workers[1].of('open')).toHaveLength(1);
    delete document.hidden;
    for (let i = 1; i < 6 && workers[i]; i++) { workers[i].onmessage({ data: { t: 'lost' } }); await settle(); }
    expect(workers).toHaveLength(4);   // and does not go on for ever
  });

  test('says once what went wrong', async () => {
    for (const message of ['a program did not link', 'another', 'k/44.3.bin 404']) (await opened()).hear({ t: 'error', message });
    expect(said()).toEqual(['3d.failed.draw', '3d.failed.files']);
  });

  test.each([
    ['cannot be reached', new TypeError('Failed to fetch'), ['3d.failed.files']], ['cannot be reached, in Safari', new TypeError('Load failed'), ['3d.failed.files']],
    ['answer with an error', 503, ['3d.failed.files']], ['have nothing for the item', 404, []],
  ])('keeps the picture, and says so if it is a failure, when the files %s', async (_, down, failures) => {
    settings.down = down;
    for (let i = 0; i < 2; i++) {
      const { el, img, stage } = card();
      Object.defineProperty(img, 'complete', { configurable: true, value: true });
      skin3d.see(el, INFO, img); await settle(100);
      expect(stage.children).toHaveLength(1);
      expect(img.style.visibility).toBe('');
    }
    expect(said()).toEqual(failures);
  });

  test('says how long an item took from being put on the stage, unless the visitor was elsewhere', async () => {
    const times = () => told.filter((name) => name.startsWith('3d.in ')).map((name) => Number(name.split(' ')[1]));
    const show = async (away) => {
      const { el, img } = card(), count = workers.reduce((n, w) => n + w.of('open').length, 0);
      Object.defineProperty(img, 'complete', { configurable: true, value: true });
      skin3d.see(el, INFO, img); await settle(300);
      const w = workers.at(-1), { id } = w.of('open').at(-1);
      expect(workers.reduce((n, x) => n + x.of('open').length, 0)).toBe(count + 1);
      if (away) document.dispatchEvent(new Event('visibilitychange'));
      w.onmessage({ data: { id, t: 'ready', hold: 1, ms: {} } });
      w.onmessage({ data: { id, t: 'frame', layer: 0, pad: [0, 0, 0, 0], bmp: { width: 1024, height: 768 } } }); await settle(600);
    };
    await settle(50);   // a page has been there a moment by then
    await show(false);
    expect(times()).toHaveLength(1);
    expect(times()[0]).toBeGreaterThanOrEqual(300);
    await show(true);
    expect(times()).toHaveLength(1);
  });

  test('says once that something was drawn, however many items were', async () => {
    await drawn(); await drawn();
    expect(said()).toEqual(['3d.drawn']);
  });

  test('without a graphics card, no more is asked for', async () => {
    const v = await opened();
    v.hear({ t: 'error', message: 'no graphics card' });
    expect(v.worker.ended).toBe(true);
    expect(said()).toEqual(['3d.failed.gpu']);
    const count = asked.length, next = card();
    const again = async () => {
      Object.defineProperty(next.img, 'complete', { configurable: true, value: true });
      skin3d.see(next.el, INFO, next.img); await settle(100);
      expect(skin3d.mount(next.el, INFO)).toBeNull();
    };
    await again();
    jest.resetModules(); skin3d = require('../wwwroot/skin3d.js');   // nor by the next page of the same visit
    await again();
    expect(asked).toHaveLength(count); expect(workers).toHaveLength(1);
  });

  test('a graphics card lost with nothing on the stage is noticed', async () => {
    const v = await drawn();
    v.view.end(); v.worker.onmessage({ data: { t: 'lost' } });
    expect(v.worker.ended).toBe(true);
    await opened();
    expect(workers).toHaveLength(2);
  });

  test('the same two canvases go from item to item, and nothing of it stays on a stage that is done with', async () => {
    const first = await drawn(), { stage, layers } = first;
    expect(stage._3dLive).toBe(first.view);
    const second = await opened();
    expect(second.layers).toEqual(layers); expect(second.layers[0]).toBe(layers[0]);
    expect(stage.children).toHaveLength(1); expect(stage._3dLive).toBeUndefined();
    expect(layers[0].className).toBe('card-3d'); expect(layers[0].style.width).toBe('');
    second.frame(); second.view.end();
    expect(layers.map((c) => [c.width, c.height, c.isConnected])).toEqual([[4, 3, false], [4, 3, false]]);
    expect(frames.at(-1)[1]).toBeNull();
  });

  test('is drawn anew when the screen\'s pixels change size and the stage does not', async () => {
    const { worker, view, stage } = await drawn();
    window.dispatchEvent(new Event('resize'));
    expect(worker.of('size')).toHaveLength(0);
    window.devicePixelRatio = 2; density.at(-1)();
    expect(worker.of('size').at(-1)).toMatchObject({ w: 1024, k: 2 });
    window.devicePixelRatio = 1; point(stage, 'pointerenter', 100, 100);   // where the browser does not say
    expect(worker.of('size')).toHaveLength(2);
    view.end(); window.devicePixelRatio = 2; window.dispatchEvent(new Event('resize')); window.devicePixelRatio = 1;
    expect(worker.of('size')).toHaveLength(2);
  });

  test('a second item uses the same worker and asks for nothing twice', async () => {
    const first = await drawn(), count = asked.length;
    await opened();
    expect(workers).toHaveLength(1);
    expect(asked).toHaveLength(count);
    expect(first.worker.of('open')).toHaveLength(2);
  });
});

describe('the pointer', () => {
  test('leans the item and lights it while over it, and lets it back', async () => {
    const { stage, worker } = await drawn();
    point(stage, 'pointerenter', 280, 210);
    expect(worker.aim.goal.show).toBe(1);
    point(stage, 'pointermove', 560, 210);
    expect(worker.aim.goal).toMatchObject({ yaw: 0.35, pitch: 0, held: 0 });
    point(stage, 'pointerleave');
    expect(worker.aim.goal).toMatchObject({ yaw: 0, pitch: 0, show: 0 });
  });

  test('turns the item with a drag, says it is held, and leaves it where it was let go', async () => {
    const { stage, worker } = await drawn();
    point(stage, 'pointerenter', 100, 100); point(stage, 'pointerdown', 100, 100);
    expect(worker.aim.goal.held).toBe(1);
    point(stage, 'pointermove', 101, 100);
    expect(stage.querySelector('.back')).toBeNull();   // a click is not a turn
    point(stage, 'pointermove', 200, 150);
    expect(worker.aim.goal).toMatchObject({ yaw: 1, pitch: 0.5, held: 1 });
    point(stage, 'pointermove', 200, 900);
    expect(worker.aim.goal.pitch).toBe(1.2);

    point(stage, 'pointerup'); point(stage, 'pointerleave');
    expect(worker.aim.goal).toMatchObject({ yaw: 1, pitch: 1.2, held: 0, show: 1 });
    stage.querySelector('.back').click();
    expect(worker.aim).toMatchObject({ home: true, goal: { yaw: 0, pitch: 0 } });
  });

  test('a button let go of where the page could not hear it ends the drag', async () => {
    const { stage, worker } = await drawn();
    point(stage, 'pointerenter', 100, 100); point(stage, 'pointerdown', 100, 100); point(stage, 'pointermove', 200, 100);
    const back = new MouseEvent('pointermove', { bubbles: true, clientX: 400, clientY: 100, buttons: 0 });
    stage.dispatchEvent(Object.assign(back, { pointerId: 1, pointerType: 'mouse' }));
    expect(worker.aim.goal).toMatchObject({ yaw: 1, held: 0 });
    expect(stage.classList.contains('held')).toBe(false);
  });

  test('a press on the buttons is not a drag', async () => {
    const { stage, worker } = await drawn();
    point(stage.querySelector('.s3-hand'), 'pointerdown');
    expect(worker.of('aim')).toHaveLength(0);
  });

  test('an item the game has no hands for turns to the way it is held, and back', async () => {
    const { stage, worker } = await drawn({ ...INFO, defindex: 9, paintindex: 344, stickers: [], keychains: [] }), grip = stage.querySelector('.s3-hand');
    expect(grip.hidden).toBe(false);
    grip.click(); await settle();
    expect(worker.of('hands')).toHaveLength(0);
    expect(worker.aim).toMatchObject({ home: true, goal: { hand: 1 } });
    expect(grip.getAttribute('aria-pressed')).toBe('true');
    grip.click();
    expect(worker.aim).toMatchObject({ home: true, goal: { hand: 0 } });
  });

  test('a click on the mark turns the item once', async () => {
    const { stage, worker } = await drawn();
    stage.querySelector('.s3-3d').click();
    expect(worker.of('nod')).toHaveLength(2);
  });

  test('the showcase light fades in over the icon\'s, which then stops being drawn', async () => {
    const { stage, frame, layers } = await drawn();
    point(stage, 'pointerenter', 280, 210);
    frame(0, { lit: true }); frame(1);
    expect(layers[1].classList.contains('on')).toBe(true);
    expect(layers[0].style.visibility).toBe('');
    frame(1, { lit: true });
    expect(layers[0].style.visibility).toBe('hidden');
    point(stage, 'pointerleave');
    frame(0, { lit: true });
    expect(layers[0].style.visibility).toBe('');
    expect(layers[1].classList.contains('on')).toBe(false);
  });
});

describe('looking closer', () => {
  const touch = (stage, type, id, x, y) => point(stage, type, x, y, { pointerId: id, pointerType: 'touch' });
  const wheel = (stage, more) => { const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 256, clientY: 192, ...more }); stage.dispatchEvent(e); return e.defaultPrevented; };
  const chip = (stage) => stage.querySelector('.s3-3d');
  const last = (worker) => worker.of('zoom').at(-1);

  /* What the browser may do with a touch: true, and the page scrolls by it. */
  const touching = (stage, type, ...spots) => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    e.touches = spots.map(([clientX, clientY]) => ({ clientX, clientY }));
    stage.dispatchEvent(e); return !e.defaultPrevented;
  };
  const finger = (stage, type, x, y) => { touch(stage, `pointer${type}`, 1, x, y); return touching(stage, { down: 'touchstart', move: 'touchmove' }[type], [x, y]); };

  test('a finger that came down on the item turns it, up and down as well, and the page stays', async () => {
    const { stage, worker } = await drawn(); settings.item = true;
    expect(finger(stage, 'down', 256, 192)).toBe(true);   // a tap is still a tap
    expect(finger(stage, 'move', 256, 150)).toBe(false);
    expect(worker.aim.goal.pitch).toBeLessThan(-0.3);
  });

  test('one beside the item scrolls the page up and down, and turns the item if it sets out sideways', async () => {
    const { stage, worker } = await drawn();
    finger(stage, 'down', 20, 20);
    expect(finger(stage, 'move', 21, 60)).toBe(true);
    expect(worker.aim.goal).toMatchObject({ held: 0, pitch: 0 });
    finger(stage, 'down', 20, 20);
    expect(finger(stage, 'move', 50, 22)).toBe(false);
    expect(finger(stage, 'move', 52, 90)).toBe(false);   // and however it goes on
    expect(worker.aim.goal.pitch).toBeGreaterThan(0.5);
  });

  test('once it is turned or closer, every finger on the stage is the item\'s, and two always are', async () => {
    const { stage } = await drawn();
    expect(touching(stage, 'touchstart', [20, 20], [60, 20])).toBe(false);
    finger(stage, 'down', 20, 20); finger(stage, 'move', 60, 20); touch(stage, 'pointerup', 1, 60, 20);
    finger(stage, 'down', 20, 20);
    expect(finger(stage, 'move', 20, 70)).toBe(false);
  });

  test('two fingers apart bring it closer about the spot between them, and move it aside together', async () => {
    const { stage, worker } = await drawn();
    touch(stage, 'pointerenter', 1, 156, 192); touch(stage, 'pointerdown', 1, 156, 192); touch(stage, 'pointerdown', 2, 356, 192);
    expect(worker.aim.goal).toMatchObject({ held: 1, yaw: 0 });
    touch(stage, 'pointermove', 2, 556, 192);
    expect(last(worker).z).toBeCloseTo(2);
    expect(last(worker).from).toEqual([0, 0]);
    expect(last(worker).to[0]).toBeCloseTo(100 / 256);
    expect(stage.classList.contains('zoomed')).toBe(true);
    expect(chip(stage).getAttribute('aria-label')).toBe('Put it back');
    touch(stage, 'pointermove', 1, 156, 96); touch(stage, 'pointermove', 2, 556, 96);
    expect(last(worker).z).toBeCloseTo(2);
    expect(last(worker).to[1]).toBeCloseTo(0.5);
    expect(worker.aim.goal).toMatchObject({ yaw: 0, pitch: 0 });
  });

  test('the finger left of two turns it from there, and less for the same way than from further off', async () => {
    const { stage, worker } = await drawn();
    touch(stage, 'pointerenter', 1, 156, 192); touch(stage, 'pointerdown', 1, 156, 192); touch(stage, 'pointerdown', 2, 356, 192); touch(stage, 'pointermove', 2, 556, 192);
    touch(stage, 'pointerup', 2, 556, 192);
    expect(worker.aim).toMatchObject({ at: [expect.closeTo(-100 / 256), 0], goal: { held: 1, yaw: 0 } });
    touch(stage, 'pointermove', 1, 256, 192);
    expect(worker.aim.goal.yaw).toBeGreaterThan(0.3); expect(worker.aim.goal.yaw).toBeLessThan(0.9);
    touch(stage, 'pointerup', 1, 256, 192);
    expect(worker.aim.goal.held).toBe(0);
  });

  test('pinched back to its own size and never turned, it is as it came', async () => {
    const { stage, worker } = await drawn();
    for (const [from, to] of [[356, 556], [556, 340]]) {
      touch(stage, 'pointerenter', 1, 156, 192); touch(stage, 'pointerdown', 1, 156, 192); touch(stage, 'pointerdown', 2, from, 192);
      touch(stage, 'pointermove', 2, to, 192); touch(stage, 'pointerup', 2, to, 192); touch(stage, 'pointerup', 1, 156, 192);
    }
    expect(last(worker).z).toBe(1);
    expect(stage.classList.contains('zoomed')).toBe(false);
    expect(chip(stage).getAttribute('aria-label')).toBe('3D');
  });

  test('the wheel is the page\'s, unless the page is at its top and it is to come closer', async () => {
    const { stage, worker } = await drawn();
    expect(wheel(stage, { deltaY: 120 })).toBe(false);
    await settle(300); window.scrollY = 300;
    expect(wheel(stage, { deltaY: -120 })).toBe(false);
    window.scrollY = 0;
    expect(wheel(stage, { deltaY: -120 })).toBe(false);   // the same roll, that has brought the page to its top
    expect(worker.of('zoom')).toHaveLength(0);
    await settle(300);
    expect(wheel(stage, { deltaY: -120, clientX: 384 })).toBe(true);
    expect(last(worker)).toMatchObject({ from: [0.5, 0], to: [0.5, 0], ease: true });
    expect(last(worker).z).toBeGreaterThan(1.3);
    for (let i = 0; i < 3; i++) expect(wheel(stage, { deltaY: 120 })).toBe(true);   // and to its own size again, without the page taking it up
    expect(last(worker).z).toBe(1);
    await settle(300);
    expect(wheel(stage, { deltaY: 120 })).toBe(false);
    for (let i = 0; i < 40; i++) wheel(stage, { deltaY: -120 });
    expect(last(worker)?.z).toBe(1);   // that roll was the page's from its start
    await settle(300); for (let i = 0; i < 40; i++) wheel(stage, { deltaY: -120 });
    expect(last(worker).z).toBe(5);
  });

  test('a trackpad\'s pinch zooms anywhere on the page, and from then two fingers move it aside', async () => {
    const { stage, worker } = await drawn(); window.scrollY = 300;
    expect(wheel(stage, { deltaY: -30, ctrlKey: true })).toBe(true);
    const z = last(worker).z; expect(z).toBeGreaterThan(1.2);
    await settle(300);
    expect(wheel(stage, { deltaX: 25.6, deltaY: 19.2 })).toBe(true);
    expect(last(worker).z).toBe(z);
    expect(last(worker).to.map((v) => +v.toFixed(3))).toEqual([-0.1, 0.1]);
    chip(stage).click(); await settle(300); window.scrollY = 0;
    expect(wheel(stage, { deltaY: -12 })).toBe(false);
  });

  test('Safari\'s own pinch, and not the page with it', async () => {
    const { stage, worker } = await drawn();
    const say = (type, scale) => { const e = Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 256, clientY: 192 }), { scale }); stage.dispatchEvent(e); return e.defaultPrevented; };
    expect(say('gesturestart', 1)).toBe(true); expect(say('gesturechange', 1.8)).toBe(true);
    expect(last(worker)).toMatchObject({ z: 1.8, from: [0, 0] });
    touch(stage, 'pointerdown', 1, 156, 192); touch(stage, 'pointerdown', 2, 356, 192);   // on a phone it comes as well as the fingers do
    say('gesturechange', 3);
    expect(last(worker).z).toBe(1.8);
  });

  test('a double click looks closer there, and the next puts it back', async () => {
    const { stage, worker } = await drawn();
    point(stage, 'dblclick', 384, 96);
    expect(last(worker)).toMatchObject({ z: 2.5, from: [0.5, 0.5], to: [0.5, 0.5] });
    point(stage, 'dblclick', 384, 96);
    expect(last(worker)).toMatchObject({ z: 1 });
    expect(worker.aim).toMatchObject({ home: true, goal: { yaw: 0, pitch: 0 } });
  });

  test('the middle button, the right one or Shift moves it aside once it is close, and neither opens a menu nor sets the page scrolling', async () => {
    const { stage, worker } = await drawn();
    const menu = () => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); stage.dispatchEvent(e); return e.defaultPrevented; };
    const press = (more) => { const e = new MouseEvent('pointerdown', { bubbles: true, clientX: 256, clientY: 192, ...more }); stage.dispatchEvent(Object.assign(e, { pointerId: 1, pointerType: 'mouse' })); };
    const middle = () => { const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 }); stage.dispatchEvent(e); return e.defaultPrevented; };
    for (const button of [1, 2]) press({ button });
    expect(stage.classList.contains('held')).toBe(false); expect(menu()).toBe(false); expect(middle()).toBe(false);
    point(stage, 'dblclick', 256, 192);
    for (const how of [{ button: 1 }, { button: 2 }, { shiftKey: true }]) {
      press(how); point(stage, 'pointermove', 384, 192);
      expect(last(worker)).toMatchObject({ z: 2.5, from: [0, 0], to: [0.5, 0] });
      expect(worker.aim.goal).toMatchObject({ held: 1, yaw: 0, pitch: 0 });
      point(stage, 'pointerup', 384, 192);
      expect(worker.aim.goal.held).toBe(0);
    }
    expect(menu()).toBe(true); expect(middle()).toBe(true);
  });

  test('the keyboard does it all, and a screen reader hears what it is', async () => {
    const c = card(); c.img.alt = 'AK-47 | Case Hardened';
    const { stage, worker } = await (async () => { const v = shown = skin3d.mount(c.el, INFO); await settle(); const w = workers.at(-1), id = w.of('open').at(-1).id, hear = (m) => w.onmessage({ data: { id, ...m } });
      const f = { t: 'frame', layer: 0, pad: [0, 0, 0, 0], bmp: { width: 1024, height: 768 } }; hear(f); await settle(600); expect(c.stage.querySelector('.s3-seat')).toBeNull(); hear({ ...f, lit: true }); return { ...c, v, worker: w }; })();
    const seat = stage.querySelector('.s3-seat');
    expect(seat.getAttribute('aria-label')).toBe('AK-47 | Case Hardened'); expect(seat.tabIndex).toBe(0);
    const key = (name, more) => { const e = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more }); seat.dispatchEvent(e); return e.defaultPrevented; };
    expect(key('Escape')).toBe(false); expect(key('Tab')).toBe(false); expect(key('ArrowLeft', { altKey: true })).toBe(false);
    key('ArrowRight'); key('ArrowRight'); expect(key('ArrowDown')).toBe(true);
    expect(worker.aim.goal.yaw).toBeCloseTo(0.4); expect(worker.aim.goal).toMatchObject({ pitch: 0.2, held: 0, show: 1 });
    key('+'); key('+'); expect(last(worker).z).toBeCloseTo(1.5625);
    key('ArrowLeft', { shiftKey: true }); expect(last(worker).to).toEqual([-0.2, -0]);
    key('-'); expect(last(worker).z).toBeCloseTo(1.25);
    expect(key('Escape')).toBe(true);
    expect(worker.aim).toMatchObject({ home: true, goal: { yaw: 0, pitch: 0 } }); expect(last(worker).z).toBe(1);
  });

  test('from close, what is done to it past its stage is done to it, and not to the page it covers', async () => {
    const { stage, worker } = await drawn(), link = document.body.appendChild(document.createElement('a')), clicked = jest.fn(); link.addEventListener('click', clicked);
    const press = () => { point(link, 'pointerdown', 900, 500); const e = new MouseEvent('click', { bubbles: true, cancelable: true }); link.dispatchEvent(e); return e.defaultPrevented; };
    const pinch = { ctrlKey: true, deltaY: -20, clientX: 900, clientY: 500 };
    settings.item = true;
    expect(wheel(link, pinch)).toBe(false); expect(press()).toBe(false); expect(clicked).toHaveBeenCalledTimes(1);   // at its own size the page is the page's

    point(stage, 'dblclick', 256, 192); const close = last(worker).z;
    expect(wheel(link, pinch)).toBe(true); expect(last(worker).z).toBeGreaterThan(close);
    expect(press()).toBe(true); expect(clicked).toHaveBeenCalledTimes(1); expect(worker.aim.goal.held).toBe(1);
    point(stage, 'pointerup', 900, 500);

    settings.item = false;   // beside it, what is there is there
    expect(press()).toBe(false); expect(clicked).toHaveBeenCalledTimes(2); expect(worker.aim.goal.held).toBe(0);
    link.remove();
  });

  test('from close, what it covers past its stage does not answer the pointer resting on it, and does again once it is put back', async () => {
    const { stage } = await drawn(), link = document.body.appendChild(document.createElement('a')), under = () => document.body.classList.contains('s3-under');
    const rest = (x, y) => link.dispatchEvent(Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y }), { pointerType: 'mouse' }));
    settings.item = true; rest(900, 500); await settle(60); expect(under()).toBe(false);   // at its own size it covers nothing
    point(stage, 'dblclick', 256, 192);
    rest(900, 500); await settle(60); expect(under()).toBe(true);
    settings.item = false; rest(950, 520); await settle(60); expect(under()).toBe(false);   // beside it
    settings.item = true; rest(900, 500); await settle(60); expect(under()).toBe(true);
    point(stage, 'dblclick', 256, 192); expect(under()).toBe(false);   // put back
    link.remove();
  });

  test('a pinch past the stage that puts it back does not go on to shrink the page, and then the page is left alone', async () => {
    const { stage, worker } = await drawn(), aside = document.body.appendChild(document.createElement('p')), out = { ctrlKey: true, deltaY: 100, clientX: 900, clientY: 500 };
    settings.item = true; point(stage, 'dblclick', 256, 192);
    expect(wheel(aside, out)).toBe(true); expect(last(worker).z).toBe(1);
    expect(wheel(aside, out)).toBe(true);
    await settle(450);
    expect(wheel(aside, out)).toBe(false); aside.remove();
  });

  test('taken down while close, it leaves the page alone', async () => {
    const { stage, view } = await drawn(), aside = document.body.appendChild(document.createElement('p')); settings.item = true;
    point(stage, 'dblclick', 256, 192); view.end();
    expect(stage.className).toBe('card-image-frame'); expect(wheel(aside, { ctrlKey: true, deltaY: 20 })).toBe(false); aside.remove();
  });
});

describe('the inventory', () => {
  function grid() {
    document.body.innerHTML = '<div id="grid"><inventory-item></inventory-item><inventory-item></inventory-item></div>';
    const g = document.getElementById('grid');
    [...g.children].forEach((c, i) => { c.details = { ...INFO, paintindex: 44 + i, image: PICTURE }; });
    return g;
  }

  test('has the code and the scene ready, and a card\'s files once the pointer has rested on it', async () => {
    const g = grid(); window.steamImageAt = (url) => url + '/512x384';
    skin3d.browse(g); await settle(10);
    expect(paths()).toEqual(['skin3d-worker.js?v=9', 'r/scene.bin?v=1']);
    point(g.children[0], 'pointerover'); await settle(40);
    expect(paths().slice(2)).toEqual(['r/i/7_44.json']);
    await settle(80);
    expect(paths().slice(3)).toEqual(['r/w/7.hd.2.bin', 'r/k/44.3.bin']);
    expect(workers).toHaveLength(0);
    point(g.children[0], 'pointerdown'); await settle(10);
    expect(workers).toHaveLength(1);
  });

  test('asks for no card\'s files as the pointer runs over it', async () => {
    const g = grid(); skin3d.browse(g); await settle(10);
    point(g.children[0], 'pointerover'); point(g.children[1], 'pointerover'); point(g, 'pointerleave'); await settle(200);
    expect(paths().filter((p) => /^r\/[wk]\//.test(p))).toEqual([]);
  });

  test('the press that opens a card lets its files go on coming; another card stops them', async () => {
    const g = grid(); skin3d.browse(g); await settle(10);
    point(g.children[0], 'pointerover'); await settle(120);
    point(g.children[0], 'pointerdown'); await settle(10);
    expect(stopped).toEqual([]);
    expect(paths().filter((p) => p === 'r/k/44.3.bin')).toHaveLength(1);
    global.fetch.mockImplementationOnce(async (url) => { asked.push(url); return { ok: true, status: 200, json: async () => ({ ...LIST, k: 'k/45.7.bin' }) }; });
    point(g.children[1], 'pointerover'); await settle(120);
    expect(stopped).toEqual(['r/w/7.hd.2.bin', 'r/k/44.3.bin']);
  });

  test('asks for nothing on a slow connection', async () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { effectiveType: '3g' } });
    const g = grid(); skin3d.browse(g); point(g.children[0], 'pointerover'); await settle(200);
    expect(asked).toEqual([]);
  });
});

describe('what it is looked at in', () => {
  /* An item in the hands of an agent, the pull-out over. */
  async function inHands(info) {
    const v = await drawn(info), grip = v.stage.querySelector('.s3-hand');
    grip.click(); await settle();
    v.hear({ t: 'hands', ok: true }); await settle(200); v.hear({ t: 'hold', on: 1 });
    return { ...v, grip };
  }

  test('the hand button fetches the hands first, and only then takes the item out of sight', async () => {
    const { stage, worker, hear } = await drawn(), grip = stage.querySelector('.s3-hand');
    grip.click(); await settle();
    expect(worker.of('hands')).toEqual([expect.objectContaining({ agent: 't', hold: 't', gloves: null, index: 'index.9.json' })]);
    expect(grip.dataset.busy).toBe('1');
    expect(stage.classList.contains('away')).toBe(false);
    hear({ t: 'hands', ok: true });
    expect(grip.dataset.busy).toBeUndefined();
    expect(stage.classList.contains('away')).toBe(true);
    expect(worker.of('hold')).toHaveLength(0);
    await settle(200);
    expect(worker.of('hold')).toEqual([{ t: 'hold', on: true, draw: true }]);
    hear({ t: 'hold', on: 1 });
    expect(stage.className).toContain('fp');
    expect(stage.classList.contains('away')).toBe(false);
    expect(grip.getAttribute('aria-pressed')).toBe('true');
  });

  test('says once that the hand and the light were asked for, and not when they are put away', async () => {
    const { stage } = await drawn(), [grip, gear] = ['.s3-hand', '[aria-label^="Light"]'].map((name) => stage.querySelector(name));
    expect(said()).toEqual(['3d.drawn']);
    for (let i = 0; i < 4; i++) { gear.click(); await settle(); }
    expect(said()).toEqual(['3d.drawn', '3d.light']);
    grip.click(); await settle(); grip.click(); await settle();
    expect(said()).toEqual(['3d.drawn', '3d.light', '3d.hand']);
  });

  test('hands that will not come leave the plain in-hand pose', async () => {
    const { stage, worker, hear } = await drawn(), grip = stage.querySelector('.s3-hand');
    grip.click(); await settle();
    hear({ t: 'hands', ok: false });
    expect(worker.of('hold')).toHaveLength(0);
    expect(worker.aim).toMatchObject({ goal: { hand: 1 } });
    expect(stage.classList.contains('fp')).toBe(false);
  });

  test('in the hands a drag looks about, F inspects and Escape goes back', async () => {
    const { stage, worker, hear } = await inHands(), turns = worker.of('aim').length;
    point(stage, 'pointerenter', 280, 210);
    point(stage, 'pointerdown', 280, 210); point(stage, 'pointermove', 180, 210); point(stage, 'pointerup', 180, 210);
    expect(worker.of('face')[0]).toMatchObject({ held: true });
    expect(worker.of('face')[0].heading).toBeGreaterThan(0.5);   // pulled to the left: what was to the right comes into view
    expect(worker.of('face').at(-1)).toMatchObject({ held: false });
    expect(worker.of('aim').slice(turns).every((m) => !m.goal.yaw && !m.goal.held)).toBe(true);
    const press = (key) => stage.querySelector('.s3-hand').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    press('f');
    expect(worker.of('act')).toEqual([{ t: 'act', kind: 'inspect' }]);
    stage.querySelector('[aria-label=Draw]').click();
    expect(worker.of('act').at(-1)).toEqual({ t: 'act', kind: 'draw' });
    stage.querySelector('.s3-seat').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle(200);
    expect(worker.of('hold').at(-1)).toMatchObject({ on: false });
    hear({ t: 'hold', on: 0 });
    expect(stage.classList.contains('fp')).toBe(false);
    expect(stage.querySelector('[aria-label=Inspect]').hidden).toBe(true);
  });

  test('a finger going up or down there scrolls the page, until the view fills the window; and it never looks past what lies behind', async () => {
    const { stage, worker } = await inHands();
    HTMLElement.prototype.showPopover = HTMLElement.prototype.hidePopover = () => {}; window.scrollTo = () => {};
    const touch = (type) => { const e = new Event(type, { bubbles: true, cancelable: true }); e.touches = [{ clientX: 280, clientY: 210 }]; stage.dispatchEvent(e); return e.defaultPrevented; };
    touch('touchstart');
    expect(touch('touchmove')).toBe(false);
    point(stage, 'pointerdown', 280, 210); point(stage, 'pointermove', 280, 190); point(stage, 'pointercancel', 280, 190);
    expect(worker.of('face').at(-1)).toMatchObject({ pitch: 0, held: false });   // what it had turned by then is taken back
    stage.querySelector('[aria-label="Fill the window"]').click();
    expect(stage.classList.contains('wide')).toBe(true);
    touch('touchstart');
    expect(touch('touchmove')).toBe(true);
    point(stage, 'pointerdown', 280, 210); point(stage, 'pointermove', 280, 900); point(stage, 'pointerup', 280, 900);
    expect(worker.of('face').at(-1).pitch).toBeCloseTo(0.37);
    const press = () => stage.querySelector('.s3-seat').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    press();                                                      // one step at a time: the window, then the hands
    expect(stage.classList.contains('wide')).toBe(false);
    expect(stage.classList.contains('fp')).toBe(true);
    delete HTMLElement.prototype.showPopover; delete HTMLElement.prototype.hidePopover;
  });

  test('with no motion asked for, it is there at once and nothing is pulled out', async () => {
    settings['(prefers-reduced-motion: reduce)'] = true;
    const { stage, worker, hear } = await drawn();
    stage.querySelector('.s3-hand').click(); await settle(); hear({ t: 'hands', ok: true });
    expect(worker.of('hold')).toEqual([{ t: 'hold', on: true, draw: false }]);
  });

  test('hands off the screen are not drawn', async () => {
    const { worker } = await inHands();
    seen([{ isIntersecting: false }]);
    expect(worker.of('seen').at(-1)).toEqual({ t: 'seen', on: false });
  });

  test('an item is drawn on after the one before it was left out of sight, and one that is itself out of sight is not', async () => {
    const first = await drawn();
    seen([{ isIntersecting: false }]); first.view.end();
    const { worker } = await opened();
    expect(worker.of('seen').at(-1)).toEqual({ t: 'seen', on: false });   // of the first; the worker takes the next `open` for an item in sight
    seen([{ isIntersecting: true }, { isIntersecting: false }]);          // the last of several is how things are
    worker.onmessage({ data: { id: worker.of('open').at(-1).id, t: 'ready', hold: 1, ms: {} } });
    worker.onmessage({ data: { id: worker.of('open').at(-1).id, t: 'frame', layer: 0, pad: [0, 0, 0, 0], bmp: { width: 1024, height: 768 } } });
    expect(worker.of('seen').slice(-1)).toEqual([{ t: 'seen', on: false }]);
    expect(worker.said.findLastIndex((m) => m.t === 'seen')).toBeGreaterThan(worker.said.findLastIndex((m) => m.t === 'open'));
  });

  test('the map last chosen lights the next item, once its light is in and with what lies behind it', async () => {
    localStorage.setItem('skin3d', '{"place":"de_dust2"}');
    jest.resetModules(); skin3d = require('../wwwroot/skin3d.js');
    let behind; jest.spyOn(window, 'Image').mockImplementation(function () { return (behind = document.createElement('img')); });
    const { stage, worker, hear } = await drawn();
    expect(paths()).toEqual(expect.arrayContaining(['set.json', 'm/dust2.7.bin'].map((f) => expect.stringContaining(f))));
    expect(worker.of('place')).toEqual([expect.objectContaining({ map: 'de_dust2', url: 'm/dust2.7.bin' })]);
    expect(stage.querySelector('.s3-back')).toBeNull();
    hear({ t: 'place', map: 'de_dust2' });
    expect(worker.aim.goal.show).toBe(1);
    expect(stage.querySelector('.s3-back').className).not.toContain('on');   // half a picture is not shown
    behind.dispatchEvent(new Event('load'));
    expect(stage.querySelector('.s3-back').className).toContain('on');
  });

  test('its files are asked for as the last of the item\'s come in, not after it is drawn', async () => {
    localStorage.setItem('skin3d', '{"place":"de_dust2"}');
    jest.resetModules(); skin3d = require('../wwwroot/skin3d.js');
    const { hear } = await opened();
    expect(paths().filter((f) => /set\.json|dust2/.test(f))).toEqual([]);
    hear({ t: 'stage', s: 'files' }); await settle();
    expect(paths().filter((f) => /set\.json|dust2/.test(f)).map((f) => f.split('/').pop())).toEqual(['set.json', 'dust2.7.bin']);
  });

  /* Opens the panel, and gives what a choice in it does. */
  async function choosing(stage) { stage.querySelector('.s3-chip[aria-label^=Light]').click(); await settle(); return panel.of.pick; }

  test('what is chosen is kept onto what another tab has kept since, and whatever else was there is no trouble', async () => {
    const { stage } = await drawn(), pick = await choosing(stage);
    localStorage.setItem('skin3d', '{"agent":"4726"}');
    pick('place', 'de_dust2');
    expect(JSON.parse(localStorage.getItem('skin3d'))).toEqual({ agent: '4726', place: 'de_dust2' });
    for (const junk of ['5', '"x"', '[1]', 'null', '{']) {
      localStorage.setItem('skin3d', junk);
      pick('place', 'de_dust2');
      expect(JSON.parse(localStorage.getItem('skin3d')).place).toBe('de_dust2');
    }
  });

  test('gloves kept from before that are no longer to be had are none', async () => {
    localStorage.setItem('skin3d', '{"gloves":"1_2"}');
    jest.resetModules(); skin3d = require('../wwwroot/skin3d.js');
    const { stage, worker } = await drawn();
    stage.querySelector('.s3-hand').click(); await settle();
    expect(worker.of('hands')).toEqual([expect.objectContaining({ gloves: null })]);
  });

  test('whoever runs along a row has the hands changed once, for the last of it', async () => {
    const { stage, worker, hear } = await inHands(), pick = await choosing(stage);
    pick('gloves', '5030_10037'); pick('agent', '4726');
    expect(panel.busy).toHaveBeenLastCalledWith(true);
    expect(worker.of('hands')).toHaveLength(1);
    await settle(200);
    expect(worker.of('hands').slice(1)).toEqual([expect.objectContaining({ gloves: expect.objectContaining({ defindex: 5030, paintindex: 10037 }), agent: 4726 })]);
    hear({ t: 'hands', ok: false });
    expect(panel.busy).toHaveBeenLastCalledWith(false);
    expect(panel.mark.mock.calls).toEqual([['gloves', ''], ['agent', '']]);   // what the hands still have
    pick('agent', '4726'); await settle(200);
    expect(worker.of('hands')).toHaveLength(3);                               // and it can be asked for again
  });

  test('says which light was chosen, and not which was there from before', async () => {
    localStorage.setItem('skin3d', JSON.stringify({ place: 'de_dust2' })); jest.resetModules(); skin3d = require('../wwwroot/skin3d.js');
    const { stage } = await drawn();
    stage.querySelector('[aria-label^="Light"]').click(); await settle();
    expect(said().filter((name) => name.startsWith('light.'))).toEqual([]);
    panel.of.pick('shade', true); panel.of.pick('place', 'de_dust2'); panel.of.pick('place', ''); await settle();
    expect(said().filter((name) => name.startsWith('light.'))).toEqual(['light.de_dust2', 'light.icon']);
  });

  test('a map whose light will not come is not said to be in use', async () => {
    const { stage, hear } = await drawn(), pick = await choosing(stage);
    pick('place', 'de_dust2'); await settle();
    hear({ t: 'miss', what: 'place', map: 'de_dust2', err: 'files' });
    expect(panel.mark).toHaveBeenLastCalledWith('place', '');
  });

  test('hands that cannot be asked for leave the button to be pressed again', async () => {
    missing.add('r/set.json');
    const { stage, worker } = await drawn(), grip = stage.querySelector('.s3-hand');
    grip.click(); await settle();
    expect(grip.dataset.busy).toBeUndefined();
    expect(worker.aim).toMatchObject({ goal: { hand: 1 } });
    expect(stage.querySelector('.s3-chip[aria-label^=Light]').hidden).toBe(false);
  });

  test('the keys work after a press on the stage has left the focus nowhere, and not while something is written', async () => {
    const { worker } = await inHands(), press = (from, key) => from.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    const box = document.body.appendChild(document.createElement('input'));
    press(box, 'f'); press(box, 'Escape'); await settle(200);
    expect(worker.of('act')).toHaveLength(0);
    press(document.body, 'f');
    expect(worker.of('act')).toEqual([{ t: 'act', kind: 'inspect' }]);
    press(document.body, 'Escape'); await settle(200);
    expect(worker.of('hold').at(-1)).toMatchObject({ on: false });
  });

  test('Back from a view that fills the window gives the page its scrolling back, where it is', async () => {
    const { stage } = await inHands();
    HTMLElement.prototype.showPopover = HTMLElement.prototype.hidePopover = () => {}; window.scrollTo = jest.fn();
    stage.querySelector('[aria-label="Fill the window"]').click();
    expect(document.documentElement.style.overflow).toBe('hidden');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(document.documentElement.style.overflow).toBe('');
    expect(window.scrollTo).not.toHaveBeenCalled();
    delete HTMLElement.prototype.showPopover; delete HTMLElement.prototype.hidePopover;
  });

  test('a pointer on its way to the hand button has what the press will need fetched', async () => {
    const { stage } = await drawn();
    point(stage.querySelector('.s3-hand'), 'pointerenter'); await settle();
    expect(paths().slice(-3).map((f) => f.split('/').pop())).toEqual(expect.arrayContaining(['skin3d-more.js', 'set.json', 'index.9.json']));
  });

  test('the artwork at full size is asked for by whoever looks closer, once, and by nobody else', async () => {
    const { stage, worker, hear } = await drawn();
    expect(paths()).not.toContain('h/44.10.bin');
    stage.dispatchEvent(Object.assign(new MouseEvent('dblclick', { bubbles: true, clientX: 280, clientY: 210 }))); await settle();
    stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -50, bubbles: true, cancelable: true })); await settle();
    expect(worker.of('sharp')).toEqual([{ t: 'sharp', url: 'h/44.10.bin' }]);
    expect(paths().filter((f) => f.endsWith('h/44.10.bin'))).toHaveLength(1);
    hear({ t: 'miss', what: 'sharp', err: 'files' });
    expect(stage.classList.contains('live')).toBe(true);   // an extra that will not come takes nothing away
  });
});
