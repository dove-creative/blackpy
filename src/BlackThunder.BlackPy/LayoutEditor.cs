using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json.Nodes;

namespace BlackThunder.BlackPy
{
    /// <summary>Changes the layout before a run and remembers each change until the program ends.</summary>
    public class LayoutEditor
    {
        // One change holds both sides so undo and redo follow the same path.
        private class Edit
        {
            public Target? Target { get; set; }
            public JsonNode? Before { get; set; }
            public JsonNode? After { get; set; }
            public string? File { get; set; }
            public bool AddsPicture { get; set; }
            public string Digest { get; set; } = "";
            public string? Removed { get; set; }
            // A change of the scoreboards keeps the whole list, with its order and unknown settings.
            public bool ChangesDisplays { get; set; }
        }

        // A character registered in project.json keeps its list position; the others belong to their picture name.
        private record Target(string Name, int RegisteredIndex);

        // Internal
        private const int MaximumEdits = 200;
        private const string DisplayName = "점수판";
        private const double DisplayScale = 0.8;
        private static readonly string[] _placementKeys = { "x", "y", "active" };
        private readonly string _directory;
        private readonly List<Edit> _undo = new();
        private readonly List<Edit> _redo = new();


        // Content --------------------
        public LayoutEditor(string directory) => _directory = directory;

        // Editing
        /// <summary>Saves where a character starts and whether it waits outside the stage.</summary>
        public ProjectDefinition Place(ActorPlacementRequest request)
        {
            var edit = new Edit();
            var project = SavePlacement(edit, request);
            if (Text(edit.Before) != Text(edit.After)) Remember(edit);
            return project;
        }

        /// <summary>Adds a picture to the folder and places the character it makes.</summary>
        public ProjectDefinition AddPicture(string file, byte[] bytes, double x, double y, bool active)
        {
            var saved = PictureFolder.Save(_directory, ProjectLoader.ReadConfigured(_directory), file, bytes);

            try
            {
                var edit = new Edit
                {
                    File = Path.GetFileName(saved), AddsPicture = true, Digest = PictureFolder.Digest(saved),
                };
                var project = ProjectLoader.ReadDefinition(_directory);
                var name = PictureFolder.ActorName(saved);
                var index = Array.FindIndex(project.Actors, actor => actor.Name == name);

                // The background picture fills the stage and has no position.
                if (index >= 0)
                    project = SavePlacement(edit, new ActorPlacementRequest
                    {
                        Index = index, Name = name, X = x, Y = y, Active = active,
                    });

                Remember(edit);
                return project;
            }
            catch
            {
                // Only the file created above is withdrawn; a picture the project rejects must not block it.
                File.Delete(saved);
                throw;
            }
        }

        /// <summary>Takes a character off the project. Its picture is set aside and its script stays.</summary>
        public ProjectDefinition Remove(ActorPlacementRequest request)
        {
            var project = ProjectLoader.ReadDefinition(_directory);
            RequireActor(project, request);
            var configured = ProjectLoader.ReadConfigured(_directory);
            if (request.Index < configured.Actors.Length)
                throw new BlackPyException(409, $"'{request.Name}'은 선생님이 준비한 캐릭터라서 지울 수 없어요.");

            var file = project.Actors[request.Index].Image![PictureFolder.Prefix.Length..];
            var edit = new Edit
            {
                Target = new Target(request.Name, -1), File = file,
                Digest = PictureFolder.Digest(PictureFolder.FilePath(_directory, PictureFolder.Prefix + file)),
            };
            project = Apply(edit, forward: true, root => edit.Before = Read(root, edit.Target));
            Remember(edit);
            return project;
        }


