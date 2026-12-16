namespace CSGOSkinAPI.Services
{
    // On how many pages a browser drew an item in 3D since the process started, and on how many it
    // could not, by reason, for /health.
    //
    // Where the 3D view fails the page simply keeps Steam's picture, which is right for whoever is
    // looking and also means that nobody will ever report it. So the page says so here, at most
    // once a page for each reason, and says once that it drew something, without which there would
    // be no telling a few failures from most of them (skin3d.js: report). The reasons are a fixed
    // list, because anyone can post to this: an unknown one is refused, never kept or logged.
    public sealed class View3dCounters
    {
        // gpu: no graphics card to draw on. worker: its script did not load or run. lost: the
        // browser took the graphics card back. files: one of the item's files did not come.
        // draw: anything else.
        private static readonly string[] Reasons = ["gpu", "worker", "lost", "files", "draw"];
        private readonly long[] _failed = new long[Reasons.Length];
        private long _drawn;

        public long Drawn => Interlocked.Read(ref _drawn);

        public Dictionary<string, long> Failed =>
            Reasons.Select((reason, at) => (reason, Count: Interlocked.Read(ref _failed[at])))
                .ToDictionary(entry => entry.reason, entry => entry.Count);

        public void CountDrawn() => Interlocked.Increment(ref _drawn);

        // False for a reason that is not one of ours.
        public bool CountFailed(string? reason)
        {
            var at = Array.IndexOf(Reasons, reason);
            if (at < 0) return false;
            Interlocked.Increment(ref _failed[at]);
            return true;
        }
    }
}
