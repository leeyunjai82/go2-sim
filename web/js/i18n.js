// 한국어/영어 화면 전환.
// 시뮬 내부 문구(로그, 상태, 이름)는 항상 한국어로 두고 화면에 표시될 때만 번역한다.
// 그래서 이미 쌓인 로그도 즉시 바뀌고, SDK/DDS 로 나가는 데이터는 언어와 무관하다.
// 새 문구를 추가하면 아래 EN 표에 한 줄 추가한다. {} = 아무 값(다시 번역), {n} = 숫자.
const EN = {
  // ---- 앞머리 [..] 는 다른 규칙보다 먼저 떼어 낸다 (위에 있는 규칙이 우선)
  '[시뮬] 침입자 출현 ({}) — 로봇에게는 보이지 않는 정보': '[Sim] Intruder appeared ({}) — not known to the robot',
  '[{}] ': '[{}] ', '[{}] {}': '[{}] {}',
  // ---- 상단/도움말/패널
  '추적 시점': 'Follow', '자유 시점': 'Free', '탑뷰': 'Top', '도움말': 'Help', '닫기': 'Close',
  '모델': 'Model', '사람': 'Person', '차량': 'Car', 'COCO 80종 (사람, 자동차, 벤치 등)': 'COCO, 80 classes (person, car, bench...)', '시뮬 학습 13종 (명소, 화재, 누유 등)': 'Trained on the sim, 13 classes (landmarks, fire, spill...)',
  'easydetect ed-n 시뮬 학습 · {}': 'easydetect ed-n sim-trained · {}',
  '카메라 탐지': 'Camera detection', '시뮬 정답 (실선)': 'Sim ground truth (solid)', '둘 다 (정답 실선 + AI 점선)': 'Both (truth solid, AI dashed)',
  'easydetect AI 인식만 (점선)': 'easydetect AI only (dashed)',
  'easydetect 를 처음 켤 때 약 30~45 MB 를 내려받습니다': 'Downloads about 30-45 MB the first time easydetect is turned on',
  '추적·현장 확인 같은 자동 대응은 어느 것을 골라도 시뮬 정답으로 동작합니다.': 'Auto-respond (track, inspect) always uses the sim ground truth, whichever you choose.',
  '실선: 시뮬이 이미 아는 위치로 만든 박스입니다. AI 가 아니며 거리·가림·어두움에 따라 놓치는 것만 흉내 냅니다.': 'Solid: boxes made from positions the sim already knows. Not AI; it only imitates misses caused by distance, occlusion and darkness.',
  '실선(정답)과 점선(AI)을 겹쳐, AI 가 놓치거나 틀린 것을 비교합니다.': 'Overlays solid (truth) and dashed (AI) boxes so you can see what the AI missed or got wrong.',
  '점선: AI 가 카메라 영상만 보고 찾은 박스입니다. 실기에 가장 가까운 화면입니다.': 'Dashed: boxes the AI found from the camera image alone. This is closest to a real robot.',
  'easydetect 준비 중...': 'Preparing easydetect...', 'easydetect 모델 내려받는 중 {n}%': 'Downloading the easydetect model {n}%',
  'easydetect 를 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 선택하세요.': 'Could not load easydetect. Check the internet connection and select it again.',
  '정답 표시(디버그)': 'Show ground truth (debug)', '조작': 'Controls', 'SDK 연결': 'SDK connection',
  'PiDog 모델 로딩 중...': 'Loading PiDog model...', '초기화 실패: {}': 'Initialization failed: {}',
  '시나리오': 'Scenario', '시작 / 리셋': 'Start / Reset', '야간': 'Night', '화질': 'Quality', '높음': 'High',
  '낮음 (저사양·휴대폰)': 'Low (weak PC, phone)', '바꾸면 화면을 새로 불러옵니다': 'Changing this reloads the page',
  '자율 모드': 'Autonomy', '(온보드 행동)': '(onboard behavior)', '대기': 'Idle', '순찰': 'Patrol', '복귀·충전': 'Dock',
  '수동': 'Manual', 'SDK 외부 제어': 'SDK control', '탐지 시 자동 대응 (추적/현장 확인)': 'Auto-respond to detections (track / inspect)',
  '({} 와 동일 ID)': '(same IDs as {})', '속도 단계': 'Speed setting',
  '로봇': 'Robot', 'pidog (4족)': 'pidog (quadruped)', 'pion (휴머노이드)': 'pion (humanoid)', 'pitron (대형 휴머노이드)': 'pitron (full-size humanoid)', 'pion-r (소형 휴머노이드)': 'pion-r (small humanoid)', 'pion-d (바퀴형 휴머노이드)': 'pion-d (wheeled humanoid)',
  '물리': 'Physics', '(Rapier · 중력/충돌/계단/넘어짐)': '(Rapier · gravity, collisions, stairs, falls)',
  '밀기 약': 'Push light', '밀기 강': 'Push hard', '데크 계단': 'Deck stairs', '지형 코스': 'Terrain course',
  '옆에서 약하게 밀기: 몇 걸음 밀려남': 'Light push from the side: staggers a few steps',
  '옆에서 세게 밀기: 넘어짐': 'Hard push from the side: falls over',
  '계단 7단으로 점검 데크(높이 1.05 m)에 올라감': 'Climb 7 steps to the inspection deck (1.05 m high)',
  '지형 코스 구간': 'Terrain course section', '전체 코스': 'Full course',
  '넘어지면 자동 복구 (AutoRecoverySet)': 'Recover automatically after a fall (AutoRecoverySet)',
  '넘어지면 자동 복구 (시뮬 전용)': 'Recover automatically after a fall (sim only)',
  '방향키 조종': 'Arrow-key control', '({} 과 같은 요청)': '(same requests as {})',
  '좌회전 (← / A)': 'Turn left (← / A)', '전진 (↑ / W)': 'Forward (↑ / W)', '우회전 (→ / D)': 'Turn right (→ / D)',
  '왼쪽 게걸음 (Q)': 'Strafe left (Q)', '오른쪽 게걸음 (E)': 'Strafe right (E)', '후진 (↓ / S)': 'Backward (↓ / S)',
  '기립': 'Stand', '엎드림': 'Lie', '앉기': 'Sit', '쪼그림': 'Squat', '공통': 'Common', '4족 전용': 'Quadruped only', '휴머노이드 전용': 'Humanoid only', '밸런싱': 'Balance', '인사': 'Hello',
  '넘어짐 복구': 'Recover', '정지': 'Stop', '힘 풀기': 'Damp', '앉기 해제': 'Rise', '기지개': 'Stretch', '춤': 'Dance', '보행 시작': 'Start walking', '앉기/서기 전환': 'Squat/stand toggle',
  '돌아서 인사': 'Turn and wave', '악수': 'Shake hand', '악수 끝': 'End shake', '높게 서기': 'High stand', '낮게 서기': 'Low stand',
  '관절만 고정했습니다. 누워 있으면 넘어짐 복구(701), 거치대에 매달려 있으면 밸런싱(811)을 누르세요': 'Joints are locked only. Press Get up (701) if it is lying down, or Balance (811) if it hangs on a stand',
  '눕기': 'Lie down', '지원 안 함': 'not supported', '항상 서 있음': 'always upright', '필요 없음': 'not needed', '시뮬 전용': 'sim only', '바퀴형 전용': 'Wheeled only', '사람 도움': 'a person to lift it',
  '기둥 올림': 'Column up', '기둥 내림': 'Column down', '기둥 정지': 'Column stop', '올림': 'Up', '내림': 'Down', '허리 숙임': 'Bend waist', '허리 펴기': 'Straighten',
  '기둥 올림 ({})': 'Column up ({})', '기둥 내림 ({})': 'Column down ({})', '{}: 릴레이로 보내지 않는 동작 (화면의 시뮬에만 적용)': '{}: not sent through the relay (applies only to the sim on screen)',
  '관절 힘이 빠집니다. 서 있으면 쓰러집니다': 'Joints go limp. A standing robot will fall down', '빠르게 (Shift)': 'Fast (Shift)',
  '누르는 동안 Move 20 Hz, 떼면 StopMove. 키보드 ↑↓←→ / WASD / QE.': 'Hold: Move at 20 Hz. Release: StopMove. Keys: ↑↓←→ / WASD / QE.',
  'pidog_teleop_relay.py 주소': 'Address of pidog_teleop_relay.py', 'DDS 경유': 'Via DDS', '직접으로': 'Direct',
  '상태': 'Status', 'SDK 브리지': 'SDK bridge', '연결': 'Connect', '끊기': 'Disconnect', '이벤트 로그': 'Event log', '지우기': 'Clear',
  // ---- 연결 상태
  '연결 안 됨': 'Not connected', '연결 시도 중...{}': 'Connecting...{}', '연결됨 {}': 'Connected {}',
  '경로: 시뮬 직접 (브라우저 내부)': 'Route: direct to sim (inside the browser)',
  '릴레이 연결 시도 중...{}': 'Connecting to relay...{}', '경로: DDS 경유 → {} (domain {}, {})': 'Route: via DDS → {} (domain {}, {})',
  '실기': 'real robot', '시뮬': 'sim',
  '릴레이 연결 실패 — pidog_teleop_relay.py 실행 여부/주소 확인': 'Relay connection failed — check that pidog_teleop_relay.py is running and the address is correct',
  '다른 조종기가 이미 연결되어 있음': 'Another controller is already connected',
  '텔레옵 릴레이 연결 끊김 — 경로를 시뮬 직접으로 전환': 'Teleop relay disconnected — switched to direct sim route',
  '텔레옵 릴레이 연결: target={} ({}) domain={} iface={} · 상한 vx {} vy {} wz {}': 'Teleop relay connected: target={} ({}) domain={} iface={} · limits vx {} vy {} wz {}',
  '{}의 로봇({})과 화면의 로봇({})이 달라 연결을 끊었습니다. --robot {} 로 다시 실행하세요': 'Disconnected: the robot in {} ({}) differs from the one on screen ({}). Run it again with --robot {}',
  '릴레이': 'the relay', '브리지': 'the bridge', '이미 서 있음 (FSM {})': 'Already standing (FSM {})',
  'DDS 응답: api {} code {}': 'DDS response: api {} code {}', '릴레이: {}': 'Relay: {}',
  '연결 실패 — 브리지 실행 여부/주소 확인': 'Connection failed — check that the bridge is running and the address is correct',
  '브리지 연결 끊김': 'Bridge disconnected', '브리지 연결됨 ({} v{}) — DDS 클라이언트 명령을 받습니다': 'Bridge connected ({} v{}) — accepting commands from DDS clients',
  'SDK 클라이언트 명령 수신({}) → 외부 제어 모드로 전환': 'SDK client command received ({}) → switched to SDK control',
  // ---- 상태 표시
  '위치': 'location', '배터리 {n}% (충전 중)': 'Battery {n}% (charging)', '배터리 {n}% ': 'Battery {n}% ', '배터리 {n}%': 'Battery {n}%',
  '물리 엔진 없음 (간이 충돌)': 'No physics engine (simple collisions)', '복구 중...': 'Recovering...',
  '넘어짐 — {} 대기': 'Fallen — waiting for {}', '넘어지는 중': 'Falling',
  '넘어짐 — 자동 복구 대기': 'Fallen — waiting for auto recovery',
  '지면 {n} m': 'Ground {n} m', '사다리 등반 (가로대 {n}/{n})': 'Climbing ladder (rung {n}/{n})',
  '{} (감속 {n} m/s, 발 높이 {n} cm)': '{} (slowed to {n} m/s, foot lift {n} cm)', '충돌': 'blocked',
  '이동': 'Go to', '추적·대응': 'Track', '이상 확인': 'Inspect', '수동 조종': 'Manual',
  '넘어짐 — {} 필요 (자동 복구 꺼짐)': 'Fallen — {} needed (auto recovery is off)', '관절 힘 풀림 — {} 필요': 'Joints released — {} needed',
  '누른 자세 유지 중 — 방향키를 누르면 일어섭니다': 'Holding the chosen posture — press an arrow key to stand up',
  'SDK 클라이언트 명령 대기/수행': 'Waiting for / running SDK client commands',
  '방향키/WASD 이동 · QE 게걸음 · Shift 빠르게 · Space 정지': 'Arrows/WASD move · QE strafe · Shift fast · Space stop',
  '기립 중...': 'Standing up...', '제자리 경계 (좌우 감시)': 'On guard (looking left and right)',
  '체크포인트 {n}/{n} 감시 중': 'Watching at checkpoint {n}/{n}', '순찰: 체크포인트 {n}/{n} 이동 ({})': 'Patrol: heading to checkpoint {n}/{n} ({})',
  '목표 ({n}, {n}) 이동 중': 'Moving to target ({n}, {n})',
  '{n}/{n} {} 시작점으로 이동': '{n}/{n} {}: going to start', '{n}/{n} {} 등반 중': '{n}/{n} {}: climbing', '{n}/{n} {} 통과 중': '{n}/{n} {}: crossing',
  '충전 중 {n}%': 'Charging {n}%', '충전 스테이션으로 복귀 중': 'Returning to charging station',
  '{} 접근 중 ({n} m)': 'Approaching {} ({n} m)', '{} 대응 중': 'Responding to {}', '{} 현장 확인 중': 'Inspecting {}',
  '실종자 곁에서 대기 (구조 요청됨)': 'Staying with the missing person (rescue requested)',
  '침입자 확보 — 보안요원 인계 대기': 'Intruder secured — waiting to hand over to security',
  // ---- 로그
  '사다리 오르기 시작': 'Started climbing the ladder', '사다리 내려가기 시작': 'Started climbing down the ladder',
  '사다리 위 도착': 'Reached the top of the ladder', '사다리 아래 도착': 'Reached the bottom of the ladder',
  '로봇 넘어짐 ({n}, {n}) — {} 필요': 'Robot fell at ({n}, {n}) — {} needed',
  '넘어짐 복구 시작 ({})': 'Fall recovery started ({})', '넘어짐 복구 완료 → 기립': 'Fall recovery complete → standing',
  '시나리오 시작: {}': 'Scenario started: {}', '자율 모드: {}': 'Autonomy: {}',
  '침입자 탐지! {n}% · {n} m · ({n}, {n}) {}': 'Intruder detected! {n}% · {n} m · ({n}, {n}) {}',
  '요구조자 탐지! {n}% · {n} m · ({n}, {n}) {}': 'Missing person detected! {n}% · {n} m · ({n}, {n}) {}',
  '{} 확인 — 인가 인원, 경보 없음': '{} identified — authorized, no alarm',
  '이상 탐지: {} · {n} m · ({n}, {n}) {}': 'Anomaly detected: {} · {n} m · ({n}, {n}) {}',
  '현장 확인: {} ({n}, {n}) — 관제 보고': 'On site: {} ({n}, {n}) — reported to control',
  '{} 확보 (투항)': '{} secured (surrendered)', '{} 확인 완료': '{} checked',
  '외력: 옆에서 {n} m/s 로 밀기 → {}': 'External push from the side at {n} m/s → {}', '넘어짐': 'Falls', '밀려남': 'staggered', '변화 없음': 'no effect',
  "화면이 느려 효과를 줄였습니다. 화질을 '낮음' 으로 바꾸면 더 빨라집니다": "Effects were reduced because rendering is slow. Set Quality to 'Low' to go faster",
  '배터리 부족({n}%) — 충전 스테이션 복귀': 'Low battery ({n}%) — returning to charging station',
  '경로 없음: 체크포인트 {n} 건너뜀': 'No path: skipping checkpoint {n}', '목표 지점까지 경로가 없습니다': 'No path to the target', '목표 지점 도착': 'Arrived at the target',
  '코스 {n}/{n} {}: 통과 {n} s': 'Course {n}/{n} {}: passed in {n} s', '코스 {n}/{n} {}: 건너뜀 (이 로봇은 지나갈 수 없음)': 'Course {n}/{n} {}: skipped (this robot cannot pass it)', '코스 {n}/{n} {}: 실패, 다음 구간으로': 'Course {n}/{n} {}: failed, moving on',
  '지형 코스 종료: {n}/{n} 구간 통과, 넘어짐 {n}회, {n} s': 'Terrain course finished: {n}/{n} sections passed, falls: {n}, {n} s',
  '충전 완료 — 순찰 재개': 'Charging complete — resuming patrol', '충전 스테이션 경로 없음': 'No path to the charging station',
  '충전 스테이션 도킹 — 충전 시작': 'Docked at the charging station — charging started',
  '{} 시야에서 놓침 — 이전 임무 복귀': 'Lost sight of {} — returning to previous task', '{} 까지 경로 없음': 'No path to {}',
  '{}에게 경고 동작(Hello) 수행': 'Performed warning gesture (Hello) at {}', '보안요원 인계 완료 — 순찰 복귀': 'Handed over to security — resuming patrol',
  '점검 완료: 이상 {n}건 모두 발견': 'Inspection complete: all {n} anomalies found',
  '실종자 발견! 소요 {n} s, 위치 ({n}, {n})': 'Missing person found! Took {n} s, at ({n}, {n})',
  // ---- 시나리오
  '야간 보안 순찰': 'Night security patrol', '물류창고 이상 점검': 'Warehouse inspection', '실종자 수색 (공원)': 'Missing person search (park)',
  '지형 코스 (장애물·사다리)': 'Terrain course (obstacles, ladder)', '자유 주행 (주간)': 'Free drive (day)',
  '야간에 단지 외곽과 창고 내부를 순찰합니다. 침입자가 무작위로 나타나며, 탐지 시 접근·경고(Hello)·확보 순서로 대응합니다.':
    'Patrols the site perimeter and warehouse at night. Intruders appear at random; when one is detected, the robot approaches, warns (Hello) and secures.',
  '창고 랙 통로를 지그재그로 점검합니다. 화재·누유·낙하물이 무작위 위치에 배치되며 작업자(인가 인원)는 경보 대상이 아닙니다.':
    'Zigzags through the warehouse aisles. Fires, oil spills and fallen boxes are placed at random; workers are authorized and raise no alarm.',
  '공원 녹지에 실종자가 앉아 있습니다. 지그재그 수색 경로로 탐색하고, 발견하면 접근해 곁에서 대기합니다.':
    'A missing person is sitting somewhere in the park. The robot searches in a zigzag, then approaches and stays with the person.',
  '험지, 허들, 블록, 틈, 시소, 슬라럼, 외나무다리, 사다리 탑을 차례로 통과합니다. 수동으로 바꿔 직접 지나갈 수도 있습니다. 사다리는 정면으로 다가가면 오르기 시작합니다.':
    'Crosses rough ground, hurdles, blocks, gaps, a seesaw, a slalom, a narrow beam and a ladder tower. Switch to Manual to drive it yourself. Walk straight at the ladder to start climbing.',
  '이벤트 없이 단지를 자유롭게 조종하거나 SDK 클라이언트를 연결해 테스트합니다. 작업자 몇 명이 돌아다닙니다.':
    'Drive around the site with no events, or connect an SDK client for testing. A few workers walk around.',
  '침입자 출현': 'Intruders', '탐지': 'Detected', '확보': 'Secured', '평균 탐지 소요': 'Avg. detection time', '이상 발견': 'Anomalies found',
  '완료': 'Done', '점검 중': 'Inspecting', '발견': 'Found', '수색 중': 'Searching', '경과': 'Elapsed', '통과': 'Passed', '시간': 'Time', '모드': 'Mode', '자유': 'Free',
  // ---- 세계 명소 투어
  '세계 명소 투어': 'World landmarks tour',
  '세계 명소 8곳의 축소 모형을 잇는 순환 코스입니다. 명소마다 스탬프와 기념사진을 모읍니다. 수동으로 바꿔 방향키로 달리거나 SDK 로 조종해도 똑같이 기록됩니다.':
    'A loop course past scale models of 8 world landmarks. Collect a stamp and a souvenir photo at each one. Driving with the arrow keys (Manual) or the SDK is recorded the same way.',
  '거리': 'Distance', '속도': 'Speed', '스탬프': 'Stamps', '다음 명소': 'Next', '완주': 'Finished', '결승선': 'Finish line', '사진 저장': 'Save photo', '관광 코스': 'Tour course',
  '{} 관람 중': 'Viewing {}', '{}(으)로 달리는 중': 'Running to {}', '스탬프 획득: {} ({n}/{n})': 'Stamp collected: {} ({n}/{n})',
  '명소 발견: {} · {n} m': 'Landmark spotted: {} · {n} m', '완주! {n} km, {}': 'Finished! {n} km, {}',
  '광화문': 'Gwanghwamun', '첨성대': 'Cheomseongdae', '이쓰쿠시마 도리이': 'Itsukushima Torii', '타지마할': 'Taj Mahal', '피라미드': 'Great Pyramid', '피사의 사탑': 'Leaning Tower of Pisa', '에펠탑': 'Eiffel Tower', '빅벤': 'Big Ben',
  '대한민국 서울': 'Seoul, Korea', '대한민국 경주': 'Gyeongju, Korea', '일본 히로시마': 'Hiroshima, Japan', '인도 아그라': 'Agra, India', '이집트 기자': 'Giza, Egypt', '이탈리아 피사': 'Pisa, Italy', '프랑스 파리': 'Paris, France', '영국 런던': 'London, UK',
  '경복궁의 정문입니다. 1395년에 처음 세워졌고 지금 모습은 2010년에 복원됐습니다.': 'The main gate of Gyeongbokgung Palace. First built in 1395; restored to its current form in 2010.',
  '7세기 신라 때 쌓은 천문 관측대입니다. 높이는 약 9 m이고 이 모형은 실물 크기에 가깝습니다.': 'An astronomical observatory built in 7th-century Silla. It is about 9 m tall, and this model is close to full size.',
  '밀물 때 바다 위에 떠 있는 듯 보이는 문입니다. 높이 약 16.6 m, 지금의 문은 1875년에 세워졌습니다.': 'A gate that seems to float on the sea at high tide. About 16.6 m tall; the current gate dates from 1875.',
  '무굴 황제 샤자한이 왕비를 위해 지은 묘당입니다. 1632년에 착공했고 높이는 약 73 m입니다.': 'A mausoleum built by the Mughal emperor Shah Jahan for his wife. Work began in 1632; it is about 73 m tall.',
  '쿠푸 왕의 대피라미드입니다. 기원전 2560년경에 세워졌고 처음 높이는 약 147 m였습니다.': 'The Great Pyramid of Khufu, built around 2560 BC. It was originally about 147 m tall.',
  '1173년에 착공한 종탑입니다. 무른 땅 때문에 기울었고 지금은 약 4도 기울어 있습니다.': 'A bell tower begun in 1173. Soft ground made it lean, now by about 4 degrees.',
  '1889년 파리 만국박람회 때 세운 철탑입니다. 안테나를 포함한 높이는 330 m입니다.': 'An iron tower built for the 1889 Paris World Fair. It is 330 m tall including antennas.',
  '1859년에 완공된 시계탑으로 정식 이름은 엘리자베스 타워입니다. 높이는 약 96 m입니다.': 'A clock tower completed in 1859, officially named the Elizabeth Tower. It is about 96 m tall.',
  // ---- 사람/사물/장소
  '작업자': 'worker', '침입자': 'intruder', '실종자': 'missing person', '방문자': 'visitor', '화재': 'fire', '누유': 'oil spill', '낙하물': 'fallen box',
  '물류창고': 'Warehouse', '사무동': 'Office', '컨테이너 야적장': 'Container yard', '주차장': 'Parking lot', '탱크 설비': 'Tank area',
  '공원/녹지': 'Park', '정문': 'Main gate', '단지': 'Site', '단지 내 도로': 'Site road', '단지 외부': 'Outside the site',
  '계단': 'Stairs', '험지': 'Rough', '허들': 'Hurdles', '블록': 'Blocks', '블록 밭': 'Blocks', '틈': 'Gaps', '틈 건너기': 'Gaps',
  '시소': 'Seesaw', '슬라럼': 'Slalom', '외나무다리': 'Beam', '사다리': 'Ladder',
  '{n} {}': '{n} {}', '{n}회': '{n}',
};

