# BlackPy 실행 예제

한글 명령으로 이동, 입력, 접촉, 물리와 점수판을 실험하는 프로젝트 8개이다. 각 예제는 한 폴더에서 독립적으로 실행된다.

## 실행

Windows x64, Python 3.10 이상과 웹 브라우저가 필요하다. 예제를 실행할 Python에 BlackPy를 설치하고 저장소 루트에서 다음 명령을 실행한다.

```powershell
python -m pip install --upgrade blackpy
python -m blackpy run ./samples/02-keyboard
```

시작을 누르고 오른쪽 방향키를 누르면 고양이가 오른쪽으로 이동한다. 키를 놓으면 멈추고 스페이스를 누르면 무대 가운데로 돌아온다. 키를 누르고 뗀 기록은 무대 아래 콘솔에 나온다.

<img src="../docs/images/preview.png" alt="방향키 예제에서 달리기 트랙 위를 움직이는 고양이와 키 입력을 기록한 콘솔" width="900">

## 예제 목록

| 예제 | 조작과 예상 결과 |
| --- | --- |
| [01. 순서대로 움직이기](01-movement/_blackpy/README.md) | 시작하면 고양이가 정사각형을 따라 걷고 처음 위치와 방향으로 돌아온다. |
| [02. 방향키로 움직이기](02-keyboard/_blackpy/README.md) | 방향키로 이동하고 스페이스로 위치를 초기화한다. |
| [03. 공을 누르고 놓기](03-click/_blackpy/README.md) | 공을 누르면 커지면서 돌고, 놓으면 멈추고 원래 크기로 돌아온다. |
| [04. 객체 함수 호출](04-object-calls/_blackpy/README.md) | 빈 곳을 클릭하거나 스페이스를 누르면 고양이와 자동차가 차례로 왕복한다. |
| [05. 고양이와 별](05-contact/_blackpy/README.md) | 고양이를 별에 닿게 했다가 떼면 말풍선과 콘솔에서 접촉의 시작과 끝을 확인할 수 있다. |
| [06. 공과 발판](06-physics/_blackpy/README.md) | 스페이스로 공을 위로 밀고 클릭해 현재 속도를 0으로 만든다. 중력은 계속 작용한다. |
| [07. 디스플레이 점수판](07-display/_blackpy/README.md) | 시작 전에 점수판을 `동전_수`에 연결한다. 두 동전을 번갈아 누르면 같은 점수가 올라간다. |
| [08. 마우스 도장 놀이](08-stamp/_blackpy/README.md) | 마우스로 도장을 찍고 스페이스로 모양을 바꾼다. C로 지우고 Esc로 끝낸다. |

## 다른 예제 열기

- 터미널에서는 위 `run` 명령의 마지막 경로를 열고 싶은 예제 폴더로 바꾼다.
- VS Code에서는 예제 폴더를 열고 BlackPy를 설치한 Python을 선택한다. `배경.py`나 캐릭터 파일에서 'Run Python File'을 누르면 프로젝트 전체가 열린다.
- Windows에서 `.pyw`가 해당 Python에 연결되어 있으면 예제 폴더 안의 `_blackpy/시작.pyw`를 더블클릭한다. 오류를 콘솔에서 확인하려면 `_blackpy/Debug.bat`을 사용한다.

코드를 저장하고 다시 시작을 누르면 변경한 내용이 반영된다. 중지는 무대의 실행을 끝낸다. 마지막 탭을 닫으면 약 3초 뒤 실행부가 종료된다.

모든 예제는 해당 Python 환경에 설치된 BlackPy를 사용한다. 저장소의 변경 사항을 시험할 때는 [개발 안내](../docs/Development.md)에 따라 로컬 wheel을 빌드하고 설치한다. 프로젝트 구성과 설치 방법은 [사용 안내](../docs/Usage.md)에 있다.

## 자동 검증

.NET 10 SDK, PowerShell 7, Node.js 22 이상과 Python이 필요하다. 저장소 루트에서 다음 명령을 실행한다. 테스트는 예제를 임시 폴더에 복사해 동작과 설치형 실행기를 확인한다.

```powershell
./scripts/Build-Runtime.ps1
node --test tests/Samples.test.mjs
./scripts/Build-Wheel.ps1
node --test tests/Launchers.test.mjs tests/DirectRun.test.mjs
```

전체 검증 순서는 [테스트 안내](../docs/Testing.md)에 있다.
