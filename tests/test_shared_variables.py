"""자신·전역 변수와 일반 Python 이름 범위의 경계를 검증합니다."""

import traceback
import unittest

from test_runtime_support import make_runtime, settle


class VariableNamespaceTests(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, *args, **kwargs):
        runtime = make_runtime(*args, **kwargs)
        self.addAsyncCleanup(runtime.close)
        await runtime.initialize()
        return runtime

    async def test_shared_score_is_visible_to_all_objects_and_background(self):
        runtime = await self.prepare(
            'def 자신_클릭():\n    전역.점수 += 1\n',
            background_source='전역.점수 = 0\ndef 시작했을_때():\n    말하기(전역.점수, 시간=None)\n',
            other_source='def 자신_클릭():\n    말하기(전역.점수, 시간=None)\n',
        )
        coin, board = runtime.actors
        for _ in range(3):
            await coin.handlers['자신_클릭']()
        await board.handlers['자신_클릭']()
        await runtime.background.handlers['시작했을_때']()
        self.assertEqual(board.speech, '3')
        self.assertEqual(runtime.message, '3')
        self.assertEqual(runtime.global_variables.점수, 3)

    async def test_actor_variables_are_per_object_and_persist_between_events(self):
        source = ('자신.점수 = 0\n'
                  'def 자신_클릭():\n    자신.점수 += 1\n'
                  'def 점수_읽기():\n    return 자신.점수\n')
        runtime = await self.prepare(source, background_source='자신.점수 = 100\n', other_source=source)
        actor, other = runtime.actors
        await actor.handlers['자신_클릭']()
        await actor.handlers['자신_클릭']()
        self.assertEqual(await runtime.object_of(actor.name).점수_읽기(), 2)
        self.assertEqual(other.namespace['자신'].점수, 0)
        self.assertEqual(runtime.background.namespace['자신'].점수, 100)
        self.assertFalse(hasattr(runtime.global_variables, '점수'))
        await actor.set_active(False)
        await actor.set_active(True)
        self.assertEqual(actor.namespace['자신'].점수, 2)

    async def test_reference_updates_the_owners_variables_including_background(self):
        runtime = await self.prepare(
            '자신.점수 = 0\n자신.목록 = []\n'
            'def 확인():\n    return 자신.점수, 자신.목록\n',
            background_source='자신.점수 = 1\n전역.점수 = 100\n',
            other_source=(
                '자신.점수 = 2\n고양이 = 객체_가져오기("고양이")\n'
                'def 시작했을_때():\n'
                '    고양이.점수 = 5\n    고양이.점수 += 자신.점수\n'
                '    고양이.목록.append(고양이.점수)\n'
                '    객체_가져오기("배경").점수 += 고양이.점수\n'
            ),
        )
        await runtime.actors[1].handlers['시작했을_때']()
        self.assertEqual(await runtime.object_of('고양이').확인(), (7, [7]))
        self.assertEqual(runtime.object_of('자동차').점수, 2)
        self.assertEqual(runtime.background.namespace['자신'].점수, 8)
        self.assertEqual(runtime.global_variables.점수, 100)

    async def test_reference_exposes_only_existing_object_variables(self):
        runtime = await self.prepare(
            'from math import sqrt\n일반 = 1\n전역.공용 = 2\n자신.점수 = None\n'
        )
        reference = runtime.object_of('고양이')
        self.assertIsNone(reference.점수)
        reference.점수 = 4
        self.assertEqual(runtime.actors[0].namespace['자신'].점수, 4)
        with self.assertRaises(AttributeError):
            del reference.점수
        del runtime.actors[0].namespace['자신'].점수
        for name in ('점수', '일반', '공용', '전역', '자신', 'sqrt', '말하기', 'runtime', 'namespace'):
            with self.subTest(name=name):
                with self.assertRaisesRegex(AttributeError, name):
                    getattr(reference, name)
                with self.assertRaisesRegex(AttributeError, name):
                    setattr(reference, name, 10)
        self.assertEqual(vars(runtime.actors[0].namespace['자신']), {})

    async def test_reference_keeps_methods_callable_when_variable_names_collide(self):
        runtime = await self.prepare(
            '자신.확인 = 1\n자신.복제하기 = 2\n'
            'def 확인():\n    return 자신.확인, 자신.복제하기\n'
        )
        reference = runtime.object_of('고양이')
        for name in ('확인', '복제하기', '삭제하기', '_object'):
            with self.subTest(name=name), self.assertRaisesRegex(AttributeError, name):
                setattr(reference, name, 3)
        self.assertEqual(await reference.확인(), (1, 2))
        self.assertTrue(callable(reference.복제하기))

    async def test_reference_follows_rename_inactivity_and_clone_but_not_deletion(self):
        runtime = await self.prepare('자신.점수 = 4\n자신.목록 = [1]\n')
        actor = runtime.actors[0]
        original = runtime.object_of('고양이')
        runtime.rename(actor, '상어')
        await actor.set_active(False)
        original.점수 += 1
        self.assertEqual(runtime.object_of('상어').점수, 5)
        clone = original.복제하기()
        clone.점수 += 2
        clone.목록.append(2)
        self.assertEqual((original.점수, original.목록), (5, [1]))
        self.assertEqual((clone.점수, clone.목록), (7, [1, 2]))
        await clone.삭제하기()
        with self.assertRaises(ReferenceError):
            _ = clone.점수
        with self.assertRaises(ReferenceError):
            clone.점수 = 1

    async def test_reference_before_target_initialization_reports_missing_variable(self):
        with self.assertRaisesRegex(AttributeError, '고양이.*점수'):
            await self.prepare('자신.점수 = 0\n', background_source='값 = 객체_가져오기("고양이").점수\n')

    async def test_plain_globals_are_file_local_and_follow_python_scope(self):
        runtime = await self.prepare(
            '점수 = 5\n결과 = []\n'
            'def 계산(점수):\n'
            '    def 안쪽():\n        nonlocal 점수\n        점수 += 1\n'
            '    안쪽()\n    return 점수\n'
            'def 시작했을_때():\n    global 점수\n    점수 += 1\n'
            '    결과.extend([계산(10), (lambda 점수: 점수 + 2)(10), [점수 for 점수 in range(3)]])\n',
            background_source='점수 = 100\n', other_source='점수 = 200\n',
        )
        await runtime.actors[0].handlers['시작했을_때']()
        self.assertEqual(runtime.actors[0].namespace['점수'], 6)
        self.assertEqual(runtime.actors[0].namespace['결과'], [11, 12, [0, 1, 2]])
        self.assertEqual(runtime.actors[1].namespace['점수'], 200)
        self.assertEqual(runtime.background.namespace['점수'], 100)
        self.assertEqual(vars(runtime.global_variables), {})

    async def test_plain_names_do_not_fall_back_to_other_files_or_shared_attributes(self):
        for background in ('점수 = 3\n', '전역.점수 = 3\n'):
            runtime = await self.prepare('def 시작했을_때():\n    print(점수)\n', background_source=background)
            with self.assertRaises(NameError):
                await runtime.actors[0].handlers['시작했을_때']()
        runtime = await self.prepare('점수 = 0\ndef 시작했을_때():\n    점수 += 1\n')
        with self.assertRaises(UnboundLocalError):
            await runtime.actors[0].handlers['시작했을_때']()

    async def test_namespaces_support_unpacking_annotations_mutation_and_deletion(self):
        runtime = await self.prepare(
            '자신.가, 자신.나 = 2, 3\n자신.합: int = 자신.가 + 자신.나\n'
            '전역.목록 = [자신.합]\n'
            'def 시작했을_때():\n    자신.합 += 1\n    전역.목록.append(자신.합)\n'
            '    전역.새값 = 자신.합\n    del 자신.가\n',
        )
        await runtime.actors[0].handlers['시작했을_때']()
        self.assertEqual(runtime.global_variables.목록, [5, 6])
        self.assertEqual(runtime.global_variables.새값, 6)
        self.assertFalse(hasattr(runtime.actors[0].namespace['자신'], '가'))

    async def test_initialization_order_and_new_run_reset(self):
        arguments = dict(
            background_source='전역.점수 = 0\n',
            actor_source='전역.점수 += 1\n자신.점수 = 0\n'
            'def 시작했을_때():\n    전역.점수 += 10\n    자신.점수 += 1\n',
            other_source='전역.점수 += 2\n',
        )
        first = await self.prepare(**arguments)
        await first.actors[0].handlers['시작했을_때']()
        second = await self.prepare(**arguments)
        self.assertEqual((first.global_variables.점수, second.global_variables.점수), (13, 3))
        self.assertEqual((first.actors[0].namespace['자신'].점수, second.actors[0].namespace['자신'].점수), (1, 0))

    async def test_clone_copies_nested_actor_data_and_keeps_shared_references(self):
        runtime = await self.prepare(
            '자신.점수 = 4\n자신.목록 = [[1]]\n자신.공용 = 전역\n'
            '자신.대상 = 객체_가져오기("고양이")\n'
            'def 올리기():\n    자신.점수 += 1\n    자신.목록[0].append(2)\n    전역.점수 += 1\n',
            background_source='전역.점수 = 0\n',
        )
        original = runtime.actors[0].namespace['자신']
        reference = runtime.object_of('고양이').복제하기()
        await settle()
        await reference.올리기()
        clone = runtime.actors[1].namespace['자신']
        self.assertEqual((original.점수, clone.점수), (4, 5))
        self.assertEqual((original.목록, clone.목록), ([[1]], [[1, 2]]))
        self.assertIs(clone.공용, runtime.global_variables)
        self.assertIs(clone.대상, runtime.object_of('고양이'))
        self.assertEqual(runtime.global_variables.점수, 1)

    async def test_missing_attribute_reports_original_student_line(self):
        for name in ('자신', '전역'):
            runtime = await self.prepare(f'def 시작했을_때():\n    {name}.점수 += 1\n')
            with self.assertRaises(AttributeError) as caught:
                await runtime.actors[0].handlers['시작했을_때']()
            # assertRaises clears the traceback; inspect it while handling instead.
            try:
                await runtime.actors[0].handlers['시작했을_때']()
            except AttributeError as error:
                frames = traceback.extract_tb(error.__traceback__)
                student = [frame for frame in frames if frame.filename.endswith('고양이.py')]
                self.assertEqual(student[-1].lineno, 2)
            self.assertIn('점수', str(caught.exception))

    async def test_clone_preserves_saved_reference_to_deleted_target(self):
        runtime = await self.prepare(
            '자신.대상 = 객체_가져오기("자동차")\n',
            other_source='def 값():\n    return 1\n',
        )
        saved = runtime.actors[0].namespace['자신'].대상
        await runtime.actors[1].delete()
        runtime.object_of('고양이').복제하기()
        await settle()
        clone = runtime.actors[-1].namespace['자신']
        self.assertIs(clone.대상, saved)
        with self.assertRaises(ReferenceError):
            await clone.대상.값()

    async def test_user_variables_do_not_control_engine_state(self):
        runtime = await self.prepare('자신.위치 = (1, 2)\n자신.크기 = 3\n전역.속도 = 8\n')
        actor = runtime.actors[0]
        reference = runtime.object_of('고양이')
        self.assertEqual(reference.위치, (1, 2))
        reference.위치 = (5, 6)
        reference.크기 += 1
        self.assertEqual((actor.position, actor.scale, actor.speed), ((0, 0), 1, 1))
        self.assertEqual(actor.namespace['자신'].위치, (5, 6))
        self.assertEqual(actor.namespace['자신'].크기, 4)

    async def test_global_declaration_after_use_is_still_invalid(self):
        with self.assertRaises(SyntaxError):
            await self.prepare('def 시작했을_때():\n    점수 = 1\n    global 점수\n')
