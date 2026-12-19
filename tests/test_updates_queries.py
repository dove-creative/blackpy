"""업데이트의 단일 실행과 접촉 조회의 순서·수명을 검증합니다."""

import asyncio
import unittest

from test_runtime_support import make_runtime, settle, tick
from test_simulation_bridge import reply


class UpdatesAndQueriesTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, source="", background_source="", other_source=None):
        runtime = make_runtime(source, background_source, other_source)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        runtime.start()
        await settle()
        return runtime

    async def test_update_signature_is_validated(self):
        runtime = make_runtime('def 업데이트될_때(값):\n    pass\n')
        self.addAsyncCleanup(runtime.close)
        with self.assertRaisesRegex(SyntaxError, "입력값 0개"):
            await runtime.initialize()

    async def test_fresh_ticks_skip_busy_updates_without_blocking_keys(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 업데이트될_때():\n    전역.기록.append("업데이트")\n'
            '    기다리기(10)\n    전역.기록.append("완료")\n'
            'def 키_누름(키):\n    전역.기록.append(키)\n',
        )
        runtime.remote_exchange = object()
        for sequence in (10, 10, 20, 30):
            runtime.accept_remote(reply(runtime, tick=sequence), 0.1, True)
            await settle()
        runtime.accept([{"kind": "keydown", "key": "a"}])
        await settle()
        self.assertEqual(runtime.global_variables.기록, ["업데이트", "a"])
        self.assertEqual(len(runtime.timers), 1)
        runtime.timers[0][1].set_result(None)
        await settle()
        runtime.accept_remote(reply(runtime, tick=30), 0.1, True)
        await settle()
        self.assertEqual(runtime.global_variables.기록, ["업데이트", "a", "완료"])
        runtime.accept_remote(reply(runtime, tick=80), 0.1, True)
        await settle()
        self.assertEqual(runtime.global_variables.기록.count("업데이트"), 2)

    async def test_update_rates_survive_wait_and_release_when_next_condition_is_false(self):
        runtime = await self.prepare(
            '전역.움직임 = True\ndef 업데이트될_때():\n    if 전역.움직임:\n'
            '        앞으로(1)\n        기다리기(10)\n',
        )
        runtime.remote_exchange = object()
        actor = runtime.actors[0]
        actor._physics_commands.clear()
        runtime.accept_remote(reply(runtime), 0.1, True)
        await settle()
        rates = actor._physics_commands[:]
        self.assertEqual([(rate["source"], rate["forward"]) for rate in rates], [("update", 200)])
        generation = rates[0]["generation"]
        actor._physics_commands.clear()
        runtime.accept_remote(reply(runtime, tick=2), 0.5, True)
        await settle()
        self.assertEqual(actor._physics_commands, [])
        runtime.timers[0][1].set_result(None)
        await settle()
        self.assertEqual(actor._physics_commands, [])
        runtime.global_variables.움직임 = False
        runtime.accept_remote(reply(runtime, tick=3), 0.1, True)
        await settle()
        self.assertEqual(len(actor._physics_commands), 1)
        self.assertEqual(actor._physics_commands[0]["forward"], 0)
        self.assertGreater(actor._physics_commands[0]["generation"], generation)

    async def test_local_update_rate_runs_during_busy_callback(self):
        runtime = await self.prepare('def 업데이트될_때():\n    앞으로(0.5)\n    기다리기(10)\n')
        await tick(runtime, 0.1)
        for _ in range(3):
            await tick(runtime, 0.1)
        self.assertAlmostEqual(runtime.actors[0].position[0], 30)
        self.assertEqual(len(runtime.timers), 1)
        await runtime.close()
        self.assertFalse(runtime.update_rates)

    async def test_update_keeps_previous_rate_while_waiting_before_next_movement(self):
        runtime = await self.prepare(
            '전역.조회 = False\ndef 업데이트될_때():\n    if 전역.조회:\n'
            '        닿은_색들_가져오기()\n    앞으로(1)\n',
        )
        runtime.remote_exchange = object()
        actor = runtime.actors[0]
        actor._physics_commands.clear()
        runtime.accept_remote(reply(runtime), 0.1, True)
        await settle()
        self.assertEqual(actor._physics_commands[-1]["forward"], 200)
        runtime.global_variables.조회 = True
        actor._physics_commands.clear()
        runtime.accept_remote(reply(runtime, tick=2), 0.1, True)
        await settle()
        self.assertEqual(actor._physics_commands, [])
        self.assertEqual(len(runtime.pending_queries), 1)
        runtime.accept_remote(reply(runtime, tick=9), 0.1, True)
        await settle()
        self.assertEqual(len(runtime.pending_queries), 1)
        query = next(iter(runtime.pending_queries.values()))
        query["future"].set_result(["#FFFFFF"])
        await settle()
        self.assertEqual([command["forward"] for command in actor._physics_commands], [200])

    async def test_updates_include_hidden_actors_and_background_and_stop_on_lifecycle(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 업데이트될_때():\n    전역.기록.append(태그_가져오기())\n',
            '전역.배경_횟수 = []\ndef 업데이트될_때():\n    전역.배경_횟수.append(1)\n',
        )
        actor = runtime.actors[0]
        actor.set_tag("원형")
        actor.visible = False
        await tick(runtime)
        self.assertEqual(runtime.global_variables.기록, ["원형"])
        runtime.clone(actor).태그_정하기("사본")
        clone = runtime.actors[-1]
        await tick(runtime)
        self.assertEqual(runtime.global_variables.기록[-1], "사본")
        await actor.set_active(False)
        await tick(runtime)
        self.assertEqual(runtime.global_variables.기록.count("원형"), 2)
        previous_generation = runtime.update_generations[actor.id]
        await actor.set_active(True)
        await tick(runtime)
        self.assertGreater(runtime.update_generations[actor.id], previous_generation)
        runtime.request_stop()
        await tick(runtime)
        self.assertEqual(runtime.global_variables.기록.count("원형"), 3)
        await clone.delete()
        previous = len(runtime.global_variables.기록)
        await tick(runtime)
        self.assertEqual(len(runtime.global_variables.기록), previous)
        self.assertTrue(runtime.global_variables.배경_횟수)

    async def test_input_is_rejected_in_update(self):
        runtime = await self.prepare('def 업데이트될_때():\n    input("이름")\n')
        await tick(runtime)
        self.assertIsInstance(runtime.error, RuntimeError)
        self.assertIn("업데이트", str(runtime.error))

    async def test_queries_share_exchange_with_pending_motion_and_hide_await(self):
        runtime = make_runtime(
            '전역.기록 = []\ndef 시작했을_때():\n    위치_정하기(12, 34)\n'
            '    대상들 = 닿은_객체들_가져오기()\n'
            '    if "#00FF00" in 닿은_색들_가져오기():\n'
            '        전역.기록.append((위치_가져오기(), 대상들))\n',
        )
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        packets = []

        async def exchange(scene, actors, commands, ready, completed, contact_ack, queries=None):
            packets.append((commands, queries))
            response = reply(runtime)
            response["actors"][0].update(x=12, y=34)
            response["queries"] = [
                {"id": query["id"], "values": ["별", "왼쪽_벽"] if query["kind"] == "objects"
                 else ["#00FF00", "#FFFFFF"], "error": None}
                for query in queries or []
            ]
            return response

        runtime.remote_exchange = exchange
        runtime.start()
        await settle()
        await runtime.synchronize_remote(True)
        await settle()
        await runtime.synchronize_remote(True)
        await settle()
        self.assertEqual(runtime.global_variables.기록, [((12, 34), ["별", "왼쪽_벽"])])
        self.assertTrue(any(command["kind"] == "teleport" for command in packets[0][0]))
        self.assertEqual(packets[0][1][0], {"id": "q1", "actorId": "actor-1", "kind": "objects"})
        self.assertFalse(runtime.pending_queries)
        self.assertIsNone(runtime.error)

    async def test_query_batches_and_full_results_are_not_truncated_or_resent(self):
        runtime = await self.prepare()
        sizes = []
        colors = [f"#{value:06X}" for value in range(1024)]

        async def exchange(scene, actors, commands, ready, completed, contact_ack, queries=None):
            sizes.append(len(queries or []))
            return reply(runtime, queries=[{"id": query["id"], "values": colors, "error": None}
                                           for query in queries or []])

        runtime.remote_exchange = exchange
        tasks = [asyncio.create_task(runtime.actors[0].get_touching_colors()) for _ in range(65)]
        await settle()
        for _ in range(3):
            await runtime.synchronize_remote(True)
            await settle()
        results = await asyncio.gather(*tasks)
        self.assertEqual(sizes, [32, 32, 1])
        self.assertTrue(all(result == colors for result in results))
        results[0].clear()
        self.assertEqual(len(results[1]), 1024)
        await runtime.synchronize_remote(True)
        self.assertEqual(sizes[-1], 0)

    async def test_inflight_reply_cannot_revive_a_deactivated_query(self):
        runtime = await self.prepare()
        entered, release = asyncio.Event(), asyncio.Event()

        async def exchange(scene, actors, commands, ready, completed, contact_ack, queries=None):
            entered.set()
            await release.wait()
            return reply(runtime, queries=[{"id": query["id"], "values": ["#00FF00"], "error": None}
                                           for query in queries or []])

        runtime.remote_exchange = exchange
        actor = runtime.actors[0]
        query = asyncio.create_task(actor.get_touching_colors())
        await settle()
        syncing = asyncio.create_task(runtime.synchronize_remote(True))
        await entered.wait()
        await actor.set_active(False)
        await actor.set_active(True)
        release.set()
        await syncing
        with self.assertRaises(asyncio.CancelledError):
            await query
        self.assertFalse(runtime.pending_queries)

    async def test_query_errors_are_not_reported_as_no_contact(self):
        runtime = await self.prepare()

        async def exchange(*args):
            return reply(runtime, queries=[{"id": args[-1][0]["id"], "values": [], "error": "그림 오류"}])

        runtime.remote_exchange = exchange
        query = asyncio.create_task(runtime.actors[0].get_touching_colors())
        await settle()
        await runtime.synchronize_remote(True)
        with self.assertRaisesRegex(RuntimeError, "그림 오류"):
            await query

    async def test_local_queries_preserve_old_property_and_require_a_color_provider(self):
        runtime = await self.prepare(other_source="")
        actor, other = runtime.actors
        runtime.contacts[actor.id] = {other.id, "left-wall"}
        result = await actor.get_touching_objects()
        self.assertEqual(result, ["자동차", "왼쪽_벽"])
        result.clear()
        self.assertEqual(actor.touching_names, ["자동차", "왼쪽_벽"])
        with self.assertRaisesRegex(RuntimeError, "실행부와 연결"):
            await actor.get_touching_colors()
        self.assertEqual(await runtime.background.get_touching_objects(), [])
        self.assertEqual(await runtime.background.get_touching_colors(), [])
        actor.visible = False
        self.assertEqual(await actor.get_touching_objects(), [])
        self.assertEqual(await actor.get_touching_colors(), [])


if __name__ == "__main__":
    unittest.main()
