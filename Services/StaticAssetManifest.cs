using System.Security.Cryptography;
using System.Text;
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
    public sealed partial class StaticAssetManifest(IWebHostEnvironment environment)
    {
        public const string ImmutableCacheControl = "public, max-age=31536000, immutable";
        public const string RevalidateCacheControl = "no-cache";
        private const string PageFile = "index.html";

        private readonly IFileProvider _files = environment.WebRootFileProvider;
        private readonly ConcurrentDictionary<string, (DateTimeOffset Modified, long Length, string Version)> _versions =
            new(StringComparer.Ordinal);
        private volatile RenderedPage? _page;

        public record RenderedPage(byte[] Body, string ETag);

        private sealed record CachedPage(
            DateTimeOffset Modified, long Length, (string Path, string Version)[] References, byte[] Body, string ETag)
            : RenderedPage(Body, ETag);

        // src="x" / href="x" where x is a path with no scheme, no //host, no query and no fragment.
        // Whether x is actually one of ours is decided by looking for the file, not by the pattern.
        [GeneratedRegex("""\b(?<attr>src|href)="(?![a-zA-Z][a-zA-Z0-9+.\-]*:|//)(?<path>[^"?#]+)"(?=[\s/>])""")]
        private static partial Regex LocalReference();

        // The content hash of a file under wwwroot, or null when there is no such file.
        public string? VersionOf(string path)
        {
            path = path.TrimStart('/');
            if (path.Length == 0) return null;
            var file = _files.GetFileInfo(path);
            if (!file.Exists || file.IsDirectory) return null;

            if (_versions.TryGetValue(path, out var known)
                && known.Modified == file.LastModified && known.Length == file.Length)
            {
                return known.Version;
            }

            using var stream = file.CreateReadStream();
            // 48 bits: these only need to differ between successive versions of one file.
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

            var references = new Dictionary<string, string>(StringComparer.Ordinal);
            var rewritten = LocalReference().Replace(html, match =>
            {
                var path = match.Groups["path"].Value;
                var version = VersionOf(path);
                if (version == null) return match.Value;
                references[path] = version;
                return $"{match.Groups["attr"].Value}=\"{path}?v={version}\"";
            });

            var body = Encoding.UTF8.GetBytes(rewritten);
            var etag = $"\"{Convert.ToHexStringLower(SHA256.HashData(body).AsSpan(0, 8))}\"";
            var page = new CachedPage(file.LastModified, file.Length,
                [.. references.Select(r => (r.Key, r.Value))], body, etag);
            _page = page;
            return page;
        }

        // The Cache-Control a wwwroot file is served with, given the ?v= it was asked for under.
        public string CacheControlFor(PathString path, string? requestedVersion) =>
            !string.IsNullOrEmpty(requestedVersion) && requestedVersion == VersionOf(path.Value ?? "")
                ? ImmutableCacheControl
                : RevalidateCacheControl;
    }

    public static class StaticAssetManifestExtensions
    {
        // The paths that are the page. /inventory is the old two-page site's second URL; it has
        // been the same single page (opened into the inventory view by its #hash) for a long time.
        private static bool IsPagePath(PathString path) =>
            path == "/" || path.Equals("/index.html", StringComparison.OrdinalIgnoreCase)
            || path.Equals("/inventory", StringComparison.OrdinalIgnoreCase);

        // Serves the page (see StaticAssetManifest.Page) and puts the right lifetime on every other
        // wwwroot file. Replaces UseDefaultFiles + UseStaticFiles.
        public static IApplicationBuilder UseFingerprintedStaticFiles(this WebApplication app)
        {
            var manifest = app.Services.GetRequiredService<StaticAssetManifest>();

            app.Use(async (context, next) =>
            {
                var request = context.Request;
                var isRead = HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method);
                if (!isRead || !IsPagePath(request.Path) || manifest.Page() is not { } page)
                {
                    await next();
                    return;
                }

                var response = context.Response;
                response.Headers.ETag = page.ETag;
                response.Headers.CacheControl = StaticAssetManifest.RevalidateCacheControl;

                // Weak comparison: a proxy that compresses the body on the way out is entitled to
                // weaken the validator (W/"..."), and it is still the same page.
                var current = new EntityTagHeaderValue(page.ETag);
                if (request.GetTypedHeaders().IfNoneMatch.Any(tag =>
                        tag.Equals(EntityTagHeaderValue.Any) || tag.Compare(current, useStrongComparison: false)))
                {
                    response.StatusCode = StatusCodes.Status304NotModified;
                    return;
                }

                response.ContentType = "text/html; charset=utf-8";
                response.ContentLength = page.Body.Length;
                if (HttpMethods.IsGet(request.Method))
                {
                    await response.Body.WriteAsync(page.Body, context.RequestAborted);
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
