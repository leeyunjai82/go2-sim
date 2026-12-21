"""기본 동작: 기립 -> 전진/회전 -> 정지 -> 앉기, 그리고 rt/sportmodestate 구독.

실행:
  python examples/01_sport_basic.py                     # 시뮬
  python examples/01_sport_basic.py --target real --iface enp3s0
"""
import threading
import time

from robot_config import init
from unitree_sdk2py.core.channel import ChannelSubscriber
from unitree_sdk2py.go2.sport.sport_client import SportClient
from unitree_sdk2py.idl.unitree_go.msg.dds_ import SportModeState_

state = {"msg": None}
lock = threading.Lock()


def on_state(msg: SportModeState_):
    with lock:
        state["msg"] = msg


def show(tag: str):
    with lock:
        m = state["msg"]
    if m is None:
        print(f"[{tag}] sportmodestate 아직 없음")
        return
    print(f"[{tag}] mode={m.mode} gait={m.gait_type} pos=({m.position[0]:.2f},{m.position[1]:.2f},{m.position[2]:.2f}) "
          f"vel=({m.velocity[0]:.2f},{m.velocity[1]:.2f}) yaw={m.imu_state.rpy[2]:.2f} h={m.body_height:.3f}")


def move_for(client: SportClient, vx: float, vy: float, vyaw: float, sec: float, hz: float = 20.0):
    """Move 는 응답 없는 명령이므로 주기적으로 계속 보낸다."""
    t_end = time.time() + sec
    while time.time() < t_end:
        client.Move(vx, vy, vyaw)
        time.sleep(1.0 / hz)


def main():
    init("PiDog sport basic")
    sub = ChannelSubscriber("rt/sportmodestate", SportModeState_)
    sub.Init(on_state, 10)

    client = SportClient()
    client.SetTimeout(10.0)
    client.Init()

    time.sleep(0.5)
    show("start")
    print("StandUp:", client.StandUp()); time.sleep(2.5)
    print("BalanceStand:", client.BalanceStand()); time.sleep(1.0)
    show("stand")

    print("전진 0.4 m/s 3초"); move_for(client, 0.4, 0.0, 0.0, 3.0); show("fwd")
    print("좌회전 0.8 rad/s 2초"); move_for(client, 0.0, 0.0, 0.8, 2.0); show("turn")
    print("StopMove:", client.StopMove()); time.sleep(1.0)

    print("Hello:", client.Hello()); time.sleep(4.0)
    print("StandDown:", client.StandDown()); time.sleep(2.0)
    show("end")


if __name__ == "__main__":
    main()
