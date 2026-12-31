# 물리 실험실 · 작업 규칙

- 공개 저장소: christian289-playground/dotnetwasm-physics. GitHub CLI와 원격 git 작업 전에 환경 변수 GH_TOKEN/GITHUB_TOKEN을 해제하고 gh api user --jq .login으로 christian289 확인, 다르면 gh auth switch -u christian289. 한국어로 결과를 보고한다.
- 커밋은 관례형 접두사와 한글 요약으로 쓴다. 요청한 배포 범위에서 검증 후 master로 한 번만 푸시한다. 강제 푸시, 검사 우회, 브랜치 보호 완화 금지.

## 사용 기술과 역할

- .NET 11(net11.0) WebAssembly로 C# 계산을 실행한다. Blazor 없이 Microsoft.NET.Sdk.WebAssembly와 JSExport로 연결한다. Three.js가 화면과 입출력, Sculta WASM이 실제 형상 생성, NVIDIA SimReady GLB가 대상 물체를 담당한다.
- 독립 앱이며 목록은 https://christian289-playground.github.io/dotnetwasm-toy/ 이다. 이 저장소만 빌드·배포한다.

- 물리 엔진은 외부 라이브러리 없이 C#으로 구현한다. `src/Geometry.cs`는 충돌체와 GJK 거리, `src/World.cs`는 접촉·마찰·반발 계산, `src/Design.cs`는 장치의 치수에서 Sculta 코드와 충돌체를 함께 생성, `src/Lab.cs`는 JSExport·기록·되감기·중력 비교를 맡는다.
- 화면 렌더러는 기본 Three.js와 선택형 Silk.NET 두 가지다. `silk/`는 별도 .NET 프로젝트와 연결 모듈이며, 사용자가 고를 때만 `./silk/_framework`를 내려받는다. C#(`Frame.cs`, `Resources.cs`, `Space.cs`)이 컬링·정렬·그림자 맵·유니폼·그리기 호출을, `bridge.js`가 Three.js 장면 전달을, `switch.js`가 전환 버튼과 실패 시 복귀를 맡는다. GLB 읽기·시점 조작·선택과 셰이더 코드는 Three.js가 제공한다.
- `web/setup.js`는 물체·장치·준비된 배치 목록, `web/scene.js`는 Three.js 장면과 끌기, `web/chart.js`는 그래프, `web/app.js`는 조작부 연결이다. 화면 코드에서 물리를 계산하지 않는다.

## 구현 방식

- 계산 간격은 1/240초, 기록 간격은 1/120초(최대 40초)다. 기록에는 자세·속도뿐 아니라 접촉 충격량 캐시도 담아 되감은 뒤 재개한 결과가 처음 계산과 정확히 같아야 한다.
- 페이지의 개발 노트(`src/wwwroot/index.html`의 `#dev-notes`)는 실제 구현을 설명한다. 렌더링·물리·배포 방식을 바꾸면 함께 고친다.
- 장치 치수를 바꿀 때는 `Design.Script`와 `Design.Colliders`를 함께 고친다. 화면은 `Lab.Deviation`으로 Sculta 정점과 충돌체의 차이를 표시하고 검사는 1.5 mm 미만을 요구한다.
- 물체의 질량·질량중심·관성은 GLB의 KHR_physics_rigid_bodies 값에서, 크기는 정점에서 읽는다. 숫자를 코드에 옮겨 적지 않는다.
- src/는 .NET 프로젝트, web/는 esbuild 브라우저 모듈, src/wwwroot/는 정적 화면·모형이다. npm ci --ignore-scripts → npm run build → npm test 후 필요시 npm start 로 /dotnetwasm-physics/를 확인한다. GitHub Actions는 검사된 artifacts/site/를 Jekyll 없이 Pages에 직접 게시한다. _framework 누락 금지.
- Three.js를 쓰는 앱 8개(moving, physics, goldberg, logistics, gripper, ct, vision, maker)는 `silk/`와 `scripts/renderers.mjs`를 똑같이 복사해 쓴다. 고치면 나머지 저장소에도 같은 내용을 반영한다. `createSwitch`는 `WebGLRenderer`를 만든 직후 호출하고, 화면은 `renderer.render` 대신 돌려받은 객체의 `render`로 그린다.
- `bridge.js`의 `VIEW`·`ITEM`·`LIGHT`·`MATERIAL` 크기와 필드 순서는 `Frame.cs`의 구조체와 같아야 한다. 좌표는 Three.js처럼 배정밀도로 계산하고 GPU에 넘길 때 한 번만 반올림한다. `npm test`가 두 렌더러의 픽셀을 비교한다.
- Silk.NET은 함수 포인터로 GL을 호출한다. 인자 형태가 새로운 GL 함수를 쓰면 `silk/Signatures.cs`에도 선언한다. 빠뜨리면 빌드는 되지만 브라우저에서 .NET 런타임이 중단된다.
- `silk/`는 네이티브 빌드라 `dotnet workload install wasm-tools --skip-manifest-update`가 필요하다. Actions도 같은 명령을 먼저 실행한다.
- 자산과 WASM은 상대 경로, 대량 자료는 픽셀별 호출 대신 버퍼로 일괄 전달한다. SimReady 원저작자 NVIDIA, codepawl 변환 출처, CC BY 4.0 링크 및 변경 내역을 유지한다.

## 기술적 한계

- 충돌체는 구·원통·원뿔대·직육면체 근사다. 양동이 손잡이와 안쪽 공간은 충돌하지 않고, 마찰·반발은 모든 접촉에 같은 값을 쓴다. 공기 저항은 없고 구름 저항 계수는 0.004다.
- 골프공 자료의 질량은 141.6 g이고 질량중심은 표면에 있어 기하 중심으로 바꿔 쓴다. 시소 판은 밀도 80 kg/m³의 1자유도 물체로 계산한다.
- GitHub Pages는 정적 호스팅이다. 서버, 교차 출처 격리 헤더, 공유 메모리에 의존하지 않는다. .NET은 단일 스레드로 실행하고 별도 Worker는 메시지로 통신한다. 사용자 자료는 브라우저 안에서만 처리한다.
- Silk.NET 렌더러는 점, 스키닝, 모프, 와이어프레임, 배경 텍스처, 점광원 그림자를 지원하지 않는다. 장면에 들어오면 안내 문구를 띄우고 Three.js로 돌아간다. Three.js의 `renderer.properties`와 `shadow` 내부 구조에 기대므로 Three.js 버전을 올리면 픽셀 비교부터 확인한다.
- WebGL 2 지원 브라우저가 필요하다. 변환된 모형과 단순화된 시뮬레이션은 실제 물체의 정밀 측정·판정을 대신하지 않는다.
