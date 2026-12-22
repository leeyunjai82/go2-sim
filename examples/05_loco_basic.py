"""휴머노이드 기본 동작: 기립 -> 전진/회전 -> 손 흔들기 -> 쪼그림(pion-r 은 눕기), 그리고 rt/lowstate 구독.

SetFsmId 로 상태를 바꾸고 SetVelocity 로 걷는다. 화면 이름과 SDK 는 pion = g1, pion-r = r1, pitron = h2.
기립 순서: pion 1 -> 4 -> 501, pitron 1 -> 4 -> 703, pion-r 은 누운 상태에서 4 -> 701 -> 811.

실행:
  python examples/05_loco_basic.py --robot pion                    # 시뮬 (bridge/pidog_sim_bridge.py --robot pion 실행 중)
  python examples/05_loco_basic.py --robot pion-r
  python examples/05_loco_basic.py --robot pitron
  python examples/05_loco_basic.py --robot pion --target real --iface enp3s0

실기 주의: 거치대에 매단 상태에서 시작할 것. 서 있을 때 Damp(1)/ZeroTorque(0)를 보내면 쓰러진다.
pion-r 은 바닥에 등을 대고 누운 상태(다리를 편 상태)에서 시작할 것. 702 는 pion 에서는 일어나기, pion-r 에서는 눕기다.
FSM 번호는 펌웨어마다 다를 수 있어 GetFsmId 로 실제로 바뀌었는지 확인하며 진행한다.
"""
import argparse
import json
import sys
import threading
import time

from robot_config import init
from unitree_sdk2py.core.channel import ChannelSubscriber
from unitree_sdk2py.g1.loco.g1_loco_client import LocoClient as G1LocoClient
from unitree_sdk2py.h2.loco.h2_loco_client import LocoClient as H2LocoClient
from unitree_sdk2py.idl.unitree_hg.msg.dds_ import LowState_
from unitree_sdk2py.r1.loco.r1_loco_client import LocoClient as R1LocoClient

ROBOTS = {
    # up: start(밸런싱) 전까지의 (FSM, 대기 초). 501, 703 은 SDK LocoClient.Start() 의 번호(500, 601)와 다르고, 811 은 SDK 번호다
    "pion": {"client": G1LocoClient, "up": [(1, 1.0), (4, 3.0)], "start": 501, "standing": (4, 500, 501), "down": 2},
    "pion-r": {"client": R1LocoClient, "up": [(4, 3.0), (701, 6.0)], "start": 811, "standing": (701, 811), "down": 702},
    "pitron": {"client": H2LocoClient, "up": [(1, 1.0), (4, 3.0)], "start": 703, "standing": (4, 601, 703), "down": 2},
}
API_GET_FSM_ID = 7001
state = {"msg": None}
lock = threading.Lock()


def on_state(msg: LowState_):
    with lock:
        state["msg"] = msg


def show(tag: str):
    with lock:
        m = state["msg"]
    if m is None:
        print(f"[{tag}] lowstate 아직 없음")
        return
    print(f"[{tag}] yaw={m.imu_state.rpy[2]:.2f} 왼 무릎={m.motor_state[3].q:.2f} 오른 무릎={m.motor_state[9].q:.2f} rad")


def get_fsm(client):
    """GetFsmId. R1 의 Python 클라이언트에는 이 함수가 없어 같은 요청을 직접 보낸다"""
    code, data = client._Call(API_GET_FSM_ID, "{}")
    return code, (json.loads(data)["data"] if code == 0 else None)


def set_fsm(client, fsm_id: int, wait: float, expect=None):
    code = client.SetFsmId(fsm_id)
    time.sleep(wait)
    now = get_fsm(client)[1]
    print(f"SetFsmId({fsm_id}) code={code} -> 현재 FSM {now}")
    if code != 0 or (expect is not None and now != expect):
        print("상태가 바뀌지 않아 중단합니다. 로봇 상태와 펌웨어의 FSM 번호를 확인하세요.")
        sys.exit(1)


def move_for(client, vx: float, vy: float, vyaw: float, sec: float, hz: float = 10.0):
    """SetVelocity 는 duration(기본 1초) 뒤에 스스로 멈추므로 계속 보낸다"""
    t_end = time.time() + sec
    while time.time() < t_end:
        client.SetVelocity(vx, vy, vyaw, 1.0)
        time.sleep(1.0 / hz)


def main():
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument("--robot", choices=ROBOTS, default="pion")
    own, _ = ap.parse_known_args()
    init("휴머노이드 기본 동작 (--robot pion | pion-r | pitron)")
    robot = ROBOTS[own.robot]

    sub = ChannelSubscriber("rt/lowstate", LowState_)
    sub.Init(on_state, 10)
    client = robot["client"]()
    client.SetTimeout(5.0)
    client.Init()

    time.sleep(0.5)
    code, fsm = get_fsm(client)
    print(f"시작 FSM: {fsm} (code={code})")
    if code != 0:
        sys.exit("로봇이 응답하지 않습니다. 브리지/네트워크 설정을 확인하세요.")
    show("start")
    if fsm not in robot["standing"]:
        # 앉아 있거나 거치대에 매단 상태(pion-r 은 누운 상태)에서만. 서 있을 때 1 을 보내면 힘이 풀려 쓰러진다
        for fsm_id, wait in robot["up"]:
            set_fsm(client, fsm_id, wait, expect=fsm_id if fsm_id > 1 else None)
    set_fsm(client, robot["start"], 1.5, expect=robot["start"])
    show("stand")

    print("전진 0.4 m/s 3초"); move_for(client, 0.4, 0.0, 0.0, 3.0); show("fwd")
    print("좌회전 0.4 rad/s 3초"); move_for(client, 0.0, 0.0, 0.4, 3.0); show("turn")
    client.StopMove(); time.sleep(1.5)

    print("손 흔들기"); client.WaveHand(); time.sleep(4.0)
    set_fsm(client, robot["down"], 4.0)
    show("end")


if __name__ == "__main__":
    main()
