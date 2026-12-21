"""unitree_mujoco 의 Go2 OBJ 메시를 PiDog 웹 시뮬용 단일 GLB 로 변환 (형상 보존 데시메이션).

사용법:
  pip install numpy trimesh scipy meshoptimizer
  python tools/convert_meshes.py <unitree_mujoco/unitree_robots/go2/assets> web/assets/pidog.glb

- 얇은 외피(base_4)는 강하게 줄이면 면이 찢어지므로 메시별 목표 면 수를 따로 둔다.
- 원본 제품 글자 제거:
  * base_3(흰색 데칼): 옆면 글자 2곳, 앞판 글자 1곳의 면을 지우고 앞쪽 경고 줄무늬만 남긴다.
  * base_4(외피): 글자 영역 안의 작은 독립 조각(양각 글자)을 지운다.
    외피에는 글자 모양 홈이 남으므로, 주변 외피에 2차 곡면을 맞춘 명판(plate_L/R/F)으로 덮는다.
  명판에는 UV 가 들어 있고, web/js/robot.js 가 PiDog 글자 텍스처를 입힌다.
"""
import sys
from pathlib import Path

import meshoptimizer
import numpy as np
import trimesh

# 메시 이름: 목표 면 수 (None = 원본 유지)
TARGETS = {
    "base_0": 6000, "base_1": None, "base_2": None, "base_3": None, "base_4": None,
    "hip_0": 9000, "hip_1": 9000, "thigh_0": 9000, "thigh_1": 7000,
    "thigh_mirror_0": 9000, "thigh_mirror_1": 7000,
    "calf_0": None, "calf_1": None, "calf_mirror_0": None, "calf_mirror_1": None, "foot": None,
}

# 글자 영역 (몸체 좌표, m). 측정값: 원본 메시의 글자 조각 경계 + 여유
SIDE_X = (-0.1, 0.1)
SIDE_Z = (0.01, 0.056)
SIDE_MIN_ABS_Y = 0.06
FRONT_Y = 0.012
FRONT_Z = (0.021, 0.029)
# 명판: 이름, 옆면 부호(+1 왼쪽 / -1 오른쪽), x 범위, z 범위
SIDE_PLATES = [("plate_L", 1, (-0.097, 0.097), (0.0135, 0.0535)),
               ("plate_R", -1, (-0.097, 0.097), (0.0135, 0.0535))]
FRONT_PLATE = ("plate_F", 0.3276, (-0.011, 0.011), (0.0205, 0.0295))
PLATE_OFFSET = 0.0004  # 맞춘 곡면보다 바깥으로 띄우는 거리 (m)


def face_components(faces, n_vert):
    """정점 공유 기준 연결 성분 번호 (면 단위)."""
    parent = np.arange(n_vert)

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for tri in faces:
        r0 = find(tri[0])
        for v in tri[1:]:
            r = find(v)
            if r != r0:
                parent[r] = r0
    roots = np.array([find(v) for v in range(n_vert)])
    return roots[faces[:, 0]]


def strip_lettering(name, v, f):
    c = v[f].mean(axis=1)
    if name == "base_3":
        side = c[:, 0] < 0.2
        front = (c[:, 0] > 0.322) & (np.abs(c[:, 1]) < 0.02)
        keep = ~(side | front)
        print(f"  base_3 글자 면 제거: {int((~keep).sum())} / {len(f)}")
        return f[keep]
    if name == "base_4":
        comp = face_components(f, len(v))
        drop = np.zeros(len(f), bool)
        for u in np.unique(comp):
            sel = comp == u
            if sel.sum() >= 600:
                continue
            lo, hi = c[sel].min(0), c[sel].max(0)
            side = (lo[0] > SIDE_X[0] and hi[0] < SIDE_X[1] and lo[2] > SIDE_Z[0] and hi[2] < SIDE_Z[1]
                    and min(abs(lo[1]), abs(hi[1])) > SIDE_MIN_ABS_Y)
            front = (lo[0] > 0.325 and abs(lo[1]) < FRONT_Y and abs(hi[1]) < FRONT_Y
                     and lo[2] > FRONT_Z[0] and hi[2] < FRONT_Z[1])
            if side or front:
                drop |= sel
        print(f"  base_4 글자 조각 제거: {int(drop.sum())} / {len(f)}")
        return f[~drop]
    return f


def simplify(v, f, target):
    """면 수 줄이기. 얇은 껍질이 겹친 형상이라 경계를 보존하는 meshoptimizer 를 쓴다(다른 방식은 면이 사라져 구멍이 남)."""
    v = np.ascontiguousarray(v, dtype=np.float32)
    idx = np.ascontiguousarray(f.reshape(-1), dtype=np.uint32)
    dst, err = np.zeros_like(idx), np.zeros(1, np.float32)
    n = meshoptimizer.simplify(dst, idx, v, len(idx), len(v), v.strides[0], target * 3, 0.02, 0, err)
    return dst[:n].reshape(-1, 3).astype(np.int32)


