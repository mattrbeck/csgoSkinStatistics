/**
 * Items Steam gives no inspect link - cases, capsules, keys, passes.
 *
 * /api/inventory used to drop these, which left roughly a third of a typical inventory out of the
 * grid and out of its total value. It now sends them with `inspect_link: null`, and the page has
 * to treat that as "complete as it stands" rather than "not analysed yet":
 *
 *  - they never join the analysis queue (there is no link to send to /api),
 *  - the progress bar counts only what can be analysed, so it can actually finish,
 *  - they are valued in the total, and
 *  - they sit behind "Show items without a float" with the other float-less items.
 *
 * This drives the real page: index.html's body, the real <inventory-item> element and the real
 * analyzeInventory, with only the network stubbed. The queue lives in module state that nothing
 * exports, so the honest way to assert "this item was not queued" is to watch what gets fetched.
 */

const fs = require('fs');
const path = require('path');

const INDEX_HTML = fs.readFileSync(
  path.join(__dirname, '..', 'wwwroot', 'index.html'), 'utf8');
const BODY_HTML = INDEX_HTML.match(/<body[^>]*>([\s\S]*)<\/body>/)[1];

const OWNER = '76561198000000001';
const LINK = 'steam://run/730//+csgo_econ_action_preview 00AB12';

// One of each kind the first pass has to tell apart.
const DECODED_SKIN = {
  name: 'AK-47 | Redline', rarity: 'Classified', item_type: 'Rifle', assetid: '1',
  inspect_link: LINK, price: { value: 3000 },
  existing_data: { weapon: 'AK-47', skin: 'Redline', paintindex: 282, paintwear: 1047540363, paintseed: 7 }
};
const CASE = {
  name: 'Kilowatt Case', rarity: 'Base Grade', item_type: 'Container', assetid: '2',
  inspect_link: null, price: { value: 85 }, existing_data: null
};
const UNDECODED_SKIN = {
  name: 'M4A4 | Howl', rarity: 'Contraband', item_type: 'Rifle', assetid: '3',
  inspect_link: LINK + 'FF', price: { value: 500000 }, existing_data: null
};

function json(body, ok = true) {
  return Promise.resolve({ ok, status: ok ? 200 : 500, json: () => Promise.resolve(body) });
}

/** Boot the real page scripts against index.html's body and run one inventory search. */
async function loadInventory(items) {
  document.body.innerHTML = BODY_HTML;
  sessionStorage.clear();

  global.fetch = jest.fn((url) => {
    if (url.startsWith('/api/inventory')) {
      return json({ success: 1, total: items.length, steamid: OWNER, csgo_items: items });
    }
    if (url.startsWith('/api/profile')) return json({ success: 0 });
    if (url.startsWith('/api?')) {
      return json({ weapon: 'M4A4', skin: 'Howl', paintindex: 309, paintwear: 1047540363, paintseed: 3 });
    }
    return json(null, false); // float-ranges.json and anything else
  });

  let inventory;
  jest.isolateModules(() => {
    // The page's scripts share globals; under jest each is its own module, so hand them across.
    const decals = require('../wwwroot/decals.js');
    global.rarityColorOf = decals.rarityColorOf;
    global.buildStickerChips = decals.buildStickerChips;
    global.buildDecalTotal = decals.buildDecalTotal;
    global.setTip = decals.setTip;
    global.setSteamImage = decals.setSteamImage;
    global.STEAM_IMAGE_HOST = decals.STEAM_IMAGE_HOST;
    global.buildSpecialChip = require('../wwwroot/special-chip.js').buildSpecialChip;
    global.enableTooltip = jest.fn();
    global.enableLongPressCopy = jest.fn();
    global.floatRanges = null;
    global.currentOwnerSteamId = OWNER;
    global.formatPriceCents = cents => `$${(cents / 100).toFixed(2)}`;
    global.describePriceBasis = () => '';
    global.WEAR_ABBREVIATIONS = { 'Field-Tested': 'FT' };

    inventory = require('../wwwroot/inventory.js'); // boots initInventory against the body above
    global.uint32ToFloat32 = inventory.uint32ToFloat32;
    global.getWearFromFloat = inventory.getWearFromFloat;
    global.getRarityFromNumber = inventory.getRarityFromNumber;
    global.isKnifeOrGlove = inventory.isKnifeOrGlove;
    if (!customElements.get('inventory-item')) require('../wwwroot/inventory-item.js');
  });

  await inventory.analyzeInventory(OWNER);
  return inventory;
}

const cards = () => [...document.getElementById('inventory-grid').children];
const cardNames = () => cards().map(c => c.shadowRoot.querySelector('[data-field="name"]').textContent);
const analysisFetches = () => global.fetch.mock.calls.filter(([url]) => url.startsWith('/api?'));

function showItemsWithoutAFloat() {
  const box = document.getElementById('show-no-float');
  box.checked = true;
  box.dispatchEvent(new Event('change'));
}

