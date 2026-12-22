"""Unitree 휴머노이드/바퀴형 URDF(unitree_ros, BSD-3-Clause)를 웹 시뮬용 GLB + 기구학 JSON 으로 변환.

사용법:
  pip install numpy trimesh scipy meshoptimizer
  python tools/convert_humanoid.py pion   <unitree_ros/robots> web/assets
  python tools/convert_humanoid.py pitron <unitree_ros/robots> web/assets
  python tools/convert_humanoid.py pion-r <unitree_ros/robots> web/assets
  python tools/convert_humanoid.py pion-d <unitree_ros/robots> web/assets

- GLB: 링크마다 메시 1개(노드 이름 = 링크 이름), 링크 좌표계 기준.
- JSON: 관절(부모/자식/원점/축/한계), 링크 재질, 질량. 값은 URDF 그대로이며 웹 쪽 humanoid.js 가 읽는다.
- 원본 제품 글자가 있는 부분은 SKIP / LETTERS 로 제거한다.
"""
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import meshoptimizer
import numpy as np
import trimesh

ROBOTS = {
    "pion": {"urdf": "g1_description/g1_29dof_rev_1_0.urdf", "skip": ["logo_link"], "faces": 5200,
             "more": {"torso_link": 14000, "head_link": 9000, "pelvis": 6000}},
    "pitron": {"urdf": "h2_description/H2.urdf", "skip": [], "faces": 5200,
               "more": {"torso_link": 14000, "head_yaw_link": 10000, "pelvis": 6000}},
    # 발목 링크 봉과 크랭크는 URDF 에서 고정 관절이라 발목이 움직이면 어긋나므로 뺀다
    "pion-r": {"urdf": "r1_description/R1.urdf", "root": "pelvis_link", "faces": 5200,
               "skip": ["imu_in_pelvis_link", *[f"{s}_ankle_{k}" for s in ("left", "right") for k in
                        ("A_link", "A_rod_link", "B_link", "B_rod_link", "constraint_A_link", "constraint_B_link")]],
               "more": {"waist_yaw_link": 14000, "head_yaw_link": 9000, "pelvis_link": 6000}},
    "pion-d": {"urdf": "g1_d_description/g1_d_with_dex1_1.urdf", "root": "AGV_link", "faces": 4200,
               "skip": ["logo_link", "Lidar_Link"],
               "more": {"torso_link": 14000, "head_link": 9000, "AGV_link": 6000, "Pitching_Link": 6000, "Yaw_Link": 6000}},
}


def nums(s, n=3):
    return [float(x) for x in s.split()] if s else [0.0] * n


def simplify(v, f, target):
    v = np.ascontiguousarray(v, dtype=np.float32)
    idx = np.ascontiguousarray(f.reshape(-1), dtype=np.uint32)
    dst, err = np.zeros_like(idx), np.zeros(1, np.float32)
    n = meshoptimizer.simplify(dst, idx, v, len(idx), len(v), v.strides[0], target * 3, 0.02, 0, err)
    return dst[:n].reshape(-1, 3).astype(np.int32)


def main():
    name, root, out = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])
    cfg = ROBOTS[name]
    urdf = root / cfg["urdf"]
    r = ET.parse(urdf).getroot()
    scene = trimesh.Scene()
    links, mass, total_in, total_out = {}, 0.0, 0, 0
    for ln in r.findall("link"):
        lname = ln.get("name")
        inertial = ln.find("inertial")
        m = float(inertial.find("mass").get("value")) if inertial is not None else 0.0
        mass += m
        vis = ln.find("visual")
        info = {"mass": round(m, 4)}
        if inertial is not None:
            info["com"] = nums(inertial.find("origin").get("xyz"))
        if vis is not None and lname not in cfg["skip"]:
            path = urdf.parent / vis.find("geometry/mesh").get("filename")
            mesh = trimesh.load(path, force="mesh", process=True)
            mesh.merge_vertices(digits_vertex=5)
            v, f = np.asarray(mesh.vertices, np.float32), np.asarray(mesh.faces, np.int32)
            v = v + np.float32(nums(vis.find("origin").get("xyz")))
            total_in += len(f)
            target = cfg["more"].get(lname, cfg["faces"])
            if len(f) > target:
                f = simplify(v, f, target)
            g = trimesh.Trimesh(vertices=v, faces=f, process=False)
            g.remove_unreferenced_vertices()
            total_out += len(g.faces)
            scene.add_geometry(g, node_name=lname, geom_name=lname)
            m_ = vis.find("material")
            info["mat"] = m_.get("name") if m_ is not None else ""
            print(f"{lname:28s} {len(mesh.faces):7d} -> {len(g.faces):6d}  {g.bounds.round(3).tolist()}")
        links[lname] = info
    joints = []
    for j in r.findall("joint"):
        o, a, lim = j.find("origin"), j.find("axis"), j.find("limit")
        fixed = j.get("type") == "fixed"
        joints.append({
            "name": j.get("name"), "parent": j.find("parent").get("link"), "child": j.find("child").get("link"),
            "xyz": nums(o.get("xyz")) if o is not None else [0, 0, 0],
            "rpy": nums(o.get("rpy")) if o is not None else [0, 0, 0],
            **({} if fixed else {"axis": nums(a.get("xyz")), "lim": [float(lim.get("lower")), float(lim.get("upper"))] if lim is not None else [-1e9, 1e9]}),
            **({"slide": True} if j.get("type") == "prismatic" else {}),
        })
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{name}.json").write_text(json.dumps({"root": cfg.get("root", "pelvis"), "mass": round(mass, 3), "links": links, "joints": joints}, separators=(",", ":")))
    scene.export(out / f"{name}.glb")
    print(f"faces {total_in} -> {total_out}, {(out / f'{name}.glb').stat().st_size / 1024:.0f} KB, mass {mass:.1f} kg")


if __name__ == "__main__":
    main()
