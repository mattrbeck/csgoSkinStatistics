// Data models: Steam web-API inventory/profile shapes, the generated const.json/
// stickers.json catalogs, and the decoded-item view model.
namespace CSGOSkinAPI.Models
{
    public class SteamAccount
    {
        [JsonPropertyName("username")]
        public string Username { get; set; } = string.Empty;

        [JsonPropertyName("password")]
        public string Password { get; set; } = string.Empty;
    }

    public class ItemInformation
    {
        public string Name { get; set; } = string.Empty;
        public string Type { get; set; } = string.Empty;
        public string Special { get; set; } = string.Empty;
        public string WearName { get; set; } = string.Empty;
        public string RarityName { get; set; } = string.Empty;
        public string QualityName { get; set; } = string.Empty;
        public string OriginName { get; set; } = string.Empty;
        public double PaintWear { get; set; }
        public bool IsKnifeOrGlove { get; set; }
        public bool IsSouvenir { get; set; }
        public string MarketHashName { get; set; } = string.Empty;
        // Which of the several items sharing MarketHashName this one is, in the words the price
        // feeds use for it ("Phase 2", "Ruby", ...). Empty for everything but Dopplers, whose
        // phases and gems trade under one name at prices several-fold apart. See PriceService.
        public string PriceVersion { get; set; } = string.Empty;
    }

    public class ConstData
    {
        public Dictionary<string, string>? Items { get; set; }
        public Dictionary<string, string>? Skins { get; set; }
        public string[]? Fireice { get; set; }
        [JsonPropertyName("fireice_order")]
        public int[]? FireiceOrder { get; set; }
        public Dictionary<string, string>? Doppler { get; set; }
        public Dictionary<string, string>? Kimonos { get; set; }
        public List<string>? Rarities { get; set; }
        public Dictionary<string, string>? Qualities { get; set; }
        public Dictionary<string, string>? Origins { get; set; }
        // The definitions that are agents, which name their rarity tiers differently.
        public HashSet<uint>? Agents { get; set; }
        // The skins ("<defindex>_<paintindex>") Steam's own icon shows as the bare weapon, with no
        // finish on it. See ConstDataService.ResolveUnpaintedIconFix.
        [JsonPropertyName("unpainted_icons")]
        public HashSet<string>? UnpaintedIcons { get; set; }

        public static readonly string[] FireIceNames = ["", "1st Max", "2nd Max", "3rd Max", "4th Max", "5th Max", "6th Max", "7th Max", "8th Max", "9th Max", "10th Max", "FFI"];
    }

    // One row of Skinport's /v1/items feed (https://docs.skinport.com/#items). Keyed by
    // market_hash_name; prices are decimals in the requested currency. min_price is null when no
    // listing is live (quantity 0); suggested_price is Skinport's smoothed reference.
    public class SkinportItem
    {
        [JsonPropertyName("market_hash_name")]
        public string market_hash_name { get; set; } = string.Empty;

        // Null for almost everything. Set where one market_hash_name covers several distinct
        // items - a Doppler's phases and gems - which the feed then lists as one row each.
        [JsonPropertyName("version")]
        public string? version { get; set; }

        // How many are listed right now; 0 for a row that carries only a suggested price.
        [JsonPropertyName("quantity")]
        public int quantity { get; set; }

        [JsonPropertyName("min_price")]
        public double? min_price { get; set; }

        [JsonPropertyName("suggested_price")]
        public double? suggested_price { get; set; }
    }

    // One row of Skinport's /v1/sales/history feed (https://docs.skinport.com/#sales-history):
    // aggregate statistics over *completed sales* rather than live listings. The four windows nest
    // (90d contains 30d contains 7d contains 24h), so the narrowest one with enough volume is the
    // most recent trustworthy view of what an item actually sells for.
    public class SkinportSalesItem
    {
        [JsonPropertyName("market_hash_name")]
        public string market_hash_name { get; set; } = string.Empty;

        // Set only for items whose market_hash_name hides a sub-variant (Doppler phases, gem
        // tiers), which is why one name can appear on several rows. Steam's market_hash_name
        // carries no such field, so we can't tell those rows apart at lookup time and pool them -
        // see PriceService.PoolWindow.
        [JsonPropertyName("version")]
        public string? version { get; set; }

        [JsonPropertyName("last_24_hours")]
        public SkinportSalesWindow? last_24_hours { get; set; }

        [JsonPropertyName("last_7_days")]
        public SkinportSalesWindow? last_7_days { get; set; }

        [JsonPropertyName("last_30_days")]
        public SkinportSalesWindow? last_30_days { get; set; }

        [JsonPropertyName("last_90_days")]
        public SkinportSalesWindow? last_90_days { get; set; }
    }

    // Sale statistics for one window. median is null exactly when volume is 0. We take the median
    // rather than avg because a single outlier sale (a rare float or pattern going for many times
    // the going rate) drags the mean but not the middle.
    public class SkinportSalesWindow
    {
        [JsonPropertyName("median")]
        public double? median { get; set; }

        [JsonPropertyName("volume")]
        public int volume { get; set; }
    }

