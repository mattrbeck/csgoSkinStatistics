using System.IO.Compression;
namespace CSGOSkinAPI.Services
{
    public class DatabaseService
    {
        private readonly string _connectionString;
        private readonly string _databasePath;
        private readonly ILogger<DatabaseService> _logger;

        // The logger is an optional trailing parameter rather than a required leading one because
        // `databasePath` already has to stay first and defaulted: the DI registration in Program.cs
        // is a plain AddSingleton<DatabaseService>(), which resolves the logger from the container
        // and falls back to the default for the path, while tests construct the service directly
        // with only a throwaway path. NullLogger keeps those direct constructions silent rather
        // than making every call site pass a sink it does not care about.
        public DatabaseService(string? databasePath = null, ILogger<DatabaseService>? logger = null)
        {
            _databasePath = databasePath ?? "searches.db";
            _connectionString = $"Data Source={_databasePath};foreign keys=true;";
            _logger = logger ?? NullLogger<DatabaseService>.Instance;
        }

        // Opens a connection with a busy timeout so a read that lands during a write waits for the
        // lock instead of failing immediately with SQLITE_BUSY. The warm service writes
        // concurrently with cache-hit reads, so this matters under load.
        private async Task<SqliteConnection> OpenConnectionAsync()
        {
            var connection = new SqliteConnection(_connectionString);
            await connection.OpenAsync();
            await using var pragma = connection.CreateCommand();
            // synchronous=NORMAL: in WAL mode a commit then appends to the log without waiting for
            // the disk to confirm it (the default, FULL, syncs on every commit; the sync moves to
            // the checkpoint instead). The file cannot be corrupted by it. What can be lost, to a
            // power cut or a kernel crash and not to this process dying, is the last few commits -
            // and everything in here is a cache of something Steam or Skinport will tell us again,
            // or a count that can be a few short.
            // Unlike journal_mode it is a property of the connection, so it is set on each one.
            pragma.CommandText = "PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;";
            await pragma.ExecuteNonQueryAsync();
            return connection;
        }

