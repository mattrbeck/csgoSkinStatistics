/**
 * Tests for post.js - exercises the real functions exported by the module.
 */

const { renderName, renderPrice, renderTag, renderFloat, renderLinks, itemTitle, submitSearch, kindOfInput, __setControls } = require('../wwwroot/post.js');

function makeNameEl() {
  const el = document.createElement('span');
  el.className = 'card-name';
  return el;
}

describe('renderName', () => {
  test('renders "Weapon | Skin" as the base text', () => {
    const el = makeNameEl();
    renderName(el, { weapon: 'AK-47', skin: 'Redline', quality: 4 });
    expect(el.textContent).toBe('AK-47 | Redline');
    expect(el.querySelector('.stattrak-badge')).toBeNull();
    expect(el.querySelector('.item-special')).toBeNull();
  });

  test('adds the knife class for knives and gloves', () => {
    const el = makeNameEl();
    renderName(el, { weapon: 'Karambit', skin: 'Doppler', is_knife_or_glove: true, quality: 0 });
    expect(el.classList.contains('knife')).toBe(true);
  });

  test.each([
    [1, 'genuine'],
    [2, 'vintage'],
    [6, 'valve'],
    [7, 'selfmade']
  ])('maps quality %i to the %s class', (quality, cls) => {
    const el = makeNameEl();
    renderName(el, { weapon: 'AK-47', skin: 'Redline', quality });
    expect(el.classList.contains(cls)).toBe(true);
  });

  test('adds the souvenir class for souvenir items', () => {
    const el = makeNameEl();
    renderName(el, { weapon: 'AWP', skin: 'Safari Mesh', quality: 0, souvenir: true });
    expect(el.classList.contains('souvenir')).toBe(true);
  });

  test('does not fold the special-pattern note into the name (it renders as a chip after the seed)', () => {
    const el = makeNameEl();
    renderName(el, { weapon: 'Karambit', skin: 'Doppler', quality: 0, special: 'Ruby' });
    expect(el.textContent).toBe('Karambit | Doppler');
    expect(el.querySelector('.item-special')).toBeNull();
    expect(el.querySelector('.special-chip')).toBeNull();
  });

  test('leaves StatTrak to the stage: the name is the name', () => {
    const el = makeNameEl();
    renderName(el, { weapon: 'AK-47', skin: 'Redline', quality: 9, stattrak: true, stattrak_kills: 1234 });
    expect(el.textContent).toBe('AK-47 | Redline');
    expect(el.querySelector('.stattrak-badge')).toBeNull();
  });

  test('draws the weapon and the finish as two parts, with the bar kept in the text', () => {
    const el = makeNameEl();
    renderName(el, { weapon: 'AK-47', skin: 'Redline', quality: 4 });
    expect(el.querySelector('.wpn').textContent).toBe('AK-47');
    expect(el.querySelector('.sep').textContent).toBe(' | ');
    expect(el.textContent).toBe('AK-47 | Redline');
  });
});

describe('renderTag (the stage\'s corner)', () => {
  const tag = () => {
    const el = document.createElement('span');
    el.className = 'card-tag';
    el.hidden = true;
    return el;
  };

  test('StatTrak, with the kill count', () => {
    const el = tag();
    renderTag(el, { stattrak: true, stattrak_kills: 1234 });
    expect(el.hidden).toBe(false);
    expect(el.textContent).toBe('StatTrak™ · 1,234 kills');
    expect(el.classList.contains('souvenir')).toBe(false);
  });

  test('StatTrak with no count known says only that', () => {
    const el = tag();
    renderTag(el, { stattrak: true });
    expect(el.textContent).toBe('StatTrak™');
  });

  test('Souvenir is tagged in its own colour', () => {
    const el = tag();
    renderTag(el, { quality: 12 });
    expect(el.hidden).toBe(false);
    expect(el.textContent).toBe('Souvenir');
    expect(el.classList.contains('souvenir')).toBe(true);
  });

  test('anything else has no tag, and a card reused for it loses the last one', () => {
    const el = tag();
    renderTag(el, { stattrak: true });
    renderTag(el, { quality: 4 });
    expect(el.hidden).toBe(true);
    expect(el.textContent).toBe('');
  });
});

describe('kindOfInput (what the search box says it was given)', () => {
  test.each([
    ['steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20S76561198000000000A123D456', 'item'],
    ['S76561198000000000A123D456', 'item'],
    ['https://steamcommunity.com/id/someone', 'profile'],
    ['https://steamcommunity.com/profiles/76561198000000000', 'profile'],
    ['76561198000000000', 'profile'],
    ['', ''],
  ])('%s -> %s', (input, kind) => {
    expect(kindOfInput(input)).toBe(kind);
  });
});

