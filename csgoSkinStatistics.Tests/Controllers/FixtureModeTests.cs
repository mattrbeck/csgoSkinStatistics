using System.Net;
using System.Text.Json;
using CSGOSkinAPI.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Xunit;

namespace csgoSkinStatistics.Tests.Controllers;

// The real Program.cs in fixture mode, over the repository's own fixtures/ directory: no Steam
// account, no stubbed services, nothing swapped but where the catalogs are read from. This is the
// configuration `npm run dev:fixtures` and the browser smoke tests run, so what is pinned here is
// that the app comes up with no credentials at all and that the fixture inventory says what those
// tests expect it to.
public sealed class FixtureModeFactory : WebApplicationFactory<Program>
{
    public static string RepositoryRoot { get; } = FindRepositoryRoot();

    private static string FindRepositoryRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "csgoSkinStatistics.sln")))
            {
                return dir.FullName;
            }
        }
        throw new InvalidOperationException("csgoSkinStatistics.sln not found above the test binaries.");
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseSetting("Fixtures:Directory", Path.Combine(RepositoryRoot, "fixtures"));
        builder.UseSetting("SteamEgress:MinIntervalSeconds", "0");
        builder.UseSetting("RateLimiting:TokenLimit", "1000000");
        builder.ConfigureServices(services =>
        {
            // The shipped catalogs, which the fixture inventory's ids were taken from. The default
            // registration reads them from the working directory, which under test is the test
            // project's output directory.
            services.RemoveAll<ConstDataService>();
            services.AddSingleton(new ConstDataService(RepositoryRoot));
        });
    }

    protected override IHost CreateHost(IHostBuilder builder)
    {
        var host = base.CreateHost(builder);

        // Prices load on a background task, listings first and then sales, and both feeds name
        // every item. Wait for a price that has come from a sale, so no test sees the half-loaded
        // state - in which the same item has a price already, but its asking price. (Waiting for
        // "a price" let the suite through in that state now and then, and the inventory built in
        // it was then cached for every test after.)
        var prices = host.Services.GetRequiredService<PriceService>();
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (prices.Resolve("Sticker | Fnatic | Katowice 2014")?.Basis != PriceBasis.Sale)
        {
            if (DateTime.UtcNow > deadline)
            {
                throw new TimeoutException("PriceService never loaded the fixture feeds.");
            }
            Thread.Sleep(10);
        }

        return host;
    }
}

public class FixtureModeTests(FixtureModeFactory factory) : IClassFixture<FixtureModeFactory>
{
    private readonly FixtureModeFactory _factory = factory;

    private const string FixtureSteamId = "76561198000000001";

    private static async Task<JsonElement> ReadJson(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.Clone();
    }

    private async Task<JsonElement[]> Inventory()
    {
        var response = await _factory.CreateClient().GetAsync("/api/inventory?steamid=fixture");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return [.. (await ReadJson(response)).GetProperty("csgo_items").EnumerateArray()];
    }

    private static JsonElement Named(JsonElement[] items, string fragment) =>
        items.First(i => i.GetProperty("name").GetString()!.Contains(fragment, StringComparison.Ordinal));

    private static int?[] DecalPrices(JsonElement item, string kind) =>
        [.. item.GetProperty("existing_data").GetProperty(kind).EnumerateArray()
            .Select(d => d.GetProperty("price").ValueKind == JsonValueKind.Null ? (int?)null : d.GetProperty("price").GetInt32())];

    [Fact]
    public async Task Boots_WithNoSteamAccounts_AndSaysSo()
    {
        var response = await _factory.CreateClient().GetAsync("/health");

        // No accounts is not a degraded Game Coordinator: there is nothing that should be up.
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var gc = (await ReadJson(response)).GetProperty("game_coordinator");
        Assert.True(gc.GetProperty("ok").GetBoolean());
        Assert.Equal(0, gc.GetProperty("accounts").GetInt32());

        var steam = _factory.Services.GetRequiredService<SteamService>();
        Assert.Equal((0, 0, 0), steam.AccountStatus);
    }

    [Fact]
    public async Task Inventory_IsServedWhole_ByVanityOrById()
    {
        var items = await Inventory();

        Assert.Equal(41, items.Length);
        // Every inspectable fixture item carries a self-contained link, so each arrives decoded and
        // the page has nothing to ask the Game Coordinator for.
        Assert.All(items.Where(i => i.GetProperty("inspect_link").ValueKind == JsonValueKind.String),
            i => Assert.Equal(JsonValueKind.Object, i.GetProperty("existing_data").ValueKind));

        var byId = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={FixtureSteamId}");
        Assert.Equal(41, (await ReadJson(byId)).GetProperty("total").GetInt32());

        var profile = await ReadJson(await _factory.CreateClient().GetAsync($"/api/profile?steamid={FixtureSteamId}"));
        Assert.Equal("fixture", profile.GetProperty("hash").GetString());
    }

