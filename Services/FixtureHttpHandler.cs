using System.Net;
using System.Text;

namespace CSGOSkinAPI.Services
{
    // Fixture mode's stand-in for the network: answers every request the app would send to
    // steamcommunity.com or api.skinport.com from a file, shaped as the real service shapes it.
    // Installed as the primary handler of both named clients when `Fixtures:Directory` is set (see
    // Program.cs), so everything above the socket - the egress gate, the caches, the parsing, the
    // pricing - runs exactly as in production, against data that never changes.
    //
    //   steamcommunity.com/inventory/<id>/730/2  ->  inventory/<id>.json   (absent: 403, as Steam
    //                                                answers for a private or unknown inventory)
    //   steamcommunity.com/profiles/<id>/?xml=1  ->  profiles/<id>.xml     (absent: Steam's
    //   steamcommunity.com/id/<vanity>/?xml=1    ->  profiles/<vanity>.xml  "profile not found" XML)
    //   api.skinport.com/v1/items                ->  skinport-items.json   (absent: an empty feed)
    //   api.skinport.com/v1/sales/history        ->  skinport-sales.json   (absent: an empty feed)
    //
    // Anything else is a 404: a request this does not know is a request the fixtures should not
    // be quietly making up an answer to.
    public sealed partial class FixtureHttpHandler(string directory, ILogger<FixtureHttpHandler> logger)
        : HttpMessageHandler
    {
        private const string ProfileNotFound =
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><response><error><![CDATA[The specified profile could not be found.]]></error></response>";

        // A fixture is named by an id or a vanity, both of which arrive from a URL. Nothing outside
        // this set is looked for on disk.
        [GeneratedRegex("^[A-Za-z0-9_-]{1,64}$")]
        private static partial Regex SafeName();

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var response = Answer(request.RequestUri!);
            response.RequestMessage = request;
            logger.LogDebug("Fixture answer {StatusCode} for {Url}", (int)response.StatusCode, request.RequestUri);
            return Task.FromResult(response);
        }

        private HttpResponseMessage Answer(Uri uri)
        {
            var segments = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);

            if (uri.Host.Equals("steamcommunity.com", StringComparison.OrdinalIgnoreCase))
            {
                if (segments is ["inventory", var owner, "730", "2"])
                {
                    return File(Path.Combine("inventory", owner + ".json"), owner, "application/json")
                        ?? Text(HttpStatusCode.Forbidden, "null", "application/json");
                }
                if (segments is ["profiles" or "id", var who])
                {
                    return File(Path.Combine("profiles", who + ".xml"), who, "text/xml")
                        ?? Text(HttpStatusCode.OK, ProfileNotFound, "text/xml");
                }
            }
            else if (uri.Host.Equals("api.skinport.com", StringComparison.OrdinalIgnoreCase))
            {
                if (segments is ["v1", "items"])
                {
                    return File("skinport-items.json", "items", "application/json")
                        ?? Text(HttpStatusCode.OK, "[]", "application/json");
                }
                if (segments is ["v1", "sales", "history"])
                {
                    return File("skinport-sales.json", "sales", "application/json")
                        ?? Text(HttpStatusCode.OK, "[]", "application/json");
                }
            }

            return Text(HttpStatusCode.NotFound, $"no fixture for {uri}", "text/plain");
        }

        private HttpResponseMessage? File(string relativePath, string name, string contentType)
        {
            if (!SafeName().IsMatch(name))
            {
                return null;
            }
            var path = Path.Combine(directory, relativePath);
            if (!System.IO.File.Exists(path))
            {
                return null;
            }
            var content = new ByteArrayContent(System.IO.File.ReadAllBytes(path));
            content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(contentType);
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = content };
        }

        private static HttpResponseMessage Text(HttpStatusCode status, string body, string contentType) =>
            new(status) { Content = new StringContent(body, Encoding.UTF8, contentType) };
    }
}
