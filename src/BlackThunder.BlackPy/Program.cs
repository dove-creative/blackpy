using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace BlackThunder.BlackPy
{
    public static class Program
    {
        public static async Task<int> Main(string[] args)
        {
            try { return await RunAsync(Options.Parse(args)); }
            catch (Exception exception)
            {
                Console.Error.WriteLine(exception.Message);
                if (OperatingSystem.IsWindows() && !args.Contains("--no-browser") && GetConsoleWindow() == IntPtr.Zero)
                    MessageBox(IntPtr.Zero, exception.Message, "BlackPy를 시작하지 못했어요", 0x10);
                return 1;
            }
        }

        [DllImport("kernel32.dll")]
        private static extern IntPtr GetConsoleWindow();

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int MessageBox(IntPtr owner, string text, string caption, uint type);

        private static async Task<int> RunAsync(Options options)
        {
            var python = await PythonCommand.ResolveAsync();
            var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions
            {
                Args = Array.Empty<string>(),
                ContentRootPath = AppContext.BaseDirectory,
                WebRootPath = Path.Combine(AppContext.BaseDirectory, "wwwroot"),
            });
            builder.Logging.ClearProviders();
            builder.WebHost.UseSockets(sockets => sockets.CreateBoundListenSocket = StageListener.Bind);
            builder.WebHost.ConfigureKestrel(server =>
            {
                server.Listen(IPAddress.Loopback, options.Port);
                server.Limits.MaxRequestBodySize = 4 * 1024 * 1024;
            });

            await using var app = builder.Build();
            RuntimeSession? session = null;
            var baseUrl = "";
            app.Use(async (context, next) =>
            {
                try
                {
                    if (baseUrl.Length == 0)
                        throw new BlackPyException(503, "실행 프로그램을 준비하고 있습니다.");

                    var authority = new Uri(baseUrl).Authority;
                    if (!string.Equals(context.Request.Host.Value, authority, StringComparison.OrdinalIgnoreCase))
                        throw new BlackPyException(403, "로컬 실행 주소로 접속해 주세요.");

                    var isApi = context.Request.Path.StartsWithSegments("/api");
                    var isSocket = context.Request.Path == "/ws";

                    if (isApi || isSocket)
                    {
                        var origin = context.Request.Headers.Origin.ToString();
                        if (origin.Length > 0 && !string.Equals(origin, baseUrl, StringComparison.OrdinalIgnoreCase))
                            throw new BlackPyException(403, "허용되지 않은 웹 화면입니다.");

                        var supplied = isSocket
                            ? context.Request.Query["token"].ToString()
                            : context.Request.Headers["X-Playground-Token"].ToString();
                        if (!ValidToken(supplied, token)) throw new BlackPyException(401, "연결 토큰이 올바르지 않습니다.");
                    }

                    context.Response.Headers.CacheControl = "no-store";
                    context.Response.Headers["X-Content-Type-Options"] = "nosniff";
                    context.Response.Headers["Referrer-Policy"] = "no-referrer";
                    await next(context);
                }
                catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested) { }
                catch (Exception exception) when (!context.Response.HasStarted)
                {
                    context.Response.StatusCode = exception switch
                    {
                        BlackPyException blackPy => blackPy.StatusCode,
                        JsonException or ArgumentException => 400,
                        BadHttpRequestException badRequest => badRequest.StatusCode,
                        _ => 500,
                    };
                    await context.Response.WriteAsJsonAsync(new { error = exception.Message });
                }
            });
            app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(15) });
            app.UseDefaultFiles();
            app.UseStaticFiles();
            app.MapGet("/api/state", async context =>
                await context.Response.WriteAsJsonAsync(await session!.GetStateAsync()));
            app.MapGet("/api/project", async context =>
                await context.Response.WriteAsJsonAsync(await session!.GetProjectAsync()));
            app.MapGet("/api/image", async context =>
            {
                var image = await session!.GetImageAsync(context.Request.Query["name"].ToString());
                context.Response.ContentType = image.ContentType;
                // Project images are drawn on the canvas only; never let an SVG run as a document.
                context.Response.Headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
                await context.Response.Body.WriteAsync(image.Bytes, context.RequestAborted);
            });
            app.MapGet("/api/source", async context =>
                await context.Response.WriteAsJsonAsync(
                    await session!.GetSourceAsync(context.Request.Query["runId"].ToString())));
            app.MapGet("/api/events", async context =>
            {
                var events = await session!.GetEventsAsync(context.Request.Query["runId"].ToString());
                await context.Response.WriteAsJsonAsync(new { events });
            });
            app.MapPost("/api/input", async context =>
            {
                var request = await context.Request.ReadFromJsonAsync<InputRequest>(StateMessage.JsonOptions);
                if (request == null) throw new BlackPyException(400, "입력이 필요합니다.");
                await session!.InputAsync(request);
                await context.Response.WriteAsJsonAsync(new { ok = true });
            });
            app.MapPost("/api/run", async context =>
            {
                var request = await ReadPreparedRunAsync(context);
                var state = await session!.RunAsync(request?.PreparationId, request?.WaitForScreen ?? false);
                await context.Response.WriteAsJsonAsync(new { ok = true, state.RunId, state.PreparationId });
            });
            app.MapPost("/api/shown", async context =>
            {
                var request = await context.Request.ReadFromJsonAsync<ScreenShownRequest>(StateMessage.JsonOptions);
                await session!.ScreenShownAsync(request?.RunId ?? "");
                await context.Response.WriteAsJsonAsync(new { ok = true });
            });
            app.MapPost("/api/color-assets/prepare", async context =>
                await context.Response.WriteAsJsonAsync(await session!.PrepareColorsAsync()));
            app.MapGet("/api/color-assets/image", async context =>
            {
                var image = await session!.GetPreparedImageAsync(
                    context.Request.Query["preparationId"].ToString(), context.Request.Query["name"].ToString());
                context.Response.ContentType = image.ContentType;
                context.Response.Headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
                await context.Response.Body.WriteAsync(image.Bytes, context.RequestAborted);
            });
            app.MapPost("/api/color-assets/reuse", async context =>
            {
                var asset = await context.Request.ReadFromJsonAsync<ColorAssetReuse>(StateMessage.JsonOptions);
                if (asset == null) throw new BlackPyException(400, "준비할 그림이 필요합니다.");
                var reused = await session!.ReuseColorAssetAsync(asset);
                await context.Response.WriteAsJsonAsync(new { reused });
            });
            app.MapPost("/api/color-assets/upload", async context =>
            {
                var asset = await ReadColorAssetAsync(context);
                await session!.UploadColorAssetAsync(asset);
                await context.Response.WriteAsJsonAsync(new { ok = true });
            });
            app.MapPost("/api/display", async context =>
            {
                var request = await context.Request.ReadFromJsonAsync<DisplayBindingRequest>(StateMessage.JsonOptions);
                if (request == null) throw new BlackPyException(400, "디스플레이와 변수 이름이 필요합니다.");
                await context.Response.WriteAsJsonAsync(await session!.BindDisplayAsync(request));
            });
            app.MapPost("/api/layout", async context =>
            {
                var request = await context.Request.ReadFromJsonAsync<ActorPlacementRequest>(StateMessage.JsonOptions);
                if (request == null) throw new BlackPyException(400, "옮길 캐릭터와 위치가 필요합니다.");
                await context.Response.WriteAsJsonAsync(await session!.PlaceActorAsync(request));
            });
            app.MapPost("/api/layout/copy", async context =>
            {
                var request = await context.Request.ReadFromJsonAsync<ActorPlacementRequest>(StateMessage.JsonOptions);
                if (request == null) throw new BlackPyException(400, "놓을 캐릭터와 위치가 필요합니다.");
                await context.Response.WriteAsJsonAsync(await session!.AddCopyAsync(request));
            });
            app.MapPost("/api/layout/remove", async context =>
            {
                var request = await context.Request.ReadFromJsonAsync<ActorPlacementRequest>(StateMessage.JsonOptions);
                if (request == null) throw new BlackPyException(400, "지울 캐릭터가 필요합니다.");
                await context.Response.WriteAsJsonAsync(await session!.RemoveActorAsync(request));
            });
            app.MapPost("/api/layout/display", async context =>
                await context.Response.WriteAsJsonAsync(
                    await session!.AddDisplayAsync(await ReadDisplayPlacementAsync(context))));
            app.MapPost("/api/layout/display/place", async context =>
                await context.Response.WriteAsJsonAsync(
                    await session!.PlaceDisplayAsync(await ReadDisplayPlacementAsync(context))));
            app.MapPost("/api/layout/display/remove", async context =>
                await context.Response.WriteAsJsonAsync(
                    await session!.RemoveDisplayAsync(await ReadDisplayPlacementAsync(context))));
            app.MapPost("/api/layout/undo", async context =>
                await context.Response.WriteAsJsonAsync(await session!.UndoLayoutAsync()));
            app.MapPost("/api/layout/redo", async context =>
                await context.Response.WriteAsJsonAsync(await session!.RedoLayoutAsync()));
            app.MapPost("/api/pictures", async context =>
            {
                var query = context.Request.Query;
                var bytes = await ReadPictureAsync(context);
                await context.Response.WriteAsJsonAsync(await session!.AddPictureAsync(
                    query["name"].ToString(), bytes, Coordinate(query["x"].ToString()),
                    Coordinate(query["y"].ToString()), query["active"].ToString() != "false"));
            });
            app.MapPost("/api/stop", async context =>
            {
                await session!.StopAsync();
                await context.Response.WriteAsJsonAsync(new { ok = true });
            });
            app.MapPost("/api/reset", async context =>
            {
                await session!.ResetAsync();
                await context.Response.WriteAsJsonAsync(new { ok = true });
            });
            app.MapPost("/api/restart", async context =>
            {
                var request = await ReadPreparedRunAsync(context);
                var state = await session!.RestartAsync(request?.PreparationId, request?.WaitForScreen ?? false);
                await context.Response.WriteAsJsonAsync(new { ok = true, state.RunId, state.PreparationId });
            });
            app.MapPost("/api/physics/step", async (HttpContext context) =>
            {
                var request = await context.Request.ReadFromJsonAsync<PhysicsStepRequest>(StateMessage.JsonOptions);
                if (request == null) throw new BlackPyException(400, "물리 상태가 필요합니다.");
                var result = await session!.PhysicsStepAsync(request).WaitAsync(context.RequestAborted);
                await context.Response.WriteAsJsonAsync(result);
            });
            app.MapPost("/api/simulation/exchange", async (HttpContext context) =>
            {
                var request = await context.Request.ReadFromJsonAsync<SimulationExchangeRequest>(StateMessage.JsonOptions);
                if (request == null) throw new BlackPyException(400, "실행 명령이 필요합니다.");
                var result = await session!.ExchangeAsync(request).WaitAsync(context.RequestAborted);
                await context.Response.WriteAsJsonAsync(result);
            });
            app.MapPost("/api/frame", async (HttpContext context) =>
            {
                var request = await context.Request.ReadFromJsonAsync<SceneFrameRequest>(StateMessage.JsonOptions);
                if (request == null) throw new BlackPyException(400, "장면이 필요합니다.");
                await session!.FrameAsync(request).WaitAsync(context.RequestAborted);
                await context.Response.WriteAsJsonAsync(new { ok = true });
            });
            app.Map("/ws", context => ServeSocketAsync(context, session!, app.Lifetime.ApplicationStopping));

            await app.StartAsync();
            var addresses = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!;
            baseUrl = addresses.Addresses.Single().TrimEnd('/');
            await using var runtime = new RuntimeSession(
                options.Project, python, baseUrl, token, app.Lifetime.StopApplication,
                options.NoBrowser ? null : TimeSpan.FromSeconds(60));
            session = runtime;
            using var stopping = app.Lifetime.ApplicationStopping.Register(() => { _ = runtime.ShutdownAsync(); });
            var browserUrl = baseUrl + "/#token=" + token;
            Console.WriteLine("PLAYGROUND_URL=" + browserUrl);

            if (!options.NoBrowser)
            {
                try { Process.Start(new ProcessStartInfo(browserUrl) { UseShellExecute = true }); }
                catch (Exception exception)
                {
                    throw new InvalidOperationException("브라우저를 열지 못했습니다: " + exception.Message, exception);
                }
            }

            await app.WaitForShutdownAsync();
            return 0;
        }

        private static async Task<PreparedRunRequest?> ReadPreparedRunAsync(HttpContext context)
        {
            if (context.Request.ContentLength is > 0 || context.Request.Headers.TransferEncoding.Count > 0)
                return await context.Request.ReadFromJsonAsync<PreparedRunRequest>(StateMessage.JsonOptions);
            return null;
        }

        // Pixels arrive as the raw RGBA body; base64 in JSON cost more time than drawing the pictures.
        private static async Task<ColorAssetUpload> ReadColorAssetAsync(HttpContext context)
        {
            var limit = context.Features.Get<IHttpMaxRequestBodySizeFeature>();
            if (limit != null && !limit.IsReadOnly) limit.MaxRequestBodySize = ColorContactController.MaximumAssetBytes;
            var length = context.Request.ContentLength;
            if (length is not (>= 0 and <= ColorContactController.MaximumAssetBytes))
                throw new BlackPyException(400, "색 판정 그림의 픽셀 데이터가 올바르지 않습니다.");

            var query = context.Request.Query;
            var asset = new ColorAssetUpload
            {
                PreparationId = query["preparationId"].ToString(),
                Key = query["key"].ToString(),
                Width = Whole(query["width"].ToString()),
                Height = Whole(query["height"].ToString()),
                MinX = Real(query["minX"].ToString()),
                MinY = Real(query["minY"].ToString()),
                MaxX = Real(query["maxX"].ToString()),
                MaxY = Real(query["maxY"].ToString()),
                Rgba = new byte[length.Value],
            };
            await context.Request.Body.ReadExactlyAsync(asset.Rgba, context.RequestAborted);
            return asset;

            static int Whole(string text) =>
                int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value)
                    ? value : throw new BlackPyException(400, "색 판정 그림의 가로와 세로는 1~4096픽셀이어야 합니다.");
            static double Real(string text) =>
                double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var value)
                    ? value : throw new BlackPyException(400, "색 판정 그림의 영역이 올바르지 않습니다.");
        }

        private static async Task<DisplayPlacementRequest> ReadDisplayPlacementAsync(HttpContext context) =>
            await context.Request.ReadFromJsonAsync<DisplayPlacementRequest>(StateMessage.JsonOptions)
                ?? throw new BlackPyException(400, "점수판과 위치가 필요합니다.");

        private static async Task<byte[]> ReadPictureAsync(HttpContext context)
        {
            var limit = context.Features.Get<IHttpMaxRequestBodySizeFeature>();
            if (limit != null && !limit.IsReadOnly) limit.MaxRequestBodySize = ProjectLoader.MaxImageBytes;
            if (context.Request.ContentLength is not (> 0 and <= ProjectLoader.MaxImageBytes))
                throw new BlackPyException(400, "이미지는 5MB 이하의 파일을 사용해 주세요.");

            var bytes = new byte[context.Request.ContentLength.Value];
            await context.Request.Body.ReadExactlyAsync(bytes, context.RequestAborted);
            return bytes;
        }

        private static double Coordinate(string text) =>
            text.Length == 0 ? 0
            : double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var value)
                ? value : throw new BlackPyException(400, "그림을 놓을 위치를 확인해 주세요.");

        private static bool ValidToken(string supplied, string expected)
        {
            var left = Encoding.UTF8.GetBytes(supplied);
            var right = Encoding.UTF8.GetBytes(expected);
            return CryptographicOperations.FixedTimeEquals(left, right);
        }

        private static async Task ServeSocketAsync(
            HttpContext context, RuntimeSession session, CancellationToken stopping)
        {
            if (!context.WebSockets.IsWebSocketRequest)
                throw new BlackPyException(400, "WebSocket 연결이 필요합니다.");

            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, stopping);
            var connection = await session.ConnectAsync();

            try
            {
                var sending = SendStatesAsync(socket, connection, cancellation.Token);
                var receiving = ReceiveSocketAsync(socket, cancellation.Token);
                await Task.WhenAny(sending, receiving);
                cancellation.Cancel();

                try { await Task.WhenAll(sending, receiving); }
                catch (OperationCanceledException) { }
                catch (WebSocketException) { }

                if (socket.State == WebSocketState.CloseReceived)
                    await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None);
            }
            finally
            {
                try { await session.DisconnectAsync(connection); }
                catch (BlackPyException) { }
            }
        }

        private static async Task SendStatesAsync(
            WebSocket socket, BrowserConnection connection, CancellationToken cancellation)
        {
            var lastOutputRevision = -1L;

            await foreach (var state in connection.Messages.Reader.ReadAllAsync(cancellation))
            {
                var includeOutput = lastOutputRevision != state.OutputRevision;
                var bytes = Encoding.UTF8.GetBytes(state.Serialize(includeOutput));
                await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, cancellation);
                lastOutputRevision = state.OutputRevision;
            }
        }

        private static async Task ReceiveSocketAsync(WebSocket socket, CancellationToken cancellation)
        {
            var buffer = new byte[1024];

            while (socket.State == WebSocketState.Open)
            {
                var message = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), cancellation);
                if (message.MessageType == WebSocketMessageType.Close) return;
            }
        }

        private class Options
        {
            public string Project { get; private set; } = Directory.GetCurrentDirectory();
            public int Port { get; private set; }
            public bool NoBrowser { get; private set; }

            public static Options Parse(string[] args)
            {
                var options = new Options();
                for (int i = 0; i < args.Length; i++)
                {
                    switch (args[i])
                    {
                        case "--project" when i + 1 < args.Length:
                            options.Project = Path.GetFullPath(args[++i]);
                            break;
                        case "--port" when i + 1 < args.Length:
                            if (!int.TryParse(args[++i], out var port) || port < 0 || port > 65535)
                                throw new ArgumentException("포트 번호는 0부터 65535까지입니다.");
                            options.Port = port;
                            break;
                        case "--no-browser":
                            options.NoBrowser = true;
                            break;
                        default:
                            throw new ArgumentException("알 수 없는 실행 옵션: " + args[i]);
                    }
                }

                if (!Directory.Exists(options.Project)) throw new ArgumentException("실습 폴더를 찾을 수 없습니다.");
                return options;
            }
        }
    }
}
