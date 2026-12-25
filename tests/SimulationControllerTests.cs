using System;
using System.Linq;
using BlackThunder.BlackPy;
using NUnit.Framework;

namespace BlackThunder.BlackPy.Tests
{
    [TestFixture]
    public class SimulationControllerTests
    {
        private SimulationController _simulation = null!;

        [SetUp]
        public void SetUp() => _simulation = new SimulationController();

        [TearDown]
        public void TearDown() => _simulation.EndRun();

        [Test]
        public void ExchangesDoNotAdvanceTimeAndTicksContinueWithoutPython()
        {
            var request = Begin(Actor(1, mode: "물리"));
            for (int i = 0; i < 100; i++) Send(request);
            Assert.That(_simulation.Snapshot().Elapsed, Is.Zero);
            Assert.That(_simulation.Snapshot().Actors[0].Y, Is.Zero);

            for (int i = 0; i < 30; i++) _simulation.Tick(1.0 / 60);
            var result = _simulation.Snapshot();
            Assert.That(result.Tick, Is.EqualTo(30));
            Assert.That(result.Elapsed, Is.EqualTo(0.5).Within(1e-10));
            Assert.That(result.Actors[0].Y, Is.InRange(-130, -120));
        }

        [Test]
        public void InitializationReturnsAllActorsWithoutStartingGravity()
        {
            _simulation.BeginRun("run", 2);
            var request = Request(Actor(2, 40, mode: "물리"), Actor(1, -40));
            request.Ready = false;
            var result = _simulation.Exchange(request);
            _simulation.Tick(1);
            Assert.That(result.Actors.Select(actor => actor.Id), Is.EqualTo(new[] { "actor-1", "actor-2" }));
            Assert.That(result.Actors[1].X, Is.EqualTo(40).Within(1e-5));
            Assert.That(_simulation.Snapshot().Elapsed, Is.Zero);
            request.Ready = true;
            Send(request);
            _simulation.Tick(1.0 / 60);
            Assert.That(_simulation.Snapshot().Actors[1].Y, Is.LessThan(0));
        }

        [Test]
        public void ChangingGravityKeepsVelocityAcrossTicksAndRestartsAtTheProjectValue()
        {
            var actor = Actor(1, mode: "물리");
            actor.Gravity = 0.5;
            var request = Begin(actor);
            _simulation.Tick(0.1);
            var initialHeight = _simulation.Snapshot().Actors[0].Y;
            Assert.That(initialHeight, Is.InRange(-2.7, -2.4));

            request.Commands = new[] { Command("gravity", 0) };
            Send(request);
            _simulation.Tick(0.1);
            var nextHeight = _simulation.Snapshot().Actors[0].Y;
            Assert.That(nextHeight - initialHeight, Is.EqualTo(-4.9).Within(0.02));
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].Y - nextHeight, Is.EqualTo(-4.9).Within(0.02));

