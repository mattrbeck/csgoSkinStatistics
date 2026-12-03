/**
 * Tests for inventory.js - exercises the real functions exported by the module (not copies),
 * so a regression in wwwroot/inventory.js fails the suite.
 */

const decals = require('../wwwroot/decals.js');
// inventory.js reads these as globals in the browser, where decals.js is an earlier <script>.
global.rarityColorOf = decals.rarityColorOf;
global.decalsValueCents = decals.decalsValueCents;

const {
  uint32ToFloat32,
  getWearFromFloat,
  getRarityFromNumber,
  getRarityValue,
  sortItems,
  rarityTierOf,
  rarityCounts,
  viewStateParams,
  viewStateQuery,
  parseViewState,
  wearMatchingRange,
  filterItems,
  hasNoFloat,
  stackKey,
  stackItems,
  validateSteamId,
  extractSteamIdFromInput
} = require('../wwwroot/inventory.js');

describe('Inventory Utility Functions', () => {
  test('uint32ToFloat32 should convert correctly', () => {
    expect(uint32ToFloat32(1065353216)).toBeCloseTo(1.0);
    expect(uint32ToFloat32(1056964608)).toBeCloseTo(0.5);
  });

  test('getWearFromFloat should categorize wear correctly', () => {
    expect(getWearFromFloat(0.06)).toBe('Factory New');
    expect(getWearFromFloat(0.10)).toBe('Minimal Wear');
    expect(getWearFromFloat(0.25)).toBe('Field-Tested');
    expect(getWearFromFloat(0.40)).toBe('Well-Worn');
    expect(getWearFromFloat(0.50)).toBe('Battle-Scarred');
  });

  test('getWearFromFloat boundaries are exclusive upper bounds', () => {
    expect(getWearFromFloat(0.07)).toBe('Minimal Wear');
    expect(getWearFromFloat(0.15)).toBe('Field-Tested');
    expect(getWearFromFloat(0.38)).toBe('Well-Worn');
    expect(getWearFromFloat(0.45)).toBe('Battle-Scarred');
  });

  test('getRarityFromNumber should return correct rarities', () => {
    expect(getRarityFromNumber(1)).toBe('Consumer Grade');
    expect(getRarityFromNumber(3)).toBe('Mil-Spec Grade');
    expect(getRarityFromNumber(4)).toBe('Restricted');
    expect(getRarityFromNumber(6)).toBe('Covert');
    expect(getRarityFromNumber(99)).toBe('Unknown');
  });
});