        // Scoreboards
        /// <summary>Adds an unbound scoreboard behind the existing ones.</summary>
        public ProjectDefinition AddDisplay(DisplayPlacementRequest request) => EditDisplays((root, project) =>
        {
            if (project.Displays.Length >= StageLimits.MaximumDisplays)
                throw new BlackPyException(409,
                    $"점수판은 {StageLimits.MaximumDisplays}개까지 만들 수 있어요. 안 쓰는 점수판을 지운 뒤 다시 해 주세요.");

            var taken = project.Actors.Select(actor => actor.Name)
                .Concat(project.Displays.Select(display => display.Name)).ToHashSet(StringComparer.Ordinal);
            var name = DisplayName;
            for (int number = 2; taken.Contains(name); number++) name = $"{DisplayName} {number}";

            if (root["displays"] is not JsonArray displays) root["displays"] = displays = new JsonArray();
            displays.Add(new JsonObject
            {
                ["name"] = name, ["variable"] = "", ["x"] = request.X, ["y"] = request.Y, ["scale"] = DisplayScale,
            });
        });

        public ProjectDefinition PlaceDisplay(DisplayPlacementRequest request) => EditDisplays((root, project) =>
        {
            var display = root["displays"]![FindDisplay(project, request.Name)]!;
            display["x"] = request.X;
            display["y"] = request.Y;
        });

        public ProjectDefinition BindDisplay(DisplayBindingRequest request)
        {
            var variable = request.Variable?.Trim();
            ProjectLoader.ValidateVariable(variable);
            return EditDisplays((root, project) =>
                root["displays"]![FindDisplay(project, request.Name)]!["variable"] = variable);
        }

        public ProjectDefinition RemoveDisplay(DisplayPlacementRequest request) => EditDisplays((root, project) =>
            root["displays"]!.AsArray().RemoveAt(FindDisplay(project, request.Name)));

        private ProjectDefinition EditDisplays(Action<JsonNode, ProjectDefinition> change)
        {
            var edit = new Edit { ChangesDisplays = true };
            var project = ProjectLoader.SaveDefinition(_directory, "점수판 설정", (root, current) =>
            {
                edit.Before = root["displays"]?.DeepClone();
                change(root, current);
                edit.After = root["displays"]?.DeepClone();
            });
            if (Text(edit.Before) != Text(edit.After)) Remember(edit);
            return project;
        }

        private static int FindDisplay(ProjectDefinition project, string name)
        {
            var index = Array.FindIndex(project.Displays, display => display.Name == name);
            return index >= 0 ? index : throw new BlackPyException(404, "점수판을 찾지 못했습니다.");
        }


        // History
        /// <returns>The changed project, or null when there is nothing to undo.</returns>
        public ProjectDefinition? Undo() => Step(_undo, _redo, forward: false);

        /// <returns>The changed project, or null when there is nothing to redo.</returns>
        public ProjectDefinition? Redo() => Step(_redo, _undo, forward: true);

        private ProjectDefinition? Step(List<Edit> from, List<Edit> to, bool forward)
        {
            if (from.Count == 0) return null;
            var edit = from[^1];

            var project = edit.ChangesDisplays ? ApplyDisplays(edit, forward) : Apply(edit, forward, root =>
            {
                if (edit.Target == null) return;
                if (Text(Read(root, edit.Target)) != Text(forward ? edit.Before : edit.After)) throw Changed();
            });

            from.RemoveAt(from.Count - 1);
            to.Add(edit);
            return project;
        }

        private void Remember(Edit edit)
        {
            _redo.Clear();
            _undo.Add(edit);
            if (_undo.Count > MaximumEdits) _undo.RemoveAt(0);
        }

        private ProjectDefinition ApplyDisplays(Edit edit, bool forward) =>
            ProjectLoader.SaveDefinition(_directory, "점수판 설정", (root, _) =>
            {
                if (Text(root["displays"]) != Text(forward ? edit.Before : edit.After)) throw Changed();
                var displays = forward ? edit.After : edit.Before;
                if (displays != null) root["displays"] = displays.DeepClone();
                else root.AsObject().Remove("displays");
            });

