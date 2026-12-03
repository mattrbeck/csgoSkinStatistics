using Microsoft.Data.Sqlite;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using CSGOSkinAPI.Services;
using CSGOSkinAPI.Models;
using SteamKit2.GC.CSGO.Internal;
using Xunit;

namespace csgoSkinStatistics.Tests.Services;

[Collection("Database Tests")]
public class DatabaseServiceTests : IDisposable
{
    private readonly DatabaseService _databaseService;
    private readonly string _testDbPath;
    private readonly string _testDirectory;

    public DatabaseServiceTests()
    {
        // Each test instance gets its own directory, for the same reason CatalogDirectory exists:
        // the database used to be a bare "test_searches_<guid>.db", which resolves against the
        // shared test working directory that every other test class also runs in. Dispose deleted
        // the .db but not the -wal/-shm siblings WAL mode creates beside it, so every run left two
        // files per test behind in bin/Debug/net10.0 forever. A directory of its own means cleanup
        // is one recursive delete that cannot miss a sibling, and nothing this class writes can
        // collide with a concurrently-running class.
        _testDirectory = Path.Combine(Path.GetTempPath(), $"csgoskin-tests-{Guid.NewGuid():N}");
        Directory.CreateDirectory(_testDirectory);
        _testDbPath = Path.Combine(_testDirectory, "searches.db");

        _databaseService = new DatabaseService(_testDbPath);
    }

    public void Dispose()
    {
        // Delete the WAL siblings explicitly before the directory, exactly as ApiFactory does: a
        // connection still held open by the pool makes the file undeletable on some platforms, and
        // swallowing that per-file leaves the rest of the cleanup to run instead of aborting it.
        foreach (var suffix in new[] { "", "-wal", "-shm" })
        {
            try
            {
                File.Delete(_testDbPath + suffix);
            }
            catch (IOException)
            {
                // Still held open by a pooled connection; it's under a temp directory either way.
            }
        }

        try
        {
            Directory.Delete(_testDirectory, recursive: true);
        }
        catch (DirectoryNotFoundException)
        {
            // Already gone - nothing to clean up.
        }
        catch (IOException)
        {
            // A file inside is still open; the directory is under the OS temp root regardless.
        }
    }

    [Fact]
    public async Task InitializeDatabaseAsync_ShouldCreateTables()
    {
        await _databaseService.InitializeDatabaseAsync();

        using var connection = new SqliteConnection($"Data Source={_testDbPath};foreign keys=true;");
        await connection.OpenAsync();

        var command = new SqliteCommand("SELECT name FROM sqlite_master WHERE type='table'", connection);
        using var reader = await command.ExecuteReaderAsync();

        var tables = new List<string>();
        while (await reader.ReadAsync())
        {
            tables.Add(reader.GetString(0));
        }

        Assert.Contains("searches", tables);
        Assert.Contains("stickers", tables);
        Assert.Contains("keychains", tables);
    }

    private async Task<List<(string Name, string Table)>> IndexesAsync()
    {
        using var connection = new SqliteConnection($"Data Source={_testDbPath};");
        await connection.OpenAsync();
        using var command = new SqliteCommand(
            "SELECT name, tbl_name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'", connection);
        using var reader = await command.ExecuteReaderAsync();
        var indexes = new List<(string, string)>();
        while (await reader.ReadAsync())
        {
            indexes.Add((reader.GetString(0), reader.GetString(1)));
        }
        return indexes;
    }

    [Fact]
    public async Task InitializeDatabaseAsync_IndexesBothExtrasTablesByItemId()
    {
        // Index names are database-wide in SQLite, not per table. Both tables used to ask for an
        // index called `itemid`, so the second CREATE INDEX IF NOT EXISTS found the name taken and
        // did nothing: keychains had no index at all, and every charm lookup scanned the table.
        await _databaseService.InitializeDatabaseAsync();

        var indexes = await IndexesAsync();

        Assert.Contains(("stickers_itemid", "stickers"), indexes);
        Assert.Contains(("keychains_itemid", "keychains"), indexes);
    }