    // stickers.json: two id -> {name, image} maps the server uses to resolve applied
    // stickers and charms. Generated by scripts/update_skin_data.py from the game files.
    public class StickerCatalog
    {
        public Dictionary<string, StickerKit>? Stickers { get; set; }
        public Dictionary<string, StickerKit>? Keychains { get; set; }
        public Dictionary<string, StickerKit>? Patches { get; set; }
        // Highlight reel index -> the reel on a tournament souvenir charm, which is what the charm is
        // named and sold by.
        public Dictionary<string, HighlightReel>? Highlights { get; set; }
    }

    public class StickerKit
    {
        public string Name { get; set; } = string.Empty;
        public string Image { get; set; } = string.Empty;
        // Set where the name it sells under is not "<type> | <Name>" (a highlight reel).
        [JsonIgnore]
        public string? MarketHashName { get; init; }
    }

    public class HighlightReel
    {
        public string Event { get; set; } = string.Empty;   // "Austin 2025 Highlight"
        public string Name { get; set; } = string.Empty;    // "chopper Double Kill"
        public string Image { get; set; } = string.Empty;
    }

    public class SteamInventoryResponse
    {
        [JsonPropertyName("assets")]
        public List<SteamAsset>? assets { get; set; }
        
        [JsonPropertyName("descriptions")]
        public List<SteamDescription>? descriptions { get; set; }
        
        [JsonPropertyName("asset_properties")]
        public List<SteamAssetProperties>? asset_properties { get; set; }

        [JsonPropertyName("total_inventory_count")]
        public int total { get; set; }

        [JsonPropertyName("success")]
        public int success { get; set; }
    }

    // Per-asset properties; see GetInventoryData for how %propid:N% inspect-link
    // placeholders resolve against these. Steam sends every value as a string under
    // int_value/float_value/string_value depending on the property's type.
    public class SteamAssetProperties
    {
        [JsonPropertyName("assetid")]
        public string assetid { get; set; } = string.Empty;

        [JsonPropertyName("asset_properties")]
        public List<SteamAssetProperty>? asset_properties { get; set; }
    }

    public class SteamAssetProperty
    {
        [JsonPropertyName("propertyid")]
        public int propertyid { get; set; }

        [JsonPropertyName("int_value")]
        public string? int_value { get; set; }

        [JsonPropertyName("float_value")]
        public string? float_value { get; set; }

        [JsonPropertyName("string_value")]
        public string? string_value { get; set; }
    }

    public class SteamAsset
    {
        [JsonPropertyName("appid")]
        public int appid { get; set; }
        
        [JsonPropertyName("contextid")]
        public string? contextid { get; set; }
        
        [JsonPropertyName("assetid")]
        public string assetid { get; set; } = string.Empty;
        
        [JsonPropertyName("classid")]
        public string classid { get; set; } = string.Empty;
        
        [JsonPropertyName("instanceid")]
        public string instanceid { get; set; } = string.Empty;
        
        [JsonPropertyName("amount")]
        public string? amount { get; set; }
    }

    public class SteamDescription
    {
        [JsonPropertyName("appid")]
        public int appid { get; set; }
        
        [JsonPropertyName("classid")]
        public string classid { get; set; } = string.Empty;
        
        [JsonPropertyName("instanceid")]
        public string instanceid { get; set; } = string.Empty;
        
        [JsonPropertyName("name")]
        public string? name { get; set; }
        
        [JsonPropertyName("market_name")]
        public string? market_name { get; set; }
        
        [JsonPropertyName("market_hash_name")]
        public string? market_hash_name { get; set; }
        
        [JsonPropertyName("name_color")]
        public string? name_color { get; set; }
        
        [JsonPropertyName("background_color")]
        public string? background_color { get; set; }
        
        [JsonPropertyName("icon_url")]
        public string? icon_url { get; set; }
        
        [JsonPropertyName("icon_url_large")]
        public string? icon_url_large { get; set; }
        
        [JsonPropertyName("type")]
        public string? type { get; set; }
        
        [JsonPropertyName("tradable")]
        public int tradable { get; set; }
        
        [JsonPropertyName("marketable")]
        public int marketable { get; set; }
        
        [JsonPropertyName("commodity")]
        public int commodity { get; set; }
        
        [JsonPropertyName("market_tradable_restriction")]
        public int market_tradable_restriction { get; set; }
        
        [JsonPropertyName("actions")]
        public List<SteamAction>? actions { get; set; }

        [JsonPropertyName("descriptions")]
        public List<SteamItemDescription>? descriptions { get; set; }

        [JsonPropertyName("tags")]
        public List<SteamTag>? tags { get; set; }
    }

    public class SteamAction
    {
        [JsonPropertyName("link")]
        public string? link { get; set; }
        
        [JsonPropertyName("name")]
        public string? name { get; set; }
    }

    public class SteamItemDescription
    {
        [JsonPropertyName("type")]
        public string? type { get; set; }

        [JsonPropertyName("name")]
        public string? name { get; set; }

        [JsonPropertyName("value")]
        public string? value { get; set; }
    }

    public class SteamTag
    {
        [JsonPropertyName("category")]
        public string? category { get; set; }
        
        [JsonPropertyName("internal_name")]
        public string? internal_name { get; set; }
        
        [JsonPropertyName("localized_category_name")]
        public string? localized_category_name { get; set; }
        
        [JsonPropertyName("localized_tag_name")]
        public string? localized_tag_name { get; set; }
    }
}
