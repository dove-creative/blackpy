using System;
using System.Buffers;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;

namespace BlackThunder.BlackPy
{
    public class ColorAssetUpload
    {
        public string PreparationId { get; set; } = "";
        public string Key { get; set; } = "";
        public int Width { get; set; }
        public int Height { get; set; }
        public double MinX { get; set; } = -0.5;
        public double MinY { get; set; } = -0.5;
        public double MaxX { get; set; } = 0.5;
        public double MaxY { get; set; } = 0.5;
        public byte[] Rgba { get; set; } = Array.Empty<byte>();
    }

    /// <summary>Names a raster by its SHA-256 pixel digest so a later preparation can skip the upload.</summary>
    public class ColorAssetReuse
    {
        public string PreparationId { get; set; } = "";
        public string Key { get; set; } = "";
        public int Width { get; set; }
        public int Height { get; set; }
        public double MinX { get; set; } = -0.5;
        public double MinY { get; set; } = -0.5;
        public double MaxX { get; set; } = 0.5;
        public double MaxY { get; set; } = 0.5;
        public string Digest { get; set; } = "";
    }

    /// <summary>Samples prepared picture pixels on the simulation thread, independently of browser rendering.</summary>
    public sealed class ColorContactController
    {
        // Front
        public int AssetCount => _assets.Count;
        public long ByteCount { get; private set; }

        // Property
        public const int MaximumEdge = 4096;
        public const long MaximumAssetBytes = 64L * 1024 * 1024;
        public const long MaximumTotalBytes = 256L * 1024 * 1024;

        // Internal
        private const int StageWidth = 800;
        private const int StageHeight = 600;
        private readonly Dictionary<string, Raster> _assets = new(StringComparer.Ordinal);
        private readonly Dictionary<string, Raster> _identities = new(StringComparer.Ordinal);

        // Rasters are immutable after construction, so several preparations may share one instance.
        private sealed class Raster
        {
            public readonly int Width;
            public readonly int Height;
            public readonly double MinX;
            public readonly double MinY;
            public readonly double MaxX;
            public readonly double MaxY;
            public readonly byte[] Rgba;
            public readonly string Identity;

            public Raster(ColorAssetUpload source)
            {
                Width = source.Width;
                Height = source.Height;
                MinX = source.MinX;
                MinY = source.MinY;
                MaxX = source.MaxX;
                MaxY = source.MaxY;
                Rgba = (byte[])source.Rgba.Clone();
                Identity = ColorContactController.Identity(Convert.ToHexStringLower(SHA256.HashData(Rgba)),
                    Width, Height, MinX, MinY, MaxX, MaxY);
            }

            public Pixel Sample(double x, double y, double red, double green, double blue, double hue)
            {
                if (x < MinX || x >= MaxX || y < MinY || y >= MaxY) return default;

                var sampleX = Math.Clamp((x - MinX) / (MaxX - MinX) * Width - 0.5, 0, Width - 1);
                var sampleY = Math.Clamp((y - MinY) / (MaxY - MinY) * Height - 0.5, 0, Height - 1);
                var left = (int)sampleX;
                var top = (int)sampleY;
                var right = Math.Min(left + 1, Width - 1);
                var bottom = Math.Min(top + 1, Height - 1);
                var dx = sampleX - left;
                var dy = sampleY - top;
                return Pixel.Mix(Read(left, top).Effect(red, green, blue, hue),
                    Read(right, top).Effect(red, green, blue, hue),
                    Read(left, bottom).Effect(red, green, blue, hue),
                    Read(right, bottom).Effect(red, green, blue, hue), dx, dy);
            }

            private Pixel Read(int x, int y)
            {
                var index = (y * Width + x) * 4;
                var alpha = Rgba[index + 3] / 255.0;
                return new Pixel(Rgba[index] * alpha, Rgba[index + 1] * alpha, Rgba[index + 2] * alpha, alpha);
            }
        }

