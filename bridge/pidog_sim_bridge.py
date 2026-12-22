#!/usr/bin/env python3
"""PiDog 웹 시뮬레이터 <-> Unitree SDK2(DDS) 브리지.

브라우저는 DDS(UDP 멀티캐스트)를 직접 쓸 수 없으므로 이 프로세스가 중간에서
실기(Unitree Go2)와 같은 DDS 토픽/RPC 서비스를 제공하고, 웹 시뮬레이터와는 WebSocket으로 통신한다.

  unitree_sdk2py 클라이언트 ──DDS──▶ [이 브리지] ──WebSocket──▶ 웹 시뮬레이터(브라우저)

제공하는 DDS 인터페이스 (실기 Unitree Go2 와 동일한 이름/IDL):
  RPC  rt/api/sport/request|response            SportClient (Move, StandUp, ...)
  RPC  rt/api/videohub/request|response         VideoClient.GetImageSample (JPEG)
  RPC  rt/api/motion_switcher/request|response  MotionSwitcherClient
  PUB  rt/sportmodestate, rt/lf/sportmodestate  SportModeState_
  PUB  rt/lowstate                              LowState_
  SUB  rt/lowcmd                                LowCmd_ (sport 모드 해제 시 관절 위치만 반영)

--robot pion (G1) / pitron (H2) 일 때:
  RPC  rt/api/sport/request|response            LocoClient (SetFsmId, SetVelocity, ... api 7001~7109)
  PUB  rt/lowstate                              unitree_hg LowState_
  PUB  rt/odommodestate, rt/lf/odommodestate    unitree_go SportModeState_ (실기 토픽 이름은 펌웨어별 확인 필요)
  SUB  rt/arm_sdk                               unitree_hg LowCmd_ (상체 관절 목표 + 가중치)
  전신 rt/lowcmd 는 시뮬에 균형 동역학이 없어 받지 않는다.

실행:
  python bridge/pidog_sim_bridge.py               # domain 1, lo (unitree_mujoco 시뮬 관례)
  python bridge/pidog_sim_bridge.py --robot pion  # 웹 화면에서도 같은 로봇을 골라야 연결됨
  python bridge/pidog_sim_bridge.py --iface eth0  # 다른 PC의 클라이언트에서 접속할 때
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import functools
import http.server
import itertools
import json
import os
import socketserver
import sys
import threading
import time
from pathlib import Path

from unitree_sdk2py.core.channel import (
    ChannelFactoryInitialize,
    ChannelPublisher,
    ChannelSubscriber,
)
from unitree_sdk2py.idl.default import (
    unitree_go_msg_dds__LowState_,
    unitree_go_msg_dds__SportModeState_,
    unitree_hg_msg_dds__LowState_,
)
from unitree_sdk2py.idl.unitree_go.msg.dds_ import LowCmd_, LowState_, SportModeState_
from unitree_sdk2py.idl.unitree_hg.msg.dds_ import LowCmd_ as HGLowCmd_
from unitree_sdk2py.idl.unitree_hg.msg.dds_ import LowState_ as HGLowState_
from unitree_sdk2py.rpc.server import Server
from unitree_sdk2py.rpc.internal import (
    RPC_ERR_SERVER_API_NOT_IMPL,
    RPC_ERR_SERVER_INTERNAL,
)
from unitree_sdk2py.go2.sport.sport_api import (
    SPORT_API_VERSION,
    SPORT_SERVICE_NAME,
    SPORT_ERR_SERVER_NOT_INIT,
)
from unitree_sdk2py.go2.video.video_api import (
    VIDEO_API_ID_GETIMAGESAMPLE,
    VIDEO_API_VERSION,
    VIDEO_SERVICE_NAME,
)
from unitree_sdk2py.comm.motion_switcher.motion_switcher_api import (
    MOTION_SWITCHER_API_ID_CHECK_MODE,
    MOTION_SWITCHER_API_ID_GET_SILENT,
    MOTION_SWITCHER_API_ID_RELEASE_MODE,
    MOTION_SWITCHER_API_ID_SELECT_MODE,
    MOTION_SWITCHER_API_ID_SET_SILENT,
    MOTION_SWITCHER_API_VERSION,
    MOTION_SWITCHER_SERVICE_NAME,
)
from websockets.asyncio.server import serve

# sport_api.py 의 API ID 와 같은 값. 웹 쪽 robot.js 의 SPORT_API 표와 짝을 이룬다.
SPORT_APIS = {
    1001: "Damp", 1002: "BalanceStand", 1003: "StopMove", 1004: "StandUp",
    1005: "StandDown", 1006: "RecoveryStand", 1007: "Euler", 1008: "Move",
    1009: "Sit", 1010: "RiseSit", 1015: "SpeedLevel", 1016: "Hello",
    1017: "Stretch", 1020: "Content", 1022: "Dance1", 1023: "Dance2",
    1027: "SwitchJoystick", 1028: "Pose", 1029: "Scrape", 1030: "FrontFlip",
    1031: "FrontJump", 1032: "FrontPounce", 1036: "Heart", 1061: "StaticWalk",
    1062: "TrotRun", 1063: "EconomicGait", 2041: "LeftFlip", 2043: "BackFlip",
    2044: "HandStand", 2045: "FreeWalk", 2046: "FreeBound", 2047: "FreeJump",
    2048: "FreeAvoid", 2049: "ClassicWalk", 2050: "WalkUpright", 2051: "CrossStep",
    2054: "AutoRecoverySet", 2055: "AutoRecoveryGet", 2058: "SwitchAvoidMode",
}
API_MOVE = 1008

# g1_loco_api.py / h2_loco_api.py 의 API ID. 서비스 이름("sport")과 버전("1.0.0.0")은 두 로봇이 같다.
LOCO_API_VERSION = "1.0.0.0"
LOCO_APIS = {
    7001: "GetFsmId", 7002: "GetFsmMode", 7003: "GetBalanceMode", 7004: "GetSwingHeight", 7005: "GetStandHeight",
    7101: "SetFsmId", 7102: "SetBalanceMode", 7103: "SetSwingHeight", 7104: "SetStandHeight", 7105: "SetVelocity",
    7106: "SetTaskId", 7107: "SetSpeedMode",
}
LOCO_APIS_PITRON = {7007: "GetArmSdkStatus", 7008: "GetAvailableFsmIds", 7109: "SetArmSdkStatus"}
API_SET_VELOCITY = 7105
ERR_LOCO_NOT_AVAILABLE = 7301
# 모터 수와 rt/arm_sdk 가중치 칸 (SDK 예제의 kNotUsedJoint 위치)
HUMANOIDS = {"pion": {"motors": 29, "weight": 29}, "pitron": {"motors": 31, "weight": 31}}


def log(*a):
    print(time.strftime("[%H:%M:%S]"), *a, flush=True)


class SimLink:
    """WebSocket 으로 붙은 웹 시뮬레이터 1개와의 연결 상태."""

    def __init__(self):
        self.loop: asyncio.AbstractEventLoop | None = None
        self.ws = None
        self.state: dict | None = None
        self.state_time = 0.0
        self._seq = itertools.count(1)
        self._pending: dict[int, dict] = {}
        self._lock = threading.Lock()

    @property
    def connected(self) -> bool:
        return self.ws is not None and self.loop is not None

    def _send(self, msg: dict) -> bool:
        if not self.connected:
            return False
        ws = self.ws
        fut = asyncio.run_coroutine_threadsafe(ws.send(json.dumps(msg)), self.loop)
        try:
            fut.result(timeout=1.0)
            return True
        except Exception as e:  # noqa: BLE001
            log("ws send error:", e)
            return False

    def request(self, msg: dict, timeout: float) -> dict | None:
        """웹 시뮬레이터에 요청을 보내고 응답(ack)을 기다린다. DDS RPC 스레드에서 호출."""
        seq = next(self._seq)
        ev = threading.Event()
        slot = {"ev": ev, "reply": None}
        with self._lock:
            self._pending[seq] = slot
        msg["seq"] = seq
        try:
            if not self._send(msg):
                return None
            if not ev.wait(timeout):
                return None
            return slot["reply"]
        finally:
            with self._lock:
                self._pending.pop(seq, None)

    def notify(self, msg: dict) -> bool:
        return self._send(msg)

    def on_reply(self, msg: dict):
        with self._lock:
            slot = self._pending.get(msg.get("seq"))
        if slot:
            slot["reply"] = msg
            slot["ev"].set()


LINK = SimLink()


# ---------------------------------------------------------------- RPC servers
class _BinaryFixServer(Server):
    """unitree_sdk2py Server 의 _RegistBinaryHandler 는 __apiBinarySet 을 dict({})로
    초기화한 뒤 .add() 를 호출해 AttributeError 가 난다. set 으로 바로잡는다."""

    def __init__(self, name: str):
        super().__init__(name)
        self._Server__apiBinarySet = set()


class SportServer(Server):
    def __init__(self):
        super().__init__(SPORT_SERVICE_NAME)

    def Init(self):
        self._SetApiVersion(SPORT_API_VERSION)
        for api_id in SPORT_APIS:
            self._RegistHandler(api_id, functools.partial(self._handle, api_id), False)

    def _handle(self, api_id: int, parameter: str):
        name = SPORT_APIS[api_id]
        try:
            param = json.loads(parameter) if parameter else {}
        except json.JSONDecodeError:
            param = {}
        if not LINK.connected:
            return SPORT_ERR_SERVER_NOT_INIT, ""
        msg = {"type": "sport", "api_id": api_id, "api": name, "param": param}
        if api_id == API_MOVE:
            # Move 는 클라이언트가 _CallNoReply 로 보낸다. 응답을 기다리지 않는다.
            LINK.notify(msg)
            return 0, ""
        reply = LINK.request(msg, timeout=1.0)
        if reply is None:
            return RPC_ERR_SERVER_INTERNAL, ""
        code = int(reply.get("code", 0))
        if code == 0 and api_id != API_MOVE:
            log(f"sport {name} {param if param else ''}")
        data = reply.get("data")
        return code, json.dumps(data) if data is not None else ""


class LocoServer(Server):
    """휴머노이드 LocoClient 가 부르는 RPC 서비스"""

    def __init__(self, robot: str):
        super().__init__(SPORT_SERVICE_NAME)
        self.apis = {**LOCO_APIS, **(LOCO_APIS_PITRON if robot == "pitron" else {})}

    def Init(self):
        self._SetApiVersion(LOCO_API_VERSION)
        for api_id in self.apis:
            self._RegistHandler(api_id, functools.partial(self._handle, api_id), False)

    def _handle(self, api_id: int, parameter: str):
        name = self.apis[api_id]
        try:
            param = json.loads(parameter) if parameter else {}
        except json.JSONDecodeError:
            param = {}
        if not LINK.connected:
            return ERR_LOCO_NOT_AVAILABLE, ""
        msg = {"type": "sport", "api_id": api_id, "api": name, "param": param}
        if api_id == API_SET_VELOCITY:
            # SetVelocity 는 응답을 기다리는 호출이라, 주기 송신이 밀리지 않게 웹의 처리를 기다리지 않고 바로 답한다
            LINK.notify(msg)
            return 0, ""
        reply = LINK.request(msg, timeout=1.0)
        if reply is None:
            return RPC_ERR_SERVER_INTERNAL, ""
        code = int(reply.get("code", 0))
        if api_id > 7100:
            log(f"loco {name} {param}{f' code {code}' if code else ''}")
        data = reply.get("data")
        return code, json.dumps(data) if data is not None else ""


class VideoServer(_BinaryFixServer):
    def __init__(self):
        super().__init__(VIDEO_SERVICE_NAME)

    def Init(self):
        self._SetApiVersion(VIDEO_API_VERSION)
        self._RegistBinaryHandler(VIDEO_API_ID_GETIMAGESAMPLE, self._get_image, False)

    def _get_image(self, _binary):
        if not LINK.connected:
            return RPC_ERR_SERVER_INTERNAL, []
        reply = LINK.request({"type": "image"}, timeout=2.0)
        if not reply or "jpeg" not in reply:
            return RPC_ERR_SERVER_INTERNAL, []
        return 0, list(base64.b64decode(reply["jpeg"]))


class MotionSwitcherServer(Server):
    """실기의 motion_switcher 서비스 흉내. sport 모드 해제(ReleaseMode) 상태에서만
    rt/lowcmd 를 받아들인다(실기도 sport 모드와 lowcmd 를 동시에 쓰면 충돌)."""

    def __init__(self):
        super().__init__(MOTION_SWITCHER_SERVICE_NAME)
        self.mode_name = "normal"
        self.silent = False

    def Init(self):
        self._SetApiVersion(MOTION_SWITCHER_API_VERSION)
        self._RegistHandler(MOTION_SWITCHER_API_ID_CHECK_MODE, self._check, False)
        self._RegistHandler(MOTION_SWITCHER_API_ID_SELECT_MODE, self._select, False)
        self._RegistHandler(MOTION_SWITCHER_API_ID_RELEASE_MODE, self._release, False)
        self._RegistHandler(MOTION_SWITCHER_API_ID_SET_SILENT, self._set_silent, False)
        self._RegistHandler(MOTION_SWITCHER_API_ID_GET_SILENT, self._get_silent, False)

    def _check(self, _p):
        return 0, json.dumps({"form": "0", "name": self.mode_name})

    def _select(self, p):
        name = json.loads(p or "{}").get("name", "normal")
        self.mode_name = name
        LINK.notify({"type": "motion_mode", "name": name})
        log("motion_switcher SelectMode", name)
        return 0, ""

    def _release(self, _p):
        self.mode_name = ""
        LINK.notify({"type": "motion_mode", "name": ""})
        log("motion_switcher ReleaseMode -> lowcmd 수신 허용")
        return 0, ""

    def _set_silent(self, p):
        self.silent = bool(json.loads(p or "{}").get("silent", False))
        return 0, ""

    def _get_silent(self, _p):
        return 0, json.dumps({"silent": self.silent})


# ---------------------------------------------------------------- DDS state
class StatePublisher:
    def __init__(self, rate_hz: float, lf_rate_hz: float):
        self.rate = rate_hz
        self.lf_rate = lf_rate_hz
        self.high = unitree_go_msg_dds__SportModeState_()
        self.low = unitree_go_msg_dds__LowState_()
        self.pub_high = ChannelPublisher("rt/sportmodestate", SportModeState_)
        self.pub_high_lf = ChannelPublisher("rt/lf/sportmodestate", SportModeState_)
        self.pub_low = ChannelPublisher("rt/lowstate", LowState_)
        for p in (self.pub_high, self.pub_high_lf, self.pub_low):
            p.Init()
        self._tick = 0

    def _fill(self, s: dict):
        now = time.time()
        h = self.high
        h.stamp.sec = int(now)
        h.stamp.nanosec = int((now % 1) * 1e9)
        h.error_code = 0
        h.mode = int(s["mode"])
        h.progress = float(s.get("progress", 0.0))
        h.gait_type = int(s["gait_type"])
        h.foot_raise_height = float(s.get("foot_raise_height", 0.0))
        h.body_height = float(s["body_height"])
        h.yaw_speed = float(s["yaw_speed"])
        h.position[:] = [float(v) for v in s["position"]]
        h.velocity[:] = [float(v) for v in s["velocity"]]
        h.foot_force[:] = [int(v) for v in s["foot_force"]]
        h.foot_position_body[:] = [float(v) for v in s["foot_position_body"]]
        h.foot_speed_body[:] = [float(v) for v in s["foot_speed_body"]]
        for imu in (h.imu_state, self.low.imu_state):
            imu.quaternion[:] = [float(v) for v in s["quaternion"]]  # w, x, y, z
            imu.rpy[:] = [float(v) for v in s["rpy"]]
            imu.gyroscope[:] = [float(v) for v in s["gyroscope"]]
            imu.accelerometer[:] = [float(v) for v in s["accelerometer"]]
        lo = self.low
        lo.tick = self._tick & 0xFFFFFFFF
        for i in range(12):
            m = lo.motor_state[i]
            m.mode = 0x01
            m.q = float(s["q"][i])
            m.dq = float(s["dq"][i])
            m.tau_est = float(s["tau"][i])
        lo.foot_force[:] = [int(v) for v in s["foot_force"]]
        lo.bms_state.soc = int(s.get("soc", 100))

    def run(self):
        period = 1.0 / self.rate
        lf_every = max(1, round(self.rate / self.lf_rate))
        next_t = time.perf_counter()
        while True:
            s = LINK.state
            if s is not None and time.time() - LINK.state_time < 1.0:
                try:
                    self._fill(s)
                    self.pub_high.Write(self.high)
                    self.pub_low.Write(self.low)
                    if self._tick % lf_every == 0:
                        self.pub_high_lf.Write(self.high)
                except (KeyError, TypeError, ValueError) as e:
                    log("state format error:", e)
                self._tick += 1
            next_t += period
            dt = next_t - time.perf_counter()
            if dt > 0:
                time.sleep(dt)
            else:
                next_t = time.perf_counter()


class HumanoidStatePublisher(StatePublisher):
    """unitree_hg LowState_ + 주행거리계(SportModeState_)"""

    def __init__(self, robot: str, rate_hz: float, lf_rate_hz: float):  # noqa: super().__init__ 은 4족 토픽을 만들므로 부르지 않음
        self.n = HUMANOIDS[robot]["motors"]
        self.rate = rate_hz
        self.lf_rate = lf_rate_hz
        self.high = unitree_go_msg_dds__SportModeState_()
        self.low = unitree_hg_msg_dds__LowState_()
        self.pub_high = ChannelPublisher("rt/odommodestate", SportModeState_)
        self.pub_high_lf = ChannelPublisher("rt/lf/odommodestate", SportModeState_)
        self.pub_low = ChannelPublisher("rt/lowstate", HGLowState_)
        for p in (self.pub_high, self.pub_high_lf, self.pub_low):
            p.Init()
        self._tick = 0

    def _fill(self, s: dict):
        now = time.time()
        h = self.high
        h.stamp.sec = int(now)
        h.stamp.nanosec = int((now % 1) * 1e9)
        h.yaw_speed = float(s["yaw_speed"])
        h.position[:] = [float(v) for v in s["position"]]
        h.velocity[:] = [float(v) for v in s["velocity"]]
        for imu in (h.imu_state, self.low.imu_state):
            imu.quaternion[:] = [float(v) for v in s["quaternion"]]  # w, x, y, z
            imu.rpy[:] = [float(v) for v in s["rpy"]]
            imu.gyroscope[:] = [float(v) for v in s["gyroscope"]]
            imu.accelerometer[:] = [float(v) for v in s["accelerometer"]]
        lo = self.low
        lo.tick = self._tick & 0xFFFFFFFF
        for i in range(self.n):
            m = lo.motor_state[i]
            m.mode = 0x01
            m.q = float(s["q"][i])
            m.dq = float(s["dq"][i])


class ArmSdkRelay:
    """rt/arm_sdk: 상체 관절 목표를 웹으로 전달. 가중치는 SDK 예제와 같은 빈 모터 칸의 q"""

    def __init__(self, robot: str, rate_hz: float = 50.0):
        self.cfg = HUMANOIDS[robot]
        self.min_dt = 1.0 / rate_hz
        self.last = 0.0
        self.sub = ChannelSubscriber("rt/arm_sdk", HGLowCmd_)
        self.sub.Init(self._on_cmd, 10)

    def _on_cmd(self, msg: HGLowCmd_):
        now = time.time()
        if now - self.last < self.min_dt:
            return
        self.last = now
        LINK.notify({
            "type": "arm_sdk",
            "q": [float(c.q) for c in msg.motor_cmd[:self.cfg["motors"]]],
            "weight": float(msg.motor_cmd[self.cfg["weight"]].q),
        })


class LowCmdRelay:
    def __init__(self, switcher: MotionSwitcherServer, rate_hz: float = 50.0):
        self.switcher = switcher
        self.min_dt = 1.0 / rate_hz
        self.last = 0.0
        self.warned = False
        self.sub = ChannelSubscriber("rt/lowcmd", LowCmd_)
        self.sub.Init(self._on_cmd, 10)

    def _on_cmd(self, msg: LowCmd_):
        if self.switcher.mode_name:
            if not self.warned:
                log("rt/lowcmd 수신했지만 sport 모드 활성 상태라 무시합니다. "
                    "MotionSwitcherClient().ReleaseMode() 를 먼저 호출하세요.")
                self.warned = True
            return
        now = time.time()
        if now - self.last < self.min_dt:
            return
        self.last = now
        cmds = msg.motor_cmd[:12]
        LINK.notify({
            "type": "lowcmd",
            "q": [float(c.q) for c in cmds],
            "kp": [float(c.kp) for c in cmds],
        })


# ---------------------------------------------------------------- WebSocket
async def ws_handler(ws):
    peer = ws.remote_address
    if LINK.ws is not None:
        log("기존 시뮬레이터 연결을 새 연결로 교체:", peer)
        try:
            await LINK.ws.close()
        except Exception:  # noqa: BLE001
            pass
    LINK.ws = ws
    log("웹 시뮬레이터 연결됨:", peer)
    await ws.send(json.dumps({"type": "hello", "bridge": "pidog-sim-bridge", "version": 1, "robot": ARGS.robot}))
    try:
        async for raw in ws:
            try:
                msg = json.loads(raw)
            except (json.JSONDecodeError, TypeError):
                continue
            t = msg.get("type")
            if t == "state":
                LINK.state = msg
                LINK.state_time = time.time()
            elif t == "reply":
                LINK.on_reply(msg)
    finally:
        if LINK.ws is ws:
            LINK.ws = None
            LINK.state = None
            log("웹 시뮬레이터 연결 끊김:", peer)


async def ws_main(host: str, port: int):
    LINK.loop = asyncio.get_running_loop()
    async with serve(ws_handler, host, port, max_size=8 * 1024 * 1024):
        log(f"WebSocket 대기: ws://{host}:{port}")
        await asyncio.Future()


def start_http(web_dir: Path, host: str, port: int):
    class _Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a, **k):
            pass

    handler = functools.partial(_Quiet, directory=str(web_dir))

    class _Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
        daemon_threads = True
        allow_reuse_address = True

    httpd = _Server((host, port), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    log(f"웹 시뮬레이터: http://localhost:{port}/?robot={ARGS.robot}&bridge=ws://localhost:{ARGS.ws_port}")


def parse_args():
    root = Path(__file__).resolve().parent.parent
    ap = argparse.ArgumentParser(description="PiDog web sim <-> Unitree SDK2 DDS bridge")
    ap.add_argument("--robot", choices=["pidog", *HUMANOIDS], default=os.environ.get("PIDOG_ROBOT", "pidog"))
    ap.add_argument("--domain", type=int, default=int(os.environ.get("PIDOG_DOMAIN", 1)),
                    help="DDS domain id (기본 1: unitree_mujoco 시뮬 관례, 실기는 0)")
    ap.add_argument("--iface", default=os.environ.get("PIDOG_IFACE", "lo"),
                    help="DDS 네트워크 인터페이스 (기본 lo)")
    ap.add_argument("--ws-host", default="127.0.0.1")
    ap.add_argument("--ws-port", type=int, default=8765)
    ap.add_argument("--http-port", type=int, default=8000, help="0 이면 정적 서버 끔")
    ap.add_argument("--web-dir", type=Path, default=root / "web")
    ap.add_argument("--rate", type=float, default=50.0, help="상태 토픽(rt/lowstate 등) 발행 Hz")
    ap.add_argument("--lf-rate", type=float, default=10.0, help="저주기 상태 토픽(rt/lf/...) 발행 Hz")
    return ap.parse_args()


ARGS = None


def main():
    global ARGS
    ARGS = parse_args()
    log(f"DDS 초기화: domain={ARGS.domain} iface={ARGS.iface}")
    ChannelFactoryInitialize(ARGS.domain, ARGS.iface)

    humanoid = ARGS.robot in HUMANOIDS
    sport = LocoServer(ARGS.robot) if humanoid else SportServer()
    sport.Init()
    sport.Start(False)
    video = VideoServer()
    video.Init()
    video.Start(False)
    switcher = MotionSwitcherServer()
    switcher.Init()
    switcher.Start(False)
    # 구독 객체는 지역 변수로 잡아 두어야 수신이 유지된다
    cmd_sub = ArmSdkRelay(ARGS.robot) if humanoid else LowCmdRelay(switcher)  # noqa: F841

    pub = (HumanoidStatePublisher(ARGS.robot, ARGS.rate, ARGS.lf_rate) if humanoid
           else StatePublisher(ARGS.rate, ARGS.lf_rate))
    threading.Thread(target=pub.run, daemon=True, name="state_pub").start()

    if ARGS.http_port:
        start_http(ARGS.web_dir, "0.0.0.0", ARGS.http_port)

    try:
        asyncio.run(ws_main(ARGS.ws_host, ARGS.ws_port))
    except KeyboardInterrupt:
        log("종료")
        sys.exit(0)


if __name__ == "__main__":
    main()
