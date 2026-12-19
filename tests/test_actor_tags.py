"""이름이 같은 캐릭터와 복제본의 태그, 접촉, 수명을 확인한다."""

import unittest

from test_types import make_shared_runtime
from test_runtime_support import settle


class ActorTagTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, plate_source=""):
        runtime = make_shared_runtime("", plate_source=plate_source)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        first, second, plate = runtime.actors
        for actor, tag in [(first, "연어"), (second, "새우")]:
            actor.set_name("초밥")
            actor.set_tag(tag)
        runtime.start()
        await settle()
        return runtime, first, second, plate

    async def test_tag_is_optional_and_never_an_identity(self):
        runtime, first, second, plate = await self.prepare()
        self.assertEqual(plate.get_tag(), "")
        self.assertEqual(plate.get_tag("왼쪽_벽"), "")
        self.assertEqual(plate.get_type("초밥"), "초밥")
        with self.assertRaisesRegex(ValueError, "태그"):
            runtime.object_of("초밥")
        self.assertEqual(runtime.object_of("초밥", 태그="새우").위치_가져오기(), (100, 0))
        first.set_tag("새우")
        with self.assertRaisesRegex(ValueError, "태그"):
            runtime.object_of("초밥", "새우")
        second.set_tag("")
        self.assertIs(runtime.target("초밥", "새우"), first)
        self.assertIs(runtime.target("초밥", ""), second)
        for invalid in (" ", "가" * 81, "😀" * 41, 1, None):
            with self.assertRaises(ValueError):
                first.set_tag(invalid)
        self.assertEqual(first.get_tag(), "새우")

    async def test_clone_copies_tag_but_lookup_prefers_inactive_original(self):
        runtime, first, second, _ = await self.prepare()
        await first.set_active(False)
        await second.delete()
        clone = first.clone()
        child = clone.복제하기()
        self.assertIs(runtime.target("초밥"), first)
        self.assertIs(runtime.target("초밥", "연어"), first)
        self.assertEqual(child.태그_가져오기(), "연어")
        clone.태그_정하기("특별")
        self.assertIs(runtime.object_of("초밥", "특별"), clone)
        self.assertEqual(child.태그_가져오기(), "연어")
        self.assertEqual([actor.name for actor in runtime.actors if actor is not runtime.target("접시")],
                         ["초밥"] * 3)
        await clone.삭제하기()
        self.assertIs(runtime.target("초밥"), first)
        with self.assertRaises(ReferenceError):
            clone.태그_정하기("삭제됨")

    async def test_contacts_are_strings_and_resolve_each_peer_without_a_tag(self):
        runtime, first, second, plate = await self.prepare(
            '전역.기록 = []\n'
            'def 닿았을_때(상대):\n'
            '    if 상대 == "초밥":\n'
            '        대상 = 객체_가져오기(상대)\n'
            '        전역.기록.append((태그_가져오기(상대), 대상.위치_가져오기()))\n'
        )
        second.set_tag("연어")
        peers = {first.id, second.id}
        runtime.update_contacts(0.01, {plate.id: peers})
        await settle()
        self.assertIsNone(runtime.error)
        self.assertEqual(runtime.global_variables.기록, [("연어", (-100, 0)), ("연어", (100, 0))])
        names = plate.touching_names
        self.assertEqual(names, ["초밥", "초밥"])
        self.assertTrue(all(isinstance(name, str) for name in names))
        first.set_name("새이름")
        self.assertIs(runtime.target(names[0]), first)
        await first.delete()
        with self.assertRaises(ValueError):
            runtime.target(names[0])
        self.assertEqual(runtime.type_of(names[0]), "초밥")
        self.assertEqual(runtime.tag_of(names[0]), "연어")
        self.assertIs(runtime.target(names[1]), second)
        self.assertIs(runtime.target("초밥"), second)

    async def test_contact_with_clone_targets_clone_instead_of_template(self):
        runtime, first, second, _ = await self.prepare()
        await second.delete()
        copy = first.clone()
        copy.위치_정하기(10, 20)
        peer, = runtime.contact_names({copy._object.id})
        self.assertEqual(peer, "초밥")
        self.assertIs(runtime.object_of(peer), copy)
        self.assertEqual(runtime.position_of(peer), (10, 20))
        self.assertEqual(runtime.position_of("초밥"), (-100, 0))
        await copy.삭제하기()
        retired, = runtime.contact_names({copy._object.id})
        self.assertEqual(runtime.tag_of(retired), "연어")
        with self.assertRaises(ValueError):
            runtime.object_of(retired)
