namespace CSGOSkinAPI.Services
{
    // What an inventory came to the last time this server built it: how many items, and what the
    // priced ones add up to - the two figures the page puts at the top.
    //
    // Kept for a link preview (see LinkPreviewService), which may say only what the server already
    // knows. Remembered for as long as a looked-up profile is (SteamProfileService keeps a found
    // one ten minutes), since a preview names the owner or says nothing at all; a few bytes in the
    // same cache the inventory itself sits in.
    public sealed record InventorySummary(int Items, long ValueCents)
    {
        private static readonly TimeSpan Kept = TimeSpan.FromMinutes(10);

        private static string Key(ulong steamId) => $"invsum:{steamId}";

        internal static void Remember(IMemoryCache cache, ulong steamId, InventorySummary summary) =>
            cache.Set(Key(steamId), summary, new MemoryCacheEntryOptions
            {
                Size = 32,
                AbsoluteExpirationRelativeToNow = Kept,
            });

        internal static InventorySummary? Peek(IMemoryCache cache, ulong steamId) =>
            cache.TryGetValue(Key(steamId), out InventorySummary? summary) ? summary : null;
    }
}
