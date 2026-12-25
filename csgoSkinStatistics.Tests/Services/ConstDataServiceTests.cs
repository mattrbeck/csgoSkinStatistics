using System.Text.Json;
using CSGOSkinAPI.Models;
using CSGOSkinAPI.Services;
using csgoSkinStatistics.Tests.Controllers;
using SteamKit2.GC.CSGO.Internal;
using Xunit;

namespace csgoSkinStatistics.Tests.Services;

// Each test builds its catalogs in its own directory (see CatalogDirectory) rather than writing
// them into the shared test working directory, so these can't race - or leak stub catalogs into -
// any other test that constructs a ConstDataService.
public class ConstDataServiceTests
{
    private static ConstData AkRedline() => new()
    {
        Items = new Dictionary<string, string> { { "7", "AK-47" }, { "1", "Desert Eagle" } },
        Skins = new Dictionary<string, string> { { "179", "Redline" }, { "38", "Blaze" } }
    };

    [Fact]
    public void Constructor_ShouldLoadConstDataFromFile()
    {
        using var catalogs = CatalogDirectory.Create(AkRedline());
        var service = catalogs.Build();

        var itemInfo = service.GetItemInformation(new CEconItemPreviewDataBlock { defindex = 7, paintindex = 179 });

        Assert.Equal("AK-47", itemInfo.Type);
        Assert.Equal("Redline", itemInfo.Name);
    }

    [Fact]
    public void ResolveUnpaintedIconFix_GivesTheCatalogsPicture_OnlyForTheSkinsListed()
    {
        using var catalogs = CatalogDirectory.Create(new ConstData { UnpaintedIcons = ["61_313", "2_307"] })
            .WithSkinImages(new()
            {
                ["61_313"] = "https://cdn.steamstatic.com/orion.png",
                ["38_312"] = "https://community.steamstatic.com/economy/image/CYREX",
            });
        var service = catalogs.Build();

        Assert.Equal("https://cdn.steamstatic.com/orion.png", service.ResolveUnpaintedIconFix(61, 313));
        // Not listed: Steam's icon of it is right, and stays.
        Assert.Null(service.ResolveUnpaintedIconFix(38, 312));
        // Listed, but the catalog has no picture of it: nothing to draw in the icon's place.
        Assert.Null(service.ResolveUnpaintedIconFix(2, 307));
    }

    [Fact]
    public void ResolveUnpaintedIconFix_IsNull_ForACatalogThatListsNone()
    {
        using var catalogs = CatalogDirectory.Create(AkRedline())
            .WithSkinImages(new() { ["7_179"] = "https://community.steamstatic.com/economy/image/REDLINE" });

        Assert.Null(catalogs.Build().ResolveUnpaintedIconFix(7, 179));
    }

