let controls;
// We post the full steam:// link: the server matches on the command within it,
// and the "Inspect In Game" button reuses the same link to hand off to Steam.
// This is the run/730// form Steam's own site now emits, which drops the old
// dummy steamid the legacy rungame/<steamid> form required.
const inspectPrefix = "steam://run/730//+csgo_econ_action_preview%20";

// floatRanges (paint index -> [min,max], for dimming the float bar) is declared + fetched by
// inventory.js, which loads before post.js on this shared page; both this file and inventory-item.js
// read that one global.

// Session caches so a repeat search resurfaces an existing card instead of re-fetching:
// by the exact search string (caught before any network call), and by the resolved asset
// id (catches the same item reached via a different link form).
const cardsByInput = new Map();
const cardsByAssetId = new Map();

// Make `card` the ONLY card on the item page. A new search replaces the previous item rather than
// stacking beneath it — back/forward and "Recent lookups" are how you revisit now. Replaced cards
// are only detached from the DOM (their refs live on in cardsByInput / cardsByAssetId), so
// re-searching one, or navigating back to it, re-attaches the rendered node with no refetch.
function showOnlyCard(card) {
  controls.cardOuter.replaceChildren(card);
}

// Re-show an already-rendered card as the sole item, with a brief flash.
function resurface(card) {
  showOnlyCard(card);
  card.classList.remove("resurfaced");
  // restart the flash animation if it's already played
  void card.offsetWidth;
  card.classList.add("resurfaced");
  // the item shown in between has had the 3D view since
  card.see3d?.();
}

// ---------------------------------------------------------------------------
// Recent lookups (localStorage-backed) — a short history shown on the empty landing so a repeat
// visit can re-open a past item in one click. Item lookups only for now (profiles open on the
// separate inventory page).
// ---------------------------------------------------------------------------
const RECENTS_KEY = "skinstats:recents:v1";
// how many are kept in storage
const RECENTS_MAX = 12;
// how many show before "Show more" is clicked
const RECENTS_COLLAPSED = 5;
let recentsExpanded = false;

// Float -> wear zone (exclusive upper bounds), so a recent row draws without the item response.
const RECENT_WEAR_ZONES = [
  [0.07, "fn", "FN"], [0.15, "mw", "MW"], [0.38, "ft", "FT"], [0.45, "ww", "WW"], [Infinity, "bs", "BS"],
];

function loadRecents() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENTS_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch { return []; } // private mode / corrupt value: recents are a nicety, never required
}

function saveRecents(list) {
  try { localStorage.setItem(RECENTS_KEY, JSON.stringify(list.slice(0, RECENTS_MAX))); } catch { /* blocked */ }
}

// Dedupe key: the same item (name + float) collapses to one row regardless of link encoding.
// Dedupe key: items by visible identity (name+float); profiles by their SteamId64, which never
// changes — persona name and vanity URL both can — so a re-query updates the row in place (with the
// fresh name) instead of adding a duplicate. Falls back to the share hash for older stored entries.
function recentKey(e) {
  if (e.type === "profile") return `profile:${e.steamId || e.value}`;
  return `item:${e.name}|${e.float}`;
}

// Insert newest-first, dedupe (a repeat lookup moves to the front), cap, re-render.
function upsertRecent(entry) {
  if (!entry || !entry.value) return;
  const key = recentKey(entry);
  const list = loadRecents().filter((e) => recentKey(e) !== key);
  list.unshift(entry);
  saveRecents(list);
  renderRecents();
}

// Capture just enough from a rendered item to redraw a rich row (thumb, name, float + wear zone).
function addRecentItem(iteminfo, reducedLink) {
  if (!iteminfo || !iteminfo.weapon) return;
  let float = "", wearClass = "", wearAbbr = "";
  if (Number(iteminfo.paintindex) > 0 && iteminfo.paintwear_float != null) {
    const f = Number(iteminfo.paintwear_float);
    const zone = RECENT_WEAR_ZONES.find(([max]) => f < max);
    float = f.toFixed(4); wearClass = zone[1]; wearAbbr = zone[2];
  }
  upsertRecent({
    type: "item",
    value: reducedLink,
    name: (iteminfo.is_knife_or_glove ? "★ " : "") + itemTitle(iteminfo),
    image: iteminfo.image || "",
    float, wearAbbr, wearClass,
    // Rare-pattern attribute + pattern name so the row can redraw the same chip the card shows.
    special: iteminfo.special || "",
    skin: iteminfo.skin || "",
    rarityColor: (typeof rarityColorOf === "function" ? rarityColorOf(iteminfo.rarity_name) : "") || "",
  });
}

// Record a resolved Steam profile. Called by inventory.js once /api/profile comes back.
// eslint-disable-next-line no-unused-vars -- called by inventory.js (a separate <script>)
function addRecentProfile(profile) {
  if (!profile || !profile.hash) return;
  upsertRecent({
    type: "profile",
    // stable identity for dedupe (persona + vanity can change)
    steamId: profile.steamid || null,
    // vanity or SteamId64 — re-runs the lookup on click
    value: profile.hash,
    name: profile.persona_name || profile.hash,
    avatar: profile.avatar || "",
    sinceYear: profile.since_year || null,
  });
}

