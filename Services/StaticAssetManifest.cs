using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using Microsoft.Extensions.FileProviders;
using Microsoft.Net.Http.Headers;

namespace CSGOSkinAPI.Services
{
    // Content-addressed URLs for wwwroot, without a build step.
    //
    // The page's scripts and stylesheets used to be served under their bare names (inventory.js),
    // with whatever lifetime the CDN in front chose to stamp on them - four hours. That made every
    // deploy a four-hour window in which a browser could run old script against the new API, and a
    // change to both halves at once (the inventory payload, say) broke until the cache drained or
    // someone purged it by hand.
    //
    // Instead the page names each file with a hash of its contents - inventory.js?v=3fa9c1d0b2e4 -
    // and is itself never served from cache without asking. So:
    //
    //   - the page (/, /index.html, /inventory) is `no-cache` with an ETag: always revalidated,
    //     a 304 when nothing changed;
    //   - a file asked for under its *current* hash is `immutable` for a year: a returning visitor
    //     makes no request for it at all, and a deploy that changes it changes its URL;
    //   - a file asked for with no hash, or with one that is not current (a tab opened before a
    //     deploy), gets the current bytes as `no-cache`. That last case matters: answering a stale
    //     hash with a year's lifetime would pin the new bytes under the old name.
    //
    // Hashes are computed on first use and remembered per file by (length, last-modified), so a
    // running process picks up an edited file without a restart - which is what makes this
    // transparent in development - and production pays for seven small hashes once.
    //
    // A script or stylesheet is also *prepared* on first use (see PreparedAsset): its comments are
    // taken out and it is compressed, once, as hard as it will go. Its bytes never change under a
    // given URL, so the work that the response-compression middleware would do on every request,
    // at the quick setting that makes sense for a response it sees once, is done a single time at
    // the thorough one. Together the two cut what the page's seven files cost on the wire by
    // about three fifths.
    public sealed partial class StaticAssetManifest(IWebHostEnvironment environment, IConfiguration? configuration = null)
    {
        public const string ImmutableCacheControl = "public, max-age=31536000, immutable";
        public const string RevalidateCacheControl = "no-cache";
        private const string PageFile = "index.html";

        private readonly IFileProvider _files = environment.WebRootFileProvider;
        private readonly ConcurrentDictionary<string, (DateTimeOffset Modified, long Length, string Version)> _versions =
            new(StringComparer.Ordinal);
        private readonly ConcurrentDictionary<string, PreparedAsset> _assets = new(StringComparer.Ordinal);
        // Comments are for whoever is reading the file, and in development that is the person
        // with the browser's debugger open on it.
        private readonly bool _keepComments = environment.IsDevelopment();
        private volatile RenderedPage? _page;

        // Where the 3D view's files are, when that is not wwwroot/r: the full address of their
        // scene.bin, which the rest sit beside (see View3d in appsettings.json).
        public Uri? View3dScene { get; } = ParseView3dScene(configuration?["View3d:Scene"]);

        private static Uri? ParseView3dScene(string? address)
        {
            if (string.IsNullOrWhiteSpace(address)) return null;
            if (Uri.TryCreate(address, UriKind.Absolute, out var scene)
                && (scene.Scheme == Uri.UriSchemeHttps || (scene.Scheme == Uri.UriSchemeHttp && scene.IsLoopback))
                && View3dSceneAddress().IsMatch(scene.PathAndQuery))
            {
                return scene;
            }
            throw new InvalidOperationException(
                $"View3d:Scene must be the full https address of a scene.bin with its ?v=, as build_site.py prints it, not '{address}'");
        }

        [GeneratedRegex(@"/\d+/scene\.bin\?v=[0-9a-f]{12}$")]
        private static partial Regex View3dSceneAddress();

