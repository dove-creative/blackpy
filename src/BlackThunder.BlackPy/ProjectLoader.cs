using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Nodes;
using System.Text;
using System.Text.RegularExpressions;

namespace BlackThunder.BlackPy
{
    public class ProjectDefinition
    {
        public bool ShowLabels { get; set; } = true;
        public BackgroundDefinition Background { get; set; } = null!;
        public ActorDefinition[] Actors { get; set; } = Array.Empty<ActorDefinition>();
        public DisplayDefinition[] Displays { get; set; } = Array.Empty<DisplayDefinition>();
        // Where the characters made from the picture folder start. Resolved into Actors when loaded.
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public Dictionary<string, PicturePlacement>? Pictures { get; set; }
    }

    public class PicturePlacement
    {
        public double X { get; set; }
        public double Y { get; set; }
        public bool Active { get; set; } = true;
    }

    public class BackgroundDefinition
    {
        public string File { get; set; } = "";
        public string Kind { get; set; } = "plain";
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? Image { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public CostumeDefinition[]? Costumes { get; set; }
    }

    public class ActorDefinition
    {
        public string Name { get; set; } = "";
        public string Tag { get; set; } = "";
        public string File { get; set; } = "";
        public string Kind { get; set; } = "cat";
        public double X { get; set; }
        public double Y { get; set; }
        public double Heading { get; set; }
        public double Scale { get; set; } = 1;
        public double Speed { get; set; } = 1;
        public bool Visible { get; set; } = true;
        public bool Active { get; set; } = true;
        public string Physics { get; set; } = "충돌만";
        public bool Trigger { get; set; }
        public double Mass { get; set; } = 1;
        public double Gravity { get; set; } = 1;
        // The box at scale 1. The size of Kind applies when omitted.
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public double? Width { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public double? Height { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? Image { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public CostumeDefinition[]? Costumes { get; set; }
    }

    public class CostumeDefinition
    {
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? Kind { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? Image { get; set; }
    }

    public class DisplayDefinition
    {
        public string Name { get; set; } = "";
        public string Variable { get; set; } = "";
        public double X { get; set; }
        public double Y { get; set; }
        public double Scale { get; set; } = 1;
    }

    public class DisplayBindingRequest
    {
        public string Name { get; set; } = "";
        public string Variable { get; set; } = "";
    }

    public class ActorPlacementRequest
    {
        // Names may repeat, so the position in the actor list identifies the character.
        public int Index { get; set; }
        public string Name { get; set; } = "";
        public double X { get; set; }
        public double Y { get; set; }
        public bool Active { get; set; } = true;
    }

    public class ImageResource
    {
        public byte[] Bytes { get; }
        public string ContentType { get; }

        public ImageResource(byte[] bytes, string contentType)
        {
            Bytes = bytes;
            ContentType = contentType;
        }
    }

    public class ProjectSnapshot
    {
        public ProjectDefinition Project { get; }
        public SourceSnapshot[] Sources { get; }

        public ProjectSnapshot(ProjectDefinition project, SourceSnapshot[] sources)
        {
            Project = project;
            Sources = sources;
        }
    }

    public static class ProjectLoader
    {
        // Internal
        public const long MaxImageBytes = 5 * 1024 * 1024;
        private static readonly Dictionary<string, string> _imageTypes = new(StringComparer.OrdinalIgnoreCase)
        {
            [".png"] = "image/png", [".jpg"] = "image/jpeg", [".jpeg"] = "image/jpeg",
            [".gif"] = "image/gif", [".webp"] = "image/webp", [".svg"] = "image/svg+xml",
        };
        private static readonly HashSet<string> _keywords = new(StringComparer.Ordinal)
        {
            "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue",
            "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import",
            "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
        };


        // Content --------------------
        public static ProjectDefinition ReadDefinition(string directory)
        {
            var filename = DefinitionPath(directory);

            ProjectDefinition? project;

            try
            {
                // Read the definition once so every script uses the same configuration.
                var source = System.IO.File.ReadAllText(filename);
                project = JsonSerializer.Deserialize<ProjectDefinition>(source, StateMessage.JsonOptions);
            }
            catch (JsonException)
            {
                throw Invalid("project.json의 형식을 확인해 주세요.");
            }
            catch (IOException)
            {
                throw Invalid("project.json을 읽지 못했습니다. 파일을 확인해 주세요.");
            }
            catch (UnauthorizedAccessException)
            {
                throw Invalid("project.json을 읽을 권한이 없습니다.");
            }

            return Complete(directory, project);
        }

        /// <summary>Validates a definition and adds the characters of the picture folder.</summary>
        private static ProjectDefinition Complete(string directory, ProjectDefinition? project)
        {
            Validate(project);
            var added = PictureFolder.Apply(directory, project!);
            Validate(project);
            ValidateImages(directory, project!);
            PictureFolder.CreateScripts(directory, added);
            return project!;
        }

        public static ProjectDefinition BindDisplay(string directory, DisplayBindingRequest request)
        {
            var variable = request.Variable?.Trim();
            ValidateVariable(variable);

            return SaveDefinition(directory, "디스플레이 설정", (root, project) =>
            {
                var index = Array.FindIndex(project.Displays, display => display.Name == request.Name);
                if (index < 0) throw new BlackPyException(404, "디스플레이를 찾지 못했습니다.");
                root["displays"]![index]!["variable"] = variable;
            });
        }

        /// <summary>Saves where a character starts and whether it waits outside the stage.</summary>
        public static ProjectDefinition PlaceActor(string directory, ActorPlacementRequest request) =>
            SaveDefinition(directory, "캐릭터의 처음 위치 설정", (root, project) => Place(root, project, request));

        /// <summary>Adds a picture to the folder and places the character it makes.</summary>
        public static ProjectDefinition AddPicture(
            string directory, string file, byte[] bytes, double x, double y, bool active)
        {
            var saved = PictureFolder.Save(directory, ReadConfigured(directory), file, bytes);

            try
            {
                var project = ReadDefinition(directory);
                var name = PictureFolder.ActorName(saved);
                var index = Array.FindIndex(project.Actors, actor => actor.Name == name);
                // The background picture fills the stage and has no position.
                if (index < 0) return project;
                return PlaceActor(directory, new ActorPlacementRequest
                {
                    Index = index, Name = name, X = x, Y = y, Active = active,
                });
            }
            catch
            {
                // Only the file created above is withdrawn; a picture the project rejects must not block it.
                File.Delete(saved);
                throw;
            }
        }

        private static void Place(JsonNode root, ProjectDefinition project, ActorPlacementRequest request)
        {
            if (request.Index < 0 || request.Index >= project.Actors.Length
                || project.Actors[request.Index].Name != request.Name)
                throw new BlackPyException(409, "캐릭터 목록이 바뀌었습니다. 새로고침한 뒤 다시 옮겨 주세요.");

            var registered = root["actors"] as JsonArray;
            JsonNode target;

            if (request.Index < (registered?.Count ?? 0)) target = registered![request.Index]!;
            else
            {
                if (root["pictures"] is not JsonObject pictures) root["pictures"] = pictures = new JsonObject();
                if (pictures[request.Name] is not JsonObject placement) pictures[request.Name] = placement = new JsonObject();
                target = placement;
            }

            target["x"] = request.X;
            target["y"] = request.Y;
            target["active"] = request.Active;
        }

        private static ProjectDefinition ReadConfigured(string directory)
        {
            try
            {
                var source = File.ReadAllText(DefinitionPath(directory));
                var project = JsonSerializer.Deserialize<ProjectDefinition>(source, StateMessage.JsonOptions);
                Validate(project);
                return project!;
            }
            catch (JsonException) { throw Invalid("project.json의 형식을 확인해 주세요."); }
            catch (IOException) { throw Invalid("project.json을 읽지 못했습니다. 파일을 확인해 주세요."); }
            catch (UnauthorizedAccessException) { throw Invalid("project.json을 읽을 권한이 없습니다."); }
        }

        // Changes only the given values so settings this version does not know survive.
        private static ProjectDefinition SaveDefinition(
            string directory, string subject, Action<JsonNode, ProjectDefinition> change)
        {
            var filename = DefinitionPath(directory);
            var temporary = filename + "." + Guid.NewGuid().ToString("N") + ".tmp";

            try
            {
                var source = File.ReadAllText(filename);
                var root = JsonNode.Parse(source, new JsonNodeOptions { PropertyNameCaseInsensitive = true });
                var current = Complete(directory, root?.Deserialize<ProjectDefinition>(StateMessage.JsonOptions));
                change(root!, current);
                var project = Complete(directory, root.Deserialize<ProjectDefinition>(StateMessage.JsonOptions));
                File.WriteAllText(temporary, root!.ToJsonString(new JsonSerializerOptions
                {
                    WriteIndented = true,
                    Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
                }) + "\n", new UTF8Encoding(false));
                if (File.ReadAllText(filename) != source)
                    throw new BlackPyException(409, "프로젝트 설정이 바뀌었습니다. 다시 시도해 주세요.");
                File.Move(temporary, filename, true);
                return project;
            }
            catch (JsonException) { throw Invalid("project.json의 형식을 확인해 주세요."); }
            catch (IOException) { throw Invalid(subject + "을 저장하지 못했습니다. 파일을 확인해 주세요."); }
            catch (UnauthorizedAccessException) { throw Invalid(subject + "을 저장할 권한이 없습니다."); }
            finally
            {
                if (File.Exists(temporary)) File.Delete(temporary);
            }
        }

        /// <summary>Reads an image named by the project from the folder that holds project.json.</summary>
        public static ImageResource ReadImage(string directory, ProjectDefinition project, string image)
        {
            if (string.IsNullOrEmpty(image) || !new HashSet<string>(ImageNames(project)).Contains(image))
                throw new BlackPyException(404, "프로젝트 설정에 없는 이미지입니다.");

            var filename = CheckedImagePath(directory, Path.GetDirectoryName(DefinitionPath(directory))!, image);

            try
            {
                var bytes = System.IO.File.ReadAllBytes(filename);
                if (bytes.LongLength > MaxImageBytes) throw Invalid("이미지는 5MB 이하의 파일을 사용해 주세요: " + image);
                return new ImageResource(bytes, _imageTypes[Path.GetExtension(image)]);
            }
            catch (IOException)
            {
                throw Invalid("이미지 파일을 읽지 못했습니다: " + image);
            }
            catch (UnauthorizedAccessException)
            {
                throw Invalid("이미지 파일을 읽을 권한이 없습니다: " + image);
            }
        }

        private static string DefinitionPath(string directory)
        {
            var filename = Path.Combine(directory, "_blackpy", "project.json");
            if (!System.IO.File.Exists(filename)) filename = Path.Combine(directory, "project.json");
            if (!System.IO.File.Exists(filename))
                throw Invalid("project.json이 있는 새 실습 프로젝트를 열어 주세요. 이전 main.py 형식은 지원하지 않습니다.");
            return filename;
        }

        private static void ValidateImages(string directory, ProjectDefinition project)
        {
            var imageDirectory = Path.GetDirectoryName(DefinitionPath(directory))!;
            foreach (var image in ImageNames(project)) CheckedImagePath(directory, imageDirectory, image);
        }

        internal static IEnumerable<string> ImageNames(ProjectDefinition project)
        {
            if (project.Background.Image != null) yield return project.Background.Image;
            foreach (var costume in project.Background.Costumes ?? Array.Empty<CostumeDefinition>())
                if (costume.Image != null) yield return costume.Image;

            foreach (ActorDefinition actor in project.Actors)
            {
                if (actor.Image != null) yield return actor.Image;
                foreach (var costume in actor.Costumes ?? Array.Empty<CostumeDefinition>())
                    if (costume.Image != null) yield return costume.Image;
            }
        }

        // Images are plain file names beside project.json or in the picture folder, never paths that leave them.
        internal static bool IsImageName(string image) => image != null && IsPictureFile(
            image.StartsWith(PictureFolder.Prefix, StringComparison.Ordinal) ? image[PictureFolder.Prefix.Length..] : image);

        internal static bool IsPictureFile(string image) => !string.IsNullOrWhiteSpace(image) && image.Length <= 200
            && !image.StartsWith('.') && image.IndexOfAny(Path.GetInvalidFileNameChars()) < 0
            && !image.Contains('/') && !image.Contains('\\') && !Path.IsPathRooted(image)
            && _imageTypes.ContainsKey(Path.GetExtension(image));

        internal static string CheckedImagePath(string directory, string imageDirectory, string image)
        {
            if (!IsImageName(image))
                throw Invalid("이미지는 project.json과 같은 _blackpy 폴더에 둔 png·jpg·gif·webp·svg 파일 이름으로 지정해 주세요.");

            var inPictures = image.StartsWith(PictureFolder.Prefix, StringComparison.Ordinal);
            var folder = inPictures ? PictureFolder.Name : "_blackpy";
            var filename = inPictures ? PictureFolder.FilePath(directory, image) : Path.Combine(imageDirectory, image);
            var info = new FileInfo(filename);
            if (!info.Exists) throw Invalid($"이미지 파일을 찾지 못했습니다. {folder} 폴더를 확인해 주세요: {image}");
            if ((info.Attributes & FileAttributes.ReparsePoint) != 0)
                throw Invalid($"연결 파일 대신 {folder} 폴더에 저장한 이미지를 사용해 주세요: {image}");
            if (info.Length > MaxImageBytes) throw Invalid("이미지는 5MB 이하의 파일을 사용해 주세요: " + image);
            return filename;
        }

        public static ProjectSnapshot ReadSnapshot(string directory)
        {
            var project = ReadDefinition(directory);
            var sources = new SourceSnapshot[project.Actors.Length + 1];
            // Actors that share a file receive the same bytes even if the file changes while reading.
            var read = new Dictionary<string, SourceSnapshot>(StringComparer.OrdinalIgnoreCase);
            sources[0] = ReadSource(directory, project.Background.File, read);

            for (int i = 0; i < project.Actors.Length; i++)
                sources[i + 1] = ReadSource(directory, project.Actors[i].File, read);

            return new ProjectSnapshot(project, sources);
        }

        private static void Validate(ProjectDefinition? project)
        {
            if (project?.Background == null) throw Invalid("배경 파일과 모양을 설정해 주세요.");
            if (!SceneController.IsBackgroundKind(project.Background.Kind))
                throw Invalid("준비된 배경 모양을 사용해 주세요.");
            ValidateCostumes(project.Background.Costumes, project.Background.Kind, true);
            if (project.Actors == null || project.Actors.Length > StageLimits.MaximumActors)
                throw Invalid($"캐릭터 목록에는 최대 {StageLimits.MaximumActors}개까지 넣을 수 있습니다.");

            var names = new HashSet<string>(StringComparer.Ordinal) { "배경", "마우스" };
            ValidateFile(project.Background.File);

            foreach (ActorDefinition actor in project.Actors)
            {
                if (actor == null || string.IsNullOrWhiteSpace(actor.Name) || actor.Name.Length > 80)
                    throw Invalid("캐릭터 이름은 1자부터 80자까지 필요합니다.");
                if (actor.Name == "마우스") throw Invalid("마우스는 위치 조회에 사용하는 이름입니다.");
                if (IsWallName(actor.Name)) throw Invalid("벽 이름은 무대의 벽을 나타내는 데 사용합니다.");
                if (actor.Name == "배경") throw Invalid("배경은 캐릭터 이름으로 사용할 수 없습니다.");
                if (actor.Tag == null || actor.Tag.Length > 80 ||
                    (actor.Tag.Length > 0 && string.IsNullOrWhiteSpace(actor.Tag)))
                    throw Invalid("태그는 비워 두거나 1자부터 80자까지 사용해 주세요.");
                // Actors share names. Display names still occupy a separate, unique slot.
                names.Add(actor.Name);
                ValidateFile(actor.File);
                // Actors of one type may share a file, but the background keeps its own events.
                if (string.Equals(actor.File, project.Background.File, StringComparison.OrdinalIgnoreCase))
                    throw Invalid("배경 파일은 캐릭터와 함께 쓸 수 없습니다. 캐릭터에는 다른 Python 파일을 지정해 주세요.");
                if (!SceneController.IsActorKind(actor.Kind)) throw Invalid("준비된 캐릭터 모양을 사용해 주세요.");
                ValidateCostumes(actor.Costumes, actor.Kind, false);
                ValidateNumber(actor.X, -100000, 100000, "가로 위치");
                ValidateNumber(actor.Y, -100000, 100000, "세로 위치");
                ValidateNumber(actor.Heading, -1000000, 1000000, "방향");
                ValidateNumber(actor.Scale, 0.1, 5, "크기");
                if (actor.Width.HasValue != actor.Height.HasValue)
                    throw Invalid("캐릭터의 기본 가로와 세로는 함께 지정해 주세요.");
                ValidateNumber(actor.Width ?? 1, 1, 400, "기본 가로");
                ValidateNumber(actor.Height ?? 1, 1, 400, "기본 세로");
                ValidateNumber(actor.Mass, 0.001, 100000, "무게");
                ValidateNumber(actor.Gravity, 0, 100000, "중력");
                if (actor.Physics != "없음" && actor.Physics != "충돌만" && actor.Physics != "물리")
                    throw Invalid("물리는 없음, 충돌만, 물리 중 하나로 설정해 주세요.");
                if (!double.IsFinite(actor.Speed) || actor.Speed <= 0)
                    throw Invalid("속도 배율에는 0보다 큰 유한한 숫자를 넣어 주세요.");
            }

            if (project.Displays == null || project.Displays.Length > 64)
                throw Invalid("디스플레이는 최대 64개까지 넣을 수 있습니다.");

            foreach (var display in project.Displays)
            {
                ValidateDisplay(display);
                if (!names.Add(display.Name)) throw Invalid("배경, 캐릭터, 디스플레이 이름은 서로 달라야 합니다.");
            }
        }

        internal static void ValidateDisplay(DisplayDefinition display)
        {
            if (display == null || string.IsNullOrWhiteSpace(display.Name) || display.Name.Length > 80)
                throw Invalid("디스플레이 이름은 1자부터 80자까지 필요합니다.");
            if (display.Name == "마우스") throw Invalid("마우스는 위치 조회에 사용하는 이름입니다.");
            if (IsWallName(display.Name)) throw Invalid("벽 이름은 무대의 벽을 나타내는 데 사용합니다.");
            ValidateVariable(display.Variable);
            ValidateNumber(display.X, -100000, 100000, "가로 위치");
            ValidateNumber(display.Y, -100000, 100000, "세로 위치");
            ValidateNumber(display.Scale, 0.1, 5, "크기");
        }

        private static void ValidateVariable(string? variable)
        {
            if (variable == "") return;
            if (variable == null || variable.Length > 80 || _keywords.Contains(variable)
                || variable.StartsWith("__blackpy_", StringComparison.Ordinal)
                || !Regex.IsMatch(variable, @"\A[_\p{L}\p{Nl}][_\p{L}\p{Nl}\p{Nd}\p{Mn}\p{Mc}\p{Pc}]*\z"))
                throw Invalid("변수 이름만 입력해 주세요. 예: 점수, 동전_수 (비우면 연결을 해제합니다.)");
        }

        private static void ValidateCostumes(CostumeDefinition[]? costumes, string fallbackKind, bool background)
        {
            if (costumes == null) return;
            if (costumes.Length == 0 || costumes.Length > 64)
                throw Invalid("형태 목록에는 1~64개의 모양을 등록해 주세요.");

            foreach (var costume in costumes)
            {
                if (costume == null) throw Invalid("형태 목록에는 모양 설정을 넣어 주세요.");
                var kind = costume.Kind ?? fallbackKind;
                if (!(background ? SceneController.IsBackgroundKind(kind) : SceneController.IsActorKind(kind)))
                    throw Invalid("형태 목록에는 대상에 맞는 준비된 모양을 사용해 주세요.");
            }
        }

        private static void ValidateFile(string filename)
        {
            if (string.IsNullOrWhiteSpace(filename) || filename.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0
                || filename.Contains('/') || filename.Contains('\\') || Path.IsPathRooted(filename)
                || !string.Equals(Path.GetExtension(filename), ".py", StringComparison.OrdinalIgnoreCase)
                || filename.Length <= 3)
                throw Invalid("스크립트는 프로젝트 폴더 바로 아래의 .py 파일 이름으로 지정해 주세요.");
        }

        private static SourceSnapshot ReadSource(string directory, string file, Dictionary<string, SourceSnapshot> read)
        {
            if (read.TryGetValue(file, out var cached)) return cached;
            var source = ReadSource(directory, file);
            read.Add(file, source);
            return source;
        }

        private static SourceSnapshot ReadSource(string directory, string file)
        {
            var filename = Path.GetFullPath(Path.Combine(directory, file));

            try
            {
                if ((System.IO.File.GetAttributes(filename) & FileAttributes.ReparsePoint) != 0)
                    throw Invalid("연결 파일 대신 프로젝트 폴더에 저장한 Python 파일을 사용해 주세요: " + file);

                return new SourceSnapshot(System.IO.File.ReadAllBytes(filename), filename);
            }
            catch (IOException)
            {
                throw Invalid("Python 파일을 읽지 못했습니다: " + file);
            }
            catch (UnauthorizedAccessException)
            {
                throw Invalid("Python 파일을 읽을 권한이 없습니다: " + file);
            }
        }

        private static void ValidateNumber(double value, double minimum, double maximum, string label)
        {
            if (!double.IsFinite(value) || value < minimum || value > maximum)
                throw Invalid(label + "에 사용할 수 있는 범위의 숫자를 넣어 주세요.");
        }

        private static bool IsWallName(string name) => name == "왼쪽_벽" || name == "오른쪽_벽"
            || name == "위쪽_벽" || name == "아래쪽_벽";

        internal static bool IsReservedName(string name) => name == "배경" || name == "마우스" || IsWallName(name);

        private static BlackPyException Invalid(string message) => new(400, message);
    }
}
