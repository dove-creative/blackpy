using System;
using System.IO;
using System.Linq;
using System.Text.Json;
using BlackThunder.BlackPy;
using NUnit.Framework;

namespace BlackThunder.BlackPy.Tests
{
    [TestFixture]
    public class ObjectLifecycleTests
    {
        private SimulationController _simulation = null!;
        private long _sequence;

        [SetUp]
        public void SetUp()
        {
            _simulation = new SimulationController();
            _sequence = 0;
        }

        [TearDown]
        public void TearDown() => _simulation.EndRun();

        [Test]
        public void AddingAndRemovingClonesPreservesLiveVelocityPoseAndPendingMotion()
        {
            var original = Actor("actor-1", -100);
            original.Mode = "물리";
            original.Gravity = 0;
            _simulation.BeginRun("run", 1);
            Send(new[] { original }, Command("actor-1", "impulse", 1), Motion("actor-1", "pending", 100, 1));
            _simulation.Tick(0.1);
            var first = _simulation.Snapshot().Actors[0].X;
            Assert.That(first, Is.EqualTo(-80).Within(0.02));

            var clone = Actor("clone-1", 200);
            var added = Send(new[] { original, clone });
            Assert.That(added.Actors[0].X, Is.EqualTo(first).Within(0.001),
                "The stale Python pose must not replace it.");
            Assert.That(added.Actors.Single(actor => actor.Id == "clone-1").X, Is.EqualTo(200));
            _simulation.Tick(0.1);
            var second = _simulation.Snapshot().Actors[0].X;
            Assert.That(second - first, Is.EqualTo(20).Within(0.02));

            Send(new[] { original });
            _simulation.Tick(0.1);
            var result = _simulation.Snapshot();
            Assert.That(result.Actors, Has.Length.EqualTo(1));
            Assert.That(result.Actors[0].X - second, Is.EqualTo(20).Within(0.02));
            Assert.That(result.Completed, Is.Empty);
        }

        [Test]
        public void DeletingAnActorReleasesItsPointerMotionAndContactsWithoutResurrectingOnReplay()
        {
            var first = Actor("actor-1");
            var second = Actor("actor-2");
            first.Trigger = true;
            second.Trigger = true;
            _simulation.BeginRun("run", 2);
            Send(new[] { first, second });
            var pointer = new InputEvent(new InputRequest { Kind = "pointerdown" });
            _simulation.Accept(pointer);
            Assert.That(pointer.TargetId, Is.EqualTo("actor-2"));
            var pending = Request(new[] { first, second }, Motion("actor-2", "deleted-motion", 100, 1));
            _simulation.Exchange(pending);
            var result = Send(new[] { first });

            Assert.That(result.Actors.Select(actor => actor.Id), Is.EqualTo(new[] { "actor-1" }));
            Assert.That(result.PointerId, Is.Null);
            Assert.That(result.PointerGeneration, Is.GreaterThan(pointer.Generation));
            Assert.That(result.Completed, Does.Contain("deleted-motion"));
            Assert.That(result.Contacts.Any(contact => contact.Id == "actor-1" && contact.Kind == "exit"
                && contact.Others.SequenceEqual(new[] { "actor-2" })), Is.True);
            Assert.That(result.Contacts.Any(contact => contact.Id == "actor-2"), Is.False);
            Assert.That(result.Actors[0].Contacts, Is.Empty);
            Assert.That(_simulation.Exchange(pending).Actors, Has.Length.EqualTo(1));
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.Zero);
            Assert.That(_simulation.Scene().Sprites, Has.Length.EqualTo(1));
        }

