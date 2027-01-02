"""고정한 프로젝트의 프레임, 입력과 이벤트 호출을 관리합니다."""

import asyncio
import base64
from copy import deepcopy
from functools import partial
import http.client
import inspect
import io
import json
import linecache
import math
import os
from pathlib import Path
import sys
import time
import tokenize
import types
import unicodedata
from urllib.parse import urlencode, urlsplit

from blackpy import (
    CURRENT_OBJECT, EXECUTION, LIFECYCLE_HANDLER, MOVEMENT, STOP_HANDLER, WALL_NAMES, WALL_TYPE,
    ScriptObject, number,
)
from _blackpy_compiler import compile_script


EVENT_ARGUMENTS = {
    "시작했을_때": 0, "업데이트될_때": 0, "멈췄을_때": 0,
    "활성화됐을_때": 0, "비활성화됐을_때": 0, "삭제됐을_때": 0,
    "방송_받았을_때": 1,
    "키_누름": 1, "키_누름_중": 1, "키_누름_끝": 1,
    "자신_클릭": 0, "자신_클릭_중": 0, "자신_클릭_끝": 0,
    "닿았을_때": 1, "닿는_중": 1, "닿는_중_종료": 1,
}
CONTINUOUS_EVENTS = {"키_누름_중", "자신_클릭_중", "닿는_중", "업데이트될_때"}
CONTACT_EVENTS = {"닿았을_때", "닿는_중", "닿는_중_종료"}
LIFETIME_EVENTS = {"시작했을_때", "활성화됐을_때", "비활성화됐을_때", "삭제됐을_때", "멈췄을_때"}
# Originals and clones together. The C# side checks the same number in StageLimits.
MAXIMUM_ACTORS = 256


async def invoke(function, *args, **kwargs):
    obj = CURRENT_OBJECT.get()
    if not script_allowed(obj):
        raise asyncio.CancelledError()
    result = function(*args, **kwargs)
    result = await result if inspect.isawaitable(result) else result
    if not script_allowed(obj):
        raise asyncio.CancelledError()
    return result


def script_allowed(obj):
    return (obj is None or (not obj.deleted and (
        obj.available or STOP_HANDLER.get() or LIFECYCLE_HANDLER.get() is obj
    )))


class _ContactName(str):
    """Compare like a name while retaining the exact peer for lookups, even after a rename."""

    def __new__(cls, actor):
        value = super().__new__(cls, actor.name)
        value.identity = actor.id
        value.tag = actor.get_tag()
        value.type_name = actor.type_name
        return value

    def __deepcopy__(self, memo):
        return self


class ObjectReference:
    """Expose selected commands, script functions and existing object variables."""

    __slots__ = ("_object",)

    def __init__(self, obj):
        object.__setattr__(self, "_object", obj)

    def __deepcopy__(self, memo):
        # References keep their identity even after their target is deleted.
        return self

    def 활성화_상태_가져오기(self):
        return self._object.active

    def 실행_여부_가져오기(self):
        return self._object.game_running

    def 태그_가져오기(self):
        return self._object.get_tag()

    def 태그_정하기(self, value):
        if self._object.deleted or self._object.deleting:
            raise ReferenceError("이미 삭제된 객체의 태그는 바꿀 수 없어요.")
        self._object.set_tag(value)

    async def 활성화_상태_설정하기(self, value):
        await self._object.set_active(value)

    def 위치_가져오기(self):
        obj = self._object
        if obj.deleted or obj.deleting:
            raise ReferenceError("이미 삭제된 객체의 위치는 가져올 수 없어요.")
        return obj.get_position()

    def 위치_정하기(self, *values):
        obj = self._object
        if obj.deleted or obj.deleting:
            raise ReferenceError("이미 삭제된 객체의 위치는 바꿀 수 없어요.")
        obj.set_position(*values)

    def 복제하기(self):
        return self._object.clone()

    async def 삭제하기(self):
        await self._object.delete()

    def __getattr__(self, name):
        obj = self._object
        function = _script_function(obj, name)
        if function is None:
            return _object_variables(obj, name)[name]

        async def call(*args, **kwargs):
            return await obj.runtime.call_object(obj, function, args, kwargs)

        return call

    def __setattr__(self, name, value):
        obj = self._object
        if _script_function(obj, name) is not None or hasattr(type(self), name):
            raise AttributeError(f"'{name}'은 객체에서 이미 쓰는 이름이에요. 다른 변수 이름을 사용해 주세요.")
        _object_variables(obj, name)[name] = value

    def __delattr__(self, name):
        raise AttributeError("객체 변수는 그 객체의 파일에서 자신으로 지워 주세요.")


def _script_function(obj, name):
    if obj.deleted:
        raise ReferenceError("이미 삭제된 객체예요.")
    function = obj.namespace.get(name)
    if (not name.startswith("_") and inspect.isfunction(function)
            and function.__globals__ is obj.namespace):
        return function
    return None


def _object_variables(obj, name):
    # A reference can exist before the target file has been initialized.
    variables = obj.namespace.get("자신")
    if variables is None or name not in vars(variables):
        raise AttributeError(
            f"'{obj.name}' 객체에 '{name}' 변수나 함수가 없어요. "
            f"변수라면 '{obj.name}'에서 자신.{name}에 먼저 값을 넣어 주세요."
        )
    return vars(variables)


