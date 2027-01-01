namespace CSGOSkinAPI.Services
{
    public class SteamService
    {
        private readonly List<SteamAccountManager> _accountManagers = [];
        private readonly ILogger<SteamService> _logger;
        private readonly SteamTokenStore _tokenStore;
        // Written on the HTTP thread (ConnectAsync/Disconnect), read on the per-account callback
        // loop threads, so it must be volatile for those loops to observe a shutdown promptly.
        private volatile bool _isRunning = false;
        // For tests that drive the session bookkeeping without dialling Steam.
        internal bool Running { get => _isRunning; set => _isRunning = value; }

        // For ServerStatus: how many bot accounts are configured, how many are logged on to Steam, and
        // how many of those hold a Game Coordinator session - the last being the number that can
        // actually answer a lookup. Virtual so the test double can answer without accounts.
        public virtual (int Total, int Online, int Ready) AccountStatus =>
            (_accountManagers.Count,
             _accountManagers.Count(am => am.IsConnected && am.IsLoggedIn),
             _accountManagers.Count(am => am.IsReady));

        // How many lookups may wait for one account's send slot. An account sends one request a
        // second, so this is also roughly how many seconds the last in line waits - and a lookup
        // that would wait longer than this is better told "busy" now than answered after its
        // caller has gone. Not a throttle on ordinary use: one viewer's page asks for one item at
        // a time, so it takes this many viewers analysing at once, per account, to reach it.
        internal const int MaxQueuedPerAccount = 30;

        // Hello is re-sent until the GC welcomes us: first after the pause Steam needs to register
        // that the account is "playing" CS2, then backing off. Seams so tests need not wait.
        internal Func<int, TimeSpan> HelloDelay { get; set; } = attempt => attempt == 0
            ? TimeSpan.FromSeconds(5)
            : TimeSpan.FromSeconds(Math.Min(30, 5 * Math.Pow(2, attempt - 1)));
        internal Action<SteamAccountManager> SendHello { get; set; } = accountManager =>
        {
            var helloMsg = new ClientGCMsgProtobuf<SteamKit2.GC.CSGO.Internal.CMsgClientHello>((uint)EGCBaseClientMsg.k_EMsgGCClientHello);
            helloMsg.Body.version = 2000202; // Protocol version
            accountManager.GC.Send(helloMsg, 730);
        };
        private readonly ConcurrentDictionary<ulong, List<TaskCompletionSource<CEconItemPreviewDataBlock?>>> _pendingRequests = new();
        private int _currentAccountIndex = 0;
        private readonly object _accountSelectionLock = new();
        // Serializes ConnectAsync so concurrent lookups (each calling it via the !_isRunning guard)
        // don't each spawn a fresh set of per-account callback loops.
        private readonly SemaphoreSlim _connectLock = new(1, 1);


        // ILoggerFactory rather than ILogger<SteamService>: SteamTokenStore is a file this service
        // owns and news up itself (it is not registered with DI), so it needs a logger of its own
        // category, and a factory is the only thing that can mint one without either forcing the
        // store into the container or logging its lines under this service's name.
        public SteamService(ILoggerFactory loggerFactory) : this(loadAccounts: true, loggerFactory)
        {
        }

        // What Program.cs builds. A deployment has to have accounts, and says so by throwing at
        // startup; a developer's machine does not, and `Steam:RequireAccounts=false` lets the app
        // run without them - everything works except the Game Coordinator leg of /api, which a
        // modern self-contained inspect link never needs. With `useAccounts` false no account is
        // loaded even if one is configured (fixture mode: nothing may dial Steam).
        public static SteamService Create(ILoggerFactory loggerFactory, bool requireAccounts, bool useAccounts = true) =>
            new(loadAccounts: useAccounts, loggerFactory, requireAccounts);

        // Test seam. The public constructor deliberately throws when no account is configured, so an
        // integration-test host cannot build one - and supplying real credentials instead would make
        // the startup ConnectAsync in Program.cs dial Steam for real. Skipping the load leaves an
        // empty account list, which is the state a misconfigured deployment would be in: ConnectAsync
        // has nothing to connect and GetItemInfoAsync still throws "No Steam accounts configured".
        // Nothing else about the service changes. The logger defaults to the null sink so a test
        // that isn't looking at the log doesn't have to supply one.
        internal SteamService(bool loadAccounts, ILoggerFactory? loggerFactory = null, bool requireAccounts = true)
        {
            loggerFactory ??= NullLoggerFactory.Instance;
            _logger = loggerFactory.CreateLogger<SteamService>();
            _tokenStore = new SteamTokenStore(
                "steam-tokens.json", loggerFactory.CreateLogger<SteamTokenStore>());

            if (loadAccounts)
            {
                LoadAndInitializeAccounts(requireAccounts);
            }
        }

        private void LoadAndInitializeAccounts(bool required)
        {
            List<SteamAccount> accounts = [];

            if (File.Exists("steam-accounts.json"))
            {
                try
                {
                    var json = File.ReadAllText("steam-accounts.json");
                    var loadedAccounts = JsonSerializer.Deserialize<List<SteamAccount>>(json);
                    if (loadedAccounts != null && loadedAccounts.Count > 0)
                    {
                        accounts.AddRange(loadedAccounts);
                        _logger.LogInformation("Loaded {AccountCount} Steam accounts from steam-accounts.json", accounts.Count);
                    }
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Error loading steam-accounts.json");
                }
            }

            // Fallback to environment variables if no accounts loaded from JSON
            if (accounts.Count == 0)
            {
                var steamUsername = Environment.GetEnvironmentVariable("STEAM_USERNAME");
                var steamPassword = Environment.GetEnvironmentVariable("STEAM_PASSWORD");
                if (!string.IsNullOrEmpty(steamUsername) && !string.IsNullOrEmpty(steamPassword))
                {
                    accounts.Add(new SteamAccount { Username = steamUsername, Password = steamPassword });
                    _logger.LogInformation("Using Steam account from environment variables");
                }
            }

            if (accounts.Count == 0 && !required)
            {
                return;
            }

            if (accounts.Count == 0)
            {
                throw new InvalidOperationException("No Steam accounts configured. Please provide steam-accounts.json or set STEAM_USERNAME/STEAM_PASSWORD environment variables.");
            }

            // Create account managers
            foreach (var account in accounts)
            {
                AddAccount(account);
            }
        }

        // Internal so a test can give the service an account without a credentials file. Creating
        // the manager dials nothing; only ConnectAsync does.
        internal SteamAccountManager AddAccount(SteamAccount account)
        {
            var manager = new SteamAccountManager(account);
            _accountManagers.Add(manager);

            // Subscribe to callbacks for each account
            manager.Manager.Subscribe<SteamClient.ConnectedCallback>((callback) => OnConnected(callback, manager));
            manager.Manager.Subscribe<SteamClient.DisconnectedCallback>((callback) => OnDisconnected(callback, manager));
            manager.Manager.Subscribe<SteamUser.LoggedOnCallback>((callback) => OnLoggedOn(callback, manager));
            manager.Manager.Subscribe<SteamUser.LoggedOffCallback>((callback) => OnLoggedOff(callback, manager));
            manager.Manager.Subscribe<SteamGameCoordinator.MessageCallback>((callback) => OnGCMessage(callback, manager));
            return manager;
        }

        // virtual purely so a test can stand in for the Game Coordinator round-trip, which otherwise
        // needs a live Steam session. Nothing in the app overrides it.
        //
        // Returns the item, or null when the GC had nothing for it or did not answer. Throws
        // GameCoordinatorBusyException when every usable account's queue is full.
        //
        // `cancellationToken` is the caller walking away (the HTTP request was aborted). It is
        // honoured only while this lookup is still *waiting to be sent*, and only when nobody else
        // is waiting on the same item: once the request is on the wire the answer is a couple of
        // seconds off and worth having (the caller stores it), and a lookup other callers have
        // joined is theirs too, so it runs to completion whoever started it.
        public virtual async Task<CEconItemPreviewDataBlock?> GetItemInfoAsync(ulong s, ulong a, ulong d, ulong m,
            CancellationToken cancellationToken = default)
        {
            if (_accountManagers.Count == 0)
            {
                throw new GameCoordinatorUnavailableException();
            }

            if (!_isRunning)
            {
                _logger.LogInformation("Steam service not running, connecting...");
                await ConnectAsync();
            }

            var jobId = a; // Use A (itemid) parameter as Job ID

            // RunContinuationsAsynchronously so that the SetResult in ResolvePendingRequest (called
            // on the GC callback thread while holding the pending list's lock) never runs a waiter's
            // continuation inline under that lock.
            var tcs = new TaskCompletionSource<CEconItemPreviewDataBlock?>(TaskCreationOptions.RunContinuationsAsynchronously);

            // Coalesce concurrent lookups of the same itemid: the first caller creates the pending
            // list and becomes the leader that drives the GC request(s); everyone else joins the
            // list and just waits for the leader's response. The join is atomic, so - unlike a
            // check-then-act on ContainsKey - a caller can never slip past the check just as the
            // response removes the entry and then orphan itself on a list nobody drives.
            if (!JoinOrCreatePendingRequest(jobId, tcs))
            {
                _logger.LogDebug("Request for itemid {ItemId} already pending, waiting for existing request...", jobId);

                // Bound the wait: if the leader never completes, return null instead of hanging
                // forever. The window covers the leader's own 2s-per-account retry budget plus slack.
                // A waiter that walks away just leaves the list; the leader carries on regardless.
                using var waitCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                var coalescedTimeout = Task.Delay(TimeSpan.FromSeconds(10), waitCancellation.Token);
                var finished = await Task.WhenAny(tcs.Task, coalescedTimeout);
                waitCancellation.Cancel(); // stop the timer either way
                if (finished != tcs.Task)
                {
                    RemovePendingRequest(jobId, tcs);
                    cancellationToken.ThrowIfCancellationRequested();
                    _logger.LogWarning("Coalesced wait for itemid {ItemId} timed out", jobId);
                    return null;
                }
                return await tcs.Task;
            }

            // Leader: drive the request across up to 3 accounts, all resolving the one tcs. On any
            // exit the leader's tcs is pulled from the pending list; a late GC response then finds
            // the entry already gone and is simply logged.
            var answered = false;
            try
            {
                var maxRetries = Math.Min(3, _accountManagers.Count);
                var attemptedAccounts = new HashSet<int>();
                var refusedByFullQueue = 0;
                var sent = 0;

                for (int attempt = 0; attempt < maxRetries; attempt++)
                {
                    var accountManager = GetNextAvailableAccount(attemptedAccounts);
                    if (accountManager == null)
                    {
                        _logger.LogWarning("No available accounts for request");
                        break;
                    }

                    attemptedAccounts.Add(_accountManagers.IndexOf(accountManager));

                    if (!IsUsable(accountManager))
                    {
                        _logger.LogDebug("[{SteamAccount}] Account not ready, trying next account...", accountManager.Account.Username);
                        continue;
                    }

                    try
                    {
                        try
                        {
                            await SendGCRequest(accountManager, s, a, d, m, jobId, cancellationToken);
                        }
                        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                        {
                            // Our caller has gone. If nobody else is waiting on this item, stop
                            // here, before spending a send on an answer no one will read.
                            if (TryAbandonPendingRequest(jobId, tcs))
                            {
                                throw;
                            }
                            // Others joined this lookup; it is theirs now. See it through.
                            cancellationToken = CancellationToken.None;
                            await SendGCRequest(accountManager, s, a, d, m, jobId, CancellationToken.None);
                        }
                    }
                    catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                    {
                        throw;
                    }
                    catch (GameCoordinatorBusyException)
                    {
                        refusedByFullQueue++;
                        continue; // try next account
                    }
                    catch (Exception ex)
                    {
                        _logger.LogWarning(ex, "[{SteamAccount}] Failed to send GC request", accountManager.Account.Username);
                        continue; // try next account
                    }

                    sent++;
                    var timeoutTask = Task.Delay(TimeSpan.FromSeconds(2));
                    if (await Task.WhenAny(tcs.Task, timeoutTask) != timeoutTask)
                    {
                        answered = true;
                        return await tcs.Task; // GC responded (success or null item)
                    }

                    // Information, not Debug, even though it is an intermediate retry the loop
                    // absorbs: this is the only signal that a specific account has gone bad. At
                    // Debug an account silently failing every lookup presents in production as
                    // nothing but latency, with the log staying quiet until ALL accounts fail.
                    _logger.LogInformation(
                        "[{SteamAccount}] Request timed out for job {ItemId}, trying next account...",
                        accountManager.Account.Username, jobId);
                }

                if (sent == 0 && refusedByFullQueue > 0)
                {
                    // Nothing was wrong with the item or the accounts; there was simply no room.
                    _logger.LogWarning(
                        "Game Coordinator queues full ({QueueLimit} per account); refusing itemid {ItemId}",
                        MaxQueuedPerAccount, jobId);
                    throw new GameCoordinatorBusyException();
                }

                _logger.LogError("All account attempts failed for itemid {ItemId}", jobId);
                return null;
            }
            finally
            {
                if (!answered)
                {
                    // Nobody is driving this lookup any more. Anyone who joined it gets the same
                    // "no answer" now, rather than sitting on a dead list until their own timeout -
                    // and the next caller for this item starts a fresh attempt instead of joining it.
                    // Only the list this leader is still on: after an abandon there is none, and
                    // the itemid may already belong to someone else's fresh lookup.
                    if (ListOf(jobId, tcs) is { } ownList)
                    {
                        ResolvePendingRequest(jobId, null, onlyList: ownList);
                    }
                }
                RemovePendingRequest(jobId, tcs);
            }
        }

        // An account a lookup may be sent to. One holding a GC session, normally. But if *no*
        // account holds one, a logged-on account is still tried: a Welcome we failed to see must
        // not be able to take every lookup down, and an answer from the GC is itself proof of a
        // session (see OnGCMessage), so one success puts things right.
        private bool IsUsable(SteamAccountManager accountManager) =>
            accountManager.IsConnected && accountManager.IsLoggedIn
            && (accountManager.HasGCSession || !_accountManagers.Any(am => am.IsReady));

        // Atomically join jobId's pending-waiter list, creating it when this is the first caller.
        // Returns true when this caller created the list (and is therefore the leader that must
        // drive the GC request); false when it joined an in-flight request as a waiter.
        //
        // The list is re-checked under its own lock so a waiter can never attach to a list that
        // ResolvePendingRequest has already pulled from the dictionary: such a caller finds the
        // entry stale and loops to create a fresh leader entry instead of orphaning its TCS on a
        // list nobody will resolve (which would stall it to a spurious timeout).
        internal bool JoinOrCreatePendingRequest(ulong jobId, TaskCompletionSource<CEconItemPreviewDataBlock?> tcs)
        {
            var newList = new List<TaskCompletionSource<CEconItemPreviewDataBlock?>> { tcs };
            while (true)
            {
                var list = _pendingRequests.GetOrAdd(jobId, newList);
                if (ReferenceEquals(list, newList))
                {
                    return true; // we created it -> leader
                }

                lock (list)
                {
                    // Attach only while this list is still the live dictionary entry. Resolution
                    // removes the entry before resolving under this same lock, so a stale list
                    // means the request already completed and we must retry as a new leader.
                    if (_pendingRequests.TryGetValue(jobId, out var current) && ReferenceEquals(current, list))
                    {
                        list.Add(tcs);
                        return false; // joined as waiter
                    }
                }
                // Stale list; loop and retry.
            }
        }

        // Removes one waiter from a job's pending list, dropping the job entry when it was the last.
        internal void RemovePendingRequest(ulong jobId, TaskCompletionSource<CEconItemPreviewDataBlock?> tcs)
        {
            if (_pendingRequests.TryGetValue(jobId, out var list))
            {
                lock (list)
                {
                    list.Remove(tcs);
                    if (list.Count == 0)
                    {
                        _pendingRequests.TryRemove(jobId, out _);
                    }
                }
            }
        }

        // The leader of a lookup giving it up because its caller has gone: succeeds, and drops the
        // job, only when the leader is the sole entry on the list. Decided under the list's lock,
        // which is the lock a joining waiter takes - so a waiter either got on first (and this
        // returns false: the lookup must go on) or finds the entry gone and starts its own.
        internal bool TryAbandonPendingRequest(ulong jobId, TaskCompletionSource<CEconItemPreviewDataBlock?> tcs)
        {
            if (!_pendingRequests.TryGetValue(jobId, out var list))
            {
                return true;
            }
            lock (list)
            {
                if (list.Count != 1 || !ReferenceEquals(list[0], tcs))
                {
                    return false;
                }
                list.Clear();
                _pendingRequests.TryRemove(new KeyValuePair<ulong, List<TaskCompletionSource<CEconItemPreviewDataBlock?>>>(jobId, list));
                return true;
            }
        }

        // The live pending list for a job, if this waiter is on it.
        private List<TaskCompletionSource<CEconItemPreviewDataBlock?>>? ListOf(
            ulong jobId, TaskCompletionSource<CEconItemPreviewDataBlock?> tcs)
        {
            if (_pendingRequests.TryGetValue(jobId, out var list))
            {
                lock (list)
                {
                    if (list.Contains(tcs)) return list;
                }
            }
            return null;
        }

        // Resolves every waiter on a job's pending list with the GC's result. Removal is atomic
        // with resolution: the list is pulled from the dictionary *first* and only then resolved
        // under its lock, so a waiter joining concurrently either attaches before the removal (and
        // is resolved here) or finds the entry gone and retries as a fresh leader - it can never be
        // orphaned on a list about to be dropped. TrySetResult (not SetResult) keeps a duplicate
        // response, or a waiter already completed by a coalesced-timeout, from throwing and killing
        // the callback loop.
        //
        // `onlyList`, when given, restricts this to that exact list: a leader winding up its own
        // lookup must not resolve a newer one that has since taken the same itemid.
        internal void ResolvePendingRequest(ulong itemId, CEconItemPreviewDataBlock? item,
            List<TaskCompletionSource<CEconItemPreviewDataBlock?>>? onlyList = null)
        {
            if (onlyList != null)
            {
                if (!_pendingRequests.TryRemove(
                        new KeyValuePair<ulong, List<TaskCompletionSource<CEconItemPreviewDataBlock?>>>(itemId, onlyList)))
                {
                    return;
                }
                lock (onlyList)
                {
                    foreach (var tcs in onlyList)
                    {
                        tcs.TrySetResult(item);
                    }
                }
                return;
            }

            if (_pendingRequests.TryRemove(itemId, out var pendingList))
            {
                lock (pendingList)
                {
                    foreach (var tcs in pendingList)
                    {
                        tcs.TrySetResult(item);
                    }
                }
            }
        }

        private SteamAccountManager? GetNextAvailableAccount(HashSet<int> attemptedAccounts)
        {
            // Round-robin selection, but skip already attempted accounts. Concurrent callers read
            // and advance _currentAccountIndex, so the read-modify-write is locked - otherwise two
            // requests can pick the same account and defeat the rotation and per-account throttle.
            lock (_accountSelectionLock)
            {
                for (int i = 0; i < _accountManagers.Count; i++)
                {
                    var index = (_currentAccountIndex + i) % _accountManagers.Count;
                    if (!attemptedAccounts.Contains(index))
                    {
                        _currentAccountIndex = (index + 1) % _accountManagers.Count;
                        return _accountManagers[index];
                    }
                }
                return null;
            }
        }

        // Sends one lookup on an account, after waiting for its one-per-second slot. The wait is
        // bounded (GameCoordinatorBusyException when the line is already MaxQueuedPerAccount long)
        // and cancellable; once the slot is ours the send itself is not.
        private async Task SendGCRequest(SteamAccountManager accountManager, ulong s, ulong a, ulong d, ulong m,
            ulong jobId, CancellationToken cancellationToken)
        {
            if (accountManager.EnterQueue() > MaxQueuedPerAccount)
            {
                accountManager.LeaveQueue();
                throw new GameCoordinatorBusyException();
            }

            var holdingSlot = false;
            try
            {
                await accountManager.RateLimitSemaphore.WaitAsync(cancellationToken);
                holdingSlot = true;

                var timeSinceLastRequest = DateTime.UtcNow - accountManager.LastRequestTime;
                var minimumInterval = TimeSpan.FromSeconds(1);

                if (timeSinceLastRequest < minimumInterval)
                {
                    var waitTime = minimumInterval - timeSinceLastRequest;
                    _logger.LogTrace("[{SteamAccount}] Rate limiting: waiting {WaitMilliseconds:F0}ms", accountManager.Account.Username, waitTime.TotalMilliseconds);
                    await Task.Delay(waitTime, cancellationToken);
                }

                accountManager.LastRequestTime = DateTime.UtcNow;

                var request = new ClientGCMsgProtobuf<CMsgGCCStrike15_v2_Client2GCEconPreviewDataBlockRequest>(
                    (uint)ECsgoGCMsg.k_EMsgGCCStrike15_v2_Client2GCEconPreviewDataBlockRequest);
                request.Body.param_s = s;
                request.Body.param_a = a;
                request.Body.param_d = d;
                request.Body.param_m = m;

                SendToGC(accountManager, request);
                _logger.LogTrace("[{SteamAccount}] Sent GC request for itemid {ItemId}", accountManager.Account.Username, jobId);
            }
            finally
            {
                if (holdingSlot)
                {
                    accountManager.RateLimitSemaphore.Release();
                }
                accountManager.LeaveQueue();
            }
        }

        // The one place a lookup leaves the process. A seam so a test can stand in for the wire.
        internal Action<SteamAccountManager, ClientGCMsgProtobuf<CMsgGCCStrike15_v2_Client2GCEconPreviewDataBlockRequest>> SendToGC { get; set; }
            = (accountManager, request) => accountManager.GC.Send(request, 730);

        public async Task ConnectAsync()
        {
            await _connectLock.WaitAsync();
            try
            {
                // A concurrent caller may already have brought an account up (the on-demand guard
                // in GetItemInfoAsync fires ConnectAsync from every lookup while !_isRunning).
                if (_isRunning && _accountManagers.Any(am => am.IsConnected && am.IsLoggedIn))
                {
                    return;
                }

                _logger.LogInformation("ConnectAsync called - connecting {AccountCount} Steam accounts", _accountManagers.Count);

                // The callback loops must pump while we connect (the Connected/LoggedOn callbacks are
                // what establish the session), so _isRunning has to be set before they start. Spawn a
                // fresh set only when we weren't already pumping, so a retry after a failed connect
                // doesn't stack duplicate loops on top of live ones.
                var alreadyPumping = _isRunning;
                _isRunning = true;

                if (!alreadyPumping)
                {
                    foreach (var accountManager in _accountManagers)
                    {
                        _ = Task.Run(() =>
                        {
                            _logger.LogDebug("[{SteamAccount}] Starting callback manager loop", accountManager.Account.Username);
                            while (_isRunning)
                            {
                                // A throw from a callback handler (e.g. a malformed GC message) must
                                // not escape and kill this loop - that would silently take the account
                                // offline (no logons, reconnects, or GC responses) until the process
                                // restarts. Log and keep pumping.
                                try
                                {
                                    accountManager.Manager.RunWaitCallbacks(TimeSpan.FromSeconds(1));
                                }
                                catch (Exception ex)
                                {
                                    _logger.LogError(ex, "[{SteamAccount}] Callback loop error", accountManager.Account.Username);
                                }
                            }
                            _logger.LogDebug("[{SteamAccount}] Callback manager loop ended", accountManager.Account.Username);
                        });
                    }
                }

                // Kick off (re)connection of every account.
                foreach (var accountManager in _accountManagers)
                {
                    _ = ConnectAccount(accountManager);
                }

                // Wait for at least one account to be ready
                var timeout = DateTime.UtcNow.AddSeconds(15);
                while (DateTime.UtcNow < timeout)
                {
                    if (_accountManagers.Any(am => am.IsConnected && am.IsLoggedIn))
                    {
                        _logger.LogInformation("At least one Steam account connected successfully");
                        return;
                    }
                    _logger.LogDebug("Waiting for account connections...");
                    await Task.Delay(1000);
                }

                var connectedCount = _accountManagers.Count(am => am.IsConnected && am.IsLoggedIn);
                if (connectedCount == 0)
                {
                    // Reset _isRunning (which stops the loops we just started) so the on-demand guard
                    // in GetItemInfoAsync retries on the next lookup rather than leaving the service
                    // "running" but permanently disconnected, 404ing every GC request forever.
                    _isRunning = false;
                    throw new Exception("Failed to connect any Steam accounts");
                }

                _logger.LogInformation("Steam service started with {ConnectedCount}/{AccountCount} accounts connected", connectedCount, _accountManagers.Count);
            }
            finally
            {
                _connectLock.Release();
            }
        }

        private async Task ConnectAccount(SteamAccountManager accountManager)
        {
            try
            {
                _logger.LogInformation("[{SteamAccount}] Connecting account", accountManager.Account.Username);
                accountManager.Client.Connect();
                await Task.Delay(2000); // Give some time for connection
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "[{SteamAccount}] Failed to connect account", accountManager.Account.Username);
            }
        }

        public void Disconnect()
        {
            _logger.LogInformation("Disconnecting from Steam...");
            _isRunning = false;
            foreach (var accountManager in _accountManagers)
            {
                accountManager.Dispose();
            }
        }

        private void OnConnected(SteamClient.ConnectedCallback callback, SteamAccountManager accountManager)
        {
            _logger.LogInformation("[{SteamAccount}] Steam client connected", accountManager.Account.Username);
            accountManager.IsConnected = true;
            _ = LogOnAsync(accountManager); // async auth; don't block the callback thread
        }

        // Steam no longer accepts the legacy username+password logon (it returns InvalidPassword).
        // A cached refresh token logs on directly; otherwise we exchange the credentials for a new
        // token through the authentication service, cache it, and log on with that. No
        // authenticator is supplied, so this covers accounts without Steam Guard; an account that
        // requires a Guard code will throw during the credential exchange.
        private async Task LogOnAsync(SteamAccountManager accountManager)
        {
            var username = accountManager.Account.Username;

            // A token Steam later rejects is dropped in OnLoggedOn, which calls back here; with no
            // cached token this then falls through to a fresh credential auth.
            var cachedToken = _tokenStore.Get(username);
            if (cachedToken != null)
            {
                _logger.LogInformation("[{SteamAccount}] Logging on with cached token", username);
                accountManager.UsedCachedToken = true;
                accountManager.User.LogOn(new SteamUser.LogOnDetails
                {
                    Username = username,
                    AccessToken = cachedToken,
                });
                return;
            }

            try
            {
                _logger.LogInformation("[{SteamAccount}] Authenticating", username);
                accountManager.UsedCachedToken = false;
                var session = await accountManager.Client.Authentication.BeginAuthSessionViaCredentialsAsync(new AuthSessionDetails
                {
                    Username = username,
                    Password = accountManager.Account.Password,
                    IsPersistentSession = true, // long-lived refresh token we can reuse across restarts
                });

                var poll = await session.PollingWaitForResultAsync();

                // Key by the configured username so the next lookup (also by it) hits.
                _tokenStore.Set(username, poll.RefreshToken);

                _logger.LogInformation("[{SteamAccount}] Logging on", username);
                accountManager.User.LogOn(new SteamUser.LogOnDetails
                {
                    Username = poll.AccountName,
                    AccessToken = poll.RefreshToken,
                });
            }
            catch (Exception ex)
            {
                // Bad credentials, or an account that needs a Steam Guard code we don't supply.
                _logger.LogError(ex, "[{SteamAccount}] Authentication failed", username);
            }
        }

        private void OnDisconnected(SteamClient.DisconnectedCallback callback, SteamAccountManager accountManager)
        {
            _logger.LogInformation("[{SteamAccount}] Steam client disconnected. User initiated: {UserInitiated}", accountManager.Account.Username, callback.UserInitiated);
            accountManager.IsConnected = false;
            accountManager.IsLoggedIn = false;
            MarkGCSessionLost(accountManager, rehello: false);

            if (!callback.UserInitiated && _isRunning)
            {
                _logger.LogWarning("[{SteamAccount}] Disconnection was not user-initiated, attempting to reconnect...", accountManager.Account.Username);
                _ = Task.Run(async () =>
                {
                    await Task.Delay(5000); // Wait 5 seconds before reconnecting
                    if (_isRunning && !accountManager.IsConnected)
                    {
                        _logger.LogInformation("[{SteamAccount}] Reconnecting Steam account", accountManager.Account.Username);
                        accountManager.Client.Connect();
                    }
                });
            }
        }

        private void OnLoggedOn(SteamUser.LoggedOnCallback callback, SteamAccountManager accountManager)
        {
            var username = accountManager.Account.Username;
            _logger.LogInformation("[{SteamAccount}] Steam logon result: {LogonResult}", username, callback.Result);
            if (callback.Result != EResult.OK)
            {
                _logger.LogError("[{SteamAccount}] Failed to log on to Steam: {LogonResult}", username, callback.Result);

                // A cached token Steam rejected (expired, revoked, password changed, ...): drop it
                // and re-authenticate with credentials. The credential path sets UsedCachedToken
                // false, so a failure there just logs and never loops back here.
                if (accountManager.UsedCachedToken)
                {
                    _logger.LogWarning("[{SteamAccount}] Cached token rejected; re-authenticating with credentials", username);
                    accountManager.UsedCachedToken = false;
                    _tokenStore.Remove(username);
                    _ = LogOnAsync(accountManager);
                }
                return;
            }

            accountManager.IsLoggedIn = true;

            // Launch CS:GO to connect to game coordinator
            var playGame = new ClientMsgProtobuf<CMsgClientGamesPlayed>(EMsg.ClientGamesPlayed);
            playGame.Body.games_played.Add(new CMsgClientGamesPlayed.GamePlayed
            {
                game_id = new GameID(730)
            });
            accountManager.Client.Send(playGame);

            // Ask the Game Coordinator for a session, and keep asking until it grants one.
            _ = RunHelloLoopAsync(accountManager);
        }

        // Sends Hello until the GC welcomes this account. One Hello used to be sent, five seconds
        // after logon, and if the GC was down or slow at that moment the account stayed logged on
        // and useless until the process restarted - every lookup routed to it timing out.
        //
        // Stops when the session arrives, when the account logs off or disconnects, when the
        // service stops, or when a newer loop has been started for the same account.
        internal async Task RunHelloLoopAsync(SteamAccountManager accountManager)
        {
            var generation = accountManager.NextHelloGeneration();
            bool Current() => accountManager.HelloGeneration == generation
                && accountManager.IsConnected && accountManager.IsLoggedIn && !accountManager.HasGCSession;

            for (var attempt = 0; ; attempt++)
            {
                await Task.Delay(HelloDelay(attempt));
                if (!Current() || !_isRunning)
                {
                    return;
                }

                if (attempt == 3)
                {
                    // Once, when it has clearly not been a slow start. ServerStatus carries it from here.
                    _logger.LogWarning(
                        "[{SteamAccount}] Game Coordinator has not answered Hello after {Attempts} attempts; still trying",
                        accountManager.Account.Username, attempt);
                }
                else
                {
                    _logger.LogDebug("[{SteamAccount}] Sending Hello to the Game Coordinator (attempt {Attempt})",
                        accountManager.Account.Username, attempt + 1);
                }

                try
                {
                    SendHello(accountManager);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "[{SteamAccount}] Failed to send Hello", accountManager.Account.Username);
                }
            }
        }

        // The GC has accepted this account's session (a Welcome, a HAVE_SESSION status, or simply
        // an answer to a lookup).
        internal void MarkGCSessionEstablished(SteamAccountManager accountManager)
        {
            if (accountManager.HasGCSession) return;
            accountManager.HasGCSession = true;
            accountManager.NextHelloGeneration(); // stop any Hello loop
            _logger.LogInformation("[{SteamAccount}] Game Coordinator session established", accountManager.Account.Username);
        }

        // The session is gone: the GC said so, or the Steam connection under it went. With
        // `rehello` (the GC dropped us while Steam is still up) start asking for it back.
        internal void MarkGCSessionLost(SteamAccountManager accountManager, bool rehello)
        {
            var had = accountManager.HasGCSession;
            accountManager.HasGCSession = false;
            accountManager.NextHelloGeneration(); // stop any Hello loop; a new one starts below
            if (had)
            {
                _logger.LogWarning("[{SteamAccount}] Game Coordinator session lost", accountManager.Account.Username);
            }
            if (rehello && _isRunning && accountManager.IsConnected && accountManager.IsLoggedIn)
            {
                _ = RunHelloLoopAsync(accountManager);
            }
        }

        private void OnLoggedOff(SteamUser.LoggedOffCallback callback, SteamAccountManager accountManager)
        {
            _logger.LogInformation("[{SteamAccount}] Steam user logged off. Result: {LogoffResult}", accountManager.Account.Username, callback.Result);
            accountManager.IsLoggedIn = false;
            MarkGCSessionLost(accountManager, rehello: false);
        }

        private void OnGCMessage(SteamGameCoordinator.MessageCallback callback, SteamAccountManager accountManager)
        {
            if (callback.AppID != 730) return;

            if (callback.EMsg == (uint)ECsgoGCMsg.k_EMsgGCCStrike15_v2_Client2GCEconPreviewDataBlockResponse)
            {
                var response = new ClientGCMsgProtobuf<CMsgGCCStrike15_v2_Client2GCEconPreviewDataBlockResponse>(callback.Message);
                var responseItemId = response.Body.iteminfo?.itemid ?? 0;
                // Only a GC we have a session with answers lookups.
                MarkGCSessionEstablished(accountManager);

                if (_pendingRequests.ContainsKey(responseItemId))
                {
                    CEconItemPreviewDataBlock? item = null;
                    if (response.Body.iteminfo != null)
                    {
                        item = response.Body.iteminfo;
                    }
                    else
                    {
                        _logger.LogDebug("[{SteamAccount}] No item info in response", accountManager.Account.Username);
                    }

                    // Pull the pending list from the dictionary and resolve every waiter on it
                    // atomically (see ResolvePendingRequest).
                    ResolvePendingRequest(responseItemId, item);
                }
                else
                {
                    _logger.LogDebug("[{SteamAccount}] No pending request found for ItemID: {ItemId}", accountManager.Account.Username, responseItemId);
                }
            }
            else if (callback.EMsg == (uint)EGCBaseClientMsg.k_EMsgGCClientConnectionStatus)
            {
                var response = new ClientGCMsgProtobuf<CMsgConnectionStatus>(callback.Message);
                _logger.LogDebug("[{SteamAccount}] GC Connection Status:{GCConnectionStatus}, WaitSeconds:{GCWaitSeconds}", accountManager.Account.Username, response.Body.status, response.Body.wait_seconds);

                if (response.Body.status == GCConnectionStatus.GCConnectionStatus_HAVE_SESSION)
                {
                    MarkGCSessionEstablished(accountManager);
                }
                else
                {
                    // The GC is going down, has dropped us, or has us in its logon queue. Lookups
                    // go to other accounts until it takes us back.
                    _logger.LogWarning("[{SteamAccount}] Not properly connected to Game Coordinator!", accountManager.Account.Username);
                    MarkGCSessionLost(accountManager, rehello: true);
                }
            }
            else if (callback.EMsg == (uint)EGCBaseClientMsg.k_EMsgGCClientWelcome)
            {
                var response = new ClientGCMsgProtobuf<CMsgClientWelcome>(callback.Message);
                _logger.LogInformation("[{SteamAccount}] GC Welcome Received, version: {GCVersion}", accountManager.Account.Username, response.Body.version);
                MarkGCSessionEstablished(accountManager);
            }
            else if (callback.EMsg == (uint)ECsgoGCMsg.k_EMsgGCCStrike15_v2_ClientLogonFatalError)
            {
                var response = new ClientGCMsgProtobuf<CMsgGCCStrike15_v2_ClientLogonFatalError>(callback.Message);
                _logger.LogError("[{SteamAccount}] GC Fatal Logon Error: Code:{GCErrorCode}, Message: {GCErrorMessage}", accountManager.Account.Username, response.Body.errorcode, response.Body.message);
            }
            else if (callback.EMsg == (uint)ECsgoGCMsg.k_EMsgGCCStrike15_v2_GC2ClientGlobalStats)
            {
                _logger.LogTrace("[{SteamAccount}] GC Global Stats Received", accountManager.Account.Username);
            }
            else if (callback.EMsg == (uint)ECsgoGCMsg.k_EMsgGCCStrike15_v2_MatchmakingGC2ClientHello)
            {
                _logger.LogDebug("[{SteamAccount}] GC Hello Received", accountManager.Account.Username);
            }
            else if (callback.EMsg == (uint)ECsgoGCMsg.k_EMsgGCCStrike15_v2_ClientGCRankUpdate)
            {
                _logger.LogTrace("[{SteamAccount}] GC Rank Update Received", accountManager.Account.Username);
            }
            else
            {
                _logger.LogDebug("[{SteamAccount}] Unhandled GC Message Received: {GCMessageId}", accountManager.Account.Username, callback.EMsg);
            }
        }
    }

    // There is no account to ask: the server is running without Steam credentials. Still an
    // InvalidOperationException, which is what this case has always thrown.
    public sealed class GameCoordinatorUnavailableException()
        : InvalidOperationException("No Steam accounts configured");

    // Every account that could have taken a lookup already has a full line of them waiting.
    public sealed class GameCoordinatorBusyException() : Exception("The Game Coordinator queue is full");
}
