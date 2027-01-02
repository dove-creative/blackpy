using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Channels;
using System.Threading.Tasks;

namespace BlackThunder.BlackPy
{
    /// <summary>Serializes project snapshots, input, scenes, and process lifecycle on one owner thread.</summary>
    public class RuntimeSession : IAsyncDisposable
    {
        // Internal
        private readonly string _projectDirectory;
        private readonly PythonCommand _python;
        private readonly string _baseUrl;
        private readonly string _token;
        private readonly Action? _stopApplication;
        private readonly BrowserLifetime _browserLifetime;
        private readonly Stopwatch _clock = Stopwatch.StartNew();
        private readonly Channel<Action> _actions = Channel.CreateBounded<Action>(256);
        private readonly DeadlineWaiter _wake = new();
        private readonly Dictionary<Guid, BrowserConnection> _browsers = new();
        private readonly Queue<OutputLine> _output = new();
        private readonly SceneController _scene = new();
        private readonly LayoutEditor _layout;
        private readonly InputController _input = new();
        private readonly SimulationController _simulation = new();
        private readonly List<TaskCompletionSource<StateMessage>> _stopWaiters = new();
        private readonly TaskCompletionSource<bool> _closed = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly Thread _thread;
        private ProcessRun? _process;
        // A Python process that loads while the page prepares pictures and then waits for its run.
        private ProcessRun? _spare;
        private double _spareDeadline;
        private bool _waitingForScreen;
        private double? _screenDeadline;
        private TaskCompletionSource<StateMessage>? _restartWaiter;
        private string? _runId;
        private ProjectSnapshot? _source;
        private ColorAssetPreparation? _preparation;
        private ColorAssetPreparation? _restartPreparation;
        private bool _restartWaitsForScreen;
        private ColorContactController? _runColors;
        private string? _runPreparationId;
        private Dictionary<string, ImageResource>? _runImages;
        private string _status = "ready";
        private string? _error;
        private string? _lastErrorLine;
        private bool _stopping;
        private bool _forcedStop;
        private double? _stopDeadline;
        private bool _shuttingDown;
        private bool _dirty = true;
        private double _lastSimulationTime;
        private bool _outputDirty;
        private long _outputRevision;
        private OutputLine[] _outputSnapshot = Array.Empty<OutputLine>();


        // Content --------------------
        // Construction and requests
        public RuntimeSession(
            string projectDirectory,
            PythonCommand python,
            string baseUrl,
            string token,
            Action? stopApplication = null,
            TimeSpan? firstBrowserTimeout = null)
        {
            _projectDirectory = projectDirectory;
            _layout = new LayoutEditor(projectDirectory);
            _python = python;
            _baseUrl = baseUrl;
            _token = token;
            _stopApplication = stopApplication;
            _browserLifetime = new BrowserLifetime(TimeSpan.FromSeconds(3), firstBrowserTimeout);
            _thread = new Thread(RunLoop) { IsBackground = true, Name = "BlackPy session" };
            _thread.Start();
        }

        public Task<StateMessage> GetStateAsync() => DispatchAsync(Snapshot);
        public Task<StateMessage> RunAsync(string? preparationId = null, bool waitForScreen = false) =>
            DispatchAsync(() => StartRun(FindPreparation(preparationId), waitForScreen));

        /// <summary>Starts the student code of a run that a page has drawn. Late reports change nothing.</summary>
        public Task ScreenShownAsync(string runId) => DispatchAsync(() =>
        {
            if (runId == _runId) ReleaseScreen();
            return true;
        });

        public Task<ColorPreparationManifest> PrepareColorsAsync() => DispatchAsync(() =>
        {
            if (_restartWaiter != null || _shuttingDown)
                throw new BlackPyException(409, "다시 시작이 끝난 뒤 그림을 준비해 주세요.");
            var preparation = new ColorAssetPreparation(_projectDirectory);
            _preparation = preparation;
            PrepareSpare();
            return preparation.Manifest();
        });

        public Task<bool> UploadColorAssetAsync(ColorAssetUpload asset) => DispatchAsync(() =>
        {
            var preparation = FindPreparation(asset.PreparationId)
                ?? throw new BlackPyException(400, "그림 준비 번호가 필요합니다.");
            preparation.Upload(asset);
            return true;
        });