describe('itemTitle', () => {
  test('a skin is "Weapon | Finish"', () => {
    expect(itemTitle({ weapon: 'AK-47', skin: 'Redline', paintindex: 282 })).toBe('AK-47 | Redline');
  });

  test('anything unpainted is just itself, not "| Vanilla"', () => {
    expect(itemTitle({ weapon: 'Karambit', skin: 'Vanilla', paintindex: 0 })).toBe('Karambit');
    expect(itemTitle({ weapon: 'Sir Bloody Miami Darryl | The Professionals', skin: 'Vanilla', paintindex: 0 }))
      .toBe('Sir Bloody Miami Darryl | The Professionals');
  });

  test('a loose sticker is named for its kit, which the server puts where a finish goes', () => {
    expect(itemTitle({ weapon: 'Sticker', skin: 'Shooter (Foil)', paintindex: 0, decal_item: true }))
      .toBe('Sticker | Shooter (Foil)');
  });
});

describe('renderLinks', () => {
  const PREFIX = 'steam://run/730//+csgo_econ_action_preview%20';

  function makeCard() {
    const card = document.createElement('div');
    for (const name of ['owner', 'steam']) {
      const a = document.createElement('a');
      a.className = 'card-link';
      a.dataset.link = name;
      a.hidden = true;
      card.appendChild(a);
    }
    return card;
  }
  const link = (card, name) => card.querySelector(`[data-link="${name}"]`);
  const priced = { market_hash_name: 'StatTrak™ AK-47 | Redline (Field-Tested)', price: { value: 3100 } };

  test('a priced item links to where it is sold, by the name it is sold under', () => {
    const card = makeCard();
    renderLinks(card, priced, PREFIX + 'ABCDEF');
    expect(link(card, 'steam').href).toBe(
      'https://steamcommunity.com/market/listings/730/StatTrak%E2%84%A2%20AK-47%20%7C%20Redline%20(Field-Tested)');
    expect(link(card, 'steam').hidden).toBe(false);
  });

  test('an item with no price is not known to be sold anywhere, and gets no such link', () => {
    const card = makeCard();
    renderLinks(card, { market_hash_name: 'Some Medal', price: null }, PREFIX + 'ABCDEF');
    expect(link(card, 'steam').hidden).toBe(true);
    expect(link(card, 'steam').hasAttribute('href')).toBe(false);
  });

  test('an S link names its owner, to the last digit', () => {
    // 76561198000000001 is past what a JSON number keeps exactly, so it is read from the link.
    const card = makeCard();
    renderLinks(card, { ...priced, s: 76561198000000000 }, PREFIX + 'S76561198000000001A123D456');
    expect(link(card, 'owner').getAttribute('href')).toBe('?q=76561198000000001');
    expect(link(card, 'owner').hidden).toBe(false);
  });

  test('reached from its owner\'s inventory, the way back says whose it is', () => {
    // Even for a link that names no owner, which is most of what an inventory holds now.
    const from = { cert: 'ABCDEF', q: 'fixture', href: '/?q=fixture&prices=1', persona: 'Fixture Player' };
    const theirs = makeCard();
    link(theirs, 'owner').append(" Owner's inventory ");
    renderLinks(theirs, priced, PREFIX + 'ABCDEF', from);
    expect(link(theirs, 'owner').textContent.trim()).toBe("Fixture Player's inventory");
    expect(link(theirs, 'owner').getAttribute('href')).toBe('/?q=fixture&prices=1');
    expect(link(theirs, 'owner').hidden).toBe(false);

    // Looked up on its own, the same item leads nowhere it does not name.
    const alone = makeCard();
    link(alone, 'owner').append(" Owner's inventory ");
    renderLinks(alone, priced, PREFIX + 'ABCDEF');
    expect(link(alone, 'owner').textContent.trim()).toBe("Owner's inventory");
    expect(link(alone, 'owner').hidden).toBe(true);
  });

  test('a link that names no owner has no inventory to offer', () => {
    for (const command of ['M123A456D789', '00ABCDEF']) {
      const card = makeCard();
      renderLinks(card, priced, PREFIX + command);
      expect(link(card, 'owner').hidden).toBe(true);
      // Nor is it listened to: a place kept for a link, not a link only a script can follow.
      expect(link(card, 'owner').hasAttribute('href')).toBe(false);
      expect(link(card, 'owner').dataset.wired).toBeUndefined();
    }
  });
});

