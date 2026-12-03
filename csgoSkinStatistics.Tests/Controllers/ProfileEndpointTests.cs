using System.Net;
using System.Text.Json;
using Xunit;

namespace csgoSkinStatistics.Tests.Controllers;

// End-to-end coverage of GET /api/profile, which the browser calls alongside /api/inventory so item
// rendering never waits on Steam's profile feed. The feed itself is stubbed.
public class ProfileEndpointTests(ApiFactory factory) : IClassFixture<ApiFactory>, IDisposable
{
    private readonly ApiFactory _factory = factory;

    public void Dispose() => _factory.ResetPerTestState();

    private static int _nextId;
    private static ulong NextSteamId() => 76561198100000000UL + (ulong)Interlocked.Increment(ref _nextId);

    private static async Task<JsonElement> ReadJson(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.Clone();
    }

    private static string ProfileXml(ulong steamId, string? customUrl) => $"""
        <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
        <profile>
          <steamID64>{steamId}</steamID64>
          <steamID><![CDATA[Nine Lives]]></steamID>
          {(customUrl == null ? "" : $"<customURL><![CDATA[{customUrl}]]></customURL>")}
          <avatarFull><![CDATA[https://avatars.steamstatic.com/full.jpg]]></avatarFull>
          <memberSince>July 12, 2015</memberSince>
          <tradeBanState>Probation</tradeBanState>
          <isLimitedAccount>1</isLimitedAccount>
        </profile>
        """;

    [Fact]
    public async Task VanityInput_ReadsTheIdProfileFeedAndPrefersTheVanityForTheHash()
    {
        // /id/<vanity>/?xml=1 carries the SteamId64 *and* the profile info, so one request answers
        // both - no separate resolve call.
        var steamId = NextSteamId();
        const string vanity = "nine-lives";
        _factory.Http.RespondXml($"/id/{vanity}/", ProfileXml(steamId, vanity));

        var response = await _factory.CreateClient().GetAsync($"/api/profile?steamid={vanity}");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var json = await ReadJson(response);
        Assert.Equal(1, json.GetProperty("success").GetInt32());
        Assert.Equal(steamId.ToString(), json.GetProperty("steamid").GetString());
        Assert.Equal("Nine Lives", json.GetProperty("persona_name").GetString());
        Assert.Equal("https://avatars.steamstatic.com/full.jpg", json.GetProperty("avatar").GetString());
        Assert.Equal("Probation", json.GetProperty("trade_ban_state").GetString());
        Assert.True(json.GetProperty("limited_account").GetBoolean());
        // Only the year is surfaced from the human-readable memberSince date.
        Assert.Equal(2015, json.GetProperty("since_year").GetInt32());
        // The hash drives the location bar, so a profile with a vanity round-trips as the vanity.
        Assert.Equal(vanity, json.GetProperty("hash").GetString());
        Assert.Equal($"https://steamcommunity.com/id/{vanity}", json.GetProperty("profile_url").GetString());
        Assert.Contains($"https://steamcommunity.com/id/{vanity}/?xml=1", _factory.Http.Requests);
    }

    [Fact]
    public async Task Id64Input_ReadsTheProfilesFeedAndFallsBackToTheIdWhenThereIsNoVanity()
    {
        var steamId = NextSteamId();
        _factory.Http.RespondXml($"/profiles/{steamId}/", ProfileXml(steamId, customUrl: null));

        var json = await ReadJson(await _factory.CreateClient().GetAsync($"/api/profile?steamid={steamId}"));

        Assert.Equal(steamId.ToString(), json.GetProperty("steamid").GetString());
        // Steam omits customURL for profiles that never set one; both the hash and the link have to
        // fall back to the /profiles/<id64> form rather than emitting an empty vanity.
        Assert.Equal(steamId.ToString(), json.GetProperty("hash").GetString());
        Assert.Equal($"https://steamcommunity.com/profiles/{steamId}", json.GetProperty("profile_url").GetString());
        Assert.Contains($"https://steamcommunity.com/profiles/{steamId}/?xml=1", _factory.Http.Requests);
    }

