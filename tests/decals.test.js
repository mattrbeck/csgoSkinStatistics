/**
 * Tests for decals.js - the rendering helpers shared by the inventory and item pages.
 */

const { rarityColorOf, buildWearPill, buildStickerChips, buildFloatBar, steamImageAt, setSteamImage } =
  require('../wwwroot/decals.js');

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
  const ECONOMY = 'https://community.akamai.steamstatic.com/economy/image/i0CoZ81Ui0m-9KwlBY1L';
  // The catalog's older sticker art: a plain file, which answers 404 to a size suffix.
  const PLAIN_FILE = 'https://cdn.steamstatic.com/apps/730/icons/econ/stickers/dreamhack/dh_gologo1.9cb84d29.png';

  test('an economy image is asked for at the size of the box, scaled for dense screens', () => {
    expect(steamImageAt(ECONOMY, 80, 60)).toBe(`${ECONOMY}/80fx60f`);
    expect(steamImageAt(ECONOMY, 80, 60, 3)).toBe(`${ECONOMY}/240fx180f`);
    expect(steamImageAt(ECONOMY, 46, 34, 1.5)).toBe(`${ECONOMY}/69fx51f`);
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
    const economy = 'https://community.akamai.steamstatic.com/economy/image/STICKERHASH';
    const plain = 'https://cdn.steamstatic.com/apps/730/icons/econ/stickers/x/y.abc.png';
    const frag = buildStickerChips([{ name: 'New', image: economy }, { name: 'Old', image: plain }], []);
    const [sized, asIs] = frag.querySelectorAll('img');

    // ~75 KB each at full size, for a 28-36px chip.
    expect(sized.src).toBe(`${economy}/72fx72f`);
    expect(sized.getAttribute('srcset')).toContain(`${economy}/36fx36f 1x`);
    expect(asIs.src).toBe(plain);
    expect(asIs.hasAttribute('srcset')).toBe(false);
  });

  test('surfaces sticker scrape in the label', () => {
    const frag = buildStickerChips([{ name: 'Worn', image: 'w.png', wear: 0.5 }], []);
    expect(frag.querySelector('.sticker-chip').getAttribute('aria-label')).toBe('Worn · 50% worn');
  });
});

describe('buildFloatBar', () => {
  test('positions the marker at the float percentage', () => {
    const bar = buildFloatBar(0.25, 44, null);
    expect(bar.classList.contains('float-bar')).toBe(true);
    expect(bar.querySelector('.float-marker').style.left).toBe('25%');
  });

  test('dims the unreachable ends when a paint-kit range is known', () => {
    const bar = buildFloatBar(0.25, 44, { 44: [0.1, 0.8] });
    const [left, right] = bar.querySelectorAll('.float-bar-dim');
    expect(parseFloat(left.style.width)).toBeCloseTo(10);  // min * 100
    expect(parseFloat(right.style.width)).toBeCloseTo(20);  // (1 - max) * 100
    expect(bar.dataset.range).toBe('Range: 0.1-0.8');
  });
});
