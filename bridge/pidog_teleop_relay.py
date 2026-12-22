"""방향키 텔레옵 릴레이: 웹 UI 방향키 -> WebSocket -> DDS SportClient -> 시뮬 또는 실기.

웹에서 만든 요청(api_id + JSON parameter)을 Unitree SDK2 SportClient 가 보내는 것과
똑같은 RPC 요청(rt/api/sport/request)으로 그대로 전달한다. --target 만 바꾸면 실기로 간다.

  시뮬:  python bridge/pidog_teleop_relay.py                       (domain 1, lo; pidog_sim_bridge.py 도 실행 중이어야 함)
  실기:  python bridge/pidog_teleop_relay.py --target real --iface enp3s0

  휴머노이드: --robot pion (G1) | pion-r (R1) | pitron (H2)  -> LocoClient 요청(api 7101, 7105 ...)으로 전달
  바퀴형:     --robot pion-d (G1-D)  -> AgvClient 요청(service agv, api 1001, 1002)으로 전달

안전 장치:
  - 속도 상한(--max-vx/--max-vy/--max-wz)으로 Move 값을 잘라서 보냄
  - 데드맨: Move 가 --deadman 초 동안 안 오면 StopMove (브라우저 멈춤/탭 전환 대비)
  - 웹 연결이 끊기면 StopMove
  - 플립/점프/물구나무 등 위험 동작 API 는 거부 (ALLOWED 목록 외 전부)
  - 휴머노이드는 ZeroTorque(FSM 0)를 거부. 서 있을 때 Damp(FSM 1)를 보내면 쓰러지므로 실기는 거치대에 매단 상태에서 시작할 것
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "examples"))
from agv_client import AgvClient  # noqa: E402
from robot_config import init  # noqa: E402

from unitree_sdk2py.g1.loco.g1_loco_client import LocoClient as G1LocoClient  # noqa: E402
from unitree_sdk2py.go2.sport.sport_client import SportClient  # noqa: E402
from unitree_sdk2py.h2.loco.h2_loco_client import LocoClient as H2LocoClient  # noqa: E402
from unitree_sdk2py.r1.loco.r1_loco_client import LocoClient as R1LocoClient  # noqa: E402
from websockets.asyncio.server import serve  # noqa: E402

API_MOVE = 1008
API_STOPMOVE = 1003
# 허용 API (Unitree SDK2 sport_api.py 의 ID). 응답 대기형은 _Call, Move 만 응답 없음(_CallNoReply)
ALLOWED = {
    1001: "Damp", 1002: "BalanceStand", 1003: "StopMove", 1004: "StandUp", 1005: "StandDown",
    1006: "RecoveryStand", 1007: "Euler", 1008: "Move", 1009: "Sit", 1010: "RiseSit",
    1015: "SpeedLevel", 1016: "Hello", 1017: "Stretch", 1020: "Content", 1022: "Dance1",
    1023: "Dance2", 1028: "Pose", 1029: "Scrape", 1036: "Heart",
}
# 휴머노이드 LocoClient. SetVelocity 는 응답 대기형(_Call)이고 정지는 속도 0
LOCO_ALLOWED = {
    7001: "GetFsmId", 7101: "SetFsmId", 7102: "SetBalanceMode", 7104: "SetStandHeight",
    7105: "SetVelocity", 7106: "SetTaskId", 7107: "SetSpeedMode",
}
# 같은 702 라도 pion 은 "일어나기", pion-r 은 "눕기" 라서 로봇별로 따로 둔다
LOCO_FSM = {"pion": {1, 2, 3, 4, 500, 501, 702, 706}, "pion-r": {1, 4, 701, 702, 811}, "pitron": {1, 2, 3, 4, 601, 703}}
LOCO_CLIENTS = {"pion": G1LocoClient, "pion-r": R1LocoClient, "pitron": H2LocoClient}
LOCO_LIMITS_SIM = {"max_vx": 1.8, "max_vy": 0.5, "max_wz": 1.5}
LOCO_LIMITS_REAL = {"max_vx": 0.4, "max_vy": 0.2, "max_wz": 0.5}
API_SET_FSM = 7101
API_SET_VELOCITY = 7105
ERR_INVALID_FSM = 7302
# 바퀴형 AgvClient. 둘 다 응답 대기형(_Call). 최대 1.5 m/s, 0.6 rad/s (g1_agv_client.hpp)
AGV_ALLOWED = {1001: "Move", 1002: "HeightAdjust"}
AGV_LIMITS_SIM = {"max_vx": 1.5, "max_vy": 0.0, "max_wz": 0.6}
AGV_LIMITS_REAL = {"max_vx": 0.3, "max_vy": 0.0, "max_wz": 0.3}
API_AGV_MOVE = 1001
API_AGV_HEIGHT = 1002
LIMITS_SIM = {"max_vx": 2.0, "max_vy": 0.6, "max_wz": 2.0}
LIMITS_REAL = {"max_vx": 0.6, "max_vy": 0.4, "max_wz": 1.0}
ERR_NOT_ALLOWED = 3203  # RPC_ERR_SERVER_API_NOT_IMPL 과 같은 코드로 거부


def log(*a):
    print(time.strftime("[%H:%M:%S]"), *a, flush=True)


class Relay:
    names = ALLOWED
    move_api = API_MOVE

    def _make_client(self):
        return SportClient()

    def __init__(self, args: argparse.Namespace):
        self.args = args
        self.client = self._make_client()
        self.client.SetTimeout(args.rpc_timeout)
        self.client.Init()
        self.lock = threading.Lock()   # SDK 호출 직렬화 (웹 요청 + 데드맨 정지)
        self.last_move = 0.0
        self.moving = False
        self.ws = None

    def _clamp_move(self, p: dict) -> str:
        a = self.args
        c = lambda v, m: max(-m, min(m, float(v or 0.0)))  # noqa: E731
        q = {"x": c(p.get("x"), a.max_vx), "y": c(p.get("y"), a.max_vy), "z": c(p.get("z"), a.max_wz)}
        return json.dumps(q)

    def call(self, api_id: int, parameter: str) -> tuple[int, object]:
        """웹에서 온 요청을 SportClient RPC 로 그대로 전달"""
        if api_id not in ALLOWED:
            return ERR_NOT_ALLOWED, None
        try:
            p = json.loads(parameter or "{}")
        except json.JSONDecodeError:
            p = {}
        with self.lock:
            if api_id == API_MOVE:
                param = self._clamp_move(p)
                self.last_move = time.time()
                self.moving = True
                return self.client._CallNoReply(api_id, param), None
            if api_id == API_STOPMOVE:
                self.moving = False
            code, data = self.client._Call(api_id, json.dumps(p))
            return code, data

    def _send_stop(self) -> int:
        return self.client._Call(API_STOPMOVE, "{}")[0]

    def stop(self, why: str):
        with self.lock:
            self.moving = False
            code = self._send_stop()
        log(f"StopMove ({why}) code={code}")

    def expired(self) -> bool:
        return self.moving and time.time() - self.last_move > self.args.deadman

    async def deadman(self):
        while True:
            await asyncio.sleep(0.05)
            if self.expired():
                await asyncio.to_thread(self.stop, "데드맨: Move 입력 끊김")
                if self.ws is not None:
                    try:
                        await self.ws.send(json.dumps({"type": "event", "msg": "데드맨 정지 (Move 입력 끊김)"}))
                    except Exception:  # noqa: BLE001
                        pass

    async def handler(self, ws):
        if self.ws is not None:
            log("이미 다른 웹 조종기가 연결되어 있어 거부:", ws.remote_address)
            await ws.close(code=1013, reason="busy")
            return
        self.ws = ws
        a = self.args
        log("웹 조종기 연결됨:", ws.remote_address)
        await ws.send(json.dumps({
            "type": "hello", "relay": "pidog-teleop-relay", "version": 1, "robot": a.robot,
            "target": a.target, "domain": a.domain, "iface": a.iface,
            "limits": {"vx": a.max_vx, "vy": a.max_vy, "wz": a.max_wz}, "deadman": a.deadman,
        }))
        try:
            async for raw in ws:
                try:
                    m = json.loads(raw)
                except (json.JSONDecodeError, TypeError):
                    continue
                if m.get("type") != "sport":
                    continue
                api_id = int(m.get("api_id", 0))
                code, data = await asyncio.to_thread(self.call, api_id, m.get("parameter", "{}"))
                if api_id != self.move_api:
                    log(f"{self.names.get(api_id, api_id)} -> code {code}")
                if m.get("seq"):
                    await ws.send(json.dumps({"type": "reply", "seq": m["seq"], "api_id": api_id, "code": code,
                                              "data": data if isinstance(data, (str, int, float, type(None))) else str(data)}))
        finally:
            self.ws = None
            log("웹 조종기 연결 끊김")
            await asyncio.to_thread(self.stop, "웹 연결 끊김")


class LocoRelay(Relay):
    """휴머노이드: LocoClient 요청으로 전달"""

    names = LOCO_ALLOWED
    move_api = API_SET_VELOCITY

    def _make_client(self):
        return LOCO_CLIENTS[self.args.robot]()

    def _velocity(self, v: list) -> str:
        a = self.args
        v = [float(x or 0.0) for x in (list(v) + [0.0] * 3)[:3]]
        lim = (a.max_vx, a.max_vy, a.max_wz)
        # duration 1초: 릴레이가 죽어도 로봇이 스스로 멈춤 (SDK 의 Move 기본값과 같음)
        return json.dumps({"velocity": [max(-m, min(m, x)) for x, m in zip(v, lim)], "duration": 1.0})

    def call(self, api_id: int, parameter: str) -> tuple[int, object]:
        if api_id not in LOCO_ALLOWED:
            return ERR_NOT_ALLOWED, None
        try:
            p = json.loads(parameter or "{}")
        except json.JSONDecodeError:
            p = {}
        if api_id == API_SET_FSM and p.get("data") not in LOCO_FSM[self.args.robot]:
            return ERR_INVALID_FSM, None
        with self.lock:
            if api_id == API_SET_VELOCITY:
                param = self._velocity(p.get("velocity") or [])
                self.last_move = time.time()
                self.moving = any(json.loads(param)["velocity"])
                return self.client._Call(api_id, param)
            return self.client._Call(api_id, json.dumps(p))

    def _send_stop(self) -> int:
        return self.client._Call(API_SET_VELOCITY, self._velocity([]))[0]


class AgvRelay(Relay):
    """바퀴형: AgvClient 요청으로 전달. 바퀴와 기둥을 따로 감시해 어느 쪽이든 입력이 끊기면 둘 다 멈춘다"""

    names = AGV_ALLOWED
    move_api = API_AGV_MOVE

    def _make_client(self):
        self.lifting = False
        self.last_lift = 0.0
        return AgvClient()

    def call(self, api_id: int, parameter: str) -> tuple[int, object]:
        if api_id not in AGV_ALLOWED:
            return ERR_NOT_ALLOWED, None
        try:
            p = json.loads(parameter or "{}")
        except json.JSONDecodeError:
            p = {}
        c = lambda v, m: max(-m, min(m, float(v or 0.0)))  # noqa: E731
        with self.lock:
            if api_id == API_AGV_MOVE:
                vx, wz = c(p.get("vx"), self.args.max_vx), c(p.get("vyaw"), self.args.max_wz)
                self.last_move = time.time()
                self.moving = bool(vx or wz)
                return self.client.Move(vx, 0.0, wz), None
            vz = c(p.get("data"), 1.0)
            self.last_lift = time.time()
            self.lifting = bool(vz)
            return self.client.HeightAdjust(vz), None

    def expired(self) -> bool:
        return super().expired() or (self.lifting and time.time() - self.last_lift > self.args.deadman)

    def _send_stop(self) -> int:
        self.lifting = False
        a, b = self.client.Move(0.0, 0.0, 0.0), self.client.HeightAdjust(0.0)
        return a or b


async def main_async(relay: Relay, host: str, port: int):
    asyncio.create_task(relay.deadman())
    async with serve(relay.handler, host, port):
        log(f"텔레옵 릴레이 대기: ws://{host}:{port}  (웹 UI '방향키 조종' 에서 DDS 경유 연결)")
        await asyncio.Future()


def main():
    ap = argparse.ArgumentParser(description="PiDog 방향키 텔레옵 릴레이 (WebSocket -> DDS SportClient)")
    ap.add_argument("--robot", choices=["pidog", "pion", "pion-r", "pion-d", "pitron"], default="pidog")
    ap.add_argument("--ws-host", default="127.0.0.1")
    ap.add_argument("--ws-port", type=int, default=8766)
    ap.add_argument("--max-vx", type=float, help="전후 속도 상한 m/s (기본: 시뮬 2.0 / 실기 0.6, 휴머노이드 1.8 / 0.4, 바퀴형 1.5 / 0.3)")
    ap.add_argument("--max-vy", type=float, help="좌우 속도 상한 m/s (기본: 시뮬 0.6 / 실기 0.4, 휴머노이드 0.5 / 0.2)")
    ap.add_argument("--max-wz", type=float, help="회전 속도 상한 rad/s (기본: 시뮬 2.0 / 실기 1.0, 휴머노이드 1.5 / 0.5, 바퀴형 0.6 / 0.3)")
    ap.add_argument("--deadman", type=float, default=0.5, help="Move 미수신 시 정지까지 초")
    ap.add_argument("--rpc-timeout", type=float, help="SDK 응답 대기 초 (기본: 4족 10, 나머지 2)")
    own, _ = ap.parse_known_args()
    cfg = init("PiDog 방향키 텔레옵 릴레이")   # --target/--iface/--domain/--yes 처리 + DDS 초기화
    for k, v in vars(own).items():
        setattr(cfg, k, v)
    # 속도 상한 기본값: 실기는 보수적으로 (실기 권장 범위는 확인 필요)
    agv = cfg.robot == "pion-d"
    loco = cfg.robot in LOCO_CLIENTS
    if cfg.rpc_timeout is None:
        cfg.rpc_timeout = 2.0 if loco or agv else 10.0  # SetVelocity 가 응답을 기다리는 동안 정지 명령이 오래 막히지 않게
    if agv:
        defaults = AGV_LIMITS_REAL if cfg.target == "real" else AGV_LIMITS_SIM
    elif loco:
        defaults = LOCO_LIMITS_REAL if cfg.target == "real" else LOCO_LIMITS_SIM
    else:
        defaults = LIMITS_REAL if cfg.target == "real" else LIMITS_SIM
    for k, v in defaults.items():
        if getattr(cfg, k) is None:
            setattr(cfg, k, v)
    relay = AgvRelay(cfg) if agv else LocoRelay(cfg) if loco else Relay(cfg)
    try:
        asyncio.run(main_async(relay, cfg.ws_host, cfg.ws_port))
    except KeyboardInterrupt:
        relay.stop("종료")


if __name__ == "__main__":
    main()