class ProjectRuntime:
    """한 실행 안의 객체와 협력 실행 작업을 소유합니다."""

    def __init__(self, snapshot, maximum_calls=4096):
        self.project = snapshot["project"]
        self.sources = snapshot["sources"]
        self.waits_for_screen = snapshot.get("waitForScreen", False)
        self.maximum_calls = maximum_calls
        self.prepared = None
        self.remote_exchange = None
        self.background_kind = "plain"
        self.message = ""
        self.stamps = []
        self.mouse_position = (0.0, 0.0)
        self.objects = []
        self.global_variables = types.SimpleNamespace()
        specifications = [self.project["background"], *self.project.get("actors", [])]

        for index, specification in enumerate(specifications):
            script_type = type(f"Script_{index}", (ScriptObject,), {})
            self.objects.append(script_type(self, specification, index, index == 0))

        self.background = self.objects[0]
        self.actors = self.objects[1:]
        actor_names = {actor.name for actor in self.actors}
        # Contact events can name an object that was deleted or renamed before the handler ran.
        self.known_types = {obj.name: obj.type_name for obj in self.objects}
        self.object_references = {obj.id: ObjectReference(obj) for obj in self.objects}
        if "배경" in actor_names:
            raise ValueError("배경은 캐릭터 이름으로 사용할 수 없어요.")
        if "마우스" in actor_names:
            raise ValueError("마우스는 위치 조회에 사용하는 이름이므로 캐릭터 이름으로 사용할 수 없어요.")
        if actor_names.intersection(WALL_NAMES.values()):
            raise ValueError("왼쪽_벽, 오른쪽_벽, 위쪽_벽, 아래쪽_벽은 벽 접촉에 사용하는 이름이에요.")
        self.held_keys = set()
        self.pointer_target = None
        self.event_keys = set()
        self.event_pointer_target = None
        self.contacts = {actor.id: set() for actor in self.actors}
        self.tasks = set()
        self.task_owners = {}
        self.cancelled_tasks = set()
        self.stop_tasks = set()
        self.stop_deadlines = {}
        self.pending_stops = []
        self.guards = set()
        self.motions = []
        self.active_movements = []
        self.timers = []
        self.elapsed = 0.0
        self.error = None
        self.stopped = False
        self.initialized = False
        self.input_requests = []
        self.input_sequence = 0
        self.physics_step = None
        self.keyboard_generation = 0
        self.pointer_generation = 0
        self.contact_generations = {actor.id: 0 for actor in self.actors}
        self.update_generations = {obj.id: 0 for obj in self.objects}
        self.update_rates = {}
        self.query_generations = {obj.id: 0 for obj in self.objects}
        self.pending_queries = {}
        self.query_sequence = 0
        self.input_generation = 0
        self.rate_revision = 0
        self.motion_sequence = 0
        self.remote_motions = {}
        self.completed_ack = []
        self.contact_ack = 0
        self.remote_tick = -1
        self.clone_sequence = 0
        self.lifecycle_tasks = set()
        self.transition_queues = {}
        self.transition_workers = {}
        self.retired_names = {}

    async def checkpoint(self):
        obj = CURRENT_OBJECT.get()
        if self.stopped or not script_allowed(obj):
            raise asyncio.CancelledError()
        await asyncio.sleep(0)

    def prepare(self):
        """학생 코드를 실행하지 않고 모든 파일을 먼저 컴파일합니다."""
        source_map = {}
        for entry in self.sources:
            filename = str(Path(entry["filename"]).resolve())
            source_bytes = base64.b64decode(entry["source"], validate=True)
            encoding, _ = tokenize.detect_encoding(io.BytesIO(source_bytes).readline)
            source = source_bytes.decode(encoding)
            source_map[Path(filename).name.casefold()] = (filename, source)
            linecache.cache[filename] = (len(source_bytes), None, source.splitlines(True), filename)

        # Compile every file once before running any initialization or event.
        compiled = {}
        prepared = []
        for obj in self.objects:
            key = Path(obj.filename).name.casefold()
            try:
                filename, source = source_map[key]
            except KeyError as error:
                raise ValueError(f"{obj.filename} 파일의 실행본이 없어요.") from error
            if key not in compiled:
                compiled[key] = compile_script(source, filename)
            prepared.append((obj, filename, source, compiled[key]))
        self.prepared = prepared

    async def initialize(self):
        if self.prepared is None:
            self.prepare()
        for obj, filename, source, code in self.prepared:
            namespace = {
                "__name__": f"__blackpy_script_{obj.id}__",
                "__file__": filename, "__package__": None,
                "__blackpy_actor__": obj,
                "__blackpy_call__": invoke,
                "__blackpy_checkpoint__": self.checkpoint,
                "자신": types.SimpleNamespace(),
                "전역": self.global_variables,
                "input": partial(self.read_input, obj),
                **obj.commands(),
            }
            obj.namespace = namespace
            obj.filename = filename
            # Actors that name one file with different letter case still share one type.
            obj.type_name = Path(filename).stem
            self.known_types[obj.name] = obj.type_name
            context = EXECUTION.set((False, 0.0))
            try:
                initialization = eval(code, namespace, namespace)
                if inspect.isawaitable(initialization):
                    await initialization
            except SystemExit as error:
                if error.code in (None, 0):
                    self.stopped = True
                    return
                raise RuntimeError(f"코드가 종료 값 {error.code}로 끝났어요.") from error
            finally:
                EXECUTION.reset(context)

            for name, count in EVENT_ARGUMENTS.items():
                function = namespace.get(name)
                if function is None or (obj.is_background and name in CONTACT_EVENTS):
                    continue
                line = getattr(getattr(function, "__code__", None), "co_firstlineno", 1)
                try:
                    if not inspect.iscoroutinefunction(function):
                        raise TypeError("일반 def로 정의해야 합니다.")
                    inspect.signature(function).bind(*([None] * count))
                except (TypeError, ValueError) as error:
                    raise SyntaxError(
                        f"{name}: 입력값 {count}개를 받는 일반 def로 작성해 주세요. {error}",
                        (filename, line, 1, source.splitlines()[line - 1]),
                    ) from error
                obj.handlers[name] = function
                setattr(type(obj), name, staticmethod(function))

        self.initialized = True

    def start(self):
        for obj in list(self.objects):
            self.begin_activation(obj)

    def begin_activation(self, obj):
        if not obj.available:
            return
        if not obj.has_started:
            obj.has_started = True
            self.dispatch(obj, "시작했을_때", queued=True)
        self.dispatch(obj, "활성화됐을_때", queued=True)

    @property
    def persistent(self):
        return (any(name not in LIFETIME_EVENTS
                    for obj in self.objects if obj.available for name in obj.handlers)
                or any(actor.available and actor.physics == "물리" for actor in self.actors))

    def require_running(self):
        if not self.initialized:
            raise RuntimeError("객체와 방송 명령은 시작 또는 이벤트 함수 안에서 사용해 주세요.")

    def broadcast(self, message):
        self.require_running()
        if (not isinstance(message, str) or not message.strip()
                or len(message.encode("utf-16-le", errors="surrogatepass")) > 160):
            raise ValueError("방송에는 1~80자의 비어 있지 않은 문자열을 넣어 주세요.")
        recipients = [obj for obj in self.objects
                      if obj.available and "방송_받았을_때" in obj.handlers]
        if len(self.tasks) + len(recipients) > self.maximum_calls:
            raise RuntimeError("동시에 실행하는 방송 함수가 너무 많아요.")
        for obj in recipients:
            self.dispatch(obj, "방송_받았을_때", (message,), queued=True)

    def clone(self, source):
        self.require_running()
        if source.deleted or source.deleting:
            raise ReferenceError("이미 삭제된 객체는 복제할 수 없어요.")
        if len(self.actors) >= MAXIMUM_ACTORS:
            raise RuntimeError(f"캐릭터는 복제한 객체를 포함하여 {MAXIMUM_ACTORS}개까지 만들 수 있어요.")
        self.clone_sequence += 1
        specification = {
            "name": source.name, "tag": source.get_tag(), "file": source.filename, "kind": source.kind,
            "costumes": [source.costumes[source.costume_index]],
            "x": source._position[0], "y": source._position[1],
            "heading": source._heading, "speed": source._speed, "scale": source._scale,
            "visible": source._visible, "active": True, "physics": source._physics,
            "mass": source._mass, "gravity": source._gravity, "trigger": source._trigger,
        }
        if source.base_size is not None:
            specification["width"], specification["height"] = source.base_size
        script_type = type(f"Script_clone_{self.clone_sequence}", (ScriptObject,), {})
        obj = script_type(self, specification, self.clone_sequence)
        obj.id = f"clone-{self.clone_sequence}"
        obj.is_clone = True
        obj.type_name = source.type_name
        obj.costumes = [costume.copy() for costume in source.costumes]
        obj.costume_index, obj.kind, obj.image = source.costume_index, source.kind, source.image
        obj._mirrored = source._mirrored
        obj._drawing_heading_offset = source._drawing_heading_offset
        obj._color, obj._opacity, obj._hue = source._color, source._opacity, source._hue
        obj._physics_commands.clear()
        obj._physics_baseline = obj.physics_snapshot()
        namespace = dict(source.namespace)
        # Copy actor data while preserving shared state and live object references.
        memo = {id(self.global_variables): self.global_variables}
        namespace["자신"] = deepcopy(source.namespace["자신"], memo)
        namespace.update(obj.commands())
        namespace.update({
            "__name__": f"__blackpy_script_{obj.id}__", "__blackpy_actor__": obj,
            "input": partial(self.read_input, obj),
        })
        # Rebind code without replaying module assignments, imports or decorators.
        functions = {}
        for name, value in source.namespace.items():
            if not inspect.isfunction(value) or value.__globals__ is not source.namespace:
                continue
            if value not in functions:
                function = types.FunctionType(value.__code__, namespace, value.__name__,
                                              value.__defaults__, value.__closure__)
                function.__kwdefaults__ = value.__kwdefaults__
                function.__annotations__ = value.__annotations__.copy()
                function.__dict__.update(value.__dict__)
                functions[value] = function
            namespace[name] = functions[value]
        obj.namespace = namespace
        obj.handlers = {name: functions[function] for name, function in source.handlers.items()}
        for name, function in obj.handlers.items():
            setattr(script_type, name, staticmethod(function))
        self.objects.append(obj)
        self.actors.append(obj)
        reference = ObjectReference(obj)
        self.object_references[obj.id] = reference
        self.contacts[obj.id] = set()
        self.contact_generations[obj.id] = 0
        self.begin_activation(obj)
        return reference

    async def set_active(self, obj, value):
        self.require_running()
        if not isinstance(value, bool):
            raise TypeError("활성화 상태에는 True 또는 False를 넣어 주세요.")
        if obj.deleted or obj.deleting or obj.stopped:
            return
        await self.transition(obj, "enable" if value else "disable")

    async def delete(self, obj):
        self.require_running()
        if obj.deleted or obj.deleting:
            return
        obj.deleting = True
        await self.transition(obj, "delete")

    async def transition(self, obj, action):
        future = asyncio.get_running_loop().create_future()
        # A caller can be cancelled by its own disable/delete request.
        future.add_done_callback(lambda done: None if done.cancelled() else done.exception())
        self.transition_queues.setdefault(obj.id, []).append((action, future))
        if obj.id not in self.transition_workers:
            worker = asyncio.create_task(self.run_transitions(obj))
            self.transition_workers[obj.id] = worker
            self.lifecycle_tasks.add(worker)
            self.tasks.add(worker)
            self.task_owners[worker] = obj
            worker.add_done_callback(lambda done: self.finish(done, None))
        if LIFECYCLE_HANDLER.get() is not obj:
            await asyncio.shield(future)

    async def run_transitions(self, obj):
        queue = self.transition_queues[obj.id]
        current = None
        try:
            while queue:
                action, current = queue.pop(0)
                if not obj.deleted:
                    if action == "enable":
                        if not obj._active and not obj.stopped and not obj.deleting:
                            obj._active = True
                            obj.queue_physics("active", 1)
                            self.begin_activation(obj)
                    elif action == "disable":
                        await self.deactivate(obj)
                    else:
                        try:
                            await self.deactivate(obj)
                            await self.cleanup_handler(obj, "삭제됐을_때")
                        finally:
                            self.remove_object(obj)
                if not current.done():
                    current.set_result(None)
                current = None
        except BaseException as error:
            if current is not None and not current.done():
                if isinstance(error, asyncio.CancelledError):
                    current.cancel()
                else:
                    current.set_exception(error)
            raise
        finally:
            for _, future in queue:
                future.cancel()
            self.transition_queues.pop(obj.id, None)
            self.transition_workers.pop(obj.id, None)

    async def deactivate(self, obj):
        if not obj._active:
            return
        obj._active = False
        obj.queue_physics("active", 0)
        self.cancel_object_actions(obj)
        await self.cleanup_handler(obj, "비활성화됐을_때")

    async def cleanup_handler(self, obj, event):
        task = self.dispatch(obj, event, queued=True, cleanup=True)
        if task is None:
            return
        try:
            await asyncio.wait_for(task, timeout=2.0)
        except asyncio.TimeoutError:
            print(f"{obj.name}: {event} 정리를 2초 안에 마치지 못해 끝냈어요.", flush=True)

    def cancel_object_actions(self, obj):
        self.invalidate_updates_and_queries(obj)
        for task, owner in list(self.task_owners.items()):
            if owner is obj and task not in self.lifecycle_tasks and task not in self.stop_tasks:
                self.cancelled_tasks.add(task)
                task.cancel()
        self.motions[:] = [motion for motion in self.motions if motion["actor"] is not obj]
        for request in list(self.input_requests):
            if request["owner"] is obj:
                request["future"].cancel()
                self.input_requests.remove(request)
        for attribute in ("pointer_target", "event_pointer_target"):
            if getattr(self, attribute) is obj:
                setattr(self, attribute, None)
        obj._speech_deadline = None
        obj._speech_hold = None
        obj.set_speech("")

    def invalidate_updates_and_queries(self, obj):
        self.update_generations[obj.id] = self.update_generations.get(obj.id, 0) + 1
        self.update_rates.pop(obj.id, None)
        self.query_generations[obj.id] = self.query_generations.get(obj.id, 0) + 1
        for identity, query in list(self.pending_queries.items()):
            if query["actor"] is obj:
                query["future"].cancel()
                self.pending_queries.pop(identity, None)

    def remove_object(self, obj):
        self.cancel_object_actions(obj)
        # A deleted object cannot retain a concurrent stop cleanup task.
        for task, owner in list(self.task_owners.items()):
            if owner is obj and task in self.stop_tasks:
                self.cancelled_tasks.add(task)
                task.cancel()
        self.retired_names[obj.id] = _ContactName(obj)
        obj._active = False
        obj.deleted = True
        obj._physics_commands.clear()
        if obj in self.objects:
            self.objects.remove(obj)
            self.actors.remove(obj)
        self.object_references.pop(obj.id, None)
        self.contacts.pop(obj.id, None)
        self.contact_generations.pop(obj.id, None)
        self.update_generations.pop(obj.id, None)
        self.query_generations.pop(obj.id, None)
        self.stop_deadlines.pop(obj.id, None)
        self.pending_stops[:] = [target for target in self.pending_stops if target is not obj]

    def request_stop(self):
        if not self.initialized:
            raise RuntimeError("멈추기는 시작 또는 이벤트 함수 안에서 사용해 주세요.")
        current = asyncio.current_task()
        for target in self.objects:
            if target.stopped or target.deleted or target.deleting:
                continue
            target.stopped = True
            self.invalidate_updates_and_queries(target)
            target._speech_hold = None
            target._speech_deadline = None
            if not target.is_background:
                target.queue_physics("halt")
            for task, owner in list(self.task_owners.items()):
                if (owner is target and task is not current and task not in self.stop_tasks
                        and task not in self.lifecycle_tasks):
                    self.cancelled_tasks.add(task)
                    task.cancel()
            self.motions[:] = [motion for motion in self.motions if motion["actor"] is not target]
            if self.remote_exchange is None:
                self.begin_stop_handler(target)
            else:
                # Freeze the independent simulation before user cleanup can run.
                self.pending_stops.append(target)

    def begin_stop_handler(self, obj):
        if obj.deleted or obj.deleting:
            return
        self.stop_deadlines[obj.id] = time.perf_counter() + 2.0
        self.dispatch(obj, "멈췄을_때")

    def expire_stop_handlers(self):
        now = time.perf_counter()
        for task in list(self.stop_tasks):
            obj = self.task_owners.get(task)
            if (obj is not None and now >= self.stop_deadlines.get(obj.id, float("inf"))
                    and not task.done()):
                self.cancelled_tasks.add(task)
                task.cancel()
                print(f"{obj.name}: 멈췄을_때 정리를 2초 안에 마치지 못해 끝냈어요.", flush=True)

    def finish_if_idle(self):
        if self.persistent or self.tasks or self.speech_pending or self.pending_stops:
            return False
        if all(obj.stopped for obj in self.objects):
            return True
        self.request_stop()
        return not self.tasks and not self.pending_stops

    @property
    def speech_pending(self):
        return any(obj._speech_deadline is not None or obj._speech_hold is not None
                   for obj in self.objects)

    def hold_lasts(self, movement):
        # Unlike movement, speech ignores generations so a held message does not
        # flicker when the contact set changes while the hold continues.
        source, actor = movement["source"], movement["actor"]
        if source == "keyboard":
            return self.movement_active(movement)
        if source == "pointer":
            return self.pointer_target is actor
        if source == "update":
            return actor.available and not self.stopped
        return bool(self.contacts.get(actor.id))

    def expire_speech(self):
        for obj in self.objects:
            if obj._speech_hold is not None:
                if not self.hold_lasts(obj._speech_hold):
                    obj.set_speech("")
            elif obj._speech_deadline is not None and self.elapsed + 1e-12 >= obj._speech_deadline:
                obj.set_speech("")

    def dispatch(self, obj, event, args=(), delta_time=0.0, queued=False, cleanup=False):
        function = obj.handlers.get(event)
        stopping = event == "멈췄을_때"
        if (function is None or self.stopped or obj.deleted
                or (not obj.available and not stopping and not cleanup)):
            return None
        continuous = event in CONTINUOUS_EVENTS
        detail = args[0] if event in ("키_누름", "키_누름_끝") else None
        guard = (obj.id, event, detail)
        guarded = event == "업데이트될_때" or (not continuous and not queued)
        if guarded and guard in self.guards:
            return None
        if not stopping and not cleanup and len(self.tasks) >= self.maximum_calls:
            raise RuntimeError(
                f"동시에 실행하는 함수가 {self.maximum_calls}개를 넘었어요. "
                "'중' 함수의 긴 기다리기나 반복을 확인해 주세요.",
            )
        if guarded:
            self.guards.add(guard)
        movement = self.movement_context(obj, event, args) if continuous else None
        task = asyncio.create_task(self.execute(function, args, continuous, delta_time, movement,
                                                obj=obj, stopping=stopping, cleanup=cleanup))
        self.tasks.add(task)
        self.task_owners[task] = obj
        if stopping:
            self.stop_tasks.add(task)
        if cleanup:
            self.lifecycle_tasks.add(task)
        task.add_done_callback(lambda done: self.finish(done, guard if guarded else None))
        return task

    async def execute(self, function, args, continuous, delta_time, movement=None,
                      *, obj=None, stopping=False, cleanup=False, kwargs=None):
        context = EXECUTION.set((continuous, delta_time))
        movement_token = MOVEMENT.set(movement)
        object_token = CURRENT_OBJECT.set(obj)
        stop_token = STOP_HANDLER.set(stopping)
        lifecycle_token = LIFECYCLE_HANDLER.set(obj if cleanup else None)
        if movement is not None:
            self.active_movements.append(movement)
        completed = False
        try:
            if not script_allowed(obj):
                return
            if (movement is not None and movement["source"] != "update"
                    and self.remote_exchange is not None):
                self.send_rate(movement)
            result = await function(*args, **(kwargs or {}))
            completed = True
            return result
        except SystemExit as error:
            if error.code in (None, 0):
                self.stopped = True
            else:
                raise RuntimeError(f"코드가 종료 값 {error.code}로 끝났어요.") from error
        finally:
            if movement is not None:
                if movement["source"] == "update":
                    # Keep the previous rate across a slow query or callback. An
                    # omitted movement in the completed callback releases it.
                    if not completed or not movement.get("changed", False):
                        movement.update(x=0.0, y=0.0, rotation=0.0, forward=0.0)
                        movement.pop("target", None)
                        self.send_rate(movement)
                self.active_movements.remove(movement)
            LIFECYCLE_HANDLER.reset(lifecycle_token)
            STOP_HANDLER.reset(stop_token)
            CURRENT_OBJECT.reset(object_token)
            MOVEMENT.reset(movement_token)
            EXECUTION.reset(context)

    async def call_object(self, obj, function, args, kwargs):
        if not obj.available:
            return None
        if len(self.tasks) >= self.maximum_calls:
            raise RuntimeError("동시에 실행하는 객체 함수가 너무 많아요.")
        caller = CURRENT_OBJECT.get()
        parent = asyncio.current_task()
        detached = [False]
        task = asyncio.create_task(self.execute(function, args, False, 0.0, obj=obj, kwargs=kwargs))
        self.tasks.add(task)
        self.task_owners[task] = obj
        task.add_done_callback(lambda done: self.finish(done, None, report_error=detached[0]))
        try:
            # Stopping a caller does not stop the target object's owned action.
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            if (parent not in self.cancelled_tasks and not obj.available
                    and script_allowed(caller)):
                return None
            detached[0] = True
            if task.done():
                self.finish(task, None)
            raise

    def movement_context(self, actor, event, args):
        if event == "업데이트될_때":
            source = "update"
            generation = self.update_generations.get(actor.id, 0) + 1
            self.update_generations[actor.id] = generation
        elif event == "키_누름_중":
            source, generation = "keyboard", self.keyboard_generation
        elif event == "자신_클릭_중":
            source, generation = "pointer", self.pointer_generation
        else:
            source = "contact:" + actor.id
            generation = self.contact_generations[actor.id]
        self.rate_revision += 1
        return {"actor": actor, "source": source, "generation": generation,
                "revision": self.rate_revision, "x": 0.0, "y": 0.0,
                "rotation": 0.0, "forward": 0.0,}

    def movement_active(self, movement):
        if movement is None:
            return True
        if self.stopped or not movement["actor"].available:
            return False
        source, generation = movement["source"], movement["generation"]
        if source == "keyboard":
            return bool(self.held_keys) and self.keyboard_generation == generation
        if source == "pointer":
            return (self.pointer_target is movement["actor"]
                    and self.pointer_generation == generation)
        if source == "update":
            return self.update_generations.get(movement["actor"].id) == generation
        actor_id = movement["actor"].id
        return bool(self.contacts[actor_id]) and self.contact_generations[actor_id] == generation

    def send_rate(self, movement):
        if self.movement_active(movement) and not movement["actor"].is_background:
            if movement["source"] == "update" and self.remote_exchange is None:
                self.update_rates[movement["actor"].id] = movement.copy()
                return
            target_x, target_y, speed = movement.get("target", (0.0, 0.0, 0.0))
            movement["actor"].queue_physics(
                "rate", movement["x"], movement["y"], rotation=movement["rotation"],
                forward=movement["forward"],
                targetX=target_x, targetY=target_y, targetSpeed=speed,
                source=movement["source"], generation=movement["generation"],
                revision=movement["revision"],
            )

    def change_rate(self, actor, x=0.0, y=0.0, rotation=0.0, forward=0.0):
        movement = MOVEMENT.get()
        if movement is None or not self.movement_active(movement):
            return
        movement["x"] += x
        movement["y"] += y
        movement["rotation"] += rotation
        movement["forward"] += forward
        movement["changed"] = True
        self.send_rate(movement)

    @staticmethod
    def target_step(actor, target, delta_time):
        if target is None:
            return 0.0, 0.0

        x, y, speed = target
        dx, dy = x - actor.position[0], y - actor.position[1]
        distance = math.hypot(dx, dy)
        if distance == 0:
            return 0.0, 0.0

        fraction = min(1.0, speed * delta_time / distance)
        return dx * fraction, dy * fraction

    def track_position(self, actor, position, speed, delta_time):
        movement = MOVEMENT.get()
        if not self.movement_active(movement):
            return

        target = (*position, min(speed, sys.float_info.max))
        if movement is None or (self.remote_exchange is None and movement["source"] != "update"):
            actor.apply_delta(*self.target_step(actor, target, delta_time))
            return

        movement["target"] = target
        movement["changed"] = True
        self.send_rate(movement)

    def clear_target(self):
        movement = MOVEMENT.get()
        if movement is not None and ("target" in movement or movement["source"] == "update"):
            movement.pop("target", None)
            self.send_rate(movement)

    def reflect_motion(self, actor, axis):
        coordinate = "x" if axis == "가로" else "y"
        for motion in self.motions:
            if motion["actor"] is actor:
                motion[coordinate] = -motion[coordinate]
                motion["heading"] = -motion["heading"]
        for movement in (*self.active_movements, *self.update_rates.values()):
            if movement["actor"] is not actor:
                continue

            if "target" in movement:
                x, y, speed = movement["target"]
                if axis == "가로":
                    x = 2 * actor.position[0] - x
                else:
                    y = 2 * actor.position[1] - y
                movement["target"] = (x, y, speed)
            movement[coordinate] = -movement[coordinate]
            movement["rotation"] = -movement["rotation"]
            movement["heading_fixed"] = True

    def finish(self, task, guard, report_error=True):
        self.tasks.discard(task)
        self.task_owners.pop(task, None)
        self.cancelled_tasks.discard(task)
        self.stop_tasks.discard(task)
        self.lifecycle_tasks.discard(task)
        if guard is not None:
            self.guards.discard(guard)
        if task.cancelled():
            return
        error = task.exception()
        if report_error and error is not None and self.error is None:
            self.error = error
            self.stopped = True

    async def animate(self, actor, x, y, heading, duration, *, wait=True):
        if not actor.available:
            return
        if not self.initialized:
            raise RuntimeError("이동과 회전은 시작 또는 이벤트 함수 안에서 사용해 주세요.")
        if self.remote_exchange is None and duration == 0:
            actor.apply_delta(x, y, heading)
            return

        future = asyncio.get_running_loop().create_future()
        if self.remote_exchange is not None:
            self.motion_sequence += 1
            token = str(self.motion_sequence)
            actor.queue_physics("motion", x, y, token=token, rotation=heading, duration=duration)
            self.remote_motions[token] = future
            future.add_done_callback(lambda _: self.remote_motions.pop(token, None))
        else:
            motion = {
                "actor": actor, "x": x, "y": y, "heading": heading,
                "duration": duration, "elapsed": 0.0, "future": future,
            }
            self.motions.append(motion)

            def remove_motion(_):
                if motion in self.motions:
                    self.motions.remove(motion)

            future.add_done_callback(remove_motion)

        if wait:
            await future
        else:
            # Detached trips keep the stage alive and share their actor's cancellation.
            self.tasks.add(future)
            self.task_owners[future] = actor
            future.add_done_callback(lambda done: self.finish(done, None))

    async def wait(self, seconds):
        if not self.initialized:
            raise RuntimeError("기다리기는 시작 또는 이벤트 함수 안에서 사용해 주세요.")
        seconds = number(seconds, "기다리는 시간", 0, 3600)
        if seconds == 0:
            await self.checkpoint()
            return
        future = asyncio.get_running_loop().create_future()
        timer = (self.elapsed + seconds, future)
        self.timers.append(timer)
        try:
            await future
        finally:
            if timer in self.timers:
                self.timers.remove(timer)

    async def read_input(self, actor, prompt="", /):
        if EXECUTION.get()[0]:
            raise RuntimeError("input은 매 프레임 실행되는 '중'·업데이트 이벤트 대신 시작 또는 일반 이벤트에서 사용해 주세요.")
        if self.stopped:
            raise asyncio.CancelledError()

        message = str(prompt)
        if len(message.encode("utf-16-le", errors="surrogatepass")) > 4000:
            raise ValueError("input 질문은 2,000자 이내로 작성해 주세요.")
        if len(self.input_requests) >= self.maximum_calls or self.input_sequence >= 2147483647:
            raise RuntimeError("입력 요청이 너무 많아요. 반복문과 이벤트를 확인해 주세요.")

        self.input_sequence += 1
        future = asyncio.get_running_loop().create_future()
        request = {
            "id": self.input_sequence, "message": message,
            "actor": actor.name, "owner": actor, "future": future,
        }
        self.input_requests.append(request)
        try:
            return await future
        finally:
            if request in self.input_requests:
                self.input_requests.remove(request)

    def accept_answer(self, event):
        if not self.input_requests:
            return
        request = self.input_requests[0]
        text = event.get("text")
        if (type(event.get("promptId")) is not int or event["promptId"] != request["id"]
                or not isinstance(text, str) or "\r" in text or "\n" in text
                or len(text.encode("utf-16-le", errors="surrogatepass")) > 8192):
            return

        self.input_requests.pop(0)
        if not request["future"].done():
            print(request["message"] + text, flush=True)
            request["future"].set_result(text)

    def object_of(self, name, 태그=None):
        return self.object_references[self.target(name, 태그).id]

    def target(self, name, tag=None):
        if tag is not None and not isinstance(tag, str):
            raise TypeError("태그에는 문자열을 넣어 주세요.")
        if not isinstance(name, str):
            raise ValueError(f"'{name}' 이름의 객체가 없어요.")
        if isinstance(name, _ContactName):
            reference = self.object_references.get(name.identity)
            matches = [reference._object] if reference else []
        else:
            # Few actors. Read current names and tags directly, including inactive templates.
            matches = [obj for obj in self.objects if obj.name == name]
        if tag is not None:
            matches = [obj for obj in matches if obj.get_tag() == tag]
        if not matches:
            detail = "" if tag is None else f" (태그 '{tag}')"
            raise ValueError(f"'{name}' 이름의 객체가 없어요.{detail}")
        originals = [obj for obj in matches if not obj.is_clone]
        candidates = [obj for obj in originals if not obj.is_placed] or originals or matches
        if len(candidates) != 1:
            raise ValueError(f"'{name}' 객체가 여러 개예요. 다른 태그로 구분하거나 복제하기()로 받은 객체를 써 주세요.")
        return candidates[0]

    def rename(self, actor, name):
        if (not isinstance(name, str) or not name.strip()
                or len(name.encode("utf-16-le", errors="surrogatepass")) > 160):
            raise ValueError("이름에는 1~80자의 비어 있지 않은 문자열을 넣어 주세요.")
        if name == "마우스":
            raise ValueError("마우스는 위치 조회에 사용하는 이름이므로 캐릭터 이름으로 사용할 수 없어요.")
        if name in WALL_NAMES.values():
            raise ValueError("왼쪽_벽, 오른쪽_벽, 위쪽_벽, 아래쪽_벽은 벽 접촉에 사용하는 이름이에요.")
        if name == actor.name:
            return
        if name == "배경" or any(display["name"] == name for display in self.project.get("displays", [])):
            raise ValueError("배경과 점수판의 이름은 캐릭터 이름으로 사용할 수 없어요.")
        actor._name = str(name)
        self.known_types[actor.name] = actor.type_name

    def tag_of(self, name):
        if isinstance(name, _ContactName):
            reference = self.object_references.get(name.identity)
            return reference.태그_가져오기() if reference else name.tag
        if name in WALL_NAMES.values():
            return ""
        return self.target(name).get_tag()

    def type_of(self, name):
        if isinstance(name, _ContactName):
            return name.type_name
        if name in WALL_NAMES.values():
            return WALL_TYPE
        types = {obj.type_name for obj in self.objects if obj.name == name}
        if len(types) == 1:
            return types.pop()
        if types:
            return self.target(name).type_name
        if isinstance(name, str) and name in self.known_types:
            return self.known_types[name]
        raise ValueError(f"'{name}' 이름의 객체가 없어요.")

    def position_of(self, name):
        if name == "마우스":
            return self.mouse_position
        return self.target(name).position

    def heading_of(self, name):
        return self.target(name).heading

    def pressed_keys(self):
        return sorted(self.held_keys)

    async def query_contacts(self, actor, kind):
        if actor.is_background or not actor.available or not actor.visible:
            return []
        if not self.initialized:
            raise RuntimeError("접촉 조회는 시작 또는 이벤트 함수 안에서 사용해 주세요.")
        if self.remote_exchange is None:
            if kind == "objects":
                return actor.touching_names
            raise RuntimeError("색 접촉 조회는 BlackPy 실행부와 연결된 무대에서 사용해 주세요.")
        if len(self.pending_queries) >= self.maximum_calls:
            raise RuntimeError("접촉 조회가 너무 많이 기다리고 있어요.")

        self.query_sequence += 1
        identity = f"q{self.query_sequence}"
        future = asyncio.get_running_loop().create_future()
        self.pending_queries[identity] = {
            "id": identity, "actor": actor, "kind": kind, "future": future,
            "generation": self.query_generations.get(actor.id, 0), "sent": False,
        }
        try:
            return await future
        finally:
            self.pending_queries.pop(identity, None)

    def collect_queries(self):
        queries = []
        for query in self.pending_queries.values():
            if query["sent"] or query["future"].done():
                continue
            query["sent"] = True
            queries.append(query)
            if len(queries) == 32:
                break
        return queries

    def resolve_queries(self, result, sent):
        replies = {query.get("id"): query for query in result.get("queries", [])}
        for query in sent:
            future, actor = query["future"], query["actor"]
            if future.done():
                continue
            if (not actor.available or self.stopped
                    or query["generation"] != self.query_generations.get(actor.id, 0)):
                future.cancel()
                continue
            reply = replies.get(query["id"])
            if reply is None:
                future.set_exception(RuntimeError("접촉 조회 응답을 받지 못했어요."))
                continue
            if reply.get("error") is not None:
                future.set_exception(RuntimeError(str(reply["error"])))
                continue
            values = reply.get("values")
            if not isinstance(values, list) or any(not isinstance(value, str) for value in values):
                future.set_exception(RuntimeError("접촉 조회 응답의 목록을 확인할 수 없어요."))
                continue
            future.set_result(list(values) if actor.visible else [])

    def dispatch_updates(self, delta_time):
        for obj in list(self.objects):
            if obj.has_started and obj.available:
                self.dispatch(obj, "업데이트될_때", delta_time=delta_time)

    def click_target(self, x, y):
        for actor in reversed(self.actors):
            width, height = actor.dimensions
            if (actor.active and actor.visible and abs(actor.position[0] - x) <= width / 2
                    and abs(actor.position[1] - y) <= height / 2):
                return actor
        return self.background

    def dispatch_held_keys(self, delta_time):
        if self.held_keys:
            keys = self.pressed_keys()
            for obj in self.objects:
                self.dispatch(obj, "키_누름_중", (keys.copy(),), delta_time)

    def key_event(self, event, key):
        for obj in self.objects:
            self.dispatch(obj, event, (key,))

    def press_key(self, key):
        if key not in self.event_keys:
            self.event_keys.add(key)
            if self.remote_exchange is None:
                self.keyboard_generation += 1
            self.key_event("키_누름", key)

    def release_key(self, key):
        if key in self.event_keys:
            self.event_keys.remove(key)
            if self.remote_exchange is None:
                self.keyboard_generation += 1
            self.key_event("키_누름_끝", key)

    def accept(self, events):
        for event in events:
            kind = event["kind"]
            if kind in ("pointermove", "pointerdown", "pointerup"):
                self.mouse_position = (float(event.get("x", self.mouse_position[0])),
                                       float(event.get("y", self.mouse_position[1])))
            if kind == "answer":
                self.accept_answer(event)
            elif not self.initialized:
                continue
            elif kind == "keydown":
                self.press_key(event["key"])
            elif kind == "keyup":
                self.release_key(event["key"])
            elif kind == "pointerdown":
                button = event.get("button", "왼쪽")
                if button in ("왼쪽", "오른쪽"):
                    self.press_key("마우스_" + button)
                if button == "왼쪽" and self.event_pointer_target is None:
                    self.event_pointer_target = next(
                        (obj for obj in self.objects if obj.id == event.get("targetId")),
                        self.click_target(event["x"], event["y"]),
                    )
                    if self.remote_exchange is None:
                        self.input_generation += 1
                        self.pointer_generation = event.get("generation", self.input_generation)
                    self.dispatch(self.event_pointer_target, "자신_클릭")
            elif kind == "pointerup":
                button = event.get("button", "왼쪽")
                if button in ("왼쪽", "오른쪽"):
                    self.release_key("마우스_" + button)
                if button == "왼쪽":
                    self.release_pointer()
            elif kind == "reset":
                for key in sorted(self.event_keys):
                    self.key_event("키_누름_끝", key)
                self.event_keys.clear()
                if self.remote_exchange is None:
                    self.keyboard_generation += 1
                self.release_pointer()

        # Queued transitions can lag behind the server's current movement state.
        if self.remote_exchange is None:
            self.held_keys = set(self.event_keys)
            self.pointer_target = self.event_pointer_target

    def release_pointer(self):
        if self.event_pointer_target is not None:
            self.dispatch(self.event_pointer_target, "자신_클릭_끝")
            self.event_pointer_target = None

    def local_contacts(self):
        # Standalone event tests retain the existing non-physical overlap model.
        # The running application always obtains contacts from the C# engine.
        current = {actor.id: set() for actor in self.actors}
        for index, actor in enumerate(self.actors):
            if not actor.active or not actor.visible or actor.physics == "없음":
                continue
            width, height = actor.dimensions
            x, y = actor.position
            half_width, half_height = actor.collision_extents()
            for identity, touching in (
                ("left-wall", x - half_width <= -400 + 0.75),
                ("right-wall", x + half_width >= 400 - 0.75),
                ("top-wall", y + half_height >= 300 - 0.75),
                ("bottom-wall", y - half_height <= -300 + 0.75),
            ):
                if touching:
                    current[actor.id].add(identity)
            for other in self.actors[index + 1:]:
                other_width, other_height = other.dimensions
                if (other.active and other.visible and other.physics != "없음"
                        and abs(actor.position[0] - other.position[0]) <= (width + other_width) / 2
                        and abs(actor.position[1] - other.position[1]) <= (height + other_height) / 2):
                    current[actor.id].add(other.id)
                    current[other.id].add(actor.id)

        return current

    async def synchronize_physics(self, delta_time):
        if self.physics_step is None:
            if any(actor.active and actor.physics == "물리" for actor in self.actors):
                raise RuntimeError("물리 기능은 BlackPy 실행부와 연결된 무대에서 사용해 주세요.")
            for actor in self.actors:
                actor._physics_commands.clear()
                actor._physics_baseline = actor.physics_snapshot()
            return self.local_contacts()

        sent_actors = list(self.actors)
        snapshots = [actor.physics_snapshot() for actor in sent_actors]
        baselines = [actor._physics_baseline for actor in sent_actors]
        commands = []
        revisions = []
        for actor, sent in zip(sent_actors, snapshots):
            commands.extend(actor._physics_commands)
            actor._physics_commands = []
            revisions.append(actor._absolute_revision)
            actor._physics_baseline = sent

        result = await self.physics_step(delta_time, baselines, commands)
        by_id = {state["id"]: state for state in result["actors"]}
        for actor, sent, revision in zip(sent_actors, snapshots, revisions):
            if actor.deleted or actor.id not in by_id:
                continue
            resolved = by_id[actor.id]
            if actor._absolute_revision == revision:
                # Preserve commands that ran while the HTTP request was waiting.
                actor._position = (
                    actor._position[0] + (resolved["x"] - sent["x"]),
                    actor._position[1] + (resolved["y"] - sent["y"]),
                )

        active = {actor.id for actor in self.actors
                  if actor.active and actor.visible and actor.physics != "없음"}
        return {
            actor.id: set(by_id.get(actor.id, {}).get("contacts", [])) & (active | WALL_NAMES.keys())
            if actor.id in active else set()
            for actor in self.actors
        }

    def update_contacts(self, delta_time, current):

        # Build every contact snapshot before student handlers can change state.
        for actor in self.actors:
            before, after = self.contacts.get(actor.id, set()), current.get(actor.id, set())
            if before != after:
                self.contact_generations[actor.id] += 1
            groups = (
                ("닿았을_때", after - before),
                ("닿는_중", after),
                ("닿는_중_종료", before - after),
            )
            for event, identities in groups:
                if identities:
                    names = self.contact_names(identities)
                    if event == "닿는_중":
                        self.dispatch(actor, event, (names,), delta_time, queued=True)
                    else:
                        for name in names:
                            self.dispatch(actor, event, (name,), delta_time, queued=True)
        self.contacts = current
        self.retired_names.clear()

    def contact_names(self, identities):
        return ([_ContactName(actor) for actor in self.actors if actor.id in identities]
                + [name for identity, name in WALL_NAMES.items() if identity in identities]
                + [name for identity, name in self.retired_names.items() if identity in identities])

    async def advance(self, delta_time, events=()):
        self.expire_stop_handlers()
        delta_time = number(delta_time, "프레임 시간", 0, float("inf"))
        self.elapsed += delta_time
        self.accept(events)
        completed = []

        for movement in list(self.update_rates.values()):
            actor = movement["actor"]
            if actor.available:
                angle = math.radians(actor.heading)
                dx, dy = self.target_step(actor, movement.get("target"), delta_time)
                actor.apply_delta(
                    dx + (movement["x"] + math.cos(angle) * movement["forward"]) * delta_time,
                    dy + (movement["y"] + math.sin(angle) * movement["forward"]) * delta_time,
                    movement["rotation"] * delta_time,
                )

        for motion in list(self.motions):
            if motion["future"].done():
                continue
            previous = motion["elapsed"] / motion["duration"]
            motion["elapsed"] = min(motion["duration"], motion["elapsed"] + delta_time)
            progress = motion["elapsed"] / motion["duration"]
            step = progress - previous
            motion["actor"].apply_delta(
                motion["x"] * step, motion["y"] * step, motion["heading"] * step,
            )
            if progress >= 1:
                completed.append(motion["future"])

        for deadline, future in list(self.timers):
            if self.elapsed + 1e-12 >= deadline and not future.done():
                completed.append(future)

        current = await self.synchronize_physics(delta_time)
        for future in completed:
            if not future.done():
                future.set_result(None)
        self.update_contacts(delta_time, current)
        # Held speech ends in the same frame as its key, click or contact.
        self.expire_speech()
        self.dispatch_held_keys(delta_time)
        if self.pointer_target is not None:
            self.dispatch(self.pointer_target, "자신_클릭_중", delta_time=delta_time)
        self.dispatch_updates(delta_time)
        await asyncio.sleep(0)

    def display_snapshot(self, definition):
        variable = definition.get("variable", "")
        key = unicodedata.normalize("NFKC", variable)
        text = "—"
        variables = vars(self.global_variables)
        if key and key in variables:
            try:
                text = str(variables[key])
            except Exception:
                text = "표시할 수 없음"
        if len(text) > 200:
            text = text[:199] + "…"
        return {
            "name": definition["name"], "variable": variable, "text": text,
            "x": definition.get("x", 0), "y": definition.get("y", 0),
            "scale": definition.get("scale", 1),
        }

    def snapshot(self):
        prompt = self.input_requests[0] if self.input_requests else None
        return {
            "active": True, "background": self.background_kind,
            "backgroundImage": self.background.image if self.background.kind == self.background_kind else None,
            "stamps": [stamp.copy() for stamp in self.stamps],
            "sprites": [actor.snapshot() for actor in self.actors],
            "displays": [self.display_snapshot(display) for display in self.project.get("displays", [])],
            "message": self.message,
            "textInput": None if prompt is None else {
                key: prompt[key] for key in ("id", "message", "actor")
            },
        }

    async def close(self):
        self.stopped = True
        for query in self.pending_queries.values():
            query["future"].cancel()
        self.pending_queries.clear()
        self.update_rates.clear()
        pending = list(self.tasks)
        for task in pending:
            self.cancelled_tasks.add(task)
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        self.tasks.clear()
        self.task_owners.clear()
        self.cancelled_tasks.clear()
        self.stop_tasks.clear()
        self.lifecycle_tasks.clear()
        self.transition_queues.clear()
        self.transition_workers.clear()
        self.pending_stops.clear()
        self.guards.clear()
        self.motions.clear()
        self.timers.clear()
        for request in self.input_requests:
            request["future"].cancel()
        self.input_requests.clear()
        for future in self.remote_motions.values():
            future.cancel()
        self.remote_motions.clear()

    async def run(self, transport):
        self.remote_exchange = getattr(transport, "exchange", None)
        if self.remote_exchange is not None:
            await self.run_remote()
            return
        self.physics_step = getattr(transport, "physics_step", None)
        initialization = asyncio.create_task(self.initialize())
        try:
            started = False
            previous = time.perf_counter()
            next_frame = previous
            frame_interval = 1 / 60

            while not self.stopped:
                await asyncio.sleep(0)
                if initialization.done() and not started:
                    await initialization
                    self.start()
                    started = True

                events = await transport.events() if (
                    self.persistent or self.input_requests or not started
                ) else []
                if initialization.done() and not started:
                    await initialization
                    self.start()
                    started = True

                now = time.perf_counter()
                if started:
                    await self.advance(now - previous, events)
                else:
                    self.accept(events)
                previous = now
                await transport.publish(self.snapshot())
                if started and self.finish_if_idle():
                    break
                # Keep short scheduler delays from shifting every later frame.
                next_frame += frame_interval
                now = time.perf_counter()
                if now - next_frame >= frame_interval:
                    # Resume from a long stall without replaying missed frames.
                    next_frame = now
                delay = next_frame - now
                if delay > 0:
                    # Windows IOCP timeouts are coarse; sleep off-loop without blocking input tasks.
                    await asyncio.to_thread(time.sleep, delay)
                else:
                    await asyncio.sleep(0)

            if self.error is not None:
                raise self.error
            # A task can complete after the previous frame was captured.
            if self.initialized and not self.stopped:
                await self.synchronize_physics(0)
            await transport.publish(self.snapshot())
        finally:
            initialization.cancel()
            await asyncio.gather(initialization, return_exceptions=True)
            await self.close()

    async def synchronize_remote(self, ready):
        pending_stops = list(self.pending_stops)
        sent_actors = list(self.actors)
        retired = set(self.retired_names)
        positions = [(actor._position, actor._absolute_revision, actor._heading_revision)
                     for actor in sent_actors]
        baselines = [actor._physics_baseline for actor in sent_actors]
        commands = []
        for actor in sent_actors:
            commands.extend(actor._physics_commands)
            actor._physics_commands = []
            actor._physics_baseline = actor.physics_snapshot()
        queries = self.collect_queries()
        arguments = (self.snapshot(), baselines, commands, ready, self.completed_ack, self.contact_ack)
        if queries:
            packets = [{"id": query["id"], "actorId": query["actor"].id, "kind": query["kind"]}
                       for query in queries]
            result = await self.remote_exchange(*arguments, packets)
        else:
            result = await self.remote_exchange(*arguments)
        result["retiredIds"] = retired
        by_id = {state["id"]: state for state in result["actors"]}
        active = {actor.id for actor in self.actors
                  if actor.active and actor.visible and actor.physics != "없음"}
        for actor, (sent_position, position_revision, heading_revision) in zip(sent_actors, positions):
            if actor.deleted or actor.id not in by_id:
                continue
            state = by_id[actor.id]
            if actor._absolute_revision == position_revision:
                actor._position = (
                    actor._position[0] + state["x"] - sent_position[0],
                    actor._position[1] + state["y"] - sent_position[1],
                )
            if actor._heading_revision == heading_revision:
                actor._heading = state["heading"] % 360
            self.contacts[actor.id] = (
                set(state["contacts"]) & (active | WALL_NAMES.keys()) if actor.id in active else set()
            )
            self.contact_generations[actor.id] = state["contactGeneration"]

        # Resume student statements only after the authoritative pose is visible.
        self.resolve_queries(result, queries)
        self.completed_ack = list(result["completed"])
        for token in self.completed_ack:
            future = self.remote_motions.get(token)
            if future is not None and not future.done():
                future.set_result(None)
        for obj in pending_stops:
            if obj in self.pending_stops:
                self.pending_stops.remove(obj)
                self.begin_stop_handler(obj)
        return result

    def accept_remote(self, result, delta_time, started):
        self.accept(result["events"])
        self.mouse_position = (result.get("mouseX", self.mouse_position[0]),
                               result.get("mouseY", self.mouse_position[1]))
        if result.get("stopRequested") and self.initialized:
            self.request_stop()
        if not started:
            return
        self.keyboard_generation = result["keyboardGeneration"]
        self.held_keys = set(result["keys"])
        self.pointer_target = next(
            (obj for obj in self.objects if obj.id == result.get("pointerId") and obj.active), None,
        )
        self.pointer_generation = result["pointerGeneration"]

        objects = {actor.id: actor for actor in self.actors}
        for contact in result["contacts"]:
            if contact["sequence"] <= self.contact_ack:
                continue
            self.contact_ack = contact["sequence"]
            names = self.contact_names(contact["others"])
            event = "닿았을_때" if contact["kind"] == "enter" else "닿는_중_종료"
            if names and contact["id"] in objects:
                for name in names:
                    self.dispatch(objects[contact["id"]], event, (name,), delta_time, queued=True)

        for identity in result.get("retiredIds", ()):
            self.retired_names.pop(identity, None)

        if result["tick"] <= self.remote_tick:
            return
        self.remote_tick = result["tick"]
        for actor in self.actors:
            names = actor.touching_names
            if names:
                self.dispatch(actor, "닿는_중", (names,), delta_time)
        self.dispatch_held_keys(delta_time)
        if self.pointer_target is not None:
            self.dispatch(self.pointer_target, "자신_클릭_중", delta_time=delta_time)
        self.dispatch_updates(delta_time)

    async def wait_for_screen(self):
        """웹 화면이 첫 장면을 그릴 때까지 기다리고 그동안 들어온 입력을 돌려줍니다."""
        self.prepare()
        while True:
            result = await self.synchronize_remote(False)
            if result.get("stopRequested"):
                return None
            if not result.get("waiting"):
                return result["events"]
            await asyncio.to_thread(time.sleep, 1 / 60)

    async def run_remote(self):
        early_events = []
        if self.waits_for_screen:
            early_events = await self.wait_for_screen()
            if early_events is None:
                await self.close()
                return
        initialization = asyncio.create_task(self.initialize())
        try:
            started = False
            previous = time.perf_counter()
            next_poll = previous
            poll_interval = 1 / 60
            while not self.stopped:
                self.expire_stop_handlers()
                await asyncio.sleep(0)
                if initialization.done() and not started:
                    await initialization
                result = await self.synchronize_remote(started)
                if result.get("stopRequested") and not self.initialized:
                    initialization.cancel()
                    await asyncio.gather(initialization, return_exceptions=True)
                    break
                if initialization.done() and not started:
                    await initialization
                    if result.get("stopRequested"):
                        self.request_stop()
                    self.start()
                    started = True
                    self.accept(early_events)
                now = time.perf_counter()
                delta_time, previous = now - previous, now
                self.elapsed += delta_time
                for deadline, future in list(self.timers):
                    if self.elapsed + 1e-12 >= deadline and not future.done():
                        future.set_result(None)
                self.accept_remote(result, delta_time, started)
                # Held speech ends in the same exchange as its key, click or contact.
                self.expire_speech()
                await asyncio.sleep(0)
                if started and self.finish_if_idle():
                    break
                next_poll += poll_interval
                now = time.perf_counter()
                if now - next_poll >= poll_interval:
                    next_poll = now
                if next_poll > now:
                    await asyncio.to_thread(time.sleep, next_poll - now)
                else:
                    await asyncio.sleep(0)
            if self.error is not None:
                raise self.error
            if self.initialized and not self.stopped:
                await self.synchronize_remote(started)
        finally:
            initialization.cancel()
            await asyncio.gather(initialization, return_exceptions=True)
            await self.close()