        // The built-in pictures and unchanged project images come back identical on every start.
        public Task<bool> ReuseColorAssetAsync(ColorAssetReuse asset) => DispatchAsync(() =>
        {
            var preparation = FindPreparation(asset.PreparationId)
                ?? throw new BlackPyException(400, "그림 준비 번호가 필요합니다.");
            return preparation.Reuse(asset, _runColors);
        });

        public Task<ImageResource> GetPreparedImageAsync(string preparationId, string image) => DispatchAsync(() =>
        {
            var images = preparationId == _runPreparationId && _runImages != null
                ? _runImages : FindPreparation(preparationId)?.Images;
            if (images == null || !images.TryGetValue(image, out var resource))
                throw new BlackPyException(404, "준비한 그림을 찾지 못했습니다.");
            return resource;
        });

        private ColorAssetPreparation? FindPreparation(string? id)
        {
            if (id == null) return null;
            if (_preparation == null || _preparation.Id != id)
                throw new BlackPyException(409, "끝났거나 다른 실행의 그림 준비 요청입니다.");
            return _preparation;
        }
        public Task<ProjectDefinition> BindDisplayAsync(DisplayBindingRequest request) => DispatchAsync(() =>
        {
            RequireIdle("중지한 뒤 디스플레이의 변수를 연결해 주세요.");
            var project = _layout.BindDisplay(request);
            ForgetPreparedProject();
            _scene.SetDisplays(project.Displays);
            return project;
        });

        public Task<ProjectDefinition> PlaceActorAsync(ActorPlacementRequest request) =>
            EditLayoutAsync("중지한 뒤 캐릭터를 옮겨 주세요.", () => _layout.Place(request));

        public Task<ProjectDefinition> AddCopyAsync(ActorPlacementRequest request) =>
            EditLayoutAsync("중지한 뒤 캐릭터를 놓아 주세요.", () => _layout.AddCopy(request));

        public Task<ProjectDefinition> RemoveActorAsync(ActorPlacementRequest request) =>
            EditLayoutAsync("중지한 뒤 캐릭터를 지워 주세요.", () => _layout.Remove(request));

        public Task<ProjectDefinition> AddPictureAsync(string file, byte[] bytes, double x, double y, bool active) =>
            EditLayoutAsync("중지한 뒤 그림을 넣어 주세요.", () => _layout.AddPicture(file, bytes, x, y, active));

        public Task<ProjectDefinition> AddDisplayAsync(DisplayPlacementRequest request) =>
            EditLayoutAsync("중지한 뒤 점수판을 만들어 주세요.", () => _layout.AddDisplay(request));

        public Task<ProjectDefinition> PlaceDisplayAsync(DisplayPlacementRequest request) =>
            EditLayoutAsync("중지한 뒤 점수판을 옮겨 주세요.", () => _layout.PlaceDisplay(request));

        public Task<ProjectDefinition> RemoveDisplayAsync(DisplayPlacementRequest request) =>
            EditLayoutAsync("중지한 뒤 점수판을 지워 주세요.", () => _layout.RemoveDisplay(request));

        public Task<ProjectDefinition> UndoLayoutAsync() => EditLayoutAsync("중지한 뒤 되돌려 주세요.", _layout.Undo);
        public Task<ProjectDefinition> RedoLayoutAsync() => EditLayoutAsync("중지한 뒤 다시 해 주세요.", _layout.Redo);

        private Task<ProjectDefinition> EditLayoutAsync(string busy, Func<ProjectDefinition?> edit) => DispatchAsync(() =>
        {
            RequireIdle(busy);
            // With nothing to undo or redo, the last scene stays on the stage.
            if (edit() is not ProjectDefinition project) return ProjectLoader.ReadDefinition(_projectDirectory);
            ForgetPreparedProject();
            _scene.Clear();
            return project;
        });

        private void RequireIdle(string message)
        {
            if (_process != null || _stopping || _restartWaiter != null) throw new BlackPyException(409, message);
        }

        private void ForgetPreparedProject()
        {
            _source = null;
            _preparation = null;
            _runImages = null;
            _runPreparationId = null;
            _dirty = true;
        }

