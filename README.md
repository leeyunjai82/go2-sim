# PiDog Web Simulator

브라우저에서 도는 로봇 3D 시뮬레이터. 로봇은 다섯 가지이며 형상과 기구학은 Unitree 공개 모델(BSD-3)을 사용합니다.

| 화면 이름 | 원본 모델 | 관절 | SDK 클라이언트 |
|---|---|---|---|
| **pidog** | Go2 (unitree_mujoco) | 12 | `go2` SportClient |
| **pion** | G1 29dof (unitree_ros) | 29 | `g1` LocoClient |
| **pion-r** | R1 (unitree_ros) | 26 | `r1` LocoClient |
| **pion-d** | G1-D (unitree_ros, 바퀴형) | 팔 14 + 허리 2 + 기둥 | `AgvClient` (`examples/agv_client.py`) |
| **pitron** | H2 (unitree_ros) | 31 | `h2` LocoClient |

클라이언트는 실기와 같은 `unitree_sdk2py` 코드(SportClient / VideoClient / MotionSwitcherClient, `rt/sportmodestate`, `rt/lowstate`, `rt/lowcmd`)를 쓰고, **설정(`--target sim|real`)만 바꾸면 실기로 갑니다.**

```
 [unitree_sdk2py 클라이언트] ──DDS(domain 1, lo)──▶ [bridge/pidog_sim_bridge.py] ──WebSocket──▶ [웹 시뮬레이터]
 [unitree_sdk2py 클라이언트] ──DDS(domain 0, eth)──▶ [실기]           ← 같은 코드, 설정만 변경
```

브라우저는 DDS(UDP 멀티캐스트)를 직접 쓸 수 없기 때문에 SDK 연동에는 로컬 브리지가 필요합니다. 브리지 없이 웹만 열어도 시나리오/자율 행동/수동 조종은 그대로 동작합니다.

## 바로 실행

### 1) 웹만 (GitHub Pages 또는 정적 서버)

```bash
cd web && python3 -m http.server 8000
```

`http://localhost:8000` 접속. GitHub Pages 배포는 `.github/workflows/pages.yml` 이 `web/` 을 올립니다 (저장소 Settings → Pages → Source 를 **GitHub Actions** 로 설정 필요, `main` 푸시 시 배포).

### 2) SDK 연동 (브리지)

Python 3.10 에서 테스트했습니다. (3.13 은 `cyclonedds==0.10.2` 휠이 없어 빌드 실패 확인)

```bash
git clone https://github.com/unitreerobotics/unitree_sdk2_python
pip install -e unitree_sdk2_python
pip install -r bridge/requirements.txt
```

```bash
python bridge/pidog_sim_bridge.py
```

브라우저에서 `http://localhost:8000/?bridge=ws://localhost:8765` 접속 (브리지가 `web/` 도 같이 서빙, localhost 접속 시 자동 연결).
GitHub Pages(https) 페이지에서 `ws://localhost:8765` 로 붙이는 것도 Chrome/Firefox 는 허용하지만, 브라우저 정책(로컬 네트워크 접근 권한 프롬프트, Safari 차단 등)에 따라 막힐 수 있어 로컬 서빙을 권장합니다.

### 3) 클라이언트 예제

```bash
cd examples
python 01_sport_basic.py                      # StandUp → Move → StopMove → Hello → StandDown
python 02_patrol_client.py --size 3 --laps 1  # rt/sportmodestate 오도메트리로 사각 순찰
python 03_camera_capture.py --count 3         # VideoClient.GetImageSample → JPEG 저장
python 04_detect_openvino.py --model yolov8n.onnx   # OpenVINO YOLOv8 사람 탐지 → StopMove + Hello
python 05_loco_basic.py --robot pion          # 휴머노이드: SetFsmId 1 → 4 → 501, SetVelocity, WaveHand (아래 '휴머노이드' 참고)
python 06_agv_basic.py                        # 바퀴형 pion-d: 전진/회전, 높이 기둥, 허리 (아래 '바퀴형' 참고)
```

