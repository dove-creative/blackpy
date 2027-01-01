using System;
using System.Collections.Generic;
using System.Numerics;
using BlackThunder.UniEngine.Objects;
using BlackThunder.UniEngine.SpatialSystem;
using BlackThunder.UniEngine.SpatialSystem.Rapier;

namespace BlackThunder.BlackPy
{
    /// <summary>Owns the session's physical space, advanced by Python's ordered commands and elapsed time.</summary>
    public class PhysicsController
    {
        // Internal
        private const double UnitsPerMeter = 100;
        private const double TimeStep = 1.0 / 120;
        // Shapes this close count as touching, and a commanded move passes edges that stick out less than this.
        private const float ContactTolerance = 0.0075f;
        private const float Friction = 0.6f;
        // The solver may leave a speed this small, in either direction, on a body that a wall stopped.
        private const float StoppedSpeed = 1e-3f;
        private const uint ActorLayer = 1U;
        private const uint BoundaryLayer = 2U;
        // Falling bodies catch on the seams between tiles, so for them the ground stands in for the tiles it joins.
        private const uint TileLayer = 4U;
        private const uint GroundLayer = 8U;
        // How many steps something that has moved stays still before it becomes ground again.
        private const int StepsUntilStill = 60;
        private static readonly string[] _wallIds = { "left-wall", "right-wall", "top-wall", "bottom-wall" };
        private readonly Dictionary<string, Actor> _actors = new(StringComparer.Ordinal);
        private string? _runId;
        private int _actorCount;
        private bool _dynamicActors;
        private PhysicalAgency2DRapier? _agency;
        private PhysicalSpace2D? _space;
        private bool _settingsChanged;
        private readonly List<Ground> _grounds = new();
        private bool _groundChanged;
        private double _remainder;

        private class Actor
        {
            public readonly RigidbodyHandle2D Body;
            public readonly BoxCollider2D Collider;
            public readonly HashSet<Actor> Touching = new();
            public int Order;
            public bool Moved = true;
            public int StillSteps = StepsUntilStill;
            public Ground? Ground;
            public string Id = "";
            public string Mode = "충돌만";
            public bool Visible = true;
            public bool Active = true;
            public double Mass;
            public double Gravity = 1;
            public double Width;
            public double Height;
            public double X;
            public double Y;
            public double Heading;
            public bool Trigger;
            public Vector2 IncomingVelocity;
            public Vector2 WallVelocity;
            public bool Enabled => Active && Visible && Mode != "없음";
            public bool Solid => Enabled && !Trigger;
            public bool IsGround => Solid && Mode == "충돌만" && StillSteps >= StepsUntilStill;

            public Actor(RigidbodyHandle2D body, BoxCollider2D collider)
            {
                Body = body;
                Collider = collider;
            }
        }

        // One shape over actors that touch each other.
        private class Ground
        {
            public readonly HashSet<Actor> Tiles;
            public CompositeCollider2D? Collider;

            public Ground(HashSet<Actor> tiles) => Tiles = tiles;
        }


        // Content --------------------
        // Run lifetime
        public void BeginRun(string runId, int actorCount, bool dynamicActors = false)
        {
            if (string.IsNullOrEmpty(runId) || actorCount < 0 || actorCount > StageLimits.MaximumActors)
                throw Invalid("물리 실행과 캐릭터 수를 확인해 주세요.");

            EndRun();
            _agency = new PhysicalAgency2DRapier();
            _space = new PhysicalSpace2D { Gravity = new Vector2(0, -9.8f), ContactMargin = ContactTolerance };
            _space.Connect(_agency);
            _runId = runId;
            _actorCount = actorCount;
            _dynamicActors = dynamicActors;
            AddBoundary(-4.5f, 0, 0.5f, 4);
            AddBoundary(4.5f, 0, 0.5f, 4);
            AddBoundary(0, -3.5f, 5, 0.5f);
            AddBoundary(0, 3.5f, 5, 0.5f);
        }