    [Fact]
    public async Task InitializeDatabaseAsync_KeychainLookupsUseTheIndex()
    {
        // The plan is the thing that matters: an index that exists but is not chosen is no better
        // than none.
        await _databaseService.InitializeDatabaseAsync();

        using var connection = new SqliteConnection($"Data Source={_testDbPath};");
        await connection.OpenAsync();
        foreach (var table in new[] { "stickers", "keychains" })
        {
            using var command = new SqliteCommand(
                $"EXPLAIN QUERY PLAN SELECT * FROM {table} WHERE itemid = 1", connection);
            using var reader = await command.ExecuteReaderAsync();
            Assert.True(await reader.ReadAsync());
            var detail = reader.GetString(3);
            Assert.Contains($"USING INDEX {table}_itemid", detail);
        }
    }

    [Fact]
    public async Task InitializeDatabaseAsync_ReplacesTheLegacySharedIndexOnAnExistingDatabase()
    {
        // What production looks like before this runs: the tables exist and the one `itemid` index
        // sits on stickers. Starting up has to add both per-table indexes and retire the old one,
        // which would otherwise be a second copy of stickers_itemid to maintain on every write.
        await _databaseService.InitializeDatabaseAsync();
        using (var connection = new SqliteConnection($"Data Source={_testDbPath};"))
        {
            await connection.OpenAsync();
            foreach (var sql in new[]
            {
                "DROP INDEX stickers_itemid",
                "DROP INDEX keychains_itemid",
                "CREATE INDEX itemid ON stickers (itemid)",
            })
            {
                using var command = new SqliteCommand(sql, connection);
                await command.ExecuteNonQueryAsync();
            }
        }

        await _databaseService.InitializeDatabaseAsync();

        var indexes = await IndexesAsync();
        Assert.Contains(("stickers_itemid", "stickers"), indexes);
        Assert.Contains(("keychains_itemid", "keychains"), indexes);
        Assert.DoesNotContain(indexes, i => i.Name == "itemid");
    }

    [Fact]
    public async Task InitializeDatabaseAsync_IsIdempotent()
    {
        // The ADD COLUMN migrations throw "duplicate column name" once the column exists (which it
        // already does from the CREATE), so a second init must swallow only that and not throw.
        await _databaseService.InitializeDatabaseAsync();
        await _databaseService.InitializeDatabaseAsync();
    }

    [Fact]
    public async Task SaveItemAsync_ShouldSaveItemToDatabase()
    {
        await _databaseService.InitializeDatabaseAsync();

        var item = new CEconItemPreviewDataBlock
        {
            itemid = 12345,
            defindex = 7,
            paintindex = 10,
            rarity = 3,
            quality = 4,
            paintwear = 1065353216, // 1.0 as uint32
            paintseed = 661,
            inventory = 2147483649,
            origin = 8
        };

        await _databaseService.SaveItemAsync(item);

        var retrievedItem = await _databaseService.GetItemAsync(12345);

        Assert.NotNull(retrievedItem);
        Assert.Equal(item.itemid, retrievedItem.itemid);
        Assert.Equal(item.defindex, retrievedItem.defindex);
        Assert.Equal(item.paintindex, retrievedItem.paintindex);
        Assert.Equal(item.rarity, retrievedItem.rarity);
        Assert.Equal(item.quality, retrievedItem.quality);
        Assert.Equal(item.paintwear, retrievedItem.paintwear);
        Assert.Equal(item.paintseed, retrievedItem.paintseed);
        Assert.Equal(item.inventory, retrievedItem.inventory);
        Assert.Equal(item.origin, retrievedItem.origin);
    }

    [Fact]
    public async Task SaveItemAsync_ShouldPreserveStatTrakKillCount()
    {
        await _databaseService.InitializeDatabaseAsync();

        // killeatervalue is the live StatTrak kill count; a cache hit must keep the exact
        // count, not just the StatTrak flag.
        var item = new CEconItemPreviewDataBlock
        {
            itemid = 22222, defindex = 7, paintindex = 282, rarity = 5, quality = 9,
            paintwear = 1065353216, paintseed = 1, inventory = 1, origin = 8,
            killeatervalue = 1373
        };

        await _databaseService.SaveItemAsync(item);
        var retrieved = await _databaseService.GetItemAsync(22222);

        Assert.NotNull(retrieved);
        Assert.True(retrieved.ShouldSerializekilleatervalue());
        Assert.Equal(1373u, retrieved.killeatervalue);
    }

