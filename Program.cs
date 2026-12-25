[assembly: InternalsVisibleTo("csgoSkinStatistics.Tests")]

var builder = WebApplication.CreateBuilder(args);

// The two trust-boundary lines are the only logging in this app that must survive whatever level
// an operator sets - see TransportSecurity.PinTrustBoundaryLogging for why the appsettings.json
// entry alone does not achieve that. Registered here, after WebApplication.CreateBuilder has bound
// the Logging configuration section, so the pin sees the operator's rules and outranks them.
TransportSecurity.PinTrustBoundaryLogging(builder.Logging);

builder.Services.AddControllers();
builder.Services.AddResponseCompression(options =>
{
    options.EnableForHttps = true;
    options.Providers.Add<Microsoft.AspNetCore.ResponseCompression.GzipCompressionProvider>();
    options.Providers.Add<Microsoft.AspNetCore.ResponseCompression.BrotliCompressionProvider>();
    options.MimeTypes = Microsoft.AspNetCore.ResponseCompression.ResponseCompressionDefaults.MimeTypes.Concat(
        ["application/javascript", "text/css", "text/html", "text/json", "text/plain"]);
});
builder.Services.AddHttpClient();
// Dedicated client for steamcommunity.com calls (inventory, profile, vanity resolve). Traffic is
// bursty/low, so we keep pooled connections alive far longer than the defaults to avoid paying a
// fresh TLS handshake (~100ms) on each cold request. PooledConnectionLifetime still rotates
// connections periodically for DNS hygiene, and an infinite handler lifetime stops IHttpClientFactory
// from recycling the handler (which would otherwise drop the warm connection pool every 2 minutes).
// Read once here so the "steam" client below can carry it; the default is the value that Steam
// was verified to accept on 2026-09-12 (see appsettings.json "Steam:UserAgent").
var steamUserAgent = builder.Configuration.GetValue("Steam:UserAgent", "skinstats.app/1.0 (+https://skinstats.app)")!;
builder.Services.AddHttpClient("steam")
    // Cap how much of an upstream response we will buffer into memory. Every call on this client
    // (inventory fetch, profile XML, vanity resolve) uses the default HttpCompletionOption
    // .ResponseContentRead, so HttpClient buffers the whole body before the caller ever sees it -
    // without a cap a hostile, compromised or simply malfunctioning steamcommunity.com could stream
    // until the host runs out of memory. Set here rather than at each of the three call sites so
    // there is one number to reason about.
    //
    // Sizing: the biggest thing this client fetches is one count=2000 inventory page. Modelling
    // that response at its worst case - 2000 assets, 2000 *distinct* description blocks (real
    // inventories share descriptions across copies of the same skin, so this over-counts heavily),
    // each with the full descriptions/tags/actions/market_actions payload Steam sends, plus 2000
    // asset_properties entries carrying the propid-6 certificate hex - gives ~6.0 MB
    // (2684 B/description + 114 B/asset + 346 B/asset_properties). Our own serialization of that
    // same inventory is ~3 MB (see the MemoryCache SizeLimit comment below), which is consistent.
    // 32 MB is ~5x that worst case, so it has to be Steam changing shape by a wide margin - not an
    // unusually large inventory - before a real response is refused.
    //
    // This is the *inventory* number, and only the inventory fetch should be paying it. The profile
    // XML and vanity-resolve calls are ~2 KB and share this client, so they tighten it to 1 MB on
    // their own copy - see SteamProfileService.FetchAsync, which is free to do that because
    // CreateClient returns a fresh HttpClient per call.
    .ConfigureHttpClient(client =>
    {
        client.MaxResponseContentBufferSize = 32 * 1024 * 1024;
        // Identify ourselves. HttpClient sends no User-Agent unless told to, and as of 2026-09-12
        // steamcommunity.com/inventory answers a User-Agent-less request with a 429 and a `null`
        // body - before it has even looked at the inventory (a private one gets the same 429
        // instead of its 403). That is a header check, not a rate limit, and it took the whole site
        // down with "Steam is rate limiting inventory requests" for every Steam ID at once.
        //
        // A plain product token is deliberate. A browser-shaped agent (anything starting
        // "Mozilla/5.0") is held to a browser's whole header set: on its own, or with only one of
        // Accept / Accept-Language / Accept-Encoding beside it, it gets the same 429; it passes only
        // with all three sent browser-style (the marketplace's "steam" client does exactly that, and
        // passes). curl-, python-requests- and product-style agents pass with nothing else at all.
        // Verified from two different IPs on the same day. So do not "fix" this by pretending to be
        // Chrome unless you also carry the rest of the disguise. The profile XML and vanity resolve
        // calls share this client and accept the header without complaint. The value lives in
        // configuration (Steam:UserAgent) so the next such change is an edit on the box.
        client.DefaultRequestHeaders.UserAgent.ParseAdd(steamUserAgent);
    })
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        // Advertise gzip/br and decompress transparently. Not needed for the User-Agent check
        // above, but Steam's WAF has been seen refusing requests that carry no Accept-Encoding,
        // and the header costs nothing. MaxResponseContentBufferSize applies to the decompressed
        // body, so the cap above still means what it says.
        AutomaticDecompression = System.Net.DecompressionMethods.All,
        PooledConnectionIdleTimeout = TimeSpan.FromMinutes(10),
        PooledConnectionLifetime = TimeSpan.FromMinutes(30),
    })
    .SetHandlerLifetime(Timeout.InfiniteTimeSpan);