        public Task<ProjectDefinition> GetProjectAsync() => DispatchAsync(() =>
            _source?.Project ?? ProjectLoader.ReadDefinition(_projectDirectory));
        public Task<ImageResource> GetImageAsync(string image) => DispatchAsync(() =>
        {
            if (_source != null && _runImages != null)
                return _runImages.TryGetValue(image, out var resource) ? resource
                    : throw new BlackPyException(404, "등록한 그림을 찾지 못했습니다.");
            return ProjectLoader.ReadImage(_projectDirectory,
                _source?.Project ?? ProjectLoader.ReadDefinition(_projectDirectory), image);
        });
        public Task<ProjectSnapshot> GetSourceAsync(string runId) => DispatchAsync(() =>
        {
            RequireActiveRun(runId);
            return _source!;
        });

        public Task<InputEvent[]> GetEventsAsync(string runId) => DispatchAsync(() =>
        {
            RequireActiveRun(runId);
            return _input.Drain(runId);
        });

        public Task<StateMessage> InputAsync(InputRequest request) => DispatchAsync(() =>
        {
            RequireActiveRun(request.RunId);
            if (_stopping) throw new BlackPyException(409, "실행을 멈추는 중에는 입력할 수 없습니다.");
            _simulation.Accept(_input.Submit(request, _scene.State.TextInput?.Id));
            if (request.Kind == "answer")
            {
                _scene.ClearTextInput();
                _dirty = true;
            }

            return Snapshot();
        });

        public Task<StateMessage> FrameAsync(SceneFrameRequest request) => DispatchAsync(() =>
        {
            RequireActiveRun(request.RunId);

            if (_simulation.Initialized)
            {
                _simulation.SetAppearance(request.Scene);
                ApplySimulationScene();
            }
            else _scene.Submit(request);
            if (_stopping || (_scene.State.TextInput is TextInputPrompt prompt && _input.HasAnsweredPrompt(prompt.Id)))
                _scene.ClearTextInput();

            _dirty = true;
            return Snapshot();
        });

        public Task<PhysicsStepResult> PhysicsStepAsync(PhysicsStepRequest request) => DispatchAsync<PhysicsStepResult>(() =>
        {
            RequireActiveRun(request.RunId);
            throw new BlackPyException(400, "물리 시간은 실행 프로그램이 진행합니다. 실행 명령 연결을 사용해 주세요.");
        });

        public Task<SimulationExchangeResult> ExchangeAsync(SimulationExchangeRequest request) => DispatchAsync(() =>
        {
            RequireActiveRun(request.RunId);
            var wasReady = _simulation.Ready;
            var result = _simulation.Exchange(request);
            if (!wasReady && _simulation.Ready) _lastSimulationTime = _clock.Elapsed.TotalSeconds;
            ApplySimulationScene();
            _dirty = true;
            if (_waitingForScreen)
            {
                // A page that fails to draw must not hold the run forever.
                _screenDeadline ??= _clock.Elapsed.TotalSeconds + 15;
                if (_clock.Elapsed.TotalSeconds >= _screenDeadline) ReleaseScreen();
            }

            result.Waiting = _waitingForScreen;
            // Keys pressed while waiting stay queued for the code that is about to start.
            if (!_waitingForScreen) result.Events = _input.Drain(request.RunId);
            return result;
        });

        public async Task<StateMessage> StopAsync() => await await DispatchAsync(() =>
        {
            _restartWaiter?.TrySetException(new BlackPyException(409, "다시 시작이 취소되었습니다."));
            _restartWaiter = null;
            _restartPreparation = null;
            return BeginStop();
        });

        /// <summary>Ends a run and its last scene, so every page shows where the characters start.</summary>
        public async Task<StateMessage> ResetAsync()
        {
            await StopAsync();
            return await DispatchAsync(() =>
            {
                // Another page may have started a new run in between.
                if (_process != null || _restartWaiter != null) return Snapshot();
                ForgetPreparedProject();
                _scene.Clear();
                _status = "ready";
                _error = null;
                return Snapshot();
            });
        }

        public async Task<StateMessage> RestartAsync(string? preparationId = null, bool waitForScreen = false)
        {
            return await await DispatchAsync(() =>
            {
                if (_restartWaiter != null) throw new BlackPyException(409, "다시 시작하는 중입니다.");
                if (_browsers.Count == 0) throw new BlackPyException(409, "웹 화면을 먼저 열어 주세요.");
                var preparation = FindPreparation(preparationId);
                preparation?.RequireReady();
                if (_process == null) return Task.FromResult(StartRun(preparation, waitForScreen));

                _restartPreparation = preparation;
                _restartWaitsForScreen = waitForScreen;
                _preparation = null;
                _restartWaiter = Completion<StateMessage>();
                var task = _restartWaiter.Task;
                BeginStop();
                return task;
            });
        }