// 태그가 섞인 문단: index.html 의 data-i18n 이름 -> 영어 HTML
const EN_HTML = {
  'help.keys': '<b>↑/↓ or W/S</b> forward, backward · <b>←/→ or A/D</b> turn · <b>Q/E</b> strafe · <b>Shift</b> fast · <b>Space</b> stop',
  'help.move': 'Arrow keys send the same request as <code>SportClient.Move(vx, vy, vyaw)</code> (api_id 1008, parameter <code>{"x","y","z"}</code>) at 20 Hz, and StopMove (1003) on release. Use \'Via DDS\' to connect to <code>bridge/pidog_teleop_relay.py</code> and drive the sim or the real robot (<code>--target real</code>) over actual DDS. For pion, pion-r and pitron the requests are <code>LocoClient.SetVelocity</code> (7105) and <code>SetFsmId</code> (7101); for pion-d, <code>AgvClient.Move</code> (1001).',
  'help.goto': 'Click the minimap or double-click the 3D ground to go there (A* path)',
  'help.sdk': 'Run <code>python bridge/pidog_sim_bridge.py</code>, then connect from the panel on the right. Clients call <code>ChannelFactoryInitialize(1, "lo")</code> and use the same <code>SportClient</code>/<code>VideoClient</code> as with the real robot.',
  'help.tab': 'Browsers pause the sim loop when the tab is in the background. Keep the window visible while testing the SDK.',
};

