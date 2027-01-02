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
        // one-a-second line. The last two are when it was needed and gave nothing (no session, a full
        // queue, or an answer that named no item), and when the link could not be read at all.
        private static readonly string[] Answers =
            ["certificate", "cache", "game_coordinator", "game_coordinator_failed", "unreadable"];

        // Who asked: the item page, the inventory page for the items it has no wear of yet (one
        // visit can be hundreds), or anyone else, which is the API.
        private static readonly string[] Askers = ["page", "inventory", "api"];

        private static readonly string[][] Lookups = [.. Askers.Select(asker => Answers.Select(answer => $"{asker}.{answer}").ToArray())];

        // What came of asking for an inventory on the page. older_copy: Steam refused and there was
        // one to show instead. refused: it did and there was none, or too many were waiting already.
        // failed: anything else of Steam's. A reload within a few minutes never reaches the server.
        private static readonly string[] Inventories = ["profile.opened", "profile.older_copy", "profile.empty",
            "profile.private", "profile.not_found", "profile.unreadable", "profile.refused", "profile.failed"];

        // What a page says of itself (wwwroot/tally.js), each at most once for every page opened, so
        // that they can be held against each other and against the visits.
        private static readonly string[][] FromPages =
        [
            // What it was opened on, and where from: a search engine, Reddit, Steam, another site,
            // this one, or nowhere that says so (an address typed or kept, and most apps).
            ["visit.computer", "visit.phone", "visit.tablet"],
            ["from.search", "from.reddit", "from.steam", "from.other", "from.here", "from.none"],
            // What the search box was given: an item's link, a Steam profile by number or address, or
            // one by its custom name, examples and recent lookups among them; or something it could
            // not read, which looked like words, like a link, or like neither.
            ["search.item", "search.profile", "search.name",
                "search.unreadable.words", "search.unreadable.link", "search.unreadable.other"],
            // How long until an inventory was on the page, and until an item was in 3D: under so many
            // seconds, and not under the one before.
            ["profile.in_1s", "profile.in_2s", "profile.in_4s", "profile.in_8s", "profile.in_longer"],
            ["3d.in_1s", "3d.in_2s", "3d.in_4s", "3d.in_8s", "3d.in_longer"],
            // The 3D view: an item was drawn, its light panel was opened, it was taken in the hand,
            // and it could not be drawn. Where it cannot, the page keeps Steam's picture, which is
            // right for whoever is looking and also means that nobody will ever report it.
            //   browser: it has not got what drawing takes. gpu: no graphics card to draw on.
            //   worker: its script did not load or run. lost: the browser took the graphics card back.
            //   files: one of the item's files did not come. draw: anything else.
            ["3d.drawn", "3d.light", "3d.hand", "3d.failed.browser", "3d.failed.gpu", "3d.failed.worker",
                "3d.failed.lost", "3d.failed.files", "3d.failed.draw"],
            // The light chosen in that panel: the one an icon is drawn by, or a place on a map (the
            // ids are the renderer's, docs/prototypes/render/tools/mapscene.py).
            ["light.icon", "light.de_dust2", "light.de_dust2_tunnel", "light.de_mirage", "light.de_mirage_palace",
                "light.de_inferno", "light.de_nuke", "light.de_nuke_a", "light.de_nuke_b", "light.de_overpass",
                "light.de_overpass_tunnel", "light.de_ancient", "light.de_ancient_night", "light.de_anubis",
                "light.de_anubis_lake", "light.de_train", "light.de_vertigo", "light.de_cache", "light.cs_office",
                "light.cs_office_court", "light.cs_office_garage", "light.cs_italy", "light.de_cbble", "light.de_cbble_hall"],
            // What else was used.
            ["use.example", "use.recent", "use.open_item", "use.filter_name", "use.filter_star", "use.filter_stattrak",
                "use.filter_souvenir", "use.filter_special", "use.filter_type", "use.filter_wear", "use.filter_float",
                "use.filter_no_float", "use.filter_rarity", "use.sort", "use.sort_order", "use.prices",
                "use.copy_link", "use.inspect", "use.steam_link"],
            // An error of ours that nothing caught, by the script it was in. `page` is what is written
            // in the page itself, which is also where a browser's extensions have theirs.
            ["error.page", "error.promise", "error.decals", "error.special_chip", "error.inventory_item", "error.inventory",
                "error.post", "error.tally", "error.skin3d", "error.skin3d_setting"],
        ];

        // Everything that is counted, in the order it is shown. Fixed lists, because anyone can post
        // to the pages' part: a name that is not in it is refused, never kept or logged.
        public static readonly IReadOnlyList<string[]> Groups = [.. FromPages[..3], Inventories, .. Lookups, .. FromPages[3..]];
        private static readonly HashSet<string> Known = [.. Groups.SelectMany(group => group)];
        private static readonly HashSet<string> Sayable = [.. FromPages.SelectMany(group => group)];

        // And which finishes the item page was asked for, by weapon and paint kit. Not the item:
        // neither its pattern, its wear nor its number. The private page shows none looked up fewer
        // times than this, since a finish hardly anyone has can point to who has it.
        public const string Skin = "skin.";
        public const int FewestShown = 10;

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
            Add(name);
            return true;
        }

        // What one page had to say: names with a space between them, each counted once. False if any
        // is not a page's to say; the rest still count.
        public bool CountFromPage(string said)
        {
            var names = said.Split(' ', StringSplitOptions.RemoveEmptyEntries).ToHashSet();
            foreach (var name in names.Where(Sayable.Contains)) Add(name);
            return names.Count > 0 && names.All(Sayable.Contains);
        }

        // For an item the catalog knows (the caller's to check), or made-up links would fill the table.
        public void CountSkin(uint defindex, uint paintindex) => Add($"{Skin}{defindex}_{paintindex}");

        private void Add(string name)
        {
            var key = (Key(Today), name);
            lock (_lock) _unsaved[key] = _unsaved.GetValueOrDefault(key) + 1;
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
