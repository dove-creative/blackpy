"""마우스·형태·도장과 객체별 종료의 실행 경계를 검증합니다."""

import asyncio
import unittest
from unittest.mock import patch

from test_runtime_support import make_runtime, settle, tick
from _blackpy_runtime import ProjectRuntime


class FeatureTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, actor_source="", **kwargs):
        runtime = make_runtime(actor_source, **kwargs)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def costumes(self):
        original = make_runtime()
        original.project["actors"][0]["costumes"] = [
            {"kind": "ball", "image": "첫째.svg"}, {"kind": "star"},
            {"image": "셋째.svg"},
        ]
        original.project["background"]["costumes"] = [
            {"kind": "plain", "image": "배경.svg"}, {"kind": "forest"},
        ]
        runtime = ProjectRuntime({"project": original.project, "sources": original.sources})
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def test_mouse_uses_stage_coordinates_and_preserves_last_position_on_release_reset(self):
        runtime = await self.prepare()
        query = runtime.background.namespace["위치_가져오기"]
        self.assertEqual(query("마우스"), (0, 0))
        await tick(runtime, events=[{"kind": "pointermove", "x": 125.5, "y": -93}])
        self.assertEqual(query("마우스"), (125.5, -93))
        await tick(runtime, events=[{"kind": "pointerdown", "x": -200, "y": 80}])
        await tick(runtime, events=[{"kind": "pointerup"}, {"kind": "reset"}])
        self.assertEqual(query("마우스"), (-200, 80))
        self.assertEqual(query("고양이"), (0, 0))

    async def test_mouse_name_is_reserved_for_creation_and_rename(self):
        runtime = await self.prepare()
        with self.assertRaisesRegex(ValueError, "마우스"):
            runtime.actors[0].set_name("마우스")
        self.assertEqual(runtime.actors[0].name, "고양이")
        runtime.project["actors"][0]["name"] = "마우스"
        with self.assertRaisesRegex(ValueError, "마우스"):
            ProjectRuntime({"project": runtime.project, "sources": runtime.sources})

    async def test_costumes_start_at_zero_wrap_and_inherit_kind(self):
        runtime = await self.costumes()
        actor = runtime.actors[0]
        self.assertEqual((actor.kind, actor.image, actor.dimensions), ("ball", "첫째.svg", (64, 64)))
        actor.next_costume()
        self.assertEqual((actor.kind, actor.image, actor.costume_index), ("star", None, 1))
        actor.set_costume(2)
        self.assertEqual((actor.kind, actor.image), ("cat", "셋째.svg"))
        actor.next_costume()
        self.assertEqual(actor.costume_index, 0)
        self.assertEqual(actor.dimensions, (64, 64))

    async def test_bad_costume_index_keeps_the_current_costume(self):
        runtime = await self.costumes()
        actor = runtime.actors[0]
        for value in (-1, 3, 0.5, True, "1"):
            with self.subTest(value=value), self.assertRaises((TypeError, ValueError)):
                actor.set_costume(value)
            self.assertEqual((actor.kind, actor.image, actor.costume_index), ("ball", "첫째.svg", 0))

    async def test_background_costume_and_legacy_background_assignment(self):
        runtime = await self.costumes()
        self.assertEqual(runtime.snapshot()["backgroundImage"], "배경.svg")
        runtime.background.background = "city"
        self.assertIsNone(runtime.snapshot()["backgroundImage"])
        runtime.background.next_costume()
        self.assertEqual(runtime.snapshot()["background"], "forest")
        self.assertIsNone(runtime.snapshot()["backgroundImage"])
        runtime.background.next_costume()
        self.assertEqual(runtime.snapshot()["backgroundImage"], "배경.svg")

    async def test_stamp_keeps_transform_image_and_no_labels_or_speech(self):
        runtime = await self.costumes()
        actor = runtime.actors[0]
        actor.position = (60, -40)
        actor.heading = 30
        actor.scale = 2
        actor.flip("가로")
        actor.set_speech("이 말은 도장에 남지 않아요")
        actor.stamp()
        stamp = runtime.snapshot()["stamps"][0]
        actor.position = (-10, 100)
        actor.scale = 1
        actor.next_costume()
        self.assertEqual((stamp["x"], stamp["y"], stamp["width"], stamp["heading"]), (60, -40, 128, 150))
        self.assertEqual((stamp["image"], stamp["kind"], stamp["label"], stamp["speech"]),
                         ("첫째.svg", "ball", "", ""))
        self.assertTrue(stamp["flipVertical"])
        stamp["x"] = 999
        self.assertEqual(runtime.snapshot()["stamps"][0]["x"], 60)
        self.assertEqual(len(runtime.actors), 1)
        self.assertIs(runtime.click_target(60, -40), runtime.background)

    async def test_hidden_and_background_stamps_are_ignored_and_clear_is_global(self):
        runtime = await self.prepare(other_source="")
        runtime.actors[0].stamp()
        runtime.actors[1].stamp()
        runtime.background.stamp()
        runtime.actors[0].visible = False
        runtime.actors[0].stamp()
        self.assertEqual(len(runtime.stamps), 2)
        runtime.background.clear_stamps()
        self.assertEqual(runtime.stamps, [])

    async def test_stamp_limit_reports_error_without_discarding_existing_stamps(self):
        runtime = await self.prepare()
        for _ in range(2048):
            runtime.actors[0].stamp()
        with self.assertRaisesRegex(RuntimeError, "2048"):
            runtime.actors[0].stamp()
        self.assertEqual(len(runtime.stamps), 2048)
        runtime.actors[0].clear_stamps()
        runtime.actors[0].stamp()
        self.assertEqual(runtime.stamps[0]["id"], "stamp-0")

    async def test_old_start_event_reports_new_name_and_source_line(self):
        runtime = make_runtime("\ndef 시작():\n    pass\n")
        self.addAsyncCleanup(runtime.close)
        with self.assertRaisesRegex(SyntaxError, "def 시작했을_때\\(\\):") as result:
            await runtime.initialize()
        self.assertEqual(result.exception.lineno, 2)

    async def test_stop_ends_events_of_every_object(self):
        runtime = await self.prepare(
            '기록 = []\ndef 시작했을_때():\n    앞으로(1000)\n    기록.append("이동 끝")\n'
            'def 키_누름(키):\n    멈추기()\n    기록.append("잘못된 계속")\n'
            'def 멈췄을_때():\n    기록.append("고양이 멈춤")\n',
            other_source='def 키_누름(키):\n    기록.append("자동차 키")\n',
        )
        runtime.start()
        await settle()
        await tick(runtime, 0.1)
        await tick(runtime, events=[{"kind": "keydown", "key": "a"}])
        position = runtime.actors[0].position
        await tick(runtime, 1, [{"kind": "keyup", "key": "a"}, {"kind": "keydown", "key": "a"}])
        self.assertEqual(runtime.actors[0].position, position)
        self.assertEqual(runtime.shared_variables["기록"].count("고양이 멈춤"), 1)
        self.assertLessEqual(runtime.shared_variables["기록"].count("자동차 키"), 1)
        self.assertTrue(all(obj.stopped for obj in runtime.objects))
        self.assertNotIn("잘못된 계속", runtime.shared_variables["기록"])
        self.assertNotIn("이동 끝", runtime.shared_variables["기록"])
        self.assertFalse(runtime.persistent)

    async def test_global_stop_runs_cleanup_once_and_cannot_restart_motion(self):
        runtime = await self.prepare(
            '기록 = []\ndef 시작했을_때():\n    위치_정하기((20, 30))\n    멈추기()\n    기록.append("오류")\n'
            'def 멈췄을_때():\n    기록.append("고양이")\n    멈추기()\n    멈추기()\n'
            '    위치_정하기((500, 500))\n    앞으로(100)\n    말하기("완료", 시간=None)\n',
            other_source='def 멈췄을_때():\n    기록.append("자동차")\n',
            background_source='def 멈췄을_때():\n    기록.append("배경")\n',
        )
        runtime.start()
        await settle()
        await settle()
        self.assertCountEqual(runtime.shared_variables["기록"], ["고양이", "자동차", "배경"])
        self.assertEqual(runtime.actors[0].position, (20, 30))
        self.assertEqual(runtime.actors[0].speech, "완료")
        self.assertTrue(all(obj.stopped for obj in runtime.objects))
        self.assertFalse(runtime.persistent)
        kinds = [command["kind"] for command in runtime.actors[0]._physics_commands]
        self.assertIn("teleport", kinds)
        self.assertEqual(kinds[-1], "halt")

    async def test_stop_in_called_object_also_cancels_the_caller(self):
        runtime = await self.prepare(
            '기록 = []\ndef 시작했을_때():\n    객체_가져오기("자동차").끝내기()\n    기록.append("계속")\n',
            other_source='def 끝내기():\n    멈추기()\n    기록.append("오류")\n'
                         'def 멈췄을_때():\n    기록.append("종료")\n',
        )
        runtime.start()
        await settle()
        await settle()
        self.assertCountEqual(runtime.shared_variables["기록"], ["종료"])
        self.assertTrue(runtime.actors[0].stopped)
        self.assertTrue(runtime.actors[1].stopped)

    async def test_stopping_caller_also_cancels_target_action(self):
        runtime = await self.prepare(
            '기록 = []\ndef 시작했을_때():\n    객체_가져오기("자동차").행동()\n    기록.append("오류")\n'
            'def 키_누름(키):\n    멈추기()\n',
            other_source='def 행동():\n    기다리기(1)\n    기록.append("자동차 완료")\n',
        )
        runtime.start()
        await settle()
        await tick(runtime, 0.1, [{"kind": "keydown", "key": "a"}])
        self.assertTrue(runtime.actors[0].stopped)
        self.assertTrue(runtime.actors[1].stopped)
        await tick(runtime, 1)
        self.assertEqual(runtime.shared_variables["기록"], [])

    async def test_stop_cleanup_has_a_slot_when_normal_call_limit_is_full(self):
        runtime = await self.prepare(
            '기록 = []\ndef 시작했을_때():\n    멈추기()\n'
            'def 멈췄을_때():\n    기록.append("종료")\n', maximum_calls=1,
        )
        runtime.start()
        await settle()
        self.assertEqual(runtime.shared_variables["기록"], ["종료"])
        self.assertIsNone(runtime.error)

    async def test_stop_cancels_pending_input_and_waiting_handlers(self):
        runtime = await self.prepare('def 시작했을_때():\n    답 = input("질문")\n    말하기(답)\n'
                                    'def 멈췄을_때():\n    말하기("종료", 시간=None)\n')
        runtime.start()
        await settle()
        self.assertEqual(len(runtime.input_requests), 1)
        runtime.request_stop()
        await settle()
        self.assertFalse(runtime.input_requests)
        self.assertEqual(runtime.actors[0].speech, "종료")
        self.assertIsNone(runtime.error)

    async def test_cleanup_deadline_cancels_a_long_wait(self):
        runtime = await self.prepare('def 멈췄을_때():\n    기다리기(30)\n    말하기("오류")\n')
        with patch("_blackpy_runtime.time.perf_counter", return_value=10.0):
            runtime.request_stop()
        await settle()
        self.assertTrue(runtime.stop_tasks)
        with patch("_blackpy_runtime.time.perf_counter", return_value=12.1):
            runtime.expire_stop_handlers()
        await settle()
        self.assertFalse(runtime.tasks)
        self.assertFalse(runtime.timers)
        self.assertEqual(runtime.actors[0].speech, "")

    async def test_remote_cleanup_waits_until_the_server_acknowledges_halt(self):
        from test_simulation_bridge import reply

        runtime = await self.prepare('기록 = []\ndef 시작했을_때():\n    멈추기()\n'
                                    'def 멈췄을_때():\n    기록.append("정리")\n')

        async def exchange(scene, actors, commands, ready, completed, contact_ack):
            self.assertEqual(runtime.shared_variables["기록"], [])
            self.assertIn("halt", [command["kind"] for command in commands])
            return reply(runtime)

        runtime.remote_exchange = exchange
        runtime.start()
        await settle()
        self.assertEqual(runtime.shared_variables["기록"], [])
        self.assertTrue(runtime.pending_stops)
        await runtime.synchronize_remote(True)
        await settle()
        self.assertEqual(runtime.shared_variables["기록"], ["정리"])
        self.assertFalse(runtime.pending_stops)

    async def test_natural_completion_runs_stop_handlers_and_does_not_remain_persistent(self):
        runtime = await self.prepare('기록 = []\ndef 시작했을_때():\n    기록.append("시작")\n'
                                    'def 멈췄을_때():\n    기록.append("종료")\n')
        scenes = []

        class Transport:
            async def events(self):
                return []

            async def publish(self, scene):
                scenes.append(scene)

        await asyncio.wait_for(runtime.run(Transport()), 1)
        self.assertEqual(runtime.shared_variables["기록"], ["시작", "종료"])
        self.assertTrue(scenes)
        self.assertFalse(runtime.tasks)


if __name__ == "__main__":
    unittest.main()