        // The page as it is sent. The page every visit to the bare address gets is compressed
        // once, as hard as it will go, like a script (`Brotli`, `Gzip`). One carrying a link's own
        // preview tags is a different document for every link, so it is compressed as it is
        // asked for, at a setting that costs well under a millisecond (see Encoded).
        public record RenderedPage(byte[] Body, string ETag, byte[]? Brotli = null, byte[]? Gzip = null)
        {
            public byte[] Encoded(string encoding) => encoding == "br"
                ? Brotli ?? Compress(Body, stream => new BrotliStream(stream, new BrotliCompressionOptions { Quality = 6 }))
                : Gzip ?? Compress(Body, stream => new GZipStream(stream, CompressionLevel.Optimal));
        }

        // A script or stylesheet as it is sent: without its comments (see SourceComments), plain
        // and in each encoding a browser may ask for. `Version` is the hash of what is sent.
        public sealed record PreparedAsset(
            DateTimeOffset Modified, long Length, string Version, string ContentType,
            byte[] Plain, byte[] Gzip, byte[] Brotli);

        // The prepared form of a .js or .css file under wwwroot; null for any other path.
        public PreparedAsset? Asset(string path)
        {
            path = path.TrimStart('/');
            var script = path.EndsWith(".js", StringComparison.Ordinal);
            if (!script && !path.EndsWith(".css", StringComparison.Ordinal)) return null;
            var file = _files.GetFileInfo(path);
            if (!file.Exists || file.IsDirectory) return null;

            if (_assets.TryGetValue(path, out var known)
                && known.Modified == file.LastModified && known.Length == file.Length)
            {
                return known;
            }

            string source;
            using (var reader = new StreamReader(file.CreateReadStream(), Encoding.UTF8))
            {
                source = reader.ReadToEnd();
            }
            if (!_keepComments)
            {
                source = script ? SourceComments.BlankJs(source) : SourceComments.BlankCss(source);
            }

            var plain = Encoding.UTF8.GetBytes(source);
            var asset = new PreparedAsset(file.LastModified, file.Length,
                // 48 bits: these only need to differ between successive versions of one file.
                Convert.ToHexStringLower(SHA256.HashData(plain).AsSpan(0, 6)),
                script ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8",
                plain,
                Compress(plain, stream => new GZipStream(stream, CompressionLevel.SmallestSize)),
                Compress(plain, stream => new BrotliStream(stream, CompressionLevel.SmallestSize)));
            _assets[path] = asset;
            return asset;
        }

        internal static byte[] Compress(byte[] plain, Func<Stream, Stream> encoder)
        {
            using var buffer = new MemoryStream();
            using (var stream = encoder(buffer))
            {
                stream.Write(plain);
            }
            return buffer.ToArray();
        }

        // `PreviewStart`/`PreviewLength` locate, in Body, the tags between the page's
        // <!--link-preview--> markers (-1 when it has none); `SiteUrl` is the og:url found there.
        private sealed record CachedPage(
            DateTimeOffset Modified, long Length, (string Path, string Version)[] References, byte[] Body, string ETag,
            int PreviewStart, int PreviewLength, string SiteUrl)
            : RenderedPage(Body, ETag,
                Compress(Body, stream => new BrotliStream(stream, CompressionLevel.SmallestSize)),
                Compress(Body, stream => new GZipStream(stream, CompressionLevel.SmallestSize)));

        private const string PreviewOpen = "<!--link-preview-->";
        private const string PreviewClose = "<!--/link-preview-->";

        [GeneratedRegex("property=\"og:url\" content=\"(?<url>https://[^\"?#]+)\"")]
        private static partial Regex SiteUrlTag();

        // src="x" / href="x" where x is a path with no scheme, no //host, no query and no fragment.
        // Whether x is actually one of ours is decided by looking for the file, not by the pattern.
        [GeneratedRegex("""\b(?<attr>src|href)="(?![a-zA-Z][a-zA-Z0-9+.\-]*:|//)(?<path>[^"?#]+)"(?=[\s/>])""")]
        private static partial Regex LocalReference();