        public PhysicsStepResult Step(PhysicsStepRequest request)
        {
            if (_runId == null || request == null || request.RunId != _runId)
                throw new BlackPyException(409, "끝났거나 다른 실행의 물리 요청입니다.");

            Validate(request);
            if (_dynamicActors)
            {
                var retained = new HashSet<string>(StringComparer.Ordinal);
                foreach (var state in request.Actors) retained.Add(state.Id);
                foreach (var id in new List<string>(_actors.Keys))
                {
                    if (retained.Contains(id)) continue;
                    Remove(_actors[id]);
                }
            }
            foreach (PhysicsActorState state in request.Actors) Synchronize(state);
            foreach (PhysicsCommand command in request.Commands) Apply(command);

            _remainder += request.DeltaTime;

            while (_remainder + 1e-12 >= TimeStep)
            {
                foreach (var actor in _actors.Values)
                    if (actor.Mode == "물리" && actor.Enabled) actor.IncomingVelocity = actor.Body.LinearVelocity;
                CountStillSteps();
                ApplySettings();
                _space!.Update((float)TimeStep);
                foreach (var actor in _actors.Values)
                {
                    if (actor.Mode != "물리" || !actor.Enabled) continue;
                    ReadPosition(actor);
                    RememberWallImpact(actor);
                }
                _remainder -= TimeStep;
            }

            return Snapshot();
        }

        public void EndRun()
        {
            // The space releases its bodies, and the agency then frees the native world.
            _space?.Dispose();
            _agency?.Dispose();
            _space = null;
            _agency = null;
            _settingsChanged = false;
            _grounds.Clear();
            _groundChanged = false;
            _runId = null;
            _actorCount = 0;
            _dynamicActors = false;
            _remainder = 0;
            _actors.Clear();
        }

        // Bodies and configuration
        private void AddBoundary(float x, float y, float halfWidth, float halfHeight)
        {
            var boundary = _space!.CreateBoxCollider(this, new Vector2(halfWidth * 2, halfHeight * 2),
                new Transform2D(new Vector2(x, y), 0), layers: BoundaryLayer);
            boundary.Friction = Friction;
            _settingsChanged = true;
        }

        private void Remove(Actor actor)
        {
            Disturb(actor);
            foreach (var other in actor.Touching) other.Touching.Remove(actor);
            actor.Body.Dispose();
            _actors.Remove(actor.Id);
        }

        // Enabling and trigger settings only reach the engine in an update or a refresh.
        private void ApplySettings()
        {
            if (_groundChanged) JoinGround();
            if (_settingsChanged) Refresh();
        }

        private void Refresh()
        {
            _settingsChanged = false;
            _space!.Refresh();
        }

