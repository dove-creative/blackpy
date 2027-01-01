"""그림 폴더로 만든 캐릭터의 크기와 꺼내기 명령을 검증합니다."""

import unittest

from test_runtime_support import make_runtime, tick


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


if __name__ == "__main__":
    unittest.main()