    [Fact]
    public async Task Inventory_NobodyHasAFixtureFor_IsThePrivateInventoryError()
    {
        var response = await _factory.CreateClient().GetAsync("/api/inventory?steamid=76561198000000002");

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task AppliedStickersAndCharms_CarryWhatEachCostsToBuy()
    {
        var items = await Inventory();

        // Priced from the feed under "Sticker | <name>", in the order they are applied.
        Assert.Equal([85000, 12000, 950, 120], DecalPrices(Named(items, "Fire Serpent"), "stickers"));
        // A scraped sticker is still priced as the sticker: the figure is what it cost to apply.
        Assert.Equal([120], DecalPrices(Named(items, "Redline"), "stickers"));
        // And a charm under "Charm | <name>".
        Assert.Equal([1400], DecalPrices(Named(items, "Kill Confirmed"), "keychains"));

        // The item's own price is untouched by what is stuck to it.
        Assert.Equal(190000, Named(items, "Fire Serpent").GetProperty("price").GetProperty("value").GetInt32());
    }

    [Fact]
    public async Task PatchesAndStickerSlabs_ArePricedUnderTheNamesTheySellBy()
    {
        var items = await Inventory();

        // What an agent wears arrives as a "sticker" and is a patch: "Patch | <name>".
        var agent = Named(items, "Sir Bloody Miami Darryl");
        Assert.Equal([240], DecalPrices(agent, "stickers"));
        var patch = agent.GetProperty("existing_data").GetProperty("stickers")[0];
        Assert.Equal("Crazy Banana", patch.GetProperty("name").GetString());
        Assert.True(patch.GetProperty("patch").GetBoolean());
        // The agent is priced as itself, by the name the catalog now has for it.
        Assert.Equal(4500, agent.GetProperty("price").GetProperty("value").GetInt32());

        // A slab is not the sticker sealed in it ($9.50): it is "Sticker Slab | <name>" ($12).
        var slab = Named(items, "Printstream");
        Assert.Equal([1200], DecalPrices(slab, "keychains"));
        Assert.True(slab.GetProperty("existing_data").GetProperty("keychains")[0].GetProperty("slab").GetBoolean());

        // A sticker on a gun is not a patch.
        Assert.False(Named(items, "Redline").GetProperty("existing_data").GetProperty("stickers")[0]
            .GetProperty("patch").GetBoolean());
    }

    [Fact]
    public async Task SingleItemLookup_OfALooseSticker_NamesAndPricesItAsTheStickerItIs()
    {
        // The certificate says only "Sticker" and lists one kit. Looked up on its own there is no
        // Steam description to supply the name, so the server reads it off the kit.
        var link = Named(await Inventory(), "Sticker | Shooter (Foil)").GetProperty("inspect_link").GetString()!;

        var item = await ReadJson(await _factory.CreateClient().GetAsync($"/api?url={Uri.EscapeDataString(link)}"));

        Assert.Equal("Sticker", item.GetProperty("weapon").GetString());
        Assert.Equal("Shooter (Foil)", item.GetProperty("skin").GetString());
        Assert.Equal("Sticker | Shooter (Foil)", item.GetProperty("market_hash_name").GetString());
        Assert.Equal(950, item.GetProperty("price").GetProperty("value").GetInt32());
        Assert.Contains("steamstatic.com", item.GetProperty("image").GetString());
        // Flagged, so the page does not also list it as something applied to itself.
        Assert.True(item.GetProperty("decal_item").GetBoolean());
        Assert.Equal(JsonValueKind.Null, item.GetProperty("stickers")[0].GetProperty("price").ValueKind);
    }

    [Fact]
    public async Task LinkToAnAgent_NamesTheAgent_AndCountsItsPatches()
    {
        var link = Named(await Inventory(), "Sir Bloody Miami Darryl").GetProperty("inspect_link").GetString()!;

        var (html, _) = await Page(link[(link.LastIndexOf(' ') + 1)..]);

        // Not "<agent> | Crazy Banana": only an item that IS a decal is named for its kit.
        Assert.Equal("Sir Bloody Miami Darryl | The Professionals", Meta(html, "og:title"));
        Assert.Equal("1 patch · $45.00", Meta(html, "og:description"));
    }

    [Fact]
    public async Task UnappliedSticker_IsPricedAsTheItemItIs_NotAsItsOwnDecal()
    {
        var sticker = Named(await Inventory(), "Sticker | Shooter (Foil)");

        // A sticker item lists its own kit where a gun lists what is applied to it. Pricing that
        // too would show the same $9.50 twice, once as "applied value" on a thing nothing is
        // applied to.
        Assert.Equal(950, sticker.GetProperty("price").GetProperty("value").GetInt32());
        Assert.Equal([null], DecalPrices(sticker, "stickers"));
    }

    [Fact]
    public async Task SingleItemLookup_OfASelfContainedLink_PricesItsDecalsToo()
    {
        var link = Named(await Inventory(), "Fire Serpent").GetProperty("inspect_link").GetString()!;
        var certificate = link[(link.LastIndexOf(' ') + 1)..];

        var response = await _factory.CreateClient().GetAsync($"/api?url={Uri.EscapeDataString(link)}");

        Assert.True(response.StatusCode == HttpStatusCode.OK, $"{certificate}: {await response.Content.ReadAsStringAsync()}");
        var stickers = (await ReadJson(response)).GetProperty("stickers").EnumerateArray().ToArray();
        Assert.Equal("Fnatic | Katowice 2014", stickers[0].GetProperty("name").GetString());
        Assert.Equal(85000, stickers[0].GetProperty("price").GetInt32());
    }

    private async Task<(string Html, HttpResponseMessage Response)> Page(string query)
    {
        var response = await _factory.CreateClient().GetAsync("/?q=" + Uri.EscapeDataString(query));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadAsStringAsync(), response);
    }

