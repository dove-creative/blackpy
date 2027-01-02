"""그림 폴더로 만든 캐릭터의 크기와 꺼내기 명령을 검증합니다."""

import unittest

from test_runtime_support import make_runtime, tick
from _blackpy_runtime import ProjectRuntime


class PictureTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, **kwargs):
        runtime = make_runtime(**kwargs)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def test_picture_box_replaces_the_kind_box_for_actor_and_clone(self):
        runtime = await self.prepare(settings={"width": 64, "height": 16, "image": "그림/고양이.png"})
        actor = runtime.actors[0]
        self.assertEqual(actor.dimensions, (64, 16))
        actor.set_scale(2)
        self.assertEqual(actor.dimensions, (128, 32))
        actor.clone()
        self.assertEqual(runtime.actors[-1].dimensions, (128, 32))
        self.assertEqual(runtime.actors[-1].snapshot()["image"], "그림/고양이.png")

    async def test_thin_picture_stays_within_the_stage_limits(self):
        runtime = await self.prepare(settings={"width": 64, "height": 1, "scale": 0.1})
        self.assertEqual(runtime.actors[0].dimensions, (6.4, 1))

    async def test_background_takes_out_a_waiting_character(self):
        runtime = await self.prepare(
            actor_source="def 시작했을_때():\n    자신.켜짐 = True\n",
            background_source=(
                "def 시작했을_때():\n"
                "    객체_가져오기('고양이').복제하기()\n"
                "    객체_가져오기('고양이').활성화_상태_설정하기(True)\n"
            ),
            settings={"active": False, "width": 64, "height": 32},
        )
        runtime.start()
        for _ in range(3):
            await tick(runtime)
        self.assertIsNone(runtime.error)
        self.assertEqual([actor.active for actor in runtime.actors], [True, True])
        self.assertEqual({actor.dimensions for actor in runtime.actors}, {(64, 32)})


    async def placed(self, **original):
        source = (
            "번호 = 0\n"
            "def 시작했을_때():\n    자신.수 = len(전역.시작들)\n    전역.시작들.append(위치_가져오기()[0])\n"
        )
        runtime = make_runtime(source, background_source=(
            "전역.시작들 = []\n"
            "def 시작했을_때():\n"
            "    전역.찾음 = 객체_가져오기('고양이').위치_가져오기()[0]\n"
            "    전역.복제본 = 객체_가져오기('고양이').복제하기()\n"
        ))
        cat = runtime.project["actors"][0]
        runtime.project["actors"] = [
            {**cat, "x": 10, **original}, {**cat, "x": 20, "copy": 0}, {**cat, "x": 30, "copy": 1},
        ]
        runtime = ProjectRuntime({"project": runtime.project, "sources": runtime.sources})
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        runtime.start()
        for _ in range(3):
            await tick(runtime)
        self.assertIsNone(runtime.error)
        return runtime

    async def test_placed_copies_start_by_themselves_and_are_found_after_the_original(self):
        runtime = await self.placed()
        self.assertEqual(runtime.global_variables.찾음, 10)
        self.assertEqual(sorted(runtime.global_variables.시작들), [10, 10, 20, 30])
        first, second, third, clone = runtime.actors
        self.assertEqual(len({id(actor.namespace) for actor in (first, second, third)}), 3)
        self.assertEqual(len({actor.namespace["자신"].수 for actor in runtime.actors}), 4)
        self.assertEqual([actor.id for actor in runtime.actors], ["actor-1", "actor-2", "actor-3", "clone-1"])

        await first.delete()
        with self.assertRaisesRegex(ValueError, "여러 개"):
            runtime.target("고양이")
        await third.delete()
        self.assertIs(runtime.target("고양이"), second)
        await second.delete()
        self.assertIs(runtime.target("고양이"), clone)

    async def test_original_waiting_in_the_tray_is_still_the_template(self):
        runtime = await self.placed(active=False)
        self.assertEqual(runtime.global_variables.찾음, 10)
        self.assertEqual(sorted(runtime.global_variables.시작들), [10, 20, 30])
        self.assertEqual([actor.active for actor in runtime.actors], [False, True, True, True])

    async def test_registered_actors_of_one_name_stay_ambiguous(self):
        runtime = make_runtime()
        cat = runtime.project["actors"][0]
        runtime.project["actors"] = [cat, dict(cat), {**cat, "copy": 0}]
        runtime = ProjectRuntime({"project": runtime.project, "sources": runtime.sources})
        with self.assertRaisesRegex(ValueError, "여러 개"):
            runtime.target("고양이")


if __name__ == "__main__":
    unittest.main()