    [Fact]
    public async Task SaveItemAsync_NonStatTrak_HasNoKillCount()
    {
        await _databaseService.InitializeDatabaseAsync();

        // No killeatervalue set: a non-StatTrak item must come back without one (not 0 kills).
        var item = new CEconItemPreviewDataBlock
        {
            itemid = 33333, defindex = 7, paintindex = 282, rarity = 5, quality = 4,
            paintwear = 1065353216, paintseed = 1, inventory = 1, origin = 8
        };

        await _databaseService.SaveItemAsync(item);
        var retrieved = await _databaseService.GetItemAsync(33333);

        Assert.NotNull(retrieved);
        Assert.False(retrieved.ShouldSerializekilleatervalue());
    }

    [Fact]
    public async Task SaveItemWithExtrasAsync_ShouldSaveItemWithStickersAndKeychains()
    {
        await _databaseService.InitializeDatabaseAsync();

        var item = new CEconItemPreviewDataBlock
        {
            itemid = 12345,
            defindex = 7,
            paintindex = 10,
            rarity = 3,
            quality = 4,
            paintwear = 1065353216,
            paintseed = 661,
            inventory = 2147483649,
            origin = 8
        };

        item.stickers.Add(new CEconItemPreviewDataBlock.Sticker
        {
            slot = 0,
            sticker_id = 1,
            wear = 0.5f,
            scale = 1.0f,
            rotation = 0.0f
        });

        item.keychains.Add(new CEconItemPreviewDataBlock.Sticker
        {
            slot = 0,
            sticker_id = 100,
            wear = 0.2f
        });

        await _databaseService.SaveItemWithExtrasAsync(item);

        var retrievedItem = await _databaseService.GetItemAsync(12345);

        Assert.NotNull(retrievedItem);
        Assert.Single(retrievedItem.stickers);
        Assert.Single(retrievedItem.keychains);

        var sticker = retrievedItem.stickers[0];
        Assert.Equal(0u, sticker.slot);
        Assert.Equal(1u, sticker.sticker_id);
        Assert.Equal(0.5f, sticker.wear);

        var keychain = retrievedItem.keychains[0];
        Assert.Equal(0u, keychain.slot);
        Assert.Equal(100u, keychain.sticker_id);
        Assert.Equal(0.2f, keychain.wear);
    }

    private static CEconItemPreviewDataBlock BatchItem(ulong itemid, int stickers = 0)
    {
        var item = new CEconItemPreviewDataBlock
        {
            itemid = itemid, defindex = 7, paintindex = 10, rarity = 3, quality = 4,
            paintwear = 1065353216, paintseed = (uint)(itemid % 1000), inventory = 1, origin = 8
        };
        for (var i = 0; i < stickers; i++)
        {
            item.stickers.Add(new CEconItemPreviewDataBlock.Sticker { slot = (uint)i, sticker_id = (uint)(100 + i) });
        }
        return item;
    }

    [Fact]
    public async Task SaveItemsWithExtrasAsync_SavesEveryKeyableItem_AndSaysHowMany()
    {
        await _databaseService.InitializeDatabaseAsync();

        var saved = await _databaseService.SaveItemsWithExtrasAsync(
            [BatchItem(7001, stickers: 2), BatchItem(0), BatchItem(7002), BatchItem(7003, stickers: 1)]);

        // The itemid-0 item is skipped, as it is one at a time, and not counted.
        Assert.Equal(3, saved);
        Assert.Equal(2, (await _databaseService.GetItemAsync(7001))!.stickers.Count);
        Assert.NotNull(await _databaseService.GetItemAsync(7002));
        Assert.Single((await _databaseService.GetItemAsync(7003))!.stickers);
        Assert.Null(await _databaseService.GetItemAsync(0));
    }

