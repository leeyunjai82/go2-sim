// 시뮬레이터 전역 설정. 실기 수치가 확인되지 않은 항목은 "시뮬 값" 으로 표기.
import * as THREE from 'three';

// 월드는 Unitree/ROS 와 같은 Z-up (x 전방, y 좌측, z 위)
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

export const CFG = {
  // ---- 기구학: unitree_mujoco/unitree_robots/go2/go2.xml 기준 (확인됨)
  hipPos: {
    FR: [0.1934, -0.0465, 0], FL: [0.1934, 0.0465, 0],
    RR: [-0.1934, -0.0465, 0], RL: [-0.1934, 0.0465, 0],
  },
  thighOffset: 0.0955,
  thighLen: 0.213,
  calfLen: 0.213,
  footRadius: 0.022,
  limits: {
    hip: [-1.0472, 1.0472],
    thighFront: [-1.5708, 3.4907],
    thighBack: [-0.5236, 4.5379],
    calf: [-2.7227, -0.83776],
  },
  // 관절 자세: unitree_sdk2_python example/go2/low_level/go2_stand_example.py 기준
  poseStand: [0.0, 0.67, -1.3],
  poseLie: [0.0, 1.36, -2.65],

  // ---- 보행/속도 (시뮬 값. 실기 한계값은 펌웨어 문서 확인 필요)
  gaitPeriod: 0.40,          // trot 한 주기 [s]
  footRaise: 0.08,           // 스윙 높이 [m]
  speedLimit: {              // SpeedLevel -1/0/1 별 [vx_fwd, vx_back, vy, wz]
    '-1': [1.0, 0.5, 0.4, 1.2],
    '0': [2.0, 0.8, 0.6, 2.0],
    '1': [3.0, 1.0, 0.8, 2.6],
  },
  accel: [2.5, 1.8, 5.0],    // vx, vy, wz 가속 한계
  moveTimeout: 1.0,          // Move 명령이 끊기면 정지까지 [s] (시뮬 값, 실기 동작 확인 필요)
  eulerLimit: [0.4, 0.4, 0.4],
  robotRadius: 0.38,         // 충돌 반경 (본체 길이 약 0.7m 기준 근사)
  fallDrop: 0.5,             // 몸 중심 아래가 이만큼 낮아지면(낭떠러지) 넘어짐 [m] (시뮬 값)

  // ---- 전방 카메라 (장착 위치/FOV/해상도는 근사값, 실기 사양 확인 필요)
  cam: {
    pos: [0.33, 0.0, 0.02],
    hfov: 90,
    width: 640,
    height: 360,
    near: 0.05,
    far: 80,
    jpegQuality: 0.8,
  },
  detect: {
    aiConf: 0.4, // 실제 인식(ai.js) 최소 신뢰도
    hz: 8,
    range: 30,
    minBoxPx: 10,
    threshold: 0.45,
  },
  battery: { drainIdle: 0.004, drainWalk: 0.02, charge: 0.5 }, // %/s (시뮬 값)
  stateHz: 50,
};

// 시뮬레이션 시계 [s] — main.simStep 에서만 증가 (프레임 저하 시에도 타이머가 sim 시간 기준으로 동작)
export const SIM = { now: 0 };

export const LEGS = ['FR', 'FL', 'RR', 'RL']; // SDK 모터 순서 (FR 0-2, FL 3-5, RR 6-8, RL 9-11)

// SportModeState.mode 값 (Unitree Go2 sport service 문서 기준, 펌웨어별 차이 확인 필요)
export const MODE = {
  IDLE: 0, BALANCE_STAND: 1, POSE: 2, LOCOMOTION: 3, LIE_DOWN: 5,
  JOINT_LOCK: 6, DAMPING: 7, RECOVERY_STAND: 8, SIT: 10,
};
export const GAIT = { IDLE: 0, TROT: 1, RUN: 2 };
