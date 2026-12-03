using Microsoft.Extensions.Options;

namespace CSGOSkinAPI.Services
{
    public enum ProfileLookupStatus
    {
        // The feed answered with a profile.
        Found,
        // The feed answered 200 with no steamID64 in it - Steam's reply for a vanity nobody owns.
        NotFound,
        // The feed answered with a non-success status, carried in UpstreamStatus.
        UpstreamError,
        // The fetch ran past its timeout.
        TimedOut,
        // The fetch failed at the transport level, or the body was over the size cap.
        Unreachable,
        // We chose not to ask: the outbound budget is spent, or Steam recently said 429.
        Busy,
    }

    internal sealed record ProfileLookup(
        ProfileLookupStatus Status,
        SteamProfile.ProfileInfo? Profile = null,
        System.Net.HttpStatusCode? UpstreamStatus = null);

    // Every read of steamcommunity.com's profile XML feed (`/profiles/<id64>/?xml=1` and
    // `/id/<vanity>/?xml=1`), which answers two questions for us: "which SteamId64 is this vanity
    // name" for /api/inventory, and "who is this" (persona, avatar, trade ban) for /api/profile.
    //
    // Both used to fetch on every request, with nothing between a caller and Steam but the
    // per-client rate limiter - which allows one address 20 requests a second, every one of which
    // became an outbound fetch from this server's IP. It was also the common case that paid most:
    // the address a viewer shares is the vanity form (?q=<vanity>), so each load of a shared link
    // resolved the vanity for /api/inventory and then read the very same document again for
    // /api/profile, even when the inventory itself was served from cache.
    //
    // Three things here, in the order a request meets them:
    //   - a cache, keyed by id and by vanity, so a repeat costs nothing and the two endpoints share
    //     one answer;
    //   - single-flight per key, because the page fires /api/profile and /api/inventory together and
    //     both would otherwise miss the cache at the same instant;
    //   - one process-wide budget on what is left, so the sum over all callers is bounded however
    //     many distinct names they ask about, and a 429 stops everyone for a while.
    //
    // This is deliberately not SteamEgressGate. That gate serializes inventory fetches seconds apart
    // because the inventory endpoint is the one Steam bans for; putting a 2 KB profile read in the
    // same queue would put that delay in front of every vanity link's inventory fetch.
    public sealed class SteamProfileService : IDisposable
    {
        // How much of a profile XML feed we are willing to buffer. A real profile measures ~2 KB,
        // and the only part that grows with the account is the <groups> list, which tops out around
        // 50 KB for an account in the maximum number of groups.
        //
        // The feed shares the "steam" client with the inventory fetch, whose 32 MB cap (Program.cs)
        // is sized for a count=2000 inventory page - four orders of magnitude more than anything on
        // this path, and memory a profile lookup should never be able to make the host buffer.
        // 1 MB is ~20x the realistic worst case and ~500x a typical response, so it has headroom
        // for a Steam that changes shape by a wide margin while still bounding the damage.
        private const int MaxResponseBytes = 1024 * 1024;

        private static readonly TimeSpan FetchTimeout = TimeSpan.FromSeconds(5);

        // A persona name, avatar or vanity changes rarely and nothing here is worth a refetch to
        // see sooner; the vanity -> id mapping in particular is what every shared link needs first.
        private static readonly TimeSpan FoundTtl = TimeSpan.FromMinutes(10);
        // Short, so a profile created (or a vanity claimed) a moment ago is not denied for long.
        private static readonly TimeSpan NotFoundTtl = TimeSpan.FromSeconds(60);
        // Just long enough that a reload storm against a failing feed is one fetch, not hundreds.
        private static readonly TimeSpan UpstreamErrorTtl = TimeSpan.FromSeconds(15);

        // What one entry is charged against the byte-bounded MemoryCache (Program.cs). A parsed
        // profile is a handful of short strings; the round figure is generous.
        private const int CacheEntrySize = 1024;

        private readonly IHttpClientFactory _httpClientFactory;
        private readonly IMemoryCache _cache;
        private readonly SteamEgressOptions _options;
        private readonly ILogger<SteamProfileService> _logger;
        private readonly TokenBucketRateLimiter _budget;
        private readonly ConcurrentDictionary<string, Lazy<Task<ProfileLookup>>> _inFlight = new();