실기로 전환:

```bash
python 01_sport_basic.py --target real --iface enp3s0
```

`examples/robot_config.py` 의 `TARGETS` 에서 domain/인터페이스를 관리합니다 (sim: domain 1 / `lo`, real: domain 0 / 로봇과 연결된 NIC). 실기 모드는 실행 전 안전 확인을 묻습니다.

### 4) 방향키 조종 (웹 UI → DDS → 시뮬/실기)

웹 패널의 **방향키 조종**(화면 방향키, 키보드 ↑↓←→ / WASD / QE)은 입력을 `SportClient.Move(vx, vy, vyaw)` 와 같은 요청(api_id 1008, parameter `{"x","y","z"}`)으로 만들어 20 Hz 로 보내고, 떼면 `StopMove`(1003)를 보냅니다. Sport API 버튼도 같은 경로를 탑니다.

- **시뮬 직접**(기본): 브리지 없이 브라우저 안 시뮬레이터에 전달합니다.
- **DDS 경유**: 텔레옵 릴레이를 실행하고 패널에서 `DDS 경유` 를 누르면, 요청이 실제 DDS `rt/api/sport/request` 로 나갑니다.

```bash
python bridge/pidog_teleop_relay.py                                # 시뮬 (pidog_sim_bridge.py 도 실행 중이어야 함)
```

```bash
python bridge/pidog_teleop_relay.py --target real --iface enp3s0   # 실기
```

릴레이 안전 장치: 속도 상한(기본 시뮬 vx 2.0 / vy 0.6 / wz 2.0, 실기 vx 0.6 / vy 0.4 / wz 1.0, `--max-vx` 등으로 변경), 데드맨(Move 가 0.5 s 끊기면 StopMove), 웹 연결 끊김 시 StopMove, 플립/점프 등 위험 API 거부(3203). 실기 연결 중에는 패널에 "실기 제어 중" 이 빨간색으로 표시됩니다. 실기에서는 `기립`(StandUp → BalanceStand) 후 이동하세요.

## 휴머노이드 (pion, pion-r, pitron)

시나리오 칸의 `로봇` 또는 `?robot=pidog|pion|pion-r|pion-d|pitron` 으로 고릅니다. 모든 시나리오가 같은 방식으로 동작하고, 지형 코스의 사다리만 건너뜁니다. SDK 로 조종할 때는 브리지도 같은 로봇으로 실행합니다 (다르면 연결을 끊음).

```bash
python bridge/pidog_sim_bridge.py --robot pion
```

```bash
python examples/05_loco_basic.py --robot pion
```

방향키를 DDS 로 보낼 때:

```bash
python bridge/pidog_teleop_relay.py --robot pion
```

**기립 순서** (`SetFsmId`, api 7101)

| 로봇 | 순서 | 비고 |
|---|---|---|
| pion | 1 `Damp` → 4 `StandUp` → **501** 밸런싱 | SDK `LocoClient.Start()` 는 500. 둘 다 받음 |
| pion-r | 누운 상태: 4 `StandUp`(관절 고정) → 701 `Lie2StandUp`(일어남) → **811** 밸런싱<br>거치대: 1 → 4 → 811 | SDK 번호 그대로. 눕기는 702 |
| pitron | 1 `Damp` → 4 `StandUp` → **703** 밸런싱 | SDK `LocoClient.Start()` 는 601. 둘 다 받음 |

`1` 은 관절 힘을 푸는 명령입니다. **서 있을 때 보내면 쓰러지므로** `기립` 버튼과 예제는 `GetFsmId` 를 먼저 읽고, 이미 서 있거나 상태를 모르면 `1` 을 보내지 않습니다. 실기는 거치대에 매단 상태에서 시작하세요.

> **702 는 로봇마다 뜻이 반대입니다.** pion(G1)은 누운 상태에서 일어나기, pion-r(R1)은 서 있다가 눕기입니다. 번호를 섞어 쓰지 마세요. pion-r 은 쪼그림(2)·앉기(3)가 SDK 에서 막혀 있어 시뮬도 `7302` 를 돌려줍니다.

