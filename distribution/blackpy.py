"""캐릭터 파일에 자동으로 연결되는 상태와 명령입니다."""

import contextvars
import math
from pathlib import PurePath
import random


EXECUTION = contextvars.ContextVar("blackpy_execution", default=(False, 0.0))
MOVEMENT = contextvars.ContextVar("blackpy_movement", default=None)
CURRENT_OBJECT = contextvars.ContextVar("blackpy_object", default=None)
STOP_HANDLER = contextvars.ContextVar("blackpy_stop_handler", default=False)
LIFECYCLE_HANDLER = contextvars.ContextVar("blackpy_lifecycle_handler", default=None)
BACKGROUNDS = {"plain", "city", "dance", "track", "court", "forest"}
STYLES = {
    "car": (120, 70, "#ef7857"), "cat": (86, 96, "#ffbb55"),
    "rabbit": (82, 100, "#f0e9ff"), "ball": (64, 64, "#f78d38"),
    "bat": (120, 70, "#9a85d9"), "ghost": (72, 84, "#ddd9ff"),
    "star": (64, 64, "#ffd65a"), "basket": (110, 60, "#c88d50"),
    "paddle": (140, 24, "#479cb3"), "rocket": (90, 64, "#e5846c"),
    "flag": (50, 80, "#76bc73"), "planet": (90, 90, "#6aa7d5"),
}
PHYSICS_MODES = {"없음", "충돌만", "물리"}
WALL_NAMES = {
    "left-wall": "왼쪽_벽", "right-wall": "오른쪽_벽",
    "top-wall": "위쪽_벽", "bottom-wall": "아래쪽_벽",
}
WALL_TYPE = "벽"
# 속도 배율 1에서 일반 이동은 초당 200, 일반 회전은 초당 180도로 진행한다.
MOVE_SPEED = 200
TURN_SPEED = 180
DEFAULT_DISTANCE = 100
DEFAULT_HELD_SPEED = 1
DEFAULT_TURN = 90
DEFAULT_SPEECH_SECONDS = 1
# 이보다 가까운 위치는 같은 위치로 보고 바라보는 방향을 바꾸지 않는다.
SAME_POSITION_DISTANCE = 0.001
UNSET = object()


def number(value, label, minimum=-100000, maximum=100000):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError(f"{label}에는 숫자를 넣어 주세요.")
    if not math.isfinite(value) or not minimum <= value <= maximum:
        raise ValueError(f"{label}에는 {minimum}~{maximum}의 숫자를 넣어 주세요.")
    return float(value)


def position_pair(value):
    if not isinstance(value, (tuple, list)) or len(value) != 2:
        raise TypeError("위치에는 (가로, 세로)처럼 숫자 두 개를 넣어 주세요.")
    return number(value[0], "가로 위치"), number(value[1], "세로 위치")


def random_integer(minimum, maximum):
    if (isinstance(minimum, bool) or isinstance(maximum, bool)
            or not isinstance(minimum, int) or not isinstance(maximum, int)):
        raise TypeError("랜덤의 시작과 끝에는 정수를 넣어 주세요.")
    if minimum > maximum:
        raise ValueError("랜덤의 시작은 끝보다 클 수 없어요.")
    return random.randint(minimum, maximum)


def vector_angle(x, y):
    x = number(x, "가로 값", -float("inf"), float("inf"))
    y = number(y, "세로 값", -float("inf"), float("inf"))
    return math.degrees(math.atan2(y, x)) % 360


