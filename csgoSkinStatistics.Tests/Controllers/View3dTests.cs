using System.Net;
using System.Text.RegularExpressions;
using CSGOSkinAPI.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace csgoSkinStatistics.Tests.Controllers;

// What the server does for the 3D view: it counts what a page says of it, and it says which of the view's files may be kept for good.
public class View3dTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private readonly ApiFactory _factory = factory;

    [Theory]
    [InlineData("/api/3d/drawn", "3d.drawn")]
    [InlineData("/api/3d/light", "3d.light")]
    [InlineData("/api/3d/hand", "3d.hand")]
    [InlineData("/api/3d/failed?why=browser", "3d.failed.browser")]
    [InlineData("/api/3d/failed?why=gpu", "3d.failed.gpu")]
    [InlineData("/api/3d/failed?why=worker", "3d.failed.worker")]
    [InlineData("/api/3d/failed?why=lost", "3d.failed.lost")]
    [InlineData("/api/3d/failed?why=files", "3d.failed.files")]
    [InlineData("/api/3d/failed?why=draw", "3d.failed.draw")]
    public async Task WhatAPageSays_IsCounted_AndNothingElseIs(string path, string name)
    {
        var client = _factory.CreateClient();
        var before = await _factory.ReadUsageAsync();

        for (var i = 0; i < 2; i++) Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsync(path, null)).StatusCode);

        before[name] += 2;
        Assert.Equal(before, await _factory.ReadUsageAsync());
    }

    [Theory]
    [InlineData("/api/3d/failed", HttpStatusCode.BadRequest)]
    [InlineData("/api/3d/failed?why=", HttpStatusCode.BadRequest)]
    [InlineData("/api/3d/failed?why=GPU", HttpStatusCode.BadRequest)]
    [InlineData("/api/3d/failed?why=%0d%0aanything", HttpStatusCode.BadRequest)]
    [InlineData("/api/3d/anything", HttpStatusCode.NotFound)]
    public async Task WhatIsNotOurs_IsRefused(string path, HttpStatusCode answer)
    {
        var client = _factory.CreateClient();
        var before = await _factory.ReadUsageAsync();

        Assert.Equal(answer, (await client.PostAsync(path, null)).StatusCode);

        Assert.Equal(before, await _factory.ReadUsageAsync());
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
