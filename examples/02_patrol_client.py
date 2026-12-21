"""클라이언트 측 순찰: rt/sportmodestate 의 위치/자세(오도메트리)로 웨이포인트를 순회한다.

웨이포인트는 시작 위치/방향 기준 상대 좌표 [m] (x 전방, y 좌측).
실기에서는 주변이 비어 있는 공간에서 작은 사각형부터 시험할 것.

실행:
  python examples/02_patrol_client.py --laps 2
  python examples/02_patrol_client.py --target real --iface enp3s0 --size 1.5
"""
import argparse
import math
import threading
import time

from robot_config import init
from unitree_sdk2py.core.channel import ChannelSubscriber
from unitree_sdk2py.go2.sport.sport_client import SportClient
from unitree_sdk2py.idl.unitree_go.msg.dds_ import SportModeState_

lock = threading.Lock()
latest = {"x": None, "y": 0.0, "yaw": 0.0}


def on_state(msg: SportModeState_):
    with lock:
        latest["x"] = msg.position[0]
        latest["y"] = msg.position[1]
        latest["yaw"] = msg.imu_state.rpy[2]


def pose():
    with lock:
        return latest["x"], latest["y"], latest["yaw"]


def wrap(a):
    return math.atan2(math.sin(a), math.cos(a))


def goto(client, gx, gy, vmax=0.5, tol=0.15, timeout=40.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        x, y, yaw = pose()
        dx, dy = gx - x, gy - y
        dist = math.hypot(dx, dy)
        if dist < tol:
            client.StopMove()
            return True
        err = wrap(math.atan2(dy, dx) - yaw)
        wz = max(-1.0, min(1.0, 1.8 * err))
        vx = 0.0 if abs(err) > 0.8 else vmax * math.cos(err) ** 2 * min(1.0, dist / 0.6 + 0.3)
        client.Move(vx, 0.0, wz)
        time.sleep(0.05)
    client.StopMove()
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--size", type=float, default=3.0, help="사각형 한 변 [m]")
    ap.add_argument("--laps", type=int, default=1)
    a, _ = ap.parse_known_args()
    init("PiDog odometry patrol")

    sub = ChannelSubscriber("rt/sportmodestate", SportModeState_)
    sub.Init(on_state, 10)
    client = SportClient()
    client.SetTimeout(10.0)
    client.Init()

    while pose()[0] is None:
        print("sportmodestate 대기..."); time.sleep(0.5)
    client.StandUp(); time.sleep(2.5)
    client.BalanceStand(); time.sleep(1.0)

    x0, y0, yaw0 = pose()
    c, s = math.cos(yaw0), math.sin(yaw0)
    rel = [(a.size, 0), (a.size, a.size), (0, a.size), (0, 0)]
    wps = [(x0 + px * c - py * s, y0 + px * s + py * c) for px, py in rel]
    for lap in range(a.laps):
        for i, (gx, gy) in enumerate(wps):
            ok = goto(client, gx, gy)
            x, y, yaw = pose()
            print(f"lap {lap + 1} wp {i + 1}: {'도착' if ok else '시간초과'} pos=({x:.2f},{y:.2f}) yaw={yaw:.2f}")
            time.sleep(1.0)  # 체크포인트 정지 감시
    client.StopMove()
    client.StandDown()


if __name__ == "__main__":
    main()
