/**
 * Tests for inventory-item.js - the <inventory-item> custom element that renders every card
 * in the inventory grid.
 *
 * Three things make this file unusual to set up, and all three are handled in the harness below:
 *
 *  1. It is a custom element with (until now) no exports. Requiring the module runs
 *     customElements.define, so the tests build cards the same way inventory.js does:
 *     document.createElement('inventory-item').
 *
 *  2. It renders by cloning <template id="inventory-item-template">, which lives in index.html.
 *     Rather than keep a second copy of that markup here (which would silently drift), the
 *     template is read out of wwwroot/index.html and installed into the document.
 *
 *  3. It reads globals that a *different* <script> defines (inventory.js and decals.js) - the
 *     ones carrying the `read by inventory-item.js (a separate <script>)` eslint comments.
 *     Under jest every file is its own CommonJS module, so nothing is shared implicitly; the
 *     harness puts them on `global` explicitly. Where the real function is exported it is used
 *     as-is; where it is not, the stub is a jest.fn so the call itself can be asserted.
 */

const fs = require('fs');
const path = require('path');

const decals = require('../wwwroot/decals.js');
const { buildSpecialChip } = require('../wwwroot/special-chip.js');
const inventory = require('../wwwroot/inventory.js');

// --- cross-script globals -------------------------------------------------------------------
// Real implementations, so a regression in the shared helpers fails here too.
global.rarityColorOf = decals.rarityColorOf;
global.buildStickerChips = decals.buildStickerChips;
global.buildDecalTotal = decals.buildDecalTotal;
global.setSteamImage = decals.setSteamImage;
global.STEAM_IMAGE_HOST = decals.STEAM_IMAGE_HOST;
global.buildSpecialChip = buildSpecialChip;
global.uint32ToFloat32 = inventory.uint32ToFloat32;
global.getWearFromFloat = inventory.getWearFromFloat;
global.getRarityFromNumber = inventory.getRarityFromNumber;

// Not exported by their own modules, so these are stubs.
// formatPriceCents lives in inventory.js and is not on its export list; a sentinel return keeps
// this test about what inventory-item.js contributes (the "~" prefix, the .has-price gate)
// without duplicating - and silently drifting from - inventory.js's formatting.
global.formatPriceCents = jest.fn(cents => `FMT:${cents}`);
// describePriceBasis also lives in inventory.js and is also unexported. Same sentinel treatment:
// the wording of the hover text is inventory.js's business, and duplicating it here would only
// give it somewhere else to drift. What this file owns is that the card asks for the text and
// hangs it on the tag.
global.describePriceBasis = jest.fn(price => `BASIS:${price.basis}`);
global.WEAR_ABBREVIATIONS = {
  'Factory New': 'FN',
  'Minimal Wear': 'MW',
  'Field-Tested': 'FT',
  'Well-Worn': 'WW',
  'Battle-Scarred': 'BS'
};
// Behavioural wiring rather than rendering; asserted by call, not by effect.
global.enableTooltip = jest.fn();
global.enableLongPressCopy = jest.fn();
// The real one: what the card owns is that a price's explanation can be opened by a tap.
global.setTip = require('../wwwroot/decals.js').setTip;

// Mutable page state owned by inventory.js. Bare reads of an undeclared identifier throw, so
// these must exist (as null) even when a test does not care about them.
global.floatRanges = null;
global.currentOwnerSteamId = null;

// Requiring registers <inventory-item>; must come after the globals above only for tidiness -
// nothing outside the class body reads them.
require('../wwwroot/inventory-item.js');

// --- the real template, lifted out of index.html --------------------------------------------
const INDEX_HTML = fs.readFileSync(
  path.join(__dirname, '..', 'wwwroot', 'index.html'), 'utf8');
const TEMPLATE_HTML = (
  INDEX_HTML.match(/<template id="inventory-item-template">[\s\S]*?<\/template>/) || [])[0];

// A float with plenty of precision: uint32 1047540363 -> 0.2345678061246872 (Field-Tested).
const PAINTWEAR_FT = 1047540363;
const FLOAT_FT = '0.2345678061246872';

// The hex (certificate) form, so it carries no S...A... ids for the Steam deep link to fall back on.
const INSPECT_LINK = 'steam://run/730//+csgo_econ_action_preview 00AB12';

/**
 * Build a card the way inventory.js's createItemElement does, and connect it.
 *
 * Every card gets an inspect link unless the test says otherwise, because that is what the server
 * sends for anything that can be analysed; an item without one is a different kind of card (see
 * "items Steam gives no inspect link" below) and has to be asked for with `inspect_link: null`.
 */
function makeCard(item = {}, index = 0) {
  const el = document.createElement('inventory-item');
  el.setItemData({ inspect_link: INSPECT_LINK, ...item }, index);
  document.body.appendChild(el);
  return el;
}

/** Shorthand for the template's data-field hooks inside the shadow root. */
function field(el, name) {
  return el.shadowRoot.querySelector(`[data-field="${name}"]`);
}

beforeEach(() => {
  document.body.innerHTML = TEMPLATE_HTML;
  global.floatRanges = null;
  global.currentOwnerSteamId = null;
});

describe('test harness', () => {
  test('the card template was found in index.html', () => {
    // If index.html moves or renames the template, every test below would fail obscurely.
    expect(TEMPLATE_HTML).toBeDefined();
    expect(TEMPLATE_HTML).toContain('data-field="name"');
  });
});

describe('basic render', () => {
  test('clones the template into a shadow root and shows the Steam name', () => {
    const el = makeCard({ name: 'AK-47 | Redline', rarity: 'Classified' });
    expect(el.shadowRoot).not.toBeNull();
    expect(field(el, 'name').textContent).toBe('AK-47 | Redline');
    expect(field(el, 'image')).not.toBeNull();
  });

  test('the shadow DOM is built once, so re-connecting a card does not duplicate it', () => {
    // Filter/sort moves detach and re-attach the same element; connectedCallback guards on this.
    const el = makeCard({ name: 'AWP | Asiimov' });
    const first = el.shadowRoot.childElementCount;
    el.remove();
    document.body.appendChild(el);
    expect(el.shadowRoot.childElementCount).toBe(first);
    expect(el.shadowRoot.querySelectorAll('[data-field="name"]')).toHaveLength(1);
  });

  test('data set after connection updates the card immediately', () => {
    const el = document.createElement('inventory-item');
    document.body.appendChild(el);
    el.setItemData({ name: 'Glock-18 | Fade' }, 3);
    expect(field(el, 'name').textContent).toBe('Glock-18 | Fade');
    expect(el.itemIndex).toBe(3);
  });

  test('falls back to market_name, then to "Unknown Item"', () => {
    expect(field(makeCard({ market_name: 'Souvenir AWP | Dragon Lore' }), 'name').textContent)
      .toBe('Souvenir AWP | Dragon Lore');
    expect(field(makeCard({}), 'name').textContent).toBe('Unknown Item');
  });

  test('a knife is named without the star Steam puts before it', () => {
    const el = makeCard({ name: '★ Karambit | Doppler', type: '★ Knife' });
    expect(field(el, 'name').textContent).toBe('Karambit | Doppler');
    // Nor is one drawn back on by the stylesheet, which is what the name used to be marked for.
    expect(field(el, 'name').className).toBe('item-name');
  });

  test('marks souvenir items from the Steam quality', () => {
    const el = makeCard({ name: 'AWP | Dragon Lore', quality: 'Souvenir' });
    expect(field(el, 'name').classList.contains('souvenir')).toBe(true);
  });

  test('marks the card as loading until analysis lands', () => {
    expect(makeCard({ name: 'P90 | Asiimov' }).classList.contains('loading')).toBe(true);
  });
});

