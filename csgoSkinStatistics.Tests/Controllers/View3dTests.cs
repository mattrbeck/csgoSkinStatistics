using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using CSGOSkinAPI.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace csgoSkinStatistics.Tests.Controllers;

// What the server does for the 3D view: it counts the pages that drew an item and those that could
// not, and it says which of the view's files may be kept for good.
public class View3dTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private readonly ApiFactory _factory = factory;

    private static async Task<(long Drawn, Dictionary<string, long> Failed)> Counts(HttpClient client)
    {
        // /health answers 503 without a Game Coordinator session; its body is the same either way.
        using var document = JsonDocument.Parse(await (await client.GetAsync("/health")).Content.ReadAsStringAsync());
        var view3d = document.RootElement.GetProperty("view3d");
        return (view3d.GetProperty("drawn").GetInt64(), view3d.GetProperty("failed").EnumerateObject()
            .ToDictionary(entry => entry.Name, entry => entry.Value.GetInt64()));
    }

    [Fact]
    public async Task Failure_IsCountedByReason_AndShownInHealth()
    {
        var client = _factory.CreateClient();
        var (drawn, before) = await Counts(client);
        Assert.Equal(["draw", "files", "gpu", "lost", "worker"], before.Keys.Order());

        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsync("/api/3d/failed?why=gpu", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsync("/api/3d/failed?why=gpu", null)).StatusCode);

        var (drawnAfter, after) = await Counts(client);
        Assert.Equal(before["gpu"] + 2, after["gpu"]);
        Assert.Equal(before["draw"], after["draw"]);
        Assert.Equal(drawn, drawnAfter);
    }

    [Fact]
    public async Task AnItemDrawn_IsCounted_AndIsNoFailure()
    {
        var client = _factory.CreateClient();
        var (drawn, failed) = await Counts(client);

        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsync("/api/3d/drawn", null)).StatusCode);

        var (drawnAfter, failedAfter) = await Counts(client);
        Assert.Equal(drawn + 1, drawnAfter);
        Assert.Equal(failed, failedAfter);
    }

    [Theory]
    [InlineData("/api/3d/failed")]
    [InlineData("/api/3d/failed?why=")]
    [InlineData("/api/3d/failed?why=GPU")]
    [InlineData("/api/3d/failed?why=%0d%0aanything")]
    public async Task Failure_ForAReasonThatIsNotOurs_IsRefused(string path)
    {
        var client = _factory.CreateClient();
        var response = await client.PostAsync(path, null);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(5, (await Counts(client)).Failed.Count);
    }

    [Theory]
    [InlineData("/r/1/w/7.hd.3fa9c1d0b2e4.bin", true)]
    [InlineData("/r/1/s/t/stk.0123456789abcd.c.3fa9c1d0b2e4.webp", true)]
    [InlineData("/r/1/i/7_44.json", false)]     // which files an item has: asked after every time
    [InlineData("/r/1/s/55.json", false)]
    [InlineData("/r/1/scene.bin", false)]       // named by a ?v= in the page, like a script
    [InlineData("/inventory.3fa9c1d0b2e4.js", false)]
    public void OnlyAFileWithItsHashInItsName_IsKeptForGood(string path, bool kept)
    {
        var manifest = _factory.Services.GetRequiredService<StaticAssetManifest>();
        Assert.Equal(kept ? StaticAssetManifest.ImmutableCacheControl : StaticAssetManifest.RevalidateCacheControl,
            manifest.CacheControlFor(new PathString(path), null));
    }

    // The page's link to the files, and what it may fetch from, with them kept at this address.
    private static async Task<(string Link, string Policy)> PageWith(string scene)
    {
        using var factory = new ApiFactory();
        factory.Settings["View3d:Scene"] = scene;
        var response = await factory.CreateClient().GetAsync("/");
        var html = await response.Content.ReadAsStringAsync();
        return (Regex.Match(html, "id=\"skin3d-scene\" href=\"([^\"]*)\"").Groups[1].Value,
            Regex.Match(response.Headers.GetValues("Content-Security-Policy").Single(), "img-src [^;]*; connect-src [^;]*").Value);
    }

    [Fact]
    public async Task FilesKeptOnAnotherHost_AreNamedInThePage_AndMayBeFetched()
    {
        var (link, policy) = await PageWith("https://files.example/skins/1/scene.bin?v=0123456789ab");
        Assert.Equal("https://files.example/skins/1/scene.bin?v=0123456789ab", link);
        Assert.Equal("img-src 'self' data: https://*.steamstatic.com https://files.example; connect-src 'self' https://files.example", policy);
    }

    [Fact]
    public async Task FilesInAFormThisPageDoesNotRead_AreNotAskedFor()
    {
        // No ?v= is how post.js knows there is nothing to draw from.
        var (link, _) = await PageWith("https://files.example/99/scene.bin?v=0123456789ab");
        Assert.Equal("r/1/scene.bin", link);
    }

    [Fact]
    public async Task FilesKeptHere_NeedNoOtherHost()
    {
        var (link, policy) = await PageWith("");
        Assert.StartsWith("r/1/scene.bin", link);
        Assert.Equal("img-src 'self' data: https://*.steamstatic.com; connect-src 'self'", policy);
    }

    [Theory]
    [InlineData("files.example/1/scene.bin?v=0123456789ab")]
    [InlineData("http://files.example/1/scene.bin?v=0123456789ab")]
    [InlineData("https://files.example/1/")]
    [InlineData("https://files.example/1/scene.bin")]
    public void AnAddressThatCannotBeRight_StopsTheStart(string scene)
    {
        using var factory = new ApiFactory();
        factory.Settings["View3d:Scene"] = scene;
        Assert.ThrowsAny<Exception>(() => factory.CreateClient());
    }
}
