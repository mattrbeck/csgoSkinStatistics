using System.Net;
using System.Text.Json;
using CSGOSkinAPI.Services;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace csgoSkinStatistics.Tests.Controllers;

// What the site tells everyone about itself, and what it only tells the machine it runs on.
public class PrivatePageTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private readonly ApiFactory _factory = factory;

    private static async Task<string> Body(HttpContext context) => await new StreamReader(context.Response.Body).ReadToEndAsync();

    // Something only the private page says.
    private const string Tell = "game_coordinator.accounts";

    [Fact]
    public async Task Health_SaysWhetherAllIsWell_AndWhichCommitIsLive_AndNoMore()
    {
        using var health = JsonDocument.Parse(await _factory.CreateClient().GetStringAsync("/health"));
        Assert.Equal(["status", "revision"], health.RootElement.EnumerateObject().Select(field => field.Name));
    }

    [Theory]
    [InlineData("/")]
    [InlineData("/health")]
    [InlineData("/api")]
    public async Task ThePrivatePort_IsThatOnePage_WhateverIsAskedOfIt(string path)
    {
        var context = await _factory.PrivatelyAsync(to => to.Request.Path = path);
        Assert.Equal(StatusCodes.Status200OK, context.Response.StatusCode);
        Assert.Contains(Tell, await Body(context));
    }

    [Fact]
    public async Task TheSitesOwnPort_HasNoWayToIt_WhateverTheCallerWrites()
    {
        foreach (var path in new[] { "/", "/health", "/status", "/private", "/usage", "/api/usage" })
        {
            var context = await _factory.PrivatelyAsync(to =>
            {
                to.Connection.LocalPort = 5000;
                to.Connection.RemoteIpAddress = IPAddress.Loopback;   // as everyone's is, behind the proxy
                to.Request.Host = new HostString("localhost", ApiFactory.PrivatePort);
                to.Request.Path = path;
                to.Request.Headers["X-Forwarded-Port"] = to.Request.Headers["X-Forwarded-For"] = "127.0.0.1";
                to.Request.Headers["X-Forwarded-Host"] = $"localhost:{ApiFactory.PrivatePort}";
            });
            Assert.DoesNotContain(Tell, await Body(context));
        }
    }

    [Theory]
    [InlineData("X-Forwarded-For")]
    [InlineData("Forwarded")]
    public async Task AProxyPointedAtThePrivatePort_GetsTheSite(string header)
    {
        var context = await _factory.PrivatelyAsync(to => to.Request.Headers[header] = "for=198.51.100.7");
        Assert.DoesNotContain(Tell, await Body(context));
    }

    [Theory]
    [InlineData(5001, "http://127.0.0.1:5000", 5001)]
    [InlineData(5001, "http://127.0.0.1:5000;http://*:80", 5001)]
    [InlineData(5001, "http://*:5001", 0)]                     // the site's own
    [InlineData(5001, "http://127.0.0.1:5000; http://+:5001", 0)]
    [InlineData(80, "http://*", 0)]
    [InlineData(5001, null, 0)]                                // the site is somewhere this does not know of
    [InlineData(5001, "", 0)]
    [InlineData(0, "http://127.0.0.1:5000", 0)]                // turned off
    public void ThePrivatePort_IsOnlyOpenedBesideAnotherAddress(int wanted, string? urls, int opened) =>
        Assert.Equal(opened, ServerStatus.PrivatePort(wanted, urls));
}