    [Fact]
    public async Task SaveItemsWithExtrasAsync_ReSavingABatch_DoesNotDuplicateExtras()
    {
        await _databaseService.InitializeDatabaseAsync();

        await _databaseService.SaveItemsWithExtrasAsync([BatchItem(7101, stickers: 3)]);
        // The same item twice in one batch, on top of the copy already stored.
        await _databaseService.SaveItemsWithExtrasAsync([BatchItem(7101, stickers: 3), BatchItem(7101, stickers: 3)]);

        Assert.Equal(3, (await _databaseService.GetItemAsync(7101))!.stickers.Count);
    }

    [Fact]
    public async Task SaveItemsWithExtrasAsync_IsOneTransaction_AFailurePartWayLeavesNothing()
    {
        await _databaseService.InitializeDatabaseAsync();

        static IEnumerable<CEconItemPreviewDataBlock> TwoThenThrow()
        {
            yield return BatchItem(7201);
            yield return BatchItem(7202);
            throw new InvalidOperationException("the third item could not be read");
        }

        await Assert.ThrowsAsync<InvalidOperationException>(
            () => _databaseService.SaveItemsWithExtrasAsync(TwoThenThrow()));

        Assert.Null(await _databaseService.GetItemAsync(7201));
        Assert.Null(await _databaseService.GetItemAsync(7202));
    }

    [Fact]
    public async Task SaveItemsWithExtrasAsync_EmptyBatch_SavesNothing()
    {
        await _databaseService.InitializeDatabaseAsync();

        Assert.Equal(0, await _databaseService.SaveItemsWithExtrasAsync([]));
    }

    [Fact]
    public async Task SaveItemWithExtrasAsync_ShouldSkipZeroItemId()
    {
        await _databaseService.InitializeDatabaseAsync();

        // Music kits, graffiti, passes, etc. decode with itemid == 0. They must not
        // be persisted, or they would all collide on the itemid PRIMARY KEY.
        var item = new CEconItemPreviewDataBlock
        {
            itemid = 0,
            defindex = 1314,
            paintindex = 0,
            rarity = 3,
            quality = 4,
            paintwear = 0,
            paintseed = 0,
            inventory = 2147483649,
            origin = 8
        };

        item.stickers.Add(new CEconItemPreviewDataBlock.Sticker { slot = 0, sticker_id = 1, wear = 0.5f });

        await _databaseService.SaveItemWithExtrasAsync(item);

        Assert.Null(await _databaseService.GetItemAsync(0));
        Assert.Empty(await _databaseService.GetStickersAsync(0, true));
    }

    [Fact]
    public async Task SaveItemWithExtrasAsync_ReSavingSameItem_DoesNotDuplicateExtras()
    {
        await _databaseService.InitializeDatabaseAsync();

        CEconItemPreviewDataBlock MakeItem()
        {
            var item = new CEconItemPreviewDataBlock
            {
                itemid = 777,
                defindex = 7,
                paintindex = 10,
                rarity = 3,
                quality = 4,
                paintwear = 1065353216,
                paintseed = 5,
                inventory = 2147483649,
                origin = 8
            };
            item.stickers.Add(new CEconItemPreviewDataBlock.Sticker { slot = 0, sticker_id = 1, wear = 0.1f });
            item.stickers.Add(new CEconItemPreviewDataBlock.Sticker { slot = 1, sticker_id = 2, wear = 0.2f });
            item.keychains.Add(new CEconItemPreviewDataBlock.Sticker { slot = 0, sticker_id = 100, wear = 0.3f });
            return item;
        }

        // Saving the same itemid twice must clear-and-rewrite, not append.
        await _databaseService.SaveItemWithExtrasAsync(MakeItem());
        await _databaseService.SaveItemWithExtrasAsync(MakeItem());

        Assert.Equal(2, (await _databaseService.GetStickersAsync(777, true)).Count);
        Assert.Single(await _databaseService.GetStickersAsync(777, false));
    }