    private static string? Meta(string html, string name) =>
        System.Text.RegularExpressions.Regex.Match(html, $"(?:property|name)=\"{name}\" content=\"([^\"]*)\"") is { Success: true } m
            ? WebUtility.HtmlDecode(m.Groups[1].Value)
            : null;

    private const string GenericTitle = "Item Analyzer - Skin Stats";

    [Fact]
    public async Task LinkToAnItem_PreviewsAsThatItem()
    {
        var link = Named(await Inventory(), "Fire Serpent").GetProperty("inspect_link").GetString()!;
        var certificate = link[(link.LastIndexOf(' ') + 1)..];

        // As the page writes it (the bare certificate) and as a person pastes it (the whole link).
        foreach (var query in new[] { certificate, link })
        {
            var (html, response) = await Page(query);

            Assert.Equal("StatTrak™ AK-47 | Fire Serpent (Minimal Wear)", Meta(html, "og:title"));
            var description = Meta(html, "og:description")!;
            Assert.StartsWith("Float 0.", description);
            Assert.Contains(" · Pattern ", description);
            Assert.Contains(" · 4 stickers", description);
            Assert.EndsWith("$1,900.00", description);
            Assert.Contains(".steamstatic.com/economy/image/", Meta(html, "og:image"));
            Assert.Equal("summary_large_image", Meta(html, "twitter:card"));
            Assert.Equal("https://skinstats.app/?q=" + Uri.EscapeDataString(query), Meta(html, "og:url"));
            // One set of tags, not the generic ones as well.
            Assert.Single(System.Text.RegularExpressions.Regex.Matches(html, "og:title"));
            Assert.Equal("no-cache", response.Headers.CacheControl?.ToString());
        }
    }

    [Fact]
    public async Task LinkPreview_HasItsOwnValidator_AndRevalidatesAgainstIt()
    {
        var link = Named(await Inventory(), "Fire Serpent").GetProperty("inspect_link").GetString()!;
        var certificate = link[(link.LastIndexOf(' ') + 1)..];
        var client = _factory.CreateClient();

        var plain = await client.GetAsync("/");
        var linked = await client.GetAsync("/?q=" + certificate);
        Assert.NotEqual(plain.Headers.ETag, linked.Headers.ETag);

        var again = new HttpRequestMessage(HttpMethod.Get, "/?q=" + certificate);
        again.Headers.IfNoneMatch.Add(linked.Headers.ETag!);
        Assert.Equal(HttpStatusCode.NotModified, (await client.SendAsync(again)).StatusCode);

        // The plain page's validator does not vouch for the linked one.
        var stale = new HttpRequestMessage(HttpMethod.Get, "/?q=" + certificate);
        stale.Headers.IfNoneMatch.Add(plain.Headers.ETag!);
        Assert.Equal(HttpStatusCode.OK, (await client.SendAsync(stale)).StatusCode);
    }