        public async Task InitializeDatabaseAsync()
        {
            using var connection = await OpenConnectionAsync();

            // WAL lets readers and a writer proceed concurrently (the default rollback journal
            // blocks readers during a write). It is a persistent property of the database file,
            // so setting it once at startup is enough.
            await using (var walCommand = connection.CreateCommand())
            {
                walCommand.CommandText = "PRAGMA journal_mode=WAL;";
                await walCommand.ExecuteNonQueryAsync();
            }

            // `itemid` is a sound PRIMARY KEY because it is immutable identity: the GC mints
            // a new itemid whenever an item's config changes (stickers, name tag, ...), so a
            // row here never goes stale. Caveat: non-paint types (music kits, graffiti,
            // passes, ...) decode with itemid == 0 and would all collide on key 0 — they are
            // filtered out before persistence in SaveItemWithExtrasAsync.
            var createTableCommand = @"
                CREATE TABLE IF NOT EXISTS searches (
                    itemid INTEGER PRIMARY KEY NOT NULL,
                    defindex INTEGER NOT NULL,
                    paintindex INTEGER NOT NULL,
                    rarity INTEGER NOT NULL,
                    quality INTEGER NOT NULL,
                    paintwear INTEGER NOT NULL,
                    paintseed INTEGER NOT NULL,
                    inventory INTEGER NOT NULL,
                    origin INTEGER NOT NULL,
                    stattrak INTEGER NOT NULL,
                    killeatervalue INTEGER
                )";

            using var command = new SqliteCommand(createTableCommand, connection);
            await command.ExecuteNonQueryAsync();

            // killeatervalue (the live StatTrak kill count) was added after this table shipped;
            // back-fill the column on pre-existing databases. SQLite has no "ADD COLUMN IF NOT
            // EXISTS", so a duplicate-column error just means the migration already ran.
            try
            {
                using var alterCommand = new SqliteCommand(
                    "ALTER TABLE searches ADD COLUMN killeatervalue INTEGER", connection);
                await alterCommand.ExecuteNonQueryAsync();
                // Information, and only on the branch that actually altered the file: on a fresh
                // database the CREATE above already carries the column, so this line appearing at
                // all means an older cache was upgraded in place - exactly the once-in-a-deployment
                // event an operator wants in the log.
                _logger.LogInformation(
                    "Applied schema migration: added column {ColumnName} to {TableName}.",
                    "killeatervalue", "searches");
            }
            catch (SqliteException ex) when (ex.SqliteErrorCode == 1 && ex.Message.Contains("duplicate column name"))
            {
                // Column already exists - the migration already ran. Any other SqliteException
                // (I/O error, SQLITE_BUSY, corruption) is left to propagate rather than be silently
                // mistaken for "already migrated" and surface later as a GetOrdinal failure on reads.
                _logger.LogDebug(
                    "Schema migration for {TableName}.{ColumnName} already applied.",
                    "searches", "killeatervalue");
            }


            foreach (var tableName in new[] { "stickers", "keychains" })
            {
                var createStickerTableCommand = @$"
                    CREATE TABLE IF NOT EXISTS {tableName} (
                        itemid INTEGER NOT NULL,
                        slot INTEGER NOT NULL,
                        sticker_id INTEGER NOT NULL,
                        wear REAL NOT NULL,
                        scale REAL,
                        rotation REAL,
                        tint_id INTEGER,
                        offset_x REAL,
                        offset_y REAL,
                        offset_z REAL,
                        pattern INTEGER,
                        highlight_reel INTEGER,
                        wrapped_sticker INTEGER,
                        FOREIGN KEY (itemid) REFERENCES searches(itemid) ON DELETE CASCADE
                )";

                using var stickersCommand = new SqliteCommand(createStickerTableCommand, connection);
                await stickersCommand.ExecuteNonQueryAsync();

                // wrapped_sticker (the Sticker Slab's sealed sticker id) was added after these
                // tables shipped, so back-fill the column on pre-existing cache databases.
                // SQLite has no "ADD COLUMN IF NOT EXISTS"; a duplicate column just no-ops.
                try
                {
                    using var alterCommand = new SqliteCommand(
                        $"ALTER TABLE {tableName} ADD COLUMN wrapped_sticker INTEGER", connection);
                    await alterCommand.ExecuteNonQueryAsync();
                    _logger.LogInformation(
                        "Applied schema migration: added column {ColumnName} to {TableName}.",
                        "wrapped_sticker", tableName);
                }
                catch (SqliteException ex) when (ex.SqliteErrorCode == 1 && ex.Message.Contains("duplicate column name"))
                {
                    // Column already exists - the migration already ran. Any other SqliteException
                    // is left to propagate rather than be silently mistaken for "already migrated".
                    _logger.LogDebug(
                        "Schema migration for {TableName}.{ColumnName} already applied.",
                        tableName, "wrapped_sticker");
                }

                // The index name carries the table name because index names are unique per
                // database, not per table. Both tables used to ask for an index called `itemid`:
                // the first CREATE made it on `stickers`, and IF NOT EXISTS then turned the second
                // into a silent no-op, so `keychains` had no index at all and every read, and every
                // delete-before-rewrite, of an item's charms scanned the whole table.
                var createIndexCommand = @$"CREATE INDEX IF NOT EXISTS {tableName}_itemid ON {tableName} (itemid)";
                using var indexCommand = new SqliteCommand(createIndexCommand, connection);
                await indexCommand.ExecuteNonQueryAsync();
            }

            // The shared-name index described above, left behind on `stickers` in databases created
            // before the per-table names. stickers_itemid now covers the same column, so keeping it
            // would only cost a second index write per sticker row.
            using (var dropLegacyIndexCommand = new SqliteCommand("DROP INDEX IF EXISTS itemid", connection))
            {
                await dropLegacyIndexCommand.ExecuteNonQueryAsync();
            }

            // Log of background inventory warms (one row per owner steamid, refreshed on
            // each warm). Doubles as the throttle that keeps a burst of cache misses for
            // one owner from re-fetching their inventory over and over.
            var createWarmsTableCommand = @"
                CREATE TABLE IF NOT EXISTS inventory_warms (
                    steamid INTEGER PRIMARY KEY NOT NULL,
                    last_warmed TEXT NOT NULL,
                    items_cached INTEGER NOT NULL
                )";
            using var warmsCommand = new SqliteCommand(createWarmsTableCommand, connection);
            await warmsCommand.ExecuteNonQueryAsync();

            // The last good /api/inventory payload per owner, gzip-compressed, so a Steam throttle
            // or outage can be answered with a marked-stale copy instead of an error. Bounded by
            // age and row count on every write (see SaveInventorySnapshotAsync); the fetched_at
            // index is what makes both prunes cheap.
            var createSnapshotsTableCommand = @"
                CREATE TABLE IF NOT EXISTS inventory_snapshots (
                    steamid INTEGER PRIMARY KEY NOT NULL,
                    fetched_at TEXT NOT NULL,
                    payload BLOB NOT NULL
                )";
            using var snapshotsCommand = new SqliteCommand(createSnapshotsTableCommand, connection);
            await snapshotsCommand.ExecuteNonQueryAsync();
            using var snapshotsIndexCommand = new SqliteCommand(
                "CREATE INDEX IF NOT EXISTS inventory_snapshots_fetched_at ON inventory_snapshots (fetched_at)", connection);
            await snapshotsIndexCommand.ExecuteNonQueryAsync();

            // Skinport base prices, keyed by market_hash_name (the same key the item's decoded name
            // and Steam's inventory descriptions use). Persisted so a restart serves last-known
            // prices immediately while PriceService refreshes in the background. Unlike `searches`,
            // these are time-varying, hence the separate table and the shared updated_at stamp.
            //
            // In this table and in sale_prices, a name the feeds split by `version` (a Doppler's
            // phases) has one extra row per phase, keyed "<market_hash_name>\t<version>" - see
            // PriceService.VersionKey. The row under the bare name is the blend of them all.
            var createPricesTableCommand = @"
                CREATE TABLE IF NOT EXISTS prices (
                    market_hash_name TEXT PRIMARY KEY NOT NULL,
                    min_cents INTEGER,
                    suggested_cents INTEGER,
                    updated_at TEXT NOT NULL
                )";
            using var pricesCommand = new SqliteCommand(createPricesTableCommand, connection);
            await pricesCommand.ExecuteNonQueryAsync();

            // What items actually SOLD for, from Skinport's sales-history feed, as opposed to the
            // `prices` table's live-listing asks. This is a running index rather than a mirror of
            // the feed: an item only appears in the feed's windows while it keeps selling, so a
            // rarely-traded item would blink out of a plain snapshot. Rows here are never deleted,
            // so the last sale we ever observed stays available (and ages, via updated_at, into an
            // approximate value) long after the item stops trading. That matters because those are
            // exactly the items with no live listing to fall back on.
            //
            // sale_window records which window the median came from ("24h"/"7d"/"30d"/"90d") and
            // volume how many sales backed it, so a thinly-traded median can be flagged. pooled is
            // 1 when several feed rows shared this market_hash_name (Doppler phases, gem tiers) and
            // were combined, since we can't tell those apart from a Steam name alone.
            var createSalePricesTableCommand = @"
                CREATE TABLE IF NOT EXISTS sale_prices (
                    market_hash_name TEXT PRIMARY KEY NOT NULL,
                    median_cents INTEGER NOT NULL,
                    volume INTEGER NOT NULL,
                    sale_window TEXT NOT NULL,
                    pooled INTEGER NOT NULL,
                    updated_at TEXT NOT NULL
                )";
            using var salePricesCommand = new SqliteCommand(createSalePricesTableCommand, connection);
            await salePricesCommand.ExecuteNonQueryAsync();

            // How many times each thing happened on each day (see UsageCounts): at most one row a
            // name a day, so some thousands a year, and never pruned.
            var createUsageTableCommand = @"
                CREATE TABLE IF NOT EXISTS usage_counts (
                    day TEXT NOT NULL,
                    name TEXT NOT NULL,
                    count INTEGER NOT NULL,
                    PRIMARY KEY (day, name)
                ) WITHOUT ROWID";
            using var usageCommand = new SqliteCommand(createUsageTableCommand, connection);
            await usageCommand.ExecuteNonQueryAsync();

            // Lifecycle: once per process start. The path is the field an operator most often wants
            // when the cache appears empty - it is relative by default, so which working directory
            // the app was launched from decides which file it actually opened.
            _logger.LogInformation("Database schema ready at {DatabasePath}.", _databasePath);
        }