        private readonly struct Pixel
        {
            public readonly double R;
            public readonly double G;
            public readonly double B;
            public readonly double A;
            public bool HasAlpha => A >= 0.5 / 255;

            public Pixel(double red, double green, double blue, double alpha)
            {
                R = red;
                G = green;
                B = blue;
                A = alpha;
            }

            public Pixel Over(Pixel destination)
            {
                var remainder = 1 - A;
                return new Pixel(R + destination.R * remainder, G + destination.G * remainder,
                    B + destination.B * remainder, A + destination.A * remainder);
            }

            public int ToRgb() => (Channel(R / A) << 16) | (Channel(G / A) << 8) | Channel(B / A);

            public Pixel WithOpacity(double opacity) => new(R * opacity, G * opacity, B * opacity, A * opacity);

            public Pixel Effect(double red, double green, double blue, double angle)
            {
                if (A == 0 || (red == 1 && green == 1 && blue == 1 && angle == 0)) return this;
                var r = R / A * red;
                var g = G / A * green;
                var b = B / A * blue;
                var maximum = Math.Max(r, Math.Max(g, b));
                var minimum = Math.Min(r, Math.Min(g, b));
                var delta = maximum - minimum;
                if (delta == 0) return new Pixel(Channel(r) * A, Channel(g) * A, Channel(b) * A, A);
                var hue = maximum == r ? (g - b) / delta : maximum == g ? (b - r) / delta + 2 : (r - g) / delta + 4;
                hue = ((hue + angle / 60) % 6 + 6) % 6;
                var x = delta * (1 - Math.Abs(hue % 2 - 1));
                var channels = hue < 1 ? (delta, x, 0.0) : hue < 2 ? (x, delta, 0.0)
                    : hue < 3 ? (0.0, delta, x) : hue < 4 ? (0.0, x, delta)
                    : hue < 5 ? (x, 0.0, delta) : (delta, 0.0, x);
                return new Pixel(Channel(channels.Item1 + minimum) * A,
                    Channel(channels.Item2 + minimum) * A, Channel(channels.Item3 + minimum) * A, A);
            }

            public static Pixel Mix(Pixel a, Pixel b, Pixel c, Pixel d, double x, double y)
            {
                var wa = (1 - x) * (1 - y);
                var wb = x * (1 - y);
                var wc = (1 - x) * y;
                var wd = x * y;
                return new Pixel(a.R * wa + b.R * wb + c.R * wc + d.R * wd,
                    a.G * wa + b.G * wb + c.G * wc + d.G * wd,
                    a.B * wa + b.B * wb + c.B * wc + d.B * wd,
                    a.A * wa + b.A * wb + c.A * wc + d.A * wd);
            }

            private static int Channel(double value) => (int)Math.Clamp(Math.Floor(value + 0.5), 0, 255);
        }

        private readonly struct Bounds
        {
            public readonly int Left;
            public readonly int Top;
            public readonly int Right;
            public readonly int Bottom;
            public int Width => Math.Max(0, Right - Left);
            public int Height => Math.Max(0, Bottom - Top);

            public Bounds(int left, int top, int right, int bottom)
            {
                Left = left;
                Top = top;
                Right = right;
                Bottom = bottom;
            }

            public Bounds Intersect(Bounds other) => new(Math.Max(Left, other.Left), Math.Max(Top, other.Top),
                Math.Min(Right, other.Right), Math.Min(Bottom, other.Bottom));
        }

        private sealed class Layer
        {
            public readonly Bounds Bounds;
            private readonly Raster _raster;
            private readonly double _x;
            private readonly double _y;
            private readonly double _width;
            private readonly double _height;
            private readonly double _cosine;
            private readonly double _sine;
            private readonly double _red;
            private readonly double _green;
            private readonly double _blue;
            private readonly double _hue;
            private readonly double _opacity;

            public Layer(Raster raster, double x, double y, double width, double height, double heading,
                bool horizontal = false, bool vertical = false, string tint = "#FFFFFF", double hue = 0,
                double opacity = 1)
            {
                if (!double.IsFinite(x) || !double.IsFinite(y) || !double.IsFinite(width)
                    || !double.IsFinite(height) || !double.IsFinite(heading) || width <= 0 || height <= 0)
                    throw Invalid("색을 확인할 그림의 위치와 크기를 확인해 주세요.");

                _raster = raster;
                _red = Convert.ToInt32(tint.Substring(1, 2), 16) / 255.0;
                _green = Convert.ToInt32(tint.Substring(3, 2), 16) / 255.0;
                _blue = Convert.ToInt32(tint.Substring(5, 2), 16) / 255.0;
                _hue = hue;
                _opacity = opacity;
                _x = x;
                _y = y;
                _width = horizontal ? -width : width;
                _height = vertical ? -height : height;
                var angle = heading * Math.PI / 180;
                _cosine = Math.Cos(angle);
                _sine = Math.Sin(angle);
                var left = double.PositiveInfinity;
                var top = double.PositiveInfinity;
                var right = double.NegativeInfinity;
                var bottom = double.NegativeInfinity;

                foreach (var localX in new[] { raster.MinX, raster.MaxX })
                foreach (var localY in new[] { raster.MinY, raster.MaxY })
                {
                    var transformedX = x + _cosine * localX * _width + _sine * localY * _height;
                    var transformedY = y - _sine * localX * _width + _cosine * localY * _height;
                    left = Math.Min(left, transformedX);
                    top = Math.Min(top, transformedY);
                    right = Math.Max(right, transformedX);
                    bottom = Math.Max(bottom, transformedY);
                }

                Bounds = new Bounds((int)Math.Clamp(Math.Floor(left), 0, StageWidth),
                    (int)Math.Clamp(Math.Floor(top), 0, StageHeight),
                    (int)Math.Clamp(Math.Ceiling(right), 0, StageWidth),
                    (int)Math.Clamp(Math.Ceiling(bottom), 0, StageHeight));
            }