        private void Synchronize(PhysicsActorState state)
        {
            var created = !_actors.TryGetValue(state.Id, out var actor);

            if (created)
            {
                var body = _space!.CreateBody(state.Id, BodyType2D.Kinematic,
                    new Transform2D(Vector(state.X, state.Y), (float)Normalize(state.Heading)));
                body.FreezeRotation = true;
                var collider = body.CreateBoxCollider(Size(state), layers: ActorLayer);
                collider.Friction = Friction;
                actor = new Actor(body, collider)
                {
                    Id = state.Id,
                    X = state.X,
                    Y = state.Y,
                    Width = state.Width,
                    Height = state.Height,
                    Heading = Normalize(state.Heading),
                };

                _actors.Add(state.Id, actor);
                _groundChanged = true;
            }

            var changedMode = actor!.Mode != state.Mode;
            var changedVisibility = actor.Visible != state.Visible;
            var changedActivity = actor.Active != state.Active;
            var resized = actor.Width != state.Width || actor.Height != state.Height;
            var changedTrigger = actor.Trigger != state.Trigger;

            if (!created && actor.Mode == "물리") ReadPosition(actor);

            if (resized || changedMode || changedTrigger || changedVisibility || changedActivity) Disturb(actor);
            if (resized)
            {
                actor.Collider.Size = Size(state);
                actor.Width = state.Width;
                actor.Height = state.Height;
            }

            if (created || changedMode)
            {
                actor.Body.BodyType = state.Mode == "물리" ? BodyType2D.Dynamic : BodyType2D.Kinematic;
                actor.Body.ContinuousDetection = state.Mode == "물리";
                actor.Collider.Masks = state.Mode == "물리" ? ~TileLayer : ~GroundLayer;
                _settingsChanged = true;
            }

            if (created || changedMode || changedVisibility || changedActivity)
            {
                actor.Body.LinearVelocity = Vector2.Zero;
                actor.WallVelocity = Vector2.Zero;
            }

            actor.Mode = state.Mode;
            actor.Visible = state.Visible;
            actor.Active = state.Active;
            actor.Trigger = state.Trigger;

            if (created || actor.Mass != state.Mass) actor.Body.Mass = (float)state.Mass;
            actor.Mass = state.Mass;
            if (actor.Gravity != state.Gravity)
            {
                actor.Gravity = state.Gravity;
                actor.Body.GravityScale = (float)state.Gravity;
            }

            if (created || changedTrigger)
            {
                actor.Collider.IsTrigger = state.Trigger;
                _settingsChanged = true;
            }
            if (created || actor.Body.Enabled != actor.Enabled)
            {
                actor.Body.Enabled = actor.Enabled;
                _settingsChanged = true;
            }
            if (created || changedMode || resized || changedTrigger) SetPosition(actor, actor.X, actor.Y);
        }

        // Ground
        // What moves or changes is no ground until it has stayed still for a while.
        private void Disturb(Actor actor)
        {
            actor.Moved = true;
            actor.StillSteps = 0;
            if (actor.Ground != null) _groundChanged = true;
        }

        private void CountStillSteps()
        {
            foreach (var actor in _actors.Values)
                if (actor.StillSteps < StepsUntilStill && ++actor.StillSteps == StepsUntilStill && actor.IsGround)
                    _groundChanged = true;
        }

        private void JoinGround()
        {
            _groundChanged = false;
            FindContacts();
            var grounds = new List<HashSet<Actor>>();
            var visited = new HashSet<Actor>();
            foreach (var actor in _actors.Values)
            {
                if (!actor.IsGround || !visited.Add(actor)) continue;
                var tiles = new HashSet<Actor>();
                var pending = new Stack<Actor>();
                pending.Push(actor);
                while (pending.TryPop(out var tile))
                {
                    tiles.Add(tile);
                    foreach (var other in tile.Touching)
                        if (other.IsGround && visited.Add(other)) pending.Push(other);
                }
                // A tile alone has no seams.
                if (tiles.Count > 1) grounds.Add(tiles);
            }

            for (int i = _grounds.Count - 1; i >= 0; i--)
            {
                var ground = _grounds[i];
                if (grounds.RemoveAll(ground.Tiles.SetEquals) > 0) continue;
                foreach (var tile in ground.Tiles)
                {
                    tile.Ground = null;
                    if (tile.Body.IsValid) tile.Collider.Layers = ActorLayer;
                }
                ground.Collider!.Dispose();
                _grounds.RemoveAt(i);
            }

            foreach (var tiles in grounds)
            {
                var ground = new Ground(tiles);
                var parts = new List<CompositePart2D>();
                foreach (var tile in tiles)
                {
                    parts.Add(CompositePart2D.Box(Vector(tile.Width, tile.Height), Vector(tile.X, tile.Y),
                        (float)tile.Heading));
                    tile.Ground = ground;
                    tile.Collider.Layers = TileLayer;
                }
                ground.Collider = _space!.CreateCompositeCollider(ground, parts, layers: GroundLayer);
                ground.Collider.Friction = Friction;
                _grounds.Add(ground);
            }
            _settingsChanged = true;
        }

