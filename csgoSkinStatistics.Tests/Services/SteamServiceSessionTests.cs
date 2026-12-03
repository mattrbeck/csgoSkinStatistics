using CSGOSkinAPI.Models;
using CSGOSkinAPI.Services;
using Microsoft.Extensions.Logging;
using SteamKit2.GC;
using SteamKit2.GC.CSGO.Internal;
using Xunit;

namespace csgoSkinStatistics.Tests.Services;

// The Game Coordinator side of SteamService: whether an account can actually answer a lookup, how
// the service gets it back to that state, and what a lookup does while it waits its turn.
//
// No Steam connection is involved. Accounts are added directly, their state is set as the callbacks
// would set it, and the two places the service writes to the wire (Hello, and the lookup itself)
// are seams.
public class SteamServiceSessionTests
{
    private static readonly TimeSpan Soon = TimeSpan.FromSeconds(5);

    private sealed class Harness
    {
        public SteamService Service { get; }
        public CapturingLogger Log { get; } = new();
        // (account, itemid) for every lookup that reached the wire.
        public List<(string Account, ulong ItemId)> Sent { get; } = [];
        public TaskCompletionSource FirstSend { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Harness()
        {
            Service = new SteamService(loadAccounts: false, new SingleLoggerFactory(Log)) { Running = true };
            Service.SendToGC = (account, request) =>
            {
                lock (Sent) Sent.Add((account.Account.Username, request.Body.param_a));
                FirstSend.TrySetResult();
            };
        }

        public SteamAccountManager Account(string name, bool loggedOn = true, bool session = true)
        {
            var account = Service.AddAccount(new SteamAccount { Username = name, Password = "p" });
            account.IsConnected = loggedOn;
            account.IsLoggedIn = loggedOn;
            account.HasGCSession = session;
            return account;
        }

        public int SentCount { get { lock (Sent) return Sent.Count; } }
    }

    private sealed class SingleLoggerFactory(ILogger logger) : ILoggerFactory
    {
        public void AddProvider(ILoggerProvider provider) { }
        public ILogger CreateLogger(string categoryName) => logger;
        public void Dispose() { }
    }

    private static CEconItemPreviewDataBlock Item(ulong id) => new() { itemid = id };

    // --- what "ready" means --------------------------------------------------------------

    [Fact]
    public void AccountStatus_CountsAnAccountAsReadyOnlyWhileItHoldsAGameCoordinatorSession()
    {
        var harness = new Harness();
        var welcomed = harness.Account("welcomed");
        harness.Account("logged-on-only", session: false);
        harness.Account("offline", loggedOn: false, session: false);

        Assert.Equal((3, 2, 1), harness.Service.AccountStatus);

        // The GC dropping us is not a Steam logoff: still online, no longer ready.
        harness.Service.MarkGCSessionLost(welcomed, rehello: false);
        Assert.Equal((3, 2, 0), harness.Service.AccountStatus);

        harness.Service.MarkGCSessionEstablished(welcomed);
        Assert.Equal((3, 2, 1), harness.Service.AccountStatus);
    }

    [Fact]
    public void ASessionFlagLeftOverFromBeforeADisconnect_DoesNotMakeAnAccountReady()
    {
        var harness = new Harness();
        var account = harness.Account("a");

        account.IsConnected = false;

        Assert.False(account.IsReady);
        Assert.Equal((1, 0, 0), harness.Service.AccountStatus);
    }

    // --- getting a session, and getting it back -----------------------------------------

    [Fact]
    public async Task Hello_IsSentAgainAndAgainUntilTheGameCoordinatorAnswers()
    {
        var harness = new Harness();
        var account = harness.Account("a", session: false);
        var hellos = 0;
        var third = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        harness.Service.HelloDelay = _ => TimeSpan.FromMilliseconds(5);
        harness.Service.SendHello = _ =>
        {
            if (Interlocked.Increment(ref hellos) == 3) third.TrySetResult();
        };

        var loop = harness.Service.RunHelloLoopAsync(account);
        // One Hello used to be all an account ever sent; a GC that was down at that moment left it
        // logged on and useless until a restart.
        await third.Task.WaitAsync(Soon);

        harness.Service.MarkGCSessionEstablished(account);
        await loop.WaitAsync(Soon);

        var sentBeforeWelcome = Volatile.Read(ref hellos);
        await Task.Delay(50);
        Assert.Equal(sentBeforeWelcome, Volatile.Read(ref hellos)); // and it stops once welcomed
        Assert.True(account.IsReady);
    }