def fit_side_surface(v, sign, xr, zr):
    """외피 바깥면 |y| = q(x, z) 2차 곡면 맞춤. 홈(안쪽 점)은 반복해서 제외."""
    m = (v[:, 1] * sign > SIDE_MIN_ABS_Y) & (v[:, 0] > xr[0] - 0.01) & (v[:, 0] < xr[1] + 0.01) \
        & (v[:, 2] > zr[0] - 0.004) & (v[:, 2] < zr[1] + 0.004)
    p = v[m]
    x, z, y = p[:, 0], p[:, 2], np.abs(p[:, 1])

    def basis(x, z):
        return np.stack([np.ones_like(x), x, z, x * x, x * z, z * z, x * x * x, z * z * z], 1)

    keep = np.ones(len(p), bool)
    for _ in range(8):
        coef, *_ = np.linalg.lstsq(basis(x[keep], z[keep]), y[keep], rcond=None)
        res = y - basis(x, z) @ coef
        keep = res > -0.0003  # 바깥면 근처만 남김
    print(f"  {sign:+d} 쪽 곡면 맞춤: 점 {keep.sum()}/{len(p)}, 잔차 최대 {np.abs(res[keep]).max() * 1000:.2f} mm")
    return lambda xx, zz: basis(xx, zz) @ coef


def grid_plate(n_u, n_v, pos_fn, uv_fn):
    """n_u x n_v 격자 판. pos_fn(s, t) -> (N,3), uv_fn(s, t) -> (N,2), s,t in [0,1]."""
    s, t = np.meshgrid(np.linspace(0, 1, n_u), np.linspace(0, 1, n_v))
    s, t = s.ravel(), t.ravel()
    verts = pos_fn(s, t)
    uv = uv_fn(s, t)
    faces = []
    for j in range(n_v - 1):
        for i in range(n_u - 1):
            a = j * n_u + i
            faces += [[a, a + 1, a + n_u + 1], [a, a + n_u + 1, a + n_u]]
    faces = np.array(faces)
    mesh = trimesh.Trimesh(vertices=verts, faces=faces, process=False)
    # 바깥을 보도록 면 방향 정리: 판 중심 법선이 판 중심 위치 기준 바깥(몸체 중심 반대)인지 확인
    n = mesh.face_normals.mean(0)
    out = verts.mean(0) - np.array([0.1, 0, 0.02])
    if np.dot(n, out) < 0:
        mesh.faces = mesh.faces[:, ::-1]
    mesh.visual = trimesh.visual.TextureVisuals(uv=uv)
    return mesh


def make_plates(base4_v):
    plates = []
    for name, sign, xr, zr in SIDE_PLATES:
        q = fit_side_surface(base4_v, sign, xr, zr)

        def pos(s, t, q=q, sign=sign, xr=xr, zr=zr):
            x = xr[0] + (xr[1] - xr[0]) * s
            z = zr[0] + (zr[1] - zr[0]) * t
            y = sign * (q(x, z) + PLATE_OFFSET)
            return np.stack([x, y, z], 1)

        # 밖에서 볼 때 글자 오른쪽 방향: 왼쪽면(+y) 은 -x, 오른쪽면(-y) 은 +x
        def uv(s, t, sign=sign):
            return np.stack([1 - s if sign > 0 else s, t], 1)

        plates.append((name, grid_plate(48, 12, pos, uv)))
    name, x0, yr, zr = FRONT_PLATE
    plates.append((name, grid_plate(2, 2,
                                    lambda s, t: np.stack([np.full_like(s, x0), yr[0] + (yr[1] - yr[0]) * s,
                                                           zr[0] + (zr[1] - zr[0]) * t], 1),
                                    lambda s, t: np.stack([s, t], 1))))
    return plates


def main():
    src = Path(sys.argv[1])
    dst = Path(sys.argv[2])
    scene = trimesh.Scene()
    total_in = total_out = 0
    base4_v = None
    for name, target in TARGETS.items():
        m = trimesh.load(src / f"{name}.obj", force="mesh", process=True, skip_materials=True)
        v = np.asarray(m.vertices, dtype=np.float32)
        f = np.asarray(m.faces, dtype=np.int32)
        total_in += len(f)
        if name == "base_4":
            base4_v = v.astype(np.float64)
        f = strip_lettering(name, v, f)
        if target and len(f) > target:
            f = simplify(v, f, target)
        out = trimesh.Trimesh(vertices=v, faces=f, process=True)
        out.remove_unreferenced_vertices()
        total_out += len(out.faces)
        scene.add_geometry(out, node_name=name, geom_name=name)
        print(f"{name:16s} {len(m.faces):7d} -> {len(out.faces):6d}")
    for name, plate in make_plates(base4_v):
        scene.add_geometry(plate, node_name=name, geom_name=name)
        print(f"{name:16s} 명판 {len(plate.faces)} 면")
    dst.parent.mkdir(parents=True, exist_ok=True)
    scene.export(dst)
    print(f"total faces {total_in} -> {total_out}, {dst.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
