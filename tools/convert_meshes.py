"""unitree_mujoco 의 Go2 OBJ 메시를 PiDog 웹 시뮬용 단일 GLB 로 변환 (형상 보존 데시메이션).

사용법:
  python tools/convert_meshes.py <unitree_mujoco/unitree_robots/go2/assets> web/assets/pidog.glb

얇은 외피(base_4)는 강하게 줄이면 면이 찢어지므로 메시별 목표 면 수를 따로 둔다.
"""
import sys
from pathlib import Path

import fast_simplification
import numpy as np
import trimesh

# 메시 이름: 목표 면 수 (None = 원본 유지)
TARGETS = {
    "base_0": 6000, "base_1": None, "base_2": None, "base_3": None, "base_4": None,
    "hip_0": 6000, "hip_1": 6000, "thigh_0": 6000, "thigh_1": 5000,
    "thigh_mirror_0": 6000, "thigh_mirror_1": 5000,
    "calf_0": None, "calf_1": None, "calf_mirror_0": None, "calf_mirror_1": None, "foot": None,
}


def main():
    src = Path(sys.argv[1])
    dst = Path(sys.argv[2])
    scene = trimesh.Scene()
    total_in = total_out = 0
    for name, target in TARGETS.items():
        m = trimesh.load(src / f"{name}.obj", force="mesh", process=True, skip_materials=True)
        v = np.asarray(m.vertices, dtype=np.float32)
        f = np.asarray(m.faces, dtype=np.int32)
        total_in += len(f)
        if target and len(f) > target:
            v, f = fast_simplification.simplify(v, f, target_reduction=1.0 - target / len(f), agg=1)
        out = trimesh.Trimesh(vertices=v, faces=f, process=True)
        total_out += len(out.faces)
        scene.add_geometry(out, node_name=name, geom_name=name)
        print(f"{name:16s} {len(m.faces):7d} -> {len(out.faces):6d}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    scene.export(dst)
    print(f"total faces {total_in} -> {total_out}, {dst.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