// True when a click on a link should be left to the browser (open in a new tab/window) rather than
// intercepted for the in-page render: modifier-held clicks, or any non-primary button (e.g. middle).
function shouldLetBrowserOpen(e) {
  return e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
}

// Build one recent row (a real link that re-runs the lookup). DOM nodes only — names are remote data.
// It's an <a href="?q=…"> so cmd/ctrl/middle-click opens the lookup in a new tab; a plain click is
// intercepted for the in-page render.
function recentRow(entry) {
  const isProfile = entry.type === "profile";
  const row = document.createElement("a");
  row.href = "?q=" + encodeURIComponent(entry.value);
  row.className = isProfile ? "recent-row recent-profile" : "recent-row";
  row.title = entry.name;
  row.addEventListener("click", (e) => {
    // new-tab/window click — let the browser follow the href
    if (shouldLetBrowserOpen(e)) return;
    e.preventDefault();
    controls.textbox.value = entry.value;
    submitSearch(entry.value);
  });

  const thumb = document.createElement("span");
  thumb.className = isProfile ? "recent-thumb avatar" : "recent-thumb";
  const src = isProfile ? entry.avatar : entry.image;
  if (src) {
    const img = document.createElement("img");
    // Item art is a Steam image and is cut to the 46x34 slot; avatars pass through untouched.
    setSteamImage(img, src, 46, 34);
    img.alt = ""; img.loading = "lazy";
    thumb.appendChild(img);
  } else if (isProfile) {
    // no picture: an initial
    thumb.textContent = entry.name.trim().slice(0, 1).toUpperCase();
  }
  row.appendChild(thumb);

  const nameBlock = document.createElement("span");
  nameBlock.className = "recent-nameblock";
  const name = document.createElement("span");
  name.className = "recent-name";
  setNameParts(name, entry.name);
  nameBlock.appendChild(name);
  // Rare-pattern chip (fade %, Ruby, blue gem, tier, ...) right after the name, so recents scan
  // the same way the item/inventory cards do.
  if (!isProfile && entry.special) {
    const chip = buildSpecialChip(entry.special, entry.skin);
    if (chip) nameBlock.appendChild(chip);
  }
  row.appendChild(nameBlock);

  const meta = document.createElement("span");
  meta.className = "recent-meta";
  if (isProfile) {
    const tag = document.createElement("span");
    tag.className = "recent-tag";
    tag.textContent = entry.sinceYear ? `Since ${entry.sinceYear}` : "Inventory";
    meta.appendChild(tag);
    row.appendChild(meta);
  } else if (entry.float) {
    const wear = document.createElement("span");
    wear.className = `wear-pill ${entry.wearClass}`;
    wear.textContent = entry.wearAbbr;
    const fl = document.createElement("span");
    fl.className = "recent-float";
    fl.textContent = entry.float;
    meta.append(wear, fl);
    row.appendChild(meta);
  }
  return row;
}

function renderRecents() {
  const host = document.getElementById("recent-lookups");
  if (!host) return;
  // Items and profiles both show now; ignore any malformed / unknown-type entries.
  const list = loadRecents().filter((e) => e && (e.type === "item" || e.type === "profile"));
  if (!list.length) { host.hidden = true; host.replaceChildren(); return; }
  const head = document.createElement("h2");
  head.className = "recents-head eyebrow";
  head.textContent = "Recent";
  const rows = document.createElement("div");
  rows.className = "recents-list";
  // Show only the first few until the user asks for more.
  const shown = recentsExpanded ? list : list.slice(0, RECENTS_COLLAPSED);
  shown.forEach((e) => rows.appendChild(recentRow(e)));
  const children = [head, rows];
  if (list.length > RECENTS_COLLAPSED) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "recents-toggle";
    toggle.textContent = recentsExpanded ? "Show less" : `Show ${list.length - RECENTS_COLLAPSED} more`;
    toggle.addEventListener("click", () => { recentsExpanded = !recentsExpanded; renderRecents(); });
    children.push(toggle);
  }
  host.replaceChildren(...children);
  host.hidden = false;
}

// "Weapon | Finish" into an element as a quiet weapon and the finish, the bar between them kept
// in the text but not drawn (.wpn / .sep in styles.css). Anything without the bar is set whole.
// DOM nodes, never innerHTML: the name is remote data.
function setNameParts(el, text) {
  const cut = text.indexOf(" | ");
  if (cut === -1) {
    el.textContent = text;
    return;
  }
  const weapon = document.createElement("span");
  weapon.className = "wpn";
  weapon.textContent = text.slice(0, cut);
  const bar = document.createElement("span");
  bar.className = "sep";
  bar.textContent = " | ";
  el.replaceChildren(weapon, bar, text.slice(cut + 3));
}

// Normal, ★, Unique, StatTrak™, Souvenir: qualities the card already shows, or that say nothing.
const PLAIN_QUALITIES = new Set([0, 3, 4, 9, 12]);

