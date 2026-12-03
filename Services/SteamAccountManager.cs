namespace CSGOSkinAPI.Services
{
    public class SteamAccountManager
    {
        public SteamClient Client { get; }
        public SteamUser User { get; }
        public SteamGameCoordinator GC { get; }
        public CallbackManager Manager { get; }
        public SteamAccount Account { get; }
        public bool IsConnected { get; set; }
        public bool IsLoggedIn { get; set; }
        // Whether the in-flight logon used a cached refresh token, so a rejection can fall back
        // to a fresh credential auth (see SteamService.OnLoggedOn).
        public bool UsedCachedToken { get; set; }
        public DateTime LastRequestTime { get; set; } = DateTime.MinValue;
        public SemaphoreSlim RateLimitSemaphore { get; } = new(1, 1);

        // Whether the CS2 Game Coordinator has accepted this account's session. Being logged on to
        // Steam is not that: the GC is a separate service that has to answer our Hello, and it
        // goes down on its own (every Tuesday, for one) while the Steam logon stays up. Written on
        // this account's callback thread, read on request threads.
        private volatile bool _hasGCSession;
        public bool HasGCSession { get => _hasGCSession; set => _hasGCSession = value; }

        // Logged on *and* holding a GC session: the only state in which a lookup can be answered.
        public bool IsReady => IsConnected && IsLoggedIn && HasGCSession;

        // Bumped whenever the Hello loop should start over or stop (a new logon, a lost session, a
        // disconnect), so an older loop can tell it has been superseded.
        private int _helloGeneration;
        public int HelloGeneration => Volatile.Read(ref _helloGeneration);
        public int NextHelloGeneration() => Interlocked.Increment(ref _helloGeneration);

        // Lookups waiting for this account's one-per-second send slot, including the one sending.
        private int _queuedRequests;
        public int QueuedRequests => Volatile.Read(ref _queuedRequests);
        public int EnterQueue() => Interlocked.Increment(ref _queuedRequests);
        public void LeaveQueue() => Interlocked.Decrement(ref _queuedRequests);

        public SteamAccountManager(SteamAccount account)
        {
            Account = account;
            Client = new SteamClient();
            User = Client.GetHandler<SteamUser>()!;
            GC = Client.GetHandler<SteamGameCoordinator>()!;
            Manager = new CallbackManager(Client);
        }

        public void Dispose()
        {
            RateLimitSemaphore?.Dispose();
            Client?.Disconnect();
        }
    }
}