pion-r 이 FSM 0·1 이면 매달려 있는지 누워 있는지 번호만으로 알 수 없으므로, DDS 경유 `기립` 버튼은 4 까지만 보내고 멈춥니다. 상태를 보고 701 또는 811 을 직접 누르세요.

| 요청 | 시뮬 동작 |
|---|---|
| `SetFsmId` 7101 | 0 ZeroTorque, 1 Damp, 2 Squat, 3 Sit, 4 StandUp, pion 500·501·702(누운 상태에서 일어남)·706(앉기/서기 전환), pion-r 701·702·811, pitron 601·703. 그 외 번호는 `7302` |
| `SetVelocity` 7105 | `{"velocity":[vx,vy,w],"duration":초}`. duration 이 지나면 정지. 서 있는 상태(500·501 / 811 / 601·703)에서만 걸음 |
| `SetTaskId` 7106 | 0 손 흔들기, 1 돌아서며 손 흔들기, 2 악수 내밀기, 3 악수 마침 |
| 기타 | `SetBalanceMode` 7102, `SetSwingHeight` 7103, `SetStandHeight` 7104, `SetSpeedMode` 7107, 조회 7001~7005, pitron `SetArmSdkStatus` 7109. pion-r 은 7001·7002·7101·7105·7106·7107 만 |
| `rt/arm_sdk` | 상체(허리·팔·머리) 관절 목표와 가중치(pion 29번, pitron 31번 칸의 `q`). pitron 은 `SetArmSdkStatus` 로 켜고 FSM 4·703 에서만. pion-r 은 가중치가 모터 칸이 아니라 `mode_pr`(0~100)이고 모터 칸도 띄엄띄엄 있음(`r1.h` 의 `joint_idx_in_idl`) |

PUB 토픽은 `rt/lowstate`(`unitree_hg` `LowState_`), `rt/odommodestate`, `rt/lf/odommodestate`(`SportModeState_`)입니다. 릴레이 상한은 시뮬 vx 1.8 / vy 0.5 / wz 1.5, 실기 vx 0.4 / vy 0.2 / wz 0.5 이고 `ZeroTorque` 는 거부합니다.

## 바퀴형 (pion-d)

두 바퀴로 움직이고 몸통이 기둥을 따라 오르내립니다. 넘어지지 않는 한 항상 서 있으므로 기립 순서가 없습니다.

```bash
python bridge/pidog_sim_bridge.py --robot pion-d
```

```bash
python examples/06_agv_basic.py
```

```bash
python bridge/pidog_teleop_relay.py --robot pion-d
```

| 통로 | 이름 | 내용 |
|---|---|---|
| RPC `agv` 1001 | `Move` | `{"vx","vy","vyaw"}`. 최대 ±1.5 m/s, ±0.6 rad/s. `vy` 는 무시됨 |
| RPC `agv` 1002 | `HeightAdjust` | `{"data": -1~1}`. 1 = 76.5 mm/s. 0 을 보내야 멈춤 |
| PUB | `rt/hispeed_state` | `Point32_`, `y` = 기둥 높이 m |
| PUB | `rt/lowstate`, `rt/waistpitchstate` | 팔 15~28, 허리 회전 12 / 허리 숙임 |
| SUB | `rt/lowcmd` | 팔 15~28, 허리 회전 12 의 관절 목표 (`mode` 1, `kp` > 0 인 것만) |
| SUB | `rt/waistpitchcmd` | `MotorCmd_`, 허리 숙임 −0.04~2.36 rad |

