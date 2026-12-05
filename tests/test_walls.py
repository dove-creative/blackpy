"""벽과 객체를 같은 접촉 이벤트로 전달하는 실행 경계를 검증합니다."""

import unittest

from test_runtime_support import make_runtime, settle, tick
from test_simulation_bridge import reply
from _blackpy_runtime import ProjectRuntime


class WallTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, source="", **kwargs):
        runtime = make_runtime(source, **kwargs)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def test_corner_enters_each_wall_once_and_hold_query_keep_lists(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 닿았을_때(상대):\n    전역.기록.append(("시작", 상대))\n'
            'def 닿는_중(상대_리스트):\n    전역.기록.append(("중", 상대_리스트))\n'
            'def 닿는_중_종료(상대):\n    전역.기록.append(("끝", 상대))\n',
        )
        actor = runtime.actors[0]
        actor.position = (357, 252)
        await tick(runtime)
        await tick(runtime)
        self.assertEqual(actor.touching_names, ["오른쪽_벽", "위쪽_벽"])
        self.assertEqual(runtime.global_variables.기록, [
            ("시작", "오른쪽_벽"), ("시작", "위쪽_벽"),
            ("중", ["오른쪽_벽", "위쪽_벽"]), ("중", ["오른쪽_벽", "위쪽_벽"]),
        ])
        actor.position = (0, 0)
        await tick(runtime)
        self.assertEqual(runtime.global_variables.기록[-2:],
                         [("끝", "오른쪽_벽"), ("끝", "위쪽_벽")])
        self.assertFalse(actor.touching_names)

    async def test_multiple_objects_and_walls_deliver_separate_scalar_entries(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 닿았을_때(상대):\n    전역.기록.append(상대)\n', other_source="",
        )
        for actor in runtime.actors:
            actor.position = (357, 252)
        await tick(runtime)
        self.assertEqual(runtime.global_variables.기록, ["자동차", "오른쪽_벽", "위쪽_벽"])
        self.assertEqual(runtime.actors[0].touching_names, ["자동차", "오른쪽_벽", "위쪽_벽"])

    async def test_none_mode_hidden_and_inactive_actors_do_not_touch_walls(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.position = (-357, -252)
        await tick(runtime)
        self.assertEqual(actor.touching_names, ["왼쪽_벽", "아래쪽_벽"])
        actor.set_physics("없음")
        actor.apply_delta(-100, -100)
        await tick(runtime)
        self.assertEqual(actor.position, (-457, -352))
        self.assertFalse(actor.touching_names)
        actor.set_physics("충돌만")
        actor.visible = False
        await tick(runtime)
        self.assertFalse(actor.touching_names)
        actor.visible = True
        await actor.set_active(False)
        await tick(runtime)
        self.assertFalse(actor.touching_names)

    async def test_finite_movement_can_bounce_from_wall_without_restarting_motion(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 시작했을_때():\n    앞으로(100)\n    전역.기록.append("완료")\n'
            'def 닿았을_때(상대):\n    전역.기록.append(상대)\n'
            '    if 상대 == "오른쪽_벽":\n        뒤집기("가로")\n',
        )
        actor = runtime.actors[0]
        actor.position = (350, 0)
        runtime.start()
        await settle()
        await tick(runtime, 0.05)
        self.assertEqual(actor.position, (357, 0))
        self.assertEqual(actor.heading, 180)
        await tick(runtime, 0.45)
        self.assertAlmostEqual(actor.position[0], 267)
        self.assertEqual(runtime.global_variables.기록, ["오른쪽_벽", "완료"])

    async def test_remote_wall_journal_and_snapshot_survive_contact_filtering(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 닿았을_때(상대):\n    전역.기록.append(("시작", 상대))\n'
            'def 닿는_중_종료(상대):\n    전역.기록.append(("끝", 상대))\n',
        )
        result = reply(runtime, contacts=[
            {"sequence": 1, "id": "actor-1", "kind": "enter", "others": ["right-wall", "top-wall"]},
            {"sequence": 2, "id": "actor-1", "kind": "exit", "others": ["top-wall"]},
        ])
        result["actors"][0]["contacts"] = ["right-wall"]

        async def exchange(*args):
            return result

        runtime.remote_exchange = exchange
        response = await runtime.synchronize_remote(True)
        runtime.accept_remote(response, 0, True)
        await settle()
        runtime.accept_remote(response, 0, True)
        await settle()
        self.assertEqual(runtime.actors[0].touching_names, ["오른쪽_벽"])
        self.assertEqual(runtime.global_variables.기록,
                         [("시작", "오른쪽_벽"), ("시작", "위쪽_벽"), ("끝", "위쪽_벽")])

    async def test_wall_names_are_reserved_for_project_and_rename(self):
        runtime = await self.prepare()
        for name in ("왼쪽_벽", "오른쪽_벽", "위쪽_벽", "아래쪽_벽"):
            with self.assertRaises(ValueError):
                runtime.actors[0].set_name(name)
            runtime.project["actors"][0]["name"] = name
            with self.assertRaises(ValueError):
                ProjectRuntime({"project": runtime.project, "sources": runtime.sources})

    async def test_rotated_geometry_and_trigger_walls_match_host_semantics(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.heading = 90
        actor.position = (350, 0)
        actor.apply_delta(100, 0)
        await tick(runtime)
        self.assertAlmostEqual(actor.position[0], 352)
        self.assertEqual(actor.touching_names, ["오른쪽_벽"])
        actor.set_physics("충돌만", True)
        actor.apply_delta(100, 0)
        await tick(runtime)
        self.assertAlmostEqual(actor.position[0], 452)
        self.assertEqual(actor.touching_names, ["오른쪽_벽"])


if __name__ == "__main__":
    unittest.main()