        // Ticks of a monotonic clock, for the same reason as SteamEgressGate: a wall-clock
        // adjustment must not be able to shorten a pause or strand it.
        private long _pausedUntilTicks = long.MinValue;

        public SteamProfileService(IHttpClientFactory httpClientFactory, IMemoryCache cache,
            IOptions<SteamEgressOptions> options, ILogger<SteamProfileService> logger)
        {
            _httpClientFactory = httpClientFactory;
            _cache = cache;
            _options = options.Value;
            _logger = logger;
            _budget = new TokenBucketRateLimiter(new TokenBucketRateLimiterOptions
            {
                TokenLimit = Math.Max(1, _options.ProfileBurst),
                TokensPerPeriod = 1,
                ReplenishmentPeriod = TimeSpan.FromSeconds(1.0 / Math.Max(0.01, _options.ProfileRequestsPerSecond)),
                // Bounded by the wait below in practice; this only stops a flood from parking an
                // unbounded number of requests behind a budget that refills a few per second.
                QueueLimit = 64,
                QueueProcessingOrder = QueueProcessingOrder.OldestFirst,
                AutoReplenishment = true,
            });
        }

        private static long Now => Environment.TickCount64;

        private static string IdKey(ulong steamId64) => $"profile:id:{steamId64}";

        // Lower-cased: Steam resolves /id/<vanity> without regard to case, so "MattRB" and "mattrb"
        // are one profile and must be one entry.
        private static string VanityKey(string vanity) => $"profile:vanity:{vanity.ToLowerInvariant()}";

        // The profile for an id or a vanity (exactly one is expected; the id wins when both are
        // given). Never throws for an upstream failure - the status says what happened, and each
        // endpoint words its own answer from it.
        internal async Task<ProfileLookup> GetAsync(ulong? steamId64, string? vanity)
        {
            var key = steamId64 is ulong id ? IdKey(id) : VanityKey(vanity ?? "");
            if (_cache.TryGetValue(key, out ProfileLookup? cached) && cached != null)
            {
                return cached;
            }

            var url = SteamProfile.GetProfileXmlUrl(steamId64, vanity);
            if (url == null)
            {
                return new ProfileLookup(ProfileLookupStatus.NotFound);
            }

            // Lazy, so only the caller that wins GetOrAdd starts a fetch; everyone else awaits its
            // task. The entry is dropped once the fetch settles: by then the answer is in the cache
            // if it is one worth keeping, and a transient failure should be free to retry.
            var flight = _inFlight.GetOrAdd(key, _ => new Lazy<Task<ProfileLookup>>(() => FetchAsync(key, url)));
            try
            {
                return await flight.Value;
            }
            finally
            {
                _inFlight.TryRemove(new KeyValuePair<string, Lazy<Task<ProfileLookup>>>(key, flight));
            }
        }

        // What is already known about an id or a vanity, without asking Steam: the cached profile,
        // or null when there is none (or only a remembered failure). For a caller that would like
        // a name to show but must never be the reason a request goes out - a link preview.
        internal SteamProfile.ProfileInfo? Peek(ulong? steamId64, string? vanity)
        {
            var key = steamId64 is ulong id ? IdKey(id) : VanityKey(vanity ?? "");
            return _cache.TryGetValue(key, out ProfileLookup? cached) && cached?.Status == ProfileLookupStatus.Found
                ? cached.Profile
                : null;
        }