// Fill a freshly-cloned card with one item's data. All lookups are scoped to the card so a
// card that was replaced can be shown again as it was. Built as DOM nodes, never innerHTML: the
// names are remote data.
function populateCard(card, iteminfo, url) {
  card.classList.remove("loading");
  const q = (sel) => card.querySelector(sel);

  renderName(q(".card-name"), iteminfo);
  // What the figure rests on is said beside it: this page has the room a card does not.
  renderPrice(q(".card-price"), iteminfo.price, q(".card-basis"));

  // The stage is lit in the rarity's colour, and names the rarity in its corner.
  const rarityColor = rarityColorOf(iteminfo.rarity_name);
  card.style.setProperty("--rc", rarityColor);
  q(".card-rarity").textContent = iteminfo.rarity_name || "";
  renderTag(q(".card-tag"), iteminfo);
  followPointer(q(".card-image-frame"));

  // Paint-less items (medals, music kits, vanilla knives, ...) have no meaningful float or
  // pattern seed, so drop those rows.
  const hasSkin = Number(iteminfo.paintindex) > 0;
  if (hasSkin && iteminfo.paintwear_float != null) {
    renderFloat(card, iteminfo);
  } else {
    q(".card-float-line").style.display = "none";
  }
  q(".card-seed").style.display = hasSkin ? "" : "none";
  q(".card-paintseed").textContent = iteminfo.paintseed;

  // Rare-pattern chip (fade %, Ruby, blue gem, tier, ...) sits right after the seed. Its dot
  // color signals which kind of pattern it is.
  q(".card-seed .special-chip")?.remove();
  if (hasSkin && iteminfo.special) {
    const chip = buildSpecialChip(iteminfo.special, iteminfo.skin);
    if (chip) q(".card-paintseed").after(chip);
  }

  // Quality only when it says something the card does not already: the usual ones are the default
  // (Normal, Unique), the star in a knife's or glove's name, or the StatTrak / Souvenir tag on the stage.
  q(".card-quality").textContent = iteminfo.quality_name || "-";
  q(".card-quality").parentElement.hidden = !iteminfo.quality_name || PLAIN_QUALITIES.has(Number(iteminfo.quality));
  q(".card-origin").textContent = iteminfo.origin_name || "-";
  q(".card-itemid").textContent = iteminfo.itemid == 0 ? "Unknown" : iteminfo.itemid;

  // The item's picture (server-resolved; "" for anything the catalog has none of). With no src the
  // CSS shows the placeholder glyph on the stage instead of an empty box.
  const img = q(".card-image");
  if (iteminfo.image) {
    // The stage is the page's centrepiece, so this is Steam's whole render (512x384), once.
    img.removeAttribute("srcset");
    img.src = steamImageAt(iteminfo.image, 512, 384);
    img.alt = itemTitle(iteminfo);
    see3d(card, iteminfo, img);
  } else {
    img.removeAttribute("src");
    img.removeAttribute("srcset");
  }

  // What is applied to it: stickers, a charm or slab, an agent's patches - one tile each, named.
  // Not for an item that is itself the decal (a loose sticker lists its own kit in the same
  // field): the card is already about that sticker.
  q(".decal-list").replaceChildren(
    iteminfo.decal_item ? "" : buildDecalList(iteminfo.stickers, iteminfo.keychains));

  const inspect = q(".card-inspect");
  inspect.href = url;
  // long-press to copy the steam:// link (iOS Safari)
  enableLongPressCopy(inspect);
  renderLinks(card, iteminfo, url, openedFromFor(url));
  wireCopyLink(q(".card-copy"));
}

// StatTrak (with what it has counted) or Souvenir, in the stage's corner.
function renderTag(tagEl, iteminfo) {
  if (!tagEl) return;
  const kills = iteminfo.stattrak_kills;
  const text = iteminfo.stattrak
    ? "StatTrak™" + (kills != null ? ` · ${kills.toLocaleString()} kills` : "")
    : iteminfo.souvenir || iteminfo.quality === 12 ? "Souvenir" : "";
  tagEl.textContent = text;
  tagEl.className = iteminfo.stattrak ? "card-tag" : "card-tag souvenir";
  tagEl.hidden = !text;
}

// The float as an instrument: the reading (exact to about seven places, so the digits past the
// sixth are dimmed), the wear it falls in, the scale with the needle on it, and - once the
// per-skin ranges have loaded - what this skin can roll at all. An item opened straight from a
// link is drawn before they have, so it is drawn again when they land (float-ranges, inventory.js).
const floatPending = new Map();
document.addEventListener("float-ranges", () => {
  for (const [card, iteminfo] of floatPending) renderFloat(card, iteminfo);
  floatPending.clear();
});
function renderFloat(card, iteminfo) {
  if (floatRanges) floatPending.delete(card); else floatPending.set(card, iteminfo);
  const q = (sel) => card.querySelector(sel);
  const paintwear = Number(iteminfo.paintwear_float);
  const text = String(iteminfo.paintwear_float);
  const dot = text.indexOf(".");
  const cut = dot !== -1 && !text.includes("e") ? dot + 7 : text.length;
  const rest = document.createElement("span");
  rest.textContent = text.slice(cut);
  q(".card-float").replaceChildren(text.slice(0, cut), rest);

  const pill = buildWearPill(paintwear);
  // fn / mw / ft / ww / bs
  const zone = pill.className.split(" ").pop();
  if (iteminfo.wear_name) pill.textContent = iteminfo.wear_name;
  q(".card-wear-pill").replaceChildren(pill);
  const zones = q(".card-zones");
  zones.style.setProperty("--wc", `var(--${zone})`);
  [...zones.children].forEach((el) => el.classList.toggle("on", el.textContent.toLowerCase() === zone));

  const paintIndex = Number(iteminfo.paintindex);
  q(".card-float-bar-slot").replaceChildren(buildFloatBar(paintwear, paintIndex, floatRanges));
  const range = floatRanges && floatRanges[paintIndex];
  const says = q(".card-range");
  says.replaceChildren();
  // A skin that can be anything from 0 to 1 needs no sentence saying so.
  if (range && (range[0] > 0 || range[1] < 1)) {
    const bound = (value) => {
      const el = document.createElement("b");
      el.textContent = value;
      return el;
    };
    says.append("This skin can be anywhere from ", bound(range[0]), " to ", bound(range[1]), ".");
  }
}