    [Fact]
    public async Task Hello_BacksOff_AndSaysSoOnceWhenItIsClearlyNotASlowStart()
    {
        var harness = new Harness();
        var account = harness.Account("a", session: false);
        var waits = new List<int>();
        var fifth = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var defaultDelay = harness.Service.HelloDelay;
        harness.Service.HelloDelay = attempt =>
        {
            lock (waits) waits.Add((int)defaultDelay(attempt).TotalSeconds);
            return TimeSpan.FromMilliseconds(1);
        };
        var hellos = 0;
        harness.Service.SendHello = _ =>
        {
            if (Interlocked.Increment(ref hellos) == 5) fifth.TrySetResult();
        };

        var loop = harness.Service.RunHelloLoopAsync(account);
        await fifth.Task.WaitAsync(Soon);
        harness.Service.MarkGCSessionEstablished(account);
        await loop.WaitAsync(Soon);

        // 5s for Steam to register the account as in-game, then 5, 10, 20 and never more than 30.
        lock (waits) Assert.Equal([5, 5, 10, 20, 30], waits.Take(5));
        Assert.Equal(30, (int)defaultDelay(12).TotalSeconds);
        var warnings = harness.Log.AtLevel(LogLevel.Warning).Where(e => e["Attempts"] != null).ToList();
        Assert.Single(warnings);
        Assert.Equal("a", warnings[0]["SteamAccount"]);
    }

    [Fact]
    public async Task Hello_StopsWhenTheAccountLogsOff_AndWhenANewerLoopTakesOver()
    {
        var harness = new Harness();
        var account = harness.Account("a", session: false);
        harness.Service.HelloDelay = _ => TimeSpan.FromMilliseconds(5);
        harness.Service.SendHello = _ => { };

        var first = harness.Service.RunHelloLoopAsync(account);
        var second = harness.Service.RunHelloLoopAsync(account); // e.g. a second logon
        await first.WaitAsync(Soon);                             // superseded
        Assert.False(second.IsCompleted);

        account.IsLoggedIn = false;
        await second.WaitAsync(Soon);
    }

    [Fact]
    public async Task LosingTheSession_WhileStillLoggedOn_StartsAskingForItBack()
    {
        var harness = new Harness();
        var account = harness.Account("a");
        var asked = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        harness.Service.HelloDelay = _ => TimeSpan.FromMilliseconds(5);
        harness.Service.SendHello = _ => asked.TrySetResult();

        harness.Service.MarkGCSessionLost(account, rehello: true);

        Assert.False(account.IsReady);
        await asked.Task.WaitAsync(Soon);
        Assert.Contains(harness.Log.AtLevel(LogLevel.Warning), e => Equals(e["SteamAccount"], "a"));
        harness.Service.MarkGCSessionEstablished(account); // let the loop end
    }

    [Fact]
    public async Task LosingTheSession_BecauseSteamItselfWentAway_DoesNotSayHelloIntoTheVoid()
    {
        var harness = new Harness();
        var account = harness.Account("a");
        var hellos = 0;
        harness.Service.HelloDelay = _ => TimeSpan.FromMilliseconds(5);
        harness.Service.SendHello = _ => Interlocked.Increment(ref hellos);

        account.IsConnected = false;
        account.IsLoggedIn = false;
        harness.Service.MarkGCSessionLost(account, rehello: false);

        await Task.Delay(60);
        Assert.Equal(0, Volatile.Read(ref hellos));
    }

    // --- which account a lookup goes to -------------------------------------------------

    [Fact]
    public async Task Lookup_GoesToAnAccountWithASession_NotOneThatIsMerelyLoggedOn()
    {
        var harness = new Harness();
        harness.Account("logged-on-only", session: false);
        harness.Account("welcomed");

        var lookup = harness.Service.GetItemInfoAsync(1, 501, 3, 0);
        await harness.FirstSend.Task.WaitAsync(Soon);
        harness.Service.ResolvePendingRequest(501, Item(501));

        Assert.Equal(501UL, (await lookup.WaitAsync(Soon))!.itemid);
        // Sent once, to the one that can answer - not first to the other, to wait out a timeout.
        lock (harness.Sent) Assert.Equal([("welcomed", 501UL)], harness.Sent);
    }