        // The content hash of a file under wwwroot, or null when there is no such file.
        public string? VersionOf(string path)
        {
            path = path.TrimStart('/');
            if (path.Length == 0) return null;
            // A script or stylesheet is named for what is sent, which is not the file as written.
            if (Asset(path) is { } asset) return asset.Version;
            var file = _files.GetFileInfo(path);
            if (!file.Exists || file.IsDirectory) return null;

            if (_versions.TryGetValue(path, out var known)
                && known.Modified == file.LastModified && known.Length == file.Length)
            {
                return known.Version;
            }

            using var stream = file.CreateReadStream();
            var version = Convert.ToHexStringLower(SHA256.HashData(stream).AsSpan(0, 6));
            _versions[path] = (file.LastModified, file.Length, version);
            return version;
        }

        // index.html with every reference to a wwwroot file rewritten to carry that file's hash.
        // Null when there is no index.html to serve.
        public RenderedPage? Page()
        {
            var file = _files.GetFileInfo(PageFile);
            if (!file.Exists) return null;

            if (_page is CachedPage cached
                && cached.Modified == file.LastModified && cached.Length == file.Length
                && Array.TrueForAll(cached.References, r => VersionOf(r.Path) == r.Version))
            {
                return cached;
            }

            string html;
            using (var reader = new StreamReader(file.CreateReadStream(), Encoding.UTF8))
            {
                html = reader.ReadToEnd();
            }

            // First, so that a file named in a comment is not taken for one the page loads.
            if (!_keepComments)
            {
                html = SourceComments.BlankHtml(html, PreviewOpen, PreviewClose);
            }

            var references = new Dictionary<string, string>(StringComparer.Ordinal);
            var rewritten = LocalReference().Replace(html, match =>
            {
                var path = match.Groups["path"].Value;
                // Only where they are in the form this page's script reads (the number in the
                // path, build_site.py: FORMAT). Until the setting has followed a change of that,
                // the link is left without its hash, which is the page's sign to do without.
                if (View3dScene != null && path.StartsWith("r/", StringComparison.Ordinal) && path.EndsWith("/scene.bin", StringComparison.Ordinal))
                {
                    return View3dScene.AbsolutePath.EndsWith(path[1..], StringComparison.Ordinal)
                        ? $"{match.Groups["attr"].Value}=\"{HtmlEncoder.Default.Encode(View3dScene.AbsoluteUri)}\""
                        : match.Value;
                }
                var version = VersionOf(path);
                if (version == null) return match.Value;
                references[path] = version;
                return $"{match.Groups["attr"].Value}=\"{path}?v={version}\"";
            });

            var body = Encoding.UTF8.GetBytes(rewritten);
            var etag = $"\"{Convert.ToHexStringLower(SHA256.HashData(body).AsSpan(0, 8))}\"";

            // Where the generic preview tags sit, as byte offsets, so a link's own can be swapped
            // in without re-reading or re-encoding the page.
            var previewStart = -1;
            var previewLength = 0;
            var siteUrl = "";
            var open = rewritten.IndexOf(PreviewOpen, StringComparison.Ordinal);
            var close = open < 0 ? -1 : rewritten.IndexOf(PreviewClose, open, StringComparison.Ordinal);
            if (close > open && SiteUrlTag().Match(rewritten, open, close - open) is { Success: true } site)
            {
                var inner = open + PreviewOpen.Length;
                previewStart = Encoding.UTF8.GetByteCount(rewritten.AsSpan(0, inner));
                previewLength = Encoding.UTF8.GetByteCount(rewritten.AsSpan(inner, close - inner));
                siteUrl = site.Groups["url"].Value;
            }

            var page = new CachedPage(file.LastModified, file.Length,
                [.. references.Select(r => (r.Key, r.Value))], body, etag, previewStart, previewLength, siteUrl);
            _page = page;
            return page;
        }

