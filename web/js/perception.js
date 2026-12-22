// 전방 카메라 렌더링/JPEG 캡처 + 시뮬레이션 객체 탐지기.
// 탐지기는 신경망이 아니라 "정답 기반 + 가림/거리/조도/노이즈" 모델이다.
// 실제 YOLO/OpenVINO 탐지는 브리지의 VideoClient.GetImageSample 프레임으로 클라이언트에서 수행.
import * as THREE from 'three';
import { CFG, SIM } from './config.js';
import { tr } from './i18n.js';
import { OUTPUT_GLSL, ScreenPass } from './post.js';

const CLS_COLOR = { person: '#ff3b3b', car: '#3bb0ff', fire: '#ff9a1a', spill: '#c45bff', box: '#ffd23b', landmark: '#36c2a0' };

export class Perception {
  constructor(renderer, scene, robot, world) {
    this.renderer = renderer;
    this.scene = scene;
    this.robot = robot;
    this.world = world;
    const c = CFG.cam;
    // 장면은 선형 HDR 로 그리고, 화면과 같은 톤매핑 + sRGB 변환을 거쳐 8bit 로 읽는다
    // (three.js 는 렌더 타깃에는 톤매핑을 적용하지 않으므로 직접 처리)
    this.hdr = new THREE.WebGLRenderTarget(c.width, c.height, { samples: 4, type: THREE.HalfFloatType });
    this.rt = new THREE.WebGLRenderTarget(c.width, c.height, { depthBuffer: false });
    this.out = new ScreenPass(`uniform sampler2D tex; varying vec2 vUv; ${OUTPUT_GLSL}
      void main() { gl_FragColor = vec4(toOutput(texture2D(tex, vUv).rgb), 1.0); }`,
    { tex: { value: this.hdr.texture }, toneMappingExposure: { value: 1 } });
    this.pixels = new Uint8Array(c.width * c.height * 4);
    this.canvas = document.createElement('canvas');
    this.canvas.width = c.width; this.canvas.height = c.height;
    this.ctx = this.canvas.getContext('2d');
    this.detections = [];
    this.timer = 0;
    this.tracks = new Map(); // ref.id -> {hits, last, confirmed}
    this.sources = () => [];
  }

  _grab(camera = this.robot.camera) {
    const r = this.renderer, c = CFG.cam;
    const prev = r.getRenderTarget();
    r.setRenderTarget(this.hdr);
    r.render(this.scene, camera);
    this.out.u.toneMappingExposure.value = r.toneMappingExposure;
    this.out.render(r, this.rt);
    r.readRenderTargetPixels(this.rt, 0, 0, c.width, c.height, this.pixels);
    r.setRenderTarget(prev);
    const img = this.ctx.createImageData(c.width, c.height);
    const row = c.width * 4;
    for (let y = 0; y < c.height; y++) {
      img.data.set(this.pixels.subarray((c.height - 1 - y) * row, (c.height - y) * row), y * row);
    }
    this.ctx.putImageData(img, 0, 0);
  }

  /** 카메라 프레임을 JPEG(base64)로 캡처 — GetImageSample 응답 (박스 없는 원본) */
  captureJPEG(quality = CFG.cam.jpegQuality) {
    this._grab();
    const url = this.canvas.toDataURL('image/jpeg', quality);
    return url.slice(url.indexOf(',') + 1);
  }

  /** 임의 카메라로 찍은 사진 (data URL) */
  photo(camera, quality = 0.88) {
    this._grab(camera);
    return this.canvas.toDataURL('image/jpeg', quality);
  }

  /** 이벤트 로그용 썸네일 (탐지 박스 포함) */
  thumbnail(det) {
    this._grab();
    const t = document.createElement('canvas');
    t.width = 240; t.height = 135;
    const g = t.getContext('2d');
    g.drawImage(this.canvas, 0, 0, 240, 135);
    if (det) this._box(g, det, 240 / CFG.cam.width);
    return t.toDataURL('image/jpeg', 0.7);
  }

  update(dt) {
    this.timer += dt;
    if (this.timer < 1 / CFG.detect.hz) return null;
    this.timer = 0;
    this.detections = this._detect();
    const now = SIM.now;
    const newly = [];
    const seen = new Set();
    for (const d of this.detections) {
      seen.add(d.ref);
      let t = this.tracks.get(d.ref);
      if (!t) { t = { hits: 0, last: now, confirmed: false }; this.tracks.set(d.ref, t); }
      t.hits = now - t.last < 0.6 ? t.hits + 1 : 1;
      t.last = now;
      if (!t.confirmed && t.hits >= 3) { t.confirmed = true; newly.push(d); }
    }
    for (const [ref, t] of this.tracks) if (!seen.has(ref) && now - t.last > 8) this.tracks.delete(ref);
    return newly;
  }

