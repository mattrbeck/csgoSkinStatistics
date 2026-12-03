namespace CSGOSkinAPI.Services
{
    // How /api answered each item lookup since the process started, for /health.
    //
    // An item can be answered three ways, and they cost very different things: from the link
    // itself (a self-contained link carries the whole item; nothing is asked of anyone), from the
    // database (an item seen before), or by asking the Game Coordinator through a logged-in bot
    // account - the only path that needs Steam accounts, a session, and a place in a
    // one-a-second line. How much traffic still arrives at that third door is the number that
    // says what the accounts are for; nothing recorded it.
    //
    // Counts only, with the time counting began so they can be read as rates. They reset with the
    // process, which is the only period /health describes anyway.
    public sealed class LookupCounters
    {
        private long _certificate;
        private long _cache;
        private long _gameCoordinator;
        private long _gameCoordinatorFailed;

        public DateTimeOffset Since { get; } = DateTimeOffset.UtcNow;

        // Decoded from a self-contained inspect link.
        public void CountCertificate() => Interlocked.Increment(ref _certificate);

        // Found in the database.
        public void CountCache() => Interlocked.Increment(ref _cache);

        // Asked of the Game Coordinator, and answered with an item.
        public void CountGameCoordinator() => Interlocked.Increment(ref _gameCoordinator);

        // Needed the Game Coordinator and got no item from it: no session, a full queue, or an
        // answer that named none.
        public void CountGameCoordinatorFailed() => Interlocked.Increment(ref _gameCoordinatorFailed);

        public (long Certificate, long Cache, long GameCoordinator, long GameCoordinatorFailed) Snapshot =>
            (Interlocked.Read(ref _certificate), Interlocked.Read(ref _cache),
                Interlocked.Read(ref _gameCoordinator), Interlocked.Read(ref _gameCoordinatorFailed));
    }
}
