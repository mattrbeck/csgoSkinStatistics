using System.Net;
using System.Net.Http.Headers;
using CSGOSkinAPI.Services;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using Xunit;

namespace csgoSkinStatistics.Tests.Services;

// Steam's profile XML feed answers two questions - "which id is this vanity" for /api/inventory and
// "who is this" for /api/profile - and both used to fetch it on every request with nothing between
// a caller and Steam but the per-client limiter. These tests pin the three things that now stand
// in between: the cache both endpoints share, single-flight for the pair of requests a page load
// fires together, and the process-wide budget that bounds what is left.
//
// The service is built directly over a stubbed handler so each test owns its cache and its budget;
// the endpoint-level behaviour is covered in ProfileEndpointTests.
public sealed class SteamProfileServiceTests : IDisposable
{
    private const ulong SteamId = 76561198000000042UL;
    private const ulong OtherSteamId = 76561198000000043UL;

    private readonly StubHttpMessageHandler _http = new();
    // Sized like production's, so an entry stored without a Size would throw here as it would there.
    private readonly MemoryCache _cache = new(new MemoryCacheOptions { SizeLimit = 8 * 1024 * 1024 });
    private readonly CapturingLogger<SteamProfileService> _logger = new();
    private readonly List<IDisposable> _disposables = [];

    public void Dispose()
    {
        foreach (var d in _disposables) d.Dispose();
        _cache.Dispose();
        _http.Dispose();
    }

