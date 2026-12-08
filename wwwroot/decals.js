/* eslint-disable no-unused-vars -- every function here is a global consumed by post.js and
   inventory.js; eslint lints each file alone and so can't see the cross-file use. */

// Shared rendering used by both the inventory cards (inventory.js) and the single-item
// page (post.js): the applied-decal row, the float bar, and the wear pill. Loaded as a
// plain script before either page's script, so these are globals.
//
// The server resolves each decal to {name, image} (and, for charms, a `slab` flag and the
// sealed sticker id), so these builders render straight from the item response.

// Steam's economy-image CDN resizes on request: `<image url>/<w>fx<h>f` is that image fitted
// inside a w x h box. Without a suffix it sends the full 512x384 render (~190 KB) for a slot
// that is 64x48 on screen; an inventory of a few hundred cards is then tens of megabytes of
// PNG. Only /economy/image/ URLs take a suffix - the catalog's older sticker art is plain
// files on cdn.steamstatic.com, which 404 with one - so anything else is passed through.
//
// Steam serves these from several hosts, and which one a URL names is an accident of where it was
// copied from. All of them are asked of STEAM_IMAGE_HOST instead: it speaks HTTP/2 (the akamai one
// does not, and takes a screen of thumbnails six at a time), the cloudflare one only redirects to
// it (two requests for every picture), and with one host every picture on the page shares the one
// connection the page opens ahead of time (the preconnect in index.html).
const STEAM_IMAGE_HOST = 'https://community.steamstatic.com';
const STEAM_ECONOMY_IMAGE = /^https:\/\/[^/]+\.steamstatic\.com(\/economy\/image\/[^/]+)$/;

function steamImageAt(url, width, height, scale = 1) {
  const image = STEAM_ECONOMY_IMAGE.exec(url || '');
  if (!image) return url;
  return `${STEAM_IMAGE_HOST}${image[1]}/${Math.round(width * scale)}fx${Math.round(height * scale)}f`;
}

// Point an <img> at a Steam image sized for a width x height (CSS px) slot, with 2x and 3x
// candidates for dense screens. `src` is the 2x one, for the rare browser without srcset.
function setSteamImage(img, url, width, height) {
  if (!STEAM_ECONOMY_IMAGE.test(url || '')) {
    img.removeAttribute('srcset');
    img.src = url;
    return;
  }
  img.srcset = [1, 2, 3].map(x => `${steamImageAt(url, width, height, x)} ${x}x`).join(', ');
  img.src = steamImageAt(url, width, height, 2);
}

// The hover/focus tooltip on a chip or float bar is a CSS pseudo-element centered over the
// element, so one near a screen edge would overflow. On hover/focus we measure where the
// centered tooltip would land and set --tt-shift to nudge it back inside the viewport; the
// CSS transform reads that variable. Works in light DOM and shadow DOM (we use viewport
// coordinates and set the variable on the element itself).
let tooltipMeasureCtx;
function measureTooltipWidth(text) {
  if (!tooltipMeasureCtx) {
    tooltipMeasureCtx = document.createElement('canvas').getContext('2d');
  }
  // Match the tooltip font; add horizontal padding (10px each side) and border (1px each).
  tooltipMeasureCtx.font = '500 12px Inter, "Inter Fallback", "Inter Fallback Android", sans-serif';
  return tooltipMeasureCtx.measureText(text).width + 22;
}

function enableTooltip(el, maxWidth = Infinity) {
  if (el.dataset.ttEnabled) return; // applyFloatRange can re-run on the same bar
  el.dataset.ttEnabled = '1';
  const clamp = () => {
    const text = el.dataset.label || el.dataset.range || '';
    const rect = el.getBoundingClientRect();
    // A tooltip that wraps is never wider than the width it wraps at.
    const half = Math.min(measureTooltipWidth(text), maxWidth) / 2;
    const center = rect.left + rect.width / 2;
    const margin = 8;
    let shift = 0;
    if (center - half < margin) shift = margin - (center - half);
    else if (center + half > window.innerWidth - margin) shift = (window.innerWidth - margin) - (center + half);
    el.style.setProperty('--tt-shift', `${Math.round(shift)}px`);
  };
  el.addEventListener('pointerenter', clamp);
  el.addEventListener('focus', clamp);
}

// The width a sentence-long tooltip wraps at (the CSS max-width of the ones setTip makes).
const TIP_MAX_WIDTH = 220;

// Hang a sentence of explanation on an element that shows a figure, in the same styled tooltip:
// it opens on hover, on keyboard focus and - the reason this is not a `title` attribute - on a
// tap, which a `title` never answers. Empty text takes the explanation away again. The element's
// own text stays what is shown; the label a screen reader gets is that text and the explanation.
function setTip(el, text) {
  if (!text) {
    delete el.dataset.label;
    el.removeAttribute('tabindex');
    el.removeAttribute('aria-label');
    return;
  }
  el.dataset.label = text;
  el.tabIndex = 0;
  el.setAttribute('aria-label', `${el.textContent}: ${text}`);
  enableTooltip(el, TIP_MAX_WIDTH);
}