        private static Vector2 Size(PhysicsActorState state) => Vector(state.Width, state.Height);

        // Ordered commands
        private void Apply(PhysicsCommand command)
        {
            var actor = _actors[command.Id];

            switch (command.Kind)
            {
                case "move":
                    if (!actor.Active) break;
                    Rotate(actor, command.Rotation);
                    var radians = actor.Heading * Math.PI / 180;
                    Move(actor, command.X + Math.Cos(radians) * command.Forward,
                        command.Y + Math.Sin(radians) * command.Forward);
                    break;
                case "heading":
                    actor.Heading = Normalize(command.X);
                    SetPosition(actor, actor.X, actor.Y);
                    break;
                case "teleport":
                    SetPosition(actor, command.X, command.Y);
                    break;
                case "impulse":
                    if (actor.Mode != "물리" || !actor.Enabled) break;
                    ApplySettings();
                    actor.Body.AddForce(new Vector2((float)command.X, (float)command.Y), ForceMode2D.Impulse);
                    break;
                case "stop":
                    actor.Body.LinearVelocity = Vector2.Zero;
                    actor.WallVelocity = Vector2.Zero;
                    break;
                case "flip":
                    if (command.X == 1) Flip(actor, command.Mode == "가로");
                    break;
                default:
                    var state = new PhysicsActorState
                    {
                        Id = actor.Id,
                        X = actor.X,
                        Y = actor.Y,
                        Width = actor.Width,
                        Height = actor.Height,
                        Mode = actor.Mode,
                        Mass = actor.Mass,
                        Gravity = actor.Gravity,
                        Visible = actor.Visible,
                        Active = actor.Active,
                        Heading = actor.Heading,
                        Trigger = actor.Trigger,
                    };

                    ApplyConfiguration(state, command);
                    Synchronize(state);
                    break;
            }
        }

        private static void ApplyConfiguration(PhysicsActorState state, PhysicsCommand command)
        {
            switch (command.Kind)
            {
                case "mode":
                    state.Mode = command.Mode;
                    state.Trigger = command.Trigger;
                    break;
                case "mass":
                    state.Mass = command.X;
                    break;
                case "gravity":
                    state.Gravity = command.X;
                    break;
                case "visible":
                    if (command.X != 0 && command.X != 1)
                        throw Invalid("가시성은 0 또는 1이어야 합니다.");
                    state.Visible = command.X == 1;
                    break;
                case "active":
                    if (command.X != 0 && command.X != 1)
                        throw Invalid("활성화 상태는 0 또는 1이어야 합니다.");
                    state.Active = command.X == 1;
                    break;
                case "resize":
                    state.Width = command.X;
                    state.Height = command.Y;
                    break;
                case "flip":
                    if ((command.Mode != "가로" && command.Mode != "세로") || (command.X != 0 && command.X != 1))
                        throw Invalid("뒤집기는 가로 또는 세로 방향과 올바른 반사 옵션이 필요합니다.");
                    break;
            }
        }

        private void Flip(Actor actor, bool horizontal)
        {
            if (actor.Mode == "물리") ReadPosition(actor);
            var velocity = actor.Body.LinearVelocity;
            actor.Heading = Normalize(horizontal ? 180 - actor.Heading : -actor.Heading);
            if (horizontal)
            {
                var impact = MatchingWall(actor, actor.WallVelocity.X, true) ? actor.WallVelocity.X : 0;
                velocity.X = ReflectedVelocity(velocity.X, impact);
                actor.WallVelocity.X = 0;
            }
            else
            {
                var impact = MatchingWall(actor, actor.WallVelocity.Y, false) ? actor.WallVelocity.Y : 0;
                velocity.Y = ReflectedVelocity(velocity.Y, impact);
                actor.WallVelocity.Y = 0;
            }
            SetPosition(actor, actor.X, actor.Y);
            actor.Body.LinearVelocity = velocity;
        }

