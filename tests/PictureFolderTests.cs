using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using BlackThunder.BlackPy;
using NUnit.Framework;

namespace BlackThunder.BlackPy.Tests
{
    [TestFixture]
    public class PictureFolderTests
    {
        [Test]
        public void EveryPictureBecomesACharacterWithItsOwnScriptAndBox()
        {
            using var project = new ProjectTestDirectory();
            AddPicture(project, "비행기.svg", 200, 100);
            AddPicture(project, "벌.svg", 30, 60);
            AddPicture(project, "배경.svg", 800, 600);
            File.WriteAllText(Path.Combine(project.Path, "벌.py"), "# 학생 코드\n");

            var snapshot = ProjectLoader.ReadSnapshot(project.Path);
            var actors = snapshot.Project.Actors;

            Assert.That(actors.Select(actor => actor.Name), Is.EqualTo(new[] { "고양이", "벌", "비행기" }));
            Assert.That((actors[1].Width, actors[1].Height), Is.EqualTo((32.0, 64.0)));
            Assert.That((actors[2].Width, actors[2].Height), Is.EqualTo((64.0, 32.0)));
            Assert.That((actors[2].Physics, actors[2].Trigger, actors[2].Active), Is.EqualTo(("충돌만", true, true)));
            Assert.That((actors[2].X, actors[2].Y, actors[2].Heading), Is.EqualTo((0.0, 0.0, 0.0)));
            Assert.That(snapshot.Project.Background.Image, Is.EqualTo("그림/배경.svg"));
            Assert.That(snapshot.Sources.Length, Is.EqualTo(4));
            Assert.That(File.ReadAllText(Path.Combine(project.Path, "벌.py")), Is.EqualTo("# 학생 코드\n"));
            Assert.That(new FileInfo(Path.Combine(project.Path, "비행기.py")).Length, Is.Zero);
            Assert.That(ProjectLoader.ReadImage(project.Path, snapshot.Project, "그림/벌.svg").ContentType,
                Is.EqualTo("image/svg+xml"));
        }

        [Test]
        public void OnlyTheFolderNamedPicturesIsReadAndOlderProjectsStayTheSame()
        {
            using var project = new ProjectTestDirectory();
            AddPicture(project, "별.svg", 10, 10, "그림 재료");
            var before = File.ReadAllBytes(Path.Combine(project.Path, "project.json"));
            var definition = ProjectLoader.ReadDefinition(project.Path);
            Assert.That(definition.Actors.Single().Name, Is.EqualTo("고양이"));
            Assert.That(definition.Actors[0].Width, Is.Null);
            Assert.That(definition.Actors[0].Trigger, Is.False);
            Assert.That(File.Exists(Path.Combine(project.Path, "별.py")), Is.False);
            Assert.That(Directory.Exists(Path.Combine(project.Path, "그림")), Is.False);
            Assert.That(File.ReadAllBytes(Path.Combine(project.Path, "project.json")), Is.EqualTo(before));
        }

        [Test]
        public void RegisteredCharactersTakeThePictureUnlessTheyAlreadyHaveOne()
        {
            using var project = new ProjectTestDirectory();
            File.WriteAllBytes(Path.Combine(project.Path, "로켓.svg"), Svg(10, 10));
            project.Definition.Actors = new[]
            {
                new ActorDefinition { Name = "고양이", File = "고양이.py", X = 70, Scale = 2 },
                new ActorDefinition { Name = "로켓", File = "고양이.py", Kind = "rocket", Image = "로켓.svg" },
            };
            project.SaveDefinition();
            AddPicture(project, "고양이.svg", 100, 50);
            AddPicture(project, "로켓.svg", 100, 50);
            var actors = ProjectLoader.ReadDefinition(project.Path).Actors;
            Assert.That(actors.Length, Is.EqualTo(2));
            Assert.That((actors[0].Image, actors[0].Width, actors[0].Scale, actors[0].X, actors[0].Trigger),
                Is.EqualTo(("그림/고양이.svg", (double?)64, 2.0, 70.0, false)));
            Assert.That((actors[1].Image, actors[1].Width), Is.EqualTo(("로켓.svg", (double?)null)));
        }

