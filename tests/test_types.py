"""파일을 함께 쓰는 캐릭터와 타입 조회를 검증합니다."""

import base64
from contextlib import redirect_stdout
import io
import unittest

from test_runtime_support import ROOT, settle
from _blackpy_runtime import ProjectRuntime


def make_shared_runtime(sushi_source, background_source="", plate_source=""):
    sources = {"배경.py": background_source, "초밥.py": sushi_source, "접시.py": plate_source}
    actors = [
        {"name": "초밥1", "file": "초밥.py", "kind": "car", "x": -100},
        {"name": "초밥2", "file": "초밥.py", "kind": "car", "x": 100},
        {"name": "접시", "file": "접시.py", "kind": "ball"},
    ]
    return ProjectRuntime({
        "project": {"background": {"file": "배경.py", "kind": "plain"}, "actors": actors},
        "sources": [{
            "filename": str(ROOT / "artifacts" / "test-source" / filename),
            "source": base64.b64encode(source.encode("utf-8")).decode("ascii"),
        } for filename, source in sources.items()],
    })


class ObjectTypeTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, *args, **kwargs):
        runtime = make_shared_runtime(*args, **kwargs)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def test_actors_sharing_a_file_run_it_separately_and_share_the_type(self):
        runtime = await self.prepare(
            '자신.처음_이름 = 이름_가져오기()\n'
            '자신.집음 = False\n'
            'def 시작했을_때():\n'
            '    전역.결과 = getattr(전역, "결과", [])\n'
            '    전역.결과.append((이름_가져오기(), 타입_가져오기(), 자신.처음_이름))\n',
        )
        first, second, plate = runtime.actors
        self.assertIsNot(first.namespace, second.namespace)
        self.assertIsNot(first.namespace["자신"], second.namespace["자신"])
        self.assertEqual((first.namespace["자신"].처음_이름, second.namespace["자신"].처음_이름), ("초밥1", "초밥2"))
        self.assertEqual((first.type_name, second.type_name, plate.type_name), ("초밥", "초밥", "접시"))
        first.namespace["자신"].집음 = True
        self.assertFalse(second.namespace["자신"].집음)
        runtime.start()
        await settle()
        self.assertEqual(sorted(runtime.global_variables.결과), [("초밥1", "초밥", "초밥1"), ("초밥2", "초밥", "초밥2")])
        self.assertIsNone(runtime.error)

    async def test_type_of_other_objects_background_walls_and_clones(self):
        runtime = await self.prepare(
            '',
            background_source='def 시작했을_때():\n'
            '    전역.결과 = [타입_가져오기(), 타입_가져오기("초밥2"), 타입_가져오기("접시"),\n'
            '        타입_가져오기("왼쪽_벽"), 타입_가져오기("아래쪽_벽")]\n',
        )
        runtime.start()
        await settle()
        self.assertEqual(runtime.global_variables.결과, ["배경", "초밥", "접시", "벽", "벽"])
        clone = runtime.object_of("초밥1").복제하기()
        name = clone._object.name
        self.assertEqual(runtime.type_of(name), "초밥")
        self.assertEqual(clone._object.type_name, "초밥")
        self.assertIsNone(runtime.error)

    async def test_deleted_and_renamed_names_keep_their_type_for_pending_events(self):
        runtime = await self.prepare('')
        runtime.rename(runtime.actors[2], "큰접시")
        self.assertEqual(runtime.type_of("큰접시"), "접시")
        self.assertEqual(runtime.type_of("접시"), "접시")
        await runtime.object_of("초밥1").삭제하기()
        await settle()
        with self.assertRaises(ValueError):
            runtime.object_of("초밥1")
        self.assertEqual(runtime.type_of("초밥1"), "초밥")

    async def test_unknown_names_mouse_and_non_text_are_rejected(self):
        runtime = await self.prepare('')
        for value in ("없는객체", "마우스", None, ["초밥1"]):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "객체가 없어요"):
                runtime.type_of(value)

    async def test_shared_file_compiles_and_warns_only_once(self):
        output = io.StringIO()
        with redirect_stdout(output):
            await self.prepare('def 시작했을_때():\n    pass\n\n\ndef 시작했을_때():\n    pass\n')
        self.assertEqual(output.getvalue().count("경고"), 1)


if __name__ == "__main__":
    unittest.main()