    [Fact]
    public async Task SaveItemWithExtrasAsync_SupportsMultipleStickersInSameSlot()
    {
        await _databaseService.InitializeDatabaseAsync();

        var item = new CEconItemPreviewDataBlock
        {
            itemid = 888,
            defindex = 24,
            paintindex = 688,
            rarity = 4,
            quality = 4,
            paintwear = 1043574843,
            paintseed = 185,
            inventory = 2147483649,
            origin = 8
        };
        // Stacked craft: two stickers share slot 2 (mirrors the live UMP-45 test).
        item.stickers.Add(new CEconItemPreviewDataBlock.Sticker { slot = 2, sticker_id = 4515, wear = 0f });
        item.stickers.Add(new CEconItemPreviewDataBlock.Sticker { slot = 2, sticker_id = 4516, wear = 0f });

        await _databaseService.SaveItemWithExtrasAsync(item);

        var stickers = await _databaseService.GetStickersAsync(888, true);
        Assert.Equal(2, stickers.Count);
        Assert.All(stickers, s => Assert.Equal(2u, s.slot));
        Assert.Equal(new[] { 4515u, 4516u }, stickers.Select(s => s.sticker_id).OrderBy(x => x).ToArray());
    }

    [Fact]
    public async Task GetItemAsync_ShouldReturnNullForNonExistentItem()
    {
        await _databaseService.InitializeDatabaseAsync();

        var result = await _databaseService.GetItemAsync(99999);

        Assert.Null(result);
    }

    [Fact]
    public async Task GetStickersAsync_ShouldReturnCorrectStickers()
    {
        await _databaseService.InitializeDatabaseAsync();

        var item = new CEconItemPreviewDataBlock
        {
            itemid = 12345,
            defindex = 7,
            paintindex = 10,
            rarity = 3,
            quality = 4,
            paintwear = 1065353216,
            paintseed = 661,
            inventory = 2147483649,
            origin = 8
        };

        item.stickers.Add(new CEconItemPreviewDataBlock.Sticker
        {
            slot = 0,
            sticker_id = 1,
            wear = 0.5f
        });

        item.stickers.Add(new CEconItemPreviewDataBlock.Sticker
        {
            slot = 1,
            sticker_id = 2,
            wear = 0.7f
        });

        await _databaseService.SaveItemWithExtrasAsync(item);

        var stickers = await _databaseService.GetStickersAsync(12345, true);

        Assert.Equal(2, stickers.Count);
        Assert.Equal(0u, stickers[0].slot);
        Assert.Equal(1u, stickers[1].slot);
    }

    [Fact]
    public async Task GetItemsAsync_BatchFetchesItemsWithExtras()
    {
        await _databaseService.InitializeDatabaseAsync();

        var a = new CEconItemPreviewDataBlock
        {
            itemid = 1001, defindex = 7, paintindex = 10, rarity = 3, quality = 4,
            paintwear = 1065353216, paintseed = 1, inventory = 1, origin = 8, killeatervalue = 55
        };
        a.stickers.Add(new CEconItemPreviewDataBlock.Sticker { slot = 0, sticker_id = 5, wear = 0.1f });
        var b = new CEconItemPreviewDataBlock
        {
            itemid = 1002, defindex = 9, paintindex = 20, rarity = 5, quality = 9,
            paintwear = 1043574843, paintseed = 2, inventory = 1, origin = 8
        };
        b.keychains.Add(new CEconItemPreviewDataBlock.Sticker { slot = 0, sticker_id = 200, wear = 0.2f });

        await _databaseService.SaveItemWithExtrasAsync(a);
        await _databaseService.SaveItemWithExtrasAsync(b);

        // Both saved ids, plus a duplicate and one that was never cached.
        var map = await _databaseService.GetItemsAsync(new ulong[] { 1001, 1002, 1002, 9999 });

        Assert.Equal(2, map.Count);
        Assert.False(map.ContainsKey(9999));

        var got = map[1001];
        Assert.Equal(7u, got.defindex);
        Assert.True(got.ShouldSerializekilleatervalue());
        Assert.Equal(55u, got.killeatervalue);
        Assert.Single(got.stickers);
        Assert.Equal(5u, got.stickers[0].sticker_id);

        Assert.Single(map[1002].keychains);
        Assert.Equal(200u, map[1002].keychains[0].sticker_id);
        Assert.False(map[1002].ShouldSerializekilleatervalue());
    }