        private static float ReflectedVelocity(float current, float incoming) =>
            -((current * incoming >= 0 || Math.Abs(current) < StoppedSpeed) && Math.Abs(current) < Math.Abs(incoming) ? incoming : current);

        private static bool MatchingWall(Actor actor, float incoming, bool horizontal) => incoming != 0
            && TouchesWall(actor, horizontal
                ? incoming < 0 ? "left-wall" : "right-wall"
                : incoming < 0 ? "bottom-wall" : "top-wall");

        private static void RememberWallImpact(Actor actor)
        {
            var velocity = actor.Body.LinearVelocity;
            var left = TouchesWall(actor, "left-wall");
            var right = TouchesWall(actor, "right-wall");
            var top = TouchesWall(actor, "top-wall");
            var bottom = TouchesWall(actor, "bottom-wall");
            if (!MatchingWall(actor, actor.WallVelocity.X, true)) actor.WallVelocity.X = 0;
            if (actor.WallVelocity.X == 0 && Math.Abs(velocity.X) < Math.Abs(actor.IncomingVelocity.X)
                && ((left && actor.IncomingVelocity.X < 0) || (right && actor.IncomingVelocity.X > 0)))
                actor.WallVelocity.X = actor.IncomingVelocity.X;
            if (!MatchingWall(actor, actor.WallVelocity.Y, false)) actor.WallVelocity.Y = 0;
            if (actor.WallVelocity.Y == 0 && Math.Abs(velocity.Y) < Math.Abs(actor.IncomingVelocity.Y)
                && ((bottom && actor.IncomingVelocity.Y < 0) || (top && actor.IncomingVelocity.Y > 0)))
                actor.WallVelocity.Y = actor.IncomingVelocity.Y;
        }

        private void Move(Actor actor, double x, double y)
        {
            if (actor.Mode == "물리") ReadPosition(actor);
            var fraction = 1.0f;

            if (actor.Solid && (x != 0 || y != 0))
            {
                ApplySettings();
                fraction = actor.Body.CastMove(Vector(x, y)).Fraction;
            }

            SetPosition(actor, actor.X + x * fraction, actor.Y + y * fraction);
        }

        private void Rotate(Actor actor, double degrees)
        {
            if (degrees == 0) return;
            if (actor.Mode == "물리") ReadPosition(actor);
            var fraction = 1.0f;

            if (actor.Solid)
            {
                ApplySettings();
                // Once a full turn is clear, additional full turns have the same swept geometry.
                var sweep = Math.CopySign(Math.Min(Math.Abs(degrees), 360), degrees);
                fraction = actor.Body.CastRotate((float)sweep).Fraction;
                if (fraction < 1) degrees = sweep * fraction;
            }

            actor.Heading = Normalize(actor.Heading + degrees);
            if (actor.Solid) Place(actor);
            else SetPosition(actor, actor.X, actor.Y);
        }

        private static double Normalize(double degrees) => (degrees % 360 + 360) % 360;

        private void SetPosition(Actor actor, double x, double y)
        {
            if (actor.Solid)
            {
                var radians = actor.Heading * Math.PI / 180;
                var halfWidth = (Math.Abs(Math.Cos(radians)) * actor.Width
                    + Math.Abs(Math.Sin(radians)) * actor.Height) / 2;
                var halfHeight = (Math.Abs(Math.Sin(radians)) * actor.Width
                    + Math.Abs(Math.Cos(radians)) * actor.Height) / 2;
                x = Math.Clamp(x, Math.Min(0, -400 + halfWidth), Math.Max(0, 400 - halfWidth));
                y = Math.Clamp(y, Math.Min(0, -300 + halfHeight), Math.Max(0, 300 - halfHeight));
            }

            actor.X = x;
            actor.Y = y;
            Place(actor);
        }

        private void Place(Actor actor)
        {
            var pose = new Transform2D(Vector(actor.X, actor.Y), (float)actor.Heading);
            if (pose == actor.Body.Pose) return;
            actor.Body.Pose = pose;
            Disturb(actor);
        }

