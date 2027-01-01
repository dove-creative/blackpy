using System;
using System.Collections.Generic;
using System.Linq;

namespace BlackThunder.BlackPy
{
    /// <summary>Owns actor motion, input leases, and physics on the session's independent clock.</summary>
    public class SimulationController
    {
        // Property
        public bool Initialized { get; private set; }
        public bool Ready { get; private set; }
        public long TickNumber { get; private set; }
        public double Elapsed { get; private set; }
        public bool StopRequested { get; private set; }

        // Internal
        private const int HistoryLimit = 8192;
        private readonly PhysicsController _physics = new();
        private readonly Dictionary<string, Actor> _actors = new(StringComparer.Ordinal);
        private readonly HashSet<string> _deletedActors = new(StringComparer.Ordinal);
        private readonly List<Motion> _motions = new();
        private readonly Dictionary<(string, string), Rate> _rates = new();
        private readonly Dictionary<string, long> _keys = new(StringComparer.Ordinal);
        private readonly List<string> _completed = new();
        private readonly List<SimulationContactEvent> _contacts = new();
        private string? _runId;
        private int _actorCount;
        private long _sequence;
        private long _generation;
        private long _contactSequence;
        private string? _pointerId;
        private long _pointerGeneration;
        private long _keyboardGeneration;
        private double _mouseX;
        private double _mouseY;
        private SceneState _appearance = new();
        private ColorContactController? _colors;
        private SimulationQueryResult[] _queryResults = Array.Empty<SimulationQueryResult>();

        private class Actor
        {
            public PhysicsActorState State = new();
            public double Heading;
            public long ContactGeneration;
            public bool Halted;
            public long UpdateGeneration;
            public long UpdateRevision;
            public string[] Contacts = Array.Empty<string>();
        }

        private class Motion
        {
            public SimulationCommand Command = new();
            public double Elapsed;
        }

        private class Rate
        {
            public SimulationCommand Command = new();
        }


        // Content --------------------
        // Run lifetime and exchange
        public void BeginRun(string runId, int actorCount, ColorContactController? colors = null)
        {
            EndRun();
            _physics.BeginRun(runId, actorCount, dynamicActors: true);
            _runId = runId;
            _actorCount = actorCount;
            _colors = colors;
        }

        public void EndRun()
        {
            _physics.EndRun();
            _runId = null;
            _actorCount = 0;
            _sequence = 0;
            _generation = 0;
            _contactSequence = 0;
            _pointerId = null;
            _pointerGeneration = 0;
            _keyboardGeneration = 0;
            _mouseX = 0;
            _mouseY = 0;
            StopRequested = false;
            _actors.Clear();
            _deletedActors.Clear();
            _motions.Clear();
            _rates.Clear();
            _keys.Clear();
            _completed.Clear();
            _contacts.Clear();
            _appearance = new SceneState();
            _colors = null;
            _queryResults = Array.Empty<SimulationQueryResult>();
            Initialized = false;
            Ready = false;
            TickNumber = 0;
            Elapsed = 0;
        }

