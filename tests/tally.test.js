/** @jest-environment jsdom */
// What the page tells its server it was used for (wwwroot/tally.js): names off a list, once each.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const SERVER = fs.readFileSync(path.join(root, 'Services/UsageCounts.cs'), 'utf8');
const known = (name) => SERVER.includes(`"${name}"`);

let sent, listeners, referrer, hidden;

// Listeners are kept track of, to be taken off again: the page is one and the same for every test.
function listen(on) {
  const add = on.addEventListener.bind(on);
  jest.spyOn(on, 'addEventListener').mockImplementation((type, f, options) => { listeners.push([on, type, f, options]); add(type, f, options); });
}

beforeEach(() => {
  sent = []; listeners = []; referrer = ''; hidden = false;
  jest.useFakeTimers();
  navigator.sendBeacon = jest.fn((url, body) => sent.push([url, body]));
  Object.defineProperty(document, 'referrer', { configurable: true, get: () => referrer });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  device(false, 1440, 900);
  document.body.innerHTML = '';
  window.__tally = new Set();
  listen(document); listen(window);
});
afterEach(() => {
  for (const [on, type, f, options] of listeners) on.removeEventListener(type, f, options);
  jest.restoreAllMocks(); jest.useRealTimers();
});

function device(coarse, width, height) {
  window.matchMedia = () => ({ matches: coarse });
  Object.defineProperty(window, 'screen', { configurable: true, value: { width, height } });
}
function open() {
  jest.isolateModules(() => require('../wwwroot/tally.js'));
  jest.runAllTimers();
}
const said = () => sent.flatMap(([, body]) => body.split(' '));
function leave() { hidden = true; document.dispatchEvent(new Event('visibilitychange')); hidden = false; }
// What it says of what was done, past the visit itself.
function after(doing) { open(); sent = []; doing(); leave(); return said(); }

describe('the visit', () => {
  test.each([
    ['computer', false, 1440, 900], ['phone', true, 390, 844], ['phone', true, 844, 390], ['tablet', true, 820, 1180],
  ])('is on a %s', (what, coarse, width, height) => {
    device(coarse, width, height);
    open();
    expect(sent).toEqual([['/api/tally', `visit.${what} from.none`]]);
  });

  test.each([
    ['search', 'https://www.google.com/'], ['search', 'https://google.co.uk/'], ['search', 'https://duckduckgo.com/'],
    ['search', 'https://uk.search.yahoo.com/'], ['search', 'https://search.brave.com/'],
    ['search', 'android-app://com.google.android.googlequicksearchbox/'],
    ['reddit', 'https://www.reddit.com/'], ['reddit', 'https://old.reddit.com/r/cs2'], ['reddit', 'android-app://com.reddit.frontpage/'],
    ['steam', 'https://steamcommunity.com/id/anyone'], ['steam', 'https://store.steampowered.com/'],
    ['here', 'https://skinstats.app/'], ['here', 'https://api.skinstats.app/'], ['here', 'http://localhost/'],
    ['other', 'https://docs.google.com/'], ['other', 'https://notreddit.com/'], ['other', 'https://skinstats.app.example/'],
  ])('is from %s, and the address goes nowhere: %s', (what, address) => {
    referrer = address;
    open();
    expect(said()).toContain(`from.${what}`);
    expect(JSON.stringify(sent)).not.toContain(new URL(address).hostname.split('.').at(-2) + '.');
  });

  test('is said once, however often the page is put aside', () => {
    open(); leave(); leave(); window.dispatchEvent(new Event('pagehide'));
    expect(sent).toHaveLength(1);
  });

  test('of a page drawn ahead, and never shown, is not one', () => {
    document.prerendering = true;
    open();
    expect(sent).toEqual([]);
    delete document.prerendering;
    document.dispatchEvent(new Event('prerenderingchange'));
    expect(said()).toContain('visit.computer');
  });
});