        public Task<BrowserConnection> ConnectAsync() => DispatchAsync(() =>
        {
            if (_shuttingDown) throw new BlackPyException(503, "실행 프로그램이 종료됩니다.");
            var connection = new BrowserConnection();
            _browsers.Add(connection.Id, connection);
            _browserLifetime.Connected();
            connection.Messages.Writer.TryWrite(Snapshot());
            return connection;
        });

        public Task DisconnectAsync(BrowserConnection connection) => DispatchAsync(() =>
        {
            if (!_browsers.Remove(connection.Id)) return false;
            connection.Messages.Writer.TryComplete();

            if (_browsers.Count == 0)
            {
                _restartWaiter?.TrySetException(new BlackPyException(409, "웹 화면의 연결이 끊겼습니다."));
                _restartWaiter = null;
                _restartPreparation = null;
                _preparation = null;
                DiscardSpare();
                BeginStop();
                _browserLifetime.Disconnected(_clock.Elapsed);
            }
            else if (_status == "running" && _runId != null)
            {
                // A vanished browser cannot send the releases for its held keys.
                _simulation.Accept(_input.Submit(new InputRequest { RunId = _runId, Kind = "reset" }));
            }

            return true;
        });

        private async Task<T> DispatchAsync<T>(Func<T> operation)
        {
            if (_closed.Task.IsCompleted) throw new BlackPyException(503, "실행 프로그램이 종료되었습니다.");
            var completion = Completion<T>();

            try
            {
                await _actions.Writer.WriteAsync(() =>
                {
                    try { completion.TrySetResult(operation()); }
                    catch (Exception exception) { completion.TrySetException(exception); }
                });
                _wake.Signal();
            }
            catch (ChannelClosedException)
            {
                throw new BlackPyException(503, "실행 프로그램이 종료되었습니다.");
            }

            return await completion.Task;
        }

        // Session loop
        private void RunLoop()
        {
            try
            {
                const double PublicationInterval = 1.0 / 60;
                var nextPublication = _clock.Elapsed.TotalSeconds + PublicationInterval;

                while (true)
                {
                    for (int i = 0; i < 128 && _actions.Reader.TryRead(out var action); i++) action();
                    if (_shuttingDown && _process == null) break;

                    if (!_shuttingDown && _browserLifetime.ShouldStop(_clock.Elapsed)) _stopApplication?.Invoke();

                    var now = _clock.Elapsed.TotalSeconds;
                    if (_stopDeadline is double stopDeadline && now >= stopDeadline) ForceStop();
                    if (_spare != null && now >= _spareDeadline) DiscardSpare();
                    if (now >= nextPublication)
                    {
                        if (_simulation.Ready)
                        {
                            try
                            {
                                _simulation.Tick(now - _lastSimulationTime);
                                ApplySimulationScene();
                                _dirty = true;
                            }
                            catch (Exception exception) { FailSimulation(exception); }
                            _lastSimulationTime = now;
                        }
                        if (_dirty) Publish();
                        // Keep the original cadence when a wake is late; never replay missed publications.
                        var intervals = Math.Floor((now - nextPublication) / PublicationInterval) + 1;
                        nextPublication += intervals * PublicationInterval;
                    }

                    WaitForWork(nextPublication);
                }

                Publish();
                foreach (var browser in _browsers.Values) browser.Messages.Writer.TryComplete();
                _actions.Writer.TryComplete();
                while (_actions.Reader.TryRead(out var remaining)) remaining();
                _closed.TrySetResult(true);
            }
            catch (Exception exception)
            {
                _process?.Tree.Terminate();
                _actions.Writer.TryComplete(exception);
                _closed.TrySetException(exception);
            }
            finally
            {
                DiscardSpare();
                _wake.Dispose();
            }
        }