// Skinport's /v1/items feed is Brotli-only (a request without Accept-Encoding: br 406s), so this
// client auto-negotiates and decompresses it. AutomaticDecompression.All includes Brotli and adds
// the Accept-Encoding header itself.
builder.Services.AddHttpClient("skinport")
    // Same memory bound as the "steam" client above, but sized to a much larger feed. Measured
    // 2026-08-01: the live /v1/items response for app 730 is 21,998 items, 758 KB on the wire
    // (Brotli) and 9,099,357 bytes - 8.68 MB - once decompressed, at ~414 B/item. The cap applies
    // to the *decompressed* stream (AutomaticDecompression below unwraps the body before it is
    // buffered), so it is the 8.68 MB figure that matters, not the 758 KB one - a cap chosen off
    // the wire size would strangle the feed on day one.
    //
    // 64 MB is ~7x today's feed: the CS2 catalogue would have to reach roughly 160,000 items -
    // seven times its current size - before a legitimate response were refused. Losing this feed
    // is not fatal either way (RefreshAsync keeps serving the last-known prices), but it is the
    // response most likely to be strangled by a careless limit, so the headroom is deliberate.
    //
    // PriceService streams both feeds rather than buffering them, and HttpClient only enforces this
    // property on a buffered read - so PriceService.ReadFeedAsync reads the number back off the
    // client and enforces it on the stream itself. It is still the one place the cap is set.
    .ConfigureHttpClient(client => client.MaxResponseContentBufferSize = 64 * 1024 * 1024)
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        AutomaticDecompression = System.Net.DecompressionMethods.All,
    });