// This very item - its own pattern and wear - drawn in 3D over its picture, by skin3d.js, which
// keeps out of the picture's way: until that is in, it asks for nothing but a list of files.
// Where it cannot be had, the picture does without.
const in3d = (use) => {
  const [at, scene] = ["skin3d", "skin3d-scene"].map((id) => document.getElementById(id)?.href);
  if (!at || !scene?.includes("?v=")) return;
  // Its files may be another host's. The way there is opened while the code comes, not after it.
  const { origin } = new URL(scene);
  if (origin !== location.origin && !document.querySelector(`link[rel=preconnect][href="${origin}"]`)) {
    document.head.append(Object.assign(document.createElement("link"), { rel: "preconnect", href: origin, crossOrigin: "" }));
  }
  import(at).then(use, () => {});
};
// Anything with a finish; and with none, the weapons and knives themselves, by their numbers in the game.
const has3d = ({ paintindex, defindex }) => paintindex > 0 || defindex < 70 || (defindex >= 500 && defindex < 600);
function see3d(card, info, img) {
  if (has3d(info)) (card.see3d = () => in3d((m) => m.see(card, info, img)))();
}

// The stage's light follows the pointer, and goes back to rest when the pointer leaves
// (styles.css reads --lx / --ly and glides between them).
function followPointer(stage) {
  if (!stage || stage.dataset.lit) return;
  stage.dataset.lit = "1";
  stage.addEventListener("pointermove", (e) => {
    const box = stage.getBoundingClientRect();
    stage.style.setProperty("--lx", `${((e.clientX - box.left) / box.width * 100).toFixed(1)}%`);
    stage.style.setProperty("--ly", `${((e.clientY - box.top) / box.height * 100).toFixed(1)}%`);
  });
  stage.addEventListener("pointerleave", () => {
    stage.style.removeProperty("--lx");
    stage.style.removeProperty("--ly");
  });
}

// "Copy link" puts this page's address - the one that brings anyone straight to this item - on
// the clipboard, and says so on the button for a moment.
function wireCopyLink(button) {
  if (!button || button.dataset.wired) return;
  button.dataset.wired = "1";
  const label = button.querySelector("span");
  button.addEventListener("click", () => {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(location.href).then(() => {
      button.dataset.done = "1";
      label.textContent = "Copied";
      setTimeout(() => {
        delete button.dataset.done;
        label.textContent = "Copy link";
      }, 1400);
    }).catch(() => { /* clipboard blocked (insecure context / denied); the button stays as it is */ });
  });
}

// Where to go from an item: its owner's inventory here, and its listings on the Steam Market.
// Each link is hidden until there is somewhere for it to lead. `from` is the inventory the item
// was opened out of, when it was (see openedFrom): the way back then goes there, to the view that
// was left, and says whose it is - which the item's own link may not (only an S link names an
// owner).
function renderLinks(card, iteminfo, url, from) {
  const link = (name) => card.querySelector(`.card-link[data-link="${name}"]`);
  const show = (el, href) => {
    if (!el) return;
    el.hidden = !href;
    if (href) el.href = href; else el.removeAttribute("href");
  };

  // An S link names who holds the item. Read from the link's own text: the id is past what a
  // JSON number keeps exactly, so the response's `s` cannot be trusted to the last digit.
  const owner = /csgo_econ_action_preview(?:%20|\s)S(7656119\d{10})A/i.exec(url || "");
  const ownerLink = link("owner");
  show(ownerLink, from ? from.href : owner ? "?q=" + owner[1] : "");
  if (ownerLink) {
    if (ownerLink.lastChild?.nodeType === 3) {
      ownerLink.lastChild.textContent = ` ${from && from.persona ? from.persona + "'s" : "Owner's"} inventory `;
    }
    // Set afresh each time: the same card is shown again when its item is asked for again, and
    // may then have been reached another way.
    ownerLink._go = from
      // The address first, then the view it describes: the sort and filters ride in it.
      ? () => { history.pushState({ q: from.q }, "", from.href); submitSearch(from.q, true); scrollTo(0, from.y); }
      : owner ? () => submitSearch(owner[1]) : null;
    // Listened to from the first time it leads somewhere: until then it is a place kept for a
    // link, with no address and nothing to do, and should not look to a crawler like one that
    // only a script can follow.
    if (ownerLink._go && !ownerLink.dataset.wired) {
      ownerLink.dataset.wired = "1";
      ownerLink.addEventListener("click", (e) => {
        if (shouldLetBrowserOpen(e) || !ownerLink._go) return;
        e.preventDefault();
        ownerLink._go();
      });
    }
  }

  // Without a price we do not know that it is sold anywhere (a medal is not), and a link to an
  // empty listing is worse than none.
  const name = iteminfo.price && iteminfo.price.value != null ? iteminfo.market_hash_name : "";
  show(link("steam"), name ? "https://steamcommunity.com/market/listings/730/" + encodeURIComponent(name) : "");
}