// Long-press a link to copy its href to the clipboard, with a brief "copied" state on the
// element. iOS Safari's native long-press menu doesn't offer "Copy" for custom-scheme links
// (steam://...), so the inspect buttons aren't copyable there; this provides it consistently.
// Pair with `-webkit-touch-callout: none` on the element so Safari's own menu doesn't fight it.
//
// The hold is detected by a timer (which arms the copy and shows a cue), but the clipboard write
// itself runs in the `touchend` handler. That split matters: iOS Safari only allows clipboard
// writes during a live user gesture, and a timer callback no longer counts as one — writing from
// the timer is silently rejected there, so the copy must wait for release. A tap (release before
// the threshold) still follows the link. Touch-only, so desktop clicks and right-click "Copy
// Link" are untouched.
function enableLongPressCopy(el) {
  if (el.dataset.copyBound) return;
  el.dataset.copyBound = '1';

  let timer = null;
  let armed = false;  // the hold passed the threshold; releasing now copies instead of navigating
  let copied = false; // a copy just happened; the click it precedes must not navigate
  const HOLD_MS = 450;

  const disarm = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (armed) {
      armed = false;
      el.classList.remove('arming');
    }
  };

  el.addEventListener('touchstart', () => {
    copied = false;
    disarm();
    timer = setTimeout(() => {
      timer = null;
      const link = el.getAttribute('href');
      if (!link || link === '#' || !navigator.clipboard) return; // no link / no API: stay a link
      armed = true; // release will copy; cue the hold now since iOS gives no haptic of its own
      el.classList.add('arming');
      if (navigator.vibrate) navigator.vibrate(10);
    }, HOLD_MS);
  }, { passive: true });

  el.addEventListener('touchmove', disarm, { passive: true }); // a scroll isn't a hold
  el.addEventListener('touchcancel', disarm);

  el.addEventListener('touchend', () => {
    if (timer) { // released before the threshold: a tap, let it follow the link
      clearTimeout(timer);
      timer = null;
      return;
    }
    if (!armed) return;
    armed = false;
    el.classList.remove('arming');
    const link = el.getAttribute('href');
    if (!link || link === '#' || !navigator.clipboard) return;
    copied = true; // set synchronously so the following click is suppressed without a race
    // Called inside the touchend gesture so iOS Safari permits the write.
    navigator.clipboard.writeText(link).then(() => {
      el.classList.add('copied');
      setTimeout(() => el.classList.remove('copied'), 1200);
    }).catch(() => { /* clipboard blocked; nothing copied, navigation already suppressed */ });
  });

  el.addEventListener('click', (e) => {
    if (copied) {
      e.preventDefault(); // don't launch Steam right after copying
      copied = false;
    }
  });
}

// A Sticker Slab is a charm that seals a sticker inside it; the server sends the sealed
// sticker's name/image and flags it, so we show the sticker but mark it.
function buildStickerChips(stickers, keychains) {
  const decals = [
    ...(stickers || []).map(s => ({ s, charm: false })),
    ...(keychains || []).map(s => ({ s, charm: true })),
  ];

  const frag = document.createDocumentFragment();
  for (const { s, charm } of decals) {
    const slab = !!s.slab;
    const name = s.name || `${charm && !slab ? 'Charm' : s.patch ? 'Patch' : 'Sticker'} #${slab ? s.wrapped_sticker : s.sticker_id}`;

    const chip = document.createElement('span');
    chip.className = charm ? 'sticker-chip charm' : 'sticker-chip';
    if (slab) chip.classList.add('slab');
    chip.tabIndex = 0;

    // Stickers scrape (wear 0 = pristine .. 1 = nearly gone); charms and slabs don't.
    // Surface the scrape level in the label and fade the thumbnail toward it, but never
    // below legibility.
    let label = slab ? `${name} · Slab` : name;
    const wear = Number(s.wear) || 0;
    const worn = !charm && wear > 0;
    if (worn) label += ` · ${Math.round(wear * 100)}% worn`;
    // What one more of this decal costs (see decalsValueCents), for the ones the server priced.
    if (typeof s.price === 'number') label += ` · ${formatPriceCents(s.price)}`;
    chip.dataset.label = label;
    chip.setAttribute('aria-label', label);
    enableTooltip(chip);

    if (s.image) {
      const img = document.createElement('img');
      // The chip is 20px on an inventory card.
      setSteamImage(img, s.image, 20, 20);
      img.alt = name;
      img.loading = 'lazy';
      // Fade only the thumbnail toward its scraped state - not the chip, or the tooltip
      // text (rendered via the chip's ::after) would dim along with it.
      if (worn) img.style.opacity = String(1 - 0.6 * wear);
      chip.appendChild(img);
    } else {
      // Unknown/new id the catalog predates: keep a labeled placeholder so the decal still
      // shows and its name is reachable via the tooltip.
      chip.classList.add('placeholder');
      chip.textContent = '?';
    }
    frag.appendChild(chip);
  }
  return frag;
}