// Inventory response cache: /api/inventory results are cached by resolved SteamId64 for a few
// minutes so reload storms (and repeat viewers of the same inventory) don't each re-hit
// steamcommunity.com's inventory endpoint, which rate-limits per server IP. Bounded by *bytes* -
// each entry's Size is its serialized length - so total memory can never exceed SizeLimit no
// matter how many inventories are viewed, which matters on a small-memory host. A maxed 2000-item
// inventory serializes to ~3 MB, so 8 MB holds a couple of large ones plus several smaller ones;
// lower SizeLimit to tighten the footprint, raise it to cache more.
builder.Services.AddMemoryCache(options => options.SizeLimit = 8 * 1024 * 1024);
// Per-client-IP rate limiting on the API. Every uncached /api, /api/inventory and /api/profile
// call can trigger an outbound steamcommunity.com request, so an unthrottled client could relay
// traffic through our egress IP until Steam 429-bans it. A token bucket per IP bounds that while
// staying comfortably above the ~10 req/s a single inventory analysis makes (the client paces its
// per-item lookups 100ms apart). Limits live in the RateLimiting config section so they can be
// tuned without a redeploy. Only the API carries the "api" policy; static files are never limited.
var rateLimitConfig = builder.Configuration.GetSection("RateLimiting");
var tokenLimit = rateLimitConfig.GetValue("TokenLimit", 40);
var tokensPerPeriod = rateLimitConfig.GetValue("TokensPerPeriod", 20);
var replenishmentSeconds = rateLimitConfig.GetValue("ReplenishmentPeriodSeconds", 1.0);
var queueLimit = rateLimitConfig.GetValue("QueueLimit", 10);
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy("api", httpContext =>
    {
        // Partition by client. Behind the reverse proxy this is the *client's* address rather than
        // the proxy's only because UseForwardedHeaders runs first (see Security/TransportSecurity.cs);
        // without it every caller on the internet would share one bucket. ClientPartitionKey also
        // decides what counts as one client - an IPv6 /64 rather than a single address, which a
        // client can rotate through freely - and folds IPv4-mapped addresses onto their IPv4 form.
        var clientIp = TransportSecurity.ClientPartitionKey(httpContext.Connection.RemoteIpAddress);
        return RateLimitPartition.GetTokenBucketLimiter(clientIp, _ => new TokenBucketRateLimiterOptions
        {
            TokenLimit = tokenLimit,
            TokensPerPeriod = tokensPerPeriod,
            ReplenishmentPeriod = TimeSpan.FromSeconds(replenishmentSeconds),
            QueueLimit = queueLimit,
            QueueProcessingOrder = QueueProcessingOrder.OldestFirst,
            AutoReplenishment = true,
        });
    });
    options.OnRejected = async (context, cancellationToken) =>
    {
        context.HttpContext.Response.StatusCode = StatusCodes.Status429TooManyRequests;
        // This callback is configured before the container exists, so the logger comes off the
        // request rather than being captured here. The category is fixed so the line can be turned
        // down on its own (a scripted client can produce a lot of these) without touching the rest
        // of the app. The path is a parameter, not spliced text - though unlike ?url= it cannot
        // carry a CR/LF in the first place: Kestrel rejects a request target containing one long
        // before this runs.
        context.HttpContext.RequestServices
            .GetRequiredService<ILoggerFactory>()
            .CreateLogger("CSGOSkinAPI.RateLimiting")
            .LogWarning("Rate limited {ClientIp} on {RequestPath}",
                context.HttpContext.Connection.RemoteIpAddress,
                context.HttpContext.Request.Path.Value);
        await context.HttpContext.Response.WriteAsJsonAsync(
            new { error = "Too many requests. Please slow down and try again shortly." }, cancellationToken);
    };
});
builder.Services.AddSingleton<StaticAssetManifest>();
// Open Graph tags for ?q= links, from what the server already knows - see LinkPreviewService.
builder.Services.AddSingleton(sp => new LinkPreviewService(
    sp.GetRequiredService<DatabaseService>(), sp.GetRequiredService<ConstDataService>(),
    sp.GetRequiredService<PriceService>(), sp.GetRequiredService<SteamProfileService>(),
    sp.GetRequiredService<IMemoryCache>()));
// Fixture mode (`Fixtures:Directory`): every answer that would come from Steam or Skinport comes
// from files in that directory instead, no Steam account is used, and the database is a scratch
// file. For working on the page, and for the browser smoke test, with nothing real behind it - see
// FixtureHttpHandler, and `npm run dev:fixtures`.
var fixtureDirectory = builder.Configuration["Fixtures:Directory"];
var fixtureMode = !string.IsNullOrWhiteSpace(fixtureDirectory);
if (fixtureMode)
{
    fixtureDirectory = Path.GetFullPath(fixtureDirectory!);
    if (!Directory.Exists(fixtureDirectory))
    {
        throw new InvalidOperationException($"Fixtures:Directory '{fixtureDirectory}' does not exist.");
    }
    // Re-registering a named client appends configuration and the last primary handler wins, so
    // these replace the two SocketsHttpHandlers above: nothing in this process can reach either host.
    foreach (var client in new[] { "steam", "skinport" })
    {
        builder.Services.AddHttpClient(client).ConfigurePrimaryHttpMessageHandler(sp =>
            new FixtureHttpHandler(fixtureDirectory, sp.GetRequiredService<ILogger<FixtureHttpHandler>>()));
    }
}

