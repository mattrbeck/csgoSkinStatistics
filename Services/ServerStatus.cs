using System.Diagnostics;
using System.Text;

namespace CSGOSkinAPI.Services
{
    // How the site is doing. Whether it is well is for everyone (/health); how it is used, what its
    // Steam accounts are up to and how much memory it holds are for whoever runs it, and are only
    // written on the private page.
    //
    // The private page is a port of its own, open to the machine the app runs on and no further:
    //
    //     ssh <server> curl -s localhost:5001
    //
    // What decides is the port a request came in on. Not its address, which behind a proxy is the
    // proxy's for everyone, and not its Host header, which is whatever the caller wrote.
    public sealed class ServerStatus(SteamEgressGate egress, SteamService steam, UsageCounts usage, ConstDataService catalog)
    {
        // The port to open beside the site's own addresses, or 0 for none: there has to be such an
        // address, and it must not be this very port, or the private page would be the site.
        public static int PrivatePort(int wanted, string? siteUrls)
        {
            if (wanted <= 0 || string.IsNullOrWhiteSpace(siteUrls)) return 0;
            return siteUrls.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Any(url => BindingAddress.Parse(url).Port == wanted) ? 0 : wanted;
        }

        // Nothing that came through a proxy is private, whatever port the proxy was pointed at.
        public static bool IsPrivate(HttpContext context, int privatePort) =>
            privatePort > 0 && context.Connection.LocalPort == privatePort
            && !context.Request.Headers.ContainsKey("X-Forwarded-For") && !context.Request.Headers.ContainsKey("Forwarded");

        // The commit the running build was made from, so "what is live?" is a curl rather than a
        // guess. The SDK stamps it into the informational version ("1.0.0+<sha>") from the repo it
        // builds in, or from -p:SourceRevisionId when the deploy builds from an export with no .git.
        public static string? Revision { get; } = typeof(ServerStatus).Assembly.GetCustomAttributes(inherit: false)
            .OfType<System.Reflection.AssemblyInformationalVersionAttribute>().FirstOrDefault()?.InformationalVersion
            .Split('+') is [_, var sha] ? sha : null;

        // Steam is answering inventory fetches. 403 is its answer for a private inventory, i.e. Steam
        // working normally. Anything else non-2xx in the last ten minutes - a 429, a 5xx, a transport
        // failure (null) - is degraded.
        public bool InventoryOk
        {
            get
            {
                var inventory = egress.Status;
                var recentFailure = inventory.LastFetchAt is DateTimeOffset at
                    && at > DateTimeOffset.UtcNow.AddMinutes(-10)
                    && inventory.LastFetchStatus is not (>= 200 and < 300) and not 403;
                return inventory.PausedUntil == null && !recentFailure;
            }
        }

        // At least one bot account holds a Game Coordinator session - not merely a Steam logon, which
        // stays up while the GC is down and every lookup fails (`online` vs `ready` below). Having no
        // accounts at all is not a fault.
        public bool GameCoordinatorOk => steam.AccountStatus is (0, _, _) or (_, _, > 0);

        public bool Ok => InventoryOk && GameCoordinatorOk;

        internal const string SkinsHeading = "most looked-up finishes";
        private const int SkinsShown = 25;

        // The private page: a name and its value on each line, then a line for each count.
        public async Task<string> DescribeAsync()
        {
            var inventory = egress.Status;
            var (accounts, online, ready) = steam.AccountStatus;
            // How much the process holds, and how much of that is the GC keeping a past high-water
            // mark rather than live data. The gc_* heap figures are as of the last collection;
            // gc_limit_mb is what the GC believes it may use (the lower cgroup memory limit when one
            // is set, else RAM).
            var gc = GC.GetGCMemoryInfo();
            var (since, totals) = await usage.TotalsAsync();

            var page = new StringBuilder();
            void Line(string name, object? value) =>
                page.Append(CultureInfo.InvariantCulture, $"{name,-44}{value ?? "-"}\n");
            static string Word(bool yes) => yes ? "yes" : "no";
            static string? Time(DateTimeOffset? at) => at?.ToString("yyyy-MM-dd HH:mm:ss'Z'", CultureInfo.InvariantCulture);
            static double Mb(long bytes) => Math.Round(bytes / 1048576.0, 1);

            Line("status", Ok ? "ok" : "degraded");
            Line("revision", Revision);
            using var process = Process.GetCurrentProcess();
            Line("started", Time(process.StartTime.ToUniversalTime()));
            Line("steam_inventory.ok", Word(InventoryOk));
            Line("steam_inventory.paused_until", Time(inventory.PausedUntil));
            Line("steam_inventory.last_fetch", Time(inventory.LastFetchAt));
            Line("steam_inventory.last_status", inventory.LastFetchStatus);
            Line("steam_inventory.waiting", inventory.Waiting);
            Line("game_coordinator.ok", Word(GameCoordinatorOk));
            Line("game_coordinator.accounts", accounts);
            Line("game_coordinator.online", online);
            Line("game_coordinator.ready", ready);
            Line("memory.working_set_mb", Mb(Environment.WorkingSet));
            Line("memory.gc_heap_mb", Mb(gc.HeapSizeBytes));
            Line("memory.gc_fragmented_mb", Mb(gc.FragmentedBytes));
            Line("memory.gc_committed_mb", Mb(gc.TotalCommittedBytes));
            Line("memory.gc_limit_mb", Mb(gc.TotalAvailableMemoryBytes));
            Line("memory.gc_server", Word(System.Runtime.GCSettings.IsServerGC));
            Line("memory.gc_latency_mode", System.Runtime.GCSettings.LatencyMode);
            Line("memory.gc_conserve_memory", AppContext.GetData("System.GC.ConserveMemory"));

            void Row(string name, object today, object week, object month, object all) =>
                page.Append(CultureInfo.InvariantCulture, $"{name,-44}{today,10}{week,10}{month,10}{all,10}\n");
            void Counts(string name, long[] counts) => Row(name, counts[0], counts[1], counts[2], counts[3]);
            page.Append('\n');
            Row(since == null ? "nothing counted yet" : $"since {since} (UTC)", "today", "7 days", "30 days", "all");
            var never = 0;
            foreach (var group in UsageCounts.Groups)
            {
                // What has never happened is left out: most of a long list would be zeros.
                var counted = group.Where(totals.ContainsKey).ToList();
                never += group.Length - counted.Count;
                if (counted.Count == 0) continue;
                // The lights are a list to choose from, so they are shown by how often each was.
                if (group[0].StartsWith("light.", StringComparison.Ordinal)) counted = [.. counted.OrderByDescending(name => totals[name][2])];
                page.Append('\n');
                foreach (var name in counted) Counts(name, totals[name]);
            }
            page.Append(CultureInfo.InvariantCulture, $"\n{never} other counts are still 0\n");

            page.Append(CultureInfo.InvariantCulture, $"\n{SkinsHeading}, of those looked up {UsageCounts.FewestShown} times or more\n");
            foreach (var (key, counts) in totals
                .Where(entry => entry.Key.StartsWith(UsageCounts.Skin, StringComparison.Ordinal) && entry.Value[3] >= UsageCounts.FewestShown)
                .OrderByDescending(entry => entry.Value[2]).ThenByDescending(entry => entry.Value[3]).Take(SkinsShown))
            {
                Counts(catalog.NameOfSkin(key[UsageCounts.Skin.Length..]), counts);
            }
            return page.ToString();
        }
    }
}
