using CSGOSkinAPI.Models;
using CSGOSkinAPI.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Xunit;

namespace csgoSkinStatistics.Tests;

// Boots the real Program.cs pipeline - routing, model binding, the byte-bounded inventory
// MemoryCache, the rate limiter, the exception handler, the controller itself - with only the
// process boundaries stubbed: no Steam login, nothing that leaves the machine, and a throwaway
// database and catalog directory per factory so two test classes can never share state on disk.
//
// One factory serves a whole test class (xunit runs a class's tests sequentially).
//
// Steamids must be distinct across EVERY class in the assembly, not just within one, and for the
// whole life of the process. Two things are keyed by resolved SteamId64 and they have different
// lifetimes: IMemoryCache is per-host, so a repeated id inside a class serves a stale response, but
// SkinController.InventoryFetchGates is a `static` dictionary shared by every host in the process -
// so two classes running in parallel on the same id contend on one gate across hosts, and get
// either a double fetch or a stall. NextSteamId() in each test class hands out its own range.
public sealed class ApiFactory : WebApplicationFactory<Program>
{
    private readonly CatalogDirectory _catalogs;
    private readonly string _databasePath;

    public ApiFactory()
    {
        _catalogs = CatalogDirectory.Create(Catalog).WithSkinImages(SkinImages);
        // The production default, "searches.db", resolves against the shared test working
        // directory, where concurrent test classes would trample each other's rows.
        _databasePath = Path.Combine(Path.GetTempPath(), $"csgoskin-tests-{Guid.NewGuid():N}.db");
        Database = new DatabaseService(_databasePath);
        Http.RespondJson("api.skinport.com", Prices);
    }

    // The Skinport feed PriceService loads at startup. Only the Field-Tested variants are listed,
    // which is true to the real feed - it only carries variants that have actually sold - and lets
    // the nearest-wear fallback show up in a response.
    public static SkinportItem[] Prices { get; } =
    [
        new() { market_hash_name = "AK-47 | Fire Serpent (Field-Tested)", min_price = 1000.00, suggested_price = 1250.50 },
        new() { market_hash_name = "StatTrak™ AK-47 | Fire Serpent (Field-Tested)", min_price = 2000.00, suggested_price = 2400.00 },
        // No inspect link and no wear: priced off the bare name, like every case and capsule.
        new() { market_hash_name = "Chroma 3 Case", min_price = 2.10, suggested_price = 2.50 },
        // One name, one row per phase - how the feed lists every Doppler. Five Phase 1s listed to
        // one Ruby, so the blend under the bare name is (1500*5 + 10000) / 6 = $2,916.67.
        new() { market_hash_name = "★ Karambit | Doppler (Factory New)", version = "Phase 1", min_price = 1400.00, suggested_price = 1500.00, quantity = 5 },
        new() { market_hash_name = "★ Karambit | Doppler (Factory New)", version = "Ruby", min_price = 9000.00, suggested_price = 10000.00, quantity = 1 },
    ];

    // Every outbound call the app makes - inventory, profile XML, vanity resolve - lands here.
    public StubHttpMessageHandler Http { get; } = new();

    // Stands in for the Game Coordinator round-trip behind /api.
    public FakeSteamService Steam { get; } = new();

    // The same instance the app uses, so a test can seed the item cache the endpoints read.
    public DatabaseService Database { get; }

    // Host settings layered over appsettings.json, applied after this factory's own defaults so a
    // test can override them (the forwarded-headers suite tightens RateLimiting:TokenLimit to watch
    // partitioning, and names its own trusted proxies). Populate before the first CreateClient -
    // the host is built once, on demand, and never reconfigured after that.
    public Dictionary<string, string?> Settings { get; } = [];

    // Extra registrations for a test class that needs to reach into the host itself rather than
    // swap a service - specifically an IStartupFilter, which is the only way to run a middleware
    // *before* Program.cs's pipeline (TestServer leaves Connection.RemoteIpAddress null, so the
    // forwarded-headers trust check has no peer to judge unless a test stamps one).
    public Action<IServiceCollection>? ConfigureExtraServices { get; set; }

