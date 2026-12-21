"""온디바이스 사람 탐지 경계: 전방 카메라 프레임을 OpenVINO YOLOv8 로 추론,
사람이 일정 크기 이상 보이면 정지 + Hello(경고 동작) 후 결과 이미지를 저장한다.

모델: YOLOv8 계열 ONNX 또는 OpenVINO IR(.xml), 출력 [1, 84, N] (COCO 80 클래스).
  예) ultralytics 로 내보내기: yolo export model=yolov8n.pt format=openvino
      -> yolov8n_openvino_model/yolov8n.xml
  (YOLOv8 가중치 라이선스는 AGPL-3.0 이므로 저장소에 포함하지 않음)

실행:
  python examples/04_detect_openvino.py --model yolov8n.onnx
  python examples/04_detect_openvino.py --model yolov8n.onnx --device GPU --target real --iface enp3s0
"""
import argparse
import time
from pathlib import Path

import cv2
import numpy as np
import openvino as ov
from robot_config import init
from unitree_sdk2py.go2.sport.sport_client import SportClient
from unitree_sdk2py.go2.video.video_client import VideoClient

PERSON = 0  # COCO class id


class YoloV8:
    def __init__(self, model_path: str, device: str = "CPU", size: int = 640):
        core = ov.Core()
        self.model = core.compile_model(core.read_model(model_path), device)
        self.size = size

    def __call__(self, bgr: np.ndarray, conf_th: float = 0.4, iou_th: float = 0.5):
        h, w = bgr.shape[:2]
        s = self.size / max(h, w)
        nh, nw = int(round(h * s)), int(round(w * s))
        canvas = np.full((self.size, self.size, 3), 114, np.uint8)
        top, left = (self.size - nh) // 2, (self.size - nw) // 2
        canvas[top:top + nh, left:left + nw] = cv2.resize(bgr, (nw, nh))
        blob = canvas[:, :, ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 255.0
        out = self.model(blob)[self.model.output(0)][0]  # [84, N]
        boxes, scores = out[:4].T, out[4:].T
        cls = scores.argmax(1)
        conf = scores[np.arange(len(cls)), cls]
        keep = conf > conf_th
        boxes, conf, cls = boxes[keep], conf[keep], cls[keep]
        if len(boxes) == 0:
            return []
        xywh = boxes.copy()
        xywh[:, 0] = (boxes[:, 0] - boxes[:, 2] / 2 - left) / s
        xywh[:, 1] = (boxes[:, 1] - boxes[:, 3] / 2 - top) / s
        xywh[:, 2] = boxes[:, 2] / s
        xywh[:, 3] = boxes[:, 3] / s
        idx = cv2.dnn.NMSBoxes(xywh.tolist(), conf.tolist(), conf_th, iou_th)
        res = []
        for i in np.array(idx).flatten():
            x, y, bw, bh = xywh[i]
            res.append({"cls": int(cls[i]), "conf": float(conf[i]),
                        "box": [int(max(0, x)), int(max(0, y)), int(min(w, x + bw)), int(min(h, y + bh))]})
        return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--device", default="CPU", help="CPU | GPU | NPU (OpenVINO 장치)")
    ap.add_argument("--min-height", type=float, default=0.25, help="경고할 사람 박스 최소 높이 (이미지 높이 비율)")
    ap.add_argument("--duration", type=float, default=60.0)
    ap.add_argument("--out", default="detections")
    a, _ = ap.parse_known_args()
    init("PiDog OpenVINO person watch")

    det = YoloV8(a.model, a.device)
    video = VideoClient(); video.SetTimeout(3.0); video.Init()
    sport = SportClient(); sport.SetTimeout(10.0); sport.Init()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)

    last_alert = 0.0
    t_end = time.time() + a.duration
    n = 0
    while time.time() < t_end:
        code, data = video.GetImageSample()
        if code != 0:
            print("GetImageSample 실패:", code); time.sleep(0.5); continue
        img = cv2.imdecode(np.frombuffer(bytes(data), np.uint8), cv2.IMREAD_COLOR)
        t0 = time.perf_counter()
        dets = det(img)
        ms = (time.perf_counter() - t0) * 1000
        persons = [d for d in dets if d["cls"] == PERSON]
        n += 1
        big = [d for d in persons if (d["box"][3] - d["box"][1]) / img.shape[0] >= a.min_height]
        print(f"#{n} {ms:.0f} ms  objects={len(dets)} person={len(persons)} near={len(big)}")
        if big and time.time() - last_alert > 10:
            last_alert = time.time()
            for d in persons:
                x0, y0, x1, y1 = d["box"]
                cv2.rectangle(img, (x0, y0), (x1, y1), (0, 0, 255), 2)
                cv2.putText(img, f"person {d['conf']:.2f}", (x0, max(12, y0 - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 255), 1)
            p = out / f"alert_{time.strftime('%H%M%S')}.jpg"
            cv2.imwrite(str(p), img)
            print(f"  -> 사람 접근 감지: StopMove + Hello, 저장 {p}")
            sport.StopMove()
            sport.Hello()
        time.sleep(0.1)


if __name__ == "__main__":
    main()
