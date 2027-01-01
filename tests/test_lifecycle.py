"""방송, 비활성 원본과 실행 중 객체 생애주기의 경계를 검증합니다."""

import asyncio
import unittest

from test_runtime_support import make_runtime, settle, tick
from _blackpy_runtime import ProjectRuntime
from test_simulation_bridge import reply


class LifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, source="", *, active=True, **kwargs):
        original = make_runtime(source, **kwargs)
        original.project["actors"][0]["active"] = active
        runtime = ProjectRuntime({"project": original.project, "sources": original.sources},
                                 maximum_calls=original.maximum_calls)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def test_inactive_template_is_findable_but_has_no_events_hits_or_contacts(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 시작했을_때():\n    전역.기록.append("시작")\n'
            'def 활성화됐을_때():\n    전역.기록.append("활성")\n'
            'def 키_누름(키):\n    전역.기록.append("키")\n'
            'def 방송_받았을_때(방송):\n    전역.기록.append(방송)\n',
            active=False, other_source="",
        )
        runtime.actors[1].position = (0, 0)
        runtime.start()
        runtime.broadcast("방송")
        await tick(runtime, events=[{"kind": "keydown", "key": "a"}])
        self.assertEqual(runtime.global_variables.기록, [])
        self.assertFalse(runtime.object_of("고양이").활성화_상태_가져오기())
        runtime.actors[1].visible = False
        self.assertIs(runtime.click_target(0, 0), runtime.background)
        self.assertEqual(runtime.contacts[runtime.actors[0].id], set())
        scene = runtime.snapshot()["sprites"][0]
        self.assertFalse(scene["active"])
        self.assertTrue(scene["visible"])

    async def test_broadcasts_move_inactive_template_before_cloning_without_moving_previous_copies(self):
        runtime = await self.prepare(
            active=False,
            background_source="""def 방송_받았을_때(방송):
    원형 = 객체_가져오기("고양이")
    가로, 세로 = 원형.위치_가져오기()
    원형.위치_정하기(가로 - 45, 세로)
    원형.복제하기()
""",
        )
        runtime.start()
        for _ in range(3):
            runtime.broadcast("획득")

        await settle()
        self.assertIsNone(runtime.error)
        original, *copies = runtime.actors
        self.assertFalse(original.active)
        self.assertFalse(original.has_started)
        self.assertEqual(original.position, (-135, 0))
        self.assertEqual([actor.position for actor in copies], [(-45, 0), (-90, 0), (-135, 0)])

    async def test_first_activation_starts_once_and_does_not_wait_for_start_loop(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 시작했을_때():\n    전역.기록.append("시작")\n'
            '    while True:\n        기다리기(10)\n'
            'def 활성화됐을_때():\n    전역.기록.append("활성")\n'
            'def 비활성화됐을_때():\n    전역.기록.append("비활성")\n', active=False,
        )
        reference = runtime.object_of("고양이")
        await reference.활성화_상태_설정하기(True)
        await settle()
        self.assertEqual(runtime.global_variables.기록, ["시작", "활성"])
        await reference.활성화_상태_설정하기(True)
        await reference.활성화_상태_설정하기(False)
        await reference.활성화_상태_설정하기(False)
        await reference.활성화_상태_설정하기(True)
        await settle()
        self.assertEqual(runtime.global_variables.기록, ["시작", "활성", "비활성", "활성"])
        self.assertFalse(runtime.timers)

    async def test_reactivation_waits_for_previous_disable_cleanup(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 활성화됐을_때():\n    전역.기록.append("활성")\n'
            'def 비활성화됐을_때():\n    전역.기록.append("정리 시작")\n'
            '    기다리기(1)\n    전역.기록.append("정리 끝")\n',
        )
        actor = runtime.actors[0]
        disable = asyncio.create_task(actor.set_active(False))
        await settle()
        enable = asyncio.create_task(actor.set_active(True))
        await settle()
        self.assertFalse(actor.active)
        self.assertFalse(enable.done())
        await tick(runtime, 1)
        await asyncio.gather(disable, enable)
        await settle()
        self.assertEqual(runtime.global_variables.기록, ["정리 시작", "정리 끝", "활성"])

    async def test_cleanup_can_request_reactivation_without_deadlock(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 비활성화됐을_때():\n    전역.기록.append("비활성")\n'
            '    활성화_상태_설정하기(True)\n'
            'def 활성화됐을_때():\n    전역.기록.append("활성")\n',
        )
        await runtime.actors[0].set_active(False)
        await settle()
        self.assertTrue(runtime.actors[0].active)
        self.assertEqual(runtime.global_variables.기록, ["비활성", "활성"])

    async def test_clone_rebinds_commands_and_functions_without_reinitializing_globals(self):
        runtime = await self.prepare(
            '전역.기록 = []\n전역.점수 = 0\ndef 시작했을_때():\n    전역.기록.append((이름_가져오기(), "시작"))\n'
            'def 활성화됐을_때():\n    전역.기록.append((이름_가져오기(), "활성"))\n'
            'def 변경():\n    위치_정하기((150, 90))\n    크기_정하기(2)\n    return 위치_가져오기()\n',
            active=False,
        )
        source = runtime.actors[0]
        source.position, source.heading, source.speed = (30, 40), 123, 3
        source.visible = False
        source.set_physics("충돌만", True)
        source._mirrored = True
        runtime.global_variables.점수 = 17
        log = runtime.global_variables.기록
        clone_reference = runtime.object_of("고양이").복제하기()
        clone = runtime.actors[1]
        await settle()
        self.assertTrue(clone.active)
        self.assertFalse(clone.visible)
        self.assertEqual((clone.position, clone.heading, clone.speed), ((30, 40), 123, 3))
        self.assertTrue(clone._trigger)
        self.assertTrue(clone._mirrored)
        self.assertEqual(runtime.global_variables.점수, 17)
        self.assertIs(runtime.global_variables.기록, log)
        self.assertEqual(log, [(clone.name, "시작"), (clone.name, "활성")])
        self.assertEqual(await clone_reference.변경(), (150, 90))
        self.assertEqual(source.position, (30, 40))
        self.assertEqual(source.scale, 1)
        self.assertEqual(clone.scale, 2)
        self.assertIs(clone.handlers["시작했을_때"].__globals__, clone.namespace)
        self.assertNotIn("복제본", clone.namespace)
        self.assertEqual(clone.id, "clone-1")

    async def test_clone_preserves_current_costume_and_unique_identity(self):
        runtime = await self.prepare(active=False)
        source = runtime.actors[0]
        source.costumes = [{"kind": "cat", "image": None}, {"kind": "star", "image": "별.svg"}]
        source.set_costume(1)
        first = source.clone()._object
        second = first.clone()._object
        self.assertEqual((first.kind, first.image, first.costume_index), ("star", "별.svg", 1))
        self.assertEqual((first.id, second.id), ("clone-1", "clone-2"))
        self.assertEqual((first.name, second.name), (source.name, source.name))
        self.assertIs(runtime.target(source.name), source)
        await first.delete()
        self.assertEqual(source.clone()._object.id, "clone-3")

    async def test_broadcast_queues_repeated_signals_and_does_not_wait_for_receivers(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 방송_받았을_때(방송):\n    전역.기록.append((이름_가져오기(), 방송))\n'
            '    기다리기(10)\n',
            background_source='def 시작했을_때():\n    방송하기("성공")\n'
                              '    방송하기("성공")\n    전역.기록.append("보냄")\n'
                              'def 방송_받았을_때(방송):\n    전역.기록.append((이름_가져오기(), 방송))\n',
            other_source='def 방송_받았을_때(방송):\n    전역.기록.append("오류")\n',
        )
        await runtime.actors[1].set_active(False)
        runtime.start()
        await settle()
        self.assertEqual(runtime.global_variables.기록[0], "보냄")
        self.assertCountEqual(runtime.global_variables.기록[1:],
                              [("배경", "성공"), ("고양이", "성공")] * 2)
        await runtime.actors[0].set_active(False)
        await settle()
        runtime.broadcast("끝")
        await settle()
        self.assertEqual(runtime.global_variables.기록[-1], ("배경", "끝"))

    async def test_clone_preserves_physics_with_current_costume(self):
        runtime = await self.prepare(active=False)
        source = runtime.actors[0]
        source.costumes = [{"kind": "cat", "image": None}, {"kind": "star", "image": None}]
        source.set_costume(1)
        source.scale = 5
        source.set_physics("물리")
        clone = source.clone()._object
        self.assertEqual(clone.dimensions, (320, 320))
        self.assertEqual(clone.physics, "물리")
        self.assertEqual(clone.costumes, source.costumes)

    async def test_delete_active_original_runs_cleanup_in_order_and_invalidates_reference(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 비활성화됐을_때():\n    전역.기록.append("비활성")\n'
            'def 삭제됐을_때():\n    전역.기록.append("삭제")\n'
            'def 멈췄을_때():\n    전역.기록.append("멈춤")\n'
            'def 함수():\n    return 1\n',
        )
        actor = runtime.actors[0]
        reference = runtime.object_of(actor.name)
        await reference.삭제하기()
        await settle()
        self.assertEqual(runtime.global_variables.기록, ["비활성", "삭제"])
        self.assertFalse(reference.활성화_상태_가져오기())
        self.assertNotIn(actor, runtime.objects)
        self.assertNotIn(actor.id, runtime.object_references)
        self.assertNotIn(actor.id, runtime.contacts)
        self.assertFalse(runtime.snapshot()["sprites"])
        with self.assertRaises(ValueError):
            runtime.object_of(actor.name)
        with self.assertRaises(ReferenceError):
            reference.함수
        with self.assertRaises(ReferenceError):
            reference.복제하기()
        await reference.삭제하기()
        self.assertEqual(len(runtime.global_variables.기록), 2)

    async def test_inactive_delete_skips_disable_event_and_self_delete_cancels_following_code(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 시작했을_때():\n    삭제하기()\n    전역.기록.append("오류")\n'
            'def 비활성화됐을_때():\n    전역.기록.append("비활성")\n'
            'def 삭제됐을_때():\n    전역.기록.append("삭제")\n', active=False,
        )
        source = runtime.actors[0]
        source.clone()
        await settle()
        await settle()
        self.assertEqual(runtime.global_variables.기록, ["비활성", "삭제"])
        await source.delete()
        self.assertEqual(runtime.global_variables.기록, ["비활성", "삭제", "삭제"])
        self.assertFalse(runtime.actors)

    async def test_deleting_stopped_object_does_not_repeat_stop_cleanup(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 멈췄을_때():\n    전역.기록.append("멈춤")\n'
            'def 비활성화됐을_때():\n    전역.기록.append("비활성")\n'
            'def 삭제됐을_때():\n    전역.기록.append("삭제")\n',
        )
        actor = runtime.actors[0]
        runtime.request_stop()
        await settle()
        await actor.set_active(True)
        self.assertTrue(actor.stopped)
        await actor.delete()
        runtime.expire_stop_handlers()
        await settle()
        self.assertEqual(runtime.global_variables.기록, ["멈춤", "비활성", "삭제"])

    async def test_disable_cancels_pending_input_and_movement_and_preserves_visibility(self):
        runtime = await self.prepare(
            'def 시작했을_때():\n    앞으로(1000)\n'
            'def 키_누름(키):\n    input("질문")\n',
        )
        runtime.start()
        await tick(runtime, events=[{"kind": "keydown", "key": "a"}])
        actor = runtime.actors[0]
        self.assertTrue(runtime.input_requests)
        self.assertTrue(runtime.motions)
        await actor.set_active(False)
        await settle()
        position = actor.position
        await tick(runtime, 10)
        self.assertFalse(runtime.input_requests)
        self.assertFalse(runtime.motions)
        self.assertFalse(runtime.tasks)
        self.assertEqual(actor.position, position)
        self.assertTrue(actor.visible)

    async def test_disable_cleanup_timeout_does_not_block_delete(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 비활성화됐을_때():\n    기다리기(100)\n'
            'def 삭제됐을_때():\n    전역.기록.append("삭제")\n',
        )
        await asyncio.wait_for(runtime.actors[0].delete(), timeout=3)
        await settle()
        self.assertEqual(runtime.global_variables.기록, ["삭제"])
        self.assertFalse(runtime.actors)
        self.assertFalse(runtime.timers)
        self.assertIsNone(runtime.error)

    async def test_deleted_contact_name_is_retained_for_remaining_actor_exit(self):
        runtime = await self.prepare("", other_source=
                                     '전역.기록 = []\ndef 닿는_중_종료(객체들):\n    전역.기록.append(객체들)\n')
        runtime.actors[1].position = (0, 0)
        await tick(runtime)
        await runtime.actors[0].delete()
        await tick(runtime)
        self.assertEqual(runtime.global_variables.기록, ["고양이"])
        self.assertEqual(runtime.contacts, {runtime.actors[0].id: set()})
        self.assertFalse(runtime.retired_names)

    async def test_remote_reply_uses_sent_membership_when_actor_is_deleted_and_cloned_during_exchange(self):
        runtime = await self.prepare(other_source="")
        original, other = runtime.actors
        entered, release = asyncio.Event(), asyncio.Event()

        async def exchange(*args):
            response = reply(runtime)
            response["actors"][0]["x"] = 999
            response["actors"][1]["x"] = 210
            entered.set()
            await release.wait()
            return response

        runtime.remote_exchange = exchange
        synchronize = asyncio.create_task(runtime.synchronize_remote(True))
        await entered.wait()
        await original.delete()
        clone = other.clone()._object
        clone.position = (333, 44)
        release.set()
        response = await synchronize
        runtime.accept_remote(response, 0, True)
        self.assertEqual(other.position, (210, 0))
        self.assertEqual(clone.position, (333, 44))
        self.assertNotIn(original.id, runtime.contacts)
        self.assertIn(clone.id, runtime.contacts)
        self.assertEqual([obj.id for obj in runtime.actors], [other.id, clone.id])

    async def test_actor_limit_and_background_noops(self):
        runtime = await self.prepare(active=False)
        for _ in range(255):
            runtime.actors[0].clone()
        with self.assertRaisesRegex(RuntimeError, "256"):
            runtime.actors[0].clone()
        background = runtime.object_of("배경")
        self.assertIsNone(background.복제하기())
        await background.삭제하기()
        await background.활성화_상태_설정하기(False)
        self.assertTrue(background.활성화_상태_가져오기())
        self.assertIn(runtime.background, runtime.objects)
        for value in (0, 1, "True", None):
            with self.assertRaises(TypeError):
                await runtime.actors[0].set_active(value)
        for value in (None, 123, "", " ", "a" * 81):
            with self.assertRaises(ValueError):
                runtime.broadcast(value)


if __name__ == "__main__":
    unittest.main()
