using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json.Nodes;
using BlackThunder.BlackPy;
using NUnit.Framework;

namespace BlackThunder.BlackPy.Tests
{
    [TestFixture]
    public class DisplayTests
    {
        [Test]
        public void BindingPersistsWithoutScriptsAndPreservesOtherConfiguration()
        {
            using var project = new ProjectTestDirectory();
            project.Definition.Displays = new[] { new DisplayDefinition { Name = "점수판", Y = 200 } };
            project.SaveDefinition();
            var support = Path.Combine(project.Path, "_blackpy");
            Directory.CreateDirectory(support);
            var filename = Path.Combine(support, "project.json");
            File.Move(Path.Combine(project.Path, "project.json"), filename);
            var root = JsonNode.Parse(File.ReadAllText(filename))!;
            root["teacherNote"] = "보존";
            File.WriteAllText(filename, root.ToJsonString());
            var sources = ProjectLoader.ReadSnapshot(project.Path).Sources;
            new LayoutEditor(project.Path).BindDisplay(new DisplayBindingRequest { Name = "점수판", Variable = " 동전_수 " });
            var saved = ProjectLoader.ReadSnapshot(project.Path);
            Assert.That(saved.Project.Displays[0].Variable, Is.EqualTo("동전_수"));
            Assert.That(saved.Project.Displays[0].Y, Is.EqualTo(200));
            Assert.That(saved.Sources.Length, Is.EqualTo(sources.Length));
            Assert.That(saved.Sources[1].Source, Is.EqualTo(sources[1].Source));
            Assert.That(JsonNode.Parse(File.ReadAllText(filename))!["teacherNote"]!.GetValue<string>(), Is.EqualTo("보존"));
            new LayoutEditor(project.Path).BindDisplay(new DisplayBindingRequest { Name = "점수판", Variable = "" });
            Assert.That(ProjectLoader.ReadDefinition(project.Path).Displays[0].Variable, Is.Empty);
        }

        [TestCase("점수 + 1")]
        [TestCase("1점수")]
        [TestCase("global")]
        [TestCase("__blackpy_globals__")]
        [TestCase("점수\n다른값")]
        [TestCase(null)]
        public void InvalidBindingDoesNotChangeTheFile(string? variable)
        {
            using var project = new ProjectTestDirectory();
            project.Definition.Displays = new[] { new DisplayDefinition { Name = "점수판" } };
            project.SaveDefinition();
            var filename = Path.Combine(project.Path, "project.json");
            var original = File.ReadAllBytes(filename);
            Assert.That(Assert.Throws<BlackPyException>(() => new LayoutEditor(project.Path).BindDisplay(new DisplayBindingRequest { Name = "점수판", Variable = variable! }))!.StatusCode, Is.EqualTo(400));
            Assert.That(File.ReadAllBytes(filename), Is.EqualTo(original));
        }

        [Test]
        public void ScoreboardEditsUndoWithTheirOrderAndUnknownSettings()
        {
            using var project = new ProjectTestDirectory();
            var filename = Path.Combine(project.Path, "project.json");
            var root = JsonNode.Parse(File.ReadAllText(filename))!;
            root["displays"] = JsonNode.Parse("[{\"name\":\"점수판\",\"variable\":\"점수\",\"x\":-290,\"scale\":1.5,"
                + "\"note\":\"보존\"},{\"name\":\"목숨\"}]");
            File.WriteAllText(filename, root.ToJsonString());
            string Displays() => JsonNode.Parse(File.ReadAllText(filename))!["displays"]!.ToJsonString();

            var layout = new LayoutEditor(project.Path);
            var states = new List<string> { Displays() };
            void Do(Func<ProjectDefinition> edit) { edit(); states.Add(Displays()); }
            Do(() => layout.AddDisplay(new DisplayPlacementRequest { X = 30, Y = 40 }));
            Do(() => layout.BindDisplay(new DisplayBindingRequest { Name = "점수판 2", Variable = "시간" }));
            Do(() => layout.PlaceDisplay(new DisplayPlacementRequest { Name = "점수판", X = 100, Y = 200 }));
            Do(() => layout.RemoveDisplay(new DisplayPlacementRequest { Name = "점수판" }));
            // Binding the same variable again is not a step.
            layout.BindDisplay(new DisplayBindingRequest { Name = "점수판 2", Variable = " 시간 " });

            var added = ProjectLoader.ReadDefinition(project.Path).Displays[^1];
            Assert.That((added.Name, added.Variable, added.X, added.Y), Is.EqualTo(("점수판 2", "시간", 30.0, 40.0)));
            Assert.That(states[3], Does.Contain("note").And.Contain("1.5"));
            for (int i = states.Count - 2; i >= 0; i--) { layout.Undo(); Assert.That(Displays(), Is.EqualTo(states[i])); }
            Assert.That(layout.Undo(), Is.Null);
            for (int i = 1; i < states.Count; i++) { layout.Redo(); Assert.That(Displays(), Is.EqualTo(states[i])); }

            File.WriteAllText(filename, File.ReadAllText(filename).Replace("시간", "점수"));
            var outside = File.ReadAllBytes(filename);
            Assert.That(Assert.Throws<BlackPyException>(() => layout.Undo())!.StatusCode, Is.EqualTo(409));
            Assert.That(File.ReadAllBytes(filename), Is.EqualTo(outside));
        }

