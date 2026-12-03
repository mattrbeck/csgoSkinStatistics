using CSGOSkinAPI.Services;
using SteamKit2.GC.CSGO.Internal;

namespace csgoSkinStatistics.Tests;

// A SteamService with no accounts, so it never logs in and the startup connect in Program.cs has
// nothing to dial. GetItemInfoAsync answers from whatever the test set, which is the only way to
// reach the Game Coordinator leg of /api without a live Steam session.
public sealed class FakeSteamService() : SteamService(loadAccounts: false)
{
    private int _calls;

    // (s, a, d, m) -> the decoded item, or null for "the GC had nothing for this link", which is
    // also the default.
    public Func<ulong, ulong, ulong, ulong, CEconItemPreviewDataBlock?> Respond { get; set; }
        = (_, _, _, _) => null;

    public int Calls => Volatile.Read(ref _calls);

    // This service is a class-scoped fixture, so a canned answer left behind would still be
    // answering during the next test. Test classes reset it after every test.
    public void Reset()
    {
        Respond = (_, _, _, _) => null;
        RespondAsync = null;
        Status = default;
        Interlocked.Exchange(ref _calls, 0);
    }

    // Set to make the Game Coordinator leg behave like the real one for a test: wait, throw
    // "busy", observe the caller's cancellation. When null, Respond answers at once.
    public Func<ulong, CancellationToken, Task<CEconItemPreviewDataBlock?>>? RespondAsync { get; set; }

    // What /health reads. No accounts by default, as before.
    public (int Total, int Online, int Ready) Status { get; set; }
    public override (int Total, int Online, int Ready) AccountStatus => Status;

    public override Task<CEconItemPreviewDataBlock?> GetItemInfoAsync(ulong s, ulong a, ulong d, ulong m,
        CancellationToken cancellationToken = default)
    {
        Interlocked.Increment(ref _calls);
        return RespondAsync is { } respond ? respond(a, cancellationToken) : Task.FromResult(Respond(s, a, d, m));
    }
}
