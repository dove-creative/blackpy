using System;
using BlackThunder.BlackPy;
using NUnit.Framework;

namespace BlackThunder.BlackPy.Tests
{
    [TestFixture]
    public class WallContactTests
    {
        private PhysicsController _physics = null!;
        private SimulationController _simulation = null!;

        [SetUp]
        public void SetUp()
        {
            _physics = new PhysicsController();
            _simulation = new SimulationController();
        }

        [TearDown]
        public void TearDown()
        {
            _physics.EndRun();
            _simulation.EndRun();
        }

        [TestCase(-1000, 0, "left-wall", -380, 0)]
        [TestCase(1000, 0, "right-wall", 380, 0)]
        [TestCase(0, 1000, "top-wall", 0, 280)]
        [TestCase(0, -1000, "bottom-wall", 0, -280)]
        public void OrdinaryMovementStopsAtEachWallAndReportsItsIdentity(
            double x, double y, string wall, double expectedX, double expectedY)
        {
            var actor = Actor();
            _physics.BeginRun("run", 1);
            var result = Step(actor, 0, new PhysicsCommand { Id = actor.Id, Kind = "move", X = x, Y = y });
            Assert.That(result.X, Is.EqualTo(expectedX).Within(0.8));
            Assert.That(result.Y, Is.EqualTo(expectedY).Within(0.8));
            Assert.That(result.Contacts, Is.EqualTo(new[] { wall }));
        }

        [Test]
        public void CornerContactsEnterOnceRemainHeldAndExitTogether()
        {
            var request = Begin(Actor());
            request.Commands = new[] { Motion("horizontal", 1000, 0, 0), Motion("vertical", 0, 1000, 0) };
            var first = Send(request);
            Assert.That(first.Actors[0].Contacts, Is.EqualTo(new[] { "right-wall", "top-wall" }));
            Assert.That(first.Contacts, Has.Length.EqualTo(1));
            Assert.That(first.Contacts[0].Others, Is.EqualTo(new[] { "right-wall", "top-wall" }));
            request.ContactAck = first.Contacts[0].Sequence;
            request.Commands = Array.Empty<SimulationCommand>();
            for (int i = 0; i < 3; i++)
            {
                _simulation.Tick(0.1);
                var held = Send(request);
                Assert.That(held.Actors[0].Contacts, Has.Length.EqualTo(2));
                Assert.That(held.Contacts, Is.Empty);
            }
            request.Commands = new[] { Motion("away", -50, -50, 0) };
            var exited = Send(request);
            Assert.That(exited.Actors[0].Contacts, Is.Empty);
            Assert.That(exited.Contacts, Has.Length.EqualTo(1));
            Assert.That(exited.Contacts[0].Kind, Is.EqualTo("exit"));
            Assert.That(exited.Contacts[0].Others, Is.EqualTo(new[] { "right-wall", "top-wall" }));
        }

        [TestCase("없음", true, true)]
        [TestCase("충돌만", false, true)]
        [TestCase("충돌만", true, false)]
        public void DisabledCollisionHiddenAndInactiveObjectsDoNotReportWalls(
            string mode, bool visible, bool active)
        {
            var actor = Actor(380);
            actor.Mode = mode;
            actor.Visible = visible;
            actor.Active = active;
            _physics.BeginRun("run", 1);
            var result = Step(actor, 0);
            Assert.That(result.Contacts, Is.Empty);
            if (mode == "없음")
                Assert.That(Step(actor, 0, new PhysicsCommand
                {
                    Id = actor.Id, Kind = "move", X = 1000,
                }).X, Is.GreaterThan(400));
        }

        [Test]
        public void TriggersReportCrossedWallsWithoutChangingTheirPassThroughBehavior()
        {
            var actor = Actor();
            actor.Trigger = true;
            _physics.BeginRun("run", 1);
            var crossed = Step(actor, 0, new PhysicsCommand { Id = actor.Id, Kind = "move", X = 450 });
            Assert.That(crossed.X, Is.EqualTo(450));
            Assert.That(crossed.Contacts, Is.EqualTo(new[] { "right-wall" }));
            Assert.That(Step(actor, 0, new PhysicsCommand
            {
                Id = actor.Id, Kind = "move", X = -100,
            }).Contacts, Is.Empty);
        }

