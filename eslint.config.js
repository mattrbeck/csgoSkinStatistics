module.exports = [
  // The 3D item view's two files are build output: ES modules put together from
  // docs/prototypes/render/site by tools/build_client.mjs, and edited there.
  { ignores: ["wwwroot/skin3d.js", "wwwroot/skin3d-worker.js", "wwwroot/skin3d-more.js", "wwwroot/skin3d-setting.js"] },
  {
    files: ["**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        console: "readonly",
        fetch: "readonly",
        process: "readonly"
      }
    },
    rules: {
      "no-unused-vars": "warn",
      "no-console": "off"
    }
  },
  {
    files: ["**/*.js"],
    languageOptions: {
      ecmaVersion: 2021,
      sourceType: "script",
      globals: {
        browser: true,
        jest: true,
        console: "readonly",
        document: "readonly",
        window: "readonly",
        fetch: "readonly",
        URLSearchParams: "readonly",
        performance: "readonly",
        customElements: "readonly",
        HTMLElement: "readonly",
        // Shared rendering helpers defined in decals.js, loaded before the page scripts.
        buildStickerChips: "readonly",
        buildFloatBar: "readonly",
        buildWearPill: "readonly",
        rarityColorOf: "readonly",
        setSteamImage: "readonly",
        STEAM_IMAGE_HOST: "readonly",
        decalsValueCents: "readonly",
        buildDecalTotal: "readonly",
        formatPriceCents: "readonly",
        enableTooltip: "readonly",
        enableLongPressCopy: "readonly"
      }
    },
    rules: {
      "no-unused-vars": "warn",
      "no-console": "off"
    }
  }
];