        [TestCase("마우스.svg", "사용하는 이름")]
        [TestCase("왼쪽_벽.svg", "사용하는 이름")]
        [TestCase("벌.png", "이름이 같은 그림")]
        public void UnusableNamesExplainWhichPictureToRename(string file, string message)
        {
            using var project = new ProjectTestDirectory();
            AddPicture(project, "벌.svg", 10, 10);
            AddPicture(project, file, 10, 10);
            var error = Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path))!;
            Assert.That(error.StatusCode, Is.EqualTo(400));
            Assert.That(error.Message, Does.Contain(message).And.Contain(file));
        }

        [Test]
        public void LargeAndBrokenPicturesAreExplained()
        {
            using var project = new ProjectTestDirectory();
            AddPicture(project, "벌.svg", 10, 10);
            var filename = Path.Combine(project.Path, "그림", "벌.svg");
            File.WriteAllBytes(filename, new byte[ProjectLoader.MaxImageBytes + 1]);
            Assert.That(Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path))!.Message,
                Does.Contain("5MB"));
            File.WriteAllText(filename, "그림이 아님");
            Assert.That(Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path))!.Message,
                Does.Contain("읽지 못했습니다"));
        }

        [Test]
        public void AddingAndMovingPicturesKeepsTheBackgroundAndScoreboard()
        {
            using var project = new ProjectTestDirectory();
            var support = Path.Combine(project.Path, "_blackpy");
            Directory.CreateDirectory(support);
            File.WriteAllBytes(Path.Combine(support, "space.jpg"), new byte[] { 0xFF, 0xD8, 0xFF });
            var filename = Path.Combine(support, "project.json");
            File.WriteAllText(filename, "{\"note\":\"보존\",\"background\":{\"file\":\"배경.py\",\"kind\":\"plain\","
                + "\"image\":\"space.jpg\"},\"actors\":[],\"displays\":[{\"name\":\"점수판\","
                + "\"variable\":\"점수\",\"x\":-290,\"y\":250,\"scale\":0.8}]}");
            Assert.That(ProjectLoader.ReadSnapshot(project.Path).Project.Actors, Is.Empty);

            new LayoutEditor(project.Path).AddPicture("비행기.svg", Svg(20, 10), -100, -50, true);
            var added = new LayoutEditor(project.Path).AddPicture("벌.svg", Svg(10, 10), 0, 0, false);
            Assert.That(added.Actors.Select(actor => (actor.Name, actor.X, actor.Y, actor.Active)),
                Is.EqualTo(new[] { ("벌", 0.0, 0.0, false), ("비행기", -100.0, -50.0, true) }));
            new LayoutEditor(project.Path).Place(new ActorPlacementRequest { Index = 0, Name = "벌", X = 120, Y = 80, Active = true });

            var saved = ProjectLoader.ReadDefinition(project.Path);
            Assert.That((saved.Actors[0].X, saved.Actors[0].Y, saved.Actors[0].Active), Is.EqualTo((120.0, 80.0, true)));
            Assert.That(saved.Actors[1].X, Is.EqualTo(-100));
            Assert.That(saved.Background.Image, Is.EqualTo("space.jpg"));
            Assert.That(saved.Displays.Single().Variable, Is.EqualTo("점수"));
            var root = JsonNode.Parse(File.ReadAllText(filename))!;
            Assert.That(root["note"]!.GetValue<string>(), Is.EqualTo("보존"));
            Assert.That(root["actors"]!.AsArray(), Is.Empty);
            Assert.That(root["displays"]![0]!["scale"]!.GetValue<double>(), Is.EqualTo(0.8));
        }

        [Test]
        public void MovingARegisteredCharacterPreservesItsOtherSettings()
        {
            using var project = new ProjectTestDirectory();
            project.Definition.Actors[0].Mass = 3;
            project.SaveDefinition();
            new LayoutEditor(project.Path).Place(new ActorPlacementRequest { Name = "고양이", X = 10, Y = 20, Active = false });
            var actor = ProjectLoader.ReadDefinition(project.Path).Actors.Single();
            Assert.That((actor.X, actor.Y, actor.Active, actor.Mass), Is.EqualTo((10.0, 20.0, false, 3.0)));
            var before = File.ReadAllBytes(Path.Combine(project.Path, "project.json"));
            Assert.That(Assert.Throws<BlackPyException>(() => new LayoutEditor(project.Path).Place(new ActorPlacementRequest { Index = 1, Name = "고양이" }))!.StatusCode, Is.EqualTo(409));
            Assert.Throws<BlackPyException>(() => new LayoutEditor(project.Path).Place(new ActorPlacementRequest { Name = "고양이", X = 100001 }));
            Assert.That(File.ReadAllBytes(Path.Combine(project.Path, "project.json")), Is.EqualTo(before));
        }

        [Test]
        public void RejectedPicturesNeverReplaceOrLeaveFiles()
        {
            using var project = new ProjectTestDirectory();
            new LayoutEditor(project.Path).AddPicture("벌.svg", Svg(10, 10), 0, 0, true);
            foreach (var (file, bytes, status) in new[]
            {
                ("벌.svg", Svg(20, 20), 409), ("벌.png", Svg(20, 20), 409), ("../밖.svg", Svg(1, 1), 400),
                ("메모.txt", Svg(1, 1), 400), ("마우스.svg", Svg(1, 1), 400), ("깨짐.png", new byte[40], 400),
            })
                Assert.That(Assert.Throws<BlackPyException>(() =>
                    new LayoutEditor(project.Path).AddPicture(file, bytes, 0, 0, true))!.StatusCode, Is.EqualTo(status), file);

            // A name the scoreboard already uses fails only after the picture was written.
            project.Definition.Displays = new[] { new DisplayDefinition { Name = "점수판" } };
            project.SaveDefinition();
            Assert.Throws<BlackPyException>(() =>
                new LayoutEditor(project.Path).AddPicture("점수판.svg", Svg(1, 1), 0, 0, true));
            Assert.That(Directory.GetFiles(Path.Combine(project.Path, "그림")).Select(Path.GetFileName),
                Is.EqualTo(new[] { "벌.svg" }));
            Assert.That(File.ReadAllBytes(Path.Combine(project.Path, "그림", "벌.svg")), Is.EqualTo(Svg(10, 10)));
        }

        [Test]
        public async Task ArrangingIsRefusedWhileRunning()
        {
            using var project = new ProjectTestDirectory();
            var python = ProjectTestDirectory.PassivePython(await PythonCommand.ResolveAsync());
            await using var session = new RuntimeSession(project.Path, python, "http://127.0.0.1:1", "test-token");
            await session.ConnectAsync();
            await session.RunAsync();
            var request = new ActorPlacementRequest { Name = "고양이", X = 30 };
            Assert.That(Assert.ThrowsAsync<BlackPyException>(() => session.PlaceActorAsync(request))!.StatusCode,
                Is.EqualTo(409));
            Assert.That(Assert.ThrowsAsync<BlackPyException>(() =>
                session.AddPictureAsync("벌.svg", Svg(1, 1), 0, 0, true))!.StatusCode, Is.EqualTo(409));
            Assert.That(Directory.Exists(Path.Combine(project.Path, "그림")), Is.False);
            Assert.ThrowsAsync<BlackPyException>(() => session.UndoLayoutAsync());
            Assert.ThrowsAsync<BlackPyException>(() => session.AddDisplayAsync(new DisplayPlacementRequest()));
            Assert.ThrowsAsync<BlackPyException>(() => session.RemoveActorAsync(request));
            await session.StopAsync();
            Assert.That((await session.PlaceActorAsync(request)).Actors[0].X, Is.EqualTo(30));
            Assert.That((await session.GetStateAsync()).Scene.Active, Is.False);
        }

        [TestCase("<svg xmlns='http://www.w3.org/2000/svg' width='2cm' height='1cm'/>", 2.0)]
        [TestCase("<?xml version='1.0'?><!DOCTYPE svg><svg width='100%' viewBox='0 0 30 10'/>", 3.0)]
        [TestCase("<svg/>", 2.0)]
        public void SvgSizesFollowTheBrowser(string source, double ratio)
        {
            var size = ImageSize.Read(Encoding.UTF8.GetBytes(source))!.Value;
            Assert.That(size.Width / size.Height, Is.EqualTo(ratio).Within(1e-9));
        }

        [Test]
        public void PictureHeadersGiveTheDisplayedSize()
        {
            var png = new byte[24];
            new byte[] { 0x89, 0x50, 0x4E, 0x47, 13, 10, 26, 10 }.CopyTo(png, 0);
            (png[19], png[23]) = (40, 30);
            Assert.That(Size(png), Is.EqualTo((40.0, 30.0)));

            Assert.That(Size(new byte[] { 71, 73, 70, 56, 57, 97, 40, 0, 30, 0 }), Is.EqualTo((40.0, 30.0)));

            var webp = new byte[30];
            Encoding.ASCII.GetBytes("RIFF    WEBPVP8X").CopyTo(webp, 0);
            (webp[24], webp[27]) = (39, 29);
            Assert.That(Size(webp), Is.EqualTo((40.0, 30.0)));

            var frame = new byte[] { 0xFF, 0xC2, 0, 8, 8, 0, 30, 0, 40, 3 };
            var start = new byte[] { 0xFF, 0xD8 };
            Assert.That(Size(start.Concat(frame).ToArray()), Is.EqualTo((40.0, 30.0)));

            // Phones store an upright photo sideways and mark it with an Exif orientation.
            var exif = new byte[]
            {
                0xFF, 0xE1, 0, 34, 69, 120, 105, 102, 0, 0, 77, 77, 0, 42, 0, 0, 0, 8,
                0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
            };
            Assert.That(Size(start.Concat(exif).Concat(frame).ToArray()), Is.EqualTo((30.0, 40.0)));
            Assert.That(ImageSize.Read(start.Concat(exif.Take(12)).ToArray()), Is.Null);

            static (double, double) Size(byte[] bytes)
            {
                var size = ImageSize.Read(bytes)!.Value;
                return (size.Width, size.Height);
            }
        }

        [Test]
        public void RemovedCharactersKeepTheirFilesAndComeBackWithUndo()
        {
            using var project = new ProjectTestDirectory();
            var layout = new LayoutEditor(project.Path);
            var picture = Path.Combine(project.Path, "그림", "벌.svg");
            var aside = Path.Combine(project.Path, "그림", "지운 그림");
            layout.AddPicture("벌.svg", Svg(10, 10), 30, 40, true);
            File.WriteAllText(Path.Combine(project.Path, "벌.py"), "# 학생 코드\n");
            Directory.CreateDirectory(aside);
            File.WriteAllText(Path.Combine(aside, "벌.svg"), "먼저 지운 그림");

            var bee = new ActorPlacementRequest { Index = 1, Name = "벌" };
            Assert.That(layout.Remove(bee).Actors.Select(actor => actor.Name), Is.EqualTo(new[] { "고양이" }));
            Assert.That(File.Exists(picture), Is.False);
            Assert.That(File.ReadAllText(Path.Combine(aside, "벌.svg")), Is.EqualTo("먼저 지운 그림"));
            Assert.That(File.ReadAllBytes(Path.Combine(aside, "벌 (2).svg")), Is.EqualTo(Svg(10, 10)));
            Assert.That(File.ReadAllText(Path.Combine(project.Path, "벌.py")), Is.EqualTo("# 학생 코드\n"));
            Assert.That(File.ReadAllText(Path.Combine(project.Path, "project.json")), Does.Not.Contain("pictures"));

            var restored = layout.Undo()!.Actors[1];
            Assert.That((restored.Name, restored.X, restored.Y), Is.EqualTo(("벌", 30.0, 40.0)));
            Assert.That(File.Exists(picture), Is.True);
            Assert.That(layout.Redo()!.Actors.Length, Is.EqualTo(1));
            Assert.That(layout.Redo(), Is.Null);

            // The same name joins the script that stayed behind.
            layout.AddPicture("벌.png", Svg(20, 10), 0, 0, true);
            Assert.That(File.ReadAllText(Path.Combine(project.Path, "벌.py")), Is.EqualTo("# 학생 코드\n"));
        }

        [Test]
        public void EveryKindOfEditUndoesAndRedoesInOrder()
        {
            using var project = new ProjectTestDirectory();
            var filename = Path.Combine(project.Path, "project.json");
            var root = JsonNode.Parse(File.ReadAllText(filename))!;
            root["note"] = "보존";
            root["actors"]![0]!.AsObject().Remove("active");
            File.WriteAllText(filename, root.ToJsonString());
            var layout = new LayoutEditor(project.Path);
            string State() => string.Join(";", ProjectLoader.ReadDefinition(project.Path).Actors
                .Select(actor => $"{actor.Name},{actor.X},{actor.Y},{actor.Active}"));

            var states = new[] { State() }.ToList();
            void Do(Func<ProjectDefinition> edit) { edit(); states.Add(State()); }
            Do(() => layout.AddPicture("벌.svg", Svg(10, 10), 10, 0, true));
            Do(() => layout.AddPicture("총알.svg", Svg(10, 10), 0, 0, false));
            Do(() => layout.Place(new ActorPlacementRequest { Name = "고양이", X = -50, Y = 5, Active = true }));
            Do(() => layout.Place(new ActorPlacementRequest { Index = 1, Name = "벌", X = 10, Y = 0, Active = false }));
            Do(() => layout.Remove(new ActorPlacementRequest { Index = 2, Name = "총알" }));
            // Dropping a character where it was is not a step.
            layout.Place(new ActorPlacementRequest { Name = "고양이", X = -50, Y = 5, Active = true });

            for (int round = 0; round < 2; round++)
            {
                for (int i = states.Count - 2; i >= 0; i--) { layout.Undo(); Assert.That(State(), Is.EqualTo(states[i])); }
                Assert.That(layout.Undo(), Is.Null);
                for (int i = 1; i < states.Count; i++) { layout.Redo(); Assert.That(State(), Is.EqualTo(states[i])); }
            }

            while (layout.Undo() != null) { }
            var saved = JsonNode.Parse(File.ReadAllText(filename))!;
            Assert.That(saved["note"]!.GetValue<string>(), Is.EqualTo("보존"));
            Assert.That(saved["actors"]![0]!.AsObject().ContainsKey("active"), Is.False);
            layout.Place(new ActorPlacementRequest { Name = "고양이", X = 1, Active = true });
            Assert.That(layout.Redo(), Is.Null);
        }

        [Test]
        public void PreparedCharactersAndOutsideChangesAreNotOverwritten()
        {
            using var project = new ProjectTestDirectory();
            var layout = new LayoutEditor(project.Path);
            Assert.That(Assert.Throws<BlackPyException>(() =>
                layout.Remove(new ActorPlacementRequest { Name = "고양이" }))!.Message, Does.Contain("지울 수 없어요"));
            layout.AddPicture("벌.svg", Svg(10, 10), 0, 0, true);
            layout.Remove(new ActorPlacementRequest { Index = 1, Name = "벌" });
            var picture = Path.Combine(project.Path, "그림", "벌.svg");

            File.WriteAllText(picture, "새 그림");
            Assert.That(Assert.Throws<BlackPyException>(() => layout.Undo())!.StatusCode, Is.EqualTo(409));
            Assert.That(File.ReadAllText(picture), Is.EqualTo("새 그림"));
            File.Delete(picture);

            // Another picture of the same name fails only after the move, which is then taken back.
            AddPicture(project, "벌.png", 10, 10);
            Assert.Throws<BlackPyException>(() => layout.Undo());
            Assert.That(File.Exists(picture), Is.False);
            Assert.That(File.Exists(Path.Combine(project.Path, "그림", "지운 그림", "벌.svg")), Is.True);
            File.Delete(Path.Combine(project.Path, "그림", "벌.png"));
            Assert.That(layout.Undo()!.Actors.Length, Is.EqualTo(2));

            File.WriteAllBytes(picture, Svg(30, 10));
            Assert.Throws<BlackPyException>(() => layout.Undo());
            Assert.That(File.ReadAllBytes(picture), Is.EqualTo(Svg(30, 10)));
        }

        [Test]
        public void CopiesFollowTheirCharacterAndUndoToTheSameFile()
        {
            using var project = new ProjectTestDirectory();
            var filename = Path.Combine(project.Path, "project.json");
            var layout = new LayoutEditor(project.Path);
            layout.AddPicture("벌.svg", Svg(20, 10), 10, 20, false);
            File.WriteAllText(Path.Combine(project.Path, "벌.py"), "# 학생 코드\n");
            string State() => string.Join(";", ProjectLoader.ReadDefinition(project.Path).Actors
                .Select(actor => $"{actor.Name},{actor.X},{actor.Y},{actor.Active},{actor.Copy}"));

            var files = new List<string> { File.ReadAllText(filename) };
            var states = new List<string> { State() };
            void Do(Func<ProjectDefinition> edit) { edit(); files.Add(File.ReadAllText(filename)); states.Add(State()); }
            static ActorPlacementRequest Bee(int index, double x = 0, bool active = true) =>
                new() { Index = index, Name = "벌", X = x, Active = active };

            Do(() => layout.AddCopy(Bee(0, 100)));
            Do(() => layout.AddCopy(Bee(0, 200)));
            Do(() => layout.AddCopy(Bee(0, 300)));
            Assert.That(states[^1], Is.EqualTo(
                "고양이,0,0,True,;벌,10,20,False,;벌,100,0,True,0;벌,200,0,True,1;벌,300,0,True,2"));
            var copy = ProjectLoader.ReadSnapshot(project.Path);
            Assert.That((copy.Project.Actors[4].Image, copy.Project.Actors[4].Width, copy.Project.Actors[4].Trigger),
                Is.EqualTo(("그림/벌.svg", (double?)64, true)));
            Assert.That(copy.Sources[5], Is.SameAs(copy.Sources[2]));

            Do(() => layout.Place(Bee(3, 250)));
            Do(() => layout.Remove(Bee(2)));
            Assert.That(states[^1], Is.EqualTo("고양이,0,0,True,;벌,10,20,False,;벌,250,0,True,0;벌,300,0,True,1"));
            Assert.That(Assert.Throws<BlackPyException>(() => layout.Place(Bee(2, 0, false)))!.StatusCode, Is.EqualTo(409));

            // A copy inherits the place of the removed original, and only the last one sets the picture aside.
            Do(() => layout.Remove(Bee(1)));
            Assert.That(states[^1], Is.EqualTo("고양이,0,0,True,;벌,250,0,True,;벌,300,0,True,0"));
            Do(() => layout.Remove(Bee(2)));
            Assert.That(files[^1], Does.Not.Contain("copies"));
            Assert.That(File.Exists(Path.Combine(project.Path, "그림", "벌.svg")), Is.True);
            Do(() => layout.Remove(Bee(1)));
            Assert.That(File.Exists(Path.Combine(project.Path, "그림", "벌.svg")), Is.False);
            Assert.That(File.ReadAllText(Path.Combine(project.Path, "벌.py")), Is.EqualTo("# 학생 코드\n"));

            for (int round = 0; round < 2; round++)
            {
                for (int i = files.Count - 2; i >= 0; i--)
                {
                    layout.Undo();
                    Assert.That((File.ReadAllText(filename), State()), Is.EqualTo((files[i], states[i])));
                }
                for (int i = 1; i < files.Count; i++)
                {
                    layout.Redo();
                    Assert.That((File.ReadAllText(filename), State()), Is.EqualTo((files[i], states[i])));
                }
            }
        }

        [Test]
        public void CopiesWaitForAMissingCharacterAndStopAtTheLimit()
        {
            using var project = new ProjectTestDirectory();
            var layout = new LayoutEditor(project.Path);
            project.Definition.Copies = new[]
            {
                new PlacedCopy { Name = "벌", X = 5 }, new PlacedCopy { Name = "고양이", X = 6 },
            };
            project.SaveDefinition();
            var before = File.ReadAllText(Path.Combine(project.Path, "project.json"));
            var actors = ProjectLoader.ReadDefinition(project.Path).Actors;
            Assert.That(actors.Select(actor => (actor.Name, actor.X, actor.Copy)),
                Is.EqualTo(new[] { ("고양이", 0.0, (int?)null), ("고양이", 6.0, 1) }));
            Assert.That(File.ReadAllText(Path.Combine(project.Path, "project.json")), Is.EqualTo(before));
            layout.Remove(new ActorPlacementRequest { Index = 1, Name = "고양이" });
            AddPicture(project, "벌.svg", 10, 10);
            Assert.That(ProjectLoader.ReadDefinition(project.Path).Actors.Select(actor => (actor.Name, actor.Copy)),
                Is.EqualTo(new[] { ("고양이", (int?)null), ("벌", null), ("벌", 0) }));

            // A prepared character passes its place on, but never leaves the project.
            layout.AddCopy(new ActorPlacementRequest { Name = "고양이", X = 70 });
            Assert.That(layout.Remove(new ActorPlacementRequest { Name = "고양이" }).Actors[0].X, Is.EqualTo(70));
            Assert.Throws<BlackPyException>(() => layout.Remove(new ActorPlacementRequest { Name = "고양이" }));

            project.Definition.Copies = Enumerable.Range(0, 255).Select(_ => new PlacedCopy { Name = "고양이" }).ToArray();
            File.Delete(Path.Combine(project.Path, "그림", "벌.svg"));
            project.SaveDefinition();
            Assert.That(ProjectLoader.ReadDefinition(project.Path).Actors.Length, Is.EqualTo(256));
            Assert.That(Assert.Throws<BlackPyException>(() =>
                layout.AddCopy(new ActorPlacementRequest { Name = "고양이" }))!.Message, Does.Contain("256개까지"));
            Assert.That(Assert.Throws<BlackPyException>(() =>
                layout.AddCopy(new ActorPlacementRequest { Name = "없음" }))!.StatusCode, Is.EqualTo(409));
        }

        private static byte[] Svg(int width, int height) => Encoding.UTF8.GetBytes(
            $"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {width} {height}\"/>");

        private static void AddPicture(
            ProjectTestDirectory project, string file, int width, int height, string folder = "그림")
        {
            Directory.CreateDirectory(Path.Combine(project.Path, folder));
            File.WriteAllBytes(Path.Combine(project.Path, folder, file), Svg(width, height));
        }
    }
}