        // Results and contacts
        private PhysicsStepResult Snapshot()
        {
            var results = new PhysicsActorResult[_actors.Count];
            var actors = new List<Actor>(_actors.Values);

            for (int i = 0; i < results.Length; i++)
            {
                var actor = _dynamicActors ? actors[i] : _actors["actor-" + (i + 1)];
                if (actor.Mode == "물리") ReadPosition(actor);
                actor.Order = i;
                results[i] = new PhysicsActorResult
                    { Id = actor.Id, X = actor.X, Y = actor.Y, Heading = actor.Heading };
            }

            FindContacts();
            for (int i = 0; i < results.Length; i++)
            {
                var actor = _actors[results[i].Id];
                if (!actor.Enabled) continue;

                var touching = new List<Actor>(actor.Touching);
                touching.Sort((first, second) => first.Order.CompareTo(second.Order));
                var contacts = touching.ConvertAll(other => other.Id);
                foreach (var wall in _wallIds)
                    if (TouchesWall(actor, wall)) contacts.Add(wall);
                results[i].Contacts = contacts.ToArray();
            }
            return new PhysicsStepResult { Actors = results };
        }

        // Only what moved can gain or lose a contact, so still scenery costs nothing.
        private void FindContacts()
        {
            if (_settingsChanged) Refresh();
            foreach (var actor in _actors.Values)
            {
                if (!actor.Moved) continue;
                actor.Moved = false;
                foreach (var other in actor.Touching) other.Touching.Remove(actor);
                actor.Touching.Clear();
                if (!actor.Enabled) continue;

                foreach (var collider in _space!.OverlapCollider(actor.Collider, ContactTolerance,
                    new SpatialQueryFilter(ActorLayer | TileLayer)))
                {
                    var other = _actors[(string)collider.Subject];
                    actor.Touching.Add(other);
                    other.Touching.Add(actor);
                }
            }
        }

        private static bool TouchesWall(Actor actor, string wall)
        {
            var radians = actor.Heading * Math.PI / 180;
            var halfWidth = (Math.Abs(Math.Cos(radians)) * actor.Width
                + Math.Abs(Math.Sin(radians)) * actor.Height) / 2;
            var halfHeight = (Math.Abs(Math.Sin(radians)) * actor.Width
                + Math.Abs(Math.Cos(radians)) * actor.Height) / 2;
            var tolerance = ContactTolerance * UnitsPerMeter;
            return wall switch
            {
                "left-wall" => actor.X - halfWidth <= -400 + tolerance,
                "right-wall" => actor.X + halfWidth >= 400 - tolerance,
                "top-wall" => actor.Y + halfHeight >= 300 - tolerance,
                "bottom-wall" => actor.Y - halfHeight <= -300 + tolerance,
                _ => false,
            };
        }

        private static void ReadPosition(Actor actor)
        {
            var position = actor.Body.Position;
            var x = position.X * UnitsPerMeter;
            var y = position.Y * UnitsPerMeter;
            if (x == actor.X && y == actor.Y) return;
            actor.X = x;
            actor.Y = y;
            actor.Moved = true;
        }

        private static Vector2 Vector(double x, double y) =>
            new((float)(x / UnitsPerMeter), (float)(y / UnitsPerMeter));

