using System;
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

            ProjectLoader.AddPicture(project.Path, "비행기.svg", Svg(20, 10), -100, -50, true);
            var added = ProjectLoader.AddPicture(project.Path, "벌.svg", Svg(10, 10), 0, 0, false);
            Assert.That(added.Actors.Select(actor => (actor.Name, actor.X, actor.Y, actor.Active)),
                Is.EqualTo(new[] { ("벌", 0.0, 0.0, false), ("비행기", -100.0, -50.0, true) }));
            ProjectLoader.PlaceActor(project.Path,
                new ActorPlacementRequest { Index = 0, Name = "벌", X = 120, Y = 80, Active = true });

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
            ProjectLoader.PlaceActor(project.Path,
                new ActorPlacementRequest { Name = "고양이", X = 10, Y = 20, Active = false });
            var actor = ProjectLoader.ReadDefinition(project.Path).Actors.Single();
            Assert.That((actor.X, actor.Y, actor.Active, actor.Mass), Is.EqualTo((10.0, 20.0, false, 3.0)));
            var before = File.ReadAllBytes(Path.Combine(project.Path, "project.json"));
            Assert.That(Assert.Throws<BlackPyException>(() => ProjectLoader.PlaceActor(project.Path,
                new ActorPlacementRequest { Index = 1, Name = "고양이" }))!.StatusCode, Is.EqualTo(409));
            Assert.Throws<BlackPyException>(() => ProjectLoader.PlaceActor(project.Path,
                new ActorPlacementRequest { Name = "고양이", X = 100001 }));
            Assert.That(File.ReadAllBytes(Path.Combine(project.Path, "project.json")), Is.EqualTo(before));
        }

        [Test]
        public void RejectedPicturesNeverReplaceOrLeaveFiles()
        {
            using var project = new ProjectTestDirectory();
            ProjectLoader.AddPicture(project.Path, "벌.svg", Svg(10, 10), 0, 0, true);
            foreach (var (file, bytes, status) in new[]
            {
                ("벌.svg", Svg(20, 20), 409), ("벌.png", Svg(20, 20), 409), ("../밖.svg", Svg(1, 1), 400),
                ("메모.txt", Svg(1, 1), 400), ("마우스.svg", Svg(1, 1), 400), ("깨짐.png", new byte[40], 400),
            })
                Assert.That(Assert.Throws<BlackPyException>(() =>
                    ProjectLoader.AddPicture(project.Path, file, bytes, 0, 0, true))!.StatusCode, Is.EqualTo(status), file);

            // A name the scoreboard already uses fails only after the picture was written.
            project.Definition.Displays = new[] { new DisplayDefinition { Name = "점수판" } };
            project.SaveDefinition();
            Assert.Throws<BlackPyException>(() =>
                ProjectLoader.AddPicture(project.Path, "점수판.svg", Svg(1, 1), 0, 0, true));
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
