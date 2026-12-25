using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Text.RegularExpressions;
using CSGOSkinAPI.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.FileProviders;
using Xunit;

namespace csgoSkinStatistics.Tests.Controllers;

// The page and the files it loads, through the real pipeline and the real wwwroot.
//
// What is being held to: the page is never served from a cache without asking, and every file it
// names is named by its contents - so a deploy can never leave a browser running old script
// against the new API, and a returning visitor re-downloads nothing that has not changed.
public class StaticAssetTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private readonly ApiFactory _factory = factory;

    private const string Immutable = "public, max-age=31536000, immutable";

    // file -> the ?v= the page names it with.
    private static Dictionary<string, string> VersionedReferences(string html) =>
        Regex.Matches(html, """(?:src|href)="([^":?#]+)\?v=([0-9a-f]{12})"(?=[\s/>])""")
            .GroupBy(m => m.Groups[1].Value)
            .ToDictionary(g => g.Key, g => g.First().Groups[2].Value);

    [Fact]
    public async Task Page_NamesEveryFileItLoadsByAHashOfItsContents()
    {
        var response = await _factory.CreateClient().GetAsync("/");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/html", response.Content.Headers.ContentType?.MediaType);
        var html = await response.Content.ReadAsStringAsync();
        var versions = VersionedReferences(html);

        // Every script and stylesheet, and the icons too.
        foreach (var file in new[]
                 {
                     "decals.js", "special-chip.js", "inventory-item.js", "inventory.js", "post.js",
                     "styles.css", "inventory.css", "favicon.svg", "favicon-32.png", "apple-touch-icon.png",
                 })
        {
            Assert.True(versions.ContainsKey(file), $"{file} should be referenced with ?v=<hash>");
        }
        // And no reference to one of them is left bare (the stylesheets are each named twice).
        Assert.DoesNotMatch("""(?:src|href)="[a-z0-9.-]+\.(?:js|css)"[\s/>]""", html);

        // What is not ours is left exactly as written.
        Assert.Contains("href=\"https://fonts.googleapis.com/css2?family=Inter:wght@400..700&display=swap\"", html);
        Assert.Contains("href=\"/\"", html);
        Assert.DoesNotContain("fonts.gstatic.com?v=", html);
    }

    [Theory]
    [InlineData("/")]
    [InlineData("/index.html")]
    [InlineData("/inventory")] // the old second page's URL; the same page for a long time now
    public async Task Page_IsTheSameDocumentAtEachOfItsUrls_AndIsAlwaysRevalidated(string path)
    {
        var client = _factory.CreateClient();
        var canonical = await client.GetAsync("/");
        var response = await client.GetAsync(path);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(await canonical.Content.ReadAsStringAsync(), await response.Content.ReadAsStringAsync());
        // no-cache: a browser may keep it, but must ask before using it - which is what makes a
        // deploy visible on the very next page load.
        Assert.True(response.Headers.CacheControl?.NoCache);
        Assert.Null(response.Headers.CacheControl?.MaxAge);
        Assert.NotNull(response.Headers.ETag);
        Assert.Equal(canonical.Headers.ETag, response.Headers.ETag);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)] // a proxy that compresses on the way out may weaken the validator
    public async Task Page_AnswersA304_WhenTheBrowserAlreadyHasThisVersion(bool weakened)
    {
        var client = _factory.CreateClient();
        var etag = (await client.GetAsync("/")).Headers.ETag!;

        var request = new HttpRequestMessage(HttpMethod.Get, "/");
        request.Headers.IfNoneMatch.Add(new EntityTagHeaderValue(etag.Tag, isWeak: weakened));
        var revalidated = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.NotModified, revalidated.StatusCode);
        Assert.Empty(await revalidated.Content.ReadAsByteArrayAsync());
        Assert.True(revalidated.Headers.CacheControl?.NoCache);

        var other = new HttpRequestMessage(HttpMethod.Get, "/");
        other.Headers.IfNoneMatch.Add(new EntityTagHeaderValue("\"some-older-page\""));
        Assert.Equal(HttpStatusCode.OK, (await client.SendAsync(other)).StatusCode);
    }

    [Fact]
    public async Task File_AskedForUnderItsCurrentHash_NeverNeedsAskingForAgain()
    {
        var client = _factory.CreateClient();
        var versions = VersionedReferences(await client.GetStringAsync("/"));

        foreach (var (file, version) in versions)
        {
            var response = await client.GetAsync($"/{file}?v={version}");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal(Immutable, response.Headers.CacheControl?.ToString());
        }
    }

    [Theory]
    [InlineData("/inventory.js")]                    // an old page, from before files were hashed
    [InlineData("/inventory.js?v=000000000000")]     // a tab opened before the last deploy
    [InlineData("/inventory.js?v=")]
    [InlineData("/float-ranges.json")]               // fetched by script under its bare name
    public async Task File_AskedForAnyOtherWay_IsServedButMustBeRevalidated(string path)
    {
        var response = await _factory.CreateClient().GetAsync(path);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        // Never the year: that would pin today's bytes under a name that does not describe them.
        Assert.Equal("no-cache", response.Headers.CacheControl?.ToString());
        Assert.NotNull(response.Headers.ETag);
    }

    [Fact]
    public async Task MissingFile_IsStillA404()
    {
        var response = await _factory.CreateClient().GetAsync("/no-such-file.js?v=abc");
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }
}