describe('Inventory Item Sorting', () => {
  test('getRarityValue should return correct numeric values', () => {
    expect(getRarityValue('Consumer Grade')).toBe(1);
    expect(getRarityValue('Restricted')).toBe(4);
    expect(getRarityValue('Covert')).toBe(6);
    expect(getRarityValue('Extraordinary')).toBe(7);
    expect(getRarityValue('Contraband')).toBe(8);
    expect(getRarityValue('Unknown')).toBe(0);
  });

  // Matches the in-game inventory sort: Covert < Extraordinary (knives/gloves) < Contraband (Howl).
  test('top rarities sort in in-game order', () => {
    expect(getRarityValue('Extraordinary')).toBeGreaterThan(getRarityValue('Covert'));
    expect(getRarityValue('Contraband')).toBeGreaterThan(getRarityValue('Extraordinary'));
  });

  test('getRarityValue should rank sticker/music/agent tiers by their color', () => {
    expect(getRarityValue('High Grade')).toBeGreaterThan(getRarityValue('Industrial Grade'));
    expect(getRarityValue('High Grade')).toBe(getRarityValue('Mil-Spec Grade'));
    expect(getRarityValue('Remarkable')).toBe(getRarityValue('Restricted'));
    expect(getRarityValue('Exotic')).toBe(getRarityValue('Classified'));
    expect(getRarityValue('Master')).toBe(getRarityValue('Covert'));
  });

  test('sortItems should sort by rarity correctly', () => {
    const items = [
      { originalIndex: 0, steamData: { name: 'Item A', rarity: 'Consumer Grade' }, detailedData: null },
      { originalIndex: 1, steamData: { name: 'Item B', rarity: 'Covert' }, detailedData: null },
      { originalIndex: 2, steamData: { name: 'Item C', rarity: 'Restricted' }, detailedData: null }
    ];

    const sorted = sortItems(items, 'rarity', 'desc');

    expect(sorted[0].steamData.rarity).toBe('Covert');
    expect(sorted[1].steamData.rarity).toBe('Restricted');
    expect(sorted[2].steamData.rarity).toBe('Consumer Grade');
  });

  test('sortItems should sort by name correctly', () => {
    const items = [
      { originalIndex: 0, steamData: { name: 'Zebra Gun' }, detailedData: null },
      { originalIndex: 1, steamData: { name: 'Alpha Gun' }, detailedData: null },
      { originalIndex: 2, steamData: { name: 'Beta Gun' }, detailedData: null }
    ];

    const sorted = sortItems(items, 'name', 'asc');

    expect(sorted.map(i => i.steamData.name)).toEqual(['Alpha Gun', 'Beta Gun', 'Zebra Gun']);
  });

  test('name sort should ignore the leading provenance prefixes', () => {
    const items = [
      { originalIndex: 0, steamData: { name: 'StatTrak™ AK-47 | Redline' }, detailedData: null },
      { originalIndex: 1, steamData: { name: 'M4A1-S | Hyper Beast' }, detailedData: null },
      { originalIndex: 2, steamData: { name: '★ Bayonet | Fade' }, detailedData: null },
      { originalIndex: 3, steamData: { name: 'Souvenir AWP | Safari Mesh' }, detailedData: null }
    ];

    const sorted = sortItems(items, 'name', 'asc');

    expect(sorted.map(i => i.steamData.name)).toEqual([
      'StatTrak™ AK-47 | Redline', // ak
      'Souvenir AWP | Safari Mesh', // awp
      '★ Bayonet | Fade',           // bayonet
      'M4A1-S | Hyper Beast'        // m4
    ]);
  });

  test('float sort should sink items without a float in both directions', () => {
    const items = [
      { originalIndex: 0, steamData: { name: 'Mid' }, detailedData: { paintindex: 44, paintwear: 1036831949 } },  // 0.1
      { originalIndex: 1, steamData: { name: 'Unanalyzed' }, detailedData: null },
      { originalIndex: 2, steamData: { name: 'High' }, detailedData: { paintindex: 44, paintwear: 1060320051 } }, // 0.7
      { originalIndex: 3, steamData: { name: 'Medal' }, detailedData: { paintindex: 0, paintwear: 0 } },
      { originalIndex: 4, steamData: { name: 'Zero' }, detailedData: { paintindex: 44, paintwear: 0 } }           // 0.0
    ];

    const asc = sortItems(items, 'float', 'asc').map(i => i.steamData.name);
    expect(asc.slice(0, 3)).toEqual(['Zero', 'Mid', 'High']);
    expect(asc.slice(3).sort()).toEqual(['Medal', 'Unanalyzed']);

    const desc = sortItems(items, 'float', 'desc').map(i => i.steamData.name);
    expect(desc.slice(0, 3)).toEqual(['High', 'Mid', 'Zero']);
    expect(desc.slice(3).sort()).toEqual(['Medal', 'Unanalyzed']);
  });
});

