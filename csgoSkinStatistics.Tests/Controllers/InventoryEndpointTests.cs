using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using CSGOSkinAPI.Models;
using SteamKit2.GC.CSGO.Internal;
using Xunit;

namespace csgoSkinStatistics.Tests.Controllers;

// End-to-end coverage of GET /api/inventory through the real pipeline: model binding, the resolve
// step, the response cache, the single-flight gate and the three-array stitching. Steam is stubbed
// at the HttpMessageHandler, so every case here is exact about what the endpoint asks Steam for and
// how often.
public class InventoryEndpointTests(ApiFactory factory) : IClassFixture<ApiFactory>, IDisposable
{
    private readonly ApiFactory _factory = factory;

    public void Dispose() => _factory.ResetPerTestState();

    // The response cache is keyed by resolved SteamId64 and outlives an individual test (one host
    // serves the whole class), so every test claims an id of its own.
    private static int _nextId;
    private static ulong NextSteamId() => 76561198000000000UL + (ulong)Interlocked.Increment(ref _nextId);

    private static string InventoryUrl(ulong steamId) => $"steamcommunity.com/inventory/{steamId}/730/2";

    // Steam templates the inspect link on the *description*, which every copy of a skin shares, so
    // the per-copy identity arrives as placeholders. These are the two shapes in the wild: a
    // self-contained certificate property, and the classic owner/asset form.
    private const string CertTemplate = "steam://run/730//+csgo_econ_action_preview %propid:6%";
    private const string OwnerTemplate =
        "steam://rungame/730/%owner_steamid%/+csgo_econ_action_preview S%owner_steamid%A%assetid%D999";

    private static async Task<JsonElement> ReadJson(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.Clone();
    }

    private static string Serialize(SteamInventoryResponse inventory) => JsonSerializer.Serialize(inventory);

    // --- the happy path ------------------------------------------------------------------

    // The item the certificate in the fixture inventory decodes to.
    private static CEconItemPreviewDataBlock CertItem() => new()
    {
        itemid = 111,
        defindex = 7,            // AK-47 in the test catalog
        paintindex = 44,         // Fire Serpent
        paintseed = 661,
        paintwear = BitConverter.SingleToUInt32Bits(0.25f), // Field-Tested
        rarity = 6,              // Covert
        quality = 4,             // Unique
        origin = 8,              // Found in Crate
    };

    // An inventory covering every branch of the stitching loop at once: an asset whose link decodes
    // locally from its certificate, an asset whose link needs the item cache, a second asset sharing
    // the first one's classid under a different instanceid, an asset whose description carries no
    // inspect action, and an asset with no description at all.
    private static SteamInventoryResponse FixtureInventory(int totalInventoryCount) => new()
    {
        total = totalInventoryCount,
        success = 1,
        assets =
        [
            new() { appid = 730, contextid = "2", assetid = "1001", classid = "C1", instanceid = "I1", amount = "1" },
            new() { appid = 730, contextid = "2", assetid = "222", classid = "C2", instanceid = "I2", amount = "1" },
            new() { appid = 730, contextid = "2", assetid = "1003", classid = "C3", instanceid = "I3", amount = "1" },
            new() { appid = 730, contextid = "2", assetid = "1004", classid = "CX", instanceid = "IX", amount = "1" },
            new() { appid = 730, contextid = "2", assetid = "1005", classid = "C1", instanceid = "I2", amount = "1" },
        ],
        descriptions =
        [
            new()
            {
                classid = "C1",
                instanceid = "I1",
                name = "StatTrak™ AK-47 | Fire Serpent",
                market_name = "StatTrak™ AK-47 | Fire Serpent (Field-Tested)",
                market_hash_name = "StatTrak™ AK-47 | Fire Serpent (Field-Tested)",
                type = "Covert Rifle",
                name_color = "EB4B4B",
                icon_url = "icon-small",
                icon_url_large = "icon-large",
                actions = [new() { name = "Inspect in Game...", link = CertTemplate }],
                descriptions = [new() { name = "stattrak_score", value = "StatTrak™ Confirmed Kills: 1,234" }],
                tags =
                [
                    new() { category = "Exterior", localized_tag_name = "Field-Tested" },
                    new() { category = "Rarity", localized_tag_name = "Covert" },
                    new() { category = "Quality", localized_tag_name = "StatTrak™" },
                    new() { category = "Type", localized_tag_name = "Rifle" },
                ],
            },
            new()
            {
                classid = "C2",
                instanceid = "I2",
                name = "AWP | Asiimov",
                market_hash_name = "AWP | Asiimov (Field-Tested)",
                actions = [new() { name = "Inspect in Game...", link = OwnerTemplate }],
            },
            // No actions at all (a case, a graffiti, ...) - never inspectable, but still an item the
            // owner holds, so it ships with a null inspect link and a price.
            new()
            {
                classid = "C3",
                instanceid = "I3",
                name = "Chroma 3 Case",
                market_hash_name = "Chroma 3 Case",
                type = "Base Grade Container",
                tags =
                [
                    new() { category = "Rarity", localized_tag_name = "Base Grade" },
                    new() { category = "Type", localized_tag_name = "Container" },
                ],
            },
            // Same classid as the first description, different instanceid. Steam does this routinely
            // - a name tag, applied stickers or differing description text all mint a new instanceid
            // under the same class - so the description index has to be keyed on the pair.
            new()
            {
                classid = "C1",
                instanceid = "I2",
                name = "AK-47 | Fire Serpent",
                market_name = "AK-47 | Fire Serpent (Field-Tested)",
                market_hash_name = "AK-47 | Fire Serpent (Field-Tested)",
                type = "Covert Rifle",
                actions = [new() { name = "Inspect in Game...", link = OwnerTemplate }],
                tags =
                [
                    new() { category = "Exterior", localized_tag_name = "Field-Tested" },
                    new() { category = "Rarity", localized_tag_name = "Covert" },
                    new() { category = "Quality", localized_tag_name = "Unique" },
                    new() { category = "Type", localized_tag_name = "Rifle" },
                ],
            },
        ],
        asset_properties =
        [
            new()
            {
                assetid = "1001",
                asset_properties = [new() { propertyid = 6, string_value = InspectCert.Hex(CertItem()) }],
            },
        ],
    };

