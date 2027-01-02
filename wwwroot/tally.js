// What this page was used for, for the totals its server keeps (Services/UsageCounts.cs). A note is
// a name off the server's list, sent once a page at most. Nothing goes with it: not what was typed
// or looked up, nor who by, nor when. The other scripts leave theirs in window.__tally, which the
// page makes before any of them (index.html).
(() => {
  const notes = window.__tally;
  if (!notes || !navigator.sendBeacon) return;
  const note = (name) => notes.add(name);

  // What is used by being pressed, and what by being changed. The first that fits is the one.
  const USED = {
    click: {
      ".card-inspect, [data-field=inspect-link]": "inspect",
      "[data-link=steam], [data-field=steam-link]": "steam_link",
      ".card-copy": "copy_link",
      ".example-item": "example",
      ".recent-row": "recent",
      "#sort-order": "sort_order",
      "[data-attr=star]": "filter_star",
      "[data-attr=stattrak]": "filter_stattrak",
      "[data-attr=souvenir]": "filter_souvenir",
      "[data-attr=special]": "filter_special",
      "[data-tier]": "filter_rarity",
      "#inventory-grid > *": "open_item",
    },
    input: {
      "#search-input": "filter_name",
      "#filter-type": "filter_type",
      "#filter-wear": "filter_wear",
      ".float-slider-track, .float-range": "filter_float",
      "#show-no-float": "filter_no_float",
      "#show-prices": "prices",
      "#sort-select": "sort",
    },
  };
  for (const [type, names] of Object.entries(USED)) {
    document.addEventListener(type, (e) => {
      const path = e.composedPath();   // into a card's shadow tree, where its links are
      const of = Object.keys(names).find((selector) => path.some((el) => el.matches?.(selector)));
      if (of) note(`use.${names[of]}`);
    }, { capture: true, passive: true });
  }

  const coarse = matchMedia("(pointer: coarse)").matches;
  note(`visit.${!coarse ? "computer" : Math.min(screen.width, screen.height) < 600 ? "phone" : "tablet"}`);

  const KNOWN = {
    here: /(^|\.)skinstats\.app$/,
    search: /^((www|m|cn)\.)?(google|bing|baidu|yandex|ecosia|qwant|startpage|kagi|duckduckgo)\.|(^|\.)search\.(yahoo|brave)\.|quicksearchbox/,
    reddit: /(^|\.)reddit\.com$|^com\.reddit\./,
    steam: /(^|\.)steam(community|powered)\.com$/,
  };
  const from = document.referrer && new URL(document.referrer).hostname;
  note(`from.${!from ? "none" : from === location.hostname ? "here" :
    Object.keys(KNOWN).find((name) => KNOWN[name].test(from)) || "other"}`);

  // A time becomes the seconds it was under; an error, the script of ours it was in.
  function nameOf(said) {
    const [name, value] = said.split(" ");
    if (name.endsWith(".in")) {
      const under = [1, 2, 4, 8].find((seconds) => value < seconds * 1000);
      return `${name}_${under ? under + "s" : "longer"}`;
    }
    if (name !== "error") return name;
    const at = value && new URL(value, location.href);
    if (!at || at.origin !== location.origin) return "";   // an extension's, or another site's
    return `error.${(/([^/]+)\.js$/.exec(at.pathname)?.[1] || "page").replace(/-/g, "_")}`;
  }

  const sent = new Set();
  function send() {
    const names = [];
    for (const said of notes) {
      const name = nameOf(said), once = name.replace(/\.in_.*/, ".in");   // one time of each kind
      if (name && !sent.has(once)) names.push(name);
      sent.add(once);
    }
    notes.clear();
    if (names.length) navigator.sendBeacon("/api/tally", names.join(" "));
  }

  // The visit once the page has loaded, out of everything's way; the rest as it is left, which is
  // also when it is only put aside: nothing says whether it will come back.
  const start = () => setTimeout(() => (document.prerendering
    ? document.addEventListener("prerenderingchange", send, { once: true }) : send()));
  if (document.readyState === "complete") start(); else addEventListener("load", start, { once: true });
  document.addEventListener("visibilitychange", () => { if (document.hidden) send(); });
  addEventListener("pagehide", send);
})();
