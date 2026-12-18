using System;
using System.Security.Cryptography;
using BlackThunder.BlackPy;
using NUnit.Framework;

namespace BlackThunder.BlackPy.Tests
{
    [TestFixture]
    public class ColorContactTests
    {
        [Test]
        public void TintHueOpacityAndStampEffectsParticipateInColorQueries()
        {
            var engine = new ColorContactController();
            engine.Register(Solid("background:plain", 0, 0, 255));
            engine.Register(Solid("sprite:cat", 255, 255, 255));
            var subject = Subject();
            var overlay = Subject("overlay");
            overlay.Tint = "#FF0000";
            overlay.Hue = 120;
            overlay.Opacity = 0.5;
            var scene = Scene(subject, overlay);
            Assert.That(engine.Query(scene, "subject"), Is.EqualTo(new[] { "#008080" }));
            scene.Sprites = new[] { subject };
            scene.Stamps = new[] { overlay };
            Assert.That(engine.Query(scene, "subject"), Is.EqualTo(new[] { "#008080" }));
            overlay.Opacity = 0;
            Assert.That(engine.Query(scene, "subject"), Is.EqualTo(new[] { "#0000FF" }));
            subject.Opacity = 0;
            Assert.That(engine.Query(scene, "subject"), Is.Empty);
        }

        [Test]
        public void QueryUsesPicturesAndExcludesTheSubjectAndInterfaceDecorations()
        {
            var engine = new ColorContactController();
            engine.Register(Solid("background:plain", 0, 255, 0));
            engine.Register(Solid("sprite:cat", 255, 0, 0));
            var subject = Subject();
            subject.Color = "#0000FF";
            subject.Label = "이름표";
            subject.Speech = "말풍선";
            var scene = Scene(subject);
            scene.Displays = new[] { new DisplayState { X = 0, Y = 0, Text = "점수" } };

            Assert.That(engine.Query(scene, "subject"), Is.EqualTo(new[] { "#00FF00" }));
        }

        [Test]
        public void TransparentSubjectPixelsDoNotTouchColorsInsideItsRectangle()
        {
            var engine = new ColorContactController();
            engine.Register(Quadrants());
            engine.Register(CornerMask());
            var subject = Subject();

            Assert.That(engine.Query(Scene(subject), "subject"), Is.EqualTo(new[] { "#FF0000" }));
            subject.Image = "empty.png";
            engine.Register(Solid("image:empty.png", 255, 255, 255, 0));
            Assert.That(engine.Query(Scene(subject), "subject"), Is.Empty);
        }

        [TestCase(0, 0, false, false, "#FF0000")]
        [TestCase(90, 0, false, false, "#0000FF")]
        [TestCase(0, 90, false, false, "#0000FF")]
        [TestCase(180, 0, false, false, "#FFFF00")]
        [TestCase(270, 0, false, false, "#00FF00")]
        [TestCase(0, 0, true, false, "#00FF00")]
        [TestCase(0, 0, false, true, "#0000FF")]
        [TestCase(90, 0, true, false, "#FF0000")]
        public void SubjectMaskRespectsRotationDrawingOffsetAndBothFlips(double heading, double offset,
            bool horizontal, bool vertical, string expected)
        {
            var engine = new ColorContactController();
            engine.Register(Quadrants());
            engine.Register(CornerMask());
            var subject = Subject();
            subject.Heading = heading;
            subject.DrawingHeadingOffset = offset;
            subject.FlipHorizontal = horizontal;
            subject.FlipVertical = vertical;

            Assert.That(engine.Query(Scene(subject), "subject"), Is.EqualTo(new[] { expected }));
        }