describe('XSS safety', () => {
  // The file carries a deliberate "Built as DOM nodes, never innerHTML: the Steam name is
  // remote data" comment. Steam display names are attacker-influenceable (name tags, and
  // market_hash_name for community items), so they must reach the DOM as text.
  const HOSTILE = '<img src=x onerror="alert(1)"> AK-47 <script>alert(2)</script>';

  test('the item name is written as text, never parsed as HTML', () => {
    const el = makeCard({ name: HOSTILE });
    const name = field(el, 'name');
    expect(name.textContent).toBe(HOSTILE);
    expect(name.querySelector('img')).toBeNull();
    expect(name.querySelector('script')).toBeNull();
    expect(name.childElementCount).toBe(0);
    expect(name.innerHTML).toContain('&lt;img');
  });

  test('a hostile market_name is escaped too', () => {
    const name = field(makeCard({ market_name: HOSTILE }), 'name');
    expect(name.textContent).toBe(HOSTILE);
    expect(name.childElementCount).toBe(0);
  });

  test('the detailed rename keeps weapon and skin as text', () => {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({
      weapon: '<b>AK-47</b>',
      skin: '<img src=x onerror=alert(1)>',
      paintindex: 44,
      paintwear: PAINTWEAR_FT
    }, null);
    const name = field(el, 'name');
    expect(name.textContent).toBe('<b>AK-47</b> | <img src=x onerror=alert(1)>');
    expect(name.querySelector('b')).toBeNull();
    expect(name.querySelector('img')).toBeNull();
  });

  test('the skinless name path also falls back to text, not markup', () => {
    // paintindex 0 -> no skin -> the card keeps Steam's own name for the item.
    const el = makeCard({ name: HOSTILE });
    el.updateWithDetails({ weapon: 'Music Kit', skin: 'x', paintindex: 0 }, null);
    const name = field(el, 'name');
    expect(name.textContent).toBe(HOSTILE);
    expect(name.childElementCount).toBe(0);
  });

  test('the float only ever carries a number, even for junk input', () => {
    // The value is not remote text: it is uint32ToFloat32's numeric output, written as text
    // into two spans, and a non-numeric paintwear degrades to 0.
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex: 44,
      paintwear: '<img src=x onerror=alert(1)>'
    }, null);
    const float = field(el, 'float');
    expect(float.querySelector('img')).toBeNull();
    expect(float.textContent).toBe('0');
    expect(float.querySelectorAll('span')).toHaveLength(2);
  });

  test('the pattern seed is written as text', () => {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex: 44,
      paintwear: PAINTWEAR_FT, paintseed: '<b>661</b>'
    }, null);
    expect(field(el, 'pattern').textContent).toBe('<b>661</b>');
    expect(field(el, 'pattern').childElementCount).toBe(0);
  });
});

describe('the name, and the card as a link to its item', () => {
  const OWNED = 'steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20S76561198000000000A123D456';

  afterEach(() => { delete window.__submitSearch; });

  test('a skin is drawn as a weapon and a finish, and still reads "Weapon | Skin"', () => {
    const name = field(makeCard({ name: 'AK-47 | Redline' }), 'name');
    expect(name.querySelector('.wpn').textContent).toBe('AK-47');
    expect(name.querySelector('.sep').textContent).toBe(' | ');
    expect(name.querySelector('.fin').textContent).toBe('Redline');
    expect(name.textContent).toBe('AK-47 | Redline');
  });

  describe('the finish is kept in one piece where the name has room for that', () => {
    const InventoryItem = customElements.get('inventory-item');
    const give = (node, sizes) => {
      for (const [name, value] of Object.entries(sizes)) Object.defineProperty(node, name, { value, configurable: true });
    };
    let observer;
    beforeEach(() => {
      global.ResizeObserver = class {
        constructor(callback) { this.callback = callback; this.observe = jest.fn(); this.unobserve = jest.fn(); observer = this; }
      };
      InventoryItem._observer = null;
    });
    afterEach(() => {
      delete global.ResizeObserver;
      InventoryItem._observer = null;
    });
    // A name 120px wide and two lines tall, with a finish of the width given.
    function named(finishWidth, nameHeight = 33) {
      const el = makeCard({ name: 'MP9 | Starlight Protector' });
      const name = field(el, 'name');
      const finish = name.querySelector('.fin');
      give(name, { clientWidth: 120, clientHeight: 33, scrollHeight: nameHeight });
      give(finish, { clientWidth: Math.min(finishWidth, 120), scrollWidth: finishWidth });
      return { el, name, finish };
    }

    test('a name is measured when it is built, and again when it is rebuilt', () => {
      const { el, name } = named(100);
      expect(observer.observe).toHaveBeenCalledWith(name);
      observer.observe.mockClear();
      observer.unobserve.mockClear();
      el.updateWithDetails({ weapon: 'MP9', skin: 'Starlight Protector', paintindex: 1, paintwear: PAINTWEAR_FT }, null);
      // Its box may be no different for the new name: it is watched anew, which measures it.
      expect(observer.unobserve).toHaveBeenCalledWith(name);
      expect(observer.observe).toHaveBeenCalledWith(name);
    });

    test('a finish that fits on a line stays whole; one that does not runs on', () => {
      const fits = named(100);
      const tooLong = named(131);
      observer.callback([{ target: fits.name }, { target: tooLong.name }]);
      expect(fits.finish.classList.contains('wrap')).toBe(false);
      expect(tooLong.finish.classList.contains('wrap')).toBe(true);

      // The card widens: it is read in one piece again, and now fits.
      give(tooLong.name, { clientWidth: 140 });
      give(tooLong.finish, { clientWidth: 131 });
      observer.callback([{ target: tooLong.name }]);
      expect(tooLong.finish.classList.contains('wrap')).toBe(false);
    });

    test('a finish that would be pushed out of sight whole runs on', () => {
      // A weapon that takes two lines itself: the finish, whole, would be on a third.
      const { name, finish } = named(100, 49);
      observer.callback([{ target: name }]);
      expect(finish.classList.contains('wrap')).toBe(true);
    });

    test('a name with no finish, or not laid out, is left as it is', () => {
      const plain = makeCard({ name: 'Kilowatt Case' });
      expect(plain.measureName()).toBeNull();
      const hidden = makeCard({ name: 'AK-47 | Redline' });
      expect(hidden.measureName()).toBeNull();
      expect(() => observer.callback([{ target: field(plain, 'name') }, { target: field(hidden, 'name') }])).not.toThrow();
      expect(field(hidden, 'name').querySelector('.fin').classList.contains('wrap')).toBe(false);
    });
  });

  test('a name with no bar is left whole', () => {
    const name = field(makeCard({ name: 'Kilowatt Case' }), 'name');
    expect(name.querySelector('.wpn')).toBeNull();
    expect(name.textContent).toBe('Kilowatt Case');
  });

  test('the name links to the item\'s own page, by what its inspect link names', () => {
    const name = field(makeCard({ name: 'AK-47 | Redline', inspect_link: OWNED }), 'name');
    expect(name.getAttribute('href')).toBe('?q=S76561198000000000A123D456');
  });

  test('a plain click opens the item in place; a modified one is left to the browser', () => {
    window.__submitSearch = jest.fn();
    const card = makeCard({ name: 'AK-47 | Redline', inspect_link: OWNED });
    const name = field(card, 'name');

    const plain = new MouseEvent('click', { bubbles: true, cancelable: true });
    name.dispatchEvent(plain);
    // ...saying which card it was opened from: the item's page leads back to this inventory, and
    // the keyboard's place comes back to this card.
    expect(window.__submitSearch).toHaveBeenCalledWith('S76561198000000000A123D456', false, card);
    expect(plain.defaultPrevented).toBe(true);

    const newTab = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    name.dispatchEvent(newTab);
    expect(window.__submitSearch).toHaveBeenCalledTimes(1);
    expect(newTab.defaultPrevented).toBe(false);
  });

  test('an item with nothing to look up is not a link', () => {
    const name = field(makeCard({ name: 'Kilowatt Case', inspect_link: '' }), 'name');
    expect(name.hasAttribute('href')).toBe(false);
  });
});

