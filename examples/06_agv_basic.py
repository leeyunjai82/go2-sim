"""바퀴형 로봇(pion-d) 기본 동작: 전진/회전 -> 높이 기둥 -> 허리 숙이기, 그리고 상태 토픽 구독.

바퀴와 기둥은 AgvClient(RPC "agv"), 허리는 rt/waistpitchcmd 토픽으로 움직인다.

실행:
  python examples/06_agv_basic.py                                  # 시뮬 (bridge/pidog_sim_bridge.py --robot pion-d 실행 중)
  python examples/06_agv_basic.py --target real --iface enp3s0

실기 주의: 주변 2 m 를 비우고, 기둥이 오르내릴 때 손이 끼지 않게 할 것.
"""
import sys
import threading
import time

from agv_client import AgvClient
from robot_config import init
from unitree_sdk2py.core.channel import ChannelPublisher, ChannelSubscriber
from unitree_sdk2py.idl.default import unitree_hg_msg_dds__MotorCmd_
from unitree_sdk2py.idl.geometry_msgs.msg.dds_ import Point32_
from unitree_sdk2py.idl.unitree_hg.msg.dds_ import MotorCmd_, MotorState_

state = {"height": None, "height_t": 0.0, "waist": None}
lock = threading.Lock()


def on_height(msg: Point32_):
    with lock:
        state["height"] = msg.y          # y = 기둥 높이 [m]. x, z 의 뜻은 SDK 에 없음
        state["height_t"] = time.time()


def on_waist(msg: MotorState_):
    with lock:
        state["waist"] = msg.q


def get(key: str):
    with lock:
        return state[key]


def move_for(client: AgvClient, vx: float, vyaw: float, sec: float, hz: float = 10.0):
    t_end = time.time() + sec
    while time.time() < t_end:
        client.Move(vx, 0.0, vyaw)
        time.sleep(1.0 / hz)
    client.Move(0.0, 0.0, 0.0)


def height_to(client: AgvClient, target: float, timeout: float = 10.0) -> bool:
    """기둥 높이를 읽으며 속도를 줄여 맞춘다. 높이 값이 0.5초 끊기면 멈춘다"""
    t_end = time.time() + timeout
    try:
        while time.time() < t_end:
            if time.time() - get("height_t") > 0.5:
                print("높이 값이 들어오지 않아 멈춥니다.")
                return False
            err = target - get("height")
            if abs(err) < 0.003:
                return True
            client.HeightAdjust(max(-0.8, min(0.8, 20.0 * err)))
            time.sleep(0.05)
        return False
    finally:
        client.HeightAdjust(0.0)


def waist_to(pub: ChannelPublisher, q: float, timeout: float = 5.0) -> bool:
    cmd = unitree_hg_msg_dds__MotorCmd_()
    cmd.mode, cmd.q, cmd.dq, cmd.tau, cmd.kp, cmd.kd = 1, q, 0.0, 0.0, 500.0, 12.0  # g1d_waist_example.cpp 의 값
    pub.Write(cmd)
    t_end = time.time() + timeout
    while time.time() < t_end:
        if get("waist") is not None and abs(get("waist") - q) < 0.05:
            return True
        time.sleep(0.02)
    return False


def main():
    init("바퀴형 로봇 기본 동작 (pion-d)")
    subs = [ChannelSubscriber("rt/hispeed_state", Point32_), ChannelSubscriber("rt/waistpitchstate", MotorState_)]
    subs[0].Init(on_height, 10)
    subs[1].Init(on_waist, 10)
    waist = ChannelPublisher("rt/waistpitchcmd", MotorCmd_)
    waist.Init()
    client = AgvClient()
    client.SetTimeout(3.0)
    client.Init()
    time.sleep(1.0)

    code = client.Move(0.0, 0.0, 0.0)
    if code != 0:
        sys.exit(f"로봇이 응답하지 않습니다 (code={code}). 브리지/네트워크 설정을 확인하세요.")
    if get("height") is None or get("waist") is None:
        sys.exit("상태 토픽(rt/hispeed_state, rt/waistpitchstate)이 들어오지 않습니다.")
    h0 = get("height")
    print(f"시작: 기둥 {h0:.3f} m, 허리 {get('waist'):.2f} rad")

    print("전진 0.3 m/s 3초"); move_for(client, 0.3, 0.0, 3.0)
    print("좌회전 0.3 rad/s 3초"); move_for(client, 0.0, 0.3, 3.0)
    ok = height_to(client, h0 + 0.1); print(f"기둥 +0.1 m: {'도착' if ok else '실패'} ({get('height'):.3f} m)")
    ok = waist_to(waist, 0.4); print(f"허리 0.4 rad: {'도착' if ok else '실패'} ({get('waist'):.2f} rad)")
    ok = waist_to(waist, 0.0); print(f"허리 0 rad: {'도착' if ok else '실패'} ({get('waist'):.2f} rad)")
    ok = height_to(client, h0); print(f"기둥 원위치: {'도착' if ok else '실패'} ({get('height'):.3f} m)")


if __name__ == "__main__":
    main()