        [Test]
        public void PicturesCompositeInBackgroundStampAndActorOrderWithoutHiddenColors()
        {
            var engine = new ColorContactController();
            engine.Register(Solid("background:plain", 0, 0, 255));
            engine.Register(Solid("sprite:cat", 255, 255, 255));
            engine.Register(Solid("image:stamp.png", 0, 255, 0));
            engine.Register(Solid("image:overlay.png", 255, 0, 0, 128));
            var subject = Subject();
            var overlay = Subject("overlay");
            overlay.Image = "overlay.png";
            var stamp = Subject("stamp");
            stamp.Image = "stamp.png";
            var scene = Scene(subject, overlay);
            scene.Stamps = new[] { stamp };

            Assert.That(engine.Query(scene, "subject"), Is.EqualTo(new[] { "#807F00" }));
            overlay.Visible = false;
            Assert.That(engine.Query(scene, "subject"), Is.EqualTo(new[] { "#00FF00" }));
            overlay.Visible = true;
            overlay.Active = false;
            Assert.That(engine.Query(scene, "subject"), Is.EqualTo(new[] { "#00FF00" }));
            scene.Stamps = Array.Empty<SpriteState>();
            Assert.That(engine.Query(scene, "subject"), Is.EqualTo(new[] { "#0000FF" }));
        }

        [Test]
        public void ColorsAreUniqueSortedAndReturnedIndependentlyOnEveryQuery()
        {
            var engine = new ColorContactController();
            engine.Register(Quadrants());
            engine.Register(Solid("sprite:cat", 255, 255, 255));
            var scene = Scene(Subject());
            var first = engine.Query(scene, "subject");
            Assert.That(first, Is.EqualTo(new[] { "#0000FF", "#00FF00", "#FF0000", "#FFFF00" }));
            first[0] = "changed";
            Assert.That(engine.Query(scene, "subject")[0], Is.EqualTo("#0000FF"));
        }

        [Test]
        public void LatestPositionDimensionsCostumeAndBackgroundAreUsedWithoutAStaleCache()
        {
            var engine = new ColorContactController();
            engine.Register(Quadrants());
            engine.Register(Solid("sprite:cat", 255, 255, 255));
            engine.Register(Solid("image:clear.png", 255, 255, 255, 0));
            engine.Register(Solid("image:other-stage.png", 80, 100, 120));
            var subject = Subject();
            subject.Width = 1;
            subject.Height = 1;
            subject.X = -0.5;
            subject.Y = 0.5;
            var scene = Scene(subject);
            Assert.That(engine.Query(scene, "subject"), Is.EqualTo(new[] { "#FF0000" }));

            subject.X = 0.5;
            Assert.That(engine.Query(scene, "subject"), Is.EqualTo(new[] { "#00FF00" }));
            subject.X = 0;
            subject.Y = 0;
            subject.Width = 2;
            subject.Height = 2;
            Assert.That(engine.Query(scene, "subject"), Has.Length.EqualTo(4));
            scene.BackgroundImage = "other-stage.png";
            Assert.That(engine.Query(scene, "subject"), Is.EqualTo(new[] { "#506478" }));
            subject.Image = "clear.png";
            Assert.That(engine.Query(scene, "subject"), Is.Empty);
        }

        [Test]
        public void TransparentOutsideStageMissingAndUnavailableSubjectsHaveNoColors()
        {
            var engine = new ColorContactController();
            var subject = Subject();
            var scene = Scene(subject);
            Assert.That(engine.Query(scene, "background"), Is.Empty);
            Assert.That(engine.Query(scene, "deleted"), Is.Empty);
            subject.Visible = false;
            Assert.That(engine.Query(scene, "subject"), Is.Empty);
            subject.Visible = true;
            subject.Active = false;
            Assert.That(engine.Query(scene, "subject"), Is.Empty);

            engine.Register(Solid("sprite:cat", 255, 255, 255));
            subject.Active = true;
            subject.X = 1000;
            Assert.That(engine.Query(scene, "subject"), Is.Empty);
            subject.X = 0;
            engine.Register(Solid("background:plain", 12, 34, 56, 0));
            Assert.That(engine.Query(scene, "subject"), Is.Empty);
        }

        [Test]
        public void RasterPaddingIsPreservedOutsideTheNominalSpriteBox()
        {
            var engine = new ColorContactController();
            var asset = Solid("sprite:cat", 255, 255, 255);
            asset.MinX = -1;
            asset.MaxX = 1;
            engine.Register(asset);
            var background = FullStage();
            SetPixel(background, 398, 299, 10, 20, 30, 255);
            engine.Register(background);
            var subject = Subject();

            Assert.That(engine.Query(Scene(subject), "subject"), Is.EqualTo(new[] { "#0A141E" }));
        }