describe('rarity', () => {
  test('shows the rarity and hands its colour to the card, which lights the stage with it', () => {
    const el = makeCard({ name: 'AK-47 | Redline', rarity: 'Classified' });
    const rarity = field(el, 'rarity');
    expect(rarity.textContent).toBe('Classified');
    expect(rarity.style.color).toBe('rgb(211, 44, 230)'); // #D32CE6
    expect(el.style.getPropertyValue('--rc')).toBe('#D32CE6');
  });

  test('"Unknown" renders as no rarity at all', () => {
    const el = makeCard({ name: 'Sticker', rarity: 'Unknown' });
    expect(field(el, 'rarity').textContent).toBe('');
  });

  test('getRarityColor falls back to the default grey', () => {
    expect(makeCard({}).getRarityColor('Nonexistent')).toBe('#B0C3D9');
  });

  test('the numeric GC rarity is only used when Steam gave us nothing', () => {
    const el = makeCard({ name: 'X' }); // no Steam rarity
    el.updateWithDetails({ weapon: 'AK-47', skin: 'Redline', paintindex: 44, rarity: 6 }, null);
    expect(field(el, 'rarity').textContent).toBe('Covert');
  });

  test('Steam rarity wins over the numeric GC ladder', () => {
    // getRarityFromNumber is a weapon-only ladder and mislabels medals/stickers/agents.
    const el = makeCard({ name: 'Sticker', rarity: 'High Grade' });
    el.updateWithDetails({ weapon: 'Sticker', skin: 'x', paintindex: 0, rarity: 6 }, null);
    expect(field(el, 'rarity').textContent).toBe('High Grade');
  });
});

describe('wear pill', () => {
  test.each([
    ['Factory New', 'FN'],
    ['Minimal Wear', 'MW'],
    ['Field-Tested', 'FT'],
    ['Well-Worn', 'WW'],
    ['Battle-Scarred', 'BS']
  ])('%s renders the %s pill', (wear, abbr) => {
    const pill = field(makeCard({ name: 'X', wear }), 'wear-pill');
    expect(pill.textContent).toBe(abbr);
    expect(pill.className).toBe(`wear-pill ${abbr.toLowerCase()}`);
    expect(pill.title).toBe(wear);
    expect(pill.hidden).toBe(false);
  });

  test('an unrecognised or absent wear hides the pill', () => {
    expect(field(makeCard({ name: 'X' }), 'wear-pill').hidden).toBe(true);
    expect(field(makeCard({ name: 'X', wear: 'Pristine' }), 'wear-pill').hidden).toBe(true);
  });

  test('analysis re-derives the pill from the true float', () => {
    const el = makeCard({ name: 'X', wear: 'Factory New' }); // Steam's coarse wear
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex: 44, paintwear: PAINTWEAR_FT
    }, null);
    expect(field(el, 'wear-pill').textContent).toBe('FT');
  });
});

// The card renders `value` - the server's best estimate of what the item SELLS for, which is a
// median of completed sales where we have one and only falls back to an asking price. `suggested`
// is still in the payload as listing detail, but it is deliberately not what the card shows: it
// runs about 25% above the sale median, so displaying it overstated every inventory.
describe('price tag', () => {
  test('formats the value and reveals the tag', () => {
    const el = makeCard({ name: 'X', price: { value: 4288, basis: 'sale' } });
    const tag = field(el, 'price');
    expect(global.formatPriceCents).toHaveBeenCalledWith(4288);
    expect(tag.textContent).toBe('FMT:4288');
    expect(tag.classList.contains('has-price')).toBe(true);
  });

  test('the value wins over the listing detail alongside it', () => {
    // Both fields are present on every priced item, so which one the card reaches for is the
    // whole point rather than an implementation detail.
    const tag = field(makeCard({ name: 'X', price: { value: 4288, suggested: 5360, basis: 'sale' } }), 'price');
    expect(tag.textContent).toBe('FMT:4288');
    expect(global.formatPriceCents).not.toHaveBeenCalledWith(5360);
  });

  test('an approximate price is prefixed with ~', () => {
    const tag = field(makeCard({ name: 'X', price: { value: 4288, approximate: true } }), 'price');
    expect(tag.textContent).toBe('~FMT:4288');
    expect(tag.classList.contains('has-price')).toBe(true);
  });

  test('an exact price carries no ~', () => {
    const tag = field(makeCard({ name: 'X', price: { value: 4288, approximate: false } }), 'price');
    expect(tag.textContent).toBe('FMT:4288');
    expect(tag.textContent.startsWith('~')).toBe(false);
  });

  test('a free item still shows a price - 0 cents is a price, not a missing one', () => {
    const tag = field(makeCard({ name: 'X', price: { value: 0 } }), 'price');
    expect(tag.textContent).toBe('FMT:0');
    expect(tag.classList.contains('has-price')).toBe(true);
  });

  test('the basis is explained in a tooltip a tap can open, not on the card', () => {
    // A measured sale and a borrowed asking price are very different claims for the same number,
    // and the card has no room to say which - so the distinction lives in the tooltip. Not in a
    // title attribute: a phone cannot open one.
    const price = { value: 4288, basis: 'nearest-wear-listing', approximate: true };
    const tag = field(makeCard({ name: 'X', price }), 'price');
    expect(global.describePriceBasis).toHaveBeenCalledWith(price);
    expect(tag.dataset.label).toBe('BASIS:nearest-wear-listing');
    expect(tag.tabIndex).toBe(0);
    expect(tag.textContent).toBe('~FMT:4288'); // and the card itself still says only the number
  });

  test('clearing a price drops its explanation too', () => {
    const el = makeCard({ name: 'X', price: { value: 4288, basis: 'sale' } });
    el.setItemData({ name: 'X' }, 0);
    expect(field(el, 'price').hasAttribute('data-label')).toBe(false);
    expect(field(el, 'price').hasAttribute('tabindex')).toBe(false);
  });

  test('no price leaves the tag empty and hidden', () => {
    expect(field(makeCard({ name: 'X' }), 'price').classList.contains('has-price')).toBe(false);
    expect(field(makeCard({ name: 'X', price: null }), 'price').textContent).toBe('');
    expect(field(makeCard({ name: 'X', price: {} }), 'price').classList.contains('has-price'))
      .toBe(false);
  });

  test('re-setting an item without a price clears a previously shown one', () => {
    const el = makeCard({ name: 'X', price: { value: 4288 } });
    el.setItemData({ name: 'X' }, 0);
    const tag = field(el, 'price');
    expect(tag.textContent).toBe('');
    expect(tag.classList.contains('has-price')).toBe(false);
  });
});