            Begin(actor);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].Y, Is.EqualTo(initialHeight).Within(0.01));
        }

        [Test]
        public void FlipAppearanceSurvivesPhysicsTicksAndResetsOnRestart()
        {
            var request = Begin(Actor(1, 20, 30));
            request.Scene.Sprites[0].FlipHorizontal = true;
            request.Scene.Sprites[0].FlipVertical = true;
            Send(request);
            request.Scene.Sprites[0].FlipHorizontal = false;
            request.Scene.Sprites[0].FlipVertical = false;
            _simulation.Tick(0.1);
            var sprite = _simulation.Scene().Sprites[0];
            Assert.That(sprite.FlipHorizontal, Is.True);
            Assert.That(sprite.FlipVertical, Is.True);
            Assert.That(sprite.X, Is.EqualTo(20));
            Assert.That(sprite.Y, Is.EqualTo(30));
            Assert.That(sprite.Heading, Is.Zero);
            Assert.That(sprite.Width, Is.EqualTo(40));
            Assert.That(sprite.Height, Is.EqualTo(40));
            _simulation.BeginRun("next", 1);
            var next = Request(Actor(1));
            next.RunId = "next";
            _simulation.Exchange(next);
            Assert.That(_simulation.Scene().Sprites[0].FlipHorizontal, Is.False);
            Assert.That(_simulation.Scene().Sprites[0].FlipVertical, Is.False);
        }

        [Test]
        public void LongPauseConsumesOnlyTheBoundedPhysicsBudget()
        {
            Begin(Actor(1, mode: "물리"));
            _simulation.Tick(10);
            var result = _simulation.Snapshot();
            Assert.That(result.Tick, Is.EqualTo(1));
            Assert.That(result.Elapsed, Is.EqualTo(0.1).Within(1e-12));
            Assert.That(result.Actors[0].Y, Is.InRange(-6, -4));
        }

        [Test]
        public void FiniteMotionsCombineAndCompleteAfterTheFinalPosition()
        {
            var request = Begin(Actor(1));
            request.Commands = new[] { Motion("first", 100, 0, 0.5), Motion("second", 0, 50, 0.25) };
            Send(request);
            for (int i = 0; i < 15; i++) _simulation.Tick(1.0 / 60);
            var middle = _simulation.Snapshot();
            Assert.That(middle.Actors[0].X, Is.EqualTo(50).Within(1e-9));
            Assert.That(middle.Actors[0].Y, Is.EqualTo(50).Within(1e-9));
            Assert.That(middle.Completed, Is.EqualTo(new[] { "second" }));

            request.Commands = new[] { Command("teleport", 200, 80) };
            Send(request);
            for (int i = 0; i < 15; i++) _simulation.Tick(1.0 / 60);
            var final = _simulation.Snapshot();
            Assert.That(final.Actors[0].X, Is.EqualTo(250).Within(1e-9));
            Assert.That(final.Completed, Is.EqualTo(new[] { "second", "first" }));
            request.Commands = Array.Empty<SimulationCommand>();
            request.AcknowledgedCompletions = final.Completed;
            Assert.That(Send(request).Completed, Is.Empty);
        }

        [Test]
        public void BlockedFiniteMotionStillCompletesAndStopDoesNotCancelIt()
        {
            var request = Begin(Actor(1, 360, mode: "물리"));
            request.Commands = new[] { Motion("wall", 100, 0, 0.2), Command("stop") };
            Send(request);
            _simulation.Tick(0.1);
            _simulation.Tick(0.1);
            var result = _simulation.Snapshot();
            Assert.That(result.Actors[0].X, Is.InRange(378, 381));
            Assert.That(result.Completed, Is.EqualTo(new[] { "wall" }));
        }

        [Test]
        public void RatesReplaceWithinASourceCombineAcrossSourcesAndRejectOldRevisions()
        {
            var request = Begin(Actor(1));
            var right = Accept("keydown", "오른쪽");
            var up = Accept("keydown", "위");
            request.Commands = new[]
            {
                Rate("key:오른쪽", right.Generation, 2, 100, 0),
                Rate("key:오른쪽", right.Generation, 1, 900, 0),
                Rate("key:위", up.Generation, 1, 0, 50),
            };
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(10));
            Assert.That(_simulation.Snapshot().Actors[0].Y, Is.EqualTo(5));
            request.Commands = new[] { Rate("key:오른쪽", right.Generation, 2, 30, 0) };
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(13));
            request.Commands = new[] { Rate("key:오른쪽", right.Generation, 3, 0, 0) };
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(13));
        }

        [Test]
        public void ChangingTheHeldKeySetRevokesItsRateEvenWhenTheSameSetReturns()
        {
            var request = Begin(Actor(1));
            Accept("keydown", "a");
            var first = _simulation.Snapshot().KeyboardGeneration;
            request.Commands = new[] { Rate("keyboard", first, 1, -100, 0) };
            Send(request);
            _simulation.Tick(0.1);
            Accept("keydown", "d");
            _simulation.Tick(0.1);
            Accept("keyup", "d");
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(-10));

            request.Commands = new[] { Rate("keyboard", _simulation.Snapshot().KeyboardGeneration, 2, -100, 0) };
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(-20));
        }

        [TestCase("keyup")]
        [TestCase("reset")]
        public void ReleaseRevokesRatesImmediatelyAndOldGenerationCannotReviveThem(string kind)
        {
            var request = Begin(Actor(1));
            var pressed = Accept("keydown", "오른쪽");
            request.Commands = new[] { Rate("key:오른쪽", pressed.Generation, 1, 100, 0) };
            Send(request);
            _simulation.Tick(0.1);
            Accept(kind, kind == "keyup" ? "오른쪽" : "");
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(10));
            var next = Accept("keydown", "오른쪽");
            Assert.That(next.Generation, Is.GreaterThan(pressed.Generation));
            request.Commands[0].Revision = 100;
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(10));
        }

        [Test]
        public void PointerHitUsesServerPositionAndReleaseRevokesItsRate()
        {
            var request = Begin(Actor(1, -100));
            request.Commands = new[] { Command("teleport", 100, 0) };
            Send(request);
            var down = new InputEvent(new InputRequest { Kind = "pointerdown", Button = "왼쪽", X = 100 });
            _simulation.Accept(down);
            Assert.That(down.TargetId, Is.EqualTo("actor-1"));
            request.Commands = new[] { Rate("pointer", down.Generation, 1, 100, 0) };
            Send(request);
            _simulation.Tick(0.1);
            _simulation.Accept(new InputEvent(new InputRequest { Kind = "pointerup", Button = "왼쪽" }));
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(110).Within(1e-9));
            Assert.That(_simulation.Snapshot().PointerId, Is.Null);
        }

        [Test]
        public void MouseButtonsJoinKeyboardKeysWithoutChangingLeftClickOwnership()
        {
            Begin(Actor(1, -100));
            Accept("keydown", "a");
            var left = AcceptPointer("pointerdown", "왼쪽", -100);
            AcceptPointer("pointerdown", "오른쪽", 350);
            var held = _simulation.Snapshot();
            Assert.That(held.Keys.Keys, Is.EquivalentTo(new[] { "a", "마우스_왼쪽", "마우스_오른쪽" }));
            Assert.That(held.PointerId, Is.EqualTo("actor-1"));
            Assert.That(held.PointerGeneration, Is.EqualTo(left.Generation));

            AcceptPointer("pointerdown", "왼쪽", 350);
            AcceptPointer("pointerdown", "오른쪽", -100);
            Assert.That(_simulation.Snapshot().KeyboardGeneration, Is.EqualTo(held.KeyboardGeneration));
            Assert.That(_simulation.Snapshot().PointerId, Is.EqualTo("actor-1"));
            AcceptPointer("pointerup", "왼쪽", 350);
            Assert.That(_simulation.Snapshot().Keys.Keys, Is.EquivalentTo(new[] { "a", "마우스_오른쪽" }));
            Assert.That(_simulation.Snapshot().PointerId, Is.Null);
            AcceptPointer("pointerup", "오른쪽");
            Assert.That(_simulation.Snapshot().Keys.Keys, Is.EqualTo(new[] { "a" }));
        }

        [TestCase("왼쪽", "pointerup")]
        [TestCase("오른쪽", "pointerup")]
        [TestCase("왼쪽", "reset")]
        [TestCase("오른쪽", "reset")]
        public void MouseReleaseRevokesKeyboardRatesAndRejectsOldButtonGenerations(string button, string kind)
        {
            var request = Begin(Actor(1));
            Accept("keydown", "a");
            AcceptPointer("pointerdown", button);
            var held = _simulation.Snapshot();
            var key = "마우스_" + button;
            request.Commands = new[]
            {
                Rate("keyboard", held.KeyboardGeneration, 1, 100, 0),
                Rate("key:" + key, held.Keys[key], 1, 0, 50),
            };
            Send(request);
            _simulation.Tick(0.1);
            AcceptPointer(kind, button);
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(10).Within(1e-9));
            Assert.That(_simulation.Snapshot().Actors[0].Y, Is.EqualTo(5).Within(1e-9));
            Assert.That(_simulation.Snapshot().Keys.ContainsKey(key), Is.False);
            Assert.That(_simulation.Snapshot().Keys.ContainsKey("a"), Is.EqualTo(kind == "pointerup"));

            AcceptPointer("pointerdown", button);
            Assert.That(_simulation.Snapshot().Keys[key], Is.GreaterThan(held.Keys[key]));
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(10).Within(1e-9));
            Assert.That(_simulation.Snapshot().Actors[0].Y, Is.EqualTo(5).Within(1e-9));
            _simulation.EndRun();
            Begin(Actor(1));
            Assert.That(_simulation.Snapshot().Keys, Is.Empty);
        }

        [Test]
        public void SceneAppearanceCannotOverwriteServerPoseOrPhysicalConfiguration()
        {
            var request = Begin(Actor(1));
            request.Commands = new[]
            {
                Command("teleport", 100, 40), Command("heading", 90), Command("resize", 80, 50),
                Command("visible", 0),
            };
            Send(request);
            request.Commands = Array.Empty<SimulationCommand>();
            request.Scene.Sprites[0].Speech = "새 말풍선";
            Send(request);
            var sprite = _simulation.Scene().Sprites[0];
            Assert.That(sprite.X, Is.EqualTo(100));
            Assert.That(sprite.Y, Is.EqualTo(40));
            Assert.That(sprite.Heading, Is.EqualTo(90));
            Assert.That(sprite.Width, Is.EqualTo(80));
            Assert.That(sprite.Visible, Is.False);
            Assert.That(sprite.Speech, Is.EqualTo("새 말풍선"));
        }

        [Test]
        public void ContactJournalRetainsTransientEdgesAndInvalidatesThePreviousRate()
        {
            var request = Begin(Actor(1), Actor(2, 100));
            request.Commands = new[] { Command("teleport", 80, 0) };
            var touching = Send(request);
            Assert.That(touching.Contacts.Select(contact => contact.Kind), Is.EqualTo(new[] { "enter", "enter" }));
            var generation = touching.Actors[0].ContactGeneration;
            request.Commands = new[] { Rate("contact:actor-1", generation, 1, 10, 0) };
            Send(request);
            request.Commands = new[] { Command("teleport", 0, 0) };
            var separated = Send(request);
            Assert.That(separated.Contacts.Select(contact => contact.Kind),
                Is.EqualTo(new[] { "enter", "enter", "exit", "exit" }));
            request.Commands = new[] { Rate("contact:actor-1", generation, 99, 1000, 0) };
            request.ContactAck = separated.Contacts[^1].Sequence;
            Assert.That(Send(request).Contacts, Is.Empty);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.Zero);
        }

        [Test]
        public void OrderedMassAndImpulseRemainOrderedAndDuplicateSequenceDoesNotRepeatThem()
        {
            var request = Begin(Actor(1, mode: "물리"));
            request.Commands = new[] { Command("impulse", 1, 0), Command("mass", 10) };
            Send(request);
            _simulation.Exchange(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(10).Within(0.01));
        }

        [Test]
        public void InvalidBatchDoesNotPartiallyApplyItsEarlierCommands()
        {
            var request = Begin(Actor(1, mode: "물리"));
            request.Commands = new[] { Command("impulse", 10, 0), Command("mass", 0) };
            request.Sequence++;
            Assert.Throws<BlackPyException>(() => _simulation.Exchange(request));
            request.Commands = Array.Empty<SimulationCommand>();
            _simulation.Exchange(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.Zero.Within(1e-6));
        }

        [Test]
        public void ZeroDurationRotationAndHeadingKeepCommandOrder()
        {
            var request = Begin(Actor(1));
            var motion = Motion("rotate", 10, 0, 0);
            motion.Rotation = 45;
            request.Commands = new[] { Command("heading", 90), motion, Command("heading", 180) };
            var result = Send(request);
            Assert.That(result.Actors[0].X, Is.EqualTo(10));
            Assert.That(result.Actors[0].Heading, Is.EqualTo(180));
            Assert.That(result.Completed, Is.EqualTo(new[] { "rotate" }));
        }

        [Test]
        public void RestartClearsClockInputMotionsAndRejectsThePreviousRun()
        {
            var request = Begin(Actor(1));
            request.Commands = new[] { Motion("pending", 100, 0, 1) };
            Send(request);
            Accept("keydown", "오른쪽");
            _simulation.Tick(0.1);
            _simulation.BeginRun("next", 1);
            Assert.Throws<BlackPyException>(() => _simulation.Exchange(request));
            var next = Request(Actor(1));
            next.RunId = "next";
            var result = _simulation.Exchange(next);
            Assert.That(result.Elapsed, Is.Zero);
            Assert.That(result.Keys, Is.Empty);
            Assert.That(result.Completed, Is.Empty);
            Assert.That(result.Contacts, Is.Empty);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.Zero);
        }

        [Test]
        public void LongMotionsAndFiniteRatesAreValidatedAtTheirActualTickDisplacement()
        {
            var request = Begin(Actor(1, mode: "없음"));
            var key = Accept("keydown", "오른쪽");
            request.Commands = new[]
            {
                Motion("long", 100, 0, 100000), Rate("key:오른쪽", key.Generation, 1, 200000, 0),
            };
            Assert.DoesNotThrow(() => Send(request));
            _simulation.Tick(0.01);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(2000.00001).Within(1e-6));
            Assert.That(_simulation.Snapshot().Completed, Is.Empty);
        }

        [Test]
        public void HeldForwardFollowsTurningWithoutAnyMorePythonExchanges()
        {
            var request = Begin(Actor(1, mode: "없음"));
            var up = Accept("keydown", "위");
            var left = Accept("keydown", "왼쪽");
            var forward = Rate("key:위", up.Generation, 1, 0, 0);
            forward.Forward = 100;
            var turn = Rate("key:왼쪽", left.Generation, 2, 0, 0);
            turn.Rotation = 90;
            request.Commands = new[] { forward, turn };
            Send(request);
            for (int i = 0; i < 60; i++) _simulation.Tick(1.0 / 60);
            var car = _simulation.Snapshot().Actors[0];
            Assert.That(car.Heading, Is.EqualTo(90).Within(0.001));
            Assert.That(car.X, Is.InRange(62, 65));
            Assert.That(car.Y, Is.InRange(62, 65));
            Accept("keyup", "위");
            Accept("keyup", "왼쪽");
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(car.X));
            Assert.That(_simulation.Snapshot().Actors[0].Heading, Is.EqualTo(car.Heading));
        }

        [Test]
        public void MouseCoordinatesFollowMovesAndButtonsButSurviveInputReset()
        {
            Begin(Actor(1));
            Assert.That(_simulation.Snapshot().MouseX, Is.Zero);
            _simulation.Accept(new InputEvent(new InputRequest { Kind = "pointermove", X = 120, Y = -40 }));
            Assert.That(_simulation.Snapshot().MouseX, Is.EqualTo(120));
            Assert.That(_simulation.Snapshot().MouseY, Is.EqualTo(-40));
            _simulation.Accept(new InputEvent(new InputRequest { Kind = "pointerdown", X = -20, Y = 30 }));
            Accept("reset");
            Assert.That(_simulation.Snapshot().MouseX, Is.EqualTo(-20));
            Assert.That(_simulation.Snapshot().MouseY, Is.EqualTo(30));
            _simulation.Accept(new InputEvent(new InputRequest { Kind = "pointerup", X = 10, Y = 50 }));
            Assert.That(_simulation.Snapshot().MouseY, Is.EqualTo(50));
            Begin(Actor(1));
            Assert.That(_simulation.Snapshot().MouseX, Is.Zero);
            Assert.That(_simulation.Snapshot().MouseY, Is.Zero);
        }

        [Test]
        public void CostumeImagesAndFixedStampsSurviveIndependentTicksAndStopping()
        {
            var request = Begin(Actor(1));
            request.Scene.BackgroundImage = "pizza.svg";
            request.Scene.Sprites[0].Image = "topping.svg";
            request.Scene.Stamps = new[]
            {
                new SpriteState { Id = "stamp-0", Kind = "ball", Image = "old-topping.svg", X = 70, Y = 80 },
            };
            Send(request);
            request.Scene.Stamps[0].X = 200;
            _simulation.Tick(0.1);
            _simulation.RequestStop();
            var scene = _simulation.Scene();
            Assert.That(scene.BackgroundImage, Is.EqualTo("pizza.svg"));
            Assert.That(scene.Sprites[0].Image, Is.EqualTo("topping.svg"));
            Assert.That(scene.Stamps, Has.Length.EqualTo(1));
            Assert.That(scene.Stamps[0].Image, Is.EqualTo("old-topping.svg"));
            Assert.That(scene.Stamps[0].X, Is.EqualTo(70));
            Assert.That(scene.Stamps[0].Y, Is.EqualTo(80));
        }

        [Test]
        public void HaltingOneActorCancelsItsMotionRatesAndGravityWithoutStoppingOthers()
        {
            var request = Begin(Actor(1, -100, 100, "물리"), Actor(2, 100, 100, "물리"));
            var key = Accept("keydown", "오른쪽");
            request.Commands = new[]
            {
                Motion("pending", 100, 0, 1), Rate("key:오른쪽", key.Generation, 1, 20, 0),
                Command("impulse", 1, 0),
            };
            Send(request);
            _simulation.Tick(0.1);
            var before = _simulation.Snapshot().Actors;
            request.Commands = new[] { Command("halt") };
            var halted = Send(request);
            Assert.That(halted.Completed, Does.Contain("pending"));
            for (int i = 0; i < 5; i++) _simulation.Tick(0.1);
            var after = _simulation.Snapshot().Actors;
            Assert.That(after[0].X, Is.EqualTo(before[0].X).Within(0.001));
            Assert.That(after[0].Y, Is.EqualTo(before[0].Y).Within(0.001));
            Assert.That(after[1].Y, Is.LessThan(before[1].Y));
            Assert.That(_simulation.Snapshot().StopRequested, Is.False);
        }

        [Test]
        public void HaltRejectsLaterMovementInTheSameAndLaterExchangesButAllowsAppearanceCleanup()
        {
            var request = Begin(Actor(1, 10, 20, "물리"));
            request.Commands = new[]
            {
                Command("halt"), Command("teleport", 100, 100), Command("impulse", 100, 100),
                new SimulationCommand { Id = "actor-1", Kind = "mode", Mode = "물리" },
                Command("resize", 60, 70), Command("visible", 0),
            };
            Send(request);
            request.Commands = new[] { Motion("late", 100, 100, 1), Command("heading", 90) };
            Send(request);
            for (int i = 0; i < 5; i++) _simulation.Tick(0.1);
            var sprite = _simulation.Scene().Sprites[0];
            Assert.That(sprite.X, Is.EqualTo(10).Within(0.001));
            Assert.That(sprite.Y, Is.EqualTo(20).Within(0.001));
            Assert.That(sprite.Heading, Is.Zero);
            Assert.That(sprite.Width, Is.EqualTo(60));
            Assert.That(sprite.Height, Is.EqualTo(70));
            Assert.That(sprite.Visible, Is.False);
        }

        [Test]
        public void StopRequestFreezesAllActorsImmediatelyAndSurvivesInitializationUntilRestart()
        {
            _simulation.BeginRun("run", 1);
            _simulation.RequestStop();
            var request = Request(Actor(1, 10, 100, "물리"));
            var result = _simulation.Exchange(request);
            Assert.That(result.StopRequested, Is.True);
            for (int i = 0; i < 5; i++) _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].Y, Is.EqualTo(100));
            Accept("keydown", "오른쪽");
            Assert.That(_simulation.Snapshot().Keys, Is.Empty);

            request = Begin(Actor(1, 10, 100, "물리"));
            Assert.That(_simulation.Snapshot().StopRequested, Is.False);
            _simulation.Tick(0.1);
            var height = _simulation.Snapshot().Actors[0].Y;
            _simulation.RequestStop();
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].Y, Is.EqualTo(height).Within(0.001));
        }

        [Test]
        public void ContactQueriesApplyTeleportAndCurrentNamesAndReturnIndependentLists()
        {
            var first = Actor(1, -100);
            var second = Actor(2, 100);
            first.Trigger = second.Trigger = true;
            var request = Begin(first, second);
            request.Scene.Sprites[0].Label = "닭";
            request.Scene.Sprites[1].Label = "알";
            request.Commands = new[] { Command("teleport", 100) };
            request.Queries = new[] { new SimulationQuery { Id = "q1", ActorId = "actor-1", Kind = "objects" } };
            var answer = Send(request).Queries[0];
            Assert.That(answer.Error, Is.Null);
            Assert.That(answer.Values, Is.EqualTo(new[] { "알" }));
            answer.Values[0] = "바꾼 목록";
            Assert.That(_simulation.Exchange(request).Queries[0].Values, Is.EqualTo(new[] { "알" }));
            request.Scene.Sprites[1].Label = "새 알";
            request.Commands = Array.Empty<SimulationCommand>();
            Assert.That(Send(request).Queries[0].Values, Is.EqualTo(new[] { "새 알" }));

            request.Commands = new[] { Command("teleport", 380) };
            Assert.That(Send(request).Queries[0].Values, Is.EqualTo(new[] { "오른쪽_벽" }));
        }

        [Test]
        public void ColorQueriesUseTheAppliedPositionAndReportMissingPreparation()
        {
            var actor = Actor(1, -300, mode: "없음");
            var request = Begin(actor);
            request.Queries = new[] { new SimulationQuery { Id = "q1", ActorId = "actor-1", Kind = "colors" } };
            Assert.That(Send(request).Queries[0].Error, Does.Contain("준비되지"));

            var colors = new ColorContactController();
            colors.Register(new ColorAssetUpload { Key = "sprite:cat", Width = 1, Height = 1,
                Rgba = new byte[] { 255, 255, 255, 255 } });
            colors.Register(new ColorAssetUpload { Key = "background:plain", Width = 2, Height = 1,
                Rgba = new byte[] { 255, 0, 0, 255, 0, 255, 0, 255 } });
            _simulation.BeginRun("run", 1, colors);
            request.Sequence = 1;
            Assert.That(_simulation.Exchange(request).Queries[0].Values, Is.EqualTo(new[] { "#FF0000" }));
            request.Commands = new[] { Command("teleport", 300) };
            Assert.That(Send(request).Queries[0].Values, Is.EqualTo(new[] { "#00FF00" }));
            request.Commands = new[] { Command("visible", 0) };
            Assert.That(Send(request).Queries[0].Values, Is.Empty);
        }

        [Test]
        public void UpdateTargetsReplaceEachOtherAndStopAtTheDestinationBetweenExchanges()
        {
            var request = Begin(Actor(1, mode: "없음"));
            var target = Rate("update", 1, 1, 0, 0);
            target.TargetX = 30;
            target.TargetY = 40;
            target.TargetSpeed = 100;
            request.Commands = new[] { target };
            Send(request);
            _simulation.Tick(0.1);
            var actor = _simulation.Snapshot().Actors[0];
            Assert.That(actor.X, Is.EqualTo(6).Within(0.001));
            Assert.That(actor.Y, Is.EqualTo(8).Within(0.001));

            target.Generation++;
            target.TargetX = 6;
            target.TargetY = 7.5;
            Send(request);
            _simulation.Tick(0.1);
            _simulation.Tick(0.1);
            actor = _simulation.Snapshot().Actors[0];
            Assert.That(actor.X, Is.EqualTo(6).Within(0.001));
            Assert.That(actor.Y, Is.EqualTo(7.5).Within(0.001));
            Assert.That(actor.Heading, Is.Zero);
            Assert.That(_simulation.Snapshot().Completed, Is.Empty);
        }

        [Test]
        public void ReleasingAKeyImmediatelyClearsItsTarget()
        {
            var request = Begin(Actor(1, mode: "없음"));
            Accept("keydown", "위");
            var target = Rate("keyboard", _simulation.Snapshot().KeyboardGeneration, 1, 0, 0);
            target.TargetY = 100;
            target.TargetSpeed = 50;
            request.Commands = new[] { target };
            Send(request);
            _simulation.Tick(0.1);
            Accept("keyup", "위");
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].Y, Is.EqualTo(5).Within(0.001));
        }

        [Test]
        public void UpdateRatesSurviveTicksRejectOlderRevisionsAndKeepKeyboardIndependent()
        {
            var request = Begin(Actor(1, mode: "없음"));
            Accept("keydown", "오른쪽");
            var generation = _simulation.Snapshot().KeyboardGeneration;
            request.Commands = new[] { Rate("update", 1, 10, 100, 0), Rate("keyboard", generation, 11, 0, 100) };
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(10).Within(0.001));
            Assert.That(_simulation.Snapshot().Actors[0].Y, Is.EqualTo(10).Within(0.001));
            Accept("keyup", "오른쪽");
            request.Commands = new[] { Rate("update", 1, 9, -100, 0) };
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(20).Within(0.001));
            Assert.That(_simulation.Snapshot().Actors[0].Y, Is.EqualTo(10).Within(0.001));
            request.Commands = new[] { Rate("update", 2, 12, 0, 0), Rate("update", 1, 99, 100, 0) };
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(20).Within(0.001));
            request.Commands = new[] { Command("active", 0), Command("active", 1), Rate("update", 2, 100, 100, 0) };
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(20).Within(0.001));
            request.Commands = new[] { Rate("update", 4, 101, 100, 0) };
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(30).Within(0.001));
        }

        [Test]
        public void InvalidQueriesDoNotApplyTheirMovement()
        {
            var request = Begin(Actor(1));
            request.Commands = new[] { Command("teleport", 100) };
            request.Queries = new[] { new SimulationQuery { Id = "q1", ActorId = "actor-1", Kind = "invalid" } };
            Assert.Throws<BlackPyException>(() => Send(request));
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.Zero);
        }

        private SimulationExchangeRequest Begin(params PhysicsActorState[] actors)
        {
            _simulation.BeginRun("run", actors.Length);
            var request = Request(actors);
            _simulation.Exchange(request);
            return request;
        }

        private SimulationExchangeResult Send(SimulationExchangeRequest request)
        {
            request.Sequence++;
            return _simulation.Exchange(request);
        }

        private InputEvent Accept(string kind, string key = "")
        {
            var input = new InputEvent(new InputRequest { Kind = kind, Key = key });
            _simulation.Accept(input);
            return input;
        }

        private InputEvent AcceptPointer(string kind, string button, double x = 0)
        {
            var input = new InputEvent(new InputRequest { Kind = kind, Button = button, X = x });
            _simulation.Accept(input);
            return input;
        }

        private static SimulationExchangeRequest Request(params PhysicsActorState[] actors) => new()
        {
            RunId = "run", Sequence = 1, Ready = true, Actors = actors,
            Scene = new SceneState
            {
                Sprites = actors.Select(actor => new SpriteState
                {
                    Id = actor.Id, X = actor.X, Y = actor.Y, Width = actor.Width, Height = actor.Height,
                }).ToArray(),
            },
        };

        private static PhysicsActorState Actor(int index, double x = 0, double y = 0, string mode = "충돌만") => new()
        {
            Id = "actor-" + index, X = x, Y = y, Width = 40, Height = 40, Mode = mode,
        };

        private static SimulationCommand Command(string kind, double x = 0, double y = 0) => new()
        {
            Id = "actor-1", Kind = kind, X = x, Y = y,
        };

        private static SimulationCommand Motion(string token, double x, double y, double duration) => new()
        {
            Id = "actor-1", Kind = "motion", Token = token, X = x, Y = y, Duration = duration,
        };

        private static SimulationCommand Rate(string source, long generation, long revision, double x, double y) => new()
        {
            Id = "actor-1", Kind = "rate", Source = source, Generation = generation, Revision = revision, X = x, Y = y,
        };
    }
}
