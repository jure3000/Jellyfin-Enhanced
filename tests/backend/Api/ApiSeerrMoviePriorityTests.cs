using System.Security.Claims;
using System.Text.Json;
using Jellyfin.Plugin.JellyfinEnhanced.Model.Jellyseerr;
using Microsoft.AspNetCore.Mvc;

namespace JE.Tests;

// Contract tests use the real controller and synthetic in-process Seerr transport.
[Collection("Plugin singleton")]
public class ApiSeerrMoviePriorityTests
{
    private const string Defaults = "[{\"id\":1,\"isDefault\":true,\"is4k\":true},{\"id\":2,\"isDefault\":true,\"is4k\":false}]";
    private static JsonElement Json(string value) => JsonSerializer.Deserialize<JsonElement>(value);
    private static JsonElement Result(IActionResult value) => JsonSerializer.SerializeToElement(Assert.IsType<OkObjectResult>(value).Value);
    private static void Configure(ApiSeerrTests.SeerrFixture f, string priority, string radarr = Defaults, int priorityStatus = 200, int postStatus = 200)
    {
        f.Plugin.Plugin.Configuration.JellyseerrEnable4KRequests = true;
        f.Reply = req => req.RequestUri!.AbsolutePath switch
        {
            "/api/v1/service/movie-request-priority" => IntegrationTransport.Response(priority, priorityStatus),
            "/api/v1/service/radarr" => IntegrationTransport.Response(radarr),
            "/api/v1/request" => IntegrationTransport.Response("{\"id\":99,\"status\":1}", postStatus),
            _ => IntegrationTransport.Response("{}")
        };
    }

    [Theory]
    [InlineData("4k", "standard", JellyseerrPermission.REQUEST_4K_MOVIE, false, true)]
    [InlineData("standard", "4k", JellyseerrPermission.REQUEST_MOVIE, true, false)]
    [InlineData("4k", null, JellyseerrPermission.REQUEST_MOVIE | JellyseerrPermission.REQUEST_4K_MOVIE, true, true)]
    public async Task CapabilityReportsIndependentPermissionsAndBothConfiguredDefaults(string primary, string? secondary, JellyseerrPermission permissions, bool standard, bool fourK)
    {
        using var f = new ApiSeerrTests.SeerrFixture { Permissions = permissions };
        Configure(f, JsonSerializer.Serialize(new { movieRequestPriority = new { primary, secondary } }));
        var capability = Result(await f.Controller.GetMovieRequestPriority()).GetProperty("movieRequestPriority");
        Assert.Equal(primary, capability.GetProperty("primary").GetString());
        Assert.Equal(secondary, capability.GetProperty("secondary").GetString());
        Assert.Equal(standard, capability.GetProperty("canRequestStandard").GetBoolean());
        Assert.Equal(fourK, capability.GetProperty("canRequest4k").GetBoolean());
        Assert.Equal(new[] { "4k", "standard" }, capability.GetProperty("availableResolutions").EnumerateArray().Select(v => v.GetString()).OrderBy(v => v).ToArray());
        Assert.False(string.IsNullOrEmpty(capability.GetProperty("context").GetString()));
        Assert.All(f.Calls.Where(c => c.Path.StartsWith("/api/v1/service/")), c => Assert.Equal("27", c.User));
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("{\"movieRequestPriority\":null}")]
    [InlineData("{\"movieRequestPriority\":{\"primary\":\"4k\",\"secondary\":\"4k\"}}")]
    [InlineData("not-json")]
    public async Task UnsupportedOrMalformedCapabilityFallsBack(string body)
    {
        using var f = new ApiSeerrTests.SeerrFixture();
        Configure(f, body);
        Assert.Equal(JsonValueKind.Null, Result(await f.Controller.GetMovieRequestPriority()).GetProperty("movieRequestPriority").ValueKind);
    }

    [Fact]
    public async Task MultipleEndpointsDoNotProbeAndMissingIdentityIsDenied()
    {
        using var f = new ApiSeerrTests.SeerrFixture();
        Configure(f, "{}");
        f.Plugin.Plugin.Configuration.JellyseerrUrls = "http://first.invalid\nhttp://second.invalid";
        Assert.Equal(JsonValueKind.Null, Result(await f.Controller.GetMovieRequestPriority()).GetProperty("movieRequestPriority").ValueKind);
        Assert.Empty(f.Calls);
        f.Plugin.Plugin.Configuration.JellyseerrUrls = "http://private-seerr.invalid";
        f.Controller.HttpContext.User = new ClaimsPrincipal(new ClaimsIdentity());
        Assert.IsType<ForbidResult>(await f.Controller.GetMovieRequestPriority());
        Assert.Empty(f.Calls);
    }