    [Fact]
    public async Task Lookup_StillTriesALoggedOnAccount_WhenNoAccountHasBeenWelcomed()
    {
        // A Welcome we never saw must not be able to take every lookup down with it.
        var harness = new Harness();
        harness.Account("logged-on-only", session: false);

        var lookup = harness.Service.GetItemInfoAsync(1, 502, 3, 0);
        await harness.FirstSend.Task.WaitAsync(Soon);
        harness.Service.ResolvePendingRequest(502, Item(502));

        Assert.NotNull(await lookup.WaitAsync(Soon));
        Assert.Equal(1, harness.SentCount);
    }

    // --- waiting in line, and leaving it ------------------------------------------------

    [Fact]
    public async Task Lookup_WhoseCallerLeavesWhileItWaitsItsTurn_IsNeverSent()
    {
        var harness = new Harness();
        var account = harness.Account("a");
        await account.RateLimitSemaphore.WaitAsync(); // someone else has the send slot
        using var caller = new CancellationTokenSource();

        var lookup = harness.Service.GetItemInfoAsync(1, 503, 3, 0, caller.Token);
        await WaitUntil(() => account.QueuedRequests == 1);
        caller.Cancel();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => lookup.WaitAsync(Soon));
        account.RateLimitSemaphore.Release();
        Assert.Equal(0, harness.SentCount);
        Assert.Equal(0, account.QueuedRequests);
        // And it left nothing behind: the next caller for this item starts a lookup of its own.
        Assert.True(harness.Service.JoinOrCreatePendingRequest(503, new(TaskCreationOptions.RunContinuationsAsynchronously)));
    }

    [Fact]
    public async Task Lookup_ThatSomeoneElseHasJoined_IsSeenThroughEvenIfItsFirstCallerLeaves()
    {
        var harness = new Harness();
        var account = harness.Account("a");
        await account.RateLimitSemaphore.WaitAsync();
        using var firstCaller = new CancellationTokenSource();

        var first = harness.Service.GetItemInfoAsync(1, 504, 3, 0, firstCaller.Token);
        await WaitUntil(() => account.QueuedRequests == 1);
        var second = harness.Service.GetItemInfoAsync(1, 504, 3, 0); // joins the first's lookup
        await Task.Delay(50);

        firstCaller.Cancel();
        await Task.Delay(50);
        account.RateLimitSemaphore.Release();

        await harness.FirstSend.Task.WaitAsync(Soon);
        harness.Service.ResolvePendingRequest(504, Item(504));

        // The second caller gets its answer - it would otherwise have been left on a list nobody
        // was driving - and the first's lookup completes with it rather than throwing.
        Assert.Equal(504UL, (await second.WaitAsync(Soon))!.itemid);
        Assert.Equal(504UL, (await first.WaitAsync(Soon))!.itemid);
        Assert.Equal(1, harness.SentCount);
    }

    [Fact]
    public async Task AWaiter_ThatLeaves_DoesNotDisturbTheLookupItJoined()
    {
        var harness = new Harness();
        var account = harness.Account("a");
        await account.RateLimitSemaphore.WaitAsync();
        using var waiterCaller = new CancellationTokenSource();

        var leader = harness.Service.GetItemInfoAsync(1, 505, 3, 0);
        await WaitUntil(() => account.QueuedRequests == 1);
        var waiter = harness.Service.GetItemInfoAsync(1, 505, 3, 0, waiterCaller.Token);
        await Task.Delay(50);

        waiterCaller.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiter.WaitAsync(Soon));

