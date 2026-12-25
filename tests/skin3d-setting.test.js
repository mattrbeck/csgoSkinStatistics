/** @jest-environment jsdom */
// The panel an item's light, gloves and agent are chosen in (docs/prototypes/render/site/setting.js, as built).
const { sheet } = require('../wwwroot/skin3d-setting.js');

const LISTS = {
  place: [{ title: '', all: [{ id: '', name: 'Studio' }] }, { title: 'Dust II', all: [{ id: 'de_dust2', name: 'Dust II, Bombsite A', pic: '/a.avif', sun: 1 }, { id: 'de_dust2_tunnel', name: 'Dust II, Upper tunnel', pic: '/b.avif', sun: 0 }] }],
  gloves: [{ title: '', all: [{ id: '', name: 'The agent’s own' }] }, { title: 'In this inventory', all: [] }, { title: 'Sport Gloves', all: [{ id: '5030_10037', name: 'Pandora\'s Box', pic: '/g.avif' }] }],
  agent: [{ title: '', all: [{ id: '', name: 'The side’s default' }] }],
};
let near;
let stage;
let picked;
const open = (chosen = {}, more = {}) => sheet(stage, { lists: LISTS, chosen, hand: true, pick: (...what) => picked.push(what), ...more });
const radio = (el, value) => [...el.querySelectorAll('[type=radio]')].find((x) => x.value === value);

beforeEach(() => {
  document.body.innerHTML = '<div class="item-card"><div id="stage"></div></div>';
  stage = document.getElementById('stage'); picked = [];
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = () => ({ matches: false });
  global.IntersectionObserver = class { constructor(on) { near = (...targets) => on(targets.map((target) => ({ target, isIntersecting: true }))); } observe() {} unobserve() {} };
});

test('each row is one set of radio buttons, named, with what is in use checked and said', () => {
  const { el } = open({ place: 'de_dust2' });
  expect([...el.querySelectorAll('fieldset')].map((f) => new Set([...f.querySelectorAll('[type=radio]')].map((r) => r.name)).size)).toEqual([1, 1, 1]);
  expect([...el.querySelectorAll('[type=radio]:checked')].map((r) => r.getAttribute('aria-label'))).toEqual(['Dust II, Bombsite A', 'The agent’s own', 'The side’s default']);
  expect(el.querySelector('legend b').textContent).toBe('Dust II, Bombsite A');
  expect(el.textContent).not.toContain('In this inventory');   // nothing of it is
});

test('gloves and agents are offered only where hands can be seen', () => {
  expect(open({}, { hand: false }).el.querySelectorAll('fieldset')).toHaveLength(1);
});

test('a choice is told at once, and the sun can be switched off only where there is one', () => {
  const { el } = open(), sun = el.querySelector('[role=switch]');
  expect(sun.parentElement.hidden).toBe(true);
  radio(el, 'de_dust2').click();
  expect(sun.parentElement.hidden).toBe(false);
  sun.click();
  radio(el, 'de_dust2_tunnel').click();
  expect(sun.parentElement.hidden).toBe(true);
  radio(el, '5030_10037').click();
  expect(picked).toEqual([['place', 'de_dust2'], ['shade', true], ['place', 'de_dust2_tunnel'], ['gloves', '5030_10037']]);
});

test('a picture is fetched when it comes near, and not before', () => {
  const { el } = open(), pics = [...el.querySelectorAll('img')];
  expect(pics.map((i) => i.getAttribute('src'))).toEqual([null, null, null]);
  near(pics[1]);
  expect(pics.map((i) => i.getAttribute('src'))).toEqual([null, '/b.avif', null]);
});

test('it hangs under the stage, or lies in it while that fills the window; and goes when closed', () => {
  const under = open();
  expect(stage.nextElementSibling).toBe(under.el);
  under.close();
  expect(stage.nextElementSibling).toBeNull();
  expect(open({}, { within: true }).el.parentElement).toBe(stage);
});

test('gloves themselves are looked at on an agent\u2019s hands, and no others are offered', () => {
  const rows = [...open({}, { bare: true }).el.querySelectorAll('[type=radio]')].map((r) => r.name);
  expect(new Set(rows)).toEqual(new Set(['s3-place', 's3-agent']));
});

test('what could not be had is not left looking chosen', () => {
  const p = open({ place: 'de_dust2' });
  radio(p.el, 'de_dust2_tunnel').click();
  p.mark('place', 'de_dust2');
  expect(radio(p.el, 'de_dust2').checked).toBe(true);
  expect(p.el.querySelector('legend b').textContent).toBe('Dust II, Bombsite A');
  expect(picked).toEqual([['place', 'de_dust2_tunnel']]);   // putting it right is not a choice
  p.busy(true);
  expect([...p.el.querySelectorAll('[data-busy]')]).toHaveLength(2);
  p.busy(false);
  expect(p.el.querySelector('[data-busy]')).toBeNull();
});
