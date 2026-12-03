using CSGOSkinAPI.Services;
using Xunit;

namespace csgoSkinStatistics.Tests.Services;

// A fixture server that is killed leaves its scratch database behind; the next one to start is
// what removes it. Run against a directory the test owns, with the question "is that process
// still running" answered by the test.
public sealed class FixtureScratchDatabaseTests : IDisposable
{
    private readonly string _directory = Directory.CreateTempSubdirectory("fixture-scratch-").FullName;

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    private string Touch(string name)
    {
        var path = Path.Combine(_directory, name);
        File.WriteAllText(path, "");
        return path;
    }

    private string[] Remaining() =>
        [.. Directory.EnumerateFiles(_directory).Select(Path.GetFileName).Order()!];

    [Fact]
    public void Sweep_RemovesTheDatabasesOfProcessesThatAreGone_AndLeavesTheRest()
    {
        foreach (var pid in new[] { 111, 222 })
        {
            Touch($"skinstats-fixtures-{pid}.db");
            Touch($"skinstats-fixtures-{pid}.db-wal");
            Touch($"skinstats-fixtures-{pid}.db-shm");
        }
        // Only its WAL siblings survived an earlier partial cleanup.
        Touch("skinstats-fixtures-333.db-wal");
        // Not ours to judge.
        Touch("skinstats-fixtures-notapid.db");
        Touch("somebody-elses.db");

        var removed = FixtureScratchDatabase.SweepAbandoned(_directory, isRunning: pid => pid == 222);

        Assert.Equal(2, removed);
        Assert.Equal(
            ["skinstats-fixtures-222.db", "skinstats-fixtures-222.db-shm", "skinstats-fixtures-222.db-wal",
             "skinstats-fixtures-notapid.db", "somebody-elses.db"],
            Remaining());
    }

    [Fact]
    public void Sweep_RemovesAFileLeftUnderThisProcessesOwnId()
    {
        // Process ids are reused. A database left by an earlier holder of this one would be
        // opened as if it were new, with that server's items already in it.
        Touch(Path.GetFileName(FixtureScratchDatabase.PathFor(Environment.ProcessId, _directory)));

        var removed = FixtureScratchDatabase.SweepAbandoned(_directory, isRunning: _ => true);

        Assert.Equal(1, removed);
        Assert.Empty(Remaining());
    }

    [Fact]
    public void Sweep_ByDefault_AsksTheOperatingSystemWhoIsRunning()
    {
        // This process is running; a pid above any the system hands out is not.
        Touch("skinstats-fixtures-2147483646.db");

        Assert.Equal(1, FixtureScratchDatabase.SweepAbandoned(_directory));
        Assert.Empty(Remaining());
    }

    [Fact]
    public void Sweep_OfAnEmptyDirectory_RemovesNothing()
    {
        Assert.Equal(0, FixtureScratchDatabase.SweepAbandoned(_directory));
    }
}