// What the item is called. A skin is "Weapon | Finish", and so is a loose sticker, patch or charm
// once the server has named it for its kit; anything else unpainted (an agent, a medal, a knife
// with no finish) is just the thing itself, not "Thing | Vanilla".
function itemTitle(iteminfo) {
  const unpainted = Number(iteminfo.paintindex) === 0 && !iteminfo.decal_item;
  return unpainted || !iteminfo.skin ? `${iteminfo.weapon}` : `${iteminfo.weapon} | ${iteminfo.skin}`;
}

// "Weapon | Skin", with the quality/knife styling. Neither the special-pattern note (fade %, Ruby,
// tier, ...) nor StatTrak is part of the name: the first is a chip after the Pattern seed, the
// second a tag on the stage (see renderTag).
function renderName(nameEl, iteminfo) {
  nameEl.className = "card-name";
  setNameParts(nameEl, itemTitle(iteminfo));

  if (iteminfo.is_knife_or_glove) {
    nameEl.classList.add("knife");
  }
  if (iteminfo.quality === 1) {
    nameEl.classList.add("genuine");
  } else if (iteminfo.quality === 2) {
    nameEl.classList.add("vintage");
  } else if (iteminfo.quality === 6) {
    nameEl.classList.add("valve");
  } else if (iteminfo.quality === 7) {
    nameEl.classList.add("selfmade");
  } else if (iteminfo.souvenir) {
    nameEl.classList.add("souvenir");
  }
}

// The item's value - the same figure and "~" prefix as an inventory card, and beside it, in
// `basisEl`, the explanation a card keeps behind its figure: this page has the room.
// (formatPriceCents / describePriceBasis are inventory.js's, which loads first on this shared
// page.) Both are empty, and so take no space, when we have no price.
function renderPrice(priceEl, price, basisEl) {
  if (!priceEl) return;
  const cents = price && price.value;
  priceEl.textContent = cents == null ? "" : (price.approximate ? "~" : "") + formatPriceCents(cents);
  if (basisEl) basisEl.textContent = cents == null ? "" : describePriceBasis(price);
}

// Turn an in-flight card into a placeholder for an item that couldn't be loaded: a red line under
// the stage, the image-placeholder glyph (no src), and the reason.
function renderErrorCard(card, message) {
  card.classList.remove("loading");
  card.classList.add("error");
  card.querySelector(".card-name").textContent = "Item unavailable";
  // textContent, not innerHTML: the message can echo server-provided strings.
  card.querySelector(".card-submessage").textContent = message;
}

// What the tab, its history entry and a bookmark are called: the item or the inventory on show,
// and the site's own name on the landing. Read off the page each time it may have changed, never
// handed in, so a lookup that answers after the page has moved on cannot name the wrong view.
// Always after the address has changed: the browser files the title under the entry it is on.
function syncTitle() {
  const mode = document.body.classList;
  let name = "";
  if (mode.contains("mode-item")) {
    const card = controls.cardOuter?.firstElementChild;
    name = card?._iteminfo ? itemTitle(card._iteminfo) : card?.classList.contains("error") ? "Item unavailable" : "";
  } else if (mode.contains("mode-inventory")) {
    const persona = document.getElementById("summary-persona")?.textContent;
    name = persona ? `${persona}'s inventory` : "Inventory";
  }
  document.title = name ? `${name} - Skin Stats` : "Item Analyzer - Skin Stats";
}

// The keyboard's place follows the view. When what held focus went with the view it was in (the
// browser would drop it to the top of the page a frame later), it moves to what replaced it: the
// item's name, the card an item was opened from, or the landing's search box. Focus that is
// still somewhere on show - the search box, after a search typed into it - is left where it is.
// Never scrolled to: on Back the browser puts the page where it was left. And not for the view a
// page loads into, which has taken nobody's place: only once the visitor has gone somewhere.
let hasNavigated = false;
function keepFocus() {
  const at = document.activeElement;
  if (!hasNavigated || (at && at !== document.body && at.checkVisibility?.() !== false)) return;
  const mode = document.body.classList;
  let to = controls.textbox;
  if (mode.contains("mode-item")) to = controls.cardOuter?.querySelector(".item-card:not(.pending) .card-name");
  else if (mode.contains("mode-inventory")) to = openedFrom?.card?.shadowRoot?.querySelector('[data-field="name"]');
  to?.focus({ preventScroll: true });
}