    [Fact]
    public async Task GetItemsAsync_MatchesGetItemAsync_ForOneItem()
    {
        await _databaseService.InitializeDatabaseAsync();

        var item = new CEconItemPreviewDataBlock
        {
            itemid = 555, defindex = 24, paintindex = 688, rarity = 4, quality = 4,
            paintwear = 1043574843, paintseed = 185, inventory = 2147483649, origin = 8
        };
        item.stickers.Add(new CEconItemPreviewDataBlock.Sticker { slot = 2, sticker_id = 4515, wear = 0f });
        item.stickers.Add(new CEconItemPreviewDataBlock.Sticker { slot = 2, sticker_id = 4516, wear = 0f });
        await _databaseService.SaveItemWithExtrasAsync(item);

        var single = await _databaseService.GetItemAsync(555);
        var batched = (await _databaseService.GetItemsAsync(new ulong[] { 555 }))[555];

        Assert.NotNull(single);
        Assert.Equal(single.defindex, batched.defindex);
        Assert.Equal(single.paintseed, batched.paintseed);
        Assert.Equal(single.stickers.Count, batched.stickers.Count);
        Assert.Equal(
            single.stickers.Select(s => s.sticker_id).OrderBy(x => x),
            batched.stickers.Select(s => s.sticker_id).OrderBy(x => x));
    }

    [Fact]
    public async Task GetItemsAsync_EmptyInput_ReturnsEmpty()
    {
        await _databaseService.InitializeDatabaseAsync();
        Assert.Empty(await _databaseService.GetItemsAsync(Array.Empty<ulong>()));
    }

    [Fact]
    public async Task GetLastWarmAsync_UnknownSteamId_ReturnsNull()
    {
        await _databaseService.InitializeDatabaseAsync();

        var lastWarmed = await _databaseService.GetLastWarmAsync(76561198000000001);

        Assert.Null(lastWarmed);
    }

    [Fact]
    public async Task RecordWarmAsync_RoundTripsUtcTimestamp()
    {
        await _databaseService.InitializeDatabaseAsync();
        const ulong steamid = 76561198000000001;

        var before = DateTime.UtcNow.AddSeconds(-1);
        await _databaseService.RecordWarmAsync(steamid, 42);
        var lastWarmed = await _databaseService.GetLastWarmAsync(steamid);
        var after = DateTime.UtcNow.AddSeconds(1);

        Assert.NotNull(lastWarmed);
        Assert.Equal(DateTimeKind.Utc, lastWarmed.Value.Kind);
        Assert.InRange(lastWarmed.Value, before, after);
    }

