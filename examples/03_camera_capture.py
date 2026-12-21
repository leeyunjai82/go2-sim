"""전방 카메라 JPEG 캡처 (VideoClient.GetImageSample) — 실기/시뮬 동일 코드.

실행:
  python examples/03_camera_capture.py --count 5 --out frames
"""
import argparse
import time
from pathlib import Path

import cv2
import numpy as np
from robot_config import init
from unitree_sdk2py.go2.video.video_client import VideoClient


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=3)
    ap.add_argument("--out", default="frames")
    ap.add_argument("--interval", type=float, default=0.5)
    a, _ = ap.parse_known_args()
    init("PiDog front camera capture")

    client = VideoClient()
    client.SetTimeout(3.0)
    client.Init()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    for i in range(a.count):
        code, data = client.GetImageSample()
        if code != 0:
            print("GetImageSample 실패 code:", code)
        else:
            img = cv2.imdecode(np.frombuffer(bytes(data), dtype=np.uint8), cv2.IMREAD_COLOR)
            p = out / f"frame_{i:03d}.jpg"
            p.write_bytes(bytes(data))
            print(f"{p}  {img.shape[1]}x{img.shape[0]}  {len(data)} bytes")
        time.sleep(a.interval)


if __name__ == "__main__":
    main()