// The real search. Parses an inspect link (or the bare reduced form) and kicks off the lookup.
// Called by the early-input shim in index.html the moment the app is ready, and by the
// deep-link / queued-input paths below.
// Record the active search in the URL as ?q=<value> (shareable; back/forward work via the popstate
// handler in initSearch). Every distinct search PUSHES a new history entry — including the first one
// from the empty landing — so Back walks the full trail the user actually visited (landing → item →
// inventory → …) and Forward retraces it, matching what the arrows do everywhere else on the web.
// (inventory.js separately replaceState's the canonical vanity into the current entry.)
function setQuery(q) {
  const current = new URLSearchParams(location.search).get("q");
  // same query — no duplicate entry
  if (current === q) return;
  history.pushState({ q }, "", location.pathname + "?q=" + encodeURIComponent(q));
}

// Return to the empty landing (e.g. the user hit Back past the first search).
function showLanding() {
  document.body.classList.remove("mode-item", "mode-inventory");
  document.body.classList.add("pre-search");
  controls.textbox.value = "";
  syncTitle();
  keepFocus();
}

// One box, two kinds of input — that's what makes the search "universal". A CS2 inspect link
// (an S/A/D or M/A/D command, or a long hex cert) is looked up as an item here; a Steam profile
// (a 17-digit id64, a steamcommunity URL, or a bare vanity) is handed to the inventory page.
// Order matters: a bare id64 is all digits (would match the hex test) so it's tested first, and
// the length>=34 guard keeps a short vanity from being mistaken for a hex cert. Returns "item",
// "profile", or "" for anything else.
function kindOfInput(input) {
  const reduced = input.replace(/^.*csgo_econ_action_preview(%20|\s+)/i, "").trim();
  if (/^[SM]\d+A\d+D\d+$/i.test(reduced) || (/^[0-9a-fA-F]+$/.test(reduced) && reduced.length >= 34)) {
    return "item";
  }
  return /^7656119\d{10}$/.test(input) || /steamcommunity\.com/i.test(input) ||
    /^[A-Za-z0-9_-]{2,32}$/.test(input) ? "profile" : "";
}

// The inventory an item was last opened out of, by a press on its card: the item's page leads
// back to it (renderLinks).
let openedFrom = null;
const openedFromFor = (url) => (openedFrom && url.endsWith(openedFrom.cert) ? openedFrom : null);

// fromHistory = true when replaying a URL (initial load or back/forward): render, but don't push a
// new history entry. fromCard is the card pressed, when the item is one of the inventory on show.
function submitSearch(rawInput, fromHistory, fromCard) {
  if (!fromHistory) hasNavigated = true;
  controls.button.blur();
  // a fresh attempt; any earlier rejection no longer applies
  controls.textbox.setCustomValidity("");
  const input = (rawInput || "").trim();
  // Strip either the legacy (rungame/<steamid>) or new (run/730//) inspect-link prefix.
  const reduced = input
    .replace(/^.*csgo_econ_action_preview(%20|\s+)/i, "")
    .trim();

  const kind = kindOfInput(input);

  // For the count (tally.js) of what the box is given and cannot read: what it looked like, never what it was.
  if (input && !fromHistory && !fromCard) {
    window.__tally?.add("search." + (kind === "item" ? kind
      : kind ? (/^(?!7656119\d{10}$)[\w-]+$/.test(input) ? "name" : kind)
        : "unreadable." + (/[/:]/.test(input) ? "link" : /\s/.test(input) ? "words" : "other")));
  }

  if (kind === "item") {
    const cert = reduced.toUpperCase();
    if (fromCard) {
      openedFrom = {
        cert,
        card: fromCard,
        q: new URLSearchParams(location.search).get("q"),
        href: location.pathname + location.search,
        persona: document.getElementById("summary-persona")?.textContent || "",
        y: scrollY,
      };
    }
    if (!fromHistory) setQuery(cert);
    // Show the item view (hide any prior inventory) and glide out of the centered landing.
    document.body.classList.remove("pre-search", "enter", "mode-inventory");
    document.body.classList.add("mode-item");
    // From its top, however far down the inventory was; Back puts that where it was left.
    if (!fromHistory) scrollTo(0, 0);
    post(inspectPrefix + cert, cert);
    // clear on search
    controls.textbox.value = "";
    syncTitle();
    keepFocus();
  } else if (kind === "profile") {
    // inventory.js later replaceState's the canonical vanity
    if (!fromHistory) setQuery(input);
    // Inventory analysis renders INLINE on this same page (no navigation).
    document.body.classList.remove("pre-search", "enter", "mode-item");
    document.body.classList.add("mode-inventory");
    if (!fromHistory) scrollTo(0, 0);
    // clear immediately, matching the item flow
    controls.textbox.value = "";
    if (window.SkinInventory) window.SkinInventory.run(input, fromHistory);
    // inventory.js not up yet — its init replays this
    else window.__pendingSearch = input;
    syncTitle();
    keepFocus();
  } else {
    // Say so beside the box and leave what was typed alone, so a typo or a half-pasted link can be
    // corrected in place. (This used to write the message INTO the box, replacing the input.) The
    // browser's own validation bubble needs no layout of ours and is announced to screen readers;
    // the next keystroke clears it - see the input listener in initSearch.
    controls.textbox.setCustomValidity("Not a valid inspect link or Steam profile");
    controls.textbox.reportValidity();
  }
}

