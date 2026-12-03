namespace CSGOSkinAPI.Services
{
    // What a chat app or a social site shows when a link to this site is pasted into it.
    // `LargeImage` asks for the image to be shown wide rather than as a corner thumbnail.
    public sealed record LinkPreview(string Title, string? Description, string? Image, bool LargeImage);

    // Describes a `?q=` link for the page's Open Graph tags, so that a pasted link shows the skin
    // (its name, float, pattern and price) or whose inventory it is, in place of the same generic
    // card for every link on the site.
    //
    // This runs on the page request itself, for every visitor and every crawler, so the rule is
    // that it may only use what the server already has:
    //
    //   - an inspect link that carries its own certificate is decoded here, which is arithmetic;
    //   - an S/A/D link is described only if that item is already in the database;
    //   - a profile is named only if its profile is already in the cache (it is for ten minutes
    //     after anyone views the inventory, which is when a link to it tends to be pasted), and
    //     says how much is in the inventory only if this server built it in that time.
    //
    // It never asks the Game Coordinator or Steam for anything, never queues a warm, and gives up
    // (null: the page keeps its generic card) on anything it does not recognise. The page is not
    // behind the API's per-client rate limiter, so there is one small process-wide budget here:
    // past it, links simply get the generic card until it refills.
    public sealed partial class LinkPreviewService : IDisposable
    {
        // A certificate is capped at 2048 hex characters (see InspectLink); the rest is the
        // steam:// prefix some links are shared with.
        private const int MaxQueryLength = 2300;
        private const string InspectPrefix = "steam://run/730//+csgo_econ_action_preview%20";

        private readonly DatabaseService _db;
        private readonly ConstDataService _constData;
        private readonly PriceService _prices;
        private readonly SteamProfileService _profiles;
        private readonly IMemoryCache _cache;
        private readonly TokenBucketRateLimiter _budget;

        public LinkPreviewService(DatabaseService db, ConstDataService constData, PriceService prices,
            SteamProfileService profiles, IMemoryCache cache, int previewsPerSecond = 20)
        {
            _db = db;
            _constData = constData;
            _prices = prices;
            _profiles = profiles;
            _cache = cache;
            _budget = new TokenBucketRateLimiter(new TokenBucketRateLimiterOptions
            {
                TokenLimit = Math.Max(1, previewsPerSecond),
                TokensPerPeriod = Math.Max(1, previewsPerSecond),
                ReplenishmentPeriod = TimeSpan.FromSeconds(1),
                QueueLimit = 0,
                AutoReplenishment = true,
            });
        }

        // The same three tests the page's search box applies (submitSearch in post.js), so a link
        // is previewed as what the page will open it as.
        [GeneratedRegex(@"^.*csgo_econ_action_preview(%20|\s+)", RegexOptions.IgnoreCase)]
        private static partial Regex PreviewCommandPrefix();

        [GeneratedRegex(@"^[SM]\d+A\d+D\d+$", RegexOptions.IgnoreCase)]
        private static partial Regex ItemCommand();

        [GeneratedRegex("^[0-9a-fA-F]+$")]
        private static partial Regex HexRun();

        public async Task<LinkPreview?> ForQueryAsync(string? query)
        {
            var input = query?.Trim();
            if (string.IsNullOrEmpty(input) || input.Length > MaxQueryLength)
            {
                return null;
            }

            using var lease = _budget.AttemptAcquire();
            if (!lease.IsAcquired)
            {
                return null;
            }

            var reduced = PreviewCommandPrefix().Replace(input, "").Trim();
            var isItem = ItemCommand().IsMatch(reduced) || (reduced.Length >= 34 && HexRun().IsMatch(reduced));
            return isItem ? await ForItemAsync(reduced) : ForProfile(input);
        }

        private async Task<LinkPreview?> ForItemAsync(string command)
        {
            // No logger: a link that does not decode is not this server's problem to record, and
            // on this path anybody can send any number of them.
            var parsed = InspectLink.ParseInspectUrl(InspectPrefix + command);
            if (parsed == null)
            {
                return null;
            }

            var (_, a, _, _, item) = parsed.Value;
            if (item == null && a != 0)
            {
                item = await _db.GetItemAsync(a);
            }
            return item == null ? null : Describe(item);
        }

        internal LinkPreview? Describe(CEconItemPreviewDataBlock item)
        {
            var info = _constData.GetItemInformation(item);
            if (string.IsNullOrEmpty(info.Type))
            {
                // Not an item this site's catalog knows; nothing true to say about it.
                return null;
            }

            // A sticker, patch or charm is "Sticker" until it is named for the one kit it is.
            var self = ItemResponse.SelfDecal(item, _constData);
            var title = self?.MarketHashName ?? info.MarketHashName;
            var hasSkin = item.paintindex != 0;

            var facts = new List<string>();
            if (hasSkin)
            {
                facts.Add("Float " + info.PaintWear.ToString("0.##############", CultureInfo.InvariantCulture));
                facts.Add("Pattern " + item.paintseed.ToString(CultureInfo.InvariantCulture));
            }
            if (!string.IsNullOrEmpty(info.Special))
            {
                facts.Add(info.Special);
            }
            if (!ItemResponse.IsDecalItem(item.defindex))
            {
                // On a gun they are stickers; on anything else that has them, an agent's patches.
                var decal = ItemResponse.TakesStickers(item.defindex) ? "sticker" : "patch";
                if (item.stickers.Count > 0) facts.Add(Count(item.stickers.Count, decal));
                if (item.keychains.Count > 0) facts.Add(Count(item.keychains.Count, "charm"));
            }
            var price = _prices.Resolve(title, info.PriceVersion);
            if (price?.ValueCents is int cents)
            {
                facts.Add((price.Approximate ? "~$" : "$") + (cents / 100m).ToString("N2", CultureInfo.InvariantCulture));
            }

            var image = _constData.ResolveSkinImage(item.defindex, item.paintindex);
            if (string.IsNullOrEmpty(image))
            {
                image = self?.Kit.Image;
            }
            return new LinkPreview(
                title,
                facts.Count > 0 ? string.Join(" · ", facts) : null,
                IsHttps(image) ? image : null,
                LargeImage: true);
        }

        private LinkPreview? ForProfile(string input)
        {
            var (steamId64, vanity) = SteamProfile.ParseSteamInput(input);
            if (steamId64 == null && vanity == null)
            {
                return null;
            }

            var profile = _profiles.Peek(steamId64, vanity);
            if (profile == null || string.IsNullOrWhiteSpace(profile.Persona))
            {
                // Nothing known about this profile without asking Steam, and the text of the link
                // is not a name: echoing it into a card would let anyone caption a link to this
                // site with words of their choosing.
                return null;
            }

            var since = profile.SinceYear is int year ? $" On Steam since {year}." : "";
            return new LinkPreview(
                $"{profile.Persona.Trim()}'s CS2 inventory",
                Contents(profile.SteamId is ulong id ? InventorySummary.Peek(_cache, id) : null)
                    + "Floats, patterns, stickers and prices for every skin in this inventory." + since,
                IsHttps(profile.Avatar) ? profile.Avatar : null,
                LargeImage: false);
        }

        // "41 items worth about $28,123. " - first, because a preview is cut short and this is the
        // part that is about this inventory and no other. "About": the value is a sum of estimates,
        // over the items that have one. Nothing when the inventory has not been built lately.
        private static string Contents(InventorySummary? summary)
        {
            if (summary == null || summary.Items <= 0)
            {
                return "";
            }
            var items = Count(summary.Items, "item");
            if (summary.ValueCents <= 0)
            {
                return items + ". ";
            }
            // Cents below $100, where they are some of the figure; whole dollars above.
            var dollars = summary.ValueCents / 100m;
            var worth = dollars.ToString(dollars < 100 ? "N2" : "N0", CultureInfo.InvariantCulture);
            return $"{items} worth about ${worth}. ";
        }

        private static string Count(int n, string noun) =>
            n == 1 ? $"1 {noun}" : $"{n} {noun}{(noun.EndsWith("ch", StringComparison.Ordinal) ? "es" : "s")}";

        private static bool IsHttps(string? url) =>
            !string.IsNullOrEmpty(url) && url.StartsWith("https://", StringComparison.Ordinal);

        public void Dispose() => _budget.Dispose();
    }
}