describe('links and image', () => {
  test('sets the inspect link and wires long-press copy', () => {
    const el = makeCard({ name: 'X', inspect_link: 'steam://rungame/730/1/+csgo_econ_action_preview%20S1A2D3' });
    expect(field(el, 'inspect-link').getAttribute('href')).toContain('csgo_econ_action_preview');
    expect(global.enableLongPressCopy).toHaveBeenCalledWith(field(el, 'inspect-link'));
  });

  test('an item with no inspect link gets an inert, hidden inspect button', () => {
    const link = field(makeCard({ name: 'X', inspect_link: null }), 'inspect-link');
    expect(link.getAttribute('href')).toBe('#');
    expect(link.style.display).toBe('none');
  });

  test('the Steam deep link uses the resolved owner and the assetid', () => {
    global.currentOwnerSteamId = '76561198000000000';
    const link = field(makeCard({ name: 'X', assetid: '12345' }), 'steam-link');
    expect(link.getAttribute('href'))
      .toBe('https://steamcommunity.com/profiles/76561198000000000/inventory#730_2_12345');
    expect(link.style.display).toBe('');
  });

  test('falls back to the ids embedded in a classic S...A... inspect link', () => {
    const link = field(makeCard({
      name: 'X',
      inspect_link: 'steam://rungame/730/1/+csgo_econ_action_preview S76561198000000000A987654321D555'
    }), 'steam-link');
    expect(link.getAttribute('href'))
      .toBe('https://steamcommunity.com/profiles/76561198000000000/inventory#730_2_987654321');
  });

  test('the deep link is hidden when neither source yields an owner', () => {
    expect(field(makeCard({ name: 'X', assetid: '12345' }), 'steam-link').style.display)
      .toBe('none');
  });

  test('asks Steam for the image at the size of its slot, not the full-size render', () => {
    // The slot is 96x72. The bare URL is a 512x384 PNG of ~190 KB, which on a few hundred cards
    // was most of the page's weight.
    const CDN = 'https://community.steamstatic.com/economy/image';
    const image = field(makeCard({ name: 'X', icon_url: 'HASH' }), 'image');

    expect(image.getAttribute('srcset')).toBe(
      `${CDN}/HASH/96fx72f 1x, ${CDN}/HASH/192fx144f 2x, ${CDN}/HASH/288fx216f 3x`);
    // For a browser with no srcset support: the 2x one.
    expect(image.src).toBe(`${CDN}/HASH/192fx144f`);
  });

  test('an inventory cached before the server sent one image field still shows its large one', () => {
    // The stale-copy path replays responses stored in the old shape, with both hashes.
    const image = field(makeCard({ name: 'X', icon_url_large: 'BIG', icon_url: 'SMALL' }), 'image');
    expect(image.src).toBe('https://community.steamstatic.com/economy/image/BIG/192fx144f');
    expect(image.getAttribute('srcset')).not.toContain('SMALL');
  });

  test('a whole address where the hash would be is drawn as it comes', () => {
    // What the server sends for a skin Steam's own icon shows with no finish on it: the
    // catalog's picture, a plain file that takes no size suffix.
    const PICTURE = 'https://cdn.steamstatic.com/apps/730/icons/econ/default_generated/weapon_usp_silencer_cu_usp_spitfire_light_large.883b.png';
    const image = field(makeCard({ name: 'USP-S | Orion', icon_url: PICTURE }), 'image');

    expect(image.src).toBe(PICTURE);
    expect(image.hasAttribute('srcset')).toBe(false);
  });

  test('an item with no image at all gets the placeholder, and no leftover srcset', () => {
    const image = field(makeCard({ name: 'X' }), 'image');
    expect(image.src).toMatch(/^data:image\/svg\+xml,/);
    expect(image.hasAttribute('srcset')).toBe(false);
  });

  test('the image alt carries the item name, or a generic fallback', () => {
    expect(field(makeCard({ name: 'AK-47 | Redline' }), 'image').alt).toBe('AK-47 | Redline');
    expect(field(makeCard({}), 'image').alt).toBe('CS2 Item');
  });
});

describe('applyFloatRange', () => {
  // Public surface: inventory.js calls el.applyFloatRange() directly after float-ranges.json
  // arrives, to catch cards that were rendered before the ranges loaded.
  function analysed(paintindex = 44) {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex, paintwear: PAINTWEAR_FT
    }, null);
    return el;
  }

  test('dims both unreachable ends and labels the range', () => {
    global.floatRanges = { 44: [0.06, 0.8] };
    const el = analysed();
    el.applyFloatRange();
    const left = field(el, 'float-dim-left');
    const right = field(el, 'float-dim-right');
    expect(left.hidden).toBe(false);
    expect(parseFloat(left.style.width)).toBeCloseTo(6);
    expect(right.hidden).toBe(false);
    expect(parseFloat(right.style.width)).toBeCloseTo(20);
    expect(field(el, 'float-bar').dataset.range).toBe('Range: 0.06-0.8');
    expect(field(el, 'float-bar').tabIndex).toBe(0);
    expect(global.enableTooltip).toHaveBeenCalledWith(field(el, 'float-bar'));
  });

  test('a full 0-1 range dims nothing', () => {
    global.floatRanges = { 44: [0, 1] };
    const el = analysed();
    el.applyFloatRange();
    expect(field(el, 'float-dim-left').hidden).toBe(true);
    expect(field(el, 'float-dim-right').hidden).toBe(true);
  });

  test('is a no-op before float-ranges.json has loaded', () => {
    global.floatRanges = null;
    const el = analysed();
    el.applyFloatRange();
    expect(field(el, 'float-bar').dataset.range).toBeUndefined();
  });

  test('is a no-op for a paint kit with no published range', () => {
    global.floatRanges = { 99: [0.1, 0.9] };
    const el = analysed(44);
    el.applyFloatRange();
    expect(field(el, 'float-bar').dataset.range).toBeUndefined();
  });

  test('is a no-op on a card that has not been analysed yet', () => {
    global.floatRanges = { 44: [0.06, 0.8] };
    const el = makeCard({ name: 'X' }); // paintIndex never set
    expect(() => el.applyFloatRange()).not.toThrow();
    expect(field(el, 'float-bar').dataset.range).toBeUndefined();
  });
});