        private void WaitForWork(double nextPublication)
        {
            var deadline = _dirty || _simulation.Ready ? nextPublication : double.PositiveInfinity;
            if (!_shuttingDown && _browserLifetime.Deadline is TimeSpan lifetimeDeadline)
                deadline = Math.Min(deadline, lifetimeDeadline.TotalSeconds);
            if (_stopDeadline is double stopDeadline) deadline = Math.Min(deadline, stopDeadline);
            if (_spare != null) deadline = Math.Min(deadline, _spareDeadline);

            var remaining = deadline - _clock.Elapsed.TotalSeconds;
            if (!_actions.Reader.TryPeek(out _))
                _wake.Wait(double.IsPositiveInfinity(remaining) ? null : TimeSpan.FromSeconds(Math.Max(0, remaining)));
        }

        private void ApplySimulationScene()
        {
            _scene.Submit(new SceneFrameRequest { RunId = _runId!, Scene = _simulation.Scene() });
            if (_stopping || (_scene.State.TextInput is TextInputPrompt prompt && _input.HasAnsweredPrompt(prompt.Id)))
                _scene.ClearTextInput();
        }

        private void FailSimulation(Exception exception)
        {
            BeginStop(force: true);
            _status = "error";
            _error = "실행 명령 오류: " + exception.Message;
            _output.Enqueue(new OutputLine("stderr", _error));
            while (_output.Count > 1000) _output.Dequeue();
            _outputDirty = true;
            _outputRevision++;
            _dirty = true;
        }

        // Python lifetime
        private StateMessage StartRun(ColorAssetPreparation? preparation = null, bool waitForScreen = false)
        {
            if (_shuttingDown) throw new BlackPyException(503, "실행 프로그램을 종료하는 중입니다.");
            if (_process != null) throw new BlackPyException(409, "이미 실행 중입니다. 중지하거나 다시 시작해 주세요.");
            if (_browsers.Count == 0) throw new BlackPyException(409, "웹 화면을 먼저 열어 주세요.");
            if (!File.Exists(RunnerPath))
                throw new BlackPyException(500, "Python 실행 지원 파일이 없습니다. 실행 프로그램을 다시 배포해 주세요.");
            // Preserve every configured source and its exact encoding for this run.
            preparation?.RequireReady();
            var source = preparation?.Source ?? ProjectLoader.ReadSnapshot(_projectDirectory);
            var images = preparation?.Images ?? ColorAssetPreparation.ReadImages(_projectDirectory, source.Project);

            _output.Clear();
            _outputRevision++;
            _outputDirty = true;
            _lastErrorLine = null;
            _error = null;
            _runId = Guid.NewGuid().ToString("N");
            _source = source;
            _runImages = images;
            _runPreparationId = preparation?.Id;
            if (preparation != null) _runColors = preparation.Colors;
            _preparation = null;
            _scene.BeginRun(_runId);
            _input.BeginRun(_runId);
            _simulation.BeginRun(_runId, source.Project.Actors.Length, preparation?.Colors);
            _status = "running";
            _stopping = false;
            _forcedStop = false;
            _stopDeadline = null;
            _waitingForScreen = waitForScreen;
            _screenDeadline = null;
            _dirty = true;

            try
            {
                var run = TakeSpare() ?? LaunchPython();
                run.Id = _runId;
                _process = run;
                _ = MonitorProcessAsync(run);
                var input = run.Process.StandardInput;
                input.Write("G");
                input.WriteLine(JsonSerializer.Serialize(
                    new RunSnapshot(source, _runId, waitForScreen), StateMessage.JsonOptions));
                input.Close();
                return Snapshot();
            }
            catch (Exception exception)
            {
                _scene.EndRun();
                _input.EndRun();
                _simulation.EndRun();
                _source = null;
                _waitingForScreen = false;
                _status = "error";
                _error = "Python 실행 실패: " + exception.Message;
                throw new BlackPyException(500, _error);
            }
        }

        private static string RunnerPath => Path.Combine(AppContext.BaseDirectory, "_blackpy_runner.py");