        private async Task<ProfileLookup> FetchAsync(string key, string url)
        {
            // Steam said stop. Asking again while it is still refusing is how a short throttle
            // becomes a long one, so nobody asks until the pause runs out.
            if (Now < Interlocked.Read(ref _pausedUntilTicks))
            {
                return new ProfileLookup(ProfileLookupStatus.Busy);
            }

            using var wait = new CancellationTokenSource(TimeSpan.FromSeconds(_options.ProfileMaxWaitSeconds));
            try
            {
                using var lease = await _budget.AcquireAsync(1, wait.Token);
                if (!lease.IsAcquired)
                {
                    _logger.LogWarning("Steam profile feed budget exhausted and its queue is full; refusing a lookup");
                    return new ProfileLookup(ProfileLookupStatus.Busy);
                }
            }
            catch (OperationCanceledException)
            {
                _logger.LogWarning(
                    "Steam profile feed wait exceeded {MaxWaitSeconds}s; refusing a lookup", _options.ProfileMaxWaitSeconds);
                return new ProfileLookup(ProfileLookupStatus.Busy);
            }

            string xml;
            try
            {
                // CreateClient hands back a fresh HttpClient over the shared, pooled handler, which
                // is what makes it safe to tighten the timeout and the size cap on this copy only.
                using var httpClient = _httpClientFactory.CreateClient("steam");
                httpClient.Timeout = FetchTimeout;
                httpClient.MaxResponseContentBufferSize = MaxResponseBytes;

                using var response = await httpClient.GetAsync(url);
                if (!response.IsSuccessStatusCode)
                {
                    if (response.StatusCode == System.Net.HttpStatusCode.TooManyRequests)
                    {
                        Pause(response.Headers.RetryAfter?.Delta);
                    }
                    else
                    {
                        _logger.LogWarning("Steam profile feed request failed: {StatusCode}", response.StatusCode);
                    }
                    return Remember(key,
                        new ProfileLookup(ProfileLookupStatus.UpstreamError, UpstreamStatus: response.StatusCode),
                        UpstreamErrorTtl);
                }

                xml = await response.Content.ReadAsStringAsync();
            }
            // Neither transport failure is remembered: a blip should let the next request retry
            // rather than be pinned as an error, the same choice the inventory endpoint makes.
            catch (TaskCanceledException)
            {
                return new ProfileLookup(ProfileLookupStatus.TimedOut);
            }
            catch (HttpRequestException ex)
            {
                _logger.LogWarning(ex, "HTTP error fetching the Steam profile feed");
                return new ProfileLookup(ProfileLookupStatus.Unreachable);
            }

            var profile = SteamProfile.ParseProfileXml(xml);
            if (profile.SteamId is not ulong steamId)
            {
                return Remember(key, new ProfileLookup(ProfileLookupStatus.NotFound), NotFoundTtl);
            }

            // One document answers for both names this profile goes by, so store it under both:
            // a link shared as the vanity and a later lookup by the raw id then cost one fetch
            // between them, whichever arrives first.
            var found = new ProfileLookup(ProfileLookupStatus.Found, profile);
            Remember(key, found, FoundTtl);
            Remember(IdKey(steamId), found, FoundTtl);
            if (!string.IsNullOrEmpty(profile.CustomUrl) && SteamProfile.IsValidVanity(profile.CustomUrl))
            {
                Remember(VanityKey(profile.CustomUrl), found, FoundTtl);
            }
            return found;
        }

        private ProfileLookup Remember(string key, ProfileLookup lookup, TimeSpan ttl)
        {
            _cache.Set(key, lookup, new MemoryCacheEntryOptions
            {
                Size = CacheEntrySize,
                AbsoluteExpirationRelativeToNow = ttl,
            });
            return lookup;
        }

        private void Pause(TimeSpan? retryAfter)
        {
            var duration = retryAfter ?? TimeSpan.FromSeconds(_options.ProfilePauseOnRateLimitSeconds);
            var cap = TimeSpan.FromSeconds(_options.MaxPauseSeconds);
            if (duration > cap)
            {
                duration = cap;
            }
            if (duration <= TimeSpan.Zero)
            {
                return;
            }

            // Never shorten a pause already in force.
            var until = Now + (long)duration.TotalMilliseconds;
            long current;
            do
            {
                current = Interlocked.Read(ref _pausedUntilTicks);
                if (until <= current)
                {
                    return;
                }
            }
            while (Interlocked.CompareExchange(ref _pausedUntilTicks, until, current) != current);

            _logger.LogWarning(
                "Steam profile feed lookups paused for {PauseSeconds:0}s after a 429 ({Source})",
                duration.TotalSeconds, retryAfter != null ? "Retry-After" : "default pause");
        }

        public void Dispose() => _budget.Dispose();
    }
}