        [Test]
        public void PhysicalFlipReflectsDirectionAndLiveVelocityWhileShapeOnlyDoesNot()
        {
            var actor = Actor();
            actor.Mode = "물리";
            actor.Gravity = 0;
            actor.Heading = 30;
            _physics.BeginRun("run", 1);
            var first = Step(actor, 0.1, new PhysicsCommand { Id = actor.Id, Kind = "impulse", X = 1, Y = 2 });
            var reflected = Step(actor, 0.1, Flip("가로"));
            Assert.That(reflected.X, Is.EqualTo(first.X - 10).Within(0.02));
            Assert.That(reflected.Y, Is.EqualTo(first.Y + 20).Within(0.02));
            Assert.That(reflected.Heading, Is.EqualTo(150).Within(0.001));
            var shapeOnly = Step(actor, 0.1, Flip("세로", 0));
            Assert.That(shapeOnly.X, Is.EqualTo(reflected.X - 10).Within(0.02));
            Assert.That(shapeOnly.Y, Is.EqualTo(reflected.Y + 20).Within(0.02));
            Assert.That(shapeOnly.Heading, Is.EqualTo(150).Within(0.001));
            var vertical = Step(actor, 0.1, Flip("세로"));
            Assert.That(vertical.Y, Is.EqualTo(shapeOnly.Y - 20).Within(0.02));
            Assert.That(vertical.Heading, Is.EqualTo(210).Within(0.001));
        }

        [Test]
        public void FlipAtAPhysicalWallRestoresReflectedIncomingVelocityAfterTheSolverStopsIt()
        {
            var actor = Actor(370);
            actor.Mode = "물리";
            actor.Gravity = 0;
            _physics.BeginRun("run", 1);
            var impact = Step(actor, 0.1, new PhysicsCommand { Id = actor.Id, Kind = "impulse", X = 5 });
            Assert.That(impact.Contacts, Does.Contain("right-wall"));
            var bounced = Step(actor, 0.05, Flip("가로"));
            Assert.That(bounced.X, Is.LessThan(impact.X - 20));
            Assert.That(bounced.Contacts, Is.Empty);
        }

        [Test]
        public void TeleportingAwayFromAnImpactDoesNotRestoreItsCachedVelocityWhenFlipped()
        {
            var actor = Actor(370);
            actor.Mode = "물리";
            actor.Gravity = 0;
            _physics.BeginRun("run", 1);
            var impact = Step(actor, 0.1, new PhysicsCommand { Id = actor.Id, Kind = "impulse", X = 5 });
            Assert.That(impact.Contacts, Does.Contain("right-wall"));
            var result = Step(actor, 0.1,
                new PhysicsCommand { Id = actor.Id, Kind = "teleport" }, Flip("가로"));
            Assert.That(result.X, Is.Zero.Within(0.001));
            Assert.That(result.Contacts, Is.Empty);
        }

        [Test]
        public void FlipReflectsTheRemainingFiniteMotionWithoutChangingItsCompletionTime()
        {
            var request = Begin(Actor(350));
            request.Commands = new[] { Motion("moving", 100, 0, 1) };
            Send(request);
            for (int i = 0; i < 4; i++) _simulation.Tick(0.1);
            var impact = _simulation.Snapshot();
            Assert.That(impact.Actors[0].Contacts, Does.Contain("right-wall"));
            request.Commands = new[] { SimulationFlip("가로") };
            Send(request);
            for (int i = 0; i < 6; i++) _simulation.Tick(0.1);
            var finished = _simulation.Snapshot();
            Assert.That(finished.Actors[0].X, Is.EqualTo(impact.Actors[0].X - 60).Within(0.02));
            Assert.That(finished.Actors[0].Heading, Is.EqualTo(180));
            Assert.That(finished.Completed, Does.Contain("moving"));
            Assert.That(finished.Actors[0].Contacts, Is.Empty);
        }