            public Pixel Sample(int x, int y)
            {
                var dx = x + 0.5 - _x;
                var dy = y + 0.5 - _y;
                return _raster.Sample((_cosine * dx - _sine * dy) / _width,
                    (_sine * dx + _cosine * dy) / _height, _red, _green, _blue, _hue).WithOpacity(_opacity);
            }
        }


        // Content --------------------
        // Asset preparation
        public bool Contains(string key) => key != null && _assets.ContainsKey(key);

        public void Register(ColorAssetUpload upload)
        {
            if (upload == null) throw Invalid("색 판정 그림의 이름을 확인해 주세요.");
            var length = Validate(upload.Key, upload.Width, upload.Height);
            if (upload.Rgba == null || upload.Rgba.LongLength != length)
                throw Invalid("색 판정 그림의 픽셀 데이터가 올바르지 않습니다.");
            ValidateBounds(upload.MinX, upload.MinY, upload.MaxX, upload.MaxY);
            Add(upload.Key, new Raster(upload));
        }

        /// <summary>Registers a raster of this or the previous preparation that has the same pixels.</summary>
        /// <returns>False when neither holds the pixels, so the browser has to upload them.</returns>
        public bool Reuse(ColorAssetReuse request, ColorContactController? previous)
        {
            if (request == null) throw Invalid("색 판정 그림의 이름을 확인해 주세요.");
            Validate(request.Key, request.Width, request.Height);
            ValidateBounds(request.MinX, request.MinY, request.MaxX, request.MaxY);
            var digest = request.Digest ?? "";
            if (digest.Length != 64 || !digest.All(Uri.IsHexDigit))
                throw Invalid("색 판정 그림의 확인 값이 올바르지 않습니다.");

            var identity = Identity(digest.ToLowerInvariant(), request.Width, request.Height,
                request.MinX, request.MinY, request.MaxX, request.MaxY);
            if (!_identities.TryGetValue(identity, out var raster))
            {
                if (previous == null || !previous._identities.TryGetValue(identity, out raster)) return false;
            }

            Add(request.Key, raster);
            return true;
        }

        private void Add(string key, Raster raster)
        {
            if (_assets.TryGetValue(key, out var existing))
            {
                if (existing.Identity != raster.Identity)
                    throw new BlackPyException(409, "이미 준비한 색 판정 그림과 다른 데이터입니다.");
                return;
            }

            if (ByteCount + raster.Rgba.LongLength > MaximumTotalBytes)
                throw Invalid("색 판정 그림은 한 실행에서 합계 256MB까지 준비할 수 있습니다.");

            _assets.Add(key, raster);
            _identities.TryAdd(raster.Identity, raster);
            ByteCount += raster.Rgba.LongLength;
        }

        private static long Validate(string? key, int width, int height)
        {
            if (string.IsNullOrWhiteSpace(key) || key.Length > 240)
                throw Invalid("색 판정 그림의 이름을 확인해 주세요.");
            if (width < 1 || height < 1 || width > MaximumEdge || height > MaximumEdge)
                throw Invalid("색 판정 그림의 가로와 세로는 1~4096픽셀이어야 합니다.");

            var length = (long)width * height * 4;
            if (length > MaximumAssetBytes) throw Invalid("색 판정 그림의 픽셀 데이터가 올바르지 않습니다.");
            return length;
        }

