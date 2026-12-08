/**
 * Tests for decals.js - the rendering helpers shared by the inventory and item pages.
 */

const {
  rarityColorOf, buildWearPill, buildStickerChips, buildFloatBar, steamImageAt, setSteamImage,
  decalsValueCents, buildDecalTotal, buildDecalList
} = require('../wwwroot/decals.js');

// inventory.js's formatter, which decals.js reads as a global in the browser.
global.formatPriceCents = cents => '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

describe('rarityColorOf', () => {
  test('maps known rarities to their Steam colors', () => {
    expect(rarityColorOf('Mil-Spec Grade')).toBe('#4B69FF');
    expect(rarityColorOf('Covert')).toBe('#EB4B4B');
    expect(rarityColorOf('Contraband')).toBe('#E4AE39');
  });

  test('falls back to light gray for unknown rarities', () => {
    expect(rarityColorOf('Nonexistent')).toBe('#B0C3D9');
    expect(rarityColorOf(undefined)).toBe('#B0C3D9');
  });
});

describe('buildWearPill', () => {
  test.each([
    [0.06, 'fn', 'FN'],
    [0.10, 'mw', 'MW'],
    [0.25, 'ft', 'FT'],
    [0.40, 'ww', 'WW'],
    [0.50, 'bs', 'BS']
  ])('float %f -> %s pill', (float, cls, abbr) => {
    const pill = buildWearPill(float);
    expect(pill.className).toBe(`wear-pill ${cls}`);
    expect(pill.textContent).toBe(abbr);
  });

  test('thresholds are exclusive upper bounds', () => {
    expect(buildWearPill(0.07).textContent).toBe('MW');
    expect(buildWearPill(0.15).textContent).toBe('FT');
    expect(buildWearPill(0.45).textContent).toBe('BS');
  });
});

describe('Steam image sizing', () => {
  const ECONOMY = 'https://community.steamstatic.com/economy/image/i0CoZ81Ui0m-9KwlBY1L';
  // The catalog's older sticker art: a plain file, which answers 404 to a size suffix.
  const PLAIN_FILE = 'https://cdn.steamstatic.com/apps/730/icons/econ/stickers/dreamhack/dh_gologo1.9cb84d29.png';

  test('an economy image is asked for at the size of the box, scaled for dense screens', () => {
    expect(steamImageAt(ECONOMY, 80, 60)).toBe(`${ECONOMY}/80fx60f`);
    expect(steamImageAt(ECONOMY, 80, 60, 3)).toBe(`${ECONOMY}/240fx180f`);
    expect(steamImageAt(ECONOMY, 46, 34, 1.5)).toBe(`${ECONOMY}/69fx51f`);
  });

  test('whichever of Steam\'s hosts a URL names, the image is asked of the one that speaks HTTP/2', () => {
    for (const host of ['community.akamai', 'community.cloudflare', 'community.fastly', 'community']) {
      expect(steamImageAt(`https://${host}.steamstatic.com/economy/image/i0CoZ81Ui0m-9KwlBY1L`, 80, 60))
        .toBe(`${ECONOMY}/80fx60f`);
    }
  });

  test('anything that is not a bare economy image URL is left exactly as it is', () => {
    for (const url of [
      PLAIN_FILE,
      `${ECONOMY}/128fx96f`,                                   // already sized
      'https://avatars.steamstatic.com/abcdef_medium.jpg',     // a profile avatar
      'https://example.com/economy/image/abc',                 // not Steam's CDN
      'w.png', '', null, undefined,
    ]) {
      expect(steamImageAt(url, 80, 60)).toBe(url);
    }
  });

  test('setSteamImage offers 1x, 2x and 3x of the slot and falls back to 2x', () => {
    const img = document.createElement('img');
    setSteamImage(img, ECONOMY, 36, 36);

    expect(img.getAttribute('srcset')).toBe(
      `${ECONOMY}/36fx36f 1x, ${ECONOMY}/72fx72f 2x, ${ECONOMY}/108fx108f 3x`);
    expect(img.src).toBe(`${ECONOMY}/72fx72f`);
  });

  test('setSteamImage clears a previous srcset when given an image it cannot size', () => {
    const img = document.createElement('img');
    setSteamImage(img, ECONOMY, 36, 36);
    setSteamImage(img, PLAIN_FILE, 36, 36);

    // A leftover srcset would win over src and keep showing the previous image.
    expect(img.hasAttribute('srcset')).toBe(false);
    expect(img.src).toBe(PLAIN_FILE);
  });
});