`unitree_sdk2_python` 에 AgvClient 가 없어 C++ 헤더(`g1_agv_client.hpp`)와 같은 요청을 보내는 `examples/agv_client.py` 를 넣었습니다. 화면에서는 방향키의 `올림`/`내림` 이 높이 기둥이고, 누르는 동안만 움직입니다. 릴레이 상한은 시뮬 1.5 m/s·0.6 rad/s, 실기 0.3 m/s·0.3 rad/s 이고 바퀴나 기둥 입력이 0.5 s 끊기면 둘 다 멈춥니다. 2.5 cm 넘는 턱은 넘지 못하므로 계단은 돌아가고, 지형 코스는 험지·슬라럼·외나무다리만 통과합니다.

## 시뮬레이터 기능

| 항목 | 내용 |
|---|---|
| 월드 | 약 150 × 120 m 산업단지: 물류창고(랙 10열, 하역장), 사무동, 컨테이너 야적장, 주차장, 탱크 설비, 공원, 외곽 펜스·정문, 충전 스테이션. 주/야간(가로등, 헤드라이트, 창문 조명) |
| 시나리오 | 야간 보안 순찰(침입자 무작위 출현 → 탐지·접근·경고·확보), 물류창고 이상 점검(화재/누유/낙하물, 작업자는 인가 인원), 공원 실종자 수색, 지형 코스, 세계 명소 투어, 자유 주행 |
| 자율 모드 | 대기(좌우 감시), 순찰(체크포인트 감시), 이동(미니맵 클릭/바닥 더블클릭), 추적·대응, 이상 확인, 복귀·충전(배터리 15% 미만 자동 복귀), 수동(방향키), SDK 외부 제어 |
| 텍스처 | `web/assets/textures/` 에 이미지를 넣으면 자동 적용 (없으면 코드 생성 텍스처). 목록·프롬프트는 [docs/asset_prompts.md](docs/asset_prompts.md) |
| 3D 모델 | 사람(애니메이션: 걷기·뛰기·대기·웅크림·쓰러짐, 손들기·손흔들기), 승용차 5종, 벤치는 CC0 모델 (`web/assets/models/`). 파일이 없으면 코드 생성 모델로 대체. 지게차는 코드 생성 모델 |
| 세계 명소 투어 | 명소 8곳(광화문, 첨성대, 이쓰쿠시마 도리이, 타지마할, 피라미드, 피사의 사탑, 에펠탑, 빅벤)의 축소 모형을 잇는 약 400 m 순환 코스. 도착하면 스탬프와 기념사진(저장 가능). 거리/속도/시간 표시. 자동, 방향키, SDK 모두 같은 방식으로 기록. `?scenario=tour` |
| 언어 | 상단 `EN`/`한국어` 버튼 또는 `?lang=ko\|en`. 선택은 저장됨. 문구는 `web/js/i18n.js` 표에 추가 |
| 화질 | `높음`: 요철(normal) 맵, 구석 음영(AO), 풍화 얼룩, 잔디 잎, 자동차 투명 코팅, 4096 그림자. `낮음`: 저사양·휴대폰용. 시나리오 칸의 `화질` 또는 `?quality=high\|low` 로 선택(기본은 자동). `높음` 에서 약 22 fps 미만이 계속되면 효과를 단계적으로 끔 |
| 물리 | Rapier 3D(WASM). 중력, 벽·난간·사람과 충돌, 콘·낙하 상자(동적 강체) 밀기/넘어뜨리기. 모서리에서 떨어지거나 세게 밀리면 넘어지고(동적 강체), `RecoveryStand` 또는 자동 복구(`AutoRecoverySet`)로 일어남. `?physics=0` 이면 2D 충돌로 동작 |
| 계단/경사 | 탱크 설비 북쪽 점검 데크(높이 1.05 m): 동쪽 계단 7단(단 0.15 m × 0.30 m), 북쪽 경사로(약 10°), 남쪽은 난간 없는 모서리. 사무동 정문 단상 계단 3단. 발 디딤 탐색(단 모서리 회피), 지형 기울기에 맞춘 몸체 자세, 계단 모드(감속·발 높이 11 cm). 보안 순찰 경로에 포함 |
| 지형 코스 | 사무동 남쪽 순환 코스 8구간: 험지(최대 9 cm) → 통나무 허들(8~14 cm) → 블록 밭(5~20 cm) → 틈 건너기(높이 30 cm, 틈 15/20/25 cm) → 시소(로봇 무게로 기울어짐) → 슬라럼 → 외나무다리(폭 50 cm, 높이 40 cm) → 사다리 탑(65°, 높이 1.5 m, 내려올 때는 계단). `지형 코스` 버튼으로 전체 또는 한 구간을 자율 통과, 방향키로 직접 통과도 가능 |
| 사다리 | 정면(±20°, 좌우 25 cm 이내)에서 전진 `Move` 를 주면 오르기 시작, 위에서 뒤로 `Move` 를 주면 후진으로 내려감. 최대 0.2 m/s, `StopMove` 또는 명령 끊김이면 그 자리에서 버팀, `Damp` 나 0.6 m/s 이상 밀림이면 떨어짐. 별도 API 없음 |
| 카메라 | 전방 카메라 PiP + 탐지 박스, `GetImageSample` 로 640×360 JPEG 제공 |
| 탐지 | 기본 탐지기는 **정답 기반 모델**(시야각·거리·가림·조도·노이즈 반영)이며 자동 대응도 이것으로 동작 |
| 실제 사물 인식 | `카메라 탐지` 칸에서 easydetect 를 켜면 카메라 영상을 브라우저 안에서 추론해 점선 박스로 표시 (`ed-n`, COCO 80종, WebGPU 또는 CPU). 정답 박스와 함께 또는 단독 표시, 선택은 저장됨. `?detect=sim\|both\|ai`. 실행 파일은 jsDelivr, 모델은 Hugging Face 에서 처음 한 번 내려받음 (영상은 외부로 보내지 않음) |
| 인식 모델 | `COCO 80종`: 공개 가중치 그대로, 640 px. `시뮬 학습 13종`: 이 시뮬 화면으로 추가 학습한 320 px 모델(사람, 차량, 화재, 누유, 낙하물, 명소 8곳). `?model=coco\|sim` |

