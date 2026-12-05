"""게임_중 조회가 객체의 실행 생애주기를 반영하는지 검증합니다."""

import unittest

from test_runtime_support import make_runtime, settle, tick
from _blackpy_runtime import ProjectRuntime


class GameRunningTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, source="", *, active=True, **kwargs):
        original = make_runtime(source, **kwargs)
        original.project["actors"][0]["active"] = active
        runtime = ProjectRuntime({"project": original.project, "sources": original.sources})
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def test_state_is_false_during_initialization_and_true_in_start_and_activation(self):
        runtime = await self.prepare(
            '기록 = [게임_중]\ndef 시작했을_때():\n    기록.append(게임_중)\n'
            'def 활성화됐을_때():\n    기록.append(게임_중)\n',
        )
        actor = runtime.actors[0]
        reference = runtime.object_of(actor.name)
        self.assertFalse(actor.game_running)
        self.assertFalse(reference.게임_중)
        self.assertFalse(runtime.background.game_running)
        runtime.start()
        await settle()
        self.assertEqual(runtime.shared_variables["기록"], [False, True, True])
        self.assertTrue(reference.게임_중)
        self.assertTrue(runtime.object_of("배경").게임_중)

    async def test_local_stop_changes_only_the_stopped_objects_state(self):
        runtime = await self.prepare(
            '기록 = []\ndef 시작했을_때():\n    while 게임_중:\n        기다리기(0.1)\n'
            'def 키_누름(키):\n    멈추기()\n    기록.append("오류")\n'
            'def 멈췄을_때():\n    기록.append(게임_중)\n',
            other_source='def 상태():\n    return 게임_중\n',
        )
        runtime.start()
        await settle()
        self.assertTrue(runtime.object_of("고양이").게임_중)
        self.assertTrue(await runtime.object_of("자동차").상태())
        await tick(runtime, events=[{"kind": "keydown", "key": "a"}])
        self.assertEqual(runtime.shared_variables["기록"], [False])
        self.assertFalse(runtime.object_of("고양이").게임_중)
        self.assertTrue(runtime.object_of("자동차").게임_중)
        self.assertTrue(runtime.background.game_running)
        self.assertFalse(runtime.timers)

    async def test_global_stop_changes_background_and_all_actor_states_before_cleanup(self):
        runtime = await self.prepare(
            '기록 = []\ndef 키_누름(키):\n    모두_멈추기()\n'
            'def 멈췄을_때():\n    기록.append((이름, 게임_중))\n',
            background_source='def 멈췄을_때():\n    기록.append((이름, 게임_중))\n',
            other_source='def 멈췄을_때():\n    기록.append((이름, 게임_중))\n',
        )
        runtime.start()
        await tick(runtime, events=[{"kind": "keydown", "key": "a"}])
        self.assertCountEqual(runtime.shared_variables["기록"],
                              [("배경", False), ("고양이", False), ("자동차", False)])
        self.assertTrue(all(not obj.game_running for obj in runtime.objects))

    async def test_visibility_preserves_running_but_disable_and_reenable_change_it(self):
        runtime = await self.prepare(
            '기록 = []\ndef 시작했을_때():\n    기록.append(("시작", 게임_중))\n'
            'def 활성화됐을_때():\n    기록.append(("활성", 게임_중))\n'
            'def 비활성화됐을_때():\n    기록.append(("비활성", 게임_중))\n',
        )
        runtime.start()
        await settle()
        actor = runtime.actors[0]
        actor.visible = False
        self.assertTrue(actor.game_running)
        await actor.set_active(False)
        self.assertFalse(actor.game_running)
        await actor.set_active(True)
        await settle()
        self.assertTrue(actor.game_running)
        self.assertFalse(actor.visible)
        self.assertEqual(runtime.shared_variables["기록"],
                         [("시작", True), ("활성", True), ("비활성", False), ("활성", True)])

    async def test_inactive_prototype_stays_false_and_new_clone_starts_true(self):
        runtime = await self.prepare(
            '기록 = []\ndef 시작했을_때():\n    기록.append(게임_중)\n', active=False,
        )
        runtime.start()
        await settle()
        source = runtime.actors[0]
        clone_reference = source.clone()
        await settle()
        self.assertFalse(source.game_running)
        self.assertTrue(clone_reference.게임_중)
        self.assertEqual(runtime.shared_variables["기록"], [True])
        runtime.request_stop(clone_reference._object)
        await settle()
        self.assertFalse(clone_reference.게임_중)
        next_reference = clone_reference.복제하기()
        await settle()
        self.assertTrue(next_reference.게임_중)
        self.assertEqual(runtime.shared_variables["기록"], [True, True])

    async def test_delete_cleanup_and_retained_reference_report_false(self):
        runtime = await self.prepare(
            '기록 = []\ndef 비활성화됐을_때():\n    기록.append(("비활성", 게임_중))\n'
            'def 삭제됐을_때():\n    기록.append(("삭제", 게임_중))\n',
        )
        runtime.start()
        await settle()
        reference = runtime.object_of("고양이")
        self.assertTrue(reference.게임_중)
        await reference.삭제하기()
        self.assertFalse(reference.게임_중)
        self.assertEqual(runtime.shared_variables["기록"], [("비활성", False), ("삭제", False)])

    async def test_session_end_and_new_session_reset_state(self):
        runtime = await self.prepare()
        runtime.start()
        self.assertTrue(runtime.actors[0].game_running)
        await runtime.close()
        self.assertFalse(runtime.actors[0].game_running)
        self.assertFalse(runtime.background.game_running)
        restarted = await self.prepare()
        self.assertFalse(restarted.actors[0].game_running)
        restarted.start()
        self.assertTrue(restarted.actors[0].game_running)

    async def test_student_reference_query_reads_other_objects_current_state(self):
        runtime = await self.prepare(
            '기록 = []\ndef 시작했을_때():\n    기록.append(객체_구하기("자동차").게임_중)\n'
            'def 키_누름(키):\n    기록.append(객체_구하기("자동차").게임_중)\n',
            other_source="",
        )
        runtime.start()
        await settle()
        runtime.request_stop(runtime.actors[1])
        await tick(runtime, events=[{"kind": "keydown", "key": "a"}])
        self.assertEqual(runtime.shared_variables["기록"], [True, False])
        self.assertNotIn("게임_중", runtime.shared_variables)


if __name__ == "__main__":
    unittest.main()