// A deployment must have Steam accounts and fails at startup without them. `Steam:RequireAccounts`
// = false is for a development machine: the app then runs with whatever accounts it finds, or none.
var requireSteamAccounts = !fixtureMode && builder.Configuration.GetValue("Steam:RequireAccounts", true);
builder.Services.AddSingleton(sp => SteamService.Create(
    sp.GetRequiredService<ILoggerFactory>(), requireSteamAccounts, useAccounts: !fixtureMode));
// `Database:Path` moves the SQLite file; the default is searches.db in the working directory.
// Fixture mode never touches that one: left unset, it gets a scratch file of its own, removed on
// shutdown, so canned items cannot end up in a real item cache. A fixture server that was killed
// never got to remove its own, so each one starts by clearing those away - see
// FixtureScratchDatabase.
var databasePath = builder.Configuration["Database:Path"];
var scratchDatabase = fixtureMode && string.IsNullOrWhiteSpace(databasePath);
if (scratchDatabase)
{
    FixtureScratchDatabase.SweepAbandoned();
    databasePath = FixtureScratchDatabase.PathFor(Environment.ProcessId);
}
builder.Services.AddSingleton(sp => new DatabaseService(
    string.IsNullOrWhiteSpace(databasePath) ? null : databasePath,
    sp.GetRequiredService<ILogger<DatabaseService>>()));
builder.Services.AddSingleton<ConstDataService>();
// The one gate on outbound inventory fetches (see SteamEgressGate), and the retention knobs for the
// last-good snapshots the inventory endpoint serves while that gate is paused.
builder.Services.Configure<SteamEgressOptions>(builder.Configuration.GetSection(SteamEgressOptions.SectionName));
builder.Services.Configure<InventorySnapshotOptions>(builder.Configuration.GetSection(InventorySnapshotOptions.SectionName));
builder.Services.AddSingleton<SteamEgressGate>();
builder.Services.AddSingleton<LookupCounters>();
builder.Services.AddSingleton<View3dCounters>();
// Every read of Steam's profile XML feed - the vanity resolve and /api/profile - cached, shared
// between the two, and held to one process-wide budget (its knobs are in the SteamEgress section).
builder.Services.AddSingleton<SteamProfileService>();
// Registered once and exposed both as itself (controllers enqueue into it) and as the
// hosted service that drains the queue.
builder.Services.AddSingleton<InventoryWarmService>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<InventoryWarmService>());
// Skinport base prices: exposed as itself (controllers look prices up) and as the hosted service
// that refreshes them a few times a day.
builder.Services.AddSingleton<PriceService>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<PriceService>());

var app = builder.Build();

// FIRST in the pipeline, deliberately: the app runs behind a TLS-terminating Caddy, so the real
// client address and scheme only exist in X-Forwarded-For / X-Forwarded-Proto. Everything below -
// the security headers, the exception handler's logging, and above all the rate limiter's per-IP
// partition key - has to see the corrected connection, not the proxy's. Only headers arriving from
// a trusted proxy are honoured; see Security/TransportSecurity.cs for why that restriction is the
// whole fix, and for the config keys that override the trusted set.
var forwardedHeaderOptions = TransportSecurity.BuildForwardedHeadersOptions(app.Configuration);
// Say out loud what we ended up trusting. Every way this can be mis-set - a peer outside the
// default private ranges, a KnownNetworks value narrowed too far, an env var written in the scalar
// form - otherwise produces a working-looking app whose limiter has quietly collapsed back to one
// global bucket, with nothing in the log to explain it.
var transportLoggerFactory = app.Services.GetRequiredService<ILoggerFactory>();
TransportSecurity.LogTrustedSources(transportLoggerFactory, forwardedHeaderOptions);
var forwardedTrustDiagnostics =
    new ForwardedTrustDiagnostics(forwardedHeaderOptions, transportLoggerFactory);
app.Use(async (context, next) =>
{
    // Ahead of UseForwardedHeaders, which is about to overwrite the peer address this reads.
    forwardedTrustDiagnostics.Inspect(context);
    await next();
});
app.UseForwardedHeaders(forwardedHeaderOptions);

