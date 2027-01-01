namespace CSGOSkinAPI.Services
{
    // How much the site is used, and for what: totals for each day and nothing else. No address, no
    // visitor and no item is kept, so there is nobody in here to find. Only the private page shows
    // them (ServerStatus.cs).
    //
    // Counted in memory and added to the database every few minutes and on the way out, so that a
    // restart loses nothing and a request never waits for a write.
    public sealed class UsageCounts(DatabaseService database, ILogger<UsageCounts> logger, TimeProvider? clock = null)
        : BackgroundService
    {
        private static readonly TimeSpan SaveEvery = TimeSpan.FromMinutes(5);

        // An item can be answered three ways, which cost very different things: from the link itself
        // (certificate), from the database (cache), or by asking the Game Coordinator through a
        // logged-in bot account, the only one that needs Steam accounts and a place in a
        // one-a-second line. The last is when it was needed and gave nothing: no session, a full
        // queue, or an answer that named no item.
        private static readonly string[] Answers = ["certificate", "cache", "game_coordinator", "game_coordinator_failed"];

        // Who asked: the item page, the inventory page for the items it has no wear of yet (one
        // visit can be hundreds), or anyone else, which is the API.
        private static readonly string[] Askers = ["page", "inventory", "api"];

        // The 3D view, each at most once for every page opened, so that they can be held against
        // each other: an item was drawn, its light panel was opened, it was taken in the hand, and
        // it could not be drawn. Where it cannot, the page keeps Steam's picture, which is right for
        // whoever is looking and also means that nobody will ever report it.
        //   browser: it has not got what drawing takes. gpu: no graphics card to draw on.
        //   worker: its script did not load or run. lost: the browser took the graphics card back.
        //   files: one of the item's files did not come. draw: anything else.
        private static readonly string[] View3d = ["3d.drawn", "3d.light", "3d.hand", "3d.failed.browser",
            "3d.failed.gpu", "3d.failed.worker", "3d.failed.lost", "3d.failed.files", "3d.failed.draw"];

        // Everything that is counted, in the order it is shown. A fixed list, because anyone can post
        // to the 3D ones: a name that is not here is refused, never kept or logged.
        public static readonly IReadOnlyList<string> Names =
            [.. Askers.SelectMany(asker => Answers.Select(answer => $"{asker}.{answer}")), .. View3d];
        private static readonly HashSet<string> Known = [.. Names];

        private readonly TimeProvider _clock = clock ?? TimeProvider.System;
        private readonly Lock _lock = new();
        private readonly SemaphoreSlim _saving = new(1, 1);
        private Dictionary<(string Day, string Name), long> _unsaved = [];

        private DateOnly Today => DateOnly.FromDateTime(_clock.GetUtcNow().UtcDateTime);
        private static string Key(DateOnly day) => day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

        // False for a name that is not one of ours.
        public bool Count(string name)
        {
            if (!Known.Contains(name)) return false;
            var key = (Key(Today), name);
            lock (_lock) _unsaved[key] = _unsaved.GetValueOrDefault(key) + 1;
            return true;
        }

        // Every count's total for today, the last 7 days, the last 30 and all of them, and the first
        // day there is anything from (null when there is nothing). Days are UTC.
        public async Task<(string? Since, IReadOnlyDictionary<string, long[]> Totals)> TotalsAsync()
        {
            await SaveAsync();
            var today = Today;
            return await database.LoadUsageAsync(Key(today), Key(today.AddDays(-6)), Key(today.AddDays(-29)));
        }

        public async Task SaveAsync()
        {
            await _saving.WaitAsync();
            try
            {
                Dictionary<(string Day, string Name), long> saving;
                lock (_lock)
                {
                    if (_unsaved.Count == 0) return;
                    (saving, _unsaved) = (_unsaved, []);
                }
                try
                {
                    await database.AddUsageAsync(saving);
                }
                catch (Exception ex)
                {
                    // Nobody's request is worth failing for a count. They go back, for the next time.
                    lock (_lock)
                    {
                        foreach (var (key, count) in saving) _unsaved[key] = _unsaved.GetValueOrDefault(key) + count;
                    }
                    logger.LogWarning(ex, "The usage counts could not be saved; they are kept for the next try");
                }
            }
            finally
            {
                _saving.Release();
            }
        }

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            using var timer = new PeriodicTimer(SaveEvery, _clock);
            try
            {
                while (await timer.WaitForNextTickAsync(stoppingToken)) await SaveAsync();
            }
            catch (OperationCanceledException)
            {
                // Stopping: what is left is saved below.
            }
        }

        // Hosted services stop in the reverse of the order they started in, so the web server, which
        // starts last, has answered its last request by now.
        public override async Task StopAsync(CancellationToken cancellationToken)
        {
            await base.StopAsync(cancellationToken);
            await SaveAsync();
        }
    }
}
