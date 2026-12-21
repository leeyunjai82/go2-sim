"""방향키 텔레옵 릴레이: 웹 UI 방향키 -> WebSocket -> DDS SportClient -> 시뮬 또는 실기.

웹에서 만든 요청(api_id + JSON parameter)을 Unitree SDK2 SportClient 가 보내는 것과
똑같은 RPC 요청(rt/api/sport/request)으로 그대로 전달한다. --target 만 바꾸면 실기로 간다.

  시뮬:  python bridge/pidog_teleop_relay.py                       (domain 1, lo; pidog_sim_bridge.py 도 실행 중이어야 함)
  실기:  python bridge/pidog_teleop_relay.py --target real --iface enp3s0

안전 장치:
  - 속도 상한(--max-vx/--max-vy/--max-wz)으로 Move 값을 잘라서 보냄
  - 데드맨: Move 가 --deadman 초 동안 안 오면 StopMove (브라우저 멈춤/탭 전환 대비)
  - 웹 연결이 끊기면 StopMove
  - 플립/점프/물구나무 등 위험 동작 API 는 거부 (ALLOWED 목록 외 전부)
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
from robot_config import init  # noqa: E402

from unitree_sdk2py.go2.sport.sport_client import SportClient  # noqa: E402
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
LIMITS_SIM = {"max_vx": 2.0, "max_vy": 0.6, "max_wz": 2.0}
LIMITS_REAL = {"max_vx": 0.6, "max_vy": 0.4, "max_wz": 1.0}
ERR_NOT_ALLOWED = 3203  # RPC_ERR_SERVER_API_NOT_IMPL 과 같은 코드로 거부


def log(*a):
    print(time.strftime("[%H:%M:%S]"), *a, flush=True)


class Relay:
    def __init__(self, args: argparse.Namespace):
        self.args = args
        self.client = SportClient()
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

    def stop(self, why: str):
        with self.lock:
            self.moving = False
            code, _ = self.client._Call(API_STOPMOVE, "{}")
        log(f"StopMove ({why}) code={code}")

    async def deadman(self):
        while True:
            await asyncio.sleep(0.05)
            if self.moving and time.time() - self.last_move > self.args.deadman:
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
            "type": "hello", "relay": "pidog-teleop-relay", "version": 1,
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
                if api_id != API_MOVE:
                    log(f"{ALLOWED.get(api_id, api_id)} -> code {code}")
                if m.get("seq"):
                    await ws.send(json.dumps({"type": "reply", "seq": m["seq"], "api_id": api_id, "code": code,
                                              "data": data if isinstance(data, (str, int, float, type(None))) else str(data)}))
        finally:
            self.ws = None
            log("웹 조종기 연결 끊김")
            await asyncio.to_thread(self.stop, "웹 연결 끊김")


async def main_async(relay: Relay, host: str, port: int):
    asyncio.create_task(relay.deadman())
    async with serve(relay.handler, host, port):
        log(f"텔레옵 릴레이 대기: ws://{host}:{port}  (웹 UI '방향키 조종' 에서 DDS 경유 연결)")
        await asyncio.Future()


def main():
    ap = argparse.ArgumentParser(description="PiDog 방향키 텔레옵 릴레이 (WebSocket -> DDS SportClient)")
    ap.add_argument("--ws-host", default="127.0.0.1")
    ap.add_argument("--ws-port", type=int, default=8766)
    ap.add_argument("--max-vx", type=float, help="전후 속도 상한 m/s (기본: 시뮬 2.0 / 실기 0.6)")
    ap.add_argument("--max-vy", type=float, help="좌우 속도 상한 m/s (기본: 시뮬 0.6 / 실기 0.4)")
    ap.add_argument("--max-wz", type=float, help="회전 속도 상한 rad/s (기본: 시뮬 2.0 / 실기 1.0)")
    ap.add_argument("--deadman", type=float, default=0.5, help="Move 미수신 시 정지까지 초")
    ap.add_argument("--rpc-timeout", type=float, default=10.0)
    own, _ = ap.parse_known_args()
    cfg = init("PiDog 방향키 텔레옵 릴레이")   # --target/--iface/--domain/--yes 처리 + DDS 초기화
    for k, v in vars(own).items():
        setattr(cfg, k, v)
    # 속도 상한 기본값: 실기는 보수적으로 (실기 권장 범위는 확인 필요)
    defaults = LIMITS_REAL if cfg.target == "real" else LIMITS_SIM
    for k, v in defaults.items():
        if getattr(cfg, k) is None:
            setattr(cfg, k, v)
    relay = Relay(cfg)
    try:
        asyncio.run(main_async(relay, cfg.ws_host, cfg.ws_port))
    except KeyboardInterrupt:
        relay.stop("종료")


if __name__ == "__main__":
    main()