내장 자율 행동도 `robot.sport(API_ID, param)` 만으로 로봇을 움직입니다. 즉 SportClient(휴머노이드는 LocoClient)를 쓰는 클라이언트와 같은 명령 경로입니다. SDK 명령이 들어오면 자동으로 "SDK 외부 제어" 모드로 바뀌어 내장 행동과 충돌하지 않습니다.

## 브리지가 제공하는 DDS 인터페이스 (pidog)

| 종류 | 이름 | 비고 |
|---|---|---|
| RPC | `sport` (rt/api/sport/request·response) | `sport_api.py` 의 API ID 전부 등록. 플립/점프/물구나무 등은 `3203`(API_NOT_IMPL) 반환 |
| RPC | `videohub` | `GetImageSample` (1001) → JPEG 바이너리 |
| RPC | `motion_switcher` | CheckMode / SelectMode / ReleaseMode |
| PUB | `rt/sportmodestate`, `rt/lf/sportmodestate` | 기본 50 Hz / 10 Hz (`--rate`, `--lf-rate`) |
| PUB | `rt/lowstate` | 모터 12개 q/dq/tau_est, IMU, foot_force, bms soc |
| SUB | `rt/lowcmd` | ReleaseMode 상태에서만 반영, 관절 위치(q, kp>0)만 사용 |

참고: `unitree_sdk2py` 의 `Server._RegistBinaryHandler` 는 내부 집합을 dict 로 초기화해 `.add()` 에서 예외가 납니다. 브리지에서 set 으로 교체해 사용합니다.

## 실기와 다른 점 / 확인 필요

