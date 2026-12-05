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
            '전역.기록 = [실행_여부_가져오기()]\ndef 시작했을_때():\n    전역.기록.append(실행_여부_가져오기())\n'
            'def 활성화됐을_때():\n    전역.기록.append(실행_여부_가져오기())\n',
        )
        actor = runtime.actors[0]
        reference = runtime.object_of(actor.name)
        self.assertFalse(actor.game_running)
        self.assertFalse(reference.실행_여부_가져오기())
        self.assertFalse(runtime.background.game_running)
        runtime.start()
        await settle()
        self.assertEqual(runtime.global_variables.기록, [False, True, True])
        self.assertTrue(reference.실행_여부_가져오기())
        self.assertTrue(runtime.object_of("배경").실행_여부_가져오기())

    async def test_stop_changes_every_objects_state_and_cancels_waits(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 시작했을_때():\n    while 실행_여부_가져오기():\n        기다리기(0.1)\n'
            'def 키_누름(키):\n    멈추기()\n    전역.기록.append("오류")\n'
            'def 멈췄을_때():\n    전역.기록.append(실행_여부_가져오기())\n',
            other_source='def 상태():\n    return 실행_여부_가져오기()\n',
        )
        runtime.start()
        await settle()
        self.assertTrue(runtime.object_of("고양이").실행_여부_가져오기())
        self.assertTrue(await runtime.object_of("자동차").상태())
        await tick(runtime, events=[{"kind": "keydown", "key": "a"}])
        self.assertEqual(runtime.global_variables.기록, [False])
        self.assertFalse(runtime.object_of("고양이").실행_여부_가져오기())
        self.assertFalse(runtime.object_of("자동차").실행_여부_가져오기())
        self.assertFalse(runtime.background.game_running)
        self.assertFalse(runtime.timers)

    async def test_global_stop_changes_background_and_all_actor_states_before_cleanup(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 키_누름(키):\n    멈추기()\n'
            'def 멈췄을_때():\n    전역.기록.append((이름_가져오기(), 실행_여부_가져오기()))\n',
            background_source='def 멈췄을_때():\n    전역.기록.append((이름_가져오기(), 실행_여부_가져오기()))\n',
            other_source='def 멈췄을_때():\n    전역.기록.append((이름_가져오기(), 실행_여부_가져오기()))\n',
        )
        runtime.start()
        await tick(runtime, events=[{"kind": "keydown", "key": "a"}])
        self.assertCountEqual(runtime.global_variables.기록,
                              [("배경", False), ("고양이", False), ("자동차", False)])
        self.assertTrue(all(not obj.game_running for obj in runtime.objects))

    async def test_visibility_preserves_running_but_disable_and_reenable_change_it(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 시작했을_때():\n    전역.기록.append(("시작", 실행_여부_가져오기()))\n'
            'def 활성화됐을_때():\n    전역.기록.append(("활성", 실행_여부_가져오기()))\n'
            'def 비활성화됐을_때():\n    전역.기록.append(("비활성", 실행_여부_가져오기()))\n',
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
        self.assertEqual(runtime.global_variables.기록,
                         [("시작", True), ("활성", True), ("비활성", False), ("활성", True)])

    async def test_inactive_prototype_stays_false_and_new_clone_starts_true(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 시작했을_때():\n    전역.기록.append(실행_여부_가져오기())\n', active=False,
        )
        runtime.start()
        await settle()
        source = runtime.actors[0]
        clone_reference = source.clone()
        await settle()
        self.assertFalse(source.game_running)
        self.assertTrue(clone_reference.실행_여부_가져오기())
        self.assertEqual(runtime.global_variables.기록, [True])
        await clone_reference.활성화_상태_설정하기(False)
        await settle()
        self.assertFalse(clone_reference.실행_여부_가져오기())
        next_reference = clone_reference.복제하기()
        await settle()
        self.assertTrue(next_reference.실행_여부_가져오기())
        self.assertEqual(runtime.global_variables.기록, [True, True])

    async def test_delete_cleanup_and_retained_reference_report_false(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 비활성화됐을_때():\n    전역.기록.append(("비활성", 실행_여부_가져오기()))\n'
            'def 삭제됐을_때():\n    전역.기록.append(("삭제", 실행_여부_가져오기()))\n',
        )
        runtime.start()
        await settle()
        reference = runtime.object_of("고양이")
        self.assertTrue(reference.실행_여부_가져오기())
        await reference.삭제하기()
        self.assertFalse(reference.실행_여부_가져오기())
        self.assertEqual(runtime.global_variables.기록, [("비활성", False), ("삭제", False)])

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
            '전역.기록 = []\ndef 시작했을_때():\n    전역.기록.append(객체_가져오기("자동차").실행_여부_가져오기())\n'
            'def 키_누름(키):\n    전역.기록.append(객체_가져오기("자동차").실행_여부_가져오기())\n',
            other_source="",
        )
        runtime.start()
        await settle()
        await runtime.actors[1].set_active(False)
        await tick(runtime, events=[{"kind": "keydown", "key": "a"}])
        self.assertEqual(runtime.global_variables.기록, [True, False])
        self.assertNotIn("게임_중", vars(runtime.global_variables))


if __name__ == "__main__":
    unittest.main()
