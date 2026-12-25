"""위치 입력과 즉시 배치, 한 번의 이동, 매 갱신 목표 추적을 검증합니다."""

import asyncio
import unittest

from test_runtime_support import make_runtime, settle, tick
from test_simulation_bridge import reply
from blackpy import EXECUTION


class PositionCommandsTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, source="", background_source="", other_source=None):
        runtime = make_runtime(source, background_source, other_source)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        for actor in runtime.actors:
            actor.set_physics("없음")
            actor._physics_commands.clear()
        return runtime

    async def test_position_setting_accepts_tuple_list_and_two_coordinates_immediately(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.look(180)
        appearance = actor._mirrored, actor._drawing_heading_offset
        for arguments, expected in [
            (((10, -20),), (10, -20)), (([30, 40],), (30, 40)), ((50, -60), (50, -60)),
        ]:
            with self.subTest(arguments=arguments):
                self.assertIsNone(actor.set_position(*arguments))
                self.assertEqual(actor.position, expected)
                self.assertEqual(actor.heading, 180)
                self.assertEqual((actor._mirrored, actor._drawing_heading_offset), appearance)
                self.assertEqual(actor._physics_commands[-1]["kind"], "teleport")
                self.assertEqual(runtime.motions, [])
                self.assertEqual(runtime.timers, [])

    async def test_reference_places_only_its_target_using_the_same_coordinate_validation(self):
        runtime = await self.prepare(other_source="")
        target = runtime.object_of("자동차")
        actor = runtime.actors[1]
        for arguments in [((10, 20),), ([30, 40],), (50, 60)]:
            self.assertIsNone(target.위치_정하기(*arguments))
            self.assertEqual(actor.position, tuple(arguments[0]) if len(arguments) == 1 else arguments)
            self.assertEqual(actor._physics_commands[-1]["kind"], "teleport")

        with self.assertRaises((TypeError, ValueError)):
            target.위치_정하기(1, "2")

        self.assertEqual(actor.position, (50, 60))
        self.assertEqual(runtime.actors[0].position, (0, 0))
        self.assertIsNone(runtime.object_of("배경").위치_정하기(1, 2))
        with self.assertRaises(AttributeError):
            target.위치_정하기 = 3

    async def test_reference_reads_its_own_position_after_cloning_and_reusing_the_original_name(self):
        runtime = await self.prepare()
        original = runtime.object_of("고양이")
        original.위치_정하기(20, 30)
        copy = original.복제하기()
        self.assertEqual(copy.위치_가져오기(), (20, 30))

        runtime.rename(runtime.actors[0], "첫째")
        runtime.rename(runtime.actors[1], "고양이")
        copy.위치_정하기(70, 90)
        self.assertEqual(original.위치_가져오기(), (20, 30))
        self.assertEqual(copy.위치_가져오기(), (70, 90))
        self.assertEqual(runtime.position_of("고양이"), (70, 90))

    async def test_reference_position_takes_no_target_and_requires_a_character(self):
        runtime = await self.prepare()
        target = runtime.object_of("고양이")
        with self.assertRaises(TypeError):
            target.위치_가져오기("마우스")
        with self.assertRaises(ValueError):
            runtime.object_of("배경").위치_가져오기()
        with self.assertRaises(AttributeError):
            target.위치_가져오기 = (0, 0)

    async def test_deleted_reference_cannot_access_another_actor_with_the_same_name(self):
        runtime = await self.prepare(other_source="")
        target = runtime.object_of("자동차")
        await target.삭제하기()
        runtime.rename(runtime.actors[0], "자동차")

        with self.assertRaises(ReferenceError):
            target.위치_가져오기()
        with self.assertRaises(ReferenceError):
            target.위치_정하기(20, 30)

        self.assertEqual(runtime.position_of("자동차"), (0, 0))

    async def test_invalid_coordinates_preserve_position_and_pending_commands(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.set_position(12, 34)
        baseline = actor._physics_commands[:]
        invalid = [(), (1,), ([1],), ((1, 2, 3),), (1, 2, 3), ("12",),
                   ((True, 0),), ((0, "2"),), ((float("nan"), 0),),
                   ((0, float("inf")),), ((100001, 0),), ((0, -100001),)]
        for arguments in invalid:
            with self.subTest(arguments=arguments):
                with self.assertRaises((TypeError, ValueError)):
                    actor.set_position(*arguments)
                with self.assertRaises((TypeError, ValueError)):
                    await actor.move_to(*arguments)
                self.assertEqual(actor.position, (12, 34))
                self.assertEqual(actor._physics_commands, baseline)
                self.assertEqual(runtime.motions, [])

    async def test_legacy_goto_and_position_assignment_share_the_same_validation(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.goto(9, -7)
        self.assertEqual(actor.position, (9, -7))
        for value in [(False, 2), (2, float("nan")), [2, 100001], [2]]:
            with self.subTest(value=value):
                with self.assertRaises((TypeError, ValueError)) as legacy:
                    actor.position = value
                with self.assertRaises(type(legacy.exception)) as setting:
                    actor.set_position(value)
                with self.assertRaises(type(legacy.exception)) as moving:
                    await actor.move_to(value)
                self.assertEqual(str(setting.exception), str(legacy.exception))
                self.assertEqual(str(moving.exception), str(legacy.exception))

    async def test_student_commands_accept_both_forms_and_resume_after_diagonal_motion(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 시작했을_때():\n    위치_정하기([10, 20])\n'
            '    위치로_가기(70, 100)\n    전역.기록.append(위치_가져오기())\n',
        )
        runtime.start()
        await settle()
        self.assertEqual(runtime.actors[0].position, (10, 20))
        await tick(runtime, 0.25)
        self.assertEqual(runtime.actors[0].position, (40, 60))
        self.assertEqual(runtime.global_variables.기록, [])
        await tick(runtime, 0.25)
        self.assertEqual(runtime.global_variables.기록, [(70, 100)])

    async def test_move_captures_start_speed_and_keeps_the_facing_pose(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.speed = 2
        actor.look(210)
        appearance = actor._mirrored, actor._drawing_heading_offset
        movement = asyncio.create_task(actor.move_to([120, 160]))
        await settle()
        actor.speed = 10
        await tick(runtime, 0.25)
        self.assertEqual(actor.position, (60, 80))
        self.assertFalse(movement.done())
        await tick(runtime, 0.25)
        await movement
        self.assertEqual(actor.position, (120, 160))
        self.assertEqual(actor.heading, 210)
        self.assertEqual((actor._mirrored, actor._drawing_heading_offset), appearance)

    async def test_zero_distance_finishes_without_a_frame_or_timer(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.set_position(-12, 37)
        await actor.move_to((-12, 37))
        self.assertEqual(actor.position, (-12, 37))
        self.assertEqual(runtime.motions, [])
        self.assertEqual(runtime.timers, [])
        self.assertEqual(runtime.elapsed, 0)

    async def test_remote_zero_distance_does_not_register_or_wait_for_a_motion(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.set_position(12, -37)
        actor._physics_commands.clear()
        runtime.remote_exchange = object()
        sequence = runtime.motion_sequence
        await actor.move_to((12, -37))
        self.assertEqual(actor.position, (12, -37))
        self.assertEqual(runtime.motion_sequence, sequence)
        self.assertEqual(runtime.remote_motions, {})
        self.assertEqual(actor._physics_commands, [])

    async def test_zero_duration_at_extreme_speed_still_moves_a_nonzero_distance(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.speed = 1e308
        await actor.move_to((60, 80))
        self.assertEqual(actor.position, (60, 80))
        self.assertEqual(runtime.motions, [])

    async def test_held_motion_steps_only_as_far_as_the_target(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        context = EXECUTION.set((True, 0.1))
        try:
            await actor.move_to((100, 0))
            self.assertEqual(actor.position, (20, 0))
            await actor.move_to(21, 0, 기다리기=False)
            self.assertEqual(actor.position, (21, 0))
        finally:
            EXECUTION.reset(context)
        self.assertEqual(runtime.motions, [])
        self.assertEqual(runtime.update_rates, {})

    async def test_update_tracks_the_latest_position_without_stacking_or_turning(self):
        runtime = await self.prepare(
            '차 = 객체_가져오기("자동차")\n전역.횟수 = 0\n'
            'def 업데이트될_때():\n    위치로_가기(차.위치_가져오기())\n    전역.횟수 += 1\n',
            other_source="",
        )
        actor, car = runtime.actors
        actor.speed = 0.5
        actor.look(120)
        runtime.start()
        await settle()
        await tick(runtime, 0)
        self.assertEqual(runtime.global_variables.횟수, 1)
        car.set_position(10, 5)
        await tick(runtime, 0.1)
        self.assertEqual(actor.position, (10, 0))
        await tick(runtime, 0.1)
        await tick(runtime, 0.1)
        self.assertEqual(actor.position, (10, 5))
        self.assertEqual(actor.heading, 120)
        self.assertEqual(runtime.global_variables.횟수, 4)
        self.assertEqual(runtime.motions, [])

    async def test_update_without_a_target_clears_the_previous_trip(self):
        runtime = await self.prepare(
            '전역.추적 = True\ndef 업데이트될_때():\n'
            '    if 전역.추적:\n        위치로_가기(100, 0)\n',
        )
        runtime.start()
        await settle()
        await tick(runtime, 0)
        runtime.global_variables.추적 = False
        await tick(runtime, 0.1)
        await tick(runtime, 1)
        self.assertEqual(runtime.actors[0].position, (20, 0))

    async def test_switching_to_wait_clears_tracking_and_runs_two_legs_in_order(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 업데이트될_때():\n'
            '    if not 전역.기록:\n        위치로_가기(100, 0)\n'
            '        전역.기록.append("추적")\n        return\n'
            '    위치로_가기(20, 50, 기다리기=True)\n    전역.기록.append(위치_가져오기())\n'
            '    위치로_가기((20, -50), 기다리기=True)\n    전역.기록.append(위치_가져오기())\n',
        )
        runtime.start()
        await settle()
        await tick(runtime, 0)
        await tick(runtime, 0.1)
        await tick(runtime, 0.25)
        await tick(runtime, 0.5)
        self.assertEqual(runtime.global_variables.기록, ["추적", (20, 50), (20, -50)])

    async def test_nonblocking_start_keeps_the_stage_alive_until_the_trip_finishes(self):
        runtime = await self.prepare(
            'def 시작했을_때():\n    위치로_가기(100, 0, 기다리기=False)\n'
            '    전역.바로 = 위치_가져오기()\n',
        )
        runtime.start()
        await settle()
        self.assertEqual(runtime.global_variables.바로, (0, 0))
        self.assertFalse(runtime.finish_if_idle())
        await tick(runtime, 0.25)
        self.assertEqual(runtime.actors[0].position, (50, 0))
        await tick(runtime, 0.25)
        self.assertEqual(runtime.actors[0].position, (100, 0))
        self.assertTrue(runtime.finish_if_idle())

    async def test_delete_before_exchange_cancels_the_nonblocking_trip(self):
        runtime = await self.prepare()
        runtime.remote_exchange = object()
        runtime.start()
        actor = runtime.actors[0]
        await actor.move_to(100, 0, 기다리기=False)
        self.assertFalse(runtime.finish_if_idle())
        await actor.delete()
        await settle()
        self.assertEqual(runtime.remote_motions, {})
        self.assertFalse(runtime.tasks)
        self.assertFalse(runtime.actors)

    async def test_wait_requires_a_boolean_keyword(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        for invalid in (0, 1, None, "False"):
            with self.assertRaisesRegex(TypeError, "기다리기"):
                await actor.move_to(1, 2, 기다리기=invalid)
        with self.assertRaises(TypeError):
            await actor.move_to(1, 2, False)
        self.assertEqual(runtime.motions, [])

    async def test_explicit_wait_in_update_allows_other_events_to_continue(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 업데이트될_때():\n    전역.기록.append("출발")\n'
            '    위치로_가기((100, 0), 기다리기=True)\n    전역.기록.append("도착")\n'
            'def 키_누름(키):\n    전역.기록.append(키)\n',
        )
        runtime.start()
        await settle()
        await tick(runtime, 0.01)
        for _ in range(4):
            await tick(runtime, 0.1)
        self.assertEqual(runtime.global_variables.기록, ["출발"])
        await tick(runtime, 0, [{"kind": "keydown", "key": "a"}])
        self.assertEqual(runtime.global_variables.기록, ["출발", "a"])
        self.assertEqual(len(runtime.motions), 1)
        await tick(runtime, 0.1)
        self.assertEqual(runtime.actors[0].position, (100, 0))
        self.assertIn("도착", runtime.global_variables.기록)

    async def test_stop_cancels_the_waiting_call_and_its_remaining_motion(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 시작했을_때():\n    위치로_가기((300, 0))\n'
            '    전역.기록.append("도착")\ndef 키_누름(키):\n    멈추기()\n'
            'def 멈췄을_때():\n    전역.기록.append("멈춤")\n',
        )
        runtime.start()
        await settle()
        await tick(runtime, 0.1)
        await tick(runtime, 0, [{"kind": "keydown", "key": "a"}])
        stopped_position = runtime.actors[0].position
        await tick(runtime, 2)
        self.assertEqual(runtime.actors[0].position, stopped_position)
        self.assertEqual(runtime.global_variables.기록, ["멈춤"])
        self.assertEqual(runtime.motions, [])

    async def test_deactivation_cancels_motion_and_reactivation_does_not_resume_it(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 시작했을_때():\n    위치로_가기(300, 0)\n'
            '    전역.기록.append("도착")\n',
        )
        runtime.start()
        await settle()
        await tick(runtime, 0.1)
        actor = runtime.actors[0]
        await actor.set_active(False)
        await settle()
        paused_position = actor.position
        await actor.set_active(True)
        await tick(runtime, 2)
        self.assertEqual(actor.position, paused_position)
        self.assertEqual(runtime.global_variables.기록, [])
        self.assertEqual(runtime.motions, [])

    async def test_background_and_stopped_actor_ignore_commands_before_argument_validation(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.stopped = True
        for obj in (runtime.background, actor):
            obj.set_position("wrong")
            obj.set_position()
            await obj.move_to(False, "wrong")
            await obj.move_to()
        self.assertEqual(actor.position, (0, 0))
        self.assertEqual(runtime.motions, [])

    async def test_remote_move_is_submitted_once_and_uses_resolved_completion_position(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 시작했을_때():\n    위치_정하기((10, 20))\n'
            '    위치로_가기((70, 100))\n    전역.기록.append(위치_가져오기())\n',
        )
        requests = []

        async def exchange(scene, actors, commands, ready, completed, contact_ack):
            requests.append(commands)
            result = reply(runtime)
            if len(requests) == 2:
                result["actors"][0].update(x=30, y=40)
                result["completed"] = ["1"]
            return result

        runtime.remote_exchange = exchange
        runtime.start()
        await settle()
        await runtime.synchronize_remote(True)
        self.assertEqual(runtime.global_variables.기록, [])
        await runtime.synchronize_remote(True)
        await settle()
        self.assertEqual(runtime.global_variables.기록, [(30, 40)])
        motions = [command for commands in requests for command in commands
                   if command["kind"] == "motion"]
        self.assertEqual(len(motions), 1)
        self.assertEqual((motions[0]["x"], motions[0]["y"], motions[0]["rotation"],
                          motions[0]["duration"]), (60, 80, 0, 0.5))


if __name__ == "__main__":
    unittest.main()
