namespace CSGOSkinAPI.Services
{
    // Background cache warmer: when a single-item lookup misses the DB, the owner's whole
    // inventory becomes interesting - wild inspect links tend to come in clusters from one
    // inventory (trade threads, showcases). This fetches that inventory once, decodes each
    // item's embedded certificate locally (see docs/inventory-endpoint-cert.md), and
    // persists the results, so follow-up lookups become DB hits with zero GC traffic.
    //
    // Every fetch goes through the process-wide SteamEgressGate at Background priority: the warmer
    // takes the gate only when it is free and no viewer is waiting on it, and skips the warm
    // entirely while Steam has us paused. The gate is optional only so the direct-construction
    // tests that predate it keep their shape; production always passes one.
    public class InventoryWarmService(IHttpClientFactory httpClientFactory, DatabaseService dbService,
        ILogger<InventoryWarmService> logger, SteamEgressGate? egress = null) : BackgroundService
    {
        // One warm per owner per cooldown: a burst of misses for the same inventory should
        // cost a single fetch, and a stale link whose item left the inventory will never
        // become warmable no matter how often we retry.
        private static readonly TimeSpan WarmCooldown = TimeSpan.FromHours(24);

        // The cooldown for an owner whose inventory was fetched and then could not be stored. That
        // is a failure of ours, not of Steam's or the inventory's: nothing about it says the next
        // attempt will fail, and a day is a long time to leave a fetch that succeeded with nothing
        // to show for it. Still a wait, because trying again costs Steam another request.
        private static readonly TimeSpan UnsavedWarmCooldown = TimeSpan.FromMinutes(15);

        // The owners that applies to. Only the drain loop reads or writes it, one warm at a time.
        // It is forgotten on a restart, and those owners then wait out the ordinary cooldown.
        private readonly HashSet<ulong> _unsaved = [];

        // Drop-on-full keeps a flood of misses from queueing unbounded work; a dropped id
        // re-enqueues naturally the next time one of its items misses the cache.
        private readonly Channel<ulong> _queue = Channel.CreateBounded<ulong>(
            new BoundedChannelOptions(256) { FullMode = BoundedChannelFullMode.DropWrite });

        public void Enqueue(ulong steamid) => _queue.Writer.TryWrite(steamid);

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            // Serial on purpose: one steamcommunity.com fetch at a time stays well inside
            // its rate limits, and guarantees a burst of misses for one owner resolves as
            // one fetch (the first warm is recorded before the next dequeue checks the
            // cooldown).
            await foreach (var steamid in _queue.Reader.ReadAllAsync(stoppingToken))
            {
                try
                {
                    await WarmInventoryAsync(steamid, stoppingToken);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    logger.LogError(ex, "Inventory warm for {SteamId} failed", steamid);
                }
            }
        }

