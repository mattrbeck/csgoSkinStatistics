using System.Net;
using CSGOSkinAPI.Services;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace csgoSkinStatistics.Tests.Services;

// Fixture mode's stand-in for Steam and Skinport, over a directory the test owns. What matters is
// that each answer has the shape the real service gives - including for what is not there - since
// the code above it is the production code and reads the status as well as the body.
public sealed class FixtureHttpHandlerTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("fixture-handler-").FullName;
    private readonly HttpMessageInvoker _client;

    public FixtureHttpHandlerTests()
    {
        Directory.CreateDirectory(Path.Combine(_root, "inventory"));
        Directory.CreateDirectory(Path.Combine(_root, "profiles"));
        _client = new HttpMessageInvoker(new FixtureHttpHandler(_root, NullLogger<FixtureHttpHandler>.Instance));
    }

    public void Dispose()
    {
        _client.Dispose();
        Directory.Delete(_root, recursive: true);
    }

    private void Write(string relativePath, string content) =>
        File.WriteAllText(Path.Combine(_root, relativePath), content);

    private async Task<(HttpStatusCode Status, string Body, string? ContentType)> Get(string url)
    {
        using var response = await _client.SendAsync(new HttpRequestMessage(HttpMethod.Get, url), CancellationToken.None);
        return (response.StatusCode, await response.Content.ReadAsStringAsync(),
            response.Content.Headers.ContentType?.MediaType);
    }

    [Fact]
    public async Task Inventory_IsTheFileNamedForItsOwner()
    {
        Write("inventory/76561198000000001.json", """{"assets":[],"total_inventory_count":0}""");

        var (status, body, contentType) = await Get(
            "https://steamcommunity.com/inventory/76561198000000001/730/2?l=english&count=2000");

        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal("application/json", contentType);
        Assert.Contains("total_inventory_count", body);
    }

    [Fact]
    public async Task Inventory_WithNoFile_IsThe403SteamGivesForAPrivateOne()
    {
        var (status, body, _) = await Get("https://steamcommunity.com/inventory/76561198000000002/730/2");

        Assert.Equal(HttpStatusCode.Forbidden, status);
        Assert.Equal("null", body);
    }

    [Theory]
    [InlineData("https://steamcommunity.com/profiles/76561198000000001/?xml=1", "76561198000000001")]
    [InlineData("https://steamcommunity.com/id/somebody/?xml=1", "somebody")]
    public async Task Profile_IsFoundByIdOrByVanity(string url, string name)
    {
        Write($"profiles/{name}.xml", $"<profile><steamID64>{name}</steamID64></profile>");

        var (status, body, contentType) = await Get(url);

        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal("text/xml", contentType);
        Assert.Contains(name, body);
    }

    [Fact]
    public async Task Profile_WithNoFile_IsSteamsOwnNotFoundDocument()
    {
        // Steam answers 200 for a profile that does not exist, and says so in the body.
        var (status, body, _) = await Get("https://steamcommunity.com/id/nobody/?xml=1");

        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Contains("The specified profile could not be found.", body);
    }

    [Theory]
    [InlineData("https://api.skinport.com/v1/items?app_id=730&currency=USD", "skinport-items.json")]
    [InlineData("https://api.skinport.com/v1/sales/history?app_id=730", "skinport-sales.json")]
    public async Task PriceFeeds_AreTheirFiles_AndEmptyWithoutThem(string url, string file)
    {
        Assert.Equal((HttpStatusCode.OK, "[]", "application/json"), await Get(url));

        Write(file, """[{"market_hash_name":"Chroma 3 Case"}]""");

        var (status, body, _) = await Get(url);
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Contains("Chroma 3 Case", body);
    }

    [Theory]
    // A name is looked for on disk only if it could be an id or a vanity: nothing with a dot or a
    // separator in it reaches the file system, whatever file happens to exist.
    [InlineData("https://steamcommunity.com/id/..%2Fsecret/?xml=1")]
    [InlineData("https://steamcommunity.com/id/secret.xml/?xml=1")]
    public async Task Profile_NameThatIsNotANameIsNeverLookedUp(string url)
    {
        Write("secret.xml", "<profile>not a fixture</profile>");
        Write("profiles/secret.xml.xml", "<profile>not a fixture</profile>");

        var (_, body, _) = await Get(url);

        Assert.DoesNotContain("not a fixture", body);
    }

    [Theory]
    [InlineData("https://steamcommunity.com/market/priceoverview/?appid=730")]
    [InlineData("https://api.skinport.com/v1/account")]
    [InlineData("https://example.com/inventory/76561198000000001/730/2")]
    public async Task AnythingElse_Is404_RatherThanAnAnswerMadeUp(string url)
    {
        Write("inventory/76561198000000001.json", "{}");

        var (status, _, _) = await Get(url);

        Assert.Equal(HttpStatusCode.NotFound, status);
    }

    [Fact]
    public async Task CancelledRequest_IsCancelled()
    {
        using var cancelled = new CancellationTokenSource();
        cancelled.Cancel();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => _client.SendAsync(
            new HttpRequestMessage(HttpMethod.Get, "https://api.skinport.com/v1/items"), cancelled.Token));
    }
}
