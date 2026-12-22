"""바퀴형 로봇(pion-d = Unitree G1-D) 바퀴/높이 기둥용 AgvClient.

unitree_sdk2_python 에는 이 클라이언트가 없어서, C++ SDK 의 unitree/robot/g1/agv/g1_agv_client.hpp 와
g1_agv_api.hpp 에 있는 서비스 이름, 버전, API 번호, JSON 형식을 그대로 옮긴 것이다.
"""
import json

from unitree_sdk2py.rpc.client import Client

AGV_SERVICE_NAME = "agv"
AGV_API_VERSION = "1.0.0.1"
ROBOT_API_ID_AGV_MOVE = 1001
ROBOT_API_ID_AGV_HEIGHT_ADJUST = 1002


class AgvClient(Client):
    def __init__(self):
        super().__init__(AGV_SERVICE_NAME, False)

    def Init(self):
        self._SetApiVerson(AGV_API_VERSION)
        self._RegistApi(ROBOT_API_ID_AGV_MOVE, 0)
        self._RegistApi(ROBOT_API_ID_AGV_HEIGHT_ADJUST, 0)

    def Move(self, vx: float, vy: float, vyaw: float) -> int:
        """vx 최대 ±1.5 m/s, vyaw 최대 ±0.6 rad/s. vy 는 로봇이 무시한다"""
        return self._Call(ROBOT_API_ID_AGV_MOVE, json.dumps({"vx": vx, "vy": vy, "vyaw": vyaw}))[0]

    def HeightAdjust(self, vz: float) -> int:
        """높이 기둥 속도 -1.0 ~ 1.0 (1.0 = 76.5 mm/s). 0 을 보내야 멈춘다"""
        return self._Call(ROBOT_API_ID_AGV_HEIGHT_ADJUST, json.dumps({"data": vz}))[0]
