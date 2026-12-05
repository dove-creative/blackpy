"""마우스 버튼의 키 목록·이벤트와 기존 자신 클릭 동작을 함께 검증합니다."""

import unittest

from test_runtime_support import make_runtime, settle, tick
from test_simulation_bridge import reply


BUTTON_KEYS = {"왼쪽": "마우스_왼쪽", "오른쪽": "마우스_오른쪽"}


class MouseKeyTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, source="", **kwargs):
        runtime = make_runtime(source, **kwargs)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def test_both_buttons_join_keys_once_and_preserve_captured_self_clicks(self):
        source = 'def 키_누름(키):\n    기록.append(("down", 이름_가져오기(), 키))\n\n\ndef 키_누름_중(키들):\n    기록.append(("held", 이름_가져오기(), 키들.copy()))\n    키들.clear()\n\n\ndef 키_누름_끝(키):\n    기록.append(("up", 이름_가져오기(), 키))\n\n\ndef 자신_클릭():\n    기록.append(("left", 이름_가져오기()))\n\n\ndef 자신_클릭_중():\n    기록.append(("left-held", 이름_가져오기()))\n\n\ndef 자신_클릭_끝():\n    기록.append(("left-up", 이름_가져오기()))\n\n\ndef 자신_우클릭():\n    기록.append(("right", 이름_가져오기()))\n'
        runtime = await self.prepare(source, background_source="기록 = []\n" + source, other_source=source)
        await tick(runtime, events=[
            {"kind": "keydown", "key": "a"},
            {"kind": "pointerdown", "button": "왼쪽", "x": 0, "y": 0},
            {"kind": "pointerdown", "button": "오른쪽", "x": 200, "y": 0},
            {"kind": "pointerdown", "button": "왼쪽", "x": 200, "y": 0},
            {"kind": "pointerdown", "button": "오른쪽", "x": 0, "y": 0},
        ])
        expected = sorted(["a", *BUTTON_KEYS.values()])
        saved_keys = runtime.pressed_keys()
        self.assertEqual(saved_keys, expected)
        runtime.pressed_keys().clear()
        self.assertEqual(runtime.background.namespace["누른_키들_가져오기"](), expected)
        record = runtime.shared_variables["기록"]
        for name in ("배경", "고양이", "자동차"):
            self.assertEqual([entry[2] for entry in record if entry[:2] == ("down", name)],
                             ["a", "마우스_왼쪽", "마우스_오른쪽"])
            self.assertIn(("held", name, expected), record)
        self.assertEqual([entry for entry in record if entry[0] in ("left", "right")],
                         [("left", "고양이"), ("right", "자동차")])
        self.assertIn(("left-held", "고양이"), record)

        await tick(runtime, events=[{"kind": "pointerup", "button": "왼쪽", "x": 350, "y": 200}])
        self.assertEqual(runtime.pressed_keys(), ["a", "마우스_오른쪽"])
        self.assertIn(("left-up", "고양이"), record)
        self.assertIsNone(runtime.pointer_target)
        await tick(runtime, events=[{"kind": "pointerup", "button": "오른쪽"}])
        self.assertEqual(runtime.pressed_keys(), ["a"])
        self.assertEqual(saved_keys, expected)

    async def test_reset_releases_each_button_and_keyboard_key_once(self):
        runtime = await self.prepare(
            '기록 = []\ndef 키_누름_끝(키):\n    기록.append(키)\n'
            'def 자신_클릭_끝():\n    기록.append("자신_클릭_끝")\n',
        )
        await tick(runtime, events=[
            {"kind": "keydown", "key": "위"},
            {"kind": "pointerdown", "button": "왼쪽", "x": 0, "y": 0},
            {"kind": "pointerdown", "button": "오른쪽", "x": 0, "y": 0},
        ])
        await tick(runtime, events=[
            {"kind": "reset"}, {"kind": "reset"},
            {"kind": "pointerup", "button": "왼쪽"},
            {"kind": "pointerup", "button": "오른쪽"},
        ])
        self.assertEqual(runtime.shared_variables["기록"],
                         sorted(["위", *BUTTON_KEYS.values()]) + ["자신_클릭_끝"])
        self.assertEqual(runtime.pressed_keys(), [])
        self.assertIsNone(runtime.event_pointer_target)
        self.assertIsNone(runtime.event_right_pointer_target)

    async def test_released_mouse_generation_cannot_apply_delayed_held_movement(self):
        for button, key in BUTTON_KEYS.items():
            with self.subTest(button=button):
                runtime = await self.prepare(
                    '기록 = []\ndef 키_누름_중(키들):\n'
                    f'    if "{key}" in 키들:\n'
                    '        기다리기(0.2)\n        앞으로(1)\n        기록.append("끝")\n',
                )
                await tick(runtime, 0.01, [
                    {"kind": "keydown", "key": "a"},
                    {"kind": "pointerdown", "button": button, "x": 0, "y": 0},
                ])
                generation = runtime.keyboard_generation
                await tick(runtime, 0.01, [{"kind": "pointerup", "button": button}])
                self.assertGreater(runtime.keyboard_generation, generation)
                await tick(runtime, 0.3)
                self.assertEqual(runtime.pressed_keys(), ["a"])
                self.assertEqual(runtime.shared_variables["기록"], ["끝"])
                self.assertEqual(runtime.actors[0].position, (0, 0))

    async def test_remote_current_keys_override_lagging_pointer_transitions(self):
        runtime = await self.prepare(
            '기록 = []\ndef 키_누름(키):\n    기록.append(("down", 키))\n'
            'def 키_누름_중(키들):\n    기록.append(("held", 키들))\n'
            'def 키_누름_끝(키):\n    기록.append(("up", 키))\n',
        )
        runtime.remote_exchange = object()
        runtime.accept_remote(reply(runtime, events=[
            {"kind": "pointerdown", "button": "오른쪽", "x": 0, "y": 0},
        ], keyboardGeneration=2), 1 / 60, True)
        await settle()
        self.assertEqual(runtime.pressed_keys(), [])
        self.assertEqual(runtime.shared_variables["기록"], [("down", "마우스_오른쪽")])

        runtime.accept_remote(reply(runtime, tick=2, events=[
            {"kind": "pointerup", "button": "오른쪽"},
            {"kind": "pointerdown", "button": "왼쪽", "x": 0, "y": 0},
        ], keys={"마우스_왼쪽": 3}, keyboardGeneration=3), 1 / 60, True)
        await settle()
        self.assertEqual(runtime.pressed_keys(), ["마우스_왼쪽"])
        self.assertEqual(runtime.keyboard_generation, 3)
        self.assertIn(("up", "마우스_오른쪽"), runtime.shared_variables["기록"])
        self.assertIn(("held", ["마우스_왼쪽"]), runtime.shared_variables["기록"])
