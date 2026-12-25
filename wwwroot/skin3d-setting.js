/* What an item is looked at in: the map whose light falls on it and, in the first-person view, whose
   hands hold it and in which gloves. skin3d.js asks for this the first time the button for it is
   pressed or pointed at, so that a visitor who never opens it never carries it.

   sheet(at, of) puts the panel after `at` and gives { el, close, mark(what, id), busy(on) }: mark says what is in use after all, busy
   that hands are on their way. of: { lists, chosen, hand, own, base, pick }
     lists    { place, gloves, agent }: [{ title, all: [{ id, name, pic }] }] each, groups in the order shown
     chosen   { place, gloves, agent, shade }: the ids in use, '' for none; shade: the sun is off it
     within   put it in `at` itself, which fills the window
     hand     whether hands can be seen, and so be chosen; bare: the item is what they wear, so gloves are not
     pick     (what, id) as something is chosen; ('shade', true or false) for the sun, where a map has one there
   Each row is one set of radio buttons drawn as pictures: Tab goes from row to row, the arrows along one,
   and what they land on is chosen at once, so the item shows what it would look like. It hangs under the
   stage, on a phone as on a desk, and never over the item. */
const CSS = `
.s3-set{position:absolute;z-index:1;top:calc(100% + 8px);left:0;right:0;display:grid;gap:12px;padding:12px 0;border:1px solid var(--line-2);border-radius:14px;background:var(--surface);box-shadow:0 18px 40px rgb(0 0 0/45%);cursor:default;touch-action:auto;-webkit-user-select:none;user-select:none;transition:opacity .16s,translate .16s}
@starting-style{.s3-set{opacity:0;translate:0 -6px}}
.s3-row{min-width:0;margin:0;padding:0;border:0}
.s3-row legend{display:flex;gap:8px;align-items:baseline;box-sizing:border-box;width:100%;margin:0 0 6px;padding:0 14px;color:var(--text);font-size:12px;font-weight:600;white-space:nowrap}
.s3-row legend span{color:var(--text-3)}
.s3-row legend b{overflow:hidden;font-weight:600;text-overflow:ellipsis}
.s3-row legend b[data-busy]{opacity:.55}
.s3-row legend label{display:flex;gap:6px;align-items:center;margin-left:auto;color:var(--text-2,var(--text-3));cursor:pointer}
.s3-row legend label[hidden]{display:none}
.s3-row legend input{appearance:none;width:26px;height:15px;margin:0;border-radius:9px;background:radial-gradient(circle at 7.5px 50%,var(--text) 5px,#0000 5.5px) var(--hover);cursor:pointer;transition:background-position .15s}
.s3-row legend input:checked{background-color:var(--line-2);background-position:11px 0;background-repeat:no-repeat}
.s3-row legend input:focus-visible{outline:2px solid var(--pop);outline-offset:2px}
.s3-list{display:flex;gap:14px;overflow-x:auto;overscroll-behavior-x:contain;padding:2px 14px 4px;scroll-padding:0 40px;scrollbar-width:none}
.s3-list::-webkit-scrollbar{display:none}
.s3-list>div{display:flex;flex-direction:column;justify-content:flex-end;gap:4px}
.s3-list>div>div{display:flex;gap:6px}
.s3-list em{align-self:start;position:sticky;left:0;color:var(--text-3);font:500 11px/1.3 var(--font);white-space:nowrap}
.s3-list label{flex:none;position:relative;display:grid;place-items:center;width:64px;height:48px;border-radius:8px;background:var(--raised) center/cover;cursor:pointer}
.s3-list label:hover{background-color:var(--hover)}
.s3-list input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.s3-list label::after{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px var(--line);pointer-events:none}
.s3-list label:has(:checked)::after{box-shadow:0 0 0 2px var(--text)}
.s3-list label:has(:focus-visible)::after{box-shadow:0 0 0 2px var(--surface),0 0 0 4px var(--pop)}
.s3-list img{width:100%;height:100%;object-fit:contain;border-radius:inherit}
.s3-list .fill img{object-fit:cover}
.s3-list svg{width:20px;height:20px;color:var(--text-3)}
@media (prefers-reduced-motion:reduce){.s3-set{transition:none}}
@media print{.s3-set{display:none}}`;
const NAME = { place: 'Light', gloves: 'Gloves', agent: 'Agent' };
/* Nothing chosen: the light an icon is drawn by, bare hands' own gloves. */
const NONE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.6 5.6l12.8 12.8M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0z" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
const LAMP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h16M7 20l5-9M17 20l-5-9M12 11V8M8.5 3.5h7l1.5 4.5H7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let styled = false;
const make = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