    [Fact]
    public async Task CacheMiss_FetchesFromSteamAndStitchesTheThreeArrays()
    {
        var steamId = NextSteamId();
        // Seeded so the second asset's classic S/A/D link - which carries no item data of its own -
        // resolves through the batched item-cache read rather than coming back bare.
        await _factory.Database.SaveItemWithExtrasAsync(new CEconItemPreviewDataBlock
        {
            itemid = 222,
            defindex = 7,
            paintindex = 44,
            paintseed = 5,
            paintwear = BitConverter.SingleToUInt32Bits(0.4f), // Well-Worn
            rarity = 6,
            quality = 4,
            origin = 8,
        });
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, Serialize(FixtureInventory(totalInventoryCount: 9)));

        var response = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        var json = await ReadJson(response);

        Assert.Equal(9, json.GetProperty("total").GetInt32());
        Assert.Equal(1, json.GetProperty("success").GetInt32());
        Assert.Equal(steamId.ToString(), json.GetProperty("steamid").GetString());

        // Four of the five assets come back, in Steam's order. Only the one with no description
        // at all is dropped: there is no name or icon to show for it.
        var items = json.GetProperty("csgo_items").EnumerateArray().ToArray();
        Assert.Equal(["1001", "222", "1003", "1005"], items.Select(i => i.GetProperty("assetid").GetString()));

        var cert = items[0];
        Assert.Equal("1001", cert.GetProperty("assetid").GetString());
        Assert.Equal("StatTrak™ AK-47 | Fire Serpent", cert.GetProperty("name").GetString());
        Assert.Equal("StatTrak™ AK-47 | Fire Serpent (Field-Tested)", cert.GetProperty("market_name").GetString());
        Assert.Equal("Covert Rifle", cert.GetProperty("type").GetString());
        // One image hash, the large render when Steam offers one: the page asks the CDN for the
        // size it draws. Steam's classid / instanceid / name_color are not passed on - nothing
        // reads them, and on a 2,000-item inventory they are not free.
        Assert.Equal("icon-large", cert.GetProperty("icon_url").GetString());
        foreach (var dropped in new[] { "icon_url_large", "classid", "instanceid", "name_color" })
        {
            Assert.False(cert.TryGetProperty(dropped, out _), $"{dropped} should no longer be sent");
        }
        // Wear/rarity/quality/type come off four differently-categorised tags, not four fields.
        Assert.Equal("Field-Tested", cert.GetProperty("wear").GetString());
        Assert.Equal("Covert", cert.GetProperty("rarity").GetString());
        Assert.Equal("StatTrak™", cert.GetProperty("quality").GetString());
        Assert.Equal("Rifle", cert.GetProperty("item_type").GetString());
        // Parsed out of the free-text StatTrak score line, thousands separator and all.
        Assert.Equal(1234, cert.GetProperty("stattrak_kills").GetInt32());
        // Priced off Steam's own market_hash_name, so an item is priced even before anything about
        // it has been decoded. Cents, exactly as the feed gave them.
        var price = cert.GetProperty("price");
        Assert.Equal(200000, price.GetProperty("min").GetInt32());
        Assert.Equal(240000, price.GetProperty("suggested").GetInt32());
        Assert.False(price.GetProperty("approximate").GetBoolean());
        // Currency and source are the same for every price, so the response says them once.
        Assert.False(price.TryGetProperty("currency", out _));
        Assert.False(price.TryGetProperty("source", out _));
        Assert.Equal("USD", json.GetProperty("currency").GetString());
        Assert.Equal("skinport", json.GetProperty("price_source").GetString());

