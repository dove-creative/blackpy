"""말하기의 표시 시간, 이벤트 진행과 겹친 메시지의 수명을 검증합니다."""

import asyncio
import inspect
import math
import unittest

from test_runtime_support import make_runtime, settle, tick


class SpeechTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, source="", background=False, other_source=None):
        runtime = make_runtime(
            actor_source="" if background else source,
            background_source=source if background else "",
            other_source=other_source,
        )
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        target = runtime.background if background else runtime.actors[0]
        return runtime, target

    def displayed(self, runtime, target):
        return runtime.message if target.is_background else target.speech

    async def test_default_speech_waits_one_second_then_clears(self):
        source = (
            "기록 = []\n"
            "def 시작했을_때():\n"
            '    말하기("안녕")\n'
            '    기록.append("끝")\n'
        )

        for background in (False, True):
            with self.subTest(background=background):
                runtime, target = await self.prepare(source, background)
                runtime.start()
                await settle()
                self.assertEqual(self.displayed(runtime, target), "안녕")
                await tick(runtime, 0.99)
                self.assertEqual(self.displayed(runtime, target), "안녕")
                self.assertEqual(target.namespace["기록"], [])
                await tick(runtime, 0.01)
                self.assertEqual(self.displayed(runtime, target), "")
                self.assertEqual(target.namespace["기록"], ["끝"])
                self.assertFalse(runtime.timers)
                self.assertIsNone(runtime.error)

    async def test_nonblocking_speech_expires_even_when_the_caller_finishes(self):
        for background in (False, True):
            with self.subTest(background=background):
                runtime, target = await self.prepare(
                    '기록 = []\n'
                    'def 시작했을_때():\n'
                    '    말하기("점수", 3, 시간=1.5, 기다리기=False)\n'
                    '    기록.append("끝")\n',
                    background,
                )
                runtime.start()
                await settle()
                self.assertEqual(target.namespace["기록"], ["끝"])
                self.assertFalse(runtime.timers)
                self.assertFalse(runtime.finish_if_idle())
                await tick(runtime, 1.49)
                self.assertEqual(self.displayed(runtime, target), "점수 3")
                await tick(runtime, 0.01)
                self.assertEqual(self.displayed(runtime, target), "")
                self.assertFalse(runtime.speech_pending)
                self.assertIsNone(runtime.error)

    async def test_nonblocking_speech_replaces_a_waiting_message(self):
        runtime, target = await self.prepare(
            'def 시작했을_때():\n    말하기("처음", 시간=0.5, 기다리기=True)\n'
            'def 자신_클릭():\n    말하기("다음", 기다리기=False)\n',
        )
        runtime.start()
        await settle()
        self.assertTrue(runtime.timers)
        await tick(runtime, 0.25)
        runtime.dispatch(target, "자신_클릭")
        await settle()
        await tick(runtime, 0.99)
        self.assertEqual(target.speech, "다음")
        await tick(runtime, 0.01)
        self.assertEqual(target.speech, "")
        self.assertIsNone(runtime.error)

    async def test_nonblocking_speech_can_be_replaced_or_cleared(self):
        runtime, target = await self.prepare()
        target.say("처음", 기다리기=False)
        target.say("계속", 시간=None, 기다리기=False)
        await tick(runtime, 2)
        self.assertEqual(target.speech, "계속")
        target.say("잠깐", 시간=0, 기다리기=False)
        self.assertEqual(target.speech, "")
        self.assertFalse(runtime.speech_pending)
        target.say("다시", 기다리기=False)
        target.say()
        self.assertEqual(target.speech, "")
        self.assertFalse(runtime.speech_pending)

    async def test_wait_flag_requires_a_boolean_before_changing_speech(self):
        runtime, target = await self.prepare()
        target.say("유지", 시간=None)
        for value in (0, 1, None, "False"):
            with self.subTest(value=value):
                with self.assertRaisesRegex(TypeError, "기다리기"):
                    target.say("변경", 시간=None, 기다리기=value)
                self.assertEqual(target.speech, "유지")
                self.assertFalse(runtime.speech_pending)

    async def test_key_speech_clears_before_next_statement(self):
        source = (
            "기록 = []\n"
            "def 키_누름(누른_키):\n"
            '    말하기(누른_키, "키를 눌렀구나!", 시간=0.5)\n'
            '    기록.append("끝")\n'
        )

        for background in (False, True):
            with self.subTest(background=background):
                runtime, target = await self.prepare(source, background)
                runtime.dispatch(target, "키_누름", ("오른쪽",))
                await settle()
                self.assertEqual(
                    self.displayed(runtime, target), "오른쪽 키를 눌렀구나!",
                )
                self.assertEqual(target.namespace["기록"], [])
                await tick(runtime, 0.25)
                self.assertEqual(target.namespace["기록"], [])
                self.assertTrue(self.displayed(runtime, target))
                await tick(runtime, 0.25)
                self.assertEqual(self.displayed(runtime, target), "")
                self.assertEqual(target.namespace["기록"], ["끝"])
                self.assertFalse(runtime.timers)
                self.assertIsNone(runtime.error)

    async def test_timed_speech_does_not_block_other_events_or_actors(self):
        runtime, actor = await self.prepare(
            '기록 = []\ndef 시작했을_때():\n    말하기("잠깐", 시간=0.5)\n'
            '    기록.append("끝")\n'
            'def 자신_클릭():\n    기록.append("클릭")\n',
            other_source='def 시작했을_때():\n    앞으로(100)\n    말하기("도착", 시간=None)\n',
        )
        runtime.start()
        await settle()
        runtime.dispatch(actor, "자신_클릭")
        await settle()
        self.assertEqual(actor.namespace["기록"], ["클릭"])
        await tick(runtime, 0.25)
        self.assertEqual(actor.speech, "잠깐")
        self.assertAlmostEqual(runtime.actors[1].position[0], 250)
        await tick(runtime, 0.25)
        self.assertEqual(actor.speech, "")
        self.assertEqual(actor.namespace["기록"], ["클릭", "끝"])
        self.assertEqual(runtime.actors[1].speech, "도착")
        self.assertIsNone(runtime.error)

    async def test_old_timer_preserves_new_speech_even_if_equal(self):
        for background in (False, True):
            for replacement in ("처음 말", "새로운 말"):
                with self.subTest(background=background, text=replacement):
                    runtime, target = await self.prepare(
                        'def 시작했을_때():\n    말하기("처음 말", 시간=0.5)\n'
                        "def 키_누름(내용):\n    말하기(내용, 시간=None)\n",
                        background,
                    )
                    runtime.start()
                    await settle()
                    await tick(runtime, 0.25)
                    runtime.dispatch(target, "키_누름", (replacement,))
                    await settle()
                    await tick(runtime, 0.25)
                    self.assertEqual(
                        self.displayed(runtime, target), replacement,
                    )
                    self.assertFalse(runtime.timers)
                    self.assertIsNone(runtime.error)

    async def test_latest_timed_message_keeps_its_own_deadline(self):
        for background in (False, True):
            with self.subTest(background=background):
                runtime, target = await self.prepare(
                    'def 시작했을_때():\n    말하기("앞의 말", 시간=0.5)\n'
                    'def 자신_클릭():\n    말하기("뒤의 말", 시간=0.75)\n',
                    background,
                )
                runtime.start()
                await settle()
                await tick(runtime, 0.25)
                runtime.dispatch(target, "자신_클릭")
                await settle()
                await tick(runtime, 0.25)
                self.assertEqual(self.displayed(runtime, target), "뒤의 말")
                await tick(runtime, 0.49)
                self.assertEqual(self.displayed(runtime, target), "뒤의 말")
                await tick(runtime, 0.01)
                self.assertEqual(self.displayed(runtime, target), "")
                self.assertFalse(runtime.timers)
                self.assertIsNone(runtime.error)

    async def test_invalid_duration_preserves_the_existing_message(self):
        invalid_times = (
            True, False, -0.1, 3600.1, math.inf, -math.inf, math.nan, "1", [],
        )

        for background in (False, True):
            runtime, target = await self.prepare(background=background)
            target.say("유지할 말", 시간=None)

            for seconds in invalid_times:
                with self.subTest(background=background, seconds=seconds):
                    with self.assertRaises((TypeError, ValueError)):
                        result = target.say("바꾸지 않음", 시간=seconds)

                        if inspect.isawaitable(result):
                            await result

                    self.assertEqual(
                        self.displayed(runtime, target), "유지할 말",
                    )
                    self.assertFalse(runtime.timers)

    async def test_positional_values_and_none_time_stay_visible(self):
        runtime, target = await self.prepare(
            '기록 = []\n'
            'def 시작했을_때():\n    말하기("점수", 1.5, True, None, 시간=None)\n'
            '    기록.append("바로 다음 줄")\n',
        )
        runtime.start()
        await settle()
        self.assertEqual(target.namespace["기록"], ["바로 다음 줄"])
        await tick(runtime, 5)
        self.assertEqual(target.speech, "점수 1.5 True None")
        self.assertFalse(runtime.timers)
        self.assertIsNone(runtime.error)

    async def test_empty_speech_clears_without_waiting(self):
        for background in (False, True):
            with self.subTest(background=background):
                runtime, target = await self.prepare(
                    '기록 = []\n'
                    'def 시작했을_때():\n    말하기("남은 말", 시간=None)\n'
                    '    말하기()\n    기록.append("끝")\n',
                    background,
                )
                runtime.start()
                await settle()
                self.assertEqual(self.displayed(runtime, target), "")
                self.assertEqual(target.namespace["기록"], ["끝"])
                self.assertFalse(runtime.timers)

    async def test_zero_seconds_finishes_without_time_advance(self):
        for background in (False, True):
            with self.subTest(background=background):
                runtime, target = await self.prepare(
                    'def 시작했을_때():\n    말하기("잠깐", 시간=0.0)\n'
                    '    말하기("다음 줄", 시간=None)\n',
                    background,
                )
                runtime.start()
                await settle()
                self.assertEqual(self.displayed(runtime, target), "다음 줄")
                self.assertEqual(runtime.elapsed, 0)
                self.assertFalse(runtime.timers)
                self.assertIsNone(runtime.error)

    async def test_held_speech_stays_while_held_and_clears_on_release(self):
        for background in (False, True):
            with self.subTest(background=background):
                runtime, target = await self.prepare(
                    '기록 = []\n'
                    'def 키_누름_중(키):\n    말하기(*키, "누르는 중")\n'
                    '    기록.append(키)\n',
                    background,
                )
                await tick(runtime, 0.25, [{"kind": "keydown", "key": "위"}])
                self.assertEqual(self.displayed(runtime, target), "위 누르는 중")
                self.assertEqual(target.namespace["기록"], [["위"]])
                await tick(runtime, 0.9)
                await tick(runtime, 0.9)
                self.assertEqual(target.namespace["기록"], [["위"], ["위"], ["위"]])
                self.assertEqual(self.displayed(runtime, target), "위 누르는 중")
                await tick(runtime, 1 / 60, [{"kind": "keyup", "key": "위"}])
                self.assertEqual(self.displayed(runtime, target), "")
                self.assertFalse(runtime.speech_pending)
                self.assertFalse(runtime.tasks)
                self.assertFalse(runtime.timers)
                self.assertIsNone(runtime.error)

    async def test_held_speech_follows_the_key_that_is_still_held(self):
        runtime, target = await self.prepare(
            'def 키_누름_중(키):\n'
            '    if "왼쪽" in 키:\n        말하기("왼쪽")\n',
        )
        await tick(runtime, 0.1, [{"kind": "keydown", "key": "왼쪽"},
                                  {"kind": "keydown", "key": "위"}])
        self.assertEqual(target.speech, "왼쪽")
        await tick(runtime, 0.1, [{"kind": "keyup", "key": "위"}])
        self.assertEqual(target.speech, "왼쪽")
        await tick(runtime, 0.1, [{"kind": "keyup", "key": "왼쪽"}])
        self.assertEqual(target.speech, "")

    async def test_held_click_and_contact_speech_clear_when_they_end(self):
        runtime, target = await self.prepare(
            'def 자신_클릭_중():\n    말하기("누르는 중")\n',
        )
        down = {"kind": "pointerdown", "x": 0, "y": 0, "targetId": target.id}
        await tick(runtime, 0.1, [down])
        await tick(runtime, 1.5)
        self.assertEqual(target.speech, "누르는 중")
        await tick(runtime, 1 / 60, [{"kind": "pointerup"}])
        self.assertEqual(target.speech, "")

        runtime, target = await self.prepare(
            'def 닿는_중(목록):\n    말하기("닿는 중")\n', other_source="",
        )
        car = runtime.actors[1]
        car.position = target.position
        await tick(runtime, 0.1)
        await tick(runtime, 1.5)
        self.assertEqual(target.speech, "닿는 중")
        car.position = (300, 0)
        await tick(runtime, 1 / 60)
        self.assertEqual(target.speech, "")
        self.assertIsNone(runtime.error)

    async def test_held_speech_with_time_keeps_its_deadline_after_release(self):
        runtime, target = await self.prepare(
            'def 키_누름_중(키):\n    말하기("잠깐", 시간=0.5)\n',
        )
        await tick(runtime, 0.1, [{"kind": "keydown", "key": "위"}])
        await tick(runtime, 0.1, [{"kind": "keyup", "key": "위"}])
        self.assertEqual(target.speech, "잠깐")
        await tick(runtime, 0.5)
        self.assertEqual(target.speech, "")

    async def test_top_level_speech_is_skipped(self):
        source = '말하기("준비")\n기록 = ["다음 줄"]\n'

        for background in (False, True):
            with self.subTest(background=background):
                runtime = make_runtime(
                    actor_source="" if background else source,
                    background_source=source if background else "",
                )
                self.addAsyncCleanup(runtime.close)
                await runtime.initialize()
                target = (
                    runtime.background if background else runtime.actors[0]
                )
                self.assertEqual(self.displayed(runtime, target), "")
                self.assertEqual(target.namespace["기록"], ["다음 줄"])
                self.assertFalse(runtime.speech_pending)

    async def test_run_ends_without_waiting_for_skipped_top_level_speech(self):
        runtime = make_runtime('말하기("안녕", 시간=0.2)\n')
        scenes = []

        class Transport:
            async def events(self):
                raise AssertionError("이벤트가 없는 프로젝트는 입력을 기다리지 않아요.")

            async def publish(self, scene):
                scenes.append(scene)

        await asyncio.wait_for(runtime.run(Transport()), 3)
        self.assertTrue(scenes)
        self.assertTrue(all(scene["sprites"][0]["speech"] == "" for scene in scenes))
        self.assertLess(runtime.elapsed, 0.2)

    async def test_stop_cancels_long_speech_without_affecting_a_new_run(self):
        runtime, target = await self.prepare(
            'def 시작했을_때():\n    말하기("기다림", 시간=3600)\n'
            '    말하기("실행되면 안 되는 말")\n',
        )
        runtime.start()
        await settle()
        self.assertEqual(target.speech, "기다림")
        tasks = list(runtime.tasks)
        self.assertTrue(tasks)
        self.assertTrue(runtime.timers)
        await runtime.close()
        self.assertFalse(runtime.tasks)
        self.assertFalse(runtime.timers)
        self.assertTrue(all(task.cancelled() for task in tasks))

        fresh, fresh_target = await self.prepare(
            'def 시작했을_때():\n    말하기("새 실행", 시간=None)\n',
        )
        fresh.start()
        await settle()
        await tick(fresh, 3600)
        self.assertEqual(fresh_target.speech, "새 실행")
        self.assertIsNone(fresh.error)


if __name__ == "__main__":
    unittest.main()
