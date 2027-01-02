using System;
using System.Collections.Generic;
using System.Linq;

namespace BlackThunder.BlackPy
{
    public class PreparedRunRequest
    {
        public string? PreparationId { get; set; }
        // Set by pages, which report the first drawn scene of a run. Other callers start at once.
        public bool WaitForScreen { get; set; }
    }

    public class ScreenShownRequest
    {
        public string RunId { get; set; } = "";
    }

    public class ColorAssetDescriptor
    {
        public string Key { get; set; } = "";
        public string Kind { get; set; } = "";
        public string? Name { get; set; }
        public string? Image { get; set; }
    }

    public class ColorPreparationManifest
    {
        public string PreparationId { get; set; } = "";
        public ProjectDefinition Project { get; set; } = null!;
        public ColorAssetDescriptor[] Assets { get; set; } = Array.Empty<ColorAssetDescriptor>();
    }

    /// <summary>Freezes source images and raster assets before a browser starts Python.</summary>
    internal sealed class ColorAssetPreparation
    {
        public string Id { get; } = Guid.NewGuid().ToString("N");
        public ProjectSnapshot Source { get; }
        public Dictionary<string, ImageResource> Images { get; }
        public ColorContactController Colors { get; } = new();
        public ColorAssetDescriptor[] Assets { get; }
        private readonly HashSet<string> _expected;

        public ColorAssetPreparation(string directory)
        {
            Source = ProjectLoader.ReadSnapshot(directory);
            Images = ReadImages(directory, Source.Project);
            var assets = new List<ColorAssetDescriptor>();
            foreach (var name in new[] { "plain", "city", "dance", "track", "court", "forest" })
                assets.Add(new ColorAssetDescriptor { Key = "background:" + name, Kind = "background", Name = name });
            foreach (var name in new[] { "car", "cat", "rabbit", "ball", "bat", "ghost", "star", "basket", "paddle", "rocket", "flag", "planet" })
                assets.Add(new ColorAssetDescriptor { Key = "sprite:" + name, Kind = "sprite", Name = name });
            foreach (var name in Images.Keys)
                assets.Add(new ColorAssetDescriptor { Key = "image:" + name, Kind = "image", Image = name });
            Assets = assets.ToArray();
            _expected = new HashSet<string>(Assets.Select(asset => asset.Key), StringComparer.Ordinal);
        }

        public ColorPreparationManifest Manifest() => new() { PreparationId = Id, Project = Source.Project, Assets = Assets };

        public void Upload(ColorAssetUpload asset)
        {
            if (!_expected.Contains(asset.Key)) throw new BlackPyException(400, "등록한 그림만 준비할 수 있습니다.");
            Colors.Register(asset);
        }

        public bool Reuse(ColorAssetReuse asset, ColorContactController? previous)
        {
            if (!_expected.Contains(asset.Key)) throw new BlackPyException(400, "등록한 그림만 준비할 수 있습니다.");
            return Colors.Reuse(asset, previous);
        }

        public void RequireReady()
        {
            if (_expected.Any(key => !Colors.Contains(key)))
                throw new BlackPyException(409, "그림 준비가 끝나지 않았습니다. 준비가 끝난 뒤 다시 시작해 주세요.");
        }

        public static Dictionary<string, ImageResource> ReadImages(string directory, ProjectDefinition project)
        {
            var images = new Dictionary<string, ImageResource>(StringComparer.Ordinal);
            long bytes = 0;
            foreach (var name in ProjectLoader.ImageNames(project).Distinct(StringComparer.Ordinal))
            {
                var image = ProjectLoader.ReadImage(directory, project, name);
                bytes += image.Bytes.Length;
                if (bytes > 256L * 1024 * 1024)
                    throw new BlackPyException(400, "한 실행에서 사용하는 그림 파일은 합계 256MB 이하여야 합니다.");
                images.Add(name, image);
            }
            return images;
        }
    }
}
