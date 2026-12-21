"""시뮬/실기 전환 설정. 예제 코드는 이 파일의 TARGET 만 바꾸면 실기로 동작한다.

  시뮬:  python 01_sport_basic.py                  (domain 1, lo)
  실기:  python 01_sport_basic.py --target real --iface enp3s0

실기 유선 연결: 로봇과 같은 192.168.123.x 대역으로 PC IP 를 고정해야 한다.
(정확한 로봇 IP/권장 PC IP 는 Unitree Go2 개발자 문서 '유선 연결' 항목 확인 필요)
"""
import argparse
import os
import sys

from unitree_sdk2py.core.channel import ChannelFactoryInitialize

TARGETS = {
    # unitree_mujoco 시뮬레이터와 같은 관례: domain 1, loopback
    "sim": {"domain": 1, "iface": "lo"},
    # 실기: domain 0, 로봇과 연결된 NIC 이름 (ip a 로 확인해서 바꿀 것)
    "real": {"domain": 0, "iface": "eth0"},
}

TARGET = os.environ.get("PIDOG_TARGET", "sim")


def init(description: str = "") -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=description)
    ap.add_argument("--target", choices=TARGETS, default=TARGET, help="sim | real")
    ap.add_argument("--iface", help="DDS 네트워크 인터페이스 (기본값은 TARGETS 참조)")
    ap.add_argument("--domain", type=int, help="DDS domain id")
    ap.add_argument("--yes", action="store_true", help="실기 안전 확인 생략")
    args, _ = ap.parse_known_args()
    cfg = TARGETS[args.target]
    args.domain = cfg["domain"] if args.domain is None else args.domain
    args.iface = args.iface or cfg["iface"]
    if args.target == "real" and not args.yes:
        print("[경고] 실기 모드입니다. 로봇 주변 2m 이내에 사람/장애물이 없는지 확인하세요.")
        if input("계속하려면 'yes' 입력: ").strip() != "yes":
            sys.exit(0)
    print(f"[config] target={args.target} domain={args.domain} iface={args.iface}")
    ChannelFactoryInitialize(args.domain, args.iface)
    return args