describe('Inventory Filtering', () => {
  const base = {
    rarities: [], wear: '', floatMin: null, floatMax: null, hideCommemorative: false,
    search: '', type: '', star: false, stattrak: false, souvenir: false, special: false
  };

  test('should filter by rarity correctly', () => {
    const items = [
      { steamData: { rarity: 'Consumer Grade' }, detailedData: null },
      { steamData: { rarity: 'Covert' }, detailedData: null },
      { steamData: { rarity: 'Consumer Grade' }, detailedData: null }
    ];

    const filtered = filterItems(items, { ...base, rarities: ['consumer'] });

    expect(filtered).toHaveLength(2);
    expect(filtered.every(item => item.steamData.rarity === 'Consumer Grade')).toBe(true);
  });

  test('a rarity tier is a colour: every name drawn in it matches', () => {
    const items = [
      { steamData: { rarity: 'Covert' }, detailedData: null },         // red weapon
      { steamData: { rarity: 'Extraordinary' }, detailedData: null },  // red knife
      { steamData: { rarity: 'Master' }, detailedData: null },         // red agent
      { steamData: { rarity: 'Classified' }, detailedData: null },
      { steamData: { rarity: 'Mil-Spec Grade' }, detailedData: null },
      { steamData: {}, detailedData: null }                            // no rarity at all
    ];

    expect(filterItems(items, { ...base, rarities: ['covert'] })).toHaveLength(3);
    // Several tiers are a union, not an intersection.
    expect(filterItems(items, { ...base, rarities: ['covert', 'milspec'] })).toHaveLength(4);
    // With none chosen nothing is filtered, the item without a rarity included.
    expect(filterItems(items, { ...base, rarities: [] })).toHaveLength(6);
  });

  test('should filter by wear correctly', () => {
    const items = [
      { steamData: { wear: 'Factory New' }, detailedData: null },
      { steamData: { wear: 'Field-Tested' }, detailedData: null },
      { steamData: { wear: 'Factory New' }, detailedData: null }
    ];

    const filtered = filterItems(items, { ...base, wear: 'Factory New' });

    expect(filtered).toHaveLength(2);
    expect(filtered.every(item => item.steamData.wear === 'Factory New')).toBe(true);
  });

  test('should filter by float range correctly', () => {
    const items = [
      { steamData: { wear: 'Factory New' }, detailedData: { paintindex: 44, paintwear: 1036831949 } }, // 0.1
      { steamData: { wear: 'Field-Tested' }, detailedData: { paintindex: 44, paintwear: 1060320051 } }, // 0.7
      { steamData: { wear: 'Minimal Wear' }, detailedData: { paintindex: 44, paintwear: 1028443341 } }  // 0.05
    ];

    const filtered = filterItems(items, { ...base, floatMin: 0.08, floatMax: 0.5 });

    expect(filtered).toHaveLength(1);
    expect(filtered[0].steamData.wear).toBe('Factory New');
  });

  test('attribute chips should AND together (StatTrak knives match the star and ST chips)', () => {
    const items = [
      { steamData: { name: '★ StatTrak™ Karambit | Doppler', item_type: 'Knife' }, detailedData: null },
      { steamData: { name: '★ Karambit | Fade', item_type: 'Knife' }, detailedData: null },
      { steamData: { name: 'StatTrak™ AK-47 | Redline', item_type: 'Rifle' }, detailedData: null }
    ];

    const starAndSt = filterItems(items, { ...base, star: true, stattrak: true });
    expect(starAndSt).toHaveLength(1);
    expect(starAndSt[0].steamData.name).toBe('★ StatTrak™ Karambit | Doppler');

    // GC-detected StatTrak counts even when the Steam name lacks the prefix
    const gcStattrak = filterItems(
      [{ steamData: { name: 'Music Kit | Some Artist' }, detailedData: { stattrak: true } }],
      { ...base, stattrak: true });
    expect(gcStattrak).toHaveLength(1);
  });

  test('text search matches across normalized tokens, order-independent', () => {
    const items = [
      { steamData: { name: '★ Specialist Gloves | Crimson Kimono' }, detailedData: null },
      { steamData: { name: 'AK-47 | Redline' }, detailedData: null }
    ];

    expect(filterItems(items, { ...base, search: 'gloves crimson' })).toHaveLength(1);
    expect(filterItems(items, { ...base, search: 'redline' })).toHaveLength(1);
    expect(filterItems(items, { ...base, search: 'nonexistent' })).toHaveLength(0);
  });

  test('should filter by item type', () => {
    const items = [
      { steamData: { name: 'AK-47 | Redline', item_type: 'Rifle' }, detailedData: null },
      { steamData: { name: 'Sticker | Crown (Foil)', item_type: 'Sticker' }, detailedData: null },
      { steamData: { name: 'Mystery Item' }, detailedData: null } // no item_type -> Other
    ];

    expect(filterItems(items, { ...base, type: 'Rifle' })).toHaveLength(1);
    expect(filterItems(items, { ...base, type: 'Other' })).toHaveLength(1);
    expect(filterItems(items, { ...base, type: '' })).toHaveLength(3);
  });

  test('should hide commemorative items correctly', () => {
    const link = 'steam://run/730//+csgo_econ_action_preview 00AB';
    const items = [
      { steamData: { rarity: 'Consumer Grade', inspect_link: link }, detailedData: { paintindex: 0 } },  // commemorative
      { steamData: { rarity: 'Covert', inspect_link: link }, detailedData: { paintindex: 179 } }          // real skin
    ];

    const filtered = filterItems(items, { ...base, hideCommemorative: true });

    expect(filtered).toHaveLength(1);
    expect(filtered[0].detailedData.paintindex).toBe(179);
  });

  describe('items without a float', () => {
    const link = 'steam://run/730//+csgo_econ_action_preview 00AB';
    const medal = { steamData: { name: 'Service Medal', inspect_link: link }, detailedData: { paintindex: 0 } };
    const crate = { steamData: { name: 'Kilowatt Case', inspect_link: null }, detailedData: null };
    const skin = { steamData: { name: 'AK-47 | Redline', inspect_link: link }, detailedData: { paintindex: 282 } };
    const pending = { steamData: { name: 'AWP | Asiimov', inspect_link: link }, detailedData: null };

    test('hasNoFloat: decoded paint-less items, and items that can never be decoded', () => {
      expect(hasNoFloat(medal)).toBe(true);
      expect(hasNoFloat(crate)).toBe(true);
      expect(hasNoFloat(skin)).toBe(false);
    });

    test('hasNoFloat: an item still awaiting analysis is not assumed float-less', () => {
      // It may well turn out to be a skin; hiding it now would make it pop in later.
      expect(hasNoFloat(pending)).toBe(false);
    });

    test('the default filter hides both kinds and keeps the rest', () => {
      const shown = filterItems([medal, crate, skin, pending], { ...base, hideCommemorative: true });
      expect(shown).toEqual([skin, pending]);
    });

    test('"Show items without a float" brings both kinds back', () => {
      const shown = filterItems([medal, crate, skin, pending], { ...base, hideCommemorative: false });
      expect(shown).toHaveLength(4);
    });
  });
});