        // %propid:6% was replaced with this asset's certificate, which is what lets the item decode
        // with no Game Coordinator round-trip.
        Assert.Equal($"steam://run/730//+csgo_econ_action_preview {InspectCert.Hex(CertItem())}",
            cert.GetProperty("inspect_link").GetString());
        var decoded = cert.GetProperty("existing_data");
        Assert.Equal(111UL, decoded.GetProperty("itemid").GetUInt64());
        Assert.Equal(661u, decoded.GetProperty("paintseed").GetUInt32());
        Assert.Equal("AK-47", decoded.GetProperty("weapon").GetString());
        Assert.Equal("Fire Serpent", decoded.GetProperty("skin").GetString());
        Assert.Equal("Field-Tested", decoded.GetProperty("wear_name").GetString());
        Assert.Equal("Covert", decoded.GetProperty("rarity_name").GetString());
        Assert.Equal("Found in Crate", decoded.GetProperty("origin_name").GetString());
        Assert.Equal("AK-47 | Fire Serpent (Field-Tested)", decoded.GetProperty("market_hash_name").GetString());
        // The decoded item does not repeat the price its card already carries one level up.
        Assert.Equal(JsonValueKind.Null, decoded.GetProperty("price").ValueKind);

        var cached = items[1];
        Assert.Equal("222", cached.GetProperty("assetid").GetString());
        // %owner_steamid% and %assetid% both filled in from the resolved id and this copy's assetid.
        Assert.Equal(
            $"steam://rungame/730/{steamId}/+csgo_econ_action_preview S{steamId}A222D999",
            cached.GetProperty("inspect_link").GetString());
        Assert.Equal(222UL, cached.GetProperty("existing_data").GetProperty("itemid").GetUInt64());
        Assert.Equal("Well-Worn", cached.GetProperty("existing_data").GetProperty("wear_name").GetString());
        // As with the certificate item, the one price is the card's own, keyed on Steam's name for
        // the copy. (The nearest-wear fallback this line used to reach through the nested price is
        // asserted on /api, where a decoded item's own price is still sent: SkinDataEndpointTests.)
        Assert.Equal(JsonValueKind.Null, cached.GetProperty("existing_data").GetProperty("price").ValueKind);
        // The classic link names the owner and the copy, and those travel back on the response.
        Assert.Equal(steamId, cached.GetProperty("existing_data").GetProperty("s").GetUInt64());
        Assert.Equal(999UL, cached.GetProperty("existing_data").GetProperty("d").GetUInt64());

        // Same classid as `cert`, different instanceid - a different copy of the same skin. Keyed on
        // classid alone this asset would inherit the C1/I1 description and come back renamed,
        // retagged, and priced as the StatTrak variant, for part of a real user's inventory.
        // The case has no inspect action, so there is no link, nothing decoded and nothing to
        // analyse - a null inspect_link is how the page knows that. It is still named, tagged and
        // priced, which is what puts it in the grid and in the inventory's total value.
        var crate = items[2];
        Assert.Equal("1003", crate.GetProperty("assetid").GetString());
        Assert.Equal("Chroma 3 Case", crate.GetProperty("name").GetString());
        Assert.Equal(JsonValueKind.Null, crate.GetProperty("inspect_link").ValueKind);
        Assert.Equal(JsonValueKind.Null, crate.GetProperty("existing_data").ValueKind);
        Assert.Equal(JsonValueKind.Null, crate.GetProperty("wear").ValueKind);
        Assert.Equal("Base Grade", crate.GetProperty("rarity").GetString());
        Assert.Equal("Container", crate.GetProperty("item_type").GetString());
        Assert.Equal(250, crate.GetProperty("price").GetProperty("value").GetInt32());
        Assert.False(crate.GetProperty("price").GetProperty("approximate").GetBoolean());

        var sameClass = items[3];
        Assert.Equal("1005", sameClass.GetProperty("assetid").GetString());
        Assert.Equal("AK-47 | Fire Serpent", sameClass.GetProperty("name").GetString());
        Assert.Equal("Unique", sameClass.GetProperty("quality").GetString());
        Assert.Equal(JsonValueKind.Null, sameClass.GetProperty("stattrak_kills").ValueKind);
        // Priced off its own market_hash_name, not the StatTrak neighbour's 240000.
        Assert.Equal(125050, sameClass.GetProperty("price").GetProperty("suggested").GetInt32());