function initSearch() {
  const textbox = document.getElementById("textbox");
  const button = document.getElementById("button");
  // not the search page (or a test importing this module)
  if (!textbox || !button) return;
  controls = {
    cardOuter: document.getElementById("item-card-outer"),
    template: document.getElementById("item-card-template"),
    textbox,
    button,
  };

  // Hand the real search to the early-input shim, which owns the Enter/click listeners so input
  // is captured before this script loads. If the shim isn't present (e.g. post.js used alone),
  // wire the listeners here as a fallback.
  window.__submitSearch = submitSearch;
  if (!window.__shimReady) {
    const form = document.getElementById("input");
    if (form) form.addEventListener("submit", (e) => { e.preventDefault(); submitSearch(controls.textbox.value); });
    controls.button.addEventListener("click", () => submitSearch(controls.textbox.value));
  }

  // "Try an example" tiles are real links (?q=…); a plain click runs the lookup in-page, while
  // cmd/ctrl/middle-click falls through to the browser and opens it in a new tab.
  document.querySelectorAll(".example-item[data-value]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (shouldLetBrowserOpen(e)) return;
      e.preventDefault();
      controls.textbox.value = el.dataset.value;
      submitSearch(el.dataset.value);
    });
  });

  // A rejected search marks the box invalid (see submitSearch); editing it is the correction, so
  // the mark comes off at the first keystroke rather than lingering until the next submit. The
  // same keystroke says what the box now takes the text for, on the landing where there is room:
  // "Inspect link" or "Steam profile", before anything is sent. A bare word could be a profile's
  // vanity name or the start of anything, so only what is unmistakable is named.
  const kindChip = document.getElementById("search-kind");
  controls.textbox.addEventListener("input", () => {
    controls.textbox.setCustomValidity("");
    if (!kindChip) return;
    const typed = controls.textbox.value.trim();
    const kind = kindOfInput(typed);
    const sure = kind === "item" || /steamcommunity\.com|^7656119\d{10}$/i.test(typed);
    kindChip.textContent = !sure ? "" : kind === "item" ? "Inspect link" : "Steam profile";
    kindChip.hidden = !sure;
  });

  // Someone in an inventory's grid may open one of its items: have the 3D view ready for that.
  const grid = document.getElementById("inventory-grid");
  for (const type of ["pointerover", "focusin"]) {
    grid?.addEventListener(type, () => in3d((m) => m.browse(grid)), { once: true, passive: true });
  }

  // "/" from anywhere on the page puts the cursor in the search box (the box shows the key).
  document.addEventListener("keydown", (e) => {
    const typing = e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]");
    if (e.key !== "/" || typing || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    controls.textbox.focus();
  });

  // On the landing the placeholder walks through the things the box takes, fading between
  // them (styles.css fades it while .ph-out is on). Not for anyone who has asked for less motion.
  if (window.matchMedia && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const takes = [
      "Inspect link or Steam profile",
      "steam://run/730//+csgo_econ_action_preview…",
      "steamcommunity.com/id/yourname",
      "A SteamID, like 7656119…",
    ];
    let showing = 0;
    setInterval(() => {
      if (document.hidden || !document.body.classList.contains("pre-search")) {
        controls.textbox.placeholder = takes[showing = 0];
        return;
      }
      controls.textbox.classList.add("ph-out");
      setTimeout(() => {
        controls.textbox.placeholder = takes[showing = (showing + 1) % takes.length];
        controls.textbox.classList.remove("ph-out");
      }, 260);
    }, 3200);
  }

  // draw any stored history into the landing
  renderRecents();

  // Back/forward: re-render whatever ?q the URL now holds (or the empty landing).
  window.addEventListener("popstate", () => {
    hasNavigated = true;
    const q = new URLSearchParams(location.search).get("q");
    if (q) submitSearch(q, true);
    else showLanding();
  });

  // The search lives in ?q=<value>. Fall back to the legacy #<value> for old links, migrating it to
  // ?q= (via replaceState) so back/forward and sharing behave from here on.
  let initialQuery = new URLSearchParams(location.search).get("q");
  if (!initialQuery && location.hash.length > 1) {
    try {
      initialQuery = decodeURIComponent(location.hash.substring(1));
      history.replaceState({ q: initialQuery }, "", location.pathname + "?q=" + encodeURIComponent(initialQuery));
    } catch {
      // A malformed percent-encoding in the hash (e.g. #%E0%A4%A) throws URIError. The inline
      // script already stripped .pre-search on seeing a hash, so fall back to the empty landing
      // instead of leaving a blank results view.
      initialQuery = null;
      showLanding();
    }
  }
  if (initialQuery) {
    // URL already carries the query — render without pushing again
    submitSearch(initialQuery, true);
  } else if (window.__pendingSearch) {
    // A paste+search that arrived while this script was still downloading — replay it now.
    const queued = window.__pendingSearch;
    window.__pendingSearch = null;
    submitSearch(queued);
  } else {
    // Empty landing: put the cursor in the search box (the shim already did this; harmless).
    controls.textbox.focus({ preventScroll: true });
  }
}

