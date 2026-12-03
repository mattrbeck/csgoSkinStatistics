using System.Net;
using System.Text.Json;
using CSGOSkinAPI.Models;
using CSGOSkinAPI.Services;
using Xunit;

namespace csgoSkinStatistics.Tests.Controllers;

// How the Game Coordinator's state, and a caller's leaving, show at the HTTP surface: /health, the
// Game Coordinator leg of /api, and the two waits in /api/inventory.
public class GameCoordinatorEndpointTests(ApiFactory factory) : IClassFixture<ApiFactory>, IDisposable
{
    private readonly ApiFactory _factory = factory;
    private static readonly TimeSpan Soon = TimeSpan.FromSeconds(10);

    public void Dispose() => _factory.ResetPerTestState();

    private const ulong Owner = 76561198300000001UL;

    private static async Task<JsonElement> ReadJson(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.Clone();
    }

    // --- /health -------------------------------------------------------------------------

    [Fact]
    public async Task Health_IsDegraded_WhenAccountsAreLoggedOnButNoneHoldsAGameCoordinatorSession()
    {
        // The state the site is in every Tuesday while the GC restarts: Steam says the bots are
        // online, and not one lookup can be answered. This used to read as healthy.
        _factory.Steam.Status = (Total: 2, Online: 2, Ready: 0);

        var response = await _factory.CreateClient().GetAsync("/health");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        var body = await ReadJson(response);
        Assert.Equal("degraded", body.GetProperty("status").GetString());
        var gc = body.GetProperty("game_coordinator");
        Assert.False(gc.GetProperty("ok").GetBoolean());
        Assert.Equal(2, gc.GetProperty("accounts").GetInt32());
        Assert.Equal(2, gc.GetProperty("online").GetInt32());
        Assert.Equal(0, gc.GetProperty("ready").GetInt32());
    }

    [Fact]
    public async Task Health_IsOk_WhileAtLeastOneAccountHoldsASession()
    {
        _factory.Steam.Status = (Total: 2, Online: 2, Ready: 1);

        var response = await _factory.CreateClient().GetAsync("/health");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var gc = (await ReadJson(response)).GetProperty("game_coordinator");
        Assert.True(gc.GetProperty("ok").GetBoolean());
        Assert.Equal(1, gc.GetProperty("ready").GetInt32());
    }

    // --- /api ----------------------------------------------------------------------------

    [Fact]
    public async Task Lookup_Is503_WhenTheGameCoordinatorQueuesAreFull()
    {
        _factory.Steam.RespondAsync = (_, _) => throw new GameCoordinatorBusyException();

        var response = await _factory.CreateClient().GetAsync($"/api?s={Owner}&a=7101&d=1");

        // "Try again", not the 404 that means the item does not exist.
        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Contains("busy", (await ReadJson(response)).GetProperty("error").GetString());
        Assert.Null(await _factory.Database.GetItemAsync(7101));
    }

    [Fact]
    public async Task Lookup_ThatTheCallerAbandons_TellsTheGameCoordinatorLegToStop()
    {
        var waiting = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var stopped = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _factory.Steam.RespondAsync = async (_, cancellation) =>
        {
            waiting.TrySetResult();
            try
            {
                await Task.Delay(Timeout.Infinite, cancellation);
            }
            catch (OperationCanceledException)
            {
                stopped.TrySetResult();
                throw;
            }
            return null;
        };
        using var caller = new CancellationTokenSource();

        var request = _factory.CreateClient().GetAsync($"/api?s={Owner}&a=7102&d=1", caller.Token);
        await waiting.Task.WaitAsync(Soon);
        caller.Cancel(); // the page was closed, or its analysis cancelled

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => request);
        // Before this, the lookup kept its place in the one-a-second line and was sent for nobody.
        await stopped.Task.WaitAsync(Soon);
        Assert.Null(await _factory.Database.GetItemAsync(7102));
    }

    // --- /api/inventory ------------------------------------------------------------------

    [Fact]
    public async Task InventoryViewer_WhoLeavesWhileWaitingOnAnothersFetch_CostsNothingAndBreaksNothing()
    {
        var steamId = EgressFixtures.NextSteamId();
        var url = EgressFixtures.InventoryUrl(steamId);
        var fetching = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _factory.Http.Respond(url, HttpStatusCode.OK, EgressFixtures.OneItemInventory());
        _factory.Http.Hold = async () =>
        {
            fetching.TrySetResult();
            await release.Task.WaitAsync(TimeSpan.FromSeconds(20));
        };
        var client = _factory.CreateClient();
        using var impatient = new CancellationTokenSource();

        var first = client.GetAsync($"/api/inventory?steamid={steamId}");
        Task<HttpResponseMessage>? second = null;
        try
        {
            await fetching.Task.WaitAsync(Soon);
            // Parked on the single-flight gate behind the first viewer's fetch...
            second = client.GetAsync($"/api/inventory?steamid={steamId}", impatient.Token);
            await Task.Delay(200);
            // ...and gone before it finishes.
            impatient.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => second);
        }
        finally
        {
            release.TrySetResult();
            _factory.Http.Hold = null;
        }

        // The first viewer's fetch was never theirs to cancel.
        var response = await first.WaitAsync(Soon);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(1, _factory.Http.RequestsMatching(url));

        // A viewer leaving is not Steam failing: the egress gate was told nothing, so the monitor
        // still sees a healthy last fetch, and the next viewer is served from memory.
        var health = await ReadJson(await client.GetAsync("/health"));
        Assert.True(health.GetProperty("steam_inventory").GetProperty("ok").GetBoolean());
        Assert.Equal(200, health.GetProperty("steam_inventory").GetProperty("last_fetch_status").GetInt32());
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/inventory?steamid={steamId}")).StatusCode);
        Assert.Equal(1, _factory.Http.RequestsMatching(url));
    }
}