    [Fact]
    public async Task ProfileUrlInput_IsAcceptedAsWellAsABareId()
    {
        // The search box takes whatever the user pastes, including a full profile URL.
        var steamId = NextSteamId();
        _factory.Http.RespondXml($"/profiles/{steamId}/", ProfileXml(steamId, customUrl: null));

        var input = Uri.EscapeDataString($"https://steamcommunity.com/profiles/{steamId}");
        var json = await ReadJson(await _factory.CreateClient().GetAsync($"/api/profile?steamid={input}"));

        Assert.Equal(steamId.ToString(), json.GetProperty("steamid").GetString());
    }

    [Fact]
    public async Task ProfileWithoutAMemberSinceElement_ReportsNoYearRatherThanGuessing()
    {
        var steamId = NextSteamId();
        _factory.Http.RespondXml($"/profiles/{steamId}/",
            $"<profile><steamID64>{steamId}</steamID64><steamID><![CDATA[No Date]]></steamID></profile>");

        var json = await ReadJson(await _factory.CreateClient().GetAsync($"/api/profile?steamid={steamId}"));

        Assert.Equal(JsonValueKind.Null, json.GetProperty("since_year").ValueKind);
        Assert.Equal(JsonValueKind.Null, json.GetProperty("trade_ban_state").ValueKind);
        Assert.False(json.GetProperty("limited_account").GetBoolean());
    }

    [Theory]
    [InlineData("garbage!!")]
    [InlineData("12345")]
    public async Task UnresolvableInput_Is400WithoutContactingSteam(string steamid)
    {
        var client = _factory.CreateClient();
        var before = _factory.Http.RequestsMatching("steamcommunity.com");

        var response = await client.GetAsync($"/api/profile?steamid={Uri.EscapeDataString(steamid)}");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("Unable to determine profile for the given Steam ID",
            (await ReadJson(response)).GetProperty("error").GetString());
        // An input we can't classify never reaches Steam - that check is also what keeps an
        // attacker-supplied string out of the fetch URL.
        Assert.Equal(before, _factory.Http.RequestsMatching("steamcommunity.com"));
    }

    [Theory]
    [InlineData("/api/profile")]                 // no parameter at all
    [InlineData("/api/profile?steamid=")]        // present but empty
    [InlineData("/api/profile?steamid=%20")]     // a single space
    [InlineData("/api/profile?steamid=%20%20%20")] // whitespace only
    [InlineData("/api/profile?steamid=%09")]     // a tab
    public async Task MissingOrBlankSteamId_Is400InTheSameErrorShapeAsEveryOtherFailure(string path)
    {
        // Same as /api/inventory: the parameter is nullable so the action's own guard answers, in
        // the API's one error shape, instead of MVC's implicit-required ProblemDetails.
        var before = _factory.Http.RequestsMatching("steamcommunity.com");

        var response = await _factory.CreateClient().GetAsync(path);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        var json = await ReadJson(response);
        Assert.Equal("Steam ID is required", json.GetProperty("error").GetString());
        Assert.False(json.TryGetProperty("errors", out _));
        Assert.False(json.TryGetProperty("title", out _));
        // A blank value must not become a steamcommunity.com fetch - which is what IsNullOrEmpty
        // would have allowed for the whitespace cases.
        Assert.Equal(before, _factory.Http.RequestsMatching("steamcommunity.com"));
    }

    [Fact]
    public async Task UpstreamFailure_Is503CarryingTheStatus()
    {
        var steamId = NextSteamId();
        _factory.Http.Respond($"/profiles/{steamId}/", HttpStatusCode.ServiceUnavailable, "");

        var response = await _factory.CreateClient().GetAsync($"/api/profile?steamid={steamId}");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("Failed to fetch profile: ServiceUnavailable",
            (await ReadJson(response)).GetProperty("error").GetString());
    }

    [Fact]
    public async Task FeedWithoutASteamId64_Is404()
    {
        // Steam answers 200 with an error document for a vanity nobody owns.
        const string vanity = "no-such-user";
        _factory.Http.RespondXml($"/id/{vanity}/",
            "<response><error><![CDATA[The specified profile could not be found.]]></error></response>");

        var response = await _factory.CreateClient().GetAsync($"/api/profile?steamid={vanity}");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("Unable to resolve Steam profile",
            (await ReadJson(response)).GetProperty("error").GetString());
    }

    // --- the shared lookup -------------------------------------------------------------

