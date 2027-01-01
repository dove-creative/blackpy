"""무대 축 반사와 그림·방향·진행 중 이동의 분리를 검증합니다."""

import math
import unittest

from test_runtime_support import make_runtime, settle, tick


class FlipTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, source="", **kwargs):
        runtime = make_runtime(source, **kwargs)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def test_look_sets_an_upright_pose_for_angles_and_targets(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.goto(20, 30)

        for arguments, heading, mirrored in (
            ((180,), 180, True), ((180,), 180, True), ((135,), 135, True),
            ((20, 60), 90, True), ((0,), 0, False), ((20, 0), 270, False),
            ((10, 20), 225, True), ((-45,), 315, False),
            (((10, 40),), 135, True), (([20, 0],), 270, True), (((30, 40),), 45, False),
        ):
            with self.subTest(arguments=arguments):
                actor.look(*arguments)
                self.assertAlmostEqual(actor.heading, heading)
                self.assertIs(actor.snapshot()["flipVertical"], mirrored)

    async def test_look_reads_a_position_query_and_rejects_malformed_positions(self):
        runtime = await self.prepare(
            '차 = 객체_가져오기("자동차")\ndef 시작했을_때():\n    바라보기(차.위치_가져오기())\n',
            other_source="",
        )
        actor, car = runtime.actors
        car.set_position(-50, 0)
        runtime.start()
        await settle()
        self.assertEqual(actor.heading, 180)
        self.assertTrue(actor.snapshot()["flipVertical"])

        for arguments in (
            ((),), ((1,),), ((1, 2, 3),), ((True, 0),), ((0, "2"),), ((float("nan"), 0),),
            ((100001, 0),), ("12",), ((1, 2), 3), (1, (2, 3)), (1, 2, 3), (),
        ):
            with self.subTest(arguments=arguments):
                with self.assertRaises((TypeError, ValueError)):
                    actor.look(*arguments)
                self.assertEqual(actor.heading, 180)
                self.assertTrue(actor.snapshot()["flipVertical"])

    async def test_look_at_its_own_position_keeps_the_heading_and_pose(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.goto(-12.3, 7.7)
        actor.look(180)
        actor.flip("가로", 옵션="모양만")
        pose = actor.snapshot()
        for arguments in ((-12.3, 7.7), ((-12.3, 7.7),), ((-12.3, 7.7 + 1e-15),), (-12.3005, 7.7)):
            with self.subTest(arguments=arguments):
                actor.look(*arguments)
                self.assertEqual(actor.snapshot(), pose)

        actor.look(-12.3, 7.71)
        self.assertAlmostEqual(actor.heading, 90)

    async def test_configured_heading_starts_in_an_upright_pose(self):
        for heading, mirrored in (
            (0, False), (90, False), (135, True), (180, True), (-180, True), (270, False), (540, True),
        ):
            with self.subTest(heading=heading):
                runtime = await self.prepare(settings={"heading": heading})
                pose = runtime.actors[0].snapshot()
                self.assertAlmostEqual(pose["heading"], heading % 360)
                self.assertIs(pose["flipVertical"], mirrored)

    async def test_turn_after_look_rotates_the_whole_pose(self):
        runtime = await self.prepare('def 시작했을_때():\n    바라보기(180)\n    오른쪽_돌기(180)\n')
        runtime.start()
        await settle()
        await tick(runtime, 1)
        actor = runtime.actors[0]
        self.assertAlmostEqual(actor.heading, 0)
        self.assertTrue(actor.snapshot()["flipVertical"])

    async def test_axes_reflect_heading_and_twice_restore_original(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.look(30)
        original = actor.snapshot()
        self.assertIs(original["flipHorizontal"], False)
        self.assertIs(original["flipVertical"], False)
        actor.flip("가로")
        self.assertAlmostEqual(actor.heading, 150)
        self.assertIs(actor.snapshot()["flipVertical"], True)
        actor.flip("가로")
        self.assertEqual(actor.snapshot(), original)
        actor.flip("세로")
        self.assertAlmostEqual(actor.heading, 330)
        self.assertIs(actor.snapshot()["flipVertical"], True)
        actor.flip("세로")
        self.assertEqual(actor.snapshot(), original)

    async def test_both_axes_make_a_half_turn_without_mirroring(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.look(30)
        actor.flip("가로")
        actor.flip("세로")
        self.assertAlmostEqual(actor.heading, 210)
        self.assertIs(actor.snapshot()["flipVertical"], False)
        self.assertIs(actor.snapshot()["flipHorizontal"], False)

    async def test_vertical_heading_keeps_direction_on_horizontal_flip(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.look(90)
        actor.flip("가로")
        self.assertAlmostEqual(actor.heading, 90)
        actor.flip("세로")
        self.assertAlmostEqual(actor.heading, 270)

    async def test_invalid_axes_leave_state_unchanged(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.flip("가로")
        original = actor.snapshot()
        for value in (None, 1, True, [], {}):
            with self.subTest(value=value):
                with self.assertRaisesRegex(TypeError, "가로.*세로"):
                    actor.flip(value)
        for value in ("", "좌우", "horizontal", "가로 "):
            with self.subTest(value=value):
                with self.assertRaisesRegex(ValueError, "가로.*세로"):
                    actor.flip(value)
        self.assertEqual(actor.snapshot(), original)

    async def test_flip_keeps_position_physics_mode_and_text(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.goto(20, 30)
        actor.say("고양이", 시간=None)
        before = actor.snapshot()
        physics = actor.physics_snapshot()
        actor.flip("가로")
        after = actor.snapshot()
        for name in before.keys() - {"flipVertical", "heading"}:
            self.assertEqual(after[name], before[name], name)
        moved = actor.physics_snapshot()
        for name in physics.keys() - {"heading"}:
            self.assertEqual(moved[name], physics[name], name)
        self.assertEqual(moved["heading"], 180)

    async def test_remote_flip_sends_one_reflection_command(self):
        runtime = await self.prepare()
        runtime.remote_exchange = object()
        actor = runtime.actors[0]
        actor._physics_commands = []
        actor.flip("가로")
        self.assertEqual([(command["kind"], command["x"]) for command in actor._physics_commands],
                         [("flip", 1)],)
        self.assertEqual(actor._physics_commands[0]["mode"], "가로")

    async def test_student_commands_flip_then_move_forward_to_return(self):
        runtime = await self.prepare(
            'def 시작했을_때():\n'
            '    앞으로(100)\n'
            '    뒤집기("가로")\n'
            '    앞으로(100)\n'
            '    말하기("집에 왔어요!", 시간=None)\n',
        )
        runtime.start()
        await settle()
        await tick(runtime, 0.5)
        actor = runtime.actors[0]
        self.assertIs(actor.snapshot()["flipVertical"], True)
        self.assertEqual(actor.heading, 180)
        await tick(runtime, 0.5)
        self.assertAlmostEqual(actor.position[0], 0)
        self.assertEqual(actor.speech, "집에 왔어요!")

    async def test_held_flip_turns_the_registered_movement(self):
        runtime = await self.prepare(
            'def 키_누름_중(키):\n    뒤집기("가로")\n    앞으로()\n',
        )
        await tick(runtime, 0.25, [{"kind": "keydown", "key": "스페이스"}])
        actor = runtime.actors[0]
        self.assertEqual(actor.heading, 180)
        self.assertAlmostEqual(actor.position[0], -50)

    async def test_background_ignores_invalid_axis_and_new_run_resets_flips(self):
        first = await self.prepare(
            'def 시작했을_때():\n    뒤집기("가로")\n',
            background_source='def 시작했을_때():\n    뒤집기(None)\n    말하기("계속해요", 시간=None)\n',
        )
        first.start()
        await settle()
        self.assertEqual(first.message, "계속해요")
        self.assertFalse(first.background._mirrored)
        self.assertTrue(first.actors[0].snapshot()["flipVertical"])
        self.assertEqual(first.actors[0].heading, 180)
        await first.close()
        second = await self.prepare()
        self.assertFalse(second.actors[0].snapshot()["flipVertical"])
        self.assertEqual(second.actors[0].heading, 0)

    async def test_appearance_only_reflects_world_drawing_without_changing_heading(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.look(35)
        actor.position = (10, 20)

        def direction(sprite, x, y):
            if sprite["flipVertical"]:
                y = -y
            angle = math.radians(sprite["heading"] + sprite["drawingHeadingOffset"])
            return x * math.cos(angle) - y * math.sin(angle), x * math.sin(angle) + y * math.cos(angle)

        original = actor.snapshot()
        actor.flip("가로", 옵션="모양만")
        mirrored = actor.snapshot()
        self.assertEqual(actor.heading, 35)
        self.assertEqual(actor.position, (10, 20))
        for point in ((1, 0), (0, 1), (-2, 3)):
            before, after = direction(original, *point), direction(mirrored, *point)
            self.assertAlmostEqual(after[0], -before[0])
            self.assertAlmostEqual(after[1], before[1])
        actor.flip("가로", "모양만")
        self.assertEqual(actor.snapshot(), original)
        actor.flip("세로", "모양만")
        for point in ((1, 0), (0, 1)):
            before, after = direction(original, *point), direction(actor.snapshot(), *point)
            self.assertAlmostEqual(after[0], before[0])
            self.assertAlmostEqual(after[1], -before[1])

    async def test_appearance_only_preserves_pending_finite_motion(self):
        runtime = await self.prepare('def 시작했을_때():\n    앞으로(100)\n')
        runtime.start()
        await settle()
        await tick(runtime, 0.25)
        actor = runtime.actors[0]
        actor.flip("가로", "모양만")
        await tick(runtime, 0.25)
        self.assertEqual(actor.position, (100, 0))
        self.assertEqual(actor.heading, 0)
        self.assertEqual(actor.snapshot()["drawingHeadingOffset"], 180)

    async def test_physical_flip_reflects_remaining_motion_and_turn(self):
        runtime = await self.prepare(
            'def 시작했을_때():\n    앞으로(100)\n'
            'def 키_누름(키):\n    왼쪽_돌기(90)\n',
        )
        runtime.start()
        await tick(runtime, 0, [{"kind": "keydown", "key": "a"}])
        await tick(runtime, 0.25)
        actor = runtime.actors[0]
        self.assertEqual(actor.position, (50, 0))
        self.assertEqual(actor.heading, 45)
        actor.flip("가로")
        await tick(runtime, 0.25)
        self.assertAlmostEqual(actor.position[0], 0)
        self.assertAlmostEqual(actor.heading, 90)

    async def test_physical_flip_updates_a_waiting_continuous_context_before_resuming(self):
        runtime = await self.prepare(
            'def 키_누름_중(키):\n    바라보기(30)\n    앞으로(1)\n'
            '    기다리기(1)\n    앞으로(1)\n',
        )
        runtime.remote_exchange = object()
        runtime.held_keys = {"a"}
        runtime.keyboard_generation = 1
        actor = runtime.actors[0]
        runtime.dispatch(actor, "키_누름_중", (["a"],), 0.1)
        await settle()
        before_x = runtime.active_movements[0]["x"]
        actor.flip("가로")
        self.assertAlmostEqual(runtime.active_movements[0]["x"], -before_x)
        for _, future in list(runtime.timers):
            future.set_result(None)
        await settle()
        rates = [command for command in actor._physics_commands if command["kind"] == "rate"]
        self.assertAlmostEqual(rates[-1]["x"], -2 * before_x)
        self.assertAlmostEqual(rates[-1]["y"], 200)
        self.assertFalse(runtime.active_movements)

    async def test_invalid_options_are_atomic_and_shape_only_queues_no_heading_change(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        original = actor.snapshot()
        for value in (None, True, 1, "", "모양", "물리 "):
            with self.assertRaises((TypeError, ValueError)):
                actor.flip("가로", value)
        self.assertEqual(actor.snapshot(), original)
        actor._physics_commands.clear()
        actor.flip("가로", "모양만")
        self.assertEqual([(command["kind"], command["x"]) for command in actor._physics_commands],
                         [("flip", 0)])

    async def test_clone_and_stamp_preserve_appearance_offset(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        actor.look(30)
        actor.flip("가로", "모양만")
        clone = actor.clone()._object
        actor.stamp()
        self.assertEqual(clone.snapshot()["drawingHeadingOffset"], 120)
        self.assertEqual(runtime.stamps[0]["drawingHeadingOffset"], 120)
        self.assertEqual((actor.heading, clone.heading), (30, 30))