describe('float display', () => {
  function analysed(extra = {}) {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex: 44, paintwear: PAINTWEAR_FT, ...extra
    }, null);
    return el;
  }

  test('splits the float into six shown decimals plus the rest', () => {
    const float = field(analysed(), 'float');
    expect(float.textContent).toBe(FLOAT_FT);
    expect(float.querySelector('.float-short').textContent).toBe('0.234567');
    expect(float.querySelector('.float-rest').textContent).toBe('8061246872');
    expect(float.classList.contains('float-value')).toBe(true);
    expect(float.classList.contains('loading-placeholder')).toBe(false);
  });

  test('truncates rather than rounds, so the two halves concatenate to the real float', () => {
    const float = field(analysed(), 'float');
    expect(float.querySelector('.float-short').textContent +
      float.querySelector('.float-rest').textContent).toBe(FLOAT_FT);
  });

  test('drops the "Float:" label and reveals the bar with the marker positioned', () => {
    const el = analysed();
    expect(field(el, 'float-label').style.display).toBe('none');
    expect(field(el, 'float-bar').hidden).toBe(false);
    expect(parseFloat(field(el, 'float-marker').style.getPropertyValue('--at'))).toBeCloseTo(23.45678, 3);
  });

  test('the marker is clamped into the bar for out-of-range floats', () => {
    // 1.0 as a uint32 bit pattern; nothing should ever exceed 100%.
    const el = analysed({ paintwear: 1065353216 });
    expect(field(el, 'float-marker').style.getPropertyValue('--at')).toBe('100%');
  });

  test('exposes the float as a copy button for keyboard and screen-reader users', () => {
    const float = field(analysed(), 'float');
    expect(float.tabIndex).toBe(0);
    expect(float.getAttribute('role')).toBe('button');
    expect(float.getAttribute('aria-label')).toBe(`Copy float value ${FLOAT_FT}`);
    expect(float.style.cursor).toBe('copy');
  });
});

describe('float copy to clipboard', () => {
  let writeText;

  beforeEach(() => {
    writeText = jest.fn(() => Promise.resolve());
    Object.defineProperty(global.navigator, 'clipboard', {
      value: { writeText }, configurable: true, writable: true
    });
  });

  function analysed() {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex: 44, paintwear: PAINTWEAR_FT
    }, null);
    return el;
  }

  test('clicking copies the full float and says so, with the number left where it is', async () => {
    jest.useFakeTimers();
    try {
      const float = field(analysed(), 'float');
      float.click();
      expect(writeText).toHaveBeenCalledWith(FLOAT_FT);
      await Promise.resolve();
      // The word is drawn over the number (.copied in the styles): nothing on the line moves.
      expect(float.classList.contains('copied')).toBe(true);
      expect(float.textContent).toBe(FLOAT_FT);
      jest.advanceTimersByTime(1000);
      expect(float.classList.contains('copied')).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  // A press as the browser reports it: where it came from, then the click it ends in.
  function press(float, pointerType) {
    const down = new MouseEvent('pointerdown', { bubbles: true, composed: true });
    Object.defineProperty(down, 'pointerType', { value: pointerType });
    float.dispatchEvent(down);
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    float.dispatchEvent(mouseDown);
    if (!mouseDown.defaultPrevented) float.focus();
    float.click();
    return mouseDown;
  }

  test('with the whole number on the line there is nothing to open, and a tap copies', () => {
    const el = analysed();
    press(field(el, 'float'), 'touch');
    expect(writeText).toHaveBeenCalledWith(FLOAT_FT);
  });

  test('a cut-off number: a first tap only opens it; a tap on the open one copies it', () => {
    const el = analysed();
    const float = field(el, 'float');
    field(el, 'float-line').classList.add('cut');
    press(float, 'touch');
    expect(writeText).not.toHaveBeenCalled();
    expect(el.shadowRoot.activeElement).toBe(float);
    press(float, 'touch');
    expect(writeText).toHaveBeenCalledWith(FLOAT_FT);

    // Put down and picked up again, it is closed again.
    float.blur();
    press(float, 'touch');
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  test('a press anywhere else closes an open number', () => {
    const el = analysed();
    const float = field(el, 'float');
    field(el, 'float-line').classList.add('cut');
    press(float, 'touch');
    expect(el.shadowRoot.activeElement).toBe(float);
    // On the number itself it stays open...
    float.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true }));
    expect(el.shadowRoot.activeElement).toBe(float);
    // ...and anywhere else, on this card or off it, it shuts.
    field(el, 'name').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true }));
    expect(el.shadowRoot.activeElement).not.toBe(float);

    // Shut, it is not listening to the page any more.
    const removed = jest.spyOn(document, 'removeEventListener');
    float.focus();
    float.blur();
    expect(removed).toHaveBeenCalledWith('pointerdown', expect.any(Function), true);
    removed.mockRestore();
  });

  test('a mouse click copies at once, cut off or not, and does not take the focus', () => {
    const el = analysed();
    const float = field(el, 'float');
    field(el, 'float-line').classList.add('cut');
    expect(press(float, 'mouse').defaultPrevented).toBe(true);
    expect(writeText).toHaveBeenCalledWith(FLOAT_FT);
    expect(el.shadowRoot.activeElement).not.toBe(float);
  });

  test('Enter and Space copy too; other keys do not', () => {
    const float = field(analysed(), 'float');
    float.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    float.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    float.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  test('a blocked clipboard leaves the float value untouched', async () => {
    writeText.mockReturnValue(Promise.reject(new Error('denied')));
    const float = field(analysed(), 'float');
    float.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(float.textContent).toBe(FLOAT_FT);
    expect(float.classList.contains('copied')).toBe(false);
  });
});