    private sealed class ClientFactory(HttpMessageHandler handler) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
    }

    private SteamProfileService Build(Action<SteamEgressOptions>? configure = null)
    {
        // A budget no test will exhaust by accident; the budget tests shrink it.
        var options = new SteamEgressOptions { ProfileBurst = 1000 };
        configure?.Invoke(options);
        var service = new SteamProfileService(new ClientFactory(_http), _cache, Options.Create(options), _logger);
        _disposables.Add(service);
        return service;
    }

    private static string ProfileXml(ulong steamId, string? customUrl = null) => $"""
        <profile>
          <steamID64>{steamId}</steamID64>
          <steamID><![CDATA[Nine Lives]]></steamID>
          {(customUrl == null ? "" : $"<customURL><![CDATA[{customUrl}]]></customURL>")}
        </profile>
        """;

    private const string NoSuchProfileXml =
        "<response><error><![CDATA[The specified profile could not be found.]]></error></response>";

    private static string IdFeed(ulong steamId) => $"/profiles/{steamId}/";
    private static string VanityFeed(string vanity) => $"/id/{vanity}/";

    // --- the cache -----------------------------------------------------------------------

    [Fact]
    public async Task ARepeatLookupIsServedWithoutAskingSteamAgain()
    {
        _http.RespondXml(IdFeed(SteamId), ProfileXml(SteamId));
        var service = Build();

        var first = await service.GetAsync(SteamId, null);
        var second = await service.GetAsync(SteamId, null);

        Assert.Equal(ProfileLookupStatus.Found, first.Status);
        Assert.Equal(SteamId, first.Profile!.SteamId);
        Assert.Equal("Nine Lives", first.Profile.Persona);
        Assert.Same(first, second);
        Assert.Equal(1, _http.RequestsMatching(IdFeed(SteamId)));
    }

    [Fact]
    public async Task AVanityLookupAlsoAnswersTheLaterLookupById()
    {
        // The shared-link case: /api/inventory resolves the vanity, then asks nothing further of
        // this feed - and /api/profile, arriving by id or by vanity, must not fetch it a second time.
        _http.RespondXml(VanityFeed("nine-lives"), ProfileXml(SteamId, "nine-lives"));
        var service = Build();

        var byVanity = await service.GetAsync(null, "nine-lives");
        var byId = await service.GetAsync(SteamId, null);

        Assert.Same(byVanity, byId);
        Assert.Single(_http.Requests);
    }

    [Fact]
    public async Task AnIdLookupAlsoAnswersTheLaterLookupByVanity()
    {
        _http.RespondXml(IdFeed(SteamId), ProfileXml(SteamId, "nine-lives"));
        var service = Build();

        var byId = await service.GetAsync(SteamId, null);
        var byVanity = await service.GetAsync(null, "nine-lives");

        Assert.Same(byId, byVanity);
        Assert.Single(_http.Requests);
    }

    [Fact]
    public async Task VanitiesAreOneEntryWhateverTheirCase()
    {
        // Steam resolves /id/<vanity> without regard to case, so these are one profile.
        _http.RespondXml("/id/", ProfileXml(SteamId, "NineLives"));
        var service = Build();

        var typed = await service.GetAsync(null, "ninelives");
        var shouted = await service.GetAsync(null, "NINELIVES");

        Assert.Same(typed, shouted);
        Assert.Single(_http.Requests);
    }

    [Fact]
    public async Task AVanityNobodyOwns_IsRememberedAsNotFound()
    {
        _http.RespondXml(VanityFeed("no-such-user"), NoSuchProfileXml);
        var service = Build();

        var first = await service.GetAsync(null, "no-such-user");
        var second = await service.GetAsync(null, "no-such-user");

        Assert.Equal(ProfileLookupStatus.NotFound, first.Status);
        Assert.Null(first.Profile);
        Assert.Equal(ProfileLookupStatus.NotFound, second.Status);
        Assert.Single(_http.Requests);
    }

    [Fact]
    public async Task AnUpstreamErrorIsRememberedBriefly_AndCarriesTheStatus()
    {
        // Long enough that a reload storm against a failing feed is one fetch, not hundreds.
        _http.Respond(IdFeed(SteamId), HttpStatusCode.ServiceUnavailable);
        var service = Build();

        var first = await service.GetAsync(SteamId, null);
        var second = await service.GetAsync(SteamId, null);

        Assert.Equal(ProfileLookupStatus.UpstreamError, first.Status);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, first.UpstreamStatus);
        Assert.Equal(ProfileLookupStatus.UpstreamError, second.Status);
        Assert.Single(_http.Requests);
    }

    [Fact]
    public async Task ATransportFailureIsNotRemembered_SoTheNextRequestRetries()
    {
        _http.Throw(IdFeed(SteamId), () => new HttpRequestException("connection reset"));
        var service = Build();

        var failed = await service.GetAsync(SteamId, null);
        _http.RespondXml(IdFeed(SteamId), ProfileXml(SteamId));
        var retried = await service.GetAsync(SteamId, null);

        Assert.Equal(ProfileLookupStatus.Unreachable, failed.Status);
        Assert.Equal(ProfileLookupStatus.Found, retried.Status);
        Assert.Equal(2, _http.RequestsMatching(IdFeed(SteamId)));
    }

    [Fact]
    public async Task ATimeoutIsReportedAsOne_AndIsNotRememberedEither()
    {
        _http.Throw(IdFeed(SteamId), () => new TaskCanceledException("timed out"));
        var service = Build();

        var first = await service.GetAsync(SteamId, null);
        var second = await service.GetAsync(SteamId, null);

        Assert.Equal(ProfileLookupStatus.TimedOut, first.Status);
        Assert.Equal(ProfileLookupStatus.TimedOut, second.Status);
        Assert.Equal(2, _http.Requests.Count);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("x")]          // below the two-character minimum
    [InlineData("not valid!")] // nothing Steam would accept as a vanity
    public async Task AnInputThatNamesNoFeed_IsNotFoundWithoutContactingSteam(string? vanity)
    {
        var service = Build();

        var lookup = await service.GetAsync(null, vanity);

        Assert.Equal(ProfileLookupStatus.NotFound, lookup.Status);
        Assert.Empty(_http.Requests);
    }

    // --- single-flight -------------------------------------------------------------------

    [Fact]
    public async Task ConcurrentLookupsOfOneProfileShareASingleFetch()
    {
        // A page load fires /api/profile and /api/inventory together; both miss the cache at the
        // same instant, and only one of them should reach Steam.
        _http.RespondXml(VanityFeed("nine-lives"), ProfileXml(SteamId, "nine-lives"));
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _http.Hold = () => release.Task;
        var service = Build();

        var lookups = Enumerable.Range(0, 8).Select(_ => service.GetAsync(null, "nine-lives")).ToArray();
        await Task.Delay(50);
        Assert.All(lookups, l => Assert.False(l.IsCompleted));
        release.SetResult();
        var results = await Task.WhenAll(lookups);

        Assert.All(results, r => Assert.Same(results[0], r));
        Assert.Equal(ProfileLookupStatus.Found, results[0].Status);
        Assert.Single(_http.Requests);
    }

    [Fact]
    public async Task AFailedFlightDoesNotPoisonTheNextOne()
    {
        // The in-flight entry is dropped once it settles, so a transient failure is free to retry.
        _http.Throw(IdFeed(SteamId), () => new HttpRequestException("connection reset"));
        var service = Build();
        Assert.Equal(ProfileLookupStatus.Unreachable, (await service.GetAsync(SteamId, null)).Status);

        _http.RespondXml(IdFeed(SteamId), ProfileXml(SteamId));

        Assert.Equal(ProfileLookupStatus.Found, (await service.GetAsync(SteamId, null)).Status);
    }

    // --- the outbound budget -------------------------------------------------------------

    [Fact]
    public async Task OnceTheBudgetIsSpent_FurtherLookupsAreRefusedWithoutAFetch()
    {
        // One token, refilling far too slowly to matter, and almost no patience.
        _http.RespondXml("/profiles/", ProfileXml(SteamId));
        var service = Build(o =>
        {
            o.ProfileBurst = 1;
            o.ProfileRequestsPerSecond = 0.01;
            o.ProfileMaxWaitSeconds = 0.1;
        });

        var first = await service.GetAsync(SteamId, null);
        var second = await service.GetAsync(OtherSteamId, null);

        Assert.Equal(ProfileLookupStatus.Found, first.Status);
        Assert.Equal(ProfileLookupStatus.Busy, second.Status);
        Assert.Equal(0, _http.RequestsMatching(IdFeed(OtherSteamId)));
        // Refusing is worth a warning: it is the signal that the budget is set too tight.
        Assert.Contains(_logger.AtLevel(Microsoft.Extensions.Logging.LogLevel.Warning),
            e => e["MaxWaitSeconds"] is double);
    }

    [Fact]
    public async Task ACachedProfileCostsNothingFromTheBudget()
    {
        // The budget bounds what reaches Steam, not what callers ask: with one token and the
        // answer already cached, any number of repeats are served.
        _http.RespondXml(IdFeed(SteamId), ProfileXml(SteamId));
        var service = Build(o =>
        {
            o.ProfileBurst = 1;
            o.ProfileRequestsPerSecond = 0.01;
            o.ProfileMaxWaitSeconds = 0.1;
        });

        for (var i = 0; i < 20; i++)
        {
            Assert.Equal(ProfileLookupStatus.Found, (await service.GetAsync(SteamId, null)).Status);
        }
        Assert.Single(_http.Requests);
    }

    [Fact]
    public async Task ABusyAnswerIsNotRemembered()
    {
        // Busy describes us at this moment, not the profile; caching it would outlast the cause.
        _http.RespondXml("/profiles/", ProfileXml(SteamId));
        var service = Build(o =>
        {
            o.ProfileBurst = 1;
            o.ProfileRequestsPerSecond = 20; // a token every 50ms
            o.ProfileMaxWaitSeconds = 0.001;
        });
        await service.GetAsync(SteamId, null);
        Assert.Equal(ProfileLookupStatus.Busy, (await service.GetAsync(OtherSteamId, null)).Status);

        await Task.Delay(300);

        Assert.Equal(ProfileLookupStatus.Found, (await service.GetAsync(OtherSteamId, null)).Status);
    }

    // --- 429 -----------------------------------------------------------------------------

    [Fact]
    public async Task A429StopsEveryLookupUntilThePauseRunsOut()
    {
        // Asking again while Steam is still refusing is how a short throttle becomes a long one.
        _http.Respond(IdFeed(SteamId), HttpStatusCode.TooManyRequests);
        _http.RespondXml(IdFeed(OtherSteamId), ProfileXml(OtherSteamId));
        var service = Build();

        var throttled = await service.GetAsync(SteamId, null);
        var other = await service.GetAsync(OtherSteamId, null);

        Assert.Equal(ProfileLookupStatus.UpstreamError, throttled.Status);
        Assert.Equal(HttpStatusCode.TooManyRequests, throttled.UpstreamStatus);
        Assert.Equal(ProfileLookupStatus.Busy, other.Status);
        Assert.Equal(0, _http.RequestsMatching(IdFeed(OtherSteamId)));
        // With no Retry-After to go on, the pause is the configured default.
        Assert.Contains(_logger.AtLevel(Microsoft.Extensions.Logging.LogLevel.Warning),
            e => e["PauseSeconds"] is double seconds && seconds == 60);
    }

    [Fact]
    public async Task APauseHonoursRetryAfter_AndLiftsWhenItExpires()
    {
        _http.Respond(IdFeed(SteamId), () =>
        {
            var response = new HttpResponseMessage(HttpStatusCode.TooManyRequests);
            response.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromMilliseconds(250));
            return response;
        });
        _http.RespondXml(IdFeed(OtherSteamId), ProfileXml(OtherSteamId));
        var service = Build();

        await service.GetAsync(SteamId, null);
        Assert.Equal(ProfileLookupStatus.Busy, (await service.GetAsync(OtherSteamId, null)).Status);

        await Task.Delay(400);

        Assert.Equal(ProfileLookupStatus.Found, (await service.GetAsync(OtherSteamId, null)).Status);
    }

    [Fact]
    public async Task APauseIsCappedByMaxPauseSeconds()
    {
        // Steam's Retry-After is advice we bound: a wild value must not take lookups down for a day.
        _http.Respond(IdFeed(SteamId), () =>
        {
            var response = new HttpResponseMessage(HttpStatusCode.TooManyRequests);
            response.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromHours(24));
            return response;
        });
        _http.RespondXml(IdFeed(OtherSteamId), ProfileXml(OtherSteamId));
        var service = Build(o => o.MaxPauseSeconds = 0.2);

        await service.GetAsync(SteamId, null);
        await Task.Delay(350);

        Assert.Equal(ProfileLookupStatus.Found, (await service.GetAsync(OtherSteamId, null)).Status);
    }

    [Fact]
    public async Task ALaterShorterPauseDoesNotCutShortTheOneInForce()
    {
        static HttpResponseMessage Throttled(TimeSpan retryAfter)
        {
            var response = new HttpResponseMessage(HttpStatusCode.TooManyRequests);
            response.Headers.RetryAfter = new RetryConditionHeaderValue(retryAfter);
            return response;
        }

        // A lookup already in flight when the long pause lands comes back afterwards with a 429 of
        // its own and a far shorter Retry-After. Its answer is parked here until the first is in.
        using var parked = new ManualResetEventSlim();
        _http.Respond(IdFeed(SteamId), () => Throttled(TimeSpan.FromSeconds(30)));
        _http.Respond(IdFeed(OtherSteamId), () =>
        {
            parked.Wait(TimeSpan.FromSeconds(10));
            return Throttled(TimeSpan.FromMilliseconds(1));
        });
        var service = Build();

        var inFlight = Task.Run(() => service.GetAsync(OtherSteamId, null));
        while (_http.RequestsMatching(IdFeed(OtherSteamId)) == 0)
        {
            await Task.Delay(5);
        }
        await service.GetAsync(SteamId, null); // the 30s pause is now in force
        parked.Set();
        await inFlight;                        // asks for 1ms; must be ignored
        await Task.Delay(100);

        Assert.Equal(ProfileLookupStatus.Busy, (await service.GetAsync(76561198000000099UL, null)).Status);
        Assert.Equal(0, _http.RequestsMatching(IdFeed(76561198000000099UL)));
    }

    [Fact]
    public async Task WithPausesDisabled_A429IsJustAnUpstreamError()
    {
        _http.Respond(IdFeed(SteamId), HttpStatusCode.TooManyRequests);
        _http.RespondXml(IdFeed(OtherSteamId), ProfileXml(OtherSteamId));
        var service = Build(o => o.MaxPauseSeconds = 0);

        await service.GetAsync(SteamId, null);

        Assert.Equal(ProfileLookupStatus.Found, (await service.GetAsync(OtherSteamId, null)).Status);
    }
}