        // The picture moves first so the saved definition is checked against the folder it describes.
        private ProjectDefinition Apply(Edit edit, bool forward, Action<JsonNode> check)
        {
            var moved = false;
            var removed = edit.Removed;

            if (edit.File != null)
            {
                if (forward == edit.AddsPicture)
                {
                    PictureFolder.Restore(_directory, edit.Removed!, edit.File, edit.Digest);
                    edit.Removed = null;
                }
                else edit.Removed = PictureFolder.SetAside(_directory, edit.File, edit.Digest);
                moved = true;
            }

            try
            {
                if (edit.Target == null) return ProjectLoader.ReadDefinition(_directory);

                return ProjectLoader.SaveDefinition(_directory, "캐릭터의 처음 위치 설정", (root, _) =>
                {
                    check(root);
                    Write(root, edit.Target, forward ? edit.After : edit.Before);
                });
            }
            catch when (moved)
            {
                if (edit.Removed != null) PictureFolder.Restore(_directory, edit.Removed, edit.File!, edit.Digest);
                else PictureFolder.PutBack(_directory, edit.File!, removed!);
                edit.Removed = removed;
                throw;
            }
        }


        // Placement values
        private ProjectDefinition SavePlacement(Edit edit, ActorPlacementRequest request) =>
            ProjectLoader.SaveDefinition(_directory, "캐릭터의 처음 위치 설정", (root, project) =>
            {
                RequireActor(project, request);
                var registered = (root["actors"] as JsonArray)?.Count ?? 0;
                edit.Target = new Target(request.Name, request.Index < registered ? request.Index : -1);
                edit.Before = Read(root, edit.Target);
                var placement = (edit.Before?.DeepClone() ?? new JsonObject()).AsObject();
                placement["x"] = request.X;
                placement["y"] = request.Y;
                placement["active"] = request.Active;
                Write(root, edit.Target, placement);
                edit.After = Read(root, edit.Target);
            });

        private static JsonNode? Read(JsonNode root, Target target)
        {
            if (target.RegisteredIndex < 0) return (root["pictures"] as JsonObject)?[target.Name]?.DeepClone();

            var actor = Registered(root, target);
            var placement = new JsonObject();
            foreach (var key in _placementKeys)
                if (actor[key] is JsonNode value) placement[key] = value.DeepClone();
            return placement;
        }

        private static void Write(JsonNode root, Target target, JsonNode? placement)
        {
            if (target.RegisteredIndex >= 0)
            {
                var actor = Registered(root, target);

                foreach (var key in _placementKeys)
                {
                    if (placement?[key] is JsonNode value) actor[key] = value.DeepClone();
                    else actor.Remove(key);
                }

                return;
            }

            var pictures = root["pictures"] as JsonObject;
            if (placement != null)
            {
                if (pictures == null) root["pictures"] = pictures = new JsonObject();
                pictures[target.Name] = placement.DeepClone();
            }
            else if (pictures != null)
            {
                pictures.Remove(target.Name);
                if (pictures.Count == 0) root.AsObject().Remove("pictures");
            }
        }

        private static JsonObject Registered(JsonNode root, Target target)
        {
            if (root["actors"] is JsonArray actors && target.RegisteredIndex < actors.Count
                && actors[target.RegisteredIndex] is JsonObject actor
                && actor["name"]?.ToString() == target.Name) return actor;
            throw Changed();
        }

        private static void RequireActor(ProjectDefinition project, ActorPlacementRequest request)
        {
            if (request.Index < 0 || request.Index >= project.Actors.Length
                || project.Actors[request.Index].Name != request.Name)
                throw new BlackPyException(409, "캐릭터 목록이 바뀌었습니다. 새로고침한 뒤 다시 해 주세요.");
        }

        private static string Text(JsonNode? node) => node?.ToJsonString() ?? "";

        private static BlackPyException Changed() =>
            new(409, "그 사이 프로젝트 설정이 바뀌어서 되돌리거나 다시 할 수 없어요.");
    }
}