    [Fact]
    public async Task UnlinkedUserIsDeniedWithoutCapabilityRead()
    {
        using var f = new ApiSeerrTests.SeerrFixture();
        Configure(f, "{}");
        f.SetUser(Guid.NewGuid());
        Assert.IsType<ForbidResult>(await f.Controller.GetMovieRequestPriority());
        Assert.DoesNotContain(f.Calls, c => c.Path.StartsWith("/api/v1/service/"));
        Assert.DoesNotContain(f.Calls, c => c.Method == "POST");
    }

    [Theory]
    [InlineData(403)]
    [InlineData(404)]
    [InlineData(503)]
    public async Task RefusalIsDeniedOrFallsBackWithoutWrite(int status)
    {
        using var f = new ApiSeerrTests.SeerrFixture();
        Configure(f, "{}", priorityStatus: status);
        var result = await f.Controller.GetMovieRequestPriority();
        if (status == 403) Assert.Equal(403, Assert.IsType<StatusCodeResult>(result).StatusCode);
        else Assert.Equal(JsonValueKind.Null, Result(result).GetProperty("movieRequestPriority").ValueKind);
        Assert.DoesNotContain(f.Calls, c => c.Method == "POST");
    }

    [Theory]
    [InlineData(true, JellyseerrPermission.REQUEST_4K_MOVIE, 200)]
    [InlineData(false, JellyseerrPermission.REQUEST_MOVIE, 200)]
    [InlineData(true, JellyseerrPermission.REQUEST_4K_MOVIE, 503)]
    [InlineData(false, JellyseerrPermission.REQUEST_MOVIE, 503)]
    public async Task PriorityPostUsesExactPermittedResolutionOnce(bool is4k, JellyseerrPermission permission, int upstreamStatus)
    {
        using var f = new ApiSeerrTests.SeerrFixture { Permissions = permission };
        Configure(f, "{\"movieRequestPriority\":{\"primary\":\"4k\",\"secondary\":\"standard\"}}", postStatus: upstreamStatus);
        var context = Result(await f.Controller.GetMovieRequestPriority()).GetProperty("movieRequestPriority").GetProperty("context").GetString();
        var body = Json(JsonSerializer.Serialize(new { mediaType = "movie", mediaId = 42, is4k }));
        var result = await f.Controller.JellyseerrPriorityRequest(body, context);
        if (upstreamStatus == 200) Assert.IsType<ContentResult>(result);
        else Assert.Equal(503, Assert.IsType<ObjectResult>(result).StatusCode);
        var post = Assert.Single(f.Calls, c => c.Method == "POST");
        Assert.Equal("/api/v1/request", post.Path);
        Assert.Equal("27", post.User);
        Assert.Equal(is4k, Json(post.Body!).GetProperty("is4k").GetBoolean());
    }

    [Fact]
    public async Task WrongCategoryServerOrResolutionCannotBeSubmitted()
    {
        using var f = new ApiSeerrTests.SeerrFixture { Permissions = JellyseerrPermission.REQUEST_4K_MOVIE };
        Configure(f, "{\"movieRequestPriority\":{\"primary\":\"4k\",\"secondary\":\"standard\"}}");
        var context = Result(await f.Controller.GetMovieRequestPriority()).GetProperty("movieRequestPriority").GetProperty("context").GetString();
        Assert.IsType<ConflictObjectResult>(await f.Controller.JellyseerrPriorityRequest(Json("{\"mediaType\":\"movie\",\"mediaId\":42,\"is4k\":false}"), context));
        Assert.IsType<ConflictObjectResult>(await f.Controller.JellyseerrPriorityRequest(Json("{\"mediaType\":\"movie\",\"mediaId\":42,\"is4k\":true,\"serverId\":2}"), context));
        Assert.IsType<ConflictObjectResult>(await f.Controller.JellyseerrPriorityRequest(Json("{\"mediaType\":\"movie\",\"mediaId\":42,\"is4k\":true}"), "stale-context"));
        Assert.DoesNotContain(f.Calls, c => c.Method == "POST");
    }
}
