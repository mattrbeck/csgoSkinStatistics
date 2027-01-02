using Microsoft.AspNetCore.Mvc.Filters;

namespace CSGOSkinAPI.Controllers
{
    [ApiController]
    [Route("api")]
    [EnableRateLimiting("api")]
    [InvalidModelStateAsError]
    public class SkinController(SteamService steamService, DatabaseService dbService, ConstDataService constDataService, IHttpClientFactory httpClientFactory, InventoryWarmService warmService, IMemoryCache cache, PriceService priceService, ILoggerFactory loggerFactory, SteamEgressGate egress, Microsoft.Extensions.Options.IOptions<InventorySnapshotOptions> snapshotOptions, SteamProfileService profiles, UsageCounts usage) : ControllerBase
    {
        // Everything this controller reports about its own work.
        private readonly ILogger _logger = loggerFactory.CreateLogger<SkinController>();

        // Malformed inspect links, which are a different kind of event and belong on a
        // different knob: they are not a fault of ours, the caller already has their answer
        // (a 400), their volume is set by whoever is calling rather than by anything the app
        // is doing, and the line carries up to LogSanitizer.MaxLoggedLength characters of the
        // caller's choosing. Sharing a category with the app's own diagnostics would mean muting
        // a flood of them costs you the diagnostics too. CSGOSkinAPI.RateLimiting exists for
        // exactly the same reason. Both are documented in appsettings.json.
        internal const string InspectLinkLogCategory = "CSGOSkinAPI.InspectLinks";
        private readonly ILogger _inspectLogger = loggerFactory.CreateLogger(InspectLinkLogCategory);

        // SteamID64 of the first individual account; anything below is not a profile id.
        private const ulong MinSteamId64 = 76561197960265729;

        // How long a fetched /api/inventory response stays served from memory. Short by design:
        // long enough to absorb a reload storm and repeat viewers, short enough that a user who
        // just traded sees the change within a few minutes. Paired with the byte-bounded
        // MemoryCache registered in Program.cs.
        private static readonly TimeSpan InventoryCacheTtl = TimeSpan.FromMinutes(5);

        // Brief negative caching so a reload storm during a Steam throttle (or against a private
        // profile) doesn't re-hit steamcommunity.com on every request and extend the IP ban.
        private static readonly TimeSpan NegativeInventoryCacheTtl = TimeSpan.FromSeconds(30);
        private static readonly TimeSpan RateLimitedInventoryCacheTtl = TimeSpan.FromSeconds(60);

        // A stale copy (the last good payload, served because Steam refused a fresh one) is cached
        // only briefly: long enough to absorb a reload storm, short enough that the next viewer
        // after Steam recovers gets a real fetch.
        private static readonly TimeSpan StaleInventoryCacheTtl = TimeSpan.FromSeconds(30);

        private const string RateLimitedMessage =
            "Steam is rate limiting inventory requests right now. Please try again in a minute.";
        private const string NoGameCoordinatorMessage =
            "This server is running without Steam accounts, so it can only look up self-contained inspect links.";
        private const string BusyMessage =
            "Steam lookups are busy right now. Please try again in a few seconds.";
        private const string UnresolvedMessage = "Unable to resolve Steam ID or inventory";
        private const string ConnectFailedMessage = "Failed to connect to Steam API";

        // The status for "Steam failed us": it answered with an error, with something unreadable,
        // too late, or not at all. 502 and 504 are the precise names for those and are deliberately
        // not used. A CDN or reverse proxy in front of an origin treats the origin's own 502 and
        // 504 as its to report, and the common ones replace the response with their error page -
        // which throws away the `error` text that is the whole of what the page shows a viewer.
        // 503 is passed along as it is, body included, and is no less true: the service this
        // endpoint depends on is unavailable, and trying again later is the right response.
        private const int UpstreamFailureStatus = StatusCodes.Status503ServiceUnavailable;

        // Single-flight per resolved SteamId64: the first viewer of an uncached inventory does the
        // fetch while any concurrent viewers wait on this gate and then read the freshly-cached
        // result, instead of all K stampeding steamcommunity.com at once. Keyed by the "inv:{id}"
        // cache key; a gate is dropped once released and idle, so the dictionary stays bounded.
        private static readonly ConcurrentDictionary<string, SemaphoreSlim> InventoryFetchGates = new();

        // A cached inventory failure, and when it is expected to have passed if that is known.
        private sealed record NegativeInventory(int StatusCode, string Error, DateTimeOffset? RetryAt = null);