describe('how much of the float the line has room for', () => {
  const DETAILS = { weapon: 'AK-47', skin: 'Redline', paintindex: 44, paintwear: PAINTWEAR_FT };

  // jsdom lays nothing out, so the widths are given: figures 7.5px wide (the six decimals are
  // 60px, the ten digits after them 75), a wear label and its gap taking 31px of the line, and a
  // line as wide as the test says.
  function setWidths(el, lineWidth) {
    const float = field(el, 'float');
    const rest = float.querySelector('.float-rest');
    const give = (node, name, value) => Object.defineProperty(node, name, { value, configurable: true });
    give(field(el, 'float-line'), 'clientWidth', lineWidth);
    give(float.firstChild, 'offsetWidth', 60);
    give(rest, 'scrollWidth', 75);
    give(rest, 'clientWidth', Math.min(75, lineWidth - 31 - 60));
    float.style.fontSize = '12.5px';
  }
  function laidOut(lineWidth) {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails(DETAILS, null);
    setWidths(el, lineWidth);
    el.applyFloat(el.measureFloat());
    return { el, line: field(el, 'float-line'), float: field(el, 'float') };
  }

  test('a card that is not laid out is left as it is', () => {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails(DETAILS, null);
    expect(el.measureFloat()).toBeNull();
    expect(field(el, 'float-line').classList.contains('cut')).toBe(false);
    expect(field(el, 'float').classList.contains('squeeze')).toBe(false);
  });

  test('a card without a float has nothing to fit', () => {
    const el = makeCard({ name: 'X' });
    expect(el.measureFloat()).toBeNull();
    expect(() => el.applyFloat(null)).not.toThrow();
  });

  test('the whole number beside the label: nothing is cut', () => {
    const { line, float } = laidOut(166);
    expect(line.classList.contains('cut')).toBe(false);
    expect(float.classList.contains('squeeze')).toBe(false);
  });

  test('too long to sit beside the label, but not for the line: cut, and opened at full size', () => {
    const { line, float } = laidOut(158);
    expect(line.classList.contains('cut')).toBe(true);
    expect(float.classList.contains('squeeze')).toBe(false);
    expect(float.style.getPropertyValue('--open-size')).toBe('');
  });

  test('too long for the line itself: opened, it is set small enough to fit', () => {
    const { el, line, float } = laidOut(120);
    expect(line.classList.contains('cut')).toBe(true);
    expect(float.classList.contains('squeeze')).toBe(true);
    // 135px of figures into a pixel less than 120: 12.5px type becomes 11.02.
    expect(float.style.getPropertyValue('--open-size')).toBe('11.02px');

    // Given the room back, it is itself again.
    setWidths(el, 200);
    el.applyFloat(el.measureFloat());
    expect(line.classList.contains('cut')).toBe(false);
    expect(float.classList.contains('squeeze')).toBe(false);
    expect(float.style.getPropertyValue('--open-size')).toBe('');
  });

  test('an open number is not measured: its label is shut and its figures may be smaller', () => {
    const { el, line, float } = laidOut(120);
    float.focus();
    setWidths(el, 300); // what it would read as, with the label out of the way
    expect(el.measureFloat()).toBeNull();
    el.applyFloat(el.measureFloat());
    expect(line.classList.contains('cut')).toBe(true);
    expect(float.style.getPropertyValue('--open-size')).toBe('11.02px');

    // Closed, it is.
    float.blur();
    el.applyFloat(el.measureFloat());
    expect(line.classList.contains('cut')).toBe(false);
  });

  test('every card is fitted again by one observer, whenever its last digits gain or lose room', () => {
    const InventoryItem = customElements.get('inventory-item');
    const made = [];
    global.ResizeObserver = class {
      constructor(callback) { this.callback = callback; this.observe = jest.fn(); this.unobserve = jest.fn(); made.push(this); }
    };
    InventoryItem._observer = null;
    try {
      const first = laidOut(166);
      const second = laidOut(166);
      expect(made).toHaveLength(1);
      const [observer] = made;
      const rest = card => card.float.querySelector('.float-rest');
      expect(observer.observe).toHaveBeenCalledWith(rest(first));
      expect(observer.observe).toHaveBeenCalledWith(rest(second));

      // The cards narrow. What is no longer part of a card (digits a card has since replaced)
      // is passed over.
      setWidths(first.el, 150);
      setWidths(second.el, 150);
      observer.callback([{ target: rest(first) }, { target: rest(second) }, { target: document.createElement('span') }]);
      expect(first.line.classList.contains('cut')).toBe(true);
      expect(second.line.classList.contains('cut')).toBe(true);
    } finally {
      delete global.ResizeObserver;
      InventoryItem._observer = null;
    }
  });
});

describe('StatTrak and special qualities', () => {
  function analysed(extra) {
    const el = makeCard(extra.steam || { name: 'X' });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex: 44, paintwear: PAINTWEAR_FT, ...extra.gc
    }, null);
    return el;
  }

  test('tags the stage StatTrak, with the kill count behind a hover, focus or tap', () => {
    const el = analysed({
      steam: { name: 'X', stattrak_kills: 1234 },
      gc: { stattrak: true }
    });
    const tag = field(el, 'tag');
    expect(tag.hidden).toBe(false);
    expect(tag.textContent).toBe('StatTrak');
    expect(tag.classList.contains('stattrak')).toBe(true);
    expect(tag.dataset.label).toBe('1,234 kills');
    expect(tag.tabIndex).toBe(0); // focusable so the count opens on a tap
    // The name is left to be the name.
    expect(field(el, 'name').querySelector('.stattrak-badge')).toBeNull();
  });

  test('a StatTrak item is tagged before it is looked up, from what Steam says of it', () => {
    // The picture stands down for the label: one that came with the lookup would move it.
    const el = makeCard({ name: 'X', quality: 'StatTrak™', stattrak_kills: 7 });
    const tag = field(el, 'tag');
    expect(tag.hidden).toBe(false);
    expect(tag.classList.contains('stattrak')).toBe(true);
    expect(tag.dataset.label).toBe('7 kills');
    // A knife's quality reads "★ StatTrak™".
    expect(field(makeCard({ name: 'X', quality: '★ StatTrak™' }), 'tag').textContent).toBe('StatTrak');
    expect(field(makeCard({ name: 'X', quality: 'Normal' }), 'tag').hidden).toBe(true);
  });

  test('a StatTrak item with no kill count shows the bare tag', () => {
    const el = analysed({ gc: { stattrak: true } });
    const tag = field(el, 'tag');
    expect(tag.textContent).toBe('StatTrak');
    expect(tag.dataset.label).toBeUndefined();
  });

  test('a non-StatTrak item has no tag', () => {
    expect(field(analysed({ gc: {} }), 'tag').hidden).toBe(true);
  });

  test('a knife is named like any other skin once it is looked up, star and all left off', () => {
    const el = analysed({
      steam: { name: '★ StatTrak™ Karambit | Doppler', type: '★ StatTrak™ Covert Knife' },
      gc: { weapon: 'Karambit', skin: 'Doppler', defindex: 507, quality: 9 }
    });
    expect(field(el, 'name').textContent).toBe('Karambit | Doppler');
    expect(field(el, 'name').className).toBe('item-name');
  });

  test('a knife with no finish keeps the name Steam gave it once it is looked up, less the star', () => {
    // No skin to name it by, so this name is Steam's own: the one place a star could come back.
    const el = analysed({
      steam: { name: '★ Karambit', type: '★ Covert Knife' },
      gc: { weapon: 'Karambit', skin: 'Vanilla', paintindex: 0, defindex: 507, quality: 3 }
    });
    expect(field(el, 'name').textContent).toBe('Karambit');
    expect(field(el, 'name').className).toBe('item-name');
  });

  test.each([
    [1, 'genuine'],
    [2, 'vintage'],
    [6, 'valve'],
    [7, 'selfmade'],
    [12, 'souvenir']
  ])('GC quality %i renders the %s prefix class', (quality, cls) => {
    expect(field(analysed({ gc: { quality } }), 'name').classList.contains(cls)).toBe(true);
  });

  test('an ordinary quality adds no prefix class', () => {
    const name = field(analysed({ gc: { quality: 4 } }), 'name');
    expect(name.className).toBe('item-name');
  });
});

describe('items with no paint kit', () => {
  // Medals, coins, pins, music kits, graffiti, vanilla knives: paintindex 0. "Float: 0",
  // "Pattern: 0" and a wear pill are all meaningless for them.
  test('drops the float row and the pattern value', () => {
    const el = makeCard({ name: 'Berlin 2019 Champion', rarity: 'Extraordinary', wear: 'Factory New' });
    el.updateWithDetails({ weapon: 'Medal', skin: 'x', paintindex: 0 }, null);
    expect(field(el, 'float-line').style.display).toBe('none');
    expect(field(el, 'pattern').style.display).toBe('none');
    expect(field(el, 'wear-pill').hidden).toBe(true);
  });

  test('keeps the pattern row when there is still a rarity to show', () => {
    const el = makeCard({ name: 'Medal', rarity: 'Extraordinary' });
    el.updateWithDetails({ weapon: 'Medal', skin: 'x', paintindex: 0 }, null);
    expect(field(el, 'pattern-line').style.display).toBe('');
    expect(field(el, 'rarity').textContent).toBe('Extraordinary');
  });

  test('hides the pattern row entirely when there is no rarity either', () => {
    const el = makeCard({ name: 'Mystery' });
    el.updateWithDetails({ weapon: 'Thing', skin: 'x', paintindex: 0 }, null);
    expect(field(el, 'pattern-line').style.display).toBe('none');
  });

  test('a skinned item keeps both rows', () => {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex: 44, paintwear: PAINTWEAR_FT, paintseed: 661
    }, null);
    expect(field(el, 'float-line').style.display).toBe('');
    expect(field(el, 'pattern').textContent).toBe('661');
    expect(field(el, 'pattern').classList.contains('loading-placeholder')).toBe(false);
  });
});