    [Fact]
    public async Task ARepeatRequest_IsAnsweredWithoutAskingSteamAgain()
    {
        // Every /api/profile used to be an outbound fetch, with only the per-client limiter - 20 a
        // second from one address - between a caller and Steam.
        var steamId = NextSteamId();
        _factory.Http.RespondXml($"/profiles/{steamId}/", ProfileXml(steamId, customUrl: null));
        var client = _factory.CreateClient();

        var first = await client.GetStringAsync($"/api/profile?steamid={steamId}");
        var second = await client.GetStringAsync($"/api/profile?steamid={steamId}");

        Assert.Equal(first, second);
        Assert.Equal(1, _factory.Http.RequestsMatching($"/profiles/{steamId}/"));
    }

    [Fact]
    public async Task AVanityLink_CostsOneFeedReadAcrossInventoryAndProfile()
    {
        // The shape of every shared link: ?q=<vanity> makes the page ask /api/inventory (which has
        // to resolve the vanity) and /api/profile (which wants the same document) at once. That
        // was two reads of one feed per page load, even with the inventory itself cached.
        var steamId = NextSteamId();
        const string vanity = "shared-link";
        _factory.Http.RespondXml($"/id/{vanity}/", ProfileXml(steamId, vanity));
        _factory.Http.Respond($"steamcommunity.com/inventory/{steamId}/730/2", HttpStatusCode.OK,
            EgressFixtures.OneItemInventory());
        var client = _factory.CreateClient();

        var responses = await Task.WhenAll(
            client.GetAsync($"/api/inventory?steamid={vanity}"),
            client.GetAsync($"/api/profile?steamid={vanity}"));
        // And the id form the page canonicalises from afterwards is the same cached document.
        var byId = await client.GetAsync($"/api/profile?steamid={steamId}");

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        Assert.Equal(HttpStatusCode.OK, byId.StatusCode);
        Assert.Equal(1, _factory.Http.RequestsMatching($"/id/{vanity}/"));
        Assert.Equal(0, _factory.Http.RequestsMatching($"/profiles/{steamId}/"));
    }

    [Fact]
    public async Task AVanityNobodyOwns_IsOnlyLookedUpOnce()
    {
        const string vanity = "nobody-home";
        _factory.Http.RespondXml($"/id/{vanity}/",
            "<response><error><![CDATA[The specified profile could not be found.]]></error></response>");
        var client = _factory.CreateClient();

        var profile = await client.GetAsync($"/api/profile?steamid={vanity}");
        var inventory = await client.GetAsync($"/api/inventory?steamid={vanity}");

        Assert.Equal(HttpStatusCode.NotFound, profile.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, inventory.StatusCode);
        Assert.Equal(1, _factory.Http.RequestsMatching($"/id/{vanity}/"));
    }
}

// What a viewer gets once the outbound budget for profile lookups is spent. Its own class, because
// the budget belongs to the host and one factory serves a class: a host built with a single token
// would starve every other test above.
public sealed class ProfileBudgetEndpointTests : IDisposable
{
    private readonly ApiFactory _factory = new()
    {
        Settings =
        {
            ["SteamEgress:ProfileBurst"] = "1",
            ["SteamEgress:ProfileRequestsPerSecond"] = "0.01",
            ["SteamEgress:ProfileMaxWaitSeconds"] = "0.05",
        },
    };

    public void Dispose() => _factory.Dispose();

    [Fact]
    public async Task OnceTheBudgetIsSpent_BothEndpointsSayTryAgainRatherThanBlamingTheInput()
    {
        const string spent = "spends-the-token";
        _factory.Http.RespondXml($"/id/{spent}/", $"<profile><steamID64>76561198100900001</steamID64></profile>");
        _factory.Http.RespondXml("/id/second-name/", "<profile><steamID64>76561198100900002</steamID64></profile>");
        var client = _factory.CreateClient();
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/profile?steamid={spent}")).StatusCode);

        var profile = await client.GetAsync("/api/profile?steamid=second-name");
        var inventory = await client.GetAsync("/api/inventory?steamid=second-name");

        // 503, not the 400 "unable to resolve": the name may be perfectly good, we just did not ask.
        foreach (var response in new[] { profile, inventory })
        {
            Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
            using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            Assert.Equal("Steam lookups are busy right now. Please try again in a few seconds.",
                body.RootElement.GetProperty("error").GetString());
        }
        Assert.Equal(0, _factory.Http.RequestsMatching("/id/second-name/"));
        // The profile already looked up is still served: the budget bounds fetches, not answers.
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/profile?steamid={spent}")).StatusCode);
    }
}