// The same decals as a list, for the single-item page, which has the room to say outright what a
// chip keeps behind a hover: each one's picture, its name, what kind of thing it is where that is
// not a plain sticker, how worn it is, and what one more would cost.
function buildDecalList(stickers, keychains) {
  const frag = document.createDocumentFragment();
  const decals = [
    ...(stickers || []).map(s => ({ s, charm: false })),
    ...(keychains || []).map(s => ({ s, charm: true })),
  ];
  for (const { s, charm } of decals) {
    const slab = !!s.slab;
    const kind = slab ? 'Slab' : charm ? 'Charm' : s.patch ? 'Patch' : '';
    const name = s.name || `${kind || 'Sticker'} #${slab ? s.wrapped_sticker : s.sticker_id}`;
    const wear = Number(s.wear) || 0;
    const worn = !charm && wear > 0;

    const row = document.createElement('li');
    row.className = 'decal-row';

    const thumb = document.createElement('span');
    thumb.className = 'decal-thumb';
    if (charm) thumb.classList.add('charm');
    if (slab) thumb.classList.add('slab');
    if (s.image) {
      const img = document.createElement('img');
      setSteamImage(img, s.image, 52, 52);
      img.alt = '';
      img.loading = 'lazy';
      if (worn) img.style.opacity = String(1 - 0.6 * wear);
      thumb.appendChild(img);
    } else {
      thumb.classList.add('placeholder');
      thumb.textContent = '?';
    }

    const text = document.createElement('span');
    text.className = 'decal-text';
    const nameEl = document.createElement('span');
    nameEl.className = 'decal-name';
    // "Fnatic | Katowice 2014": the name is the first part, and where it is from leads the notes.
    const bar = name.indexOf(' | ');
    nameEl.textContent = bar < 0 ? name : name.slice(0, bar);
    text.appendChild(nameEl);
    // A charm's pattern decides how it looks, the way a skin's does; a sticker's is not shown.
    const notes = [
      bar < 0 ? '' : name.slice(bar + 3),
      kind,
      worn ? `${Math.round(wear * 100)}% worn` : '',
      charm && !slab && s.pattern != null ? `Pattern ${s.pattern}` : '',
    ].filter(Boolean);
    if (notes.length) {
      const note = document.createElement('span');
      note.className = 'decal-note';
      note.textContent = notes.join(' · ');
      text.appendChild(note);
    }
    row.append(thumb, text);

    if (typeof s.price === 'number') {
      const price = document.createElement('span');
      price.className = 'decal-price';
      price.textContent = formatPriceCents(s.price);
      row.appendChild(price);
    }
    frag.appendChild(row);
  }

  // A total of one thing is that thing's price again, a line below it.
  const priced = decals.filter(({ s }) => typeof s.price === 'number').length;
  const total = priced > 1 ? buildDecalTotal(stickers, keychains) : null;
  if (total) {
    const row = document.createElement('li');
    row.className = 'decal-row decal-sum';
    row.appendChild(total);
    frag.appendChild(row);
  }
  return frag;
}

// What the stickers and charm on an item cost to buy today, in cents, or null when none of them
// is priced. This is the market price of the decals themselves, unapplied: money that was spent on
// the item, not money it will fetch, so it is shown beside the item's price and never added to it.
function decalsValueCents(stickers, keychains) {
  let total = null;
  for (const decal of [...(stickers || []), ...(keychains || [])]) {
    if (typeof decal.price === 'number') total = (total ?? 0) + decal.price;
  }
  return total;
}

// Below this the figure is noise: nearly every sticker in the game is a few cents.
const DECAL_TOTAL_MIN_CENTS = 100;

// The applied-decal total as a small "+$12.34" to end the chip row with, or null when there is
// nothing worth saying.
function buildDecalTotal(stickers, keychains) {
  const cents = decalsValueCents(stickers, keychains);
  if (cents === null || cents < DECAL_TOTAL_MIN_CENTS) return null;
  const total = document.createElement('span');
  total.className = 'decal-total';
  // Whole dollars from $100 up, where the cents say nothing and the row has no room for them; the
  // explanation keeps the exact figure.
  total.textContent = cents >= 10000
    ? `+$${Math.round(cents / 100).toLocaleString('en-US')}`
    : `+${formatPriceCents(cents)}`;
  // An agent wears patches; nothing wears both.
  const what = (stickers || []).some(s => s.patch) ? 'Applied patches' : 'Applied stickers and charm';
  setTip(total, `${what}: ${formatPriceCents(cents, true)} to buy today. Not part of the item's price.`);
  return total;
}

