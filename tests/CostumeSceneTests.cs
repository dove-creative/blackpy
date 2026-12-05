using System;
using System.IO;
using System.Text.Json;
using BlackThunder.BlackPy;
using NUnit.Framework;

namespace BlackThunder.BlackPy.Tests
{
    [TestFixture]
    public class CostumeSceneTests
    {
        [Test]
        public void CostumeImagesAreValidatedAndReadableAlongsideLegacyImages()
        {
            using var project = new ProjectTestDirectory();
            foreach (var name in new[] { "무대.svg", "토마토.svg", "치즈.svg", "기본.svg" })
                File.WriteAllText(Path.Combine(project.Path, name), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");

            project.Definition.Background.Costumes = new[] { new CostumeDefinition { Image = "무대.svg" } };
            project.Definition.Actors[0].Image = "기본.svg";
            project.Definition.Actors[0].Costumes = new[]
            {
                new CostumeDefinition { Image = "토마토.svg" },
                new CostumeDefinition { Kind = "ball", Image = "치즈.svg" },
                new CostumeDefinition { Kind = "star" },
            };
            project.SaveDefinition();
            var definition = ProjectLoader.ReadDefinition(project.Path);
            Assert.That(definition.Actors[0].Costumes![0].Kind, Is.Null);
            Assert.That(definition.Actors[0].Costumes![2].Image, Is.Null);
            foreach (var name in new[] { "무대.svg", "토마토.svg", "치즈.svg", "기본.svg" })
                Assert.That(ProjectLoader.ReadImage(project.Path, definition, name).ContentType,
                    Is.EqualTo("image/svg+xml"));

            var serialized = JsonSerializer.Serialize(definition, StateMessage.JsonOptions);
            Assert.That(serialized, Does.Contain("costumes"));
            File.Delete(Path.Combine(project.Path, "치즈.svg"));
            Assert.That(Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path))!.StatusCode,
                Is.EqualTo(400));
        }