        // The page with its generic preview tags replaced by those for one `?q=` link. Everything
        // that goes into a tag is HTML-encoded here, whatever it is and wherever it came from: a
        // Steam persona name is text somebody typed, and `query` is the request's own.
        //
        // Returns the page unchanged when it has no preview block to replace.
        public RenderedPage PageWith(RenderedPage page, LinkPreview preview, string query)
        {
            if (page is not CachedPage { PreviewStart: >= 0 } cached)
            {
                return page;
            }

            var html = HtmlEncoder.Default;
            var tags = new StringBuilder("\n");
            void Tag(string attribute, string name, string? content)
            {
                if (!string.IsNullOrEmpty(content))
                {
                    tags.Append($"    <meta {attribute}=\"{name}\" content=\"{html.Encode(content)}\" />\n");
                }
            }
            Tag("property", "og:type", "website");
            Tag("property", "og:site_name", "Skin Stats");
            Tag("property", "og:title", preview.Title);
            Tag("property", "og:description", preview.Description);
            Tag("property", "og:url", $"{cached.SiteUrl}?q={Uri.EscapeDataString(query)}");
            Tag("property", "og:image", preview.Image);
            Tag("name", "twitter:card", preview.Image != null && preview.LargeImage ? "summary_large_image" : "summary");
            tags.Append("    ");

            var insert = Encoding.UTF8.GetBytes(tags.ToString());
            var tail = cached.PreviewStart + cached.PreviewLength;
            var body = new byte[cached.Body.Length - cached.PreviewLength + insert.Length];
            cached.Body.AsSpan(0, cached.PreviewStart).CopyTo(body);
            insert.CopyTo(body.AsSpan(cached.PreviewStart));
            cached.Body.AsSpan(tail).CopyTo(body.AsSpan(cached.PreviewStart + insert.Length));

            // Its own validator: the same page with another link's tags is another representation.
            var etag = $"\"{Convert.ToHexStringLower(SHA256.HashData(body).AsSpan(0, 8))}\"";
            return new RenderedPage(body, etag);
        }

        // The Cache-Control a wwwroot file is served with, given the ?v= it was asked for under.
        // A file of the 3D view's carries the hash in its own name (r/1/w/7.hd.3fa9c1d0b2e4.bin), so
        // that it is named for good wherever it is served from. There are thousands of those, and
        // the name is what build_site.py made of the bytes, so it is taken at its word.
        public string CacheControlFor(PathString path, string? requestedVersion) =>
            NamedByContents().IsMatch(path.Value ?? "")
            || (!string.IsNullOrEmpty(requestedVersion) && requestedVersion == VersionOf(path.Value ?? ""))
                ? ImmutableCacheControl
                : RevalidateCacheControl;

        [GeneratedRegex(@"^/r/\d+/.+\.[0-9a-f]{12}\.[a-z0-9]+$")]
        private static partial Regex NamedByContents();
    }

    public static class StaticAssetManifestExtensions
    {
        // The paths that are the page. /inventory is the old two-page site's second URL; it has
        // been the same single page (opened into the inventory view by its #hash) for a long time.
        private static bool IsPagePath(PathString path) =>
            path == "/" || path.Equals("/index.html", StringComparison.OrdinalIgnoreCase)
            || path.Equals("/inventory", StringComparison.OrdinalIgnoreCase);

        // Brotli where the browser takes it - it is the smaller - then gzip, then null for plain.
        private static string? AcceptedEncoding(HttpRequest request)
        {
            var accepted = StringWithQualityHeaderValue.TryParseList(request.Headers.AcceptEncoding, out var encodings)
                ? encodings.Where(e => e.Quality is null or > 0).Select(e => e.Value.Value).ToList()
                : [];
            bool Accepts(string encoding) => accepted.Contains(encoding, StringComparer.OrdinalIgnoreCase);
            return Accepts("br") ? "br" : Accepts("gzip") ? "gzip" : null;
        }