- **보행은 기구학 모델 + 물리 충돌.** 몸체는 속도 명령을 적분하고, 충돌·밀기는 Rapier 캐릭터 컨트롤러(몸통 높이 원기둥), 다리는 trot 보행 + IK + 발 디딤 지형 탐색. 관절 토크로 균형을 잡는 동역학 보행이 아니므로 미끄러짐·발 헛디딤은 없음. 넘어진 뒤에만 몸 전체가 동역학 강체(약 15 kg 상자 2개)로 바뀜. 토크(`tau_est`)와 `foot_force` 는 정적 추정치이며 단위는 실기와 다를 수 있음.
- **휴머노이드 보행도 기구학 모델.** 몸통은 속도 명령을 적분하고 발은 디딤 위치를 계획해 6자유도 다리 IK 로 맞춥니다. 균형 제어를 검증하는 용도로 쓸 수 없고, 전신 `rt/lowcmd` 는 받지 않습니다. `rt/lowstate` 의 `tau_est` 는 0 입니다.
- **pion 501, pitron 703 은 SDK 의 `LocoClient` 에 없는 번호입니다.** 703 은 `h2_arm_sdk_dds_example.py` 에만 나옵니다. 시뮬은 500·501, 601·703 을 같은 보행 상태로 다루며, 실기에서의 차이와 펌웨어별 지원 여부는 확인 필요.
- **pion-r 의 811·701·702 는 SDK 번호 그대로입니다.** pion 501, pitron 703 처럼 실제 운용에서 쓰는 밸런싱 번호가 따로 있는지는 확인 필요. 오른팔꿈치는 URDF 한계가 왼쪽과 같지만 SDK 예제는 부호가 반대인 −1.57 을 보내므로 실기의 부호도 확인 필요. 누워 있는 자세(등을 대고 다리를 폄)와 일어나는 시간은 시뮬 값.
- **pion-d 는 앞뒤 흔들림이 없는 단순 모델입니다.** 기둥을 올리고 달릴 때 넘어지는지는 시뮬로 판단할 수 없습니다. 넘을 수 있는 턱(2.5 cm), 명령이 끊겼을 때 정지 시간(1 s), 가속도, 팔 기본 자세는 시뮬 값. `rt/hispeed_state` 의 `x`·`z` 뜻, `rt/lowcmd` 14번(허리 숙임)과 `rt/waistpitchcmd` 중 무엇이 우선인지, 주행거리계 토픽 유무는 확인 필요. 카메라는 URDF 장착각(아래로 약 48°) 대신 앞을 보게 했고, `넘어짐 복구` 는 사람이 세워 주는 동작이라 실기에는 없습니다.
- pion 카메라: 위치는 URDF 의 `d435_link` 이지만, URDF 장착각은 아래로 약 47.6° 입니다. 시뮬은 앞을 보도록 약 10° 로 바꿨으므로 **실기 영상과 화각이 다릅니다.** pitron 카메라의 실제 화각과 `videohub` 서비스 제공 여부도 확인 필요.
- 휴머노이드의 `SetSpeedMode` 상한(1.0/2.0/2.7/3.0 m/s, 시뮬은 2.4 m/s 까지), `SetStandHeight` 중간값의 단위, 넘어짐 기준(1.1 m/s), pitron 이 누운 상태에서 일어나는 API(시뮬은 `StandUp`), 주행거리계 토픽 이름은 확인 필요.
- 휴머노이드의 시선 돌리기(대기 중 좌우 감시)와 자동 복구는 SDK 요청이 없는 시뮬 전용 동작.
- **사다리 등반은 시뮬 전용 동작.** 발이 가로대에서 미끄러지지 않는다고 가정한 기구학 모델입니다. 실기 Go2 의 발은 점 접촉 고무발이라 사다리를 오를 수 있다고 볼 근거가 없으므로, 실기를 사다리에 올리지 마십시오. 실기에 같은 `Move` 를 보내면 등반이 아니라 그대로 전진합니다.
- 지형 코스의 치수(허들·블록 높이, 틈 폭, 시소, 다리 폭)와 구간별 감속도 시뮬 값. 실기 통과 가능 여부는 확인 필요.
- 계단 오르기 한계(단 높이 0.15 m, 몸 중심 대비 0.35 m 이내 디딤), 넘어짐 기준(낙차 0.5 m, 옆 밀기 1.2 m/s), 자동 복구 기본값(켜짐)은 시뮬 값. 실기 Go2 의 계단 성능·넘어짐 판정·`AutoRecoverySet` 기본값은 확인 필요. 넘어진 동안 시뮬은 `RecoveryStand`/`Damp`/`StopMove`/설정 API 만 받음 (실기 동작 확인 필요).
- **SLAM 아님.** 내장 순찰/이동은 월드 형상에서 만든 기지(旣知) 점유 격자(0.5 m) + A*, 위치는 시뮬 정답 좌표. SDK 쪽 `position` 은 실기처럼 출발점 기준 오도메트리로 쓰면 됨.
- `Move` 명령 유지 시간 1.0 s 후 정지(시뮬 설정값). 실기 동작은 펌웨어 확인 필요 — 예제와 방향키는 20 Hz 로 계속 송신.
- 시뮬 속도: 방향키 전진 1.2 m/s(Shift 1.9), 순찰 1.5 m/s, 추적 2.6 m/s, SpeedLevel 0/1 상한 2.0/3.0 m/s. 실기 최고 속도와 권장 범위는 확인 필요. 실기 릴레이 상한(0.6 m/s)은 첫 시험용 보수값.
- `StandUp` 뒤 `Move` 는 시뮬에서 자동으로 보행 전환. 실기에서는 `BalanceStand` 후 `Move` 권장.
- `SportModeState.mode` 값 표(0 idle, 1 balanceStand, 3 locomotion, 5 lieDown, 6 jointLock, 7 damping, 8 recoveryStand, 10 sit)는 Unitree 문서 기준이며 펌웨어별 차이 확인 필요.
- 전방 카메라 장착 위치·FOV(수평 90°)·해상도(640×360), 속도 한계, 상태 발행 주기는 근사/시뮬 값. 실기 사양 확인 필요.
- 실기 유선 연결 시 PC IP 를 로봇과 같은 192.168.123.x 대역으로 고정 (정확한 IP 는 Unitree Go2 문서 확인).
- 브라우저 탭이 백그라운드로 가면 시뮬 루프가 멈춥니다. SDK 테스트 중에는 창을 띄워 두세요.