// A script or stylesheet as it is sent: without its comments, and compressed ahead of time.
//
// Its own host, because this is what the site does everywhere but on a developer's machine (the
// factory's default environment is Development, where the files go out as written).
public class PreparedAssetTests : IClassFixture<ApiFactory>
{
    private readonly ApiFactory _factory;

    public PreparedAssetTests(ApiFactory factory)
    {
        _factory = factory;
        _factory.Settings["environment"] = "Production";
    }

    private string Source(string file) =>
        File.ReadAllText(Path.Combine(_factory.Services.GetRequiredService<IWebHostEnvironment>().WebRootPath, file));

    private async Task<HttpResponseMessage> Get(string path, string? acceptEncoding = null, string? ifNoneMatch = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, path);
        if (acceptEncoding != null) request.Headers.TryAddWithoutValidation("Accept-Encoding", acceptEncoding);
        if (ifNoneMatch != null) request.Headers.TryAddWithoutValidation("If-None-Match", ifNoneMatch);
        return await _factory.CreateClient().SendAsync(request);
    }

    private static async Task<string> Text(HttpResponseMessage response)
    {
        await using var body = await response.Content.ReadAsStreamAsync();
        Stream decoded = response.Content.Headers.ContentEncoding.SingleOrDefault() switch
        {
            "br" => new BrotliStream(body, CompressionMode.Decompress),
            "gzip" => new GZipStream(body, CompressionMode.Decompress),
            null => body,
            var other => throw new InvalidOperationException("unexpected encoding " + other),
        };
        using var reader = new StreamReader(decoded);
        return await reader.ReadToEndAsync();
    }

    [Fact]
    public void ThisHost_IsNotADevelopersMachine()
    {
        Assert.Equal("Production", _factory.Services.GetRequiredService<IWebHostEnvironment>().EnvironmentName);
    }

    [Theory]
    [InlineData("/inventory.js", "text/javascript")]
    [InlineData("/styles.css", "text/css")]
    public async Task File_IsSentWithoutTheCommentsThatBeginItsLines_AndWithEveryLineWhereItWas(string path, string type)
    {
        var source = Source(path.TrimStart('/'));
        var response = await Get(path);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(type, response.Content.Headers.ContentType?.MediaType);
        Assert.Equal("utf-8", response.Content.Headers.ContentType?.CharSet);
        var sent = await Text(response);

        Assert.Equal(source.Split('\n').Length, sent.Split('\n').Length);
        Assert.True(sent.Length < source.Length * 0.85, $"{source.Length} -> {sent.Length}");
        Assert.DoesNotContain(sent.Split('\n'), line => line.TrimStart().StartsWith("/*", StringComparison.Ordinal));
        // And nothing else went but the spaces a script can do without: every line that was not a comment is there,
        // up to the comment at its end if it has one.
        static string Tight(string line) => string.Concat(line.Split(" // ")[0].Where(c => c is not (' ' or '\t')));
        var kept = sent.Split('\n').Where(line => line.Length > 0).Select(Tight).ToHashSet();
        Assert.All(
            source.Split('\n').Where(line => line.Length > 0 && char.IsLetter(line[0])),
            line => Assert.Contains(Tight(line), kept));
    }

    [Theory]
    [InlineData("br", "br")]
    [InlineData("gzip, deflate", "gzip")]              // Chromium over plain http
    [InlineData("gzip, deflate, br, zstd", "br")]      // and over https: the smaller one wins
    [InlineData("br;q=0, gzip", "gzip")]
    [InlineData("identity", null)]
    [InlineData(null, null)]
    public async Task File_IsSentInTheBestEncodingTheBrowserTakes_AlreadyCompressed(string? offered, string? expected)
    {
        var plain = await Text(await Get("/inventory.js"));
        var response = await Get("/inventory.js", offered);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(expected, response.Content.Headers.ContentEncoding.SingleOrDefault());
        // A cache between here and the browser must keep the encodings apart.
        Assert.Contains("Accept-Encoding", response.Headers.Vary);
        var bytes = await response.Content.ReadAsByteArrayAsync();
        Assert.Equal(bytes.Length, response.Content.Headers.ContentLength);
        if (expected != null) Assert.True(bytes.Length < plain.Length / 3, $"{plain.Length} -> {bytes.Length} as {expected}");
        Assert.Equal(plain, await Text(response));
    }

    [Fact]
    public async Task EachEncoding_HasItsOwnValidator_AndAnswersA304ToIt()
    {
        var brotli = await Get("/inventory.js", "br");
        var gzip = await Get("/inventory.js", "gzip");
        var plain = await Get("/inventory.js");
        var tags = new[] { brotli, gzip, plain }.Select(r => r.Headers.ETag!.Tag).ToArray();
        Assert.Equal(3, tags.Distinct().Count());

        var revalidated = await Get("/inventory.js", "br", ifNoneMatch: tags[0]);
        Assert.Equal(HttpStatusCode.NotModified, revalidated.StatusCode);
        Assert.Empty(await revalidated.Content.ReadAsByteArrayAsync());
        Assert.Equal("no-cache", revalidated.Headers.CacheControl?.ToString());

        // The gzip copy's validator says nothing about the Brotli one.
        Assert.Equal(HttpStatusCode.OK, (await Get("/inventory.js", "br", ifNoneMatch: tags[1])).StatusCode);
    }

    [Theory]
    [InlineData("/", "br", "br")]
    [InlineData("/", "gzip, deflate", "gzip")]
    [InlineData("/", "identity", null)]
    // A link's own page is compressed as it is asked for: it is a different document each time.
    [InlineData("/?q=76561198000000001", "br", "br")]
    [InlineData("/?q=76561198000000001", "gzip", "gzip")]
    public async Task ThePage_IsSentWithoutItsComments_AndCompressedHere(string path, string offered, string? expected)
    {
        var plain = await Text(await Get(path));
        var response = await Get(path, offered);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(expected, response.Content.Headers.ContentEncoding.SingleOrDefault());
        Assert.Contains("Accept-Encoding", response.Headers.Vary);
        var bytes = await response.Content.ReadAsByteArrayAsync();
        Assert.Equal(bytes.Length, response.Content.Headers.ContentLength);
        if (expected != null) Assert.True(bytes.Length < plain.Length / 3, $"{plain.Length} -> {bytes.Length} as {expected}");
        Assert.Equal(plain, await Text(response));

        // Line for line the page as written, less what only its writers read.
        var source = Source("index.html");
        Assert.Equal(source.Split('\n').Length, plain.Split('\n').Length);
        Assert.True(plain.Length < source.Length * 0.85, $"{source.Length} -> {plain.Length}");
        Assert.DoesNotContain("<!-- ", plain);
        Assert.Contains("<!--link-preview-->", plain);
    }

    [Fact]
    public async Task ThePagesEncodings_EachHaveTheirOwnValidator_AndAnswerA304ToIt()
    {
        var tags = new[] { await Get("/", "br"), await Get("/", "gzip"), await Get("/") }
            .Select(r => r.Headers.ETag!.Tag).ToArray();
        Assert.Equal(3, tags.Distinct().Count());

        var revalidated = await Get("/", "br", ifNoneMatch: tags[0]);
        Assert.Equal(HttpStatusCode.NotModified, revalidated.StatusCode);
        Assert.Empty(await revalidated.Content.ReadAsByteArrayAsync());
        Assert.Equal(HttpStatusCode.OK, (await Get("/", "br", ifNoneMatch: tags[1])).StatusCode);
    }

    [Fact]
    public async Task ThePage_NamesAFileByAHashOfWhatIsSent_AndThatUrlIsKeptForAYear()
    {
        var html = await _factory.CreateClient().GetStringAsync("/");
        var version = Regex.Match(html, """src="inventory\.js\?v=([0-9a-f]{12})"(?=[\s/>])""").Groups[1].Value;

        var response = await Get($"/inventory.js?v={version}", "br");
        Assert.Equal(StaticAssetManifest.ImmutableCacheControl, response.Headers.CacheControl?.ToString());
        var sent = System.Text.Encoding.UTF8.GetBytes(await Text(response));
        Assert.Equal(version, Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(sent).AsSpan(0, 6)));
    }

    [Fact]
    public async Task Head_SaysWhatAGetWouldSend_AndSendsNothing()
    {
        var get = await Get("/styles.css", "gzip");
        var request = new HttpRequestMessage(HttpMethod.Head, "/styles.css");
        request.Headers.TryAddWithoutValidation("Accept-Encoding", "gzip");
        var head = await _factory.CreateClient().SendAsync(request);

        Assert.Equal(HttpStatusCode.OK, head.StatusCode);
        Assert.Equal(get.Content.Headers.ContentLength, head.Content.Headers.ContentLength);
        Assert.Equal("gzip", head.Content.Headers.ContentEncoding.Single());
        Assert.Empty(await head.Content.ReadAsByteArrayAsync());
    }

    [Fact]
    public async Task AFileThatIsNotScriptOrStyle_IsLeftToTheOrdinaryPath()
    {
        var response = await Get("/float-ranges.json", "br");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(Source("float-ranges.json"), await Text(response));
    }
}