        public SimulationExchangeResult Exchange(SimulationExchangeRequest request)
        {
            RequireRun(request.RunId);
            if (request.Sequence < 1 || request.Sequence > _sequence + 1)
                throw Invalid("실행 명령의 순서 번호를 확인해 주세요.");
            if (request.Sequence <= _sequence) return Snapshot();

            var states = CopyActors(request.Actors);
            ValidateQueries(request.Queries);
            var appearance = ValidateAppearance(request.Scene, states);
            foreach (var state in states)
                if (!_actors.ContainsKey(state.Id))
                    state.Heading = appearance.Sprites.Single(sprite => sprite.Id == state.Id).Heading;
            var commands = ValidateCommands(request, states);
            var physics = new PhysicsStepRequest
            {
                RunId = request.RunId, Actors = states, Commands = commands,
            };
            _physics.Validate(physics);

            var retained = new HashSet<string>(states.Select(state => state.Id), StringComparer.Ordinal);
            foreach (string id in _actors.Keys.Where(id => !retained.Contains(id)).ToArray())
            {
                SuspendActor(id);
                RemoveRates("contact:" + id);
                _contacts.RemoveAll(contact => contact.Id == id);
                _actors.Remove(id);
                _deletedActors.Add(id);
            }
            foreach (var state in states)
                if (!_actors.ContainsKey(state.Id))
                    _actors.Add(state.Id, new Actor { State = state, Heading = state.Heading });
            Initialized = true;

            _appearance = appearance;
            foreach (string token in request.AcknowledgedCompletions) _completed.Remove(token);
            _contacts.RemoveAll(contact => contact.Sequence <= request.ContactAck);
            var result = _physics.Step(physics);

            foreach (SimulationCommand command in request.Commands)
            {
                var actor = _actors[command.Id];
                if (actor.Halted && command.Kind != "resize" && command.Kind != "visible"
                    && command.Kind != "active") continue;
                switch (command.Kind)
                {
                    case "halt":
                        HaltActor(command.Id);
                        break;
                    case "motion":
                        if (command.Duration == 0 || !actor.State.Active)
                        {
                            Complete(command.Token);
                        }
                        else _motions.Add(new Motion { Command = Copy(command) });
                        break;
                    case "rate":
                        SetRate(command);
                        break;
                    case "flip":
                        if (command.X == 1) ReflectMovement(command.Id, command.Mode == "가로");
                        break;
                    case "mode":
                        actor.State.Mode = command.Mode;
                        actor.State.Trigger = command.Trigger;
                        break;
                    case "mass":
                        actor.State.Mass = command.X;
                        break;
                    case "gravity":
                        actor.State.Gravity = command.X;
                        break;
                    case "visible":
                        actor.State.Visible = command.X == 1;
                        break;
                    case "active":
                        actor.State.Active = command.X == 1;
                        if (!actor.State.Active) SuspendActor(command.Id);
                        break;
                    case "resize":
                        actor.State.Width = command.X;
                        actor.State.Height = command.Y;
                        break;
                }
            }

            UpdatePhysics(result);
            if (StopRequested) HaltAll();
            Ready |= request.Ready;
            _sequence = request.Sequence;
            _queryResults = AnswerQueries(request.Queries);
            return Snapshot();
        }

        public void SetAppearance(SceneState scene)
        {
            if (!Initialized) throw Invalid("캐릭터의 초기 상태가 아직 준비되지 않았습니다.");
            _appearance = ValidateAppearance(scene, States());
        }

        public void RequestStop()
        {
            StopRequested = true;
            _keys.Clear();
            _pointerId = null;
            ++_keyboardGeneration;
            ++_pointerGeneration;
            if (Initialized) HaltAll();
        }

        private void HaltAll()
        {
            var commands = new List<PhysicsCommand>();
            foreach (var entry in _actors)
            {
                var actor = entry.Value;
                if (actor.Halted) continue;
                commands.Add(new PhysicsCommand { Id = entry.Key, Kind = "stop" });
                commands.Add(new PhysicsCommand
                {
                    Id = entry.Key, Kind = "mode", Trigger = actor.State.Trigger,
                    Mode = actor.State.Mode == "물리" ? "충돌만" : actor.State.Mode,
                });
                HaltActor(entry.Key);
            }

            if (commands.Count == 0) return;
            UpdatePhysics(_physics.Step(new PhysicsStepRequest
            {
                RunId = _runId!, Actors = States(), Commands = commands.ToArray(),
            }));
        }

        private void HaltActor(string id)
        {
            _actors[id].Halted = true;
            SuspendActor(id);
        }

        private void SuspendActor(string id)
        {
            _actors[id].UpdateGeneration++;
            _actors[id].UpdateRevision = 0;
            foreach (var motion in _motions.Where(value => value.Command.Id == id).ToArray())
            {
                _motions.Remove(motion);
                Complete(motion.Command.Token);
            }
            foreach (var key in _rates.Keys.Where(value => value.Item1 == id).ToArray()) _rates.Remove(key);
            if (_pointerId == id)
            {
                _pointerId = null;
                _pointerGeneration = ++_generation;
                RemoveRates("pointer");
            }
        }

        private void ReflectMovement(string id, bool horizontal)
        {
            foreach (var motion in _motions)
                if (motion.Command.Id == id) Reflect(motion.Command);
            foreach (var rate in _rates.Values)
                if (rate.Command.Id == id) Reflect(rate.Command);

            void Reflect(SimulationCommand command)
            {
                if (horizontal) command.X = -command.X;
                else command.Y = -command.Y;
                if (command.TargetSpeed > 0)
                {
                    var state = _actors[id].State;
                    if (horizontal) command.TargetX = 2 * state.X - command.TargetX;
                    else command.TargetY = 2 * state.Y - command.TargetY;
                }
                command.Rotation = -command.Rotation;
            }
        }