        // Adds to the day's counts, all of them or none.
        public async Task AddUsageAsync(IReadOnlyDictionary<(string Day, string Name), long> counts)
        {
            using var connection = await OpenConnectionAsync();
            using var transaction = connection.BeginTransaction();
            using var add = new SqliteCommand(@"INSERT INTO usage_counts (day, name, count) VALUES (@day, @name, @count)
                ON CONFLICT (day, name) DO UPDATE SET count = count + excluded.count", connection, transaction);
            var day = add.Parameters.Add("@day", SqliteType.Text);
            var name = add.Parameters.Add("@name", SqliteType.Text);
            var count = add.Parameters.Add("@count", SqliteType.Integer);
            foreach (var (key, times) in counts)
            {
                (day.Value, name.Value, count.Value) = (key.Day, key.Name, times);
                await add.ExecuteNonQueryAsync();
            }
            await transaction.CommitAsync();
        }

        // Each name's total for one day, since two others, and altogether, and the first day of all.
        public async Task<(string? Since, IReadOnlyDictionary<string, long[]> Totals)> LoadUsageAsync(
            string today, string week, string month)
        {
            using var connection = await OpenConnectionAsync();
            using var command = new SqliteCommand(@"SELECT name, MIN(day),
                SUM(CASE WHEN day = @today THEN count ELSE 0 END), SUM(CASE WHEN day >= @week THEN count ELSE 0 END),
                SUM(CASE WHEN day >= @month THEN count ELSE 0 END), SUM(count) FROM usage_counts GROUP BY name", connection);
            command.Parameters.AddWithValue("@today", today);
            command.Parameters.AddWithValue("@week", week);
            command.Parameters.AddWithValue("@month", month);
            using var reader = await command.ExecuteReaderAsync();
            string? since = null;
            var totals = new Dictionary<string, long[]>(StringComparer.Ordinal);
            while (await reader.ReadAsync())
            {
                var first = reader.GetString(1);
                if (since == null || string.CompareOrdinal(first, since) < 0) since = first;
                totals[reader.GetString(0)] = [reader.GetInt64(2), reader.GetInt64(3), reader.GetInt64(4), reader.GetInt64(5)];
            }
            return (since, totals);
        }

        // Load the whole persisted price map, each row carrying its own last-seen time (updated_at
        // is per item, refreshed only when that item is in the feed). Empty when never populated.
        public async Task<Dictionary<string, (int? MinCents, int? SuggestedCents, DateTime UpdatedAt)>> LoadPricesAsync()
        {
            using var connection = await OpenConnectionAsync();

            using var command = new SqliteCommand(
                "SELECT market_hash_name, min_cents, suggested_cents, updated_at FROM prices", connection);
            using var reader = await command.ExecuteReaderAsync();

            var prices = new Dictionary<string, (int?, int?, DateTime)>(StringComparer.Ordinal);
            while (await reader.ReadAsync())
            {
                var name = reader.GetString(0);
                int? min = reader.IsDBNull(1) ? null : reader.GetInt32(1);
                int? suggested = reader.IsDBNull(2) ? null : reader.GetInt32(2);
                var updatedAt = DateTime.Parse(reader.GetString(3), null, DateTimeStyles.RoundtripKind);
                prices[name] = (min, suggested, updatedAt);
            }

            // Debug, not Information: PriceService already reports a non-empty load at Information,
            // and this fires on every refresh cycle rather than once. Its value is the zero case
            // that PriceService's guard skips - "the snapshot is empty" looks identical to "the
            // snapshot never loaded" from the outside otherwise.
            _logger.LogDebug("Loaded {PriceRowCount} persisted price rows.", prices.Count);
            return prices;
        }

        // Upsert the current Skinport feed. Items in the feed are (re)written with updatedAt; items
        // NOT in the feed are left untouched, so a delisted variant keeps its last-known value and
        // ages naturally (PriceService flags it approximate once it's over a week stale).
        public async Task SavePricesAsync(IReadOnlyDictionary<string, (int? MinCents, int? SuggestedCents)> prices, DateTime updatedAt)
        {
            using var connection = await OpenConnectionAsync();
            using var transaction = (SqliteTransaction)await connection.BeginTransactionAsync();

            const string upsert = @"INSERT OR REPLACE INTO prices (market_hash_name, min_cents, suggested_cents, updated_at)
                VALUES (@name, @min, @suggested, @updated_at)";
            // One command for the whole batch, its parameters rebound per row: a fresh command per
            // row re-prepares the statement every time, which across a ~21k-row feed was most of
            // this method's CPU and allocation.
            using var command = new SqliteCommand(upsert, connection, transaction);
            var nameParameter = command.Parameters.Add("@name", SqliteType.Text);
            var minParameter = command.Parameters.Add("@min", SqliteType.Integer);
            var suggestedParameter = command.Parameters.Add("@suggested", SqliteType.Integer);
            command.Parameters.AddWithValue("@updated_at", updatedAt.ToString("o"));
            foreach (var (name, price) in prices)
            {
                nameParameter.Value = name;
                minParameter.Value = (object?)price.MinCents ?? DBNull.Value;
                suggestedParameter.Value = (object?)price.SuggestedCents ?? DBNull.Value;
                await command.ExecuteNonQueryAsync();
            }

            await transaction.CommitAsync();

            // One line for the whole feed, after the commit. Deliberately not per row: the Skinport
            // catalogue is tens of thousands of entries and this loop is the single largest write in
            // the app.
            _logger.LogDebug(
                "Persisted {PriceRowCount} price rows stamped {PricesUpdatedAt:u}.", prices.Count, updatedAt);
        }

        // Load the whole persisted sale-price index, each row carrying its own last-seen time.
        // Empty when never populated.
        public async Task<Dictionary<string, (int MedianCents, int Volume, string Window, bool Pooled, DateTime UpdatedAt)>> LoadSalePricesAsync()
        {
            using var connection = await OpenConnectionAsync();

            using var command = new SqliteCommand(
                "SELECT market_hash_name, median_cents, volume, sale_window, pooled, updated_at FROM sale_prices",
                connection);
            using var reader = await command.ExecuteReaderAsync();

            var sales = new Dictionary<string, (int, int, string, bool, DateTime)>(StringComparer.Ordinal);
            while (await reader.ReadAsync())
            {
                var name = reader.GetString(0);
                var updatedAt = DateTime.Parse(reader.GetString(5), null, DateTimeStyles.RoundtripKind);
                sales[name] = (reader.GetInt32(1), reader.GetInt32(2), reader.GetString(3), reader.GetInt32(4) != 0, updatedAt);
            }
            return sales;
        }

        // Upsert the sales observed in the current feed. Names absent from this batch are left
        // untouched rather than deleted, which is what makes the table a running index: an item
        // that has stopped selling keeps the last median we ever saw for it, with its original
        // timestamp, so PriceService can age it into an approximate value instead of losing it.
        public async Task SaveSalePricesAsync(
            IReadOnlyDictionary<string, (int MedianCents, int Volume, string Window, bool Pooled)> sales,
            DateTime updatedAt)
        {
            using var connection = await OpenConnectionAsync();
            using var transaction = (SqliteTransaction)await connection.BeginTransactionAsync();

            const string upsert = @"INSERT OR REPLACE INTO sale_prices
                (market_hash_name, median_cents, volume, sale_window, pooled, updated_at)
                VALUES (@name, @median, @volume, @window, @pooled, @updated_at)";
            // One command, parameters rebound per row - see SavePricesAsync.
            using var command = new SqliteCommand(upsert, connection, transaction);
            var nameParameter = command.Parameters.Add("@name", SqliteType.Text);
            var medianParameter = command.Parameters.Add("@median", SqliteType.Integer);
            var volumeParameter = command.Parameters.Add("@volume", SqliteType.Integer);
            var windowParameter = command.Parameters.Add("@window", SqliteType.Text);
            var pooledParameter = command.Parameters.Add("@pooled", SqliteType.Integer);
            command.Parameters.AddWithValue("@updated_at", updatedAt.ToString("o"));
            foreach (var (name, sale) in sales)
            {
                nameParameter.Value = name;
                medianParameter.Value = sale.MedianCents;
                volumeParameter.Value = sale.Volume;
                windowParameter.Value = sale.Window;
                pooledParameter.Value = sale.Pooled ? 1 : 0;
                await command.ExecuteNonQueryAsync();
            }

            await transaction.CommitAsync();
        }

        public async Task<List<CEconItemPreviewDataBlock.Sticker>> GetStickersAsync(ulong itemId, bool stickersTable)
        {
            using var connection = await OpenConnectionAsync();
            return await ReadStickersAsync(itemId, stickersTable, connection);
        }

        // Reads an item's stickers or keychains over an already-open connection, so a single-item
        // read (GetItemAsync) or a batched one (GetItemsAsync) can pull every item's extras without
        // opening a fresh connection per call.
        private static async Task<List<CEconItemPreviewDataBlock.Sticker>> ReadStickersAsync(ulong itemId, bool stickersTable, SqliteConnection connection)
        {
            const string stickersQuery = "SELECT * FROM stickers WHERE itemid = @itemid ORDER BY slot";
            const string keychainsQuery = "SELECT * FROM keychains WHERE itemid = @itemid ORDER BY slot";
            var query = stickersTable ? stickersQuery : keychainsQuery;
            using var command = new SqliteCommand(query, connection);
            command.Parameters.AddWithValue("@itemid", (long)itemId);

            var stickers = new List<CEconItemPreviewDataBlock.Sticker>();
            using var reader = await command.ExecuteReaderAsync();

            var slotOrd = reader.GetOrdinal("slot");
            var stickerIdOrd = reader.GetOrdinal("sticker_id");
            var wearOrd = reader.GetOrdinal("wear");
            var scaleOrd = reader.GetOrdinal("scale");
            var rotationOrd = reader.GetOrdinal("rotation");
            var tintIdOrd = reader.GetOrdinal("tint_id");
            var offsetXOrd = reader.GetOrdinal("offset_x");
            var offsetYOrd = reader.GetOrdinal("offset_y");
            var offsetZOrd = reader.GetOrdinal("offset_z");
            var patternOrd = reader.GetOrdinal("pattern");
            var highlightReelOrd = reader.GetOrdinal("highlight_reel");
            var wrappedStickerOrd = reader.GetOrdinal("wrapped_sticker");

            while (await reader.ReadAsync())
            {
                var sticker = new CEconItemPreviewDataBlock.Sticker
                {
                    slot = (uint)reader.GetInt32(slotOrd),
                    sticker_id = (uint)reader.GetInt32(stickerIdOrd),
                    wear = reader.GetFloat(wearOrd)
                };
                if (!reader.IsDBNull(scaleOrd)) sticker.scale = reader.GetFloat(scaleOrd);
                if (!reader.IsDBNull(rotationOrd)) sticker.rotation = reader.GetFloat(rotationOrd);
                if (!reader.IsDBNull(tintIdOrd)) sticker.tint_id = (uint)reader.GetInt32(tintIdOrd);
                if (!reader.IsDBNull(offsetXOrd)) sticker.offset_x = reader.GetFloat(offsetXOrd);
                if (!reader.IsDBNull(offsetYOrd)) sticker.offset_y = reader.GetFloat(offsetYOrd);
                if (!reader.IsDBNull(offsetZOrd)) sticker.offset_z = reader.GetFloat(offsetZOrd);
                if (!reader.IsDBNull(patternOrd)) sticker.pattern = (uint)reader.GetInt32(patternOrd);
                if (!reader.IsDBNull(highlightReelOrd)) sticker.highlight_reel = (uint)reader.GetInt32(highlightReelOrd);
                // Re-attach the Sticker Slab's sealed sticker id as proto field 12, so a cached
                // slab looks identical to a freshly-decoded one and resolves the same way.
                if (!reader.IsDBNull(wrappedStickerOrd))
                {
                    StickerSlab.SetWrappedStickerId(sticker, (uint)reader.GetInt32(wrappedStickerOrd));
                }
                stickers.Add(sticker);
            }

            return stickers;
        }

        // Maps the current `searches` row (from a SELECT *) into an item, without its stickers or
        // keychains - callers attach those over the same connection.
        private static CEconItemPreviewDataBlock MapSearchRow(SqliteDataReader reader)
        {
            var itemIdOrd = reader.GetOrdinal("itemid");
            var defIndexOrd = reader.GetOrdinal("defindex");
            var paintIndexOrd = reader.GetOrdinal("paintindex");
            var rarityOrd = reader.GetOrdinal("rarity");
            var qualityOrd = reader.GetOrdinal("quality");
            var paintWearOrd = reader.GetOrdinal("paintwear");
            var paintSeedOrd = reader.GetOrdinal("paintseed");
            var inventoryOrd = reader.GetOrdinal("inventory");
            var originOrd = reader.GetOrdinal("origin");
            var statTrakOrd = reader.GetOrdinal("stattrak");
            var killEaterOrd = reader.GetOrdinal("killeatervalue");

            var item = new CEconItemPreviewDataBlock
            {
                itemid = (ulong)reader.GetInt64(itemIdOrd),
                defindex = (uint)reader.GetInt32(defIndexOrd),
                paintindex = (uint)reader.GetInt32(paintIndexOrd),
                rarity = (uint)reader.GetInt32(rarityOrd),
                quality = (uint)reader.GetInt32(qualityOrd),
                paintwear = (uint)reader.GetInt32(paintWearOrd),
                paintseed = (uint)reader.GetInt32(paintSeedOrd),
                inventory = (uint)reader.GetInt64(inventoryOrd),
                origin = (uint)reader.GetInt32(originOrd)
            };
            // killeatervalue non-null is both the StatTrak flag and the live kill count.
            // Prefer the stored count; fall back to 0 for legacy rows cached before the
            // column existed (StatTrak presence stays correct, count shows 0 until re-cached).
            if (!reader.IsDBNull(killEaterOrd)) item.killeatervalue = (uint)reader.GetInt64(killEaterOrd);
            else if (reader.GetInt32(statTrakOrd) == 1) item.killeatervalue = 0;
            return item;
        }

        public async Task<CEconItemPreviewDataBlock?> GetItemAsync(ulong itemId)
        {
            using var connection = await OpenConnectionAsync();

            CEconItemPreviewDataBlock item;
            using (var command = new SqliteCommand("SELECT * FROM searches WHERE itemid = @itemid", connection))
            {
                command.Parameters.AddWithValue("@itemid", itemId);
                using var reader = await command.ExecuteReaderAsync();
                if (!await reader.ReadAsync())
                {
                    return null;
                }
                item = MapSearchRow(reader);
            }

            // Same connection for the extras, so a single hit opens one connection instead of three.
            item.stickers.AddRange(await ReadStickersAsync(itemId, true, connection));
            item.keychains.AddRange(await ReadStickersAsync(itemId, false, connection));
            return item;
        }

        // Batched sibling of GetItemAsync: fetches many cached items with their stickers and
        // keychains over a single connection, so rendering a warmed inventory page opens one
        // connection instead of three per asset (thousands for a full inventory). Returns a map from
        // itemid to item; ids that aren't cached are simply absent. Order and duplicates in the
        // input don't matter.
        public async Task<Dictionary<ulong, CEconItemPreviewDataBlock>> GetItemsAsync(IEnumerable<ulong> itemIds)
        {
            var ids = new HashSet<ulong>(itemIds).ToList();
            var result = new Dictionary<ulong, CEconItemPreviewDataBlock>();
            if (ids.Count == 0)
            {
                return result;
            }

            using var connection = await OpenConnectionAsync();

            // Chunk the IN (...) list so even a maxed inventory stays well under SQLite's variable
            // limit (default 999).
            const int chunkSize = 500;
            for (var offset = 0; offset < ids.Count; offset += chunkSize)
            {
                var chunk = ids.GetRange(offset, Math.Min(chunkSize, ids.Count - offset));
                var paramNames = new string[chunk.Count];
                using var command = new SqliteCommand { Connection = connection };
                for (var i = 0; i < chunk.Count; i++)
                {
                    paramNames[i] = $"@id{i}";
                    command.Parameters.AddWithValue(paramNames[i], chunk[i]);
                }
                command.CommandText = $"SELECT * FROM searches WHERE itemid IN ({string.Join(",", paramNames)})";

                using var reader = await command.ExecuteReaderAsync();
                while (await reader.ReadAsync())
                {
                    var item = MapSearchRow(reader);
                    result[item.itemid] = item;
                }
            }

            // Attach extras for the found items over the same connection.
            foreach (var item in result.Values)
            {
                item.stickers.AddRange(await ReadStickersAsync(item.itemid, true, connection));
                item.keychains.AddRange(await ReadStickersAsync(item.itemid, false, connection));
            }

            // One summary line per call, never per chunk and never per row: an inventory page asks
            // about ~2000 ids here and each found id then runs two ReadStickersAsync queries, so
            // anything finer would be thousands of lines for a single page view. The hit ratio is
            // the number that actually matters operationally - it says how much of the inventory
            // the warm service has managed to cache.
            _logger.LogDebug(
                "Batched cache read: {FoundCount} of {RequestedCount} item ids were cached.",
                result.Count, ids.Count);
            return result;
        }

        public async Task SaveItemAsync(CEconItemPreviewDataBlock item)
        {
            using var connection = await OpenConnectionAsync();
            await InsertSearchRowAsync(item, connection, null);
        }

        private static async Task InsertSearchRowAsync(CEconItemPreviewDataBlock item, SqliteConnection connection, SqliteTransaction? transaction)
        {
            var insert = @"
                INSERT OR REPLACE INTO searches
                (itemid, defindex, paintindex, rarity, quality, paintwear, paintseed, inventory, origin, stattrak, killeatervalue)
                VALUES (@itemid, @defindex, @paintindex, @rarity, @quality, @paintwear, @paintseed, @inventory, @origin, @stattrak, @killeatervalue)";

            using var command = new SqliteCommand(insert, connection, transaction);
            command.Parameters.AddWithValue("@itemid", (long)item.itemid);
            command.Parameters.AddWithValue("@defindex", item.defindex);
            command.Parameters.AddWithValue("@paintindex", item.paintindex);
            command.Parameters.AddWithValue("@rarity", item.rarity);
            command.Parameters.AddWithValue("@quality", item.quality);
            command.Parameters.AddWithValue("@paintwear", item.paintwear);
            command.Parameters.AddWithValue("@paintseed", item.paintseed);
            command.Parameters.AddWithValue("@inventory", item.inventory);
            command.Parameters.AddWithValue("@origin", item.origin);
            command.Parameters.AddWithValue("@stattrak", item.ShouldSerializekilleatervalue() ? 1 : 0);
            // The live kill count when present, so cache hits keep it (not just the flag).
            command.Parameters.AddWithValue("@killeatervalue", DbValue(item.StatTrakKills()));

            await command.ExecuteNonQueryAsync();
        }

        public async Task SaveItemWithExtrasAsync(CEconItemPreviewDataBlock itemInfo)
        {
            if (!IsKeyable(itemInfo))
            {
                return;
            }

            using var connection = await OpenConnectionAsync();
            using var transaction = (SqliteTransaction)await connection.BeginTransactionAsync();
            await WriteItemWithExtrasAsync(itemInfo, connection, transaction);
            await transaction.CommitAsync();
        }

        // The same, for many items in ONE transaction, and the number saved. This is the warmer's
        // write: an inventory is up to 2,000 items, and a transaction apiece is 2,000 commits -
        // each its own append to the log, and its own turn at the write lock that a viewer's
        // lookup may be waiting behind - where one transaction is a single commit of a few
        // hundred kilobytes. All or nothing: a failure part-way leaves none of the batch, which is
        // the right outcome for a cache fill - the warmer tries that owner again after a short
        // wait rather than a day's (see UnsavedWarmCooldown in InventoryWarmService).
        public async Task<int> SaveItemsWithExtrasAsync(IEnumerable<CEconItemPreviewDataBlock> items)
        {
            using var connection = await OpenConnectionAsync();
            using var transaction = (SqliteTransaction)await connection.BeginTransactionAsync();

            var saved = 0;
            foreach (var item in items)
            {
                if (!IsKeyable(item))
                {
                    continue;
                }
                await WriteItemWithExtrasAsync(item, connection, transaction);
                saved++;
            }

            await transaction.CommitAsync();
            return saved;
        }

        private bool IsKeyable(CEconItemPreviewDataBlock itemInfo)
        {
            // Music kits, graffiti, passes, standalone stickers, tools, etc. decode
            // with itemid == 0 (it is intrinsic to those defindex types, not a missing
            // value). Since `searches.itemid` is the PRIMARY KEY, persisting any of them
            // would collapse every zero-itemid item onto key 0 and, with INSERT OR
            // REPLACE, silently overwrite each other. These items carry no expensive
            // float/seed worth caching, so skip them. (See docs/inventory-endpoint-cert.md.)
            if (itemInfo.itemid == 0)
            {
                // Debug, not Warning: this is the designed outcome for a whole class of item, not a
                // fault, and it scales with traffic - a warm walks a 2000-item inventory and every
                // music kit, graffiti and pass in it lands here. Warning per item is precisely the
                // noise the ConstDataService review flagged. defindex is carried so an operator can
                // still tell *which* type was skipped without a line per item telling them.
                _logger.LogDebug(
                    "Skipped caching a non-keyable item (defindex {DefIndex}): itemid is 0.",
                    itemInfo.defindex);
                return false;
            }
            return true;
        }

        private static async Task WriteItemWithExtrasAsync(CEconItemPreviewDataBlock itemInfo,
            SqliteConnection connection, SqliteTransaction transaction)
        {
            // Persist the row and its extras atomically, and idempotently: re-saving the
            // same itemid must not duplicate sticker/keychain rows. The searches row uses
            // INSERT OR REPLACE, but the extras are plain INSERTs into tables with no
            // unique constraint on (itemid, slot) — slots are deliberately non-unique so
            // stacked stickers can share a slot — so we clear and rewrite the whole set
            // rather than relying on an upsert. (See docs/inventory-endpoint-cert.md 3b.)
            await InsertSearchRowAsync(itemInfo, connection, transaction);
            await ClearExtrasAsync(itemInfo.itemid, connection, transaction);

            if (itemInfo.stickers?.Count > 0)
            {
                await SaveStickersAsync(itemInfo.itemid, itemInfo.stickers, true, connection, transaction);
            }

            if (itemInfo.keychains?.Count > 0)
            {
                await SaveStickersAsync(itemInfo.itemid, itemInfo.keychains, false, connection, transaction);
            }
        }

        // An optional proto field (see StickerFields) binds as its value when present and as SQL
        // NULL when absent, so the round-trip through ReadStickersAsync restores exactly what the
        // wire carried - "absent" never comes back as a real 0.
        private static object DbValue<T>(T? value) where T : struct
            => value.HasValue ? value.Value : DBNull.Value;

        private static async Task ClearExtrasAsync(ulong itemId, SqliteConnection connection, SqliteTransaction transaction)
        {
            foreach (var table in new[] { "stickers", "keychains" })
            {
                using var command = new SqliteCommand($"DELETE FROM {table} WHERE itemid = @itemid", connection, transaction);
                command.Parameters.AddWithValue("@itemid", (long)itemId);
                await command.ExecuteNonQueryAsync();
            }
        }

        private static async Task SaveStickersAsync(ulong itemId, List<CEconItemPreviewDataBlock.Sticker> items, bool stickerTable, SqliteConnection connection, SqliteTransaction transaction)
        {
            const string insertSchema = @"
                (itemid, slot, sticker_id, wear, scale, rotation, tint_id, offset_x, offset_y, offset_z, pattern, highlight_reel, wrapped_sticker) VALUES
                (@itemid, @slot, @sticker_id, @wear, @scale, @rotation, @tint_id, @offset_x, @offset_y, @offset_z, @pattern, @highlight_reel, @wrapped_sticker)";
            const string insertStickersQuery = @"INSERT INTO stickers " + insertSchema;
            const string insertKeychainsQuery = @"INSERT INTO keychains " + insertSchema;

            var insertQuery = stickerTable ? insertStickersQuery : insertKeychainsQuery;

            foreach (var item in items)
            {
                using var insertCommand = new SqliteCommand(insertQuery, connection, transaction);
                insertCommand.Parameters.AddWithValue("@itemid", (long)itemId);
                insertCommand.Parameters.AddWithValue("@slot", item.slot);
                insertCommand.Parameters.AddWithValue("@sticker_id", item.sticker_id);
                insertCommand.Parameters.AddWithValue("@wear", item.wear);
                insertCommand.Parameters.AddWithValue("@scale", DbValue(item.Scale()));
                insertCommand.Parameters.AddWithValue("@rotation", DbValue(item.Rotation()));
                insertCommand.Parameters.AddWithValue("@tint_id", DbValue(item.TintId()));
                insertCommand.Parameters.AddWithValue("@offset_x", DbValue(item.OffsetX()));
                insertCommand.Parameters.AddWithValue("@offset_y", DbValue(item.OffsetY()));
                insertCommand.Parameters.AddWithValue("@offset_z", DbValue(item.OffsetZ()));
                insertCommand.Parameters.AddWithValue("@pattern", DbValue(item.Pattern()));
                insertCommand.Parameters.AddWithValue("@highlight_reel", DbValue(item.HighlightReel()));
                // Sticker Slab's sealed sticker id, carried in the unmodeled proto field 12.
                var wrapped = StickerSlab.GetWrappedStickerId(item);
                insertCommand.Parameters.AddWithValue("@wrapped_sticker", wrapped != 0 ? wrapped : DBNull.Value);
                await insertCommand.ExecuteNonQueryAsync();
            }
        }

        public async Task<DateTime?> GetLastWarmAsync(ulong steamid)
        {
            using var connection = await OpenConnectionAsync();

            using var command = new SqliteCommand("SELECT last_warmed FROM inventory_warms WHERE steamid = @steamid", connection);
            command.Parameters.AddWithValue("@steamid", (long)steamid);

            var value = await command.ExecuteScalarAsync();
            if (value is string text
                && DateTime.TryParse(text, null, DateTimeStyles.RoundtripKind, out var lastWarmed))
            {
                return lastWarmed;
            }

            // No row for this owner is the ordinary case (never warmed) and returns null silently.
            if (value is null or DBNull)
            {
                return null;
            }

            // A row that exists but whose last_warmed cannot be read back as a timestamp. SQLite
            // columns are dynamically typed, so a hand-edited or externally-written row can hold a
            // BLOB or a number (which reads here as "not a string"), or a string that simply isn't a
            // date - and that last shape used to throw FormatException straight out of DateTime.Parse.
            //
            // Both shapes disarm the 24h cooldown this value exists to enforce, and Steam rate-limits
            // the inventory endpoint per server IP with a long ban behind a 429, so neither may be
            // left to repeat. The throw was the worse of the two: it escaped
            // InventoryWarmService.WarmInventoryAsync *before* the RecordWarmAsync that arms the
            // cooldown, so the row was never overwritten and the drain loop hit it again on every
            // subsequent enqueue of that owner - forever, with no warm ever succeeding.
            //
            // Delete the row rather than stamping a repaired timestamp over it. "Never warmed" is a
            // state the schema and every caller already represent exactly, and it is the honest one:
            // we do not know when, or whether, this owner was warmed. Writing UtcNow instead would
            // invent a warm that never happened and suppress a real one for 24h, and there would be
            // no truthful items_cached to write beside it. Deleting also keeps the fix independent of
            // what the caller does next: the warmer happens to follow a null with RecordWarmAsync
            // (INSERT OR REPLACE on the steamid primary key), which would mask this, but a caller
            // that reads the cooldown without recording a warm would otherwise re-read the same
            // unreadable row indefinitely.
            _logger.LogWarning(
                "inventory_warms row for {SteamId} has an unreadable last_warmed ({ValueType}); "
                + "deleting the row so the warm cooldown re-establishes on the next warm.",
                steamid, value.GetType().Name);

            using var deleteCommand = new SqliteCommand(
                "DELETE FROM inventory_warms WHERE steamid = @steamid", connection);
            deleteCommand.Parameters.AddWithValue("@steamid", (long)steamid);
            await deleteCommand.ExecuteNonQueryAsync();

            return null;
        }

        // Stores the exact bytes /api/inventory just returned for this owner, replacing any older
        // copy, then prunes: rows older than retentionDays, and the oldest rows beyond maxRows. The
        // prunes run here rather than on a timer so the table can never grow between sweeps - a
        // bounded table on a small disk matters more than the few milliseconds per write.
        public async Task SaveInventorySnapshotAsync(ulong steamid, byte[] payload, int retentionDays, int maxRows)
        {
            byte[] compressed;
            using (var buffer = new MemoryStream())
            {
                using (var gzip = new GZipStream(buffer, CompressionLevel.Fastest, leaveOpen: true))
                {
                    gzip.Write(payload);
                }
                compressed = buffer.ToArray();
            }

            using var connection = await OpenConnectionAsync();
            using (var upsert = new SqliteCommand(@"INSERT OR REPLACE INTO inventory_snapshots
                (steamid, fetched_at, payload) VALUES (@steamid, @fetched_at, @payload)", connection))
            {
                upsert.Parameters.AddWithValue("@steamid", (long)steamid);
                upsert.Parameters.AddWithValue("@fetched_at", DateTime.UtcNow.ToString("o"));
                upsert.Parameters.AddWithValue("@payload", compressed);
                await upsert.ExecuteNonQueryAsync();
            }
            using (var pruneOld = new SqliteCommand(
                "DELETE FROM inventory_snapshots WHERE fetched_at < @cutoff", connection))
            {
                pruneOld.Parameters.AddWithValue("@cutoff", DateTime.UtcNow.AddDays(-retentionDays).ToString("o"));
                await pruneOld.ExecuteNonQueryAsync();
            }
            using (var pruneExcess = new SqliteCommand(@"DELETE FROM inventory_snapshots WHERE steamid NOT IN
                (SELECT steamid FROM inventory_snapshots ORDER BY fetched_at DESC LIMIT @max)", connection))
            {
                pruneExcess.Parameters.AddWithValue("@max", maxRows);
                await pruneExcess.ExecuteNonQueryAsync();
            }
        }

        // The stored payload, decompressed, with when it was fetched; null when this owner has no
        // snapshot. A row whose payload will not decompress is treated as absent and removed, for
        // the same reason GetLastWarmAsync deletes an unreadable row: a bad row must not be re-read
        // on every throttle.
        public async Task<(byte[] Payload, DateTime FetchedAt)?> GetInventorySnapshotAsync(ulong steamid)
        {
            using var connection = await OpenConnectionAsync();
            using var command = new SqliteCommand(
                "SELECT fetched_at, payload FROM inventory_snapshots WHERE steamid = @steamid", connection);
            command.Parameters.AddWithValue("@steamid", (long)steamid);
            using var reader = await command.ExecuteReaderAsync();
            if (!await reader.ReadAsync())
            {
                return null;
            }

            try
            {
                var fetchedAt = DateTime.Parse(reader.GetString(0), null, DateTimeStyles.RoundtripKind);
                var compressed = (byte[])reader.GetValue(1);
                using var gzip = new GZipStream(new MemoryStream(compressed), CompressionMode.Decompress);
                using var output = new MemoryStream();
                gzip.CopyTo(output);
                return (output.ToArray(), fetchedAt);
            }
            catch (Exception ex) when (ex is FormatException or InvalidDataException or InvalidCastException)
            {
                _logger.LogWarning(ex, "inventory_snapshots row for {SteamId} is unreadable; deleting it", steamid);
                reader.Close();
                using var delete = new SqliteCommand(
                    "DELETE FROM inventory_snapshots WHERE steamid = @steamid", connection);
                delete.Parameters.AddWithValue("@steamid", (long)steamid);
                await delete.ExecuteNonQueryAsync();
                return null;
            }
        }

        public async Task RecordWarmAsync(ulong steamid, int itemsCached)
        {
            using var connection = await OpenConnectionAsync();

            const string upsertQuery = @"INSERT OR REPLACE INTO inventory_warms
                (steamid, last_warmed, items_cached)
                VALUES (@steamid, @last_warmed, @items_cached)";
            using var command = new SqliteCommand(upsertQuery, connection);
            command.Parameters.AddWithValue("@steamid", (long)steamid);
            command.Parameters.AddWithValue("@last_warmed", DateTime.UtcNow.ToString("o"));
            command.Parameters.AddWithValue("@items_cached", itemsCached);
            await command.ExecuteNonQueryAsync();

            // Debug: InventoryWarmService already reports the completed warm at Information. This
            // one is the write itself, which it also performs *before* fetching (with a count of 0)
            // to arm the cooldown - so a Debug pair here is what distinguishes "the warm was
            // attempted and the throttle armed" from "the warm never started".
            _logger.LogDebug(
                "Recorded warm for {SteamId} with {CachedCount} cached items.", steamid, itemsCached);
        }
    }
}