function row(what, groups, now, pick, shade) {
  const list = make('div', { className: what === 'place' ? 's3-list fill' : 's3-list' }), name = make('b', {}), at = new Map();
  const dark = what === 'place' && make('input', { type: 'checkbox', checked: !!shade }), sun = dark && make('label', {}, 'Shade', dark);
  if (dark) { dark.setAttribute('role', 'switch'); dark.addEventListener('change', () => pick('shade', dark.checked)); }
  /* its pictures as they come near: a browser's own lazy loading asks for all of a row this long */
  const near = new IntersectionObserver(seen => seen.forEach(({ isIntersecting: on, target: t }) => { if (on) { t.src = t._src; near.unobserve(t); } }), { root: list, rootMargin: '0px 140px' });
  const choice = ({ id, name: title, pic, sun: lit }) => {
    const input = make('input', { type: 'radio', name: 's3-' + what, value: id, checked: id === now }), box = make('label', { title }, input);
    input.setAttribute('aria-label', title);
    if (pic) { const im = make('img', { _src: pic, alt: '', decoding: 'async', draggable: false }); near.observe(im); box.append(im); } else box.insertAdjacentHTML('beforeend', what === 'place' ? LAMP : NONE);
    at.set(id, { title, box, lit }); return box;
  };
  list.append(...groups.filter(g => g.all.length).map(g => { const d = make('div', {}); if (g.title) d.append(make('em', { textContent: g.title })); d.append(make('div', {}, ...g.all.map(choice))); return d; }));
  const say = id => { const c = at.get(id) || {}; name.textContent = c.title || ''; if (sun) sun.hidden = !c.lit; };
  list.addEventListener('change', e => { say(e.target.value); e.target.closest('label').scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); pick(what, e.target.value); });
  /* a mouse's wheel goes along the row, for as long as there is more of it that way */
  list.addEventListener('wheel', e => { if (Math.abs(e.deltaX) >= Math.abs(e.deltaY) || e.ctrlKey) return; const x = list.scrollLeft; list.scrollLeft += e.deltaY * (e.deltaMode ? 16 : 1); if (list.scrollLeft !== x) e.preventDefault(); }, { passive: false });
  say(now);
  /* what is in use after all, where what was chosen could not be had */
  const mark = id => { const c = at.get(id || ''); if (c) { c.box.firstChild.checked = true; say(id || ''); } };
  const f = make('fieldset', { className: 's3-row' }, make('legend', {}, make('span', { textContent: NAME[what] }), name, sun || ''), list);
  f._what = what; f._mark = mark; f._name = name; f._show = () => { const c = at.get(now); if (c) list.scrollLeft = c.box.offsetLeft - list.clientWidth / 2 + 32; };
  return f;
}

export function sheet(at, { lists, chosen, hand, bare, pick, within }) {
  if (!styled) { styled = true; document.head.append(make('style', { textContent: CSS })); }
  const rows = ['place'].concat(!hand ? [] : bare ? ['agent'] : ['gloves', 'agent']).map(what => row(what, lists[what], chosen[what] || '', pick, chosen.shade));
  const el = make('div', { className: 's3-set' }, ...rows);
  el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'View settings');
  if (within) at.append(el); else at.after(el); rows.forEach(r => r._show());
  el.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
  return { el, close: () => el.remove(), mark: (what, id) => rows.forEach(r => { if (r._what === what) r._mark(id); }), busy: on => rows.forEach(r => { if (r._what !== 'place') r._name.toggleAttribute('data-busy', on); }) };
}