    // The shipped catalogs, read as the app reads them. The list is written into const.json by
    // scripts/update_skin_data.py and the pictures into skin-images.json; this is the two agreeing,
    // on the name the server reads the list by and on a host the page's img-src lets it draw.
    [Fact]
    public void ShippedCatalog_HasAPictureOnSteamsCdn_ForEverySkinItListsAsPicturedBare()
    {
        var root = FixtureModeFactory.RepositoryRoot;
        using var constJson = JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "const.json")));
        var listed = constJson.RootElement.GetProperty("unpainted_icons").EnumerateArray()
            .Select(key => key.GetString()!).ToArray();
        var service = new ConstDataService(root);

        foreach (var key in listed)
        {
            var ids = key.Split('_').Select(uint.Parse).ToArray();
            var picture = service.ResolveUnpaintedIconFix(ids[0], ids[1]);
            Assert.True(picture != null, $"{key} is listed in const.json but the server has no picture to give for it");
            Assert.Matches(@"^https://[^/]+\.steamstatic\.com/", picture);
        }
    }

    // A weapon with no finish - a vanilla knife, a stock gun - is an item of its own, and its picture
    // is the only one the page has for it when it is opened by inspect link. Gloves, which are never
    // without one, have the definitions from 4725 up.
    [Fact]
    public void ShippedCatalog_HasAPictureOfEveryWeaponWithNoFinish()
    {
        var root = FixtureModeFactory.RepositoryRoot;
        using var images = JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "skin-images.json")));
        var weapons = images.RootElement.EnumerateObject()
            .Select(entry => uint.Parse(entry.Name.Split('_')[0]))
            .Where(defindex => defindex < 600)
            .Distinct().ToArray();
        var service = new ConstDataService(root);

        Assert.Contains(7u, weapons);
        Assert.Contains(507u, weapons);
        Assert.All(weapons, defindex =>
            Assert.Matches(@"^https://[^/]+\.steamstatic\.com/", service.ResolveSkinImage(defindex, 0)));
    }

    [Fact]
    public void GetItemInformation_ShouldReturnCorrectItemInformation()
    {
        using var catalogs = CatalogDirectory.Create(new ConstData
        {
            Items = new Dictionary<string, string> { { "7", "AK-47" } },
            Skins = new Dictionary<string, string> { { "179", "Redline" } }
        });
        var service = catalogs.Build();

        var result = service.GetItemInformation(new CEconItemPreviewDataBlock
        {
            defindex = 7,
            paintindex = 179,
            paintseed = 123
        });

        Assert.Equal("AK-47", result.Type);
        Assert.Equal("Redline", result.Name);
    }

    [Fact]
    public void GetItemInformation_ShouldHandleFireIcePattern()
    {
        using var catalogs = CatalogDirectory.Create(new ConstData
        {
            Items = new Dictionary<string, string> { { "42", "Karambit" } },
            Skins = new Dictionary<string, string> { { "413", "Marble Fade" } },
            Fireice = new[] { "Karambit" },
            FireiceOrder = new[] { 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 }
        });
        var service = catalogs.Build();

        var result = service.GetItemInformation(new CEconItemPreviewDataBlock
        {
            defindex = 42,
            paintindex = 413,
            paintseed = 1 // Should correspond to "1st Max" in FireIceNames
        });

        Assert.Equal("Karambit", result.Type);
        Assert.Equal("Marble Fade", result.Name);
        Assert.Equal("1st Max", result.Special);
    }

    [Fact]
    public void GetItemInformation_ShouldHandleFadePattern()
    {
        // Fade percentages come from fade.json (scripts/update_fade.js) as a per-weapon
        // seed -> % table, not a shared rank table.
        var fadeTable = new double[1001];
        fadeTable[500] = 92.7;

        using var catalogs = CatalogDirectory.Create(new ConstData
        {
            Items = new Dictionary<string, string> { { "42", "Karambit" } },
            Skins = new Dictionary<string, string> { { "38", "Fade" } }
        }).WithFade(new() { ["Fade"] = new() { ["Karambit"] = fadeTable } });
        var service = catalogs.Build();

        var result = service.GetItemInformation(new CEconItemPreviewDataBlock
        {
            defindex = 42,
            paintindex = 38,
            paintseed = 500
        });

        Assert.Equal("Karambit", result.Type);
        Assert.Equal("Fade", result.Name);
        Assert.Equal("92.7%", result.Special);
    }

    [Fact]
    public void GetItemInformation_FadeWithOutOfRangePaintseed_DoesNotThrow()
    {
        // A crafted item cert can carry a paintseed beyond the fade table; it must not throw, and it
        // falls through unlabelled rather than reporting a bogus percentage.
        using var catalogs = CatalogDirectory.Create(new ConstData
        {
            Items = new Dictionary<string, string> { { "42", "Karambit" } },
            Skins = new Dictionary<string, string> { { "38", "Fade" } }
        }).WithFade(new() { ["Fade"] = new() { ["Karambit"] = new double[1001] } });
        var service = catalogs.Build();

        var result = service.GetItemInformation(new CEconItemPreviewDataBlock
        {
            defindex = 42,
            paintindex = 38,
            paintseed = 999999
        });

        Assert.Equal("Fade", result.Name);
        Assert.Equal("", result.Special);
    }

    [Fact]
    public void GetItemInformation_MarbleFadeWithOutOfRangePaintseed_DoesNotThrow()
    {
        using var catalogs = CatalogDirectory.Create(new ConstData
        {
            Items = new Dictionary<string, string> { { "42", "Karambit" } },
            Skins = new Dictionary<string, string> { { "413", "Marble Fade" } },
            Fireice = new[] { "Karambit" },
            FireiceOrder = new[] { 0, 1, 2, 3 }
        });
        var service = catalogs.Build();

        var result = service.GetItemInformation(new CEconItemPreviewDataBlock
        {
            defindex = 42,
            paintindex = 413,
            paintseed = 999999
        });

        Assert.Equal("Marble Fade", result.Name);
        Assert.Equal("", result.Special); // Out of range -> no special label, no throw
    }

    [Fact]
    public void GetItemInformation_ShouldHandleDopplerPhase()
    {
        using var catalogs = CatalogDirectory.Create(new ConstData
        {
            Items = new Dictionary<string, string> { { "42", "Karambit" } },
            Skins = new Dictionary<string, string> { { "415", "Doppler" } },
            Doppler = new Dictionary<string, string> { { "415", "Phase 1" } }
        });
        var service = catalogs.Build();

        var result = service.GetItemInformation(new CEconItemPreviewDataBlock
        {
            defindex = 42,
            paintindex = 415,
            paintseed = 123
        });

        Assert.Equal("Karambit", result.Type);
        Assert.Equal("Doppler", result.Name);
        Assert.Equal("Phase 1", result.Special);
        // The same label is what the price feeds call this phase, so it doubles as the price key.
        Assert.Equal("Phase 1", result.PriceVersion);
    }

    [Fact]
    public void GetItemInformation_OnlyADopplersLabelIsAPriceVersion()
    {
        // Other special labels - a fade percentage, a kimono tier, a blue-gem rank - describe the
        // pattern, but the feeds do not split their prices by them. Passing one along as a version
        // would look up a key that never exists and fall through to an approximate price.
        using var catalogs = CatalogDirectory.Create(new ConstData
        {
            Items = new Dictionary<string, string> { { "42", "Karambit" }, { "5030", "Sport Gloves" } },
            Skins = new Dictionary<string, string> { { "415", "Doppler" }, { "44", "Fire Serpent" }, { "10033", "Crimson Kimono" } },
            Doppler = new Dictionary<string, string> { { "415", "Ruby" } },
            Kimonos = new Dictionary<string, string> { { "7", "Tier 1" } },
        });
        var service = catalogs.Build();

        var plain = service.GetItemInformation(new CEconItemPreviewDataBlock { defindex = 42, paintindex = 44 });
        var kimono = service.GetItemInformation(new CEconItemPreviewDataBlock { defindex = 5030, paintindex = 10033, paintseed = 7 });
        // A Doppler paint kit the phase map does not know: no label, so no version either.
        var unmapped = CatalogDirectory.Create(new ConstData
        {
            Items = new Dictionary<string, string> { { "42", "Karambit" } },
            Skins = new Dictionary<string, string> { { "999", "Doppler" } },
            Doppler = new Dictionary<string, string> { { "415", "Ruby" } },
        });
        using (unmapped)
        {
            Assert.Equal("", unmapped.Build().GetItemInformation(
                new CEconItemPreviewDataBlock { defindex = 42, paintindex = 999 }).PriceVersion);
        }

        Assert.Equal("", plain.PriceVersion);
        Assert.Equal("Tier 1", kimono.Special);
        Assert.Equal("", kimono.PriceVersion);
    }

    [Fact]
    public void GetItemInformation_ShouldHandleMissingItemInConstants()
    {
        using var catalogs = CatalogDirectory.Create(new ConstData
        {
            Items = new Dictionary<string, string>(),
            Skins = new Dictionary<string, string>()
        });
        var service = catalogs.Build();

        var result = service.GetItemInformation(new CEconItemPreviewDataBlock
        {
            defindex = 999,  // Non-existent item
            paintindex = 999, // Non-existent skin
            paintseed = 123
        });

        Assert.Equal("", result.Type);
        Assert.Equal("", result.Name);
        Assert.Equal("", result.Special);
    }

    // Gloves are 5027-5035 and 4725, not "5000 and up": medals, coins and some agents are numbered
    // there too, and used to come back starred - and so priced under a name nothing is sold by.
    [Theory]
    [InlineData(507u, true)]    // Karambit
    [InlineData(5030u, true)]   // Sport Gloves
    [InlineData(4725u, true)]   // Broken Fang Gloves
    [InlineData(5000u, false)]  // a medal
    [InlineData(5105u, false)]  // an agent
    [InlineData(7u, false)]     // AK-47
    public void GetItemInformation_StarsOnlyKnivesAndGloves(uint defindex, bool starred)
    {
        using var catalogs = CatalogDirectory.Create(new ConstData
        {
            Items = new Dictionary<string, string> { { defindex.ToString(), "Thing" } },
            Skins = new Dictionary<string, string> { { "0", "Vanilla" } },
            Qualities = new Dictionary<string, string> { { "3", "\u2605" } },
        });

        var info = catalogs.Build().GetItemInformation(new CEconItemPreviewDataBlock { defindex = defindex });

        Assert.Equal(starred, info.IsKnifeOrGlove);
        Assert.Equal(starred ? "\u2605 Thing" : "Thing", info.MarketHashName);
    }

    // One tier number, three names: the game calls tier 6 "Covert" on a weapon, "Master" on an
    // agent and "Extraordinary" on anything else.
    [Theory]
    [InlineData(7u, 44u, 6u, "Covert")]          // a painted gun
    [InlineData(507u, 0u, 6u, "Covert")]         // a knife with no finish
    [InlineData(4726u, 0u, 6u, "Master")]        // an agent
    [InlineData(4726u, 0u, 3u, "Distinguished")]
    [InlineData(1209u, 0u, 3u, "High Grade")]    // a sticker
    [InlineData(1355u, 0u, 4u, "Remarkable")]    // a charm
    [InlineData(1209u, 0u, 99u, "Unknown")]
    public void GetItemInformation_NamesTheRarityTierForWhatTheItemIs(uint defindex, uint paintindex, uint rarity, string expected)
    {
        using var catalogs = CatalogDirectory.Create(new ConstData
        {
            Items = new Dictionary<string, string> { { defindex.ToString(), "Thing" } },
            Skins = new Dictionary<string, string> { { "0", "Vanilla" }, { "44", "Case Hardened" } },
            Rarities = ["Default", "Consumer Grade", "Industrial Grade", "Mil-Spec Grade", "Restricted", "Classified", "Covert", "Contraband"],
            Agents = [4726],
        });

        var info = catalogs.Build().GetItemInformation(
            new CEconItemPreviewDataBlock { defindex = defindex, paintindex = paintindex, rarity = rarity });

        Assert.Equal(expected, info.RarityName);
    }
}