    [Fact]
    public async Task RecordWarmAsync_SecondWarm_ReplacesRow()
    {
        await _databaseService.InitializeDatabaseAsync();
        const ulong steamid = 76561198000000001;

        await _databaseService.RecordWarmAsync(steamid, 0);
        var firstWarm = await _databaseService.GetLastWarmAsync(steamid);
        await Task.Delay(20);
        await _databaseService.RecordWarmAsync(steamid, 196);
        var secondWarm = await _databaseService.GetLastWarmAsync(steamid);

        Assert.NotNull(firstWarm);
        Assert.NotNull(secondWarm);
        Assert.True(secondWarm > firstWarm);

        // One row per steamid, holding the latest count
        using var connection = new SqliteConnection($"Data Source={_testDbPath};foreign keys=true;");
        await connection.OpenAsync();
        var command = new SqliteCommand("SELECT COUNT(*), MAX(items_cached) FROM inventory_warms", connection);
        using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync());
        Assert.Equal(1, reader.GetInt32(0));
        Assert.Equal(196, reader.GetInt32(1));
    }

    [Fact]
    public async Task InitializeDatabaseAsync_LogsSchemaReadyAtInformation()
    {
        var logger = new CapturingLogger<DatabaseService>();
        var service = new DatabaseService(_testDbPath, logger);

        await service.InitializeDatabaseAsync();

        // Exactly one Information line on a fresh database: the lifecycle event. The migrations all
        // no-op here (the CREATEs already carry both back-filled columns), so anything else at this
        // level would mean startup had started reporting routine work as lifecycle.
        var entry = Assert.Single(logger.AtLevel(LogLevel.Information));
        Assert.Equal(_testDbPath, entry["DatabasePath"]);
    }

    [Fact]
    public async Task InitializeDatabaseAsync_LogsTheMigrationItActuallyApplies()
    {
        // A database from before killeatervalue shipped: the table exists, so CREATE TABLE IF NOT
        // EXISTS leaves it alone and the ALTER genuinely runs. This is the one path where the
        // migration is a real event rather than a no-op, and the only way an operator learns an
        // existing cache file was upgraded underneath them.
        var legacyPath = Path.Combine(_testDirectory, "legacy.db");
        await using (var connection = new SqliteConnection($"Data Source={legacyPath};foreign keys=true;"))
        {
            await connection.OpenAsync();
            using var create = new SqliteCommand(@"
                CREATE TABLE searches (
                    itemid INTEGER PRIMARY KEY NOT NULL,
                    defindex INTEGER NOT NULL,
                    paintindex INTEGER NOT NULL,
                    rarity INTEGER NOT NULL,
                    quality INTEGER NOT NULL,
                    paintwear INTEGER NOT NULL,
                    paintseed INTEGER NOT NULL,
                    inventory INTEGER NOT NULL,
                    origin INTEGER NOT NULL,
                    stattrak INTEGER NOT NULL
                )", connection);
            await create.ExecuteNonQueryAsync();
        }

        var logger = new CapturingLogger<DatabaseService>();
        await new DatabaseService(legacyPath, logger).InitializeDatabaseAsync();

        var migration = Assert.Single(
            logger.AtLevel(LogLevel.Information), e => "killeatervalue".Equals(e["ColumnName"]));
        Assert.Equal("searches", migration["TableName"]);
    }

    [Fact]
    public async Task GetLastWarmAsync_NonTextTimestamp_WarnsInsteadOfSilentlyReportingNeverWarmed()
    {
        var logger = new CapturingLogger<DatabaseService>();
        var service = new DatabaseService(_testDbPath, logger);
        await service.InitializeDatabaseAsync();

        const ulong steamid = 76561198000000009;
        await using (var connection = new SqliteConnection($"Data Source={_testDbPath};foreign keys=true;"))
        {
            await connection.OpenAsync();
            // A BLOB, not an integer: last_warmed is declared TEXT, and TEXT affinity would coerce a
            // number into text on the way in. BLOBs are stored as-is, so this is how a row that is
            // genuinely not a timestamp reaches the reader.
            using var insert = new SqliteCommand(
                "INSERT INTO inventory_warms (steamid, last_warmed, items_cached) VALUES (@steamid, X'00FF', 0)",
                connection);
            insert.Parameters.AddWithValue("@steamid", (long)steamid);
            await insert.ExecuteNonQueryAsync();
        }

        // The owner reads as never warmed, and it is not silent.
        Assert.Null(await service.GetLastWarmAsync(steamid));

        var warning = Assert.Single(logger.AtLevel(LogLevel.Warning));
        Assert.Equal(steamid, warning["SteamId"]);
        Assert.Equal("Byte[]", warning["ValueType"]);

        // ...and the row is gone, so "never warmed" is now the truth rather than an artefact of a
        // value nothing can read. See the unparseable-text case below for why that matters.
        Assert.Equal(0, await CountWarmRowsAsync(steamid));
    }

    // A last_warmed that is TEXT - so it survives the column's TEXT affinity untouched - but is not
    // a timestamp. This is the shape that used to throw FormatException straight out of
    // DateTime.Parse, and the throw is what made it unbounded: it escaped through
    // InventoryWarmService.WarmInventoryAsync *before* the RecordWarmAsync that arms the cooldown,
    // so the row was never overwritten and every subsequent enqueue of that owner hit it again.
    [Fact]
    public async Task GetLastWarmAsync_UnparseableTextTimestamp_DeletesTheRowInsteadOfThrowing()
    {
        var logger = new CapturingLogger<DatabaseService>();
        var service = new DatabaseService(_testDbPath, logger);
        await service.InitializeDatabaseAsync();

        const ulong steamid = 76561198000000010;
        await using (var connection = new SqliteConnection($"Data Source={_testDbPath};foreign keys=true;"))
        {
            await connection.OpenAsync();
            using var insert = new SqliteCommand(
                "INSERT INTO inventory_warms (steamid, last_warmed, items_cached) VALUES (@steamid, 'not-a-timestamp', 3)",
                connection);
            insert.Parameters.AddWithValue("@steamid", (long)steamid);
            await insert.ExecuteNonQueryAsync();
        }

        Assert.Null(await service.GetLastWarmAsync(steamid));

        var warning = Assert.Single(logger.AtLevel(LogLevel.Warning));
        Assert.Equal(steamid, warning["SteamId"]);
        Assert.Equal("String", warning["ValueType"]);

        // The repair: the unreadable row is removed, so the owner is in a state the schema and every
        // caller represent exactly, and the next RecordWarmAsync re-establishes the cooldown from a
        // real warm. Leaving it in place would let any caller that reads the cooldown without going
        // on to record a warm re-read it forever.
        Assert.Equal(0, await CountWarmRowsAsync(steamid));

        // Repaired for good: a second read is the ordinary never-warmed case, and says nothing.
        Assert.Null(await service.GetLastWarmAsync(steamid));
        Assert.Single(logger.AtLevel(LogLevel.Warning));
    }

    // A well-formed row is left strictly alone - the repair must only ever fire on a value that
    // cannot be read back.
    [Fact]
    public async Task GetLastWarmAsync_ValidTimestamp_IsNeitherWarnedAboutNorDeleted()
    {
        var logger = new CapturingLogger<DatabaseService>();
        var service = new DatabaseService(_testDbPath, logger);
        await service.InitializeDatabaseAsync();

        const ulong steamid = 76561198000000011;
        await service.RecordWarmAsync(steamid, 12);

        Assert.NotNull(await service.GetLastWarmAsync(steamid));
        Assert.Empty(logger.AtLevel(LogLevel.Warning));
        Assert.Equal(1, await CountWarmRowsAsync(steamid));
    }

    private async Task<int> CountWarmRowsAsync(ulong steamid)
    {
        await using var connection = new SqliteConnection($"Data Source={_testDbPath};foreign keys=true;");
        await connection.OpenAsync();
        using var command = new SqliteCommand(
            "SELECT COUNT(*) FROM inventory_warms WHERE steamid = @steamid", connection);
        command.Parameters.AddWithValue("@steamid", (long)steamid);
        return Convert.ToInt32(await command.ExecuteScalarAsync());
    }

    [Fact]
    public async Task DiRegistration_SuppliesTheLogger()
    {
        var provider = new CapturingLoggerProvider();
        var services = new ServiceCollection();
        services.AddLogging(builder => builder.SetMinimumLevel(LogLevel.Debug).AddProvider(provider));
        // The exact shape Program.cs uses: no factory, so the container itself has to pick the
        // constructor and fill the trailing optional ILogger parameter.
        services.AddSingleton<DatabaseService>();

        using var serviceProvider = services.BuildServiceProvider();

        // Resolving proves the container can still satisfy the constructor now that it has a second
        // parameter. This instance keeps the default path and never opens it, so it writes nothing.
        Assert.NotNull(serviceProvider.GetRequiredService<DatabaseService>());

        // Same rule, with the path supplied explicitly, so the instance that does touch a file puts
        // it under this test's own directory.
        var dbPath = Path.Combine(_testDirectory, "di.db");
        var service = ActivatorUtilities.CreateInstance<DatabaseService>(serviceProvider, dbPath);
        await service.InitializeDatabaseAsync();

        // Through the real filter pipeline and under the real category - if the logger had been left
        // null and fallen back to NullLogger, nothing would arrive here at all.
        Assert.Contains(
            provider.Entries,
            e => e.Level == LogLevel.Information && dbPath.Equals(e["DatabasePath"]));
    }
}