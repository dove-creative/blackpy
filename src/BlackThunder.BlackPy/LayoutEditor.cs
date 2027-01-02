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
            // Scoreboards and placed copies keep their whole list, with its order and unknown settings.
            public string? List { get; set; }
            public JsonNode? ListBefore { get; set; }
            public JsonNode? ListAfter { get; set; }
        }

        // A character registered in project.json keeps its list position; the others belong to their picture name.
        private record Target(string Name, int RegisteredIndex);

        // Internal
        private const int MaximumEdits = 200;
        private const string Displays = "displays";
        private const string Copies = "copies";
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
            if (FindCopy(ProjectLoader.ReadDefinition(_directory), request) != null)
            {
                if (!request.Active)
                    throw new BlackPyException(409, "더 놓은 캐릭터는 재료 칸에 넣을 수 없어요. 지우려면 고른 뒤 Delete를 눌러요.");

                return EditList(Copies, (root, project) =>
                {
                    var copy = root[Copies]![FindCopy(project, request)!.Value]!;
                    copy["x"] = request.X;
                    copy["y"] = request.Y;
                });
            }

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

        /// <summary>Places one more object that shares the name, picture, and script of a character.</summary>
        public ProjectDefinition AddCopy(ActorPlacementRequest request) => EditList(Copies, (root, project) =>
        {
            if (!project.Actors.Any(actor => actor.Name == request.Name))
                throw new BlackPyException(409, "캐릭터 목록이 바뀌었습니다. 새로고침한 뒤 다시 해 주세요.");
            if (project.Actors.Length >= StageLimits.MaximumActors)
                throw new BlackPyException(409,
                    $"캐릭터는 모두 {StageLimits.MaximumActors}개까지 놓을 수 있어요. 안 쓰는 것을 지운 뒤 다시 해 주세요.");

            if (root[Copies] is not JsonArray copies) root[Copies] = copies = new JsonArray();
            copies.Add(new JsonObject { ["name"] = request.Name, ["x"] = request.X, ["y"] = request.Y });
        });

        /// <summary>
        /// Takes one object off the stage. While copies remain, one of them takes the place of a removed original.
        /// The picture of the last object is set aside and its script stays.
        /// </summary>
        public ProjectDefinition Remove(ActorPlacementRequest request)
        {
            var project = ProjectLoader.ReadDefinition(_directory);
            if (FindCopy(project, request) != null)
                return EditList(Copies, (root, current) => RemoveCopy(root, FindCopy(current, request)!.Value));

            var heir = Array.Find(project.Actors, actor => actor.Name == request.Name && actor.Copy != null);
            if (heir != null && Array.FindIndex(project.Actors, actor => actor.Name == request.Name) == request.Index)
            {
                var inheritance = new Edit { List = Copies };
                project = SavePlacement(inheritance, new ActorPlacementRequest
                {
                    Index = request.Index, Name = request.Name, X = heir.X, Y = heir.Y, Active = true,
                }, root => RemoveCopy(root, heir.Copy!.Value));
                Remember(inheritance);
                return project;
            }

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
        public ProjectDefinition AddDisplay(DisplayPlacementRequest request) => EditList(Displays, (root, project) =>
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

        public ProjectDefinition PlaceDisplay(DisplayPlacementRequest request) => EditList(Displays, (root, project) =>
        {
            var display = root["displays"]![FindDisplay(project, request.Name)]!;
            display["x"] = request.X;
            display["y"] = request.Y;
        });

        public ProjectDefinition BindDisplay(DisplayBindingRequest request)
        {
            var variable = request.Variable?.Trim();
            ProjectLoader.ValidateVariable(variable);
            return EditList(Displays, (root, project) =>
                root["displays"]![FindDisplay(project, request.Name)]!["variable"] = variable);
        }

        public ProjectDefinition RemoveDisplay(DisplayPlacementRequest request) => EditList(Displays, (root, project) =>
            root["displays"]!.AsArray().RemoveAt(FindDisplay(project, request.Name)));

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

            var project = Apply(edit, forward, root =>
            {
                if (edit.Target != null && Text(Read(root, edit.Target)) != Text(forward ? edit.Before : edit.After)
                    || edit.List != null && Text(root[edit.List]) != Text(forward ? edit.ListBefore : edit.ListAfter))
                    throw Changed();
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

        private ProjectDefinition EditList(string list, Action<JsonNode, ProjectDefinition> change)
        {
            var edit = new Edit { List = list };
            var project = ProjectLoader.SaveDefinition(_directory, "배치 설정", (root, current) =>
            {
                edit.ListBefore = root[list]?.DeepClone();
                change(root, current);
                edit.ListAfter = root[list]?.DeepClone();
            });
            if (Text(edit.ListBefore) != Text(edit.ListAfter)) Remember(edit);
            return project;
        }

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
                if (edit.Target == null && edit.List == null) return ProjectLoader.ReadDefinition(_directory);

                return ProjectLoader.SaveDefinition(_directory, "배치 설정", (root, _) =>
                {
                    check(root);
                    if (edit.Target != null) Write(root, edit.Target, forward ? edit.After : edit.Before);
                    if (edit.List == null) return;
                    if ((forward ? edit.ListAfter : edit.ListBefore) is JsonNode list) root[edit.List] = list.DeepClone();
                    else root.AsObject().Remove(edit.List);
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
        private ProjectDefinition SavePlacement(
            Edit edit, ActorPlacementRequest request, Action<JsonNode>? changeList = null) =>
            ProjectLoader.SaveDefinition(_directory, "배치 설정", (root, project) =>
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
                if (changeList == null) return;

                edit.ListBefore = root[edit.List!]?.DeepClone();
                changeList(root);
                edit.ListAfter = root[edit.List!]?.DeepClone();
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

        // The place of a copy in the saved list, or null for the character itself.
        private static int? FindCopy(ProjectDefinition project, ActorPlacementRequest request)
        {
            RequireActor(project, request);
            return project.Actors[request.Index].Copy;
        }

        private static void RemoveCopy(JsonNode root, int copy)
        {
            var copies = root[Copies]!.AsArray();
            copies.RemoveAt(copy);
            if (copies.Count == 0) root.AsObject().Remove(Copies);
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
