using System.Net;
using System.Text;
using CSGOSkinAPI.Services;
using SteamKit2.GC.CSGO.Internal;
using Xunit;

namespace csgoSkinStatistics.Tests.Controllers;

// What gets counted, and by whose word: what pages say of themselves, what the server saw for
// itself, and which finishes it was asked for. (Lookups: GameCoordinatorEndpointTests.)
public class UsageEndpointTests(ApiFactory factory) : IClassFixture<ApiFactory>, IDisposable
{
    private readonly ApiFactory _factory = factory;
    private static ulong _nextId = 76561198410000001UL;

    public void Dispose() => _factory.ResetPerTestState();

    private async Task<HttpStatusCode> Say(string what, string? site = "same-origin")
    {
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/tally") { Content = new StringContent(what, Encoding.UTF8, "text/plain") };
        if (site != null) request.Headers.Add("Sec-Fetch-Site", site);
        return (await _factory.CreateClient().SendAsync(request)).StatusCode;
    }

    private async Task<HttpStatusCode> Ask(string path, bool page = true)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, path);
        if (page) request.Headers.Add("Sec-Fetch-Site", "same-origin");
        return (await _factory.CreateClient().SendAsync(request)).StatusCode;
    }

    // What was counted while that was done.
    private async Task<Dictionary<string, long>> While(Func<Task> doing)
    {
        var before = await _factory.ReadUsageAsync();
        await doing();
        return (await _factory.ReadUsageAsync()).Where(count => count.Value != before[count.Key])
            .ToDictionary(count => count.Key, count => count.Value - before[count.Key]);
    }

    [Fact]
    public async Task WhatAPageSays_IsCounted_EachThingOnce()
    {
        var counted = await While(async () =>
        {
            Assert.Equal(HttpStatusCode.NoContent, await Say("visit.phone from.reddit visit.phone 3d.failed.gpu"));
            Assert.Equal(HttpStatusCode.NoContent, await Say("visit.phone light.de_nuke use.sort error.post", site: null));
        });
        Assert.Equal(new() { ["visit.phone"] = 2, ["from.reddit"] = 1, ["3d.failed.gpu"] = 1, ["light.de_nuke"] = 1, ["use.sort"] = 1, ["error.post"] = 1 }, counted);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("anything")]
    [InlineData("Visit.Phone")]
    [InlineData("visit.phone\r\nvisit.tablet")]
    [InlineData("page.cache")]            // the server's own to count, not a page's
    [InlineData("profile.private")]
    [InlineData("skin.7_44")]
    public async Task WhatIsNotAPagesToSay_IsRefused_AndNotCounted(string said)
    {
        Assert.Empty(await While(async () => Assert.Equal(HttpStatusCode.BadRequest, await Say(said))));
    }

    [Fact]
    public async Task WhatIsKnownAmongWhatIsNot_StillCounts()
    {
        // A page from before or after this server may know a name this one does not.
        var counted = await While(async () => Assert.Equal(HttpStatusCode.BadRequest, await Say("visit.tablet something.new use.prices")));
        Assert.Equal(new() { ["visit.tablet"] = 1, ["use.prices"] = 1 }, counted);
    }

    [Fact]
    public async Task OnlySoMuchIsRead()
    {
        var counted = await While(() => Say("visit.computer " + new string('x', 5000) + " visit.phone"));
        Assert.Equal(new() { ["visit.computer"] = 1 }, counted);
    }

    [Theory]
    [InlineData("cross-site")]
    [InlineData("same-site")]
    [InlineData("none")]
    public async Task AnotherSitesPage_HasNothingToSay(string site)
    {
        Assert.Empty(await While(async () => Assert.Equal(HttpStatusCode.Forbidden, await Say("visit.phone", site))));
    }

    [Fact]
    public async Task AnInventory_IsCounted_ByWhatCameOfIt()
    {
        string Stub(HttpStatusCode status, string body = "null")
        {
            var id = _nextId++;
            _factory.Http.Respond(EgressFixtures.InventoryUrl(id), status, body);
            return $"/api/inventory?steamid={id}";
        }
        var open = Stub(HttpStatusCode.OK, EgressFixtures.OneItemInventory());
        var shut = Stub(HttpStatusCode.Forbidden);
        var bare = Stub(HttpStatusCode.OK, """{"success":1,"total_inventory_count":0}""");
        var broken = Stub(HttpStatusCode.InternalServerError);
        var refused = Stub(HttpStatusCode.TooManyRequests);

        var counted = await While(async () =>
        {
            Assert.Equal(HttpStatusCode.OK, await Ask(open));
            Assert.Equal(HttpStatusCode.OK, await Ask(open));          // from memory, which is opened all the same
            Assert.Equal(HttpStatusCode.Forbidden, await Ask(shut));
            Assert.Equal(HttpStatusCode.NotFound, await Ask(bare));
            Assert.Equal(HttpStatusCode.ServiceUnavailable, await Ask(broken));
            Assert.Equal(HttpStatusCode.ServiceUnavailable, await Ask(refused));
            Assert.Equal(HttpStatusCode.BadRequest, await Ask("/api/inventory?steamid=%20"));
            await Ask(open, page: false);                              // the API's are not the page's
        });
        Assert.Equal(new() { ["profile.opened"] = 2, ["profile.private"] = 1, ["profile.empty"] = 1, ["profile.failed"] = 1,
            ["profile.refused"] = 1, ["profile.unreadable"] = 1 }, counted);
    }

    [Fact]
    public async Task AnOlderCopy_AndANameNobodyHas_AreCountedAsThat()
    {
        var id = _nextId++;
        await _factory.Database.SaveInventorySnapshotAsync(id, """{"success":1,"csgo_items":[]}"""u8.ToArray(), 7, 100);
        _factory.Http.Respond(EgressFixtures.InventoryUrl(id), HttpStatusCode.TooManyRequests, "null");
        _factory.Http.Respond("/id/nobody-has-this", HttpStatusCode.OK, "<response><error>The specified profile could not be found.</error></response>");

        var counted = await While(async () =>
        {
            Assert.Equal(HttpStatusCode.OK, await Ask($"/api/inventory?steamid={id}"));
            Assert.Equal(HttpStatusCode.NotFound, await Ask("/api/inventory?steamid=nobody-has-this"));
        });
        Assert.Equal(new() { ["profile.older_copy"] = 1, ["profile.not_found"] = 1 }, counted);
    }

    [Fact]
    public async Task Finishes_AreNamed_OnceLookedUpOftenEnough()
    {
        // The one finish the test catalog has a picture of, and one it has never heard of.
        static string Link(uint defindex, uint paintindex, ulong id) => "/api?url=" + Uri.EscapeDataString(InspectCert.Link(
            new CEconItemPreviewDataBlock { itemid = id, defindex = defindex, paintindex = paintindex, paintwear = 1045220557 }));
        async Task<string> Finishes()
        {
            var page = await new StreamReader((await _factory.PrivatelyAsync()).Response.Body).ReadToEndAsync();
            return page[page.IndexOf(ServerStatus.SkinsHeading, StringComparison.Ordinal)..];
        }

        for (var i = 1; i < UsageCounts.FewestShown; i++) await Ask(Link(61, 313, (ulong)i));
        for (var i = 0; i < 3; i++) await Ask(Link(61, 313, 50), page: false);                    // the API's are not counted
        for (var i = 0; i < UsageCounts.FewestShown; i++) await Ask(Link(61, 9999, 60));
        Assert.DoesNotContain("USP-S", await Finishes());

        await Ask(Link(61, 313, 70));
        var shown = await Finishes();
        Assert.Matches($@"(?m)^USP-S \| Orion +{UsageCounts.FewestShown} +{UsageCounts.FewestShown} ", shown);
        Assert.DoesNotContain("9999", shown);
    }
}