        [TestCase("[]")]
        [TestCase("[null]")]
        [TestCase("[{\"kind\":\"city\"}]")]
        [TestCase("[{\"kind\":\"\"}]")]
        [TestCase("[{\"image\":\"../outside.svg\"}]")]
        [TestCase("[{\"image\":\"missing.svg\"}]")]
        public void InvalidActorCostumesFailBeforeExecution(string costumes)
        {
            using var project = new ProjectTestDirectory();
            var definition = "{\"background\":{\"file\":\"배경.py\"},\"actors\":["
                + "{\"name\":\"고양이\",\"file\":\"고양이.py\",\"costumes\":" + costumes + "}]}";
            File.WriteAllText(Path.Combine(project.Path, "project.json"), definition);
            Assert.That(Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path))!.StatusCode,
                Is.EqualTo(400));
        }

        [Test]
        public void CostumesRespectActorAndBackgroundKindsAndCountLimit()
        {
            using var project = new ProjectTestDirectory();
            project.Definition.Background.Costumes = new[] { new CostumeDefinition { Kind = "cat" } };
            project.SaveDefinition();
            Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path));
            project.Definition.Background.Costumes = null;
            project.Definition.Actors[0].Costumes = new CostumeDefinition[65];
            project.SaveDefinition();
            Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path));
        }

        [Test]
        public void MouseNameIsReservedForBothActorsAndDisplays()
        {
            using var project = new ProjectTestDirectory();
            project.Definition.Actors[0].Name = "마우스";
            project.SaveDefinition();
            Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path));
            project.Definition.Actors[0].Name = "고양이";
            project.Definition.Displays = new[] { new DisplayDefinition { Name = "마우스" } };
            project.SaveDefinition();
            Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path));
        }

        [Test]
        public void ImagesAndStampsSurviveSceneCopiesAndStayIndependentOfActors()
        {
            var scene = new SceneController();
            scene.BeginRun("run");
            var frame = new SceneFrameRequest
            {
                RunId = "run",
                Scene = new SceneState
                {
                    BackgroundImage = "무대.svg",
                    Sprites = new[] { new SpriteState { Id = "actor-1", Image = "토마토.svg" } },
                    Stamps = new[]
                    {
                        new SpriteState { Id = "stamp-0", Image = "치즈.svg", X = 50, Heading = 90,
                            FlipVertical = true, Width = 120, Height = 80 },
                    },
                    TextInput = new TextInputPrompt { Id = 1 },
                },
            };
            scene.Submit(frame);
            frame.Scene.Stamps[0].X = 300;
            frame.Scene.Stamps[0].Image = "토마토.svg";
            frame.Scene.Sprites[0].Image = null;
            scene.ClearTextInput();
            scene.SetDisplays(Array.Empty<DisplayDefinition>());
            scene.EndRun();
            Assert.That(scene.State.BackgroundImage, Is.EqualTo("무대.svg"));
            Assert.That(scene.State.Sprites[0].Image, Is.EqualTo("토마토.svg"));
            var stamp = scene.State.Stamps[0];
            Assert.That(stamp.Image, Is.EqualTo("치즈.svg"));
            Assert.That(stamp.X, Is.EqualTo(50));
            Assert.That(stamp.Heading, Is.EqualTo(90));
            Assert.That(stamp.FlipVertical, Is.True);
            Assert.That(stamp.Width, Is.EqualTo(120));
            using var json = JsonDocument.Parse(new StateMessage { Scene = scene.State }.Serialize(false));
            Assert.That(json.RootElement.GetProperty("scene").GetProperty("stamps")[0]
                .GetProperty("image").GetString(), Is.EqualTo("치즈.svg"));
            scene.BeginRun("next");
            Assert.That(scene.State.Stamps, Is.Empty);
            Assert.That(scene.State.BackgroundImage, Is.Null);
        }

        [Test]
        public void StampLimitAndImageFilenameValidationPreservePreviousSceneOnFailure()
        {
            var scene = new SceneController();
            scene.BeginRun("run");
            var frame = new SceneFrameRequest { RunId = "run", Scene = new SceneState { Message = "이전" } };
            scene.Submit(frame);
            frame.Scene.Stamps = new SpriteState[2049];
            Assert.Throws<BlackPyException>(() => scene.Submit(frame));
            frame.Scene.Stamps = new[] { new SpriteState { Id = "stamp-0", Image = "../outside.svg" } };
            Assert.Throws<BlackPyException>(() => scene.Submit(frame));
            frame.Scene.Stamps = Array.Empty<SpriteState>();
            frame.Scene.BackgroundImage = "https://example.com/remote.png";
            Assert.Throws<BlackPyException>(() => scene.Submit(frame));
            Assert.That(scene.State.Message, Is.EqualTo("이전"));
            Assert.That(scene.State.Stamps, Is.Empty);
        }

        [Test]
        public void FullStampCollectionWithLongUnicodeImageNamesFitsFourMiBRequestLimit()
        {
            var scene = new SceneController();
            scene.BeginRun("run");
            var frame = new SceneFrameRequest
            {
                RunId = "run", Scene = new SceneState { Stamps = new SpriteState[2048] },
            };
            for (var i = 0; i < frame.Scene.Stamps.Length; i++)
                frame.Scene.Stamps[i] = new SpriteState
                {
                    Id = "stamp-" + i, Image = new string('가', 196) + ".svg",
                    X = -100000, Y = 100000, Width = 2000, Height = 2000, Heading = -1000000,
                };
            scene.Submit(frame);
            Assert.That(scene.State.Stamps.Length, Is.EqualTo(2048));
            Assert.That(JsonSerializer.SerializeToUtf8Bytes(frame, StateMessage.JsonOptions).Length,
                Is.LessThan(4 * 1024 * 1024));
        }
    }
}