## 실기 미검증

시뮬 환경에서 위 예제와 MotionSwitcher/lowcmd 경로, Unitree 의 `g1_arm7_sdk_dds_example.py`·`h2_arm_sdk_dds_example.py`(domain 만 변경), pion-r·pion-d 의 팔 제어 메시지(C++ 예제와 같은 내용)를 실제 `unitree_sdk2py` + CycloneDDS 로 검증했습니다. 실기에서는 아직 실행하지 않았습니다.

## 구조

```
web/                    GitHub Pages 로 배포되는 시뮬레이터 (빌드 없음, three.js r170 동봉)
  js/robots.js          로봇 선택
  js/robot.js           pidog: 기구학(FK/IK), trot 보행, 발 디딤/지형 자세, 넘어짐·복구, Sport API 상태기계
  js/humanoid.js        pion, pion-r, pitron: 다리 IK, 이족 보행, 넘어짐·복구, Loco API 상태기계
  js/agv.js             pion-d: 바퀴 구동, 높이 기둥, 허리·팔, AgvClient API
  js/physics.js         물리 엔진 (Rapier): 정적 충돌체, 동적 소품, 캐릭터 컨트롤러, 넘어짐 강체
  js/i18n.js            화면 한/영 전환
  js/tour.js            세계 명소 투어 시나리오, 표시줄, 기념사진
  js/tour_world.js      투어 코스 월드 (도로, 배치)
  js/landmarks.js       명소 모형 (코드로 생성, 외부 파일 없음)
  js/gfx.js             화질 설정 (높음/낮음)
  js/post.js            후처리: 구석 음영, 톤매핑
  js/foliage.js         나무/덤불/잔디
  js/course.js          지형 코스 (장애물, 시소, 사다리) 형상과 구간 경로
  js/world.js           월드, 지형(데크/계단/경사로) 높이, 충돌/가림 판정, 점유 격자
  js/nav.js             A* + 경로 추종 (출력 = Move(vx, vy, vyaw))
  js/perception.js      전방 카메라 렌더/JPEG, 시뮬 탐지기
  js/ai.js              실제 사물 인식 (easydetect) 제어, 박스 표시
  js/ai_worker.js       인식 추론 Worker (ONNX Runtime Web)
  js/behavior.js        자율 행동
  js/scenarios.js       시나리오
  js/agents.js          사람/이상 상황 객체
  js/bridge.js          브리지 WebSocket 클라이언트
  js/teleop.js          방향키 조종 (SportClient 요청 형식, 시뮬 직접 / DDS 릴레이)
  js/textures.js        외부 텍스처 이미지 로더
  js/models.js          외부 3D 모델(CC0) 로더: 사람/차량/벤치
  assets/textures/      텍스처 이미지 (선택, docs/asset_prompts.md)
  assets/models/        3D 모델 (CC0, 출처는 assets/models/LICENSES.md)
bridge/pidog_sim_bridge.py    DDS ↔ WebSocket 브리지 (시뮬 쪽 서버)
bridge/pidog_teleop_relay.py  방향키 릴레이 (WebSocket → DDS SportClient, 시뮬/실기)
docs/asset_prompts.md   텍스처 이미지 생성 프롬프트와 저장 위치
examples/               unitree_sdk2py 클라이언트 예제 (실기 동일 코드)
tools/convert_meshes.py unitree_mujoco Go2 OBJ → GLB 변환 (원본 제품 글자 제거, PiDog 명판 추가)
tools/convert_humanoid.py  unitree_ros URDF/STL → GLB + JSON 변환 (pion, pion-r, pion-d, pitron)
tools/make_dataset.js   시뮬 화면으로 인식 학습 데이터 만들기 (정답 박스 자동)
tools/train_sim_model.py  easydetect 추가 학습 → 웹용 ONNX (CPU 가능)
```