// Defense-in-depth security headers on every response (via OnStarting so they apply even to the
// error responses written by UseExceptionHandler below). The CSP is conservative but tuned to what
// the app actually loads: same-origin scripts/styles - plus 'unsafe-inline', which the page's
// bootstrap script and the stylesheet media-swap onload handlers still rely on - Steam CDN images,
// and Google Fonts. frame-ancestors / X-Frame-Options block clickjacking. (See L9: if this ever
// runs behind a proxy that already sets these, drop the middleware.)
var view3dSource = app.Services.GetRequiredService<StaticAssetManifest>().View3dScene is { } view3dScene
    ? " " + view3dScene.GetLeftPart(UriPartial.Authority)   // the 3D view's files, where they are kept elsewhere; its panel's pictures are among them
    : "";
app.Use(async (context, next) =>
{
    context.Response.OnStarting(() =>
    {
        var headers = context.Response.Headers;
        headers["X-Content-Type-Options"] = "nosniff";
        headers["X-Frame-Options"] = "DENY";
        headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
        headers["Content-Security-Policy"] =
            "default-src 'self'; " +
            "script-src 'self' 'unsafe-inline'; " +
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
            "font-src 'self' https://fonts.gstatic.com; " +
            $"img-src 'self' data: https://*.steamstatic.com{view3dSource}; " +
            $"connect-src 'self'{view3dSource}; " +
            "frame-ancestors 'none'; " +
            "base-uri 'self'; " +
            "object-src 'none'";
        return Task.CompletedTask;
    });
    await next();
});

// Any unhandled exception from an endpoint becomes a generic 500 here, logged server-side. This
// keeps internal detail (paths, SQL, library internals) out of the response and means individual
// actions don't each need a copy-pasted catch-all.
app.UseExceptionHandler(errorApp => errorApp.Run(async context =>
{
    var error = context.Features.Get<IExceptionHandlerFeature>()?.Error;
    if (error != null)
    {
        // The exception goes in as the exception argument rather than as its .Message, so the
        // stack trace travels with the record instead of on a second, unattached line.
        context.RequestServices
            .GetRequiredService<ILoggerFactory>()
            .CreateLogger("CSGOSkinAPI.UnhandledException")
            .LogError(error, "Unhandled exception on {RequestPath}", context.Request.Path.Value);
    }
    context.Response.StatusCode = StatusCodes.Status500InternalServerError;
    await context.Response.WriteAsJsonAsync(new { error = "Internal server error" });
}));

app.UseResponseCompression();
// The page and its files, each under a URL that names its contents - see StaticAssetManifest for
// what is cached for how long, and why. This also serves the old /inventory URL, which has been
// the same single page (a #profile hash opens it straight into the inventory view) for some time.
app.UseFingerprintedStaticFiles();

// Every error the API returns is a status code plus a JSON `{ "error": "..." }` body - see
// InvalidModelStateAsErrorAttribute in SkinController.cs. Two escape that: routing answers an
// unknown /api path with a bare 404 and a wrong method on a known one with a bare 405, both before
// an endpoint (and therefore any controller-scoped filter) is ever selected. This fills those in so
// a caller has exactly one error body to parse.
//
// It has to wrap routing rather than sit after it: the 405 is produced by an endpoint the matcher
// synthesizes, which short-circuits, so a terminal middleware placed after MapControllers would
// never see it. Sitting here - after UseStaticFiles, before UseRouting - it wraps endpoint
// selection and nothing else.
//
// Deliberately narrow, because rewriting response bodies from middleware is easy to over-apply:
//   - only /api paths, so the page, wwwroot files and a missing static file are all
//     untouched and still answer exactly as before;
//   - only 404 and 405, so no successful response is ever rewritten;
//   - only when nothing has been written yet (no content type, no body, response not started), so
//     an action's own NotFound(new { error = ... }) - which already carries the house shape - is
//     left alone rather than overwritten.
app.Use(async (context, next) =>
{
    await next();

    var response = context.Response;
    if (!context.Request.Path.StartsWithSegments("/api", StringComparison.OrdinalIgnoreCase)
        || response.HasStarted
        || response.ContentType != null
        || response.ContentLength is not (null or 0))
    {
        return;
    }

    var error = response.StatusCode switch
    {
        StatusCodes.Status404NotFound => "Not found",
        StatusCodes.Status405MethodNotAllowed => "Method not allowed",
        _ => null,
    };
    if (error != null)
    {
        // The 405's Allow header is set by the matcher and survives this - only the body is added.
        await response.WriteAsJsonAsync(new { error });
    }
});