        private static void ValidateBounds(double minX, double minY, double maxX, double maxY)
        {
            if (!Coordinate(minX) || !Coordinate(minY) || !Coordinate(maxX) || !Coordinate(maxY)
                || minX >= maxX || minY >= maxY)
                throw Invalid("색 판정 그림의 영역이 올바르지 않습니다.");
        }

        private static string Identity(
            string digest, int width, int height, double minX, double minY, double maxX, double maxY) =>
            FormattableString.Invariant($"{digest}|{width}|{height}|{minX:R}|{minY:R}|{maxX:R}|{maxY:R}");

        // Current scene queries
        public string[] Query(SceneState scene, string actorId)
        {
            if (scene == null) throw Invalid("색을 확인할 장면이 없습니다.");
            var subject = scene.Sprites.FirstOrDefault(sprite => sprite.Id == actorId);
            if (subject == null || !subject.Active || !subject.Visible) return Array.Empty<string>();

            var ownLayer = Sprite(subject);
            var bounds = ownLayer.Bounds;
            var area = bounds.Width * bounds.Height;
            if (area == 0) return Array.Empty<string>();

            var mask = ArrayPool<bool>.Shared.Rent(area);
            var composite = ArrayPool<Pixel>.Shared.Rent(area);
            try
            {
                Array.Clear(composite, 0, area);
                var hasPixels = false;

                for (var y = bounds.Top; y < bounds.Bottom; y++)
                for (var x = bounds.Left; x < bounds.Right; x++)
                {
                    var index = (y - bounds.Top) * bounds.Width + x - bounds.Left;
                    mask[index] = ownLayer.Sample(x, y).HasAlpha;
                    hasPixels |= mask[index];
                }

                if (!hasPixels) return Array.Empty<string>();

                var backgroundKey = scene.BackgroundImage == null ? "background:" + scene.Background
                    : "image:" + scene.BackgroundImage;
                Composite(new Layer(Asset(backgroundKey), StageWidth / 2.0, StageHeight / 2.0,
                    StageWidth, StageHeight, 0), bounds, mask, composite);

                foreach (var stamp in scene.Stamps)
                    if (stamp.Active && stamp.Visible) Composite(Sprite(stamp), bounds, mask, composite);

                foreach (var sprite in scene.Sprites)
                    if (sprite.Id != actorId && sprite.Active && sprite.Visible)
                        Composite(Sprite(sprite), bounds, mask, composite);

                var colors = new HashSet<int>();
                for (var i = 0; i < area; i++)
                    if (mask[i] && composite[i].HasAlpha) colors.Add(composite[i].ToRgb());

                var sorted = colors.ToArray();
                Array.Sort(sorted);
                return sorted.Select(color => "#" + color.ToString("X6", CultureInfo.InvariantCulture)).ToArray();
            }
            finally
            {
                ArrayPool<bool>.Shared.Return(mask);
                ArrayPool<Pixel>.Shared.Return(composite);
            }
        }

        private Layer Sprite(SpriteState sprite) => new(
            Asset(sprite.Image == null ? "sprite:" + sprite.Kind : "image:" + sprite.Image),
            StageWidth / 2.0 + sprite.X, StageHeight / 2.0 - sprite.Y,
            sprite.Width, sprite.Height, sprite.Heading + sprite.DrawingHeadingOffset,
            sprite.FlipHorizontal, sprite.FlipVertical, sprite.Tint, sprite.Hue, sprite.Opacity);

        private Raster Asset(string key)
        {
            if (_assets.TryGetValue(key, out var raster)) return raster;
            throw new BlackPyException(409, "색 판정 그림이 아직 준비되지 않았습니다. 다시 시작해 주세요: " + key);
        }

        private static void Composite(Layer layer, Bounds target, bool[] mask, Pixel[] pixels)
        {
            var overlap = layer.Bounds.Intersect(target);
            for (var y = overlap.Top; y < overlap.Bottom; y++)
            for (var x = overlap.Left; x < overlap.Right; x++)
            {
                var index = (y - target.Top) * target.Width + x - target.Left;
                if (!mask[index]) continue;

                var sample = layer.Sample(x, y);
                if (sample.A > 0) pixels[index] = sample.Over(pixels[index]);
            }
        }

        private static bool Coordinate(double value) => double.IsFinite(value) && value >= -4 && value <= 4;
        private static BlackPyException Invalid(string message) => new(400, message);
    }
}