        // Independent clock
        public void Tick(double deltaTime)
        {
            if (!Ready) return;
            Number(deltaTime, 0, double.MaxValue, "진행 시간");
            var remaining = Math.Min(deltaTime, 0.1);
            while (remaining > 1e-12)
            {
                var step = Math.Min(remaining, 1.0 / 120);
                Advance(step);
                remaining -= step;
            }
            TickNumber++;
        }

        private void Advance(double delta)
        {
            var changes = new Dictionary<string, (double X, double Y, double Heading, double Forward)>(StringComparer.Ordinal);
            foreach (string id in _actors.Keys) changes.Add(id, (0, 0, 0, 0));
            var finished = new List<Motion>();

            foreach (Motion motion in _motions)
            {
                var command = motion.Command;
                var remaining = command.Duration - motion.Elapsed;
                var step = Math.Min(delta, remaining);
                motion.Elapsed += step;
                AddChange(command, step / command.Duration);
                if (motion.Elapsed + 1e-12 >= command.Duration) finished.Add(motion);
            }

            foreach (Rate rate in _rates.Values)
            {
                var command = rate.Command;
                AddChange(command, delta);
                if (command.TargetSpeed <= 0) continue;

                // Use the live pose even when several physics steps run between Python updates.
                var state = _actors[command.Id].State;
                var dx = command.TargetX - state.X;
                var dy = command.TargetY - state.Y;
                var distance = Math.Sqrt(dx * dx + dy * dy);
                if (distance == 0) continue;

                var fraction = Math.Min(1, command.TargetSpeed * delta / distance);
                var old = changes[command.Id];
                changes[command.Id] = (old.X + dx * fraction, old.Y + dy * fraction, old.Heading, old.Forward);
            }
            var commands = new List<PhysicsCommand>();
            foreach (var entry in changes)
            {
                var change = entry.Value;
                if (change.X != 0 || change.Y != 0 || change.Heading != 0 || change.Forward != 0)
                    commands.Add(new PhysicsCommand
                    {
                        Id = entry.Key, Kind = "move", X = change.X, Y = change.Y,
                        Rotation = change.Heading, Forward = change.Forward,
                    });
            }

            var result = _physics.Step(new PhysicsStepRequest
            {
                RunId = _runId!, DeltaTime = delta, Actors = States(), Commands = commands.ToArray(),
            });
            UpdatePhysics(result);
            foreach (Motion motion in finished)
            {
                _motions.Remove(motion);
                Complete(motion.Command.Token);
            }
            Elapsed += delta;

            void AddChange(SimulationCommand command, double factor)
            {
                var old = changes[command.Id];
                changes[command.Id] = (old.X + command.X * factor, old.Y + command.Y * factor,
                    old.Heading + command.Rotation * factor, old.Forward + command.Forward * factor);
            }
        }

        // Input ownership
        public void Accept(InputEvent input)
        {
            if (StopRequested) return;
            if (input.Kind == "pointermove" || input.Kind == "pointerdown" || input.Kind == "pointerup")
            {
                _mouseX = input.X;
                _mouseY = input.Y;
            }

            switch (input.Kind)
            {
                case "keydown":
                    input.Generation = PressKey(input.Key);
                    break;
                case "keyup":
                    input.Generation = ReleaseKey(input.Key);
                    break;
                case "pointerdown" when input.Button == "오른쪽":
                    input.Generation = PressKey("마우스_오른쪽");
                    break;
                case "pointerup" when input.Button == "오른쪽":
                    input.Generation = ReleaseKey("마우스_오른쪽");
                    break;
                case "pointerdown":
                    PressKey("마우스_왼쪽");
                    if (_pointerId == null)
                    {
                        _pointerId = Hit(input.X, input.Y);
                        _pointerGeneration = ++_generation;
                    }
                    input.TargetId = _pointerId;
                    input.Generation = _pointerGeneration;
                    break;
                case "pointerup":
                    ReleaseKey("마우스_왼쪽");
                    input.TargetId = _pointerId;
                    input.Generation = _pointerGeneration;
                    _pointerId = null;
                    RemoveRates("pointer");
                    break;
                case "reset":
                    _keys.Clear();
                    KeyboardChanged();
                    _pointerId = null;
                    _pointerGeneration = ++_generation;
                    foreach (var key in _rates.Keys.Where(key => key.Item2 == "pointer"
                        || key.Item2.StartsWith("key:", StringComparison.Ordinal)).ToArray()) _rates.Remove(key);
                    input.Generation = _generation;
                    break;
            }
        }