class HttpTransport:
    def __init__(self):
        endpoint = urlsplit(os.environ.get("PLAYGROUND_URL", ""))
        if endpoint.scheme != "http" or endpoint.hostname != "127.0.0.1":
            raise RuntimeError("실행 프로그램의 연결 주소를 확인해 주세요.")
        self.run_id = os.environ["PLAYGROUND_RUN_ID"]
        self.headers = {
            "X-Playground-Token": os.environ["PLAYGROUND_TOKEN"],
            "Content-Type": "application/json",
        }
        self.reader = http.client.HTTPConnection(endpoint.hostname, endpoint.port, timeout=3)
        self.writer = http.client.HTTPConnection(endpoint.hostname, endpoint.port, timeout=3)
        self.sequence = 0

    async def exchange(self, scene, actors, commands, ready, acknowledged_completions, contact_ack,
                       queries=None):
        self.sequence += 1
        return await asyncio.to_thread(self.request, self.writer, "POST", "/api/simulation/exchange", {
            "runId": self.run_id, "sequence": self.sequence, "ready": ready,
            "scene": scene, "actors": actors, "commands": commands,
            "acknowledgedCompletions": acknowledged_completions, "contactAck": contact_ack,
            "queries": [] if queries is None else queries,
        },)

    async def physics_step(self, delta_time, actors, commands):
        return await asyncio.to_thread(self.request, self.writer, "POST", "/api/physics/step", {
            "runId": self.run_id, "deltaTime": delta_time,
            "actors": actors, "commands": commands,
        },)

    def request(self, connection, method, path, payload=None):
        body = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        connection.request(method, path, body=body, headers=self.headers)
        response = connection.getresponse()
        result = json.loads(response.read().decode("utf-8"))
        if response.status != 200:
            raise RuntimeError(result.get("error", "실행이 끝났어요."))
        return result

    async def events(self):
        path = "/api/events?" + urlencode({"runId": self.run_id})
        result = await asyncio.to_thread(self.request, self.reader, "GET", path)
        return result["events"]

    async def publish(self, scene):
        await asyncio.to_thread(self.request, self.writer, "POST", "/api/frame", {
            "runId": self.run_id, "scene": scene,
        },)

    def close(self):
        self.reader.close()
        self.writer.close()