        // A cached inventory: the exact response bytes, and until when this server will go on
        // serving them. `Stale` marks a last-good copy served because Steam refused a fresh one.
        private sealed record CachedInventory(byte[] Body, DateTimeOffset ServedUntil, bool Stale);

        // Who asked is the caller's own word, which is good enough to count by: the inventory page
        // names itself (inventory.js), and a browser says of a page's request to its own server that
        // it is one. Safari only does since 16.4; before that, its visitors count as the API.
        private string Asker => Request.Headers["X-Lookup"] == "inventory" ? "inventory"
            : Request.Headers["Sec-Fetch-Site"] == "same-origin" ? "page" : "api";

        private void CountLookup(string answer, CEconItemPreviewDataBlock? item = null)
        {
            var asker = Asker;
            usage.Count($"{asker}.{answer}");
            if (item != null && asker == "page" && constDataService.ResolveSkinImage(item.defindex, item.paintindex) != "")
            {
                usage.CountSkin(item.defindex, item.paintindex);
            }
        }

        [HttpGet]
        public async Task<IActionResult> GetSkinData([FromQuery] string? url,
            [FromQuery] ulong s = 0, [FromQuery] ulong a = 0,
            [FromQuery] ulong d = 0, [FromQuery] ulong m = 0)
        {
            // Unhandled exceptions bubble to the global handler in Program.cs (generic 500).
            if (!string.IsNullOrEmpty(url))
            {
                // ParseInspectUrl has already logged the failure, with the URL as a field and
                // under the inspect-link category; a second line here would say strictly less
                // about the same request.
                var parsed = InspectLink.ParseInspectUrl(url, _inspectLogger);
                if (parsed == null)
                {
                    CountLookup("unreadable");
                    return BadRequest(new { error = "Invalid inspect URL format" });
                }

                (s, a, d, m, var directItem) = parsed.Value;

                if (directItem != null)
                {
                    CountLookup("certificate", directItem);
                    return Ok(ItemResponse.CreateResponse(directItem, constDataService, priceService, s, a, d, m));
                }
            }

            // Cache hit is authoritative for the item's config: an itemid encodes an
            // immutable config. Any mutation (sticker/keychain applied or removed, name tag,
            // etc.) mints a brand-new itemid in the GC, so the row we stored for this id can
            // never disagree with the live item's config. (The StatTrak kill count and
            // inventory slot do drift under a fixed itemid; we persist the kill count, so a
            // cache hit may report a count slightly behind the live one - acceptable, and far
            // better than none. A hex cert link decodes fresh and is always current. See
            // docs/inventory-endpoint-cert.md, "applying a sticker mints a new itemid".)
            var existingItem = await dbService.GetItemAsync(a);
            if (existingItem != null)
            {
                CountLookup("cache", existingItem);
                return Ok(ItemResponse.CreateResponse(existingItem, constDataService, priceService, s, a, d, m));
            }

            // A classic S-form link that missed the cache still goes through the GC below,
            // but it also tells us whose inventory the wild link points into. Queue a
            // background warm of that whole inventory (cert decode, no GC traffic) so
            // follow-up lookups of the owner's other items become DB hits. M-form market
            // links carry no owner id, so they can't be warmed.
            if (s >= MinSteamId64)
            {
                _logger.LogDebug(
                    "Cache miss for item {ItemId}; queueing inventory warm for owner {SteamId}", a, s);
                warmService.Enqueue(s);
            }

            // An itemid (a) of 0 - or a request naming neither an owner (s) nor a market listing (m)
            // - can't identify an item to the GC. Worse, a==0 pollutes SteamService's pending-request
            // map (keyed by itemid), where any unrelated null-iteminfo response resolves key 0.
            // Reject before touching the GC.
            if (a == 0 || (s == 0 && m == 0))
            {
                CountLookup("unreadable");
                return BadRequest(new { error = "Invalid inspect parameters" });
            }

            // RequestAborted, so a lookup whose page has been closed or cancelled gives up its place
            // in the Game Coordinator's one-a-second line instead of spending a send on nobody. A
            // cancellation here surfaces as the framework's own 499; nothing is written or stored.
            CEconItemPreviewDataBlock? itemInfo;
            try
            {
                itemInfo = await steamService.GetItemInfoAsync(s, a, d, m, HttpContext.RequestAborted);
            }
            catch (GameCoordinatorBusyException)
            {
                CountLookup("game_coordinator_failed");
                return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = BusyMessage });
            }
            catch (GameCoordinatorUnavailableException)
            {
                // Running without Steam accounts (a development machine, or fixture mode). The
                // certificate and cache paths above answered everything they could.
                CountLookup("game_coordinator_failed");
                return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = NoGameCoordinatorMessage });
            }
            if (itemInfo == null)
            {
                CountLookup("game_coordinator_failed");
                _logger.LogWarning("Steam GC returned no item for itemid {ItemId}", a);
                return NotFound(new { error = "Steam GC did not return an item" });
            }

            CountLookup("game_coordinator", itemInfo);
            await dbService.SaveItemWithExtrasAsync(itemInfo);
            return Ok(ItemResponse.CreateResponse(itemInfo, constDataService, priceService, s, a, d, m));
        }

        // `steamid` is deliberately nullable. A non-nullable string parameter on an [ApiController]
        // is implicitly [Required], so MVC would reject a missing/blank value with an RFC-9110
        // ProblemDetails body *before* this action runs - the one error on this endpoint with no
        // `error` field, and one the guard below could never reach. Nullable hands the decision back
        // here; IsNullOrWhiteSpace (not IsNullOrEmpty) keeps rejecting the all-whitespace value that
        // the implicit RequiredAttribute used to catch, so "   " never reaches a Steam lookup.
        [HttpGet("inventory")]
        public async Task<IActionResult> GetInventoryData([FromQuery] string? steamid)
        {
            var answer = await AnswerInventoryAsync(steamid);
            if (Asker == "page" && OutcomeOf(answer) is string outcome)
            {
                usage.Count($"profile.{outcome}");
            }
            return answer;
        }

        // What an answer came to, for the count; null for a viewer who left before there was one.
        private string? OutcomeOf(IActionResult answer) => answer switch
        {
            FileContentResult => _servedStale ? "older_copy" : "opened",
            ObjectResult { StatusCode: StatusCodes.Status400BadRequest } => "unreadable",
            ObjectResult { StatusCode: StatusCodes.Status403Forbidden } => "private",
            ObjectResult { StatusCode: StatusCodes.Status404NotFound, Value: ErrorBody { Error: UnresolvedMessage } } => "not_found",
            ObjectResult { StatusCode: StatusCodes.Status404NotFound } => "empty",
            ObjectResult { Value: ErrorBody { Error: RateLimitedMessage or BusyMessage } } => "refused",
            ObjectResult => "failed",
            _ => null,
        };
        private bool _servedStale;

        // { "error": "..." }, as everywhere else here, in a form OutcomeOf can read.
        private sealed record ErrorBody(string Error);

        private async Task<IActionResult> AnswerInventoryAsync(string? steamid)
        {
            SemaphoreSlim? gate = null;
            string? gateKey = null;
            var acquired = false;
            // The resolved id, kept outside the try so the transport-failure catches below can
            // look for a stale copy. Zero until resolution succeeds; gateKey doubles as the cache
            // key for the same reason (it is assigned the moment the fetch path is entered).
            ulong resolvedId = 0;
            // Nothing this action answers may be kept by a browser or a proxy unless it says so:
            // a failure is true only for the moment, and a stale copy should be asked for again.
            // The one exception - a fresh inventory - sets its own lifetime in ServeInventory.
            Response.Headers.CacheControl = "no-store";
            try
            {
                if (string.IsNullOrWhiteSpace(steamid))
                {
                    return BadRequest(new ErrorBody("Steam ID is required"));
                }

                var (resolvedSteamId, failedLookup) = await ResolveSteamIdAsync(steamid);
                if (failedLookup != null)
                {
                    // The vanity could not be turned into an id. Why decides the answer: nobody
                    // owning it is the caller's 404, where Steam failing to say is a 5xx of ours -
                    // and holding back from Steam is "try again", not "unable to resolve".
                    return failedLookup.Status == ProfileLookupStatus.NotFound
                        ? NotFound(new ErrorBody(UnresolvedMessage))
                        : ProfileLookupFailure(failedLookup);
                }
                if (resolvedSteamId == null)
                {
                    // Neither an id nor anything that could be a vanity: the request is malformed.
                    return BadRequest(new ErrorBody(UnresolvedMessage));
                }

                var steamId = resolvedSteamId.Value;
                resolvedId = steamId;
                steamid = steamId.ToString(); // Use resolved SteamId64 for inventory URL

                // Serve a recent copy (or a recent failure) without touching Steam. Keyed by resolved
                // SteamId64 so a vanity URL and the raw id (which resolve to the same account) share
                // one entry.
                var cacheKey = $"inv:{steamId}";
                var cached = InventoryFromCache(cacheKey);
                if (cached != null)
                {
                    return cached;
                }

                // Single-flight the fetch so K concurrent first-viewers don't all stampede Steam.
                gate = InventoryFetchGates.GetOrAdd(cacheKey, _ => new SemaphoreSlim(1, 1));
                gateKey = cacheKey;
                // The two waits below - for another viewer's fetch of this same inventory, and for
                // a turn at Steam - end if this viewer goes away. The fetch itself does not: by
                // then the turn is spent, and its result is the next viewer's cache hit.
                var aborted = HttpContext.RequestAborted;
                await gate.WaitAsync(aborted);
                acquired = true;

                // Re-check now we hold the gate: a concurrent first-viewer may have just populated it.
                cached = InventoryFromCache(cacheKey);
                if (cached != null)
                {
                    return cached;
                }

                _logger.LogDebug("Fetching inventory for {SteamId} from {InventoryUrl}",
                    steamId, SteamInventoryDocument.BuildUrl(steamid));

                // Steam has told this server to stop (a recent 429). Don't queue and don't fetch -
                // every request made while banned extends the ban. Answer from the last good copy
                // if there is one, otherwise with the same answer a fresh 429 would have produced.
                if (egress.PausedUntil != null)
                {
                    return await SteamThrottledAsync(steamId, cacheKey);
                }

                // The process-wide gate: one inventory fetch at a time, spaced apart, with a bounded
                // queue. A null lease means the queue is full or the wait ran out; that is not
                // negative-cached, because the next viewer may well find the queue drained.
                var lease = await egress.TryAcquireAsync(EgressPriority.Interactive, aborted);
                if (lease == null)
                {
                    return await StaleOrFailureAsync(steamId, cacheKey,
                        StatusCodes.Status503ServiceUnavailable, BusyMessage, null);
                }

                // Owned by this caller (see SteamInventoryDocument.FetchAsync): the body is already
                // buffered, and nothing below reads the response past SteamInventoryDocument.TryParse, so the
                // `using` frees the buffered content at the end of this block without shortening a
                // lifetime anything still needs. The lease is released the moment the bytes are in
                // hand - parsing and pricing them needs no gate.
                HttpResponseMessage response;
                try
                {
                    response = await SteamInventoryDocument.FetchAsync(httpClientFactory, steamid);
                }
                finally
                {
                    lease.Dispose();
                }
                using var _ = response;
                egress.ReportFetch((int)response.StatusCode, response.Headers.RetryAfter?.Delta);
                if (!response.IsSuccessStatusCode)
                {
                    if (response.StatusCode == System.Net.HttpStatusCode.TooManyRequests)
                    {
                        // Steam is throttling this server's IP for the inventory endpoint. Surface it
                        // loudly in the logs so the throttle is visible, with the two details that
                        // tell a header rejection (body `null`, no Retry-After, first request) from a
                        // volume ban (Retry-After present, after a burst).
                        var retryAfter = response.Headers.RetryAfter?.Delta;
                        var bodyBytes = response.Content.Headers.ContentLength;
                        if (retryAfter is TimeSpan retryDelay)
                        {
                            _logger.LogWarning(
                                "Steam inventory rate limited (429) for {SteamId}; Retry-After {RetryAfterSeconds:0}s; body {BodyBytes} bytes",
                                steamId, retryDelay.TotalSeconds, bodyBytes);
                        }
                        else
                        {
                            _logger.LogWarning(
                                "Steam inventory rate limited (429) for {SteamId}; no Retry-After; body {BodyBytes} bytes",
                                steamId, bodyBytes);
                        }
                        return await SteamThrottledAsync(steamId, cacheKey);
                    }
                    if (response.StatusCode == System.Net.HttpStatusCode.Forbidden)
                    {
                        // Steam's own answer for an inventory its owner has not made public, passed
                        // on as what it is: the request was fine and will not be served.
                        return CacheInventoryFailure(cacheKey, StatusCodes.Status403Forbidden,
                            "Inventory is private or user does not exist", NegativeInventoryCacheTtl);
                    }
                    _logger.LogWarning(
                        "Steam inventory fetch for {SteamId} failed: {StatusCode} {StatusName}",
                        steamId, (int)response.StatusCode, response.StatusCode);
                    // A 5xx or anything else unexpected from Steam is its problem, not this
                    // inventory's, so the last good copy is a better answer than the error - and
                    // the error, when there is no copy, is Steam's failure rather than a bad request.
                    return await StaleOrFailureAsync(steamId, cacheKey, UpstreamFailureStatus,
                        $"Failed to fetch inventory: {response.StatusCode}", NegativeInventoryCacheTtl);
                }

                // FetchAsync buffered the whole body, so this is a read-only view over that buffer -
                // no copy - and seekable, which is what makes Length safe to ask.
                using var jsonContent = await response.Content.ReadAsStreamAsync();
                if (jsonContent.Length == 0)
                {
                    return CacheInventoryFailure(cacheKey, UpstreamFailureStatus,
                        "Empty response from Steam API", NegativeInventoryCacheTtl);
                }

                // Stitching Steam's three parallel arrays into one inspect link per copy is shared
                // with InventoryWarmService - see SteamInventoryDocument for the shape of the
                // response, what the link template's placeholders mean, and why the description
                // index is keyed on (classid, instanceid).
                var inventory = SteamInventoryDocument.TryParse(jsonContent, out var empty);
                if (inventory == null)
                {
                    // Well-formed JSON we cannot show (a body that is not JSON at all is the
                    // JsonException below). With no assets in it, it is how Steam describes an
                    // account that owns no CS2 items: there is no inventory here, 404. With assets
                    // but nothing describing them, Steam sent half a page: an upstream failure.
                    return CacheInventoryFailure(cacheKey,
                        empty ? StatusCodes.Status404NotFound : UpstreamFailureStatus,
                        "Invalid inventory data or inventory is empty", NegativeInventoryCacheTtl);
                }

                // The per-item projection - tags, the StatTrak score line, prices, the batched
                // item-cache read - lives in InventoryItemResponse, next to the /api projection it
                // shares BuildPrice and CreateResponse with. It gets this controller's inspect-link
                // logger because a malformed link found while serving a request belongs in
                // CSGOSkinAPI.InspectLinks, not in the warmer's log.
                var (csgoItems, valueCents) = await InventoryItemResponse.BuildItemsAsync(
                    inventory, steamid, dbService, constDataService, priceService, _inspectLogger);
                // For a link to this inventory pasted somewhere in the next few minutes.
                InventorySummary.Remember(cache, steamId, new InventorySummary(csgoItems.Count, valueCents));

                // Profile info (avatar, persona, trade-ban) is fetched separately by the browser
                // via /api/profile so item rendering never waits on Steam's profile feed.
                //
                // We fetch a single count=2000 page, so an inventory larger than that comes back
                // capped while `total` still reports the full count. Flag that so the UI doesn't
                // present the capped view as complete. (See L2 in the audit; full pagination is the
                // fuller fix.)
                var result = new
                {
                    total = inventory.Total,
                    truncated = inventory.Truncated,
                    success = 1,
                    steamid = steamId.ToString(),
                    // Said once here rather than on every item's price.
                    currency = PriceService.Currency,
                    price_source = ItemResponse.PriceSource,
                    csgo_items = csgoItems
                };

                _logger.LogDebug(
                    "Successfully parsed {ParsedCount} CS2 items from {TotalCount} total items",
                    csgoItems.Count, inventory.Total);

                // Cache the exact bytes we return, keyed by resolved SteamId64. Size is the byte
                // length so the MemoryCache's byte SizeLimit bounds total memory; expires after
                // InventoryCacheTtl so idle entries free themselves.
                var payload = JsonSerializer.SerializeToUtf8Bytes(result);
                var fresh = new CachedInventory(payload, DateTimeOffset.UtcNow + InventoryCacheTtl, Stale: false);
                cache.Set(cacheKey, fresh, new MemoryCacheEntryOptions
                {
                    Size = payload.Length,
                    AbsoluteExpiration = fresh.ServedUntil,
                });

                // Keep this as the last good copy for when Steam next refuses. Best-effort: a
                // snapshot that fails to write must not fail the response it is a copy of.
                try
                {
                    var snapshots = snapshotOptions.Value;
                    await dbService.SaveInventorySnapshotAsync(steamId, payload, snapshots.RetentionDays, snapshots.MaxRows);
                }
                catch (SqliteException ex)
                {
                    _logger.LogWarning(ex, "Could not store the inventory snapshot for {SteamId}", steamId);
                }
                return ServeInventory(fresh);
            }
            catch (OperationCanceledException) when (HttpContext.RequestAborted.IsCancellationRequested)
            {
                // The viewer left while waiting. Not a Steam failure, so nothing is reported to the
                // egress gate; the status is the conventional "client closed request", for the log.
                return StatusCode(StatusCodes.Status499ClientClosedRequest);
            }
            catch (TaskCanceledException)
            {
                egress.ReportFetch(null);
                if (gateKey != null && await TryServeStaleAsync(resolvedId, gateKey) is IActionResult staleAfterTimeout)
                {
                    return staleAfterTimeout;
                }
                return StatusCode(UpstreamFailureStatus,
                    new ErrorBody("Request timed out while fetching inventory"));
            }
            catch (HttpRequestException ex)
            {
                _logger.LogWarning(ex, "HTTP error fetching inventory");
                egress.ReportFetch(null);
                if (gateKey != null && await TryServeStaleAsync(resolvedId, gateKey) is IActionResult staleAfterError)
                {
                    return staleAfterError;
                }
                return StatusCode(UpstreamFailureStatus, new ErrorBody(ConnectFailedMessage));
            }
            catch (JsonException ex)
            {
                _logger.LogWarning(ex, "JSON parsing error reading the Steam inventory response");
                return StatusCode(UpstreamFailureStatus, new ErrorBody("Invalid response from Steam API"));
            }
            // Anything else bubbles to the global handler in Program.cs (generic 500). Note the
            // network-failure catches above intentionally don't negative-cache: a transient blip
            // should let the next request retry, not be pinned as an error for 30s.
            finally
            {
                if (acquired && gate != null)
                {
                    gate.Release();
                    // Drop the gate once it's fully released and idle, to bound the dictionary. The
                    // key-and-value TryRemove overload only removes if it's still this same gate.
                    if (gate.CurrentCount == 1 && gateKey != null)
                    {
                        InventoryFetchGates.TryRemove(new KeyValuePair<string, SemaphoreSlim>(gateKey, gate));
                    }
                }
            }
        }

        // Returns a cached inventory response - the raw bytes (positive) or a stored failure
        // (negative) - or null when nothing is cached for this key.
        private IActionResult? InventoryFromCache(string cacheKey)
        {
            if (cache.TryGetValue(cacheKey, out object? entry))
            {
                if (entry is CachedInventory inventory) return ServeInventory(inventory);
                if (entry is NegativeInventory neg) return InventoryFailure(neg);
            }
            return null;
        }

        // A fresh inventory may be kept by the browser that asked for it for exactly as long as this
        // server would go on answering with the same bytes - so a reload, or coming back to a
        // profile, costs no request at all, and no copy outlives the one here. `private`: the
        // limit and the freshness are per viewer, and a shared cache has no business holding it.
        // This replaced a sessionStorage copy in the page, which re-serialized the whole payload
        // on the main thread and gave up at the storage quota - on exactly the large inventories
        // that most needed it.
        private FileContentResult ServeInventory(CachedInventory inventory)
        {
            _servedStale = inventory.Stale;
            if (!inventory.Stale)
            {
                var seconds = (long)Math.Floor((inventory.ServedUntil - DateTimeOffset.UtcNow).TotalSeconds);
                if (seconds > 0)
                {
                    Response.Headers.CacheControl = $"private, max-age={seconds}";
                }
            }
            return File(inventory.Body, "application/json");
        }

        // Caches an inventory failure briefly and returns it, so a reload storm during a throttle
        // isn't re-fetched from Steam on every request. Size is a small constant (the MemoryCache is
        // byte-bounded); the entry expires after ttl.
        private IActionResult CacheInventoryFailure(string cacheKey, int statusCode, string error, TimeSpan ttl,
            DateTimeOffset? retryAt = null)
        {
            var failure = new NegativeInventory(statusCode, error, retryAt);
            cache.Set(cacheKey, failure, new MemoryCacheEntryOptions
            {
                Size = 64,
                AbsoluteExpirationRelativeToNow = ttl,
            });
            return InventoryFailure(failure);
        }

        // A failure as a response. One with a known end says so in Retry-After, counted from now
        // each time it is served, so a cached copy never repeats a wait that has partly run.
        private ObjectResult InventoryFailure(NegativeInventory failure)
        {
            if (failure.RetryAt is DateTimeOffset retryAt)
            {
                var seconds = Math.Max(1, (long)Math.Ceiling((retryAt - DateTimeOffset.UtcNow).TotalSeconds));
                Response.Headers.RetryAfter = seconds.ToString(CultureInfo.InvariantCulture);
            }
            return StatusCode(failure.StatusCode, new ErrorBody(failure.Error));
        }

        // Steam is refusing this server's inventory fetches: the last good copy if there is one,
        // otherwise a failure of Steam's like any other (see UpstreamFailureStatus), with when to
        // come back. This was a 429, which tells the caller that THEY asked too often; they did
        // not - one viewer's first request gets this when the server as a whole has been told to
        // stop - and a client that backs off on its own 429s would be backing off for nothing.
        // The wait is the gate's pause when it holds one (Steam's own Retry-After, or the default),
        // and otherwise how long this answer is cached, after which a request is tried again.
        private Task<IActionResult> SteamThrottledAsync(ulong steamId, string cacheKey)
        {
            var retryAt = egress.PausedUntil ?? DateTimeOffset.UtcNow + RateLimitedInventoryCacheTtl;
            return StaleOrFailureAsync(steamId, cacheKey,
                UpstreamFailureStatus, RateLimitedMessage, RateLimitedInventoryCacheTtl, retryAt);
        }

        // The last good copy of this inventory if one is stored, otherwise the failure - cached
        // for `ttl` when one is given, returned uncached when null (the "busy" case, which the
        // next viewer may not hit at all).
        private async Task<IActionResult> StaleOrFailureAsync(ulong steamId, string cacheKey,
            int statusCode, string error, TimeSpan? ttl, DateTimeOffset? retryAt = null)
        {
            var stale = await TryServeStaleAsync(steamId, cacheKey);
            if (stale != null)
            {
                return stale;
            }
            return ttl is TimeSpan cacheFor
                ? CacheInventoryFailure(cacheKey, statusCode, error, cacheFor, retryAt)
                : InventoryFailure(new NegativeInventory(statusCode, error, retryAt));
        }

        // Serves the stored snapshot with `stale: true` and `fetched_at` added, so the page can say
        // how old it is, and caches those bytes briefly under the same key as a fresh copy would
        // use. Null when there is no snapshot. The stored bytes are the exact response of an
        // earlier success - possibly one from before a field was dropped or renamed, which is why
        // the page keeps reading the older names (icon_url_large) alongside the current ones.
        private async Task<IActionResult?> TryServeStaleAsync(ulong steamId, string cacheKey)
        {
            var snapshot = await dbService.GetInventorySnapshotAsync(steamId);
            if (snapshot == null)
            {
                return null;
            }

            var (payload, fetchedAt) = snapshot.Value;
            var node = System.Text.Json.Nodes.JsonNode.Parse(payload)!.AsObject();
            node["stale"] = true;
            node["fetched_at"] = fetchedAt.ToString("o");
            var bytes = JsonSerializer.SerializeToUtf8Bytes(node);
            var stale = new CachedInventory(bytes, DateTimeOffset.UtcNow + StaleInventoryCacheTtl, Stale: true);
            cache.Set(cacheKey, stale, new MemoryCacheEntryOptions
            {
                Size = bytes.Length,
                AbsoluteExpiration = stale.ServedUntil,
            });
            _logger.LogInformation(
                "Serving the stale inventory copy for {SteamId} fetched at {FetchedAt}", steamId, fetchedAt);
            return ServeInventory(stale);
        }

        // Nullable, and whitespace-rejecting, for the same reason as GetInventoryData above.
        [HttpGet("profile")]
        public async Task<IActionResult> GetProfile([FromQuery] string? steamid)
        {
            if (string.IsNullOrWhiteSpace(steamid))
            {
                return BadRequest(new { error = "Steam ID is required" });
            }

            var (steamId64, vanity) = SteamProfile.ParseSteamInput(steamid);
            if (steamId64 == null && vanity == null)
            {
                return BadRequest(new { error = "Unable to determine profile for the given Steam ID" });
            }

            // SteamProfileService owns the fetch: cached, shared with the vanity resolve that
            // /api/inventory makes for the same page view, and bounded process-wide. A failure of
            // the feed is an upstream failure rather than a bug in this server, so each one answers
            // in the house error shape instead of bubbling to the global handler's generic 500.
            var lookup = await profiles.GetAsync(steamId64, vanity);
            if (lookup.Status != ProfileLookupStatus.Found)
            {
                return ProfileLookupFailure(lookup);
            }
            var profile = lookup.Profile!;

            return Ok(new
            {
                success = 1,
                steamid = profile.SteamId.ToString(),
                // The canonical value for the location hash: prefer the vanity name when the
                // profile has one (friendlier, round-trips back to /id/<vanity>), else the id64.
                hash = string.IsNullOrEmpty(profile.CustomUrl) ? profile.SteamId.ToString() : profile.CustomUrl,
                persona_name = profile.Persona,
                avatar = profile.Avatar,
                trade_ban_state = profile.TradeBanState,
                limited_account = profile.LimitedAccount,
                since_year = profile.SinceYear,
                // Prefer the vanity URL (/id/<vanity>) when the profile exposes one; Steam omits
                // customURL for some profiles, so fall back to the /profiles/<id64> form.
                profile_url = string.IsNullOrEmpty(profile.CustomUrl)
                    ? $"https://steamcommunity.com/profiles/{profile.SteamId}"
                    : $"https://steamcommunity.com/id/{profile.CustomUrl}"
            });
        }

        // The SteamId64 an input names, resolving a vanity through the profile feed when it is one.
        // `Failed` is the profile lookup that could not turn a vanity into an id; both null means
        // the input is not an id and could not be a vanity either.
        private async Task<(ulong? SteamId, ProfileLookup? Failed)> ResolveSteamIdAsync(string input)
        {
            var (steamId64, vanity) = SteamProfile.ParseSteamInput(input);
            if (steamId64 != null) return (steamId64, null);
            if (vanity == null) return (null, null);

            var lookup = await profiles.GetAsync(null, vanity);
            if (lookup.Status == ProfileLookupStatus.Found)
            {
                return (lookup.Profile!.SteamId, null);
            }
            if (lookup.Status != ProfileLookupStatus.Busy)
            {
                _logger.LogWarning(
                    "Failed to resolve custom URL '{Vanity}' to SteamId64 ({LookupStatus})",
                    LogSanitizer.ForLog(vanity), lookup.Status);
            }
            return (null, lookup);
        }

        // A profile lookup that did not find a profile, as a response. The status says whose
        // failure it was: 404 when Steam answered and there is no such profile, and 503 when Steam
        // answered badly, too late or not at all (see UpstreamFailureStatus) or when this server
        // chose not to ask. The page reads the `error` text and never the number; the number is
        // for whoever is watching the logs or calling the API, to whom "400" used to mean all of
        // these.
        private ObjectResult ProfileLookupFailure(ProfileLookup lookup) => lookup.Status switch
        {
            ProfileLookupStatus.UpstreamError => StatusCode(UpstreamFailureStatus,
                new ErrorBody($"Failed to fetch profile: {lookup.UpstreamStatus}")),
            ProfileLookupStatus.TimedOut => StatusCode(UpstreamFailureStatus,
                new ErrorBody("Request timed out while fetching profile")),
            ProfileLookupStatus.Unreachable => StatusCode(UpstreamFailureStatus,
                new ErrorBody(ConnectFailedMessage)),
            ProfileLookupStatus.Busy => StatusCode(StatusCodes.Status503ServiceUnavailable,
                new ErrorBody(BusyMessage)),
            _ => NotFound(new ErrorBody("Unable to resolve Steam profile")),
        };
    }

    // Every error this API returns is a status code plus a JSON `{ "error": "..." }` body - except
    // the ones model binding produces, which never reach an action at all. [ApiController] installs
    // its own filter (order -2000) that turns invalid model state into an RFC-9110 ProblemDetails:
    // a different content type and a body with no `error` field, on the very same endpoints. That
    // is what made `/api?a=abc` answer in one shape while `/api?a=0` answered in another.
    //
    // This filter runs ahead of that one and short-circuits with the house shape, so a caller has
    // exactly one error body to parse. The remaining way to trip it on this controller is an
    // unparseable numeric parameter on /api (`s`, `a`, `d`, `m`) - `steamid` and `url` are nullable,
    // so a missing value binds to null and the action's own guard answers.
    internal sealed class InvalidModelStateAsErrorAttribute : ActionFilterAttribute
    {
        // [ApiController]'s ModelStateInvalidFilter sits at -2000; a lower order runs first, and
        // setting a Result there short-circuits the rest of the pipeline.
        private const int BeforeApiControllerModelStateFilter = -2100;

        public InvalidModelStateAsErrorAttribute() => Order = BeforeApiControllerModelStateFilter;

        public override void OnActionExecuting(ActionExecutingContext context)
        {
            if (context.ModelState.IsValid)
            {
                return;
            }

            // Name the parameter so the caller can fix the request. The key comes from our own
            // action signature, but it is checked rather than trusted: nothing that isn't a plain
            // identifier is echoed back into a response body.
            var key = context.ModelState.FirstOrDefault(entry => entry.Value?.Errors.Count > 0).Key;
            var namesAParameter = !string.IsNullOrEmpty(key) && key.Length <= 64
                && key.All(c => char.IsAsciiLetterOrDigit(c) || c == '_');

            context.Result = new BadRequestObjectResult(new
            {
                error = namesAParameter
                    ? $"Invalid value for parameter '{key}'"
                    : "Invalid request parameters",
            });
        }
    }
}