        private long PressKey(string key)
        {
            if (!_keys.ContainsKey(key))
            {
                _keys.Add(key, ++_generation);
                KeyboardChanged();
            }

            return _keys[key];
        }

        private long ReleaseKey(string key)
        {
            _keys.TryGetValue(key, out var generation);
            if (_keys.Remove(key)) KeyboardChanged();
            RemoveRates("key:" + key);
            return generation;
        }

        private void KeyboardChanged()
        {
            ++_keyboardGeneration;
            RemoveRates("keyboard");
        }

        private string Hit(double x, double y)
        {
            for (int i = _appearance.Sprites.Length - 1; i >= 0; i--)
            {
                var id = _appearance.Sprites[i].Id;
                if (!_actors.TryGetValue(id, out var actor)) continue;
                var state = actor.State;
                if (state.Active && state.Visible && Math.Abs(state.X - x) <= state.Width / 2
                    && Math.Abs(state.Y - y) <= state.Height / 2) return id;
            }
            return "background";
        }

        private void SetRate(SimulationCommand command)
        {
            var actor = _actors[command.Id];
            if (command.Source == "update")
            {
                if (!actor.State.Active || actor.Halted || command.Generation < actor.UpdateGeneration
                    || (command.Generation == actor.UpdateGeneration && command.Revision < actor.UpdateRevision)) return;
                actor.UpdateGeneration = command.Generation;
                actor.UpdateRevision = command.Revision;
            }
            if (!_actors[command.Id].State.Active || !IsActive(command)) return;
            var key = (command.Id, command.Source);
            if (_rates.TryGetValue(key, out var previous) && previous.Command.Generation == command.Generation
                && previous.Command.Revision > command.Revision) return;
            _rates[key] = new Rate { Command = Copy(command) };
        }

        private bool IsActive(SimulationCommand command)
        {
            if (command.Source == "update")
                return _actors.TryGetValue(command.Id, out var updating) && updating.State.Active
                    && !updating.Halted && command.Generation == updating.UpdateGeneration;
            if (command.Source == "keyboard")
                return _keys.Count > 0 && command.Generation == _keyboardGeneration;
            if (command.Source.StartsWith("key:", StringComparison.Ordinal))
                return _keys.TryGetValue(command.Source.Substring(4), out var generation)
                    && generation == command.Generation;
            if (command.Source == "pointer")
                return _pointerId != null && _pointerGeneration == command.Generation;
            var id = command.Source.Substring(8);
            return _actors.TryGetValue(id, out var actor) && actor.Contacts.Length != 0
                && actor.ContactGeneration == command.Generation;
        }

        private void RemoveRates(string source)
        {
            foreach (var key in _rates.Keys.Where(key => key.Item2 == source).ToArray()) _rates.Remove(key);
        }

        // Results
        public SimulationExchangeResult Snapshot() => new()
        {
            Tick = TickNumber,
            Elapsed = Elapsed,
            Actors = _actors.Values.Select(actor => new SimulationActorResult
            {
                Id = actor.State.Id, X = actor.State.X, Y = actor.State.Y, Heading = actor.Heading,
                Contacts = actor.Contacts.ToArray(), ContactGeneration = actor.ContactGeneration,
            }).ToArray(),
            Completed = _completed.ToArray(),
            Contacts = _contacts.Select(contact => new SimulationContactEvent
            {
                Sequence = contact.Sequence, Id = contact.Id, Kind = contact.Kind, Others = contact.Others.ToArray(),
            }).ToArray(),
            Keys = new Dictionary<string, long>(_keys, StringComparer.Ordinal),
            PointerId = _pointerId,
            MouseX = _mouseX,
            MouseY = _mouseY,
            StopRequested = StopRequested,
            PointerGeneration = _pointerGeneration,
            KeyboardGeneration = _keyboardGeneration,
            Queries = _queryResults.Select(query => new SimulationQueryResult
                { Id = query.Id, Values = query.Values.ToArray(), Error = query.Error }).ToArray(),
        };

