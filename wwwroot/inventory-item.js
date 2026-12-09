// Web Component for Inventory Items
class InventoryItem extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.itemData = {};
    this.itemIndex = 0;
    this.needsUpdate = false;
  }

  connectedCallback() {
    // Cards are reused across re-renders (filter/sort moves re-connect them), so only
    // build the shadow DOM on the first connection.
    if (!this.shadowRoot.firstChild) {
      this.render();
    }
    // If data was set before connection, update display now
    if (this.needsUpdate) {
      this.updateDisplay();
      this.needsUpdate = false;
    }
  }

  render() {
    const template = document.getElementById('inventory-item-template');
    const clone = template.content.cloneNode(true);
    
    // Build the component stylesheet once and share it across every card via
    // adoptedStyleSheets, instead of injecting (and re-parsing) this CSS into all
    // ~200 shadow roots individually. It is written as pieces so that what explains each one is
    // a JavaScript comment, which is not sent, rather than a CSS comment inside a string, which is.
    if (!InventoryItem._styleSheet && !InventoryItem._styleText) {
      const css = [
        // A card is a skin on a small stage and three lines beside it: what it is and what it
        // costs, its wear and float on the 0-1 scale, and its pattern with what is stuck to it.
        // The colours and type are the page's (styles.css names them); the rarity colour arrives
        // as --rc, set on the host by updateDisplay. The host's transition names only the
        // properties that animate (not 'all', which would also watch layout properties).
        //
        // The card is a container, for the pattern line to ask how wide it is (below), and that
        // makes it a layer of its own: what is lifted inside one card (the buttons, a tooltip)
        // is never weighed against what is lifted inside another. The card in use is the top
        // layer, since a tooltip is wider than the card it belongs to and would otherwise run
        // under the next one along.
        `:host {
          position: relative;
          display: flex;
          gap: 12px;
          padding: 8px;
          border: 1px solid var(--line);
          border-radius: 10px;
          background-color: var(--surface);
          transition: background-color 0.16s ease, border-color 0.16s ease, transform 0.16s var(--ease);
          container: card / inline-size;
          --ground: var(--surface);
        }
        :host(:hover) {
          border-color: var(--line-2);
          background-color: var(--hover);
          --ground: var(--hover);
        }
        :host(:active) {
          transform: scale(0.99);
        }
        :host(:focus-within) {
          z-index: 1;
        }
        :host(:hover) {
          z-index: 2;
        }
        :host(.error) {
          border-color: color-mix(in srgb, var(--error) 55%, #0000);
        }`,

        // The page's focus ring does not reach into a shadow tree. The name's is drawn round the
        // whole card, which is what its link covers.
        `:focus-visible,
        .item-name:focus-visible::after {
          outline: 2px solid var(--pop);
          outline-offset: 2px;
        }
        .item-name:focus-visible {
          outline: 0;
        }`,

        // The stage: lit from below in the rarity's colour, with a line of it along the bottom.
        `.stage {
          position: relative;
          flex: 0 0 108px;
          height: 80px;
          border-radius: 6px;
          background: var(--stage);
          box-shadow: inset 0 -2px var(--rc, #0000);
        }
        .stage::before {
          content: "";
          position: absolute;
          inset: 0;
          border-radius: inherit;
          background: radial-gradient(85% 95% at 50% 100%, var(--rc, #0000) 0%, #0000 72%);
          opacity: 0.26;
          transition: opacity 0.28s ease;
        }
        :host(:hover) .stage::before {
          opacity: 0.52;
        }`,

        // Under the pointer the skin lifts toward it.
        `.item-image {
          position: absolute;
          inset: 3px 6px 5px;
          width: 96px;
          height: 72px;
          object-fit: contain;
          transition: transform 0.28s var(--ease), filter 0.28s ease;
        }
        :host(:hover) .item-image {
          transform: scale(1.09) rotate(-1.5deg);
          filter: drop-shadow(0 8px 8px rgb(0 0 0 / 55%));
        }`,

        // StatTrak or Souvenir, in the stage's corner where it costs the name no room. The
        // picture stands down out of its way: a pistol's fills its box to the top.
        `.tag {
          position: absolute;
          z-index: 1;
          top: 5px;
          left: 7px;
          color: var(--stattrak);
          font-size: 9.5px;
          font-weight: 700;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          text-shadow: 0 1px 2px rgb(0 0 0 / 80%);
        }
        .tag.souvenir {
          color: var(--souvenir);
        }
        .stage:has(.tag:not([hidden])) .item-image {
          inset: 14px 6px 5px;
          height: 61px;
        }`,

        // "×12" on the stage's lower left corner, on a card that stands for several identical
        // items. (The upper left is the tag's, and the lower right the buttons'.)
        `.stack-count {
          position: absolute;
          bottom: 6px;
          left: 4px;
          padding: 0 5px;
          border-radius: 999px;
          background-color: rgb(13 16 19 / 78%);
          font: 600 11px/16px var(--mono);
        }`,

        // Inspect, and the item's place in its owner's Steam inventory: over the stage's lower
        // right corner (the stage is 108px by 80px, 8px in), shown when the card is under the
        // pointer or holds the focus. Not the upper corners: a tag reaches across them.
        `.item-actions {
          position: absolute;
          z-index: 2;
          top: 56px;
          left: 56px;
          display: flex;
          justify-content: flex-end;
          gap: 4px;
          width: 56px;
          opacity: 0;
          transform: translateY(2px);
          transition: opacity 0.16s ease, transform 0.16s ease;
        }
        :host(:hover) .item-actions,
        :host(:focus-within) .item-actions {
          opacity: 1;
          transform: none;
        }

        .icon-btn {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 26px;
          height: 26px;
          border-radius: 50%;
          background-color: rgb(13 16 19 / 78%);
          color: var(--text);
          transition: background-color 0.16s ease, color 0.16s ease;
        }
        .icon-btn svg {
          width: 13px;
          height: 13px;
        }`,

        // The inspect link is a steam:// URL; suppress iOS Safari's native long-press menu (which
        // can't copy a custom-scheme link) so enableLongPressCopy can handle the hold instead.
        `.icon-btn[data-field="inspect-link"] {
          -webkit-touch-callout: none;
        }`,

        // Hovered, held past the copy threshold (.arming), or just copied. Then the text beside
        // the stage.
        `.icon-btn:hover,
        .icon-btn.arming,
        .icon-btn.copied {
          background-color: var(--pop);
          color: var(--bg);
        }
        .icon-btn.copied {
          position: relative;
        }

        .item-info {
          display: flex;
          flex: 1;
          flex-direction: column;
          justify-content: space-between;
          gap: 2px;
          min-width: 0;
          padding: 1px 4px 1px 0;
        }`,

        // The name, and to its right what it costs with what is stuck to it under that. The name
        // may run to the second line; either way the head is two lines at most.
        `.item-head {
          display: grid;
          grid-template-columns: minmax(0, 1fr) auto;
          align-items: baseline;
        }`,

        // Two lines at most, and both fit beside the stage: a long name, or a name beside a price,
        // takes up the card's slack rather than growing it or losing its last word.
        `.item-name {
          display: -webkit-box;
          grid-row: 1 / span 2;
          min-width: 0;
          overflow: hidden;
          color: var(--text);
          font-size: 13.5px;
          font-weight: 600;
          letter-spacing: -0.005em;
          line-height: 1.22;
          text-decoration: none;
          overflow-wrap: anywhere;
          -webkit-box-orient: vertical;
          -webkit-line-clamp: 2;
        }`,

        // A name with no float line under it has the room for a third line, in the same card -
        // unless the line under it has stickers (an agent's patches), which can take it to a
        // second, and the two together would grow the card. Its finish runs on as text does:
        // over three lines, a finish whole and one run on are not always the same height, and
        // what chooses between them is told of the name's own size (see watch).
        `:host(.plain) .item-info:not(:has(.sticker-chip)) .item-name {
          -webkit-line-clamp: 3;
        }
        :host(.plain) .fin {
          display: inline;
          white-space: normal;
        }`,

        // The whole card is the link to its item: the name's link, stretched over the card. What
        // has a use of its own on the card (below) is lifted over it, and whichever of those is
        // showing its tooltip over the rest - the buttons included.
        `.item-name[href]::after {
          content: "";
          position: absolute;
          inset: 0;
          border-radius: 10px;
        }
        .price-tag,
        .float-value,
        .float-bar,
        .sticker-chip,
        .decal-total {
          position: relative;
          z-index: 1;
        }
        [data-label]:is(:hover, :focus),
        .float-bar:is(:hover, :focus) {
          z-index: 3;
        }`,

        // "AK-47 | Redline" is drawn as a quiet weapon and a bold finish. The bar is still in the
        // text, for a copy and for a screen reader; it just is not drawn.
        `.wpn {
          margin-right: 0.28em;
          color: var(--text-2);
          font-weight: 500;
        }
        .sep {
          font-size: 0;
        }`,

        // The finish is one piece: a name that needs a second line breaks before it, "M4A4 /
        // Evil Daimyo", and not a word into it. Except where that would cost the name: a finish
        // too long for a line of its own, or one a line-taking weapon would push out of sight,
        // runs on as text does (.wrap, set once the card's width is known: see measureName).
        `.fin {
          display: inline-block;
          max-width: 100%;
          white-space: nowrap;
        }
        .fin.wrap {
          display: inline;
          white-space: normal;
        }

        .item-name.genuine::before {
          content: "Genuine  ";
          color: var(--genuine);
        }
        .item-name.vintage::before {
          content: "Vintage  ";
          color: var(--vintage);
        }
        .item-name.valve::before {
          content: "Valve  ";
          color: var(--valve);
        }
        .item-name.selfmade::before {
          content: "Self-Made  ";
          color: var(--selfmade);
        }`,

        // Skinport price, beside the name. Hidden by default, revealed only when "Prices" is on
        // (host gets show-price) AND we have a price for this item (.has-price). The $ makes the
        // number self-describing, so no "Price:" label.
        `.price-tag {
          display: none;
          grid-column: 2;
          margin-left: 8px;
          font: 500 12.5px/16.5px var(--mono);
          font-variant-numeric: tabular-nums;
          white-space: nowrap;
        }
        :host([show-price]) .price-tag.has-price {
          display: inline;
        }

        .detail-line {
          display: flex;
          align-items: center;
          gap: 8px;
          min-height: 16px;
          font-size: 12px;
        }`,

        // A rare pattern and a full set of stickers do not fit one line of a narrow card. There the
        // chip says whose number it follows, so the word goes; and past that the stickers drop to
        // a line of their own rather than push the card off the screen.
        `.detail-line[data-field="pattern-line"] {
          flex-wrap: wrap;
          row-gap: 2px;
          min-height: 22px;
        }
        @container card (width < 350px) {
          .detail-line:has(.special-chip):has(.sticker-chip) .detail-label {
            display: none;
          }
          .detail-line:has(.special-chip):has(.sticker-chip) [data-field="pattern"] {
            margin-left: 0;
          }
        }

        .detail-label {
          color: var(--text-3);
        }

        .detail-value {
          font-family: var(--mono);
          font-size: 12.5px;
          font-variant-numeric: tabular-nums;
        }
        [data-field="pattern"] {
          margin-left: -4px;
        }`,

        // A skin's rarity is the colour of its stage, so the word is kept for a screen reader and
        // not drawn. An item with no float or pattern (.plain) has the room, and shows it - in
        // the page's quiet grey (hence !important over the inline colour, which is there for the
        // text a screen reader meets): as text on this ground the rarity blues are too dim to read.
        `.rarity-text {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
          white-space: nowrap;
        }
        :host(.plain) .rarity-text {
          position: static;
          width: auto;
          height: auto;
          clip-path: none;
          color: var(--text-2) !important;
        }
        :host(.plain) .rarity-text:not(:empty)::before {
          content: "";
          display: inline-block;
          width: 7px;
          height: 7px;
          margin-right: 6px;
          border-radius: 50%;
          background: var(--rc);
        }`,

        // Rare-pattern chip. Border/background tint + dot fill are set inline per-kind by
        // buildSpecialChip (special-chip.js); this mirrors the light-DOM rules in styles.css.
        `.special-chip {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          max-width: 100%;
          padding: 0 8px 0 6px;
          border: 1px solid var(--line-2);
          border-radius: 999px;
          font-size: 11px;
          font-weight: 600;
          line-height: 1.5;
        }
        .special-chip__dot {
          width: 7px;
          height: 7px;
          flex: 0 0 auto;
          border-radius: 50%;
        }`,

        // Let the label wrap as a last resort so a long "92% / 45% mag" never overflows.
        `.special-chip__text {
          min-width: 0;
          overflow-wrap: anywhere;
        }`,

        // No taller than the figures beside it: the float's scale runs under the line, and under
        // this. It can close to nothing (see the float line, below), so its width is bounded for
        // that to be a movement and not a jump.
        `.wear-pill {
          flex: 0 0 auto;
          max-width: 40px;
          padding: 0 5px;
          overflow: hidden;
          border-radius: 4px;
          background: color-mix(in srgb, currentcolor 14%, #0000);
          font: 600 10.5px/1.2 var(--mono);
          white-space: nowrap;
          transition: max-width 0.25s ease, padding 0.25s ease, margin 0.25s ease, opacity 0.2s ease;
        }
        .wear-pill.fn { color: var(--fn); }
        .wear-pill.mw { color: var(--mw); }
        .wear-pill.ft { color: var(--ft); }
        .wear-pill.ww { color: var(--ww); }
        .wear-pill.bs { color: var(--bs); }`,

        // 0-1 float scale with the five wear zones; the needle shows where this item sits. It is
        // a rule under the float line, as wide as the line: the line itself is the number's, and
        // the scale is a few times longer than it was beside it. It is drawn across the line's
        // lower edge, in the room figures leave under themselves (they have no descenders), so
        // the card is no taller for it and a two-line name does not push it into the pattern
        // line. The line is set tight for that and the room it gives up is kept under it, so
        // the figures stand clear of the scale by more than its own height. Tight whatever it
        // holds, and never shorter than its figures: a line still being looked up, or one that
        // says its lookup failed, is as tall as one with its float on it.
        `[data-field="float-line"] {
          position: relative;
          min-height: 13px;
          padding-bottom: 4.5px;
          line-height: 1.04;
        }
        .float-bar {
          position: absolute;
          right: 0;
          bottom: -1.5px;
          left: 0;
          height: 3px;
          border-radius: 2px;
          background: var(--ramp);
        }`,

        // Invisible halo so the 3px bar doesn't demand pixel-perfect hovering for its tooltip.
        // Downwards: above it is the number, which has a press of its own.
        `.float-bar::after {
          content: "";
          position: absolute;
          inset: 0 0 -5px;
        }`,

        // Wear values this skin's paint kit can't roll, dimmed like the float filter
        // slider's out-of-range portions.
        `.float-bar-dim {
          position: absolute;
          top: 0;
          height: 100%;
          background-color: color-mix(in srgb, var(--surface) 82%, #0000);
        }
        .float-bar-dim:first-child {
          left: 0;
          border-radius: 2px 0 0 2px;
        }
        .float-bar-dim:nth-child(2) {
          right: 0;
          border-radius: 0 2px 2px 0;
        }`,

        // The needle, --at along the scale, and all of it on the scale: its middle is kept half
        // its width from either end, where a float of 0.00005 would have hung it off the side.
        `.float-marker {
          position: absolute;
          top: -1px;
          left: clamp(1px, var(--at), 100% - 1px);
          width: 2px;
          height: 5px;
          margin-left: -1px;
          border-radius: 1px;
          background-color: #fff;
          box-shadow: 0 0 0 2px color-mix(in srgb, var(--surface) 90%, #0000);
        }`,

        // Still being looked up: a bar where the value will be, breathing. The words stay in the
        // tree for a screen reader.
        `.loading-placeholder {
          width: 56px;
          height: 9px;
          overflow: hidden;
          border-radius: 3px;
          background: var(--raised);
          color: #0000;
          user-select: none;
          animation: breathe 1.4s ease-in-out infinite;
        }

        .error-message {
          color: var(--error);
          font-family: var(--font);
        }`,

        // Applied stickers / charms: small thumbnails closing the pattern line. Hidden entirely
        // when the item has none. They take what the line has left and sit at its end, and on
        // its floor: 2px shorter than the line, with both of them kept from the float's scale
        // above.
        `.item-stickers {
          display: flex;
          flex: 1 0 auto;
          align-items: center;
          align-self: flex-end;
          justify-content: flex-end;
          gap: 3px;
          min-width: 0;
        }
        .item-stickers[hidden] {
          display: none;
        }`,

        // A chip is as wide as its picture, and gives way before the line does: the picture keeps
        // its size and runs out of the chip, under the next one. So the square is drawn behind
        // the chip rather than by it, and the ring of a chip the keyboard is on goes round that.
        `.sticker-chip {
          display: grid;
          flex: 0 1 20px;
          grid-template: 20px / 20px;
          place-items: center;
          min-width: 0;
        }
        .sticker-chip:last-child {
          flex: none;
        }
        .sticker-chip::before {
          content: "";
          position: absolute;
          z-index: -1;
          inset: 0 auto 0 0;
          box-sizing: border-box;
          width: 20px;
          border-radius: 4px;
          background-color: var(--stage);
        }
        .sticker-chip:focus-visible {
          outline: 0;
        }
        .sticker-chip:focus-visible::before {
          outline: 2px solid var(--pop);
          outline-offset: 2px;
        }`,

        // Four or five ask the line for only the room three take, and six for little more. Given
        // just that, they lie over one another like a hand of cards; given more, they spread out,
        // side by side once there is room for all of them. Each has an edge in the card's own
        // colour (--ground, which follows the pointer) to part it from the one it lies on: over
        // the card itself, where the chips stand apart, that edge is not to be seen.
        `.item-stickers:has(.sticker-chip:nth-child(4)) {
          flex-basis: 68px;
        }
        .item-stickers:has(.sticker-chip:nth-child(6)) {
          flex-basis: 80px;
        }
        .item-stickers:has(.sticker-chip:nth-child(4)) .sticker-chip + .sticker-chip::before {
          box-shadow: -1.5px 0 var(--ground);
        }`,

        // Charms get a ring so they read as a different kind of decal even though the prefix is
        // stripped from their name; a Sticker Slab (a sealed sticker in the charm slot) a blue one.
        // A border, which the edge above does not take away from the fourth of a set.
        `.sticker-chip.charm::before {
          border: 1px solid var(--text-3);
        }
        .sticker-chip.charm.slab::before {
          border-color: #5e98d9;
        }

        .sticker-chip img {
          display: block;
          max-width: 100%;
          max-height: 100%;
        }

        .sticker-chip.placeholder {
          color: var(--text-3);
          font-size: 12px;
          font-weight: 700;
        }`,

        // What the applied decals cost, under the item's own price: beside it and not part of it.
        // A price, so it shows only while prices do.
        `.decal-total {
          display: none;
          grid-area: 2 / 2;
          justify-self: end;
          color: var(--text-2);
          font: 11px/14px var(--mono);
          white-space: nowrap;
        }
        :host([show-price]) .decal-total {
          display: inline;
        }`,

        // Tooltips: a decal's name, a skin's float range, how many kills, what a price rests on
        // (see setTip) - on hover, focus or tap. A small box that rises to meet the pointer, and
        // the one thing on the card that casts a shadow. The box exists only while it is shown:
        // a hidden one would still be laid out, and one hanging off the last card of a row would
        // widen the page. --tt-shift nudges it back on-screen near a viewport edge (set by
        // enableTooltip).
        `[data-label]:is(:hover, :focus)::after,
        .float-bar[data-range]:is(:hover, :focus)::before,
        .icon-btn.copied::after {
          content: attr(data-label);
          position: absolute;
          z-index: 5;
          bottom: calc(100% + 6px);
          left: 50%;
          transform: translateX(calc(-50% + var(--tt-shift, 0px)));
          padding: 7px 10px;
          border: 1px solid rgb(255 255 255 / 12%);
          border-radius: 8px;
          background-color: #232932;
          box-shadow: 0 8px 24px rgb(0 0 0 / 50%);
          color: var(--text);
          font: 500 12px/1.4 var(--font);
          letter-spacing: 0;
          text-shadow: none;
          text-transform: none;
          white-space: nowrap;
          transition: opacity 0.14s ease, translate 0.14s ease;
          pointer-events: none;
        }
        @starting-style {
          [data-label]:is(:hover, :focus)::after,
          .float-bar[data-range]:is(:hover, :focus)::before,
          .icon-btn.copied::after {
            opacity: 0;
            translate: 0 4px;
          }
        }
        .float-bar[data-range]:is(:hover, :focus)::before {
          content: attr(data-range);
          bottom: calc(100% + 20px);
        }
        .icon-btn.copied::after {
          content: "Copied";
        }
        .tag[data-label]::after {
          top: calc(100% + 6px);
          bottom: auto;
        }`,

        // The float line is the wear label and the float: its six decimals, then the rest of its
        // digits, quieter, for as far as the line goes. On most cards that is all of them. Where
        // it is not, the last ones fade out at the line's end (.cut, set by fitFloat), and opening
        // the number - hover, focus, or a finger's first tap - closes the label, so the number
        // slides into its place and the rest slide out after it. A number too long even for the
        // whole line (floats under 0.0001, on the narrowest cards) is set smaller while it is
        // open, rather than cut: those are the digits somebody is there to read. The number's
        // box reaches down to the scale without taking room for it, so a press between the two
        // is still a press on the number.
        `.float-value {
          display: inline-flex;
          flex: 0 1 auto;
          align-items: baseline;
          min-width: 0;
          margin-bottom: -3px;
          padding-bottom: 3px;
          white-space: nowrap;
          transition: font-size 0.25s ease;
        }
        .float-short {
          flex: none;
        }
        .float-rest {
          display: inline-block;
          min-width: 0;
          overflow: hidden;
          color: var(--text-3);
          white-space: pre;
        }
        .cut .float-rest {
          mask-image: linear-gradient(90deg, #000 calc(100% - 1.3em), #0000);
        }`,

        // Open. A pointer that can hover opens it that way; a finger's hover outlasts its tap,
        // so there it is the focus alone.
        ...[':focus', ':hover'].map((open) => {
          const rules = `.cut:has(> .float-value${open}) .wear-pill {
            max-width: 0;
            margin-right: -8px;
            padding-inline: 0;
            opacity: 0;
          }
          .cut .float-value${open} .float-rest {
            mask-image: none;
          }
          .cut .float-value.squeeze${open} {
            font-size: var(--open-size);
          }`;
          return open === ':hover' ? `@media (hover: hover) { ${rules} }` : rules;
        }),

        // Copied: the word stands in for the number for a moment, and nothing on the line moves.
        `.float-value.copied > * {
          visibility: hidden;
        }
        .float-value.copied::before {
          content: "Copied";
          position: absolute;
          left: 0;
        }`,

        // Both figures sit at the card's right edge, so their box hangs from that edge and wraps -
        // it stays inside the card, where a centred one would run under the next card along. They
        // open downwards, as the tag's does: they are the card's first lines, and above the first
        // row of cards is the bar of controls.
        `.price-tag[data-label]::after,
        .decal-total[data-label]::after {
          top: calc(100% + 6px);
          bottom: auto;
          left: auto;
          right: 0;
          transform: none;
          width: max-content;
          max-width: 220px;
          white-space: normal;
        }`,

        // A price has something behind it, and says so.
        `.price-tag[data-label] {
          text-decoration: underline dashed var(--line-2);
          text-underline-offset: 3px;
          cursor: help;
        }`,

        // With no pointer to hover with, a card is its link and nothing else: the buttons are on
        // the item's own page.
        `@media (hover: none) {
          .item-actions {
            display: none;
          }
        }`,

        // On a phone a card is the width of the screen, and its type is a size up.
        `@media (width <= 760px) {
          .item-name {
            font-size: 14.5px;
          }
          .price-tag,
          .detail-value {
            font-size: 13px;
          }
          .detail-line {
            font-size: 12.5px;
          }
          [data-field="float-line"] {
            min-height: 13.52px;
          }
          .wear-pill {
            font-size: 11px;
          }
          .special-chip,
          .decal-total {
            font-size: 11.5px;
          }
        }

        @keyframes breathe {
          50% { opacity: 0.45; }
        }

        @media (prefers-reduced-motion: reduce) {
          :host,
          *,
          *::before,
          *::after {
            animation: none !important;
            transition: none !important;
          }
        }
`,
      ].join('\n');
      if ('adoptedStyleSheets' in Document.prototype &&
          typeof CSSStyleSheet !== 'undefined' && 'replaceSync' in CSSStyleSheet.prototype) {
        InventoryItem._styleSheet = new CSSStyleSheet();
        InventoryItem._styleSheet.replaceSync(css);
      } else {
        InventoryItem._styleText = css; // fallback for browsers without constructable stylesheets
      }
    }

    if (InventoryItem._styleSheet) {
      this.shadowRoot.adoptedStyleSheets = [InventoryItem._styleSheet];
    } else {
      const style = document.createElement('style');
      style.textContent = InventoryItem._styleText;
      this.shadowRoot.appendChild(style);
    }
    this.shadowRoot.appendChild(clone);
  }

  setItemData(item, index) {
    this.itemData = item;
    this.itemIndex = index;
    
    // If component is connected and rendered, update immediately
    if (this.isConnected && this.shadowRoot && this.shadowRoot.children.length > 0) {
      this.updateDisplay();
    } else {
      // Mark that we need to update when connected
      this.needsUpdate = true;
    }
  }

  updateDisplay() {
    if (!this.shadowRoot) {
      return;
    }

    const nameElement = this.shadowRoot.querySelector('[data-field="name"]');
    const rarityElement = this.shadowRoot.querySelector('[data-field="rarity"]');
    const inspectElement = this.shadowRoot.querySelector('[data-field="inspect-link"]');
    const steamLinkElement = this.shadowRoot.querySelector('[data-field="steam-link"]');
    const imageElement = this.shadowRoot.querySelector('[data-field="image"]');


    if (nameElement) {
      // A souvenir is marked from what Steam says of it, before it is looked up.
      nameElement.className = 'item-name';
      if (this.itemData.quality === 'Souvenir') {
        nameElement.classList.add('souvenir');
      }
      let itemName = this.itemData.name || this.itemData.market_name || 'Unknown Item';
      // A card does not draw the ★ Steam puts before a knife's or a pair of gloves' name: what
      // they are is in the name and the picture, and without it more names fit on one line.
      itemName = itemName.replace(/^★\s*/, '');
      this.setName(nameElement, itemName);
      this.linkToItem(nameElement);
    }
    // The label is on the card from the start, from what Steam says of the item: the picture
    // stands down for it (see .tag in the styles), and would jump if it came with the lookup.
    if (this.itemData.quality === 'Souvenir') this.setTag('souvenir', 'Souvenir');
    else if (/StatTrak/.test(this.itemData.quality)) this.tagStatTrak();

    this.updateWearPill(this.itemData.wear);

    if (rarityElement) {
      const rarity = this.itemData.rarity;
      rarityElement.textContent = (rarity && rarity !== 'Unknown') ? rarity : '';
      rarityElement.style.color = rarityColorOf(rarity);
    }

    this.renderPrice();
    this.renderStackCount();

    if (inspectElement) {
      inspectElement.href = this.itemData.inspect_link || '#';
      enableLongPressCopy(inspectElement); // long-press to copy the steam:// link (iOS Safari)
    }

    // Deep link to this exact item in the owner's Steam inventory page (730_2 is CS2's
    // app/context id). The owner id comes from the resolved inventory response; classic
    // S...A... inspect links carry both ids and serve as a fallback.
    if (steamLinkElement) {
      const match = (this.itemData.inspect_link || '').match(/S(\d+)A(\d+)/);
      const steamid = currentOwnerSteamId || (match && match[1]);
      const assetid = this.itemData.assetid || (match && match[2]);
      if (steamid && assetid) {
        steamLinkElement.href = `https://steamcommunity.com/profiles/${steamid}/inventory#730_2_${assetid}`;
        steamLinkElement.style.display = '';
      } else {
        steamLinkElement.style.display = 'none';
      }
    }

    // Set item image
    if (imageElement) {
      // The stage shows the art at 96x72, so ask for that rather than the full-size render
      // (setSteamImage, which also says which of Steam's hosts it is asked of).
      // `icon_url_large` is only in inventories cached before the server stopped sending both.
      // A whole address in its place is the catalog's picture, which the server sends for the
      // few skins Steam's own icon shows with no finish on them. It is used as it comes.
      const icon = this.itemData.icon_url_large || this.itemData.icon_url;
      if (icon) {
        setSteamImage(imageElement,
          /^https:\/\//.test(icon) ? icon : `${STEAM_IMAGE_HOST}/economy/image/${icon}`, 96, 72);
      } else {
        // Nothing to show: an empty frame's outline, so the stage is not just a dark box.
        imageElement.removeAttribute('srcset');
        imageElement.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 72'%3E%3Crect x='33' y='23' width='30' height='24' rx='3' fill='none' stroke='%237f8994' stroke-width='1.5' opacity='.5'/%3E%3C/svg%3E";
      }
      imageElement.alt = this.itemData.name || 'CS2 Item';
    }

    // The rarity's colour lights the stage (see .stage in the styles above).
    const rarityColor = this.getRarityColor(this.itemData.rarity);
    if (rarityColor) {
      this.style.setProperty('--rc', rarityColor);
    }

    if (this.itemData.inspect_link) {
      this.classList.add('loading');
    } else {
      // A case, capsule, key or pass: Steam gives it no inspect link, so there is nothing to
      // analyse and nothing to wait for. Show it finished from the start - no float or pattern
      // rows, no shimmer, and no inspect button pointing nowhere.
      this.classList.add('loaded');
      this.hideSkinRows();
      if (inspectElement) inspectElement.style.display = 'none';
    }
  }

  // "Weapon | Finish", drawn as a quiet weapon and a bold finish (.wpn / .sep in the styles
  // above). Anything without the bar is set whole. DOM nodes, never innerHTML: the name is
  // remote data.
  setName(nameElement, text) {
    const cut = text.indexOf(' | ');
    if (cut === -1) {
      nameElement.textContent = text;
    } else {
      const part = (className, content) => {
        const span = document.createElement('span');
        span.className = className;
        span.textContent = content;
        return span;
      };
      nameElement.replaceChildren(part('wpn', text.slice(0, cut)), part('sep', ' | '), part('fin', text.slice(cut + 3)));
    }
    InventoryItem.watch(nameElement, true);
  }

  // Whether the finish has to run on (.fin.wrap in the styles above): read with it in one piece,
  // which is how a name is built and how the observer below puts it before measuring. It has
  // to where it is wider than the name's line, and where the name would lose its end to the
  // line clamp with the finish whole on a line of its own.
  measureName() {
    const name = this.shadowRoot.querySelector('.item-name');
    const finish = name && name.querySelector('.fin');
    if (!finish || !name.clientWidth) return null; // no finish, or not laid out
    return { finish, wrap: finish.scrollWidth > finish.clientWidth || name.scrollHeight > name.clientHeight + 1 };
  }

  // What on a card is fitted to its width - the name's finish and the float's last digits - is
  // fitted when its room changes: the card changing width, a price arriving beside the name,
  // the page's own type arriving after the card was drawn, the float closing. One observer for
  // every card, which measures all of what changed before it changes any of it. Watching an
  // element anew (a name that has just been rebuilt) has it measured whether or not its size
  // has changed.
  static watch(element, anew) {
    if (typeof ResizeObserver === 'undefined') return;
    if (!InventoryItem._observer) {
      InventoryItem._observer = new ResizeObserver((entries) => {
        const hosts = [];
        for (const { target } of entries) {
          const { host } = target.getRootNode();
          if (!host) continue;
          const named = target.classList.contains('item-name');
          if (named) target.querySelector('.fin')?.classList.remove('wrap');
          hosts.push([host, named]);
        }
        const fits = hosts.map(([host, named]) => [host, named ? host.measureName() : host.measureFloat(), named]);
        for (const [host, fit, named] of fits) {
          if (named) fit?.finish.classList.toggle('wrap', fit.wrap);
          else host.applyFloat(fit);
        }
      });
      // A name's box does not change when its type does, and what fits in it may.
      document.fonts?.addEventListener?.('loadingdone', () => {
        for (const card of document.querySelectorAll('inventory-item')) {
          const name = card.shadowRoot?.querySelector('.item-name');
          if (name) InventoryItem.watch(name, true);
        }
      });
    }
    if (anew) InventoryItem._observer.unobserve(element);
    InventoryItem._observer.observe(element);
  }

  // The card is the way to its item's own page: its name is a link to the same ?q= that
  // pasting the item's inspect link into the search box makes, and the styles stretch that link
  // over the whole card. A plain click is answered in the page (post.js's search); any other
  // kind is the browser's, so the item opens in a new tab like any link. An item Steam gives no
  // inspect link (a case, a key) has no page, and its name is not a link.
  linkToItem(nameElement) {
    const command = (this.itemData.inspect_link || '')
      .replace(/^.*csgo_econ_action_preview(%20|\s+)/i, '').trim().toUpperCase();
    if (!/^([SM]\d+A\d+D\d+|[0-9A-F]{34,})$/.test(command)) {
      nameElement.removeAttribute('href');
      nameElement.onclick = null;
      return;
    }
    nameElement.href = `?q=${command}`;
    nameElement.onclick = (event) => {
      const newTab = event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
      if (newTab || !window.__submitSearch) return;
      event.preventDefault();
      window.__submitSearch(command, false, this);
    };
  }

  // StatTrak or Souvenir, said in the stage's corner. `tip` is what a StatTrak has counted,
  // opened like every other explanation on the card (hover, focus or tap - see setTip).
  setTag(kind, label, tip) {
    const tag = this.shadowRoot.querySelector('[data-field="tag"]');
    if (!tag) return;
    tag.className = `tag ${kind}`;
    tag.textContent = label;
    tag.hidden = false;
    setTip(tag, tip || '');
  }

  tagStatTrak() {
    const kills = this.itemData?.stattrak_kills;
    this.setTag('stattrak', 'StatTrak', kills != null ? `${kills.toLocaleString()} kills` : '');
  }

  // Skinport value, top-right (the CSS gates visibility on the show-price host attribute;
  // .has-price keeps it hidden for items we have no price for). Always the price of one copy,
  // on a stack too: the count is on the thumbnail, and the inventory's total is in the summary.
  renderPrice() {
    const priceTag = this.shadowRoot.querySelector('[data-field="price"]');
    if (!priceTag) return;
    const price = this.itemData.price;
    const cents = price && price.value;
    if (cents == null) {
      priceTag.textContent = '';
      setTip(priceTag, '');
      priceTag.classList.remove('has-price');
      return;
    }
    // A leading "~" marks an approximate value. The basis is worth spelling out but not on the
    // card - a median of real sales and a borrowed asking price are very different claims, and
    // only the tooltip (hover, focus or tap: see setTip) has room to say which this is.
    priceTag.textContent = (price.approximate ? '~' : '') + formatPriceCents(cents);
    setTip(priceTag, describePriceBasis(price));
    priceTag.classList.add('has-price');
  }

  // How many identical copies this card stands for (see stackItems in inventory.js). 1 for an
  // ordinary card, which shows no count at all.
  setStackCount(count) {
    const next = count > 1 ? count : 1;
    if (next === (this.stackCount || 1)) return;
    this.stackCount = next;
    if (this.shadowRoot && this.shadowRoot.firstChild) this.renderStackCount();
  }

  // The count sits on the thumbnail's corner, where an in-game inventory puts it, so it costs
  // the card no text and no height.
  renderStackCount() {
    const badge = this.shadowRoot.querySelector('[data-field="stack-count"]');
    if (!badge) return;
    const count = this.stackCount || 1;
    badge.hidden = count <= 1;
    badge.textContent = count > 1 ? `×${count}` : '';
    if (count > 1) badge.title = `${count} identical items`;
    else badge.removeAttribute('title');
  }

  // Drop the rows only a painted item has: the float line, the wear pill and the pattern seed.
  // The pattern line itself stays when it has a rarity to show - which, with no float beside
  // it, there is now room to spell out (see :host(.plain) in the styles).
  hideSkinRows() {
    this.classList.add('plain');
    const floatLine = this.shadowRoot.querySelector('[data-field="float-line"]');
    const patternLine = this.shadowRoot.querySelector('[data-field="pattern-line"]');
    const rarityElement = this.shadowRoot.querySelector('[data-field="rarity"]');
    const patternElement = this.shadowRoot.querySelector('[data-field="pattern"]');
    if (floatLine) floatLine.style.display = 'none';
    if (patternLine) {
      const hasRarity = rarityElement && rarityElement.textContent;
      patternLine.style.display = hasRarity ? '' : 'none';
      if (patternElement) patternElement.style.display = 'none';
      const patternLabel = patternLine.querySelector('.detail-label');
      if (patternLabel) patternLabel.style.display = 'none';
    }
    this.updateWearPill(null);
  }

  getRarityColor(rarity) {
    return rarityColorOf(rarity);
  }

  // Dim the parts of the float bar this skin can't roll. Each paint kit remaps the raw
  // 0-1 float into its own wear interval (commonly 0.06-0.80); the unreachable ends are
  // dimmed the same way the float filter slider dims its unselected range.
  applyFloatRange() {
    if (!floatRanges || this.paintIndex == null) return;
    const range = floatRanges[this.paintIndex];
    const bar = this.shadowRoot.querySelector('[data-field="float-bar"]');
    const left = this.shadowRoot.querySelector('[data-field="float-dim-left"]');
    const right = this.shadowRoot.querySelector('[data-field="float-dim-right"]');
    if (!range || !bar || !left || !right) return;
    const [min, max] = range;
    left.hidden = !(min > 0);
    left.style.width = `${min * 100}%`;
    right.hidden = !(max < 1);
    right.style.width = `${(1 - max) * 100}%`;

    // Feeds the instant styled tooltip (.float-bar::before shows attr(data-range)) with
    // the skin's possible wear range at the data's natural precision (0-0.672, 0.06-0.8).
    // Focusable so the tooltip is reachable by tap and keyboard, not just hover.
    bar.dataset.range = `Range: ${min}-${max}`;
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `This skin's float range: ${min} to ${max}`);
    bar.tabIndex = 0;
    enableTooltip(bar); // keep the tooltip on-screen near a grid edge (shared with decals.js)
  }

  // Whether the float line has room for the whole number beside the wear label (if not, digits
  // of it are hidden: .cut), and if not, whether the line alone has (if not, the size to set it
  // in while it is open). Read apart from being applied, so that a window being resized measures
  // every card and then changes every card, and not one after another.
  //
  // Nothing is read while the number is open: its label is shut then and its figures may be set
  // smaller, and it is measured again as it closes (see watchFloat).
  measureFloat() {
    const line = this.shadowRoot.querySelector('[data-field="float-line"]');
    const value = line && line.querySelector('.float-value');
    const rest = value && value.querySelector('.float-rest');
    if (!rest || !line.clientWidth) return null; // no float, or not laid out
    if (line.classList.contains('cut') && (this.shadowRoot.activeElement === value || value.matches(':hover'))) return null;
    // A pixel short of the line: these widths are whole numbers, and the figures' are not.
    const scale = (line.clientWidth - 1) / (value.firstChild.offsetWidth + rest.scrollWidth);
    return {
      line,
      value,
      cut: rest.scrollWidth > rest.clientWidth,
      openSize: scale < 1 ? `${(parseFloat(getComputedStyle(value).fontSize) * scale).toFixed(2)}px` : '',
    };
  }

  applyFloat(fit) {
    if (!fit) return;
    fit.line.classList.toggle('cut', fit.cut);
    fit.value.classList.toggle('squeeze', fit.openSize !== '');
    if (fit.value.style.getPropertyValue('--open-size') !== fit.openSize) {
      fit.value.style.setProperty('--open-size', fit.openSize);
    }
  }

  // Fit the float now, and again whenever the room its last digits have changes (see watch).
  watchFloat(rest) {
    this.applyFloat(this.measureFloat());
    InventoryItem.watch(rest);
  }

  // Compact wear badge (FN/MW/FT/WW/BS), colored to match the float bar zones.
  updateWearPill(wearName) {
    const pill = this.shadowRoot.querySelector('[data-field="wear-pill"]');
    if (!pill) return;
    const abbrev = WEAR_ABBREVIATIONS[wearName];
    if (abbrev) {
      pill.textContent = abbrev;
      pill.className = `wear-pill ${abbrev.toLowerCase()}`;
      pill.title = wearName;
      pill.hidden = false;
    } else {
      pill.hidden = true;
    }
  }

  updateWithDetails(itemData, inspectLink) {
    const floatElement = this.shadowRoot.querySelector('[data-field="float"]');
    const floatLabel = this.shadowRoot.querySelector('[data-field="float-label"]');
    const floatBar = this.shadowRoot.querySelector('[data-field="float-bar"]');
    const floatMarker = this.shadowRoot.querySelector('[data-field="float-marker"]');
    const floatLine = this.shadowRoot.querySelector('[data-field="float-line"]');
    const patternLine = this.shadowRoot.querySelector('[data-field="pattern-line"]');
    const rarityElement = this.shadowRoot.querySelector('[data-field="rarity"]');
    const patternElement = this.shadowRoot.querySelector('[data-field="pattern"]');
    const nameElement = this.shadowRoot.querySelector('[data-field="name"]');
    const inspectElement = this.shadowRoot.querySelector('[data-field="inspect-link"]');

    if (itemData.error) {
      // Keep existing basic info, just mark as error and update loading fields
      this.classList.remove('loading');
      this.classList.add('error');
      
      // Only update the fields that were showing "Analyzing..."
      if (floatElement) {
        floatElement.innerHTML = 'Analysis Failed';
        floatElement.classList.remove('loading-placeholder');
        floatElement.classList.add('error-message');
      }
      
      if (patternElement) {
        patternElement.innerHTML = 'Analysis Failed';
        patternElement.classList.remove('loading-placeholder');
        patternElement.classList.add('error-message');
      }
      
      return;
    }

    this.classList.remove('loading');
    this.classList.add('loaded');
    // skin3d.js reads which item a hovered card is
    this.details = itemData;

    // Items with no paint (paintindex 0) - medals, coins, pins, music kits, graffiti,
    // vanilla knives, etc. - have no float, pattern, or skin. "Float: 0", "Pattern: 0",
    // "Factory New" and "| Vanilla" are all meaningless for them, so we drop those rows.
    const hasSkin = Number(itemData.paintindex) > 0;
    if (hasSkin) {
      if (floatLine) floatLine.style.display = '';
    } else {
      this.hideSkinRows();
    }

    // Enhance the name with detailed info if we got weapon/skin data
    if (itemData.weapon && itemData.skin && nameElement) {
      nameElement.className = 'item-name';
      // Skinned weapons show "Weapon | Skin". For skinless items (stickers, music kits,
      // graffiti, etc.) the GC only returns a generic category word, so keep Steam's full
      // name, less its ★ (see above).
      // Built as DOM nodes, never innerHTML: the Steam name is remote data.
      const nameText = hasSkin
        ? `${itemData.weapon} | ${itemData.skin}`
        : (this.itemData.name || this.itemData.market_name || itemData.weapon || '').replace(/^★\s*/, '');
      this.setName(nameElement, nameText);
      // The rare-pattern note is not appended to the name - it renders as a chip after the
      // Pattern seed (see below) - and StatTrak is a tag on the stage, with its kill count
      // behind it.
      if (itemData.stattrak) this.tagStatTrak();
      // Handle special qualities (quality field defines provenance/category)
      if (itemData.quality === 1) {
        nameElement.classList.add('genuine');
      } else if (itemData.quality === 2) {
        nameElement.classList.add('vintage');
      } else if (itemData.quality === 6) {
        nameElement.classList.add('valve');
      } else if (itemData.quality === 7) {
        nameElement.classList.add('selfmade');
      } else if (itemData.quality === 12) {
        nameElement.classList.add('souvenir');
        this.setTag('souvenir', 'Souvenir');
      }
    }

    // Update float value - 6 decimal places, then the rest of the digits for as far as the line
    // goes (see .float-value CSS). Truncated rather than rounded, so the two parts read as the
    // one number they are.
    if (floatElement && hasSkin) {
      const paintwearFloat = uint32ToFloat32(itemData.paintwear);
      const fullFloat = paintwearFloat.toString();
      const dot = fullFloat.indexOf('.');
      const splitAt = (dot !== -1 && !fullFloat.includes('e')) ? dot + 7 : fullFloat.length;
      const short = document.createElement('span');
      short.className = 'float-short';
      short.textContent = fullFloat.slice(0, splitAt);
      const rest = document.createElement('span');
      rest.className = 'float-rest';
      rest.textContent = fullFloat.slice(splitAt);
      floatElement.replaceChildren(short, rest);
      floatElement.classList.add('float-value');
      floatElement.style.cursor = 'copy';
      floatElement.classList.remove('loading-placeholder');

      // The wear pill + value + position bar say it all; drop the "Float:" label.
      if (floatLabel) floatLabel.style.display = 'none';
      if (floatBar && floatMarker) {
        // How far along the scale (see .float-marker in the styles, which keeps it on it).
        floatMarker.style.setProperty('--at', `${Math.min(100, Math.max(0, paintwearFloat * 100))}%`);
        floatBar.hidden = false;
        // The needle sweeps up the scale to where it belongs. Run from here, once, and not as a
        // CSS animation: a card is moved in the document every time the grid is re-sorted, and
        // that would start a CSS one again. inventory.js says when a grid is small enough to
        // animate at all (animateCards).
        if (typeof animateCards !== 'undefined' && animateCards && floatMarker.animate) {
          floatMarker.animate([{ offset: 0, left: '1px' }], { duration: 900, easing: 'cubic-bezier(.2,.9,.25,1)' });
        }
      }
      this.paintIndex = Number(itemData.paintindex);
      this.applyFloatRange();
      this.updateWearPill(getWearFromFloat(paintwearFloat));

      // How much of the number the line has room for (see .float-value CSS), now and whenever
      // that changes.
      this.watchFloat(rest);

      // Click/Enter/Space to copy; the line says so for a moment where the number is.
      const copyFloat = () => {
        navigator.clipboard.writeText(fullFloat).then(() => {
          floatElement.classList.add('copied');
          setTimeout(() => floatElement.classList.remove('copied'), 1000);
        }).catch(() => { /* clipboard blocked (insecure context / denied); leave the value as-is */ });
      };
      // A finger has no hover to read a cut-off number by, so its first tap only opens it (the
      // tabindex below lets a tap focus the value) and a tap on the open one copies. With nothing
      // cut off there is nothing to open, and the tap copies. A mouse has already been shown the
      // number: its click copies, and is kept from taking the focus, which would hold the number
      // open after the pointer had gone.
      // What made the press is known when the pointer goes down, and not from the click it ends
      // in. Listened for once: a card can be given its details again.
      if (!this.floatPress) {
        this.floatPress = { byMouse: true, wasOpen: false };
        floatElement.addEventListener('pointerdown', (event) => {
          this.floatPress.byMouse = event.pointerType === 'mouse';
          this.floatPress.wasOpen = this.shadowRoot.activeElement === floatElement;
        });
        // A press anywhere else closes it. Most browsers take the focus away then by themselves;
        // one on a phone does not, when what was pressed is not itself something to press.
        const away = (event) => {
          if (!event.composedPath().includes(floatElement)) floatElement.blur();
        };
        floatElement.addEventListener('focus', () => document.addEventListener('pointerdown', away, true));
        floatElement.addEventListener('blur', () => document.removeEventListener('pointerdown', away, true));
      }
      const press = this.floatPress;
      floatElement.onmousedown = (event) => {
        if (press.byMouse) event.preventDefault();
      };
      floatElement.onclick = () => {
        const opens = !press.byMouse && !press.wasOpen && floatLine.classList.contains('cut');
        press.byMouse = true;
        if (opens) floatElement.focus();
        else copyFloat();
      };
      floatElement.tabIndex = 0;
      floatElement.setAttribute('role', 'button');
      floatElement.setAttribute('aria-label', `Copy float value ${fullFloat}`);
      floatElement.onkeydown = (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          copyFloat();
        }
      };
    }


    // Keep Steam's rarity (set during the basic render) - it is correct for every item
    // category. Only fall back to the numeric GC rarity when Steam gave us nothing, since
    // getRarityFromNumber is a weapon-only ladder and mislabels medals, stickers, agents, etc.
    if (rarityElement && !rarityElement.textContent) {
      const detailedRarity = getRarityFromNumber(itemData.rarity);
      if (detailedRarity !== 'Unknown') {
        rarityElement.textContent = detailedRarity;
        rarityElement.style.color = rarityColorOf(detailedRarity);
      }
    }

    // Update pattern seed
    if (patternElement && hasSkin) {
      patternElement.textContent = itemData.paintseed;
      patternElement.classList.remove('loading-placeholder');
    }

    // Rare-pattern chip (fade %, Ruby, blue gem, tier, ...) after the seed. Its dot color
    // signals which kind of pattern this is. Rebuilt each call (sort/filter re-renders cards).
    if (patternLine) {
      patternLine.querySelector('.special-chip')?.remove();
      if (hasSkin && itemData.special) {
        const chip = buildSpecialChip(itemData.special, itemData.skin);
        if (chip) patternElement.after(chip);
      }
    }

    // Ensure inspect link is set
    if (inspectElement) {
      inspectElement.href = inspectLink || '#';
    }

    this.renderStickers(itemData);
  }

  // Applied stickers and charms, as a compact row of thumbnails (shared with the item page
  // via buildStickerChips). Sort/filter re-creates cards and re-calls updateWithDetails, so
  // this fully rebuilds the row each time.
  //
  // Not for an item that is itself a sticker, patch, graffiti or charm. Its certificate lists the
  // one decal it is in the same field a gun lists the ones stuck to it, so the row showed a loose
  // sticker as if it had itself applied - saying again, smaller, what the card's own picture and
  // name already say.
  renderStickers(itemData) {
    const container = this.shadowRoot.querySelector('[data-field="stickers"]');
    if (!container) return;

    // What they cost goes under the item's price, and shows with it (see .decal-total).
    const head = this.shadowRoot.querySelector('.item-head');
    head.querySelector('.decal-total')?.remove();

    const hasDecals = !DECAL_ITEM_TYPES.has(this.itemData.item_type) &&
      ((itemData.stickers || []).length > 0 || (itemData.keychains || []).length > 0);
    if (!hasDecals) {
      container.replaceChildren();
      container.hidden = true;
      return;
    }
    container.replaceChildren(buildStickerChips(itemData.stickers, itemData.keychains));
    container.hidden = false;
    const total = buildDecalTotal(itemData.stickers, itemData.keychains);
    if (total) head.appendChild(total);
  }
}

// Steam's "Type" tag for the items that are a decal rather than something decals go on.
const DECAL_ITEM_TYPES = new Set(['Sticker', 'Patch', 'Graffiti', 'Charm']);

// Register the custom element
customElements.define('inventory-item', InventoryItem);

// Exposed for unit tests under Node/CommonJS. The browser has no `module`, so this is skipped
// there and the class stays reachable only through the registered <inventory-item> tag.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { InventoryItem };
}