        [Test]
        public void NewScoreboardsAvoidEveryUsedNameAndStopAtTheLimit()
        {
            using var project = new ProjectTestDirectory();
            var filename = Path.Combine(project.Path, "project.json");
            var root = JsonNode.Parse(File.ReadAllText(filename))!.AsObject();
            root.Remove("displays");
            root["actors"]![0]!["name"] = "점수판 2";
            File.WriteAllText(filename, root.ToJsonString());
            Directory.CreateDirectory(Path.Combine(project.Path, "그림"));
            File.WriteAllText(Path.Combine(project.Path, "그림", "점수판.svg"), "<svg viewBox=\"0 0 1 1\"/>");

            var layout = new LayoutEditor(project.Path);
            var request = new DisplayPlacementRequest();
            Assert.That(layout.AddDisplay(request).Displays.Single().Name, Is.EqualTo("점수판 3"));
            Assert.That(layout.Undo()!.Displays, Is.Empty);
            Assert.That(JsonNode.Parse(File.ReadAllText(filename))!.AsObject().ContainsKey("displays"), Is.False);

            for (int i = 0; i < StageLimits.MaximumDisplays; i++) layout.AddDisplay(request);
            Assert.That(Assert.Throws<BlackPyException>(() => layout.AddDisplay(request))!.Message,
                Does.Contain("64개까지"));
            Assert.That(Assert.Throws<BlackPyException>(() =>
                layout.RemoveDisplay(new DisplayPlacementRequest { Name = "없음" }))!.StatusCode, Is.EqualTo(404));
        }

        [Test]
        public void DisplayDefinitionsRejectDuplicateNamesAndInvalidScale()
        {
            using var project = new ProjectTestDirectory();
            var display = new DisplayDefinition { Name = "고양이" };
            project.Definition.Displays = new[] { display };
            project.SaveDefinition();
            Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path));
            display.Name = "점수판";
            display.Scale = 0;
            project.SaveDefinition();
            Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path));
        }

        [Test]
        public void DisplayFramesAreCopiedAndRetainedWhenInputOrRunEnds()
        {
            var scene = new SceneController();
            scene.BeginRun("run");
            var display = new DisplayState { Name = "점수판", Variable = "점수", Text = "3" };
            scene.Submit(new SceneFrameRequest
            {
                RunId = "run", Scene = new SceneState
                {
                    Displays = new[] { display }, TextInput = new TextInputPrompt { Id = 1 },
                },
            });
            display.Text = "999";
            scene.EndRun();
            Assert.That(scene.State.Displays[0].Text, Is.EqualTo("3"));
            scene.SetDisplays(new[] { new DisplayDefinition { Name = "점수판", Variable = "다른_점수" } });
            Assert.That(scene.State.Displays[0].Text, Is.EqualTo("—"));
            scene.BeginRun("next");
            Assert.That(scene.State.Displays, Is.Empty);
        }

        [Test]
        public void DisplayTextLimitCountsUnicodeCharacters()
        {
            var scene = new SceneController();
            scene.BeginRun("run");
            var text = string.Concat(System.Linq.Enumerable.Repeat("⭐😀", 100));
            var display = new DisplayState { Name = "표시", Text = text };
            var request = new SceneFrameRequest { RunId = "run", Scene = new SceneState { Displays = new[] { display } } };
            scene.Submit(request);
            Assert.That(scene.State.Displays[0].Text, Is.EqualTo(text));
            display.Text += "가";
            Assert.Throws<BlackPyException>(() => scene.Submit(request));
        }
    }
}