        private static void ValidateQueries(SimulationQuery[] queries)
        {
            if (queries == null || queries.Length > 32)
                throw Invalid("한 번에 조회하는 목록은 32개 이하여야 합니다.");
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var query in queries)
                if (query == null || string.IsNullOrWhiteSpace(query.Id) || query.Id.Length > 128
                    || !ids.Add(query.Id) || string.IsNullOrWhiteSpace(query.ActorId)
                    || query.ActorId.Length > 128 || (query.Kind != "objects" && query.Kind != "colors"))
                    throw Invalid("접촉 조회의 대상과 번호를 확인해 주세요.");
        }

        private SimulationQueryResult[] AnswerQueries(SimulationQuery[] queries)
        {
            if (queries.Length == 0) return Array.Empty<SimulationQueryResult>();
            var scene = Scene();
            var names = scene.Sprites.ToDictionary(sprite => sprite.Id, sprite => sprite.Label, StringComparer.Ordinal);
            names["left-wall"] = "왼쪽_벽";
            names["right-wall"] = "오른쪽_벽";
            names["top-wall"] = "위쪽_벽";
            names["bottom-wall"] = "아래쪽_벽";
            var cache = new Dictionary<(string, string), string[]>();
            return queries.Select(query =>
            {
                var result = new SimulationQueryResult { Id = query.Id };
                try
                {
                    if (query.ActorId == "background") return result;
                    if (!_actors.TryGetValue(query.ActorId, out var actor) || actor.Halted || !actor.State.Active)
                        throw Invalid("멈추거나 삭제된 객체의 접촉은 조회할 수 없습니다.");
                    if (!actor.State.Visible) return result;
                    var key = (query.ActorId, query.Kind);
                    if (!cache.TryGetValue(key, out var values))
                    {
                        if (query.Kind == "objects")
                            values = actor.Contacts.Where(names.ContainsKey).Select(id => names[id]).ToArray();
                        else
                        {
                            if (_colors == null)
                                throw Invalid("색 판정용 그림이 준비되지 않았습니다. 웹 화면에서 다시 시작해 주세요.");
                            values = _colors.Query(scene, query.ActorId);
                        }
                        cache.Add(key, values);
                    }
                    result.Values = values.ToArray();
                }
                catch (BlackPyException exception) { result.Error = exception.Message; }
                return result;
            }).ToArray();
        }

        public SceneState Scene()
        {
            return new SceneState
            {
                Active = Initialized,
                Background = _appearance.Background,
                BackgroundImage = _appearance.BackgroundImage,
                Stamps = _appearance.Stamps,
                Message = _appearance.Message,
                TextInput = _appearance.TextInput,
                Displays = _appearance.Displays,
                Sprites = _appearance.Sprites.Select(sprite =>
                {
                    var actor = _actors[sprite.Id];
                    var state = actor.State;
                    return new SpriteState
                    {
                        Id = sprite.Id, Kind = sprite.Kind, Image = sprite.Image, X = state.X, Y = state.Y,
                        Width = state.Width, Height = state.Height, Heading = actor.Heading,
                        DrawingHeadingOffset = sprite.DrawingHeadingOffset,
                        FlipHorizontal = sprite.FlipHorizontal, FlipVertical = sprite.FlipVertical,
                        Active = state.Active, Visible = state.Active && state.Visible,
                        Color = sprite.Color, Label = sprite.Label, Speech = sprite.Speech,
                        Tint = sprite.Tint, Opacity = sprite.Opacity, Hue = sprite.Hue,
                    };
                }).ToArray(),
            };
        }

        private void UpdatePhysics(PhysicsStepResult result)
        {
            foreach (PhysicsActorResult state in result.Actors)
            {
                var actor = _actors[state.Id];
                actor.State.X = state.X;
                actor.State.Y = state.Y;
                actor.State.Heading = state.Heading;
                actor.Heading = state.Heading;
                if (actor.Contacts.SequenceEqual(state.Contacts)) continue;
                var exited = actor.Contacts.Except(state.Contacts).ToArray();
                var entered = state.Contacts.Except(actor.Contacts).ToArray();
                actor.Contacts = state.Contacts.ToArray();
                actor.ContactGeneration++;
                RemoveRates("contact:" + state.Id);
                AddContact(state.Id, "exit", exited);
                AddContact(state.Id, "enter", entered);
            }
        }