describe('Inspect URL acceptance', () => {
  // Mirrors the contract post.js enforces on the search box: bare S/A/D/M or hex certs only.
  function isAcceptedInspect(reduced) {
    return /^[SM]\d+A\d+D\d+$/.test(reduced) || /^[0-9A-F]+$/.test(reduced);
  }

  test('accepts S/A/D/M and hex forms', () => {
    expect(isAcceptedInspect('S76561198123456789A12345D67890')).toBe(true);
    expect(isAcceptedInspect('M1A12345D67890')).toBe(true);
    expect(isAcceptedInspect('ABCDEF123456')).toBe(true);
  });

  test('rejects anything else', () => {
    expect(isAcceptedInspect('not valid')).toBe(false);
    expect(isAcceptedInspect('GHIJKL')).toBe(false);
    expect(isAcceptedInspect('')).toBe(false);
  });
});

describe('renderPrice (single-item card)', () => {
  // The API has always returned a price with a looked-up item; the card simply never drew it.
  // Formatting and the wording of what it rests on belong to inventory.js (they are its globals
  // on the shared page), so they are sentinels here: this file owns only that the card asks and
  // shows the answers.
  beforeEach(() => {
    global.formatPriceCents = jest.fn(cents => `FMT:${cents}`);
    global.describePriceBasis = jest.fn(price => `BASIS:${price.basis}`);
  });

  const makePriceEl = () => document.createElement('span');

  test('shows the value, and beside it what the value rests on', () => {
    const el = makePriceEl();
    const basis = makePriceEl();
    renderPrice(el, { value: 4288, basis: 'sale' }, basis);
    expect(el.textContent).toBe('FMT:4288');
    expect(basis.textContent).toBe('BASIS:sale');
    // Said in the open, so the figure is not something to hover or tab to.
    expect(el.hasAttribute('data-label')).toBe(false);
    expect(el.hasAttribute('tabindex')).toBe(false);
  });

  test('marks an approximate value with a leading "~"', () => {
    const el = makePriceEl();
    renderPrice(el, { value: 4288, basis: 'nearest-wear-listing', approximate: true }, makePriceEl());
    expect(el.textContent).toBe('~FMT:4288');
  });

  test('a zero price is still a price', () => {
    const el = makePriceEl();
    renderPrice(el, { value: 0, basis: 'sale' }, makePriceEl());
    expect(el.textContent).toBe('FMT:0');
  });

  test.each([
    ['no price object', null],
    ['undefined', undefined],
    ['a price with no value', { basis: 'sale' }]
  ])('%s leaves the figure and its explanation empty', (_label, price) => {
    const el = makePriceEl();
    const basis = makePriceEl();
    renderPrice(el, price, basis);
    expect(el.textContent).toBe('');
    expect(basis.textContent).toBe('');
    expect(global.formatPriceCents).not.toHaveBeenCalled();
  });

  test('an unpriced item clears a price left by the card it replaced', () => {
    const el = makePriceEl();
    const basis = makePriceEl();
    renderPrice(el, { value: 4288, basis: 'sale' }, basis);
    renderPrice(el, null, basis);
    expect(el.textContent).toBe('');
    expect(basis.textContent).toBe('');
  });

  test('a card template without a price slot, or without room for the explanation, is tolerated', () => {
    expect(() => renderPrice(null, { value: 1 })).not.toThrow();
    expect(() => renderPrice(makePriceEl(), { value: 1, basis: 'sale' })).not.toThrow();
  });
});

describe('submitSearch with input that is neither an item nor a profile', () => {
  let textbox;

  beforeEach(() => {
    textbox = document.createElement('input');
    textbox.reportValidity = jest.fn();
    document.body.appendChild(textbox);
    __setControls({ textbox, button: document.createElement('button') });
    document.body.className = 'pre-search';
    delete window.SkinInventory;
    delete window.__pendingSearch;
  });

  test('leaves what was typed in the box so it can be corrected', () => {
    // This used to replace the input with the error message, throwing away a half-pasted link.
    textbox.value = 'steam://run/730//+csgo_econ_action_preview S123A';
    submitSearch(textbox.value);
    expect(textbox.value).toBe('steam://run/730//+csgo_econ_action_preview S123A');
  });

  test('reports the problem through the field\'s own validity', () => {
    textbox.value = 'not a link!';
    submitSearch(textbox.value);
    expect(textbox.validationMessage).toBe('Not a valid inspect link or Steam profile');
    expect(textbox.validity.customError).toBe(true);
    expect(textbox.reportValidity).toHaveBeenCalledTimes(1);
  });

  test('does not start a search or leave the landing layout', () => {
    submitSearch('not a link!');
    expect(window.__pendingSearch).toBeUndefined();
    expect(document.body.classList.contains('pre-search')).toBe(true);
  });

  test('a later valid search clears the rejection', () => {
    submitSearch('not a link!');
    expect(textbox.validity.customError).toBe(true);

    submitSearch('76561198000000001', true); // fromHistory: no pushState
    expect(textbox.validity.customError).toBe(false);
    expect(textbox.validationMessage).toBe('');
    expect(window.__pendingSearch).toBe('76561198000000001');
  });
});

