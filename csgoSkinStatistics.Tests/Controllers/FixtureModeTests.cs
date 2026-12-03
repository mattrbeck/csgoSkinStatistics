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

        // Prices load on a background task, listings first and then sales. Wait for a price only
        // the sales fixture carries, so no test sees the half-loaded state.
        var prices = host.Services.GetRequiredService<PriceService>();
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (prices.Resolve("Sticker | Fnatic | Katowice 2014") == null)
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

        Assert.Equal(39, items.Length);
        // Every inspectable fixture item carries a self-contained link, so each arrives decoded and
        // the page has nothing to ask the Game Coordinator for.
        Assert.All(items.Where(i => i.GetProperty("inspect_link").ValueKind == JsonValueKind.String),
            i => Assert.Equal(JsonValueKind.Object, i.GetProperty("existing_data").ValueKind));

        var byId = await _factory.CreateClient().GetAsync($"/api/inventory?steamid={FixtureSteamId}");
        Assert.Equal(39, (await ReadJson(byId)).GetProperty("total").GetInt32());

        var profile = await ReadJson(await _factory.CreateClient().GetAsync($"/api/profile?steamid={FixtureSteamId}"));
        Assert.Equal("fixture", profile.GetProperty("hash").GetString());
    }

    [Fact]
    public async Task Inventory_NobodyHasAFixtureFor_IsThePrivateInventoryError()
    {
        var response = await _factory.CreateClient().GetAsync("/api/inventory?steamid=76561198000000002");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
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
