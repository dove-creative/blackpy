"""공개 상태 함수와 일반 변수, 그림 효과의 경계를 검증합니다."""

import unittest

from test_runtime_support import make_runtime, settle


class StateFunctionTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, source=""):
        runtime = make_runtime(source)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def test_getters_return_current_values_and_position_is_a_snapshot(self):
        runtime = await self.prepare()
        api = runtime.actors[0].commands()
        before = api["위치_가져오기"]()
        api["위치_정하기"](15, 20)
        api["크기_키우기"](0.2)
        api["무게_정하기"](5)
        api["중력_설정하기"](0.5)
        api["속도_정하기"](2)
        self.assertEqual(before, (0, 0))
        self.assertEqual(api["위치_가져오기"](), (15, 20))
        self.assertEqual(api["위치_가져오기"]("고양이"), (15, 20))
        self.assertEqual(api["위치_가져오기"]("마우스"), (0, 0))
        self.assertEqual(api["크기_가져오기"](), 1.2)
        self.assertEqual(api["무게_가져오기"](), 5)
        self.assertEqual(api["중력_가져오기"](), 0.5)
        self.assertEqual(api["속도_가져오기"](), 2)

    async def test_properties_are_not_injected_and_reference_has_no_state_properties(self):
        runtime = await self.prepare('def 시작했을_때():\n    print(위치)\n')
        api = runtime.actors[0].namespace
        for name in ("이름", "위치", "방향", "속도", "크기", "가시성", "물리", "무게",
                     "중력", "게임_중", "활성화_상태", "닿은_객체_리스트"):
            self.assertNotIn(name, api)
        reference = runtime.object_of("고양이")
        for name in ("게임_중", "활성화_상태", "위치"):
            with self.assertRaises(AttributeError):
                getattr(reference, name)
            with self.assertRaises(AttributeError):
                setattr(reference, name, True)
        runtime.start()
        await settle()
        self.assertIsInstance(runtime.error, NameError)

    async def test_old_names_are_not_aliases(self):
        runtime = await self.prepare()
        api = runtime.actors[0].commands()
        for name in ("위치_구하기", "방향_구하기", "객체_구하기", "크기_바꾸기",
                     "무게_설정", "힘_작용", "정지", "중력_설정", "활성화_설정하기", "모두_멈추기",
                     "닿은_객체_리스트_가져오기", "닿은_색_리스트_가져오기",
                     "좌표로", "왼쪽으로돌기", "오른쪽으로돌기"):
            self.assertNotIn(name, api)

    async def test_removed_stop_alias_fails_in_student_code_and_object_reference(self):
        runtime = await self.prepare('def 시작했을_때():\n    모두_멈추기()\n')
        with self.assertRaises(AttributeError):
            getattr(runtime.object_of("고양이"), "모두_멈추기")
        runtime.start()
        await settle()
        self.assertIsInstance(runtime.error, NameError)

    async def test_effect_validation_stamps_clone_and_new_run(self):
        runtime = await self.prepare()
        actor = runtime.actors[0]
        api = actor.commands()
        api["색_정하기"]("#ff8040")
        api["불투명도_정하기"](0.5)
        api["색조_정하기"](-30)
        api["도장_찍기"]()
        clone = runtime.clone(actor)._object
        for obj in (actor, clone):
            self.assertEqual((obj.get_color(), obj.get_opacity(), obj.get_hue()), ("#FF8040", 0.5, 330))
        api["색_정하기"]("#FFFFFF")
        self.assertEqual(runtime.stamps[0]["tint"], "#FF8040")
        self.assertEqual(runtime.stamps[0]["opacity"], 0.5)
        self.assertEqual(runtime.stamps[0]["hue"], 330)
        for command, value in (("색_정하기", "red"), ("색_정하기", "#GG0000"),
                               ("불투명도_정하기", -1), ("불투명도_정하기", 2),
                               ("색조_정하기", float("nan"))):
            with self.assertRaises((ValueError, TypeError)):
                api[command](value)
        self.assertEqual(actor.get_opacity(), 0.5)
        self.assertEqual(actor.get_hue(), 330)
        fresh = await self.prepare()
        self.assertEqual((fresh.actors[0].get_color(), fresh.actors[0].get_opacity(),
                          fresh.actors[0].get_hue()), ("#FFFFFF", 1, 0))