describe('what the search box was given, for the count', () => {
  let noted;

  beforeEach(() => {
    noted = window.__tally = new Set();
    const textbox = document.createElement('input');
    textbox.reportValidity = jest.fn();
    __setControls({ textbox, button: document.createElement('button') });
    window.scrollTo = jest.fn();
    window.SkinInventory = { run: jest.fn() };
  });
  afterEach(() => { delete window.__tally; delete window.SkinInventory; history.replaceState(null, '', '/'); });

  test.each([
    ['search.profile', '76561198000000001'],
    ['search.profile', 'https://steamcommunity.com/id/somebody'],
    ['search.profile', 'steamcommunity.com/profiles/76561198000000001'],
    ['search.name', 'somebody'],
    ['search.name', '12345678'],
    ['search.unreadable.words', 'ak-47 fire serpent'],
    ['search.unreadable.link', 'https://example.com/somebody'],
    ['search.unreadable.link', 'steam://run/730//+csgo_econ_action_preview S123A'],
    ['search.unreadable.other', 'some.body!'],
  ])('is %s, and not what it was: %s', (name, typed) => {
    submitSearch(typed);
    expect([...noted]).toEqual([name]);
  });

  test('going back to one is not another search', () => {
    submitSearch('somebody', true);
    expect([...noted]).toEqual([]);
  });

  test('an empty box was given nothing', () => {
    submitSearch('  ');
    expect([...noted]).toEqual([]);
  });
});

describe('renderFloat (single-item card)', () => {
  const card = () => {
    const el = document.createElement('div');
    el.innerHTML = '<span class="card-wear-pill"></span><div class="card-float"></div><span class="card-float-bar-slot"></span>'
      + '<div class="card-zones"><i>FN</i><i>MW</i><i>FT</i><i>WW</i><i>BS</i></div><div class="card-range"></div>';
    return el;
  };
  beforeEach(() => {
    global.buildWearPill = jest.fn(() => Object.assign(document.createElement('span'), { className: 'wear-pill fn' }));
    global.buildFloatBar = jest.fn((wear, paint, ranges) => Object.assign(document.createElement('span'), { className: ranges ? 'bar ranged' : 'bar' }));
  });
  afterEach(() => { global.floatRanges = null; });

  test('opened before the ranges have loaded, it is given its range when they land', () => {
    global.floatRanges = null;
    const c = card();
    renderFloat(c, { paintwear_float: 0.012, paintindex: 418 });
    expect(c.querySelector('.card-range').textContent).toBe('');
    expect(c.querySelector('.bar').classList.contains('ranged')).toBe(false);

    global.floatRanges = { 418: [0, 0.08] };
    document.dispatchEvent(new Event('float-ranges'));
    expect(c.querySelector('.card-range').textContent).toBe('This skin can be anywhere from 0 to 0.08.');
    expect(c.querySelector('.bar').classList.contains('ranged')).toBe(true);
  });

  test('a skin that can be anything from 0 to 1 is not told so, though its bar still has the range', () => {
    global.floatRanges = { 44: [0, 1] };
    const c = card();
    renderFloat(c, { paintwear_float: 0.3, paintindex: 44 });
    expect(c.querySelector('.card-range').textContent).toBe('');
    expect(c.querySelector('.bar').classList.contains('ranged')).toBe(true);
  });

  test('drawn with the ranges in hand, it is not drawn again', () => {
    global.floatRanges = { 418: [0, 0.08] };
    const c = card();
    renderFloat(c, { paintwear_float: 0.012, paintindex: 418 });
    buildFloatBar.mockClear();
    document.dispatchEvent(new Event('float-ranges'));
    expect(buildFloatBar).not.toHaveBeenCalled();
  });
});