        [Test]
        public void BilinearSamplingUsesPremultipliedAlphaToAvoidTransparentRgbFringes()
        {
            var engine = new ColorContactController();
            engine.Register(Solid("sprite:cat", 255, 255, 255));
            engine.Register(Solid("background:plain", 0, 0, 0, 0));
            engine.Register(new ColorAssetUpload
            {
                Key = "image:edge.png", Width = 2, Height = 1,
                Rgba = new byte[] { 255, 0, 0, 255, 0, 255, 0, 0 },
            });
            var subject = Subject();
            subject.Width = subject.Height = 1;
            subject.X = 0.5;
            subject.Y = -0.5;
            var overlay = Subject("overlay");
            overlay.Width = overlay.Height = 4;
            overlay.X = 0.5;
            overlay.Y = -0.5;
            overlay.Image = "edge.png";

            Assert.That(engine.Query(Scene(subject, overlay), "subject"), Is.EqualTo(new[] { "#FF0000" }));
        }

        [Test]
        public void MissingPreparedPicturesAreErrorsRatherThanEmptyContactResults()
        {
            var engine = new ColorContactController();
            var scene = Scene(Subject());
            Assert.That(Assert.Throws<BlackPyException>(() => engine.Query(scene, "subject"))!.StatusCode,
                Is.EqualTo(409));
            engine.Register(Solid("sprite:cat", 255, 255, 255));
            Assert.That(Assert.Throws<BlackPyException>(() => engine.Query(scene, "subject"))!.Message,
                Does.Contain("background:plain"));
        }

        [Test]
        public void UploadsAreCopiedAndIdenticalDuplicatesAreIdempotent()
        {
            var engine = new ColorContactController();
            var background = Solid("background:plain", 1, 2, 3);
            engine.Register(background);
            engine.Register(background);
            Assert.That(engine.AssetCount, Is.EqualTo(1));
            Assert.That(engine.ByteCount, Is.EqualTo(4));
            background.Rgba[0] = 255;
            Assert.That(Assert.Throws<BlackPyException>(() => engine.Register(background))!.StatusCode, Is.EqualTo(409));
            engine.Register(Solid("sprite:cat", 255, 255, 255));
            Assert.That(engine.Query(Scene(Subject()), "subject"), Is.EqualTo(new[] { "#010203" }));
        }

        [Test]
        public void MalformedRasterUploadsAreRejectedBeforeChangingTheAssetStore()
        {
            var engine = new ColorContactController();
            foreach (var invalid in new[]
            {
                new ColorAssetUpload(),
                new ColorAssetUpload { Key = "picture", Width = 4097, Height = 1 },
                new ColorAssetUpload { Key = "picture", Width = 1, Height = 1, Rgba = new byte[3] },
                new ColorAssetUpload { Key = "picture", Width = 1, Height = 1, Rgba = new byte[4], MinX = double.NaN },
                new ColorAssetUpload { Key = "picture", Width = 1, Height = 1, Rgba = new byte[4], MinX = 0.5 },
                new ColorAssetUpload { Key = "picture", Width = 1, Height = 1, Rgba = new byte[4], MaxY = 5 },
            }) Assert.Throws<BlackPyException>(() => engine.Register(invalid));

            Assert.That(engine.AssetCount, Is.Zero);
            Assert.That(engine.ByteCount, Is.Zero);
        }