// The manifest on its own, over a directory the test owns, for the one thing the real wwwroot cannot
// show: what happens when a file changes while the process is running.
public sealed class StaticAssetManifestTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("static-assets-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private void Write(string name, string content) => File.WriteAllText(Path.Combine(_root, name), content);

    private StaticAssetManifest Manifest() => new(new Environment(_root));

    private sealed class Environment(string root) : IWebHostEnvironment
    {
        public string WebRootPath { get; set; } = root;
        public IFileProvider WebRootFileProvider { get; set; } = new PhysicalFileProvider(root);
        public string ApplicationName { get; set; } = "tests";
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
        public string ContentRootPath { get; set; } = root;
        public string EnvironmentName { get; set; } = "Test";
    }

    [Fact]
    public void Version_IsAFunctionOfTheContents_AndFollowsAnEdit()
    {
        Write("a.js", "one");
        Write("b.js", "one");
        var manifest = Manifest();

        var first = manifest.VersionOf("a.js");
        Assert.Matches("^[0-9a-f]{12}$", first);
        Assert.Equal(first, manifest.VersionOf("b.js"));   // same bytes, same name for them
        Assert.Equal(first, manifest.VersionOf("/a.js"));  // a request path works as well

        Write("a.js", "one, edited");
        Assert.NotEqual(first, manifest.VersionOf("a.js"));
        Assert.Equal(first, manifest.VersionOf("b.js"));

        Assert.Null(manifest.VersionOf("missing.js"));
        Assert.Null(manifest.VersionOf(""));
    }

    [Fact]
    public void AScript_IsNamedForWhatIsSent_SoRewordingACommentChangesNothingABrowserHolds()
    {
        Write("a.js", "// why\nrun();\n");
        var manifest = Manifest();
        var first = manifest.VersionOf("a.js");
        Assert.Equal("\nrun();\n", System.Text.Encoding.UTF8.GetString(manifest.Asset("a.js")!.Plain));

        Write("a.js", "// why, said at greater length\nrun();\n");
        Assert.Equal(first, manifest.VersionOf("a.js"));

        Write("a.js", "// why\nrun(); run();\n");
        Assert.NotEqual(first, manifest.VersionOf("a.js"));

        // Only scripts and stylesheets are prepared.
        Write("data.json", "{}");
        Assert.Null(manifest.Asset("data.json"));
        Assert.Null(manifest.Asset("missing.js"));
    }

    [Fact]
    public void OnADevelopersMachine_FilesGoOutAsTheyAreWritten()
    {
        Write("a.js", "// why\nrun();\n");
        var manifest = new StaticAssetManifest(new Environment(_root) { EnvironmentName = "Development" });

        Assert.Equal("// why\nrun();\n", System.Text.Encoding.UTF8.GetString(manifest.Asset("a.js")!.Plain));
    }

    [Fact]
    public void Page_IsRewrittenOnce_ThenAgainOnlyWhenSomethingItNamesChanges()
    {
        Write("app.js", "console.log(1)");
        Write("index.html", """
            <link rel="stylesheet" href="missing.css" />
            <script src="app.js" defer></script>
            <script src="https://example.com/lib.js"></script>
            <a href="?q=abc">a search</a> <a href="/">home</a> <a href="#top">top</a>
            """);
        var manifest = Manifest();

        var page = manifest.Page()!;
        var html = System.Text.Encoding.UTF8.GetString(page.Body);
        Assert.Contains($"src=\"app.js?v={manifest.VersionOf("app.js")}\"", html);
        // Not ours, not there, or not a file at all: untouched.
        Assert.Contains("href=\"missing.css\"", html);
        Assert.Contains("src=\"https://example.com/lib.js\"", html);
        Assert.Contains("href=\"?q=abc\"", html);
        Assert.Contains("href=\"/\"", html);
        Assert.Contains("href=\"#top\"", html);

        // Unchanged files: the same rendered page, not a re-render.
        Assert.Same(page, manifest.Page());

        // A script changes; the page that names it must change with it, or a browser revalidating
        // the page would be told 304 and keep pointing at the old script.
        Write("app.js", "console.log(2); // edited");
        var after = manifest.Page()!;
        Assert.NotEqual(page.ETag, after.ETag);
        Assert.Contains($"app.js?v={manifest.VersionOf("app.js")}", System.Text.Encoding.UTF8.GetString(after.Body));
    }

    [Fact]
    public void CacheControl_IsAYearOnlyForTheHashThatIsCurrent()
    {
        Write("app.js", "console.log(1)");
        var manifest = Manifest();
        var current = manifest.VersionOf("app.js");

        Assert.Equal(StaticAssetManifest.ImmutableCacheControl, manifest.CacheControlFor("/app.js", current));
        Assert.Equal("no-cache", manifest.CacheControlFor("/app.js", null));
        Assert.Equal("no-cache", manifest.CacheControlFor("/app.js", ""));
        Assert.Equal("no-cache", manifest.CacheControlFor("/app.js", "000000000000"));

        Write("app.js", "console.log(2); // edited");
        Assert.Equal("no-cache", manifest.CacheControlFor("/app.js", current));
    }

    [Fact]
    public void NoIndexHtml_NoPage()
    {
        Assert.Null(Manifest().Page());
    }

    private const string PageWithPreviewBlock = """
        <head>
        <meta name="description" content="Kept." />
        <!--link-preview-->
        <meta property="og:title" content="Generic title" />
        <meta property="og:url" content="https://example.test/" />
        <!--/link-preview-->
        <title>Página</title>
        </head><body>after</body>
        """;

    [Fact]
    public void PageWith_ReplacesOnlyThePreviewBlock_AndIsItsOwnRepresentation()
    {
        Write("index.html", PageWithPreviewBlock);
        var manifest = Manifest();
        var page = manifest.Page()!;

        var linked = manifest.PageWith(page,
            new LinkPreview("AK-47 | Redline (Field-Tested)", "Float 0.25 · Pattern 7", "https://cdn.test/a.png", true), "ABC123");
        var html = System.Text.Encoding.UTF8.GetString(linked.Body);

        Assert.Contains("""<meta property="og:title" content="AK-47 | Redline (Field-Tested)" />""", html);
        Assert.Contains("""<meta property="og:url" content="https://example.test/?q=ABC123" />""", html);
        Assert.Contains("""<meta property="og:image" content="https://cdn.test/a.png" />""", html);
        Assert.Contains("""<meta name="twitter:card" content="summary_large_image" />""", html);
        Assert.DoesNotContain("Generic title", html);
        // Everything outside the block is byte for byte what it was - including the non-ASCII
        // title after it, which is what a byte offset computed in characters would have torn.
        Assert.Contains("""<meta name="description" content="Kept." />""", html);
        Assert.Contains("<title>Página</title>", html);
        Assert.EndsWith("<body>after</body>", html);

        Assert.NotEqual(page.ETag, linked.ETag);
        // And the cached page itself is untouched.
        Assert.Contains("Generic title", System.Text.Encoding.UTF8.GetString(manifest.Page()!.Body));
    }

    [Fact]
    public void PageWith_EncodesEverythingItWrites()
    {
        Write("index.html", PageWithPreviewBlock);
        var manifest = Manifest();

        var hostile = "\"><script>alert(1)</script>";
        var linked = manifest.PageWith(manifest.Page()!,
            new LinkPreview(hostile + "'s CS2 inventory", hostile, "https://cdn.test/a.png?x=\"y\"", false), hostile);
        var html = System.Text.Encoding.UTF8.GetString(linked.Body);

        Assert.DoesNotContain("<script>", html);
        Assert.DoesNotContain("\"y\"", html);
        Assert.Contains("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&#x27;s CS2 inventory", html);
        // The query goes into og:url percent-encoded, then HTML-encoded like the rest.
        Assert.Contains("?q=%22%3E%3Cscript%3Ealert%281%29%3C%2Fscript%3E", html);
        Assert.Contains("""<meta name="twitter:card" content="summary" />""", html);
    }

    [Fact]
    public void PageWith_OmitsTheTagsItHasNothingFor()
    {
        Write("index.html", PageWithPreviewBlock);
        var manifest = Manifest();

        var linked = manifest.PageWith(manifest.Page()!, new LinkPreview("Sticker | Shooter (Foil)", null, null, true), "x");
        var html = System.Text.Encoding.UTF8.GetString(linked.Body);

        Assert.DoesNotContain("og:description", html);
        Assert.DoesNotContain("og:image", html);
        // No image to show large.
        Assert.Contains("""<meta name="twitter:card" content="summary" />""", html);
    }

    [Fact]
    public void PageWith_APageWithNoPreviewBlock_IsServedAsItIs()
    {
        Write("index.html", "<head><title>plain</title></head>");
        var manifest = Manifest();
        var page = manifest.Page()!;

        Assert.Same(page, manifest.PageWith(page, new LinkPreview("t", "d", null, false), "x"));
    }
}