describe('Stacking identical items', () => {
  const link = 'steam://run/730//+csgo_econ_action_preview 00AB';
  let nextIndex = 0;
  const entry = (steamData, detailedData = null) =>
    ({ originalIndex: nextIndex++, steamData, detailedData });

  // Nothing to decode at all: a case, a key, a capsule.
  const crate = (extra = {}) => entry({
    name: 'Kilowatt Case', market_name: 'Kilowatt Case', type: 'Base Grade Container',
    icon_url: 'crate-icon', inspect_link: null, price: { value: 85 }, ...extra
  });
  // Inspectable but plain once decoded: an unapplied sticker is its own sticker and nothing else.
  const sticker = (decoded = {}) => entry(
    { name: 'Sticker | Crown (Foil)', type: 'Sticker', icon_url: 'crown', inspect_link: link, price: { value: 90000 } },
    { defindex: 1209, paintindex: 0, paintwear: 0, stickers: [{ slot: 0, sticker_id: 60 }], keychains: [], ...decoded });
  const decodedPlain = (name, decoded = {}) => entry(
    { name, type: 'x', icon_url: name, inspect_link: link },
    { defindex: 1, paintindex: 0, paintwear: 0, stickers: [], keychains: [], ...decoded });

  beforeEach(() => { nextIndex = 0; });

  test('copies with no inspect link stack, and the stack carries its count', () => {
    const stacked = stackItems([crate(), crate(), crate()]);
    expect(stacked).toHaveLength(1);
    expect(stacked[0].stackCount).toBe(3);
  });

  test('the earliest copy in Steam order represents the stack, wherever it sits in the list', () => {
    const [first, second, third] = [crate(), crate(), crate()];
    expect(stackItems([first, second, third])[0]).toBe(first);
    // Handed over in another order, the count is the same and nothing is lost.
    const reordered = stackItems([third, first, second]);
    expect(reordered).toHaveLength(1);
    expect(reordered[0].stackCount).toBe(3);
  });

  test('different items do not stack with each other', () => {
    const stacked = stackItems([
      crate(), crate({ name: 'Revolution Case', market_name: 'Revolution Case', icon_url: 'rev' }), crate()
    ]);
    expect(stacked.map(s => [s.steamData.name, s.stackCount]))
      .toEqual([['Kilowatt Case', 2], ['Revolution Case', 1]]);
  });

  test('a trade-held copy stacks with the rest despite its own class and instance ids', () => {
    // Steam mints a new instanceid for the "tradable after" line; it is still the same case.
    const stacked = stackItems([
      crate({ classid: '1', instanceid: '0' }), crate({ classid: '1', instanceid: '77' })
    ]);
    expect(stacked).toHaveLength(1);
  });

  test('decoded items with nothing of their own stack too', () => {
    const stacked = stackItems([sticker(), sticker()]);
    expect(stacked).toHaveLength(1);
    expect(stacked[0].stackCount).toBe(2);
  });

  test('what is attached is part of the identity', () => {
    // Two agents of one model, one with a patch: not the same item.
    const bare = decodedPlain('Agent');
    const patched = decodedPlain('Agent', { stickers: [{ slot: 0, sticker_id: 4550 }] });
    expect(stackItems([bare, patched])).toHaveLength(2);
  });

  test.each([
    ['a painted item (float and pattern)', { paintindex: 282, paintwear: 1047540363 }],
    ['a vanilla knife, which still has a wear', { paintindex: 0, paintwear: 1047540363 }],
    ['a StatTrak counter', { stattrak: true }],
    ['a rare-pattern label', { special: 'Ruby' }],
    ['a charm, which carries its own pattern', { keychains: [{ sticker_id: 1, pattern: 4242 }] }]
  ])('%s never stacks', (_label, decoded) => {
    const a = decodedPlain('Thing', decoded);
    const b = decodedPlain('Thing', decoded);
    expect(stackKey(a)).toBeNull();
    expect(stackItems([a, b])).toHaveLength(2);
  });

  test('an inspectable item still awaiting analysis stands alone until it is known to be plain', () => {
    const pending = () => entry({ name: 'Sticker | Crown (Foil)', inspect_link: link }, null);
    const [a, b] = [pending(), pending()];
    expect(stackKey(a)).toBeNull();
    expect(stackItems([a, b])).toHaveLength(2);
  });

  test('unique items pass through in order with a count of 1', () => {
    const skin = entry({ name: 'AK-47 | Redline', inspect_link: link }, { paintindex: 282, paintwear: 5 });
    const [c1, c2] = [crate(), crate()];
    const stacked = stackItems([c1, skin, c2]);
    expect(stacked).toEqual([c1, skin]);
    expect(skin.stackCount).toBe(1);
  });

  test('restacking a smaller list resets the count', () => {
    // A filter change can shrink a stack; the old count must not linger on the representative.
    const [a, b, c] = [crate(), crate(), crate()];
    stackItems([a, b, c]);
    expect(stackItems([a, b])[0].stackCount).toBe(2);
    expect(stackItems([a])[0].stackCount).toBe(1);
  });

  test('a stack sorts by one copy\'s price, the figure its card shows', () => {
    // Forty $0.85 cases are still $0.85 cases: they sort below a $30 skin, not above it.
    const cases = Array.from({ length: 40 }, () => crate());
    const skin = entry({ name: 'AK-47 | Redline', inspect_link: link, price: { value: 3000 } },
      { paintindex: 282, paintwear: 5 });
    const single = crate({ name: 'Revolution Case', icon_url: 'rev', price: { value: 60 } });

    const sorted = sortItems(stackItems([skin, single, ...cases]), 'price', 'desc');

    expect(sorted.map(s => s.steamData.name)).toEqual(['AK-47 | Redline', 'Kilowatt Case', 'Revolution Case']);
  });
});