메시 재생성:

```bash
git clone https://github.com/unitreerobotics/unitree_mujoco
python tools/convert_meshes.py unitree_mujoco/unitree_robots/go2/assets web/assets/pidog.glb
```

```bash
git clone https://github.com/unitreerobotics/unitree_ros
python tools/convert_humanoid.py pion unitree_ros/robots web/assets
```

## 라이선스 고지

- pidog 메시·기구학 파라미터: unitree_mujoco (BSD-3-Clause, `web/assets/LICENSE-unitree_mujoco.txt`)
- pion, pion-r, pion-d, pitron 메시·기구학 파라미터: unitree_ros (BSD-3-Clause, `web/assets/LICENSE-unitree_ros.txt`). 면 수를 줄이고 제조사 로고 부품을 뺐음
- 시뮬 학습 인식 모델 `web/assets/models/pidog-sim-ed-n-320.onnx`: easydetect `ed-n`(Apache-2.0) 을 시뮬 화면으로 추가 학습
- three.js r170 (MIT, `web/vendor/three/LICENSE`)
- Rapier 3D `@dimforge/rapier3d-compat` 0.21.0 (Apache-2.0, `web/vendor/rapier/LICENSE`)
- easydetect `ed-n` (Apache-2.0, D-FINE COCO 가중치. COCO 주석 CC BY 4.0), ONNX Runtime Web 1.30.0 (MIT): 저장소에 포함하지 않고 실행 시 내려받음
- 재질 사진: Poly Haven, ambientCG — 모두 CC0 (`web/assets/textures/LICENSES.md`)
- 3D 모델: Quaternius Animated Human, Rgsdev Free Low Poly Vehicles Pack, Poly Haven Painted Wooden Bench — 모두 CC0 (`web/assets/models/LICENSES.md`)
- YOLOv8 가중치는 포함하지 않음 (AGPL-3.0)