    [Fact]
    public async Task LinkToAnInventory_IsNamedOnlyOnceTheProfileIsKnown()
    {
        // Nobody has looked this profile up, and a preview is never a reason to ask Steam.
        var (unseen, _) = await Page("nobody-has-looked-me-up");
        Assert.Equal(GenericTitle, Meta(unseen, "og:title"));
        Assert.DoesNotContain("nobody-has-looked-me-up", unseen);

        await _factory.CreateClient().GetAsync("/api/profile?steamid=fixture");

        // By the vanity and by the id: one profile, cached under both.
        foreach (var query in new[] { "fixture", FixtureSteamId, $"https://steamcommunity.com/id/fixture" })
        {
            var (html, _) = await Page(query);
            Assert.Equal("Fixture Player's CS2 inventory", Meta(html, "og:title"));
            Assert.Equal("summary", Meta(html, "twitter:card"));
        }
    }

    [Fact]
    public async Task LinkToAnInventory_SaysWhatIsInIt_OnceTheInventoryHasBeenBuilt()
    {
        await _factory.CreateClient().GetAsync("/api/profile?steamid=fixture");
        var items = await Inventory();

        var (html, _) = await Page("fixture");
        var description = Meta(html, "og:description")!;

        // The page's own two headline figures: every copy, and the sum of the ones with a price.
        var cents = items
            .Where(item => item.GetProperty("price").ValueKind == System.Text.Json.JsonValueKind.Object)
            .Sum(item => item.GetProperty("price").GetProperty("value").GetInt64());
        Assert.True(cents >= 10000, "the fixture inventory is worth more than $100");
        var worth = Math.Round(cents / 100m, MidpointRounding.ToEven).ToString("N0", System.Globalization.CultureInfo.InvariantCulture);
        Assert.StartsWith($"{items.Length} items worth about ${worth}. Floats, patterns", description);
        Assert.EndsWith("On Steam since 2015.", description);
    }

    [Fact]
    public async Task LinkToAnItemOnlyTheGameCoordinatorKnows_IsDescribedOnlyFromTheDatabase()
    {
        const string query = "S76561198000000001A990001D5";
        var (before, _) = await Page(query);
        Assert.Equal(GenericTitle, Meta(before, "og:title"));

        // Once somebody has looked it up, it is in the database, and the link can say what it is.
        await _factory.Services.GetRequiredService<DatabaseService>().SaveItemWithExtrasAsync(
            new SteamKit2.GC.CSGO.Internal.CEconItemPreviewDataBlock
            {
                itemid = 990001, defindex = 7, paintindex = 282, rarity = 5, quality = 4,
                paintwear = BitConverter.SingleToUInt32Bits(0.25f), paintseed = 321,
            });

        var (after, _) = await Page(query);
        Assert.Equal("AK-47 | Redline (Field-Tested)", Meta(after, "og:title"));
        Assert.StartsWith("Float 0.25 · Pattern 321", Meta(after, "og:description"));
    }

    [Theory]
    [InlineData("<script>alert(1)</script>")]
    [InlineData("\"><img src=x onerror=alert(1)>")]
    [InlineData("0123456789abcdef0123456789abcdef0123456789")]  // hex of the right shape, and no certificate
    [InlineData("S1A0D1")]
    public async Task LinkToNothing_GetsTheGenericCard_AndIsNotEchoed(string query)
    {
        var (html, _) = await Page(query);

        Assert.Equal(GenericTitle, Meta(html, "og:title"));
        Assert.Equal("https://skinstats.app/", Meta(html, "og:url"));
        Assert.DoesNotContain(query, html);
    }

    [Fact]
    public async Task LookupThatNeedsTheGameCoordinator_Is503_AndSaysWhy()
    {
        // An S/A/D link names an item only the Game Coordinator can describe.
        var response = await _factory.CreateClient().GetAsync($"/api?s={FixtureSteamId}&a=555000111&d=1");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Contains("without Steam accounts", (await ReadJson(response)).GetProperty("error").GetString());
    }
}

public class DecalPricingRuleTests
{
    [Theory]
    [InlineData(7u, true)]      // AK-47
    [InlineData(64u, true)]     // R8 Revolver, the last gun
    [InlineData(500u, false)]   // Bayonet, the first knife
    [InlineData(1209u, false)]  // a sticker item: its "sticker" is itself
    [InlineData(4613u, false)]  // an agent: those are patches
    [InlineData(0u, false)]
    public void OnlyGunsTakeStickers(uint defindex, bool expected)
    {
        Assert.Equal(expected, ItemResponse.TakesStickers(defindex));
    }
}
