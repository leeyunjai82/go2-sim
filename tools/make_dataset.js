#!/usr/bin/env node
// 시뮬레이터 카메라 화면으로 사물 인식 학습 데이터(YOLO 형식)를 만든다. 정답 박스는 물체를 따로 그려
// 깊이를 비교해 "실제로 보이는 부분"에 맞춘다 (가려진 물체는 제외).
//
//   python3 -m http.server 8000 -d web
//   node tools/make_dataset.js --out dataset --set train --world tour --count 400 --seed 1
//   node tools/make_dataset.js --out dataset --set val --world site --count 100 --seed 9 --night
//
// 옵션: --world tour|site   --quality high|low   --night   --url http://localhost:8000
// 필요: Node.js, playwright
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); if (i < 0) return d; const v = process.argv[i + 1]; return v === undefined || v.startsWith('--') ? true : v; };
const NAMES = ['person', 'car', 'fire', 'spill', 'box', 'gwanghwamun', 'cheomseongdae', 'torii', 'taj_mahal', 'pyramid', 'pisa_tower', 'eiffel_tower', 'big_ben'];

/** 브라우저 안에서 한 번 준비 */
async function setup({ seed, world, night }) {
  const THREE = await import('three');
  const { Person, Anomaly } = await import('./js/agents.js');
  const { ScreenPass } = await import('./js/post.js');
  const { STOPS } = await import('./js/tour_world.js');
  let s = seed * 7919 + 13;
  Math.random = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const R = Math.random, U = (a, b) => a + (b - a) * R(), pick = (a) => a[Math.floor(R() * a.length)];
  const app = window.app, W = app.world, P = app.perception, r = app.renderer, scene = app.scene;
  r.setAnimationLoop(null);
  app.auto.setMode('manual');
  app.setNight(night);
  app.robot.root.visible = false;
  const roles = ['visitor', 'visitor', 'worker', 'intruder', 'missing'];
  const zones = world === 'tour' ? ['v0', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'] : ['warehouse', 'parking', 'park', 'containers', 'site'];
  const refill = () => {
    for (const a of app.agents) a.dispose();
    for (const a of app.anomalies) a.dispose();
    app.agents = []; app.anomalies = [];
    if (world === 'site') {
      ['fire', 'spill', 'box', 'fire', 'spill', 'box', 'spill', 'box'].forEach((k, i) => {
        const q = W.randomFreePoint(i < 5 ? 'warehouse' : pick(zones), 2);
        app.addAnomaly(new Anomaly(scene, W, k, q.x, q.y, U(0, Math.PI)));
      });
      W.buildNavGrid(0.5, 0.58);
    }
    for (let i = 0; i < 6; i++) {
      const q = W.randomFreePoint(pick(zones), 1), role = pick(roles);
      app.addAgent(new Person(scene, W, role, q.x, q.y, { zones, speed: U(0.6, 1.6), pose: role === 'missing' ? 'sit' : 'walk' }));
    }
    for (let i = 0; i < 45; i++) app.simStep(1 / 30); // 상자가 바닥에 떨어질 때까지
  };

  // 물체만 그리는 카메라 레이어 + 깊이 비교
  const w = 320, h = 180, rt = () => { const t = new THREE.WebGLRenderTarget(w, h); t.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType); return t; };
  const full = rt(), only = rt(), out = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false }), px = new Uint8Array(w * h * 4);
  const cmp = new ScreenPass(`uniform sampler2D a, b; uniform float n, f; varying vec2 vUv;
    float z(float d) { return n * f / (f - d * (f - n)); }
    void main() { float da = texture2D(a, vUv).x, db = texture2D(b, vUv).x;
      gl_FragColor = vec4(db < 1.0 ? 1.0 : 0.0, db < 1.0 && z(db) < z(da) * 1.01 + 0.06 ? 1.0 : 0.0, 0.0, 1.0); }`,
  { a: { value: full.depthTexture }, b: { value: only.depthTexture }, n: { value: 0.05 }, f: { value: 80 } });
  const solid = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const flame = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.8), solid);
  const L = 7, cam = new THREE.PerspectiveCamera(app.robot.camera.fov, 640 / 360, 0.05, 80);
  cam.up.set(0, 0, 1);
  const meshes = (ref) => {
    const o = [];
    if (ref.kind === 'box') for (const d of W.physics.dynamics) if (d.owner === ref) o.push(d.mesh);
    ref.obj.traverse((m) => { if (m.isMesh && m.visible) o.push(m); });
    if (ref.sprite?.visible) { flame.position.copy(ref.obj.position).setZ(1.2); flame.quaternion.copy(cam.quaternion); flame.scale.set(ref.sprite.scale.x, ref.sprite.scale.y, 1); scene.add(flame); o.push(flame); }
    return o;
  };
  const project = (ref) => { // 물체 크기 상자를 화면에 투영
    const p = ref.obj.position, [sx, sy, sz] = ref.size, a = ref.obj.rotation.z, c = Math.cos(a), sn = Math.sin(a), v = new THREE.Vector3(), g = ref.kind ? 0.5 : 0.15;
    let b = [1, 1, 0, 0], n = 0;
    for (const i of [-1, 1]) for (const j of [-1, 1]) for (const k of [0, 1]) {
      const x = i * (sx / 2 + g), y = j * (sy / 2 + g);
      v.set(p.x + x * c - y * sn, p.y + x * sn + y * c, p.z + k * (sz + g)).applyMatrix4(cam.matrixWorldInverse);
      if (v.z > -0.1) return [0, 0, 1, 1]; // 아주 가까우면 자르지 않음
      n++; v.applyMatrix4(cam.projectionMatrix);
      const X = v.x * 0.5 + 0.5, Y = 0.5 - v.y * 0.5;
      b = [Math.min(b[0], X), Math.min(b[1], Y), Math.max(b[2], X), Math.max(b[3], Y)];
    }
    return n && b[2] > 0 && b[0] < 1 && b[3] > 0 && b[1] < 1 ? b.map((q) => Math.min(1, Math.max(0, q))) : null;
  };
  const visibleBox = (ref) => {
    const pb = project(ref);
    if (!pb || cam.position.distanceTo(ref.obj.position) > 60) return null;
    const list = meshes(ref), bg = scene.background;
    for (const m of list) m.layers.enable(L);
    cam.layers.set(L); scene.background = null; scene.overrideMaterial = solid;
    r.setRenderTarget(only); r.clear(); r.render(scene, cam);
    scene.overrideMaterial = null; scene.background = bg; cam.layers.set(0);
    for (const m of list) m.layers.disable(L);
    scene.remove(flame);
    cmp.render(r, out);
    r.readRenderTargetPixels(out, 0, 0, w, h, px);
    let x0 = w, y0 = h, x1 = -1, y1 = -1, all = 0, vis = 0;
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
      if (!px[i]) continue;
      const Y = h - 1 - y;
      if (x < pb[0] * w - 1 || x > pb[2] * w || Y < pb[1] * h - 1 || Y > pb[3] * h) continue;
      all++;
      if (!px[i + 1]) continue;
      vis++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
    }
    if (vis < 14 || vis < all * 0.2 || x1 - x0 < 3 || y1 - y0 < 3) return null;
    return [x0 / w, y0 / h, (x1 + 1) / w, (y1 + 1) / h];
  };
  /** 밤에 사람 눈으로도 안 보이는 물체는 정답에서 뺀다 */
  const dark = ([x0, y0, x1, y1]) => {
    const X = Math.floor(x0 * 640), Y = Math.floor(y0 * 360), d = P.ctx.getImageData(X, Y, Math.max(1, Math.floor((x1 - x0) * 640)), Math.max(1, Math.floor((y1 - y0) * 360))).data;
    let hi = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) > 40) hi++;
    return hi < d.length / 4 * 0.08;
  };
  const idOf = (ref) => (ref.cls === 'landmark' ? 5 + W.detectables.filter((d) => d.cls === 'landmark').indexOf(ref) : ['person', 'car', 'fire', 'spill', 'box'].indexOf(ref.cls));
  if (world === 'tour' && STOPS.length !== 8) throw new Error('명소 수가 다름');

  let n = 0;
  window.shot = async () => {
    if (n++ % 40 === 0) { refill(); await new Promise((ok) => setTimeout(ok, 1200)); } // 불꽃/누유 이미지가 뜰 때까지
    const refs = P.sources(), byCls = {};
    for (const o of refs) (byCls[idOf(o)] ||= []).push(o);
    const t = pick(byCls[pick(Object.keys(byCls))]), c = idOf(t);
    const [d0, d1] = c >= 5 ? [7, 34] : c === 1 ? [3, 22] : c === 0 ? [1.4, 18] : [1.4, 14];
    for (let k = 0; k < 300; k++) {
      const p = t.obj.position, D = d0 * (d1 / d0) ** R() + (c >= 5 ? Math.max(t.size[0], t.size[1]) / 2 : 0), a = U(-Math.PI, Math.PI), x = p.x + D * Math.cos(a), y = p.y + D * Math.sin(a);
      if (!W.isFree(x, y)) continue;
      const eye = pick([[0.22, 0.42], [0.22, 0.42], [0.95, 1.3], [1.4, 1.75]]); // 카메라 높이: pidog, pion, pitron
      const z = W.groundHeight(x, y) + U(...eye), tall = eye[0] > 0.5, yaw = Math.atan2(p.y - y, p.x - x) + (R() < 0.1 ? U(-3, 3) : U(-0.6, 0.6)), pitch = c >= 5 ? U(tall ? -0.2 : 0, 0.32) : tall ? -Math.atan2(z - 0.4, D) * U(0.3, 1) : U(-0.12, 0.12);
      if (k < 200 && W.segmentBlocked({ x, y, z }, { x: p.x, y: p.y, z: p.z + Math.min(1, t.size[2] * 0.6) }, t.obstacle)) continue;
      cam.position.set(x, y, z);
      cam.lookAt(x + Math.cos(yaw) * Math.cos(pitch), y + Math.sin(yaw) * Math.cos(pitch), z + Math.sin(pitch));
      cam.rotateZ(U(-0.05, 0.05));
      break;
    }
    cam.updateMatrixWorld(true);
    // 사람 몇 명을 카메라 앞에 세운다
    for (const m of app.agents) if (R() < 0.35) {
      const a = U(-0.7, 0.7), D = U(1.5, 14), f = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion), b = Math.atan2(f.y, f.x) + a, x = cam.position.x + D * Math.cos(b), y = cam.position.y + D * Math.sin(b);
      if (m !== t && W.isFree(x, y)) { m.obj.position.set(x, y, W.groundHeight(x, y)); m.path = null; m.wait = 0; }
    }
    for (let i = 0; i < 4; i++) for (const q of [...app.agents, ...app.anomalies]) q.update(U(0.02, 0.12), app.robot);
    W.follow?.({ x: cam.position.x, y: cam.position.y }, cam);
    scene.updateMatrixWorld(true);
    r.shadowMap.autoUpdate = true;
    P._grab(cam);
    const jpg = P.canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
    r.shadowMap.autoUpdate = false;
    const prev = r.getRenderTarget();
    r.setRenderTarget(full); r.clear(); r.render(scene, cam);
    const boxes = [];
    for (const o of refs) { const b = visibleBox(o); if (b && !dark(b)) boxes.push([idOf(o), ...b]); }
    r.setRenderTarget(prev);
    return { jpg, boxes };
  };
}