    // A small stand-in for const.json. Deliberately not the shipped catalog: these tests assert on
    // resolved names, and pinning them to the real data would make them fail whenever the catalog
    // is regenerated.
    public static ConstData Catalog { get; } = new()
    {
        Items = new Dictionary<string, string> { ["7"] = "AK-47", ["61"] = "USP-S", ["507"] = "Karambit" },
        Skins = new Dictionary<string, string> { ["0"] = "Vanilla", ["44"] = "Fire Serpent", ["313"] = "Orion", ["415"] = "Doppler", ["418"] = "Doppler" },
        // Both paint kits are "Doppler" to Steam; only this map says which phase each one is.
        Doppler = new Dictionary<string, string> { ["415"] = "Ruby", ["418"] = "Phase 1" },
        Rarities = ["Stock", "Consumer Grade", "Industrial Grade", "Mil-Spec", "Restricted", "Classified", "Covert"],
        Qualities = new Dictionary<string, string> { ["3"] = "★", ["4"] = "Unique", ["9"] = "StatTrak™", ["12"] = "Souvenir" },
        Origins = new Dictionary<string, string> { ["8"] = "Found in Crate" },
        // The one skin here whose icon Steam has lost: an inventory shows the catalog's picture of it.
        UnpaintedIcons = ["61_313"],
    };

    // A stand-in for skin-images.json, with the one picture a test asks for by address.
    public const string OrionPicture =
        "https://cdn.steamstatic.com/apps/730/icons/econ/default_generated/weapon_usp_silencer_cu_usp_spitfire_light_large.0000.png";

    public static Dictionary<string, string> SkinImages { get; } = new() { ["61_313"] = OrionPicture };

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        // TestServer leaves RemoteIpAddress null, so every request from every test in a class lands
        // in the rate limiter's single "unknown" partition and draws on one shared token budget.
        // Production's 40 tokens is under 2 requests of headroom for this class and gets tighter on
        // faster hardware (less wall clock, so less replenishment). The limiter is infrastructure
        // these tests aren't exercising; take it out of the picture rather than budget around it.
        builder.UseSetting("RateLimiting:TokenLimit", "1000000");
        // Likewise the Steam egress gate: no spacing between fetches (every test would otherwise
        // pay the production interval), and no pause after a stubbed 429 (a class shares one host,
        // so a pause armed by one test would fail every fetch in the tests after it). A class that
        // exercises the gate itself overrides these through Settings.
        builder.UseSetting("SteamEgress:MinIntervalSeconds", "0");
        builder.UseSetting("SteamEgress:MaxPauseSeconds", "0");
        // And the profile feed's budget, for the reason the rate limiter above is lifted: a class
        // makes more first-sight profile lookups in a second than production allows in a burst, and
        // would otherwise spend the rest of its run queueing for tokens.
        builder.UseSetting("SteamEgress:ProfileBurst", "1000000");
        // The private page is only there beside an address of the site's.
        builder.UseSetting("urls", "http://127.0.0.1:5000");
        builder.UseSetting("PrivatePort", PrivatePort.ToString());
        foreach (var (key, value) in Settings)
        {
            builder.UseSetting(key, value);
        }