        private ProcessRun LaunchPython()
        {
            var info = _python.CreateStartInfo();
            info.ArgumentList.Add("-u");
            info.ArgumentList.Add("-c");
            // Student code starts only after Windows has attached the process to its Job Object.
            // Load runtime dependencies before the project directory can shadow standard modules.
            info.ArgumentList.Add("import sys, os; " +
                "project = os.path.normcase(os.path.realpath(os.getcwd())); " +
                "sys.path = [entry for entry in sys.path " +
                "if os.path.normcase(os.path.realpath(entry or os.curdir)) != project]; " +
                "sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[1]))); " +
                "import runpy, _blackpy_runtime; gate = sys.stdin.buffer.read(1); " +
                "sys.exit(1) if gate != b'G' else None; " +
                "runpy.run_path(sys.argv[1], run_name='__main__')");
            info.ArgumentList.Add(RunnerPath);
            info.WorkingDirectory = _projectDirectory;
            info.Environment["PLAYGROUND_URL"] = _baseUrl;
            info.Environment["PLAYGROUND_TOKEN"] = _token;

            var process = Process.Start(info) ?? throw new InvalidOperationException("Python을 실행하지 못했습니다.");

            try { return new ProcessRun(process); }
            catch
            {
                TryKill(process);
                process.Dispose();
                throw;
            }
        }

        private void ReleaseScreen()
        {
            if (!_waitingForScreen) return;
            _waitingForScreen = false;
            _dirty = true;
        }

        private void PrepareSpare()
        {
            if (_spare != null && _spare.Process.HasExited) DiscardSpare();

            // Starting a run reports the reason when Python cannot be launched.
            try { _spare ??= LaunchPython(); }
            catch (Exception) { return; }
            _spareDeadline = _clock.Elapsed.TotalSeconds + 30;
        }

        private ProcessRun? TakeSpare()
        {
            if (_spare != null && _spare.Process.HasExited) DiscardSpare();
            var spare = _spare;
            _spare = null;
            return spare;
        }

        private void DiscardSpare()
        {
            _spare?.Tree.Terminate();
            _spare?.Dispose();
            _spare = null;
        }

        private Task<StateMessage> BeginStop(bool force = false)
        {
            if (_process == null) return Task.FromResult(Snapshot());

            var waiter = Completion<StateMessage>();
            _stopWaiters.Add(waiter);
            if (!_stopping)
            {
                _stopping = true;
                _waitingForScreen = false;
                _status = "stopped";
                _stopDeadline = _clock.Elapsed.TotalSeconds + 3;
                if (!force)
                {
                    _simulation.RequestStop();
                    if (_simulation.Initialized) ApplySimulationScene();
                }
                _scene.ClearTextInput();
                _dirty = true;
            }
            if (force) ForceStop();
            return waiter.Task;
        }

        private void ForceStop()
        {
            _stopDeadline = null;
            _forcedStop = true;
            _scene.EndRun();
            _input.EndRun();
            _simulation.EndRun();
            if (_process is ProcessRun run) _ = Task.Run(run.Tree.Terminate);
        }

        private async Task MonitorProcessAsync(ProcessRun run)
        {
            var stdout = ReadOutputAsync(run, run.Process.StandardOutput, "stdout");
            var stderr = ReadOutputAsync(run, run.Process.StandardError, "stderr");
            var exitCode = -1;

            try
            {
                await run.Process.WaitForExitAsync();
                // A completed parent must not leave descendants holding redirected pipes open.
                run.Tree.Terminate();
                await Task.WhenAll(stdout, stderr);
                exitCode = run.Process.ExitCode;
            }
            catch (Exception exception)
            {
                await AppendOutputAsync(run.Id, "stderr", exception.Message);
                run.Tree.Terminate();
            }

            try { await DispatchAsync(() => { FinishRun(run, exitCode); return true; }); }
            catch (BlackPyException) { run.Dispose(); }
        }

        private async Task ReadOutputAsync(ProcessRun run, StreamReader reader, string stream)
        {
            var buffer = new char[1024];
            var line = new StringBuilder();
            var previousWasCarriageReturn = false;
            int length;

            while ((length = await reader.ReadAsync(buffer, 0, buffer.Length)) > 0)
            {
                var lines = new List<string>();

                for (int i = 0; i < length; i++)
                {
                    var character = buffer[i];

                    if (character == '\n' && previousWasCarriageReturn)
                    {
                        previousWasCarriageReturn = false;
                        continue;
                    }

                    previousWasCarriageReturn = character == '\r';

                    if (character == '\r' || character == '\n')
                    {
                        lines.Add(line.ToString());
                        line.Clear();
                    }
                    else
                    {
                        line.Append(character);

                        if (line.Length >= 2048)
                        {
                            lines.Add(line.ToString());
                            line.Clear();
                        }
                    }
                }

                if (lines.Count > 0) await AppendOutputAsync(run.Id, stream, lines);
            }

            if (line.Length > 0) await AppendOutputAsync(run.Id, stream, line.ToString());
        }