describe('Steam ID Validation', () => {
  test('should validate correct Steam IDs', () => {
    ['76561198123456789', '76561199000000000', '76561198000000001']
      .forEach(id => expect(validateSteamId(id)).toBe(true));
  });

  test('should reject invalid Steam IDs', () => {
    [
      '123456789',
      '76561187123456789', // wrong prefix
      '765611981234567890', // too long
      '7656119812345678', // too short
      'invalid',
      ''
    ].forEach(id => expect(validateSteamId(id)).toBe(false));
  });

  test('should extract Steam ID from profile URLs', () => {
    const cases = [
      ['https://steamcommunity.com/profiles/76561198123456789', '76561198123456789'],
      ['steamcommunity.com/profiles/76561198123456789', '76561198123456789'],
      ['76561198123456789', '76561198123456789'],
      ['https://steamcommunity.com/id/customurl', null],
      ['invalid', null]
    ];

    cases.forEach(([input, expected]) => expect(extractSteamIdFromInput(input)).toBe(expected));
  });
});

describe('rarityTierOf', () => {
  test.each([
    ['Contraband', 'contraband'],
    ['Covert', 'covert'],
    ['Extraordinary', 'covert'],
    ['Exotic', 'classified'],
    ['Remarkable', 'restricted'],
    ['High Grade', 'milspec'],
    ['Industrial Grade', 'industrial'],
    ['Base Grade', 'consumer'],
    ['Stock', 'stock'],
  ])('%s is drawn in the %s tier', (rarity, tier) => {
    expect(rarityTierOf(rarity)).toBe(tier);
  });

  test('an item with no rarity is in no tier', () => {
    expect(rarityTierOf(undefined)).toBeNull();
    expect(rarityTierOf('')).toBeNull();
    expect(rarityTierOf('Unknown')).toBeNull();
  });
});