// 0-1 wear scale with the five wear zones and a marker for where this item sits. The paint
// kit's reachable range (floatRanges[paintIndex]) dims the unrollable ends, and the range
// shows as a tooltip. Returns the bar element.
function buildFloatBar(paintwearFloat, paintIndex, floatRanges) {
  const bar = document.createElement('span');
  bar.className = 'float-bar';

  const left = document.createElement('span');
  left.className = 'float-bar-dim';
  const right = document.createElement('span');
  right.className = 'float-bar-dim';
  const marker = document.createElement('span');
  marker.className = 'float-marker';
  // How far along the scale (see .float-marker in styles.css, which keeps it on it).
  marker.style.setProperty('--at', `${Math.min(100, Math.max(0, paintwearFloat * 100))}%`);
  bar.append(left, right, marker);

  const range = floatRanges && paintIndex != null ? floatRanges[paintIndex] : null;
  if (range) {
    const [min, max] = range;
    left.hidden = !(min > 0);
    left.style.width = `${min * 100}%`;
    right.hidden = !(max < 1);
    right.style.width = `${(1 - max) * 100}%`;
    // Focusable so the tooltip is reachable by tap and keyboard, not just hover.
    bar.dataset.range = `Range: ${min}-${max}`;
    bar.tabIndex = 0;
    // And named, so the stop says what it is to someone who cannot see the bar.
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `This skin's float range: ${min} to ${max}`);
    enableTooltip(bar);
  } else {
    left.hidden = true;
    right.hidden = true;
  }
  return bar;
}

const RARITY_COLORS = {
  // Standard weapon skin rarities (CS2/CS:GO)
  'Consumer Grade': '#B0C3D9',       // Light Gray/White
  'Industrial Grade': '#5E98D9',     // Light Blue
  'Mil-Spec Grade': '#4B69FF',       // Blue
  'Restricted': '#8847FF',           // Purple
  'Classified': '#D32CE6',           // Pink/Magenta
  'Covert': '#EB4B4B',               // Red (weapons)
  'Extraordinary': '#EB4B4B',        // Red (knives/gloves) - same tier as Covert; Steam tags it eb4b4b
  'Contraband': '#E4AE39',           // Gold/Orange (e.g. M4A4 Howl) - the only gold rarity

  // Agent rarities (based on Operation rewards)
  'Base Grade': '#B0C3D9',           // Light Gray/White
  'Distinguished': '#4B69FF',        // Blue (28 stars)
  'Exceptional': '#8847FF',          // Purple (52 stars)
  'Superior': '#D32CE6',             // Pink (76 stars)
  'Master': '#EB4B4B',               // Red (89 stars)

  // Stickers, charms, graffiti, etc. (same rarity-value colors as above)
  'High Grade': '#4B69FF',           // Blue (value 3, == Mil-Spec/Distinguished)
  'Remarkable': '#8847FF',           // Purple (value 4, == Restricted/Exceptional)
  'Exotic': '#D32CE6',               // Pink (value 5, == Classified/Superior)

  // Default weapon (no skin)
  'Stock': '#DED6CC'                 // Off-white/gray (Steam Rarity_Default_Weapon)
};

function rarityColorOf(rarity) {
  return RARITY_COLORS[rarity] || '#B0C3D9'; // Default to light gray if not found
}

const DECAL_WEAR_ABBREVIATIONS = [
  [0.07, 'fn', 'FN'],
  [0.15, 'mw', 'MW'],
  [0.38, 'ft', 'FT'],
  [0.45, 'ww', 'WW'],
  [Infinity, 'bs', 'BS'],
];

// Compact wear badge (FN/MW/FT/WW/BS), colored to match the float bar zones.
function buildWearPill(paintwearFloat) {
  const [, cls, abbr] = DECAL_WEAR_ABBREVIATIONS.find(([max]) => paintwearFloat < max);
  const pill = document.createElement('span');
  pill.className = `wear-pill ${cls}`;
  pill.textContent = abbr;
  return pill;
}

// Exposed for unit tests under Node/CommonJS. The browser has no `module`, so this is skipped
// there and the functions stay ordinary globals loaded via <script>.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    rarityColorOf, buildWearPill, buildStickerChips, buildFloatBar, RARITY_COLORS,
    DECAL_WEAR_ABBREVIATIONS, STEAM_IMAGE_HOST, steamImageAt, setSteamImage, decalsValueCents, buildDecalTotal, setTip,
    buildDecalList
  };
}