        account.RateLimitSemaphore.Release();
        await harness.FirstSend.Task.WaitAsync(Soon);
        harness.Service.ResolvePendingRequest(505, Item(505));
        Assert.Equal(505UL, (await leader.WaitAsync(Soon))!.itemid);
    }

    [Fact]
    public async Task Lookup_IsRefusedAsBusy_WhenEveryAccountsLineIsFull()
    {
        var harness = new Harness();
        var account = harness.Account("a");
        for (var i = 0; i < SteamService.MaxQueuedPerAccount; i++) account.EnterQueue();

        await Assert.ThrowsAsync<GameCoordinatorBusyException>(
            () => harness.Service.GetItemInfoAsync(1, 506, 3, 0).WaitAsync(Soon));

        Assert.Equal(0, harness.SentCount);
        Assert.Equal(SteamService.MaxQueuedPerAccount, account.QueuedRequests); // took no place in it
        Assert.Contains(harness.Log.AtLevel(LogLevel.Warning), e => Equals(e["ItemId"], 506UL));
        Assert.True(harness.Service.JoinOrCreatePendingRequest(506, new(TaskCreationOptions.RunContinuationsAsynchronously)));
    }

    [Fact]
    public async Task Lookup_WithOneFullLine_UsesTheOtherAccount()
    {
        var harness = new Harness();
        var full = harness.Account("full");
        harness.Account("free");
        for (var i = 0; i < SteamService.MaxQueuedPerAccount; i++) full.EnterQueue();

        var lookup = harness.Service.GetItemInfoAsync(1, 507, 3, 0);
        await harness.FirstSend.Task.WaitAsync(Soon);
        harness.Service.ResolvePendingRequest(507, Item(507));

        Assert.NotNull(await lookup.WaitAsync(Soon));
        lock (harness.Sent) Assert.Equal([("free", 507UL)], harness.Sent);
    }

    [Fact]
    public async Task WhenTheLeaderGivesUp_ThoseWhoJoinedAreToldAtOnce()
    {
        // The GC never answers. The leader's one attempt times out after two seconds; the waiter
        // used to sit on the leaderless list for its own ten.
        var harness = new Harness();
        harness.Account("a");

        var leader = harness.Service.GetItemInfoAsync(1, 508, 3, 0);
        await harness.FirstSend.Task.WaitAsync(Soon);
        var waiter = harness.Service.GetItemInfoAsync(1, 508, 3, 0);

        Assert.Null(await leader.WaitAsync(Soon));
        Assert.Null(await waiter.WaitAsync(TimeSpan.FromSeconds(1)));
        // And the next caller is not handed the dead list either.
        Assert.True(harness.Service.JoinOrCreatePendingRequest(508, new(TaskCreationOptions.RunContinuationsAsynchronously)));
    }

    // --- the abandon rule on its own ----------------------------------------------------

    [Fact]
    public void TryAbandon_SucceedsOnlyForALeaderNobodyHasJoined()
    {
        var harness = new Harness();
        TaskCompletionSource<CEconItemPreviewDataBlock?> New() => new(TaskCreationOptions.RunContinuationsAsynchronously);

        var alone = New();
        harness.Service.JoinOrCreatePendingRequest(1, alone);
        Assert.True(harness.Service.TryAbandonPendingRequest(1, alone));
        Assert.True(harness.Service.JoinOrCreatePendingRequest(1, New())); // the job is free again

        var leader = New();
        harness.Service.JoinOrCreatePendingRequest(2, leader);
        harness.Service.JoinOrCreatePendingRequest(2, New());
        Assert.False(harness.Service.TryAbandonPendingRequest(2, leader));
        Assert.False(harness.Service.JoinOrCreatePendingRequest(2, New())); // still live, still joinable

        Assert.True(harness.Service.TryAbandonPendingRequest(3, New())); // nothing pending at all
    }

    [Fact]
    public async Task ResolvingOnlyOnesOwnList_LeavesANewerLookupOfTheSameItemAlone()
    {
        var harness = new Harness();
        TaskCompletionSource<CEconItemPreviewDataBlock?> New() => new(TaskCreationOptions.RunContinuationsAsynchronously);
        var old = New();
        harness.Service.JoinOrCreatePendingRequest(4, old);
        harness.Service.TryAbandonPendingRequest(4, old);
        var newer = New();
        harness.Service.JoinOrCreatePendingRequest(4, newer);

        // What the old leader's wind-down would do with a list that is no longer the live one.
        harness.Service.ResolvePendingRequest(4, null, onlyList: [old]);

        Assert.False(newer.Task.IsCompleted);
        harness.Service.ResolvePendingRequest(4, Item(4));
        Assert.Equal(4UL, (await newer.Task.WaitAsync(Soon))!.itemid);
    }

    private static async Task WaitUntil(Func<bool> condition)
    {
        var deadline = DateTime.UtcNow + Soon;
        while (!condition())
        {
            Assert.True(DateTime.UtcNow < deadline, "condition was never met");
            await Task.Delay(5);
        }
    }
}