app.UseRouting();
app.UseRateLimiter();
app.MapControllers();

// For an external monitor. 200 while Steam is answering inventory fetches and at least one bot
// account holds a Game Coordinator session - not merely a Steam logon, which stays up while the GC
// is down and every lookup fails (`online` vs `ready` below); 503 with the reason otherwise, so a plain "is it 200" check catches the
// two ways this site silently degrades. Outside the "api" rate-limit policy on purpose (a monitor
// polling every minute must never be the thing that gets throttled), and apart from the memory
// block and the lookup counts it discloses nothing a viewer could not already infer from the
// inventory page.
//
// The lookup counts are informational too: how many item lookups were answered from the link, from
// the database and by the Game Coordinator since the process started (see LookupCounters).
//
// The memory block is informational only - it never moves the status - and is here because this
// runs on a small host, where how much the process holds, and how much of that is the GC keeping a
// past high-water mark rather than live data, is the question that matters and otherwise needs a
// shell on the server to answer. The gc_* heap figures are as of the last collection; gc_limit_mb
// is what the GC believes it may use (the lower cgroup memory limit when one is set, else RAM).
//
// `revision` is the commit the running build was made from, so "what is live?" is a curl rather
// than a guess. The SDK stamps it into the informational version ("1.0.0+<sha>") from the repo it
// builds in, or from -p:SourceRevisionId when the deploy builds from an export with no .git.
var buildRevision = typeof(Program).Assembly.GetCustomAttributes(inherit: false)
    .OfType<System.Reflection.AssemblyInformationalVersionAttribute>().FirstOrDefault()?.InformationalVersion
    .Split('+') is [_, var sha] ? sha : null;
app.MapGet("/health", (SteamEgressGate egress, SteamService steam, LookupCounters lookups, View3dCounters view3d) =>
{
    static double Mb(long bytes) => Math.Round(bytes / 1048576.0, 1);
    var gc = GC.GetGCMemoryInfo();
    var inventory = egress.Status;
    var (accounts, online, ready) = steam.AccountStatus;
    var answered = lookups.Snapshot;
    var now = DateTimeOffset.UtcNow;
    // 403 is Steam's answer for a private inventory, i.e. Steam working normally. Anything else
    // non-2xx in the last ten minutes - a 429, a 5xx, a transport failure (null) - is degraded.
    var recentFailure = inventory.LastFetchAt is DateTimeOffset at
        && at > now.AddMinutes(-10)
        && inventory.LastFetchStatus is not (>= 200 and < 300) and not 403;
    var steamOk = inventory.PausedUntil == null && !recentFailure;
    var gcOk = accounts == 0 || ready > 0;
    var ok = steamOk && gcOk;
    return Results.Json(new
    {
        status = ok ? "ok" : "degraded",
        revision = buildRevision,
        steam_inventory = new
        {
            ok = steamOk,
            paused_until = inventory.PausedUntil,
            last_fetch_at = inventory.LastFetchAt,
            last_fetch_status = inventory.LastFetchStatus,
            waiting = inventory.Waiting,
        },
        game_coordinator = new { ok = gcOk, accounts, online, ready },
        // How /api has answered item lookups since `since` (see LookupCounters): from the link
        // itself, from the database, or by asking the Game Coordinator - and how often that last
        // one was needed and gave nothing.
        lookups = new
        {
            since = lookups.Since,
            certificate = answered.Certificate,
            cache = answered.Cache,
            game_coordinator = answered.GameCoordinator,
            game_coordinator_failed = answered.GameCoordinatorFailed,
        },
        // Pages that drew an item in 3D over the same time, and pages that could not, by reason
        // (see View3dCounters). Those kept the item's picture, so this is the only sign of it.
        view3d = new { drawn = view3d.Drawn, failed = view3d.Failed },
        memory = new
        {
            working_set_mb = Mb(Environment.WorkingSet),
            gc_heap_mb = Mb(gc.HeapSizeBytes),
            gc_fragmented_mb = Mb(gc.FragmentedBytes),
            gc_committed_mb = Mb(gc.TotalCommittedBytes),
            gc_limit_mb = Mb(gc.TotalAvailableMemoryBytes),
            gc_server = System.Runtime.GCSettings.IsServerGC,
            gc_latency_mode = System.Runtime.GCSettings.LatencyMode.ToString(),
            gc_conserve_memory = AppContext.GetData("System.GC.ConserveMemory")?.ToString(),
        },
    }, statusCode: ok ? StatusCodes.Status200OK : StatusCodes.Status503ServiceUnavailable);
});

