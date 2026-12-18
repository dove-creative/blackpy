"""파일별 코드, 이벤트 전환, 프레임 호출과 오류 위치를 검증합니다."""

import asyncio
from contextlib import redirect_stdout
from io import StringIO
import linecache
import traceback
import unittest

from test_runtime_support import make_runtime, settle, tick


class ScriptTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, *args, **kwargs):
        runtime = make_runtime(*args, **kwargs)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def test_held_keys_arrive_once_per_tick_as_independent_lists(self):
        record = '전역.기록 = []\ndef 키_누름_중(키들):\n    전역.기록.append(키들.copy())\n'
        runtime = await self.prepare(record, background_source=(
            record.replace("기록", "배경_기록") + '    키들.clear()\n'
        ))
        await tick(runtime, events=[{"kind": "keydown", "key": "d"}, {"kind": "keydown", "key": "a"}])
        await tick(runtime)
        await tick(runtime, events=[{"kind": "keyup", "key": "a"}])
        await tick(runtime, events=[{"kind": "reset"}])

        for name in ("기록", "배경_기록"):
            self.assertEqual(vars(runtime.global_variables)[name], [["a", "d"], ["a", "d"], ["d"]])

    async def test_pressed_key_queries_return_independent_current_snapshots(self):
        runtime = await self.prepare()
        read_keys = runtime.actors[0].namespace["누른_키들_가져오기"]
        read_background_keys = runtime.background.namespace["누른_키들_가져오기"]
        self.assertEqual(read_keys(), [])
        await tick(runtime, events=[{"kind": "keydown", "key": "스페이스"}, {"kind": "keydown", "key": "a"}])
        previous = read_keys()
        self.assertEqual(previous, ["a", "스페이스"])
        read_keys().clear()
        self.assertEqual(read_background_keys(), previous)
        await tick(runtime, events=[{"kind": "keyup", "key": "a"}])
        self.assertEqual(read_keys(), ["스페이스"])
        await tick(runtime, events=[{"kind": "reset"}])
        self.assertEqual(read_keys(), [])
        self.assertEqual(previous, ["a", "스페이스"])

    async def test_duplicate_event_warns_once_and_only_last_definition_runs(self):
        output = StringIO()
        with redirect_stdout(output):
            runtime = await self.prepare(
                'def 시작했을_때():\n    자신.결과 = "처음"\n\n'
                'def 시작했을_때():\n    자신.결과 = "마지막"\n',
            )
            runtime.start()
            await settle()
            clone = runtime.actors[0].clone()
            await settle()
        self.assertEqual(output.getvalue().count("경고"), 1)
        self.assertIn("고양이.py 4번째 줄", output.getvalue())
        self.assertIn("'시작했을_때' 함수가 1번째 줄에도 있어요.", output.getvalue())
        self.assertNotIn("test-source", output.getvalue())
        self.assertEqual(runtime.object_of("고양이").결과, "마지막")
        self.assertEqual(clone.결과, "마지막")
        self.assertIsNone(runtime.error)

    async def test_duplicate_helpers_are_grouped_by_name_regardless_of_parameters(self):
        output = StringIO()
        with redirect_stdout(output):
            runtime = await self.prepare(background_source=(
                'def 계산(): return 0\n'
                'def 인사(): return "처음"\n'
                'def 계산(값): return 값\n'
                'def 계산(가, 나): return 가 + 나\n'
                'def 인사(): return "마지막"\n'
            ))
        warning = output.getvalue()
        self.assertEqual(warning.count("경고"), 2)
        self.assertIn("배경.py 4번째 줄\n'계산' 함수가 1번째 줄, 3번째 줄에도 있어요.", warning)
        self.assertIn("배경.py 5번째 줄\n'인사' 함수가 2번째 줄에도 있어요.", warning)
        self.assertEqual(await runtime.object_of("배경").계산(2, 3), 5)
        self.assertEqual(await runtime.object_of("배경").인사(), "마지막")

    async def test_same_names_in_separate_files_or_nested_scopes_do_not_warn(self):
        source = (
            '# def 시작했을_때():\n'
            '예시 = "def 인사(): pass"\n'
            'def 인사(): pass\n'
            'def 시작했을_때():\n    def 인사(): pass\n'
            'if True:\n    def 인사(): pass\n'
        )
        output = StringIO()
        with redirect_stdout(output):
            await self.prepare(source, background_source=source, other_source=source)
        self.assertEqual(output.getvalue(), "")

    async def test_duplicate_warning_does_not_hide_an_invalid_event_signature(self):
        output = StringIO()
        with redirect_stdout(output), self.assertRaises(SyntaxError) as error:
            await self.prepare('def 시작했을_때(): pass\ndef 시작했을_때(값): pass\n')
        self.assertIn("고양이.py 2번째 줄", output.getvalue())
        self.assertEqual(error.exception.lineno, 2)

    async def test_file_states_and_plain_globals_are_isolated(self):
        runtime = await self.prepare(
            '점수 = 1\ndef 시작했을_때():\n    위치_정하기((20, 30))\n    크기_정하기(크기_가져오기() + (1))\n    속도_정하기(속도_가져오기() * (2))\n',
            other_source='점수 = 9\ndef 시작했을_때():\n    위치_정하기((300, 40))\n',
        )
        runtime.start()
        await settle()
        cat, car = runtime.actors
        self.assertEqual(cat.position, (20, 30))
        self.assertEqual(cat.scale, 2)
        self.assertEqual(cat.speed, 2)
        self.assertEqual(car.position, (300, 40))
        self.assertEqual(cat.namespace["점수"], 1)
        self.assertEqual(car.namespace["점수"], 9)
        self.assertIsNot(type(cat), type(car))

    async def test_helpers_inherit_continuous_context(self):
        runtime = await self.prepare(
            'def 이동():\n    앞으로(0.5)\ndef 키_누름_중(키):\n    이동()\n',
        )
        await tick(runtime, 0.1, [{"kind": "keydown", "key": "오른쪽"}])
        self.assertAlmostEqual(runtime.actors[0].position[0], 10)
        self.assertFalse(runtime.motions)

    async def test_nested_helpers_and_builtin_calls(self):
        runtime = await self.prepare(
            '결과 = []\ndef 시작했을_때():\n'
            '    def 두배(값):\n        return 값 * 2\n'
            '    for 값 in range(3):\n        결과.append(두배(값))\n'
            '    결과.append(sum(x for x in range(3)))\n',
        )
        runtime.start()
        for _ in range(4):
            await settle()
        self.assertEqual(runtime.actors[0].namespace["결과"], [0, 2, 4, 3])
        self.assertIsNone(runtime.error)

    async def test_normal_statements_wait_for_motion(self):
        runtime = await self.prepare('def 시작했을_때():\n    앞으로(100)\n    말하기("완료")\n')
        runtime.start()
        await settle()
        await tick(runtime, 0.25)
        self.assertEqual(runtime.actors[0].speech, "")
        await tick(runtime, 0.25)
        self.assertEqual(runtime.actors[0].speech, "완료")

    async def test_actors_advance_together_before_following_statements(self):
        runtime = await self.prepare(
            'def 시작했을_때():\n    앞으로(100)\n    말하기("고양이 도착")\n',
            other_source='def 시작했을_때():\n    앞으로(100)\n    말하기("자동차 도착")\n',
        )
        runtime.start()
        await settle()
        cat, car = runtime.actors

        await tick(runtime, 0.25)
        self.assertAlmostEqual(cat.position[0], 50)
        self.assertAlmostEqual(car.position[0], 250)
        self.assertEqual((cat.speech, car.speech), ("", ""))

        await tick(runtime, 0.25)
        self.assertAlmostEqual(cat.position[0], 100)
        self.assertAlmostEqual(car.position[0], 300)
        self.assertEqual((cat.speech, car.speech), ("고양이 도착", "자동차 도착"))

    async def test_same_key_busy_is_ignored_other_key_runs(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 키_누름(키):\n    전역.기록.append(키)\n    기다리기(1)\n',
        )
        await tick(runtime, 0, [{"kind": "keydown", "key": "오른쪽"}])
        await tick(runtime, 0, [
            {"kind": "keyup", "key": "오른쪽"},
            {"kind": "keydown", "key": "오른쪽"},
            {"kind": "keydown", "key": "위"},
        ],)
        self.assertEqual(runtime.global_variables.기록, ["오른쪽", "위"])

    async def test_continuous_spawns_each_frame_and_release_does_not_cancel(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 키_누름_중(키):\n'
            '    전역.기록.append("시작")\n    기다리기(1)\n    전역.기록.append("끝")\n',
        )
        await tick(runtime, 0.1, [{"kind": "keydown", "key": "오른쪽"}])
        await tick(runtime, 0.1)
        await tick(runtime, 0.1)
        self.assertEqual(len(runtime.tasks), 3)
        await tick(runtime, 0, [{"kind": "keyup", "key": "오른쪽"}])
        await tick(runtime, 1)
        self.assertEqual(runtime.global_variables.기록, ["시작"] * 3 + ["끝"] * 3)

    async def test_delayed_continuous_movement_does_not_resume_a_released_input(self):
        runtime = await self.prepare(
            'def 키_누름_중(키):\n    기다리기(1)\n    앞으로(100)\n',
        )
        await tick(runtime, 0.1, [{"kind": "keydown", "key": "오른쪽"}])
        await tick(runtime, 0.2)
        await tick(runtime, 0, [{"kind": "keyup", "key": "오른쪽"}])
        await tick(runtime, 1)
        self.assertAlmostEqual(runtime.actors[0].position[0], 0)

    async def test_click_captures_topmost_actor_until_release(self):
        source = ('전역.기록 = []\ndef 자신_클릭():\n    전역.기록.append("시작")\n'
                  'def 자신_클릭_중():\n    전역.기록.append("중")\n'
                  'def 자신_클릭_끝():\n    전역.기록.append("끝")\n')
        runtime = await self.prepare(
            source, source.replace("기록", "배경_기록"), source.replace("기록", "자동차_기록"),
        )
        runtime.actors[1].position = (0, 0)
        await tick(runtime, 0.1, [{"kind": "pointerdown", "x": 0, "y": 0}])
        runtime.actors[1].position = (250, 0)
        await tick(runtime, 0.1, [{"kind": "pointermove", "x": -300, "y": 200}])
        await tick(runtime, 0.1, [{"kind": "pointerup"}])
        self.assertEqual(runtime.global_variables.자동차_기록, ["시작", "중", "중", "끝"])
        self.assertEqual(runtime.global_variables.배경_기록, [])
        self.assertEqual(runtime.global_variables.기록, [])
        await tick(runtime, 0.1, [{"kind": "pointerdown", "x": -300, "y": 200}])
        self.assertEqual(runtime.global_variables.배경_기록, ["시작", "중"])

    async def test_reset_emits_releases_once(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 키_누름_끝(키):\n    전역.기록.append(키)\n'
            'def 자신_클릭_끝():\n    전역.기록.append("마우스")\n',
        )
        await tick(runtime, 0, [
            {"kind": "keydown", "key": "위"},
            {"kind": "pointerdown", "x": 0, "y": 0},
        ],)
        await tick(runtime, 0, [{"kind": "reset"}, {"kind": "reset"}])
        self.assertEqual(runtime.global_variables.기록, ["마우스_왼쪽", "위", "마우스"])
        self.assertFalse(runtime.held_keys)
        self.assertIsNone(runtime.pointer_target)

    async def test_contact_enter_exit_are_names_and_hold_is_a_list(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 닿았을_때(목록):\n    전역.기록.append(("시작", 목록))\n'
            'def 닿는_중(목록):\n    전역.기록.append(("중", 목록))\n'
            'def 닿는_중_종료(목록):\n    전역.기록.append(("끝", 목록))\n',
            other_source="",
        )
        await tick(runtime)
        runtime.actors[1].position = (30, 0)
        await tick(runtime)
        await tick(runtime)
        runtime.actors[1].visible = False
        await tick(runtime)
        self.assertEqual(runtime.global_variables.기록, [
            ("시작", "자동차"), ("중", ["자동차"]),
            ("중", ["자동차"]), ("끝", "자동차"),
        ],)

    async def test_contact_end_is_not_continuous_motion(self):
        runtime = await self.prepare(
            'def 닿는_중_종료(목록):\n    앞으로(100)\n', other_source="",
        )
        runtime.actors[1].position = (0, 0)
        await tick(runtime)
        runtime.actors[1].position = (300, 0)
        await tick(runtime)
        self.assertEqual(len(runtime.motions), 1)
        self.assertEqual(runtime.actors[0].position, (0, 0))

    async def test_infinite_loop_yields_and_cancels(self):
        runtime = await self.prepare(
            '횟수 = 0\ndef 시작했을_때():\n    global 횟수\n'
            '    while True:\n        횟수 += 1\n'
            'def 키_누름(키):\n    말하기("입력")\n',
        )
        runtime.start()
        await tick(runtime, 0.1, [{"kind": "keydown", "key": "위"}])
        self.assertGreater(runtime.actors[0].namespace["횟수"], 0)
        self.assertEqual(runtime.actors[0].speech, "입력")
        await asyncio.wait_for(runtime.close(), 1)
        self.assertFalse(runtime.tasks)

    async def test_task_cap_reports_error_instead_of_dropping(self):
        runtime = await self.prepare(
            'def 키_누름_중(키):\n    기다리기(100)\n', maximum_calls=2,
        )
        await tick(runtime, 0.1, [{"kind": "keydown", "key": "위"}])
        await tick(runtime, 0.1)
        with self.assertRaisesRegex(RuntimeError, "2개"):
            await tick(runtime, 0.1)

    async def test_error_preserves_original_file_line_and_source(self):
        runtime = await self.prepare('def 시작했을_때():\n    말하기("전")\n    1 / 0\n')
        runtime.start()
        await settle()
        await tick(runtime, 1)
        self.assertIsInstance(runtime.error, ZeroDivisionError)
        frames = traceback.extract_tb(runtime.error.__traceback__)
        student = [frame for frame in frames if frame.filename.endswith("고양이.py")]
        self.assertEqual(student[-1].lineno, 3)
        self.assertIn("1 / 0", linecache.getline(student[-1].filename, 3))

    async def test_former_state_names_are_normal_parameters_and_variables(self):
        runtime = await self.prepare(
            '전역.기록 = []\ndef 위치(크기):\n    return 크기 + 1\n'
            'def 시작했을_때():\n    이름 = "일반 변수"\n    전역.기록.append((위치(2), 이름))\n',
        )
        runtime.start()
        await settle()
        self.assertIsNone(runtime.error)
        self.assertEqual(runtime.global_variables.기록, [(3, "일반 변수")])
        self.assertEqual(runtime.actors[0].name, "고양이")

    async def test_annotated_assignment_unpacking_and_global_do_not_set_actor_state(self):
        runtime = await self.prepare(
            '방향 = 5\ndef 시작했을_때():\n    위치: tuple = (10, 20)\n'
            '    크기, 속도 = (2, 3)\n    global 방향\n    방향 = 90\n',
        )
        runtime.start()
        await settle()
        self.assertIsNone(runtime.error)
        actor = runtime.actors[0]
        self.assertEqual((actor.position, actor.scale, actor.speed, actor.heading), ((0, 0), 1, 1, 0))
        self.assertEqual(runtime.actors[0].namespace["방향"], 90)

    async def test_former_reserved_bindings_follow_python_scope_rules(self):
        runtime = await self.prepare(
            '값 = lambda 위치: 위치 + 1\n전역.기록 = []\n'
            'def 시작했을_때():\n    if (속도 := 2):\n        전역.기록.append(값(속도))\n'
            '    try:\n        1 / 0\n    except Exception as 크기:\n        전역.기록.append(type(크기).__name__)\n',
        )
        runtime.start()
        await settle()
        self.assertIsNone(runtime.error)
        self.assertEqual(runtime.global_variables.기록, [3, "ZeroDivisionError"])

    async def test_background_ignores_contact_handlers(self):
        for name in ("닿았을_때", "닿는_중", "닿는_중_종료"):
            with self.subTest(name=name):
                runtime = make_runtime(background_source=(
                    f'def {name}(목록):\n    raise RuntimeError("호출 안 함")\n'
                    'def 시작했을_때():\n    말하기("계속 실행")\n'
                ),)
                self.addAsyncCleanup(runtime.close)
                await runtime.initialize()
                self.assertNotIn(name, runtime.background.handlers)
                runtime.start()
                await tick(runtime)
                self.assertIsNone(runtime.error)
                self.assertEqual(runtime.message, "계속 실행")

    async def test_background_skips_movement_but_keeps_waits_and_object_calls(self):
        runtime = make_runtime(
            actor_source='def 알리기(내용):\n    말하기(내용, 시간=None)\n',
            background_source=(
                '앞으로(100)\n오른쪽_돌기(90)\n'
                'def 시작했을_때():\n    앞으로(100)\n    말하기("기다려요")\n'
                '    기다리기(0.1)\n    크기_정하기(2)\n'
                '    객체_가져오기("고양이").알리기("끝")\n    말하기("완료")\n'
                'def 키_누름_중(키):\n    앞으로(200)\n'
                '    왼쪽_돌기(90)\n    말하기(*키)\n'
            ),
        )
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        runtime.start()
        await settle()
        self.assertEqual(runtime.message, "기다려요")
        await tick(runtime, 1)
        self.assertEqual(runtime.message, "")
        await tick(runtime, 0.1)
        self.assertEqual(runtime.message, "완료")
        self.assertEqual(runtime.actors[0].speech, "끝")
        await tick(runtime, events=[{"kind": "keydown", "key": "오른쪽"}])
        self.assertEqual(runtime.message, "오른쪽")
        self.assertEqual(runtime.actors[0].position, (0, 0))
        self.assertEqual(runtime.actors[0].heading, 0)
        self.assertIsNone(runtime.error)

    async def test_bad_signature_is_reported_before_start(self):
        runtime = make_runtime('def 키_누름():\n    pass\n')
        with self.assertRaisesRegex(SyntaxError, "입력값 1개"):
            await runtime.initialize()

    async def test_new_key_event_names_receive_press_hold_and_release(self):
        runtime = await self.prepare(
            '전역.기록 = []\n'
            'def 키_누름(키):\n    전역.기록.append("누름 " + 키)\n'
            'def 키_누름_중(키):\n    전역.기록.append("중 " + ",".join(키))\n'
            'def 키_누름_끝(키):\n    전역.기록.append("끝 " + 키)\n',
        )
        await tick(runtime, events=[{"kind": "keydown", "key": "위"}])
        await tick(runtime, events=[{"kind": "keyup", "key": "위"}])
        self.assertEqual(runtime.global_variables.기록, ["누름 위", "중 위", "끝 위"])
        self.assertIsNone(runtime.error)

    async def test_timed_initialization_commands_fail_instead_of_hanging(self):
        for source in ('값 = 기다리기(1)\n', '값 = 앞으로(100)\n',
                       'def 시작했을_때(값=기다리기(1)):\n    pass\n',):
            with self.subTest(source=source):
                runtime = make_runtime(source)
                with self.assertRaisesRegex(RuntimeError, "함수 안"):
                    await asyncio.wait_for(runtime.initialize(), 1)

    async def test_top_level_commands_and_control_flow_are_skipped(self):
        runtime = await self.prepare(
            'import math\n'
            '전역.기록 = ["변수"]\n'
            '전역.기록 += ["더하기"]\n'
            '초기_설정 = 위치_정하기((30, 40))\n'
            '말하기("함수 밖", 시간=None)\n'
            '앞으로(100)\n'
            '기다리기(1)\n'
            'print("함수 밖")\n'
            '전역.기록.append("호출")\n'
            'if True:\n    전역.기록.append("if")\n'
            'for 값 in range(2):\n    전역.기록.append("for")\n'
            'while True:\n    pass\n'
            'def 시작했을_때():\n    전역.기록.append(math.floor(1.5))\n',
            background_source='말하기("배경 밖", 시간=None)\n',
        )
        actor = runtime.actors[0]
        self.assertEqual(runtime.global_variables.기록, ["변수", "더하기"])
        self.assertEqual(actor.position, (30, 40))
        self.assertEqual((actor.speech, runtime.message), ("", ""))
        self.assertFalse(runtime.timers)
        runtime.start()
        await settle()
        self.assertEqual(runtime.global_variables.기록, ["변수", "더하기", 1])
        self.assertIsNone(runtime.error)

    async def test_top_level_class_and_async_def_are_still_rejected(self):
        for source in ('class 고양이:\n    pass\n', 'async def 시작했을_때():\n    pass\n'):
            with self.subTest(source=source):
                runtime = make_runtime(source)
                with self.assertRaises(SyntaxError):
                    await runtime.initialize()

    async def test_finite_start_finishes_and_keeps_final_scene(self):
        runtime = make_runtime('def 시작했을_때():\n    말하기("완료")\n')
        scenes = []

        class Transport:
            async def events(self):
                raise AssertionError("시작만 있는 프로젝트는 입력을 기다리지 않아요.")

            async def publish(self, scene):
                scenes.append(scene)

        await asyncio.wait_for(runtime.run(Transport()), 3)
        self.assertFalse(runtime.tasks)
        self.assertTrue(any(scene["sprites"][0]["speech"] == "완료" for scene in scenes))
        self.assertEqual(scenes[-1]["sprites"][0]["speech"], "")


if __name__ == "__main__":
    unittest.main()
