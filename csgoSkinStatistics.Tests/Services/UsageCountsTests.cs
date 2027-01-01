using CSGOSkinAPI.Services;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace csgoSkinStatistics.Tests.Services;

// The counts have to add up across days, restarts and a database that will not take them for a while.
[Collection("Database Tests")]
public sealed class UsageCountsTests : IAsyncLifetime
{
    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = new(2027, 1, 31, 23, 59, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private readonly string _path = Path.Combine(Path.GetTempPath(), $"test_usage_{Guid.NewGuid():N}.db");
    private readonly Clock _clock = new();
    private DatabaseService _database = null!;

    public async Task InitializeAsync()
    {
        _database = new DatabaseService(_path);
        await _database.InitializeDatabaseAsync();
    }

    public Task DisposeAsync()
    {
        SqliteConnection.ClearAllPools();
        foreach (var suffix in new[] { "", "-wal", "-shm" }) File.Delete(_path + suffix);
        return Task.CompletedTask;
    }

    private UsageCounts Counts() => new(_database, NullLogger<UsageCounts>.Instance, _clock);

    private async Task Sql(string sql)
    {
        using var connection = new SqliteConnection($"Data Source={_path}");
        await connection.OpenAsync();
        using var command = new SqliteCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }

    [Fact]
    public async Task NothingCounted_IsNothing()
    {
        var (since, totals) = await Counts().TotalsAsync();
        Assert.Null(since);
        Assert.Empty(totals);
    }

    [Fact]
    public async Task Totals_AreForToday_AWeek_AMonth_AndAll()
    {
        var counts = Counts();
        var today = _clock.Now;
        // How many days ago, against the windows it should be in.
        foreach (var ago in new[] { 0, 1, 6, 7, 29, 30, 400 })
        {
            _clock.Now = today.AddDays(-ago);
            Assert.True(counts.Count("page.cache"));
        }
        _clock.Now = today;
        Assert.True(counts.Count("page.cache"));

        var (since, totals) = await counts.TotalsAsync();
        Assert.Equal("2025-12-27", since);
        Assert.Equal([2, 4, 6, 8], Assert.Single(totals).Value);
    }

    [Fact]
    public async Task ADay_EndsAtMidnight_Utc()
    {
        var counts = Counts();
        counts.Count("3d.drawn");
        _clock.Now = _clock.Now.AddMinutes(1);
        counts.Count("3d.drawn");
        var (_, totals) = await counts.TotalsAsync();
        Assert.Equal([1, 2, 2, 2], totals["3d.drawn"]);
    }

    [Fact]
    public async Task ARestart_LosesNothing()
    {
        var first = Counts();
        await first.StartAsync(default);
        first.Count("api.cache");
        await first.StopAsync(default);

        var second = Counts();
        second.Count("api.cache");
        var (_, totals) = await second.TotalsAsync();
        Assert.Equal([2, 2, 2, 2], totals["api.cache"]);
    }

    [Fact]
    public async Task ADatabaseThatWillNotTakeThem_GetsThemTheNextTime()
    {
        var counts = Counts();
        counts.Count("3d.hand");
        await Sql("ALTER TABLE usage_counts RENAME TO elsewhere");
        await counts.SaveAsync();
        counts.Count("3d.hand");
        await Sql("ALTER TABLE elsewhere RENAME TO usage_counts");
        Assert.Equal(2, (await counts.TotalsAsync()).Totals["3d.hand"][0]);
    }

    [Fact]
    public async Task CountsFromManyRequestsAtOnce_AllArrive()
    {
        var counts = Counts();
        await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(async () =>
        {
            for (var i = 0; i < 500; i++)
            {
                counts.Count("page.certificate");
                if (i % 100 == 0) await counts.SaveAsync();
            }
        })));
        Assert.Equal(4000, (await counts.TotalsAsync()).Totals["page.certificate"][3]);
    }

    [Fact]
    public async Task ANameThatIsNotOurs_IsNotCounted()
    {
        var counts = Counts();
        Assert.False(counts.Count("page.anything"));
        Assert.False(counts.Count(""));
        Assert.Empty((await counts.TotalsAsync()).Totals);
    }
}