        private Task AppendOutputAsync(string runId, string stream, string text) =>
            AppendOutputAsync(runId, stream, new[] { text });

        private Task AppendOutputAsync(string runId, string stream, IEnumerable<string> lines) => DispatchAsync(() =>
        {
            if (_runId != runId) return false;

            foreach (var text in lines)
            {
                _output.Enqueue(new OutputLine(stream, text));
                while (_output.Count > 1000) _output.Dequeue();
                if (stream == "stderr" && !string.IsNullOrWhiteSpace(text)) _lastErrorLine = text;
            }
            _outputDirty = true;
            _outputRevision++;
            _dirty = true;
            return true;
        });

        private void FinishRun(ProcessRun run, int exitCode)
        {
            if (_process != run) { run.Dispose(); return; }

            _process = null;
            _waitingForScreen = false;
            _scene.EndRun();
            _input.EndRun();
            _simulation.EndRun();
            _source = null;
            run.Dispose();

            if (!_stopping || (!_forcedStop && exitCode != 0))
            {
                _status = exitCode == 0 ? "completed" : "error";
                if (exitCode != 0) _error = _lastErrorLine ?? "Python 코드 실행 중 오류가 발생했습니다.";
            }

            _stopping = false;
            _stopDeadline = null;
            _dirty = true;
            var stopped = Snapshot();
            foreach (var waiter in _stopWaiters) waiter.TrySetResult(stopped);
            _stopWaiters.Clear();

            var restart = _restartWaiter;
            var preparation = _restartPreparation;
            _restartWaiter = null;
            _restartPreparation = null;

            if (restart != null)
            {
                try { restart.TrySetResult(StartRun(preparation, _restartWaitsForScreen)); }
                catch (Exception exception) { restart.TrySetException(exception); }
            }
        }

        // Snapshots and shutdown
        private void RequireActiveRun(string runId)
        {
            if ((_status != "running" && !(_stopping && !_forcedStop && _status == "stopped"))
                || _process == null || runId != _runId)
                throw new BlackPyException(409, "끝났거나 다른 실행의 요청입니다.");
        }

        private StateMessage Snapshot()
        {
            if (_outputDirty)
            {
                _outputSnapshot = _output.ToArray();
                _outputDirty = false;
            }

            return new StateMessage
            {
                Status = _status,
                RunId = _runId,
                PreparationId = _runPreparationId,
                Waiting = _waitingForScreen,
                Scene = _scene.State,
                Error = _error,
                Output = _outputSnapshot,
                OutputRevision = _outputRevision,
            };
        }

        private void Publish()
        {
            var snapshot = Snapshot();
            foreach (var browser in _browsers.Values) browser.Messages.Writer.TryWrite(snapshot);
            _dirty = false;
        }

        public async Task ShutdownAsync()
        {
            if (_closed.Task.IsCompleted) { await _closed.Task; return; }

            try
            {
                await DispatchAsync(() =>
                {
                    _shuttingDown = true;
                    _restartWaiter?.TrySetException(new BlackPyException(503, "실행 프로그램이 종료됩니다."));
                    _restartWaiter = null;
                    BeginStop();
                    return true;
                });
            }
            catch (BlackPyException) { }

            await _closed.Task;
        }

        public async ValueTask DisposeAsync() => await ShutdownAsync();

        private static void TryKill(Process? process)
        {
            if (process == null) return;

            try { if (!process.HasExited) process.Kill(true); }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
        }

        private static TaskCompletionSource<T> Completion<T>() =>
            new(TaskCreationOptions.RunContinuationsAsynchronously);

        private class ProcessRun : IDisposable
        {
            public string Id { get; set; } = "";
            public Process Process { get; }
            public ProcessTree Tree { get; }

            public ProcessRun(Process process)
            {
                Process = process;
                Tree = new ProcessTree(process);
            }

            public void Dispose()
            {
                Tree.Dispose();
                Process.Dispose();
            }
        }
    }
}