        [Test]
        public void ReuseAdoptsOnlyRastersWithTheSameDigestSizeAndBounds()
        {
            var previous = new ColorContactController();
            var background = Solid("background:plain", 1, 2, 3);
            previous.Register(background);
            var engine = new ColorContactController();
            Assert.That(engine.Reuse(Reference("background:plain", background), null), Is.False);
            Assert.That(engine.Reuse(Reference("background:plain", Solid("other", 9, 9, 9)), previous), Is.False);
            var shifted = Reference("background:plain", background);
            shifted.MaxX = 0.6;
            Assert.That(engine.Reuse(shifted, previous), Is.False);
            Assert.That(engine.AssetCount, Is.Zero);

            var reference = Reference("background:plain", background);
            reference.Digest = reference.Digest.ToUpperInvariant();
            Assert.That(engine.Reuse(reference, previous), Is.True);
            Assert.That(engine.Reuse(Reference("image:copy.png", background), null), Is.True);
            Assert.That(engine.AssetCount, Is.EqualTo(2));
            Assert.That(engine.ByteCount, Is.EqualTo(8));
            Assert.That(Assert.Throws<BlackPyException>(() => engine.Register(Solid("background:plain", 4, 5, 6)))!
                .StatusCode, Is.EqualTo(409));
            engine.Register(Solid("sprite:cat", 255, 255, 255));
            Assert.That(engine.Query(Scene(Subject()), "subject"), Is.EqualTo(new[] { "#010203" }));
        }

        [Test]
        public void MalformedReuseRequestsAreRejectedBeforeChangingTheAssetStore()
        {
            var previous = new ColorContactController();
            var background = Solid("background:plain", 1, 2, 3);
            previous.Register(background);
            var digest = Reference("background:plain", background).Digest;
            var key = "background:plain";
            var engine = new ColorContactController();
            foreach (var invalid in new[]
            {
                new ColorAssetReuse { Key = "", Width = 1, Height = 1, Digest = digest },
                new ColorAssetReuse { Key = key, Width = 0, Height = 1, Digest = digest },
                new ColorAssetReuse { Key = key, Width = 1, Height = 1, MinX = double.NaN, Digest = digest },
                new ColorAssetReuse { Key = key, Width = 1, Height = 1, Digest = digest[1..] },
                new ColorAssetReuse { Key = key, Width = 1, Height = 1, Digest = new string('z', 64) },
            }) Assert.Throws<BlackPyException>(() => engine.Reuse(invalid, previous));

            Assert.That(engine.AssetCount, Is.Zero);
            Assert.That(engine.ByteCount, Is.Zero);
        }

        private static SpriteState Subject(string id = "subject") => new()
        {
            Id = id, Kind = "cat", Width = 2, Height = 2,
        };

        private static SceneState Scene(params SpriteState[] actors) => new() { Sprites = actors };

        private static ColorAssetUpload Solid(string key, byte red, byte green, byte blue, byte alpha = 255) => new()
        {
            Key = key, Width = 1, Height = 1, Rgba = new[] { red, green, blue, alpha },
        };

        private static ColorAssetReuse Reference(string key, ColorAssetUpload source) => new()
        {
            Key = key, Width = source.Width, Height = source.Height, MinX = source.MinX, MinY = source.MinY,
            MaxX = source.MaxX, MaxY = source.MaxY, Digest = Convert.ToHexStringLower(SHA256.HashData(source.Rgba)),
        };

        private static ColorAssetUpload CornerMask() => new()
        {
            Key = "sprite:cat", Width = 2, Height = 2,
            Rgba = new byte[] { 255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 },
        };

        private static ColorAssetUpload FullStage() => new()
        {
            Key = "background:plain", Width = 800, Height = 600, Rgba = new byte[800 * 600 * 4],
        };

        private static ColorAssetUpload Quadrants()
        {
            var picture = FullStage();
            SetPixel(picture, 399, 299, 255, 0, 0, 255);
            SetPixel(picture, 400, 299, 0, 255, 0, 255);
            SetPixel(picture, 399, 300, 0, 0, 255, 255);
            SetPixel(picture, 400, 300, 255, 255, 0, 255);
            return picture;
        }

        private static void SetPixel(ColorAssetUpload picture, int x, int y, byte red, byte green, byte blue, byte alpha)
        {
            var index = (y * picture.Width + x) * 4;
            picture.Rgba[index] = red;
            picture.Rgba[index + 1] = green;
            picture.Rgba[index + 2] = blue;
            picture.Rgba[index + 3] = alpha;
        }
    }
}