        // Serves the page (see StaticAssetManifest.Page) and puts the right lifetime on every other
        // wwwroot file. Replaces UseDefaultFiles + UseStaticFiles.
        public static IApplicationBuilder UseFingerprintedStaticFiles(this WebApplication app)
        {
            var manifest = app.Services.GetRequiredService<StaticAssetManifest>();
            var previews = app.Services.GetRequiredService<LinkPreviewService>();
            var logger = app.Services.GetRequiredService<ILoggerFactory>().CreateLogger("CSGOSkinAPI.LinkPreview");

            app.Use(async (context, next) =>
            {
                var request = context.Request;
                var isRead = HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method);
                if (!isRead || !IsPagePath(request.Path) || manifest.Page() is not { } page)
                {
                    await next();
                    return;
                }

                // A link to one item or one inventory carries its own preview tags (see
                // LinkPreviewService for what it will and will not do to find them). A preview is
                // decoration: whatever goes wrong producing one, the page is still served.
                var query = request.Query["q"].ToString();
                if (query.Length > 0)
                {
                    try
                    {
                        if (await previews.ForQueryAsync(query) is { } preview)
                        {
                            page = manifest.PageWith(page, preview, query);
                        }
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException)
                    {
                        logger.LogWarning(ex, "Could not build a link preview; serving the page without one");
                    }
                }

                // Compressed here rather than by the middleware, which sees every response once
                // and so works at its quickest setting: this is the first thing a visit waits for.
                var encoding = AcceptedEncoding(request);
                var response = context.Response;
                // One per encoding: they are different bytes.
                var etag = encoding == null ? page.ETag : $"{page.ETag[..^1]}-{encoding}\"";
                response.Headers.ETag = etag;
                response.Headers.CacheControl = StaticAssetManifest.RevalidateCacheControl;
                response.Headers.Vary = HeaderNames.AcceptEncoding;

                // Weak comparison: a proxy that compresses the body on the way out is entitled to
                // weaken the validator (W/"..."), and it is still the same page.
                var current = new EntityTagHeaderValue(etag);
                if (request.GetTypedHeaders().IfNoneMatch.Any(tag =>
                        tag.Equals(EntityTagHeaderValue.Any) || tag.Compare(current, useStrongComparison: false)))
                {
                    response.StatusCode = StatusCodes.Status304NotModified;
                    return;
                }

                var body = encoding == null ? page.Body : page.Encoded(encoding);
                response.ContentType = "text/html; charset=utf-8";
                if (encoding != null) response.Headers.ContentEncoding = encoding;
                response.ContentLength = body.Length;
                if (HttpMethods.IsGet(request.Method))
                {
                    await response.Body.WriteAsync(body, context.RequestAborted);
                }
            });

            // A script or stylesheet, from its prepared form: compressed already, so the
            // response-compression middleware (which leaves an encoded response alone) has nothing
            // to do.
            app.Use(async (context, next) =>
            {
                var request = context.Request;
                var isRead = HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method);
                if (!isRead || manifest.Asset(request.Path.Value ?? "") is not { } asset)
                {
                    await next();
                    return;
                }

                var encoding = AcceptedEncoding(request);
                var body = encoding == "br" ? asset.Brotli : encoding == "gzip" ? asset.Gzip : asset.Plain;

                var response = context.Response;
                response.Headers.CacheControl = manifest.CacheControlFor(request.Path, request.Query["v"]);
                response.Headers.Vary = HeaderNames.AcceptEncoding;
                // One per encoding: they are different bytes.
                var etag = $"\"{asset.Version}{(encoding == null ? "" : "-" + encoding)}\"";
                response.Headers.ETag = etag;
                var current = new EntityTagHeaderValue(etag);
                if (request.GetTypedHeaders().IfNoneMatch.Any(tag =>
                        tag.Equals(EntityTagHeaderValue.Any) || tag.Compare(current, useStrongComparison: false)))
                {
                    response.StatusCode = StatusCodes.Status304NotModified;
                    return;
                }

                response.ContentType = asset.ContentType;
                if (encoding != null) response.Headers.ContentEncoding = encoding;
                response.ContentLength = body.Length;
                if (HttpMethods.IsGet(request.Method))
                {
                    await response.Body.WriteAsync(body, context.RequestAborted);
                }
            });

            return app.UseStaticFiles(new StaticFileOptions
            {
                OnPrepareResponse = prepared =>
                    prepared.Context.Response.Headers.CacheControl = manifest.CacheControlFor(
                        prepared.Context.Request.Path, prepared.Context.Request.Query["v"]),
            });
        }
    }
}