        private async Task WarmInventoryAsync(ulong steamid, CancellationToken cancellationToken)
        {
            var lastWarmed = await dbService.GetLastWarmAsync(steamid);
            var cooldown = _unsaved.Contains(steamid) ? UnsavedWarmCooldown : WarmCooldown;
            if (lastWarmed != null && DateTime.UtcNow - lastWarmed < cooldown)
            {
                return;
            }

            // Take the gate BEFORE arming the cooldown: a warm that never fetched must stay
            // warmable, or a busy minute would silence this owner for 24 hours.
            SteamEgressGate.Lease? lease = null;
            if (egress != null)
            {
                lease = await egress.TryAcquireAsync(EgressPriority.Background, cancellationToken);
                if (lease == null)
                {
                    logger.LogDebug(
                        "Inventory warm for {SteamId} skipped: Steam egress is busy or paused", steamid);
                    return;
                }
            }

            // Log the attempt before fetching so failures (private inventory, rate limit)
            // are throttled too instead of being retried on every subsequent miss.
            await dbService.RecordWarmAsync(steamid, 0);

            // Owned by this caller (see SteamInventoryDocument.FetchAsync). Everything read off it -
            // status, Retry-After, the body - happens below within this scope, so disposing at the
            // end of the method releases the buffered page as soon as it is parsed. The lease is
            // released as soon as the bytes are in hand; parsing them needs no gate.
            HttpResponseMessage response;
            try
            {
                response = await SteamInventoryDocument.FetchAsync(
                    httpClientFactory, steamid.ToString(), cancellationToken);
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
            {
                egress?.ReportFetch(null);
                throw;
            }
            finally
            {
                lease?.Dispose();
            }
            using var _ = response;
            egress?.ReportFetch((int)response.StatusCode, response.Headers.RetryAfter?.Delta);
            if (!response.IsSuccessStatusCode)
            {
                if (response.StatusCode == System.Net.HttpStatusCode.TooManyRequests)
                {
                    // Split rather than conditionally concatenated, for the same reason as the
                    // Skinport 429 in PriceService: Retry-After is optional and belongs in a field.
                    var retryAfter = response.Headers.RetryAfter?.Delta;
                    if (retryAfter is TimeSpan delay)
                    {
                        logger.LogWarning(
                            "Inventory warm for {SteamId}: Steam rate limited (429); Retry-After {RetryAfterSeconds:0}s",
                            steamid, delay.TotalSeconds);
                    }
                    else
                    {
                        logger.LogWarning(
                            "Inventory warm for {SteamId}: Steam rate limited (429)", steamid);
                    }
                }
                else
                {
                    logger.LogWarning(
                        "Inventory warm for {SteamId}: fetch failed with {StatusCode}",
                        steamid, response.StatusCode);
                }
                return;
            }

            // Shared with the /api/inventory endpoint (see SteamInventoryDocument): the fetch, the
            // deserialize, the two per-asset indexes and the walk over inspectable assets are the
            // same work for both, and the description lookup inside it is a dictionary hit rather
            // than the per-asset scan of the descriptions array this method used to do.
            using var body = await response.Content.ReadAsStreamAsync(cancellationToken);
            var document = SteamInventoryDocument.TryParse(body);
            if (document == null)
            {
                logger.LogDebug("Inventory warm for {SteamId}: empty or invalid inventory", steamid);
                return;
            }

            var decoded = new List<CEconItemPreviewDataBlock>();
            foreach (var (_, _, inspectLink) in document.InspectableAssets(steamid.ToString()))
            {
                // Only certificate-bearing items decode locally (directItem != null);
                // legacy S/A/D links parse but would need the GC, so they are skipped.
                // SaveItemWithExtrasAsync additionally guards the itemid==0 non-paint
                // types that cannot be keyed.
                //
                // Parsed here rather than in the shared walk because the endpoint parses the same
                // link under its own CSGOSkinAPI.InspectLinks logger, and a malformed link found
                // by the warmer belongs in this service's log, not that one.
                var directItem = InspectLink.ParseInspectUrl(inspectLink, logger)?.directItem;
                if (directItem != null && directItem.itemid != 0)
                {
                    decoded.Add(directItem);
                }
            }

            // Decoded first and written after, in one transaction: the write lock is then held for
            // the writes alone, not for the parsing in between them. One transaction is also all
            // or nothing, and the cooldown was armed before the fetch - so a write that fails
            // would otherwise leave this owner with nothing cached and nothing tried for a day.
            int cached;
            try
            {
                cached = await dbService.SaveItemsWithExtrasAsync(decoded);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _unsaved.Add(steamid);
                throw;
            }
            _unsaved.Remove(steamid);

            await dbService.RecordWarmAsync(steamid, cached);
            // Single count=2000 page, same as the inventory endpoint: a bigger inventory is warmed
            // only up to the first page. That's fine for a best-effort warmer, but note it.
            logger.LogInformation(
                "Inventory warm for {SteamId}: cached {CachedCount} of {AssetCount} items "
                + "(truncated at one page: {Truncated})",
                steamid, cached, document.Assets.Count, document.Truncated);
        }
    }
}
