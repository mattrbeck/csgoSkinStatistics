using System.Globalization;
using System.Net;
using System.Text;
using CSGOSkinAPI.Services;
using Xunit;

namespace csgoSkinStatistics.Tests.Services;

// A Doppler's market_hash_name is one name for every phase - "★ Karambit | Doppler (Factory New)"
// is a Phase 1 and a Ruby alike - but both Skinport feeds list each phase as its own row, told
// apart by `version`. The listings refresh used to key those rows on the name alone, so whichever
// phase the feed happened to send last became the price of all of them, and the sales refresh
// pooled them into one figure dominated by the common phases. Measured on the live site, a
// Butterfly Knife Ruby was valued at ~$3,500 against Ruby listings of $8,000-10,800.
//
// What is pinned here: a phase is priced from its own rows when the caller knows the phase, the
// bare name still answers (with a blend) when it does not, and a phase with no data of its own
// degrades through the nearer miss first.
//
// Feeds are stubbed and every database is its own temp file, as in PriceServiceTests.
public sealed class PriceServicePhaseTests : IDisposable
{
    private const string KnifeFn = "★ Karambit | Doppler (Factory New)";
    private const string KnifeMw = "★ Karambit | Doppler (Minimal Wear)";

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"pricephase_{Guid.NewGuid():N}.db");
    private readonly List<IDisposable> _disposables = [];

    public void Dispose()
    {
        foreach (var d in _disposables) d.Dispose();
        foreach (var suffix in new[] { "", "-wal", "-shm" })
        {
            var path = _dbPath + suffix;
            if (File.Exists(path)) File.Delete(path);
        }
    }

    private sealed class FeedHandler(string items, string sales) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.RequestUri!.AbsolutePath.Contains("/sales/history", StringComparison.Ordinal) ? sales : items;
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(body, Encoding.UTF8, "application/json"),
            });
        }
    }

    private sealed class ClientFactory(HttpMessageHandler handler) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
    }

    private static string Number(double? value) =>
        value is double v ? v.ToString(CultureInfo.InvariantCulture) : "null";

    private static string Quoted(string? value) => value == null ? "null" : $"\"{value}\"";

    // One /v1/items row. `version` is null for everything but a phase of a Doppler.
    private static string Listing(string name, string? version, double? min, double? suggested, int quantity = 1) =>
        $"{{\"market_hash_name\":\"{name}\",\"version\":{Quoted(version)},\"min_price\":{Number(min)}," +
        $"\"suggested_price\":{Number(suggested)},\"quantity\":{quantity}}}";

    // One /v1/sales/history row with only the 30- and 90-day windows filled.
    private static string Sale(string name, string? version, double median, int volume) =>
        $"{{\"market_hash_name\":\"{name}\",\"version\":{Quoted(version)}," +
        "\"last_24_hours\":{\"median\":null,\"volume\":0}," +
        "\"last_7_days\":{\"median\":null,\"volume\":0}," +
        $"\"last_30_days\":{{\"median\":{Number(median)},\"volume\":{volume}}}," +
        $"\"last_90_days\":{{\"median\":{Number(median)},\"volume\":{volume}}}}}";

    private static string Feed(params string[] rows) => "[" + string.Join(",", rows) + "]";

    private async Task<PriceService> ServiceAsync(string items, string? sales = null, DatabaseService? db = null)
    {
        if (db == null)
        {
            db = new DatabaseService(_dbPath);
            await db.InitializeDatabaseAsync();
        }
        var handler = new FeedHandler(items, sales ?? "[]");
        var service = new PriceService(new ClientFactory(handler), db, new CapturingLogger<PriceService>());
        _disposables.Add(handler);
        _disposables.Add(service);
        await service.RefreshAsync(CancellationToken.None);
        return service;
    }

    // The shape of the real feed for one knife: three common phases and a gem, the gem last so the
    // old "last row wins" behaviour would have made every phase a Ruby.
    private static string DopplerListings() => Feed(
        Listing(KnifeFn, "Phase 1", 1400, 1500, quantity: 6),
        Listing(KnifeFn, "Phase 2", 1900, 2000, quantity: 3),
        Listing(KnifeFn, "Phase 4", 1450, 1600, quantity: 1),
        Listing(KnifeFn, "Ruby", 9000, 10000, quantity: 0));

    // --- listings ------------------------------------------------------------------------

    [Fact]
    public async Task EachPhaseIsPricedFromItsOwnListing()
    {
        var service = await ServiceAsync(DopplerListings());

        var phase1 = service.Resolve(KnifeFn, "Phase 1");
        var ruby = service.Resolve(KnifeFn, "Ruby");

        Assert.Equal(150000, phase1!.ValueCents);
        Assert.Equal(140000, phase1.MinCents);
        Assert.Equal(PriceBasis.Listing, phase1.Basis);
        Assert.False(phase1.Approximate);

        Assert.Equal(1000000, ruby!.ValueCents);
        Assert.Equal(900000, ruby.MinCents);
        Assert.False(ruby.Approximate);
    }

    [Fact]
    public async Task TheBareNameIsABlendOfThePhases_NotWhicheverRowCameLast()
    {
        // Steam's inventory names the knife and nothing else, so before an item is decoded the bare
        // name is all there is to ask with. It has to be an honest expectation across the phases.
        var service = await ServiceAsync(DopplerListings());

        var blended = service.Resolve(KnifeFn);

        // Weighted by how many of each are listed: (1500*6 + 2000*3 + 1600*1) / 10 = $1,660. The
        // Ruby has nothing listed, so it moves the figure not at all.
        Assert.Equal(166000, blended!.ValueCents);
        // The floor is the cheapest of any phase.
        Assert.Equal(140000, blended.MinCents);
        Assert.NotEqual(1000000, blended.ValueCents);
    }

    [Fact]
    public async Task WithNothingListedInAnyPhase_TheBlendCountsThePhasesEqually()
    {
        var service = await ServiceAsync(Feed(
            Listing(KnifeFn, "Phase 1", null, 1000, quantity: 0),
            Listing(KnifeFn, "Phase 2", null, 3000, quantity: 0)));

        var blended = service.Resolve(KnifeFn);

        Assert.Equal(200000, blended!.ValueCents);
        Assert.Null(blended.MinCents);
    }

    [Fact]
    public async Task APhaseWithNoSuggestedPrice_DoesNotDragTheBlendTowardZero()
    {
        var service = await ServiceAsync(Feed(
            Listing(KnifeFn, "Phase 1", 1400, 1500, quantity: 2),
            Listing(KnifeFn, "Sapphire", null, null, quantity: 0)));

        Assert.Equal(150000, service.Resolve(KnifeFn)!.ValueCents);
    }

    [Fact]
    public async Task UnversionedRowsAreUntouched()
    {
        // Everything that is not a Doppler - which is nearly the whole feed - has version null and
        // must resolve exactly as before, with or without a version passed.
        var service = await ServiceAsync(Feed(Listing("AK-47 | Redline (Field-Tested)", null, 30, 32)));

        Assert.Equal(3200, service.Resolve("AK-47 | Redline (Field-Tested)")!.ValueCents);
        Assert.False(service.Resolve("AK-47 | Redline (Field-Tested)")!.Approximate);
        Assert.Equal(3200, service.Resolve("AK-47 | Redline (Field-Tested)", "")!.ValueCents);
        Assert.Equal(3200, service.Resolve("AK-47 | Redline (Field-Tested)", null)!.ValueCents);
    }

    // --- fallbacks, nearest miss first ---------------------------------------------------

    [Fact]
    public async Task APhaseMissingInThisWear_BorrowsTheSamePhaseOneWearOver()
    {
        // No Minimal Wear Ruby is listed. The Factory New Ruby is a far better guide to it than the
        // Minimal Wear blend, which is mostly Phase 1s at a fraction of the price.
        var service = await ServiceAsync(Feed(
            Listing(KnifeFn, "Ruby", 9000, 10000),
            Listing(KnifeMw, "Phase 1", 1300, 1400, quantity: 5)));

        var ruby = service.Resolve(KnifeMw, "Ruby");

        Assert.Equal(1000000, ruby!.ValueCents);
        Assert.Equal(PriceBasis.NearestWearListing, ruby.Basis);
        Assert.True(ruby.Approximate);
    }

    [Fact]
    public async Task APhaseKnownNowhere_FallsBackToTheBlendAndSaysItIsApproximate()
    {
        // The blend on its own is an exact listing figure; borrowed for a phase it does not
        // describe, it is a guess, and the "~" has to say so.
        var service = await ServiceAsync(Feed(
            Listing(KnifeFn, "Phase 1", 1400, 1500, quantity: 4),
            Listing(KnifeFn, "Phase 2", 1900, 2000, quantity: 4)));

        var emerald = service.Resolve(KnifeFn, "Emerald");

        Assert.Equal(175000, emerald!.ValueCents);
        Assert.True(emerald.Approximate);
        Assert.False(service.Resolve(KnifeFn)!.Approximate);
    }

    [Fact]
    public async Task APhaseOfANameWeHaveNeverSeen_IsNull()
    {
        var service = await ServiceAsync(DopplerListings());

        Assert.Null(service.Resolve("★ Bayonet | Doppler (Factory New)", "Ruby"));
        Assert.Null(service.Resolve("", "Ruby"));
        Assert.Null(service.Resolve(null, "Ruby"));
    }

    // --- sales ---------------------------------------------------------------------------

    [Fact]
    public async Task APhaseWithItsOwnSales_IsValuedFromThemAlone()
    {
        var service = await ServiceAsync(DopplerListings(), Feed(
            Sale(KnifeFn, "Phase 1", 1450, 20),
            Sale(KnifeFn, "Ruby", 8200, 4)));

        var ruby = service.Resolve(KnifeFn, "Ruby");
        var phase1 = service.Resolve(KnifeFn, "Phase 1");

        Assert.Equal(820000, ruby!.ValueCents);
        Assert.Equal(PriceBasis.Sale, ruby.Basis);
        Assert.Equal(4, ruby.SaleVolume);
        // One phase's sales are one item's sales: nothing was pooled, so nothing to hedge.
        Assert.False(ruby.Approximate);
        // The listing detail that rides along is this phase's too.
        Assert.Equal(1000000, ruby.SuggestedCents);

        Assert.Equal(145000, phase1!.ValueCents);
        Assert.False(phase1.Approximate);
    }

    [Fact]
    public async Task TheBareNameStillPoolsEveryPhasesSales()
    {
        var service = await ServiceAsync(DopplerListings(), Feed(
            Sale(KnifeFn, "Phase 1", 1450, 20),
            Sale(KnifeFn, "Ruby", 8200, 4)));

        var pooled = service.Resolve(KnifeFn);

        // (1450*20 + 8200*4) / 24 = $2,575 - and flagged, because it is no single phase's price.
        Assert.Equal(257500, pooled!.ValueCents);
        Assert.Equal(24, pooled.SaleVolume);
        Assert.True(pooled.Approximate);
    }

    [Fact]
    public async Task APhaseWithOneSale_IsFlaggedAsThinLikeAnyOtherItem()
    {
        var service = await ServiceAsync("[]", Feed(Sale(KnifeFn, "Sapphire", 6000, 1)));

        var sapphire = service.Resolve(KnifeFn, "Sapphire");

        Assert.Equal(600000, sapphire!.ValueCents);
        Assert.True(sapphire.Approximate);
    }

    // --- persistence ---------------------------------------------------------------------

    [Fact]
    public async Task PhasePricesSurviveARestart()
    {
        // The versioned rows live in the same tables as everything else, so a cold start that has
        // not reached Skinport yet still tells a Ruby from a Phase 1.
        var db = new DatabaseService(_dbPath);
        await db.InitializeDatabaseAsync();
        await ServiceAsync(DopplerListings(), Feed(Sale(KnifeFn, "Phase 2", 1950, 9)), db);

        var handler = new FeedHandler("[]", "[]");
        var restarted = new PriceService(new ClientFactory(handler), db, new CapturingLogger<PriceService>());
        _disposables.Add(handler);
        _disposables.Add(restarted);
        await restarted.LoadPersistedPricesAsync();
        await restarted.LoadPersistedSalePricesAsync();

        Assert.Equal(1000000, restarted.Resolve(KnifeFn, "Ruby")!.ValueCents);
        Assert.Equal(195000, restarted.Resolve(KnifeFn, "Phase 2")!.ValueCents);
        Assert.Equal(PriceBasis.Sale, restarted.Resolve(KnifeFn, "Phase 2")!.Basis);
        Assert.Equal(166000, restarted.Resolve(KnifeFn)!.SuggestedCents);
    }

    [Fact]
    public void AVersionKeyCannotCollideWithAName()
    {
        // The separator is a tab, which no market_hash_name contains.
        var key = PriceService.VersionKey(KnifeFn, "Ruby");

        Assert.NotEqual(KnifeFn, key);
        Assert.StartsWith(KnifeFn, key);
        Assert.Contains('\t', key);
    }
}