(async () => {
  const out = arg('out', 'dataset'), set = arg('set', 'train'), world = arg('world', 'tour'), count = +arg('count', 100), seed = +arg('seed', 1), quality = arg('quality', 'high'), night = !!arg('night', false);
  const img = path.join(out, 'images', set), lab = path.join(out, 'labels', set);
  fs.mkdirSync(img, { recursive: true }); fs.mkdirSync(lab, { recursive: true });
  fs.writeFileSync(path.join(out, 'data.yaml'), `path: ${path.resolve(out)}\ntrain: images/train\nval: images/val\nnames:\n${NAMES.map((n, i) => `  ${i}: ${n}`).join('\n')}\n`);
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 480, height: 320 } });
  p.on('pageerror', (e) => console.error('[page]', e.message));
  await p.goto(`${arg('url', 'http://localhost:8000')}/?scenario=${world === 'tour' ? 'tour' : 'free'}&quality=${quality}&detect=sim`);
  await p.waitForFunction(() => window.app && window.app.scenario, null, { timeout: 90000 });
  await p.waitForTimeout(5000); // 텍스처 내려받기
  await p.evaluate(setup, { seed, world, night });
  const n = new Array(NAMES.length).fill(0), t0 = Date.now(), tag = `${world}${night ? 'n' : 'd'}${quality[0]}${seed}`;
  for (let i = 0; i < count; i++) {
    const s = await p.evaluate(() => window.shot());
    const f = `${tag}_${String(i).padStart(4, '0')}`;
    fs.writeFileSync(path.join(img, `${f}.jpg`), Buffer.from(s.jpg, 'base64'));
    fs.writeFileSync(path.join(lab, `${f}.txt`), s.boxes.map(([c, x0, y0, x1, y1]) => { n[c]++; return [c, ...[(x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0].map((v) => v.toFixed(5))].join(' '); }).join('\n'));
  }
  console.log(tag, count, '장', ((Date.now() - t0) / count / 1000).toFixed(2), 's/장', NAMES.map((k, i) => `${k} ${n[i]}`).join(', '));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