describe('rare-pattern chip', () => {
  function analysed(gc) {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Fade', paintindex: 38, paintwear: PAINTWEAR_FT, paintseed: 661, ...gc
    }, null);
    return el;
  }

  test('renders the chip straight after the pattern seed', () => {
    const el = analysed({ special: '96.4%' });
    const chip = field(el, 'pattern-line').querySelector('.special-chip');
    expect(chip).not.toBeNull();
    expect(chip.dataset.kind).toBe('fade');
    expect(chip.textContent).toBe('96.4%');
    expect(field(el, 'pattern').nextElementSibling).toBe(chip);
  });

  test('a re-render replaces the chip instead of stacking a second one', () => {
    // Sort/filter re-runs updateWithDetails on the same card.
    const el = analysed({ special: '96.4%' });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Fade', paintindex: 38, paintwear: PAINTWEAR_FT,
      paintseed: 661, special: '99.1%'
    }, null);
    const chips = field(el, 'pattern-line').querySelectorAll('.special-chip');
    expect(chips).toHaveLength(1);
    expect(chips[0].textContent).toBe('99.1%');
  });

  test('an item with no special attribute gets no chip', () => {
    expect(field(analysed({}), 'pattern-line').querySelector('.special-chip')).toBeNull();
  });

  test('a paintless item never gets a chip, even if one is supplied', () => {
    const el = makeCard({ name: 'Medal' });
    el.updateWithDetails({ weapon: 'Medal', skin: 'x', paintindex: 0, special: '96.4%' }, null);
    expect(field(el, 'pattern-line').querySelector('.special-chip')).toBeNull();
  });
});

describe('applied decals', () => {
  function analysed(gc) {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex: 44, paintwear: PAINTWEAR_FT, ...gc
    }, null);
    return el;
  }

  test('renders a chip per sticker and marks the charm', () => {
    const el = analysed({
      stickers: [{ name: 'Katowice 2014', image: 'kat.png' }, { name: 'Titan', image: 't.png' }],
      keychains: [{ name: 'Lil Squirt', image: 'sq.png' }]
    });
    const chips = field(el, 'stickers').querySelectorAll('.sticker-chip');
    expect(chips).toHaveLength(3);
    expect(chips[0].dataset.label).toBe('Katowice 2014');
    expect(chips[2].classList.contains('charm')).toBe(true);
    expect(field(el, 'stickers').hidden).toBe(false);
  });

  test('a Sticker Slab reads as neither a plain sticker nor a plain charm', () => {
    const el = analysed({ keychains: [{ name: 'Sealed Titan', image: 's.png', slab: true }] });
    const chip = field(el, 'stickers').querySelector('.sticker-chip');
    expect(chip.classList.contains('charm')).toBe(true);
    expect(chip.classList.contains('slab')).toBe(true);
    expect(chip.dataset.label).toBe('Sealed Titan · Slab');
  });

  test('an id the catalog does not know falls back to a labelled ? placeholder', () => {
    const el = analysed({ stickers: [{ sticker_id: 987654 }] });
    const chip = field(el, 'stickers').querySelector('.sticker-chip');
    expect(chip.classList.contains('placeholder')).toBe(true);
    expect(chip.textContent).toBe('?');
    expect(chip.dataset.label).toBe('Sticker #987654');
  });

  test('sticker scrape is surfaced in the label', () => {
    const el = analysed({ stickers: [{ name: 'Titan', image: 't.png', wear: 0.5 }] });
    expect(field(el, 'stickers').querySelector('.sticker-chip').dataset.label)
      .toBe('Titan · 50% worn');
  });

  test('what the decals cost goes under the item\'s price, when that is worth saying', () => {
    const el = analysed({
      stickers: [{ name: 'Titan', image: 't.png', price: 85000 }, { name: 'Shooter', image: 's.png', price: 120 }],
      keychains: [{ name: "Lil' Ava", image: 'a.png', price: 1400 }]
    });
    const row = field(el, 'stickers');
    expect(row.querySelectorAll('.sticker-chip')).toHaveLength(3);
    // The row is the chips and nothing else: how many there are decides how they overlap.
    expect(row.children).toHaveLength(3);
    const head = el.shadowRoot.querySelector('.item-head');
    expect(head.lastElementChild.className).toBe('decal-total');
    expect(head.lastElementChild.textContent).toBe('+$865');
    expect(head.lastElementChild.previousElementSibling).toBe(field(el, 'price'));
  });

  test('pennies of stickers add no total', () => {
    const el = analysed({ stickers: [{ name: 'Shooter', image: 's.png', price: 12 }] });
    expect(el.shadowRoot.querySelector('.decal-total')).toBeNull();
  });

  test('a re-render does not leave an old total behind', () => {
    const el = analysed({ stickers: [{ name: 'Titan', image: 't.png', price: 85000 }] });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex: 44, paintwear: PAINTWEAR_FT,
      stickers: [{ name: 'B', image: 'b.png' }]
    }, null);
    expect(el.shadowRoot.querySelectorAll('.decal-total')).toHaveLength(0);
  });

  test('an item with no decals hides the row entirely', () => {
    const el = analysed({ stickers: [], keychains: [] });
    expect(field(el, 'stickers').hidden).toBe(true);
    expect(field(el, 'stickers').childElementCount).toBe(0);
  });

  // A loose sticker's certificate names the sticker it is in the field a gun uses for the ones
  // stuck to it (a charm does the same in keychains), so the card drew it as wearing itself.
  test.each([
    ['Sticker', { stickers: [{ name: 'Shooter (Foil)', image: 's.png' }] }],
    ['Patch', { stickers: [{ name: 'Bravo', image: 'b.png' }] }],
    ['Graffiti', { stickers: [{ name: 'GGWP', image: 'g.png' }] }],
    ['Charm', { keychains: [{ name: 'Lil Squirt', image: 'sq.png' }] }]
  ])('a loose %s is not drawn as having itself applied', (itemType, decals) => {
    const el = makeCard({ name: 'X', item_type: itemType });
    el.updateWithDetails({ weapon: itemType, skin: '', ...decals }, null);
    expect(field(el, 'stickers').hidden).toBe(true);
    expect(field(el, 'stickers').childElementCount).toBe(0);
  });

  test('an agent still shows the patches on it', () => {
    const el = makeCard({ name: 'X', item_type: 'Agent' });
    el.updateWithDetails({ weapon: 'Agent', skin: '', stickers: [{ name: 'Bravo', image: 'b.png' }] }, null);
    expect(field(el, 'stickers').querySelectorAll('.sticker-chip')).toHaveLength(1);
  });

  test('a re-render rebuilds the row rather than appending to it', () => {
    const el = analysed({ stickers: [{ name: 'A', image: 'a.png' }] });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex: 44, paintwear: PAINTWEAR_FT,
      stickers: [{ name: 'B', image: 'b.png' }]
    }, null);
    const chips = field(el, 'stickers').querySelectorAll('.sticker-chip');
    expect(chips).toHaveLength(1);
    expect(chips[0].dataset.label).toBe('B');
  });

  test('decals that were there are cleared when a later render has none', () => {
    const el = analysed({ stickers: [{ name: 'A', image: 'a.png' }] });
    el.updateWithDetails({
      weapon: 'AK-47', skin: 'Redline', paintindex: 44, paintwear: PAINTWEAR_FT
    }, null);
    expect(field(el, 'stickers').hidden).toBe(true);
    expect(field(el, 'stickers').childElementCount).toBe(0);
  });
});