        builder.ConfigureServices(services =>
        {
            ConfigureExtraServices?.Invoke(services);

            // SteamService's public constructor throws without credentials, and Program.cs kicks off
            // a real ConnectAsync at startup. An account-less stand-in boots and stays offline.
            services.RemoveAll<SteamService>();
            services.AddSingleton<SteamService>(Steam);

            services.RemoveAll<DatabaseService>();
            services.AddSingleton(Database);

            services.RemoveAll<ConstDataService>();
            services.AddSingleton(_catalogs.Build());

            // PriceService keeps its real loop: the feed it fetches is stubbed like everything else,
            // and CreateHost waits for the load, so `price` is populated and constant.
            //
            // The warm service does not. It fetches a whole inventory in the background off any
            // single-item cache miss, which would land in the middle of the outbound-request counts
            // these tests assert on. Idling only its loop leaves the rest of it - Enqueue, the
            // bounded drop-on-full queue - exactly as production has it.
            services.RemoveAll<InventoryWarmService>();
            services.AddSingleton<InventoryWarmService, IdleInventoryWarmService>();

            // Re-registering a named client appends configuration, and the last primary handler
            // wins, so this replaces the SocketsHttpHandler Program.cs installed.
            services.AddHttpClient("steam").ConfigurePrimaryHttpMessageHandler(() => Http);
            services.AddHttpClient("skinport").ConfigurePrimaryHttpMessageHandler(() => Http);
        });
    }

    // Clears the state a single test sets on these class-scoped doubles - the stub's response hold
    // and the fake GC's canned answer. Test classes call this from Dispose, which xunit runs after
    // every test, so one test's setup can never still be in force during the next one.
    public void ResetPerTestState()
    {
        Http.Hold = null;
        Steam.Reset();
    }

    // The port the private page is on here. Nothing listens on it - TestServer listens on nothing at
    // all - so a request says for itself which port it came in on.
    public const int PrivatePort = 5001;

    // Asks the app as the machine it runs on would, on the private port.
    public async Task<HttpContext> PrivatelyAsync(Action<HttpContext>? configure = null) =>
        await Server.SendAsync(context =>
        {
            context.Request.Method = HttpMethods.Get;
            context.Request.Path = "/";
            context.Connection.LocalPort = PrivatePort;
            configure?.Invoke(context);
        });

    // The private page, as what each of its lines says: a value, or a count's four totals. Not the
    // finishes at its end, which go by names of several words.
    public async Task<Dictionary<string, string[]>> ReadStatusAsync()
    {
        var response = (await PrivatelyAsync()).Response;
        Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
        var page = await new StreamReader(response.Body).ReadToEndAsync();
        var lines = page[..page.IndexOf(ServerStatus.SkinsHeading, StringComparison.Ordinal)].Split('\n', StringSplitOptions.RemoveEmptyEntries);
        return lines.Select(line => line.Split(' ', StringSplitOptions.RemoveEmptyEntries)).ToDictionary(words => words[0], words => words[1..]);
    }

    // How often each thing has been counted today: none for what the page leaves out.
    public async Task<Dictionary<string, long>> ReadUsageAsync()
    {
        var status = await ReadStatusAsync();
        return UsageCounts.Groups.SelectMany(group => group)
            .ToDictionary(name => name, name => status.TryGetValue(name, out var totals) ? long.Parse(totals[0]) : 0);
    }

    protected override IHost CreateHost(IHostBuilder builder)
    {
        var host = base.CreateHost(builder);

        // PriceService loads its (stubbed) feed on a background task as the host starts. Blocking
        // until it has means every test in the class sees the same prices, instead of the `price`
        // field flipping partway through the class depending on when the load landed.
        var prices = host.Services.GetRequiredService<PriceService>();
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (prices.UpdatedAtUtc == null)
        {
            if (DateTime.UtcNow > deadline)
            {
                throw new TimeoutException("PriceService never loaded the stubbed Skinport feed.");
            }
            Thread.Sleep(10);
        }

        return host;
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (!disposing)
        {
            return;
        }

        _catalogs.Dispose();
        // WAL leaves -wal/-shm siblings next to the database file.
        foreach (var suffix in new[] { "", "-wal", "-shm" })
        {
            try
            {
                File.Delete(_databasePath + suffix);
            }
            catch (IOException)
            {
                // Still held open by a pooled connection; it's a temp file either way.
            }
        }
    }

    private sealed class IdleInventoryWarmService(IHttpClientFactory httpClientFactory,
        DatabaseService dbService, ILogger<InventoryWarmService> logger)
        : InventoryWarmService(httpClientFactory, dbService, logger)
    {
        protected override Task ExecuteAsync(CancellationToken stoppingToken) => Task.CompletedTask;
    }
}