        Assert.Equal(1, _factory.Http.RequestsMatching(InventoryUrl(steamId)));
    }

    [Fact]
    public async Task TotalAboveTheReturnedAssetCount_FlagsTheResponseTruncated()
    {
        // We fetch a single count=2000 page, so a larger inventory comes back capped while `total`
        // still reports the full count. The UI must not present that as the whole inventory.
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, Serialize(FixtureInventory(totalInventoryCount: 5000)));

        var json = await ReadJson(await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}"));

        Assert.True(json.GetProperty("truncated").GetBoolean());
    }

    [Fact]
    public async Task TotalMatchingTheReturnedAssetCount_IsNotTruncated()
    {
        var steamId = NextSteamId();
        // Five assets in the fixture, five reported by Steam - nothing was cut off.
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, Serialize(FixtureInventory(totalInventoryCount: 5)));

        var json = await ReadJson(await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}"));

        Assert.False(json.GetProperty("truncated").GetBoolean());
    }

    [Fact]
    public async Task AssetsWhoseLinksCannotBeUsed_StillRenderWithoutDecodedData()
    {
        // Steam's own data is uneven: some descriptions carry a null action link, some carry an
        // action that isn't an inspect link, and a certificate placeholder goes unfilled when the
        // asset has no properties at all (this inventory has no asset_properties array). None of
        // those may drop the item silently or fail the whole request.
        var steamId = NextSteamId();
        var inventory = new SteamInventoryResponse
        {
            total = 3,
            success = 1,
            assets =
            [
                new() { assetid = "2001", classid = "D1", instanceid = "J1" },
                new() { assetid = "2002", classid = "D2", instanceid = "J2" },
                new() { assetid = "2003", classid = "D3", instanceid = "J3" },
            ],
            descriptions =
            [
                new() { classid = "D1", instanceid = "J1", name = "Null Link", actions = [new() { link = null }] },
                new()
                {
                    classid = "D2",
                    instanceid = "J2",
                    name = "Not An Inspect Link",
                    actions = [new() { name = "View in Workshop", link = "steam://openurl/https://example.com" }],
                },
                new()
                {
                    classid = "D3",
                    instanceid = "J3",
                    // No `name`; the response falls back to market_name.
                    market_name = "Unfilled Certificate",
                    actions = [new() { link = CertTemplate }],
                },
            ],
        };
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, Serialize(inventory));

        var json = await ReadJson(await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}"));

        // The first two have no inspect link to build, so they ship without one rather than being
        // dropped - and without a market_hash_name there is no price to give them either.
        var items = json.GetProperty("csgo_items").EnumerateArray().ToArray();
        Assert.Equal(["2001", "2002", "2003"], items.Select(i => i.GetProperty("assetid").GetString()));
        foreach (var linkless in items[..2])
        {
            Assert.Equal(JsonValueKind.Null, linkless.GetProperty("inspect_link").ValueKind);
            Assert.Equal(JsonValueKind.Null, linkless.GetProperty("existing_data").ValueKind);
            Assert.Equal(JsonValueKind.Null, linkless.GetProperty("price").ValueKind);
        }
        Assert.Equal("Null Link", items[0].GetProperty("name").GetString());
        Assert.Equal("Not An Inspect Link", items[1].GetProperty("name").GetString());

        var item = items[2];
        Assert.Equal("2003", item.GetProperty("assetid").GetString());
        Assert.Equal("Unfilled Certificate", item.GetProperty("name").GetString());
        // The placeholder is left intact rather than spliced with an empty string, so the link
        // visibly fails to parse instead of pointing at junk - and the item ships undecoded.
        Assert.Equal(CertTemplate, item.GetProperty("inspect_link").GetString());
        Assert.Equal(JsonValueKind.Null, item.GetProperty("existing_data").ValueKind);
        Assert.Equal(JsonValueKind.Null, item.GetProperty("stattrak_kills").ValueKind);
        Assert.Equal(JsonValueKind.Null, item.GetProperty("wear").ValueKind);
    }

    [Fact]
    public async Task ASkinSteamPicturesAsItsBareWeapon_ShipsTheCatalogsPictureWhereItsIconWouldBe()
    {
        // Steam's icon for a handful of skins is the weapon with no finish on it (the catalog's
        // unpainted_icons). A card draws the icon it is sent, so for those the catalog's picture
        // goes out in the icon's place: a whole address, where every other item carries a hash.
        // Only the decoded item says which skin a copy is, so a copy that did not decode - the
        // second here, which has no certificate - keeps what Steam sent.
        var steamId = NextSteamId();
        var orion = new CEconItemPreviewDataBlock
        {
            itemid = 3001,
            defindex = 61,           // USP-S in the test catalog
            paintindex = 313,        // Orion, the one skin it lists as pictured bare
            paintwear = BitConverter.SingleToUInt32Bits(0.03f),
            rarity = 5,
            quality = 4,
            origin = 8,
        };
        var inventory = new SteamInventoryResponse
        {
            total = 3,
            success = 1,
            assets =
            [
                new() { assetid = "3001", classid = "E1", instanceid = "K1" },
                new() { assetid = "3002", classid = "E1", instanceid = "K1" },
                new() { assetid = "3003", classid = "E2", instanceid = "K2" },
            ],
            descriptions =
            [
                new()
                {
                    classid = "E1",
                    instanceid = "K1",
                    name = "USP-S | Orion",
                    market_hash_name = "USP-S | Orion (Factory New)",
                    icon_url = "bare-usp",
                    icon_url_large = "bare-usp-large",
                    actions = [new() { name = "Inspect in Game...", link = CertTemplate }],
                },
                new()
                {
                    classid = "E2",
                    instanceid = "K2",
                    name = "AK-47 | Fire Serpent",
                    market_hash_name = "AK-47 | Fire Serpent (Field-Tested)",
                    icon_url = "painted-ak",
                    actions = [new() { name = "Inspect in Game...", link = CertTemplate }],
                },
            ],
            asset_properties =
            [
                new() { assetid = "3001", asset_properties = [new() { propertyid = 6, string_value = InspectCert.Hex(orion) }] },
                new() { assetid = "3003", asset_properties = [new() { propertyid = 6, string_value = InspectCert.Hex(CertItem()) }] },
            ],
        };
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, Serialize(inventory));

        var json = await ReadJson(await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}"));

        var items = json.GetProperty("csgo_items").EnumerateArray().ToArray();
        Assert.Equal(["3001", "3002", "3003"], items.Select(i => i.GetProperty("assetid").GetString()));

        Assert.Equal(313u, items[0].GetProperty("existing_data").GetProperty("paintindex").GetUInt32());
        Assert.Equal(ApiFactory.OrionPicture, items[0].GetProperty("icon_url").GetString());

        Assert.Equal(JsonValueKind.Null, items[1].GetProperty("existing_data").ValueKind);
        Assert.Equal("bare-usp-large", items[1].GetProperty("icon_url").GetString());

        // A skin Steam pictures properly keeps Steam's icon, which is of this copy's own wear.
        Assert.Equal(44u, items[2].GetProperty("existing_data").GetProperty("paintindex").GetUInt32());
        Assert.Equal("painted-ak", items[2].GetProperty("icon_url").GetString());
    }

    [Fact]
    public async Task Dopplers_ArePricedByTheirDecodedPhase_AndByTheBlendUntilThen()
    {
        // Steam gives all three knives one description and one market_hash_name; the phase lives
        // only in the paint index of the decoded item. Pricing every copy off the name alone made a
        // Ruby and a Phase 1 the same number - and, on the listings feed, whichever of the two rows
        // arrived last.
        var steamId = NextSteamId();
        static CEconItemPreviewDataBlock Karambit(ulong itemId, uint paintIndex) => new()
        {
            itemid = itemId,
            defindex = 507,
            paintindex = paintIndex,
            paintseed = 1,
            paintwear = BitConverter.SingleToUInt32Bits(0.01f), // Factory New
            rarity = 6,
            quality = 3,
        };
        var inventory = new SteamInventoryResponse
        {
            total = 3,
            success = 1,
            assets =
            [
                new() { assetid = "3001", classid = "K", instanceid = "cert" },
                new() { assetid = "3002", classid = "K", instanceid = "cert" },
                new() { assetid = "3003", classid = "K", instanceid = "owner" },
            ],
            descriptions =
            [
                new()
                {
                    classid = "K",
                    instanceid = "cert",
                    name = "★ Karambit | Doppler",
                    market_hash_name = "★ Karambit | Doppler (Factory New)",
                    actions = [new() { link = CertTemplate }],
                },
                // Same knife behind a classic link we have never looked up: nothing decoded yet.
                new()
                {
                    classid = "K",
                    instanceid = "owner",
                    name = "★ Karambit | Doppler",
                    market_hash_name = "★ Karambit | Doppler (Factory New)",
                    actions = [new() { link = OwnerTemplate }],
                },
            ],
            asset_properties =
            [
                new() { assetid = "3001", asset_properties = [new() { propertyid = 6, string_value = InspectCert.Hex(Karambit(31, 415)) }] },
                new() { assetid = "3002", asset_properties = [new() { propertyid = 6, string_value = InspectCert.Hex(Karambit(32, 418)) }] },
            ],
        };
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, Serialize(inventory));

        var json = await ReadJson(await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}"));

        var items = json.GetProperty("csgo_items").EnumerateArray().ToArray();
        var (ruby, phase1, undecoded) = (items[0], items[1], items[2]);

        // Each card's price is its own phase's. (The decoded item no longer repeats it; the one
        // price a card has is the one priced from the decoded phase.)
        Assert.Equal("Ruby", ruby.GetProperty("existing_data").GetProperty("special").GetString());
        Assert.Equal(1000000, ruby.GetProperty("price").GetProperty("value").GetInt32());
        Assert.False(ruby.GetProperty("price").GetProperty("approximate").GetBoolean());

        Assert.Equal("Phase 1", phase1.GetProperty("existing_data").GetProperty("special").GetString());
        Assert.Equal(150000, phase1.GetProperty("price").GetProperty("value").GetInt32());

        // Not decoded, so the phase is unknown and the blend across phases is the honest figure.
        Assert.Equal(JsonValueKind.Null, undecoded.GetProperty("existing_data").ValueKind);
        Assert.Equal(291667, undecoded.GetProperty("price").GetProperty("value").GetInt32());
    }

    // --- caching -------------------------------------------------------------------------

    [Fact]
    public async Task SecondViewer_IsServedFromMemoryWithoutRefetching()
    {
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, Serialize(FixtureInventory(totalInventoryCount: 5)));
        var client = _factory.CreateClient();

        var first = await client.GetAsync($"/api/inventory?steamid={steamId}");
        var second = await client.GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        // The cache stores the exact bytes that were returned, so a hit is byte-identical.
        Assert.Equal(await first.Content.ReadAsStringAsync(), await second.Content.ReadAsStringAsync());
        Assert.Equal(1, _factory.Http.RequestsMatching(InventoryUrl(steamId)));
    }

    // The browser may keep a fresh inventory for exactly as long as this server would go on
    // answering with the same bytes. This is what replaced the page's own sessionStorage copy.
    private static int MaxAge(HttpResponseMessage response)
    {
        var cacheControl = response.Headers.CacheControl;
        Assert.NotNull(cacheControl);
        Assert.True(cacheControl.Private, "an inventory response is for the viewer who asked, not a shared cache");
        Assert.False(cacheControl.NoStore);
        Assert.NotNull(cacheControl.MaxAge);
        return (int)cacheControl.MaxAge.Value.TotalSeconds;
    }

    [Fact]
    public async Task FreshInventory_MayBeKeptByTheBrowserForAsLongAsTheServerKeepsIt()
    {
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, Serialize(FixtureInventory(totalInventoryCount: 5)));
        var client = _factory.CreateClient();

        var fetched = await client.GetAsync($"/api/inventory?steamid={steamId}");
        await Task.Delay(1100);
        var fromMemory = await client.GetAsync($"/api/inventory?steamid={steamId}");

        // Five minutes, less however long the request took.
        Assert.InRange(MaxAge(fetched), 290, 300);
        // A later viewer of the same cached copy is given only what is left of it, so no browser
        // holds a copy past the moment the server itself would have fetched a new one.
        Assert.InRange(MaxAge(fromMemory), 285, MaxAge(fetched) - 1);
    }

    [Fact]
    public async Task Failures_AreNeverKeptByTheBrowser()
    {
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.Forbidden, "{}");
        var client = _factory.CreateClient();

        var fetched = await client.GetAsync($"/api/inventory?steamid={steamId}");
        var fromMemory = await client.GetAsync($"/api/inventory?steamid={steamId}");
        var invalid = await client.GetAsync("/api/inventory?steamid=garbage!!");

        // The server remembers a failure for thirty seconds; a browser must not remember it at all.
        Assert.Equal(HttpStatusCode.Forbidden, fetched.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, fromMemory.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        Assert.All(new[] { fetched, fromMemory, invalid },
            response => Assert.True(response.Headers.CacheControl?.NoStore));
    }

    [Fact]
    public async Task PrivateProfile_Is403AndTheFailureIsCached()
    {
        // Steam answers 403 for a private (or non-existent) inventory. A reload storm against one of
        // those must not keep re-hitting steamcommunity.com and extending the IP throttle.
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.Forbidden, "{}");
        var client = _factory.CreateClient();

        var first = await client.GetAsync($"/api/inventory?steamid={steamId}");
        var second = await client.GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.Forbidden, first.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, second.StatusCode);
        Assert.Equal("Inventory is private or user does not exist",
            (await ReadJson(second)).GetProperty("error").GetString());
        Assert.Equal(1, _factory.Http.RequestsMatching(InventoryUrl(steamId)));
    }

    [Fact]
    public async Task InventoryFetch_IdentifiesItselfWithAProductUserAgent()
    {
        // HttpClient sends no User-Agent by default, and since 2026-09-12 steamcommunity.com answers
        // a User-Agent-less inventory request with a 429 and a `null` body - before looking at the
        // inventory at all. A browser-shaped agent without the rest of a browser's headers gets the
        // same 429. So the "steam" client has to carry a plain product token, and this pins it: the
        // assertion is on the exact value rather than "not empty" so that swapping in a bare
        // Mozilla/5.0 string, which Steam rejects just the same, also fails here.
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, Serialize(FixtureInventory(totalInventoryCount: 9)));
        var client = _factory.CreateClient();

        var response = await client.GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("skinstats.app/1.0 (+https://skinstats.app)", _factory.Http.UserAgentFor(InventoryUrl(steamId)));
    }

    [Fact]
    public async Task SteamRateLimit_Is503WithRetryAfter_AndCached()
    {
        // A 429 means Steam is throttling this server's egress IP, so the one thing we must not do
        // is retry it on every reload. It is not passed on as a 429: the caller did not ask too
        // often, the server was told to stop. It is a failure of Steam's that says when to return.
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), () =>
        {
            var throttled = new HttpResponseMessage(HttpStatusCode.TooManyRequests)
            {
                Content = new StringContent("", System.Text.Encoding.UTF8, "application/json"),
            };
            throttled.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromSeconds(30));
            return throttled;
        });
        var client = _factory.CreateClient();

        var first = await client.GetAsync($"/api/inventory?steamid={steamId}");
        var second = await client.GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, first.StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, second.StatusCode);
        // This host arms no pause (see ApiFactory), so the wait is how long the answer is cached -
        // and the cached copy counts down from when it was made rather than starting over.
        Assert.InRange(first.Headers.RetryAfter!.Delta!.Value.TotalSeconds, 1, 60);
        Assert.InRange(second.Headers.RetryAfter!.Delta!.Value.TotalSeconds, 1, 60);
        Assert.Contains("rate limiting", (await ReadJson(second)).GetProperty("error").GetString());
        Assert.Equal(1, _factory.Http.RequestsMatching(InventoryUrl(steamId)));
    }

    [Fact]
    public async Task OtherUpstreamFailure_Is503CarryingTheStatusAndIsCached()
    {
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.InternalServerError, "");
        var client = _factory.CreateClient();

        var first = await client.GetAsync($"/api/inventory?steamid={steamId}");
        var second = await client.GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, first.StatusCode);
        Assert.Equal("Failed to fetch inventory: InternalServerError",
            (await ReadJson(second)).GetProperty("error").GetString());
        Assert.Equal(1, _factory.Http.RequestsMatching(InventoryUrl(steamId)));
    }

    [Fact]
    public async Task EmptyBodyFromSteam_Is503()
    {
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, "");

        var response = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("Empty response from Steam API", (await ReadJson(response)).GetProperty("error").GetString());
    }

    [Fact]
    public async Task RateLimitWithoutARetryAfterHeader_IsStillA503ThatSaysWhenToReturn()
    {
        // Steam does not always say how long the throttle lasts.
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.TooManyRequests, "");

        var response = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.InRange(response.Headers.RetryAfter!.Delta!.Value.TotalSeconds, 1, 60);
    }

    [Fact]
    public async Task InventoryWithNoAssets_Is404()
    {
        // Steam returns a well-formed body with no assets/descriptions for an empty inventory.
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, """{"success":1,"total_inventory_count":0}""");

        var response = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("Invalid inventory data or inventory is empty",
            (await ReadJson(response)).GetProperty("error").GetString());
    }

    [Fact]
    public async Task InventoryWithAssetsButNoDescriptions_Is503()
    {
        // Without descriptions there are no inspect links to build, so there is nothing to return.
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK,
            """{"success":1,"total_inventory_count":1,"assets":[{"assetid":"1","classid":"C","instanceid":"I"}]}""");

        var response = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("Invalid inventory data or inventory is empty",
            (await ReadJson(response)).GetProperty("error").GetString());
    }

    [Fact]
    public async Task ConnectionFailure_Is503AndIsNotNegativeCached()
    {
        // A transient blip must let the next request retry rather than being pinned as an error for
        // the negative-cache window.
        var steamId = NextSteamId();
        _factory.Http.Throw(InventoryUrl(steamId), () => new HttpRequestException("connection reset"));
        var client = _factory.CreateClient();

        var first = await client.GetAsync($"/api/inventory?steamid={steamId}");
        var second = await client.GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, first.StatusCode);
        Assert.Equal("Failed to connect to Steam API", (await ReadJson(first)).GetProperty("error").GetString());
        Assert.Equal(HttpStatusCode.ServiceUnavailable, second.StatusCode);
        Assert.Equal(2, _factory.Http.RequestsMatching(InventoryUrl(steamId)));
    }

    [Fact]
    public async Task FetchTimeout_Is503()
    {
        var steamId = NextSteamId();
        _factory.Http.Throw(InventoryUrl(steamId), () => new TaskCanceledException("timed out"));

        var response = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("Request timed out while fetching inventory",
            (await ReadJson(response)).GetProperty("error").GetString());
    }

    [Fact]
    public async Task UnparseableBodyFromSteam_Is503NotA500()
    {
        // Steam sometimes answers 200 with an HTML error page. That must not escape as an unhandled
        // JsonException and become a 500.
        var steamId = NextSteamId();
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, "<html>nope</html>", "text/html");

        var response = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("Invalid response from Steam API", (await ReadJson(response)).GetProperty("error").GetString());
    }

    // --- single flight -------------------------------------------------------------------

    [Fact]
    public async Task ConcurrentFirstViewers_CauseExactlyOneOutboundFetch()
    {
        // Without the gate, K simultaneous first-viewers of an uncached inventory would each fetch
        // and stampede steamcommunity.com. The leader fetches; the rest wait and then read the entry
        // it cached.
        var steamId = NextSteamId();
        var leaderIsFetching = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, Serialize(FixtureInventory(totalInventoryCount: 5)));
        _factory.Http.Hold = async () =>
        {
            leaderIsFetching.TrySetResult();
            // Bounded too: a leader parked in here forever would hang every viewer waiting on the
            // gate behind it. Timing out fails the request instead, which fails the test.
            await release.Task.WaitAsync(TimeSpan.FromSeconds(20));
        };

        var client = _factory.CreateClient();
        var viewers = Enumerable.Range(0, 8)
            .Select(_ => client.GetAsync($"/api/inventory?steamid={steamId}"))
            .ToArray();

        try
        {
            // Every wait here is bounded. If nothing ever reaches the stub - a rate-limit rejection,
            // a routing change, a cache key that hands every viewer a hit - this test has to go red,
            // not park the whole run on a task no one will ever complete.
            await leaderIsFetching.Task.WaitAsync(TimeSpan.FromSeconds(10));
            // The assertion below holds however these interleave - a viewer that arrives after the
            // leader finished simply reads the cache - but this pause is what actually parks the
            // other seven on the gate, which is the path worth exercising.
            await Task.Delay(250);
        }
        finally
        {
            // Released from the finally so a failure above can never leave the leader parked inside
            // the handler, which would hang the eight request tasks and host teardown with them.
            release.TrySetResult();
            _factory.Http.Hold = null;
        }

        var responses = await Task.WhenAll(viewers).WaitAsync(TimeSpan.FromSeconds(30));

        Assert.Equal(1, _factory.Http.RequestsMatching(InventoryUrl(steamId)));
        var bodies = await Task.WhenAll(responses.Select(r => r.Content.ReadAsStringAsync()));
        Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        Assert.All(bodies, body => Assert.Equal(bodies[0], body));
    }

    // --- steam id resolution -------------------------------------------------------------

    [Theory]
    [InlineData("garbage!!")]                        // neither an id, a profile URL, nor a legal vanity
    [InlineData("12345")]                            // all digits, but far outside the id64 block
    [InlineData("https://steamcommunity.com/id/x")]  // one-character vanity, below the 2-char minimum
    public async Task UnresolvableInput_Is400(string steamid)
    {
        var response = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={Uri.EscapeDataString(steamid)}");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("Unable to resolve Steam ID or inventory",
            (await ReadJson(response)).GetProperty("error").GetString());
    }

    [Theory]
    [InlineData("/api/inventory")]                 // no parameter at all
    [InlineData("/api/inventory?steamid=")]        // present but empty
    [InlineData("/api/inventory?steamid=%20")]     // a single space
    [InlineData("/api/inventory?steamid=%20%20%20")] // whitespace only
    [InlineData("/api/inventory?steamid=%09")]     // a tab
    public async Task MissingOrBlankSteamId_Is400InTheSameErrorShapeAsEveryOtherFailure(string path)
    {
        // `steamid` is nullable precisely so this reaches the action's own guard. A non-nullable
        // string on an [ApiController] is implicitly required, and MVC would answer a missing or
        // blank value with an RFC-9110 ProblemDetails - application/problem+json, no `error` field -
        // making this the one error on the endpoint a caller couldn't read like the rest.
        var before = _factory.Http.RequestsMatching("steamcommunity.com");

        var response = await _factory.CreateClient().GetAsync(path);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        var json = await ReadJson(response);
        Assert.Equal("Steam ID is required", json.GetProperty("error").GetString());
        Assert.False(json.TryGetProperty("errors", out _));
        Assert.False(json.TryGetProperty("title", out _));
        // Whitespace was rejected before by the implicit RequiredAttribute, which trims. The guard
        // is IsNullOrWhiteSpace rather than IsNullOrEmpty so a blank value still never travels on
        // into a resolve or a steamcommunity.com fetch.
        Assert.Equal(before, _factory.Http.RequestsMatching("steamcommunity.com"));
    }

    [Fact]
    public async Task VanityName_IsResolvedThroughTheProfileXmlFeed()
    {
        // The public XML feed hands back the SteamId64 without an API key; the inventory is then
        // fetched (and cached) under the resolved id, so a vanity and the raw id share one entry.
        var steamId = NextSteamId();
        const string vanity = "vanity-lookup";
        _factory.Http.RespondXml($"/id/{vanity}/", $"<profile><steamID64>{steamId}</steamID64></profile>");
        _factory.Http.Respond(InventoryUrl(steamId), HttpStatusCode.OK, Serialize(FixtureInventory(totalInventoryCount: 5)));
        var client = _factory.CreateClient();

        var byVanity = await client.GetAsync($"/api/inventory?steamid={vanity}");
        var byId = await client.GetAsync($"/api/inventory?steamid={steamId}");

        Assert.Equal(HttpStatusCode.OK, byVanity.StatusCode);
        Assert.Equal(steamId.ToString(), (await ReadJson(byVanity)).GetProperty("steamid").GetString());
        Assert.Equal(await byVanity.Content.ReadAsStringAsync(), await byId.Content.ReadAsStringAsync());
        Assert.Equal(1, _factory.Http.RequestsMatching(InventoryUrl(steamId)));
    }

    [Fact]
    public async Task VanityFeedWithoutASteamId64_Is404()
    {
        const string vanity = "vanity-no-id";
        _factory.Http.RespondXml($"/id/{vanity}/", "<response><error>The specified profile could not be found.</error></response>");

        var response = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={vanity}");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("Unable to resolve Steam ID or inventory",
            (await ReadJson(response)).GetProperty("error").GetString());
    }

    [Fact]
    public async Task VanityResolveThatThrows_Is503NotA500()
    {
        // The resolve step swallows transport failures itself, so a Steam outage during a vanity
        // lookup is a 503 that says so - not a 500, and not the 404 of a vanity nobody owns.
        const string vanity = "vanity-throws";
        _factory.Http.Throw($"/id/{vanity}/", () => new HttpRequestException("connection reset"));

        var response = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={vanity}");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("Failed to connect to Steam API",
            (await ReadJson(response)).GetProperty("error").GetString());
    }

    [Fact]
    public async Task VanityFeedFailure_Is503CarryingTheStatus()
    {
        const string vanity = "vanity-feed-down";
        _factory.Http.Respond($"/id/{vanity}/", HttpStatusCode.ServiceUnavailable, "");

        var response = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={vanity}");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("Failed to fetch profile: ServiceUnavailable",
            (await ReadJson(response)).GetProperty("error").GetString());
    }
}