        [Test]
        public void FlipReflectsExistingHeldRatesAndPendingRotation()
        {
            var request = Begin(Actor());
            var input = new InputEvent(new InputRequest { Kind = "keydown", Key = "오른쪽" });
            _simulation.Accept(input);
            var rotation = Motion("turn", 0, 0, 1);
            rotation.Rotation = 90;
            request.Commands = new[]
            {
                rotation,
                new SimulationCommand
                {
                    Id = "actor-1", Kind = "rate", X = 100, Source = "key:오른쪽", Generation = input.Generation,
                },
            };
            Send(request);
            _simulation.Tick(0.1);
            request.Commands = new[] { SimulationFlip("가로") };
            Send(request);
            _simulation.Tick(0.1);
            var result = _simulation.Snapshot().Actors[0];
            Assert.That(result.X, Is.EqualTo(0).Within(0.001));
            Assert.That(result.Heading, Is.EqualTo(162).Within(0.001));
        }

        [Test]
        public void DrawingHeadingOffsetSurvivesTheAuthoritativePhysicsScene()
        {
            var request = Begin(Actor());
            request.Scene.Sprites[0].DrawingHeadingOffset = 75;
            request.Commands = new[] { SimulationFlip("가로") };
            Send(request);
            _simulation.Tick(0.1);
            Assert.That(_simulation.Scene().Sprites[0].DrawingHeadingOffset, Is.EqualTo(75));
            Assert.That(_simulation.Scene().Sprites[0].Heading, Is.EqualTo(180));
            var scene = new SceneController();
            scene.BeginRun("run");
            scene.Submit(new SceneFrameRequest { RunId = "run", Scene = _simulation.Scene() });
            Assert.That(scene.State.Sprites[0].DrawingHeadingOffset, Is.EqualTo(75));
            request.Scene.Sprites[0].DrawingHeadingOffset = double.NaN;
            Assert.Throws<BlackPyException>(() => Send(request));
        }

        [TestCase("왼쪽_벽")]
        [TestCase("오른쪽_벽")]
        [TestCase("위쪽_벽")]
        [TestCase("아래쪽_벽")]
        public void StageWallNamesCannotBeAssignedToActors(string name)
        {
            using var project = new ProjectTestDirectory();
            project.Definition.Actors[0].Name = name;
            project.SaveDefinition();
            Assert.Throws<BlackPyException>(() => ProjectLoader.ReadDefinition(project.Path));
        }

        private PhysicsActorResult Step(PhysicsActorState actor, double delta, params PhysicsCommand[] commands) =>
            _physics.Step(new PhysicsStepRequest
            {
                RunId = "run", DeltaTime = delta, Actors = new[] { actor }, Commands = commands,
            }).Actors[0];

        private SimulationExchangeRequest Begin(PhysicsActorState actor)
        {
            _simulation.BeginRun("run", 1);
            var request = new SimulationExchangeRequest
            {
                RunId = "run", Ready = true, Actors = new[] { actor },
                Scene = new SceneState
                {
                    Sprites = new[]
                    {
                        new SpriteState { Id = actor.Id, X = actor.X, Width = actor.Width, Height = actor.Height },
                    },
                },
            };
            Send(request);
            return request;
        }

        private SimulationExchangeResult Send(SimulationExchangeRequest request)
        {
            request.Sequence++;
            return _simulation.Exchange(request);
        }

        private static PhysicsActorState Actor(double x = 0) => new()
        {
            Id = "actor-1", X = x, Width = 40, Height = 40,
        };

        private static PhysicsCommand Flip(string axis, double physical = 1) => new()
        {
            Id = "actor-1", Kind = "flip", Mode = axis, X = physical,
        };

        private static SimulationCommand SimulationFlip(string axis) => new()
        {
            Id = "actor-1", Kind = "flip", Mode = axis, X = 1,
        };

        private static SimulationCommand Motion(string token, double x, double y, double duration) => new()
        {
            Id = "actor-1", Kind = "motion", Token = token, X = x, Y = y, Duration = duration,
        };
    }
}
