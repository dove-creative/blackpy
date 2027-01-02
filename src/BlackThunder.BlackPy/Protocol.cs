using System;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Channels;

namespace BlackThunder.BlackPy
{
    public static class StageLimits
    {
        // Originals and clones together. The Python runtime keeps the same number.
        public const int MaximumActors = 256;
        public const int MaximumDisplays = 64;
    }

    public class BlackPyException : Exception
    {
        public int StatusCode { get; }
        public BlackPyException(int statusCode, string message) : base(message) => StatusCode = statusCode;
    }

    public class OutputLine
    {
        public string Stream { get; }
        public string Text { get; }
        public OutputLine(string stream, string text) { Stream = stream; Text = text; }
    }

    public class SourceSnapshot
    {
        public string Source { get; }
        public string Filename { get; }

        public SourceSnapshot(byte[] source, string filename)
        {
            Source = Convert.ToBase64String(source);
            Filename = filename;
        }
    }

    public class StateMessage
    {
        public string Type { get; set; } = "snapshot";
        // Stays near the front so a busy page can judge the delay without parsing the scene.
        public long Sent { get; set; }
        public string Status { get; set; } = "ready";
        public string? RunId { get; set; }
        public string? PreparationId { get; set; }
        // Python is ready, but student code starts only after a page has drawn this run.
        public bool Waiting { get; set; }
        public SceneState Scene { get; set; } = new();
        public string? Error { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public OutputLine[]? Output { get; set; }
        [JsonIgnore]
        public long OutputRevision { get; set; }

        public string Serialize(bool includeOutput) => JsonSerializer.Serialize(new StateMessage
        {
            Type = includeOutput ? "snapshot" : "state",
            Sent = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            Status = Status,
            RunId = RunId,
            PreparationId = PreparationId,
            Waiting = Waiting,
            Scene = Scene,
            Error = Error,
            Output = includeOutput ? Output : null,
        }, JsonOptions);

        public static JsonSerializerOptions JsonOptions { get; } = new(JsonSerializerDefaults.Web);
    }

    public class BrowserConnection
    {
        public Guid Id { get; } = Guid.NewGuid();
        public Channel<StateMessage> Messages { get; } = Channel.CreateBounded<StateMessage>(
            new BoundedChannelOptions(1)
            {
                SingleReader = true,
                SingleWriter = true,
                FullMode = BoundedChannelFullMode.DropOldest,
            });
    }
}