describe('buildStickerChips', () => {
  test('renders a chip per sticker and keychain', () => {
    const frag = buildStickerChips(
      [{ name: 'Sticker A', image: 'a.png', wear: 0 }],
      [{ name: 'Charm B', image: 'b.png' }]
    );
    const chips = frag.querySelectorAll('.sticker-chip');
    expect(chips).toHaveLength(2);
    expect(chips[1].classList.contains('charm')).toBe(true);
  });

  test('marks slab charms and shows a placeholder when the image is missing', () => {
    const frag = buildStickerChips([], [{ slab: true, wrapped_sticker: 5 }]);
    const chip = frag.querySelector('.sticker-chip');
    expect(chip.classList.contains('slab')).toBe(true);
    expect(chip.classList.contains('placeholder')).toBe(true);
    expect(chip.textContent).toBe('?');
    expect(chip.getAttribute('aria-label')).toContain('Slab');
  });

  test('sticker art from the economy CDN is fetched chip-sized; plain files are used as they are', () => {
    const economy = 'https://community.steamstatic.com/economy/image/STICKERHASH';
    const plain = 'https://cdn.steamstatic.com/apps/730/icons/econ/stickers/x/y.abc.png';
    const frag = buildStickerChips([{ name: 'New', image: economy }, { name: 'Old', image: plain }], []);
    const [sized, asIs] = frag.querySelectorAll('img');

    // ~75 KB each at full size, for a 20px chip.
    expect(sized.src).toBe(`${economy}/40fx40f`);
    expect(sized.getAttribute('srcset')).toContain(`${economy}/20fx20f 1x`);
    expect(asIs.src).toBe(plain);
    expect(asIs.hasAttribute('srcset')).toBe(false);
  });

  test('surfaces sticker scrape in the label', () => {
    const frag = buildStickerChips([{ name: 'Worn', image: 'w.png', wear: 0.5 }], []);
    expect(frag.querySelector('.sticker-chip').getAttribute('aria-label')).toBe('Worn · 50% worn');
  });
});

describe('applied decal value', () => {
  test('a priced decal says what it costs in its label, after the scrape level', () => {
    const frag = buildStickerChips(
      [{ name: 'Titan', image: 't.png', wear: 0.4, price: 85000 }, { name: 'Unpriced', image: 'u.png' }],
      [{ name: "Lil' Ava", image: 'a.png', price: 1400 }]);
    const labels = [...frag.querySelectorAll('.sticker-chip')].map(chip => chip.dataset.label);

    expect(labels).toEqual(['Titan · 40% worn · $850.00', 'Unpriced', "Lil' Ava · $14.00"]);
  });

  test('the total is every priced sticker and charm, or null when none is priced', () => {
    expect(decalsValueCents([{ price: 120 }, { price: 950 }, {}], [{ price: 1400 }])).toBe(2470);
    expect(decalsValueCents([{ name: 'x' }], [])).toBeNull();
    expect(decalsValueCents(undefined, undefined)).toBeNull();
    // A sticker known to be worth nothing is still a price, and not the same as not knowing.
    expect(decalsValueCents([{ price: 0 }], [])).toBe(0);
  });

  test('a total under a dollar is not worth a line', () => {
    expect(buildDecalTotal([{ price: 99 }], [])).toBeNull();
    expect(buildDecalTotal([{ name: 'x' }], [])).toBeNull();
  });

  test('a total is shown to the cent below $100 and in whole dollars above', () => {
    const small = buildDecalTotal([{ price: 120 }], [{ price: 1400 }]);
    expect(small.className).toBe('decal-total');
    expect(small.textContent).toBe('+$15.20');

    const large = buildDecalTotal([{ price: 85000 }, { price: 12000 }, { price: 950 }, { price: 120 }], []);
    expect(large.textContent).toBe('+$981');
    // The exact figure stays reachable - by touch as well, which a title attribute is not.
    expect(large.dataset.label).toContain('$980.70');
    expect(large.hasAttribute('title')).toBe(false);
    expect(large.tabIndex).toBe(0);

    expect(buildDecalTotal([{ price: 123456 }], []).textContent).toBe('+$1,235');
  });
});