describe('failed analysis', () => {
  test('keeps the basic info and marks the analysed fields as failed', () => {
    const el = makeCard({ name: 'AK-47 | Redline', rarity: 'Classified' });
    el.updateWithDetails({ error: 'timed out' }, null);

    expect(el.classList.contains('error')).toBe(true);
    expect(el.classList.contains('loading')).toBe(false);
    expect(field(el, 'name').textContent).toBe('AK-47 | Redline'); // basic info survives
    expect(field(el, 'float').textContent).toBe('Analysis Failed');
    expect(field(el, 'float').classList.contains('error-message')).toBe(true);
    expect(field(el, 'float').classList.contains('loading-placeholder')).toBe(false);
    expect(field(el, 'pattern').textContent).toBe('Analysis Failed');
  });

  // A failed card is outlined in the error colour. The rarity colour is no longer an inline
  // border colour for that to fight (it is the custom property the stage is lit with), so the
  // rule needs no !important - and jsdom applies no shadow stylesheet to a host, so only the
  // stylesheet's text can be checked here; a browser test checks the outline itself.
  test('an errored card keeps its rarity colour, and the stylesheet outlines it in the error colour', () => {
    const el = makeCard({ name: 'AK-47 | Redline', rarity: 'Classified' });
    el.updateWithDetails({ error: 'timed out' }, null);
    expect(el.classList.contains('error')).toBe(true);
    expect(el.style.getPropertyValue('--rc')).toBe('#D32CE6');
    expect(el.style.getPropertyValue('border-left-color')).toBe('');

    const css = el.shadowRoot.querySelector('style').textContent;
    const errorRule = (css.match(/:host\(\.error\)\s*\{([^}]*)\}/) || [])[1];
    expect(errorRule).toMatch(/border-color\s*:[^;]*var\(--error\)/);
  });

  test('a retry that fails again says so once, in the fields that failed', () => {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({ error: 'timed out' }, null);
    el.updateWithDetails({ error: 'timed out' }, null);
    expect(el.shadowRoot.querySelectorAll('.error-message')).toHaveLength(2); // float and pattern
    expect(el.shadowRoot.querySelector('.error-message-small')).toBeNull();
  });

  test('a successful analysis swaps loading for loaded', () => {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({ weapon: 'AK-47', skin: 'Redline', paintindex: 44 }, null);
    expect(el.classList.contains('loading')).toBe(false);
    expect(el.classList.contains('loaded')).toBe(true);
    expect(el.classList.contains('error')).toBe(false);
  });

  test('analysis can supply the inspect link the basic render lacked', () => {
    const el = makeCard({ name: 'X' });
    el.updateWithDetails({ weapon: 'AK-47', skin: 'Redline', paintindex: 44 }, 'steam://inspect/1');
    expect(field(el, 'inspect-link').getAttribute('href')).toBe('steam://inspect/1');
  });
});

describe('items Steam gives no inspect link', () => {
  // Cases, capsules, keys: nothing to decode, so nothing to wait for.
  const crate = { name: 'Kilowatt Case', rarity: 'Base Grade', wear: null, inspect_link: null };

  test('are shown finished rather than loading', () => {
    const el = makeCard(crate);
    expect(el.classList.contains('loading')).toBe(false);
    expect(el.classList.contains('loaded')).toBe(true);
  });

  test('drop the float line and the pattern seed but keep the rarity', () => {
    const el = makeCard(crate);
    expect(field(el, 'float-line').style.display).toBe('none');
    expect(field(el, 'pattern').style.display).toBe('none');
    expect(field(el, 'pattern-line').querySelector('.detail-label').style.display).toBe('none');
    expect(field(el, 'pattern-line').style.display).toBe('');
    expect(field(el, 'rarity').textContent).toBe('Base Grade');
  });

  test('with no rarity either, the whole detail line goes', () => {
    const el = makeCard({ name: 'Mystery', inspect_link: null });
    expect(field(el, 'pattern-line').style.display).toBe('none');
  });

  test('an analysable item keeps its rows and its inspect button', () => {
    const el = makeCard({ name: 'AK-47 | Redline', rarity: 'Classified' });
    expect(field(el, 'float-line').style.display).toBe('');
    expect(field(el, 'pattern').style.display).toBe('');
    expect(field(el, 'inspect-link').style.display).toBe('');
  });
});

describe('a card standing for a stack of identical items', () => {
  const crate = { name: 'Kilowatt Case', rarity: 'Base Grade', inspect_link: null, price: { value: 85, basis: 'sale' } };

  test('an ordinary card shows no count', () => {
    const badge = field(makeCard(crate), 'stack-count');
    expect(badge.hidden).toBe(true);
    expect(badge.textContent).toBe('');
  });

  test('a stack shows its count on the thumbnail', () => {
    const el = makeCard(crate);
    el.setStackCount(12);
    const badge = field(el, 'stack-count');
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('×12');
    expect(badge.title).toBe('12 identical items');
    expect(badge.closest('.stage')).not.toBeNull();
  });

  test('the price stays the price of one copy, whatever the count', () => {
    const el = makeCard(crate);
    el.setStackCount(12);
    const tag = field(el, 'price');
    expect(tag.textContent).toBe('FMT:85');
    expect(tag.dataset.label).toBe('BASIS:sale');
  });

  test('an approximate price keeps its "~"', () => {
    const el = makeCard({ ...crate, price: { value: 31, basis: 'listing', approximate: true } });
    el.setStackCount(3);
    expect(field(el, 'price').textContent).toBe('~FMT:31');
  });

  test('an unpriced stack still shows its count and no price', () => {
    const el = makeCard({ ...crate, price: null });
    el.setStackCount(4);
    expect(field(el, 'stack-count').textContent).toBe('×4');
    expect(field(el, 'price').classList.contains('has-price')).toBe(false);
  });

  test('a stack that shrinks back to one copy becomes an ordinary card again', () => {
    const el = makeCard(crate);
    el.setStackCount(12);
    el.setStackCount(1);
    expect(field(el, 'stack-count').hidden).toBe(true);
    expect(field(el, 'stack-count').hasAttribute('title')).toBe(false);
    expect(field(el, 'price').textContent).toBe('FMT:85');
    expect(field(el, 'price').dataset.label).toBe('BASIS:sale');
  });

  test('a count set before the card is connected is drawn when it connects', () => {
    const el = document.createElement('inventory-item');
    el.setItemData({ ...crate }, 0);
    el.setStackCount(5);
    document.body.appendChild(el);
    expect(field(el, 'stack-count').textContent).toBe('×5');
    expect(field(el, 'price').textContent).toBe('FMT:85');
  });
});