describe('inventory items with no inspect link', () => {
  test('are never sent for analysis', async () => {
    await loadInventory([DECODED_SKIN, CASE, UNDECODED_SKIN]);

    // Exactly one lookup: the undecoded skin. The case has no link, so there is nothing to ask.
    const lookups = analysisFetches();
    expect(lookups).toHaveLength(1);
    expect(lookups[0][0]).toContain(encodeURIComponent(UNDECODED_SKIN.inspect_link).replace(/%20/g, '+'));
  });

  test('do not hold the progress bar short of full', async () => {
    await loadInventory([DECODED_SKIN, CASE, UNDECODED_SKIN]);

    // Two of the three items can be analysed; counting the case would read "2 / 3" forever.
    expect(document.getElementById('progress-text').textContent)
      .toBe('2 / 2 detailed analyses complete');
    expect(document.getElementById('progress-fill').style.width).toBe('100%');
  });

  test('an inventory of nothing but such items finishes without an analysis phase', async () => {
    await loadInventory([CASE, { ...CASE, assetid: '9' }]);

    expect(analysisFetches()).toHaveLength(0);
    expect(document.getElementById('inventory-status').style.display).toBe('none');
  });

  test('count toward the item total and the inventory value', async () => {
    await loadInventory([DECODED_SKIN, CASE, UNDECODED_SKIN]);

    const chips = [...document.getElementById('summary-highlights').children].map(c => c.textContent);
    expect(chips).toContain('3 items');
    // 30.00 + 0.85 + 5,000.00, in the summary's own figure and not among the chips. From $1,000
    // a figure is shown to the dollar.
    expect(document.getElementById('summary-total').textContent).toBe('$5,031');
    expect(document.getElementById('summary-value').hidden).toBe(false);
  });

  test('are hidden with the other float-less items until asked for', async () => {
    await loadInventory([DECODED_SKIN, CASE, UNDECODED_SKIN]);

    expect(cardNames()).toEqual(expect.arrayContaining(['AK-47 | Redline', 'M4A4 | Howl']));
    expect(cardNames()).not.toContain('Kilowatt Case');

    showItemsWithoutAFloat();
    expect(cardNames()).toContain('Kilowatt Case');
    expect(cards()).toHaveLength(3);
  });

  test('render as finished cards: no shimmer, no float or pattern, no inspect button', async () => {
    await loadInventory([DECODED_SKIN, CASE, UNDECODED_SKIN]);
    showItemsWithoutAFloat();

    const card = cards().find(c =>
      c.shadowRoot.querySelector('[data-field="name"]').textContent === 'Kilowatt Case');
    const field = name => card.shadowRoot.querySelector(`[data-field="${name}"]`);

    expect(card.classList.contains('loading')).toBe(false);
    expect(card.classList.contains('loaded')).toBe(true);
    expect(field('float-line').style.display).toBe('none');
    expect(field('pattern').style.display).toBe('none');
    expect(field('inspect-link').style.display).toBe('none');
    // What it does have is still shown: its rarity, its price, and the way to it on Steam.
    expect(field('rarity').textContent).toBe('Base Grade');
    expect(field('pattern-line').style.display).toBe('');
    expect(field('price').textContent).toBe('$0.85');
    expect(field('steam-link').getAttribute('href'))
      .toBe(`https://steamcommunity.com/profiles/${OWNER}/inventory#730_2_2`);
  });

  test('identical copies collapse into one card that carries the count, and the total still values every copy', async () => {
    const copies = Array.from({ length: 12 }, (_, i) => ({ ...CASE, assetid: String(100 + i) }));
    await loadInventory([DECODED_SKIN, ...copies]);
    showItemsWithoutAFloat();

    // Thirteen items, two cards.
    expect(cardNames().sort()).toEqual(['AK-47 | Redline', 'Kilowatt Case']);
    const stack = cards().find(c =>
      c.shadowRoot.querySelector('[data-field="name"]').textContent === 'Kilowatt Case');
    expect(stack.shadowRoot.querySelector('[data-field="stack-count"]').textContent).toBe('×12');
    // The card prices one copy...
    expect(stack.shadowRoot.querySelector('[data-field="price"]').textContent).toBe('$0.85');
    // The skin beside it is a card of one.
    const skin = cards().find(c => c !== stack);
    expect(skin.shadowRoot.querySelector('[data-field="stack-count"]').hidden).toBe(true);

    // ...while the summary counts items, not cards, and its total is every copy's price added
    // up: $30.00 for the skin plus 12 x $0.85. Summing the cards instead would give $30.85.
    const chips = () => [...document.getElementById('summary-highlights').children].map(c => c.textContent);
    expect(chips()).toContain('13 items');
    expect(document.getElementById('summary-total').textContent).toBe('$40.20');
  });

  test('the inventory total does not depend on what is stacked, shown or hidden', async () => {
    const copies = Array.from({ length: 12 }, (_, i) => ({ ...CASE, assetid: String(100 + i) }));
    await loadInventory([DECODED_SKIN, ...copies]);
    const total = () => document.getElementById('summary-total').textContent;

    // Cases hidden behind the default filter: still counted.
    expect(cards()).toHaveLength(1);
    expect(total()).toBe('$40.20');

    // Shown as one stack: unchanged.
    showItemsWithoutAFloat();
    expect(cards()).toHaveLength(2);
    expect(total()).toBe('$40.20');
  });
});