const HANGUL = /[가-힣]/;
const exact = new Map(), patterns = [], cache = new Map();
for (const [ko, en] of Object.entries(EN)) {
  if (!/\{n?\}/.test(ko)) { exact.set(ko, en); continue; }
  const src = ko.split(/(\{n?\})/).map((p) => (p === '{n}' ? '(-?[\\d.]+)' : p === '{}' ? '(.*?)' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
  patterns.push([new RegExp(`^${src}$`), en]);
}

function translate(s) {
  if (!HANGUL.test(s)) return s;
  if (exact.has(s)) return exact.get(s);
  for (const [re, en] of patterns) {
    const m = re.exec(s);
    if (!m) continue;
    let i = 1;
    return en.replace(/\{n?\}/g, () => translate(m[i++]));
  }
  for (const sep of [' · ', ' — ']) if (s.includes(sep)) return s.split(sep).map(translate).join(sep);
  const t = s.trim(); // 앞뒤 공백만 다른 경우
  return t !== s && t ? s.replace(t, () => translate(t)) : s;
}

let lang = 'ko';
try { lang = localStorage.getItem('pidog.lang') || 'ko'; } catch { /* 저장소 차단 환경 */ }
const q = new URLSearchParams(location.search).get('lang');
if (q === 'ko' || q === 'en') lang = q;
if (lang !== 'en') lang = 'ko';

/** 한국어 문구 -> 현재 언어 (캔버스에 직접 그리는 글자용. HTML 은 자동으로 번역됨) */
export function tr(ko) {
  if (lang === 'ko' || !HANGUL.test(ko)) return ko;
  let en = cache.get(ko);
  if (en === undefined) {
    if (cache.size > 2000) cache.clear();
    cache.set(ko, en = translate(ko));
  }
  return en;
}

const orig = new WeakMap(); // 텍스트 노드/요소 -> {ko 원문, 화면에 쓴 값}

function textNode(n) {
  const v = n.nodeValue;
  let o = orig.get(n);
  if (!o || o.out !== v) { // 처음 보거나 코드가 새 문구를 쓴 경우
    if (!HANGUL.test(v)) return;
    orig.set(n, o = { ko: v, out: v });
  }
  const out = tr(o.ko.replace(/\s+/g, ' '));
  o.out = lang === 'ko' ? o.ko : out;
  if (o.out !== v) n.nodeValue = o.out;
}

function element(e) {
  if (e.title || orig.has(e)) {
    const o = orig.get(e) || { ko: e.title };
    orig.set(e, o);
    e.title = tr(o.ko);
  }
  const key = e.dataset?.i18n;
  if (!key) return false;
  const o = orig.get(e) || { html: e.innerHTML };
  orig.set(e, o);
  e.innerHTML = lang === 'ko' ? o.html : EN_HTML[key] || o.html;
  return true; // 자식은 통째로 처리됨
}

function walk(node) {
  if (node.nodeType === 3) { textNode(node); return; }
  if (node.nodeType !== 1 || node.tagName === 'SCRIPT' || node.dataset.nolang !== undefined) return;
  if (node.closest('[data-i18n]') && !node.dataset.i18n) return;
  if (element(node)) return;
  for (const c of [...node.childNodes]) walk(c);
}

// 코드가 나중에 써 넣는 문구(상태, 로그, 목록)도 화면에 그려지기 전에 번역
const observer = new MutationObserver((list) => {
  for (const m of list) {
    if (m.type === 'characterData') { if (!m.target.parentElement?.closest('[data-i18n]')) textNode(m.target); } else m.addedNodes.forEach((n) => { if (n.isConnected) walk(n); });
  }
});

const listeners = [];
/** 언어가 바뀔 때 호출 (3D 표지판처럼 캔버스에 그린 글자 갱신용) */
export function onLang(f) { listeners.push(f); }
export function getLang() { return lang; }

export function setLang(l) {
  lang = l;
  try { localStorage.setItem('pidog.lang', l); } catch { /* 저장소 차단 환경 */ }
  apply();
  listeners.forEach((f) => f());
}

function apply() {
  observer.disconnect();
  document.documentElement.lang = lang;
  walk(document.body);
  const b = document.getElementById('btnLang');
  b.textContent = lang === 'ko' ? 'EN' : '한국어';
  b.title = lang === 'ko' ? 'Switch to English' : '한국어로 바꾸기';
  if (lang !== 'ko') observer.observe(document.body, { childList: true, characterData: true, subtree: true });
}

document.getElementById('btnLang').onclick = () => setLang(lang === 'ko' ? 'en' : 'ko');
apply();