class ScriptObject:
    """파일 하나의 상태와 실행 대상을 보유합니다."""

    def __init__(self, runtime, specification, index, is_background=False):
        self.runtime = runtime
        self.is_background = is_background
        self.is_clone = False
        # 웹에서 더 놓은 객체는 시작부터 있지만, 이름으로 찾을 때는 원래 캐릭터가 먼저이다.
        self.is_placed = specification.get("copy") is not None
        self.id = "background" if is_background else f"actor-{index}"
        self._name = "배경" if is_background else specification["name"]
        self._tag = ""
        self.set_tag(specification.get("tag", ""))
        self.filename = specification["file"]
        # The type is the script file name, so actors sharing a file and their clones match.
        self.type_name = PurePath(self.filename).stem
        self.kind = specification.get("kind", "plain" if is_background else "cat")
        self.costumes = specification.get("costumes") or [{
            "kind": self.kind, "image": specification.get("image"),
        }]
        self.costumes = [{"kind": costume.get("kind") or self.kind,
                          "image": costume.get("image")} for costume in self.costumes]
        self.costume_index = 0
        # A picture from the picture folder brings its own box instead of the box of its kind.
        self.base_size = None
        if specification.get("width") is not None and specification.get("height") is not None:
            self.base_size = (float(specification["width"]), float(specification["height"]))
        self.kind = self.costumes[0]["kind"]
        self.image = self.costumes[0]["image"]
        self.stopped = False
        self._active = True if is_background else specification.get("active", True)
        if not isinstance(self._active, bool):
            raise TypeError("활성화 상태에는 True 또는 False를 넣어 주세요.")
        self.has_started = False
        self.deleted = False
        self.deleting = False
        self.namespace = {}
        self.handlers = {}
        self.speech = ""
        self._speech_revision = 0
        self._speech_deadline = None
        self._speech_hold = None
        self._position = (0.0, 0.0)
        self._heading = 0.0
        self._speed = 1.0
        self._scale = 1.0
        self._visible = True
        self._color = "#FFFFFF"
        self._opacity = 1.0
        self._hue = 0.0
        self._mirrored = False
        self._drawing_heading_offset = 0.0
        self._physics = "충돌만"
        self._trigger = False
        self._mass = 1.0
        self._gravity = 1.0
        self._physics_commands = []
        self._absolute_revision = 0
        self._heading_revision = 0

        if is_background:
            self.background = self.kind
        else:
            if self.kind not in STYLES:
                raise ValueError("준비된 캐릭터 모양을 사용해 주세요.")
            self.position = (specification.get("x", 0), specification.get("y", 0))
            self.heading = specification.get("heading", 0)
            # A project that starts facing left gets the same upright pose as look().
            self._mirrored = 90 < self._heading < 270
            self.speed = specification.get("speed", 1)
            self.scale = specification.get("scale", 1)
            self.visible = specification.get("visible", True)
            self.mass = specification.get("mass", 1)
            self.gravity = specification.get("gravity", 1)
            self.set_physics(specification.get("physics", "충돌만"),
                             specification.get("trigger", False),)
            self._physics_baseline = self.physics_snapshot()

    def require_actor(self):
        if self.is_background:
            raise ValueError("배경에는 캐릭터 전용 상태 값이 없어요.")

    @property
    def active(self):
        return self._active

    @active.setter
    def active(self, value):
        raise ValueError("활성화 상태는 활성화_상태_설정하기(True 또는 False)로 바꿔 주세요.")

    @property
    def available(self):
        return self._active and not (self.stopped or self.deleted or self.deleting)

    @property
    def game_running(self):
        return self.has_started and self.available and not self.runtime.stopped

    async def set_active(self, value):
        if not self.is_background:
            await self.runtime.set_active(self, value)

    def clone(self):
        if not self.is_background:
            return self.runtime.clone(self)
        return None

    async def delete(self):
        if not self.is_background:
            await self.runtime.delete(self)

    @property
    def name(self):
        return self._name

    @name.setter
    def name(self, value):
        raise ValueError("이름을 바꿀 때에는 이름_정하기(\"새이름\")를 사용해 주세요.")

    def set_name(self, value):
        if self.is_background:
            return

        self.runtime.rename(self, value)

    def get_name(self):
        return self.name

    def get_tag(self, target=None):
        return self._tag if target is None else self.runtime.tag_of(target)

    def set_tag(self, value):
        if self.is_background:
            return
        if (not isinstance(value, str) or (value and not value.strip())
                or len(value.encode("utf-16-le", errors="surrogatepass")) > 160):
            raise ValueError('태그는 1~80자의 문자열로 정하고 지울 때는 ""를 써 주세요.')
        self._tag = str(value)

    def get_type(self, target=None):
        return self.type_name if target is None else self.runtime.type_of(target)

    def get_position(self, target=None):
        return self.position if target is None else self.runtime.position_of(target)

    def get_heading(self, target=None):
        return self.heading if target is None else self.runtime.heading_of(target)

    def get_speed(self):
        return self.speed

    def get_scale(self):
        return self.scale

    def get_visible(self):
        return self.visible

    def get_physics(self):
        return self.physics

    def get_mass(self):
        return self.mass

    def get_gravity(self):
        return self.gravity

    def get_active(self):
        return self.active

    def get_running(self):
        return self.game_running

    def get_background(self):
        return self.background

    def get_color(self):
        self.require_actor()
        return self._color

    def get_opacity(self):
        self.require_actor()
        return self._opacity

    def get_hue(self):
        self.require_actor()
        return self._hue

    def set_color(self, value):
        if self.is_background:
            return
        if (not isinstance(value, str) or len(value) != 7 or value[0] != "#"
                or any(character not in "0123456789abcdefABCDEF" for character in value[1:])):
            raise ValueError("색은 #으로 시작하는 여섯 자리 색상 코드로 적어 주세요.")
        self._color = value.upper()

    def set_opacity(self, value):
        if not self.is_background:
            self._opacity = number(value, "불투명도", 0, 1)

    def set_hue(self, value):
        if not self.is_background:
            self._hue = number(value, "색조", -1000000, 1000000) % 360

    def set_background(self, value):
        self.background = value

    def set_speed(self, value):
        if not self.is_background:
            self.speed = value

    @property
    def position(self):
        self.require_actor()
        return self._position

    @position.setter
    def position(self, value):
        self.require_actor()
        if self.stopped:
            return
        self._position = position_pair(value)
        self._absolute_revision += 1
        self.queue_physics("teleport", *self._position)

    @property
    def heading(self):
        self.require_actor()
        return self._heading

    @heading.setter
    def heading(self, value):
        self.require_actor()
        if self.stopped:
            return
        movement = MOVEMENT.get()
        if movement is not None and movement["actor"] is self:
            movement["heading_fixed"] = True
        self._heading = number(value, "방향", -1000000, 1000000) % 360
        self._heading_revision += 1
        if self.runtime.remote_exchange is not None:
            self.queue_physics("heading", self._heading)

    @property
    def speed(self):
        self.require_actor()
        return self._speed

    @speed.setter
    def speed(self, value):
        self.require_actor()
        value = number(value, "속도 배율", 0, float("inf"))
        if value == 0:
            raise ValueError("속도 배율에는 0보다 큰 숫자를 넣어 주세요.")
        self._speed = value

    @property
    def scale(self):
        self.require_actor()
        return self._scale

    @scale.setter
    def scale(self, value):
        self.require_actor()
        value = number(value, "크기", 0.1, 5)
        self.validate_physics_size(self._physics, value)
        self._scale = value
        self.queue_physics("resize", *self.dimensions)

    @property
    def visible(self):
        self.require_actor()
        return self._visible

    @visible.setter
    def visible(self, value):
        self.require_actor()
        if not isinstance(value, bool):
            raise TypeError("가시성에는 True 또는 False를 넣어 주세요.")
        self._visible = value
        self.queue_physics("visible", int(value))

    @property
    def physics(self):
        self.require_actor()
        return self._physics

    @physics.setter
    def physics(self, value):
        self.require_actor()
        if not isinstance(value, str) or value not in PHYSICS_MODES:
            raise ValueError('물리에는 "없음", "충돌만", "물리" 중 하나를 넣어 주세요.')
        self.validate_physics_size(value, self._scale)
        self._physics = value
        self.queue_physics("mode", mode=value, trigger=self._trigger)

    @property
    def mass(self):
        self.require_actor()
        return self._mass

    @mass.setter
    def mass(self, value):
        self.require_actor()
        self._mass = number(value, "무게", 0.001, 100000)
        self.queue_physics("mass", self._mass)

    @property
    def gravity(self):
        self.require_actor()
        return self._gravity

    @gravity.setter
    def gravity(self, value):
        self.require_actor()
        self._gravity = number(value, "중력 배율", 0, 100000)
        self.queue_physics("gravity", self._gravity)

    @property
    def touching_names(self):
        self.require_actor()
        contacts = self.runtime.contacts.get(self.id, set()) if self.available else set()
        return self.runtime.contact_names(contacts)

    async def get_touching_objects(self):
        return await self.runtime.query_contacts(self, "objects")

    async def get_touching_colors(self):
        return await self.runtime.query_contacts(self, "colors")

    def validate_physics_size(self, mode, scale):
        width, height = self.scaled_size(self.kind, scale)
        if mode == "물리" and (width > 800 or height > 600):
            raise ValueError("물리 객체의 크기는 무대의 가로 800, 세로 600 안에 들어가야 해요.")

    def queue_physics(self, kind, x=0.0, y=0.0, mode="", **fields):
        if self.deleted:
            return
        if self.stopped and kind not in ("halt", "visible", "resize"):
            return
        if len(self._physics_commands) >= 4096:
            raise RuntimeError("한 프레임에 물리 명령이 너무 많아요. 반복문에 기다리기를 넣어 주세요.")
        self._physics_commands.append({"id": self.id, "kind": kind, "x": x, "y": y, "mode": mode, **fields})

    def set_physics(self, value, 트리거=False):
        if self.is_background:
            return

        if not isinstance(트리거, bool):
            raise TypeError("트리거에는 True 또는 False를 넣어 주세요.")
        if not isinstance(value, str) or value not in PHYSICS_MODES:
            raise ValueError('물리에는 "없음", "충돌만", "물리" 중 하나를 넣어 주세요.')
        self.validate_physics_size(value, self._scale)
        self._trigger = 트리거
        self.physics = value

    def set_mass(self, value):
        if self.is_background:
            return

        self.mass = value

    def set_gravity(self, value):
        if self.is_background:
            return

        self.gravity = value

    def impulse(self, angle, strength):
        if self.is_background:
            return

        if self._physics != "물리":
            raise ValueError('힘을 주기 전에 물리_설정("물리")로 설정해 주세요.')
        angle = number(angle, "힘의 방향", -1000000, 1000000)
        strength = number(strength, "힘의 크기", 0, 100000)
        radians = math.radians(angle)
        self.queue_physics("impulse", math.cos(radians) * strength, math.sin(radians) * strength)

    def stop(self):
        if self.is_background:
            return

        self.queue_physics("stop")

    def physics_snapshot(self):
        width, height = self.dimensions
        return {
            "id": self.id, "x": self._position[0], "y": self._position[1],
            "width": width, "height": height, "mode": self._physics,
            "mass": self._mass, "gravity": self._gravity, "visible": self._visible,
            "heading": self._heading, "trigger": self._trigger, "active": self._active,
        }

    @property
    def background(self):
        if not self.is_background:
            raise ValueError("배경 설정은 배경 파일에서 사용해 주세요.")
        return self.runtime.background_kind

    @background.setter
    def background(self, value):
        if not self.is_background:
            raise ValueError("배경 설정은 배경 파일에서 사용해 주세요.")
        if not isinstance(value, str) or value not in BACKGROUNDS:
            raise ValueError("준비된 배경 이름을 사용해 주세요.")
        self.runtime.background_kind = value

    @property
    def dimensions(self):
        return self.scaled_size(self.kind, self._scale)

    def scaled_size(self, kind, scale):
        width, height = self.base_size or STYLES[kind][:2]
        # The stage accepts boxes of at least 1, which a thin picture could fall below.
        return max(1.0, width * scale), max(1.0, height * scale)

    def collision_extents(self, heading=None):
        width, height = self.dimensions
        angle = math.radians(self._heading if heading is None else heading)
        cosine, sine = abs(math.cos(angle)), abs(math.sin(angle))
        return (cosine * width + sine * height) / 2, (sine * width + cosine * height) / 2

    def apply_delta(self, x=0.0, y=0.0, heading=0.0):
        self.require_actor()
        if self.stopped:
            return
        if x or y:
            position = (
                number(self._position[0] + x, "가로 위치"),
                number(self._position[1] + y, "세로 위치"),
            )
            if (self.runtime.remote_exchange is None and self.runtime.physics_step is None
                    and self._physics != "없음" and self._active and self._visible and not self._trigger):
                half_width, half_height = self.collision_extents(self._heading + heading)
                limit_x, limit_y = max(0, 400 - half_width), max(0, 300 - half_height)
                position = (max(-limit_x, min(limit_x, position[0])),
                            max(-limit_y, min(limit_y, position[1])))
            self._position = position
            self.queue_physics("move", x, y)
        self.heading = self._heading + heading

    async def forward(self, value=UNSET):
        if self.is_background or self.stopped:
            return

        continuous, delta_time = EXECUTION.get()
        if continuous:
            # 유지 이벤트의 값은 속도이다. 1은 일반 이동과 같은 초당 200이다.
            value = number(DEFAULT_HELD_SPEED if value is UNSET else value, "이동 속도")
            distance = value * MOVE_SPEED
        else:
            value = number(DEFAULT_DISTANCE if value is UNSET else value, "이동 값")
            distance = value
        radians = math.radians(self._heading)
        x, y = math.cos(radians) * distance, math.sin(radians) * distance

        if continuous:
            if not self.runtime.movement_active(MOVEMENT.get()):
                return
            if self.runtime.remote_exchange is not None or (MOVEMENT.get() or {}).get("source") == "update":
                movement = MOVEMENT.get()
                if movement is not None and movement.get("heading_fixed"):
                    self.runtime.change_rate(self, x * self._speed, y * self._speed)
                else:
                    self.runtime.change_rate(self, forward=distance * self._speed)
            else:
                self.apply_delta(x * self._speed * delta_time, y * self._speed * delta_time)
        else:
            await self.runtime.animate(self, x, y, 0, abs(value) / (MOVE_SPEED * self._speed))

    async def left(self, value=DEFAULT_TURN):
        if self.is_background or self.stopped:
            return

        value = number(value, "회전 값", -1000000, 1000000)
        continuous, delta_time = EXECUTION.get()

        if continuous:
            if not self.runtime.movement_active(MOVEMENT.get()):
                return
            if self.runtime.remote_exchange is not None or (MOVEMENT.get() or {}).get("source") == "update":
                self.runtime.change_rate(self, rotation=value * self._speed)
            else:
                self.apply_delta(heading=value * self._speed * delta_time)
        else:
            await self.runtime.animate(self, 0, 0, value, abs(value) / (TURN_SPEED * self._speed))

    async def right(self, value=DEFAULT_TURN):
        if self.is_background:
            return

        await self.left(-number(value, "회전 값", -1000000, 1000000))

    def flip(self, axis, 옵션="물리"):
        if self.is_background or self.stopped:
            return

        if not isinstance(axis, str):
            raise TypeError('뒤집기에는 "가로" 또는 "세로"를 넣어 주세요.')
        if axis == "가로":
            heading = 180 - self._heading
        elif axis == "세로":
            heading = -self._heading
        else:
            raise ValueError('뒤집기에는 "가로" 또는 "세로"를 넣어 주세요.')
        if not isinstance(옵션, str):
            raise TypeError('뒤집기 옵션에는 "물리" 또는 "모양만"을 넣어 주세요.')
        if 옵션 not in ("물리", "모양만"):
            raise ValueError('뒤집기 옵션에는 "물리" 또는 "모양만"을 넣어 주세요.')

        # Keep the drawing transform independent when only its appearance is mirrored.
        self._mirrored = not self._mirrored
        if 옵션 == "모양만":
            self._drawing_heading_offset = (
                heading - self._heading - self._drawing_heading_offset
            ) % 360
        else:
            self._drawing_heading_offset = -self._drawing_heading_offset % 360
            self._heading = heading % 360
            self._heading_revision += 1
            self.runtime.reflect_motion(self, axis)
        self.queue_physics("flip", int(옵션 == "물리"), mode=axis)

    def goto(self, x, y):
        if self.is_background:
            return

        self.position = (x, y)

    def set_position(self, *values):
        if self.is_background:
            return

        self.position = values[0] if len(values) == 1 else values

    async def move_to(self, *values, 기다리기=UNSET):
        if self.is_background or self.stopped:
            return

        continuous, delta_time = EXECUTION.get()
        if 기다리기 is UNSET:
            기다리기 = not continuous
        elif not isinstance(기다리기, bool):
            raise TypeError("위치로_가기의 기다리기에는 True 또는 False를 넣어 주세요.")

        target = position_pair(values[0] if len(values) == 1 else values)
        speed = MOVE_SPEED * self._speed
        if continuous:
            if not 기다리기:
                self.runtime.track_position(self, target, speed, delta_time)
                return

            # Stop any previous target before starting a blocking trip.
            self.runtime.clear_target()

        x, y = target[0] - self._position[0], target[1] - self._position[1]
        if x == 0 and y == 0:
            return
        duration = math.hypot(x, y) / speed
        await self.runtime.animate(self, x, y, 0, duration, wait=기다리기)

    def look(self, *values):
        if self.is_background:
            return

        if len(values) == 1 and not isinstance(values[0], (tuple, list)):
            self.heading = values[0]
        elif len(values) in (1, 2):
            x, y = position_pair(values[0] if len(values) == 1 else values)
            x, y = x - self._position[0], y - self._position[1]
            # Arrival leaves rounding residue whose angle is meaningless.
            if math.hypot(x, y) < SAME_POSITION_DISTANCE:
                return
            self.heading = vector_angle(x, y)
        else:
            raise TypeError("바라보기에는 각도 하나 또는 가로·세로 위치를 넣어 주세요.")

        # At a vertical heading either pose is equally upright, so keep the current one.
        self._drawing_heading_offset = 0.0
        if self._heading not in (90, 270):
            self._mirrored = 90 < self._heading < 270

    def change_speed(self, value):
        if self.is_background:
            return

        self.speed += number(value, "속도 변화량")

    def change_scale(self, value):
        if self.is_background:
            return

        self.scale += number(value, "크기 변화량")

    def set_scale(self, value):
        if self.is_background:
            return

        self.scale = value

    def set_visible(self, value):
        if self.is_background:
            return

        self.visible = value

    def next_costume(self):
        self.set_costume((self.costume_index + 1) % len(self.costumes))

    def set_costume(self, index):
        if type(index) is not int:
            raise TypeError("모양 인덱스에는 0부터 시작하는 정수를 넣어 주세요.")
        if not 0 <= index < len(self.costumes):
            raise ValueError(f"모양 인덱스에는 0~{len(self.costumes) - 1}의 정수를 넣어 주세요.")
        costume = self.costumes[index]
        kind = costume["kind"]
        if self.is_background:
            self.background = kind
        else:
            width, height = self.scaled_size(kind, self._scale)
            if self._physics == "물리" and (width > 800 or height > 600):
                raise ValueError("물리 객체의 크기는 무대 안에 들어가야 해요.")
            self.queue_physics("resize", width, height)
        self.costume_index = index
        self.kind = kind
        self.image = costume["image"]

    def stamp(self):
        if self.is_background or not self._visible:
            return
        if len(self.runtime.stamps) >= 2048:
            raise RuntimeError("도장은 2048개까지 찍을 수 있어요. 모든_도장_지우기로 지워 주세요.")
        stamp = self.snapshot()
        stamp.update(id=f"stamp-{len(self.runtime.stamps)}", label="", speech="")
        self.runtime.stamps.append(stamp)

    def clear_stamps(self):
        self.runtime.stamps.clear()

    def stop_project(self):
        self.runtime.request_stop()

    def say(self, *messages, 시간=UNSET, 기다리기=True):
        if not isinstance(기다리기, bool):
            raise TypeError("말하기의 기다리기에는 True 또는 False를 넣어 주세요.")
        message = " ".join(str(part) for part in messages)
        if len(message) > 200:
            raise ValueError("말하기는 200자까지 사용할 수 있어요.")
        if 시간 is None:
            self.set_speech(message)
            return None
        duration = number(DEFAULT_SPEECH_SECONDS if 시간 is UNSET else 시간, "말하기 시간", 0, 3600)
        if not message or (not 기다리기 and duration == 0):
            self.set_speech("")
            return None
        continuous = EXECUTION.get()[0]
        hold = MOVEMENT.get() if continuous and 시간 is UNSET else None
        if hold is not None:
            # 시간을 정하지 않은 '중' 이벤트의 말은 누르기·클릭·닿기가 이어지는 동안만 보인다.
            self.set_speech(message, hold=hold)
            return None
        if not 기다리기 or not self.runtime.initialized or continuous:
            self.set_speech(message, duration)
            return None
        return self.say_for(message, duration)

    def set_speech(self, message, duration=None, hold=None):
        self._speech_revision += 1
        self._speech_deadline = None if duration is None else self.runtime.elapsed + duration
        self._speech_hold = hold
        if self.is_background:
            self.runtime.message = message
        else:
            self.speech = message

    async def say_for(self, message, duration):
        self.set_speech(message)
        revision = self._speech_revision
        await self.runtime.wait(duration)
        if self._speech_revision == revision:
            self.set_speech("")

    def commands(self):
        return {
            "앞으로": self.forward,
            "위치_정하기": self.set_position, "위치로_가기": self.move_to,
            "바라보기": self.look, "속도_변경": self.change_speed,
            "크기_키우기": self.change_scale, "크기_정하기": self.set_scale,
            "가시성_설정": self.set_visible, "말하기": self.say,
            "기다리기": self.runtime.wait, "객체_가져오기": self.runtime.object_of,
            "랜덤": random_integer, "각도로": vector_angle,
            "누른_키들_가져오기": self.runtime.pressed_keys,
            "닿은_객체들_가져오기": self.get_touching_objects,
            "닿은_색들_가져오기": self.get_touching_colors,
            "이름_가져오기": self.get_name, "타입_가져오기": self.get_type,
            "태그_가져오기": self.get_tag, "태그_정하기": self.set_tag,
            "위치_가져오기": self.get_position, "방향_가져오기": self.get_heading,
            "속도_가져오기": self.get_speed, "속도_정하기": self.set_speed,
            "크기_가져오기": self.get_scale, "가시성_가져오기": self.get_visible,
            "색_가져오기": self.get_color, "색_정하기": self.set_color,
            "불투명도_가져오기": self.get_opacity, "불투명도_정하기": self.set_opacity,
            "색조_가져오기": self.get_hue, "색조_정하기": self.set_hue,
            "물리_설정_가져오기": self.get_physics,
            "무게_가져오기": self.get_mass, "중력_가져오기": self.get_gravity,
            "활성화_상태_가져오기": self.get_active, "실행_여부_가져오기": self.get_running,
            "배경_가져오기": self.get_background, "배경_정하기": self.set_background,
            "물리_설정": self.set_physics, "무게_정하기": self.set_mass, "중력_설정하기": self.set_gravity,
            "힘_작용하기": self.impulse, "정지하기": self.stop,
            "이름_정하기": self.set_name,
            "왼쪽_돌기": self.left, "오른쪽_돌기": self.right,
            "뒤집기": self.flip,
            "다음_모양으로": self.next_costume, "모양_바꾸기": self.set_costume,
            "도장_찍기": self.stamp, "모든_도장_지우기": self.clear_stamps,
            "멈추기": self.stop_project,
            "방송하기": self.runtime.broadcast,
            "활성화_상태_설정하기": self.set_active, "복제하기": self.clone,
            "삭제하기": self.delete,
        }

    def snapshot(self):
        width, height = self.dimensions
        return {
            "id": self.id, "kind": self.kind, "image": self.image,
            "x": self._position[0], "y": self._position[1],
            "width": width, "height": height, "heading": self._heading,
            "color": STYLES[self.kind][2], "visible": self._visible, "active": self._active,
            "tint": self._color, "opacity": self._opacity, "hue": self._hue,
            # The renderer flips in the rotated sprite frame.
            "flipHorizontal": False, "flipVertical": self._mirrored,
            "drawingHeadingOffset": self._drawing_heading_offset,
            "label": self.name, "speech": self.speech,
        }
