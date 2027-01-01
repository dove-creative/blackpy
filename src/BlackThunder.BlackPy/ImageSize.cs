using System;
using System.Buffers.Binary;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Xml;

namespace BlackThunder.BlackPy
{
    /// <summary>Reads the displayed width and height of a picture without decoding its pixels.</summary>
    public readonly struct ImageSize
    {
        // Front
        public double Width { get; }
        public double Height { get; }


        // Content
        public ImageSize(double width, double height)
        {
            Width = width;
            Height = height;
        }

        /// <summary>Recognizes the content itself because a renamed file still opens in a browser.</summary>
        public static ImageSize? Read(byte[] bytes)
        {
            try
            {
                var size = ReadPng(bytes) ?? ReadGif(bytes) ?? ReadWebp(bytes) ?? ReadJpeg(bytes) ?? ReadSvg(bytes);
                return size is { Width: > 0, Height: > 0 } ? size : null;
            }
            catch (Exception exception) when (exception is ArgumentException or IndexOutOfRangeException or XmlException)
            {
                return null;
            }
        }

        private static bool HasText(ReadOnlySpan<byte> bytes, int offset, string text)
        {
            if (offset + text.Length > bytes.Length) return false;
            for (int i = 0; i < text.Length; i++)
                if (bytes[offset + i] != text[i]) return false;
            return true;
        }

        private static ImageSize? ReadPng(byte[] bytes)
        {
            if (bytes.Length < 24 || bytes[0] != 0x89 || !HasText(bytes, 1, "PNG\r\n\u001a\n")) return null;
            return new ImageSize(BinaryPrimitives.ReadUInt32BigEndian(bytes.AsSpan(16)),
                BinaryPrimitives.ReadUInt32BigEndian(bytes.AsSpan(20)));
        }

        private static ImageSize? ReadGif(byte[] bytes)
        {
            if (bytes.Length < 10 || !HasText(bytes, 0, "GIF8")) return null;
            return new ImageSize(BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(6)),
                BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(8)));
        }

        private static ImageSize? ReadWebp(byte[] bytes)
        {
            if (bytes.Length < 30 || !HasText(bytes, 0, "RIFF")
                || !HasText(bytes, 8, "WEBP")) return null;

            if (HasText(bytes, 12, "VP8 "))
                return new ImageSize(BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(26)) & 0x3FFF,
                    BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(28)) & 0x3FFF);

            if (HasText(bytes, 12, "VP8L"))
            {
                var packed = BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(21));
                return new ImageSize((packed & 0x3FFF) + 1, (packed >> 14 & 0x3FFF) + 1);
            }

            if (!HasText(bytes, 12, "VP8X")) return null;
            return new ImageSize((bytes[24] | bytes[25] << 8 | bytes[26] << 16) + 1,
                (bytes[27] | bytes[28] << 8 | bytes[29] << 16) + 1);
        }

        private static ImageSize? ReadJpeg(byte[] bytes)
        {
            if (bytes.Length < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8) return null;

            var sideways = false;
            var position = 2;

            while (position + 4 <= bytes.Length)
            {
                if (bytes[position] != 0xFF) return null;
                var marker = bytes[position + 1];

                if (marker == 0xFF) { position++; continue; }
                if (marker == 0x01 || marker is >= 0xD0 and <= 0xD7) { position += 2; continue; }

                var length = BinaryPrimitives.ReadUInt16BigEndian(bytes.AsSpan(position + 2));
                if (marker == 0xE1) sideways |= IsSideways(bytes.AsSpan(position + 4, length - 2));

                // Every start-of-frame marker except the tables that share its range.
                if (marker is >= 0xC0 and <= 0xCF and not 0xC4 and not 0xC8 and not 0xCC)
                {
                    var height = BinaryPrimitives.ReadUInt16BigEndian(bytes.AsSpan(position + 5));
                    var width = BinaryPrimitives.ReadUInt16BigEndian(bytes.AsSpan(position + 7));
                    return sideways ? new ImageSize(height, width) : new ImageSize(width, height);
                }

                position += 2 + length;
            }

            return null;
        }

        // Browsers turn phone photos by their Exif orientation, which swaps the two sides.
        private static bool IsSideways(ReadOnlySpan<byte> segment)
        {
            if (segment.Length < 14 || !HasText(segment, 0, "Exif\0\0")) return false;
            var tiff = segment[6..];
            var little = tiff[0] == (byte)'I';
            var directory = (long)Long(tiff, 4, little);
            if (directory + 2 > tiff.Length) return false;
            var count = Short(tiff, (int)directory, little);

            for (int i = 0; i < count; i++)
            {
                var entry = directory + 2 + i * 12L;
                if (entry + 12 > tiff.Length) return false;
                if (Short(tiff, (int)entry, little) == 0x0112)
                    return Short(tiff, (int)entry + 8, little) is >= 5 and <= 8;
            }

            return false;

            static ushort Short(ReadOnlySpan<byte> source, int offset, bool little) => little
                ? BinaryPrimitives.ReadUInt16LittleEndian(source[offset..])
                : BinaryPrimitives.ReadUInt16BigEndian(source[offset..]);
            static uint Long(ReadOnlySpan<byte> source, int offset, bool little) => little
                ? BinaryPrimitives.ReadUInt32LittleEndian(source[offset..])
                : BinaryPrimitives.ReadUInt32BigEndian(source[offset..]);
        }

        private static ImageSize? ReadSvg(byte[] bytes)
        {
            using var reader = XmlReader.Create(new MemoryStream(bytes), new XmlReaderSettings
            {
                DtdProcessing = DtdProcessing.Ignore,
                XmlResolver = null,
            });
            if (reader.MoveToContent() != XmlNodeType.Element || reader.LocalName != "svg") return null;

            var width = Length(reader.GetAttribute("width"));
            var height = Length(reader.GetAttribute("height"));
            if (width is double fullWidth && height is double fullHeight) return new ImageSize(fullWidth, fullHeight);

            var box = (reader.GetAttribute("viewBox") ?? "")
                .Split(new[] { ' ', ',', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)
                .Select(Number).ToArray();
            if (box.Length == 4 && box[2] is double boxWidth && box[3] is double boxHeight)
                return new ImageSize(boxWidth, boxHeight);

            // The size a browser gives an SVG that names neither its size nor its view box.
            return new ImageSize(width ?? 300, height ?? 150);

            static double? Number(string text) =>
                double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var value)
                    && double.IsFinite(value) ? value : null;

            static double? Length(string? text)
            {
                if (text == null) return null;
                text = text.Trim();
                var units = new (string Name, double Pixels)[]
                {
                    ("px", 1), ("pt", 4.0 / 3), ("pc", 16), ("mm", 96 / 25.4), ("cm", 96 / 2.54), ("in", 96), ("em", 16),
                };

                foreach (var (name, pixels) in units)
                    if (text.EndsWith(name, StringComparison.OrdinalIgnoreCase)) return Number(text[..^2]) * pixels;

                return Number(text);
            }
        }
    }
}
