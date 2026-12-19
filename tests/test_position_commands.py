"""위치 입력 두 형식과 즉시 배치·유한 이동의 실행 경계를 검증합니다."""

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

    async def test_continuous_context_still_uses_one_finite_motion(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        context = EXECUTION.set((True, 0.1))
        try:
            movement = asyncio.create_task(actor.move_to((100, 0)))
        finally:
            EXECUTION.reset(context)
        await settle()
        self.assertEqual(len(runtime.motions), 1)
        self.assertEqual(runtime.update_rates, {})
        await tick(runtime, 0.25)
        self.assertEqual(actor.position, (50, 0))
        self.assertFalse(movement.done())
        await tick(runtime, 0.25)
        await movement
        self.assertEqual(actor.position, (100, 0))

    async def test_update_waits_for_destination_and_other_events_can_continue(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 업데이트될_때():\n    전역.기록.append("출발")\n'
            '    위치로_가기((100, 0))\n    전역.기록.append("도착")\n'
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
