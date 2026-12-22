// 가상 산업단지 월드: 창고(랙), 사무동, 컨테이너 야적장, 주차장, 탱크 설비, 공원, 외곽 펜스.
// 장애물은 모두 회전 박스(OBB)로 관리 -> 충돌, 카메라 가림 판정, 내비게이션 격자에 공통 사용.
import * as THREE from 'three';
import { applyNormal, applyTexture, boxWorldUV, loadTexture, weather, worldUV } from './textures.js';
import { Foliage } from './foliage.js';
import { GFX } from './gfx.js';
import { carKinds, makeBenchModel, makeCarModel } from './models.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import { buildCourse, courseHeight, updateCourse } from './course.js';

const BENCH_YAW = Math.PI; // 벤치 모델 원본 정면(-y) 을 +y 로
const rnd = (() => { let s = 12345; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();

function canvasTex(w, h, draw, repeat = [1, 1]) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = GFX.anisotropy;
  return t;
}

function noiseFill(g, w, h, base, amp, n = 6000) {
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  for (let i = 0; i < n; i++) {
    const v = (rnd() - 0.5) * amp;
    g.fillStyle = `rgba(${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${Math.abs(v)})`;
    g.fillRect(rnd() * w, rnd() * h, 2, 2);
  }
}

export class World {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;   // 하늘 이미지 -> 반사 환경 맵 변환용
    this.obstacles = [];      // {cx,cy,hx,hy,rot,z0,z1,occlude,kind}
    this.detectables = [];    // 정적 탐지 대상 (차량 등)
    this.terrain = [];        // 높이 지형: 데크/계단/경사로 (groundHeight 해석식)
    this.careZones = [];      // 감속 구간 {x0,x1,y0,y1,label,vx,raise(발 높이),clear(몸통 충돌체 간격)}
    this.ladders = [];        // 사다리 (robot.js 등반 모드)
    this.course = [];         // 지형 코스 구간 {name, wps}
    this.seesaw = null;
    this.terrainColliders = []; // 물리 충돌체 설명 (physics.js)
    this.props = [];          // 동적 소품 (콘 등) — physics.js 가 강체로 만든다
    this.physics = null;
    this.lamps = [];
    this.windowMats = [];
    this._layout();
    this.mats = this._materials();
    this._build();
    this._lights();
    this.buildNavGrid(0.5, 0.58);
  }

  /** 월드 크기, 충전소, 구역 (다른 배경은 이 함수와 _build 를 바꿔 끼운다) */
  _layout() {
    this.kind = 'site';
    this.bounds = { x0: -75, x1: 75, y0: -75, y1: 48 };
    this.dock = { x: 2, y: -36, yaw: Math.PI / 2 };
    this.zones = {
      warehouse: { x0: 10.3, x1: 59.7, y0: 0.3, y1: 34.7, name: '물류창고' },
      office: { x0: -62, x1: -32, y0: 12, y1: 36, name: '사무동' },
      containers: { x0: -23, x1: 3, y0: 7, y1: 40, name: '컨테이너 야적장' },
      parking: { x0: -63, x1: -27, y0: -40, y1: -10, name: '주차장' },
      tanks: { x0: -22, x1: -3, y0: -32, y1: -16, name: '탱크 설비' },
      park: { x0: 18, x1: 68, y0: -43, y1: -12, name: '공원/녹지' },
      gate: { x0: -8, x1: 14, y0: -46, y1: -34, name: '정문' },
      course: { x0: -41, x1: -5, y0: -1.2, y1: 7.4, name: '지형 코스' },
      site: { x0: -70, x1: 70, y0: -45, y1: 45, name: '단지' },
    };
  }

  _materials() {
    const M = (o) => new THREE.MeshStandardMaterial(o);
    const mats = {
      asphalt: M({ map: canvasTex(256, 256, (g, w, h) => noiseFill(g, w, h, '#4a4d52', 0.18), [40, 30]), roughness: 0.95 }),
      grass: M({ map: canvasTex(256, 256, (g, w, h) => noiseFill(g, w, h, '#4f7a3a', 0.25, 9000), [60, 60]), roughness: 1 }),
      park: M({ map: canvasTex(256, 256, (g, w, h) => noiseFill(g, w, h, '#5c8a43', 0.25, 9000), [14, 9]), roughness: 1 }),
      concrete: M({ map: canvasTex(256, 256, (g, w, h) => {
        noiseFill(g, w, h, '#a9a9a3', 0.12);
        g.strokeStyle = 'rgba(0,0,0,0.15)'; g.lineWidth = 2; g.strokeRect(0, 0, w, h);
      }, [12, 9]), roughness: 0.85 }),
      road: M({ color: 0x3a3c40, roughness: 0.9 }),
      gravel: M({ color: 0xb8a27a, roughness: 1 }),
      slab: M({ color: 0xb8bcc2, roughness: 0.85 }),
      wood: M({ color: 0xa9804f, roughness: 0.85 }),
      log: M({ color: 0x7a5636, roughness: 0.95 }),
      line: M({ color: 0xe8e8e0, roughness: 0.6 }),
      yellow: M({ color: 0xe0b020, roughness: 0.6 }),
      floorYellow: M({ color: 0xe0b020, roughness: 0.6 }),
      wallWh: M({ color: 0xc9ccd1, roughness: 0.8 }),
      wallBlue: M({ color: 0x5a7fa6, roughness: 0.7 }),
      roof: M({ color: 0x7c8088, roughness: 0.8 }),
      rack: M({ color: 0x2b5fb0, roughness: 0.5, metalness: 0.4 }),
      beam: M({ color: 0xe07020, roughness: 0.5, metalness: 0.3 }),
      box: M({ color: 0xb88a55, roughness: 0.9 }),
      boxDark: M({ color: 0x8f6a3f, roughness: 0.9 }),
      pallet: M({ color: 0x9c7c52, roughness: 0.9 }),
      metal: M({ color: 0x9aa2aa, roughness: 0.4, metalness: 0.6 }),
      fence: M({ color: 0x8a9098, roughness: 0.5, metalness: 0.5, transparent: true, opacity: 0.55 }),
      post: M({ color: 0x5c6168, roughness: 0.5, metalness: 0.5 }),
      glass: M({ color: 0x4a6078, roughness: 0.08, metalness: 0.85 }),
      dock: M({ color: 0x1d8f5a, roughness: 0.5, emissive: 0x0a3a20 }),
      tank: M({ color: 0xdfe3e6, roughness: 0.4, metalness: 0.5 }),
    };
    // 실제 크기 기준 UV 타일 (m). 박스 생성 전에 지정해야 한다.
    mats.wallWh.userData.tile = [3, 3];
    mats.roof.userData.tile = [4, 4];
    mats.fence.userData.tile = [2.2, 2.2];
    mats.road.userData.tile = [5, 5];
    mats.gravel.userData.tile = [2.5, 2.5];
    mats.slab.userData.tile = [3, 3];
    mats.wood.userData.tile = [2, 2];
    mats.log.userData.tile = [0.8, 0.8];
    // 외부 이미지가 있으면 교체 (없으면 위 색/코드 텍스처 유지)
    mats.asphalt.map.repeat.multiplyScalar(2.2); // 골재가 실제 크기(1~2 cm)로 보이게
    mats.grass.map.repeat.set(160, 160);
    mats.park.map.repeat.set(20, 12.4);
    applyTexture(mats.asphalt, 'asphalt', { keepRepeat: true, normal: 0.8 });
    for (const k of ['grass', 'park']) {
      applyTexture(mats[k], 'lawn', { keepRepeat: true, normal: 1, onMissing: () => applyTexture(mats[k], k, { keepRepeat: true }) });
    }
    applyTexture(mats.concrete, 'floor', { keepRepeat: true, normal: 0.6, onLoad: () => { mats.concrete.roughness = 0.55; }, onMissing: () => applyTexture(mats.concrete, 'concrete', { keepRepeat: true }) });
    weather(mats.asphalt, { blotch: 0.38, scale: 8 });
    weather(mats.road, { blotch: 0.3, scale: 5 });
    weather(mats.grass, { blotch: 0.4, scale: 14 });
    weather(mats.park, { blotch: 0.35, scale: 6 });
    weather(mats.gravel, { blotch: 0.3, scale: 3 });
    weather(mats.concrete, { blotch: 0.3, scale: 5 });
    weather(mats.slab, { blotch: 0.3, scale: 1.5, grime: 0.6 });
    weather(mats.wood, { blotch: 0.3, scale: 0.8 });
    weather(mats.wallWh, { blotch: 0.12, scale: 5, grime: 0.7 });
    weather(mats.wallBlue, { blotch: 0.12, scale: 4, grime: 0.6 });
    weather(mats.tank, { blotch: 0.12, scale: 3, grime: 0.9 });
    weather(mats.yellow, { blotch: 0.3, scale: 0.7 });
    weather(mats.line, { blotch: 0.45, scale: 0.6 });
    weather(mats.floorYellow, { blotch: 0.4, scale: 0.8 });
    applyTexture(mats.road, 'road', { normal: 1.2 });
    applyTexture(mats.gravel, 'gravel', { normal: 1 });
    applyTexture(mats.slab, 'concrete', { normal: 0.5 });
    applyTexture(mats.wood, 'wood', { normal: 1 });
    applyTexture(mats.log, 'bark', { normal: 1 });
    applyTexture(mats.wallWh, 'wall', { normal: 1 });
    applyTexture(mats.roof, 'roof', { normal: 1 });
    applyTexture(mats.box, 'cardboard');
    // 두 번째 상자 무늬: cardboard2 가 없으면 cardboard 를 어둡게 써서 구분
    applyTexture(mats.boxDark, 'cardboard2', {
      onMissing: () => applyTexture(mats.boxDark, 'cardboard', { onLoad: () => mats.boxDark.color.set(0xc9b9a2) }),
    });
    applyTexture(mats.pallet, 'pallet', { normal: 1 });
    applyTexture(mats.tank, 'tank');
    // 철망 펜스: 투명 배경 PNG 를 alphaTest 로 잘라 그림
    applyTexture(mats.fence, 'fence', {
      onLoad: () => Object.assign(mats.fence, { transparent: false, opacity: 1, alphaTest: 0.4, side: THREE.DoubleSide }),
    });
    applyTexture(mats.dock, 'dock_pad', { onLoad: () => mats.dock.emissive.set(0x051a10) });
    return mats;
  }

  // ---------------------------------------------------------------- helpers
  box(cx, cy, w, d, h, mat, { rot = 0, z0 = 0, collide = true, occlude = true, kind = 'box', shadow = true } = {}) {
    const geom = new THREE.BoxGeometry(w, d, h);
    if (mat.userData.tile) boxWorldUV(geom, mat.userData.tile);
    const m = new THREE.Mesh(geom, mat);
    m.position.set(cx, cy, z0 + h / 2);
    m.rotation.z = rot;
    m.castShadow = shadow; m.receiveShadow = true;
    this.scene.add(m);
    if (collide || occlude) {
      this.obstacles.push({ cx, cy, hx: w / 2, hy: d / 2, rot, z0, z1: z0 + h, occlude, collide, kind });
    }
    return m;
  }

  plane(x0, y0, x1, y1, mat, z = 0.002) {
    // 겹친 바닥면 z-fighting 방지: 높은 층일수록 depth 를 앞으로 당김 (16bit depth 환경 대응)
    if (z > 0 && !mat.polygonOffset) {
      const layer = Math.round(z / 0.001);
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = -layer;
      mat.polygonOffsetUnits = -layer * 4;
    }
    const geom = new THREE.PlaneGeometry(x1 - x0, y1 - y0);
    if (mat.userData.tile) { // 월드 좌표 기준 무늬: 이어진 도로끼리 무늬가 끊기지 않음
      const uv = geom.attributes.uv, [tx, ty] = mat.userData.tile;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (x0 + uv.getX(i) * (x1 - x0)) / tx, (y0 + uv.getY(i) * (y1 - y0)) / ty);
    }
    const m = new THREE.Mesh(geom, mat);
    m.position.set((x0 + x1) / 2, (y0 + y1) / 2, z);
    m.receiveShadow = true;
    this.scene.add(m);
    return m;
  }

  // ---------------------------------------------------------------- build
  _build() {
    const M = this.mats;
    this.plane(-200, -200, 200, 200, M.grass, 0);
    this.plane(-70, -45, 70, 45, M.asphalt, 0.003);
    this.plane(-6, -75, 6, -45, M.road, 0.004);
    this.plane(18, -43, 68, -12, M.park, 0.006);
    // 도로/차선
    this.plane(-66, -8, 66, -2, M.road, 0.005);
    this.plane(-4, -45, 4, -8, M.road, 0.005);
    this.plane(29, -8, 38, 0, M.road, 0.005);
    for (let x = -64; x < 64; x += 4) this.plane(x, -5.1, x + 2, -4.9, M.line, 0.007);
    for (let y = -44; y < -9; y += 4) this.plane(-0.1, y, 0.1, y + 2, M.line, 0.007);

    this._fence();
    this._warehouse();
    this._office();
    this._containers();
    this._parking();
    this._tanks();
    this._park();
    this._gateHouse();
    this._lampPosts();
    this._dock();
    this._signs();
    this._inspectionDeck();
    this._officeSteps();
    buildCourse(this);
  }

  /** 벽 표지판: 이미지가 있을 때만 생성. phi = 표지판이 바라보는 방향(rad), w = 폭 m (높이는 이미지 비율) */
  _sign(name, x, y, z, w, phi) {
    loadTexture(name).then((t) => {
      if (!t) return;
      const h = w * t.image.height / t.image.width;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: t, roughness: 0.6 }));
      m.rotation.order = 'ZXY';
      m.rotation.set(Math.PI / 2, 0, phi + Math.PI / 2);
      m.position.set(x, y, z);
      this.scene.add(m);
    });
  }

  _signs() {
    const N = Math.PI / 2, S = -Math.PI / 2, E = 0, W = Math.PI;
    this._sign('sign_warehouse', 33.5, -0.17, 7.0, 5.4, S);   // 창고 남쪽 하역문 위 (외부)
    this._sign('sign_forklift', 28.0, 0.17, 2.0, 0.8, N);     // 창고 내부 남쪽 벽
    this._sign('sign_ppe', 39.0, 0.17, 2.0, 0.8, N);
    this._sign('sign_nosmoking', 35.0, 34.83, 2.0, 0.8, S);   // 창고 내부 북쪽 벽
    this._sign('sign_exit', 10.17, 15.5, 3.1, 0.9, E);        // 서쪽 출입문 위 (내부)
    this._sign('sign_office', -47.0, 11.98, 5.2, 5.0, S);     // 사무동 입구 캐노피 위
    this._sign('sign_gate', 6.98, -41.0, 1.8, 1.2, W);        // 경비실 도로 쪽 벽
  }

  _fence() {
    const M = this.mats;
    const seg = (x0, y0, x1, y1) => {
      const len = Math.hypot(x1 - x0, y1 - y0);
      const rot = Math.atan2(y1 - y0, x1 - x0);
      this.box((x0 + x1) / 2, (y0 + y1) / 2, len, 0.06, 2.2, M.fence, { rot, occlude: false, kind: 'fence', shadow: false });
      const n = Math.floor(len / 3);
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const p = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.3, 6), M.post);
        p.rotation.x = Math.PI / 2;
        p.position.set(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 1.15);
        this.scene.add(p);
      }
    };
    seg(-70, -45, -6, -45); seg(6, -45, 70, -45);
    seg(70, -45, 70, 45); seg(70, 45, -70, 45); seg(-70, 45, -70, -45);
    // 정문 기둥/차단기
    this.box(-6.3, -45, 0.6, 0.6, 2.6, M.wallBlue, { kind: 'gate' });
    this.box(6.3, -45, 0.6, 0.6, 2.6, M.wallBlue, { kind: 'gate' });
    const bar = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.08, 0.08), M.yellow);
    bar.position.set(5.9, -45.6, 3.4);
    bar.rotation.y = -1.35; // 차단기 올라간 상태
    this.scene.add(bar);
  }

  _warehouse() {
    const M = this.mats;
    const x0 = 10, x1 = 60, y0 = 0, y1 = 35, H = 9, t = 0.3;
    this.plane(x0, y0, x1, y1, M.concrete, 0.008);
    const wall = (cx, cy, w, d) => this.box(cx, cy, w, d, H, M.wallWh, { kind: 'wall' });
    wall((x0 + 30) / 2, y0, 30 - x0, t);           // 남쪽 (하역문 30~37)
    wall((37 + x1) / 2, y0, x1 - 37, t);
    this.box(33.5, y0, 7, t, H - 5, M.wallBlue, { z0: 5, collide: false, kind: 'wall' });
    wall((x0 + x1) / 2, y1, x1 - x0, t);           // 북쪽
    wall(x0, (y0 + 14) / 2, t, 14);                 // 서쪽 (출입문 14~17)
    wall(x0, (17 + y1) / 2, t, y1 - 17);
    this.box(x0, 15.5, t, 3, H - 2.6, M.wallWh, { z0: 2.6, collide: false, kind: 'wall' });
    wall(x1, (y0 + y1) / 2, t, y1 - y0);            // 동쪽
    // 지붕 (로봇이 실내에 있으면 숨김)
    this.roof = new THREE.Mesh(boxWorldUV(new THREE.BoxGeometry(x1 - x0 + 0.6, y1 - y0 + 0.6, 0.3), M.roof.userData.tile), M.roof);
    M.roof.emissive.set(0xffffff); M.roof.emissiveMap = null; M.roof.emissiveIntensity = 0; // 실내 반사광 대용 (setNight)
    this.roof.position.set((x0 + x1) / 2, (y0 + y1) / 2, H + 0.15);
    this.roof.castShadow = true;
    this.scene.add(this.roof);
    // 바닥 안전선
    for (const y of [3.0, 32.5]) this.plane(x0 + 1, y - 0.06, x1 - 1, y + 0.06, M.floorYellow, 0.01);
    this.plane(32.4, 1, 32.55, 34, M.floorYellow, 0.01);
    this.plane(38.45, 1, 38.6, 34, M.floorYellow, 0.01);

    // 랙: 5열 x 2블록 (교차 통로 x=32.5~38.5)
    this.rackRows = [6, 11.5, 17, 22.5, 28];
    this.aisles = [];
    for (const ry of this.rackRows) {
      for (const [ax, bx] of [[14, 32], [39, 56]]) this._rack(ax, bx, ry);
    }
    for (let i = 0; i < this.rackRows.length - 1; i++) {
      this.aisles.push((this.rackRows[i] + this.rackRows[i + 1]) / 2);
    }
    // 하역장 팔레트/지게차
    for (let i = 0; i < 4; i++) this._pallet(26 + i * 1.5, 2.2, i % 2 === 0 ? 2 : 1);
    this._forklift(44, 2.6, 0);
    // 실내등 (야간)
    this.indoorLights = [];
    for (const [lx, ly] of [[22, 9], [47, 9], [22, 25], [47, 25]]) {
      const l = new THREE.PointLight(0xfff2d8, 0, 26, 1.4);
      l.position.set(lx, ly, 8);
      this.scene.add(l);
      this.indoorLights.push(l);
    }
  }

  _rack(xa, xb, y) {
    const M = this.mats;
    const depth = 1.2, h = 4.6;
    this.obstacles.push({ cx: (xa + xb) / 2, cy: y, hx: (xb - xa) / 2, hy: depth / 2, rot: 0, z0: 0, z1: h, occlude: true, collide: true, kind: 'rack' });
    const g = new THREE.Group();
    const upG = new THREE.BoxGeometry(0.1, 0.1, h);
    for (let x = xa; x <= xb + 0.01; x += 2.25) {
      for (const dy of [-depth / 2, depth / 2]) {
        const u = new THREE.Mesh(upG, M.rack);
        u.position.set(x, y + dy, h / 2);
        g.add(u);
      }
    }
    const beamG = new THREE.BoxGeometry(xb - xa, 0.08, 0.12);
    for (const z of [0.15, 1.6, 3.05, 4.5]) {
      for (const dy of [-depth / 2, depth / 2]) {
        const b = new THREE.Mesh(beamG, M.beam);
        b.position.set((xa + xb) / 2, y + dy, z);
        g.add(b);
      }
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(xb - xa, depth, 0.03), M.metal);
      shelf.position.set((xa + xb) / 2, y, z + 0.07);
      g.add(shelf);
    }
    // 적재 박스 (instanced)
    const boxG = new THREE.BoxGeometry(1, 1, 1);
    const inst = new THREE.InstancedMesh(boxG, M.box, 120);
    const mtx = new THREE.Matrix4();
    let n = 0;
    for (const z of [0.2, 1.65, 3.1]) {
      for (let x = xa + 0.6; x < xb - 0.5 && n < 120; x += 1.12) {
        if (rnd() < 0.18) continue;
        const sx = 0.8 + rnd() * 0.25, sz = 0.6 + rnd() * 0.6;
        mtx.compose(new THREE.Vector3(x, y + (rnd() - 0.5) * 0.15, z + 0.1 + sz / 2),
          new THREE.Quaternion(), new THREE.Vector3(sx, 0.95, sz));
        inst.setMatrixAt(n++, mtx);
      }
    }
    inst.count = n;
    inst.castShadow = true;
    g.add(inst);
    g.traverse((o) => { if (o.isMesh) o.receiveShadow = true; });
    this.scene.add(g);
  }

  _pallet(x, y, stack) {
    const M = this.mats;
    this.box(x, y, 1.2, 1.0, 0.15, M.pallet, { kind: 'pallet', occlude: false });
    for (let i = 0; i < stack; i++) this.box(x, y, 1.0, 0.9, 0.5, i % 2 ? M.boxDark : M.box, { z0: 0.15 + i * 0.5, collide: false, occlude: true, kind: 'pallet' });
  }

  /** 카운터밸런스 지게차 (절차적, 재질별 병합 -> draw call 3). 로컬 +x 가 포크 방향 */
  _forklift(x, y, rot) {
    const parts = { body: [], dark: [], steel: [] };
    const box = (k, x0, x1, y0, y1, z0, z1) => {
      parts[k].push(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2));
    };
    const wheel = (px, py, r, w) => parts.dark.push(new THREE.CylinderGeometry(r, r, w, 16).translate(px, py, r));
    box('body', -1.0, 0.95, -0.53, 0.53, 0.25, 0.8);     // 섀시
    box('body', -1.12, -0.55, -0.55, 0.55, 0.3, 1.15);   // 카운터웨이트
    box('body', 0.45, 0.95, -0.45, 0.45, 0.8, 1.15);     // 계기판
    box('dark', -0.65, -0.2, -0.25, 0.25, 0.8, 0.93);    // 시트
    box('dark', -0.7, -0.6, -0.25, 0.25, 0.93, 1.35);    // 등받이
    box('dark', 0.42, 0.48, -0.03, 0.03, 1.15, 1.45);    // 조향축
    parts.dark.push(new THREE.TorusGeometry(0.14, 0.02, 6, 16).rotateY(-0.9).translate(0.38, 0, 1.47)); // 핸들
    for (const px of [0.75, -0.85]) for (const py of [-0.5, 0.5]) box('dark', px - 0.03, px + 0.03, py - 0.03, py + 0.03, 0.8, 2.15); // 가드 기둥
    box('dark', -0.9, 0.8, -0.53, 0.53, 2.15, 2.2);      // 가드 지붕
    for (const py of [-0.33, 0.33]) box('steel', 1.08, 1.16, py - 0.05, py + 0.05, 0.1, 2.45); // 마스트 레일
    box('steel', 1.08, 1.16, -0.38, 0.38, 2.35, 2.43);   // 마스트 상부
    box('steel', 1.17, 1.22, -0.48, 0.48, 0.12, 0.62);   // 캐리지
    for (const py of [-0.3, 0.3]) {
      box('steel', 1.22, 2.27, py - 0.05, py + 0.05, 0.04, 0.09); // 포크
      box('steel', 1.22, 1.27, py - 0.05, py + 0.05, 0.04, 0.6);
    }
    wheel(0.6, -0.46, 0.3, 0.22); wheel(0.6, 0.46, 0.3, 0.22);
    wheel(-0.75, -0.46, 0.25, 0.2); wheel(-0.75, 0.46, 0.25, 0.2);
    const mats = {
      body: this.mats.yellow,
      dark: new THREE.MeshStandardMaterial({ color: 0x1e1f22, roughness: 0.7 }),
      steel: new THREE.MeshStandardMaterial({ color: 0x3a3d42, roughness: 0.45, metalness: 0.6 }),
    };
    const g = new THREE.Group();
    for (const k of Object.keys(parts)) {
      const m = new THREE.Mesh(mergeGeometries(parts[k]), mats[k]);
      m.castShadow = true; m.receiveShadow = true;
      g.add(m);
    }
    g.position.set(x, y, 0);
    g.rotation.z = rot;
    this.scene.add(g);
    const c = Math.cos(rot), s = Math.sin(rot);
    const at = (lx, ly) => ({ cx: x + c * lx - s * ly, cy: y + s * lx + c * ly });
    this.obstacles.push({ ...at(-0.08, 0), hx: 1.06, hy: 0.56, rot, z0: 0, z1: 2.2, occlude: true, collide: true, kind: 'forklift' });
    this.obstacles.push({ ...at(1.17, 0), hx: 0.1, hy: 0.5, rot, z0: 0, z1: 2.45, occlude: true, collide: true, kind: 'forklift' });
    this.obstacles.push({ ...at(1.75, 0), hx: 0.53, hy: 0.36, rot, z0: 0, z1: 0.1, occlude: false, collide: true, kind: 'forklift' });
  }

  _office() {
    const M = this.mats;
    const x0 = -62, x1 = -32, y0 = 12, y1 = 36, H = 12;
    const winTex = canvasTex(128, 128, (g, w, h) => {
      g.fillStyle = '#b9bec6'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#28384a';
      for (let yy = 12; yy < h; yy += 32) for (let xx = 8; xx < w; xx += 32) g.fillRect(xx, yy, 18, 16);
    });
    const mat = new THREE.MeshStandardMaterial({ map: winTex, roughness: 0.7, emissive: 0xffd890, emissiveIntensity: 0 });
    mat.userData.tile = [4, 4]; // 이미지 1장 = 폭 4 m x 높이 4 m (1개 층)
    const emi = canvasTex(128, 128, (g, w, h) => {
      g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
      for (let yy = 12; yy < h; yy += 32) for (let xx = 8; xx < w; xx += 32) {
        g.fillStyle = rnd() < 0.55 ? '#ffe2a0' : '#000'; g.fillRect(xx, yy, 18, 16);
      }
    });
    mat.emissiveMap = emi;
    weather(mat, { blotch: 0.1, scale: 6, grime: 0.45 });
    this.windowMats.push(mat);
    // 외부 이미지: 낮 텍스처가 있으면 교체. 야간 마스크가 없으면 발광 끔 (배치가 달라 코드 마스크와 안 맞음)
    applyTexture(mat, 'office_day', {
      normal: 1,
      onLoad: () => {
        applyTexture(mat, 'office_night', { prop: 'emissiveMap', onMissing: () => { mat.emissive.set(0x000000); } });
        // 반사용 외벽은 반드시 office_day 다음에 (먼저 받으면 덮어써짐)
        if (GFX.normals) loadTexture('office_glass').then((t) => { if (t) { mat.map = t; mat.needsUpdate = true; } });
      },
    });
    if (GFX.normals) { // 유리창만 매끈하게: 하늘이 비침
      for (const prop of ['roughnessMap', 'metalnessMap']) applyTexture(mat, 'office_r', { prop, onLoad: () => { mat.roughness = 1; mat.metalness = 1; } });
    }
    this.box((x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, H, mat, { kind: 'building' });
    this.box((x0 + x1) / 2, y0 - 1.5, 8, 3, 0.3, M.wallBlue, { z0: 3.2, collide: false, occlude: false, kind: 'canopy' });
    this.box((x0 + x1) / 2 - 3.6, y0 - 2.8, 0.3, 0.3, 3.2, M.post, { kind: 'post' });
    this.box((x0 + x1) / 2 + 3.6, y0 - 2.8, 0.3, 0.3, 3.2, M.post, { kind: 'post' });
  }

  _containers() {
    const colors = [0xb8402e, 0x2e6bb8, 0x3c8a4a, 0xd08a2a, 0x7a7f86, 0x8a3a8a];
    const W = 2.44, L = 6.06, Hc = 2.59;
    const mats = [], ribs = [], boxes = [];
    // 양 끝면(y 방향 면)은 문 이미지 1장이 꽉 차도록 UV 재설정
    const endFaceUV = (g, w, h) => {
      const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
      for (let i = 0; i < pos.count; i++) {
        if (Math.abs(nor.getY(i)) < 0.5) continue;
        const u = (pos.getX(i) + w / 2) / w;
        uv.setXY(i, nor.getY(i) > 0 ? 1 - u : u, (pos.getZ(i) + h / 2) / h);
      }
      uv.needsUpdate = true;
    };
    for (const cx of [-19, -13, -7, -1]) {
      for (const cy of [11, 18.5, 26, 33.5]) {
        if (rnd() < 0.15) continue;
        const stack = rnd() < 0.45 ? 2 : 1;
        for (let k = 0; k < stack; k++) {
          const mat = new THREE.MeshStandardMaterial({ color: colors[Math.floor(rnd() * colors.length)], roughness: 0.6, metalness: 0.3 });
          weather(mat, { blotch: 0.22, scale: 1.6, grime: 1.0 });
          mat.userData.tile = [L, Hc]; // 긴 측면에 이미지 1장
          const m = this.box(cx, cy, W, L, Hc, mat, { z0: k * Hc, collide: k === 0, kind: 'container' });
          endFaceUV(m.geometry, W, Hc);
          boxes.push(m);
          const rib = new THREE.Mesh(new THREE.BoxGeometry(W + 0.04, L - 0.4, Hc - 0.3),
            new THREE.MeshStandardMaterial({ color: mat.color.clone().multiplyScalar(0.8), roughness: 0.7, wireframe: false }));
          rib.position.copy(m.position);
          this.scene.add(rib);
          mats.push(mat); ribs.push(rib);
        }
      }
    }
    // 외부 이미지(회색조 골판)는 컨테이너 색과 곱해진다. 적용되면 가짜 골판(rib) 박스는 숨김
    applyTexture(mats, 'container', { keepColor: true, normal: 1, onLoad: () => ribs.forEach((r) => { r.visible = false; }) });
    // 컨테이너 문(끝면): BoxGeometry 면 순서 [+x, -x, +y, -y, +z, -z] 중 +y/-y 에 문 재질
    loadTexture('container_door').then((t) => {
      if (!t) return;
      for (const b of boxes) {
        const side = b.material, door = side.clone();
        weather(door, side.userData.weather); // clone 은 셰이더 수정을 복사하지 않음
        door.map = t;
        door.normalMap = null;
        applyNormal(door, 'container_door', 1);
        b.material = [side, side, door, door, side, side];
      }
    });
  }

  _parking() {
    const M = this.mats;
    const carColors = [0xd0d0d0, 0x202020, 0x8a1c1c, 0x1c3f8a, 0x6a6a6a, 0xe8e8e8, 0x2f5a3a];
    for (const [row, rot] of [[-16, Math.PI / 2], [-34, -Math.PI / 2], [-25.5, Math.PI / 2]]) {
      for (let i = 0; i < 11; i++) {
        const x = -60 + i * 2.9;
        this.plane(x - 1.45, row - 2.6, x - 1.35, row + 2.6, M.line, 0.008);
        if (rnd() < 0.3) continue;
        this._car(x, row, rot + (rnd() - 0.5) * 0.05, carColors[Math.floor(rnd() * carColors.length)]);
      }
    }
  }

  _car(x, y, rot, color) {
    const kinds = carKinds();
    if (kinds.length) {
      const kind = kinds[Math.floor(rnd() * kinds.length)];
      const L = kind === 'Van' ? 4.9 : 4.5;
      const m = makeCarModel(kind, color, L, 1.95);
      const g = m.group;
      g.position.set(x, y, 0);
      g.rotation.z = rot;
      this.scene.add(g);
      const [, W, H] = m.size;
      this.obstacles.push({ cx: x, cy: y, hx: L / 2, hy: W / 2, rot, z0: 0, z1: H, occlude: true, collide: true, kind: 'car' });
      this.detectables.push({ obj: g, cls: 'car', size: [L, W, H], label: 'car' });
      return;
    }
    const body = new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.6 });
    const g = new THREE.Group();
    const lower = new THREE.Mesh(new THREE.BoxGeometry(4.4, 1.8, 0.8), body);
    lower.position.z = 0.65;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.6, 0.65), this.mats.glass);
    cabin.position.set(-0.2, 0, 1.38);
    g.add(lower, cabin);
    for (const [wx, wy] of [[1.4, 0.85], [1.4, -0.85], [-1.4, 0.85], [-1.4, -0.85]]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.25, 12), new THREE.MeshStandardMaterial({ color: 0x111111 }));
      w.position.set(wx, wy, 0.33);
      g.add(w);
    }
    g.position.set(x, y, 0);
    g.rotation.z = rot;
    g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.scene.add(g);
    this.obstacles.push({ cx: x, cy: y, hx: 2.2, hy: 0.9, rot, z0: 0, z1: 1.7, occlude: true, collide: true, kind: 'car' });
    this.detectables.push({ obj: g, cls: 'car', size: [4.4, 1.8, 1.7], label: 'car' });
  }

  _tanks() {
    const M = this.mats;
    for (const [x, y] of [[-17, -22], [-10, -22]]) {
      const t = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 6, 24), M.tank);
      t.rotation.x = Math.PI / 2;
      t.position.set(x, y, 3);
      t.castShadow = true;
      this.scene.add(t);
      this.obstacles.push({ cx: x, cy: y, hx: 2.2, hy: 2.2, rot: 0, z0: 0, z1: 6, occlude: true, collide: true, kind: 'tank' });
    }
    this.box(-6, -28, 3, 1.6, 2, M.metal, { kind: 'generator' });
    this.box(-13.5, -29.5, 16, 0.4, 0.8, M.wallWh, { kind: 'wall' });
  }

  _park() {
    const M = this.mats;
    const F = new Foliage(this.scene);
    const tree = (x, y, s = 1) => {
      F.tree(x, y, s);
      this.obstacles.push({ cx: x, cy: y, hx: 0.3, hy: 0.3, rot: 0, z0: 0, z1: 2.2, occlude: true, collide: true, kind: 'tree' });
      this.obstacles.push({ cx: x, cy: y, hx: 1.3 * s, hy: 1.3 * s, rot: 0, z0: 2.2 * s, z1: 4.6 * s, occlude: true, collide: false, kind: 'canopy' });
    };
    const bush = (x, y) => {
      F.bush(x, y);
      this.obstacles.push({ cx: x, cy: y, hx: 0.85, hy: 0.65, rot: 0, z0: 0, z1: 1.1, occlude: true, collide: true, kind: 'bush' });
    };
    for (let i = 0; i < 38; i++) {
      const x = 21 + rnd() * 45, y = -41 + rnd() * 27;
      if (Math.abs(y + 27) < 1.6) continue; // 산책로
      tree(x, y, 0.85 + rnd() * 0.4);
    }
    for (let i = 0; i < 26; i++) {
      const x = 21 + rnd() * 45, y = -41 + rnd() * 27;
      if (Math.abs(y + 27) < 1.8) continue;
      bush(x, y);
    }
    this.plane(18, -28.2, 68, -25.8, M.gravel, 0.009);
    for (const x of [28, 40, 52]) {
      const b = makeBenchModel();
      if (!b) { this.box(x, -29, 1.8, 0.5, 0.45, M.pallet, { kind: 'bench', occlude: false }); continue; }
      b.group.position.set(x, -29, 0);
      b.group.rotation.z = BENCH_YAW; // 앉는 쪽이 산책로(+y) 를 보게
      this.scene.add(b.group);
      this.obstacles.push({ cx: x, cy: -29, hx: b.size[0] / 2, hy: b.size[1] / 2, rot: 0, z0: 0, z1: b.size[2], occlude: false, collide: true, kind: 'bench' });
    }
    // 외곽 수목
    for (let x = -66; x <= 66; x += 7) { tree(x, 47.5 + rnd(), 1.1); }
    for (let y = -40; y <= 40; y += 8) { tree(-73 + rnd(), y, 1.1); tree(73 + rnd(), y, 1.1); }
    F.build();
    // 공원 잔디 잎 (산책로 제외)
    if (GFX.grass) F.grass(18, -43, 68, -12, 9, (x, y) => Math.abs(y + 27) < 1.35);
  }

  _gateHouse() {
    const M = this.mats;
    this.box(9, -41, 4, 3.4, 3, M.wallWh, { kind: 'building' });
    this.box(9, -41, 4.6, 4, 0.25, M.wallBlue, { z0: 3, collide: false, kind: 'building' });
    this.box(9, -42.75, 2.6, 0.05, 1.2, M.glass, { z0: 1.2, collide: false, occlude: false, kind: 'window' });
  }

  _lampPosts(pts = [[-50, -9], [-30, -9], [-10, -9], [10, -9], [30, -9], [50, -9], [-5, -30], [5, -20], [33, -1], [-20, 4]]) {
    const poleG = new THREE.CylinderGeometry(0.08, 0.1, 6, 8);
    for (const [x, y] of pts) {
      const p = new THREE.Mesh(poleG, this.mats.post);
      p.rotation.x = Math.PI / 2; p.position.set(x, y, 3);
      this.scene.add(p);
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.25, 0.12),
        new THREE.MeshStandardMaterial({ color: 0x333333, emissive: 0xffe6b0, emissiveIntensity: 0 }));
      head.position.set(x, y, 6);
      this.scene.add(head);
      this.windowMats.push(head.material);
      this.obstacles.push({ cx: x, cy: y, hx: 0.15, hy: 0.15, rot: 0, z0: 0, z1: 6, occlude: false, collide: true, kind: 'pole' });
      this.lamps.push({ x, y });
    }
    this.lampLights = [];
    for (let i = 0; i < 6; i++) {
      const l = new THREE.PointLight(0xffd9a0, 0, 22, 1.6);
      l.position.set(0, 0, 5.8);
      this.scene.add(l);
      this.lampLights.push(l);
    }
  }

  _dock() {
    const d = this.dock;
    const pad = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.0, 0.04), this.mats.dock);
    pad.position.set(d.x, d.y, 0.02);
    pad.receiveShadow = true;
    this.scene.add(pad);
    this.box(d.x + 0.95, d.y, 0.3, 1.0, 0.9, this.mats.metal, { kind: 'dock' });
    const c = document.createElement('canvas'); c.width = 256; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#1d8f5a'; g.fillRect(0, 0, 256, 64);
    g.fillStyle = '#fff'; g.font = 'bold 36px sans-serif'; g.fillText('CHARGE', 52, 46);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.27), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c) }));
    sign.position.set(d.x + 0.79, d.y, 0.7);
    sign.rotation.set(Math.PI / 2, -Math.PI / 2, 0);
    this.scene.add(sign);
    // 외부 표지판 이미지: 폭 0.9 m 로 맞추고 비율대로 높이를 정해 기둥 위에 세움
    applyTexture(sign.material, 'dock_sign', {
      onLoad: (t) => {
        const w = 0.9, h = w * t.image.height / t.image.width;
        sign.geometry.dispose();
        sign.geometry = new THREE.PlaneGeometry(w, h);
        sign.position.z = 0.9 + h / 2 + 0.02;
      },
    });
  }

  // ---------------------------------------------------------------- lights
  _lights() {
    const s = this.scene;
    this.hemi = new THREE.HemisphereLight(0xcfe6ff, 0x5a6048, 1.0);
    s.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(GFX.shadow, GFX.shadow);
    const sc = this.sun.shadow.camera;
    sc.left = -30; sc.right = 30; sc.top = 30; sc.bottom = -30; sc.near = 1; sc.far = 120;
    this.sun.shadow.bias = -0.0005;
    this.sunOffset = new THREE.Vector3(-30, -20, 41); // 하늘 사진의 해 방향(고도 약 49도)과 같게
    s.add(this.sun, this.sun.target);
    s.fog = new THREE.Fog(0xbfd4e6, 60, 220);
    this.bgColor = new THREE.Color(0xbfd4e6);
    s.background = this.bgColor;
    this.sky = { day: null, night: null };
    this.env = { day: null, night: null };
    // 하늘 이미지는 Y-up 파노라마 -> Z-up 월드에 맞게 세움
    s.backgroundRotation.x = s.environmentRotation.x = Math.PI / 2;
    const pmrem = this.renderer ? new THREE.PMREMGenerator(this.renderer) : null;
    for (const k of ['day', 'night']) {
      loadTexture(k === 'day' ? 'sky_photo' : 'sky_night').then((t) => t || loadTexture(`sky_${k}`)).then((t) => {
        if (!t) return;
        t.mapping = THREE.EquirectangularReflectionMapping;
        t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
        this.sky[k] = t;
        if (pmrem) this.env[k] = pmrem.fromEquirectangular(t).texture; // 반사/주변광
        this.setNight(this.night);
      });
    }
    this.setNight(false);
  }

  setNight(night) {
    this.night = night;
    const s = this.scene;
    const env = night ? this.env.night : this.env.day;
    s.environment = env;
    s.environmentIntensity = night ? 1.0 : 1.15;
    this.hemi.intensity = night ? 0.12 : env ? 0.3 : 1.0; // 환경 맵이 주변광을 나눠 맡음
    this.hemi.color.set(night ? 0x5070a0 : 0xcfe6ff);
    this.sun.intensity = night ? 0.15 : env ? 3.4 : 2.2;
    this.sun.color.set(night ? 0x8fa8ff : 0xfff0dc);
    s.fog.color.set(night ? 0x0a0f1a : 0xb9c5d1);
    s.fog.near = night ? 20 : 60; s.fog.far = night ? 90 : 220;
    this.bgColor.set(night ? 0x070b14 : 0xb9c5d1);
    s.background = (night ? this.sky.night : this.sky.day) || this.bgColor;
    for (const m of this.windowMats) m.emissiveIntensity = night ? 1.2 : 0;
    this.mats.roof.emissiveIntensity = night ? 0 : 0.05;
    for (const l of this.indoorLights) l.intensity = night ? 60 : 12;
  }

  /** 그림자 카메라/가로등 라이트를 로봇 주변으로 이동 */
  follow(x, y) {
    this.sun.position.set(x + this.sunOffset.x, y + this.sunOffset.y, this.sunOffset.z);
    this.sun.target.position.set(x, y, 0);
    const near = this.lamps.map((l) => ({ ...l, d: (l.x - x) ** 2 + (l.y - y) ** 2 })).sort((a, b) => a.d - b.d);
    this.lampLights.forEach((L, i) => {
      const p = near[i];
      L.position.set(p.x, p.y, 5.8);
      L.intensity = this.night ? 120 : 0;
    });
    const z = this.zones.warehouse;
    if (z) this.roof.visible = !(x > z.x0 - 2 && x < z.x1 + 2 && y > z.y0 - 2 && y < z.y1 + 2);
  }

  /** 밝기 계수 0~1 (탐지 신뢰도에 사용) */
  lightAt(x, y, camPos, camDir) {
    if (!this.night) return 1;
    let L = 0.25;
    for (const l of this.lamps) {
      const d = Math.hypot(l.x - x, l.y - y);
      if (d < 14) L = Math.max(L, 0.9 - d * 0.04);
    }
    const z = this.zones.warehouse;
    if (z && x > z.x0 && x < z.x1 && y > z.y0 && y < z.y1) L = Math.max(L, 0.8);
    if (camPos && camDir) { // 헤드라이트 원뿔
      const v = new THREE.Vector3(x - camPos.x, y - camPos.y, 0);
      const d = v.length();
      const cos = v.normalize().dot(new THREE.Vector3(camDir.x, camDir.y, 0).normalize());
      if (d < 22 && cos > 0.8) L = Math.max(L, 1 - d * 0.025);
    }
    return Math.min(1, L);
  }

  // ---------------------------------------------------------------- queries
  // ---------------------------------------------------------------- 지형 (데크/계단/경사로)
  /** (x, y) 의 지면 높이 [m]. 지형 조각 중 가장 높은 값, 없으면 0 */
  groundHeight(x, y) {
    let h = 0;
    for (const t of this.terrain) {
      if (x < t.x0 || x > t.x1 || y < t.y0 || y > t.y1) continue;
      let v;
      if (t.type === 'box') v = t.h;
      else if (t.type !== 'stairs' && t.type !== 'ramp') v = courseHeight(t, x, y);
      else {
        // 낮은 쪽 끝에서 올라가는 거리 u
        const u = t.axis === 'x' ? (t.dir > 0 ? x - t.x0 : t.x1 - x) : (t.dir > 0 ? y - t.y0 : t.y1 - y);
        if (t.type === 'stairs') v = Math.min(t.n, Math.max(1, Math.ceil(u / t.tread))) * t.rise;
        else v = (t.h * u) / t.len; // ramp
      }
      if (v > h) h = v;
    }
    return h;
  }

  /** 감속 구간(계단, 코스 지형) 안(또는 margin 이내)이면 그 구간, 아니면 null */
  careAt(x, y, margin = 0) {
    return this.careZones.find((t) => x > t.x0 - margin && x < t.x1 + margin && y > t.y0 - margin && y < t.y1 + margin) || null;
  }

  /** 움직이는 지형(시소) 갱신 */
  updateTerrain(dt, robot) { updateCourse(this, dt, robot); }

  _terrainBox(x0, x1, y0, y1, h, mat) {
    this.terrain.push({ type: 'box', x0, x1, y0, y1, h });
    this.terrainColliders.push({ type: 'box', x0, x1, y0, y1, z0: 0, z1: h });
    if (mat) this.box((x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, h, mat, { collide: false, occlude: true, kind: 'deck' });
  }

  /** 계단: axis 방향으로 dir(+1/-1) 쪽이 높아짐. 단마다 바닥부터 채운 직육면체 */
  _stairs(x0, x1, y0, y1, axis, dir, n, rise, mat) {
    const len = axis === 'x' ? x1 - x0 : y1 - y0;
    const tread = len / n;
    this.terrain.push({ type: 'stairs', x0, x1, y0, y1, axis, dir, n, rise, tread });
    this.careZones.push({ x0, x1, y0, y1, label: '계단', vx: 0.6, raise: 0.11, clear: 0.33 });
    const geos = [];
    for (let k = 1; k <= n; k++) {
      // k 번째 단: 낮은 끝에서 (k-1)*tread ~ k*tread
      const a = (k - 1) * tread, b = k * tread;
      let sx0, sx1, sy0, sy1;
      if (axis === 'x') { sy0 = y0; sy1 = y1; if (dir > 0) { sx0 = x0 + a; sx1 = x0 + b; } else { sx0 = x1 - b; sx1 = x1 - a; } }
      else { sx0 = x0; sx1 = x1; if (dir > 0) { sy0 = y0 + a; sy1 = y0 + b; } else { sy0 = y1 - b; sy1 = y1 - a; } }
      const h = k * rise;
      this.terrainColliders.push({ type: 'box', x0: sx0, x1: sx1, y0: sy0, y1: sy1, z0: 0, z1: h });
      geos.push(new THREE.BoxGeometry(sx1 - sx0, sy1 - sy0, h).translate((sx0 + sx1) / 2, (sy0 + sy1) / 2, h / 2));
      // 단 끝 노란 미끄럼 방지 띠
      const nose = axis === 'x' ? new THREE.BoxGeometry(0.05, sy1 - sy0, 0.005) : new THREE.BoxGeometry(sx1 - sx0, 0.05, 0.005);
      const nx = axis === 'x' ? (dir > 0 ? sx0 + 0.025 : sx1 - 0.025) : (sx0 + sx1) / 2;
      const ny = axis === 'y' ? (dir > 0 ? sy0 + 0.025 : sy1 - 0.025) : (sy0 + sy1) / 2;
      this._stairNose = this._stairNose || [];
      this._stairNose.push(nose.translate(nx, ny, h + 0.003));
    }
    const sg = mergeGeometries(geos);
    if (mat.userData.tile) worldUV(sg, mat.userData.tile);
    const m = new THREE.Mesh(sg, mat);
    m.castShadow = true; m.receiveShadow = true;
    this.scene.add(m);
    const nm = new THREE.Mesh(mergeGeometries(this._stairNose), this.mats.yellow);
    this._stairNose = null;
    this.scene.add(nm);
  }

  /** 경사로: axis 방향으로 dir 쪽이 높아짐, 최고 높이 h */
  _ramp(x0, x1, y0, y1, axis, dir, h, mat) {
    const len = axis === 'x' ? x1 - x0 : y1 - y0;
    this.terrain.push({ type: 'ramp', x0, x1, y0, y1, axis, dir, h, len });
    // 쐐기 6점: 높은 끝 윗변 2점 + 바닥 4점
    let hi;
    if (axis === 'y') hi = dir > 0 ? [[x0, y1], [x1, y1]] : [[x0, y0], [x1, y0]];
    else hi = dir > 0 ? [[x1, y0], [x1, y1]] : [[x0, y0], [x0, y1]];
    const base = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const pts = [...base.map(([x, y]) => [x, y, 0]), ...hi.map(([x, y]) => [x, y, h])];
    this.terrainColliders.push({ type: 'hull', points: pts.flat() });
    // 메시: 경사면 + 옆면 + 높은 끝 면
    const lo = base.filter(([x, y]) => !hi.some(([a, b]) => a === x && b === y));
    const [L0, L1] = lo, [H0, H1] = hi;
    const v = (p, z) => [p[0], p[1], z];
    const tri = [];
    const quad = (a, b, c, d) => tri.push(a, b, c, a, c, d);
    // 경사면: L0,L1(바닥) - H1,H0(위). 정렬은 아래에서 법선 계산 후 위를 보게 보정
    quad(v(L0, 0), v(L1, 0), v(H1, h), v(H0, h));
    quad(v(H0, 0), v(H1, 0), v(H1, h), v(H0, h));
    tri.push(v(L0, 0), v(H0, 0), v(H0, h));
    tri.push(v(L1, 0), v(H1, h), v(H1, 0));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(tri.flat(), 3));
    g.computeVertexNormals();
    if (mat.userData.tile) worldUV(g, mat.userData.tile);
    mat.side = THREE.DoubleSide; // 복제하지 않고 공유: 텍스처가 나중에 로드되어도 함께 적용됨
    const m = new THREE.Mesh(g, mat);
    m.castShadow = true; m.receiveShadow = true;
    this.scene.add(m);
  }

  /** 난간(시각) + 충돌 장애물. (x0,y0)->(x1,y1), 양 끝 지면 높이 z0/z1 위에 높이 1.0 m */
  _railing(x0, y0, x1, y1, za, zb, geos) {
    const L = Math.hypot(x1 - x0, y1 - y0), ang = Math.atan2(y1 - y0, x1 - x0);
    const n = Math.max(1, Math.round(L / 1.2));
    for (let i = 0; i <= n; i++) {
      const s = i / n, x = x0 + (x1 - x0) * s, y = y0 + (y1 - y0) * s, z = za + (zb - za) * s;
      geos.push(new THREE.CylinderGeometry(0.025, 0.025, 1.0, 6).rotateX(Math.PI / 2).translate(x, y, z + 0.5));
    }
    for (const hz of [1.0, 0.5]) {
      const dz = zb - za, len3 = Math.hypot(L, dz);
      const bar = new THREE.CylinderGeometry(0.02, 0.02, len3, 6); // y 축 막대
      bar.rotateX(Math.atan2(dz, L)); // 기울기 (진행 방향으로 dz 만큼 오름)
      bar.rotateZ(ang - Math.PI / 2);
      bar.translate((x0 + x1) / 2, (y0 + y1) / 2, (za + zb) / 2 + hz);
      geos.push(bar);
    }
    const o = { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hx: L / 2, hy: 0.03, rot: ang, z0: 0, z1: Math.max(za, zb) + 1.0, occlude: false, collide: true, kind: 'railing' };
    this.obstacles.push(o);
  }

  /** 내비 전용 가장자리 (물리 충돌 없음): 자율 주행이 낭떠러지로 가지 않게 */
  _navEdge(x0, y0, x1, y1) {
    const L = Math.hypot(x1 - x0, y1 - y0), ang = Math.atan2(y1 - y0, x1 - x0);
    this.obstacles.push({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hx: L / 2, hy: 0.03, rot: ang, z0: 0, z1: 0.6, occlude: false, collide: true, phys: false, kind: 'edge' });
  }

  /** 탱크 설비 북쪽 점검 데크: 높이 1.05 m, 동쪽 계단 7단(단 높이 0.15 m), 북쪽 경사로(약 10°), 남쪽은 난간 없는 하역 모서리 */
  _inspectionDeck() {
    const M = this.mats;
    const H = 1.05;
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x8a9099, roughness: 0.8, metalness: 0.3 });
    const X0 = -19, X1 = -13, Y0 = -15.5, Y1 = -12;
    this._terrainBox(X0, X1, Y0, Y1, H, deckMat);
    // 계단: x -13 ~ -10.9 (7단 x 0.30 m), 서쪽(-x)으로 올라감
    const SY0 = -15.4, SY1 = -13.0;
    this._stairs(X1, X1 + 2.1, SY0, SY1, 'x', -1, 7, 0.15, deckMat);
    // 경사로: y -12 ~ -6.2, 남쪽(-y)으로 올라감
    const RX0 = -18.8, RX1 = -16.4;
    this._ramp(RX0, RX1, Y1, Y1 + 5.8, 'y', -1, H, deckMat);
    const rail = [];
    // 데크 난간 (계단/경사로 입구 제외)
    this._railing(X0, Y0, X0, Y1, H, H, rail);
    this._railing(X0, Y1, RX0, Y1, H, H, rail);
    this._railing(RX1, Y1, X1, Y1, H, H, rail);
    this._railing(X1, Y1, X1, SY1, H, H, rail);
    this._railing(X1, SY0, X1, Y0, H, H, rail);
    // 계단 양옆 난간 (경사)
    this._railing(X1, SY0, X1 + 2.1, SY0, H, 0.15, rail);
    this._railing(X1, SY1, X1 + 2.1, SY1, H, 0.15, rail);
    // 경사로 양옆 난간
    this._railing(RX0, Y1, RX0, Y1 + 5.8, H, 0, rail);
    this._railing(RX1, Y1, RX1, Y1 + 5.8, H, 0, rail);
    const rm = new THREE.Mesh(mergeGeometries(rail), M.yellow);
    rm.castShadow = true;
    this.scene.add(rm);
    // 남쪽 하역 모서리: 난간 없음(넘어짐 실험용). 노란 경고띠 + 내비 전용 가장자리
    this.box((X0 + X1) / 2, Y0 + 0.06, X1 - X0, 0.12, 0.01, M.yellow, { z0: H, collide: false, occlude: false, kind: 'stripe' });
    this._navEdge(X0, Y0, X1, Y0);
    // 모서리 아래 안전 콘 (동적 강체: 밀면 넘어짐)
    const coneMat = new THREE.MeshStandardMaterial({ color: 0xff6a10, roughness: 0.6 });
    for (let i = 0; i < 5; i++) {
      const c = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.5, 12).rotateX(Math.PI / 2), coneMat);
      c.position.set(X0 + 0.8 + i * 1.1, Y0 - 0.9, 0.25);
      c.castShadow = true;
      this.scene.add(c);
      this.props.push({ mesh: c, shape: 'cone', r: 0.16, h: 0.5, mass: 1.5 });
    }
  }

  /** 사무동 정문 앞 단상: 높이 0.45 m, 남쪽 계단 3단 */
  _officeSteps() {
    const mat = this.mats.slab;
    const X0 = -50, X1 = -44, Y0 = 9.6, Y1 = 12;
    this._terrainBox(X0, X1, Y0, Y1, 0.45, mat);
    this._stairs(X0, X1, Y0 - 0.9, Y0, 'y', 1, 3, 0.15, mat);
    this._navEdge(X0, Y0 - 0.9, X0, Y1);
    this._navEdge(X1, Y0 - 0.9, X1, Y1);
  }

  inZone(name, x, y, m = 0) {
    const z = this.zones[name];
    return x > z.x0 + m && x < z.x1 - m && y > z.y0 + m && y < z.y1 - m;
  }

  zoneAt(x, y) {
    for (const k of ['warehouse', 'office', 'containers', 'parking', 'tanks', 'park', 'gate', 'course']) {
      if (this.inZone(k, x, y)) return this.zones[k].name;
    }
    return this.inZone('site', x, y) ? '단지 내 도로' : '단지 외부';
  }

  /** 원(로봇) vs OBB 충돌 해소 */
  resolveCircle(x, y, r) {
    let hit = false;
    for (let iter = 0; iter < 3; iter++) {
      let moved = false;
      for (const o of this.obstacles) {
        if (!o.collide) continue;
        const ext = Math.max(o.hx, o.hy) + r;
        if (Math.abs(x - o.cx) > ext || Math.abs(y - o.cy) > ext) continue;
        const c = Math.cos(-o.rot), s = Math.sin(-o.rot);
        const lx = (x - o.cx) * c - (y - o.cy) * s;
        const ly = (x - o.cx) * s + (y - o.cy) * c;
        const px = Math.max(-o.hx, Math.min(o.hx, lx));
        const py = Math.max(-o.hy, Math.min(o.hy, ly));
        let dx = lx - px, dy = ly - py;
        let d = Math.hypot(dx, dy);
        if (d >= r) continue;
        if (d < 1e-6) { // 중심이 박스 내부
          const ox = o.hx - Math.abs(lx), oy = o.hy - Math.abs(ly);
          if (ox < oy) { dx = Math.sign(lx) || 1; dy = 0; d = -ox; } else { dx = 0; dy = Math.sign(ly) || 1; d = -oy; }
          const push = r - d;
          const nlx = lx + dx * push, nly = ly + dy * push;
          x = o.cx + nlx * Math.cos(o.rot) - nly * Math.sin(o.rot);
          y = o.cy + nlx * Math.sin(o.rot) + nly * Math.cos(o.rot);
        } else {
          const push = (r - d) / d;
          const nlx = lx + dx * push, nly = ly + dy * push;
          x = o.cx + nlx * Math.cos(o.rot) - nly * Math.sin(o.rot);
          y = o.cy + nlx * Math.sin(o.rot) + nly * Math.cos(o.rot);
        }
        hit = moved = true;
      }
      if (!moved) break;
    }
    const b = this.bounds;
    const nx = Math.max(b.x0 + r, Math.min(b.x1 - r, x));
    const ny = Math.max(b.y0 + r, Math.min(b.y1 - r, y));
    if (nx !== x || ny !== y) hit = true;
    return { x: nx, y: ny, hit };
  }

  /** 3D 선분이 가림 장애물에 막히는지 */
  segmentBlocked(a, b, ignore) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    for (const o of this.obstacles) {
      if (!o.occlude || o === ignore || (ignore && o.owner === ignore)) continue;
      const ext = Math.max(o.hx, o.hy);
      if (Math.max(a.x, b.x) < o.cx - ext || Math.min(a.x, b.x) > o.cx + ext
        || Math.max(a.y, b.y) < o.cy - ext || Math.min(a.y, b.y) > o.cy + ext) continue;
      const c = Math.cos(-o.rot), s = Math.sin(-o.rot);
      const ox = (a.x - o.cx) * c - (a.y - o.cy) * s;
      const oy = (a.x - o.cx) * s + (a.y - o.cy) * c;
      const vx = dx * c - dy * s, vy = dx * s + dy * c;
      let t0 = 0, t1 = 1;
      const slab = (p, v, lo, hi) => {
        if (Math.abs(v) < 1e-9) return p >= lo && p <= hi;
        let ta = (lo - p) / v, tb = (hi - p) / v;
        if (ta > tb) [ta, tb] = [tb, ta];
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
        return t0 <= t1;
      };
      if (slab(ox, vx, -o.hx, o.hx) && slab(oy, vy, -o.hy, o.hy) && slab(a.z, dz, o.z0, o.z1)) {
        if (t1 > 0.0 && t0 < 0.999) return true;
      }
    }
    return false;
  }

  /** 수평 레이 거리 (장애물 센서용) */
  rayDistance(x, y, ang, maxD = 10, z = 0.3) {
    const a = { x, y, z };
    let lo = 0, hi = maxD;
    const b = { x: x + Math.cos(ang) * maxD, y: y + Math.sin(ang) * maxD, z };
    if (!this.segmentBlocked(a, b)) return maxD;
    for (let i = 0; i < 12; i++) {
      const m = (lo + hi) / 2;
      const p = { x: x + Math.cos(ang) * m, y: y + Math.sin(ang) * m, z };
      if (this.segmentBlocked(a, p)) hi = m; else lo = m;
    }
    return lo;
  }

  // ---------------------------------------------------------------- nav grid
  /** stepMax: 이보다 높은 턱은 지나갈 수 없는 로봇(바퀴형)이면 그 주변도 막음 */
  buildNavGrid(res, inflate, stepMax = 0) {
    const b = this.bounds;
    const W = Math.ceil((b.x1 - b.x0) / res), H = Math.ceil((b.y1 - b.y0) / res);
    const grid = new Uint8Array(W * H);
    for (const o of this.obstacles) {
      if (!o.collide && !o.navOnly) continue;
      const ext = Math.hypot(o.hx, o.hy) + inflate;
      const i0 = Math.max(0, Math.floor((o.cx - ext - b.x0) / res)), i1 = Math.min(W - 1, Math.ceil((o.cx + ext - b.x0) / res));
      const j0 = Math.max(0, Math.floor((o.cy - ext - b.y0) / res)), j1 = Math.min(H - 1, Math.ceil((o.cy + ext - b.y0) / res));
      const c = Math.cos(-o.rot), s = Math.sin(-o.rot);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = b.x0 + (i + 0.5) * res - o.cx, y = b.y0 + (j + 0.5) * res - o.cy;
        const lx = x * c - y * s, ly = x * s + y * c;
        const dx = Math.max(0, Math.abs(lx) - o.hx), dy = Math.max(0, Math.abs(ly) - o.hy);
        if (dx * dx + dy * dy < inflate * inflate) grid[j * W + i] = 1;
      }
    }
    if (stepMax) {
      const D = 0.1, R = 0.36, k = Math.ceil(R / res);
      for (const t of this.terrain) {
        for (let y = t.y0 - D; y <= t.y1 + D; y += D) for (let x = t.x0 - D; x <= t.x1 + D; x += D) {
          const h = this.groundHeight(x, y);
          if (Math.abs(this.groundHeight(x + D, y) - h) <= stepMax && Math.abs(this.groundHeight(x, y + D) - h) <= stepMax) continue;
          const ci = Math.floor((x - b.x0) / res), cj = Math.floor((y - b.y0) / res);
          for (let j = cj - k; j <= cj + k; j++) for (let i = ci - k; i <= ci + k; i++) {
            if (i < 0 || j < 0 || i >= W || j >= H) continue;
            if (Math.hypot(b.x0 + (i + 0.5) * res - x, b.y0 + (j + 0.5) * res - y) < R) grid[j * W + i] = 1;
          }
        }
      }
    }
    for (let i = 0; i < W; i++) { grid[i] = 1; grid[(H - 1) * W + i] = 1; }
    for (let j = 0; j < H; j++) { grid[j * W] = 1; grid[j * W + W - 1] = 1; }
    this.nav = { res, W, H, grid, x0: b.x0, y0: b.y0 };
  }

  isFree(x, y) {
    const n = this.nav;
    const i = Math.floor((x - n.x0) / n.res), j = Math.floor((y - n.y0) / n.res);
    if (i < 0 || j < 0 || i >= n.W || j >= n.H) return false;
    return n.grid[j * n.W + i] === 0;
  }

  randomFreePoint(zoneName, margin = 1) {
    const z = this.zones[zoneName];
    for (let k = 0; k < 400; k++) {
      const x = z.x0 + margin + Math.random() * (z.x1 - z.x0 - 2 * margin);
      const y = z.y0 + margin + Math.random() * (z.y1 - z.y0 - 2 * margin);
      if (this.isFree(x, y)) return { x, y };
    }
    return { x: (z.x0 + z.x1) / 2, y: (z.y0 + z.y1) / 2 };
  }
}