describe('buildDecalList (the single-item page)', () => {
  const rows = (stickers, keychains) => {
    const list = document.createElement('ul');
    list.appendChild(buildDecalList(stickers, keychains));
    return [...list.children];
  };
  const text = (row, cls) => row.querySelector(cls)?.textContent ?? null;

  test('a sticker is a row with its picture, name and price', () => {
    const [row] = rows([{ name: 'Fnatic | Katowice 2014', image: 'https://community.akamai.steamstatic.com/economy/image/abc', price: 85000 }], []);
    // The name, and under it where it is from: the two halves of what Steam calls it.
    expect(text(row, '.decal-name')).toBe('Fnatic');
    expect(text(row, '.decal-note')).toBe('Katowice 2014');
    expect(text(row, '.decal-price')).toBe('$850.00');
    expect(row.querySelector('img').getAttribute('src')).toContain('/abc/');
  });

  test('says what is not a plain sticker, how worn it is, and a charm\'s pattern', () => {
    const [worn, patch, charm, slab] = rows(
      [{ name: 'Shooter', wear: 0.4 }, { name: 'Crazy Banana', patch: true }],
      [{ name: "Lil' Ava", pattern: 4242 }, { name: 'Shooter (Foil)', slab: true, pattern: 7 }]);
    expect(text(worn, '.decal-note')).toBe('40% worn');
    expect(text(patch, '.decal-note')).toBe('Patch');
    expect(text(charm, '.decal-note')).toBe('Charm · Pattern 4242');
    expect(text(slab, '.decal-note')).toBe('Slab');
    expect(slab.querySelector('.decal-thumb').className).toBe('decal-thumb charm slab placeholder');
  });

  test('an unpriced decal has no price cell, and an unknown one still gets a row', () => {
    const [row] = rows([{ sticker_id: 99999 }], []);
    expect(text(row, '.decal-name')).toBe('Sticker #99999');
    expect(text(row, '.decal-price')).toBeNull();
    expect(text(row, '.decal-thumb')).toBe('?');
  });

  test('closes with the total only when there is more than one price to add up', () => {
    const one = rows([{ name: 'a', price: 1400 }], []);
    expect(one).toHaveLength(1);
    expect(one[0].classList.contains('decal-sum')).toBe(false);

    const two = rows([{ name: 'a', price: 1400 }], [{ name: 'b', price: 120 }]);
    expect(two).toHaveLength(3);
    expect(two[2].classList.contains('decal-sum')).toBe(true);
    expect(text(two[2], '.decal-total')).toBe('+$15.20');
  });

  test('nothing applied is nothing at all', () => {
    expect(rows([], [])).toHaveLength(0);
    expect(rows(undefined, undefined)).toHaveLength(0);
  });
});

describe('what is applied to an agent', () => {
  test('is called patches where the total explains itself', () => {
    const total = buildDecalTotal([{ price: 240, patch: true }], []);
    expect(total.dataset.label).toBe("Applied patches: $2.40 to buy today. Not part of the item's price.");
  });

  test('an unknown patch is not labelled a sticker', () => {
    const frag = buildStickerChips([{ sticker_id: 4999, patch: true }], []);
    expect(frag.firstChild.dataset.label).toBe('Patch #4999');
  });
});

describe('buildFloatBar', () => {
  test('positions the marker at the float percentage', () => {
    const bar = buildFloatBar(0.25, 44, null);
    expect(bar.classList.contains('float-bar')).toBe(true);
    expect(bar.querySelector('.float-marker').style.getPropertyValue('--at')).toBe('25%');
  });

  test('dims the unreachable ends when a paint-kit range is known', () => {
    const bar = buildFloatBar(0.25, 44, { 44: [0.1, 0.8] });
    const [left, right] = bar.querySelectorAll('.float-bar-dim');
    expect(parseFloat(left.style.width)).toBeCloseTo(10);  // min * 100
    expect(parseFloat(right.style.width)).toBeCloseTo(20);  // (1 - max) * 100
    expect(bar.dataset.range).toBe('Range: 0.1-0.8');
  });
});