// A page says once that it drew an item in 3D, and once for each reason it could not, for the counts
// in /health. Posted with sendBeacon, which waits for no answer.
app.MapPost("/api/3d/drawn", (View3dCounters view3d) =>
    {
        view3d.CountDrawn();
        return Results.NoContent();
    })
    .RequireRateLimiting("api");
app.MapPost("/api/3d/failed", (string? why, View3dCounters view3d) =>
        view3d.CountFailed(why) ? Results.NoContent() : Results.Json(new { error = "Unknown reason" }, statusCode: StatusCodes.Status400BadRequest))
    .RequireRateLimiting("api");

// The boot and shutdown lines below. A fixed category rather than app.Logger, whose category is
// the application name: everything this app logs is then under CSGOSkinAPI.*, which is what makes
// that one key in appsettings.json a complete knob for the app's own output.
var startupLogger = app.Services.GetRequiredService<ILoggerFactory>().CreateLogger("CSGOSkinAPI.Startup");

// Initialize database on startup
var dbService = app.Services.GetRequiredService<DatabaseService>();
await dbService.InitializeDatabaseAsync();

// Initialize Steam connection. Supervised: a boot-time failure (bad credentials, Steam outage)
// is logged rather than left as an unobserved exception, and ConnectAsync resets its running flag
// on failure so the on-demand reconnect in GetItemInfoAsync retries on the next lookup.
var steamService = app.Services.GetRequiredService<SteamService>();
if (fixtureMode)
{
    startupLogger.LogWarning(
        "FIXTURE MODE: every Steam and Skinport response comes from {FixtureDirectory}; nothing here is real",
        fixtureDirectory);
}
if (steamService.AccountStatus.Total == 0)
{
    // Only reachable in fixture mode or with Steam:RequireAccounts=false; otherwise building the
    // service has already thrown.
    startupLogger.LogWarning(
        "Running without Steam accounts: inspect links that need the Game Coordinator will answer 503");
}
else
{
    _ = Task.Run(async () =>
    {
        try
        {
            await steamService.ConnectAsync();
        }
        catch (Exception ex)
        {
            startupLogger.LogError(ex, "Initial Steam connection failed");
        }
    });
}

// Construct ConstDataService now rather than inside whichever request first needs it. Its
// constructor reads and deserializes the whole catalog set - const.json, stickers.json,
// skin-images.json, fade.json, blue-gem.json, several MB in total - and that is not work to charge
// to the first user through the door.
//
// The instance is deliberately discarded: it is a singleton, so the container holds the copy built
// here and every later resolve returns this same warmed one. The call is made purely for that side
// effect, hence the discard rather than a variable that reads like a mistake.
_ = app.Services.GetRequiredService<ConstDataService>();

// Disconnect from Steam as part of the host's graceful shutdown (which Ctrl-C / SIGTERM already
// trigger) rather than from a Console.CancelKeyPress handler. The old handler tore Steam down and
// let the process die *around* the host, skipping request draining and hosted-service stop - and
// could dispose an account's RateLimitSemaphore out from under an in-flight GC request. Running on
// ApplicationStopping means the server has stopped accepting requests and in-flight ones have
// drained first.
var lifetime = app.Services.GetRequiredService<IHostApplicationLifetime>();
lifetime.ApplicationStopping.Register(() =>
{
    startupLogger.LogInformation("Application stopping, disconnecting from Steam...");
    steamService.Disconnect();
});
if (scratchDatabase)
{
    lifetime.ApplicationStopped.Register(() =>
    {
        SqliteConnection.ClearAllPools();
        FixtureScratchDatabase.Delete(databasePath!);
    });
}

app.Run();