        private void AddContact(string id, string kind, string[] others)
        {
            if (others.Length == 0) return;
            if (_contacts.Count >= HistoryLimit) throw Invalid("접촉 이벤트가 너무 많이 쌓였습니다.");
            _contacts.Add(new SimulationContactEvent
            {
                Sequence = ++_contactSequence, Id = id, Kind = kind, Others = others,
            });
        }

        private void Complete(string token)
        {
            if (_completed.Count >= HistoryLimit) throw Invalid("완료된 이동 결과가 너무 많이 쌓였습니다.");
            _completed.Add(token);
        }

        // Validation and copies
        private SceneState ValidateAppearance(SceneState scene, PhysicsActorState[] states)
        {
            var copy = SceneController.CopyValidated(scene);
            var ids = new HashSet<string>(copy.Sprites.Select(sprite => sprite.Id), StringComparer.Ordinal);
            if (!ids.SetEquals(states.Select(state => state.Id)))
                throw Invalid("현재 캐릭터 전체의 장면이 필요합니다.");
            return copy;
        }

        private PhysicsActorState[] CopyActors(PhysicsActorState[] states)
        {
            if (states == null || states.Length > StageLimits.MaximumActors || (!Initialized && states.Length != _actorCount))
                throw Invalid($"현재 캐릭터 전체의 상태가 필요하며 {StageLimits.MaximumActors}개까지 사용할 수 있습니다.");
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var state in states)
                if (state == null || state.Id == null || !ids.Add(state.Id)
                    || !PhysicsController.ValidActorId(state.Id, _actorCount) || _deletedActors.Contains(state.Id))
                    throw Invalid("캐릭터 번호가 중복되거나 등록되어 있지 않습니다.");
            if (!Initialized)
            {
                for (int i = 1; i <= _actorCount; i++)
                    if (!ids.Contains("actor-" + i)) throw Invalid("등록한 캐릭터 전체의 초기 상태가 필요합니다.");
                return Enumerable.Range(1, _actorCount)
                    .Select(index => Copy(states.Single(state => state.Id == "actor-" + index))).ToArray();
            }
            return states.Select(state => _actors.TryGetValue(state.Id, out var actor) ? Copy(actor) : Copy(state))
                .ToArray();
        }

        private PhysicsCommand[] ValidateCommands(SimulationExchangeRequest request, PhysicsActorState[] states)
        {
            if (request.Commands == null || request.Commands.Length > HistoryLimit)
                throw Invalid("한 번의 실행 명령은 8192개 이하여야 합니다.");
            if (request.AcknowledgedCompletions == null || request.AcknowledgedCompletions.Length > HistoryLimit
                || request.AcknowledgedCompletions.Any(token => token == null))
                throw Invalid("완료된 이동 확인 목록을 확인해 주세요.");
            if (request.ContactAck < 0 || request.ContactAck > _contactSequence)
                throw Invalid("접촉 이벤트 확인 번호를 확인해 주세요.");

            var ids = new HashSet<string>(states.Select(state => state.Id), StringComparer.Ordinal);
            var tokens = new HashSet<string>(_motions.Select(motion => motion.Command.Token), StringComparer.Ordinal);
            tokens.UnionWith(_completed.Except(request.AcknowledgedCompletions));
            var physics = new List<PhysicsCommand>();
            var halted = new HashSet<string>(_actors.Where(entry => entry.Value.Halted)
                .Select(entry => entry.Key), StringComparer.Ordinal);
            var modes = states.ToDictionary(state => state.Id, state => (state.Mode, state.Trigger), StringComparer.Ordinal);

            foreach (SimulationCommand command in request.Commands)
            {
                if (command == null || command.Id == null || !ids.Contains(command.Id))
                    throw Invalid("등록한 캐릭터에만 실행 명령을 사용할 수 있습니다.");
                var maximum = command.Kind == "rate" ? double.MaxValue : command.Kind == "heading" ? 1000000 : 100000;
                Number(command.X, -maximum, maximum, "가로 값");
                Number(command.Y, command.Kind == "rate" ? -double.MaxValue : -100000,
                    command.Kind == "rate" ? double.MaxValue : 100000, "세로 값");
                Number(command.Rotation, command.Kind == "rate" ? -double.MaxValue : -1000000,
                    command.Kind == "rate" ? double.MaxValue : 1000000, "회전 값");
                Number(command.Forward, -double.MaxValue, double.MaxValue, "앞으로 값");
                if (halted.Contains(command.Id) && command.Kind != "resize" && command.Kind != "visible"
                    && command.Kind != "active") continue;
                if (command.Kind == "halt")
                {
                    halted.Add(command.Id);
                    var mode = modes[command.Id];
                    physics.Add(new PhysicsCommand { Id = command.Id, Kind = "stop" });
                    physics.Add(new PhysicsCommand
                    {
                        Id = command.Id, Kind = "mode", Trigger = mode.Trigger,
                        Mode = mode.Mode == "물리" ? "충돌만" : mode.Mode,
                    });
                    continue;
                }
                if (command.Kind == "mode") modes[command.Id] = (command.Mode, command.Trigger);
                if (command.Kind == "motion")
                {
                    if (!Ready && !request.Ready) throw Invalid("이동은 시작 또는 이벤트 함수 안에서 사용해 주세요.");
                    Number(command.Duration, 0, double.MaxValue, "이동 시간");
                    if (string.IsNullOrWhiteSpace(command.Token) || command.Token.Length > 128 || !tokens.Add(command.Token))
                        throw Invalid("이동 완료 번호가 중복되거나 올바르지 않습니다.");
                    if (tokens.Count > HistoryLimit) throw Invalid("기다리는 이동 명령이 너무 많습니다.");
                    if (command.Duration == 0)
                        physics.Add(new PhysicsCommand
                            { Id = command.Id, Kind = "move", X = command.X, Y = command.Y, Rotation = command.Rotation });
                }
                else if (command.Kind == "rate")
                {
                    Number(command.TargetX, -100000, 100000, "목표 가로 위치");
                    Number(command.TargetY, -100000, 100000, "목표 세로 위치");
                    Number(command.TargetSpeed, 0, double.MaxValue, "목표 이동 속도");
                    if (command.Source == null || command.Source.Length > 100 || command.Generation < 0
                        || command.Revision < 0 || !(command.Source.StartsWith("key:", StringComparison.Ordinal)
                            || command.Source == "keyboard" || command.Source == "pointer" || command.Source == "update"
                            || command.Source.StartsWith("contact:", StringComparison.Ordinal)))
                        throw Invalid("유지 이동의 입력과 순서 번호를 확인해 주세요.");
                }
                else physics.Add(command);
            }
            return physics.ToArray();
        }

        private PhysicsActorState[] States() => _actors.Values.Select(Copy).ToArray();

        private static PhysicsActorState Copy(Actor actor)
        {
            var state = Copy(actor.State);
            if (actor.Halted && state.Mode == "물리") state.Mode = "충돌만";
            return state;
        }

        private static PhysicsActorState Copy(PhysicsActorState actor) => new()
        {
            Id = actor.Id, X = actor.X, Y = actor.Y, Width = actor.Width, Height = actor.Height,
            Mode = actor.Mode, Mass = actor.Mass, Gravity = actor.Gravity,
            Visible = actor.Visible, Active = actor.Active,
            Heading = actor.Heading, Trigger = actor.Trigger,
        };

        private static SimulationCommand Copy(SimulationCommand command) => new()
        {
            Id = command.Id, Kind = command.Kind, X = command.X, Y = command.Y, Mode = command.Mode,
            Token = command.Token, Duration = command.Duration, Rotation = command.Rotation,
            TargetX = command.TargetX, TargetY = command.TargetY, TargetSpeed = command.TargetSpeed,
            Forward = command.Forward, Trigger = command.Trigger,
            Source = command.Source, Generation = command.Generation, Revision = command.Revision,
        };

        private void RequireRun(string runId)
        {
            if (_runId == null || runId != _runId) throw new BlackPyException(409, "끝났거나 다른 실행의 명령입니다.");
        }

        private static double Normalize(double heading) => (heading % 360 + 360) % 360;

        private static void Number(double value, double minimum, double maximum, string label)
        {
            if (!double.IsFinite(value) || value < minimum || value > maximum)
                throw Invalid(label + "에 사용할 수 있는 범위의 숫자를 넣어 주세요.");
        }

        private static BlackPyException Invalid(string message) => new(400, message);
    }
}