// Wait this long before revealing the loading shimmer. Cert/cache lookups usually return
// faster than this, so they fill the card in directly and never flash a loading state; only
// a genuinely slow lookup (e.g. a Game Coordinator round trip) shows it.
const LOADING_DELAY_MS = 200;

// Re-record a resurfaced card's item in Recent lookups so re-viewing a cached item moves it back
// to the top, matching a fresh fetch (which records via addRecentItem) and the profile flow. Error
// cards carry no _iteminfo and are skipped, so they never enter recents.
function recordRecentFromCard(card, key) {
  if (card && card._iteminfo) addRecentItem(card._iteminfo, key);
}

// Each search shows a single card, replacing whatever item was there before. The card starts
// invisible until there's something to show - the result, or, if the lookup runs long, a loading
// state. Repeat searches (including back/forward) resurface the cached card - result or error -
// with no network request, even after it was detached by a later search.
function post(url, key) {
  const seen = cardsByInput.get(key);
  if (seen) {
    if (seen._iteminfo) renderLinks(seen, seen._iteminfo, url, openedFromFor(url));
    resurface(seen);
    // a re-view moves the item up in Recent lookups
    recordRecentFromCard(seen, key);
    return;
  }

  const card = controls.template.content.firstElementChild.cloneNode(true);
  // invisible until revealed below
  card.classList.add("pending");
  // s/a/d/m links can need a Game Coordinator lookup (seconds), while hex cert links decode
  // locally (instant). Set expectations when a slow lookup is possible.
  if (/^[SM]\d+A\d+D\d+$/.test(key)) {
    card.querySelector(".card-name").textContent = "Looking up in-game…";
  }
  showOnlyCard(card);
  cardsByInput.set(key, card);

  let settled = false;
  const loadingTimer = setTimeout(() => {
    // slow lookup: show the shimmer
    if (!settled) card.classList.remove("pending");
  }, LOADING_DELAY_MS);
  const reveal = () => {
    settled = true;
    clearTimeout(loadingTimer);
    card.classList.remove("pending");
  };

  // The page asked for the item it was opened on before this script arrived (index.html). That
  // answer is taken, once, when it is the answer to this question; anything else is asked now.
  const address = `/api?${new URLSearchParams({url})}`;
  const asked = window.__asked;
  window.__asked = null;
  // The code that draws an item in 3D, on its way while the item is looked up and not after it.
  if (!navigator.connection?.saveData) in3d(() => {});
  (asked && asked.url === address ? asked.response : fetch(address))
    .then((response) => response.json())
    .then((iteminfo) => {
      if (iteminfo.error) {
        reveal();
        renderErrorCard(card, iteminfo.error);
        return;
      }

      // Same item reached via a different link form: drop the fresh card and resurface the
      // one already on the page, pointing this search at it too.
      const assetId = String(iteminfo.a || iteminfo.itemid || "");
      const twin = assetId && cardsByAssetId.get(assetId);
      if (twin && twin !== card) {
        settled = true;
        clearTimeout(loadingTimer);
        card.remove();
        cardsByInput.set(key, twin);
        resurface(twin);
        recordRecentFromCard(twin, key);
        return;
      }

      reveal();
      try {
        populateCard(card, iteminfo, url);
        if (assetId) cardsByAssetId.set(assetId, card);
        // stash so a later re-view (from cache) can re-record it
        card._iteminfo = iteminfo;
        addRecentItem(iteminfo, key);
      } catch (e) {
        renderErrorCard(card, "An error occurred while displaying the item data");
        throw e;
      }
    })
    .catch(() => {
      reveal();
      renderErrorCard(card, "Failed to load item details");
      // A one-off network blip shouldn't be resurfaced for the rest of the session the way a
      // server-reported error intentionally is. Drop the cached card so a re-search retries the
      // fetch. (The assetid twin is only set on success, so there's nothing to clear here.)
      cardsByInput.delete(key);
    })
    // Whatever it came to, the page may now have a name to go by and somewhere to put focus.
    .finally(() => { syncTitle(); keepFocus(); });
}

// Exposed for unit tests under Node/CommonJS. The browser has no `module`, so this is skipped
// there and the functions stay ordinary globals loaded via <script>.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    renderName, renderPrice, renderTag, renderFloat, renderErrorCard, renderLinks, itemTitle, submitSearch, kindOfInput,
    __setControls: (c) => { controls = c; },
  };
}

// Bootstrap last, so everything this module defines (post(), LOADING_DELAY_MS, …) is
// initialized before initSearch can replay a queued/deep-linked search. Deferred script ⇒ the
// DOM is already parsed, so init right away rather than waiting for `load` (which on a slow link
// trails behind fonts/images, needlessly delaying the handlers); fall back to DOMContentLoaded
// if this is ever loaded without `defer`.
if (typeof document !== 'undefined') {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initSearch);
  } else {
    initSearch();
  }
}