  _detect() {
    const cam = this.robot.camera;
    this.robot.root.updateMatrixWorld(true);
    const camPos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    const camDir = new THREE.Vector3(0, 0, -1).transformDirection(cam.matrixWorld);
    const W = CFG.cam.width, H = CFG.cam.height;
    const out = [];
    const v = new THREE.Vector3();
    for (const ref of this.sources()) {
      const p = ref.obj ? ref.obj.position : ref.position;
      const dist = camPos.distanceTo(v.set(p.x, p.y, p.z + 0.5));
      if (dist > CFG.detect.range) continue;
      if (v.sub(camPos).dot(camDir) <= 0.3) continue;
      const [sx, sy, sz] = ref.size;
      const yaw = ref.obj ? ref.obj.rotation.z : 0;
      const cz = Math.cos(yaw), sn = Math.sin(yaw);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, front = 0;
      const corners = [];
      for (const ix of [-0.5, 0.5]) for (const iy of [-0.5, 0.5]) for (const iz of [0, 1]) {
        const wx = p.x + ix * sx * cz - iy * sy * sn;
        const wy = p.y + ix * sx * sn + iy * sy * cz;
        const wz = p.z + iz * sz + 0.01;
        corners.push(new THREE.Vector3(wx, wy, wz));
        v.set(wx, wy, wz).project(cam);
        if (v.z > 1 || v.z < -1) continue;
        front++;
        const px = (v.x * 0.5 + 0.5) * W, py = (1 - (v.y * 0.5 + 0.5)) * H;
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
      if (front < 4) continue;
      const fullArea = (x1 - x0) * (y1 - y0);
      const cx0 = Math.max(0, x0), cx1 = Math.min(W, x1), cy0 = Math.max(0, y0), cy1 = Math.min(H, y1);
      if (cx1 - cx0 < CFG.detect.minBoxPx || cy1 - cy0 < CFG.detect.minBoxPx) continue;
      const inFrame = ((cx1 - cx0) * (cy1 - cy0)) / Math.max(fullArea, 1);
      // 가림: 물체 내부 샘플점으로 시선 검사
      const samples = [];
      for (const fz of [0.2, 0.55, 0.9]) for (const fx of [-0.3, 0, 0.3]) {
        samples.push(new THREE.Vector3(p.x + fx * sx * cz, p.y + fx * sx * sn, p.z + Math.max(0.03, fz * sz)));
      }
      let visible = 0;
      for (const s of samples) if (!this.world.segmentBlocked(camPos, s, ref.obstacle)) visible++;
      const vis = visible / samples.length;
      if (vis < 0.15) continue;
      const light = this.world.lightAt(p.x, p.y, camPos, camDir);
      const sizeF = Math.min(1, (cy1 - cy0) / 60);
      const noise = (Math.random() - 0.5) * 0.12;
      const glow = ref.cls === 'fire' ? 1 : light;
      const conf = Math.max(0, Math.min(0.99, (0.55 + 0.45 * sizeF) * (0.35 + 0.65 * vis) * (0.3 + 0.7 * glow) * (0.6 + 0.4 * inFrame) + noise));
      if (conf < CFG.detect.threshold) continue;
      out.push({ ref, cls: ref.cls, label: ref.label, conf, box: [cx0, cy0, cx1, cy1], dist, pos: { x: p.x, y: p.y } });
    }
    return out.sort((a, b) => a.dist - b.dist);
  }

  _box(g, d, scale) {
    const [x0, y0, x1, y1] = d.box.map((v) => v * scale);
    const col = CLS_COLOR[d.cls] || '#fff';
    g.strokeStyle = col; g.lineWidth = Math.max(1.5, 2 * scale);
    g.strokeRect(x0, y0, x1 - x0, y1 - y0);
    const txt = `${tr(d.label)} ${(d.conf * 100).toFixed(0)}% ${d.dist.toFixed(1)}m`;
    g.font = `${Math.max(9, Math.round(12 * scale))}px sans-serif`;
    const tw = g.measureText(txt).width + 6;
    g.fillStyle = col; g.fillRect(x0, Math.max(0, y0 - 15 * scale), tw, 15 * scale);
    g.fillStyle = '#000'; g.fillText(txt, x0 + 3, Math.max(11 * scale, y0 - 3 * scale));
  }

  drawBoxes(g, scale) {
    for (const d of this.detections) this._box(g, d, scale);
  }
}
