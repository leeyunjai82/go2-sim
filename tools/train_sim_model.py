"""시뮬레이터 화면으로 만든 데이터(tools/make_dataset.js)로 easydetect ed-n 을 추가 학습하고 웹용 ONNX 를 만든다.
GPU 없이 CPU 로도 돌아간다 (4코어, 이미지 약 1,000장, 320 px).

설치: pip install "easydetect[train]"
실행: python tools/train_sim_model.py --data dataset/data.yaml --epochs 20
출력: web/assets/models/pidog-sim-ed-n-320.onnx
"""
import argparse
import shutil
import urllib.request
from pathlib import Path

START = "https://huggingface.co/leeyunjai/easydetect/resolve/fe310a48802d1076b477cd482c7cd7534136c453/ed-n/ed-n-320.pt"
OUT = Path(__file__).resolve().parent.parent / "web/assets/models/pidog-sim-ed-n-320.onnx"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="dataset/data.yaml")
    ap.add_argument("--epochs", type=int, default=20)
    ap.add_argument("--batch", type=int, default=8)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--project", default="runs")
    ap.add_argument("--start", help="이어서 학습할 가중치 .pt (기본: easydetect ed-n COCO)")
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--out", default=str(OUT))
    a = ap.parse_args()

    from easydetect import Detector

    start = Path(a.start) if a.start else Path(a.project) / "ed-n-320.pt"
    if not start.exists():
        start.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(START, start)
    model = Detector(str(start))
    # 한 화면의 물체가 많지 않아 queries/denoising 을 줄여 CPU 학습과 추론을 빠르게 한다
    best = model.train(data=a.data, epochs=a.epochs, imgsz=320, batch=a.batch, device=a.device, workers=2,
                       project=a.project, name="sim", queries=100, denoising=30, freeze=None, patience=0,
                       resume=a.resume, on_epoch_end=lambda r: print({k: round(v, 4) if isinstance(v, float) else v for k, v in r.items()}, flush=True))
    onnx = Detector(str(best)).export(format="onnx", imgsz=320)
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    shutil.copy(onnx, a.out)
    print("저장:", a.out, f"{Path(a.out).stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
