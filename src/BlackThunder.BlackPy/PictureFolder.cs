using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

namespace BlackThunder.BlackPy
{
    /// <summary>Turns every picture beside the student scripts into a character of the same name.</summary>
    internal static class PictureFolder
    {
        // Front
        public const string Name = "그림";
        public const string Prefix = Name + "/";
        // Subfolders are never read as characters.
        public const string RemovedName = "지운 그림";

        // Internal
        private const string BackgroundName = "배경";
        private const double LongestSide = 64;
        private static readonly ConcurrentDictionary<string, (long Length, DateTime Written, ImageSize Size)> _sizes =
            new(StringComparer.OrdinalIgnoreCase);


        // Content --------------------
        // Reading
        public static string FilePath(string directory, string image) =>
            Path.Combine(directory, Name, image[Prefix.Length..]);

        public static string ActorName(string file) => Path.GetFileNameWithoutExtension(file).Normalize().Trim();

        /// <summary>Adds the folder's pictures to a validated definition. A missing folder changes nothing.</summary>
        /// <returns>The characters that exist only because of their picture.</returns>
        public static ActorDefinition[] Apply(string directory, ProjectDefinition project)
        {
            var placements = project.Pictures;
            project.Pictures = null;
            var added = new List<ActorDefinition>();

            foreach (var file in Files(directory))
            {
                var name = ActorName(file);
                var image = Prefix + file;

                if (name == BackgroundName)
                {
                    // A picture chosen in project.json stays in charge of the same object.
                    if (!HasPicture(project.Background)) project.Background.Image = image;
                    continue;
                }

                CheckName(name, file);
                var registered = project.Actors.Where(actor => actor.Name == name).ToArray();
                if (registered.Length > 0 && registered.All(HasPicture)) continue;
                var (width, height) = Box(directory, file);

                foreach (ActorDefinition actor in registered)
                {
                    if (HasPicture(actor)) continue;
                    actor.Image = image;
                    actor.Width ??= width;
                    actor.Height ??= height;
                }

                if (registered.Length > 0) continue;
                PicturePlacement? placement = null;
                placements?.TryGetValue(name, out placement);
                added.Add(new ActorDefinition
                {
                    Name = name, File = name + ".py", Kind = "ball", Image = image, Width = width, Height = height,
                    Trigger = true, X = placement?.X ?? 0, Y = placement?.Y ?? 0, Active = placement?.Active ?? true,
                });
            }

            if (added.Count > 0) project.Actors = project.Actors.Concat(added).ToArray();
            return added.ToArray();
        }

        public static void CreateScripts(string directory, IEnumerable<ActorDefinition> actors)
        {
            foreach (ActorDefinition actor in actors)
            {
                var filename = Path.Combine(directory, actor.File);
                if (File.Exists(filename)) continue;

                try { using var script = new FileStream(filename, FileMode.CreateNew); }
                catch (IOException) when (File.Exists(filename)) { }
                catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
                {
                    throw Invalid("캐릭터의 Python 파일을 만들지 못했습니다: " + actor.File);
                }
            }
        }

        public static bool HasPicture(ActorDefinition actor) => actor.Image != null || actor.Costumes != null;
        public static bool HasPicture(BackgroundDefinition background) =>
            background.Image != null || background.Costumes != null;

        private static string[] Files(string directory)
        {
            var folder = Path.Combine(directory, Name);
            if (!Directory.Exists(folder)) return Array.Empty<string>();

            string[] files;

            try
            {
                files = Directory.EnumerateFiles(folder).Select(path => Path.GetFileName(path)!)
                    .Where(ProjectLoader.IsPictureFile).OrderBy(file => file, StringComparer.Ordinal).ToArray();
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                throw Invalid("그림 폴더를 읽지 못했습니다. 폴더를 확인해 주세요.");
            }

            var names = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var file in files)
                if (!names.TryAdd(ActorName(file), file))
                    throw Invalid($"그림 폴더에 이름이 같은 그림이 있습니다. 하나의 이름을 바꿔 주세요: {names[ActorName(file)]}, {file}");

            return files;
        }

        private static (double Width, double Height) Box(string directory, string file)
        {
            var filename = ProjectLoader.CheckedImagePath(directory, directory, Prefix + file);

            try
            {
                var info = new FileInfo(filename);

                if (!_sizes.TryGetValue(filename, out var known)
                    || known.Length != info.Length || known.Written != info.LastWriteTimeUtc)
                {
                    var size = ImageSize.Read(File.ReadAllBytes(filename)) ?? throw Unreadable(file);
                    known = (info.Length, info.LastWriteTimeUtc, size);
                    _sizes[filename] = known;
                }

                var scale = LongestSide / Math.Max(known.Size.Width, known.Size.Height);
                return (Math.Max(1, known.Size.Width * scale), Math.Max(1, known.Size.Height * scale));
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                throw Invalid("이미지 파일을 읽지 못했습니다: " + Prefix + file);
            }
        }