describe('rarityCounts', () => {
  const link = 'steam://rungame/730/0/+csgo_econ_action_preview%20ABC';
  const items = [
    { steamData: { rarity: 'Covert', inspect_link: link }, detailedData: { paintindex: 44 } },
    { steamData: { rarity: 'Extraordinary', inspect_link: link }, detailedData: null },  // not yet looked up
    { steamData: { rarity: 'Base Grade' }, detailedData: null },                          // a case
    { steamData: { rarity: 'Base Grade' }, detailedData: null },
    { steamData: { rarity: 'Consumer Grade', inspect_link: link }, detailedData: { paintindex: 0 } },  // a medal
    { steamData: { rarity: 'Consumer Grade', inspect_link: link }, detailedData: { paintindex: 3 } },
    { steamData: {}, detailedData: null },                                                // no rarity
  ];
  const count = (counts, tier) => counts.get(tier) && counts.get(tier).count;

  test('counts every item while items without a float are shown', () => {
    const counts = rarityCounts(items, false);
    expect(count(counts, 'covert')).toBe(2);
    expect(count(counts, 'consumer')).toBe(4);
    expect(counts.size).toBe(2);
  });

  test('leaves out what the no-float toggle is hiding, so a count is what choosing it shows', () => {
    const counts = rarityCounts(items, true);
    expect(count(counts, 'covert')).toBe(2);   // an item still being looked up stays counted
    expect(count(counts, 'consumer')).toBe(1);
    // The count the grid would show for the same choice.
    const filters = { hideCommemorative: true, rarities: ['consumer'], search: '', floatMin: null, floatMax: null };
    expect(filterItems(items, filters)).toHaveLength(1);
  });

  test('a tier that is hidden entirely is still known, with its names, at zero', () => {
    const cases = items.filter(i => i.steamData.rarity === 'Base Grade');
    const counts = rarityCounts(cases, true);
    expect(count(counts, 'consumer')).toBe(0);
    expect([...counts.get('consumer').names]).toEqual(['Base Grade']);
  });
});

describe('sorting by applied sticker value', () => {
  const item = (name, stickers, keychains) => ({
    originalIndex: 0, steamData: { name }, detailedData: stickers === undefined ? null : { stickers, keychains }
  });
  const items = [
    item('cheap', [{ price: 120 }]),
    item('unanalysed'),
    item('dear', [{ price: 85000 }, { price: 950 }], [{ price: 1400 }]),
    item('unpriced', [{ name: 'no price known' }]),
  ];
  const names = sorted => sorted.map(i => i.steamData.name);

  test('dearest first, with nothing-priced items last', () => {
    expect(names(sortItems(items, 'applied', 'desc')).slice(0, 2)).toEqual(['dear', 'cheap']);
  });

  test('and still last when the order is flipped', () => {
    const sorted = names(sortItems(items, 'applied', 'asc'));
    expect(sorted.slice(0, 2)).toEqual(['cheap', 'dear']);
    expect(sorted.slice(2).sort()).toEqual(['unanalysed', 'unpriced']);
  });
});