        [Test]
        public void InactivePrototypeCannotFallBlockMovementBeClickedOrAppear()
        {
            var prototype = Actor("actor-1");
            prototype.Active = false;
            prototype.Mode = "물리";
            var mover = Actor("actor-2", -100);
            _simulation.BeginRun("run", 2);
            Send(new[] { prototype, mover });
            var pointer = new InputEvent(new InputRequest { Kind = "pointerdown" });
            _simulation.Accept(pointer);
            Assert.That(pointer.TargetId, Is.EqualTo("background"));
            Send(new[] { prototype, mover }, Motion("actor-2", "pass-through", 200, 0));
            _simulation.Tick(0.1);
            var result = _simulation.Snapshot();
            Assert.That(result.Actors[0].Y, Is.Zero);
            Assert.That(result.Actors[1].X, Is.EqualTo(100).Within(0.001));
            Assert.That(result.Actors[0].Contacts, Is.Empty);
            Assert.That(_simulation.Scene().Sprites[0].Active, Is.False);
            Assert.That(_simulation.Scene().Sprites[0].Visible, Is.False);

            Send(new[] { prototype, mover }, Command("actor-1", "active", 1));
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].Y, Is.LessThan(-4));
            Assert.That(_simulation.Scene().Sprites[0].Active, Is.True);
            Assert.That(_simulation.Scene().Sprites[0].Visible, Is.True);
        }

        [Test]
        public void DeactivationCancelsMotionRatesAndVelocityButReactivationAllowsNewMotion()
        {
            var original = Actor("actor-1");
            original.Mode = "물리";
            original.Gravity = 0;
            _simulation.BeginRun("run", 1);
            Send(new[] { original });
            var key = new InputEvent(new InputRequest { Kind = "keydown", Key = "오른쪽" });
            _simulation.Accept(key);
            Send(new[] { original }, Command("actor-1", "impulse", 1), Motion("actor-1", "old", 100, 1),
                new SimulationCommand
                {
                    Id = "actor-1", Kind = "rate", X = 50, Source = "key:오른쪽", Generation = key.Generation,
                });
            _simulation.Tick(0.1);
            var before = _simulation.Snapshot().Actors[0].X;
            var disabled = Send(new[] { original }, Command("actor-1", "active", 0));
            Assert.That(disabled.Completed, Does.Contain("old"));
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(before).Within(0.001));
            Send(new[] { original }, Command("actor-1", "active", 1));
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(before).Within(0.001));
            Send(new[] { original }, Motion("actor-1", "new", 30, 0.1));
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(before + 30).Within(0.001));
            Assert.That(_simulation.Snapshot().Completed, Does.Contain("new"));
        }

        [Test]
        public void RapidActivationCycleCancelsOldMotionAndPreservesIndependentVisibility()
        {
            var original = Actor("actor-1");
            _simulation.BeginRun("run", 1);
            Send(new[] { original }, Motion("actor-1", "old", 100, 1));
            Send(new[] { original }, Command("actor-1", "visible", 0), Command("actor-1", "active", 0),
                Command("actor-1", "active", 1), Motion("actor-1", "new", 10, 0.1));
            _simulation.Tick(0.1);
            Assert.That(_simulation.Snapshot().Actors[0].X, Is.EqualTo(10).Within(0.001));
            Assert.That(_simulation.Snapshot().Completed, Is.EquivalentTo(new[] { "old", "new" }));
            Assert.That(_simulation.Scene().Sprites[0].Active, Is.True);
            Assert.That(_simulation.Scene().Sprites[0].Visible, Is.False);
            Send(new[] { original }, Command("actor-1", "visible", 1));
            Assert.That(_simulation.Scene().Sprites[0].Visible, Is.True);
        }

        [Test]
        public void InvalidMembershipDoesNotMutateTheLiveSceneAndDeletedIdsCannotBeReused()
        {
            var original = Actor("actor-1");
            _simulation.BeginRun("run", 1);
            var invalidInitial = Request(new[] { Actor("clone-1") });
            Assert.Throws<BlackPyException>(() => _simulation.Exchange(invalidInitial));
            _sequence--;
            Send(new[] { original });
            var invalid = Request(new[] { original, Actor("clone-0") });
            Assert.Throws<BlackPyException>(() => _simulation.Exchange(invalid));
            Assert.That(_simulation.Scene().Sprites.Select(sprite => sprite.Id),
                Is.EqualTo(new[] { "actor-1" }));
            _sequence--;
            Send(Array.Empty<PhysicsActorState>());
            var reuse = Request(new[] { original });
            Assert.Throws<BlackPyException>(() => _simulation.Exchange(reuse));
            Assert.That(_simulation.Snapshot().Actors, Is.Empty);
        }

        [Test]
        public void RestartRemovesClonesRestoresPrototypeStateAndRejectsPreviousRun()
        {
            var original = Actor("actor-1");
            original.Active = false;
            _simulation.BeginRun("run", 1);
            Send(new[] { original });
            var previous = Request(new[] { original, Actor("clone-1", 100) });
            _simulation.Exchange(previous);
            _simulation.BeginRun("next", 1);
            var next = Request(new[] { original });
            next.RunId = "next";
            next.Sequence = 1;
            _simulation.Exchange(next);
            Assert.That(_simulation.Scene().Sprites, Has.Length.EqualTo(1));
            Assert.That(_simulation.Scene().Sprites[0].Active, Is.False);
            Assert.That(_simulation.Snapshot().Contacts, Is.Empty);
            Assert.That(Assert.Throws<BlackPyException>(() => _simulation.Exchange(previous))!.StatusCode,
                Is.EqualTo(409));
        }

        [Test]
        public void ProjectActivationDefaultsOnAndFalseSurvivesSerialization()
        {
            using var project = new ProjectTestDirectory();
            Assert.That(ProjectLoader.ReadDefinition(project.Path).Actors[0].Active, Is.True);
            project.Definition.Actors[0].Active = false;
            project.SaveDefinition();
            var definition = ProjectLoader.ReadDefinition(project.Path);
            Assert.That(definition.Actors[0].Active, Is.False);
            using var json = JsonDocument.Parse(JsonSerializer.Serialize(definition, StateMessage.JsonOptions));
            Assert.That(json.RootElement.GetProperty("actors")[0].GetProperty("active").GetBoolean(), Is.False);
            var filename = Path.Combine(project.Path, "project.json");
            File.WriteAllText(filename,
                File.ReadAllText(filename).Replace("\"active\":false", "\"active\":\"false\""));
            Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path));
        }

        [Test]
        public void DirectSceneSubmissionSuppressesInactiveSpritesAndCopiesActivity()
        {
            var scene = new SceneController();
            scene.BeginRun("run");
            var frame = new SceneFrameRequest
            {
                RunId = "run", Scene = new SceneState
                {
                    Sprites = new[] { new SpriteState { Id = "actor-1", Active = false } },
                },
            };
            scene.Submit(frame);
            frame.Scene.Sprites[0].Active = true;
            Assert.That(scene.State.Sprites[0].Active, Is.False);
            Assert.That(scene.State.Sprites[0].Visible, Is.False);
            scene.Submit(frame);
            Assert.That(scene.State.Sprites[0].Visible, Is.True);
        }

        private SimulationExchangeResult Send(PhysicsActorState[] actors, params SimulationCommand[] commands) =>
            _simulation.Exchange(Request(actors, commands));

        private SimulationExchangeRequest Request(PhysicsActorState[] actors, params SimulationCommand[] commands) => new()
        {
            RunId = "run", Sequence = ++_sequence, Ready = true, Actors = actors, Commands = commands,
            Scene = new SceneState
            {
                Sprites = actors.Select(actor => new SpriteState
                {
                    Id = actor.Id, X = actor.X, Y = actor.Y, Width = actor.Width, Height = actor.Height,
                    Active = actor.Active, Visible = actor.Visible,
                }).ToArray(),
            },
        };

        private static PhysicsActorState Actor(string id, double x = 0) => new()
        {
            Id = id, X = x, Width = 40, Height = 40,
        };

        private static SimulationCommand Command(string id, string kind, double x = 0) => new()
        {
            Id = id, Kind = kind, X = x,
        };

        private static SimulationCommand Motion(string id, string token, double x, double duration) => new()
        {
            Id = id, Kind = "motion", Token = token, X = x, Duration = duration,
        };
    }
}