        // Adding
        public static void CheckName(string name, string file)
        {
            if (name.Length is 0 or > 80) throw Invalid("그림 파일 이름은 1자부터 80자까지 사용해 주세요: " + file);
            if (ProjectLoader.IsReservedName(name))
                throw Invalid($"'{name}'은 BlackPy가 사용하는 이름입니다. 그림 파일 이름을 바꿔 주세요: {file}");
        }

        /// <summary>Saves a new picture and never replaces an existing one.</summary>
        /// <returns>The path of the saved file.</returns>
        public static string Save(string directory, ProjectDefinition project, string file, byte[] bytes)
        {
            if (!ProjectLoader.IsPictureFile(file))
                throw Invalid("png·jpg·gif·webp·svg 그림 파일을 넣어 주세요: " + file);
            if (bytes.LongLength > ProjectLoader.MaxImageBytes)
                throw Invalid("이미지는 5MB 이하의 파일을 사용해 주세요: " + file);

            var name = ActorName(file);
            file = name + Path.GetExtension(file);
            var taken = Files(directory).Any(existing =>
                string.Equals(ActorName(existing), name, StringComparison.OrdinalIgnoreCase));

            if (name == BackgroundName) taken |= HasPicture(project.Background);
            else
            {
                CheckName(name, file);
                taken |= project.Actors.Any(actor => actor.Name == name && HasPicture(actor));
            }

            if (taken)
                throw new BlackPyException(409, $"'{name}' 그림이 이미 있습니다. 파일 이름을 바꿔서 넣어 주세요.");
            if (ImageSize.Read(bytes) == null) throw Unreadable(file);

            var folder = Path.Combine(directory, Name);
            var filename = Path.Combine(folder, file);
            var temporary = Path.Combine(folder, "." + Guid.NewGuid().ToString("N") + ".tmp");

            try
            {
                Directory.CreateDirectory(folder);
                File.WriteAllBytes(temporary, bytes);
                File.Move(temporary, filename, false);
                return filename;
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                throw Invalid("그림 폴더에 저장하지 못했습니다: " + file);
            }
            finally
            {
                if (File.Exists(temporary)) File.Delete(temporary);
            }
        }


        // Setting aside
        public static string Digest(string filename)
        {
            try { return Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(filename))); }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                throw Changed(Path.GetFileName(filename));
            }
        }

        /// <summary>Moves a picture out of the characters without replacing one set aside earlier.</summary>
        /// <returns>The file name inside the folder of removed pictures.</returns>
        public static string SetAside(string directory, string file, string digest)
        {
            var source = Path.Combine(directory, Name, file);
            if (Digest(source) != digest) throw Changed(file);

            return Move(file, () =>
            {
                var folder = Path.Combine(directory, Name, RemovedName);
                Directory.CreateDirectory(folder);
                var removed = file;
                for (int number = 2; File.Exists(Path.Combine(folder, removed)); number++)
                    removed = $"{Path.GetFileNameWithoutExtension(file)} ({number}){Path.GetExtension(file)}";
                File.Move(source, Path.Combine(folder, removed), false);
                return removed;
            });
        }

        public static void Restore(string directory, string removed, string file, string digest)
        {
            var source = Path.Combine(directory, Name, RemovedName, removed);
            var destination = Path.Combine(directory, Name, file);
            if (File.Exists(destination) || Digest(source) != digest) throw Changed(file);
            Move(file, () => { File.Move(source, destination, false); return file; });
        }

        /// <summary>Returns a restored picture to the exact place it came from.</summary>
        public static void PutBack(string directory, string file, string removed) => Move(file, () =>
        {
            File.Move(Path.Combine(directory, Name, file), Path.Combine(directory, Name, RemovedName, removed), false);
            return removed;
        });

        private static string Move(string file, Func<string> move)
        {
            try { return move(); }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                throw Invalid("그림 파일을 옮기지 못했습니다. 다른 프로그램에서 열려 있는지 확인해 주세요: " + file);
            }
        }

        private static BlackPyException Changed(string file) =>
            new(409, $"그 사이 그림 폴더의 '{file}' 파일이 바뀌어서 할 수 없어요. 폴더를 확인해 주세요.");

        private static BlackPyException Unreadable(string file) =>
            Invalid("그림 파일을 읽지 못했습니다. 다른 그림으로 바꿔 주세요: " + file);

        private static BlackPyException Invalid(string message) => new(400, message);
    }
}