        // Validation
        internal void Validate(PhysicsStepRequest request)
        {
            ValidateNumber(request.DeltaTime, 0, 10, "프레임 시간");
            if (request.Actors == null || request.Actors.Length > StageLimits.MaximumActors
                || (!_dynamicActors && request.Actors.Length != _actorCount))
                throw Invalid("등록한 캐릭터 전체의 물리 상태가 필요합니다.");
            if (request.Commands == null || request.Commands.Length > 8192)
                throw Invalid("한 프레임의 물리 명령은 8192개 이하여야 합니다.");

            var expected = new HashSet<string>(StringComparer.Ordinal);
            for (int i = 1; i <= _actorCount; i++) expected.Add("actor-" + i);
            var effective = new Dictionary<string, PhysicsActorState>(StringComparer.Ordinal);

            foreach (PhysicsActorState actor in request.Actors)
            {
                if (actor == null || actor.Id == null || effective.ContainsKey(actor.Id)
                    || (_dynamicActors ? !ValidActorId(actor.Id, _actorCount) : !expected.Remove(actor.Id)))
                    throw Invalid("물리 캐릭터 번호가 중복되거나 등록되어 있지 않습니다.");

                ValidateNumber(actor.X, -100000, 100000, "가로 위치");
                ValidateNumber(actor.Y, -100000, 100000, "세로 위치");
                ValidateNumber(actor.Heading, -1000000, 1000000, "방향");
                ValidateConfiguration(actor);
                effective.Add(actor.Id, new PhysicsActorState
                {
                    Id = actor.Id,
                    Width = actor.Width,
                    Height = actor.Height,
                    Mode = actor.Mode,
                    Mass = actor.Mass,
                    Gravity = actor.Gravity,
                    Visible = actor.Visible, Active = actor.Active, Trigger = actor.Trigger, Heading = actor.Heading,
                });
            }

            foreach (PhysicsCommand command in request.Commands)
            {
                if (command == null || command.Id == null || !effective.TryGetValue(command.Id, out var state))
                    throw Invalid("등록한 캐릭터에만 물리 명령을 사용할 수 있습니다.");
                if (command.Kind != "move" && command.Kind != "teleport"
                    && command.Kind != "impulse" && command.Kind != "stop"
                    && command.Kind != "mode" && command.Kind != "mass" && command.Kind != "gravity"
                    && command.Kind != "visible" && command.Kind != "active"
                    && command.Kind != "resize" && command.Kind != "heading" && command.Kind != "flip")
                    throw Invalid("물리 명령의 종류를 확인해 주세요.");

                ValidateNumber(command.X, command.Kind == "heading" ? -1000000 : -100000,
                    command.Kind == "heading" ? 1000000 : 100000, "가로 값");
                ValidateNumber(command.Y, -100000, 100000, "세로 값");
                ValidateNumber(command.Rotation, -1000000, 1000000, "회전 값");
                ValidateNumber(command.Forward, -100000, 100000, "앞으로 값");
                ApplyConfiguration(state, command);
                ValidateConfiguration(state);
            }
        }

        private static void ValidateConfiguration(PhysicsActorState actor)
        {
            ValidateNumber(actor.Width, 1, 2000, "가로 크기");
            ValidateNumber(actor.Height, 1, 2000, "세로 크기");
            ValidateNumber(actor.Mass, 0.001, 100000, "무게");
            ValidateNumber(actor.Gravity, 0, 100000, "중력");
            if (actor.Mode != "없음" && actor.Mode != "충돌만" && actor.Mode != "물리")
                throw Invalid("물리 설정은 없음, 충돌만, 물리 중 하나여야 합니다.");
            if (actor.Mode == "물리" && (actor.Width > 800 || actor.Height > 600))
                throw Invalid("물리 객체의 크기는 무대 안에 들어갈 수 있어야 합니다.");
        }

        internal static bool ValidActorId(string id, int originalCount)
        {
            var original = id.StartsWith("actor-", StringComparison.Ordinal);
            if (!original && !id.StartsWith("clone-", StringComparison.Ordinal)) return false;
            var suffix = id.Substring(6);
            return long.TryParse(suffix, out var number) && number > 0 && suffix == number.ToString()
                && (!original || number <= originalCount);
        }

        private static void ValidateNumber(double value, double minimum, double maximum, string label)
        {
            if (!double.IsFinite(value) || value < minimum || value > maximum)
                throw Invalid(label + "에 사용할 수 있는 범위의 숫자를 넣어 주세요.");
        }

        private static BlackPyException Invalid(string message) => new(400, message);
    }
}