describe('what was used', () => {
  const PAGE = `
    <a class="example-item"><span></span></a><a class="recent-row"><span></span></a>
    <input id="search-input"><button data-attr="star"></button><button data-attr="stattrak"></button><button data-attr="souvenir"></button>
    <button data-attr="special"></button><select id="filter-type"></select><select id="filter-wear"></select>
    <div class="float-slider-track"><input type="range"></div><div class="float-range"><input type="number"></div>
    <input type="checkbox" id="show-no-float"><input type="checkbox" id="show-prices"><select id="sort-select"></select>
    <button id="sort-order"></button><button id="clear-filters"></button><div id="rarity-bar"><i data-tier="Covert"></i></div>
    <div id="inventory-grid"><x-card></x-card></div>
    <a class="card-inspect"></a><button class="card-link card-copy"><svg></svg></button><a class="card-link" data-link="steam"></a>`;
  const act = (selector, type) => () => document.querySelector(selector).dispatchEvent(new Event(type, { bubbles: true, composed: true }));

  test.each([
    ['example', '.example-item span', 'click'], ['recent', '.recent-row span', 'click'],
    ['filter_name', '#search-input', 'input'], ['filter_star', '[data-attr=star]', 'click'], ['filter_stattrak', '[data-attr=stattrak]', 'click'],
    ['filter_souvenir', '[data-attr=souvenir]', 'click'], ['filter_special', '[data-attr=special]', 'click'],
    ['filter_type', '#filter-type', 'input'], ['filter_wear', '#filter-wear', 'input'],
    ['filter_float', '.float-slider-track input', 'input'], ['filter_float', '.float-range input', 'input'],
    ['filter_no_float', '#show-no-float', 'input'], ['filter_rarity', '[data-tier]', 'click'],
    ['prices', '#show-prices', 'input'], ['sort', '#sort-select', 'input'], ['sort_order', '#sort-order', 'click'],
    ['open_item', 'x-card', 'click'], ['inspect', '.card-inspect', 'click'], ['copy_link', '.card-copy svg', 'click'], ['steam_link', '[data-link=steam]', 'click'],
  ])('%s, by %s', (name, selector, type) => {
    document.body.innerHTML = PAGE;
    expect(after(() => { act(selector, type)(); act(selector, type)(); })).toEqual([`use.${name}`]);
  });

  test('a link inside a card is that link, and not the card', () => {
    document.body.innerHTML = PAGE;
    const inside = document.querySelector('x-card').attachShadow({ mode: 'open' });
    inside.innerHTML = '<a data-field="inspect-link"><svg></svg></a>';
    expect(after(() => inside.querySelector('svg').dispatchEvent(new Event('click', { bubbles: true, composed: true })))).toEqual(['use.inspect']);
  });

  test('nothing is said of anything else', () => {
    document.body.innerHTML = PAGE;
    expect(after(() => { act('#clear-filters', 'click')(); act('#filter-type', 'click')(); document.body.click(); })).toEqual([]);
  });
});

describe('what the other scripts noted', () => {
  const noted = (...notes) => after(() => notes.forEach((note) => window.__tally.add(note)));

  test('goes as it is, and only once', () => {
    expect(noted('3d.drawn', 'light.de_nuke')).toEqual(['3d.drawn', 'light.de_nuke']);
    sent = [];
    window.__tally.add('3d.drawn'); window.__tally.add('3d.hand'); leave();
    expect(said()).toEqual(['3d.hand']);
  });

  test('before this was here is not lost', () => {
    window.__tally.add('error.promise');
    open();
    expect(said()).toContain('error.promise');
  });

  test.each([[0, '1s'], [999.9, '1s'], [1000, '2s'], [3999, '4s'], [7999, '8s'], [8000, 'longer'], [1e9, 'longer']])('a time of %s ms is %s', (ms, name) => {
    expect(noted(`3d.in ${ms}`)).toEqual([`3d.in_${name}`]);
  });

  test('of several times of a kind, the first', () => {
    expect(noted('3d.in 300', '3d.in 5000', 'profile.in 5000')).toEqual(['3d.in_1s', 'profile.in_8s']);
  });

  test.each([
    ['error.page', 'http://localhost/?q=somebody'], ['error.post', 'http://localhost/post.js?v=0123456789ab'],
    ['error.inventory_item', 'http://localhost/inventory-item.js?v=0123456789ab'], ['error.skin3d_setting', 'http://localhost/skin3d-setting.js?v=1#2'],
  ])('an error is %s', (name, file) => {
    expect(noted(`error ${file}`)).toEqual([name]);
    expect(known(name)).toBe(true);
  });

  test('an error of an extension, or from nowhere, is not ours', () => {
    expect(noted('error chrome-extension://abc/content.js', 'error https://elsewhere.example/post.js', 'error ')).toEqual([]);
  });
});

test('a browser with no way to send it, or a page with nothing kept for it, is left alone', () => {
  delete navigator.sendBeacon; open();
  navigator.sendBeacon = jest.fn(); delete window.__tally; open();
  expect(navigator.sendBeacon).not.toHaveBeenCalled();
});

describe('the server knows', () => {
  const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');

  test('everything that can be said to have been used', () => {
    const names = [...source('wwwroot/tally.js').matchAll(/": "(\w+)",$/gm)].map((m) => `use.${m[1]}`);
    expect(names.length).toBeGreaterThan(15);
    expect(names.filter((name) => !known(name))).toEqual([]);
    expect([...SERVER.matchAll(/"(use\.\w+)"/g)].map((m) => m[1]).filter((name) => !names.includes(name))).toEqual([]);
  });

  test('every light there is to choose', () => {
    const scenes = [...source('docs/prototypes/render/tools/mapscene.py').matchAll(/^ {4}dict\(id='(\w+)'/gm)].map((m) => `light.${m[1]}`);
    expect(scenes.length).toBeGreaterThan(20);
    expect([...SERVER.matchAll(/"(light\.\w+)"/g)].map((m) => m[1]).sort()).toEqual([...scenes, 'light.icon'].sort());
  });

  test('every script of the page, should one fail', () => {
    const scripts = [...source('wwwroot/index.html').matchAll(/(?:<script src|id="skin3d(?:-setting)?" href)="([\w-]+)\.js"/g)].map((m) => `error.${m[1].replace(/-/g, '_')}`);
    expect(scripts.length).toBe(8);
    expect(scripts.filter((name) => !known(name))).toEqual([]);
  });
});