describe('the view in the URL', () => {
  const defaults = () => parseViewState('?q=someone');

  test('the default view adds nothing to the URL', () => {
    const { sort, filters, showPrices } = defaults();
    expect(sort).toEqual({ field: 'rarity', order: 'desc' });
    expect(showPrices).toBe(false);
    expect(viewStateParams(sort, filters, showPrices)).toEqual([]);
    expect(viewStateQuery(sort, filters, showPrices)).toBe('');
  });

  test('only what differs from the default is written', () => {
    const { sort, filters } = defaults();
    sort.field = 'float';
    sort.order = 'asc'; // float's own default direction: not worth saying
    filters.rarities = ['milspec', 'covert']; // clicked in this order
    filters.type = 'Sniper Rifle';
    filters.search = 'dragon lore';
    filters.star = true;
    filters.special = true;
    filters.hideCommemorative = false;

    expect(viewStateQuery(sort, filters, true)).toBe(
      '&sort=float&rarity=covert.milspec&type=Sniper%20Rifle&name=dragon%20lore&is=star.special&nofloat=1&prices=1');
  });

  test('a flipped order is written, for the default sort too', () => {
    const { sort, filters } = defaults();
    sort.order = 'asc';
    expect(viewStateQuery(sort, filters, false)).toBe('&order=asc');
  });

  test('a wear condition is written as itself, any other float range as numbers', () => {
    const { sort, filters } = defaults();
    Object.assign(filters, { wear: 'Minimal Wear', floatMin: 0.07, floatMax: 0.15 });
    expect(viewStateQuery(sort, filters, false)).toBe('&wear=mw');

    Object.assign(filters, { wear: '', floatMin: 0.1, floatMax: null });
    expect(viewStateQuery(sort, filters, false)).toBe('&float=0.1-');

    Object.assign(filters, { floatMin: null, floatMax: 0.3333 });
    expect(viewStateQuery(sort, filters, false)).toBe('&float=-0.333');
  });

  test('what is written reads back as the same view', () => {
    const { sort, filters } = defaults();
    Object.assign(sort, { field: 'price', order: 'asc' });
    Object.assign(filters, {
      rarities: ['contraband', 'classified'], type: 'Rifle', floatMin: 0.02, floatMax: 0.6,
      search: 'ak 47', stattrak: true, hideCommemorative: false,
    });

    const back = parseViewState('?q=someone' + viewStateQuery(sort, filters, true));

    expect(back.sort).toEqual(sort);
    expect(back.filters).toEqual(filters);
    expect(back.showPrices).toBe(true);
  });

  test('a sort starts in its own direction unless the link says otherwise', () => {
    expect(parseViewState('?sort=name').sort).toEqual({ field: 'name', order: 'asc' });
    expect(parseViewState('?sort=price').sort).toEqual({ field: 'price', order: 'desc' });
    expect(parseViewState('?sort=price&order=asc').sort).toEqual({ field: 'price', order: 'asc' });
    expect(parseViewState('?sort=applied').sort).toEqual({ field: 'applied', order: 'desc' });
  });

  test('a wear in the link brings its float range with it', () => {
    const { filters } = parseViewState('?wear=ft');
    expect(filters.wear).toBe('Field-Tested');
    expect(filters.floatMin).toBeCloseTo(0.15);
    expect(filters.floatMax).toBeCloseTo(0.38);
  });

  test('a float range that is exactly a wear condition selects it', () => {
    expect(parseViewState('?float=0-0.07').filters.wear).toBe('Factory New');
    expect(parseViewState('?float=0-0.08').filters.wear).toBe('');
  });

  test('the name is normalised the way typing it is', () => {
    expect(parseViewState('?name=' + encodeURIComponent('★ Mjölnir | AK-47')).filters.search).toBe('mjolnir ak 47');
  });

  test.each([
    ['?sort=constructor', f => f.sort.field, 'rarity'],
    ['?sort=__proto__', f => f.sort.field, 'rarity'],
    ['?order=sideways', f => f.sort.order, 'desc'],
    ['?rarity=mythic.covert.covert', f => f.filters.rarities, ['covert']],
    ['?wear=xx', f => f.filters.wear, ''],
    ['?float=9-2', f => [f.filters.floatMin, f.filters.floatMax], [null, null]],
    ['?float=0.5-0.2', f => [f.filters.floatMin, f.filters.floatMax], [null, null]],
    ['?float=-', f => [f.filters.floatMin, f.filters.floatMax], [null, null]],
    ['?float=abc', f => [f.filters.floatMin, f.filters.floatMax], [null, null]],
    ['?is=shiny.star', f => [f.filters.star, f.filters.special], [true, false]],
    // No item is both; the chips never allow the pair either.
    ['?is=stattrak.souvenir', f => [f.filters.stattrak, f.filters.souvenir], [true, false]],
    ['?nofloat=yes', f => f.filters.hideCommemorative, true],
    ['?prices=true', f => f.showPrices, false],
  ])('%s is ignored rather than obeyed', (search, read, expected) => {
    expect(read(parseViewState(search))).toEqual(expected);
  });

  test('wearMatchingRange', () => {
    expect(wearMatchingRange(0.38, 0.45)).toBe('Well-Worn');
    expect(wearMatchingRange(0.38, null)).toBe('');
    expect(wearMatchingRange(null, null)).toBe('');
    expect(wearMatchingRange(0.2, 0.3)).toBe('');
  });
});
